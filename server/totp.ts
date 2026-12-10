import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function loadOrCreateMfaKey(): Buffer {
  const envKey = process.env.FIELD_ENCRYPTION_KEY?.trim() || process.env.MFA_ENCRYPTION_KEY?.trim();
  if (envKey && envKey.length >= 16) {
    return crypto.createHash('sha256').update(`gk-cms-mfa:${envKey}`).digest();
  }
  const keyPath = path.join(process.cwd(), 'data', '.mfa_key');
  try {
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (existing.length >= 32) {
        return crypto.createHash('sha256').update(`gk-cms-mfa:${existing}`).digest();
      }
    }
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(keyPath, generated, { mode: 0o600 });
    return crypto.createHash('sha256').update(`gk-cms-mfa:${generated}`).digest();
  } catch {
    const fallback = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
    return crypto.createHash('sha256').update(`gk-cms-mfa:${fallback}`).digest();
  }
}

const MFA_AES_KEY = loadOrCreateMfaKey();

export function encryptMfaSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MFA_AES_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

export function decryptMfaSecret(encoded: string): string {
  if (!encoded || !encoded.startsWith('v1:')) return '';
  const parts = encoded.split(':');
  if (parts.length !== 4) return '';
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const data = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', MFA_AES_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buf.length; i += 1) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = String(input || '')
    .toUpperCase()
    .replace(/=+$/g, '')
    .replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function buildOtpAuthUri(accountEmail: string, secret: string, issuer = 'GK CMS'): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountEmail || 'admin')}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function computeTotpCode(secret: string, timeMs = Date.now(), stepSeconds = 30): string {
  const key = base32Decode(secret);
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binCode % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, rawCode: string, driftSteps = 1, timeMs = Date.now()): boolean {
  const code = String(rawCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code) || !secret) return false;
  const inputBuf = Buffer.from(code, 'utf8');
  for (let delta = -driftSteps; delta <= driftSteps; delta += 1) {
    const candidate = computeTotpCode(secret, timeMs + delta * 30_000);
    const candBuf = Buffer.from(candidate, 'utf8');
    if (candBuf.length === inputBuf.length && crypto.timingSafeEqual(candBuf, inputBuf)) {
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 8): { plainCodes: string[]; hashedCodes: string[] } {
  const plainCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase(); // 10 hex chars
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    const salt = crypto.randomBytes(8).toString('hex');
    const hash = crypto.createHmac('sha256', MFA_AES_KEY).update(`${salt}:${raw}`).digest('hex');
    plainCodes.push(formatted);
    hashedCodes.push(`${salt}$${hash}`);
  }
  return { plainCodes, hashedCodes };
}

export function verifyAndConsumeRecoveryCode(
  inputCode: string,
  hashedCodes: string[]
): { valid: boolean; remaining: string[] } {
  const normalized = String(inputCode || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 8 || !Array.isArray(hashedCodes) || hashedCodes.length === 0) {
    return { valid: false, remaining: hashedCodes || [] };
  }
  let matchedIndex = -1;
  for (let i = 0; i < hashedCodes.length; i += 1) {
    const entry = hashedCodes[i];
    const parts = String(entry || '').split('$');
    if (parts.length !== 2) continue;
    const [salt, expectedHex] = parts;
    const computed = crypto.createHmac('sha256', MFA_AES_KEY).update(`${salt}:${normalized}`).digest();
    const expected = Buffer.from(expectedHex, 'hex');
    if (computed.length === expected.length && crypto.timingSafeEqual(computed, expected)) {
      matchedIndex = i;
      break;
    }
  }
  if (matchedIndex === -1) {
    return { valid: false, remaining: hashedCodes };
  }
  const remaining = hashedCodes.filter((_, idx) => idx !== matchedIndex);
  return { valid: true, remaining };
}

export function validateStrongPassword(
  password: string,
  isAdmin = false
): { valid: boolean; error?: string } {
  const pwd = String(password || '');
  if (isAdmin) {
    if (pwd.length < 10) {
      return { valid: false, error: 'Admin password must be at least 10 characters long.' };
    }
    const hasUpper = /[A-Z]/.test(pwd);
    const hasLower = /[a-z]/.test(pwd);
    const hasDigit = /\d/.test(pwd);
    const hasSpecial = /[^A-Za-z0-9]/.test(pwd);
    if (!(hasUpper && hasLower && hasDigit && hasSpecial)) {
      return {
        valid: false,
        error:
          'Admin password must include at least one uppercase letter, one lowercase letter, one number, and one special character.',
      };
    }
    return { valid: true };
  }
  if (pwd.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (!(/[A-Za-z]/.test(pwd) && /\d/.test(pwd))) {
    return { valid: false, error: 'Password must include both letters and numbers.' };
  }
  return { valid: true };
}
