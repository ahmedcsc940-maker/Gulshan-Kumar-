import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import nodemailer from 'nodemailer';
import { Router, type NextFunction, type Response } from 'express';
import { DATA_DIR, UPLOADS_BACKUP_DIR, UPLOADS_DIR, checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  canAccessLocation,
  getManagerLocationIds,
  getUserWorkOrderIds,
  logActivity,
  requireAuth,
  requireRole,
  resolveContractLocationId,
  type AuthedRequest,
} from '../auth.ts';
import { memoryUpload, resolveAuthorizedFile, savePrivateFile } from '../fileStorage.ts';
import { enforceNoDuplicateEntity, findTableDuplicates, isAdminDuplicateOverrideAuthorized } from '../duplicateGuard.ts';

export const emailAndRationRouter = Router();

const rawEmailMultiUpload = memoryUpload.fields([
  { name: 'attachments', maxCount: 15 },
  { name: 'attachment', maxCount: 1 },
]);

function emailMultiUpload(req: AuthedRequest, res: Response, next: NextFunction) {
  rawEmailMultiUpload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'An attached file exceeds the maximum allowed size of 15 MB per file.' });
      return;
    }
    if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') {
      res.status(413).json({ error: 'A maximum of 15 files can be attached to a single email.' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded attachments.' });
  });
}

function sqliteNowUtc(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function getFriendlySenderRole(role?: string, subRole?: string): string {
  if (role === 'admin') return 'Admin';
  if (subRole && /\bhr\b/i.test(subRole)) return 'HR';
  if (role === 'manager') return subRole?.trim() || 'Staff';
  return 'Worker';
}

interface StoredAttachmentMeta {
  file_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseStoredAttachments(raw: string | null | undefined): StoredAttachmentMeta[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item) => item && typeof item.file_id === 'string' && typeof item.filename === 'string')
        .map((item) => ({
          file_id: String(item.file_id),
          filename: String(item.filename),
          mime_type: String(item.mime_type || 'application/octet-stream'),
          size_bytes: Number(item.size_bytes || 0),
        }));
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function extractUploadedFiles(req: AuthedRequest): Express.Multer.File[] {
  const filesObj = req.files as Record<string, Express.Multer.File[]> | undefined;
  const list: Express.Multer.File[] = [];
  if (filesObj) {
    if (Array.isArray(filesObj.attachments)) list.push(...filesObj.attachments);
    if (Array.isArray(filesObj.attachment)) list.push(...filesObj.attachment);
  } else if (req.file) {
    list.push(req.file);
  }
  return list;
}

function parseExistingAttachmentIds(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((v) => String(v || '').trim()).filter(Boolean)));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((v) => String(v || '').trim()).filter(Boolean)));
      }
    } catch {
      return Array.from(
        new Set(
          raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );
    }
  }
  return [];
}

function loadAttachmentBuffers(
  attachments: StoredAttachmentMeta[]
): Array<{ filename: string; content: Buffer; contentType?: string; sizeBytes?: number }> {
  const result: Array<{ filename: string; content: Buffer; contentType?: string; sizeBytes?: number }> = [];
  for (const att of attachments) {
    const row = db
      .prepare(`SELECT storage_name, original_name, mime_type, size_bytes FROM files WHERE id = ? AND is_deleted = 0`)
      .get(att.file_id) as
      | { storage_name: string; original_name: string; mime_type: string; size_bytes: number }
      | undefined;
    if (!row) continue;
    let diskPath = path.resolve(UPLOADS_DIR, row.storage_name);
    if (!diskPath.startsWith(UPLOADS_DIR + path.sep)) continue;
    if (!fs.existsSync(diskPath)) {
      const backupPath = path.resolve(UPLOADS_BACKUP_DIR, path.basename(row.storage_name));
      if (backupPath.startsWith(UPLOADS_BACKUP_DIR + path.sep) && fs.existsSync(backupPath)) {
        try {
          fs.copyFileSync(backupPath, diskPath);
        } catch {
          diskPath = backupPath;
        }
      }
    }
    if (!fs.existsSync(diskPath)) continue;
    result.push({
      filename: row.original_name || att.filename,
      content: fs.readFileSync(diskPath),
      contentType: row.mime_type || att.mime_type,
      sizeBytes: row.size_bytes || att.size_bytes,
    });
  }
  return result;
}

// ==================== SECURE SMTP HELPERS ====================

const SMTP_KDF_SALT = 'siteledger-smtp-aes256gcm-v1';
const LOCAL_KEY_FILE = path.resolve(DATA_DIR, '.email-master.key');
let cachedLocalKey: Buffer | null = null;

function hasConfiguredEncryptionKey(): boolean {
  return Boolean(process.env.EMAIL_ENCRYPTION_KEY || process.env.SESSION_SECRET);
}

/**
 * Derive a stable 32-byte AES-256-GCM key.
 * Priority: EMAIL_ENCRYPTION_KEY env -> SESSION_SECRET env -> persistent machine-local key file in data/.email-master.key
 * so saved SMTP passwords survive server restarts instead of silently breaking decryption.
 */
function deriveEmailKey(): Buffer {
  const secret = process.env.EMAIL_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (secret) {
    return crypto.scryptSync(secret, SMTP_KDF_SALT, 32);
  }
  if (cachedLocalKey) return cachedLocalKey;
  try {
    if (fs.existsSync(LOCAL_KEY_FILE)) {
      const hex = fs.readFileSync(LOCAL_KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedLocalKey = Buffer.from(hex, 'hex');
        return cachedLocalKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(LOCAL_KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    cachedLocalKey = generated;
    return cachedLocalKey;
  } catch {
    if (!cachedLocalKey) cachedLocalKey = crypto.randomBytes(32);
    return cachedLocalKey;
  }
}

function normalizeSmtpPassword(rawPassword: string, host: string): string {
  const trimmed = String(rawPassword || '').trim();
  if (!trimmed) return '';
  const lowerHost = host.trim().toLowerCase();
  // Google / Gmail 16-char App Passwords are displayed in 4x4 groups with spaces (e.g. "abcd efgh ijkl mnop")
  const looksLikeSpacedAppPassword = /^[a-zA-Z0-9]{4}(?:\s+[a-zA-Z0-9]{4}){3}$/.test(trimmed);
  if (looksLikeSpacedAppPassword || lowerHost.includes('gmail.com') || lowerHost.includes('googlemail.com')) {
    return trimmed.replace(/\s+/g, '');
  }
  return trimmed;
}

function resolvePortSecure(port: number, requestedSecure: boolean): boolean {
  if (port === 465) return true;
  if (port === 587 || port === 25 || port === 2525) return false;
  return requestedSecure;
}

function formatFriendlySmtpError(err: unknown, host: string, port: number): string {
  const raw = err instanceof Error ? err.message : String(err || 'SMTP delivery error');
  const lower = raw.toLowerCase();
  const isGmail = host.toLowerCase().includes('gmail.com') || host.toLowerCase().includes('googlemail.com');

  if (lower.includes('535') || lower.includes('invalid login') || lower.includes('badcredentials') || lower.includes('username and password not accepted')) {
    if (isGmail) {
      return 'Gmail rejected login (535). Regular Gmail password will not work — generate a 16-character Google App Password (Google Account → Security → 2-Step Verification → App Passwords) and paste it in SMTP Password.';
    }
    return `SMTP authentication failed (535). Please double-check your SMTP Username and Password/App Password. (${raw.slice(0, 140)})`;
  }
  if (lower.includes('missing credentials')) {
    return 'SMTP Password is missing. Enter your SMTP / App Password and click "Save Email Settings" first.';
  }
  if (lower.includes('wrong version number') || lower.includes('ssl routines') || lower.includes('eproto')) {
    return `SSL/TLS handshake mismatch on ${host}:${port}. Use Port 465 with SSL/TLS checked, or Port 587 with SSL/TLS unchecked (STARTTLS).`;
  }
  if (lower.includes('etimedout') || lower.includes('timeout') || lower.includes('greeting never received')) {
    return `Connection timed out connecting to ${host}:${port}. Try Port 465 (SSL/TLS) or Port 587 (STARTTLS) and verify the SMTP hostname.`;
  }
  if (lower.includes('enotfound') || lower.includes('eai_again')) {
    return `SMTP host "${host}" could not be found. Check spelling (e.g. smtp.gmail.com, smtp.office365.com, smtp.zoho.in).`;
  }
  if (lower.includes('econnrefused')) {
    return `Connection refused by ${host}:${port}. Verify the SMTP port (usually 587 or 465).`;
  }
  return raw.slice(0, 300);
}

function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveEmailKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(payload: string): string {
  if (!payload) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveEmailKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

function isUnsafeSmtpHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean === '0.0.0.0' ||
    clean === '::1' ||
    clean === '::' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return true;
  }
  const normalized = clean.startsWith('::ffff:') ? clean.slice(7) : clean;
  const ipType = net.isIP(normalized);
  if (ipType === 4) {
    const [a, b] = normalized.split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipType === 6) {
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized === '::1') {
      return true;
    }
  }
  return false;
}

function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(trimmed) && trimmed.length <= 180;
}

function sanitizeHeaderText(input: string, maxLen = 200): string {
  return String(input || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface EffectiveSmtpConfig {
  usingEnv: boolean;
  isEnabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  hasPassword: boolean;
  passwordNeedsReentry: boolean;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  updatedAt?: string;
}

function getEffectiveSmtpConfig(): EffectiveSmtpConfig {
  const envHost = (process.env.SMTP_HOST || '').trim();
  const envUser = (process.env.SMTP_USER || '').trim();
  const envPass = normalizeSmtpPassword(process.env.SMTP_PASS || '', envHost);
  if (envHost && envUser && envPass) {
    const envPort = Number(process.env.SMTP_PORT || 587) || 587;
    const envSecure = resolvePortSecure(
      envPort,
      String(process.env.SMTP_SECURE || '').toLowerCase() === 'true'
    );
    return {
      usingEnv: true,
      isEnabled: true,
      host: envHost,
      port: envPort,
      secure: envSecure,
      user: envUser,
      pass: envPass,
      hasPassword: true,
      passwordNeedsReentry: false,
      fromName: (process.env.SMTP_FROM_NAME || 'M/s Gulshan Kumar').trim(),
      fromEmail: (process.env.SMTP_FROM_EMAIL || envUser).trim(),
      replyTo: (process.env.SMTP_FROM_EMAIL || envUser).trim(),
    };
  }

  const row = db.prepare(`SELECT * FROM email_settings WHERE id = 1`).get() as
    | {
        smtp_host: string;
        smtp_port: number;
        smtp_secure: number;
        smtp_user: string;
        smtp_pass_enc: string;
        from_name: string;
        from_email: string;
        reply_to: string;
        is_enabled: number;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return {
      usingEnv: false,
      isEnabled: false,
      host: '',
      port: 587,
      secure: false,
      user: '',
      pass: '',
      hasPassword: false,
      passwordNeedsReentry: false,
      fromName: 'M/s Gulshan Kumar',
      fromEmail: '',
      replyTo: '',
    };
  }

  const rawEnc = row.smtp_pass_enc || '';
  const decrypted = decryptSecret(rawEnc);
  const port = Number(row.smtp_port) || 587;
  const host = (row.smtp_host || '').trim();
  const secure = resolvePortSecure(port, Boolean(row.smtp_secure));
  return {
    usingEnv: false,
    isEnabled: Boolean(row.is_enabled),
    host,
    port,
    secure,
    user: (row.smtp_user || '').trim(),
    pass: normalizeSmtpPassword(decrypted, host),
    hasPassword: Boolean(rawEnc && decrypted),
    passwordNeedsReentry: Boolean(rawEnc && !decrypted),
    fromName: row.from_name || 'M/s Gulshan Kumar',
    fromEmail: (row.from_email || row.smtp_user || '').trim(),
    replyTo: (row.reply_to || '').trim(),
    updatedAt: row.updated_at,
  };
}

function buildBrandedHtmlEmail(params: {
  companyName: string;
  companyAddress?: string;
  vendorCode?: string;
  senderName: string;
  senderEmail?: string;
  senderRole: string;
  toList?: string[];
  ccList?: string[];
  locationName?: string;
  subject: string;
  body: string;
  signature?: string;
  attachments?: Array<{ filename: string; sizeBytes?: number }>;
  refCode?: string;
}): string {
  const safeCompany = escapeHtml(params.companyName || 'M/s Gulshan Kumar');
  const safeAddress = params.companyAddress ? escapeHtml(params.companyAddress) : '';
  const safeVendor = params.vendorCode ? escapeHtml(params.vendorCode) : '';
  const safeSender = escapeHtml(params.senderName);
  const safeSenderEmail = params.senderEmail ? escapeHtml(params.senderEmail) : '';
  const safeRole = escapeHtml(params.senderRole);
  const safeLoc = params.locationName ? escapeHtml(params.locationName) : '';
  const safeTo = params.toList && params.toList.length > 0 ? escapeHtml(params.toList.join(', ')) : '';
  const safeCc = params.ccList && params.ccList.length > 0 ? escapeHtml(params.ccList.join(', ')) : '';
  const trimmedSubject = (params.subject || '').trim();
  const safeSubject = trimmedSubject ? escapeHtml(trimmedSubject) : '';
  const safeRef = escapeHtml(params.refCode || `SL-${Date.now().toString(36).toUpperCase().slice(-6)}`);

  const trimmedBody = (params.body || '').trim();
  const bodyParagraphs = trimmedBody
    ? trimmedBody
        .split(/\r?\n\s*\r?\n/)
        .map((p) => `<p style="margin:0 0 14px 0;">${escapeHtml(p).replace(/\r?\n/g, '<br />')}</p>`)
        .join('')
    : '<p style="margin:0 0 14px 0;color:#475569;">Please find the enclosed document(s) for your reference.</p>';

  const trimmedSig = (params.signature || '').trim();
  const sigLines = trimmedSig ? trimmedSig.split(/\r?\n/) : [];
  const safeSigHtml = sigLines.length
    ? sigLines
        .map((line, idx) =>
          idx === 0
            ? `<div style="font-weight:700;color:#0f172a;font-size:13.5px;margin-bottom:2px;">${escapeHtml(line)}</div>`
            : `<div style="color:#475569;font-size:12.5px;line-height:1.55;">${escapeHtml(line)}</div>`
        )
        .join('')
    : '';

  const attList = params.attachments || [];
  const attachmentsHtml =
    attList.length > 0
      ? `<tr>
          <td style="padding:0 28px 20px 28px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">
              <tr>
                <td style="padding:12px 16px;">
                  <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;margin-bottom:8px;">
                    Enclosed Documents (${attList.length})
                  </div>
                  ${attList
                    .map(
                      (a) =>
                        `<div style="font-size:12.5px;color:#0f172a;padding:3px 0;font-family:Consolas,Menlo,monospace;">&bull; ${escapeHtml(
                          a.filename
                        )}${a.sizeBytes ? ` <span style="color:#64748b;">(${escapeHtml(formatByteSize(a.sizeBytes))})</span>` : ''}</div>`
                    )
                    .join('')}
                </td>
              </tr>
            </table>
          </td>
        </tr>`
      : '';

  const ts = new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:28px 16px;background:#f1f5f9;font-family:'Segoe UI',Roboto,Arial,Helvetica,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(15,23,42,0.06);">
      <!-- Executive Top Dual-Tone Accent Bar -->
      <tr>
        <td style="padding:0;font-size:0;line-height:0;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td width="72%" style="height:5px;background:#0b4ea2;font-size:0;line-height:0;">&nbsp;</td>
              <td width="28%" style="height:5px;background:#d32f2f;font-size:0;line-height:0;">&nbsp;</td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Corporate Letterhead -->
      <tr>
        <td style="padding:22px 28px 18px 28px;border-bottom:1px solid #e2e8f0;background:#ffffff;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td valign="top">
                <div style="font-size:19px;font-weight:700;color:#0b4ea2;letter-spacing:-0.01em;">${safeCompany}</div>
                <div style="font-size:11.5px;color:#d32f2f;font-weight:600;margin-top:3px;letter-spacing:0.04em;text-transform:uppercase;">
                  Contractor Management System &nbsp;&bull;&nbsp; Trust &bull; Service &bull; Growth
                </div>
                ${safeAddress ? `<div style="font-size:11.5px;color:#64748b;margin-top:4px;">${safeAddress}</div>` : ''}
              </td>
              <td valign="top" align="right" style="white-space:nowrap;">
                <div style="display:inline-block;padding:4px 10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:4px;font-size:11px;font-weight:600;color:#334155;font-family:Consolas,Menlo,monospace;">
                  REF: ${safeRef}
                </div>
                <div style="font-size:11px;color:#64748b;margin-top:6px;">${escapeHtml(ts)}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Subject & Formal Correspondence Metadata -->
      <tr>
        <td style="padding:18px 28px 16px 28px;background:#f8fafc;border-bottom:1px solid #e2e8f0;">
          ${
            safeSubject
              ? `<div style="font-size:17px;font-weight:700;color:#0f172a;line-height:1.35;margin-bottom:10px;">
            ${safeSubject}
          </div>`
              : ''
          }
          <table width="100%" cellpadding="0" cellspacing="0" style="font-size:12.5px;color:#475569;line-height:1.55;">
            <tr>
              <td style="width:78px;font-weight:600;color:#64748b;vertical-align:top;">From:</td>
              <td style="color:#0f172a;">
                <strong>${safeSender}</strong> (${safeRole})${safeSenderEmail ? ` &lt;${safeSenderEmail}&gt;` : ''}
              </td>
            </tr>
            ${
              safeTo
                ? `<tr>
                    <td style="width:78px;font-weight:600;color:#64748b;vertical-align:top;">To:</td>
                    <td style="color:#1e293b;">${safeTo}</td>
                  </tr>`
                : ''
            }
            ${
              safeCc
                ? `<tr>
                    <td style="width:78px;font-weight:600;color:#64748b;vertical-align:top;">CC:</td>
                    <td style="color:#334155;">${safeCc}</td>
                  </tr>`
                : ''
            }
            ${
              safeLoc
                ? `<tr>
                    <td style="width:78px;font-weight:600;color:#64748b;vertical-align:top;">Site / Unit:</td>
                    <td style="color:#0f4c81;font-weight:600;">${safeLoc}</td>
                  </tr>`
                : ''
            }
          </table>
        </td>
      </tr>

      <!-- Main Executive Message Body -->
      <tr>
        <td style="padding:26px 28px 18px 28px;font-size:14.5px;line-height:1.72;color:#1e293b;">
          ${bodyParagraphs}
        </td>
      </tr>

      <!-- Attachments Summary (if any) -->
      ${attachmentsHtml}

      <!-- Formal Signature Block -->
      ${
        safeSigHtml
          ? `<tr>
              <td style="padding:6px 28px 26px 28px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-left:3px solid #0f4c81;padding:4px 0 4px 14px;">
                      ${safeSigHtml}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`
          : ''
      }

      <!-- Official Footer & Confidentiality Disclaimer -->
      <tr>
        <td style="padding:16px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.55;color:#64748b;">
          <div style="font-weight:600;color:#334155;margin-bottom:4px;">
            ${safeCompany}${safeVendor ? ` &middot; Vendor Code: ${safeVendor}` : ''}
          </div>
          <div>
            This communication and any accompanying documents are confidential and intended solely for the designated recipient(s).
            If you have received this message in error, please notify the sender immediately and delete it from your system.
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function deliverViaSmtp(params: {
  cfg: EffectiveSmtpConfig;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  signature?: string;
  senderName: string;
  senderEmail?: string;
  senderRole: string;
  locationId?: number | null;
  locationName?: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType?: string; sizeBytes?: number }>;
  refCode?: string;
}): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  const { cfg } = params;
  if (!cfg.isEnabled || !cfg.host || !cfg.fromEmail) {
    return { ok: false, error: 'SMTP_NOT_CONFIGURED' };
  }
  if (cfg.user && !cfg.pass) {
    return {
      ok: false,
      error: cfg.passwordNeedsReentry
        ? 'Saved SMTP password could not be decrypted after key change. Please re-enter your SMTP / App Password in Email Settings and click Save.'
        : 'SMTP Password is missing. Enter your SMTP / App Password in Email Settings and click Save.',
    };
  }
  if (isUnsafeSmtpHost(cfg.host)) {
    return { ok: false, error: 'SMTP host is blocked by security policy (private or loopback address).' };
  }

  const companyRow = (
    params.locationId
      ? db
          .prepare(
            `SELECT company_name, company_address, iocl_vendor_code
             FROM statutory_configs
             WHERE location_id = ? OR location_id IS NULL
             ORDER BY CASE WHEN location_id = ? THEN 0 ELSE 1 END
             LIMIT 1`
          )
          .get(params.locationId, params.locationId)
      : db
          .prepare(`SELECT company_name, company_address, iocl_vendor_code FROM statutory_configs WHERE location_id IS NULL LIMIT 1`)
          .get()
  ) as { company_name?: string; company_address?: string; iocl_vendor_code?: string } | undefined;

  const companyName = (companyRow?.company_name || cfg.fromName || 'M/s Gulshan Kumar').trim();
  const companyAddress = (companyRow?.company_address || '').trim();
  const vendorCode = (companyRow?.iocl_vendor_code || '').trim();

  const effectiveSecure = resolvePortSecure(cfg.port, cfg.secure);

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: effectiveSecure,
    requireTLS: !effectiveSecure && cfg.port === 587,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 25000,
    tls: {
      minVersion: 'TLSv1.2',
    },
  });

  const cleanCc = (params.cc || []).filter((em) => isValidEmail(em));
  const trimmedSignature = (params.signature || '').trim();
  const attList = params.attachments || [];

  const cleanSubject = (params.subject || '').trim() ? sanitizeHeaderText(params.subject, 200) : '';
  const plainParts: string[] = [
    `${companyName}`,
    ...(cleanSubject ? [`Subject: ${cleanSubject}`] : []),
    `From: ${params.senderName} (${params.senderRole})${params.locationName ? ` | Location: ${params.locationName}` : ''}`,
    `------------------------------------------------------------`,
    '',
    (params.body || '').trim() || 'Please find the enclosed document(s) for your reference.',
  ];
  if (attList.length > 0) {
    plainParts.push('', `Attachments (${attList.length}):`);
    for (const a of attList) {
      plainParts.push(`- ${a.filename}${a.sizeBytes ? ` (${formatByteSize(a.sizeBytes)})` : ''}`);
    }
  }
  if (trimmedSignature) {
    plainParts.push('', '--', trimmedSignature);
  }
  const plainTextBody = plainParts.join('\n');

  try {
    const info = await transporter.sendMail({
      from: `"${sanitizeHeaderText(cfg.fromName || companyName, 100)}" <${cfg.fromEmail}>`,
      to: params.to.join(', '),
      cc: cleanCc.length > 0 ? cleanCc.join(', ') : undefined,
      replyTo: cfg.replyTo && isValidEmail(cfg.replyTo) ? cfg.replyTo : params.senderEmail && isValidEmail(params.senderEmail) ? params.senderEmail : undefined,
      subject: cleanSubject,
      text: plainTextBody,
      html: buildBrandedHtmlEmail({
        companyName,
        companyAddress,
        vendorCode,
        senderName: params.senderName,
        senderEmail: params.senderEmail,
        senderRole: params.senderRole,
        toList: params.to,
        ccList: cleanCc,
        locationName: params.locationName,
        subject: params.subject,
        body: params.body,
        signature: trimmedSignature,
        attachments: attList.map((a) => ({ filename: a.filename, sizeBytes: a.sizeBytes })),
        refCode: params.refCode,
      }),
      attachments:
        attList.length > 0
          ? attList.map((a) => ({
              filename: sanitizeHeaderText(a.filename, 140),
              content: a.content,
              contentType: a.contentType,
            }))
          : undefined,
    });
    return { ok: true, messageId: String(info.messageId || '') };
  } catch (err: unknown) {
    return { ok: false, error: formatFriendlySmtpError(err, cfg.host, cfg.port) };
  }
}

// ==================== RATION FILES MODULE ====================

emailAndRationRouter.get('/ration-files', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const params: unknown[] = [];
  let scopeClause = '1=1';

  if (user.role === 'manager') {
    scopeClause = buildWorkOrderScopeSql(user, 'rf.contract_id', params);
  }

  if (req.query.location_id) {
    scopeClause += ' AND rf.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    scopeClause += ' AND rf.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  if (req.query.file_month) {
    scopeClause += ' AND rf.file_month = ?';
    params.push(Number(req.query.file_month));
  }
  if (req.query.file_year) {
    scopeClause += ' AND rf.file_year = ?';
    params.push(Number(req.query.file_year));
  }

  const files = db
    .prepare(
      `SELECT rf.id, rf.location_id, rf.contract_id, rf.file_month, rf.file_year,
              rf.file_category, rf.file_id, rf.remarks, rf.status, rf.uploaded_by, rf.uploaded_at,
              l.name as location_name,
              c.work_order_number,
              f.original_name, f.size_bytes, f.mime_type,
              u.full_name as uploaded_by_name,
              v.full_name as verified_by_name
       FROM ration_files rf
       JOIN locations l ON l.id = rf.location_id
       LEFT JOIN contracts c ON c.id = rf.contract_id
       JOIN files f ON f.id = rf.file_id
       LEFT JOIN users u ON u.id = rf.uploaded_by
       LEFT JOIN users v ON v.id = rf.verified_by
       WHERE rf.is_deleted = 0 AND f.is_deleted = 0 AND ${scopeClause}
       ORDER BY rf.file_year DESC, rf.file_month DESC, rf.uploaded_at DESC`
    )
    .all(...params);

  res.json({ files });
});

emailAndRationRouter.post(
  '/ration-files',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    const {
      location_id,
      contract_id = '',
      file_month,
      file_year,
      file_category = 'Ration Bill / Voucher',
      remarks = '',
    } = req.body ?? {};

    if (!req.file) {
      res.status(400).json({ error: 'Please select a Ration file (PDF, Excel, CSV, or Image) to upload.' });
      return;
    }
    let locId = Number(location_id);
    const conId = contract_id ? Number(contract_id) : null;
    const monthNum = Number(file_month);
    const yearNum = Number(file_year);
    if (req.user!.role !== 'admin') {
      if (!conId || !canAccessContract(req.user!, conId)) {
        res.status(403).json({ error: 'Not authorized: select one of your assigned Work Orders.' });
        return;
      }
      locId = resolveContractLocationId(conId) ?? locId;
    } else if (conId && !locId) {
      locId = resolveContractLocationId(conId) ?? locId;
    }
    if (!locId || !monthNum || monthNum < 1 || monthNum > 12 || !yearNum || yearNum < 2000 || yearNum > 2100) {
      res.status(400).json({ error: 'Valid location/work order, month (1-12), and year are required.' });
      return;
    }

    try {
      const savedFile = savePrivateFile({
        file: req.file,
        module: 'ration_file',
        uploadedBy: req.user!.id,
        locationId: locId,
        contractId: conId,
      });

      const info = db
        .prepare(
          `INSERT INTO ration_files (location_id, contract_id, file_month, file_year, file_category, file_id, remarks, status, uploaded_by, is_deleted)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Uploaded', ?, 0)`
        )
        .run(
          locId,
          conId,
          monthNum,
          yearNum,
          String(file_category).trim().slice(0, 80) || 'Ration Bill / Voucher',
          savedFile.id,
          String(remarks).trim().slice(0, 500),
          req.user!.id
        );

      logActivity(
        req.user,
        'RATION_FILE_UPLOADED',
        'Ration Files',
        info.lastInsertRowid,
        `Uploaded ${savedFile.original_name} (${file_category}) for ${monthNum}/${yearNum}`
      );
      res.status(201).json({ id: info.lastInsertRowid, file_id: savedFile.id });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload Ration file' });
    }
  }
);

emailAndRationRouter.patch(
  '/ration-files/:id/verify',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT id, file_category FROM ration_files WHERE id = ? AND is_deleted = 0`).get(id) as
      | { id: number; file_category: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Ration file record not found' });
      return;
    }
    db.prepare(`UPDATE ration_files SET status = 'Verified', verified_by = ? WHERE id = ?`).run(req.user!.id, id);
    logActivity(req.user, 'RATION_FILE_VERIFIED', 'Ration Files', id, `Verified Ration file #${id} (${existing.file_category})`);
    res.json({ ok: true });
  }
);

// ==================== EMAIL SETTINGS (ADMIN ONLY) ====================

emailAndRationRouter.get('/email/settings', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  const cfg = getEffectiveSmtpConfig();
  res.json({
    settings: {
      using_env: cfg.usingEnv,
      using_ephemeral_key: !cfg.usingEnv && !hasConfiguredEncryptionKey() && !fs.existsSync(LOCAL_KEY_FILE),
      is_enabled: cfg.isEnabled,
      smtp_host: cfg.host,
      smtp_port: cfg.port,
      smtp_secure: cfg.secure,
      smtp_user: cfg.user,
      has_password: cfg.hasPassword,
      password_needs_reentry: cfg.passwordNeedsReentry,
      from_name: cfg.fromName,
      from_email: cfg.fromEmail,
      reply_to: cfg.replyTo,
      updated_at: cfg.updatedAt || null,
    },
  });
});

emailAndRationRouter.put('/email/settings', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const {
    smtp_host = '',
    smtp_port = 587,
    smtp_secure = false,
    smtp_user = '',
    smtp_password = '',
    from_name = 'M/s Gulshan Kumar',
    from_email = '',
    reply_to = '',
    is_enabled = false,
  } = req.body ?? {};

  const cleanHost = String(smtp_host)
    .trim()
    .replace(/^(?:smtps?|https?):\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();
  const cleanPort = Number(smtp_port) || 587;
  const cleanUser = String(smtp_user).trim();
  const rawFromEmail = String(from_email).trim().toLowerCase();
  // Smart default: if From Email is blank and SMTP Username is a valid email, use it automatically
  const cleanFromEmail = rawFromEmail || (isValidEmail(cleanUser) ? cleanUser.toLowerCase() : '');
  const cleanReplyTo = String(reply_to).trim().toLowerCase();
  const enabledFlag = Boolean(is_enabled);
  const resolvedSecure = resolvePortSecure(cleanPort, Boolean(smtp_secure));

  if (cleanPort < 1 || cleanPort > 65535) {
    res.status(400).json({ error: 'SMTP port must be between 1 and 65535.' });
    return;
  }
  if (cleanHost && isUnsafeSmtpHost(cleanHost)) {
    res.status(400).json({ error: 'SMTP host cannot be a loopback, localhost, or private network address.' });
    return;
  }
  if (cleanFromEmail && !isValidEmail(cleanFromEmail)) {
    res.status(400).json({ error: 'Please enter a valid Sender From Email address.' });
    return;
  }
  if (cleanReplyTo && !isValidEmail(cleanReplyTo)) {
    res.status(400).json({ error: 'Please enter a valid Reply-To Email address.' });
    return;
  }
  if (enabledFlag && (!cleanHost || !cleanFromEmail)) {
    res.status(400).json({ error: 'SMTP Host and From Email (or email-format SMTP Username) are required to enable live email delivery.' });
    return;
  }

  const current = db.prepare(`SELECT smtp_pass_enc FROM email_settings WHERE id = 1`).get() as
    | { smtp_pass_enc: string }
    | undefined;
  const normalizedInputPass =
    typeof smtp_password === 'string' && smtp_password.trim().length > 0
      ? normalizeSmtpPassword(smtp_password, cleanHost)
      : '';
  const existingDecrypted = current?.smtp_pass_enc ? decryptSecret(current.smtp_pass_enc) : '';
  const newPassEnc = normalizedInputPass
    ? encryptSecret(normalizedInputPass)
    : existingDecrypted
    ? current?.smtp_pass_enc || ''
    : '';

  if (enabledFlag && cleanUser && !newPassEnc) {
    res.status(400).json({
      error:
        current?.smtp_pass_enc && !existingDecrypted
          ? 'Saved SMTP password could not be decrypted. Please re-enter your SMTP / App Password and click Save.'
          : 'Please enter your SMTP Password / App Password before enabling live email delivery.',
    });
    return;
  }

  db.prepare(
    `UPDATE email_settings
     SET smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_user = ?, smtp_pass_enc = ?,
         from_name = ?, from_email = ?, reply_to = ?, is_enabled = ?,
         updated_by = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    cleanHost,
    cleanPort,
    resolvedSecure ? 1 : 0,
    cleanUser,
    newPassEnc,
    sanitizeHeaderText(String(from_name || 'M/s Gulshan Kumar'), 100),
    cleanFromEmail,
    cleanReplyTo,
    enabledFlag ? 1 : 0,
    req.user!.id
  );
  checkpointDatabase();

  logActivity(
    req.user,
    'EMAIL_SETTINGS_UPDATED',
    'Email System',
    1,
    `Updated SMTP settings (${cleanHost || 'unconfigured'}:${cleanPort}, secure=${resolvedSecure}, enabled=${enabledFlag})`
  );
  res.json({ ok: true, resolved_secure: resolvedSecure, from_email: cleanFromEmail });
});

emailAndRationRouter.post('/email/settings/test', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const targetEmail = String(req.body?.test_email || req.user!.email || '').trim().toLowerCase();
  if (!isValidEmail(targetEmail)) {
    res.status(400).json({ error: 'Please enter a valid test recipient email address.' });
    return;
  }
  const cfg = getEffectiveSmtpConfig();
  if (!cfg.isEnabled || !cfg.host || !cfg.fromEmail) {
    res.status(400).json({ error: 'Save and enable your SMTP Host and From Email settings before running a test.' });
    return;
  }

  const subject = 'M/s Gulshan Kumar — SMTP Configuration Test';
  const body = `This is a live SMTP verification email sent by ${req.user!.full_name} from M/s Gulshan Kumar — Contractor Management System.\n\nHost: ${cfg.host}:${cfg.port}\nTimestamp: ${new Date().toLocaleString('en-IN')}`;
  const result = await deliverViaSmtp({
    cfg,
    to: [targetEmail],
    subject,
    body,
    senderName: req.user!.full_name,
    senderRole: 'Admin',
  });

  db.prepare(
    `INSERT INTO email_logs (
       sender_id, sender_name, sender_role, sender_email, location_id, location_name, recipient_scope,
       recipient_emails, recipient_names, cc_emails, cc_names, subject, body, signature_text,
       attachment_name, folder, status, provider_message_id, error_message, sent_at
     ) VALUES (?, ?, ?, ?, NULL, '', 'SMTP Test', ?, ?, '', '', ?, ?, '', '', 'sent', ?, ?, ?, ?)`
  ).run(
    req.user!.id,
    req.user!.full_name,
    req.user!.role,
    req.user!.email || '',
    targetEmail,
    targetEmail,
    subject,
    body,
    result.ok ? 'Sent' : 'Failed',
    result.ok ? result.messageId : '',
    result.ok ? '' : result.error,
    result.ok ? sqliteNowUtc() : null
  );
  checkpointDatabase();

  if (!result.ok) {
    res.status(400).json({ error: `SMTP test failed: ${result.error}` });
    return;
  }
  logActivity(req.user, 'EMAIL_TEST_SENT', 'Email System', 1, `Sent SMTP test email to ${targetEmail}`);
  res.json({ ok: true, message: `Test email delivered to ${targetEmail} (Message ID: ${result.messageId || 'OK'}).` });
});

// ==================== EMAIL RECIPIENTS, SEND & HISTORY ====================

interface RecipientRecord {
  id: number;
  full_name: string;
  email: string;
  role: 'admin' | 'manager' | 'staff';
  sub_role: string;
  location_ids: number[];
  location_names: string[];
}

function getAuthorizedRecipients(user: NonNullable<AuthedRequest['user']>): {
  recipients: RecipientRecord[];
  locations: Array<{ id: number; name: string }>;
} {
  if (user.role === 'admin') {
    const locations = db
      .prepare(`SELECT id, name FROM locations WHERE is_active = 1 AND is_deleted = 0 ORDER BY name`)
      .all() as Array<{ id: number; name: string }>;

    const users = db
      .prepare(
        `SELECT u.id, u.full_name, u.email, u.role, u.sub_role, u.worker_id,
                w.location_id as worker_location_id,
                wl.name as worker_location_name
         FROM users u
         LEFT JOIN workers w ON w.id = u.worker_id
         LEFT JOIN locations wl ON wl.id = w.location_id
         WHERE u.is_active = 1 AND u.email IS NOT NULL AND TRIM(u.email) != ''
         ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.full_name`
      )
      .all() as Array<{
      id: number;
      full_name: string;
      email: string;
      role: 'admin' | 'manager' | 'staff';
      sub_role: string;
      worker_id: number | null;
      worker_location_id: number | null;
      worker_location_name: string | null;
    }>;

    const mgrLinks = db
      .prepare(
        `SELECT lm.manager_id, lm.location_id, l.name as location_name
         FROM location_managers lm
         JOIN locations l ON l.id = lm.location_id`
      )
      .all() as Array<{ manager_id: number; location_id: number; location_name: string }>;

    const mgrMap = new Map<number, { ids: number[]; names: string[] }>();
    for (const row of mgrLinks) {
      const entry = mgrMap.get(row.manager_id) || { ids: [], names: [] };
      entry.ids.push(row.location_id);
      entry.names.push(row.location_name);
      mgrMap.set(row.manager_id, entry);
    }

    const recipients: RecipientRecord[] = users.map((u) => {
      if (u.role === 'manager') {
        const m = mgrMap.get(u.id);
        return {
          id: u.id,
          full_name: u.full_name,
          email: u.email,
          role: u.role,
          sub_role: u.sub_role || '',
          location_ids: m ? m.ids : [],
          location_names: m ? m.names : [],
        };
      }
      if (u.role === 'staff' && u.worker_location_id) {
        return {
          id: u.id,
          full_name: u.full_name,
          email: u.email,
          role: u.role,
          sub_role: u.sub_role || '',
          location_ids: [u.worker_location_id],
          location_names: u.worker_location_name ? [u.worker_location_name] : [],
        };
      }
      return {
        id: u.id,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        sub_role: u.sub_role || '',
        location_ids: [],
        location_names: [],
      };
    });

    return { recipients, locations };
  }

  // Manager / Site Staff: strictly Admin accounts + Staff/Workers assigned to THIS user's Work Orders
  const assignedWoIds = getUserWorkOrderIds(user.id);
  const assignedLocIds = getManagerLocationIds(user.id);
  const locations =
    assignedLocIds.length > 0
      ? (db
          .prepare(
            `SELECT id, name FROM locations WHERE is_deleted = 0 AND id IN (${assignedLocIds.map(() => '?').join(',')}) ORDER BY name`
          )
          .all(...assignedLocIds) as Array<{ id: number; name: string }>)
      : [];

  const admins = db
    .prepare(
      `SELECT id, full_name, email, role, sub_role
       FROM users
       WHERE role = 'admin' AND is_active = 1 AND email IS NOT NULL AND TRIM(email) != ''
       ORDER BY full_name`
    )
    .all() as Array<{ id: number; full_name: string; email: string; role: 'admin'; sub_role: string }>;

  const recipientsMap = new Map<number, RecipientRecord>();
  for (const a of admins) {
    recipientsMap.set(a.id, {
      id: a.id,
      full_name: a.full_name,
      email: a.email,
      role: 'admin',
      sub_role: a.sub_role || 'Super Admin',
      location_ids: [],
      location_names: ['All Locations'],
    });
  }

  if (assignedWoIds.length > 0) {
    const woPlaceholders = assignedWoIds.map(() => '?').join(',');

    // Co-assigned team members on the SAME assigned Work Orders only
    const siteStaffRows = db
      .prepare(
        `SELECT DISTINCT u.id, u.full_name, u.email, u.role, u.sub_role, c.location_id, l.name as location_name
         FROM work_order_assignments woa
         JOIN users u ON u.id = woa.user_id
         JOIN contracts c ON c.id = woa.contract_id
         JOIN locations l ON l.id = c.location_id
         WHERE woa.contract_id IN (${woPlaceholders})
           AND woa.status = 'Active'
           AND c.is_deleted = 0
           AND u.is_active = 1
           AND u.id != ?
           AND u.email IS NOT NULL AND TRIM(u.email) != ''
         ORDER BY u.full_name`
      )
      .all(...assignedWoIds, user.id) as Array<{
      id: number;
      full_name: string;
      email: string;
      role: 'manager';
      sub_role: string;
      location_id: number;
      location_name: string;
    }>;

    for (const r of siteStaffRows) {
      const existing = recipientsMap.get(r.id);
      if (existing) {
        if (!existing.location_ids.includes(r.location_id)) {
          existing.location_ids.push(r.location_id);
          existing.location_names.push(r.location_name);
        }
      } else {
        recipientsMap.set(r.id, {
          id: r.id,
          full_name: r.full_name,
          email: r.email,
          role: 'manager',
          sub_role: r.sub_role || '',
          location_ids: [r.location_id],
          location_names: [r.location_name],
        });
      }
    }

    // Workers / Staff accounts belonging to THIS user's assigned Work Orders only
    const siteWorkerUsers = db
      .prepare(
        `SELECT u.id, u.full_name, u.email, u.role, u.sub_role, w.location_id, l.name as location_name
         FROM users u
         JOIN workers w ON w.id = u.worker_id
         JOIN locations l ON l.id = w.location_id
         WHERE w.contract_id IN (${woPlaceholders})
           AND w.is_deleted = 0
           AND u.is_active = 1
           AND u.email IS NOT NULL AND TRIM(u.email) != ''
         ORDER BY u.full_name`
      )
      .all(...assignedWoIds) as Array<{
      id: number;
      full_name: string;
      email: string;
      role: 'staff';
      sub_role: string;
      location_id: number;
      location_name: string;
    }>;

    for (const w of siteWorkerUsers) {
      if (!recipientsMap.has(w.id)) {
        recipientsMap.set(w.id, {
          id: w.id,
          full_name: w.full_name,
          email: w.email,
          role: 'staff',
          sub_role: w.sub_role || 'Worker / Employee',
          location_ids: [w.location_id],
          location_names: [w.location_name],
        });
      }
    }
  }

  return { recipients: Array.from(recipientsMap.values()), locations };
}

emailAndRationRouter.get('/email/recipients', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const { recipients, locations } = getAuthorizedRecipients(req.user!);
  const cfg = getEffectiveSmtpConfig();
  const companyRow = db
    .prepare(`SELECT company_name, company_address FROM statutory_configs WHERE location_id IS NULL LIMIT 1`)
    .get() as { company_name?: string; company_address?: string } | undefined;
  res.json({
    recipients,
    locations,
    smtp_configured: Boolean(cfg.isEnabled && cfg.host && cfg.fromEmail),
    smtp_from_email: cfg.fromEmail || '',
    company_name: (companyRow?.company_name || cfg.fromName || 'M/s Gulshan Kumar').trim(),
    company_address: (companyRow?.company_address || '').trim(),
  });
});

function parseNumericIdList(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
      }
    } catch {
      return Array.from(
        new Set(
          raw
            .split(',')
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n > 0)
        )
      );
    }
  }
  return [];
}

function parseRawEmailAddresses(raw: unknown): { emails: string[]; invalid?: string } {
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) return { emails: [] };
  const emails: string[] = [];
  for (const piece of str.split(/[,;\n]+/)) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    // Support both plain emails ("user@domain.com") and display format ("Name <user@domain.com>")
    const angleMatch = trimmed.match(/<\s*([^<>\s]+)\s*>$/);
    const em = (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
    if (!isValidEmail(em)) {
      return { emails: [], invalid: trimmed.slice(0, 120) };
    }
    if (!emails.includes(em)) {
      emails.push(em);
    }
  }
  return { emails };
}

function parseJsonNumberArray(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function getEmailTokens(csv: string | null | undefined): string[] {
  if (!csv) return [];
  return csv
    .split(/[,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function getDefaultSignatureForUser(user: NonNullable<AuthedRequest['user']>): string {
  const companyRow = db
    .prepare(`SELECT company_name FROM statutory_configs WHERE location_id IS NULL LIMIT 1`)
    .get() as { company_name?: string } | undefined;
  const emailCfg = db.prepare(`SELECT from_name FROM email_settings WHERE id = 1`).get() as
    | { from_name?: string }
    | undefined;
  const company = (companyRow?.company_name || emailCfg?.from_name || 'M/s Gulshan Kumar').trim();
  const title =
    user.role === 'admin'
      ? user.sub_role || 'Owner / Admin'
      : user.sub_role || (user.role === 'manager' ? 'Site Staff / Manager' : 'Worker');
  const lines = ['Best regards,', user.full_name, `${title} | ${company}`];
  if (user.email) lines.push(user.email);
  return lines.join('\n');
}

function resolveToAndCcRecipients(
  user: NonNullable<AuthedRequest['user']>,
  body: Record<string, unknown>
):
  | {
      ok: true;
      toEmails: string[];
      toNames: string[];
      toUserIds: number[];
      ccEmails: string[];
      ccNames: string[];
      ccUserIds: number[];
    }
  | { ok: false; status: number; error: string } {
  const toSelectedIds = parseNumericIdList(body?.recipient_user_ids);
  const ccSelectedIds = parseNumericIdList(body?.cc_user_ids);

  const parsedCustomTo = parseRawEmailAddresses(body?.custom_emails);
  if (parsedCustomTo.invalid) {
    return { ok: false, status: 400, error: `Invalid To email address: ${parsedCustomTo.invalid}` };
  }
  const parsedCustomCc = parseRawEmailAddresses(body?.custom_cc_emails);
  if (parsedCustomCc.invalid) {
    return { ok: false, status: 400, error: `Invalid CC email address: ${parsedCustomCc.invalid}` };
  }

  const { recipients: allowedRecipients } = getAuthorizedRecipients(user);
  const allowedById = new Map<number, RecipientRecord>();
  const allowedByEmail = new Map<string, RecipientRecord>();
  for (const r of allowedRecipients) {
    allowedById.set(r.id, r);
    if (r.email) allowedByEmail.set(r.email.toLowerCase(), r);
  }

  // Also load saved email contacts visible to this user so they can send/CC any saved email ID
  const savedContacts = (
    user.role === 'admin'
      ? db.prepare(`SELECT id, name, email FROM email_contacts WHERE is_deleted = 0`).all()
      : db
          .prepare(`SELECT id, name, email FROM email_contacts WHERE is_deleted = 0 AND (is_shared = 1 OR created_by = ?)`)
          .all(user.id)
  ) as Array<{ id: number; name: string; email: string }>;
  const savedByEmail = new Map<string, { id: number; name: string; email: string }>();
  for (const c of savedContacts) {
    if (c.email) savedByEmail.set(c.email.trim().toLowerCase(), c);
  }

  const toEmailSet = new Set<string>();
  const toNames: string[] = [];
  const toUserIds: number[] = [];

  for (const uid of toSelectedIds) {
    const rec = allowedById.get(uid);
    if (!rec) {
      return {
        ok: false,
        status: 403,
        error: 'One or more selected To recipients are outside your assigned location permissions.',
      };
    }
    if (!isValidEmail(rec.email)) continue;
    const em = rec.email.toLowerCase();
    if (!toEmailSet.has(em)) {
      toEmailSet.add(em);
      toNames.push(`${rec.full_name} <${rec.email}>`);
    }
    if (!toUserIds.includes(rec.id)) toUserIds.push(rec.id);
  }

  for (const em of parsedCustomTo.emails) {
    const matched = allowedByEmail.get(em);
    const savedContact = savedByEmail.get(em);
    if (!matched && !savedContact && user.role !== 'admin') {
      return {
        ok: false,
        status: 403,
        error: `External email (${em}) is not in your directory or Saved Mail IDs. Save it in Saved Mail IDs first or ask Admin.`,
      };
    }
    if (!toEmailSet.has(em)) {
      toEmailSet.add(em);
      if (matched) {
        toNames.push(`${matched.full_name} <${matched.email}>`);
      } else if (savedContact && savedContact.name) {
        toNames.push(`${savedContact.name} <${savedContact.email}>`);
      } else {
        toNames.push(em);
      }
    }
    if (matched && !toUserIds.includes(matched.id)) {
      toUserIds.push(matched.id);
    }
  }

  const ccEmailSet = new Set<string>();
  const ccNames: string[] = [];
  const ccUserIds: number[] = [];

  for (const uid of ccSelectedIds) {
    const rec = allowedById.get(uid);
    if (!rec) {
      return {
        ok: false,
        status: 403,
        error: 'One or more selected CC recipients are outside your assigned location permissions.',
      };
    }
    if (!isValidEmail(rec.email)) continue;
    const em = rec.email.toLowerCase();
    if (toEmailSet.has(em)) continue; // Avoid duplicating a To recipient in CC
    if (!ccEmailSet.has(em)) {
      ccEmailSet.add(em);
      ccNames.push(`${rec.full_name} <${rec.email}>`);
    }
    if (!ccUserIds.includes(rec.id)) ccUserIds.push(rec.id);
  }

  for (const em of parsedCustomCc.emails) {
    const matched = allowedByEmail.get(em);
    const savedContact = savedByEmail.get(em);
    if (!matched && !savedContact && user.role !== 'admin') {
      return {
        ok: false,
        status: 403,
        error: `External CC email (${em}) is not in your directory or Saved Mail IDs. Save it in Saved Mail IDs first or ask Admin.`,
      };
    }
    if (toEmailSet.has(em)) continue;
    if (!ccEmailSet.has(em)) {
      ccEmailSet.add(em);
      if (matched) {
        ccNames.push(`${matched.full_name} <${matched.email}>`);
      } else if (savedContact && savedContact.name) {
        ccNames.push(`${savedContact.name} <${savedContact.email}>`);
      } else {
        ccNames.push(em);
      }
    }
    if (matched && !ccUserIds.includes(matched.id)) {
      ccUserIds.push(matched.id);
    }
  }

  return {
    ok: true,
    toEmails: Array.from(toEmailSet),
    toNames,
    toUserIds,
    ccEmails: Array.from(ccEmailSet),
    ccNames,
    ccUserIds,
  };
}

// ==================== SAVED EMAIL CONTACTS (ADDRESS BOOK — SINGLE & BULK) ====================

function parseBulkContactEntries(rawText: string): {
  entries: Array<{ name: string; email: string }>;
  invalid: string[];
} {
  const tokens = rawText
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const entries: Array<{ name: string; email: string }> = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const token of tokens) {
    // Support formats: "Name <email@domain.com>" or "<email@domain.com>" or "email@domain.com"
    const angleMatch = token.match(/^(.*?)<\s*([^<>\s]+)\s*>$/);
    let name = '';
    let email = '';
    if (angleMatch) {
      name = sanitizeHeaderText(angleMatch[1].replace(/^["']|["']$/g, '').trim(), 100);
      email = angleMatch[2].trim().toLowerCase();
    } else {
      // Also support "Name - email@domain.com" or plain email
      const emailPartMatch = token.match(/([^\s<>]+@[^\s<>]+\.[^\s<>]+)/);
      if (emailPartMatch) {
        email = emailPartMatch[1].trim().toLowerCase();
        const leading = token.slice(0, emailPartMatch.index).replace(/[-–:|()[\]"]+$/g, '').trim();
        if (leading && leading.length <= 100) {
          name = sanitizeHeaderText(leading, 100);
        }
      } else {
        email = token.toLowerCase();
      }
    }

    if (!isValidEmail(email)) {
      invalid.push(token.slice(0, 120));
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    entries.push({ name, email });
  }

  return { entries, invalid };
}

emailAndRationRouter.get('/email/contacts', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const rows = (
    user.role === 'admin'
      ? db
          .prepare(
            `SELECT id, name, email, organization, group_label, notes, created_by, is_shared, created_at, updated_at
             FROM email_contacts
             WHERE is_deleted = 0
             ORDER BY LOWER(group_label) ASC, LOWER(CASE WHEN name != '' THEN name ELSE email END) ASC`
          )
          .all()
      : db
          .prepare(
            `SELECT id, name, email, organization, group_label, notes, created_by, is_shared, created_at, updated_at
             FROM email_contacts
             WHERE is_deleted = 0 AND (is_shared = 1 OR created_by = ?)
             ORDER BY LOWER(group_label) ASC, LOWER(CASE WHEN name != '' THEN name ELSE email END) ASC`
          )
          .all(user.id)
  ) as Array<Record<string, unknown>>;

  res.json({ contacts: rows });
});

emailAndRationRouter.post('/email/contacts', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const groupLabel = sanitizeHeaderText(String(body.group_label || 'General').trim() || 'General', 60);
  const organization = sanitizeHeaderText(String(body.organization || '').trim(), 120);
  const notes = String(body.notes || '').trim().slice(0, 400);
  const isShared = body.is_shared === false || body.is_shared === 0 ? 0 : 1;

  const bulkText = typeof body.emails_bulk === 'string' ? body.emails_bulk.trim() : '';

  const toInsert: Array<{ name: string; email: string; organization: string; group_label: string; notes: string }> = [];

  if (bulkText) {
    const parsed = parseBulkContactEntries(bulkText);
    if (parsed.invalid.length > 0) {
      res.status(400).json({
        error: `Invalid email address(es): ${parsed.invalid.slice(0, 5).join(', ')}${parsed.invalid.length > 5 ? '...' : ''}`,
      });
      return;
    }
    if (parsed.entries.length === 0) {
      res.status(400).json({ error: 'Please enter at least one valid email address to save.' });
      return;
    }
    if (parsed.entries.length > 250) {
      res.status(400).json({ error: 'You can bulk-save up to 250 email addresses at once.' });
      return;
    }
    for (const entry of parsed.entries) {
      toInsert.push({
        name: entry.name,
        email: entry.email,
        organization,
        group_label: groupLabel,
        notes,
      });
    }
  } else {
    const singleEmail = String(body.email || '').trim().toLowerCase();
    const singleName = sanitizeHeaderText(String(body.name || '').trim(), 100);
    if (!isValidEmail(singleEmail)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    const emailDupMatches = findTableDuplicates({
      table: 'email_contacts',
      column: 'email',
      value: singleEmail,
      selectCols: ['name', 'organization', 'group_label'],
      formatDetails: (r) => [String(r.name || ''), String(r.organization || ''), String(r.group_label || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Email System',
        entityLabel: 'Email Contact',
        fieldLabel: 'Email Address',
        attemptedValue: singleEmail,
        matches: emailDupMatches,
      })
    ) {
      return;
    }
    if (singleName) {
      const contactNameMatches = findTableDuplicates({
        table: 'email_contacts',
        column: 'name',
        value: singleName,
        selectCols: ['email', 'organization'],
        formatDetails: (r) => [String(r.email || ''), String(r.organization || '')].filter(Boolean).join(' · '),
      });
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Email System',
          entityLabel: 'Email Contact',
          fieldLabel: 'Contact Name',
          attemptedValue: singleName,
          matches: contactNameMatches,
        })
      ) {
        return;
      }
    }
    toInsert.push({
      name: singleName,
      email: singleEmail,
      organization,
      group_label: groupLabel,
      notes,
    });
  }

  const existingRows = (
    user.role === 'admin'
      ? db.prepare(`SELECT id, LOWER(email) AS email FROM email_contacts WHERE is_deleted = 0`).all()
      : db
          .prepare(
            `SELECT id, LOWER(email) AS email FROM email_contacts WHERE is_deleted = 0 AND (is_shared = 1 OR created_by = ?)`
          )
          .all(user.id)
  ) as Array<{ id: number; email: string }>;
  const activeEmails = new Set(existingRows.map((r) => r.email));

  const insertStmt = db.prepare(
    `INSERT INTO email_contacts (name, email, organization, group_label, notes, created_by, is_shared, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  );

  const insertedIds: number[] = [];
  let skippedCount = 0;

  const allowAdminSingleOverride = !bulkText && isAdminDuplicateOverrideAuthorized(req);

  const tx = db.transaction(() => {
    for (const item of toInsert) {
      if (!allowAdminSingleOverride && activeEmails.has(item.email)) {
        skippedCount += 1;
        continue;
      }
      const info = insertStmt.run(
        item.name,
        item.email,
        item.organization,
        item.group_label,
        item.notes,
        user.id,
        isShared
      );
      insertedIds.push(Number(info.lastInsertRowid));
      activeEmails.add(item.email);
    }
  });
  tx();

  if (insertedIds.length > 0) {
    checkpointDatabase();
    logActivity(
      user,
      'EMAIL_CONTACT_SAVED',
      'Email System',
      insertedIds[0],
      `Saved ${insertedIds.length} email ID(s) to Saved Mail IDs${skippedCount > 0 ? ` (${skippedCount} duplicate skipped)` : ''}`
    );
  }

  res.status(201).json({
    ok: true,
    added_count: insertedIds.length,
    skipped_count: skippedCount,
    ids: insertedIds,
  });
});

emailAndRationRouter.put('/email/contacts/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const contactId = Number(req.params.id);
  if (!Number.isInteger(contactId) || contactId <= 0) {
    res.status(400).json({ error: 'Invalid contact ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, email, created_by FROM email_contacts WHERE id = ? AND is_deleted = 0`)
    .get(contactId) as { id: number; email: string; created_by: number | null } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Saved email contact not found.' });
    return;
  }
  if (user.role !== 'admin' && existing.created_by !== user.id) {
    res.status(403).json({ error: 'You can only edit email IDs that you added.' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const nextEmail = String(body.email || '').trim().toLowerCase();
  if (!isValidEmail(nextEmail)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }

  const nextName = sanitizeHeaderText(String(body.name || '').trim(), 100);
  const editEmailDupMatches = findTableDuplicates({
    table: 'email_contacts',
    column: 'email',
    value: nextEmail,
    excludeId: contactId,
    selectCols: ['name', 'organization'],
    formatDetails: (r) => [String(r.name || ''), String(r.organization || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Email System',
      entityLabel: 'Email Contact',
      fieldLabel: 'Email Address',
      attemptedValue: nextEmail,
      matches: editEmailDupMatches,
    })
  ) {
    return;
  }
  if (nextName) {
    const editNameDupMatches = findTableDuplicates({
      table: 'email_contacts',
      column: 'name',
      value: nextName,
      excludeId: contactId,
      selectCols: ['email', 'organization'],
      formatDetails: (r) => [String(r.email || ''), String(r.organization || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Email System',
        entityLabel: 'Email Contact',
        fieldLabel: 'Contact Name',
        attemptedValue: nextName,
        matches: editNameDupMatches,
      })
    ) {
      return;
    }
  }

  const nextOrg = sanitizeHeaderText(String(body.organization || '').trim(), 120);
  const nextGroup = sanitizeHeaderText(String(body.group_label || 'General').trim() || 'General', 60);
  const nextNotes = String(body.notes || '').trim().slice(0, 400);
  const nextShared = body.is_shared === false || body.is_shared === 0 ? 0 : 1;

  db.prepare(
    `UPDATE email_contacts
     SET name = ?, email = ?, organization = ?, group_label = ?, notes = ?, is_shared = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextName, nextEmail, nextOrg, nextGroup, nextNotes, nextShared, contactId);

  checkpointDatabase();
  logActivity(user, 'EMAIL_CONTACT_UPDATED', 'Email System', contactId, `Updated saved email contact (${nextEmail})`);
  res.json({ ok: true, id: contactId });
});

emailAndRationRouter.delete('/email/contacts/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const contactId = Number(req.params.id);
  if (!Number.isInteger(contactId) || contactId <= 0) {
    res.status(400).json({ error: 'Invalid contact ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, email, created_by FROM email_contacts WHERE id = ? AND is_deleted = 0`)
    .get(contactId) as { id: number; email: string; created_by: number | null } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Saved email contact not found.' });
    return;
  }
  if (user.role !== 'admin' && existing.created_by !== user.id) {
    res.status(403).json({ error: 'You can only delete email IDs that you added.' });
    return;
  }

  db.prepare(
    `UPDATE email_contacts
     SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Deleted from Saved Mail IDs'
     WHERE id = ?`
  ).run(user.id, contactId);

  checkpointDatabase();
  logActivity(user, 'EMAIL_CONTACT_DELETED', 'Email System', contactId, `Removed saved email contact (${existing.email})`);
  res.json({ ok: true });
});

// ==================== EMAIL SIGNATURE (PER-USER) ====================

emailAndRationRouter.get('/email/signature', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const row = db
    .prepare(`SELECT user_id, signature_text, is_enabled, updated_at FROM email_signatures WHERE user_id = ?`)
    .get(user.id) as
    | { user_id: number; signature_text: string; is_enabled: number; updated_at: string }
    | undefined;
  const defaultSignature = getDefaultSignatureForUser(user);

  res.json({
    signature: {
      signature_text: row ? row.signature_text : defaultSignature,
      is_enabled: row ? Boolean(row.is_enabled) : true,
      updated_at: row?.updated_at || null,
      is_saved: Boolean(row),
    },
    default_signature: defaultSignature,
  });
});

emailAndRationRouter.put('/email/signature', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const rawSig = typeof req.body?.signature_text === 'string' ? req.body.signature_text.trim() : '';
  const isEnabled = req.body?.is_enabled === undefined ? true : Boolean(req.body.is_enabled);

  if (rawSig.length > 1500) {
    res.status(400).json({ error: 'Email signature cannot exceed 1,500 characters.' });
    return;
  }

  db.prepare(
    `INSERT INTO email_signatures (user_id, signature_text, is_enabled, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       signature_text = excluded.signature_text,
       is_enabled = excluded.is_enabled,
       updated_at = datetime('now')`
  ).run(user.id, rawSig, isEnabled ? 1 : 0);

  checkpointDatabase();
  logActivity(user, 'EMAIL_SIGNATURE_UPDATED', 'Email System', user.id, `Updated email signature (enabled=${isEnabled})`);

  const updated = db
    .prepare(`SELECT signature_text, is_enabled, updated_at FROM email_signatures WHERE user_id = ?`)
    .get(user.id) as { signature_text: string; is_enabled: number; updated_at: string };

  res.json({
    ok: true,
    signature: {
      signature_text: updated.signature_text,
      is_enabled: Boolean(updated.is_enabled),
      updated_at: updated.updated_at,
      is_saved: true,
    },
  });
});

// ==================== EMAIL INBOX ====================

interface EmailLogDbRow {
  id: number;
  sender_id: number;
  sender_name: string;
  sender_role: string;
  sender_email: string;
  location_id: number | null;
  location_name: string;
  recipient_scope: string;
  recipient_emails: string;
  recipient_names: string;
  cc_emails: string;
  cc_names: string;
  subject: string;
  body: string;
  signature_text: string;
  attachment_name: string;
  attachments_json: string;
  folder: string;
  status: string;
  provider_message_id: string;
  error_message: string;
  read_by_json: string;
  inbox_deleted_by_json: string;
  recipient_user_ids_json: string;
  cc_user_ids_json: string;
  sent_at: string | null;
  created_at: string;
  updated_at: string | null;
}

function getUserInboxMatch(row: EmailLogDbRow, user: NonNullable<AuthedRequest['user']>): 'to' | 'cc' | null {
  const userEmail = (user.email || '').trim().toLowerCase();
  const toIds = parseJsonNumberArray(row.recipient_user_ids_json);
  const ccIds = parseJsonNumberArray(row.cc_user_ids_json);
  const toTokens = getEmailTokens(row.recipient_emails);
  const ccTokens = getEmailTokens(row.cc_emails);

  if (toIds.includes(user.id) || (userEmail && toTokens.includes(userEmail))) {
    return 'to';
  }
  if (ccIds.includes(user.id) || (userEmail && ccTokens.includes(userEmail))) {
    return 'cc';
  }
  return null;
}

function serializeEmailRow(row: EmailLogDbRow) {
  const { read_by_json: _r, inbox_deleted_by_json: _d, ...rest } = row;
  return {
    ...rest,
    attachments: parseStoredAttachments(row.attachments_json),
  };
}

function collectAndPersistAttachments(params: {
  req: AuthedRequest;
  user: NonNullable<AuthedRequest['user']>;
  locationId: number | null;
  locationName: string;
}): { ok: true; attachments: StoredAttachmentMeta[]; buffers: Array<{ filename: string; content: Buffer; contentType?: string; sizeBytes?: number }> } | { ok: false; status: number; error: string } {
  const { req, user, locationId, locationName } = params;
  const existingIds = parseExistingAttachmentIds(req.body?.existing_attachment_ids);
  const uploadedFiles = extractUploadedFiles(req);

  if (existingIds.length + uploadedFiles.length > 15) {
    return { ok: false, status: 400, error: 'A maximum of 15 files can be attached to a single email.' };
  }

  const totalBytes = uploadedFiles.reduce((sum, f) => sum + (f.size || 0), 0);
  if (totalBytes > 40 * 1024 * 1024) {
    return { ok: false, status: 400, error: 'Total newly uploaded attachment size cannot exceed 40 MB.' };
  }

  const storedMeta: StoredAttachmentMeta[] = [];
  const buffers: Array<{ filename: string; content: Buffer; contentType?: string; sizeBytes?: number }> = [];

  for (const fileId of existingIds) {
    const authFile = resolveAuthorizedFile(fileId, user);
    if ('error' in authFile) {
      return { ok: false, status: authFile.status, error: authFile.error };
    }
    storedMeta.push({
      file_id: authFile.record.id,
      filename: authFile.record.original_name,
      mime_type: authFile.record.mime_type,
      size_bytes: authFile.record.size_bytes,
    });
    buffers.push({
      filename: authFile.record.original_name,
      content: fs.readFileSync(authFile.diskPath),
      contentType: authFile.record.mime_type,
      sizeBytes: authFile.record.size_bytes,
    });
  }

  for (const file of uploadedFiles) {
    try {
      const saved = savePrivateFile({
        file,
        module: 'email_attachment',
        uploadedBy: user.id,
        locationId,
        locationLabel: locationName,
      });
      storedMeta.push({
        file_id: saved.id,
        filename: saved.original_name,
        mime_type: saved.mime_type,
        size_bytes: saved.size_bytes,
      });
      buffers.push({
        filename: saved.original_name,
        content: file.buffer,
        contentType: saved.mime_type,
        sizeBytes: saved.size_bytes,
      });
    } catch (err: unknown) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : `Failed to attach file "${file.originalname}"`,
      };
    }
  }

  return { ok: true, attachments: storedMeta, buffers };
}

emailAndRationRouter.get('/email/inbox', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const scopeAll = user.role === 'admin' && String(req.query.scope || '') === 'all';

  const rows = db
    .prepare(
      `SELECT id, sender_id, sender_name, sender_role, sender_email, location_id, location_name,
              recipient_scope, recipient_emails, recipient_names, cc_emails, cc_names,
              subject, body, signature_text, attachment_name, attachments_json, folder, status,
              provider_message_id, error_message, read_by_json, inbox_deleted_by_json,
              recipient_user_ids_json, cc_user_ids_json, sent_at, created_at, updated_at
       FROM email_logs
       WHERE folder = 'sent' AND is_deleted = 0
       ORDER BY COALESCE(sent_at, created_at) DESC, id DESC
       LIMIT 350`
    )
    .all() as EmailLogDbRow[];

  const messages: Array<
    ReturnType<typeof serializeEmailRow> & {
      is_read: boolean;
      recipient_match: 'to' | 'cc' | 'admin_view';
    }
  > = [];
  let unreadCount = 0;

  for (const row of rows) {
    const deletedBy = parseJsonNumberArray(row.inbox_deleted_by_json);
    if (deletedBy.includes(user.id)) continue;

    const match = getUserInboxMatch(row, user);
    if (!match && !scopeAll) continue;
    const readBy = parseJsonNumberArray(row.read_by_json);
    const isRead = readBy.includes(user.id);
    if (!isRead && match) unreadCount += 1;

    messages.push({
      ...serializeEmailRow(row),
      is_read: isRead,
      recipient_match: match || 'admin_view',
    });
  }

  res.json({ messages, unread_count: unreadCount });
});

emailAndRationRouter.post('/email/inbox/:id/read', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Invalid email ID.' });
    return;
  }

  const row = db
    .prepare(`SELECT * FROM email_logs WHERE id = ? AND folder = 'sent' AND is_deleted = 0`)
    .get(logId) as EmailLogDbRow | undefined;

  if (!row) {
    res.status(404).json({ error: 'Inbox email not found.' });
    return;
  }

  const match = getUserInboxMatch(row, user);
  if (!match && user.role !== 'admin' && row.sender_id !== user.id) {
    res.status(403).json({ error: 'You are not authorized to access this email.' });
    return;
  }

  const markRead = req.body?.read === undefined ? true : Boolean(req.body.read);
  const current = new Set(parseJsonNumberArray(row.read_by_json));
  if (markRead) {
    current.add(user.id);
  } else {
    current.delete(user.id);
  }

  db.prepare(`UPDATE email_logs SET read_by_json = ? WHERE id = ?`).run(
    JSON.stringify(Array.from(current)),
    logId
  );

  res.json({ ok: true, is_read: markRead });
});

emailAndRationRouter.delete('/email/inbox/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Invalid email ID.' });
    return;
  }

  const row = db
    .prepare(`SELECT * FROM email_logs WHERE id = ? AND folder = 'sent' AND is_deleted = 0`)
    .get(logId) as EmailLogDbRow | undefined;

  if (!row) {
    res.status(404).json({ error: 'Inbox email not found.' });
    return;
  }

  const match = getUserInboxMatch(row, user);
  if (!match && user.role !== 'admin') {
    res.status(403).json({ error: 'You are not authorized to remove this inbox email.' });
    return;
  }

  // Non-destructive per-user Inbox removal (preserves sender's Sent record and audit trail)
  const deletedBy = new Set(parseJsonNumberArray(row.inbox_deleted_by_json));
  deletedBy.add(user.id);
  db.prepare(`UPDATE email_logs SET inbox_deleted_by_json = ? WHERE id = ?`).run(
    JSON.stringify(Array.from(deletedBy)),
    logId
  );

  checkpointDatabase();
  logActivity(user, 'EMAIL_INBOX_DELETED', 'Email System', logId, `Removed email #${logId} from personal Inbox`);
  res.json({ ok: true });
});

// ==================== EMAIL OUTBOX (PENDING / QUEUED / FAILED) ====================

emailAndRationRouter.get('/email/outbox', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const clauses: string[] = ["folder = 'sent'", "status != 'Sent'", 'is_deleted = 0'];
  const params: unknown[] = [];

  if (user.role !== 'admin') {
    clauses.push('sender_id = ?');
    params.push(user.id);
  }

  const rows = db
    .prepare(
      `SELECT id, sender_id, sender_name, sender_role, sender_email, location_id, location_name,
              recipient_scope, recipient_emails, recipient_names, cc_emails, cc_names,
              subject, body, signature_text, attachment_name, attachments_json, folder, status,
              provider_message_id, error_message, read_by_json, inbox_deleted_by_json,
              recipient_user_ids_json, cc_user_ids_json, sent_at, created_at, updated_at
       FROM email_logs
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
       LIMIT 300`
    )
    .all(...params) as EmailLogDbRow[];

  res.json({ messages: rows.map(serializeEmailRow) });
});

emailAndRationRouter.post('/email/outbox/:id/retry', requireAuth, requireRole('admin', 'manager'), async (req: AuthedRequest, res) => {
  const user = req.user!;
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Invalid outbox email ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM email_logs WHERE id = ? AND folder = 'sent' AND is_deleted = 0`)
    .get(logId) as EmailLogDbRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Outbox email not found.' });
    return;
  }
  if (existing.sender_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'You can only retry sending your own outbox emails.' });
    return;
  }

  const cfg = getEffectiveSmtpConfig();
  if (!cfg.isEnabled || !cfg.host || !cfg.fromEmail) {
    res.status(400).json({ error: 'SMTP email delivery is not configured yet. Ask Admin to enable SMTP in Email Settings.' });
    return;
  }

  const toList = Array.from(
    new Set(
      existing.recipient_emails
        .split(/[,;\n]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => isValidEmail(s))
    )
  );
  const ccList = Array.from(
    new Set(
      (existing.cc_emails || '')
        .split(/[,;\n]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => isValidEmail(s) && !toList.includes(s))
    )
  );

  if (toList.length === 0) {
    res.status(400).json({ error: 'No valid recipient emails found on this outbox item.' });
    return;
  }

  const savedAtts = parseStoredAttachments(existing.attachments_json);
  const attBuffers = loadAttachmentBuffers(savedAtts);

  const delivery = await deliverViaSmtp({
    cfg,
    to: toList,
    cc: ccList,
    subject: existing.subject,
    body: existing.body,
    signature: existing.signature_text || undefined,
    senderName: existing.sender_name || user.full_name,
    senderEmail: existing.sender_email || user.email || '',
    senderRole: getFriendlySenderRole(existing.sender_role, existing.sender_id === user.id ? user.sub_role : undefined),
    locationId: existing.location_id,
    locationName: existing.location_name || undefined,
    attachments: attBuffers,
    refCode: `SL-MAIL-${String(logId).padStart(4, '0')}`,
  });

  if (delivery.ok) {
    db.prepare(
      `UPDATE email_logs
       SET status = 'Sent', provider_message_id = ?, error_message = '', sent_at = datetime('now'),
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(delivery.messageId, user.id, logId);
    checkpointDatabase();
    logActivity(
      user,
      'EMAIL_RESENT',
      'Email System',
      logId,
      `Delivered outbox email #${logId} to ${toList.length} recipient(s)${ccList.length ? ` + ${ccList.length} CC` : ''}`
    );
    res.json({ ok: true, status: 'Sent' });
    return;
  }

  db.prepare(`UPDATE email_logs SET status = 'Failed', error_message = ?, updated_at = datetime('now') WHERE id = ?`).run(
    delivery.error,
    logId
  );
  checkpointDatabase();
  res.status(400).json({ error: `Delivery failed: ${delivery.error}` });
});

emailAndRationRouter.delete('/email/outbox/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Invalid outbox email ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, sender_id, subject FROM email_logs WHERE id = ? AND folder = 'sent' AND status != 'Sent' AND is_deleted = 0`)
    .get(logId) as { id: number; sender_id: number; subject: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Outbox email not found.' });
    return;
  }
  if (existing.sender_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'You can only delete your own outbox emails.' });
    return;
  }

  db.prepare(
    `UPDATE email_logs
     SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Deleted from Outbox by user'
     WHERE id = ?`
  ).run(user.id, logId);
  checkpointDatabase();
  logActivity(user, 'EMAIL_OUTBOX_DELETED', 'Email System', logId, `Deleted outbox email #${logId} ("${existing.subject || 'Untitled'}")`);
  res.json({ ok: true });
});

// ==================== EMAIL DRAFTS (WITH MULTI-FILE ATTACHMENTS) ====================

emailAndRationRouter.get('/email/drafts', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const rows = db
    .prepare(
      `SELECT id, sender_id, sender_name, sender_role, sender_email, location_id, location_name,
              recipient_scope, recipient_emails, recipient_names, cc_emails, cc_names,
              subject, body, signature_text, attachment_name, attachments_json, folder, status,
              provider_message_id, error_message, read_by_json, inbox_deleted_by_json,
              recipient_user_ids_json, cc_user_ids_json, sent_at, created_at, updated_at
       FROM email_logs
       WHERE folder = 'draft' AND is_deleted = 0 AND sender_id = ?
       ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
       LIMIT 200`
    )
    .all(user.id) as EmailLogDbRow[];

  res.json({ drafts: rows.map(serializeEmailRow) });
});

emailAndRationRouter.post(
  '/email/drafts',
  requireAuth,
  requireRole('admin', 'manager'),
  emailMultiUpload,
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const rawSubject = String(req.body?.subject || '').trim();
    const rawBody = String(req.body?.body || '').trim();
    const rawLocationId = req.body?.location_id ? Number(req.body.location_id) : null;
    const rawSignature = typeof req.body?.signature_text === 'string' ? req.body.signature_text.trim().slice(0, 1500) : '';
    const recipientScope = String(req.body?.recipient_scope || 'Draft').trim().slice(0, 80);

    if (rawLocationId && !canAccessLocation(user, rawLocationId)) {
      res.status(403).json({ error: 'You are not authorized to save drafts for this location.' });
      return;
    }

    const resolved = resolveToAndCcRecipients(user, (req.body ?? {}) as Record<string, unknown>);
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    let locationName = '';
    if (rawLocationId) {
      const loc = db.prepare(`SELECT name FROM locations WHERE id = ?`).get(rawLocationId) as { name: string } | undefined;
      locationName = loc?.name || '';
    }

    const attResult = collectAndPersistAttachments({ req, user, locationId: rawLocationId, locationName });
    if (!attResult.ok) {
      res.status(attResult.status).json({ error: attResult.error });
      return;
    }

    if (
      !rawSubject &&
      !rawBody &&
      resolved.toEmails.length === 0 &&
      resolved.ccEmails.length === 0 &&
      attResult.attachments.length === 0
    ) {
      res.status(400).json({ error: 'Add a recipient, subject, message, or file before saving a draft.' });
      return;
    }

    const attachmentNames = attResult.attachments.map((a) => sanitizeHeaderText(a.filename, 140)).join(', ');

    const info = db
      .prepare(
        `INSERT INTO email_logs (
           sender_id, sender_name, sender_role, sender_email, location_id, location_name, recipient_scope,
           recipient_emails, recipient_names, cc_emails, cc_names, subject, body, signature_text,
           attachment_name, attachments_json, folder, status, provider_message_id, error_message,
           recipient_user_ids_json, cc_user_ids_json, updated_by, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'Draft', '', '', ?, ?, ?, datetime('now'))`
      )
      .run(
        user.id,
        user.full_name,
        user.role,
        user.email || '',
        rawLocationId,
        locationName,
        recipientScope,
        resolved.toEmails.join(', '),
        resolved.toNames.join('; '),
        resolved.ccEmails.join(', '),
        resolved.ccNames.join('; '),
        sanitizeHeaderText(rawSubject, 200),
        rawBody,
        rawSignature,
        attachmentNames,
        JSON.stringify(attResult.attachments),
        JSON.stringify(resolved.toUserIds),
        JSON.stringify(resolved.ccUserIds),
        user.id
      );

    checkpointDatabase();
    logActivity(
      user,
      'EMAIL_DRAFT_SAVED',
      'Email System',
      info.lastInsertRowid,
      `Saved email draft "${sanitizeHeaderText(rawSubject || '(No Subject)', 80)}"${
        attResult.attachments.length ? ` (${attResult.attachments.length} file(s))` : ''
      }`
    );
    res.status(201).json({ id: Number(info.lastInsertRowid), status: 'Draft', attachments: attResult.attachments });
  }
);

emailAndRationRouter.put(
  '/email/drafts/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  emailMultiUpload,
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const draftId = Number(req.params.id);
    if (!Number.isInteger(draftId) || draftId <= 0) {
      res.status(400).json({ error: 'Invalid draft ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, sender_id FROM email_logs WHERE id = ? AND folder = 'draft' AND is_deleted = 0`)
      .get(draftId) as { id: number; sender_id: number } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Draft not found.' });
      return;
    }
    if (existing.sender_id !== user.id) {
      res.status(403).json({ error: 'You can only edit your own email drafts.' });
      return;
    }

    const rawSubject = String(req.body?.subject || '').trim();
    const rawBody = String(req.body?.body || '').trim();
    const rawLocationId = req.body?.location_id ? Number(req.body.location_id) : null;
    const rawSignature = typeof req.body?.signature_text === 'string' ? req.body.signature_text.trim().slice(0, 1500) : '';
    const recipientScope = String(req.body?.recipient_scope || 'Draft').trim().slice(0, 80);

    if (rawLocationId && !canAccessLocation(user, rawLocationId)) {
      res.status(403).json({ error: 'You are not authorized to save drafts for this location.' });
      return;
    }

    const resolved = resolveToAndCcRecipients(user, (req.body ?? {}) as Record<string, unknown>);
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    let locationName = '';
    if (rawLocationId) {
      const loc = db.prepare(`SELECT name FROM locations WHERE id = ?`).get(rawLocationId) as { name: string } | undefined;
      locationName = loc?.name || '';
    }

    const attResult = collectAndPersistAttachments({ req, user, locationId: rawLocationId, locationName });
    if (!attResult.ok) {
      res.status(attResult.status).json({ error: attResult.error });
      return;
    }

    const attachmentNames = attResult.attachments.map((a) => sanitizeHeaderText(a.filename, 140)).join(', ');

    db.prepare(
      `UPDATE email_logs
       SET location_id = ?, location_name = ?, recipient_scope = ?,
           recipient_emails = ?, recipient_names = ?, cc_emails = ?, cc_names = ?,
           subject = ?, body = ?, signature_text = ?,
           attachment_name = ?, attachments_json = ?,
           recipient_user_ids_json = ?, cc_user_ids_json = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      rawLocationId,
      locationName,
      recipientScope,
      resolved.toEmails.join(', '),
      resolved.toNames.join('; '),
      resolved.ccEmails.join(', '),
      resolved.ccNames.join('; '),
      sanitizeHeaderText(rawSubject, 200),
      rawBody,
      rawSignature,
      attachmentNames,
      JSON.stringify(attResult.attachments),
      JSON.stringify(resolved.toUserIds),
      JSON.stringify(resolved.ccUserIds),
      user.id,
      draftId
    );

    checkpointDatabase();
    logActivity(user, 'EMAIL_DRAFT_UPDATED', 'Email System', draftId, `Updated email draft #${draftId}`);
    res.json({ ok: true, id: draftId, status: 'Draft', attachments: attResult.attachments });
  }
);

emailAndRationRouter.delete('/email/drafts/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const draftId = Number(req.params.id);
  if (!Number.isInteger(draftId) || draftId <= 0) {
    res.status(400).json({ error: 'Invalid draft ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, sender_id, subject FROM email_logs WHERE id = ? AND folder = 'draft' AND is_deleted = 0`)
    .get(draftId) as { id: number; sender_id: number; subject: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Draft not found.' });
    return;
  }
  if (existing.sender_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'You can only delete your own email drafts.' });
    return;
  }

  // Non-destructive soft delete preserves audit trail
  db.prepare(
    `UPDATE email_logs
     SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Draft discarded by user'
     WHERE id = ?`
  ).run(user.id, draftId);

  checkpointDatabase();
  logActivity(user, 'EMAIL_DRAFT_DELETED', 'Email System', draftId, `Archived draft #${draftId} ("${existing.subject || 'Untitled'}")`);
  res.json({ ok: true });
});

// ==================== EMAIL SEND (MULTI-FILE), SENT BOX, DELETE & BULK DELETE ====================

emailAndRationRouter.post(
  '/email/send',
  requireAuth,
  requireRole('admin', 'manager'),
  emailMultiUpload,
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const rawSubject = String(req.body?.subject || '').trim();
    const rawBody = String(req.body?.body || '').trim();
    const rawLocationId = req.body?.location_id ? Number(req.body.location_id) : null;
    const rawDraftId = req.body?.draft_id ? Number(req.body.draft_id) : null;
    const recipientScope = String(req.body?.recipient_scope || 'Selected Recipients').trim().slice(0, 80);

    if (rawLocationId && !canAccessLocation(user, rawLocationId)) {
      res.status(403).json({ error: 'You are not authorized to send emails for this location.' });
      return;
    }

    const resolved = resolveToAndCcRecipients(user, (req.body ?? {}) as Record<string, unknown>);
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    if (resolved.toEmails.length === 0) {
      res.status(400).json({ error: 'Please add at least one valid "To" recipient.' });
      return;
    }

    // Resolve signature
    const includeSigRaw = req.body?.include_signature;
    const includeSignature =
      includeSigRaw === undefined
        ? true
        : includeSigRaw === true || String(includeSigRaw).toLowerCase() === 'true' || String(includeSigRaw) === '1';

    let finalSignature = '';
    if (includeSignature) {
      if (typeof req.body?.signature_text === 'string') {
        finalSignature = req.body.signature_text.trim().slice(0, 1500);
      } else {
        const savedSig = db
          .prepare(`SELECT signature_text, is_enabled FROM email_signatures WHERE user_id = ?`)
          .get(user.id) as { signature_text: string; is_enabled: number } | undefined;
        if (savedSig && savedSig.is_enabled) {
          finalSignature = (savedSig.signature_text || '').trim().slice(0, 1500);
        }
      }
    }

    let locationName = '';
    if (rawLocationId) {
      const loc = db.prepare(`SELECT name FROM locations WHERE id = ?`).get(rawLocationId) as { name: string } | undefined;
      locationName = loc?.name || '';
    }

    const attResult = collectAndPersistAttachments({ req, user, locationId: rawLocationId, locationName });
    if (!attResult.ok) {
      res.status(attResult.status).json({ error: attResult.error });
      return;
    }

    if (!rawBody && attResult.attachments.length === 0) {
      res.status(400).json({ error: 'Please enter a message body or attach at least one file.' });
      return;
    }

    const cfg = getEffectiveSmtpConfig();
    const delivery = await deliverViaSmtp({
      cfg,
      to: resolved.toEmails,
      cc: resolved.ccEmails,
      subject: rawSubject,
      body: rawBody,
      signature: finalSignature || undefined,
      senderName: user.full_name,
      senderEmail: user.email || '',
      senderRole: getFriendlySenderRole(user.role, user.sub_role),
      locationId: rawLocationId,
      locationName: locationName || undefined,
      attachments: attResult.buffers,
      refCode: rawDraftId ? `SL-MAIL-${String(rawDraftId).padStart(4, '0')}` : undefined,
    });

    const finalStatus = delivery.ok
      ? 'Sent'
      : delivery.error === 'SMTP_NOT_CONFIGURED'
      ? 'Logged (SMTP Not Configured)'
      : 'Failed';
    const finalError = delivery.ok
      ? ''
      : delivery.error === 'SMTP_NOT_CONFIGURED'
      ? 'SMTP email server is not configured or enabled yet. Saved in Outbox — Admin can configure SMTP in Email Settings and click Send Now.'
      : delivery.error;

    const sentTimestamp = delivery.ok ? sqliteNowUtc() : null;
    const safeSubject = rawSubject ? sanitizeHeaderText(rawSubject, 200) : '';
    const safeAttachmentNames = attResult.attachments.map((a) => sanitizeHeaderText(a.filename, 140)).join(', ');
    const attachmentsJsonStr = JSON.stringify(attResult.attachments);

    let recordId: number;
    if (rawDraftId && Number.isInteger(rawDraftId) && rawDraftId > 0) {
      const draftRow = db
        .prepare(`SELECT id FROM email_logs WHERE id = ? AND folder = 'draft' AND sender_id = ? AND is_deleted = 0`)
        .get(rawDraftId, user.id) as { id: number } | undefined;

      if (draftRow) {
        db.prepare(
          `UPDATE email_logs
           SET sender_email = ?, location_id = ?, location_name = ?, recipient_scope = ?,
               recipient_emails = ?, recipient_names = ?, cc_emails = ?, cc_names = ?,
               subject = ?, body = ?, signature_text = ?, attachment_name = ?, attachments_json = ?,
               folder = 'sent', status = ?, provider_message_id = ?, error_message = ?,
               recipient_user_ids_json = ?, cc_user_ids_json = ?,
               sent_at = ?, updated_by = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          user.email || '',
          rawLocationId,
          locationName,
          recipientScope,
          resolved.toEmails.join(', '),
          resolved.toNames.join('; '),
          resolved.ccEmails.join(', '),
          resolved.ccNames.join('; '),
          safeSubject,
          rawBody,
          finalSignature,
          safeAttachmentNames,
          attachmentsJsonStr,
          finalStatus,
          delivery.ok ? delivery.messageId : '',
          finalError,
          JSON.stringify(resolved.toUserIds),
          JSON.stringify(resolved.ccUserIds),
          sentTimestamp,
          user.id,
          draftRow.id
        );
        recordId = draftRow.id;
      } else {
        const info = db
          .prepare(
            `INSERT INTO email_logs (
               sender_id, sender_name, sender_role, sender_email, location_id, location_name, recipient_scope,
               recipient_emails, recipient_names, cc_emails, cc_names, subject, body, signature_text,
               attachment_name, attachments_json, folder, status, provider_message_id, error_message,
               recipient_user_ids_json, cc_user_ids_json, sent_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            user.id,
            user.full_name,
            user.role,
            user.email || '',
            rawLocationId,
            locationName,
            recipientScope,
            resolved.toEmails.join(', '),
            resolved.toNames.join('; '),
            resolved.ccEmails.join(', '),
            resolved.ccNames.join('; '),
            safeSubject,
            rawBody,
            finalSignature,
            safeAttachmentNames,
            attachmentsJsonStr,
            finalStatus,
            delivery.ok ? delivery.messageId : '',
            finalError,
            JSON.stringify(resolved.toUserIds),
            JSON.stringify(resolved.ccUserIds),
            sentTimestamp
          );
        recordId = Number(info.lastInsertRowid);
      }
    } else {
      const info = db
        .prepare(
          `INSERT INTO email_logs (
             sender_id, sender_name, sender_role, sender_email, location_id, location_name, recipient_scope,
             recipient_emails, recipient_names, cc_emails, cc_names, subject, body, signature_text,
             attachment_name, attachments_json, folder, status, provider_message_id, error_message,
             recipient_user_ids_json, cc_user_ids_json, sent_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          user.id,
          user.full_name,
          user.role,
          user.email || '',
          rawLocationId,
          locationName,
          recipientScope,
          resolved.toEmails.join(', '),
          resolved.toNames.join('; '),
          resolved.ccEmails.join(', '),
          resolved.ccNames.join('; '),
          safeSubject,
          rawBody,
          finalSignature,
          safeAttachmentNames,
          attachmentsJsonStr,
          finalStatus,
          delivery.ok ? delivery.messageId : '',
          finalError,
          JSON.stringify(resolved.toUserIds),
          JSON.stringify(resolved.ccUserIds),
          sentTimestamp
        );
      recordId = Number(info.lastInsertRowid);
    }

    checkpointDatabase();

    const ccSummary = resolved.ccEmails.length > 0 ? ` + ${resolved.ccEmails.length} CC` : '';
    const attSummary = attResult.attachments.length > 0 ? ` (${attResult.attachments.length} file(s))` : '';
    logActivity(
      user,
      delivery.ok ? 'EMAIL_SENT' : 'EMAIL_LOGGED',
      'Email System',
      recordId,
      `[${finalStatus}] "${rawSubject ? sanitizeHeaderText(rawSubject, 90) : '(No Subject)'}" to ${resolved.toEmails.length} recipient(s)${ccSummary}${attSummary}`
    );

    res.status(201).json({
      id: recordId,
      status: finalStatus,
      recipient_count: resolved.toEmails.length,
      cc_count: resolved.ccEmails.length,
      attachment_count: attResult.attachments.length,
      error_message: finalError || undefined,
    });
  }
);

emailAndRationRouter.get('/email/history', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const clauses: string[] = ["folder = 'sent'", 'is_deleted = 0'];
  const params: unknown[] = [];

  if (user.role !== 'admin') {
    clauses.push('sender_id = ?');
    params.push(user.id);
  }
  if (req.query.status && String(req.query.status) !== 'All') {
    clauses.push('status = ?');
    params.push(String(req.query.status));
  }
  if (req.query.location_id) {
    clauses.push('location_id = ?');
    params.push(Number(req.query.location_id));
  }

  const rows = db
    .prepare(
      `SELECT id, sender_id, sender_name, sender_role, sender_email, location_id, location_name,
              recipient_scope, recipient_emails, recipient_names, cc_emails, cc_names,
              subject, body, signature_text, attachment_name, attachments_json, folder, status,
              provider_message_id, error_message, read_by_json, inbox_deleted_by_json,
              recipient_user_ids_json, cc_user_ids_json, sent_at, created_at, updated_at
       FROM email_logs
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(sent_at, created_at) DESC, id DESC
       LIMIT 300`
    )
    .all(...params) as EmailLogDbRow[];

  res.json({ logs: rows.map(serializeEmailRow) });
});

emailAndRationRouter.delete('/email/sent/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const logId = Number(req.params.id);
  if (!Number.isInteger(logId) || logId <= 0) {
    res.status(400).json({ error: 'Invalid sent email ID.' });
    return;
  }

  const existing = db
    .prepare(`SELECT id, sender_id, subject FROM email_logs WHERE id = ? AND folder = 'sent' AND is_deleted = 0`)
    .get(logId) as { id: number; sender_id: number; subject: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Sent email not found.' });
    return;
  }
  if (existing.sender_id !== user.id && user.role !== 'admin') {
    res.status(403).json({ error: 'You can only delete your own sent emails.' });
    return;
  }

  db.prepare(
    `UPDATE email_logs
     SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Deleted from Sent Box by user'
     WHERE id = ?`
  ).run(user.id, logId);
  checkpointDatabase();
  logActivity(user, 'EMAIL_SENT_DELETED', 'Email System', logId, `Deleted sent email #${logId} ("${existing.subject || 'Untitled'}")`);
  res.json({ ok: true });
});

emailAndRationRouter.post('/email/bulk-delete', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const folder = String(req.body?.folder || '').trim().toLowerCase();
  const ids = parseNumericIdList(req.body?.ids);

  if (!['inbox', 'outbox', 'sent', 'drafts'].includes(folder)) {
    res.status(400).json({ error: 'Invalid folder specified for delete.' });
    return;
  }
  if (ids.length === 0) {
    res.status(400).json({ error: 'Please select at least one email to delete.' });
    return;
  }

  let deletedCount = 0;
  for (const id of ids) {
    const row = db.prepare(`SELECT * FROM email_logs WHERE id = ? AND is_deleted = 0`).get(id) as EmailLogDbRow | undefined;
    if (!row) continue;

    if (folder === 'inbox') {
      if (row.folder !== 'sent') continue;
      const match = getUserInboxMatch(row, user);
      if (!match && user.role !== 'admin') continue;
      const deletedBy = new Set(parseJsonNumberArray(row.inbox_deleted_by_json));
      if (!deletedBy.has(user.id)) {
        deletedBy.add(user.id);
        db.prepare(`UPDATE email_logs SET inbox_deleted_by_json = ? WHERE id = ?`).run(
          JSON.stringify(Array.from(deletedBy)),
          id
        );
        deletedCount += 1;
      }
    } else if (folder === 'drafts') {
      if (row.folder !== 'draft') continue;
      if (row.sender_id !== user.id && user.role !== 'admin') continue;
      db.prepare(
        `UPDATE email_logs
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Draft bulk-deleted by user'
         WHERE id = ?`
      ).run(user.id, id);
      deletedCount += 1;
    } else if (folder === 'outbox') {
      if (row.folder !== 'sent' || row.status === 'Sent') continue;
      if (row.sender_id !== user.id && user.role !== 'admin') continue;
      db.prepare(
        `UPDATE email_logs
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Outbox email bulk-deleted by user'
         WHERE id = ?`
      ).run(user.id, id);
      deletedCount += 1;
    } else if (folder === 'sent') {
      if (row.folder !== 'sent') continue;
      if (row.sender_id !== user.id && user.role !== 'admin') continue;
      db.prepare(
        `UPDATE email_logs
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = 'Sent email bulk-deleted by user'
         WHERE id = ?`
      ).run(user.id, id);
      deletedCount += 1;
    }
  }

  checkpointDatabase();
  if (deletedCount > 0) {
    logActivity(user, 'EMAIL_BULK_DELETED', 'Email System', 0, `Removed ${deletedCount} email(s) from ${folder}`);
  }
  res.json({ ok: true, deleted_count: deletedCount });
});

emailAndRationRouter.post(
  '/email/history/:id/resend',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const logId = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM email_logs WHERE id = ? AND folder = 'sent' AND is_deleted = 0`)
      .get(logId) as EmailLogDbRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Sent email record not found.' });
      return;
    }

    const cfg = getEffectiveSmtpConfig();
    if (!cfg.isEnabled || !cfg.host || !cfg.fromEmail) {
      res.status(400).json({ error: 'Configure and enable SMTP in Email Settings before resending.' });
      return;
    }

    const toList = Array.from(
      new Set(
        existing.recipient_emails
          .split(/[,;\n]+/)
          .map((s) => s.trim().toLowerCase())
          .filter((s) => isValidEmail(s))
      )
    );

    const ccList = Array.from(
      new Set(
        (existing.cc_emails || '')
          .split(/[,;\n]+/)
          .map((s) => s.trim().toLowerCase())
          .filter((s) => isValidEmail(s) && !toList.includes(s))
      )
    );

    if (toList.length === 0) {
      res.status(400).json({ error: 'No valid recipient emails found on this record.' });
      return;
    }

    const savedAtts = parseStoredAttachments(existing.attachments_json);
    const attBuffers = loadAttachmentBuffers(savedAtts);

    const delivery = await deliverViaSmtp({
      cfg,
      to: toList,
      cc: ccList,
      subject: existing.subject,
      body: existing.body,
      signature: existing.signature_text || undefined,
      senderName: existing.sender_name || req.user!.full_name,
      senderEmail: existing.sender_email || req.user!.email || '',
      senderRole: getFriendlySenderRole(existing.sender_role),
      locationId: existing.location_id,
      locationName: existing.location_name || undefined,
      attachments: attBuffers,
      refCode: `SL-MAIL-${String(logId).padStart(4, '0')}`,
    });

    if (delivery.ok) {
      db.prepare(
        `UPDATE email_logs
         SET status = 'Sent', provider_message_id = ?, error_message = '', sent_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(delivery.messageId, logId);
      checkpointDatabase();
      logActivity(
        req.user,
        'EMAIL_RESENT',
        'Email System',
        logId,
        `Resent email #${logId} to ${toList.length} recipient(s)${ccList.length ? ` + ${ccList.length} CC` : ''}`
      );
      res.json({ ok: true, status: 'Sent' });
      return;
    }

    db.prepare(`UPDATE email_logs SET status = 'Failed', error_message = ?, updated_at = datetime('now') WHERE id = ?`).run(
      delivery.error,
      logId
    );
    checkpointDatabase();
    res.status(400).json({ error: `Resend failed: ${delivery.error}` });
  }
);
