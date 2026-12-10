import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * Encrypted Backup Envelope (AES-256-GCM)
 * Format:
 *   [6 bytes magic: "GKENC1"]
 *   [4 bytes big-endian uint32 header length]
 *   [N bytes UTF-8 JSON header: { v, algo, app_id, filename, sha256_plain, schema_version, created_at, iv_hex, auth_tag_hex }]
 *   [remaining bytes: AES-256-GCM ciphertext]
 *
 * Security invariant:
 * - Encryption key is NEVER stored inside the backup file, SQLite DB, or Google Drive.
 * - Key is derived from BACKUP_ENCRYPTION_KEY env var (preferred for production / cross-host restore)
 *   or an isolated server key file stored outside data/backups (data/.keys/backup.key, mode 0o600).
 */

const MAGIC = Buffer.from('GKENC1', 'ascii');
export const GK_CMS_APP_FINGERPRINT = 'com.gulshankumar.cms';

export interface EncryptedBackupHeader {
  v: 1;
  algo: 'aes-256-gcm';
  app_id: string;
  filename: string;
  sha256_plain: string;
  plain_size_bytes: number;
  schema_version: number;
  created_at: string;
  iv_hex: string;
  auth_tag_hex: string;
}

export interface BackupEncryptionKeyInfo {
  configured_via: 'env' | 'server_key_file';
  key_fingerprint: string;
  key_bytes: Buffer;
}

function resolveKeyFilePath(): string {
  const configuredDataDir = process.env.SQLITE_DATA_DIR?.trim();
  const dataDir = configuredDataDir ? path.resolve(configuredDataDir) : path.resolve(process.cwd(), 'data');
  return path.join(dataDir, '.keys', 'backup.key');
}

export function getBackupEncryptionKeyInfo(): BackupEncryptionKeyInfo {
  const envKey = String(process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (envKey.length >= 16) {
    const keyBytes = crypto.createHash('sha256').update(envKey, 'utf8').digest();
    const fingerprint = crypto.createHash('sha256').update(keyBytes).digest('hex').slice(0, 16);
    return {
      configured_via: 'env',
      key_fingerprint: fingerprint,
      key_bytes: keyBytes,
    };
  }

  const keyFile = resolveKeyFilePath();
  const keyDir = path.dirname(keyFile);
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });

  let rawHex = '';
  if (fs.existsSync(keyFile)) {
    rawHex = fs.readFileSync(keyFile, 'utf8').trim();
  }
  if (!/^[a-f0-9]{64}$/i.test(rawHex)) {
    rawHex = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(keyFile, `${rawHex}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(keyFile, 0o600);
    } catch {
      // ignore chmod on restricted filesystems
    }
  }

  const keyBytes = Buffer.from(rawHex, 'hex');
  const fingerprint = crypto.createHash('sha256').update(keyBytes).digest('hex').slice(0, 16);
  return {
    configured_via: 'server_key_file',
    key_fingerprint: fingerprint,
    key_bytes: keyBytes,
  };
}

export function isEncryptedBackupBuffer(buf: Buffer): boolean {
  return buf.length > 10 && buf.subarray(0, 6).equals(MAGIC);
}

export function encryptBackupBuffer(
  plainBuffer: Buffer,
  meta: { filename: string; schemaVersion: number; createdAt?: string }
): {
  encryptedBuffer: Buffer;
  header: EncryptedBackupHeader;
  encryptedSha256: string;
  keySource: 'env' | 'server_key_file';
} {
  const keyInfo = getBackupEncryptionKeyInfo();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyInfo.key_bytes, iv);
  const plainSha256 = crypto.createHash('sha256').update(plainBuffer).digest('hex');

  const aad = Buffer.from(`${GK_CMS_APP_FINGERPRINT}:${plainSha256}`, 'utf8');
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const header: EncryptedBackupHeader = {
    v: 1,
    algo: 'aes-256-gcm',
    app_id: GK_CMS_APP_FINGERPRINT,
    filename: path.basename(meta.filename),
    sha256_plain: plainSha256,
    plain_size_bytes: plainBuffer.length,
    schema_version: meta.schemaVersion,
    created_at: meta.createdAt || new Date().toISOString(),
    iv_hex: iv.toString('hex'),
    auth_tag_hex: authTag.toString('hex'),
  };

  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);

  const encryptedBuffer = Buffer.concat([MAGIC, lenBuf, headerBuf, ciphertext]);
  const encryptedSha256 = crypto.createHash('sha256').update(encryptedBuffer).digest('hex');

  return {
    encryptedBuffer,
    header,
    encryptedSha256,
    keySource: keyInfo.configured_via,
  };
}

export function decryptBackupBuffer(encryptedBuffer: Buffer): {
  plainBuffer: Buffer;
  header: EncryptedBackupHeader;
} {
  if (!isEncryptedBackupBuffer(encryptedBuffer)) {
    throw new Error('File is not a valid GK CMS encrypted backup (.gkenc)');
  }

  const headerLen = encryptedBuffer.readUInt32BE(6);
  if (headerLen <= 0 || headerLen > 65536 || 10 + headerLen >= encryptedBuffer.length) {
    throw new Error('Encrypted backup header is corrupted or truncated');
  }

  let header: EncryptedBackupHeader;
  try {
    header = JSON.parse(encryptedBuffer.subarray(10, 10 + headerLen).toString('utf8')) as EncryptedBackupHeader;
  } catch {
    throw new Error('Encrypted backup metadata header is unreadable');
  }

  if (header.v !== 1 || header.algo !== 'aes-256-gcm') {
    throw new Error(`Unsupported encrypted backup format (v=${header.v}, algo=${header.algo})`);
  }
  if (header.app_id !== GK_CMS_APP_FINGERPRINT) {
    throw new Error(
      `Backup application fingerprint mismatch (expected ${GK_CMS_APP_FINGERPRINT}, got ${header.app_id || 'unknown'}). Restore blocked.`
    );
  }

  const keyInfo = getBackupEncryptionKeyInfo();
  const iv = Buffer.from(header.iv_hex, 'hex');
  const authTag = Buffer.from(header.auth_tag_hex, 'hex');
  const ciphertext = encryptedBuffer.subarray(10 + headerLen);

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyInfo.key_bytes, iv);
    const aad = Buffer.from(`${GK_CMS_APP_FINGERPRINT}:${header.sha256_plain}`, 'utf8');
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plainBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    const actualSha256 = crypto.createHash('sha256').update(plainBuffer).digest('hex');
    if (actualSha256 !== header.sha256_plain) {
      throw new Error('Decrypted backup failed SHA-256 checksum verification');
    }
    if (plainBuffer.length !== header.plain_size_bytes) {
      throw new Error('Decrypted backup size mismatch');
    }
    return { plainBuffer, header };
  } catch (err) {
    if (err instanceof Error && (err.message.includes('SHA-256') || err.message.includes('size mismatch'))) {
      throw err;
    }
    throw new Error(
      'Unable to decrypt backup file. Verify that BACKUP_ENCRYPTION_KEY matches the key used to create this backup and that the file was not tampered with.'
    );
  }
}
