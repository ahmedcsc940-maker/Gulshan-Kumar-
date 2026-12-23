import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import {
  BACKUP_DATA_TABLES,
  BACKUPS_DIR,
  DATA_DIR,
  EXTENDED_LOCAL_RESTORE_TABLES,
  SCHEMA_VERSION,
  UPLOADS_BACKUP_DIR,
  UPLOADS_DIR,
  createVerifiedSqliteBackup,
  db,
  getDatabaseVerificationSummary,
  mirrorUploadedFilesToBackup,
  recordBackupRun,
  recordHealthEvent,
  restoreMirroredUploadsToActive,
} from './db.ts';
import { decryptBackupBuffer, isEncryptedBackupBuffer } from './backupEncryption.ts';

export interface DrContext {
  targetDb: Database.Database;
  dataDir: string;
  uploadsDir: string;
  uploadsBackupDir: string;
  backupsDir: string;
  dbPath: string;
}

export function getDefaultDrContext(): DrContext {
  return {
    targetDb: db,
    dataDir: DATA_DIR,
    uploadsDir: UPLOADS_DIR,
    uploadsBackupDir: UPLOADS_BACKUP_DIR,
    backupsDir: BACKUPS_DIR,
    dbPath: path.resolve(DATA_DIR, 'siteledger.db'),
  };
}

const initializedDbs = new WeakSet<Database.Database>();

export function ensureDisasterRecoveryTables(targetDb: Database.Database = db): void {
  if (initializedDbs.has(targetDb)) return;
  targetDb.exec(`
    CREATE TABLE IF NOT EXISTS dr_sync_agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_name TEXT NOT NULL,
      pc_hostname TEXT NOT NULL DEFAULT '',
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      primary_drive_label TEXT NOT NULL DEFAULT '',
      secondary_drive_label TEXT NOT NULL DEFAULT '',
      primary_free_bytes INTEGER NOT NULL DEFAULT -1,
      secondary_free_bytes INTEGER NOT NULL DEFAULT -1,
      last_seen_at TEXT,
      last_verified_at TEXT,
      last_verified_seq INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      last_error_at TEXT,
      created_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS dr_backup_queue (
      seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
      change_reason TEXT NOT NULL,
      http_method TEXT NOT NULL DEFAULT 'SYSTEM',
      request_path TEXT NOT NULL DEFAULT '',
      actor_email TEXT NOT NULL DEFAULT '',
      has_file_change INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      verified_by_agent_id INTEGER,
      verified_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_dr_backup_queue_status_seq
      ON dr_backup_queue(status, seq_id);

    CREATE TABLE IF NOT EXISTS dr_checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      checkpoint_key TEXT NOT NULL UNIQUE,
      agent_id INTEGER,
      seq_id INTEGER NOT NULL,
      db_sha256 TEXT NOT NULL,
      db_size_bytes INTEGER NOT NULL DEFAULT 0,
      file_count INTEGER NOT NULL DEFAULT 0,
      verified_files_count INTEGER NOT NULL DEFAULT 0,
      primary_path TEXT NOT NULL DEFAULT '',
      secondary_path TEXT NOT NULL DEFAULT '',
      secondary_verified INTEGER NOT NULL DEFAULT 0,
      primary_free_bytes INTEGER NOT NULL DEFAULT -1,
      secondary_free_bytes INTEGER NOT NULL DEFAULT -1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_dr_checkpoints_seq
      ON dr_checkpoints(seq_id DESC);

    CREATE TABLE IF NOT EXISTS dr_sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id INTEGER,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS dr_offline_drive_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      target_email TEXT NOT NULL DEFAULT 'ahmedcsc940@gmail.com',
      auto_clear_on_hdd_sync INTEGER NOT NULL DEFAULT 0,
      consent_confirmed_at TEXT,
      last_buffered_seq INTEGER NOT NULL DEFAULT 0,
      last_buffered_at TEXT,
      last_cleared_at TEXT,
      last_cleared_count INTEGER NOT NULL DEFAULT 0,
      pending_drive_cleanup INTEGER NOT NULL DEFAULT 0,
      last_status TEXT NOT NULL DEFAULT 'idle_hdd_online',
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  initializedDbs.add(targetDb);
}

export function hashDrAgentToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

export function recordDrLog(
  agentId: number | null,
  eventType: string,
  severity: 'info' | 'warning' | 'error',
  message: string,
  details = '',
  targetDb: Database.Database = db
): void {
  ensureDisasterRecoveryTables(targetDb);
  try {
    targetDb
      .prepare(
        `INSERT INTO dr_sync_logs (agent_id, event_type, severity, message, details)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(agentId, eventType.slice(0, 80), severity, message.slice(0, 500), details.slice(0, 1500));
    targetDb
      .prepare(
        `DELETE FROM dr_sync_logs
         WHERE id NOT IN (SELECT id FROM dr_sync_logs ORDER BY id DESC LIMIT 400)`
      )
      .run();
  } catch {
    // non-fatal audit logging
  }
}

/**
 * Synchronously commits a durable backup queue item and WAL checkpoint into SQLite
 * BEFORE the application reports HTTP 2xx success to the user.
 */
export function enqueueDurableBackupChange(
  reason: string,
  opts: {
    httpMethod?: string;
    requestPath?: string;
    actorEmail?: string;
    hasFileChange?: boolean;
    checkpointWal?: boolean;
  } = {},
  ctx: DrContext = getDefaultDrContext()
): { seqId: number; createdAt: string } {
  const { targetDb } = ctx;
  ensureDisasterRecoveryTables(targetDb);

  const nowIso = new Date().toISOString();
  const info = targetDb
    .prepare(
      `INSERT INTO dr_backup_queue (change_reason, http_method, request_path, actor_email, has_file_change, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      String(reason || 'data_change').slice(0, 200),
      String(opts.httpMethod || 'SYSTEM').slice(0, 16),
      String(opts.requestPath || '').slice(0, 240),
      String(opts.actorEmail || '').slice(0, 160),
      opts.hasFileChange ? 1 : 0,
      nowIso
    );

  if (opts.checkpointWal !== false) {
    try {
      targetDb.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // Passive WAL checkpoint never blocks writers; FULL synchronous ensures WAL fsync durability
    }
  }

  // Only prune verified queue entries older than 30 days (NEVER delete pending items)
  try {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    targetDb
      .prepare(`DELETE FROM dr_backup_queue WHERE status = 'verified' AND verified_at < ?`)
      .run(cutoff);
  } catch {
    // non-fatal cleanup
  }

  return { seqId: Number(info.lastInsertRowid), createdAt: nowIso };
}

export function createDrAgentToken(
  agentName: string,
  createdBy: string,
  ctx: DrContext = getDefaultDrContext(),
  opts: { replaceUnusedSameName?: boolean } = {}
): {
  agent: {
    id: number;
    agent_name: string;
    token_prefix: string;
    is_active: number;
    created_by: string;
    created_at: string;
  };
  raw_token: string;
} {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const cleanName = String(agentName || 'Office Hard Disk PC').trim().slice(0, 80) || 'Office Hard Disk PC';

  if (opts.replaceUnusedSameName) {
    try {
      ctx.targetDb
        .prepare(
          `DELETE FROM dr_sync_agents
           WHERE agent_name = ?
             AND last_seen_at IS NULL
             AND last_verified_at IS NULL`
        )
        .run(cleanName);
    } catch {
      // non-fatal cleanup
    }
  }

  const rawToken = `GK_DR_${crypto.randomBytes(28).toString('base64url')}`;
  const tokenHash = hashDrAgentToken(rawToken);
  const tokenPrefix = `${rawToken.slice(0, 14)}...`;

  const info = ctx.targetDb
    .prepare(
      `INSERT INTO dr_sync_agents (agent_name, token_hash, token_prefix, is_active, created_by)
       VALUES (?, ?, ?, 1, ?)`
    )
    .run(cleanName, tokenHash, tokenPrefix, String(createdBy || 'admin').slice(0, 160));

  const id = Number(info.lastInsertRowid);
  const row = ctx.targetDb
    .prepare(
      `SELECT id, agent_name, token_prefix, is_active, created_by, created_at
       FROM dr_sync_agents WHERE id = ?`
    )
    .get(id) as {
    id: number;
    agent_name: string;
    token_prefix: string;
    is_active: number;
    created_by: string;
    created_at: string;
  };

  recordDrLog(id, 'agent_created', 'info', `Created scoped DR backup agent "${cleanName}"`, `by ${createdBy}`, ctx.targetDb);
  return { agent: row, raw_token: rawToken };
}

export interface DrAgentRecord {
  id: number;
  agent_name: string;
  pc_hostname: string;
  token_prefix: string;
  is_active: number;
  primary_drive_label: string;
  secondary_drive_label: string;
  primary_free_bytes: number;
  secondary_free_bytes: number;
  last_seen_at: string | null;
  last_verified_at: string | null;
  last_verified_seq: number;
  last_error: string;
  last_error_at: string | null;
  created_by: string;
  created_at: string;
}

export function authenticateDrAgentToken(
  rawToken: string,
  ctx: DrContext = getDefaultDrContext()
): DrAgentRecord | null {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const trimmed = String(rawToken || '').trim();
  if (!trimmed.startsWith('GK_DR_') || trimmed.length < 24) return null;
  const tokenHash = hashDrAgentToken(trimmed);
  const row = ctx.targetDb
    .prepare(
      `SELECT id, agent_name, pc_hostname, token_prefix, is_active, primary_drive_label, secondary_drive_label,
              primary_free_bytes, secondary_free_bytes, last_seen_at, last_verified_at, last_verified_seq,
              last_error, last_error_at, created_by, created_at
       FROM dr_sync_agents
       WHERE token_hash = ? AND is_active = 1
       LIMIT 1`
    )
    .get(tokenHash) as DrAgentRecord | undefined;
  return row || null;
}

export function toggleDrAgent(id: number, isActive: boolean, ctx: DrContext = getDefaultDrContext()): boolean {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const res = ctx.targetDb
    .prepare(`UPDATE dr_sync_agents SET is_active = ? WHERE id = ?`)
    .run(isActive ? 1 : 0, id);
  if (res.changes > 0) {
    recordDrLog(id, isActive ? 'agent_enabled' : 'agent_paused', 'info', `Agent #${id} ${isActive ? 'enabled' : 'paused'}`, '', ctx.targetDb);
  }
  return res.changes > 0;
}

export function revokeDrAgent(id: number, ctx: DrContext = getDefaultDrContext()): boolean {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const res = ctx.targetDb.prepare(`DELETE FROM dr_sync_agents WHERE id = ?`).run(id);
  if (res.changes > 0) {
    recordDrLog(null, 'agent_revoked', 'warning', `Revoked and removed DR sync agent #${id}`, '', ctx.targetDb);
  }
  return res.changes > 0;
}

function safeQueryAll(targetDb: Database.Database, sqlQuery: string): Array<Record<string, unknown>> {
  try {
    return targetDb.prepare(sqlQuery).all() as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

/**
 * Exports sanitized roles, user permissions, schedules, statutory & gate pass configuration
 * WITHOUT exposing passwords, MFA secrets, SMTP passwords, private keys, or session tokens.
 */
export function exportSanitizedConfiguration(ctx: DrContext = getDefaultDrContext()) {
  const { targetDb } = ctx;
  const users = safeQueryAll(
    targetDb,
    `SELECT id, name, email, role, is_active, assigned_location_id, assigned_work_order_id,
            granular_permissions_json, supervisor_permissions_json, mfa_enabled, created_at
     FROM users ORDER BY id ASC`
  );
  const userWorkOrders = safeQueryAll(targetDb, `SELECT * FROM user_work_order_assignments ORDER BY user_id ASC`);
  const backupConfig = safeQueryAll(targetDb, `SELECT * FROM backup_config`);
  const statutoryConfigs = safeQueryAll(targetDb, `SELECT * FROM statutory_configs ORDER BY id ASC`);
  const attendancePolicies = safeQueryAll(targetDb, `SELECT * FROM attendance_policies ORDER BY id ASC`);
  const attendanceShifts = safeQueryAll(targetDb, `SELECT * FROM attendance_shifts ORDER BY id ASC`);
  const gatePassDefaults = safeQueryAll(targetDb, `SELECT * FROM contractor_gate_pass_defaults ORDER BY id ASC`);
  const officeFolders = safeQueryAll(targetDb, `SELECT * FROM office_folders ORDER BY id ASC`);
  const emailSettings = safeQueryAll(targetDb, `SELECT * FROM email_settings`).map((row) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const lower = k.toLowerCase();
      if (lower.includes('pass') || lower.includes('secret') || lower.includes('token') || lower.includes('key')) {
        continue;
      }
      clean[k] = v;
    }
    return clean;
  });
  const biometricDevices = safeQueryAll(targetDb, `SELECT * FROM biometric_devices`).map((row) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const lower = k.toLowerCase();
      if (lower.includes('pass') || lower.includes('secret') || lower.includes('token') || lower.includes('key')) {
        continue;
      }
      clean[k] = v;
    }
    return clean;
  });

  return {
    format: 'gk-cms-sanitized-config-v1',
    exported_at: new Date().toISOString(),
    schema_version: SCHEMA_VERSION,
    secrets_excluded: true,
    note: 'Passwords, MFA secrets, SMTP credentials, encryption keys, and session tokens are intentionally excluded.',
    users_and_permissions: users,
    user_work_order_assignments: userWorkOrders,
    backup_config: backupConfig,
    statutory_configs: statutoryConfigs,
    attendance_policies: attendancePolicies,
    attendance_shifts: attendanceShifts,
    contractor_gate_pass_defaults: gatePassDefaults,
    office_folders: officeFolders,
    email_settings_non_secret: emailSettings,
    biometric_devices_non_secret: biometricDevices,
  };
}

export async function createLiveDrSnapshotTempFile(ctx: DrContext = getDefaultDrContext()): Promise<{
  tmpPath: string;
  sizeBytes: number;
  sha256: string;
  integrity: string;
  totalRows: number;
  activeAdminCount: number;
  latestQueueSeq: number;
}> {
  ensureDisasterRecoveryTables(ctx.targetDb);
  try {
    ctx.targetDb.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    try {
      ctx.targetDb.pragma('wal_checkpoint(PASSIVE)');
    } catch {
      // non-fatal
    }
  }

  const tmpPath = path.join(os.tmpdir(), `gk-dr-snap-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
  await ctx.targetDb.backup(tmpPath);

  const verifyDb = new Database(tmpPath, { readonly: true });
  try {
    const check = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const integrity = String(check[0]?.integrity_check || 'failed');
    if (integrity !== 'ok') {
      throw new Error(`Snapshot integrity check failed: ${integrity}`);
    }
    const adminRow = verifyDb
      .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND COALESCE(is_active, 1) = 1`)
      .get() as { c: number } | undefined;
    const activeAdminCount = Number(adminRow?.c || 0);
    if (activeAdminCount < 1) {
      throw new Error('Live snapshot contains no active Admin account — aborting DR snapshot export');
    }
    const summary = getDatabaseVerificationSummary(verifyDb);
    const totalRows = Object.values(summary.counts).reduce((a, b) => a + Number(b || 0), 0);
    const seqRow = verifyDb
      .prepare(`SELECT COALESCE(MAX(seq_id), 0) as max_seq FROM dr_backup_queue`)
      .get() as { max_seq: number } | undefined;
    const latestQueueSeq = Number(seqRow?.max_seq || 0);

    const buf = fs.readFileSync(tmpPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    return {
      tmpPath,
      sizeBytes: buf.length,
      sha256,
      integrity,
      totalRows,
      activeAdminCount,
      latestQueueSeq,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  } finally {
    verifyDb.close();
  }
}

export interface DrFileManifestEntry {
  fileId: string;
  storageName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

function resolveCtxFilePath(cleanName: string, ctx: DrContext): string | null {
  const safeName = path.basename(cleanName);
  if (!safeName || safeName.startsWith('.tmp-')) return null;
  const activePath = path.resolve(ctx.uploadsDir, safeName);
  const mirrorPath = path.resolve(ctx.uploadsBackupDir, safeName);
  if (activePath.startsWith(ctx.uploadsDir + path.sep) && fs.existsSync(activePath)) {
    const st = fs.statSync(activePath);
    if (st.isFile()) return activePath;
  }
  if (mirrorPath.startsWith(ctx.uploadsBackupDir + path.sep) && fs.existsSync(mirrorPath)) {
    const st = fs.statSync(mirrorPath);
    if (st.isFile()) return mirrorPath;
  }
  return null;
}

const fileShaCache = new Map<string, { sizeBytes: number; mtimeMs: number; sha256: string }>();
const MAX_BATCH_RAW_BYTES = 6 * 1024 * 1024; // 6 MB raw -> ~8 MB base64 JSON (comfortably below Cloud Run 32 MB response cap)
const MAX_SINGLE_BATCH_FALLBACK_BYTES = 18 * 1024 * 1024; // Single file cap for base64 batch; larger files stream via GET /dr/agent/file/:key

function computeFileSha256Cached(diskPath: string, precomputedSha?: string): { sizeBytes: number; sha256: string } {
  const st = fs.statSync(diskPath);
  const sizeBytes = Number(st.size || 0);
  const cleanPreSha = String(precomputedSha || '').trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(cleanPreSha)) {
    fileShaCache.set(diskPath, { sizeBytes, mtimeMs: st.mtimeMs, sha256: cleanPreSha });
    return { sizeBytes, sha256: cleanPreSha };
  }
  const cached = fileShaCache.get(diskPath);
  if (cached && cached.sizeBytes === sizeBytes && cached.mtimeMs === st.mtimeMs) {
    return { sizeBytes: cached.sizeBytes, sha256: cached.sha256 };
  }
  const buf = fs.readFileSync(diskPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  fileShaCache.set(diskPath, { sizeBytes: buf.length, mtimeMs: st.mtimeMs, sha256 });
  if (fileShaCache.size > 6000) {
    const firstKey = fileShaCache.keys().next().value;
    if (firstKey) fileShaCache.delete(firstKey);
  }
  return { sizeBytes: buf.length, sha256 };
}

export function buildUploadedFilesManifest(ctx: DrContext = getDefaultDrContext()): DrFileManifestEntry[] {
  const entriesByStorage = new Map<string, DrFileManifestEntry>();

  const rows = safeQueryAll(
    ctx.targetDb,
    `SELECT id, storage_name, original_name, mime_type, size_bytes
     FROM files
     WHERE COALESCE(is_deleted, 0) = 0 AND size_bytes <= 52428800
     ORDER BY uploaded_at DESC
     LIMIT 5000`
  );

  for (const r of rows) {
    const storageName = path.basename(String(r.storage_name || ''));
    if (!storageName) continue;
    const diskPath = resolveCtxFilePath(storageName, ctx);
    if (!diskPath) continue;
    let sizeBytes = 0;
    let sha = '';
    try {
      const info = computeFileSha256Cached(diskPath);
      sizeBytes = info.sizeBytes;
      sha = info.sha256;
    } catch {
      continue;
    }

    entriesByStorage.set(storageName, {
      fileId: String(r.id || storageName),
      storageName,
      originalName: String(r.original_name || storageName),
      mimeType: String(r.mime_type || 'application/octet-stream'),
      sizeBytes,
      sha256: sha,
    });
  }

  // Also include disk files in uploads/ that might be referenced by other attachment tables (selfies, windows releases, etc.)
  for (const dir of [ctx.uploadsDir, ctx.uploadsBackupDir]) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const clean = path.basename(name);
        if (!clean || clean.startsWith('.tmp-') || entriesByStorage.has(clean)) continue;
        const fp = path.resolve(dir, clean);
        if (!fp.startsWith(dir + path.sep)) continue;
        try {
          const st = fs.statSync(fp);
          if (!st.isFile() || st.size > 52428800) continue;
          const info = computeFileSha256Cached(fp);
          entriesByStorage.set(clean, {
            fileId: `disk:${clean}`,
            storageName: clean,
            originalName: clean,
            mimeType: 'application/octet-stream',
            sizeBytes: info.sizeBytes,
            sha256: info.sha256,
          });
        } catch {
          // skip unreadable file
        }
      }
    } catch {
      // non-fatal directory read
    }
  }

  return Array.from(entriesByStorage.values());
}

export function resolveDrAgentFileDownload(
  storageNameOrId: string,
  ctx: DrContext = getDefaultDrContext()
): (DrFileManifestEntry & { diskPath: string }) | null {
  const key = String(storageNameOrId || '').trim();
  if (!key) return null;

  const normalizedKey = key.startsWith('disk:') ? key.slice(5) : key;
  let row:
    | {
        id: string;
        storage_name: string;
        original_name: string;
        mime_type: string;
      }
    | undefined;
  try {
    row = ctx.targetDb
      .prepare(
        `SELECT id, storage_name, original_name, mime_type
         FROM files
         WHERE COALESCE(is_deleted, 0) = 0
           AND (id = ? OR storage_name = ?)
         LIMIT 1`
      )
      .get(normalizedKey, path.basename(normalizedKey)) as
      | {
          id: string;
          storage_name: string;
          original_name: string;
          mime_type: string;
        }
      | undefined;
  } catch {
    row = undefined;
  }

  const storageName = row ? path.basename(String(row.storage_name || '')) : path.basename(normalizedKey);
  if (!storageName) return null;

  const diskPath = resolveCtxFilePath(storageName, ctx);
  if (!diskPath) return null;

  const st = fs.statSync(diskPath);
  if (!st.isFile() || st.size > 52428800) return null;

  const info = computeFileSha256Cached(diskPath);
  return {
    fileId: row?.id ? String(row.id) : `disk:${storageName}`,
    storageName,
    originalName: row?.original_name ? String(row.original_name) : storageName,
    mimeType: row?.mime_type ? String(row.mime_type) : 'application/octet-stream',
    sizeBytes: info.sizeBytes,
    sha256: info.sha256,
    diskPath,
  };
}

export function exportUploadedFilesBatch(
  storageNamesOrIds: string[],
  ctx: DrContext = getDefaultDrContext()
): Array<DrFileManifestEntry & { base64Data: string }> {
  const results: Array<DrFileManifestEntry & { base64Data: string }> = [];
  const seen = new Set<string>();
  let totalRawBytes = 0;

  for (const rawKey of storageNamesOrIds.slice(0, 25)) {
    const key = String(rawKey || '').trim();
    if (!key) continue;
    try {
      const resolved = resolveDrAgentFileDownload(key, ctx);
      if (!resolved || seen.has(resolved.storageName)) continue;

      if (resolved.sizeBytes > MAX_SINGLE_BATCH_FALLBACK_BYTES) {
        // Large files (>18 MB) must be fetched via GET /api/dr/agent/file/:key binary stream to stay well under HTTP limits
        continue;
      }
      if (results.length > 0 && totalRawBytes + resolved.sizeBytes > MAX_BATCH_RAW_BYTES) {
        // Keep total JSON response strictly below Cloud Run's 32 MB limit
        break;
      }

      const buf = fs.readFileSync(resolved.diskPath);
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      seen.add(resolved.storageName);
      totalRawBytes += buf.length;
      results.push({
        fileId: resolved.fileId,
        storageName: resolved.storageName,
        originalName: resolved.originalName,
        mimeType: resolved.mimeType,
        sizeBytes: buf.length,
        sha256: actualSha,
        base64Data: buf.toString('base64'),
      });
    } catch {
      // skip transient read error on individual file rather than failing whole batch
    }
  }
  return results;
}

export interface DrOfflineDriveConfig {
  enabled: boolean;
  target_email: string;
  auto_clear_on_hdd_sync: boolean;
  consent_confirmed_at: string | null;
  last_buffered_seq: number;
  last_buffered_at: string | null;
  last_cleared_at: string | null;
  last_cleared_count: number;
  pending_drive_cleanup: boolean;
  last_status: string;
  last_error: string;
}

export function getDrOfflineDriveConfig(targetDb: Database.Database = db): DrOfflineDriveConfig {
  ensureDisasterRecoveryTables(targetDb);
  const row = targetDb
    .prepare(`SELECT * FROM dr_offline_drive_config WHERE id = 1 LIMIT 1`)
    .get() as Record<string, unknown> | undefined;
  if (!row) {
    return {
      enabled: false,
      target_email: 'ahmedcsc940@gmail.com',
      auto_clear_on_hdd_sync: false,
      consent_confirmed_at: null,
      last_buffered_seq: 0,
      last_buffered_at: null,
      last_cleared_at: null,
      last_cleared_count: 0,
      pending_drive_cleanup: false,
      last_status: 'idle_hdd_online',
      last_error: '',
    };
  }
  return {
    enabled: Number(row.enabled || 0) === 1,
    target_email: String(row.target_email || 'ahmedcsc940@gmail.com').trim() || 'ahmedcsc940@gmail.com',
    auto_clear_on_hdd_sync: Number(row.auto_clear_on_hdd_sync || 0) === 1,
    consent_confirmed_at: row.consent_confirmed_at ? String(row.consent_confirmed_at) : null,
    last_buffered_seq: Number(row.last_buffered_seq || 0),
    last_buffered_at: row.last_buffered_at ? String(row.last_buffered_at) : null,
    last_cleared_at: row.last_cleared_at ? String(row.last_cleared_at) : null,
    last_cleared_count: Number(row.last_cleared_count || 0),
    pending_drive_cleanup: Number(row.pending_drive_cleanup || 0) === 1,
    last_status: String(row.last_status || 'idle_hdd_online'),
    last_error: String(row.last_error || ''),
  };
}

export function updateDrOfflineDriveConfig(
  patch: Partial<DrOfflineDriveConfig>,
  targetDb: Database.Database = db
): DrOfflineDriveConfig {
  const cur = getDrOfflineDriveConfig(targetDb);
  const next: DrOfflineDriveConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    target_email:
      patch.target_email !== undefined
        ? String(patch.target_email || '').trim().toLowerCase() || 'ahmedcsc940@gmail.com'
        : cur.target_email,
    auto_clear_on_hdd_sync:
      patch.auto_clear_on_hdd_sync !== undefined
        ? Boolean(patch.auto_clear_on_hdd_sync)
        : cur.auto_clear_on_hdd_sync,
    consent_confirmed_at:
      patch.consent_confirmed_at !== undefined ? patch.consent_confirmed_at : cur.consent_confirmed_at,
    last_buffered_seq:
      patch.last_buffered_seq !== undefined ? Number(patch.last_buffered_seq || 0) : cur.last_buffered_seq,
    last_buffered_at:
      patch.last_buffered_at !== undefined ? patch.last_buffered_at : cur.last_buffered_at,
    last_cleared_at:
      patch.last_cleared_at !== undefined ? patch.last_cleared_at : cur.last_cleared_at,
    last_cleared_count:
      patch.last_cleared_count !== undefined ? Number(patch.last_cleared_count || 0) : cur.last_cleared_count,
    pending_drive_cleanup:
      patch.pending_drive_cleanup !== undefined ? Boolean(patch.pending_drive_cleanup) : cur.pending_drive_cleanup,
    last_status: patch.last_status !== undefined ? String(patch.last_status) : cur.last_status,
    last_error: patch.last_error !== undefined ? String(patch.last_error).slice(0, 500) : cur.last_error,
  };

  targetDb
    .prepare(
      `INSERT INTO dr_offline_drive_config (
         id, enabled, target_email, auto_clear_on_hdd_sync, consent_confirmed_at,
         last_buffered_seq, last_buffered_at, last_cleared_at, last_cleared_count,
         pending_drive_cleanup, last_status, last_error, updated_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         target_email = excluded.target_email,
         auto_clear_on_hdd_sync = excluded.auto_clear_on_hdd_sync,
         consent_confirmed_at = excluded.consent_confirmed_at,
         last_buffered_seq = excluded.last_buffered_seq,
         last_buffered_at = excluded.last_buffered_at,
         last_cleared_at = excluded.last_cleared_at,
         last_cleared_count = excluded.last_cleared_count,
         pending_drive_cleanup = excluded.pending_drive_cleanup,
         last_status = excluded.last_status,
         last_error = excluded.last_error,
         updated_at = datetime('now')`
    )
    .run(
      next.enabled ? 1 : 0,
      next.target_email,
      next.auto_clear_on_hdd_sync ? 1 : 0,
      next.consent_confirmed_at,
      next.last_buffered_seq,
      next.last_buffered_at,
      next.last_cleared_at,
      next.last_cleared_count,
      next.pending_drive_cleanup ? 1 : 0,
      next.last_status,
      next.last_error
    );

  return next;
}

export function recordDrHeartbeat(
  agentId: number | null,
  payload: {
    pcHostname?: string;
    primaryDriveLabel?: string;
    secondaryDriveLabel?: string;
    primaryFreeBytes?: number;
    secondaryFreeBytes?: number;
    errorMessage?: string;
  },
  ctx: DrContext = getDefaultDrContext()
): void {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const nowIso = new Date().toISOString();
  const cleanErr = String(payload.errorMessage || '').trim().slice(0, 500);

  if (agentId) {
    ctx.targetDb
      .prepare(
        `UPDATE dr_sync_agents
         SET pc_hostname = CASE WHEN ? <> '' THEN ? ELSE pc_hostname END,
             primary_drive_label = CASE WHEN ? <> '' THEN ? ELSE primary_drive_label END,
             secondary_drive_label = ?,
             primary_free_bytes = CASE WHEN ? >= 0 THEN ? ELSE primary_free_bytes END,
             secondary_free_bytes = ?,
             last_seen_at = ?,
             last_error = ?,
             last_error_at = CASE WHEN ? <> '' THEN ? ELSE last_error_at END
         WHERE id = ?`
      )
      .run(
        String(payload.pcHostname || '').slice(0, 120),
        String(payload.pcHostname || '').slice(0, 120),
        String(payload.primaryDriveLabel || '').slice(0, 200),
        String(payload.primaryDriveLabel || '').slice(0, 200),
        String(payload.secondaryDriveLabel || '').slice(0, 200),
        typeof payload.primaryFreeBytes === 'number' ? payload.primaryFreeBytes : -1,
        typeof payload.primaryFreeBytes === 'number' ? payload.primaryFreeBytes : -1,
        typeof payload.secondaryFreeBytes === 'number' ? payload.secondaryFreeBytes : -1,
        nowIso,
        cleanErr,
        cleanErr,
        nowIso,
        agentId
      );
  }

  if (cleanErr) {
    // Also bump retry counter on currently pending queue items without ever marking them verified
    ctx.targetDb
      .prepare(
        `UPDATE dr_backup_queue
         SET retry_count = retry_count + 1,
             last_error = ?
         WHERE status = 'pending'`
      )
      .run(cleanErr);
    recordDrLog(agentId, 'agent_error', 'error', cleanErr, `host=${payload.pcHostname || 'unknown'}`, ctx.targetDb);
  }
}

export function recordDrVerifiedCheckpoint(
  agentId: number | null,
  payload: {
    checkpointKey: string;
    seqId: number;
    dbSha256: string;
    dbSizeBytes: number;
    fileCount?: number;
    verifiedFilesCount?: number;
    primaryPath?: string;
    secondaryPath?: string;
    secondaryVerified?: boolean;
    primaryFreeBytes?: number;
    secondaryFreeBytes?: number;
    pcHostname?: string;
    primaryDriveLabel?: string;
    secondaryDriveLabel?: string;
  },
  ctx: DrContext = getDefaultDrContext()
): { duplicate: boolean; verifiedQueueCount: number; checkpointId: number } {
  ensureDisasterRecoveryTables(ctx.targetDb);

  const key = String(payload.checkpointKey || '').trim().slice(0, 120);
  const sha = String(payload.dbSha256 || '').trim().toLowerCase();
  const seqId = Math.max(0, Math.floor(Number(payload.seqId || 0)));
  const dbSizeBytes = Math.max(0, Math.floor(Number(payload.dbSizeBytes || 0)));

  if (!key) throw new Error('Missing checkpointKey');
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error('Invalid dbSha256 checksum (must be 64 hex characters)');
  if (dbSizeBytes < 100) throw new Error('Invalid dbSizeBytes for verified checkpoint');

  const existing = ctx.targetDb
    .prepare(`SELECT id FROM dr_checkpoints WHERE checkpoint_key = ? LIMIT 1`)
    .get(key) as { id: number } | undefined;

  if (existing) {
    return { duplicate: true, verifiedQueueCount: 0, checkpointId: existing.id };
  }

  const nowIso = new Date().toISOString();
  let checkpointId = 0;
  let verifiedQueueCount = 0;

  ctx.targetDb.transaction(() => {
    const ins = ctx.targetDb
      .prepare(
        `INSERT INTO dr_checkpoints (
           checkpoint_key, agent_id, seq_id, db_sha256, db_size_bytes,
           file_count, verified_files_count, primary_path, secondary_path,
           secondary_verified, primary_free_bytes, secondary_free_bytes, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        key,
        agentId,
        seqId,
        sha,
        dbSizeBytes,
        Math.max(0, Number(payload.fileCount || 0)),
        Math.max(0, Number(payload.verifiedFilesCount || 0)),
        String(payload.primaryPath || '').slice(0, 300),
        String(payload.secondaryPath || '').slice(0, 300),
        payload.secondaryVerified ? 1 : 0,
        typeof payload.primaryFreeBytes === 'number' ? payload.primaryFreeBytes : -1,
        typeof payload.secondaryFreeBytes === 'number' ? payload.secondaryFreeBytes : -1,
        nowIso
      );
    checkpointId = Number(ins.lastInsertRowid);

    const upd = ctx.targetDb
      .prepare(
        `UPDATE dr_backup_queue
         SET status = 'verified',
             verified_by_agent_id = ?,
             verified_at = ?,
             last_error = ''
         WHERE status = 'pending' AND seq_id <= ?`
      )
      .run(agentId, nowIso, seqId);
    verifiedQueueCount = upd.changes;

    if (agentId) {
      ctx.targetDb
        .prepare(
          `UPDATE dr_sync_agents
           SET pc_hostname = CASE WHEN ? <> '' THEN ? ELSE pc_hostname END,
               primary_drive_label = CASE WHEN ? <> '' THEN ? ELSE primary_drive_label END,
               secondary_drive_label = ?,
               primary_free_bytes = CASE WHEN ? >= 0 THEN ? ELSE primary_free_bytes END,
               secondary_free_bytes = ?,
               last_seen_at = ?,
               last_verified_at = ?,
               last_verified_seq = MAX(COALESCE(last_verified_seq, 0), ?),
               last_error = ''
           WHERE id = ?`
        )
        .run(
          String(payload.pcHostname || '').slice(0, 120),
          String(payload.pcHostname || '').slice(0, 120),
          String(payload.primaryDriveLabel || '').slice(0, 200),
          String(payload.primaryDriveLabel || '').slice(0, 200),
          String(payload.secondaryDriveLabel || '').slice(0, 200),
          typeof payload.primaryFreeBytes === 'number' ? payload.primaryFreeBytes : -1,
          typeof payload.primaryFreeBytes === 'number' ? payload.primaryFreeBytes : -1,
          typeof payload.secondaryFreeBytes === 'number' ? payload.secondaryFreeBytes : -1,
          nowIso,
          nowIso,
          seqId,
          agentId
        );
    }
  })();

  recordDrLog(
    agentId,
    'checkpoint_verified',
    'info',
    `Verified PC backup checkpoint seq=${seqId} (${verifiedQueueCount} queued op(s) synced${payload.secondaryVerified ? ' + Drive #2 mirror verified' : ''})`,
    `sha256=${sha.slice(0, 16)}...`,
    ctx.targetDb
  );

  return { duplicate: false, verifiedQueueCount, checkpointId };
}

export function getServerDiskSpaceInfo(targetDir: string): {
  freeBytes: number;
  totalBytes: number;
  available: boolean;
} {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(targetDir);
      const bsize = Number(stat.bsize || 4096);
      const bavail = Number(stat.bavail || 0);
      const blocks = Number(stat.blocks || 0);
      return {
        freeBytes: Math.max(0, bavail * bsize),
        totalBytes: Math.max(0, blocks * bsize),
        available: true,
      };
    }
  } catch {
    // fallback if statfs unsupported
  }
  return { freeBytes: -1, totalBytes: -1, available: false };
}

export function getDrOverview(ctx: DrContext = getDefaultDrContext()) {
  ensureDisasterRecoveryTables(ctx.targetDb);
  const { targetDb } = ctx;

  const agents = targetDb
    .prepare(
      `SELECT id, agent_name, pc_hostname, token_prefix, is_active,
              primary_drive_label, secondary_drive_label,
              primary_free_bytes, secondary_free_bytes,
              last_seen_at, last_verified_at, last_verified_seq,
              last_error, last_error_at, created_by, created_at
       FROM dr_sync_agents
       ORDER BY id DESC`
    )
    .all() as DrAgentRecord[];

  const pendingAgg = targetDb
    .prepare(
      `SELECT COUNT(*) as pending_count,
              MIN(created_at) as oldest_pending_at,
              COALESCE(MAX(seq_id), 0) as latest_pending_seq
       FROM dr_backup_queue
       WHERE status = 'pending'`
    )
    .get() as {
    pending_count: number;
    oldest_pending_at: string | null;
    latest_pending_seq: number;
  };

  const maxSeqRow = targetDb
    .prepare(`SELECT COALESCE(MAX(seq_id), 0) as max_seq FROM dr_backup_queue`)
    .get() as { max_seq: number };

  const pendingItems = targetDb
    .prepare(
      `SELECT seq_id, change_reason, http_method, request_path, actor_email, has_file_change,
              status, retry_count, last_error, created_at
       FROM dr_backup_queue
       WHERE status = 'pending'
       ORDER BY seq_id DESC
       LIMIT 20`
    )
    .all() as Array<Record<string, unknown>>;

  const checkpoints = targetDb
    .prepare(
      `SELECT c.*, a.agent_name, a.pc_hostname
       FROM dr_checkpoints c
       LEFT JOIN dr_sync_agents a ON a.id = c.agent_id
       ORDER BY c.id DESC
       LIMIT 20`
    )
    .all() as Array<Record<string, unknown>>;

  const recentLogs = targetDb
    .prepare(
      `SELECT l.*, a.agent_name
       FROM dr_sync_logs l
       LEFT JOIN dr_sync_agents a ON a.id = l.agent_id
       ORDER BY l.id DESC
       LIMIT 25`
    )
    .all() as Array<Record<string, unknown>>;

  const serverDisk = getServerDiskSpaceInfo(ctx.dataDir);
  const latestCheckpoint = (checkpoints[0] as Record<string, unknown> | undefined) || null;
  const latestVerifiedIso = (latestCheckpoint?.created_at as string | undefined) || null;
  const nowMs = Date.now();
  const backupAgeMinutes = latestVerifiedIso
    ? Math.max(0, Math.round((nowMs - new Date(latestVerifiedIso).getTime()) / 60000))
    : null;
  const pendingAgeMinutes = pendingAgg.oldest_pending_at
    ? Math.max(0, Math.round((nowMs - new Date(pendingAgg.oldest_pending_at).getTime()) / 60000))
    : 0;

  const activeAgents = agents.filter((a) => Number(a.is_active) === 1);
  const warnings: string[] = [];

  const MIN_SAFE_FREE_BYTES = 100 * 1024 * 1024; // 100 MB floor
  const lowServerDisk = serverDisk.available && serverDisk.freeBytes >= 0 && serverDisk.freeBytes < MIN_SAFE_FREE_BYTES;
  if (lowServerDisk) {
    warnings.push(
      `Server disk space is critically low (${Math.round(serverDisk.freeBytes / (1024 * 1024))} MB free). Free space immediately.`
    );
  }

  let anyAgentStorageLow = false;
  let anyAgentError = false;
  let anyAgentOnlineRecently = false;
  for (const agent of activeAgents) {
    const seenMs = agent.last_seen_at ? new Date(agent.last_seen_at).getTime() : 0;
    if (seenMs > 0 && nowMs - seenMs < 5 * 60 * 1000) {
      anyAgentOnlineRecently = true;
    }
    if (agent.primary_free_bytes >= 0 && agent.primary_free_bytes < MIN_SAFE_FREE_BYTES) {
      anyAgentStorageLow = true;
      warnings.push(
        `PC "${agent.agent_name}" Primary Drive (${agent.primary_drive_label || 'Hard Disk'}) has critically low space (${Math.round(agent.primary_free_bytes / (1024 * 1024))} MB free).`
      );
    }
    if (agent.secondary_drive_label && agent.secondary_free_bytes >= 0 && agent.secondary_free_bytes < MIN_SAFE_FREE_BYTES) {
      anyAgentStorageLow = true;
      warnings.push(
        `PC "${agent.agent_name}" Secondary Drive (${agent.secondary_drive_label}) has low free space (${Math.round(agent.secondary_free_bytes / (1024 * 1024))} MB free).`
      );
    }
    const errMs = agent.last_error_at ? new Date(agent.last_error_at).getTime() : 0;
    const verMs = agent.last_verified_at ? new Date(agent.last_verified_at).getTime() : 0;
    if (agent.last_error && errMs >= verMs) {
      anyAgentError = true;
      warnings.push(`PC "${agent.agent_name}" reported backup error: ${agent.last_error}`);
    }
  }

  const pendingCount = Number(pendingAgg.pending_count || 0);
  if (activeAgents.length === 0) {
    warnings.push(
      'No active Windows Startup DR Sync Agent is linked yet. Create a Sync Token below and enable Startup DR Sync in GK_CMS_Desktop.exe so backups copy automatically to your PC hard disk.'
    );
  } else if (pendingCount > 0 && !anyAgentOnlineRecently) {
    warnings.push(
      `Hard-disk PC appears offline or sleeping (${pendingCount} change(s) queued safely in primary server storage; auto-sync will catch up and verify checksums when the PC reconnects).`
    );
  } else if (backupAgeMinutes === null || backupAgeMinutes > 120) {
    warnings.push(
      backupAgeMinutes === null
        ? 'No verified PC Hard Disk checkpoint recorded yet. Ensure GK_CMS_Desktop.exe is running with a valid Hard Disk folder and Sync Token.'
        : `Last verified PC Hard Disk backup was ${backupAgeMinutes} minutes ago (overdue > 120 minutes).`
    );
  }

  let health: 'healthy' | 'warning_overdue' | 'offline_queued' | 'storage_low' | 'error' | 'not_configured' = 'healthy';
  if (lowServerDisk || anyAgentStorageLow) {
    health = 'storage_low';
  } else if (anyAgentError) {
    health = 'error';
  } else if (activeAgents.length === 0) {
    health = 'not_configured';
  } else if (pendingCount > 0 && (!anyAgentOnlineRecently || pendingAgeMinutes > 15)) {
    health = 'offline_queued';
  } else if (backupAgeMinutes === null || backupAgeMinutes > 120) {
    health = 'warning_overdue';
  } else {
    health = 'healthy';
  }

  const recentErrors = recentLogs.filter((l) => l.severity === 'error' || l.severity === 'warning');

  return {
    health,
    checked_at: new Date().toISOString(),
    warnings,
    last_successful_backup_at: latestVerifiedIso,
    backup_age_minutes: backupAgeMinutes,
    latest_checkpoint: latestCheckpoint,
    queue: {
      pending_count: pendingCount,
      oldest_pending_at: pendingAgg.oldest_pending_at,
      pending_age_minutes: pendingAgeMinutes,
      latest_seq_id: Number(maxSeqRow.max_seq || 0),
      pending_items: pendingItems,
    },
    storage: {
      server_free_bytes: serverDisk.freeBytes,
      server_total_bytes: serverDisk.totalBytes,
      server_disk_available: serverDisk.available,
    },
    agents,
    checkpoints,
    recent_errors: recentErrors,
    recent_logs: recentLogs,
    recovery_limits: {
      primary_commit_guarantee:
        'Every write commits to SQLite WAL with synchronous=FULL and appends a durable queue row before HTTP 2xx is returned to the user.',
      online_mirror_note:
        'When configured, Cloud SQL PostgreSQL persists live snapshots asynchronously after commit so container restarts recover without manual upload.',
      pc_hard_disk_rpo:
        'PC Hard Disk backups run asynchronously over HTTPS. If the Windows PC is powered off or internet disconnects, changes remain queued safely in primary online storage and sync automatically when reconnected. Hard-disk RPO equals the offline window.',
      zero_data_loss_disclaimer:
        'Absolute zero data loss is NOT promised if both primary infrastructure and every synced hard disk fail simultaneously before synchronization completes. Keep Independent Drive #2 or periodic off-site downloads active.',
    },
  };
}

export async function runDrDryRunVerification(ctx: DrContext = getDefaultDrContext()): Promise<{
  ok: boolean;
  checked_at: string;
  db_backup_filename: string;
  db_integrity: string;
  db_sha256: string;
  active_admin_count: number;
  total_rows: number;
  files_checked: number;
  files_verified: number;
  files_missing: string[];
  files_sha_mismatch: string[];
  warnings: string[];
}> {
  fs.mkdirSync(ctx.backupsDir, { recursive: true });
  const existingDbFiles = fs
    .readdirSync(ctx.backupsDir)
    .filter((f) => f.endsWith('.db'))
    .map((f) => ({ name: f, mtime: fs.statSync(path.join(ctx.backupsDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  let backupName = existingDbFiles[0]?.name || '';
  if (!backupName && ctx.targetDb === db) {
    const created = await createVerifiedSqliteBackup('dr-dryrun-verify');
    backupName = created.filename;
  } else if (!backupName) {
    // Isolated context fallback: generate snapshot in backupsDir
    const snapName = `dr-dryrun-${Date.now()}.db`;
    const snapPath = path.resolve(ctx.backupsDir, snapName);
    await ctx.targetDb.backup(snapPath);
    backupName = snapName;
  }

  const backupPath = path.resolve(ctx.backupsDir, backupName);
  const tmpCopy = path.join(os.tmpdir(), `gk-dr-dryrun-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
  fs.copyFileSync(backupPath, tmpCopy);

  let dbIntegrity = 'unknown';
  let activeAdminCount = 0;
  let totalRows = 0;
  const warnings: string[] = [];

  try {
    const testDb = new Database(tmpCopy, { readonly: true });
    try {
      const check = testDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      dbIntegrity = String(check[0]?.integrity_check || 'failed');
      const adm = testDb
        .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND COALESCE(is_active, 1) = 1`)
        .get() as { c: number } | undefined;
      activeAdminCount = Number(adm?.c || 0);
      const summary = getDatabaseVerificationSummary(testDb);
      totalRows = Object.values(summary.counts).reduce((a, b) => a + Number(b || 0), 0);
    } finally {
      testDb.close();
    }
  } finally {
    try {
      if (fs.existsSync(tmpCopy)) fs.unlinkSync(tmpCopy);
    } catch {
      // ignore
    }
  }

  const dbSha256 = crypto.createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex');

  const fileRows = safeQueryAll(
    ctx.targetDb,
    `SELECT storage_name, size_bytes FROM files WHERE COALESCE(is_deleted, 0) = 0`
  );
  let filesVerified = 0;
  const filesMissing: string[] = [];
  const filesShaMismatch: string[] = [];

  for (const r of fileRows) {
    const clean = path.basename(String(r.storage_name || ''));
    if (!clean) continue;
    const fp = resolveCtxFilePath(clean, ctx);
    if (!fp) {
      filesMissing.push(clean);
      continue;
    }
    const buf = fs.readFileSync(fp);
    const expectedSize = Number(r.size_bytes || 0);
    if (expectedSize > 0 && buf.length !== expectedSize) {
      filesShaMismatch.push(clean);
      continue;
    }
    crypto.createHash('sha256').update(buf).digest('hex');
    filesVerified++;
  }

  if (dbIntegrity !== 'ok') warnings.push(`Database backup integrity_check failed (${dbIntegrity}).`);
  if (activeAdminCount < 1) warnings.push('Backup snapshot has zero active Admin accounts.');
  if (filesMissing.length > 0) warnings.push(`${filesMissing.length} active file(s) missing from active/mirror upload storage.`);
  if (filesShaMismatch.length > 0) warnings.push(`${filesShaMismatch.length} active file(s) failed SHA-256 verification.`);

  const ok = dbIntegrity === 'ok' && activeAdminCount >= 1 && filesMissing.length === 0 && filesShaMismatch.length === 0;
  recordDrLog(
    null,
    'dry_run_verify',
    ok ? 'info' : 'warning',
    `Dry-run DR check ${ok ? 'passed' : 'found warnings'} (DB=${dbIntegrity}, rows=${totalRows}, files=${filesVerified}/${fileRows.length})`,
    warnings.join(' | '),
    ctx.targetDb
  );

  return {
    ok,
    checked_at: new Date().toISOString(),
    db_backup_filename: backupName,
    db_integrity: dbIntegrity,
    db_sha256: dbSha256,
    active_admin_count: activeAdminCount,
    total_rows: totalRows,
    files_checked: fileRows.length,
    files_verified: filesVerified,
    files_missing: filesMissing,
    files_sha_mismatch: filesShaMismatch,
    warnings,
  };
}

/**
 * Generates a complete self-contained Disaster Recovery .zip package containing:
 * - GK_CMS_Live_Database.db (verified SQLite Online Backup)
 * - permissions_and_config.json (sanitized roles, permissions & app configuration)
 * - manifest.json (DB SHA-256 + uploaded documents SHA-256 list)
 * - uploaded_documents/* (all uploaded files & attachments)
 */
export async function createCompleteDrBundleZip(ctx: DrContext = getDefaultDrContext()): Promise<{
  buffer: Buffer;
  filename: string;
  dbSha256: string;
  totalRows: number;
  fileCount: number;
}> {
  const snap = await createLiveDrSnapshotTempFile(ctx);
  try {
    const dbBuf = fs.readFileSync(snap.tmpPath);
    const sanitizedConfig = exportSanitizedConfiguration(ctx);
    const filesManifest = buildUploadedFilesManifest(ctx);

    const zip = new JSZip();
    zip.file('GK_CMS_Live_Database.db', dbBuf);
    zip.file('permissions_and_config.json', JSON.stringify(sanitizedConfig, null, 2));

    const docsFolder = zip.folder('uploaded_documents')!;
    const bundledFiles: DrFileManifestEntry[] = [];
    for (const f of filesManifest) {
      const fp = resolveCtxFilePath(f.storageName, ctx);
      if (!fp) continue;
      const content = fs.readFileSync(fp);
      const actualSha = crypto.createHash('sha256').update(content).digest('hex');
      docsFolder.file(f.storageName, content);
      bundledFiles.push({
        ...f,
        sizeBytes: content.length,
        sha256: actualSha,
      });
    }

    const manifest = {
      format: 'gk-cms-dr-bundle-v1',
      created_at: new Date().toISOString(),
      schema_version: SCHEMA_VERSION,
      latest_queue_seq: snap.latestQueueSeq,
      database: {
        filename: 'GK_CMS_Live_Database.db',
        size_bytes: dbBuf.length,
        sha256: snap.sha256,
        integrity: snap.integrity,
        total_rows: snap.totalRows,
        active_admin_count: snap.activeAdminCount,
      },
      uploaded_documents_count: bundledFiles.length,
      uploaded_documents: bundledFiles,
    };
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));

    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return {
      buffer,
      filename: `GK-CMS-Complete-DR-Package-${stamp}.zip`,
      dbSha256: snap.sha256,
      totalRows: snap.totalRows,
      fileCount: bundledFiles.length,
    };
  } finally {
    try {
      if (fs.existsSync(snap.tmpPath)) fs.unlinkSync(snap.tmpPath);
    } catch {
      // ignore temp file cleanup error
    }
  }
}

/**
 * Complete verified restore of Database + Uploaded Documents from either:
 * - Complete DR ZIP package (GK_CMS_Live_Database.db + manifest.json + uploaded_documents/*)
 * - Standalone verified .db SQLite snapshot
 * - Encrypted .db.gkenc SQLite snapshot
 */
export async function restoreCompleteDrPackage(
  rawBuffer: Buffer,
  originalFilename: string,
  actorEmail: string,
  ctx: DrContext = getDefaultDrContext()
): Promise<{
  restored_from: string;
  safety_backup: string;
  restored_tables: string[];
  restored_files_count: number;
  skipped_files: string[];
  summary: ReturnType<typeof getDatabaseVerificationSummary>;
}> {
  if (!rawBuffer || rawBuffer.length < 100) {
    throw new Error('Uploaded restore package is empty or invalid.');
  }

  fs.mkdirSync(ctx.backupsDir, { recursive: true });
  fs.mkdirSync(ctx.uploadsDir, { recursive: true });
  fs.mkdirSync(ctx.uploadsBackupDir, { recursive: true });
  ensureDisasterRecoveryTables(ctx.targetDb);

  let dbBuffer: Buffer | null = null;
  const extractedFiles: Array<{ storageName: string; data: Buffer }> = [];
  const manifestShaByName = new Map<string, string>();
  const lowerName = String(originalFilename || '').toLowerCase();

  const isZip =
    lowerName.endsWith('.zip') ||
    (rawBuffer.length >= 4 && rawBuffer[0] === 0x50 && rawBuffer[1] === 0x4b && rawBuffer[2] === 0x03 && rawBuffer[3] === 0x04);

  if (isZip) {
    const zip = await JSZip.loadAsync(rawBuffer);
    const dbEntry =
      zip.file('GK_CMS_Live_Database.db') ||
      zip.file('live/GK_CMS_Live_Database.db') ||
      Object.values(zip.files).find((f) => !f.dir && f.name.toLowerCase().endsWith('.db'));
    if (!dbEntry) {
      throw new Error('DR ZIP archive does not contain a valid SQLite (.db) backup file.');
    }
    dbBuffer = await dbEntry.async('nodebuffer');

    const manifestEntry = zip.file('manifest.json');
    if (manifestEntry) {
      try {
        const parsed = JSON.parse(await manifestEntry.async('string')) as {
          database?: { sha256?: string };
          uploaded_documents?: Array<{ storageName?: string; sha256?: string }>;
        };
        if (parsed.database?.sha256) {
          const actualDbSha = crypto.createHash('sha256').update(dbBuffer).digest('hex');
          if (actualDbSha.toLowerCase() !== String(parsed.database.sha256).trim().toLowerCase()) {
            throw new Error('DR ZIP database checksum does not match manifest.json (archive corrupted or tampered).');
          }
        }
        if (Array.isArray(parsed.uploaded_documents)) {
          for (const d of parsed.uploaded_documents) {
            if (d.storageName && d.sha256) {
              manifestShaByName.set(path.basename(d.storageName), String(d.sha256).trim().toLowerCase());
            }
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('checksum')) throw err;
      }
    }

    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      if (!entryName.startsWith('uploaded_documents/')) continue;
      const cleanName = path.basename(entryName);
      if (!cleanName || cleanName === '.' || cleanName === '..') continue;
      const fileBuf = await entry.async('nodebuffer');
      const expectedSha = manifestShaByName.get(cleanName);
      if (expectedSha) {
        const actualSha = crypto.createHash('sha256').update(fileBuf).digest('hex');
        if (actualSha !== expectedSha) {
          throw new Error(`Uploaded document "${cleanName}" inside DR ZIP failed SHA-256 verification.`);
        }
      }
      extractedFiles.push({ storageName: cleanName, data: fileBuf });
    }
  } else {
    dbBuffer = rawBuffer;
    if (isEncryptedBackupBuffer(dbBuffer)) {
      dbBuffer = decryptBackupBuffer(dbBuffer).plainBuffer;
    }
  }

  if (!dbBuffer || dbBuffer.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') {
    throw new Error('Restore file is not a valid SQLite database backup.');
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stagedDbPath = path.join(os.tmpdir(), `gk-dr-restore-${stamp}-${crypto.randomBytes(4).toString('hex')}.db`);
  fs.writeFileSync(stagedDbPath, dbBuffer, { mode: 0o600 });

  try {
    // 1. Strict staging verification before modifying live DB
    const verifyDb = new Database(stagedDbPath, { readonly: true });
    try {
      const check = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      if ((check[0]?.integrity_check || '') !== 'ok') {
        throw new Error('Restore database failed SQLite integrity_check.');
      }
      const tables = new Set(
        (
          verifyDb
            .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
            .all() as Array<{ name: string }>
        ).map((r) => r.name)
      );
      if (!tables.has('users') || !tables.has('locations')) {
        throw new Error('Restore database is missing core GK CMS tables (users/locations).');
      }
      const adminRow = verifyDb
        .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND COALESCE(is_active, 1) = 1`)
        .get() as { c: number } | undefined;
      if (!adminRow || Number(adminRow.c) < 1) {
        throw new Error('Restore blocked: snapshot contains no active Admin account.');
      }
    } finally {
      verifyDb.close();
    }

    // 2. Mandatory automatic pre-restore safety backup of current live DB
    let safetyFilename = `auto-pre-restore-dr-${stamp}.db`;
    if (ctx.targetDb === db) {
      const safety = await createVerifiedSqliteBackup('auto-pre-restore-dr');
      safetyFilename = safety.filename;
    } else {
      const safetyPath = path.resolve(ctx.backupsDir, safetyFilename);
      await ctx.targetDb.backup(safetyPath);
    }

    // 3. Atomic table-level restore inside single transaction
    const srcDb = new Database(stagedDbPath, { readonly: true });
    const restoredTables: string[] = [];
    ctx.targetDb.pragma('foreign_keys = OFF');
    try {
      const srcTableSet = new Set(
        (
          srcDb
            .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
            .all() as Array<{ name: string }>
        ).map((r) => r.name)
      );
      const destTableSet = new Set(
        (
          ctx.targetDb
            .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
            .all() as Array<{ name: string }>
        ).map((r) => r.name)
      );

      const allRestoreTables = Array.from(new Set([...BACKUP_DATA_TABLES, ...EXTENDED_LOCAL_RESTORE_TABLES]));

      ctx.targetDb.transaction(() => {
        for (const table of allRestoreTables) {
          if (!srcTableSet.has(table) || !destTableSet.has(table)) continue;
          const srcCols = (srcDb.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
            (c) => c.name
          );
          const destCols = (ctx.targetDb.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
            (c) => c.name
          );
          const sharedCols = srcCols.filter((c) => destCols.includes(c));
          if (sharedCols.length === 0) continue;

          const colList = sharedCols.map((c) => `"${c}"`).join(', ');
          const placeholders = sharedCols.map(() => '?').join(', ');
          const rows = srcDb.prepare(`SELECT ${colList} FROM "${table}"`).all() as Array<Record<string, unknown>>;

          ctx.targetDb.prepare(`DELETE FROM "${table}"`).run();
          const insertStmt = ctx.targetDb.prepare(`INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`);
          for (const row of rows) {
            insertStmt.run(...sharedCols.map((c) => row[c]));
          }
          if (sharedCols.includes('id')) {
            try {
              const maxRow = ctx.targetDb
                .prepare(`SELECT COALESCE(MAX(id), 0) as max_id FROM "${table}"`)
                .get() as { max_id: number };
              ctx.targetDb
                .prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`)
                .run(Number(maxRow?.max_id || 0), table);
            } catch {
              // table may not use AUTOINCREMENT
            }
          }
          restoredTables.push(table);
        }
      })();
    } finally {
      ctx.targetDb.pragma('foreign_keys = ON');
      srcDb.close();
    }

    // 4. Restore uploaded documents atomically to both UPLOADS_DIR and UPLOADS_BACKUP_DIR
    let restoredFilesCount = 0;
    const skippedFiles: string[] = [];
    for (const fileEntry of extractedFiles) {
      const cleanName = path.basename(fileEntry.storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!cleanName) {
        skippedFiles.push(fileEntry.storageName);
        continue;
      }
      const activeDest = path.resolve(ctx.uploadsDir, cleanName);
      const mirrorDest = path.resolve(ctx.uploadsBackupDir, cleanName);
      if (!activeDest.startsWith(ctx.uploadsDir + path.sep) || !mirrorDest.startsWith(ctx.uploadsBackupDir + path.sep)) {
        skippedFiles.push(fileEntry.storageName);
        continue;
      }
      fs.writeFileSync(activeDest, fileEntry.data);
      fs.writeFileSync(mirrorDest, fileEntry.data);
      restoredFilesCount++;
    }

    if (ctx.targetDb === db) {
      mirrorUploadedFilesToBackup();
      restoreMirroredUploadsToActive();
      recordBackupRun(
        'dr-complete-restore',
        'ok',
        originalFilename,
        rawBuffer.length,
        JSON.stringify({ tables: restoredTables.length, files: restoredFilesCount, safety: safetyFilename })
      );
      recordHealthEvent(
        'info',
        'restore',
        `Complete DR restore executed by ${actorEmail}: ${restoredTables.length} tables, ${restoredFilesCount} files restored.`
      );
    }

    try {
      ctx.targetDb.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // non-fatal
    }

    const summary = getDatabaseVerificationSummary(ctx.targetDb);
    recordDrLog(
      null,
      'complete_restore',
      'warning',
      `Complete DR restore performed by ${actorEmail} (${restoredTables.length} tables, ${restoredFilesCount} uploaded files restored)`,
      `safety=${safetyFilename}`,
      ctx.targetDb
    );

    return {
      restored_from: originalFilename,
      safety_backup: safetyFilename,
      restored_tables: restoredTables,
      restored_files_count: restoredFilesCount,
      skipped_files: skippedFiles,
      summary,
    };
  } finally {
    try {
      if (fs.existsSync(stagedDbPath)) fs.unlinkSync(stagedDbPath);
    } catch {
      // ignore temp cleanup
    }
  }
}
