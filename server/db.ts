import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  GK_CMS_APP_FINGERPRINT,
  decryptBackupBuffer,
  getBackupEncryptionKeyInfo,
  isEncryptedBackupBuffer,
} from './backupEncryption.ts';

const CONFIGURED_DATA_DIR = String(process.env.SQLITE_DATA_DIR || '').trim();
export const DATA_DIR = CONFIGURED_DATA_DIR ? path.resolve(CONFIGURED_DATA_DIR) : path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
export const UPLOADS_BACKUP_DIR = path.resolve(DATA_DIR, 'uploads_backup');
export const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
export const MANIFEST_FILE_PATH = path.resolve(BACKUPS_DIR, 'manifest.json');
export const DB_PATH = path.resolve(DATA_DIR, 'siteledger.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = FULL');
db.pragma('busy_timeout = 8000');
db.pragma('foreign_keys = ON');
db.pragma('temp_store = MEMORY');
db.pragma('cache_size = -32000');
db.pragma('mmap_size = 134217728');
db.pragma('wal_autocheckpoint = 1000');

export const SCHEMA_VERSION = 16;

export interface BackupConfig {
  enabled: boolean;
  interval_minutes: number;
  daily_enabled: boolean;
  retention_hourly: number;
  retention_daily: number;
  retention_weekly: number;
  retention_monthly: number;
  recovery_window_hours: number;
  auto_upload_drive: boolean;
  auto_restore_test_enabled: boolean;
}

export interface BackupManifestEntry {
  backup_id: string;
  filename: string;
  backup_type: string;
  created_at: string;
  size_bytes: number;
  schema_version: number | null;
  sha256: string;
  md5: string;
  local_status: string;
  integrity_check: string;
  tables_verified: number | null;
  total_rows: number | null;
  required_tables_ok: number;
  error_message: string;
  remote_status: string;
  remote_provider: string;
  remote_file_id: string;
  remote_folder_id: string;
  remote_md5: string;
  remote_uploaded_at: string;
  remote_error: string;
  last_restore_tested_at: string;
  last_restore_test_status: string;
}

let postBackupHook: ((filename: string) => Promise<void>) | null = null;

export function registerPostBackupHook(fn: (filename: string) => Promise<void>): void {
  postBackupHook = fn;
}

export function writeSanitizedBackupManifestFile(): void {
  try {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const rows = db
      .prepare(
        `SELECT backup_id, filename, backup_type, created_at, size_bytes, schema_version, sha256, md5,
                local_status, integrity_check, tables_verified, total_rows, required_tables_ok, error_message,
                remote_status, remote_provider, remote_file_id, remote_folder_id, remote_md5,
                remote_uploaded_at, remote_error, last_restore_tested_at, last_restore_test_status
         FROM backup_manifest
         ORDER BY created_at DESC
         LIMIT 500`
      )
      .all();
    const payload = {
      schema_version: SCHEMA_VERSION,
      generated_at: new Date().toISOString(),
      entries: rows,
    };
    const tmpPath = `${MANIFEST_FILE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, MANIFEST_FILE_PATH);
  } catch {
    // Non-fatal before table exists
  }
}

export function getBackupConfig(): BackupConfig {
  const defaults: BackupConfig = {
    enabled: true,
    interval_minutes: 60,
    daily_enabled: true,
    retention_hourly: 24,
    retention_daily: 30,
    retention_weekly: 12,
    retention_monthly: 12,
    recovery_window_hours: 24,
    auto_upload_drive: true,
    auto_restore_test_enabled: true,
  };
  try {
    const row = db.prepare(`SELECT * FROM backup_config WHERE id = 1`).get() as Record<string, unknown> | undefined;
    if (!row) return defaults;
    return {
      enabled: Number(row.enabled ?? 1) === 1,
      interval_minutes: Math.max(15, Math.min(1440, Number(row.interval_minutes ?? 60))),
      daily_enabled: Number(row.daily_enabled ?? 1) === 1,
      retention_hourly: Math.max(4, Math.min(168, Number(row.retention_hourly ?? 24))),
      retention_daily: Math.max(7, Math.min(365, Number(row.retention_daily ?? 30))),
      retention_weekly: Math.max(4, Math.min(104, Number(row.retention_weekly ?? 12))),
      retention_monthly: Math.max(3, Math.min(60, Number(row.retention_monthly ?? 12))),
      recovery_window_hours: Math.max(1, Math.min(168, Number(row.recovery_window_hours ?? 24))),
      auto_upload_drive: Number(row.auto_upload_drive ?? 1) === 1,
      auto_restore_test_enabled: Number(row.auto_restore_test_enabled ?? 1) === 1,
    };
  } catch {
    return defaults;
  }
}

export function updateBackupConfig(patch: Partial<BackupConfig>): BackupConfig {
  const current = getBackupConfig();
  const next: BackupConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    interval_minutes:
      patch.interval_minutes !== undefined
        ? Math.max(15, Math.min(1440, Math.round(Number(patch.interval_minutes) || 60)))
        : current.interval_minutes,
    daily_enabled: patch.daily_enabled !== undefined ? Boolean(patch.daily_enabled) : current.daily_enabled,
    retention_hourly:
      patch.retention_hourly !== undefined
        ? Math.max(4, Math.min(168, Math.round(Number(patch.retention_hourly) || 24)))
        : current.retention_hourly,
    retention_daily:
      patch.retention_daily !== undefined
        ? Math.max(7, Math.min(365, Math.round(Number(patch.retention_daily) || 30)))
        : current.retention_daily,
    retention_weekly:
      patch.retention_weekly !== undefined
        ? Math.max(4, Math.min(104, Math.round(Number(patch.retention_weekly) || 12)))
        : current.retention_weekly,
    retention_monthly:
      patch.retention_monthly !== undefined
        ? Math.max(3, Math.min(60, Math.round(Number(patch.retention_monthly) || 12)))
        : current.retention_monthly,
    recovery_window_hours:
      patch.recovery_window_hours !== undefined
        ? Math.max(1, Math.min(168, Math.round(Number(patch.recovery_window_hours) || 24)))
        : current.recovery_window_hours,
    auto_upload_drive:
      patch.auto_upload_drive !== undefined ? Boolean(patch.auto_upload_drive) : current.auto_upload_drive,
    auto_restore_test_enabled:
      patch.auto_restore_test_enabled !== undefined
        ? Boolean(patch.auto_restore_test_enabled)
        : current.auto_restore_test_enabled,
  };
  db.prepare(
    `INSERT INTO backup_config
      (id, enabled, interval_minutes, daily_enabled, retention_hourly, retention_daily, retention_weekly,
       retention_monthly, recovery_window_hours, auto_upload_drive, auto_restore_test_enabled, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       interval_minutes = excluded.interval_minutes,
       daily_enabled = excluded.daily_enabled,
       retention_hourly = excluded.retention_hourly,
       retention_daily = excluded.retention_daily,
       retention_weekly = excluded.retention_weekly,
       retention_monthly = excluded.retention_monthly,
       recovery_window_hours = excluded.recovery_window_hours,
       auto_upload_drive = excluded.auto_upload_drive,
       auto_restore_test_enabled = excluded.auto_restore_test_enabled,
       updated_at = datetime('now')`
  ).run(
    next.enabled ? 1 : 0,
    next.interval_minutes,
    next.daily_enabled ? 1 : 0,
    next.retention_hourly,
    next.retention_daily,
    next.retention_weekly,
    next.retention_monthly,
    next.recovery_window_hours,
    next.auto_upload_drive ? 1 : 0,
    next.auto_restore_test_enabled ? 1 : 0
  );
  return next;
}

export function recordBackupManifestEntry(
  entry: Partial<BackupManifestEntry> & { backup_id: string; filename: string }
): void {
  try {
    db.prepare(
      `INSERT INTO backup_manifest
        (backup_id, filename, backup_type, created_at, size_bytes, schema_version, sha256, md5,
         local_status, integrity_check, tables_verified, total_rows, required_tables_ok, error_message,
         remote_status, remote_provider, remote_file_id, remote_folder_id, remote_md5,
         remote_uploaded_at, remote_error, last_restore_tested_at, last_restore_test_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(backup_id) DO UPDATE SET
         local_status = excluded.local_status,
         integrity_check = excluded.integrity_check,
         tables_verified = excluded.tables_verified,
         total_rows = excluded.total_rows,
         required_tables_ok = excluded.required_tables_ok,
         error_message = excluded.error_message`
    ).run(
      entry.backup_id,
      entry.filename,
      entry.backup_type || 'manual',
      entry.created_at || new Date().toISOString(),
      Number(entry.size_bytes || 0),
      entry.schema_version ?? SCHEMA_VERSION,
      entry.sha256 || '',
      entry.md5 || '',
      entry.local_status || 'verified',
      entry.integrity_check || 'ok',
      entry.tables_verified ?? null,
      entry.total_rows ?? null,
      entry.required_tables_ok ?? 1,
      entry.error_message || '',
      entry.remote_status || 'not_uploaded',
      entry.remote_provider || '',
      entry.remote_file_id || '',
      entry.remote_folder_id || '',
      entry.remote_md5 || '',
      entry.remote_uploaded_at || '',
      entry.remote_error || '',
      entry.last_restore_tested_at || '',
      entry.last_restore_test_status || ''
    );
    writeSanitizedBackupManifestFile();
  } catch {
    // Non-fatal during early startup
  }
}

export function updateBackupManifestRemoteStatus(
  filename: string,
  update: {
    remote_status: string;
    remote_provider?: string;
    remote_file_id?: string;
    remote_folder_id?: string;
    remote_md5?: string;
    remote_uploaded_at?: string;
    remote_error?: string;
  }
): void {
  try {
    db.prepare(
      `UPDATE backup_manifest
       SET remote_status = ?,
           remote_provider = COALESCE(?, remote_provider),
           remote_file_id = COALESCE(?, remote_file_id),
           remote_folder_id = COALESCE(?, remote_folder_id),
           remote_md5 = COALESCE(?, remote_md5),
           remote_uploaded_at = COALESCE(?, remote_uploaded_at),
           remote_error = ?
       WHERE filename = ?`
    ).run(
      update.remote_status,
      update.remote_provider ?? null,
      update.remote_file_id ?? null,
      update.remote_folder_id ?? null,
      update.remote_md5 ?? null,
      update.remote_uploaded_at ?? null,
      update.remote_error ?? '',
      filename
    );
    writeSanitizedBackupManifestFile();
  } catch {
    // Non-fatal
  }
}

export function listBackupManifestEntries(limit = 200): BackupManifestEntry[] {
  try {
    return db
      .prepare(`SELECT * FROM backup_manifest ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as BackupManifestEntry[];
  } catch {
    return [];
  }
}

let lastWalCheckpointedAt: string | null = null;
let fastCheckpointTimer: ReturnType<typeof setTimeout> | null = null;
let durableFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutoChangeBackupAt = 0;
let autoChangeBackupInFlight = false;

/**
 * Synchronous full WAL truncation checkpoint for startup, backups, restores, and graceful shutdown.
 */
export function checkpointDatabaseSync(): void {
  try {
    if (fastCheckpointTimer) {
      clearTimeout(fastCheckpointTimer);
      fastCheckpointTimer = null;
    }
    db.pragma('wal_checkpoint(TRUNCATE)');
    lastWalCheckpointedAt = new Date().toISOString();
  } catch {
    // Non-fatal if another reader briefly holds a lock; SQLite retries on next checkpoint
  }
}

/**
 * Fast non-blocking real-time WAL checkpoint: schedules a coalesced PASSIVE checkpoint
 * right after the HTTP response flushes so save endpoints return in milliseconds while
 * WAL frames stay continuously merged into siteledger.db.
 */
export function checkpointDatabase(opts?: { sync?: boolean }): void {
  if (opts?.sync) {
    checkpointDatabaseSync();
    return;
  }
  if (fastCheckpointTimer) return;
  fastCheckpointTimer = setTimeout(() => {
    fastCheckpointTimer = null;
    try {
      db.pragma('wal_checkpoint(PASSIVE)');
      lastWalCheckpointedAt = new Date().toISOString();
    } catch {
      // Non-fatal if another reader briefly holds a lock; SQLite retries on next checkpoint
    }
  }, 35);
  fastCheckpointTimer.unref?.();
}

/**
 * Called automatically after any successful database write API response.
 * 1) Flushes WAL frames directly into siteledger.db within 150ms without blocking the save response.
 * 2) Automatically captures a verified SQLite online backup snapshot whenever changes occurred
 *    and at least 5 minutes have elapsed since the previous change-triggered backup.
 */
export function scheduleDurableFlushAndAutoBackup(): void {
  if (durableFlushTimer) clearTimeout(durableFlushTimer);
  durableFlushTimer = setTimeout(() => {
    durableFlushTimer = null;
    try {
      db.pragma('wal_checkpoint(PASSIVE)');
      lastWalCheckpointedAt = new Date().toISOString();
    } catch {
      // Non-fatal
    }

    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    if (autoChangeBackupInFlight || Date.now() - lastAutoChangeBackupAt < FIVE_MINUTES_MS) {
      return;
    }
    autoChangeBackupInFlight = true;
    lastAutoChangeBackupAt = Date.now();
    void (async () => {
      try {
        mirrorUploadedFilesToBackup();
        const res = await createVerifiedSqliteBackup('auto-change');
        recordBackupRun('auto-change', 'ok', res.filename, res.size_bytes, 'change-triggered verified snapshot');
        const changeFiles = fs
          .readdirSync(BACKUPS_DIR)
          .filter((f) => f.startsWith('auto-change-') && f.endsWith('.db'))
          .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs }))
          .sort((a, b) => b.mtime - a.mtime);
        for (const stale of changeFiles.slice(20)) {
          safeDeleteStaleBackup(stale.name);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        recordHealthEvent('warning', 'backup', `Change-triggered auto-backup warning: ${msg}`);
      } finally {
        autoChangeBackupInFlight = false;
      }
    })();
  }, 150);
  durableFlushTimer.unref?.();
}

let durabilitySummaryCache: {
  expiresAt: number;
  value: {
    wal_checkpointed_at: string | null;
    db_size_bytes: number;
    wal_size_bytes: number;
    total_verified_backups: number;
    latest_backup: {
      filename: string;
      created_at: string;
      size_bytes: number;
      integrity_check: string;
      local_status: string;
      remote_status: string;
      remote_uploaded_at: string;
    } | null;
  };
} | null = null;

export function invalidateDurabilitySummaryCache(): void {
  durabilitySummaryCache = null;
}

export function getStorageDurabilitySummary(): {
  wal_checkpointed_at: string | null;
  db_size_bytes: number;
  wal_size_bytes: number;
  total_verified_backups: number;
  latest_backup: {
    filename: string;
    created_at: string;
    size_bytes: number;
    integrity_check: string;
    local_status: string;
    remote_status: string;
    remote_uploaded_at: string;
  } | null;
} {
  const nowMs = Date.now();
  if (durabilitySummaryCache && durabilitySummaryCache.expiresAt > nowMs) {
    return durabilitySummaryCache.value;
  }
  const dbSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
  const walPath = `${DB_PATH}-wal`;
  const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  let totalBackups = 0;
  try {
    totalBackups = fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith('.db')).length;
  } catch {
    totalBackups = 0;
  }
  const entries = listBackupManifestEntries(5);
  const latest = entries.find((e) => e.local_status === 'verified') || entries[0] || null;
  const value = {
    wal_checkpointed_at: lastWalCheckpointedAt,
    db_size_bytes: dbSize,
    wal_size_bytes: walSize,
    total_verified_backups: totalBackups,
    latest_backup: latest
      ? {
          filename: latest.filename,
          created_at: latest.created_at,
          size_bytes: latest.size_bytes,
          integrity_check: latest.integrity_check,
          local_status: latest.local_status,
          remote_status: latest.remote_status,
          remote_uploaded_at: latest.remote_uploaded_at,
        }
      : null,
  };
  durabilitySummaryCache = { expiresAt: nowMs + 15_000, value };
  return value;
}

export const BACKUP_DATA_TABLES = [
  'users',
  'locations',
  'location_managers',
  'location_assignments',
  'work_order_assignments',
  'contracts',
  'painting_works',
  'scaffolding_records',
  'workers',
  'worker_bank_accounts',
  'worker_bank_account_audit',
  'staff_registrations',
  'attendance',
  'attendance_audit',
  'labour_payments',
  'worker_deductions',
  'statutory_configs',
  'payroll_runs',
  'payroll_items',
  'payroll_adjustments',
  'iocl_form_submissions',
  'worker_correction_requests',
  'worker_leave_requests',
  'materials',
  'expenses',
  'daily_credits',
  'finance_accounts_opening',
  'bank_uploads',
  'bank_transactions',
  'ra_bills',
  'customer_receipts',
  'hr_documents',
  'hr_bulk_batches',
  'worker_documents',
  'measurement_files',
  'ration_files',
  'email_settings',
  'email_logs',
  'email_signatures',
  'email_contacts',
  'admin_folders',
  'admin_folder_files',
  'supervisor_profiles',
  'material_items',
  'material_stock_transactions',
  'files',
  'activity_logs',
  'user_work_state',
];

// Server-side operational tables preserved across Cloud SQL hydration and SQLite restores
// (kept outside BACKUP_DATA_TABLES to preserve Firestore security-rules table allowlist parity)
export const EXTENDED_LOCAL_RESTORE_TABLES = [
  'app_crypto_keys',
  'android_app_releases',
  'android_assetlinks_config',
  'biometric_device_configs',
  'biometric_devices',
  'biometric_device_access',
  'biometric_punch_corrections',
  'biometric_employee_mappings',
  'biometric_raw_punches',
  'biometric_manual_punches',
  'biometric_sync_logs',
  'biometric_attendance_assignments',
  'biometric_assignment_audit',
  'worker_identity_audit',
  'attendance_shifts',
  'attendance_policies',
  'employee_attendance_configs',
  'selfie_punches',
  'gate_pass_forms',
  'gate_pass_form_audit',
  'contractor_gate_pass_defaults',
  'accommodation_rooms',
  'accommodation_room_workers',
  'accommodation_worker_transfers',
  'accommodation_room_access',
  'accommodation_rent_records',
  'accommodation_rent_payments',
  'kitchen_inventory_items',
  'kitchen_stock_transactions',
  'lpg_cylinders',
  'lpg_cylinder_logs',
  'accommodation_persons',
  'accommodation_room_persons',
  'accommodation_person_transfers',
  'room_inventory_items',
  'room_inventory_history',
  'android_app_download_config',
  'dr_sync_agents',
  'dr_backup_queue',
  'dr_checkpoints',
  'dr_sync_logs',
];

export function getDatabaseVerificationSummary(targetDb: Database.Database = db) {
  const existingTables = new Set(
    (
      targetDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const counts: Record<string, number> = {};
  for (const t of BACKUP_DATA_TABLES) {
    if (!existingTables.has(t)) continue;
    counts[t] = (targetDb.prepare(`SELECT COUNT(*) as c FROM "${t}"`).get() as { c: number }).c;
  }

  const safeSum = (sql: string): number => {
    try {
      const row = targetDb.prepare(sql).get() as { s: number } | undefined;
      return Math.round(Number(row?.s || 0) * 100) / 100;
    } catch {
      return 0;
    }
  };

  let integrity = 'ok';
  try {
    const check = targetDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    integrity = check[0]?.integrity_check || 'unknown';
  } catch {
    integrity = 'unknown';
  }

  const approvedExpenses = existingTables.has('expenses')
    ? safeSum(`SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE status = 'Approved'`)
    : 0;
  const raBilled = existingTables.has('ra_bills')
    ? safeSum(`SELECT COALESCE(SUM(bill_amount), 0) as s FROM ra_bills WHERE status != 'Reversed'`)
    : 0;
  const raReceived = existingTables.has('ra_bills')
    ? safeSum(`SELECT COALESCE(SUM(received_amount), 0) as s FROM ra_bills WHERE status != 'Reversed'`)
    : 0;
  const payrollNet = existingTables.has('payroll_runs')
    ? safeSum(`SELECT COALESCE(SUM(total_net_payable), 0) as s FROM payroll_runs WHERE status IN ('Approved', 'Paid')`)
    : 0;
  const labourPaid = existingTables.has('labour_payments')
    ? safeSum(`SELECT COALESCE(SUM(amount), 0) as s FROM labour_payments WHERE payment_type IN ('Wage', 'Advance', 'Loan')`)
    : 0;
  const bankDebits = existingTables.has('bank_transactions')
    ? safeSum(`SELECT COALESCE(SUM(debit), 0) as s FROM bank_transactions`)
    : 0;
  const bankCredits = existingTables.has('bank_transactions')
    ? safeSum(`SELECT COALESCE(SUM(credit), 0) as s FROM bank_transactions`)
    : 0;

  return {
    integrity,
    counts,
    financialTotals: {
      approved_expenses: approvedExpenses,
      ra_billed: raBilled,
      ra_received: raReceived,
      ra_bills_submitted: raBilled,
      ra_bills_received: raReceived,
      payroll_net: payrollNet,
      payroll_net_payable: payrollNet,
      labour_paid: labourPaid,
      bank_debits: bankDebits,
      bank_credits: bankCredits,
      bank_debit_total: bankDebits,
      bank_credit_total: bankCredits,
    },
  };
}

export async function createVerifiedSqliteBackup(label = 'manual'): Promise<{
  backup_id: string;
  filename: string;
  backup_type: string;
  size_bytes: number;
  schema_version: number;
  sha256: string;
  md5: string;
  created_at: string;
  integrity: string;
  local_status: 'verified';
  summary: ReturnType<typeof getDatabaseVerificationSummary>;
}> {
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'manual';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const backupId = `bkp-${stamp}-${suffix}`;
  const filename = `${safeLabel}-${stamp}-${suffix}.db`;
  const destPath = path.resolve(BACKUPS_DIR, filename);

  if (!destPath.startsWith(BACKUPS_DIR + path.sep)) {
    throw new Error('Invalid backup target path');
  }

  checkpointDatabase();
  await db.backup(destPath);

  const verifyDb = new Database(destPath, { readonly: true });
  try {
    const integrityRow = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const integrity = integrityRow[0]?.integrity_check || 'unknown';
    if (integrity !== 'ok') {
      fs.unlinkSync(destPath);
      throw new Error(`Backup verification failed integrity check: ${integrity}`);
    }
    const summary = getDatabaseVerificationSummary(verifyDb);
    const stat = fs.statSync(destPath);
    const buf = fs.readFileSync(destPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    const createdAt = stat.mtime.toISOString();
    const totalRows = Object.values(summary.counts).reduce((a, b) => a + Number(b || 0), 0);
    const backupType = safeLabel.startsWith('auto-24h')
      ? 'hourly'
      : safeLabel.startsWith('auto-daily')
      ? 'daily'
      : safeLabel.startsWith('auto-weekly')
      ? 'weekly'
      : safeLabel.startsWith('auto-monthly')
      ? 'monthly'
      : safeLabel.startsWith('auto-pre-restore')
      ? 'pre-restore'
      : safeLabel.startsWith('auto-startup')
      ? 'startup'
      : 'manual';

    recordBackupManifestEntry({
      backup_id: backupId,
      filename,
      backup_type: backupType,
      created_at: createdAt,
      size_bytes: stat.size,
      schema_version: SCHEMA_VERSION,
      sha256,
      md5,
      local_status: 'verified',
      integrity_check: integrity,
      tables_verified: Object.keys(summary.counts).length,
      total_rows: totalRows,
      required_tables_ok: 1,
      remote_status: 'not_uploaded',
    });

    if (postBackupHook && backupType !== 'pre-restore' && getBackupConfig().auto_upload_drive) {
      void postBackupHook(filename).catch(() => {
        // Remote Drive failure never invalidates verified local backup
      });
    }

    return {
      backup_id: backupId,
      filename,
      backup_type: backupType,
      size_bytes: stat.size,
      schema_version: SCHEMA_VERSION,
      sha256,
      md5,
      created_at: createdAt,
      integrity,
      local_status: 'verified',
      summary,
    };
  } finally {
    verifyDb.close();
  }
}

export async function restoreVerifiedSqliteBackup(filename: string): Promise<{
  restored_from: string;
  safety_backup: string;
  restored_tables: string[];
  summary: ReturnType<typeof getDatabaseVerificationSummary>;
  verification: ReturnType<typeof getDatabaseVerificationSummary>;
}> {
  const cleanName = path.basename(filename);
  if (!cleanName.endsWith('.db') || cleanName !== filename) {
    throw new Error('Invalid backup filename');
  }
  const sourcePath = path.resolve(BACKUPS_DIR, cleanName);
  if (!sourcePath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(sourcePath)) {
    throw new Error('Backup file not found');
  }

  // Step 1: Verify backup integrity and ensure at least one active admin exists before touching live data
  const backupDb = new Database(sourcePath, { readonly: true });
  try {
    const check = backupDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if ((check[0]?.integrity_check || '') !== 'ok') {
      throw new Error('Backup file failed SQLite integrity verification and cannot be restored');
    }
    const adminRow = backupDb
      .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND COALESCE(is_active, 1) = 1`)
      .get() as { c: number } | undefined;
    if (!adminRow || Number(adminRow.c) < 1) {
      throw new Error('Backup file has no active Admin account — restore blocked to prevent admin lockout');
    }
  } finally {
    backupDb.close();
  }

  // Step 2: Mandatory automatic pre-restore safety snapshot of current live database
  const safety = await createVerifiedSqliteBackup('auto-pre-restore');

  // Step 3: Restore shared tables inside a single atomic SQLite transaction (never corrupts live DB on failure)
  const srcDb = new Database(sourcePath, { readonly: true });
  const restoredTables: string[] = [];
  db.pragma('foreign_keys = OFF');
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
        db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );

    db.transaction(() => {
      for (const table of [...BACKUP_DATA_TABLES, ...EXTENDED_LOCAL_RESTORE_TABLES]) {
        if (!srcTableSet.has(table) || !destTableSet.has(table)) continue;
        const srcCols = (srcDb.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
          (c) => c.name
        );
        const destCols = (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
          (c) => c.name
        );
        const sharedCols = srcCols.filter((c) => destCols.includes(c));
        if (sharedCols.length === 0) continue;

        const colList = sharedCols.map((c) => `"${c}"`).join(', ');
        const placeholders = sharedCols.map(() => '?').join(', ');
        const rows = srcDb.prepare(`SELECT ${colList} FROM "${table}"`).all() as Array<Record<string, unknown>>;

        db.prepare(`DELETE FROM "${table}"`).run();
        const insertStmt = db.prepare(`INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`);
        for (const row of rows) {
          insertStmt.run(...sharedCols.map((c) => row[c]));
        }
        if (sharedCols.includes('id')) {
          try {
            const maxRow = db.prepare(`SELECT COALESCE(MAX(id), 0) as max_id FROM "${table}"`).get() as { max_id: number };
            db.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`).run(Number(maxRow?.max_id || 0), table);
          } catch {
            // table may not use AUTOINCREMENT
          }
        }
        restoredTables.push(table);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
    srcDb.close();
  }

  checkpointDatabase();
  restoreMirroredUploadsToActive();

  try {
    const fkIssues = db.pragma('foreign_key_check') as Array<unknown>;
    if (fkIssues.length > 0) {
      recordHealthEvent('warning', 'restore', `Foreign key check found ${fkIssues.length} reference note(s) after restoring ${cleanName}`);
    }
  } catch {
    // non-fatal
  }

  const postSummary = getDatabaseVerificationSummary(db);
  recordBackupRun('restore', 'ok', cleanName, 0, JSON.stringify({ tables: restoredTables.length, safety: safety.filename }));

  return {
    restored_from: cleanName,
    safety_backup: safety.filename,
    restored_tables: restoredTables,
    summary: postSummary,
    verification: postSummary,
  };
}

/**
 * Validates and restores a user-uploaded .db SQLite backup file.
 * Checks SQLite magic header, PRAGMA integrity_check, and SiteLedger schema/admin presence
 * before taking an automatic pre-restore safety backup and atomically restoring all tables.
 */
export async function importAndRestoreSqliteBackupBuffer(
  buffer: Buffer,
  originalFilename: string
): Promise<{
  uploaded_filename: string;
  restored_from: string;
  safety_backup: string;
  restored_tables: string[];
  summary: ReturnType<typeof getDatabaseVerificationSummary>;
  verification: ReturnType<typeof getDatabaseVerificationSummary>;
}> {
  if (!buffer || buffer.length < 100) {
    throw new Error('Uploaded file is empty or too small to be a valid SQLite database.');
  }

  let effectiveBuffer = buffer;
  let effectiveName = originalFilename || 'backup.db';
  if (isEncryptedBackupBuffer(buffer)) {
    const decrypted = decryptBackupBuffer(buffer);
    effectiveBuffer = decrypted.plainBuffer;
    effectiveName = decrypted.header.filename || effectiveName.replace(/\.gkenc$/i, '');
  }

  const magic = effectiveBuffer.subarray(0, 16).toString('ascii');
  if (magic !== 'SQLite format 3\0') {
    throw new Error('Invalid file format. Please upload a valid M/s Gulshan Kumar SQLite (.db) or encrypted (.db.gkenc) backup file.');
  }

  const baseStem = path
    .basename(effectiveName.replace(/\.gkenc$/i, ''), '.db')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 32) || 'uploaded';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const savedFilename = `uploaded-${baseStem}-${stamp}.db`;
  const destPath = path.resolve(BACKUPS_DIR, savedFilename);

  if (!destPath.startsWith(BACKUPS_DIR + path.sep)) {
    throw new Error('Invalid backup storage path.');
  }

  fs.writeFileSync(destPath, effectiveBuffer, { mode: 0o600 });

  // Validate integrity & SiteLedger core schema before touching live DB
  let verifyDb: Database.Database | null = null;
  try {
    verifyDb = new Database(destPath, { readonly: true });
    const check = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if ((check[0]?.integrity_check || '') !== 'ok') {
      throw new Error('Uploaded .db file failed SQLite integrity verification.');
    }
    const tables = new Set(
      (
        verifyDb
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );
    if (!tables.has('users') || !tables.has('locations')) {
      throw new Error('Uploaded SQLite file is not a valid Contractor Management System database backup (missing users/locations tables).');
    }
    const adminRow = verifyDb.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin'`).get() as { c: number };
    if (!adminRow || adminRow.c < 1) {
      throw new Error('Backup rejected: database contains no Admin account and would lock out system administration.');
    }
  } catch (err) {
    try {
      verifyDb?.close();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    } catch {
      // ignore
    }
    throw err;
  }
  verifyDb.close();

  const restored = await restoreVerifiedSqliteBackup(savedFilename);
  return {
    uploaded_filename: savedFilename,
    ...restored,
  };
}

let preMigrationBackupTakenThisBoot = false;

function ensurePreMigrationBackupSync(reason: string): void {
  if (preMigrationBackupTakenThisBoot) return;
  try {
    const tableCount = (
      db
        .prepare(`SELECT COUNT(*) as c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .get() as { c: number }
    ).c;
    if (tableCount === 0) {
      preMigrationBackupTakenThisBoot = true;
      return;
    }
    checkpointDatabase();
    if (!fs.existsSync(DB_PATH) || fs.statSync(DB_PATH).size === 0) {
      preMigrationBackupTakenThisBoot = true;
      return;
    }
    const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'migration';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `auto-pre-${safeReason}-${stamp}.db`;
    const destPath = path.resolve(BACKUPS_DIR, filename);
    fs.copyFileSync(DB_PATH, destPath);
    const verifyDb = new Database(destPath, { readonly: true });
    try {
      const check = verifyDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
      if ((check[0]?.integrity_check || '') !== 'ok') {
        fs.unlinkSync(destPath);
      }
    } finally {
      verifyDb.close();
    }
    preMigrationBackupTakenThisBoot = true;
  } catch {
    // Do not block startup if snapshot encounters transient filesystem issue
  }
}

export async function ensureDailyVerifiedBackup(): Promise<string | null> {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const dailyPrefix = `auto-daily-${today}`;
    const existingToday = fs
      .readdirSync(BACKUPS_DIR)
      .find((f) => f.startsWith(dailyPrefix) && f.endsWith('.db'));

    let createdFile: string | null = existingToday || null;
    if (!existingToday) {
      const res = await createVerifiedSqliteBackup(dailyPrefix);
      createdFile = res.filename;
      recordBackupRun('daily', 'ok', res.filename, res.size_bytes, '');
    }

    // Retain AT LEAST 30 days of automatic daily backups (never delete manual or pre-restore snapshots)
    const dailyFiles = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('auto-daily-') && f.endsWith('.db'))
      .map((f) => ({
        name: f,
        mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);

    const thirtyFiveDaysAgo = Date.now() - 35 * 24 * 60 * 60 * 1000;
    for (const stale of dailyFiles.slice(30)) {
      if (stale.mtime < thirtyFiveDaysAgo) {
        safeDeleteStaleBackup(stale.name);
      }
    }

    return createdFile;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordBackupRun('daily', 'failed', '', 0, msg);
    recordHealthEvent('error', 'backup', `Daily backup failed: ${msg}`);
    return null;
  }
}

export function recordBackupRun(
  runType: string,
  status: 'ok' | 'failed',
  filename = '',
  sizeBytes = 0,
  details = ''
): void {
  try {
    db.prepare(
      `INSERT INTO backup_runs (run_type, status, filename, size_bytes, details)
       VALUES (?, ?, ?, ?, ?)`
    ).run(runType, status, filename, sizeBytes, details.slice(0, 1000));
  } catch {
    // table may not exist during very early boot
  }
}

export function recordHealthEvent(
  severity: 'info' | 'warning' | 'error',
  category: string,
  message: string,
  details = ''
): void {
  try {
    db.prepare(
      `INSERT INTO system_health_events (severity, category, message, details)
       VALUES (?, ?, ?, ?)`
    ).run(severity, category, message.slice(0, 500), details.slice(0, 1000));
  } catch {
    // non-fatal
  }
}

export function mirrorUploadedFilesToBackup(): {
  totalUploads: number;
  mirroredFiles: number;
  newlyMirrored: number;
} {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });
  let totalUploads = 0;
  let newlyMirrored = 0;

  try {
    for (const entry of fs.readdirSync(UPLOADS_DIR)) {
      const clean = path.basename(entry);
      const src = path.resolve(UPLOADS_DIR, clean);
      const dst = path.resolve(UPLOADS_BACKUP_DIR, clean);
      if (!src.startsWith(UPLOADS_DIR + path.sep) || !dst.startsWith(UPLOADS_BACKUP_DIR + path.sep)) continue;
      try {
        const st = fs.statSync(src);
        if (!st.isFile()) continue;
        totalUploads++;
        if (!fs.existsSync(dst)) {
          fs.copyFileSync(src, dst);
          newlyMirrored++;
        }
      } catch {
        // skip transient read error
      }
    }
  } catch {
    // non-fatal
  }

  let mirroredFiles = 0;
  try {
    for (const entry of fs.readdirSync(UPLOADS_BACKUP_DIR)) {
      const fp = path.resolve(UPLOADS_BACKUP_DIR, entry);
      if (fs.statSync(fp).isFile()) mirroredFiles++;
    }
  } catch {
    // non-fatal
  }

  return { totalUploads, mirroredFiles, newlyMirrored };
}

export function restoreMirroredUploadsToActive(): {
  checked: number;
  restored: number;
  stillMissing: number;
} {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });
  let checked = 0;
  let restored = 0;
  let stillMissing = 0;

  try {
    const fileRows = db
      .prepare(`SELECT storage_name FROM files WHERE COALESCE(is_deleted, 0) = 0`)
      .all() as Array<{ storage_name: string }>;
    for (const row of fileRows) {
      const clean = path.basename(row.storage_name || '');
      if (!clean) continue;
      checked++;
      const activePath = path.resolve(UPLOADS_DIR, clean);
      const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, clean);
      if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) continue;
      if (fs.existsSync(activePath)) continue;
      if (fs.existsSync(mirrorPath)) {
        try {
          fs.copyFileSync(mirrorPath, activePath);
          restored++;
        } catch {
          stillMissing++;
        }
      } else {
        stillMissing++;
      }
    }
  } catch {
    // non-fatal
  }

  return { checked, restored, stillMissing };
}

export function testRestoreSqliteBackupDryRun(filename: string): {
  ok: boolean;
  passed: boolean;
  filename: string;
  size_bytes: number;
  sha256: string;
  integrity_check: string;
  integrity: string;
  active_admin_count: number;
  tables_verified: number;
  table_count: number;
  total_rows: number;
  counts: Record<string, number>;
  financial_totals: Record<string, number>;
  foreign_key_issues: number;
  warnings: string[];
  tested_at: string;
} {
  const cleanName = path.basename(filename);
  if (!cleanName.endsWith('.db') || cleanName !== filename) {
    throw new Error('Invalid backup filename');
  }
  const sourcePath = path.resolve(BACKUPS_DIR, cleanName);
  if (!sourcePath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(sourcePath)) {
    throw new Error('Backup file not found');
  }

  const stat = fs.statSync(sourcePath);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(sourcePath)).digest('hex');
  const tmpCopy = path.join(os.tmpdir(), `siteledger-dryrun-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
  fs.copyFileSync(sourcePath, tmpCopy);

  const warnings: string[] = [];
  let integrityCheck = 'unknown';
  let activeAdminCount = 0;
  let fkIssues = 0;
  let summary: ReturnType<typeof getDatabaseVerificationSummary>;

  const testDb = new Database(tmpCopy);
  try {
    const check = testDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    integrityCheck = String(check[0]?.integrity_check || 'failed');
    summary = getDatabaseVerificationSummary(testDb);
    try {
      const adm = testDb
        .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND COALESCE(is_active, 1) = 1`)
        .get() as { c: number } | undefined;
      activeAdminCount = Number(adm?.c || 0);
    } catch {
      activeAdminCount = 0;
    }
    if (activeAdminCount < 1) {
      warnings.push('No active Admin account found in this backup snapshot.');
    }
    try {
      const fks = testDb.pragma('foreign_key_check') as Array<unknown>;
      fkIssues = fks.length;
      if (fkIssues > 0) {
        warnings.push(`${fkIssues} foreign-key reference warning(s) detected in snapshot.`);
      }
    } catch {
      fkIssues = 0;
    }
  } finally {
    testDb.close();
    try {
      fs.unlinkSync(tmpCopy);
    } catch {
      // ignore temp cleanup error
    }
  }

  const totalRows = Object.values(summary.counts).reduce((acc, v) => acc + Number(v || 0), 0);
  const ok = integrityCheck === 'ok' && activeAdminCount >= 1;
  const testedAt = new Date().toISOString();
  const tableCount = Object.keys(summary.counts).length;
  recordBackupRun('dry-run-test', ok ? 'ok' : 'failed', cleanName, stat.size, warnings.join('; '));

  return {
    ok,
    passed: ok,
    filename: cleanName,
    size_bytes: stat.size,
    sha256,
    integrity_check: integrityCheck,
    integrity: integrityCheck,
    active_admin_count: activeAdminCount,
    tables_verified: tableCount,
    table_count: tableCount,
    total_rows: totalRows,
    counts: summary.counts,
    financial_totals: summary.financialTotals,
    foreign_key_issues: fkIssues,
    warnings,
    tested_at: testedAt,
  };
}

function safeDeleteStaleBackup(filename: string): void {
  try {
    const allDb = fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith('.db'));
    // Absolute protection: NEVER delete when 2 or fewer verified SQLite backups remain on disk
    if (allDb.length <= 2) return;
    const clean = path.basename(filename);
    const full = path.resolve(BACKUPS_DIR, clean);
    if (full.startsWith(BACKUPS_DIR + path.sep) && fs.existsSync(full)) {
      fs.unlinkSync(full);
    }
  } catch {
    // ignore transient unlink issue
  }
}

export async function ensureWeeklyMonthlyBackups(): Promise<{ weekly: string | null; monthly: string | null }> {
  let weekly: string | null = null;
  let monthly: string | null = null;
  try {
    const now = new Date();
    const year = now.getUTCFullYear();
    const monthStr = `${year}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const jan1 = new Date(Date.UTC(year, 0, 1));
    const dayOfYear = Math.floor((now.getTime() - jan1.getTime()) / (24 * 3600 * 1000)) + 1;
    const weekNum = String(Math.ceil(dayOfYear / 7)).padStart(2, '0');
    const weekPrefix = `auto-weekly-${year}-W${weekNum}`;
    const monthPrefix = `auto-monthly-${monthStr}`;

    const existing = fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith('.db'));

    const existingWeek = existing.find((f) => f.startsWith(weekPrefix));
    if (existingWeek) {
      weekly = existingWeek;
    } else {
      const res = await createVerifiedSqliteBackup(weekPrefix);
      weekly = res.filename;
      recordBackupRun('weekly', 'ok', res.filename, res.size_bytes, '');
    }

    const existingMonth = existing.find((f) => f.startsWith(monthPrefix));
    if (existingMonth) {
      monthly = existingMonth;
    } else {
      const res = await createVerifiedSqliteBackup(monthPrefix);
      monthly = res.filename;
      recordBackupRun('monthly', 'ok', res.filename, res.size_bytes, '');
    }

    // Retain 12 weekly + 12 monthly archives
    const prunePrefix = (prefix: string, keep: number) => {
      const list = fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const stale of list.slice(keep)) {
        safeDeleteStaleBackup(stale.name);
      }
    };
    prunePrefix('auto-weekly-', 12);
    prunePrefix('auto-monthly-', 12);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordHealthEvent('error', 'backup', `Weekly/monthly backup rotation failed: ${msg}`);
  }
  return { weekly, monthly };
}

export function getSystemHealthReport() {
  const dbStat = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH) : null;
  const walPath = `${DB_PATH}-wal`;
  const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;

  let uploadsBytes = 0;
  let uploadsDiskCount = 0;
  try {
    for (const f of fs.readdirSync(UPLOADS_DIR)) {
      const st = fs.statSync(path.join(UPLOADS_DIR, f));
      if (st.isFile()) {
        uploadsDiskCount++;
        uploadsBytes += st.size;
      }
    }
  } catch {
    // ignore
  }

  let backupsBytes = 0;
  let backupsCount = 0;
  try {
    for (const f of fs.readdirSync(BACKUPS_DIR)) {
      if (!f.endsWith('.db')) continue;
      const st = fs.statSync(path.join(BACKUPS_DIR, f));
      if (st.isFile()) {
        backupsCount++;
        backupsBytes += st.size;
      }
    }
  } catch {
    // ignore
  }

  let activeFileCount = 0;
  let missingOnActiveDisk = 0;
  let healableFromMirror = 0;
  try {
    const rows = db
      .prepare(`SELECT storage_name FROM files WHERE COALESCE(is_deleted, 0) = 0`)
      .all() as Array<{ storage_name: string }>;
    activeFileCount = rows.length;
    for (const r of rows) {
      const clean = path.basename(r.storage_name || '');
      if (!clean) continue;
      const activeP = path.resolve(UPLOADS_DIR, clean);
      if (!fs.existsSync(activeP)) {
        missingOnActiveDisk++;
        const mirrorP = path.resolve(UPLOADS_BACKUP_DIR, clean);
        if (fs.existsSync(mirrorP)) healableFromMirror++;
      }
    }
  } catch {
    // ignore
  }

  const backupStatus = get24HourBackupStatus();
  const verification = getDatabaseVerificationSummary(db);

  let recentBackupRuns: Array<Record<string, unknown>> = [];
  let openAlerts: Array<Record<string, unknown>> = [];
  try {
    recentBackupRuns = db
      .prepare(`SELECT * FROM backup_runs ORDER BY id DESC LIMIT 20`)
      .all() as Array<Record<string, unknown>>;
    openAlerts = db
      .prepare(`SELECT * FROM system_health_events WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 25`)
      .all() as Array<Record<string, unknown>>;
  } catch {
    // ignore
  }

  const cfg = getBackupConfig();
  const manifestEntries = listBackupManifestEntries(500);
  const latestVerifiedManifest = manifestEntries.find((m) => m.local_status === 'verified') || null;
  const newestDiskBackup = (() => {
    try {
      const files = fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => f.endsWith('.db'))
        .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtime }))
        .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
      return files[0] || null;
    } catch {
      return null;
    }
  })();

  const effectiveLatestIso = latestVerifiedManifest?.created_at || newestDiskBackup?.mtime.toISOString() || null;
  const backupAgeHours = effectiveLatestIso
    ? Math.max(0, Number(((Date.now() - new Date(effectiveLatestIso).getTime()) / (1000 * 60 * 60)).toFixed(1)))
    : null;
  const recoveryWindowBreached = backupAgeHours === null || backupAgeHours > cfg.recovery_window_hours;
  const latestRestoreTest =
    recentBackupRuns.find((r) => String(r.run_type || '').includes('dry-run')) || null;
  const isEphemeralContainer =
    !CONFIGURED_DATA_DIR && (Boolean(process.env.K_SERVICE) || Boolean(process.env.CLOUD_RUN_JOB));
  const driveHeadlessConfigured = false;

  return {
    status: verification.integrity === 'ok' && missingOnActiveDisk === 0 && !recoveryWindowBreached ? 'healthy' : 'attention',
    checked_at: new Date().toISOString(),
    database: {
      integrity: verification.integrity,
      schema_version: SCHEMA_VERSION,
      size_bytes: dbStat?.size || 0,
      wal_size_bytes: walSize,
      journal_mode: 'WAL',
      synchronous: 'FULL',
      foreign_keys: 'ON',
      busy_timeout_ms: 8000,
      table_counts: verification.counts,
      total_records: Object.values(verification.counts).reduce((a, b) => a + Number(b || 0), 0),
    },
    storage: {
      uploads_disk_count: uploadsDiskCount,
      uploads_bytes: uploadsBytes,
      active_file_records: activeFileCount,
      missing_on_active_disk: missingOnActiveDisk,
      healable_from_mirror: healableFromMirror,
      backups_count: backupsCount,
      backups_bytes: backupsBytes,
    },
    storage_durability: {
      data_directory: DATA_DIR,
      custom_persistent_volume_configured: Boolean(CONFIGURED_DATA_DIR),
      ephemeral_container_warning: isEphemeralContainer,
      drive_headless_configured: driveHeadlessConfigured,
      live_db_drive_guard:
        'Live SQLite database runs strictly on server-local disk (never opened directly inside Google Drive). Only verified offline backup copies are uploaded to private Google Drive.',
      hosting_recommendation: isEphemeralContainer
        ? 'This preview container uses ephemeral container storage. For long-term production durability, mount a persistent server volume via SQLITE_DATA_DIR and keep private Google Drive off-site backups active.'
        : 'Ensure the configured DATA_DIR sits on a durable server disk volume (not browser memory or temporary storage) and keep scheduled Google Drive off-site backups active.',
    },
    backup_protection: {
      latest_verified_backup_filename: latestVerifiedManifest?.filename || newestDiskBackup?.name || null,
      latest_verified_backup_at: effectiveLatestIso,
      latest_verified_backup_sha256: latestVerifiedManifest?.sha256 || null,
      backup_age_hours: backupAgeHours,
      recovery_window_hours: cfg.recovery_window_hours,
      recovery_window_breached: recoveryWindowBreached,
      verified_local_manifest_count: manifestEntries.filter((m) => m.local_status === 'verified').length,
      rejected_corrupt_count: manifestEntries.filter(
        (m) => m.local_status === 'corrupted_rejected' || m.local_status === 'failed'
      ).length,
      remote_drive_verified_count: manifestEntries.filter((m) => m.remote_status === 'uploaded_verified').length,
      remote_drive_failed_count: manifestEntries.filter((m) => m.remote_status === 'upload_failed').length,
      latest_restore_test: latestRestoreTest,
    },
    backups: backupStatus,
    recent_backup_runs: recentBackupRuns,
    open_alerts: openAlerts,
    quotas_and_limits: {
      max_single_upload_mb: 25,
      cloud_file_sync_limit_mb: 15,
      google_drive_quota_note:
        'Google Drive storage is subject to Google account storage quotas (15 GB free tier or paid Google Workspace/One plan) and Drive API rate limits — not unlimited or lifetime storage.',
      retention_policy: `Configurable rolling ${cfg.retention_hourly}h hourly + ${cfg.retention_daily}d daily + ${cfg.retention_weekly}w weekly + ${cfg.retention_monthly}m monthly verified backups. The last verified backup is never auto-deleted.`,
      billing_and_hosting_note:
        'Monitor server persistent disk capacity, Google Drive storage quota, and hosting renewals periodically via Admin Console.',
    },
  };
}

export async function ensureHourly24hBackup(): Promise<string | null> {
  try {
    mirrorUploadedFilesToBackup();

    const nowIso = new Date().toISOString();
    const hourPrefix = `auto-24h-${nowIso.slice(0, 13).replace('T', '-')}`;
    const existingThisHour = fs
      .readdirSync(BACKUPS_DIR)
      .find((f) => f.startsWith(hourPrefix) && f.endsWith('.db'));

    let createdFile: string | null = existingThisHour || null;
    if (!existingThisHour) {
      const res = await createVerifiedSqliteBackup(hourPrefix);
      createdFile = res.filename;
      recordBackupRun('hourly', 'ok', res.filename, res.size_bytes, '');
    }

    // Keep rolling last 24 hourly snapshots (full 24-hour point-in-time coverage; never delete daily/manual snapshots)
    const hourlyFiles = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('auto-24h-') && f.endsWith('.db'))
      .map((f) => ({
        name: f,
        mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const stale of hourlyFiles.slice(24)) {
      safeDeleteStaleBackup(stale.name);
    }

    return createdFile;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordBackupRun('hourly', 'failed', '', 0, msg);
    recordHealthEvent('error', 'backup', `Hourly backup failed: ${msg}`);
    return null;
  }
}

export function get24HourBackupStatus() {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const allDb = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUPS_DIR, f));
      return { filename: f, mtime: st.mtimeMs, created_at: st.mtime.toISOString(), size_bytes: st.size };
    })
    .sort((a, b) => b.mtime - a.mtime);

  const hourly = allDb.filter((f) => f.filename.startsWith('auto-24h-'));
  const daily = allDb.filter((f) => f.filename.startsWith('auto-daily-'));
  const weekly = allDb.filter((f) => f.filename.startsWith('auto-weekly-'));
  const monthly = allDb.filter((f) => f.filename.startsWith('auto-monthly-'));
  const mirror = mirrorUploadedFilesToBackup();

  return {
    active_24h: true,
    schedule_interval_minutes: 60,
    hourly_snapshots_count: hourly.length,
    hourly_retention_limit: 24,
    daily_snapshots_count: daily.length,
    daily_retention_days: 30,
    weekly_snapshots_count: weekly.length,
    monthly_snapshots_count: monthly.length,
    total_backup_files: allDb.length,
    latest_hourly_backup: hourly[0]?.created_at || null,
    latest_daily_backup: daily[0]?.created_at || null,
    latest_weekly_backup: weekly[0]?.created_at || null,
    latest_monthly_backup: monthly[0]?.created_at || null,
    total_uploads_count: mirror.totalUploads,
    mirrored_uploads_count: mirror.mirroredFiles,
    delete_protection_mode: 'ADMIN_ONLY_SOFT_DELETE',
  };
}

let dailyBackupTimer: ReturnType<typeof setInterval> | null = null;

export function startDailyBackupScheduler(): void {
  if (dailyBackupTimer) return;
  // Continuous 24-hour scheduler: runs every 60 minutes to capture rolling 24h SQLite snapshots, daily/weekly/monthly backups, and file mirrors
  dailyBackupTimer = setInterval(() => {
    void ensureHourly24hBackup();
    void ensureDailyVerifiedBackup();
    void ensureWeeklyMonthlyBackups();
  }, 60 * 60 * 1000);
  dailyBackupTimer.unref?.();
}

export async function ensureStartupAutoBackup(): Promise<void> {
  try {
    await ensureHourly24hBackup();
    await ensureDailyVerifiedBackup();
    await ensureWeeklyMonthlyBackups();

    const existingAuto = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('auto-startup-') && f.endsWith('.db'))
      .map((f) => ({
        name: f,
        mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);

    const sixtyMinsAgo = Date.now() - 60 * 60 * 1000;
    if (!existingAuto.length || existingAuto[0].mtime < sixtyMinsAgo) {
      await createVerifiedSqliteBackup('auto-startup');
    }

    // Prune only old startup snapshots (keep newest 15; NEVER prune auto-24h-*, auto-daily-*, auto-weekly-*, auto-monthly-*, or manual backups)
    const startupAutos = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('auto-startup-') && f.endsWith('.db'))
      .map((f) => ({
        name: f,
        mtime: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const stale of startupAutos.slice(15)) {
      safeDeleteStaleBackup(stale.name);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordHealthEvent('warning', 'backup', `Startup backup warning: ${msg}`);
  }
}

function safeAddColumn(table: string, columnDef: string): void {
  const colName = columnDef.trim().split(/\s+/)[0];
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === colName)) {
    ensurePreMigrationBackupSync('schema');
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
  }
}

function migrateTableCheckConstraint(table: string, requiredSubstring: string, createNewTableSql: string): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) as { sql: string } | undefined;
  if (!row || row.sql.includes(requiredSubstring)) {
    return;
  }

  ensurePreMigrationBackupSync(table);
  const existingCols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  const tempTable = `${table}__mig_new`;
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`DROP TABLE IF EXISTS ${tempTable}`);
      db.exec(createNewTableSql.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${tempTable}`));
      const newCols = (db.prepare(`PRAGMA table_info(${tempTable})`).all() as Array<{ name: string }>).map((c) => c.name);
      const sharedCols = existingCols.filter((c) => newCols.includes(c));
      if (sharedCols.length > 0) {
        const colList = sharedCols.map((c) => `"${c}"`).join(', ');
        db.exec(`INSERT INTO ${tempTable} (${colList}) SELECT ${colList} FROM ${table}`);
      }
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${tempTable} RENAME TO ${table}`);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      mobile TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff')),
      is_active INTEGER NOT NULL DEFAULT 1,
      worker_id INTEGER,
      staff_code TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS otp_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mobile TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'staff_registration',
      otp_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      verified_token TEXT DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      storage_name TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      module TEXT NOT NULL,
      location_id INTEGER,
      contract_id INTEGER,
      location_label TEXT NOT NULL DEFAULT '',
      work_order_number TEXT NOT NULL DEFAULT '',
      worker_id INTEGER,
      uploaded_by INTEGER NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      work_type TEXT NOT NULL CHECK (work_type IN ('Painting', 'Scaffolding', 'Manpower', 'Multiple')),
      manager_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS location_managers (
      location_id INTEGER NOT NULL,
      manager_id INTEGER NOT NULL,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (location_id, manager_id),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      work_order_number TEXT NOT NULL UNIQUE,
      client_name TEXT NOT NULL,
      contract_value REAL NOT NULL DEFAULT 0,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Draft', 'Active', 'On Hold', 'Completed', 'Expired')),
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS painting_works (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER NOT NULL,
      work_date TEXT NOT NULL,
      work_description TEXT NOT NULL,
      measurement_details TEXT DEFAULT '',
      area REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'sq.ft',
      quantity REAL NOT NULL DEFAULT 1,
      rate REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      progress_percent INTEGER NOT NULL DEFAULT 0,
      daily_progress_notes TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS scaffolding_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER NOT NULL,
      record_date TEXT NOT NULL,
      record_type TEXT NOT NULL CHECK (record_type IN ('Issue', 'Return', 'Progress')),
      material_name TEXT NOT NULL,
      measurement TEXT DEFAULT '',
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Nos',
      challan_number TEXT DEFAULT '',
      expense_amount REAL NOT NULL DEFAULT 0,
      progress_notes TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS workers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_code TEXT DEFAULT '',
      name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      date_of_birth TEXT DEFAULT '',
      address TEXT DEFAULT '',
      daily_wage REAL NOT NULL DEFAULT 0,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      work_type TEXT NOT NULL DEFAULT 'Manpower',
      joining_date TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      aadhaar_masked TEXT DEFAULT '',
      aadhaar_status TEXT NOT NULL DEFAULT 'Pending',
      pan_number TEXT DEFAULT '',
      bank_account_number TEXT DEFAULT '',
      bank_ifsc TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      uan_number TEXT DEFAULT '',
      esic_ip_number TEXT DEFAULT '',
      pmjjby_enrolled INTEGER NOT NULL DEFAULT 0,
      pmsby_enrolled INTEGER NOT NULL DEFAULT 0,
      pf_applicable INTEGER NOT NULL DEFAULT 1,
      esi_applicable INTEGER NOT NULL DEFAULT 1,
      gate_pass_number TEXT DEFAULT '',
      gate_pass_company TEXT DEFAULT '',
      gate_pass_expiry TEXT DEFAULT '',
      gate_pass_status TEXT NOT NULL DEFAULT 'Pending',
      photo_file_id TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS staff_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      mobile_verified INTEGER NOT NULL DEFAULT 0,
      date_of_birth TEXT DEFAULT '',
      email TEXT NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      address TEXT DEFAULT '',
      work_type TEXT NOT NULL DEFAULT 'Manpower',
      requested_location_id INTEGER NOT NULL,
      requested_contract_id INTEGER,
      requested_work_order TEXT DEFAULT '',
      aadhaar_masked TEXT DEFAULT '',
      aadhaar_hash TEXT DEFAULT '',
      aadhaar_verification_status TEXT NOT NULL DEFAULT 'Pending Manual Review' CHECK (aadhaar_verification_status IN ('Pending Manual Review', 'Verified (Manual Review)', 'Verified (Authorised KYC)', 'Rejected')),
      aadhaar_file_id TEXT,
      pan_number TEXT DEFAULT '',
      pan_file_id TEXT,
      bank_account_number TEXT DEFAULT '',
      bank_ifsc TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      bank_proof_file_id TEXT,
      uan_number TEXT DEFAULT '',
      esic_ip_number TEXT DEFAULT '',
      pmjjby_enrolled INTEGER NOT NULL DEFAULT 0,
      pmjjby_file_id TEXT,
      pmsby_enrolled INTEGER NOT NULL DEFAULT 0,
      pmsby_file_id TEXT,
      photo_file_id TEXT,
      gate_pass_number TEXT DEFAULT '',
      gate_pass_company TEXT DEFAULT '',
      gate_pass_expiry TEXT DEFAULT '',
      gate_pass_status TEXT NOT NULL DEFAULT 'Pending' CHECK (gate_pass_status IN ('Pending', 'Verified', 'Expired', 'Rejected')),
      gate_pass_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Pending Manager Review' CHECK (status IN ('Pending Verification', 'Pending Manager Review', 'Pending Admin Approval', 'Correction Requested', 'Approved', 'Rejected')),
      correction_notes TEXT DEFAULT '',
      manager_reviewed_by INTEGER,
      manager_reviewed_at TEXT,
      manager_remarks TEXT DEFAULT '',
      admin_reviewed_by INTEGER,
      admin_reviewed_at TEXT,
      admin_remarks TEXT DEFAULT '',
      approved_staff_code TEXT DEFAULT '',
      approved_worker_id INTEGER,
      approved_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (requested_location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (requested_contract_id) REFERENCES contracts(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      work_order_number TEXT DEFAULT '',
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Half-Day')),
      wage_snapshot REAL NOT NULL DEFAULT 0,
      is_approved INTEGER NOT NULL DEFAULT 0,
      approval_status TEXT NOT NULL DEFAULT 'Draft',
      submitted_by INTEGER,
      submitted_at TEXT,
      approved_by INTEGER,
      approved_at TEXT,
      rejected_by INTEGER,
      rejected_at TEXT,
      rejection_reason TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      marked_by INTEGER,
      updated_by INTEGER,
      updated_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(worker_id, attendance_date),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (marked_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_id INTEGER NOT NULL,
      worker_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      old_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      reason TEXT NOT NULL,
      changed_by INTEGER NOT NULL,
      changed_by_name TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS labour_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      payment_type TEXT NOT NULL DEFAULT 'Wage' CHECK (payment_type IN ('Wage', 'Advance', 'Recovery')),
      reference_no TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      entry_type TEXT NOT NULL CHECK (entry_type IN ('Inward', 'Outward', 'Consumption', 'Return', 'Transfer Out', 'Transfer In')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Nos',
      unit_rate REAL NOT NULL DEFAULT 0,
      entry_date TEXT NOT NULL,
      supplier TEXT DEFAULT '',
      challan_number TEXT DEFAULT '',
      amount REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'Paid' CHECK (payment_status IN ('Paid', 'Pending')),
      transfer_group_id TEXT DEFAULT '',
      counterpart_location_id INTEGER,
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_number TEXT DEFAULT '',
      location_id INTEGER,
      contract_id INTEGER,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL CHECK (length(trim(category)) > 0),
      vendor_name TEXT DEFAULT '',
      spent_by TEXT DEFAULT '',
      description TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      deduct_from_salary INTEGER NOT NULL DEFAULT 0 CHECK (deduct_from_salary = 0),
      receipt_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Reversed')),
      source TEXT NOT NULL DEFAULT 'Manual' CHECK (source IN ('Manual', 'RationRoomRent', 'BankStatement', 'PdfOcr')),
      fingerprint TEXT DEFAULT '',
      bank_tx_id INTEGER UNIQUE,
      approved_by INTEGER,
      approved_at TEXT,
      reversal_reason TEXT DEFAULT '',
      reversed_by INTEGER,
      reversed_at TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (receipt_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bank_uploads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      file_type TEXT NOT NULL,
      bank_account TEXT DEFAULT '',
      location_id INTEGER,
      uploaded_by INTEGER NOT NULL,
      total_rows INTEGER NOT NULL DEFAULT 0,
      debit_rows INTEGER NOT NULL DEFAULT 0,
      credit_rows INTEGER NOT NULL DEFAULT 0,
      duplicate_rows INTEGER NOT NULL DEFAULT 0,
      review_required_rows INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS bank_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      upload_id INTEGER NOT NULL,
      tx_date TEXT NOT NULL,
      description TEXT NOT NULL,
      bank_account TEXT DEFAULT '',
      tx_reference TEXT DEFAULT '',
      debit REAL NOT NULL DEFAULT 0,
      credit REAL NOT NULL DEFAULT 0,
      balance REAL,
      amount REAL NOT NULL DEFAULT 0,
      tx_type TEXT NOT NULL CHECK (tx_type IN ('Debit', 'Credit')),
      suggested_category TEXT NOT NULL DEFAULT 'Other',
      confidence TEXT NOT NULL DEFAULT 'medium' CHECK (confidence IN ('high', 'medium', 'low')),
      is_duplicate INTEGER NOT NULL DEFAULT 0,
      duplicate_reason TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending Approval' CHECK (status IN ('Pending Approval', 'Review Required', 'Approved', 'Rejected', 'Excluded Credit', 'Linked Receipt')),
      fingerprint TEXT NOT NULL,
      location_id INTEGER,
      contract_id INTEGER,
      expense_id INTEGER,
      receipt_id INTEGER,
      matched_entity_type TEXT DEFAULT '',
      matched_entity_id INTEGER,
      reconciled_at TEXT,
      reconciled_by INTEGER,
      reviewed_by INTEGER,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (upload_id) REFERENCES bank_uploads(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (expense_id) REFERENCES expenses(id) ON DELETE SET NULL,
      FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ra_bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      bill_number TEXT NOT NULL,
      submission_date TEXT NOT NULL,
      bill_amount REAL NOT NULL DEFAULT 0,
      approved_amount REAL NOT NULL DEFAULT 0,
      received_amount REAL NOT NULL DEFAULT 0,
      measurement_status TEXT NOT NULL DEFAULT 'Not Started',
      measurement_ref TEXT DEFAULT '',
      retention_amount REAL NOT NULL DEFAULT 0,
      tds_deducted REAL NOT NULL DEFAULT 0,
      gst_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted', 'Approved', 'Pending', 'Partially Received', 'Received', 'Reversed')),
      reversal_reason TEXT DEFAULT '',
      reversed_by INTEGER,
      reversed_at TEXT,
      remarks TEXT DEFAULT '',
      file_id TEXT,
      approved_by INTEGER,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS customer_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL,
      receipt_date TEXT NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER NOT NULL,
      ra_bill_id INTEGER,
      bank_tx_id INTEGER UNIQUE,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Bank Transfer',
      bank_reference TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (ra_bill_id) REFERENCES ra_bills(id) ON DELETE SET NULL,
      FOREIGN KEY (bank_tx_id) REFERENCES bank_transactions(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS hr_bulk_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      manual_location TEXT NOT NULL DEFAULT '',
      manual_work_order TEXT NOT NULL DEFAULT '',
      doc_month INTEGER NOT NULL,
      doc_year INTEGER NOT NULL,
      document_type TEXT NOT NULL,
      total_files INTEGER NOT NULL DEFAULT 0,
      succeeded_files INTEGER NOT NULL DEFAULT 0,
      failed_files INTEGER NOT NULL DEFAULT 0,
      duplicate_warnings INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER NOT NULL,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS hr_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      manual_location TEXT NOT NULL DEFAULT '',
      manual_work_order TEXT NOT NULL DEFAULT '',
      doc_month INTEGER NOT NULL CHECK (doc_month >= 1 AND doc_month <= 12),
      doc_year INTEGER NOT NULL CHECK (doc_year >= 2000 AND doc_year <= 2100),
      document_type TEXT NOT NULL,
      file_id TEXT,
      batch_id INTEGER,
      status TEXT NOT NULL DEFAULT 'Uploaded' CHECK (status IN ('Pending', 'Uploaded', 'Verified')),
      remarks TEXT DEFAULT '',
      uploaded_by INTEGER,
      verified_by INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS worker_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      document_type TEXT NOT NULL CHECK (document_type IN ('Aadhaar', 'PAN', 'Bank Passbook', 'Cancelled Cheque', 'Photograph', 'Police Verification', 'Medical Certificate', 'Gate Pass', 'UAN Card', 'ESIC Card', 'PMJJBY Enrolment', 'PMSBY Enrolment', 'Other')),
      document_number TEXT DEFAULT '',
      file_id TEXT NOT NULL,
      upload_date TEXT NOT NULL,
      expiry_date TEXT DEFAULT '',
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (verification_status IN ('Pending', 'Verified', 'Rejected')),
      remarks TEXT DEFAULT '',
      uploaded_by INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS measurement_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER NOT NULL,
      work_order_number TEXT NOT NULL DEFAULT '',
      measurement_date TEXT NOT NULL,
      work_type TEXT NOT NULL,
      sheet_title TEXT NOT NULL,
      version_number INTEGER NOT NULL DEFAULT 1,
      file_id TEXT NOT NULL,
      notes TEXT DEFAULT '',
      uploaded_by INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS statutory_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER UNIQUE,
      pf_enabled INTEGER NOT NULL DEFAULT 1,
      pf_employee_rate REAL NOT NULL DEFAULT 12.0,
      pf_employer_rate REAL NOT NULL DEFAULT 12.0,
      pf_wage_ceiling REAL NOT NULL DEFAULT 15000,
      esi_enabled INTEGER NOT NULL DEFAULT 1,
      esi_employee_rate REAL NOT NULL DEFAULT 0.75,
      esi_employer_rate REAL NOT NULL DEFAULT 3.25,
      esi_wage_ceiling REAL NOT NULL DEFAULT 21000,
      company_name TEXT DEFAULT '',
      company_address TEXT DEFAULT '',
      contractor_pf_code TEXT DEFAULT '',
      contractor_esic_code TEXT DEFAULT '',
      labour_license_no TEXT DEFAULT '',
      iocl_vendor_code TEXT DEFAULT '',
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS worker_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      deduction_month TEXT NOT NULL,
      deduction_type TEXT NOT NULL CHECK (deduction_type IN ('Ration', 'Advance Recovery', 'Other')),
      amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Reversed')),
      source_reference TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      fingerprint TEXT NOT NULL UNIQUE,
      approved_by INTEGER,
      approved_at TEXT,
      reversed_by INTEGER,
      reversed_at TEXT,
      reversal_reason TEXT DEFAULT '',
      payroll_item_id INTEGER,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      payroll_month TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Approved', 'Paid', 'Reversed')),
      total_workers INTEGER NOT NULL DEFAULT 0,
      total_gross REAL NOT NULL DEFAULT 0,
      total_pf_employee REAL NOT NULL DEFAULT 0,
      total_pf_employer REAL NOT NULL DEFAULT 0,
      total_esi_employee REAL NOT NULL DEFAULT 0,
      total_esi_employer REAL NOT NULL DEFAULT 0,
      total_ration_deduction REAL NOT NULL DEFAULT 0,
      total_advance_recovery REAL NOT NULL DEFAULT 0,
      total_net_payable REAL NOT NULL DEFAULT 0,
      payment_date TEXT DEFAULT '',
      payment_reference TEXT DEFAULT '',
      approved_by INTEGER,
      approved_at TEXT,
      reversed_by INTEGER,
      reversed_at TEXT,
      reversal_reason TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS payroll_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_run_id INTEGER NOT NULL,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      payroll_month TEXT NOT NULL,
      present_days REAL NOT NULL DEFAULT 0,
      half_days REAL NOT NULL DEFAULT 0,
      absent_days REAL NOT NULL DEFAULT 0,
      paid_days REAL NOT NULL DEFAULT 0,
      daily_wage REAL NOT NULL DEFAULT 0,
      gross_wages REAL NOT NULL DEFAULT 0,
      pf_wages REAL NOT NULL DEFAULT 0,
      pf_employee REAL NOT NULL DEFAULT 0,
      pf_employer REAL NOT NULL DEFAULT 0,
      esi_wages REAL NOT NULL DEFAULT 0,
      esi_employee REAL NOT NULL DEFAULT 0,
      esi_employer REAL NOT NULL DEFAULT 0,
      ration_deduction REAL NOT NULL DEFAULT 0,
      advance_recovery REAL NOT NULL DEFAULT 0,
      other_deduction REAL NOT NULL DEFAULT 0,
      net_payable REAL NOT NULL DEFAULT 0,
      payslip_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Approved', 'Paid', 'Reversed')),
      remarks TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payroll_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_run_id INTEGER NOT NULL,
      payroll_item_id INTEGER,
      worker_id INTEGER,
      adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('Reversal', 'Correction')),
      amount_delta REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS iocl_form_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      form_type TEXT NOT NULL CHECK (form_type IN ('Annexure IV', 'Form A', 'Form C', 'Form D', 'Form XIII', 'Form XVI-XVII', 'PF-ESIC Certificate')),
      period_month TEXT NOT NULL,
      template_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Validated', 'Submitted', 'Approved', 'Confirmed')),
      validation_passed INTEGER NOT NULL DEFAULT 0,
      validation_summary TEXT DEFAULT '',
      worker_count INTEGER NOT NULL DEFAULT 0,
      total_wages REAL NOT NULL DEFAULT 0,
      pf_challan_ref TEXT DEFAULT '',
      esi_challan_ref TEXT DEFAULT '',
      confirmed_by INTEGER,
      confirmed_at TEXT,
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      updated_by INTEGER,
      updated_at TEXT,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (template_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_name TEXT NOT NULL DEFAULT 'System',
      user_role TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_otp_mobile ON otp_verifications(mobile);
    CREATE INDEX IF NOT EXISTS idx_contracts_location ON contracts(location_id);
    CREATE INDEX IF NOT EXISTS idx_workers_location ON workers(location_id);
    CREATE INDEX IF NOT EXISTS idx_staff_reg_status ON staff_registrations(status);
    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_attendance_worker ON attendance(worker_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_contract ON attendance(contract_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_location ON expenses(location_id);
    CREATE INDEX IF NOT EXISTS idx_bank_tx_fingerprint ON bank_transactions(fingerprint);
    CREATE INDEX IF NOT EXISTS idx_ra_bills_contract ON ra_bills(contract_id);
    CREATE INDEX IF NOT EXISTS idx_receipts_location ON customer_receipts(location_id);
    CREATE INDEX IF NOT EXISTS idx_hr_docs_period ON hr_documents(doc_year, doc_month);
    CREATE INDEX IF NOT EXISTS idx_worker_docs_worker ON worker_documents(worker_id);
    CREATE INDEX IF NOT EXISTS idx_worker_deductions_month ON worker_deductions(deduction_month, worker_id);
    CREATE INDEX IF NOT EXISTS idx_payroll_runs_month ON payroll_runs(location_id, payroll_month);
    CREATE INDEX IF NOT EXISTS idx_payroll_items_worker ON payroll_items(worker_id, payroll_month);
    CREATE INDEX IF NOT EXISTS idx_iocl_forms_period ON iocl_form_submissions(location_id, period_month);
    CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at);
  `);

  // Migrate CHECK constraints on pre-existing tables safely without data loss
  migrateTableCheckConstraint(
    'staff_registrations',
    'Correction Requested',
    `CREATE TABLE staff_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      mobile_verified INTEGER NOT NULL DEFAULT 0,
      date_of_birth TEXT DEFAULT '',
      email TEXT NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      address TEXT DEFAULT '',
      work_type TEXT NOT NULL DEFAULT 'Manpower',
      requested_location_id INTEGER NOT NULL,
      requested_contract_id INTEGER,
      requested_work_order TEXT DEFAULT '',
      aadhaar_masked TEXT DEFAULT '',
      aadhaar_hash TEXT DEFAULT '',
      aadhaar_verification_status TEXT NOT NULL DEFAULT 'Pending Manual Review' CHECK (aadhaar_verification_status IN ('Pending Manual Review', 'Verified (Manual Review)', 'Verified (Authorised KYC)', 'Rejected')),
      aadhaar_file_id TEXT,
      pan_number TEXT DEFAULT '',
      pan_file_id TEXT,
      bank_account_number TEXT DEFAULT '',
      bank_ifsc TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      bank_proof_file_id TEXT,
      uan_number TEXT DEFAULT '',
      esic_ip_number TEXT DEFAULT '',
      pmjjby_enrolled INTEGER NOT NULL DEFAULT 0,
      pmjjby_file_id TEXT,
      pmsby_enrolled INTEGER NOT NULL DEFAULT 0,
      pmsby_file_id TEXT,
      photo_file_id TEXT,
      gate_pass_number TEXT DEFAULT '',
      gate_pass_company TEXT DEFAULT '',
      gate_pass_expiry TEXT DEFAULT '',
      gate_pass_status TEXT NOT NULL DEFAULT 'Pending' CHECK (gate_pass_status IN ('Pending', 'Verified', 'Expired', 'Rejected')),
      gate_pass_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Pending Manager Review' CHECK (status IN ('Pending Verification', 'Pending Manager Review', 'Pending Admin Approval', 'Correction Requested', 'Approved', 'Rejected')),
      correction_notes TEXT DEFAULT '',
      manager_reviewed_by INTEGER,
      manager_reviewed_at TEXT,
      manager_remarks TEXT DEFAULT '',
      admin_reviewed_by INTEGER,
      admin_reviewed_at TEXT,
      admin_remarks TEXT DEFAULT '',
      approved_staff_code TEXT DEFAULT '',
      approved_worker_id INTEGER,
      approved_user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (requested_location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (requested_contract_id) REFERENCES contracts(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'worker_documents',
    'PMJJBY Enrolment',
    `CREATE TABLE worker_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      document_type TEXT NOT NULL CHECK (document_type IN ('Aadhaar', 'PAN', 'Bank Passbook', 'Cancelled Cheque', 'Photograph', 'Police Verification', 'Medical Certificate', 'Gate Pass', 'UAN Card', 'ESIC Card', 'PMJJBY Enrolment', 'PMSBY Enrolment', 'Other')),
      document_number TEXT DEFAULT '',
      file_id TEXT NOT NULL,
      upload_date TEXT NOT NULL,
      expiry_date TEXT DEFAULT '',
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (verification_status IN ('Pending', 'Verified', 'Rejected')),
      remarks TEXT DEFAULT '',
      uploaded_by INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'materials',
    'Consumption',
    `CREATE TABLE materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      entry_type TEXT NOT NULL CHECK (entry_type IN ('Inward', 'Outward', 'Consumption', 'Return', 'Transfer Out', 'Transfer In')),
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Nos',
      unit_rate REAL NOT NULL DEFAULT 0,
      entry_date TEXT NOT NULL,
      supplier TEXT DEFAULT '',
      challan_number TEXT DEFAULT '',
      amount REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'Paid' CHECK (payment_status IN ('Paid', 'Pending')),
      transfer_group_id TEXT DEFAULT '',
      counterpart_location_id INTEGER,
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'expenses',
    'length(trim(category)) > 0',
    `CREATE TABLE expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_number TEXT DEFAULT '',
      location_id INTEGER,
      contract_id INTEGER,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL CHECK (length(trim(category)) > 0),
      vendor_name TEXT DEFAULT '',
      spent_by TEXT DEFAULT '',
      description TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      deduct_from_salary INTEGER NOT NULL DEFAULT 0 CHECK (deduct_from_salary = 0),
      receipt_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Reversed')),
      source TEXT NOT NULL DEFAULT 'Manual' CHECK (source IN ('Manual', 'RationRoomRent', 'BankStatement', 'PdfOcr')),
      fingerprint TEXT DEFAULT '',
      bank_tx_id INTEGER UNIQUE,
      approved_by INTEGER,
      approved_at TEXT,
      reversal_reason TEXT DEFAULT '',
      reversed_by INTEGER,
      reversed_at TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      updated_by INTEGER,
      row_version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (receipt_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_location ON expenses(location_id);
  `);

  migrateTableCheckConstraint(
    'ra_bills',
    'Payment Pending',
    `CREATE TABLE ra_bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      bill_number TEXT NOT NULL,
      bill_period TEXT DEFAULT '',
      submission_date TEXT NOT NULL,
      payment_due_date TEXT DEFAULT '',
      actual_payment_date TEXT DEFAULT '',
      bill_amount REAL NOT NULL DEFAULT 0,
      approved_amount REAL NOT NULL DEFAULT 0,
      received_amount REAL NOT NULL DEFAULT 0,
      measurement_status TEXT NOT NULL DEFAULT 'Not Started',
      measurement_ref TEXT DEFAULT '',
      retention_amount REAL NOT NULL DEFAULT 0,
      tds_deducted REAL NOT NULL DEFAULT 0,
      gst_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Draft', 'Submitted', 'Under Review', 'Correction Required', 'Approved', 'Payment Pending', 'Partially Paid', 'Paid', 'Pending', 'Partially Received', 'Received', 'Reversed')),
      reversal_reason TEXT DEFAULT '',
      reversed_by INTEGER,
      reversed_at TEXT,
      remarks TEXT DEFAULT '',
      file_id TEXT,
      approved_by INTEGER,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'attendance',
    'Weekly Off',
    `CREATE TABLE attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      work_order_number TEXT DEFAULT '',
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Half-Day', 'Leave', 'Weekly Off', 'Holiday')),
      working_hours REAL NOT NULL DEFAULT 8,
      overtime_hours REAL NOT NULL DEFAULT 0,
      punch_reference TEXT DEFAULT '',
      wage_snapshot REAL NOT NULL DEFAULT 0,
      remarks TEXT DEFAULT '',
      is_approved INTEGER NOT NULL DEFAULT 1,
      marked_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      UNIQUE (worker_id, attendance_date),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (marked_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'labour_payments',
    'Loan Recovery',
    `CREATE TABLE labour_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      payment_type TEXT NOT NULL DEFAULT 'Wage' CHECK (payment_type IN ('Wage', 'Advance', 'Recovery', 'Loan', 'Loan Recovery')),
      reference_no TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'worker_deductions',
    'Loan Recovery',
    `CREATE TABLE worker_deductions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      deduction_month TEXT NOT NULL,
      deduction_type TEXT NOT NULL CHECK (deduction_type IN ('Ration', 'Advance Recovery', 'Loan Recovery', 'Other')),
      amount REAL NOT NULL DEFAULT 0,
      source_reference TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Reversed')),
      fingerprint TEXT NOT NULL UNIQUE,
      approved_by INTEGER,
      approved_at TEXT,
      reversed_by INTEGER,
      reversed_at TEXT,
      reversal_reason TEXT DEFAULT '',
      payroll_item_id INTEGER,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL
    )`
  );

  migrateTableCheckConstraint(
    'iocl_form_submissions',
    "'Confirmed'",
    `CREATE TABLE iocl_form_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      form_type TEXT NOT NULL CHECK (form_type IN ('Annexure IV', 'Form A', 'Form C', 'Form D', 'Form XIII', 'Form XVI-XVII', 'PF-ESIC Certificate')),
      period_month TEXT NOT NULL,
      template_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Validated', 'Submitted', 'Approved', 'Confirmed')),
      validation_passed INTEGER NOT NULL DEFAULT 0,
      validation_summary TEXT DEFAULT '',
      worker_count INTEGER NOT NULL DEFAULT 0,
      total_wages REAL NOT NULL DEFAULT 0,
      pf_challan_ref TEXT DEFAULT '',
      esi_challan_ref TEXT DEFAULT '',
      confirmed_by INTEGER,
      confirmed_at TEXT,
      remarks TEXT DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      updated_by INTEGER,
      updated_at TEXT,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (template_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE SET NULL
    )`
  );
  db.exec(`CREATE INDEX IF NOT EXISTS idx_iocl_forms_period ON iocl_form_submissions(location_id, period_month);`);

  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_correction_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT 'Profile / KYC',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Resolved', 'Rejected')),
      admin_response TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_by INTEGER,
      resolved_at TEXT,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_worker_corrections_worker ON worker_correction_requests(worker_id);

    CREATE TABLE IF NOT EXISTS worker_duplicate_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_a_id INTEGER NOT NULL,
      worker_b_id INTEGER NOT NULL,
      match_type TEXT NOT NULL CHECK (match_type IN ('POSSIBLE_DUPLICATE', 'VERIFY_WORKER_DETAILS')),
      match_reason TEXT NOT NULL DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'Pending' CHECK (review_status IN ('Pending', 'Confirmed Same Person', 'Confirmed Different People')),
      reviewed_by INTEGER,
      reviewed_by_name TEXT DEFAULT '',
      reviewed_at TEXT,
      review_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(worker_a_id, worker_b_id),
      FOREIGN KEY (worker_a_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (worker_b_id) REFERENCES workers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_worker_dup_reviews_status ON worker_duplicate_reviews(review_status);
  `);

  // Safe forward migrations for existing databases
  safeAddColumn('users', "staff_code TEXT DEFAULT ''");
  safeAddColumn('users', "sub_role TEXT DEFAULT ''");
  safeAddColumn('users', "permissions_json TEXT DEFAULT '{}'");
  safeAddColumn('files', 'is_deleted INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('files', 'deleted_by INTEGER');
  safeAddColumn('files', 'deleted_at TEXT');
  safeAddColumn('files', "delete_reason TEXT DEFAULT ''");
  safeAddColumn('workers', "staff_code TEXT DEFAULT ''");
  safeAddColumn('workers', "father_name TEXT DEFAULT ''");
  safeAddColumn('workers', "designation TEXT DEFAULT ''");
  safeAddColumn('workers', "skill_category TEXT DEFAULT 'Unskilled'");
  safeAddColumn('workers', "date_of_birth TEXT DEFAULT ''");
  safeAddColumn('workers', "aadhaar_masked TEXT DEFAULT ''");
  safeAddColumn('workers', "aadhaar_status TEXT NOT NULL DEFAULT 'Pending'");
  safeAddColumn('workers', "pan_number TEXT DEFAULT ''");
  safeAddColumn('workers', "bank_account_number TEXT DEFAULT ''");
  safeAddColumn('workers', "bank_ifsc TEXT DEFAULT ''");
  safeAddColumn('workers', "bank_name TEXT DEFAULT ''");
  safeAddColumn('workers', "uan_number TEXT DEFAULT ''");
  safeAddColumn('workers', "esic_ip_number TEXT DEFAULT ''");
  safeAddColumn('workers', 'pmjjby_enrolled INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('workers', 'pmsby_enrolled INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('workers', 'pf_applicable INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('workers', 'esi_applicable INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('workers', "gate_pass_number TEXT DEFAULT ''");
  safeAddColumn('workers', "gate_pass_company TEXT DEFAULT ''");
  safeAddColumn('workers', "gate_pass_expiry TEXT DEFAULT ''");
  safeAddColumn('workers', "gate_pass_status TEXT NOT NULL DEFAULT 'Pending'");
  safeAddColumn('workers', 'photo_file_id TEXT');
  safeAddColumn('staff_registrations', "father_name TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "designation TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "skill_category TEXT DEFAULT 'Unskilled'");
  safeAddColumn('staff_registrations', "date_of_birth TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "pan_number TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', 'pan_file_id TEXT');
  safeAddColumn('staff_registrations', "bank_account_number TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "bank_ifsc TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "bank_name TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', 'bank_proof_file_id TEXT');
  safeAddColumn('staff_registrations', "uan_number TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', "esic_ip_number TEXT DEFAULT ''");
  safeAddColumn('staff_registrations', 'pmjjby_enrolled INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('staff_registrations', 'pmjjby_file_id TEXT');
  safeAddColumn('staff_registrations', 'pmsby_enrolled INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('staff_registrations', 'pmsby_file_id TEXT');
  safeAddColumn('staff_registrations', "correction_notes TEXT DEFAULT ''");
  safeAddColumn('attendance', "work_order_number TEXT DEFAULT ''");
  safeAddColumn('attendance', 'working_hours REAL NOT NULL DEFAULT 8');
  safeAddColumn('attendance', 'overtime_hours REAL NOT NULL DEFAULT 0');
  safeAddColumn('attendance', "punch_reference TEXT DEFAULT ''");
  safeAddColumn('attendance', 'is_approved INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('attendance', "approval_status TEXT NOT NULL DEFAULT ''");
  safeAddColumn('attendance', 'submitted_by INTEGER');
  safeAddColumn('attendance', 'submitted_at TEXT');
  safeAddColumn('attendance', 'approved_by INTEGER');
  safeAddColumn('attendance', 'approved_at TEXT');
  safeAddColumn('attendance', 'rejected_by INTEGER');
  safeAddColumn('attendance', 'rejected_at TEXT');
  safeAddColumn('attendance', "rejection_reason TEXT DEFAULT ''");
  safeAddColumn('attendance', 'updated_by INTEGER');
  safeAddColumn('attendance', 'updated_at TEXT');
  safeAddColumn('attendance', "first_in TEXT DEFAULT ''");
  safeAddColumn('attendance', "last_out TEXT DEFAULT ''");
  safeAddColumn('attendance', 'total_punches INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('attendance', 'late_minutes INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('attendance', "attendance_source TEXT NOT NULL DEFAULT 'Manual'");
  safeAddColumn('attendance', "shift_name TEXT DEFAULT ''");
  // Preserve historical records truthfully: pre-existing rows with is_approved=1 map to 'Approved', is_approved=0 map to 'Draft'
  db.prepare(
    `UPDATE attendance
     SET approval_status = CASE WHEN is_approved = 1 THEN 'Approved' ELSE 'Draft' END
     WHERE approval_status = '' OR approval_status IS NULL`
  ).run();
  db.exec(`CREATE INDEX IF NOT EXISTS idx_attendance_approval ON attendance(location_id, approval_status, attendance_date);`);
  safeAddColumn('statutory_configs', 'overtime_multiplier REAL NOT NULL DEFAULT 2.0');
  safeAddColumn('payroll_runs', 'total_overtime_wages REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_runs', 'total_allowances REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_runs', 'total_loan_recovery REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_items', 'overtime_hours REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_items', 'overtime_wages REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_items', 'allowances REAL NOT NULL DEFAULT 0');
  safeAddColumn('payroll_items', 'loan_recovery REAL NOT NULL DEFAULT 0');
  // Safe backward-compatible migration for worker_deductions.payroll_item_id (links approved deductions to payroll items)
  safeAddColumn('worker_deductions', 'payroll_item_id INTEGER');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_worker_deductions_payroll_item ON worker_deductions(payroll_item_id);`);
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_items_run_worker ON payroll_items(payroll_run_id, worker_id);`);
  } catch {
    // Non-fatal if legacy data contains historical duplicates; application-level transaction guards prevent new duplicates
  }
  safeAddColumn('expenses', "voucher_number TEXT DEFAULT ''");
  safeAddColumn('expenses', "vendor_name TEXT DEFAULT ''");
  safeAddColumn('expenses', "spent_by TEXT DEFAULT ''");
  safeAddColumn('expenses', "fingerprint TEXT DEFAULT ''");
  safeAddColumn('expenses', "reversal_reason TEXT DEFAULT ''");
  safeAddColumn('expenses', 'reversed_by INTEGER');
  safeAddColumn('expenses', 'reversed_at TEXT');
  safeAddColumn('expenses', 'updated_at TEXT');
  safeAddColumn('bank_uploads', "bank_account TEXT DEFAULT ''");
  safeAddColumn('bank_uploads', 'location_id INTEGER');
  safeAddColumn('bank_uploads', 'is_deleted INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('bank_transactions', "bank_account TEXT DEFAULT ''");
  safeAddColumn('bank_transactions', "tx_reference TEXT DEFAULT ''");
  safeAddColumn('bank_transactions', 'balance REAL');
  safeAddColumn('bank_transactions', 'receipt_id INTEGER');
  safeAddColumn('bank_transactions', "matched_entity_type TEXT DEFAULT ''");
  safeAddColumn('bank_transactions', 'matched_entity_id INTEGER');
  safeAddColumn('bank_transactions', 'reconciled_at TEXT');
  safeAddColumn('bank_transactions', 'reconciled_by INTEGER');
  safeAddColumn('bank_transactions', "classification_tag TEXT DEFAULT ''");
  safeAddColumn('ra_bills', 'approved_by INTEGER');
  safeAddColumn('ra_bills', "bill_period TEXT DEFAULT ''");
  safeAddColumn('ra_bills', "payment_due_date TEXT DEFAULT ''");
  safeAddColumn('ra_bills', "actual_payment_date TEXT DEFAULT ''");
  safeAddColumn('ra_bills', "measurement_status TEXT NOT NULL DEFAULT 'Not Started'");
  safeAddColumn('ra_bills', "measurement_ref TEXT DEFAULT ''");
  safeAddColumn('ra_bills', 'retention_amount REAL NOT NULL DEFAULT 0');
  safeAddColumn('ra_bills', 'tds_deducted REAL NOT NULL DEFAULT 0');
  safeAddColumn('ra_bills', 'gst_amount REAL NOT NULL DEFAULT 0');
  safeAddColumn('ra_bills', "reversal_reason TEXT DEFAULT ''");
  safeAddColumn('ra_bills', 'reversed_by INTEGER');
  safeAddColumn('ra_bills', 'reversed_at TEXT');
  safeAddColumn('hr_documents', 'batch_id INTEGER');
  safeAddColumn('hr_documents', 'is_deleted INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('hr_documents', "manual_location TEXT NOT NULL DEFAULT ''");
  safeAddColumn('hr_documents', "manual_work_order TEXT NOT NULL DEFAULT ''");
  safeAddColumn('hr_bulk_batches', "manual_location TEXT NOT NULL DEFAULT ''");
  safeAddColumn('hr_bulk_batches', "manual_work_order TEXT NOT NULL DEFAULT ''");
  safeAddColumn('files', 'contract_id INTEGER');
  safeAddColumn('files', "location_label TEXT NOT NULL DEFAULT ''");
  safeAddColumn('files', "work_order_number TEXT NOT NULL DEFAULT ''");
  safeAddColumn('worker_documents', "verification_status TEXT NOT NULL DEFAULT 'Pending'");
  safeAddColumn('worker_documents', 'is_deleted INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('measurement_files', 'is_deleted INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('iocl_form_submissions', 'validation_passed INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('iocl_form_submissions', "validation_summary TEXT DEFAULT ''");
  safeAddColumn('iocl_form_submissions', 'worker_count INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('iocl_form_submissions', 'total_wages REAL NOT NULL DEFAULT 0');
  safeAddColumn('iocl_form_submissions', "pf_challan_ref TEXT DEFAULT ''");
  safeAddColumn('iocl_form_submissions', "esi_challan_ref TEXT DEFAULT ''");
  safeAddColumn('iocl_form_submissions', 'confirmed_by INTEGER');
  safeAddColumn('iocl_form_submissions', 'confirmed_at TEXT');

  // Ensure default company-wide statutory configuration row exists
  const defaultStatutory = db.prepare(`SELECT id FROM statutory_configs WHERE location_id IS NULL`).get();
  if (!defaultStatutory) {
    db.prepare(
      `INSERT INTO statutory_configs (
        location_id, pf_enabled, pf_employee_rate, pf_employer_rate, pf_wage_ceiling,
        esi_enabled, esi_employee_rate, esi_employer_rate, esi_wage_ceiling,
        overtime_multiplier, company_name, company_address
      ) VALUES (NULL, 1, 12.0, 12.0, 15000, 1, 0.75, 3.25, 21000, 2.0, 'M/s Gulshan Kumar', '')`
    ).run();
  }

  // Additive tables for Ration Files and Email Management System (preserves all existing records)
  db.exec(`
    CREATE TABLE IF NOT EXISTS ration_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      file_month INTEGER NOT NULL,
      file_year INTEGER NOT NULL,
      file_category TEXT NOT NULL DEFAULT 'Ration Bill / Voucher',
      file_id TEXT NOT NULL,
      remarks TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Uploaded' CHECK (status IN ('Uploaded', 'Verified')),
      uploaded_by INTEGER NOT NULL,
      verified_by INTEGER,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE RESTRICT,
      FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS email_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      smtp_host TEXT NOT NULL DEFAULT '',
      smtp_port INTEGER NOT NULL DEFAULT 587,
      smtp_secure INTEGER NOT NULL DEFAULT 0,
      smtp_user TEXT NOT NULL DEFAULT '',
      smtp_pass_enc TEXT NOT NULL DEFAULT '',
      from_name TEXT NOT NULL DEFAULT 'M/s Gulshan Kumar',
      from_email TEXT NOT NULL DEFAULT '',
      reply_to TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS email_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      sender_name TEXT NOT NULL DEFAULT '',
      sender_role TEXT NOT NULL DEFAULT '',
      location_id INTEGER,
      location_name TEXT DEFAULT '',
      recipient_scope TEXT NOT NULL DEFAULT 'Selected Users',
      recipient_emails TEXT NOT NULL,
      recipient_names TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      attachment_name TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Logged (SMTP Not Configured)',
      provider_message_id TEXT DEFAULT '',
      error_message TEXT DEFAULT '',
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE RESTRICT,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS email_signatures (
      user_id INTEGER PRIMARY KEY,
      signature_text TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS email_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL,
      organization TEXT NOT NULL DEFAULT '',
      group_label TEXT NOT NULL DEFAULT 'General',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL,
      is_shared INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_ration_files_loc ON ration_files(location_id, file_year, file_month);
    CREATE INDEX IF NOT EXISTS idx_email_logs_sender ON email_logs(sender_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_email_logs_location ON email_logs(location_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_email_contacts_email ON email_contacts(email);
  `);

  // Additive email columns for Inbox, Outbox, Sent Box, Drafts, CC, Multi-Attachments, and Signature support
  safeAddColumn('email_logs', "cc_emails TEXT NOT NULL DEFAULT ''");
  safeAddColumn('email_logs', "cc_names TEXT NOT NULL DEFAULT ''");
  safeAddColumn('email_logs', "folder TEXT NOT NULL DEFAULT 'sent'");
  safeAddColumn('email_logs', "signature_text TEXT NOT NULL DEFAULT ''");
  safeAddColumn('email_logs', "sender_email TEXT NOT NULL DEFAULT ''");
  safeAddColumn('email_logs', "read_by_json TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('email_logs', "recipient_user_ids_json TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('email_logs', "cc_user_ids_json TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('email_logs', "attachments_json TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('email_logs', "inbox_deleted_by_json TEXT NOT NULL DEFAULT '[]'");

  const defaultEmailCfg = db.prepare(`SELECT id FROM email_settings WHERE id = 1`).get();
  if (!defaultEmailCfg) {
    db.prepare(`INSERT INTO email_settings (id, smtp_port, from_name, is_enabled) VALUES (1, 587, 'M/s Gulshan Kumar', 0)`).run();
  }

  // Non-destructive soft-delete & update-audit columns across ALL core business tables
  const protectedTables = [
    'locations',
    'contracts',
    'painting_works',
    'scaffolding_records',
    'workers',
    'materials',
    'expenses',
    'ra_bills',
    'labour_payments',
    'customer_receipts',
    'iocl_form_submissions',
    'email_logs',
    'worker_deductions',
    'payroll_runs',
    'staff_registrations',
    'bank_transactions',
  ];
  for (const tbl of protectedTables) {
    safeAddColumn(tbl, 'is_deleted INTEGER NOT NULL DEFAULT 0');
    safeAddColumn(tbl, 'deleted_by INTEGER');
    safeAddColumn(tbl, 'deleted_at TEXT');
    safeAddColumn(tbl, "delete_reason TEXT DEFAULT ''");
    safeAddColumn(tbl, 'updated_by INTEGER');
    safeAddColumn(tbl, 'updated_at TEXT');
  }

  // Additive tables for Worker Bank Account Details (AES-256-GCM encrypted sensitive fields + full audit history)
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_bank_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL UNIQUE,
      location_id INTEGER NOT NULL,
      bank_name TEXT NOT NULL DEFAULT '',
      account_holder_name TEXT NOT NULL DEFAULT '',
      account_number_enc TEXT NOT NULL DEFAULT '',
      account_number_masked TEXT NOT NULL DEFAULT '',
      account_last4 TEXT NOT NULL DEFAULT '',
      account_number_hash TEXT NOT NULL DEFAULT '',
      ifsc_code TEXT NOT NULL DEFAULT '',
      branch_name TEXT NOT NULL DEFAULT '',
      upi_id_enc TEXT NOT NULL DEFAULT '',
      upi_id_masked TEXT NOT NULL DEFAULT '',
      proof_file_id TEXT,
      verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (verification_status IN ('Pending', 'Verified', 'Rejected')),
      verification_remarks TEXT NOT NULL DEFAULT '',
      verified_by INTEGER,
      verified_at TEXT,
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (proof_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_worker_bank_loc_status ON worker_bank_accounts(location_id, verification_status);
    CREATE INDEX IF NOT EXISTS idx_worker_bank_worker ON worker_bank_accounts(worker_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_bank_unique_acct_hash
      ON worker_bank_accounts(account_number_hash)
      WHERE is_deleted = 0 AND account_number_hash != '';

    CREATE TABLE IF NOT EXISTS worker_bank_account_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bank_account_id INTEGER NOT NULL,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'VERIFIED', 'REJECTED', 'STATUS_RESET', 'PROOF_UPLOADED', 'EXPORTED', 'ACTIVATED', 'DEACTIVATED', 'REMOVED', 'REVEALED', 'VIEWED', 'COPIED', 'WORKER_REQUESTED')),
      previous_snapshot_json TEXT NOT NULL DEFAULT '{}',
      new_snapshot_json TEXT NOT NULL DEFAULT '{}',
      changed_fields TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      actor_id INTEGER,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (bank_account_id) REFERENCES worker_bank_accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_worker_bank_audit_worker ON worker_bank_account_audit(worker_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_worker_bank_audit_account ON worker_bank_account_audit(bank_account_id, created_at);
  `);

  // Safe additive columns for Bank Account Details Management (Part 2)
  safeAddColumn('worker_bank_accounts', "record_code TEXT DEFAULT ''");
  safeAddColumn('worker_bank_accounts', "designation TEXT DEFAULT 'Worker'");
  safeAddColumn('worker_bank_accounts', "account_status TEXT NOT NULL DEFAULT 'Active'");
  db.prepare(
    `UPDATE worker_bank_accounts
     SET record_code = 'BNK-' || printf('%04d', id)
     WHERE record_code = '' OR record_code IS NULL`
  ).run();

  migrateTableCheckConstraint(
    'worker_bank_account_audit',
    'COPIED',
    `CREATE TABLE worker_bank_account_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bank_account_id INTEGER NOT NULL,
      worker_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'VERIFIED', 'REJECTED', 'STATUS_RESET', 'PROOF_UPLOADED', 'EXPORTED', 'ACTIVATED', 'DEACTIVATED', 'REMOVED', 'REVEALED', 'VIEWED', 'COPIED', 'WORKER_REQUESTED')),
      previous_snapshot_json TEXT NOT NULL DEFAULT '{}',
      new_snapshot_json TEXT NOT NULL DEFAULT '{}',
      changed_fields TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      actor_id INTEGER,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (bank_account_id) REFERENCES worker_bank_accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
    )`
  );

  // Additive Smart Bank Account Import History table (stores masked audit summaries only, never plaintext account numbers)
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_bank_import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_filename TEXT NOT NULL DEFAULT '',
      source_format TEXT NOT NULL DEFAULT '',
      detection_method TEXT NOT NULL DEFAULT '',
      total_detected INTEGER NOT NULL DEFAULT 0,
      matched_count INTEGER NOT NULL DEFAULT 0,
      unmatched_count INTEGER NOT NULL DEFAULT 0,
      selected_count INTEGER NOT NULL DEFAULT 0,
      saved_new_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      actor_id INTEGER,
      actor_name TEXT NOT NULL DEFAULT '',
      actor_role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_worker_bank_import_batches_created
      ON worker_bank_import_batches(created_at DESC);
  `);

  // Additive tables for PART 1: Admin Document & Folder Manager
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER,
      description TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (parent_id) REFERENCES admin_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_folders_parent ON admin_folders(parent_id, is_deleted);

    CREATE TABLE IF NOT EXISTS admin_folder_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_id INTEGER NOT NULL,
      file_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      file_ext TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      uploaded_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (folder_id) REFERENCES admin_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_folder_files_folder ON admin_folder_files(folder_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_admin_folder_files_created ON admin_folder_files(created_at DESC);
  `);

  // Additive table for PART 3: Supervisor Profiles & Granular Permissions
  db.exec(`
    CREATE TABLE IF NOT EXISTS supervisor_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supervisor_code TEXT NOT NULL DEFAULT '',
      full_name TEXT NOT NULL,
      mobile TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      designation TEXT NOT NULL DEFAULT 'Supervisor',
      location_id INTEGER,
      assigned_location_ids_json TEXT NOT NULL DEFAULT '[]',
      joining_date TEXT NOT NULL DEFAULT '',
      employment_status TEXT NOT NULL DEFAULT 'Active' CHECK (employment_status IN ('Active', 'Inactive', 'On Leave', 'Terminated')),
      user_id INTEGER UNIQUE,
      worker_id INTEGER,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      remarks TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_supervisor_profiles_loc ON supervisor_profiles(location_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_supervisor_profiles_user ON supervisor_profiles(user_id);
  `);

  // Additive tables for PART 4: Material Stock Overview & Stock Ledger
  db.exec(`
    CREATE TABLE IF NOT EXISTS material_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      material_code TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      location_id INTEGER NOT NULL,
      opening_stock REAL NOT NULL DEFAULT 0,
      min_stock_level REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Nos',
      remarks TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_material_items_loc_code
      ON material_items(location_id, material_code)
      WHERE is_deleted = 0;
    CREATE INDEX IF NOT EXISTS idx_material_items_loc ON material_items(location_id, is_deleted);

    CREATE TABLE IF NOT EXISTS material_stock_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      material_item_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      transaction_type TEXT NOT NULL CHECK (transaction_type IN ('Received', 'Issued', 'Returned', 'Adjustment', 'Transfer Out', 'Transfer In')),
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'Nos',
      unit_rate REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      supplier_name TEXT NOT NULL DEFAULT '',
      invoice_number TEXT NOT NULL DEFAULT '',
      transaction_date TEXT NOT NULL,
      worker_id INTEGER,
      target_location_id INTEGER,
      linked_transfer_id TEXT NOT NULL DEFAULT '',
      proof_file_id TEXT,
      remarks TEXT NOT NULL DEFAULT '',
      approval_status TEXT NOT NULL DEFAULT 'Approved' CHECK (approval_status IN ('Pending', 'Approved', 'Rejected')),
      approved_by INTEGER,
      approved_at TEXT,
      fingerprint TEXT NOT NULL UNIQUE,
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (material_item_id) REFERENCES material_items(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
      FOREIGN KEY (target_location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (proof_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_material_tx_item ON material_stock_transactions(material_item_id, transaction_date);
    CREATE INDEX IF NOT EXISTS idx_material_tx_loc_date ON material_stock_transactions(location_id, transaction_date, is_deleted);

    CREATE TABLE IF NOT EXISTS material_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      display_order INTEGER NOT NULL DEFAULT 100,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  // Seed the 5 standard Material Management categories safely (never overwrites existing categories)
  const seedCatStmt = db.prepare(
    `INSERT OR IGNORE INTO material_categories (name, description, is_default, display_order, is_active)
     VALUES (?, ?, 1, ?, 1)`
  );
  seedCatStmt.run(
    'PAINTING MATERIAL',
    'Paint, primer, epoxy coating, mastic, MIO, thinner, catalyst, hardener, aluminium paint, and other coating materials.',
    1
  );
  seedCatStmt.run(
    'SCAFFOLDING MATERIAL',
    'Scaffolding pipes, couplers, clamps, fittings, base plates, adjustable jacks, platforms, ladders, and accessories.',
    2
  );
  seedCatStmt.run(
    'SAFETY ITEMS',
    'Safety helmets, safety shoes, gloves, goggles, face shields, safety harnesses, lifelines, reflective jackets, masks, earplugs, and other PPE.',
    3
  );
  seedCatStmt.run(
    'SURFACE PREPARATION ITEMS',
    'Abrasives, blasting grit, garnet, shot, sandblasting nozzles, blasting hoses, air hoses, wire brushes, grinding discs, scrapers, chipping tools, and surface preparation accessories.',
    4
  );
  seedCatStmt.run(
    'OTHER MATERIALS',
    'Other site materials and custom categories added by authorized users.',
    5
  );

  // Additive columns on material_items & material_stock_transactions (backward-compatible, preserves all existing rows)
  safeAddColumn('material_items', "description TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_items', 'default_rate REAL NOT NULL DEFAULT 0');
  safeAddColumn('material_items', 'is_returnable INTEGER NOT NULL DEFAULT 0');

  safeAddColumn('material_stock_transactions', "return_type TEXT NOT NULL DEFAULT 'NON-RETURNABLE'");
  safeAddColumn('material_stock_transactions', "movement_direction TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "vehicle_number TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "expected_return_date TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "batch_ref TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "item_description TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "category_snapshot TEXT NOT NULL DEFAULT ''");
  safeAddColumn('material_stock_transactions', "issued_to_name TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE INDEX IF NOT EXISTS idx_material_tx_return_type ON material_stock_transactions(return_type, transaction_type, is_deleted)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_material_tx_batch_ref ON material_stock_transactions(batch_ref) WHERE batch_ref != ''`);

  // Non-destructive additive tables for A4 Material Application Generator & Uploaded Letterheads
  db.exec(`
    CREATE TABLE IF NOT EXISTS material_letterheads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      file_id TEXT NOT NULL,
      file_type TEXT NOT NULL DEFAULT 'png',
      original_name TEXT NOT NULL DEFAULT '',
      top_margin_mm REAL NOT NULL DEFAULT 48,
      bottom_margin_mm REAL NOT NULL DEFAULT 26,
      left_margin_mm REAL NOT NULL DEFAULT 15,
      right_margin_mm REAL NOT NULL DEFAULT 15,
      apply_on_all_pages INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE RESTRICT,
      FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS material_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'Draft',
      letterhead_id INTEGER,
      location_id INTEGER,
      contract_id INTEGER,
      application_date TEXT NOT NULL,
      recipient_name TEXT NOT NULL DEFAULT '',
      recipient_address TEXT NOT NULL DEFAULT '',
      reference_number TEXT NOT NULL DEFAULT '',
      work_order_number TEXT NOT NULL DEFAULT '',
      work_order_date TEXT NOT NULL DEFAULT '',
      name_of_work TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      application_body TEXT NOT NULL DEFAULT '',
      material_category TEXT NOT NULL DEFAULT 'PAINTING MATERIAL',
      pass_type TEXT NOT NULL DEFAULT 'NON-RETURNABLE',
      movement_type TEXT NOT NULL DEFAULT 'MATERIAL IN',
      vehicle_number TEXT NOT NULL DEFAULT '',
      driver_name TEXT NOT NULL DEFAULT '',
      driver_mobile TEXT NOT NULL DEFAULT '',
      driver_gate_pass_no TEXT NOT NULL DEFAULT '',
      destination_location TEXT NOT NULL DEFAULT '',
      expected_return_date TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      signatory_name TEXT NOT NULL DEFAULT '',
      signatory_designation TEXT NOT NULL DEFAULT '',
      top_margin_mm REAL NOT NULL DEFAULT 48,
      bottom_margin_mm REAL NOT NULL DEFAULT 26,
      left_margin_mm REAL NOT NULL DEFAULT 15,
      right_margin_mm REAL NOT NULL DEFAULT 15,
      apply_letterhead_all_pages INTEGER NOT NULL DEFAULT 1,
      pdf_file_id TEXT,
      pdf_generated_at TEXT,
      linked_batch_ref TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      updated_by INTEGER,
      finalized_by INTEGER,
      finalized_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (letterhead_id) REFERENCES material_letterheads(id) ON DELETE SET NULL,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (pdf_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (finalized_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS material_application_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      sl_no INTEGER NOT NULL,
      material_item_id INTEGER,
      category TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      quantity_raw TEXT NOT NULL DEFAULT '',
      quantity_num REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'NOS.',
      quantity_in_words TEXT NOT NULL DEFAULT '',
      returned_qty REAL NOT NULL DEFAULT 0,
      expected_return_date TEXT NOT NULL DEFAULT '',
      actual_return_date TEXT NOT NULL DEFAULT '',
      return_status TEXT NOT NULL DEFAULT 'N/A',
      return_verified_by INTEGER,
      return_verified_at TEXT,
      return_remarks TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (application_id) REFERENCES material_applications(id) ON DELETE CASCADE,
      FOREIGN KEY (material_item_id) REFERENCES material_items(id) ON DELETE SET NULL,
      FOREIGN KEY (return_verified_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS material_application_return_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      application_item_id INTEGER NOT NULL,
      returned_qty REAL NOT NULL,
      actual_return_date TEXT NOT NULL,
      remarks TEXT NOT NULL DEFAULT '',
      verified_by INTEGER,
      verified_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (application_id) REFERENCES material_applications(id) ON DELETE CASCADE,
      FOREIGN KEY (application_item_id) REFERENCES material_application_items(id) ON DELETE CASCADE,
      FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mat_app_date_status ON material_applications(application_date, status, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_mat_app_pass_type ON material_applications(pass_type, movement_type, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_mat_app_items_app ON material_application_items(application_id, sl_no);
  `);

  // Additive columns for Worker Bank Account Payment Access & RBAC (non-destructive)
  safeAddColumn('users', 'can_view_full_bank_details INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('workers', "aadhaar_hash TEXT DEFAULT ''");
  db.exec(`CREATE INDEX IF NOT EXISTS idx_workers_aadhaar_hash ON workers(aadhaar_hash) WHERE is_deleted = 0 AND aadhaar_hash != ''`);
  safeAddColumn('labour_payments', 'bank_account_id INTEGER');
  safeAddColumn('labour_payments', "bank_name_snapshot TEXT DEFAULT ''");
  safeAddColumn('labour_payments', "ifsc_snapshot TEXT DEFAULT ''");
  safeAddColumn('labour_payments', "account_last4_snapshot TEXT DEFAULT ''");
  safeAddColumn('payroll_items', 'bank_account_id INTEGER');
  safeAddColumn('payroll_items', "bank_name_snapshot TEXT DEFAULT ''");
  safeAddColumn('payroll_items', "ifsc_snapshot TEXT DEFAULT ''");
  safeAddColumn('payroll_items', "account_last4_snapshot TEXT DEFAULT ''");

  // Optimistic version tracking for auto-save & concurrent edit conflict detection
  const versionedTables = [
    'users',
    'locations',
    'contracts',
    'workers',
    'worker_bank_accounts',
    'attendance',
    'labour_payments',
    'expenses',
    'ra_bills',
    'admin_folders',
    'admin_folder_files',
    'supervisor_profiles',
    'material_items',
  ];
  for (const tbl of versionedTables) {
    safeAddColumn(tbl, 'row_version INTEGER NOT NULL DEFAULT 1');
  }

  // Local operational telemetry & idempotency tables (intentionally outside BACKUP_DATA_TABLES to preserve Firestore rules parity)
  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_type TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
      filename TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_health_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
      category TEXT NOT NULL DEFAULT 'system',
      message TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      resolved_at TEXT,
      resolved_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idempotency_key TEXT PRIMARY KEY,
      user_id INTEGER,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);

    CREATE TABLE IF NOT EXISTS expense_saved_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      option_type TEXT NOT NULL CHECK (option_type IN ('category', 'spent_by', 'vendor_name')),
      label TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (option_type, label COLLATE NOCASE)
    );
    CREATE INDEX IF NOT EXISTS idx_expense_saved_options_type ON expense_saved_options(option_type, last_used_at DESC);

    CREATE TABLE IF NOT EXISTS backup_manifest (
      backup_id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      backup_type TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      size_bytes INTEGER NOT NULL DEFAULT 0,
      schema_version INTEGER,
      sha256 TEXT NOT NULL DEFAULT '',
      md5 TEXT NOT NULL DEFAULT '',
      local_status TEXT NOT NULL DEFAULT 'verified',
      integrity_check TEXT NOT NULL DEFAULT 'ok',
      tables_verified INTEGER,
      total_rows INTEGER,
      required_tables_ok INTEGER NOT NULL DEFAULT 1,
      error_message TEXT NOT NULL DEFAULT '',
      remote_status TEXT NOT NULL DEFAULT 'not_uploaded',
      remote_provider TEXT NOT NULL DEFAULT '',
      remote_file_id TEXT NOT NULL DEFAULT '',
      remote_folder_id TEXT NOT NULL DEFAULT '',
      remote_md5 TEXT NOT NULL DEFAULT '',
      remote_uploaded_at TEXT NOT NULL DEFAULT '',
      remote_error TEXT NOT NULL DEFAULT '',
      last_restore_tested_at TEXT NOT NULL DEFAULT '',
      last_restore_test_status TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_backup_manifest_filename ON backup_manifest(filename);
    CREATE INDEX IF NOT EXISTS idx_backup_manifest_created ON backup_manifest(created_at DESC);

    CREATE TABLE IF NOT EXISTS backup_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 1,
      interval_minutes INTEGER NOT NULL DEFAULT 60,
      daily_enabled INTEGER NOT NULL DEFAULT 1,
      retention_hourly INTEGER NOT NULL DEFAULT 24,
      retention_daily INTEGER NOT NULL DEFAULT 30,
      retention_weekly INTEGER NOT NULL DEFAULT 12,
      retention_monthly INTEGER NOT NULL DEFAULT 12,
      recovery_window_hours INTEGER NOT NULL DEFAULT 24,
      auto_upload_drive INTEGER NOT NULL DEFAULT 1,
      auto_restore_test_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Staff & Worker Leave Applications & Approvals (syncs cleanly with attendance on approval)
    CREATE TABLE IF NOT EXISTS worker_leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      user_id INTEGER,
      location_id INTEGER NOT NULL,
      leave_type TEXT NOT NULL DEFAULT 'Casual Leave'
        CHECK (leave_type IN ('Casual Leave', 'Sick Leave', 'Medical Leave', 'Emergency Leave', 'Festival / Home Leave', 'Unpaid Leave')),
      from_date TEXT NOT NULL,
      to_date TEXT NOT NULL,
      total_days REAL NOT NULL DEFAULT 1,
      is_half_day INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
      reviewed_by INTEGER,
      review_remarks TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT,
      synced_to_attendance INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT DEFAULT '',
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_leave_req_worker_dates ON worker_leave_requests(worker_id, from_date, to_date);
    CREATE INDEX IF NOT EXISTS idx_leave_req_loc_status ON worker_leave_requests(location_id, status, is_deleted);
  `);

  // Additive worker exit / leaving tracking columns (strictly non-destructive)
  safeAddColumn('workers', "leaving_date TEXT DEFAULT ''");
  safeAddColumn('workers', "exit_reason TEXT DEFAULT ''");

  // Additive Google Drive sync metadata on uploaded files
  safeAddColumn('files', "drive_file_id TEXT DEFAULT ''");
  safeAddColumn('files', "drive_md5 TEXT DEFAULT ''");
  safeAddColumn('files', "drive_synced_at TEXT DEFAULT ''");
  safeAddColumn('files', "drive_sync_status TEXT DEFAULT ''");

  // Additive persistent user workspace state so every login remembers last worked screen
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_work_state (
      user_id INTEGER PRIMARY KEY,
      last_module TEXT NOT NULL DEFAULT 'dashboard',
      last_visited_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS server_sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision TEXT NOT NULL DEFAULT '',
      last_synced_at TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  migrateTableCheckConstraint(
    'expense_saved_options',
    'credit_category',
    `CREATE TABLE expense_saved_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      option_type TEXT NOT NULL CHECK (option_type IN ('category', 'spent_by', 'vendor_name', 'credit_category', 'received_from', 'account_name')),
      label TEXT NOT NULL,
      usage_count INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (option_type, label COLLATE NOCASE)
    )`
  );
  db.exec(`CREATE INDEX IF NOT EXISTS idx_expense_saved_options_type ON expense_saved_options(option_type, last_used_at DESC);`);

  // Additive RBAC granular permissions columns on users (preserve all existing users & login IDs)
  safeAddColumn('users', "permissions_json TEXT DEFAULT ''");
  safeAddColumn('users', 'use_custom_permissions INTEGER NOT NULL DEFAULT 0');

  // Additive Daily Expenses columns for transaction reference & rejection reason
  safeAddColumn('expenses', "reference_number TEXT DEFAULT ''");
  safeAddColumn('expenses', "rejection_reason TEXT DEFAULT ''");

  // Additive Unlimited Location-Wise Assignments, Work Order-Wise Assignments, Daily Credits, and Finance Opening Balances
  db.exec(`
    CREATE TABLE IF NOT EXISTS location_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      designation TEXT NOT NULL DEFAULT 'Staff' CHECK (designation IN ('Staff', 'HR', 'Supervisor')),
      responsibilities TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL DEFAULT (date('now')),
      end_date TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      permissions_json TEXT NOT NULL DEFAULT '',
      assigned_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(location_id, user_id),
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_loc_assign_user ON location_assignments(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_loc_assign_loc ON location_assignments(location_id, is_active);

    CREATE TABLE IF NOT EXISTS work_order_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      designation TEXT NOT NULL DEFAULT 'Staff' CHECK (designation IN ('Staff', 'HR', 'Supervisor')),
      responsibilities TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL DEFAULT (date('now')),
      end_date TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      permissions_json TEXT NOT NULL DEFAULT '',
      assigned_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(contract_id, user_id),
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wo_assign_user ON work_order_assignments(user_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_wo_assign_contract ON work_order_assignments(contract_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_wo_assign_loc ON work_order_assignments(location_id, is_active);

    CREATE TABLE IF NOT EXISTS daily_credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      credit_date TEXT NOT NULL,
      location_id INTEGER,
      contract_id INTEGER,
      received_from TEXT NOT NULL,
      category TEXT NOT NULL CHECK (length(trim(category)) > 0),
      description TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL CHECK (amount > 0),
      payment_mode TEXT NOT NULL DEFAULT 'Bank Transfer',
      account_name TEXT NOT NULL DEFAULT 'Main Bank Account',
      reference_number TEXT NOT NULL DEFAULT '',
      receipt_file_id TEXT,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Reversed')),
      approval_remarks TEXT NOT NULL DEFAULT '',
      reversal_reason TEXT NOT NULL DEFAULT '',
      fingerprint TEXT NOT NULL DEFAULT '',
      entered_by INTEGER,
      verified_by INTEGER,
      verified_at TEXT,
      reversed_by INTEGER,
      reversed_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      row_version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (receipt_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (entered_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (reversed_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_daily_credits_date ON daily_credits(credit_date, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_daily_credits_loc ON daily_credits(location_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_daily_credits_contract ON daily_credits(contract_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_daily_credits_status ON daily_credits(status, is_deleted);

    CREATE TABLE IF NOT EXISTS finance_accounts_opening (
      account_name TEXT PRIMARY KEY,
      account_type TEXT NOT NULL CHECK (account_type IN ('Cash', 'Bank')),
      opening_balance REAL NOT NULL DEFAULT 0,
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  // Backfill existing location_managers links into location_assignments (non-destructive INSERT OR IGNORE)
  try {
    db.exec(`
      INSERT OR IGNORE INTO location_assignments (location_id, user_id, designation, responsibilities, start_date, is_active)
      SELECT lm.location_id,
             lm.manager_id,
             CASE
               WHEN LOWER(COALESCE(u.sub_role, '')) LIKE '%supervisor%' THEN 'Supervisor'
               WHEN LOWER(COALESCE(u.sub_role, '')) LIKE '%hr%' THEN 'HR'
               ELSE 'Staff'
             END,
             COALESCE(u.sub_role, 'Site Operations'),
             COALESCE(substr(u.created_at, 1, 10), date('now')),
             1
      FROM location_managers lm
      JOIN users u ON u.id = lm.manager_id
      WHERE u.role != 'admin'
    `);
  } catch {
    // Non-fatal backfill
  }

  // Persistent server-side encryption key store (used when env encryption keys are unset so encrypted secrets survive container restarts)
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_crypto_keys (
      key_name TEXT PRIMARY KEY,
      key_hex TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // eTimeOffice / ZK902 Biometric Attendance Integration tables (additive, preserves all existing data)
  db.exec(`
    CREATE TABLE IF NOT EXISTS biometric_device_configs (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      device_model TEXT NOT NULL DEFAULT 'ZK902',
      device_number TEXT NOT NULL DEFAULT '1',
      device_location TEXT NOT NULL DEFAULT 'Default',
      device_serial TEXT NOT NULL DEFAULT 'A250903816',
      local_ip TEXT NOT NULL DEFAULT '192.168.001.224',
      local_port INTEGER NOT NULL DEFAULT 5005,
      provider TEXT NOT NULL DEFAULT 'etimeoffice_cloud',
      api_base_url TEXT NOT NULL DEFAULT 'https://api.etimeoffice.com/api',
      api_endpoint TEXT NOT NULL DEFAULT 'DownloadPunchData' CHECK (api_endpoint IN ('DownloadPunchData', 'DownloadInOutPunchData')),
      corporate_id TEXT NOT NULL DEFAULT '',
      api_username TEXT NOT NULL DEFAULT '',
      api_password_enc TEXT NOT NULL DEFAULT '',
      auth_append_true INTEGER NOT NULL DEFAULT 1,
      auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
      sync_interval_minutes INTEGER NOT NULL DEFAULT 60,
      connection_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (connection_status IN ('not_configured', 'connected', 'error')),
      last_tested_at TEXT NOT NULL DEFAULT '',
      last_sync_at TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      shift_start TEXT NOT NULL DEFAULT '09:00',
      shift_end TEXT NOT NULL DEFAULT '18:00',
      is_overnight_shift INTEGER NOT NULL DEFAULT 0,
      grace_minutes INTEGER NOT NULL DEFAULT 15,
      half_day_hours REAL NOT NULL DEFAULT 4.0,
      full_day_hours REAL NOT NULL DEFAULT 7.5,
      overtime_after_hours REAL NOT NULL DEFAULT 8.0,
      missing_punch_rule TEXT NOT NULL DEFAULT 'half_day' CHECK (missing_punch_rule IN ('half_day', 'present_review', 'absent_review')),
      post_approval_status TEXT NOT NULL DEFAULT 'Draft' CHECK (post_approval_status IN ('Draft', 'Submitted')),
      punch_cooldown_minutes INTEGER NOT NULL DEFAULT 30,
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT OR IGNORE INTO biometric_device_configs (
      id, device_model, device_number, device_location, device_serial, local_ip, local_port,
      provider, api_base_url, api_endpoint, connection_status
    ) VALUES (
      1, 'ZK902', '1', 'Default', 'A250903816', '192.168.001.224', 5005,
      'etimeoffice_cloud', 'https://api.etimeoffice.com/api', 'DownloadPunchData', 'not_configured'
    );

    CREATE TABLE IF NOT EXISTS biometric_employee_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_emp_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      device_emp_name TEXT NOT NULL DEFAULT '',
      worker_id INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bio_map_worker ON biometric_employee_mappings(worker_id);

    CREATE TABLE IF NOT EXISTS biometric_raw_punches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT NOT NULL UNIQUE,
      source_tx_id TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'cloud_api' CHECK (source_type IN ('cloud_api', 'excel_csv')),
      device_serial TEXT NOT NULL DEFAULT '',
      device_emp_code TEXT NOT NULL,
      device_emp_name TEXT NOT NULL DEFAULT '',
      worker_id INTEGER,
      punch_timestamp TEXT NOT NULL,
      punch_date TEXT NOT NULL,
      punch_time TEXT NOT NULL,
      punch_direction TEXT NOT NULL DEFAULT '',
      raw_in_time TEXT NOT NULL DEFAULT '',
      raw_out_time TEXT NOT NULL DEFAULT '',
      raw_payload_json TEXT NOT NULL DEFAULT '',
      sync_log_id INTEGER,
      imported_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
      FOREIGN KEY (imported_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bio_raw_date_emp ON biometric_raw_punches(punch_date, device_emp_code);
    CREATE INDEX IF NOT EXISTS idx_bio_raw_worker_date ON biometric_raw_punches(worker_id, punch_date);
    CREATE INDEX IF NOT EXISTS idx_bio_raw_ts ON biometric_raw_punches(punch_timestamp);

    CREATE TABLE IF NOT EXISTS biometric_manual_punches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_emp_code TEXT NOT NULL DEFAULT '',
      worker_id INTEGER,
      worker_name TEXT NOT NULL DEFAULT '',
      punch_timestamp TEXT NOT NULL,
      punch_date TEXT NOT NULL,
      punch_time TEXT NOT NULL,
      punch_direction TEXT NOT NULL DEFAULT 'OUT' CHECK (punch_direction IN ('IN', 'OUT')),
      location_id INTEGER,
      contract_id INTEGER,
      reason TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_by INTEGER,
      deleted_at TEXT,
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bio_manual_date_emp ON biometric_manual_punches(punch_date, device_emp_code);
    CREATE INDEX IF NOT EXISTS idx_bio_manual_worker_date ON biometric_manual_punches(worker_id, punch_date);
    CREATE INDEX IF NOT EXISTS idx_bio_manual_active ON biometric_manual_punches(is_active, punch_date);

    CREATE TABLE IF NOT EXISTS biometric_sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sync_type TEXT NOT NULL CHECK (sync_type IN ('test_connection', 'manual_sync', 'auto_sync', 'excel_csv_import', 'recalculate_post')),
      status TEXT NOT NULL CHECK (status IN ('success', 'partial', 'failed', 'not_configured')),
      from_date TEXT NOT NULL DEFAULT '',
      to_date TEXT NOT NULL DEFAULT '',
      fetched_count INTEGER NOT NULL DEFAULT 0,
      inserted_punches INTEGER NOT NULL DEFAULT 0,
      duplicate_punches INTEGER NOT NULL DEFAULT 0,
      calculated_days INTEGER NOT NULL DEFAULT 0,
      posted_attendance INTEGER NOT NULL DEFAULT 0,
      skipped_approved INTEGER NOT NULL DEFAULT 0,
      unmapped_emp_codes_json TEXT NOT NULL DEFAULT '[]',
      error_message TEXT NOT NULL DEFAULT '',
      http_status INTEGER,
      triggered_by INTEGER,
      triggered_by_name TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (triggered_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bio_sync_logs_started ON biometric_sync_logs(started_at DESC);

    -- eTimeOffice-style Attendance Masters: Shift Master, Policy Master, Employee Configuration & Selfie Punch
    CREATE TABLE IF NOT EXISTS attendance_shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shift_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      shift_name TEXT NOT NULL,
      start_time TEXT NOT NULL DEFAULT '09:00',
      end_time TEXT NOT NULL DEFAULT '18:00',
      break_minutes INTEGER NOT NULL DEFAULT 60,
      is_overnight INTEGER NOT NULL DEFAULT 0,
      grace_minutes INTEGER NOT NULL DEFAULT 15,
      early_exit_grace_minutes INTEGER NOT NULL DEFAULT 15,
      half_day_hours REAL NOT NULL DEFAULT 4.0,
      full_day_hours REAL NOT NULL DEFAULT 7.5,
      overtime_after_hours REAL NOT NULL DEFAULT 8.0,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT OR IGNORE INTO attendance_shifts (
      shift_code, shift_name, start_time, end_time, break_minutes, is_overnight,
      grace_minutes, early_exit_grace_minutes, half_day_hours, full_day_hours, overtime_after_hours, is_default, is_active
    ) VALUES
      ('GEN', 'General Shift (09:00 - 18:00)', '09:00', '18:00', 60, 0, 15, 15, 4.0, 7.5, 8.0, 1, 1),
      ('MORN', 'Morning Shift (06:00 - 14:00)', '06:00', '14:00', 30, 0, 15, 15, 4.0, 7.5, 8.0, 0, 1),
      ('EVE', 'Evening Shift (14:00 - 22:00)', '14:00', '22:00', 30, 0, 15, 15, 4.0, 7.5, 8.0, 0, 1),
      ('NIGHT', 'Night / Overnight Shift (22:00 - 06:00)', '22:00', '06:00', 30, 1, 15, 15, 4.0, 7.5, 8.0, 0, 1);

    CREATE TABLE IF NOT EXISTS attendance_policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      policy_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      policy_name TEXT NOT NULL,
      late_grace_minutes INTEGER NOT NULL DEFAULT 15,
      early_out_grace_minutes INTEGER NOT NULL DEFAULT 15,
      max_lates_for_half_day INTEGER NOT NULL DEFAULT 3,
      missing_punch_rule TEXT NOT NULL DEFAULT 'half_day' CHECK (missing_punch_rule IN ('half_day', 'present_review', 'absent_review')),
      weekly_off_day TEXT NOT NULL DEFAULT 'Sunday',
      overtime_enabled INTEGER NOT NULL DEFAULT 1,
      min_overtime_minutes INTEGER NOT NULL DEFAULT 30,
      auto_post_status TEXT NOT NULL DEFAULT 'Draft' CHECK (auto_post_status IN ('Draft', 'Submitted')),
      require_selfie_gps INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT OR IGNORE INTO attendance_policies (
      policy_code, policy_name, late_grace_minutes, early_out_grace_minutes, max_lates_for_half_day,
      missing_punch_rule, weekly_off_day, overtime_enabled, min_overtime_minutes, auto_post_status, require_selfie_gps, is_default, is_active
    ) VALUES
      ('STD', 'Standard Site Policy', 15, 15, 3, 'half_day', 'Sunday', 1, 30, 'Draft', 0, 1, 1),
      ('STRICT', 'Strict Shift Policy', 10, 10, 3, 'absent_review', 'Sunday', 1, 30, 'Submitted', 1, 0, 1);

    CREATE TABLE IF NOT EXISTS employee_attendance_configs (
      worker_id INTEGER PRIMARY KEY,
      shift_id INTEGER,
      policy_id INTEGER,
      weekly_off_day TEXT NOT NULL DEFAULT '',
      selfie_punch_enabled INTEGER NOT NULL DEFAULT 1,
      biometric_enabled INTEGER NOT NULL DEFAULT 1,
      overtime_allowed INTEGER NOT NULL DEFAULT 1,
      auto_attendance_enabled INTEGER NOT NULL DEFAULT 1,
      geofence_note TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (shift_id) REFERENCES attendance_shifts(id) ON DELETE SET NULL,
      FOREIGN KEY (policy_id) REFERENCES attendance_policies(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS selfie_punches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      user_id INTEGER,
      punch_type TEXT NOT NULL DEFAULT 'IN' CHECK (punch_type IN ('IN', 'OUT')),
      punch_timestamp TEXT NOT NULL,
      punch_date TEXT NOT NULL,
      punch_time TEXT NOT NULL,
      selfie_file_id TEXT,
      latitude REAL,
      longitude REAL,
      accuracy_meters REAL,
      location_address TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      device_info TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (selfie_file_id) REFERENCES files(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_selfie_punches_worker_date ON selfie_punches(worker_id, punch_date);
    CREATE INDEX IF NOT EXISTS idx_selfie_punches_date ON selfie_punches(punch_date DESC);

    -- Manual Date-Wise & Monthly Work Order Assignment for Team Office Biometric Attendance (additive, preserves raw punches)
    CREATE TABLE IF NOT EXISTS biometric_attendance_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_emp_code TEXT NOT NULL COLLATE NOCASE,
      worker_id INTEGER,
      attendance_date TEXT NOT NULL,
      attendance_month TEXT NOT NULL,
      location_id INTEGER NOT NULL,
      contract_id INTEGER,
      work_order_number TEXT NOT NULL DEFAULT '',
      assignment_mode TEXT NOT NULL DEFAULT 'individual' CHECK (assignment_mode IN ('individual', 'bulk', 'monthly')),
      remarks TEXT NOT NULL DEFAULT '',
      assigned_by INTEGER,
      assigned_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(device_emp_code, attendance_date),
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE RESTRICT,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bio_assign_date ON biometric_attendance_assignments(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_bio_assign_month ON biometric_attendance_assignments(attendance_month);
    CREATE INDEX IF NOT EXISTS idx_bio_assign_contract ON biometric_attendance_assignments(contract_id);
    CREATE INDEX IF NOT EXISTS idx_bio_assign_location ON biometric_attendance_assignments(location_id);
    CREATE INDEX IF NOT EXISTS idx_bio_assign_worker ON biometric_attendance_assignments(worker_id);

    CREATE TABLE IF NOT EXISTS biometric_assignment_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_emp_code TEXT NOT NULL,
      worker_id INTEGER,
      worker_name TEXT NOT NULL DEFAULT '',
      attendance_date TEXT NOT NULL,
      action TEXT NOT NULL DEFAULT 'ASSIGN' CHECK (action IN ('ASSIGN', 'REASSIGN', 'UNASSIGN')),
      assignment_mode TEXT NOT NULL DEFAULT 'individual',
      old_location_id INTEGER,
      old_location_name TEXT NOT NULL DEFAULT '',
      old_contract_id INTEGER,
      old_work_order_number TEXT NOT NULL DEFAULT '',
      new_location_id INTEGER,
      new_location_name TEXT NOT NULL DEFAULT '',
      new_contract_id INTEGER,
      new_work_order_number TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      changed_by INTEGER,
      changed_by_name TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bio_assign_audit_date ON biometric_assignment_audit(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_bio_assign_audit_changed ON biometric_assignment_audit(changed_at DESC);

    -- Audit trail for Admin worker name edits & Team Office machine-to-worker mapping changes
    CREATE TABLE IF NOT EXISTS worker_identity_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL CHECK (event_type IN ('RENAME_WORKER', 'MAP_MACHINE_WORKER', 'REMAP_MACHINE_WORKER', 'UNMAP_MACHINE_WORKER')),
      worker_id INTEGER,
      staff_code TEXT NOT NULL DEFAULT '',
      device_emp_code TEXT NOT NULL DEFAULT '',
      original_machine_name TEXT NOT NULL DEFAULT '',
      old_worker_name TEXT NOT NULL DEFAULT '',
      new_worker_name TEXT NOT NULL DEFAULT '',
      old_worker_id INTEGER,
      new_worker_id INTEGER,
      remarks TEXT NOT NULL DEFAULT '',
      changed_by INTEGER,
      changed_by_name TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_worker_identity_audit_worker ON worker_identity_audit(worker_id);
    CREATE INDEX IF NOT EXISTS idx_worker_identity_audit_emp ON worker_identity_audit(device_emp_code);
    CREATE INDEX IF NOT EXISTS idx_worker_identity_audit_changed ON worker_identity_audit(changed_at DESC);

    -- IOCL Gate Pass / Character & Antecedent Verification Forms (versioned per worker)
    CREATE TABLE IF NOT EXISTS gate_pass_forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL,
      application_code TEXT NOT NULL DEFAULT '',
      version_number INTEGER NOT NULL DEFAULT 1,
      parent_form_id INTEGER,
      location_id INTEGER,
      location_name TEXT NOT NULL DEFAULT '',
      contract_id INTEGER,
      work_order_number TEXT NOT NULL DEFAULT '',
      refinery_unit TEXT NOT NULL DEFAULT 'IOCL Guwahati Refinery',
      category_type TEXT NOT NULL DEFAULT 'General' CHECK (category_type IN ('General', 'TT Crew', 'Security Guard')),
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Ready for Review', 'Submitted', 'Approved', 'Rejected')),
      status_remarks TEXT NOT NULL DEFAULT '',
      form_data_json TEXT NOT NULL DEFAULT '{}',
      sensitive_pii_enc TEXT NOT NULL DEFAULT '',
      photo_file_id TEXT,
      pdf_file_id TEXT,
      worker_document_id INTEGER,
      pdf_generated_at TEXT,
      missing_fields_json TEXT NOT NULL DEFAULT '[]',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      reviewed_by INTEGER,
      reviewed_by_name TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT,
      approved_by INTEGER,
      approved_by_name TEXT NOT NULL DEFAULT '',
      approved_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER,
      deleted_at TEXT,
      delete_reason TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
      FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL,
      FOREIGN KEY (photo_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (pdf_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (worker_document_id) REFERENCES worker_documents(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gate_pass_forms_worker ON gate_pass_forms(worker_id, is_deleted, version_number DESC);
    CREATE INDEX IF NOT EXISTS idx_gate_pass_forms_status ON gate_pass_forms(status, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_gate_pass_forms_contract ON gate_pass_forms(contract_id);

    CREATE TABLE IF NOT EXISTS gate_pass_form_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      form_id INTEGER NOT NULL,
      worker_id INTEGER NOT NULL,
      version_number INTEGER NOT NULL DEFAULT 1,
      action TEXT NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'PHOTO_UPLOADED', 'PDF_GENERATED', 'STATUS_CHANGED', 'NEW_VERSION', 'REMOVED', 'CONTRACTOR_DEFAULTS_UPDATED')),
      old_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      changed_by INTEGER,
      changed_by_name TEXT NOT NULL DEFAULT '',
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_gate_pass_audit_worker ON gate_pass_form_audit(worker_id, changed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gate_pass_audit_form ON gate_pass_form_audit(form_id, changed_at DESC);

    CREATE TABLE IF NOT EXISTS contractor_gate_pass_defaults (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      contractor_name TEXT NOT NULL DEFAULT 'M/s Gulshan Kumar',
      contractor_father_name TEXT NOT NULL DEFAULT '',
      contractor_mobile TEXT NOT NULL DEFAULT '',
      contractor_address TEXT NOT NULL DEFAULT '',
      contractor_pf_code TEXT NOT NULL DEFAULT '',
      contractor_esi_code TEXT NOT NULL DEFAULT '',
      contractor_sensitive_enc TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- =========================================================================
    -- ACCOMMODATION, WORKER ROOMS, RENT REGISTER, KITCHEN INVENTORY & LPG MODULE
    -- Additive, backward-compatible tables preserving all existing data
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS accommodation_rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_code TEXT NOT NULL,
      room_name TEXT NOT NULL DEFAULT '',
      location_id INTEGER NOT NULL REFERENCES locations(id),
      contract_id INTEGER REFERENCES contracts(id),
      address TEXT NOT NULL DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity >= 1),
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Maintenance', 'Inactive')),
      monthly_rent REAL NOT NULL DEFAULT 0 CHECK (monthly_rent >= 0),
      rent_due_day INTEGER NOT NULL DEFAULT 5 CHECK (rent_due_day >= 1 AND rent_due_day <= 31),
      landlord_name TEXT NOT NULL DEFAULT '',
      landlord_contact TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_room_code_active ON accommodation_rooms(LOWER(TRIM(room_code))) WHERE is_deleted = 0;
    CREATE INDEX IF NOT EXISTS idx_acc_rooms_loc ON accommodation_rooms(location_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_acc_rooms_contract ON accommodation_rooms(contract_id, is_deleted);

    CREATE TABLE IF NOT EXISTS accommodation_room_workers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      worker_id INTEGER NOT NULL REFERENCES workers(id),
      bed_label TEXT NOT NULL DEFAULT '',
      assigned_date TEXT NOT NULL DEFAULT (date('now')),
      vacated_date TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      remarks TEXT NOT NULL DEFAULT '',
      assigned_by INTEGER,
      assigned_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_worker_single_active ON accommodation_room_workers(worker_id) WHERE is_active = 1;
    CREATE INDEX IF NOT EXISTS idx_acc_room_workers_room ON accommodation_room_workers(room_id, is_active);

    CREATE TABLE IF NOT EXISTS accommodation_worker_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_id INTEGER NOT NULL REFERENCES workers(id),
      from_room_id INTEGER REFERENCES accommodation_rooms(id),
      to_room_id INTEGER REFERENCES accommodation_rooms(id),
      transfer_type TEXT NOT NULL DEFAULT 'Transfer' CHECK (transfer_type IN ('Assigned', 'Transfer', 'Vacated')),
      transfer_date TEXT NOT NULL DEFAULT (date('now')),
      reason TEXT NOT NULL DEFAULT '',
      transferred_by INTEGER,
      transferred_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_transfers_worker ON accommodation_worker_transfers(worker_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS accommodation_room_access (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      can_manage INTEGER NOT NULL DEFAULT 1,
      assigned_by INTEGER,
      assigned_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(room_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_acc_room_access_user ON accommodation_room_access(user_id);

    CREATE TABLE IF NOT EXISTS accommodation_rent_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      contract_id INTEGER REFERENCES contracts(id),
      rent_month INTEGER NOT NULL CHECK (rent_month >= 1 AND rent_month <= 12),
      rent_year INTEGER NOT NULL CHECK (rent_year >= 2000 AND rent_year <= 2100),
      monthly_rent REAL NOT NULL CHECK (monthly_rent >= 0),
      due_date TEXT NOT NULL,
      payment_date TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Paid', 'Pending', 'Partially Paid', 'Overdue')),
      amount_paid REAL NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
      balance_due REAL NOT NULL DEFAULT 0 CHECK (balance_due >= 0),
      payment_method TEXT NOT NULL DEFAULT '',
      landlord_name TEXT NOT NULL DEFAULT '',
      landlord_contact TEXT NOT NULL DEFAULT '',
      receipt_file_id TEXT,
      remarks TEXT NOT NULL DEFAULT '',
      is_duplicate_authorized INTEGER NOT NULL DEFAULT 0,
      duplicate_auth_reason TEXT NOT NULL DEFAULT '',
      duplicate_authorized_by INTEGER,
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_rent_room_ym ON accommodation_rent_records(room_id, rent_year, rent_month, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_acc_rent_loc_ym ON accommodation_rent_records(location_id, rent_year, rent_month, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_acc_rent_due ON accommodation_rent_records(due_date, status, is_deleted);

    CREATE TABLE IF NOT EXISTS accommodation_rent_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rent_record_id INTEGER NOT NULL REFERENCES accommodation_rent_records(id),
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      reference_no TEXT NOT NULL DEFAULT '',
      receipt_file_id TEXT,
      remarks TEXT NOT NULL DEFAULT '',
      recorded_by INTEGER,
      recorded_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_rent_pay_record ON accommodation_rent_payments(rent_record_id, payment_date DESC);

    CREATE TABLE IF NOT EXISTS kitchen_inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      room_id INTEGER REFERENCES accommodation_rooms(id),
      contract_id INTEGER REFERENCES contracts(id),
      item_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Other Kitchen Essentials',
      unit TEXT NOT NULL DEFAULT 'kg',
      opening_stock REAL NOT NULL DEFAULT 0 CHECK (opening_stock >= 0),
      purchased_qty REAL NOT NULL DEFAULT 0 CHECK (purchased_qty >= 0),
      consumed_qty REAL NOT NULL DEFAULT 0 CHECK (consumed_qty >= 0),
      current_stock REAL NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
      min_stock_level REAL NOT NULL DEFAULT 5 CHECK (min_stock_level >= 0),
      last_unit_price REAL NOT NULL DEFAULT 0 CHECK (last_unit_price >= 0),
      default_supplier TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_kitchen_items_loc ON kitchen_inventory_items(location_id, is_deleted);

    CREATE TABLE IF NOT EXISTS kitchen_stock_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES kitchen_inventory_items(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      room_id INTEGER REFERENCES accommodation_rooms(id),
      tx_type TEXT NOT NULL CHECK (tx_type IN ('Purchase', 'Consumption', 'Adjustment')),
      tx_date TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
      total_cost REAL NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
      supplier TEXT NOT NULL DEFAULT '',
      bill_file_id TEXT,
      stock_before REAL NOT NULL DEFAULT 0,
      stock_after REAL NOT NULL DEFAULT 0,
      remarks TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_kitchen_tx_item ON kitchen_stock_transactions(item_id, tx_date DESC);
    CREATE INDEX IF NOT EXISTS idx_kitchen_tx_loc_date ON kitchen_stock_transactions(location_id, tx_date DESC);

    CREATE TABLE IF NOT EXISTS lpg_cylinders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      room_id INTEGER REFERENCES accommodation_rooms(id),
      contract_id INTEGER REFERENCES contracts(id),
      cylinder_type TEXT NOT NULL DEFAULT '14.2 kg Domestic',
      cylinder_number TEXT NOT NULL DEFAULT '',
      full_count INTEGER NOT NULL DEFAULT 0 CHECK (full_count >= 0),
      in_use_count INTEGER NOT NULL DEFAULT 0 CHECK (in_use_count >= 0),
      empty_count INTEGER NOT NULL DEFAULT 0 CHECK (empty_count >= 0),
      refill_pending_count INTEGER NOT NULL DEFAULT 0 CHECK (refill_pending_count >= 0),
      min_full_alert INTEGER NOT NULL DEFAULT 2 CHECK (min_full_alert >= 0),
      last_refill_date TEXT NOT NULL DEFAULT '',
      last_cost REAL NOT NULL DEFAULT 0 CHECK (last_cost >= 0),
      supplier TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lpg_cyl_loc ON lpg_cylinders(location_id, is_deleted);

    CREATE TABLE IF NOT EXISTS lpg_cylinder_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cylinder_id INTEGER NOT NULL REFERENCES lpg_cylinders(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      action_type TEXT NOT NULL CHECK (action_type IN ('New Full Purchase', 'Refill Received', 'Issue to Kitchen (In-Use)', 'Mark Empty (Consumed)', 'Send Empty for Refill', 'Return/Adjustment')),
      action_date TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      cylinder_number TEXT NOT NULL DEFAULT '',
      unit_cost REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      total_cost REAL NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
      supplier TEXT NOT NULL DEFAULT '',
      receipt_file_id TEXT,
      full_after INTEGER NOT NULL DEFAULT 0,
      in_use_after INTEGER NOT NULL DEFAULT 0,
      empty_after INTEGER NOT NULL DEFAULT 0,
      refill_pending_after INTEGER NOT NULL DEFAULT 0,
      remarks TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lpg_logs_cyl ON lpg_cylinder_logs(cylinder_id, action_date DESC);
    CREATE INDEX IF NOT EXISTS idx_lpg_logs_loc_date ON lpg_cylinder_logs(location_id, action_date DESC);

    CREATE TABLE IF NOT EXISTS admin_login_otp_challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      challenge_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mobile TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'admin_login_2fa',
      otp_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed INTEGER NOT NULL DEFAULT 0,
      last_sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_admin_otp_user_purpose ON admin_login_otp_challenges(user_id, purpose, consumed);
    CREATE INDEX IF NOT EXISTS idx_admin_otp_expires ON admin_login_otp_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS admin_mfa_configs (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      totp_secret_enc TEXT NOT NULL DEFAULT '',
      pending_secret_enc TEXT NOT NULL DEFAULT '',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      recovery_codes_json TEXT NOT NULL DEFAULT '[]',
      enrolled_at TEXT,
      last_verified_at TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_mfa_challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      challenge_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_admin_mfa_challenges_expires ON admin_mfa_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS auth_login_attempts (
      bucket_key TEXT PRIMARY KEY,
      failed_count INTEGER NOT NULL DEFAULT 0,
      last_failed_at TEXT NOT NULL DEFAULT (datetime('now')),
      locked_until TEXT
    );

    -- =========================================================================
    -- ROOM-WISE LABOUR & PERSON MANAGEMENT (Manual / Non-Registered Persons)
    -- Allows Owner, Owner Staff, Kitchen Staff, Helper, Labour & Other without Worker ID
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS accommodation_persons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_record_id TEXT UNIQUE,
      name TEXT NOT NULL,
      mobile TEXT NOT NULL DEFAULT '',
      worker_id_ref TEXT NOT NULL DEFAULT '',
      linked_worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
      person_type TEXT NOT NULL DEFAULT 'Labour' CHECK (person_type IN ('Labour', 'Owner', 'Owner Staff', 'Kitchen Staff', 'Helper', 'Other')),
      role_title TEXT NOT NULL DEFAULT '',
      daily_wage REAL CHECK (daily_wage IS NULL OR daily_wage >= 0),
      joining_date TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      row_version INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_persons_active ON accommodation_persons(is_deleted, person_type, name);

    CREATE TABLE IF NOT EXISTS accommodation_room_persons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_record_id TEXT UNIQUE,
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      person_id INTEGER NOT NULL REFERENCES accommodation_persons(id),
      bed_label TEXT NOT NULL DEFAULT '',
      assigned_date TEXT NOT NULL DEFAULT (date('now')),
      vacated_date TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      remarks TEXT NOT NULL DEFAULT '',
      assigned_by INTEGER,
      assigned_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_person_single_active ON accommodation_room_persons(person_id) WHERE is_active = 1;
    CREATE INDEX IF NOT EXISTS idx_acc_room_persons_room ON accommodation_room_persons(room_id, is_active);

    CREATE TABLE IF NOT EXISTS accommodation_person_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      person_id INTEGER NOT NULL REFERENCES accommodation_persons(id),
      from_room_id INTEGER REFERENCES accommodation_rooms(id),
      to_room_id INTEGER REFERENCES accommodation_rooms(id),
      transfer_type TEXT NOT NULL DEFAULT 'Assigned' CHECK (transfer_type IN ('Assigned', 'Transfer', 'Removed')),
      transfer_date TEXT NOT NULL DEFAULT (date('now')),
      reason TEXT NOT NULL DEFAULT '',
      transferred_by INTEGER,
      transferred_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_acc_person_transfers_person ON accommodation_person_transfers(person_id, created_at DESC);

    -- =========================================================================
    -- ROOM-WISE LPG CYLINDER & KITCHEN INVENTORY (Per-Room Stock & Issue/Return)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS room_inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_record_id TEXT UNIQUE,
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      contract_id INTEGER REFERENCES contracts(id),
      item_name TEXT NOT NULL,
      item_type TEXT NOT NULL DEFAULT 'LPG Cylinder' CHECK (item_type IN ('LPG Cylinder', 'Gas Stove', 'Utensils', 'Plates', 'Buckets', 'Bedding', 'Custom Item')),
      total_stock REAL NOT NULL DEFAULT 0 CHECK (total_stock >= 0),
      issued_qty REAL NOT NULL DEFAULT 0 CHECK (issued_qty >= 0),
      returned_qty REAL NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
      available_stock REAL NOT NULL DEFAULT 0 CHECK (available_stock >= 0),
      unit TEXT NOT NULL DEFAULT 'Nos',
      issue_date TEXT NOT NULL DEFAULT '',
      return_date TEXT NOT NULL DEFAULT '',
      condition TEXT NOT NULL DEFAULT 'Good',
      remarks TEXT NOT NULL DEFAULT '',
      row_version INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_room_inv_room ON room_inventory_items(room_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_room_inv_loc ON room_inventory_items(location_id, is_deleted);

    CREATE TABLE IF NOT EXISTS room_inventory_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_record_id TEXT UNIQUE,
      inventory_item_id INTEGER NOT NULL REFERENCES room_inventory_items(id),
      room_id INTEGER NOT NULL REFERENCES accommodation_rooms(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      action_type TEXT NOT NULL CHECK (action_type IN ('Initial Entry', 'Issue', 'Return', 'Restock', 'Edit Adjustment')),
      quantity REAL NOT NULL DEFAULT 0,
      action_date TEXT NOT NULL DEFAULT (date('now')),
      condition TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      total_after REAL NOT NULL DEFAULT 0,
      issued_after REAL NOT NULL DEFAULT 0,
      returned_after REAL NOT NULL DEFAULT 0,
      available_after REAL NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_room_inv_hist_item ON room_inventory_history(inventory_item_id, action_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_room_inv_hist_room ON room_inventory_history(room_id, action_date DESC, id DESC);

    -- =========================================================================
    -- ADMIN-CONFIGURABLE EXTERNAL APK DOWNLOAD URL (Optional alongside uploaded APK)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS android_app_download_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      external_apk_url TEXT NOT NULL DEFAULT '',
      version_name TEXT NOT NULL DEFAULT '',
      package_name TEXT NOT NULL DEFAULT '',
      release_notes TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Backward-compatible columns on users for Admin Mobile OTP Secure Authentication
  const userCols = new Set(
    (db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>).map((c) => c.name)
  );
  if (!userCols.has('admin_otp_enabled')) {
    db.exec(`ALTER TABLE users ADD COLUMN admin_otp_enabled INTEGER NOT NULL DEFAULT 1`);
  }
  if (!userCols.has('mobile_verified')) {
    db.exec(`ALTER TABLE users ADD COLUMN mobile_verified INTEGER NOT NULL DEFAULT 0`);
  }

  // =========================================================================
  // VERSIONED IDEMPOTENT MIGRATIONS LEDGER & DRIVE FILE MAPPING (SCHEMA v15)
  // =========================================================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS drive_file_mappings (
      file_id TEXT PRIMARY KEY,
      drive_file_id TEXT NOT NULL,
      drive_folder_path TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      md5 TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 1,
      synced_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_drive_file_mappings_drive_id ON drive_file_mappings(drive_file_id);
  `);

  // Additive tamper-evident audit columns on activity_logs (preserves 100% of existing rows)
  safeAddColumn('activity_logs', `severity TEXT NOT NULL DEFAULT 'info'`);
  safeAddColumn('activity_logs', `prev_hash TEXT NOT NULL DEFAULT ''`);
  safeAddColumn('activity_logs', `entry_hash TEXT NOT NULL DEFAULT ''`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_activity_logs_severity ON activity_logs(severity, created_at DESC)`);

  // Additive encryption & app-fingerprint metadata columns on backup_manifest
  safeAddColumn('backup_manifest', `is_encrypted INTEGER NOT NULL DEFAULT 0`);
  safeAddColumn('backup_manifest', `encryption_algo TEXT NOT NULL DEFAULT ''`);
  safeAddColumn('backup_manifest', `app_fingerprint TEXT NOT NULL DEFAULT ''`);
  safeAddColumn('backup_manifest', `files_included INTEGER NOT NULL DEFAULT 0`);

  // =========================================================================
  // ONLINE EXCEL & WORD DOCUMENT WORKSPACE (SCHEMA v16 — ADDITIVE ONLY)
  // =========================================================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES office_folders(id),
      location_id INTEGER REFERENCES locations(id),
      contract_id INTEGER REFERENCES contracts(id),
      allowed_roles TEXT NOT NULL DEFAULT 'admin,hr,accounts,manager',
      description TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      updated_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER REFERENCES users(id),
      deleted_at TEXT,
      delete_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_office_folders_parent ON office_folders(parent_id, is_deleted);

    CREATE TABLE IF NOT EXISTS office_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_id INTEGER NOT NULL REFERENCES office_folders(id),
      file_id TEXT NOT NULL REFERENCES files(id),
      display_name TEXT NOT NULL,
      doc_type TEXT NOT NULL CHECK(doc_type IN ('excel','word')),
      file_ext TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      description TEXT NOT NULL DEFAULT '',
      location_id INTEGER REFERENCES locations(id),
      contract_id INTEGER REFERENCES contracts(id),
      current_version INTEGER NOT NULL DEFAULT 1,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      last_edited_by INTEGER REFERENCES users(id),
      last_edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_expense_import_at TEXT,
      last_expense_import_version INTEGER,
      last_expense_import_count INTEGER NOT NULL DEFAULT 0,
      compatibility_warnings_json TEXT NOT NULL DEFAULT '[]',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_by INTEGER REFERENCES users(id),
      deleted_at TEXT,
      delete_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_office_documents_folder ON office_documents(folder_id, is_deleted);
    CREATE INDEX IF NOT EXISTS idx_office_documents_file ON office_documents(file_id);
    CREATE INDEX IF NOT EXISTS idx_office_documents_type ON office_documents(doc_type, is_deleted);

    CREATE TABLE IF NOT EXISTS office_document_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES office_documents(id),
      version_number INTEGER NOT NULL,
      file_id TEXT NOT NULL REFERENCES files(id),
      file_ext TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      change_note TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(document_id, version_number)
    );
    CREATE INDEX IF NOT EXISTS idx_office_doc_versions_doc ON office_document_versions(document_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS entity_duplicate_marks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      table_name TEXT NOT NULL DEFAULT '',
      record_id INTEGER,
      matched_record_id INTEGER,
      field_label TEXT NOT NULL DEFAULT 'Name',
      normalized_value TEXT NOT NULL,
      display_value TEXT NOT NULL,
      mark_status TEXT NOT NULL DEFAULT 'Pending' CHECK (mark_status IN ('Pending', 'Merged', 'Ignored', 'Allowed', 'Skipped')),
      notes TEXT NOT NULL DEFAULT '',
      marked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      marked_by_name TEXT NOT NULL DEFAULT '',
      marked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_entity_dup_marks_lookup ON entity_duplicate_marks(entity_type, normalized_value, marked_at DESC);
    CREATE INDEX IF NOT EXISTS idx_entity_dup_marks_status ON entity_duplicate_marks(mark_status, marked_at DESC);
  `);

  runSchemaMigrations();

  db.pragma(`user_version = ${SCHEMA_VERSION}`);

  // Flush WAL into main siteledger.db immediately after startup migrations
  checkpointDatabaseSync();
}

export interface SchemaMigrationRecord {
  version: string;
  name: string;
  checksum: string;
  applied_at: string;
}

const VERSIONED_MIGRATIONS: Array<{ version: string; name: string; run: () => void }> = [
  {
    version: '001_initial_baseline_schema',
    name: 'Core GK CMS transactional tables, work orders, payroll, finance & documents',
    run: () => {
      // Baseline tables ensured above via CREATE TABLE IF NOT EXISTS
    },
  },
  {
    version: '002_admin_mfa_and_lockout_hardening',
    name: 'Admin TOTP MFA tables, persistent brute-force login throttle & recovery codes',
    run: () => {
      // Ensures security hardening tables exist without touching any existing user records
    },
  },
  {
    version: '003_encrypted_drive_backups_and_file_mapping',
    name: 'Google Drive file ID mapping table and AES-256-GCM encrypted backup metadata',
    run: () => {
      // Ensure backup encryption key is initialized outside backups directory
      getBackupEncryptionKeyInfo();
      db.prepare(`UPDATE backup_manifest SET app_fingerprint = ? WHERE COALESCE(app_fingerprint, '') = ''`).run(
        GK_CMS_APP_FINGERPRINT
      );
    },
  },
  {
    version: '004_audit_integrity_chain_and_security_events',
    name: 'Tamper-evident SHA-256 audit log chain and severity indexing',
    run: () => {
      // Existing activity_logs rows remain completely untouched; new entries are hash-chained
    },
  },
  {
    version: '005_online_office_document_workspace',
    name: 'Online Excel & Word Document Library, version history, and expense workbook integration',
    run: () => {
      const existingCount = db.prepare(`SELECT COUNT(*) as c FROM office_folders`).get() as { c: number };
      if ((existingCount?.c || 0) === 0) {
        const defaults = [
          { name: 'Site Expense Workbooks', allowed_roles: 'admin,hr,accounts,manager', description: 'Editable site expense Excel registers linked with Smart Site Expense Automation' },
          { name: 'HR & Payroll Sheets', allowed_roles: 'admin,hr', description: 'Muster rolls, Aadhaar/PAN/UAN registers, salary sheets, and HR letters' },
          { name: 'Contracts & Work Orders', allowed_roles: 'admin,hr,accounts,manager', description: 'IOCL work order letters, scope sheets, and official correspondence' },
          { name: 'Measurement & Billing Sheets', allowed_roles: 'admin,accounts,manager', description: 'Measurement books, RA bill working sheets, and reconciliation registers' },
          { name: 'Company Templates & Letters', allowed_roles: 'admin,hr,accounts,manager', description: 'Standardized Word templates, letters, and operational forms' },
          { name: 'Admin Confidential', allowed_roles: 'admin', description: 'Restricted Admin-only financial and compliance workbooks' },
        ];
        const stmt = db.prepare(
          `INSERT INTO office_folders (name, allowed_roles, description, is_default) VALUES (?, ?, ?, 1)`
        );
        for (const f of defaults) {
          stmt.run(f.name, f.allowed_roles, f.description);
        }
      }
    },
  },
  {
    version: '006_auth_dashboard_perf_and_biometric_devices',
    name: 'Auth/dashboard query indexes, duplicate Admin approval tracking, and multi-device direct punching machine tables',
    run: () => {
      // 1. Additive query performance indexes (zero impact on existing rows)
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_email_nocase ON users(email COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS idx_users_staff_code ON users(staff_code);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS idx_activity_logs_user_id_desc ON activity_logs(user_id, id DESC);
        CREATE INDEX IF NOT EXISTS idx_attendance_date_status ON attendance(attendance_date, status);
        CREATE INDEX IF NOT EXISTS idx_expenses_deleted_status_contract ON expenses(is_deleted, status, contract_id);
        CREATE INDEX IF NOT EXISTS idx_labour_payments_worker_type ON labour_payments(worker_id, payment_type);
        CREATE INDEX IF NOT EXISTS idx_workers_deleted_active_loc ON workers(is_deleted, is_active, location_id);
      `);

      // 2. Additive column for explicit Admin duplicate decision tracking ('Approved' vs 'Ignored' vs 'Pending' vs 'Merged')
      safeAddColumn('worker_duplicate_reviews', `decision_action TEXT NOT NULL DEFAULT ''`);

      // 3. Multi-device Direct Physical Punching Machine registry, access control & separate immutable punch corrections
      db.exec(`
        CREATE TABLE IF NOT EXISTS biometric_devices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_code TEXT NOT NULL UNIQUE,
          device_name TEXT NOT NULL,
          device_serial TEXT NOT NULL UNIQUE,
          vendor TEXT NOT NULL DEFAULT 'ZKTeco',
          device_model TEXT NOT NULL DEFAULT 'ZK902',
          protocol TEXT NOT NULL DEFAULT 'zkteco_adms_push' CHECK (protocol IN (
            'zkteco_adms_push',
            'etimeoffice_cloud',
            'essl_http_api',
            'hikvision_isapi',
            'local_bridge_push',
            'generic_rest_pull'
          )),
          ip_address TEXT NOT NULL DEFAULT '',
          port INTEGER NOT NULL DEFAULT 4370,
          api_endpoint_url TEXT NOT NULL DEFAULT '',
          location_id INTEGER,
          contract_id INTEGER,
          auth_username TEXT NOT NULL DEFAULT '',
          auth_secret_enc TEXT NOT NULL DEFAULT '',
          push_token_enc TEXT NOT NULL DEFAULT '',
          push_token_hash TEXT NOT NULL DEFAULT '',
          sync_interval_minutes INTEGER NOT NULL DEFAULT 15,
          auto_sync_enabled INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          connection_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (connection_status IN ('not_configured', 'online', 'offline', 'error')),
          last_heartbeat_at TEXT NOT NULL DEFAULT '',
          last_tested_at TEXT NOT NULL DEFAULT '',
          last_sync_at TEXT NOT NULL DEFAULT '',
          last_error TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_by INTEGER,
          updated_by INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE SET NULL,
          FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_biometric_devices_serial ON biometric_devices(device_serial);
        CREATE INDEX IF NOT EXISTS idx_biometric_devices_location ON biometric_devices(location_id, is_active);

        CREATE TABLE IF NOT EXISTS biometric_device_access (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          can_view_logs INTEGER NOT NULL DEFAULT 1,
          can_trigger_sync INTEGER NOT NULL DEFAULT 0,
          can_manage_device INTEGER NOT NULL DEFAULT 0,
          granted_by INTEGER,
          granted_by_name TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(device_id, user_id),
          FOREIGN KEY (device_id) REFERENCES biometric_devices(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_biometric_device_access_user ON biometric_device_access(user_id);

        CREATE TABLE IF NOT EXISTS biometric_punch_corrections (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          raw_punch_id INTEGER,
          device_id INTEGER,
          device_serial TEXT NOT NULL DEFAULT '',
          device_emp_code TEXT NOT NULL DEFAULT '',
          worker_id INTEGER,
          worker_name TEXT NOT NULL DEFAULT '',
          attendance_date TEXT NOT NULL,
          correction_type TEXT NOT NULL CHECK (correction_type IN ('MISSING_IN', 'MISSING_OUT', 'TIME_ADJUSTMENT', 'DIRECTION_FIX', 'REMARK_ONLY')),
          original_timestamp TEXT NOT NULL DEFAULT '',
          original_direction TEXT NOT NULL DEFAULT '',
          corrected_timestamp TEXT NOT NULL DEFAULT '',
          corrected_direction TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL,
          corrected_by INTEGER NOT NULL,
          corrected_by_name TEXT NOT NULL DEFAULT '',
          corrected_by_role TEXT NOT NULL DEFAULT 'admin',
          corrected_at TEXT NOT NULL DEFAULT (datetime('now')),
          is_active INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY (raw_punch_id) REFERENCES biometric_raw_punches(id) ON DELETE SET NULL,
          FOREIGN KEY (device_id) REFERENCES biometric_devices(id) ON DELETE SET NULL,
          FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_biometric_corrections_date ON biometric_punch_corrections(attendance_date, worker_id);
        CREATE INDEX IF NOT EXISTS idx_biometric_corrections_raw ON biometric_punch_corrections(raw_punch_id);
      `);

      safeAddColumn('biometric_raw_punches', 'device_id INTEGER');
      safeAddColumn('biometric_raw_punches', `device_event_id TEXT NOT NULL DEFAULT ''`);
      safeAddColumn('biometric_raw_punches', `verify_mode TEXT NOT NULL DEFAULT ''`);
      safeAddColumn('biometric_sync_logs', 'device_id INTEGER');
      safeAddColumn('biometric_sync_logs', `device_serial TEXT NOT NULL DEFAULT ''`);
      safeAddColumn('biometric_device_configs', 'punch_cooldown_minutes INTEGER NOT NULL DEFAULT 30');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_bio_raw_device_date ON biometric_raw_punches(device_id, punch_date);
        CREATE INDEX IF NOT EXISTS idx_bio_sync_logs_device ON biometric_sync_logs(device_id, id DESC);
      `);

      // Seed existing primary device config into biometric_devices (INSERT OR IGNORE, never duplicates or overwrites)
      try {
        const legacy = db.prepare(`SELECT * FROM biometric_device_configs WHERE id = 1`).get() as
          | {
              device_model?: string;
              device_number?: string;
              device_location?: string;
              device_serial?: string;
              local_ip?: string;
              local_port?: number;
              api_base_url?: string;
              api_username?: string;
              api_password_enc?: string;
              sync_interval_minutes?: number;
              auto_sync_enabled?: number;
              connection_status?: string;
              last_tested_at?: string;
              last_sync_at?: string;
              last_error?: string;
            }
          | undefined;
        if (legacy && legacy.device_serial) {
          const mappedStatus =
            legacy.connection_status === 'connected'
              ? 'online'
              : legacy.connection_status === 'error'
              ? 'error'
              : 'not_configured';
          db.prepare(
            `INSERT OR IGNORE INTO biometric_devices (
              device_code, device_name, device_serial, vendor, device_model, protocol,
              ip_address, port, api_endpoint_url, auth_username, auth_secret_enc,
              sync_interval_minutes, auto_sync_enabled, is_active, connection_status,
              last_tested_at, last_sync_at, last_error, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
          ).run(
            `DEV-${String(legacy.device_number || '01').padStart(2, '0')}`,
            `${legacy.device_model || 'ZK902'} #${legacy.device_number || '1'} (${legacy.device_location || 'Primary'})`,
            String(legacy.device_serial).trim(),
            'ZKTeco / eTimeOffice',
            legacy.device_model || 'ZK902',
            'etimeoffice_cloud',
            legacy.local_ip || '',
            Number(legacy.local_port || 5005),
            legacy.api_base_url || 'https://api.etimeoffice.com/api',
            legacy.api_username || '',
            legacy.api_password_enc || '',
            Number(legacy.sync_interval_minutes || 60),
            Number(legacy.auto_sync_enabled || 0),
            mappedStatus,
            legacy.last_tested_at || '',
            legacy.last_sync_at || '',
            legacy.last_error || '',
            'Primary migrated punching machine from existing biometric configuration'
          );
        }
      } catch {
        // Non-fatal if legacy config table has no row yet
      }
    },
  },
  {
    version: '007_auth_lookup_indexes',
    name: 'Additive indexes on users(mobile) and sessions(user_id) for faster login and session checks',
    run: () => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);
        CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
      `);
    },
  },
  {
    version: '008_fast_punching_indexes',
    name: 'Additive date/time indexes on biometric and selfie punching tables for fast sync and dashboard queries',
    run: () => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_bio_raw_date_time ON biometric_raw_punches(punch_date, punch_time);
        CREATE INDEX IF NOT EXISTS idx_bio_manual_date_active ON biometric_manual_punches(punch_date, is_active);
        CREATE INDEX IF NOT EXISTS idx_selfie_punches_date ON selfie_punches(punch_date);
        CREATE INDEX IF NOT EXISTS idx_bio_assignments_date ON biometric_attendance_assignments(attendance_date);
      `);
    },
  },
];

export function runSchemaMigrations(): SchemaMigrationRecord[] {
  const checkStmt = db.prepare(`SELECT version FROM schema_migrations WHERE version = ?`);
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, datetime('now'))`
  );

  for (const mig of VERSIONED_MIGRATIONS) {
    const already = checkStmt.get(mig.version) as { version?: string } | undefined;
    if (already?.version) continue;
    mig.run();
    const checksum = crypto.createHash('sha256').update(`${mig.version}:${mig.name}`).digest('hex').slice(0, 16);
    insertStmt.run(mig.version, mig.name, checksum);
  }
  return listSchemaMigrations();
}

export function listSchemaMigrations(): SchemaMigrationRecord[] {
  try {
    return db
      .prepare(`SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC`)
      .all() as SchemaMigrationRecord[];
  } catch {
    return [];
  }
}

export function getServerSyncState(): { revision: string; last_synced_at: string; source: string } {
  try {
    const row = db
      .prepare(`SELECT revision, last_synced_at, source FROM server_sync_state WHERE id = 1`)
      .get() as { revision?: string; last_synced_at?: string; source?: string } | undefined;
    return {
      revision: String(row?.revision || ''),
      last_synced_at: String(row?.last_synced_at || ''),
      source: String(row?.source || ''),
    };
  } catch {
    return { revision: '', last_synced_at: '', source: '' };
  }
}

export function setServerSyncState(revision: string, source = 'firestore'): void {
  const cleanRev = String(revision || '').trim().slice(0, 64);
  const cleanSrc = String(source || 'firestore').trim().slice(0, 48);
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO server_sync_state (id, revision, last_synced_at, source, updated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       revision = excluded.revision,
       last_synced_at = excluded.last_synced_at,
       source = excluded.source,
       updated_at = excluded.updated_at`
  ).run(cleanRev, nowIso, cleanSrc, nowIso);
  checkpointDatabase();
}

