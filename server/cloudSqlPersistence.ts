import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { desc, eq, ne, sql } from 'drizzle-orm';
import { isCloudSqlConfigured, pgDb } from '../src/db/index.ts';
import {
  permanentFiles,
  permanentRecords,
  permanentSnapshots,
  permanentSyncState,
} from '../src/db/schema.ts';
import {
  BACKUP_DATA_TABLES,
  EXTENDED_LOCAL_RESTORE_TABLES,
  SCHEMA_VERSION,
  UPLOADS_BACKUP_DIR,
  UPLOADS_DIR,
  checkpointDatabase,
  createVerifiedSqliteBackup,
  db,
  getDatabaseVerificationSummary,
  getServerSyncState,
  setServerSyncState,
} from './db.ts';
import { resetCachedBankKey } from './bankCrypto.ts';

const LIVE_SNAPSHOT_KEY = 'live_primary';
const EXTRA_RESTORE_TABLES = [
  'backup_config',
  'backup_manifest',
  'backup_runs',
  'system_health_events',
  'dr_offline_drive_config',
  'sessions',
  'android_app_releases',
  'android_assetlinks_config',
  ...EXTENDED_LOCAL_RESTORE_TABLES,
];
const ALL_SYNC_TABLES = Array.from(new Set([...BACKUP_DATA_TABLES, ...EXTRA_RESTORE_TABLES]));

let hydrationDone = false;
let hydrationRetryAfterMs = 0;
let lastHydrationStatus = 'idle';
let lastHydratedRevision = '';
let lastHydratedAt = '';
let lastRestoredTables = 0;
let lastRestoredFiles = 0;
let hydrationPromise: Promise<{ status: string; restoredTables: number; restoredFiles: number }> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistInFlight: Promise<void> | null = null;
let persistDirty = false;
let lastActorEmail = 'system';
let lastSyncedSnapshotSha = '';
const syncedFileHashes = new Map<string, string>();

export function getHydrationStatus() {
  const localState = getServerSyncState();
  return {
    done: hydrationDone,
    pending: Boolean(hydrationPromise) || (!hydrationDone && isCloudSqlConfigured()),
    status: lastHydrationStatus,
    revision: lastHydratedRevision || localState.revision || '',
    hydrated_at: lastHydratedAt,
    restored_tables: lastRestoredTables,
    restored_files: lastRestoredFiles,
  };
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function getRowRecordId(table: string, row: Record<string, unknown>): string {
  if (table === 'location_managers') {
    return `${row.location_id}_${row.manager_id}`;
  }
  if (table === 'user_work_state') {
    return String(row.user_id ?? '').replace(/[^a-zA-Z0-9_-]/g, '_');
  }
  const raw = row.id ?? row.storage_name ?? '';
  return String(raw).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function verifySqliteBuffer(buf: Buffer): {
  tmpPath: string;
  sha256: string;
  totalRows: number;
  adminCount: number;
} {
  const tmpPath = path.join(
    os.tmpdir(),
    `siteledger-cloudsql-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`
  );
  fs.writeFileSync(tmpPath, buf, { mode: 0o600 });
  const checkDb = new Database(tmpPath, { readonly: true });
  try {
    const integrity = checkDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity[0]?.integrity_check !== 'ok') {
      throw new Error(`Snapshot integrity check failed: ${integrity[0]?.integrity_check || 'corrupt'}`);
    }
    const adminRow = checkDb
      .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1`)
      .get() as { c: number } | undefined;
    const adminCount = Number(adminRow?.c || 0);
    if (adminCount < 1) {
      throw new Error('Snapshot rejected: no active Admin account found.');
    }
    const summary = getDatabaseVerificationSummary(checkDb);
    const totalRows = Object.values(summary.counts).reduce((a, b) => a + b, 0);
    return { tmpPath, sha256: sha256Hex(buf), totalRows, adminCount };
  } catch (err) {
    try {
      checkDb.close();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  } finally {
    try {
      checkDb.close();
    } catch {
      // ignore
    }
  }
}

function applyVerifiedSqliteSnapshotInPlace(
  tmpPath: string,
  options: { preserveActiveSessions?: boolean } = {}
): string[] {
  const srcDb = new Database(tmpPath, { readonly: true });
  const restoredTables: string[] = [];
  const preserveActiveSessions = Boolean(options.preserveActiveSessions);
  try {
    const destTables = new Set(
      (
        db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );
    const srcTables = new Set(
      (
        srcDb
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );

    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        const activeLocalSessions =
          preserveActiveSessions && destTables.has('sessions')
            ? (db
                .prepare(
                  `SELECT token_hash, user_id, role, expires_at, created_at
                   FROM sessions
                   WHERE expires_at > ?`
                )
                .all(new Date().toISOString()) as Array<{
                token_hash: string;
                user_id: number;
                role: string;
                expires_at: string;
                created_at: string;
              }>)
            : [];

        for (const table of ALL_SYNC_TABLES) {
          if (!destTables.has(table) || !srcTables.has(table)) continue;
          const destCols = new Set(
            (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name)
          );
          const srcCols = (srcDb.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>)
            .map((c) => c.name)
            .filter((c) => destCols.has(c));
          if (srcCols.length === 0) continue;

          const srcRows = srcDb
            .prepare(`SELECT ${srcCols.map((c) => `"${c}"`).join(', ')} FROM "${table}"`)
            .all() as Array<Record<string, unknown>>;

          db.prepare(`DELETE FROM "${table}"`).run();
          if (srcRows.length > 0) {
            const colList = srcCols.map((c) => `"${c}"`).join(', ');
            const placeholders = srcCols.map(() => '?').join(', ');
            const insertStmt = db.prepare(`INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`);
            for (const row of srcRows) {
              insertStmt.run(...srcCols.map((c) => (row[c] === undefined ? null : row[c])));
            }
          }
          restoredTables.push(table);
        }

        // Preserve any active sessions created on this instance while startup hydration finished in the background
        if (activeLocalSessions.length > 0) {
          const restoreSessStmt = db.prepare(
            `INSERT OR IGNORE INTO sessions (token_hash, user_id, role, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?)`
          );
          for (const s of activeLocalSessions) {
            restoreSessStmt.run(s.token_hash, s.user_id, s.role, s.expires_at, s.created_at);
          }
        }
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    checkpointDatabase({ sync: true });
    resetCachedBankKey();
    return restoredTables;
  } finally {
    try {
      srcDb.close();
    } catch {
      // ignore
    }
  }
}

async function restoreMissingFilesFromCloudSql(): Promise<number> {
  try {
    const rows = await pgDb
      .select({
        storageName: permanentFiles.storageName,
        contentBase64: permanentFiles.contentBase64,
        sha256: permanentFiles.sha256,
      })
      .from(permanentFiles);

    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });

    let restored = 0;
    for (const row of rows) {
      const cleanName = path.basename(row.storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
      if (!cleanName || cleanName === '.' || cleanName === '..') continue;
      const activeDest = path.resolve(UPLOADS_DIR, cleanName);
      const mirrorDest = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
      if (!activeDest.startsWith(UPLOADS_DIR + path.sep)) continue;
      if (!mirrorDest.startsWith(UPLOADS_BACKUP_DIR + path.sep)) continue;

      syncedFileHashes.set(cleanName, row.sha256);
      if (fs.existsSync(activeDest)) continue;

      const buf = Buffer.from(row.contentBase64, 'base64');
      if (buf.length === 0) continue;
      fs.writeFileSync(activeDest, buf, { mode: 0o600 });
      fs.writeFileSync(mirrorDest, buf, { mode: 0o600 });
      restored++;
    }
    return restored;
  } catch (error) {
    console.error('Failed to restore uploaded files from permanent server:', error);
    return 0;
  }
}

async function syncUploadedFilesToCloudSql(): Promise<number> {
  try {
    const fileRows = db
      .prepare(
        `SELECT id, storage_name, original_name, mime_type, size_bytes
         FROM files
         WHERE size_bytes <= 26214400`
      )
      .all() as Array<{
      id: string;
      storage_name: string;
      original_name: string;
      mime_type: string;
      size_bytes: number;
    }>;

    let syncedTotal = 0;
    for (const f of fileRows) {
      const cleanName = path.basename(f.storage_name);
      const activePath = path.resolve(UPLOADS_DIR, cleanName);
      const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
      if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
        continue;
      }
      const chosenPath = fs.existsSync(activePath)
        ? activePath
        : fs.existsSync(mirrorPath)
        ? mirrorPath
        : null;
      if (!chosenPath) continue;

      const buf = fs.readFileSync(chosenPath);
      if (buf.length === 0 || buf.length > 25 * 1024 * 1024) continue;
      const hash = sha256Hex(buf);
      syncedTotal++;

      if (syncedFileHashes.get(cleanName) === hash) {
        continue;
      }

      await pgDb
        .insert(permanentFiles)
        .values({
          storageName: cleanName,
          fileId: String(f.id || ''),
          originalName: String(f.original_name || cleanName),
          mimeType: String(f.mime_type || 'application/octet-stream'),
          sizeBytes: buf.length,
          sha256: hash,
          contentBase64: buf.toString('base64'),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: permanentFiles.storageName,
          set: {
            fileId: String(f.id || ''),
            originalName: String(f.original_name || cleanName),
            mimeType: String(f.mime_type || 'application/octet-stream'),
            sizeBytes: buf.length,
            sha256: hash,
            contentBase64: buf.toString('base64'),
            updatedAt: new Date(),
          },
        });

      syncedFileHashes.set(cleanName, hash);
    }
    return syncedTotal;
  } catch (error) {
    console.error('Failed to sync uploaded files to permanent server:', error);
    return 0;
  }
}

async function mirrorBusinessRecordsToCloudSql(): Promise<void> {
  const existingTables = new Set(
    (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const batchRows: Array<{
    recordKey: string;
    tableName: string;
    recordId: string;
    fieldsJson: Record<string, unknown>;
    isDeleted: boolean;
    updatedAt: Date;
  }> = [];
  const now = new Date();

  for (const table of BACKUP_DATA_TABLES) {
    if (!existingTables.has(table)) continue;
    const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      const recordId = getRowRecordId(table, row);
      if (!recordId) continue;
      batchRows.push({
        recordKey: `${table}__${recordId}`,
        tableName: table,
        recordId,
        fieldsJson: row,
        isDeleted: Number(row.is_deleted || 0) === 1,
        updatedAt: now,
      });
    }
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < batchRows.length; i += CHUNK_SIZE) {
    const slice = batchRows.slice(i, i + CHUNK_SIZE);
    await pgDb
      .insert(permanentRecords)
      .values(slice)
      .onConflictDoUpdate({
        target: permanentRecords.recordKey,
        set: {
          fieldsJson: sql`excluded.fields_json`,
          isDeleted: sql`excluded.is_deleted`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
  }
}

/**
 * Captures a consistent SQLite online backup and persists it permanently to Cloud SQL (PostgreSQL)
 * along with uploaded documents and row-level records.
 */
export async function persistNowToCloudSql(opts?: {
  snapshotType?: 'live' | 'backup' | 'pre_restore';
  label?: string;
  actorEmail?: string;
  forceMirrorRecords?: boolean;
}): Promise<{
  ok: boolean;
  revision: string;
  snapshotKey: string;
  sha256: string;
  sizeBytes: number;
  totalRows: number;
  totalFiles: number;
}> {
  if (!isCloudSqlConfigured()) {
    return {
      ok: false,
      revision: '',
      snapshotKey: '',
      sha256: '',
      sizeBytes: 0,
      totalRows: 0,
      totalFiles: 0,
    };
  }

  checkpointDatabase({ sync: true });
  const tmpPath = path.join(
    os.tmpdir(),
    `siteledger-online-snap-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`
  );

  try {
    await db.backup(tmpPath);
    const buf = fs.readFileSync(tmpPath);
    const verified = verifySqliteBuffer(buf);
    try {
      if (fs.existsSync(verified.tmpPath)) fs.unlinkSync(verified.tmpPath);
    } catch {
      // ignore
    }

    const revision = new Date().toISOString();
    const actor = String(opts?.actorEmail || lastActorEmail || 'system').slice(0, 180);
    const snapshotType = opts?.snapshotType || 'live';
    const base64 = buf.toString('base64');
    const now = new Date();

    const changedSinceLast = verified.sha256 !== lastSyncedSnapshotSha;

    // 1. Always keep 'live_primary' updated with the newest verified snapshot
    if (changedSinceLast || snapshotType === 'live') {
      await pgDb
        .insert(permanentSnapshots)
        .values({
          snapshotKey: LIVE_SNAPSHOT_KEY,
          snapshotType: 'live',
          label: 'Live Permanent Server State',
          revision,
          sha256: verified.sha256,
          sizeBytes: buf.length,
          totalRows: verified.totalRows,
          schemaVersion: SCHEMA_VERSION,
          dbBase64: base64,
          createdBy: actor,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: permanentSnapshots.snapshotKey,
          set: {
            revision,
            sha256: verified.sha256,
            sizeBytes: buf.length,
            totalRows: verified.totalRows,
            schemaVersion: SCHEMA_VERSION,
            dbBase64: base64,
            createdBy: actor,
            updatedAt: now,
          },
        });
    }

    // 2. If explicitly creating a backup or pre-restore snapshot, also save a permanent timestamped entry
    let snapshotKey = LIVE_SNAPSHOT_KEY;
    if (snapshotType === 'backup' || snapshotType === 'pre_restore') {
      const stamp = revision.replace(/[:.]/g, '-');
      snapshotKey = `${snapshotType}_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
      await pgDb.insert(permanentSnapshots).values({
        snapshotKey,
        snapshotType,
        label: String(opts?.label || (snapshotType === 'pre_restore' ? 'Pre-Restore Safety Snapshot' : 'Verified Server Backup')).slice(0, 160),
        revision,
        sha256: verified.sha256,
        sizeBytes: buf.length,
        totalRows: verified.totalRows,
        schemaVersion: SCHEMA_VERSION,
        dbBase64: base64,
        createdBy: actor,
        createdAt: now,
        updatedAt: now,
      });

      // Retain newest 30 permanent backup snapshots automatically (never touches 'live_primary')
      const allBackups = await pgDb
        .select({ id: permanentSnapshots.id, snapshotKey: permanentSnapshots.snapshotKey })
        .from(permanentSnapshots)
        .where(ne(permanentSnapshots.snapshotKey, LIVE_SNAPSHOT_KEY))
        .orderBy(desc(permanentSnapshots.createdAt));

      if (allBackups.length > 30) {
        for (const stale of allBackups.slice(30)) {
          await pgDb.delete(permanentSnapshots).where(eq(permanentSnapshots.id, stale.id));
        }
      }
    }

    // 3. Sync uploaded binary documents & business records
    const totalFiles = await syncUploadedFilesToCloudSql();
    if (changedSinceLast || opts?.forceMirrorRecords) {
      await mirrorBusinessRecordsToCloudSql().catch((err) => {
        console.error('Row-level mirror warning:', err);
      });
    }

    // 4. Advance singleton revision watermark in Cloud SQL & local SQLite
    await pgDb
      .insert(permanentSyncState)
      .values({
        id: 1,
        revision,
        liveSha256: verified.sha256,
        totalRows: verified.totalRows,
        totalFiles,
        lastSyncedBy: actor,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: permanentSyncState.id,
        set: {
          revision,
          liveSha256: verified.sha256,
          totalRows: verified.totalRows,
          totalFiles,
          lastSyncedBy: actor,
          lastSyncedAt: now,
          updatedAt: now,
        },
      });

    lastSyncedSnapshotSha = verified.sha256;
    setServerSyncState(revision, 'cloudsql');

    return {
      ok: true,
      revision,
      snapshotKey,
      sha256: verified.sha256,
      sizeBytes: buf.length,
      totalRows: verified.totalRows,
      totalFiles,
    };
  } catch (error) {
    console.error('Permanent server persistence failed:', error);
    throw new Error('Could not persist database snapshot to permanent server.', { cause: error });
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

/**
 * Debounced single-flight background sync invoked after every confirmed API write.
 */
export function scheduleCloudSqlPersist(actorEmail?: string): void {
  if (!isCloudSqlConfigured()) return;
  if (actorEmail) lastActorEmail = actorEmail;
  persistDirty = true;

  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushCloudSqlPersistQueue();
  }, 150);
}

export async function flushPendingCloudSqlPersistNow(): Promise<void> {
  if (!isCloudSqlConfigured()) return;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (persistInFlight) {
    await persistInFlight.catch(() => {});
  }
  if (persistDirty) {
    await flushCloudSqlPersistQueue().catch(() => {});
  }
}

async function flushCloudSqlPersistQueue(): Promise<void> {
  if (!persistDirty || !isCloudSqlConfigured()) return;
  if (persistInFlight) return;

  persistDirty = false;
  persistInFlight = persistNowToCloudSql({ snapshotType: 'live', actorEmail: lastActorEmail })
    .then((res) => {
      if (res?.revision) {
        lastHydratedRevision = res.revision;
      }
    })
    .catch((err) => {
      console.error('Background permanent sync warning:', err);
    })
    .finally(() => {
      persistInFlight = null;
      if (persistDirty) {
        void flushCloudSqlPersistQueue();
      }
    });

  await persistInFlight;
}

/**
 * Lazy once-per-container hydration invoked on the first incoming /api request
 * (strictly adheres to lazy connection pooling — zero startup probes, zero reconnect loops).
 */
export async function ensureContainerHydratedFromCloudSql(options?: {
  nonBlockingIfLocalAdmin?: boolean;
}): Promise<{
  status: string;
  restoredTables: number;
  restoredFiles: number;
}> {
  if (hydrationDone) {
    return {
      status: lastHydrationStatus || 'ready',
      restoredTables: lastRestoredTables,
      restoredFiles: lastRestoredFiles,
    };
  }
  if (!isCloudSqlConfigured()) {
    hydrationDone = true;
    lastHydrationStatus = 'unconfigured';
    return { status: 'unconfigured', restoredTables: 0, restoredFiles: 0 };
  }
  if (!hydrationPromise && hydrationRetryAfterMs > 0 && Date.now() < hydrationRetryAfterMs) {
    return { status: 'retry-backoff', restoredTables: 0, restoredFiles: 0 };
  }

  if (!hydrationPromise) {
    lastHydrationStatus = 'hydrating';
    hydrationPromise = (async () => {
      try {
        const isTransientWakeupErr = (err: unknown): boolean => {
          const msg = (
            (err instanceof Error ? err.message : String(err || '')) +
            ' ' +
            (err instanceof Error && err.cause instanceof Error ? err.cause.message : '')
          ).toLowerCase();
          return (
            msg.includes('connection terminated') ||
            msg.includes('connection timeout') ||
            msg.includes('timeout exceeded') ||
            msg.includes('etimedout') ||
            msg.includes('econnreset') ||
            msg.includes('econnrefused') ||
            msg.includes('starting up') ||
            msg.includes('57p03')
          );
        };

        let stateRows: Array<typeof permanentSyncState.$inferSelect>;
        try {
          stateRows = await pgDb
            .select()
            .from(permanentSyncState)
            .where(eq(permanentSyncState.id, 1))
            .limit(1);
        } catch (firstErr) {
          if (!isTransientWakeupErr(firstErr)) throw firstErr;
          await new Promise((resolve) => setTimeout(resolve, 1500));
          stateRows = await pgDb
            .select()
            .from(permanentSyncState)
            .where(eq(permanentSyncState.id, 1))
            .limit(1);
        }

        const cloudState = stateRows[0];

        // First boot ever on a fresh Cloud SQL instance: seed permanent server from existing local SQLite
        if (!cloudState || !cloudState.revision) {
          const seeded = await persistNowToCloudSql({
            snapshotType: 'live',
            label: 'Initial Permanent Server Migration',
            actorEmail: 'system-initial-migration',
            forceMirrorRecords: true,
          });
          await persistNowToCloudSql({
            snapshotType: 'backup',
            label: 'Initial Pre-CloudSQL Verified Backup',
            actorEmail: 'system-initial-migration',
          });
          hydrationDone = true;
          hydrationRetryAfterMs = 0;
          lastHydrationStatus = 'seeded';
          lastHydratedRevision = seeded.revision;
          lastHydratedAt = new Date().toISOString();
          return { status: 'seeded', restoredTables: 0, restoredFiles: 0 };
        }

        const localState = getServerSyncState();
        if (localState.revision === cloudState.revision && localState.source === 'cloudsql') {
          lastSyncedSnapshotSha = cloudState.liveSha256;
          hydrationDone = true;
          hydrationRetryAfterMs = 0;
          lastHydrationStatus = 'up-to-date';
          lastHydratedRevision = cloudState.revision;
          lastHydratedAt = new Date().toISOString();
          return { status: 'up-to-date', restoredTables: 0, restoredFiles: 0 };
        }

        // Container restarted or spun up fresh -> restore live_primary + uploaded files automatically!
        const snapRows = await pgDb
          .select()
          .from(permanentSnapshots)
          .where(eq(permanentSnapshots.snapshotKey, LIVE_SNAPSHOT_KEY))
          .limit(1);

        const snap = snapRows[0];
        if (!snap || !snap.dbBase64) {
          const seeded = await persistNowToCloudSql({
            snapshotType: 'live',
            actorEmail: 'system-seed-fallback',
            forceMirrorRecords: true,
          });
          hydrationDone = true;
          hydrationRetryAfterMs = 0;
          lastHydrationStatus = 'seeded-fallback';
          lastHydratedRevision = seeded.revision;
          lastHydratedAt = new Date().toISOString();
          return { status: 'seeded-fallback', restoredTables: 0, restoredFiles: 0 };
        }

        const buf = Buffer.from(snap.dbBase64, 'base64');
        const actualSha = sha256Hex(buf);
        if (actualSha !== snap.sha256) {
          throw new Error('Permanent server snapshot checksum mismatch');
        }

        const verified = verifySqliteBuffer(buf);
        let restoredTables: string[] = [];
        try {
          restoredTables = applyVerifiedSqliteSnapshotInPlace(verified.tmpPath, {
            preserveActiveSessions: true,
          });
        } finally {
          try {
            if (fs.existsSync(verified.tmpPath)) fs.unlinkSync(verified.tmpPath);
          } catch {
            // ignore
          }
        }

        const restoredFiles = await restoreMissingFilesFromCloudSql();
        lastSyncedSnapshotSha = snap.sha256;
        setServerSyncState(cloudState.revision, 'cloudsql');
        hydrationDone = true;
        hydrationRetryAfterMs = 0;
        lastHydrationStatus = 'restored';
        lastHydratedRevision = cloudState.revision;
        lastHydratedAt = new Date().toISOString();
        lastRestoredTables = restoredTables.length;
        lastRestoredFiles = restoredFiles;

        return {
          status: 'restored',
          restoredTables: restoredTables.length,
          restoredFiles,
        };
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error || '');
        const causeMsg = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
        const combined = `${errMsg} ${causeMsg}`.toLowerCase();
        const isTransient =
          combined.includes('connection terminated') ||
          combined.includes('connection timeout') ||
          combined.includes('timeout exceeded') ||
          combined.includes('starting up');
        if (isTransient) {
          console.warn('Permanent server cold wake-up still in progress; scheduling hydration retry in 10s.');
          hydrationRetryAfterMs = Date.now() + 10000;
        } else {
          console.error('Container hydration from permanent server encountered an error (will retry automatically):', error);
          hydrationRetryAfterMs = Date.now() + 5000;
        }
        lastHydrationStatus = 'retry-pending';
        return { status: 'retry-pending', restoredTables: 0, restoredFiles: 0 };
      } finally {
        hydrationPromise = null;
      }
    })();
  }

  const hasLocalAdmin = (() => {
    try {
      const row = db
        .prepare(`SELECT 1 as ok FROM users WHERE role = 'admin' AND is_active = 1 LIMIT 1`)
        .get() as { ok?: number } | undefined;
      return Boolean(row?.ok);
    } catch {
      return false;
    }
  })();

  if (hasLocalAdmin) {
    // Fast auth endpoints never stall behind Cloud SQL cold-start; hydration finishes in background & UI auto-refreshes
    if (options?.nonBlockingIfLocalAdmin) {
      return { status: 'background-hydrating', restoredTables: 0, restoredFiles: 0 };
    }
    const timeoutResult = new Promise<{ status: string; restoredTables: number; restoredFiles: number }>((resolve) => {
      const t = setTimeout(() => {
        resolve({ status: 'background-hydrating', restoredTables: 0, restoredFiles: 0 });
      }, 250);
      t.unref?.();
    });
    return Promise.race([hydrationPromise, timeoutResult]);
  }

  return hydrationPromise;
}

export async function listPermanentServerBackups() {
  if (!isCloudSqlConfigured()) return { configured: false, live: null, backups: [] };
  try {
    const rows = await pgDb
      .select({
        snapshotKey: permanentSnapshots.snapshotKey,
        snapshotType: permanentSnapshots.snapshotType,
        label: permanentSnapshots.label,
        revision: permanentSnapshots.revision,
        sha256: permanentSnapshots.sha256,
        sizeBytes: permanentSnapshots.sizeBytes,
        totalRows: permanentSnapshots.totalRows,
        schemaVersion: permanentSnapshots.schemaVersion,
        createdBy: permanentSnapshots.createdBy,
        createdAt: permanentSnapshots.createdAt,
        updatedAt: permanentSnapshots.updatedAt,
      })
      .from(permanentSnapshots)
      .orderBy(desc(permanentSnapshots.createdAt))
      .limit(35);

    const live = rows.find((r) => r.snapshotKey === LIVE_SNAPSHOT_KEY) || null;
    const backups = rows.filter((r) => r.snapshotKey !== LIVE_SNAPSHOT_KEY);
    return { configured: true, live, backups };
  } catch (error) {
    console.error('Failed to list permanent server backups:', error);
    throw new Error('Unable to load permanent server backups right now.', { cause: error });
  }
}

export async function restorePermanentServerBackup(snapshotKey: string, actorEmail: string) {
  if (!isCloudSqlConfigured()) {
    throw new Error('Permanent server backup store is not configured.');
  }
  const cleanKey = String(snapshotKey || '').trim();
  if (!/^[a-zA-Z0-9_-]{3,120}$/.test(cleanKey)) {
    throw new Error('Invalid backup identifier.');
  }

  let snapRows: Array<typeof permanentSnapshots.$inferSelect>;
  try {
    snapRows = await pgDb
      .select()
      .from(permanentSnapshots)
      .where(eq(permanentSnapshots.snapshotKey, cleanKey))
      .limit(1);
  } catch (error) {
    console.error('Failed to fetch permanent backup snapshot:', error);
    throw new Error('Unable to retrieve backup from permanent server.', { cause: error });
  }

  const snap = snapRows[0];
  if (!snap || !snap.dbBase64) {
    throw new Error('Requested permanent server backup was not found.');
  }

  const buf = Buffer.from(snap.dbBase64, 'base64');
  if (sha256Hex(buf) !== snap.sha256) {
    throw new Error('Backup integrity check failed (SHA-256 mismatch). Restore aborted safely.');
  }

  const verified = verifySqliteBuffer(buf);
  try {
    // 1. Always create a pre-restore safety backup both locally AND on Cloud SQL before restoring
    const localSafety = await createVerifiedSqliteBackup('auto-pre-server-restore');
    await persistNowToCloudSql({
      snapshotType: 'pre_restore',
      label: `Auto Pre-Restore Safety Backup (before ${cleanKey})`,
      actorEmail,
    });

    // 2. Apply restored snapshot atomically into SQLite & restore any missing uploaded files
    const restoredTables = applyVerifiedSqliteSnapshotInPlace(verified.tmpPath);
    const restoredFiles = await restoreMissingFilesFromCloudSql();

    // 3. Push the restored state as the new live_primary state on Cloud SQL
    const liveSync = await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail,
      forceMirrorRecords: true,
    });

    const verification = getDatabaseVerificationSummary(db);
    return {
      ok: true,
      restored_snapshot_key: cleanKey,
      safety_backup: localSafety.filename,
      restored_tables: restoredTables,
      restored_files: restoredFiles,
      new_revision: liveSync.revision,
      verification,
    };
  } finally {
    try {
      if (fs.existsSync(verified.tmpPath)) fs.unlinkSync(verified.tmpPath);
    } catch {
      // ignore
    }
  }
}
