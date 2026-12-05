import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './db.ts';

const BANK_KDF_SALT = 'siteledger-worker-bank-aes256gcm-v1';
const LOCAL_BANK_KEY_FILE = path.resolve(DATA_DIR, '.bank-master.key');
let cachedBankKey: Buffer | null = null;

/**
 * Derive a stable 32-byte AES-256-GCM key for worker bank account encryption.
 * Priority: BANK_ENCRYPTION_KEY -> EMAIL_ENCRYPTION_KEY -> SESSION_SECRET -> persistent machine-local key file in data/.bank-master.key.
 */
function deriveBankKey(): Buffer {
  const secret =
    process.env.BANK_ENCRYPTION_KEY ||
    process.env.EMAIL_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET;
  if (secret && secret.trim().length > 0) {
    return crypto.scryptSync(secret.trim(), BANK_KDF_SALT, 32);
  }
  if (cachedBankKey) return cachedBankKey;
  try {
    if (fs.existsSync(LOCAL_BANK_KEY_FILE)) {
      const hex = fs.readFileSync(LOCAL_BANK_KEY_FILE, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedBankKey = Buffer.from(hex, 'hex');
        return cachedBankKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(LOCAL_BANK_KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    cachedBankKey = generated;
    return cachedBankKey;
  } catch {
    if (!cachedBankKey) cachedBankKey = crypto.randomBytes(32);
    return cachedBankKey;
  }
}

export function normalizeAccountNumber(raw: string): string {
  return String(raw || '').replace(/[\s-]/g, '').trim();
}

export function normalizeIfscCode(raw: string): string {
  return String(raw || '').replace(/\s+/g, '').trim().toUpperCase();
}

export function normalizeUpiId(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidAccountNumber(raw: string): boolean {
  const clean = normalizeAccountNumber(raw);
  return /^\d{9,18}$/.test(clean);
}

/**
 * RBI standard 11-character IFSC format: 4 alphabetic bank code + '0' + 6 alphanumeric branch code.
 */
export function isValidIfscCode(raw: string): boolean {
  const clean = normalizeIfscCode(raw);
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(clean);
}

export function isValidUpiId(raw: string): boolean {
  const clean = normalizeUpiId(raw);
  if (!clean) return true; // optional field
  return /^[a-z0-9.\-_]{2,64}@[a-z]{2,64}$/.test(clean);
}

export function maskAccountNumber(raw: string): string {
  const clean = normalizeAccountNumber(raw);
  if (!clean) return '';
  if (clean.length <= 4) return 'X'.repeat(clean.length);
  const last4 = clean.slice(-4);
  return `${'X'.repeat(Math.max(4, clean.length - 4))}${last4}`;
}

export function extractAccountLast4(raw: string): string {
  const clean = normalizeAccountNumber(raw);
  return clean.length >= 4 ? clean.slice(-4) : clean;
}

export function maskUpiId(raw: string): string {
  const clean = normalizeUpiId(raw);
  if (!clean) return '';
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const handle = clean.slice(0, atIdx);
  const provider = clean.slice(atIdx);
  const visible = handle.slice(0, Math.min(2, handle.length));
  return `${visible}***${provider}`;
}

export function encryptBankSecret(plaintext: string): string {
  const clean = String(plaintext || '').trim();
  if (!clean) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveBankKey(), iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptBankSecret(payload: string): string {
  const raw = String(payload || '').trim();
  if (!raw) return '';
  if (!raw.startsWith('enc:v1:')) return '';
  const parts = raw.slice('enc:v1:'.length).split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveBankKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Deterministic keyed HMAC-SHA256 digest of a normalized account number
 * so duplicate bank accounts are detected reliably without storing plaintext.
 */
export function hashBankAccountNumber(raw: string): string {
  const clean = normalizeAccountNumber(raw);
  if (!clean) return '';
  return crypto.createHmac('sha256', deriveBankKey()).update(`acct:${clean}`).digest('hex');
}
