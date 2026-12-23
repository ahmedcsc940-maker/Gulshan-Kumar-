import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  canAccessContract,
  canAccessWorkerRow,
  canViewFullBankDetails,
  generateNextStaffCode,
  hasGranularPermission,
  isSupervisorUser,
  logActivity,
  maskAadhaarNumber,
  requireAuth,
  requirePermission,
  requireRole,
  resolveContractLocationId,
  type AuthUser,
  type AuthedRequest,
} from '../auth.ts';
import { enforceNoDuplicateEntity } from '../duplicateGuard.ts';
import {
  decryptBankSecret,
  encryptBankSecret,
  extractAccountLast4,
  hashBankAccountNumber,
  isValidAccountNumber,
  isValidIfscCode,
  isValidUpiId,
  maskAccountNumber,
  maskUpiId,
  normalizeAccountNumber,
  normalizeIfscCode,
  normalizeUpiId,
} from '../bankCrypto.ts';
import { savePrivateFile } from '../fileStorage.ts';
import {
  evaluateWorkerDuplicateAgainstDb,
  upsertWorkerDuplicateReview,
} from '../workerDuplicateDetector.ts';

export const workerDocAiRouter = Router();

const VALID_DOC_TYPES = [
  'Aadhaar',
  'PAN',
  'Bank Passbook',
  'Cancelled Cheque',
  'Photograph',
  'Police Verification',
  'Medical Certificate',
  'Gate Pass',
  'UAN Card',
  'ESIC Card',
  'PMJJBY Enrolment',
  'PMSBY Enrolment',
  'Other',
] as const;

type ValidDocType = (typeof VALID_DOC_TYPES)[number];

const ALLOWED_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per file
    files: 8,
  },
});

// Ephemeral per-process signing key for short-lived masked tokens (Aadhaar / Bank)
// Tokens only live 45 minutes and are bound to the uploading user_id.
const TOKEN_SECRET = crypto.randomBytes(32);

function signScopedToken(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyScopedToken<T extends Record<string, unknown>>(token: unknown, expectedUserId: number): T | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & {
      uid?: number;
      exp?: number;
    };
    if (parsed.uid !== expectedUserId) return null;
    if (typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isValidMagicBytes(buf: Buffer | undefined, ext: string): boolean {
  if (!buf || buf.length < 4) return false;
  if (ext === '.pdf') return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  if (ext === '.jpg' || ext === '.jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === '.png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function mimeForExt(ext: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

function normalizeIsoDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Direct YYYY-MM-DD
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (y >= 1930 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (y >= 1930 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return '';
}

function normalizeIndianMobile(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length === 10) return digits;
  return String(raw || '').replace(/\s+/g, '').trim().slice(0, 15);
}

function normalizePan(raw: unknown): string {
  return String(raw || '')
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase()
    .slice(0, 10);
}

function isValidPan(pan: string): boolean {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan);
}

function normalizeDocType(raw: unknown): ValidDocType {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'Other';
  const exact = VALID_DOC_TYPES.find((t) => t.toLowerCase() === s);
  if (exact) return exact;
  if (s.includes('aadhaar') || s.includes('aadhar') || s.includes('uidai')) return 'Aadhaar';
  if (s === 'pan' || s.includes('pan card') || s.includes('permanent account')) return 'PAN';
  if (s.includes('passbook') || s.includes('bank statement') || s.includes('bank account')) return 'Bank Passbook';
  if (s.includes('cheque') || s.includes('check')) return 'Cancelled Cheque';
  if (s.includes('gate') && s.includes('pass')) return 'Gate Pass';
  if (s.includes('medical') || s.includes('fitness')) return 'Medical Certificate';
  if (s.includes('police') || s.includes('verification') || s.includes('pcc')) return 'Police Verification';
  if (s.includes('uan') || s.includes('epf') || s.includes('pf card')) return 'UAN Card';
  if (s.includes('esic') || s.includes('esi')) return 'ESIC Card';
  if (s.includes('pmjjby')) return 'PMJJBY Enrolment';
  if (s.includes('pmsby')) return 'PMSBY Enrolment';
  if (s.includes('photo')) return 'Photograph';
  return 'Other';
}

export interface DuplicateMatch {
  worker_id: number;
  staff_code: string;
  name: string;
  location_name: string;
  work_order_number: string | null;
  is_active: number;
  match_reasons: string[];
  severity: 'exact' | 'strong' | 'possible';
  can_access_in_scope: boolean;
}

function findDuplicateWorkers(
  user: AuthUser,
  criteria: {
    aadhaar_hash?: string;
    pan_number?: string;
    uan_number?: string;
    bank_account_hash?: string;
    mobile?: string;
    name?: string;
    date_of_birth?: string;
    exclude_worker_id?: number | null;
  }
): DuplicateMatch[] {
  const matches = new Map<
    number,
    {
      row: {
        id: number;
        staff_code: string;
        name: string;
        location_id: number;
        contract_id: number | null;
        location_name: string;
        work_order_number: string | null;
        is_active: number;
      };
      reasons: Set<string>;
      severity: 'exact' | 'strong' | 'possible';
    }
  >();

  const rankSeverity = (s: 'exact' | 'strong' | 'possible'): number =>
    s === 'exact' ? 3 : s === 'strong' ? 2 : 1;

  const addMatch = (
    row: {
      id: number;
      staff_code: string;
      name: string;
      location_id: number;
      contract_id: number | null;
      location_name: string;
      work_order_number: string | null;
      is_active: number;
    },
    reason: string,
    severity: 'exact' | 'strong' | 'possible'
  ) => {
    if (criteria.exclude_worker_id && row.id === criteria.exclude_worker_id) return;
    const existing = matches.get(row.id);
    if (existing) {
      existing.reasons.add(reason);
      if (rankSeverity(severity) > rankSeverity(existing.severity)) {
        existing.severity = severity;
      }
    } else {
      matches.set(row.id, { row, reasons: new Set([reason]), severity });
    }
  };

  const baseSelect = `
    SELECT w.id, w.staff_code, w.name, w.location_id, w.contract_id, w.is_active,
           l.name as location_name, c.work_order_number
    FROM workers w
    JOIN locations l ON l.id = w.location_id
    LEFT JOIN contracts c ON c.id = w.contract_id
  `;

  type WorkerMatchRow = {
    id: number;
    staff_code: string;
    name: string;
    location_id: number;
    contract_id: number | null;
    location_name: string;
    work_order_number: string | null;
    is_active: number;
  };

  if (criteria.aadhaar_hash) {
    const rows = db
      .prepare(`${baseSelect} WHERE w.is_deleted = 0 AND w.aadhaar_hash = ? AND w.aadhaar_hash != ''`)
      .all(criteria.aadhaar_hash) as WorkerMatchRow[];
    for (const r of rows) addMatch(r, 'Aadhaar Number already registered', 'exact');
  }

  const cleanPan = normalizePan(criteria.pan_number);
  if (cleanPan && cleanPan.length >= 10) {
    const rows = db
      .prepare(`${baseSelect} WHERE w.is_deleted = 0 AND UPPER(TRIM(w.pan_number)) = ? AND w.pan_number != ''`)
      .all(cleanPan) as WorkerMatchRow[];
    for (const r of rows) addMatch(r, `PAN (${cleanPan}) already registered`, 'exact');
  }

  const cleanUan = String(criteria.uan_number || '').replace(/\s+/g, '').trim();
  if (cleanUan && cleanUan.length >= 10) {
    const rows = db
      .prepare(`${baseSelect} WHERE w.is_deleted = 0 AND TRIM(w.uan_number) = ? AND w.uan_number != ''`)
      .all(cleanUan) as WorkerMatchRow[];
    for (const r of rows) addMatch(r, `UAN (${cleanUan}) already registered`, 'exact');
  }

  if (criteria.bank_account_hash) {
    const rows = db
      .prepare(
        `SELECT DISTINCT w.id, w.staff_code, w.name, w.location_id, w.contract_id, w.is_active,
                l.name as location_name, c.work_order_number
         FROM worker_bank_accounts wba
         JOIN workers w ON w.id = wba.worker_id
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.is_deleted = 0 AND wba.is_deleted = 0 AND wba.account_number_hash = ?`
      )
      .all(criteria.bank_account_hash) as WorkerMatchRow[];
    for (const r of rows) addMatch(r, 'Bank Account Number already linked to a worker', 'exact');
  }

  // Smart Name + DOB + Mobile duplicate detection (same name with different DOB & mobile is allowed without warning)
  const smartDup = evaluateWorkerDuplicateAgainstDb({
    name: criteria.name,
    date_of_birth: criteria.date_of_birth,
    mobile: criteria.mobile,
    exclude_worker_id: criteria.exclude_worker_id ?? null,
  });
  for (const m of smartDup.matches) {
    const row = db
      .prepare(`${baseSelect} WHERE w.id = ? AND w.is_deleted = 0`)
      .get(m.worker_id) as WorkerMatchRow | undefined;
    if (!row) continue;
    addMatch(
      row,
      `${m.warning_label}: ${m.reason}`,
      m.match_type === 'POSSIBLE_DUPLICATE' ? 'strong' : 'possible'
    );
  }

  return Array.from(matches.values())
    .sort((a, b) => rankSeverity(b.severity) - rankSeverity(a.severity))
    .map(({ row, reasons, severity }) => ({
      worker_id: row.id,
      staff_code: row.staff_code || '',
      name: row.name,
      location_name: row.location_name,
      work_order_number: row.work_order_number || null,
      is_active: row.is_active,
      match_reasons: Array.from(reasons),
      severity,
      can_access_in_scope: canAccessWorkerRow(user, { id: row.id, contract_id: row.contract_id }),
    }));
}

// ================= 1. AI EXTRACT FROM WORKER DOCUMENTS =================

workerDocAiRouter.post(
  '/workers/ai-extract-documents',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_add', 'workers_edit', 'documents_upload'),
  docUpload.array('files', 8),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const uploaded = (req.files as Express.Multer.File[] | undefined) || [];

    if (uploaded.length === 0) {
      res.status(400).json({ error: 'Please upload at least one worker document (PDF, JPG, PNG, or WebP).' });
      return;
    }

    const existingWorkerId = req.body?.existing_worker_id ? Number(req.body.existing_worker_id) : null;
    if (existingWorkerId) {
      const existingWorker = db
        .prepare(`SELECT id, location_id, contract_id FROM workers WHERE id = ? AND is_deleted = 0`)
        .get(existingWorkerId) as { id: number; location_id: number; contract_id: number | null } | undefined;
      if (!existingWorker) {
        res.status(404).json({ error: 'Selected worker not found.' });
        return;
      }
      if (!canAccessWorkerRow(user, existingWorker)) {
        res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Orders.' });
        return;
      }
    }

    // Validate all uploaded files (extension + magic bytes)
    const preparedFiles: Array<{
      index: number;
      file: Express.Multer.File;
      ext: string;
      mimeType: string;
    }> = [];

    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      const ext = path.extname(f.originalname || '').toLowerCase();
      if (!ALLOWED_EXTS.has(ext)) {
        res.status(400).json({
          error: `Unsupported file type "${f.originalname}". Please upload PDF, JPG, PNG, or WebP files only.`,
        });
        return;
      }
      if (!isValidMagicBytes(f.buffer, ext)) {
        res.status(400).json({
          error: `File "${f.originalname}" failed content verification. Please upload a valid PDF or image.`,
        });
        return;
      }
      preparedFiles.push({ index: i, file: f, ext, mimeType: mimeForExt(ext) });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(503).json({
        error:
          'AI document reading is not configured on the server yet (GEMINI_API_KEY missing). Please configure GEMINI_API_KEY or enter worker details manually.',
      });
      return;
    }

    // Save uploaded files privately so user does not have to re-upload on Confirm Save
    const savedFiles: Array<{
      file_index: number;
      file_id: string;
      original_name: string;
      mime_type: string;
      size_bytes: number;
    }> = [];

    try {
      for (const item of preparedFiles) {
        const saved = savePrivateFile({
          file: item.file,
          module: 'worker_document',
          uploadedBy: user.id,
          workerId: existingWorkerId,
        });
        savedFiles.push({
          file_index: item.index,
          file_id: saved.id,
          original_name: saved.original_name,
          mime_type: saved.mime_type,
          size_bytes: saved.size_bytes,
        });
      }
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store uploaded document files.' });
      return;
    }

    // Call Gemini server-side using gemini-4-hydrogen
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const fileManifest = preparedFiles
        .map((p) => `- file_index ${p.index}: "${p.file.originalname}" (${p.mimeType})`)
        .join('\n');

      const promptText = `You are an expert Indian HR & Industrial Contractor KYC document reader for M/s Gulshan Kumar.
Carefully inspect all uploaded worker document(s) attached in order:
${fileManifest}

Extract all clearly readable details into strict JSON matching the schema. Do NOT guess or fabricate any missing numbers or dates — leave unreadable or absent fields as empty string "".

Rules:
1. Dates MUST be formatted as YYYY-MM-DD (e.g. 1994-08-15). If only a birth year is printed on Aadhaar, leave date_of_birth empty and add a note in warnings.
2. For each file, classify document_type strictly into one of:
   Aadhaar, PAN, Bank Passbook, Cancelled Cheque, Photograph, Police Verification, Medical Certificate, Gate Pass, UAN Card, ESIC Card, PMJJBY Enrolment, PMSBY Enrolment, Other.
3. Document Expiry Detection: Look closely on Gate Pass, Medical Certificate, Police Verification, Safety/Training Certificates, or any permit for "Valid Upto", "Valid Till", "Expiry Date", "Valid Through", "Validity", or "Expires On" and put that date in expiry_date (YYYY-MM-DD) as well as gate_pass_expiry if it is a Gate Pass.
4. For PAN, return 10 uppercase characters (e.g. ABCDE1234F). For IFSC, return 11 uppercase characters (e.g. SBIN0001234).
5. For Aadhaar, return digits only (12 digits) if legible, else "". For bank_account_number, return digits only if legible, else "".
6. Merge personal, identity, bank, and gate pass details across all attached files into the single profile object (preferring Aadhaar/PAN for legal full_name and date_of_birth, Passbook/Cheque for bank details, Gate Pass for gate_pass_number/company/expiry).
7. Add helpful short warnings if a photo is blurry, cropped, or if details conflict between documents.`;

      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = preparedFiles.map((p) => ({
        inlineData: {
          mimeType: p.mimeType,
          data: p.file.buffer.toString('base64'),
        },
      }));
      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [{ role: 'user', parts }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              profile: {
                type: Type.OBJECT,
                properties: {
                  full_name: { type: Type.STRING },
                  father_name: { type: Type.STRING },
                  date_of_birth: { type: Type.STRING },
                  gender: { type: Type.STRING },
                  mobile: { type: Type.STRING },
                  address: { type: Type.STRING },
                  aadhaar_number: { type: Type.STRING },
                  pan_number: { type: Type.STRING },
                  uan_number: { type: Type.STRING },
                  esic_ip_number: { type: Type.STRING },
                  bank_account_holder_name: { type: Type.STRING },
                  bank_name: { type: Type.STRING },
                  bank_account_number: { type: Type.STRING },
                  ifsc_code: { type: Type.STRING },
                  branch_name: { type: Type.STRING },
                  upi_id: { type: Type.STRING },
                  gate_pass_number: { type: Type.STRING },
                  gate_pass_company: { type: Type.STRING },
                  gate_pass_expiry: { type: Type.STRING },
                },
              },
              documents: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    file_index: { type: Type.INTEGER },
                    document_type: { type: Type.STRING },
                    document_number: { type: Type.STRING },
                    issue_date: { type: Type.STRING },
                    expiry_date: { type: Type.STRING },
                    confidence: { type: Type.STRING },
                    summary: { type: Type.STRING },
                  },
                  required: ['file_index', 'document_type'],
                },
              },
              warnings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['profile', 'documents'],
          },
        },
      });

      const rawText = response.text || '{}';
      const parsed = JSON.parse(rawText) as {
        profile?: Record<string, unknown>;
        documents?: Array<{
          file_index?: number;
          document_type?: string;
          document_number?: string;
          issue_date?: string;
          expiry_date?: string;
          confidence?: string;
          summary?: string;
        }>;
        warnings?: string[];
      };

      const rawProfile = parsed.profile || {};
      const warnings: string[] = Array.isArray(parsed.warnings)
        ? parsed.warnings.map((w) => String(w || '').trim()).filter(Boolean)
        : [];

      // Normalize & protect Aadhaar (NEVER return raw 12-digit Aadhaar)
      const rawAadhaarDigits = String(rawProfile.aadhaar_number || '').replace(/\D/g, '');
      let aadhaarMasked = '';
      let aadhaarHash = '';
      let aadhaarToken = '';
      if (rawAadhaarDigits.length === 12) {
        const masked = maskAadhaarNumber(rawAadhaarDigits);
        aadhaarMasked = masked.masked;
        aadhaarHash = masked.hash;
        aadhaarToken = signScopedToken({
          kind: 'aadhaar',
          uid: user.id,
          masked: aadhaarMasked,
          hash: aadhaarHash,
          exp: Date.now() + 45 * 60 * 1000,
        });
      } else if (rawAadhaarDigits.length > 0) {
        warnings.push('Aadhaar number appeared partially illegible — please verify or enter all 12 digits manually.');
      }

      // Normalize PAN, IFSC, UAN, Mobile, Dates
      const panNumber = normalizePan(rawProfile.pan_number);
      if (panNumber && !isValidPan(panNumber)) {
        warnings.push(`Extracted PAN "${panNumber}" does not match standard 10-character PAN format — please verify.`);
      }
      const ifscCode = normalizeIfscCode(String(rawProfile.ifsc_code || ''));
      if (ifscCode && !isValidIfscCode(ifscCode)) {
        warnings.push(`Extracted IFSC "${ifscCode}" does not match standard 11-character RBI IFSC format — please verify.`);
      }

      const rawBankAcct = normalizeAccountNumber(String(rawProfile.bank_account_number || ''));
      const bankAccountValid = rawBankAcct.length >= 6 && /^\d+$/.test(rawBankAcct);
      const bankAccountHash = bankAccountValid ? hashBankAccountNumber(rawBankAcct) : '';
      const bankAccountMasked = bankAccountValid ? maskAccountNumber(rawBankAcct) : '';

      const supervisorFlag = isSupervisorUser(user);
      const fullBankVisible = canViewFullBankDetails(user);
      const canSaveBank = !supervisorFlag;

      // For authorized non-supervisor managers who cannot view full bank digits,
      // issue an encrypted short-lived server token so the verified passbook account
      // can still be persisted encrypted without exposing full digits to the browser.
      let bankToken = '';
      if (bankAccountValid && canSaveBank && !fullBankVisible) {
        bankToken = signScopedToken({
          kind: 'bank',
          uid: user.id,
          acct_enc: encryptBankSecret(rawBankAcct),
          masked: bankAccountMasked,
          exp: Date.now() + 45 * 60 * 1000,
        });
      }

      const dob = normalizeIsoDate(rawProfile.date_of_birth);
      const mobile = normalizeIndianMobile(rawProfile.mobile);
      const uanNumber = String(rawProfile.uan_number || '').replace(/\D/g, '').slice(0, 12);
      const esicIpNumber = String(rawProfile.esic_ip_number || '').replace(/\s+/g, '').trim().slice(0, 20);
      const fullName = String(rawProfile.full_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const fatherName = String(rawProfile.father_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const address = String(rawProfile.address || '').replace(/\s+/g, ' ').trim().slice(0, 400);

      // Build per-file document metadata aligned with savedFiles
      const rawDocs = Array.isArray(parsed.documents) ? parsed.documents : [];
      let detectedGatePassNumber = String(rawProfile.gate_pass_number || '').trim().slice(0, 60);
      let detectedGatePassCompany = String(rawProfile.gate_pass_company || '').trim().slice(0, 100);
      let detectedGatePassExpiry = normalizeIsoDate(rawProfile.gate_pass_expiry);

      const documents = savedFiles.map((sf) => {
        const matched = rawDocs.find((d) => Number(d.file_index) === sf.file_index) || {};
        const docType = normalizeDocType(matched.document_type);
        let docNumber = String(matched.document_number || '').trim().slice(0, 80);
        const issueDate = normalizeIsoDate(matched.issue_date);
        const expiryDate = normalizeIsoDate(matched.expiry_date);
        const confidence =
          matched.confidence === 'high' || matched.confidence === 'medium' || matched.confidence === 'low'
            ? matched.confidence
            : 'medium';
        const summary = String(matched.summary || '').trim().slice(0, 200);

        // Protect sensitive numbers inside document_number metadata
        if (docType === 'Aadhaar') {
          const digits = docNumber.replace(/\D/g, '');
          docNumber = digits.length >= 4 ? `XXXX-XXXX-${digits.slice(-4)}` : aadhaarMasked || '';
        } else if (docType === 'Bank Passbook' || docType === 'Cancelled Cheque') {
          if (!fullBankVisible) {
            const digits = docNumber.replace(/\D/g, '');
            docNumber = digits.length >= 4 ? maskAccountNumber(digits) : bankAccountMasked || '';
          }
        }

        if (docType === 'Gate Pass') {
          if (!detectedGatePassNumber && docNumber) detectedGatePassNumber = docNumber;
          if (!detectedGatePassExpiry && expiryDate) detectedGatePassExpiry = expiryDate;
        }

        return {
          file_index: sf.file_index,
          file_id: sf.file_id,
          original_name: sf.original_name,
          mime_type: sf.mime_type,
          size_bytes: sf.size_bytes,
          document_type: docType,
          document_number: docNumber,
          issue_date: issueDate,
          expiry_date: expiryDate,
          confidence,
          summary,
        };
      });

      const duplicates = findDuplicateWorkers(user, {
        aadhaar_hash: aadhaarHash,
        pan_number: panNumber,
        uan_number: uanNumber,
        bank_account_hash: bankAccountHash,
        mobile,
        name: fullName,
        date_of_birth: dob,
        exclude_worker_id: existingWorkerId,
      });

      logActivity(
        user,
        'WORKER_DOC_AI_SCANNED',
        'Manpower',
        existingWorkerId ?? undefined,
        `AI scanned ${savedFiles.length} worker document(s) (${documents.map((d) => d.document_type).join(', ')})`
      );

      res.json({
        ok: true,
        can_view_full_bank: fullBankVisible,
        can_save_bank: canSaveBank,
        profile: {
          name: fullName,
          father_name: fatherName,
          date_of_birth: dob,
          mobile,
          address,
          aadhaar_masked: aadhaarMasked,
          aadhaar_token: aadhaarToken,
          pan_number: panNumber,
          uan_number: uanNumber,
          esic_ip_number: esicIpNumber,
          bank_account_holder_name: supervisorFlag
            ? ''
            : String(rawProfile.bank_account_holder_name || fullName || '').trim().slice(0, 120),
          bank_name: supervisorFlag ? '' : String(rawProfile.bank_name || '').trim().slice(0, 120),
          bank_account_number: fullBankVisible ? rawBankAcct : '',
          bank_account_masked: supervisorFlag ? '' : bankAccountMasked,
          bank_token: bankToken,
          bank_ifsc: supervisorFlag ? '' : ifscCode,
          branch_name: supervisorFlag ? '' : String(rawProfile.branch_name || '').trim().slice(0, 120),
          upi_id: fullBankVisible ? normalizeUpiId(String(rawProfile.upi_id || '')) : '',
          gate_pass_number: detectedGatePassNumber,
          gate_pass_company: detectedGatePassCompany,
          gate_pass_expiry: detectedGatePassExpiry,
        },
        documents,
        duplicates,
        warnings,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI document reading failed';
      const status = msg.includes('429') || msg.toLowerCase().includes('quota') ? 429 : 502;
      res.status(status).json({
        error: `Could not read document automatically with AI (${msg.slice(0, 180)}). Please retry or enter details manually.`,
      });
    }
  }
);

// ================= 2. LIVE DUPLICATE CHECK BEFORE SAVING =================

workerDocAiRouter.post(
  '/workers/ai-check-duplicates',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_add', 'workers_edit', 'documents_upload'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const body = (req.body ?? {}) as Record<string, unknown>;

    let aadhaarHash = '';
    const rawAadhaar = String(body.aadhaar_number || '').trim();
    if (rawAadhaar && !rawAadhaar.includes('X')) {
      const digits = rawAadhaar.replace(/\D/g, '');
      if (digits.length === 12) {
        aadhaarHash = maskAadhaarNumber(digits).hash;
      }
    } else if (body.aadhaar_token) {
      const verified = verifyScopedToken<{ kind?: string; hash?: string }>(body.aadhaar_token, user.id);
      if (verified?.kind === 'aadhaar' && typeof verified.hash === 'string') {
        aadhaarHash = verified.hash;
      }
    }

    let bankHash = '';
    const rawAcct = normalizeAccountNumber(String(body.bank_account_number || ''));
    if (rawAcct && /^\d{6,18}$/.test(rawAcct)) {
      bankHash = hashBankAccountNumber(rawAcct);
    } else if (body.bank_token) {
      const verified = verifyScopedToken<{ kind?: string; acct_enc?: string }>(body.bank_token, user.id);
      if (verified?.kind === 'bank' && typeof verified.acct_enc === 'string') {
        const plain = decryptBankSecret(verified.acct_enc);
        if (plain) bankHash = hashBankAccountNumber(plain);
      }
    }

    const duplicates = findDuplicateWorkers(user, {
      aadhaar_hash: aadhaarHash,
      pan_number: String(body.pan_number || ''),
      uan_number: String(body.uan_number || ''),
      bank_account_hash: bankHash,
      mobile: String(body.mobile || ''),
      name: String(body.name || ''),
      date_of_birth: String(body.date_of_birth || ''),
      exclude_worker_id: body.exclude_worker_id ? Number(body.exclude_worker_id) : null,
    });

    res.json({ duplicates });
  }
);

// ================= 3. CONFIRM & ATOMIC SAVE =================

workerDocAiRouter.post(
  '/workers/ai-confirm-save',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_add', 'workers_edit', 'documents_upload'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === 'update_existing' ? 'update_existing' : 'create_new';
    const existingWorkerId = body.existing_worker_id ? Number(body.existing_worker_id) : null;
    const overwriteNonEmpty = Boolean(body.overwrite_non_empty);
    const allowSameMobile =
      user.role === 'admin' && (Boolean(body.allow_same_mobile) || Boolean(body.confirm_duplicate_review));

    const profile = (body.profile ?? {}) as Record<string, unknown>;
    const incomingDocs = Array.isArray(body.documents)
      ? (body.documents as Array<Record<string, unknown>>)
      : [];

    // Permission check per mode
    if (mode === 'create_new' && !hasGranularPermission(user, 'workers_add')) {
      res.status(403).json({ error: 'Access denied: you do not have permission to register new workers.' });
      return;
    }
    if (
      mode === 'update_existing' &&
      !hasGranularPermission(user, 'workers_edit') &&
      !hasGranularPermission(user, 'documents_upload')
    ) {
      res.status(403).json({ error: 'Access denied: you do not have permission to update workers or upload documents.' });
      return;
    }

    // Resolve Aadhaar safely (raw 12 digits if user entered/edited, or verified token from AI scan)
    let aadhaarMasked = '';
    let aadhaarHash = '';
    const rawAadhaarInput = String(profile.aadhaar_number || '').trim();
    if (rawAadhaarInput && !rawAadhaarInput.includes('X')) {
      const digits = rawAadhaarInput.replace(/\D/g, '');
      if (digits.length !== 12) {
        res.status(400).json({ error: 'Aadhaar number must contain exactly 12 digits.' });
        return;
      }
      const m = maskAadhaarNumber(digits);
      aadhaarMasked = m.masked;
      aadhaarHash = m.hash;
    } else if (profile.aadhaar_token) {
      const verified = verifyScopedToken<{ kind?: string; masked?: string; hash?: string }>(
        profile.aadhaar_token,
        user.id
      );
      if (verified?.kind === 'aadhaar' && verified.masked && verified.hash) {
        aadhaarMasked = verified.masked;
        aadhaarHash = verified.hash;
      }
    }

    // Resolve Bank Details safely (Supervisors cannot write bank details)
    const supervisorFlag = isSupervisorUser(user);
    let bankPlainAccount = '';
    if (!supervisorFlag) {
      const inputAcct = normalizeAccountNumber(String(profile.bank_account_number || ''));
      if (inputAcct && !inputAcct.includes('X')) {
        if (!isValidAccountNumber(inputAcct)) {
          res.status(400).json({ error: 'Bank account number must be 9 to 18 digits.' });
          return;
        }
        bankPlainAccount = inputAcct;
      } else if (profile.bank_token) {
        const verified = verifyScopedToken<{ kind?: string; acct_enc?: string }>(profile.bank_token, user.id);
        if (verified?.kind === 'bank' && verified.acct_enc) {
          const decrypted = decryptBankSecret(verified.acct_enc);
          if (decrypted && isValidAccountNumber(decrypted)) {
            bankPlainAccount = decrypted;
          }
        }
      }
    }

    const bankIfsc = supervisorFlag ? '' : normalizeIfscCode(String(profile.bank_ifsc || ''));
    const bankName = supervisorFlag ? '' : String(profile.bank_name || '').trim().slice(0, 120);
    const bankHolder = supervisorFlag ? '' : String(profile.bank_account_holder_name || '').trim().slice(0, 120);
    const branchName = supervisorFlag ? '' : String(profile.branch_name || '').trim().slice(0, 120);
    const upiId = supervisorFlag ? '' : normalizeUpiId(String(profile.upi_id || ''));

    if (bankPlainAccount && bankIfsc && !isValidIfscCode(bankIfsc)) {
      res.status(400).json({ error: 'IFSC code must be 11 characters in RBI format (e.g. SBIN0001234).' });
      return;
    }
    if (upiId && !isValidUpiId(upiId)) {
      res.status(400).json({ error: 'UPI ID format is invalid (e.g. name@okaxis).' });
      return;
    }

    const cleanName = String(profile.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const cleanFather = String(profile.father_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const cleanDob = normalizeIsoDate(profile.date_of_birth);
    const cleanMobile = normalizeIndianMobile(profile.mobile);
    const cleanAddress = String(profile.address || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    const cleanPan = normalizePan(profile.pan_number);
    const cleanUan = String(profile.uan_number || '').replace(/\D/g, '').slice(0, 12);
    const cleanEsic = String(profile.esic_ip_number || '').replace(/\s+/g, '').trim().slice(0, 20);
    const cleanDesignation = String(profile.designation || '').trim().slice(0, 80);
    const validSkills = ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'];
    const cleanSkill = validSkills.includes(String(profile.skill_category || ''))
      ? String(profile.skill_category)
      : 'Unskilled';
    const cleanWorkType = String(profile.work_type || 'Manpower').trim().slice(0, 60) || 'Manpower';
    const dailyWage = Math.max(0, Number(profile.daily_wage) || 0);
    const joiningDate = normalizeIsoDate(profile.joining_date) || new Date().toISOString().slice(0, 10);

    let cleanGatePassNo = String(profile.gate_pass_number || '').trim().slice(0, 60);
    let cleanGatePassCompany = String(profile.gate_pass_company || '').trim().slice(0, 100);
    let cleanGatePassExpiry = normalizeIsoDate(profile.gate_pass_expiry);

    if (cleanPan && !isValidPan(cleanPan)) {
      res.status(400).json({ error: 'PAN number must be 10 characters (e.g. ABCDE1234F).' });
      return;
    }

    // Validate all referenced uploaded files belong to this user (or Admin) to prevent IDOR file hijacking
    const verifiedDocs: Array<{
      file_id: string;
      document_type: ValidDocType;
      document_number: string;
      expiry_date: string;
      remarks: string;
    }> = [];

    for (const d of incomingDocs) {
      const fid = String(d.file_id || '').trim();
      if (!fid) continue;
      const fileRow = db
        .prepare(`SELECT id, module, uploaded_by, is_deleted FROM files WHERE id = ?`)
        .get(fid) as { id: string; module: string; uploaded_by: number; is_deleted: number } | undefined;
      if (!fileRow || fileRow.is_deleted !== 0 || fileRow.module !== 'worker_document') {
        res.status(400).json({ error: 'One of the uploaded document files is invalid or unavailable.' });
        return;
      }
      if (user.role !== 'admin' && fileRow.uploaded_by !== user.id) {
        res.status(403).json({ error: 'Access denied: cannot attach files uploaded by another user.' });
        return;
      }
      const docType = normalizeDocType(d.document_type);
      let docNumber = String(d.document_number || '').trim().slice(0, 80);
      if (docType === 'Aadhaar') {
        docNumber = aadhaarMasked || (docNumber.replace(/\D/g, '').length >= 4 ? `XXXX-XXXX-${docNumber.replace(/\D/g, '').slice(-4)}` : '');
      } else if (docType === 'Bank Passbook' || docType === 'Cancelled Cheque') {
        if (bankPlainAccount) {
          docNumber = maskAccountNumber(bankPlainAccount);
        }
      }
      const expiryDate = normalizeIsoDate(d.expiry_date);
      if (docType === 'Gate Pass') {
        if (!cleanGatePassNo && docNumber) cleanGatePassNo = docNumber;
        if (!cleanGatePassExpiry && expiryDate) cleanGatePassExpiry = expiryDate;
      }
      verifiedDocs.push({
        file_id: fid,
        document_type: docType,
        document_number: docNumber,
        expiry_date: expiryDate,
        remarks: String(d.remarks || 'Uploaded via AI Document Auto-Fill').trim().slice(0, 250),
      });
    }

    const bankAccountHash = bankPlainAccount ? hashBankAccountNumber(bankPlainAccount) : '';
    const today = new Date().toISOString().slice(0, 10);

    // Helper: attach verified documents + optional encrypted bank account safely inside transaction
    const saveDocumentsAndBank = (
      workerId: number,
      locationId: number,
      contractId: number | null,
      workerName: string,
      isNewWorker: boolean
    ): { documents_saved: number; bank_saved: boolean; bank_skipped_existing: boolean } => {
      let docsSaved = 0;
      let bankProofFileId: string | null = null;

      for (const doc of verifiedDocs) {
        if (doc.document_type === 'Bank Passbook' || doc.document_type === 'Cancelled Cheque') {
          bankProofFileId = doc.file_id;
        }
        // Update private file metadata so strict Work-Order file isolation applies to this file
        db.prepare(
          `UPDATE files
           SET worker_id = ?, location_id = ?, contract_id = ?
           WHERE id = ?`
        ).run(workerId, locationId, contractId, doc.file_id);

        const alreadyLinked = db
          .prepare(`SELECT id FROM worker_documents WHERE worker_id = ? AND file_id = ? AND is_deleted = 0 LIMIT 1`)
          .get(workerId, doc.file_id);
        if (!alreadyLinked) {
          db.prepare(
            `INSERT INTO worker_documents
             (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, remarks, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            workerId,
            doc.document_type,
            doc.document_number,
            doc.file_id,
            today,
            doc.expiry_date,
            user.role === 'admin' ? 'Verified' : 'Pending',
            doc.remarks,
            user.id
          );
          docsSaved++;
        }
      }

      let bankSaved = false;
      let bankSkippedExisting = false;

      if (!supervisorFlag && bankPlainAccount && bankIfsc) {
        const existingBankForWorker = db
          .prepare(`SELECT id FROM worker_bank_accounts WHERE worker_id = ? AND is_deleted = 0 LIMIT 1`)
          .get(workerId) as { id: number } | undefined;

        if (existingBankForWorker && !isNewWorker) {
          // Protect existing bank account details — never silently overwrite old bank records
          bankSkippedExisting = true;
        } else if (!existingBankForWorker) {
          const dupBankOther = db
            .prepare(
              `SELECT id, worker_id FROM worker_bank_accounts WHERE account_number_hash = ? AND worker_id != ? AND is_deleted = 0 LIMIT 1`
            )
            .get(bankAccountHash, workerId) as { id: number; worker_id: number } | undefined;

          if (!dupBankOther) {
            const acctEnc = encryptBankSecret(bankPlainAccount);
            const acctMasked = maskAccountNumber(bankPlainAccount);
            const acctLast4 = extractAccountLast4(bankPlainAccount);
            const upiEnc = upiId ? encryptBankSecret(upiId) : '';
            const upiMasked = upiId ? maskUpiId(upiId) : '';
            const holderFinal = bankHolder || workerName;
            const bankNameFinal = bankName || 'Not Specified';
            const verStatus = user.role === 'admin' ? 'Verified' : 'Pending';

            const info = db
              .prepare(
                `INSERT INTO worker_bank_accounts (
                  worker_id, location_id, bank_name, account_holder_name,
                  account_number_enc, account_number_masked, account_last4, account_number_hash,
                  ifsc_code, branch_name, upi_id_enc, upi_id_masked, proof_file_id,
                  verification_status, verification_remarks, verified_by, verified_at, created_by, updated_by,
                  created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
              )
              .run(
                workerId,
                locationId,
                bankNameFinal,
                holderFinal,
                acctEnc,
                acctMasked,
                acctLast4,
                bankAccountHash,
                bankIfsc,
                branchName,
                upiEnc,
                upiMasked,
                bankProofFileId,
                verStatus,
                'Added via AI Document Auto-Fill (confirmed by user)',
                user.role === 'admin' ? user.id : null,
                user.role === 'admin' ? new Date().toISOString() : null,
                user.id,
                user.id
              );

            const bankId = Number(info.lastInsertRowid);
            db.prepare(
              `INSERT INTO worker_bank_account_audit (
                bank_account_id, worker_id, location_id, action,
                previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
                actor_id, actor_name, actor_role
              ) VALUES (?, ?, ?, 'CREATED', '{}', ?, 'ai_document_autofill', 'Created via verified AI document extraction', ?, ?, ?)`
            ).run(
              bankId,
              workerId,
              locationId,
              JSON.stringify({
                bank_name: bankNameFinal,
                account_holder_name: holderFinal,
                account_number_masked: acctMasked,
                ifsc_code: bankIfsc,
                branch_name: branchName,
                upi_id_masked: upiMasked,
                verification_status: verStatus,
              }),
              user.id,
              user.full_name,
              user.role
            );
            bankSaved = true;
          }
        }
      }

      return { documents_saved: docsSaved, bank_saved: bankSaved, bank_skipped_existing: bankSkippedExisting };
    };

    // ==================== MODE A: UPDATE EXISTING WORKER (OLD DATA SAFE) ====================
    if (mode === 'update_existing') {
      if (!existingWorkerId) {
        res.status(400).json({ error: 'Please select an existing worker to update.' });
        return;
      }

      const existing = db
        .prepare(`SELECT * FROM workers WHERE id = ? AND is_deleted = 0`)
        .get(existingWorkerId) as Record<string, unknown> | undefined;

      if (!existing) {
        res.status(404).json({ error: 'Selected worker not found.' });
        return;
      }
      if (!canAccessWorkerRow(user, { id: existingWorkerId, contract_id: existing.contract_id ? Number(existing.contract_id) : null })) {
        res.status(403).json({ error: 'Access denied: selected worker is outside your assigned Work Orders.' });
        return;
      }

      // Check that new unique identifiers (Aadhaar/PAN/UAN/Bank) do not conflict with a DIFFERENT worker
      const dupConflicts = findDuplicateWorkers(user, {
        aadhaar_hash: aadhaarHash || undefined,
        pan_number: cleanPan || undefined,
        uan_number: cleanUan || undefined,
        bank_account_hash: bankAccountHash || undefined,
        exclude_worker_id: existingWorkerId,
      }).filter((d) => d.severity === 'exact');

      if (dupConflicts.length > 0) {
        res.status(409).json({
          error: `Cannot update: identity/bank details conflict with another existing worker (${dupConflicts[0].name} ${dupConflicts[0].staff_code}).`,
          duplicates: dupConflicts,
        });
        return;
      }

      const pick = (incoming: string, currentVal: unknown): string => {
        const cur = String(currentVal || '').trim();
        if (!incoming) return cur;
        if (!cur) return incoming;
        return overwriteNonEmpty ? incoming : cur;
      };

      const canEditFields = hasGranularPermission(user, 'workers_edit');
      const nextName = canEditFields ? pick(cleanName, existing.name) : String(existing.name || '');
      const nextFather = canEditFields ? pick(cleanFather, existing.father_name) : String(existing.father_name || '');
      const nextDob = canEditFields ? pick(cleanDob, existing.date_of_birth) : String(existing.date_of_birth || '');
      const nextMobile = canEditFields ? pick(cleanMobile, existing.mobile) : String(existing.mobile || '');
      const nextAddress = canEditFields ? pick(cleanAddress, existing.address) : String(existing.address || '');
      const nextPan = canEditFields ? pick(cleanPan, existing.pan_number) : String(existing.pan_number || '');
      const nextUan = canEditFields ? pick(cleanUan, existing.uan_number) : String(existing.uan_number || '');
      const nextEsic = canEditFields ? pick(cleanEsic, existing.esic_ip_number) : String(existing.esic_ip_number || '');
      const nextAadhaarMasked = canEditFields
        ? pick(aadhaarMasked, existing.aadhaar_masked)
        : String(existing.aadhaar_masked || '');
      const nextAadhaarHash =
        canEditFields && aadhaarHash && (!String(existing.aadhaar_hash || '').trim() || overwriteNonEmpty)
          ? aadhaarHash
          : String(existing.aadhaar_hash || '');
      const nextGatePassNo = canEditFields
        ? pick(cleanGatePassNo, existing.gate_pass_number)
        : String(existing.gate_pass_number || '');
      const nextGatePassCo = canEditFields
        ? pick(cleanGatePassCompany, existing.gate_pass_company)
        : String(existing.gate_pass_company || '');
      const nextGatePassExp = canEditFields
        ? pick(cleanGatePassExpiry, existing.gate_pass_expiry)
        : String(existing.gate_pass_expiry || '');
      const nextGateStatus =
        nextGatePassExp && nextGatePassExp < today
          ? 'Expired'
          : nextGatePassNo || nextGatePassExp
          ? String(existing.gate_pass_status || 'Pending') === 'Pending'
            ? user.role === 'admin'
              ? 'Valid'
              : 'Pending'
            : String(existing.gate_pass_status)
          : String(existing.gate_pass_status || 'Pending');

      // Store masked bank account on workers table only if currently empty (real encrypted bank details live in worker_bank_accounts)
      const maskedBankForWorkerCol = !supervisorFlag && bankPlainAccount ? maskAccountNumber(bankPlainAccount) : '';
      const nextBankAcctCol = canEditFields
        ? pick(maskedBankForWorkerCol, existing.bank_account_number)
        : String(existing.bank_account_number || '');
      const nextBankIfscCol = canEditFields
        ? pick(bankIfsc, existing.bank_ifsc)
        : String(existing.bank_ifsc || '');
      const nextBankNameCol = canEditFields
        ? pick(bankName, existing.bank_name)
        : String(existing.bank_name || '');

      const outcome = db.transaction(() => {
        if (canEditFields) {
          db.prepare(
            `UPDATE workers
             SET name = ?, father_name = ?, date_of_birth = ?, mobile = ?, address = ?,
                 aadhaar_masked = ?, aadhaar_hash = ?, pan_number = ?, uan_number = ?, esic_ip_number = ?,
                 bank_account_number = ?, bank_ifsc = ?, bank_name = ?,
                 gate_pass_number = ?, gate_pass_company = ?, gate_pass_expiry = ?, gate_pass_status = ?,
                 updated_by = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(
            nextName,
            nextFather,
            nextDob,
            nextMobile,
            nextAddress,
            nextAadhaarMasked,
            nextAadhaarHash,
            nextPan,
            nextUan,
            nextEsic,
            nextBankAcctCol,
            nextBankIfscCol,
            nextBankNameCol,
            nextGatePassNo,
            nextGatePassCo,
            nextGatePassExp,
            nextGateStatus,
            user.id,
            existingWorkerId
          );
        }

        return saveDocumentsAndBank(
          existingWorkerId,
          Number(existing.location_id),
          existing.contract_id ? Number(existing.contract_id) : null,
          nextName,
          false
        );
      })();

      checkpointDatabase();
      logActivity(
        user,
        'WORKER_DOC_AI_UPDATED',
        'Manpower',
        existingWorkerId,
        `Updated worker ${nextName} (${String(existing.staff_code || '')}) via AI Document Auto-Fill (${outcome.documents_saved} doc(s) attached; existing history preserved)`
      );

      res.json({
        ok: true,
        mode: 'update_existing',
        worker_id: existingWorkerId,
        staff_code: String(existing.staff_code || ''),
        worker_name: nextName,
        ...outcome,
      });
      return;
    }

    // ==================== MODE B: CREATE NEW WORKER ====================
    const conId = profile.contract_id ? Number(profile.contract_id) : null;
    const resolvedLocId = (conId ? resolveContractLocationId(conId) : null) || (profile.location_id ? Number(profile.location_id) : null);

    if (!cleanName || !cleanMobile || !resolvedLocId) {
      res.status(400).json({ error: 'Worker Full Name, Mobile Number, and Work Order / Location are required to save.' });
      return;
    }
    if (user.role !== 'admin') {
      if (!conId || !canAccessContract(user, conId)) {
        res.status(403).json({ error: 'Not authorized: please select one of your assigned Work Orders.' });
        return;
      }
    }

    // Strict Duplicate Protection before creating a new worker account
    const dupCheck = findDuplicateWorkers(user, {
      aadhaar_hash: aadhaarHash || undefined,
      pan_number: cleanPan || undefined,
      uan_number: cleanUan || undefined,
      bank_account_hash: bankAccountHash || undefined,
      mobile: cleanMobile || undefined,
      name: cleanName,
      date_of_birth: cleanDob,
    });

    const exactDups = dupCheck.filter((d) => d.severity === 'exact');
    if (exactDups.length > 0) {
      res.status(409).json({
        error: `Duplicate worker blocked: ${exactDups[0].match_reasons.join(', ')} — already registered as ${exactDups[0].name} (${exactDups[0].staff_code || `#${exactDups[0].worker_id}`}). Use "Attach to Existing Worker" instead.`,
        duplicates: dupCheck,
      });
      return;
    }

    const smartDupEval = evaluateWorkerDuplicateAgainstDb({
      name: cleanName,
      date_of_birth: cleanDob,
      mobile: cleanMobile,
    });
    if (smartDupEval.status !== 'NONE') {
      const smartMatches = smartDupEval.matches.map((m) => ({
        id: m.worker_id,
        label: `${m.name} (${m.staff_code || `#${m.worker_id}`})`,
        details: [m.location_name, m.mobile, m.date_of_birth].filter(Boolean).join(' · '),
      }));
      const isAdminUser = user.role === 'admin';
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Manpower',
          entityLabel: 'Worker',
          fieldLabel: 'Worker Name',
          attemptedValue: cleanName,
          matches: smartMatches,
          extraOverrideFlag: allowSameMobile,
          extraResponseFields: {
            duplicate_status: smartDupEval.status,
            warning_label: smartDupEval.warning_label,
            duplicate_matches: smartDupEval.matches,
            requires_confirmation: isAdminUser,
            duplicates: dupCheck,
            allow_mobile_override: isAdminUser,
          },
        })
      ) {
        return;
      }
    }

    const staffCode = generateNextStaffCode();
    const maskedBankCol = !supervisorFlag && bankPlainAccount ? maskAccountNumber(bankPlainAccount) : '';
    const gatePassStatus =
      cleanGatePassExpiry && cleanGatePassExpiry < today
        ? 'Expired'
        : cleanGatePassNo || cleanGatePassExpiry
        ? user.role === 'admin'
          ? 'Valid'
          : 'Pending'
        : 'Pending';

    const result = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO workers
           (staff_code, name, father_name, designation, skill_category, mobile, date_of_birth, address, daily_wage,
            location_id, contract_id, work_type, joining_date,
            aadhaar_masked, aadhaar_hash, aadhaar_status, pan_number,
            bank_account_number, bank_ifsc, bank_name,
            uan_number, esic_ip_number,
            gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          staffCode,
          cleanName,
          cleanFather,
          cleanDesignation,
          cleanSkill,
          cleanMobile,
          cleanDob,
          cleanAddress,
          dailyWage,
          resolvedLocId,
          conId,
          cleanWorkType,
          joiningDate,
          aadhaarMasked,
          aadhaarHash,
          aadhaarMasked ? (user.role === 'admin' ? 'Verified' : 'Manual Review') : 'Pending',
          cleanPan,
          maskedBankCol,
          bankIfsc,
          bankName,
          cleanUan,
          cleanEsic,
          cleanGatePassNo,
          cleanGatePassCompany,
          cleanGatePassExpiry,
          gatePassStatus,
          user.id
        );

      const newWorkerId = Number(info.lastInsertRowid);
      if (smartDupEval.status !== 'NONE' && smartDupEval.matches.length > 0) {
        for (const m of smartDupEval.matches) {
          upsertWorkerDuplicateReview({
            worker_a_id: newWorkerId,
            worker_b_id: m.worker_id,
            match_type: m.match_type,
            match_reason: m.reason,
            review_status: 'Pending',
            review_notes: `Created via AI Document Auto-Fill after review confirmation (${m.reason})`,
            reviewer: user,
          });
        }
      }
      const outcome = saveDocumentsAndBank(newWorkerId, resolvedLocId, conId, cleanName, true);
      return { worker_id: newWorkerId, ...outcome };
    })();

    checkpointDatabase();
    logActivity(
      user,
      'WORKER_DOC_AI_CREATED',
      'Manpower',
      result.worker_id,
      `Registered worker ${cleanName} (${staffCode}) via AI Document Auto-Fill (${result.documents_saved} doc(s) saved)`
    );

    res.status(201).json({
      ok: true,
      mode: 'create_new',
      worker_id: result.worker_id,
      staff_code: staffCode,
      worker_name: cleanName,
      documents_saved: result.documents_saved,
      bank_saved: result.bank_saved,
      bank_skipped_existing: result.bank_skipped_existing,
    });
  }
);
