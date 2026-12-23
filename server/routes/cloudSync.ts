import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type Response } from 'express';
import {
  BACKUP_DATA_TABLES,
  UPLOADS_BACKUP_DIR,
  UPLOADS_DIR,
  checkpointDatabase,
  createVerifiedSqliteBackup,
  db,
  getDatabaseVerificationSummary,
  getServerSyncState,
  setServerSyncState,
} from '../db.ts';
import {
  getUserWorkOrderIds,
  logActivity,
  requireAuth,
  requireRole,
  resolveUserFromAuthHeader,
  type AuthedRequest,
} from '../auth.ts';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { getOrCreateCloudUser } from '../../src/db/users.ts';
import { persistNowToCloudSql, scheduleCloudSqlPersist } from '../cloudSqlPersistence.ts';
import {
  getCurrentDataChangeState,
  subscribeDataChanges,
  type DataChangeEvent,
} from '../dataChangeEvents.ts';

function loadFirebaseAppletConfig(): { projectId: string; oAuthClientId: string } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        oAuthClientId?: string;
      };
      return {
        projectId: String(parsed.projectId || '').trim(),
        oAuthClientId: String(parsed.oAuthClientId || '').trim(),
      };
    }
  } catch {
    // ignore missing/invalid config
  }
  return { projectId: '', oAuthClientId: '' };
}

const { projectId: FIREBASE_PROJECT_ID, oAuthClientId: GOOGLE_OAUTH_CLIENT_ID } = loadFirebaseAppletConfig();

export const cloudSyncRouter = Router();

const ALLOWED_TABLES_SET = new Set<string>(BACKUP_DATA_TABLES);
export const BOOTSTRAP_ADMIN_EMAILS = new Set<string>([
  'siddiquealiahmed123@gmail.com',
  'ahmedcsc940@gmail.com',
]);

// Cache Google public x509 certs for Firebase Auth & Google Identity Services RS256 verification
let cachedFirebaseCerts: Record<string, string> | null = null;
let cachedFirebaseCertsExpiresAt = 0;
let cachedGoogleOAuthCerts: Record<string, string> | null = null;
let cachedGoogleOAuthCertsExpiresAt = 0;

async function fetchPublicCerts(url: string): Promise<{ certs: Record<string, string>; expiresAt: number }> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error('Could not fetch Google token verification certificates');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 300;
  const certs = (await resp.json()) as Record<string, string>;
  return { certs, expiresAt: Date.now() + maxAgeSec * 1000 };
}

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && cachedFirebaseCerts && Date.now() < cachedFirebaseCertsExpiresAt) {
    return cachedFirebaseCerts;
  }
  const fetched = await fetchPublicCerts(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  cachedFirebaseCerts = fetched.certs;
  cachedFirebaseCertsExpiresAt = fetched.expiresAt;
  return cachedFirebaseCerts;
}

async function getGoogleOAuthPublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && cachedGoogleOAuthCerts && Date.now() < cachedGoogleOAuthCertsExpiresAt) {
    return cachedGoogleOAuthCerts;
  }
  const fetched = await fetchPublicCerts('https://www.googleapis.com/oauth2/v1/certs');
  cachedGoogleOAuthCerts = fetched.certs;
  cachedGoogleOAuthCertsExpiresAt = fetched.expiresAt;
  return cachedGoogleOAuthCerts;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

function verifyRs256JwtSignature(rawParts: [string, string, string], cert: string): boolean {
  const [headerB64, payloadB64, sigB64] = rawParts;
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBuf = Buffer.from(sigB64, 'base64url');
  return verifier.verify(cert, sigBuf);
}

export async function verifyFirebaseIdToken(rawToken: string): Promise<VerifiedFirebaseUser | null> {
  try {
    const decoded = await adminAuth.verifyIdToken(rawToken);
    if (decoded && decoded.uid) {
      return {
        uid: decoded.uid,
        email: String(decoded.email || '').trim().toLowerCase(),
        emailVerified: decoded.email_verified === true,
      };
    }
  } catch {
    // Fallback to direct RS256 public certificate verification below
  }

  try {
    const parts = rawToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
    };

    const projectId = FIREBASE_PROJECT_ID;
    if (!projectId || header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (!payload.iat || payload.iat > nowSec + 300) return null;

    let certs = await getFirebasePublicCerts(false);
    let cert = certs[header.kid];
    if (!cert) {
      certs = await getFirebasePublicCerts(true);
      cert = certs[header.kid];
    }
    if (!cert) return null;

    if (!verifyRs256JwtSignature([headerB64, payloadB64, sigB64], cert)) return null;

    const email = String(payload.email || '').trim().toLowerCase();
    return {
      uid: payload.sub,
      email,
      emailVerified: payload.email_verified === true,
    };
  } catch {
    return null;
  }
}

/**
 * Cryptographically verifies either a Firebase Auth ID token OR a Google Identity Services (GIS) ID token
 * issued specifically for this app's configured oAuthClientId.
 */
export async function verifyGoogleAdminIdToken(rawToken: string): Promise<VerifiedFirebaseUser | null> {
  const fbVerified = await verifyFirebaseIdToken(rawToken);
  if (fbVerified) return fbVerified;

  try {
    const parts = rawToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean | string;
    };

    if (!GOOGLE_OAUTH_CLIENT_ID || header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== GOOGLE_OAUTH_CLIENT_ID) return null;
    if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) return null;
    if (!payload.iat || payload.iat > nowSec + 300) return null;

    let certs = await getGoogleOAuthPublicCerts(false);
    let cert = certs[header.kid];
    if (!cert) {
      certs = await getGoogleOAuthPublicCerts(true);
      cert = certs[header.kid];
    }
    if (!cert) return null;

    if (!verifyRs256JwtSignature([headerB64, payloadB64, sigB64], cert)) return null;

    const email = String(payload.email || '').trim().toLowerCase();
    return {
      uid: `gis_${payload.sub}`,
      email,
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
    };
  } catch {
    return null;
  }
}

export function isAuthorizedAdminEmail(email: string): boolean {
  const lower = email.trim().toLowerCase();
  if (!lower) return false;
  if (BOOTSTRAP_ADMIN_EMAILS.has(lower)) return true;
  const adminRow = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = ? AND role = 'admin' AND is_active = 1`)
    .get(lower) as { id: number } | undefined;
  return Boolean(adminRow);
}

/**
 * Authorize either an authenticated CMD Admin Bearer session OR a cryptographically
 * verified Firebase Admin ID token (used for cold-start recovery right after deployment).
 */
async function authorizeAdminOrFirebaseAdmin(
  req: AuthedRequest
): Promise<{ ok: true; actorEmail: string; cmdUser?: AuthedRequest['user'] } | { ok: false; error: string }> {
  // Resolve CMD Bearer session if present (so active Admin sessions work even when switching Gmail accounts)
  const resolvedUser = req.user || resolveUserFromAuthHeader(req);

  // Check Firebase ID token header (works even on fresh cold-start container)
  const fbHeader = req.headers['x-firebase-id-token'];
  if (typeof fbHeader === 'string' && fbHeader.trim().length > 20) {
    const verified = await verifyFirebaseIdToken(fbHeader.trim());
    if (verified && verified.emailVerified && isAuthorizedAdminEmail(verified.email)) {
      void getOrCreateCloudUser(verified.uid, verified.email, 'admin').catch(() => {});
      return { ok: true, actorEmail: verified.email, cmdUser: resolvedUser || undefined };
    }
  }

  // Fallback to authenticated CMD Admin session
  if (resolvedUser && resolvedUser.role === 'admin') {
    return { ok: true, actorEmail: resolvedUser.email, cmdUser: resolvedUser };
  }

  return { ok: false, error: 'Admin authentication or verified Google Cloud Admin sign-in required.' };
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

function sanitizeFieldsForFirestore(row: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined || v === null) {
      out[k] = null;
    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else {
      out[k] = String(v);
    }
  }
  return out;
}

function buildExportRecords(requestedTables?: string[], managerWorkOrderIds?: number[]) {
  const existingTableSet = new Set(
    (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const tablesToExport = (
    requestedTables && requestedTables.length > 0
      ? requestedTables.filter((t) => ALLOWED_TABLES_SET.has(t))
      : BACKUP_DATA_TABLES
  ).filter((t) => existingTableSet.has(t));

  let allowedWoSet: Set<number> | null = null;
  let allowedWorkerSet: Set<number> | null = null;
  let allowedLocSet: Set<number> | null = null;
  if (managerWorkOrderIds) {
    allowedWoSet = new Set(managerWorkOrderIds);
    allowedWorkerSet = new Set<number>();
    allowedLocSet = new Set<number>();
    if (managerWorkOrderIds.length > 0) {
      const ph = managerWorkOrderIds.map(() => '?').join(',');
      const workerRows = db
        .prepare(`SELECT id FROM workers WHERE contract_id IN (${ph})`)
        .all(...managerWorkOrderIds) as Array<{ id: number }>;
      for (const w of workerRows) allowedWorkerSet.add(Number(w.id));
      const locRows = db
        .prepare(`SELECT DISTINCT location_id FROM contracts WHERE id IN (${ph}) AND is_deleted = 0`)
        .all(...managerWorkOrderIds) as Array<{ location_id: number }>;
      for (const l of locRows) allowedLocSet.add(Number(l.location_id));
    }
  }

  const records: Array<{
    recordKey: string;
    tableName: string;
    recordId: string;
    fields: Record<string, string | number | boolean | null>;
    isDeleted: boolean;
    deletedAt: string;
    deletedReason: string;
  }> = [];

  for (const table of tablesToExport) {
    // Non-admin managers only export tables strictly scoped to their assigned Work Orders (never users/email_settings/activity_logs)
    if (allowedWoSet) {
      if (table === 'users' || table === 'email_settings' || table === 'activity_logs') continue;
    }

    const cols = (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
    let rows = db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>;

    if (allowedWoSet) {
      if (table === 'contracts') {
        rows = rows.filter((r) => allowedWoSet!.has(Number(r.id)));
      } else if (table === 'locations') {
        rows = rows.filter((r) => allowedLocSet!.has(Number(r.id)));
      } else if (cols.includes('contract_id')) {
        rows = rows.filter((r) => r.contract_id !== null && allowedWoSet!.has(Number(r.contract_id)));
      } else if (cols.includes('worker_id')) {
        rows = rows.filter((r) => r.worker_id !== null && allowedWorkerSet!.has(Number(r.worker_id)));
      } else {
        continue;
      }
    }

    for (const row of rows) {
      const recordId = getRowRecordId(table, row);
      if (!recordId) continue;
      const recordKey = `${table}__${recordId}`;
      records.push({
        recordKey,
        tableName: table,
        recordId,
        fields: sanitizeFieldsForFirestore(row),
        isDeleted: Number(row.is_deleted || 0) === 1,
        deletedAt: typeof row.deleted_at === 'string' ? row.deleted_at : '',
        deletedReason: typeof row.delete_reason === 'string' ? row.delete_reason.slice(0, 500) : '',
      });
    }
  }

  return records;
}

// 1. Export live SQLite records for cloud persistence (Admin: all tables; Manager: strictly assigned Work Order records)
cloudSyncRouter.get('/sync/export', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res: Response) => {
  const rawTables = typeof req.query.tables === 'string' ? req.query.tables.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const managerWoIds = req.user!.role === 'manager' ? getUserWorkOrderIds(req.user!.id) : undefined;

  checkpointDatabase();
  const records = buildExportRecords(rawTables, managerWoIds);
  const summary = getDatabaseVerificationSummary(db);

  res.json({
    ok: true,
    exportedAt: new Date().toISOString(),
    totalRecords: records.length,
    records,
    summary,
  });
});

// 2. Export uploaded files (<= 15MB each, active + archived) so all uploaded PDFs/docs/KYC proofs survive restarts
cloudSyncRouter.get('/sync/files-export', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(
      `SELECT id, storage_name, original_name, mime_type, size_bytes
       FROM files
       WHERE size_bytes <= 15728640
       ORDER BY uploaded_at DESC
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    storage_name: string;
    original_name: string;
    mime_type: string;
    size_bytes: number;
  }>;

  const files: Array<{
    fileId: string;
    storageName: string;
    originalName: string;
    mimeType: string;
    base64Data: string;
  }> = [];

  for (const row of rows) {
    const cleanName = path.basename(row.storage_name);
    const activePath = path.resolve(UPLOADS_DIR, cleanName);
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
    if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) continue;
    const chosenPath = fs.existsSync(activePath) ? activePath : fs.existsSync(mirrorPath) ? mirrorPath : null;
    if (!chosenPath) continue;
    try {
      const buf = fs.readFileSync(chosenPath);
      if (buf.length > 15 * 1024 * 1024) continue;
      files.push({
        fileId: row.id,
        storageName: cleanName,
        originalName: row.original_name,
        mimeType: row.mime_type,
        base64Data: buf.toString('base64'),
      });
    } catch {
      // Skip unreadable file without failing sync
    }
  }

  res.json({ ok: true, files });
});

// 3. Lightweight DB fingerprint status (works with verified Firebase Admin token even before CMD login)
cloudSyncRouter.get('/sync/status', async (req: AuthedRequest, res: Response) => {
  const authCheck = await authorizeAdminOrFirebaseAdmin(req);
  if (!authCheck.ok) {
    res.status(401).json({ error: authCheck.error });
    return;
  }
  const summary = getDatabaseVerificationSummary(db);
  const businessCount = Object.entries(summary.counts)
    .filter(([k]) => !['users', 'statutory_configs', 'email_settings', 'activity_logs', 'user_work_state'].includes(k))
    .reduce((acc, [, v]) => acc + v, 0);
  const syncState = getServerSyncState();
  const latestAct = db
    .prepare(`SELECT id, created_at FROM activity_logs ORDER BY id DESC LIMIT 1`)
    .get() as { id?: number; created_at?: string } | undefined;

  res.json({
    ok: true,
    integrity: summary.integrity,
    businessRecordCount: businessCount,
    totalRecordCount: Object.values(summary.counts).reduce((a, b) => a + b, 0),
    revision: syncState.revision,
    lastSyncedAt: syncState.last_synced_at,
    syncSource: syncState.source,
    latestActivityId: latestAct?.id || 0,
    latestActivityAt: latestAct?.created_at || '',
    counts: summary.counts,
    financialTotals: summary.financialTotals,
  });
});

// 3b. Record confirmed cloud/vault revision on this container so future startup checks skip redundant reads
cloudSyncRouter.post('/sync/mark-synced', async (req: AuthedRequest, res: Response) => {
  const authCheck = await authorizeAdminOrFirebaseAdmin(req);
  if (!authCheck.ok) {
    res.status(401).json({ error: authCheck.error });
    return;
  }
  const revision = String(req.body?.revision || '').trim();
  const source = String(req.body?.source || 'firestore').trim();
  if (!revision || revision.length > 64) {
    res.status(400).json({ error: 'Valid revision string is required.' });
    return;
  }
  setServerSyncState(revision, source);
  res.json({ ok: true, ...getServerSyncState() });
});

interface IncomingCloudRecord {
  tableName: string;
  recordId: string;
  fields: Record<string, unknown>;
}

interface IncomingFileRestore {
  storageName: string;
  base64Data: string;
}

function mergeRecordsNonDestructively(
  incomingRecords: IncomingCloudRecord[],
  mode: 'merge' | 'force_restore'
): { mergedCount: number; skippedCount: number; touchedTables: string[] } {
  const existingTableSet = new Set(
    (
      db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  // Group by canonical BACKUP_DATA_TABLES order so parents precede children
  const byTable = new Map<string, IncomingCloudRecord[]>();
  for (const rec of incomingRecords) {
    if (!rec || typeof rec.tableName !== 'string' || !ALLOWED_TABLES_SET.has(rec.tableName)) continue;
    if (!existingTableSet.has(rec.tableName)) continue;
    if (!rec.fields || typeof rec.fields !== 'object') continue;
    const list = byTable.get(rec.tableName) || [];
    list.push(rec);
    byTable.set(rec.tableName, list);
  }

  let mergedCount = 0;
  let skippedCount = 0;
  const touchedTables: string[] = [];

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const table of BACKUP_DATA_TABLES) {
        const rows = byTable.get(table);
        if (!rows || rows.length === 0) continue;

        const tableInfo = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{
          name: string;
          pk: number;
        }>;
        const validCols = new Set(tableInfo.map((c) => c.name));
        const pkCols = tableInfo
          .filter((c) => c.pk > 0)
          .sort((a, b) => a.pk - b.pk)
          .map((c) => c.name);
        if (pkCols.length === 0) continue;

        if (mode === 'force_restore') {
          db.prepare(`DELETE FROM "${table}"`).run();
        }

        let tableTouched = false;
        for (const item of rows) {
          const entries = Object.entries(item.fields).filter(([col]) => validCols.has(col));
          if (entries.length === 0) {
            skippedCount++;
            continue;
          }

          const colNames = entries.map(([c]) => c);
          const hasAllPks = pkCols.every((pk) => colNames.includes(pk));
          if (!hasAllPks) {
            skippedCount++;
            continue;
          }

          const values = entries.map(([, v]) => (v === undefined ? null : v));

          if (mode === 'merge') {
            // Check whether row already exists locally
            const wherePk = pkCols.map((pk) => `"${pk}" = ?`).join(' AND ');
            const pkValues = pkCols.map((pk) => item.fields[pk]);
            const existingRow = db
              .prepare(`SELECT * FROM "${table}" WHERE ${wherePk}`)
              .get(...pkValues) as Record<string, unknown> | undefined;

            if (existingRow) {
              // Preserve local row if local updated_at is strictly newer than incoming
              const localUpdated = String(existingRow.updated_at || existingRow.created_at || '');
              const incomingUpdated = String(item.fields.updated_at || item.fields.created_at || '');
              if (localUpdated && incomingUpdated && localUpdated >= incomingUpdated) {
                skippedCount++;
                continue;
              }
              // Special guard: never overwrite local admin password_hash with empty/missing hash
              const updateEntries = entries.filter(([c, v]) => {
                if (pkCols.includes(c)) return false;
                if (table === 'users' && c === 'password_hash' && (!v || String(v).trim() === '')) return false;
                return true;
              });
              if (updateEntries.length === 0) {
                skippedCount++;
                continue;
              }
              const setClause = updateEntries.map(([c]) => `"${c}" = ?`).join(', ');
              try {
                db.prepare(`UPDATE "${table}" SET ${setClause} WHERE ${wherePk}`).run(
                  ...updateEntries.map(([, v]) => (v === undefined ? null : v)),
                  ...pkValues
                );
                mergedCount++;
                tableTouched = true;
              } catch {
                skippedCount++;
              }
              continue;
            }
          }

          const colList = colNames.map((c) => `"${c}"`).join(', ');
          const placeholders = colNames.map(() => '?').join(', ');
          try {
            const info = db
              .prepare(`INSERT OR IGNORE INTO "${table}" (${colList}) VALUES (${placeholders})`)
              .run(...values);
            if (info.changes > 0) {
              mergedCount++;
              tableTouched = true;
            } else {
              skippedCount++;
            }
          } catch {
            skippedCount++;
          }
        }

        if (tableTouched) {
          touchedTables.push(table);
        }
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }

  checkpointDatabase();
  return { mergedCount, skippedCount, touchedTables };
}

function restoreMissingUploadedFiles(files: IncomingFileRestore[] | undefined): number {
  if (!Array.isArray(files) || files.length === 0) return 0;
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  let restored = 0;
  for (const f of files) {
    if (!f || typeof f.storageName !== 'string' || typeof f.base64Data !== 'string') continue;
    const cleanName = path.basename(f.storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!cleanName || cleanName === '.' || cleanName === '..') continue;
    const dest = path.resolve(UPLOADS_DIR, cleanName);
    if (!dest.startsWith(UPLOADS_DIR + path.sep)) continue;
    if (fs.existsSync(dest)) continue;
    try {
      const buf = Buffer.from(f.base64Data, 'base64');
      if (buf.length > 0 && buf.length <= 15 * 1024 * 1024) {
        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });
        fs.writeFileSync(dest, buf, { mode: 0o600 });
        const mirrorDest = path.resolve(UPLOADS_BACKUP_DIR, path.basename(dest));
        if (mirrorDest.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
          fs.writeFileSync(mirrorDest, buf, { mode: 0o600 });
        }
        restored++;
      }
    } catch {
      // skip invalid file payload
    }
  }
  return restored;
}

// 4. Non-destructive cold-start / post-deployment hydration from Firebase Firestore -> SQLite
cloudSyncRouter.post('/sync/hydrate', async (req: AuthedRequest, res: Response) => {
  const authCheck = await authorizeAdminOrFirebaseAdmin(req);
  if (!authCheck.ok) {
    res.status(401).json({ error: authCheck.error });
    return;
  }

  const incomingRecords = Array.isArray(req.body?.records) ? (req.body.records as IncomingCloudRecord[]) : [];
  const incomingFiles = Array.isArray(req.body?.files) ? (req.body.files as IncomingFileRestore[]) : [];
  const incomingRevision = typeof req.body?.revision === 'string' ? req.body.revision.trim() : '';
  const incomingSource = typeof req.body?.source === 'string' ? req.body.source.trim() : 'firestore';

  try {
    const result = mergeRecordsNonDestructively(incomingRecords, 'merge');
    const restoredFilesCount = restoreMissingUploadedFiles(incomingFiles);
    if (incomingRevision) {
      setServerSyncState(incomingRevision, incomingSource || 'firestore');
    }
    const summary = getDatabaseVerificationSummary(db);

    if (result.mergedCount > 0 || restoredFilesCount > 0) {
      scheduleCloudSqlPersist(authCheck.actorEmail);
      logActivity(
        authCheck.cmdUser || {
          id: 1,
          full_name: authCheck.actorEmail,
          email: authCheck.actorEmail,
          mobile: '',
          role: 'admin',
          is_active: 1,
          worker_id: null,
        },
        'CLOUD_HYDRATE_MERGED',
        'Cloud Persistence',
        '',
        `Merged ${result.mergedCount} cloud record(s) across ${result.touchedTables.length} table(s) and restored ${restoredFilesCount} uploaded file(s) from ${incomingSource || 'Permanent Cloud'}`
      );
    }

    res.json({
      ok: true,
      ...result,
      restoredFilesCount,
      revision: incomingRevision || getServerSyncState().revision,
      summary,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Cloud hydration failed' });
  }
});

// 5. Admin-only restore from a verified 30-day Firestore daily cloud backup
cloudSyncRouter.post(
  '/sync/restore-cloud-backup',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    const confirmation = String(req.body?.confirmation || '').trim();
    if (confirmation !== 'RESTORE BACKUP') {
      res.status(400).json({
        error: 'Explicit confirmation required: type RESTORE BACKUP exactly to restore from cloud backup.',
      });
      return;
    }

    const backupDate = String(req.body?.backupDate || '').trim();
    const incomingRecords = Array.isArray(req.body?.records) ? (req.body.records as IncomingCloudRecord[]) : [];
    const incomingFiles = Array.isArray(req.body?.files) ? (req.body.files as IncomingFileRestore[]) : [];

    if (incomingRecords.length === 0) {
      res.status(400).json({ error: 'Selected cloud backup contains no records to restore.' });
      return;
    }

    // Verify backup contains at least one admin user before restoring
    const hasAdmin = incomingRecords.some(
      (r) => r.tableName === 'users' && String(r.fields?.role || '') === 'admin'
    );
    if (!hasAdmin) {
      res.status(400).json({
        error: 'Cloud backup rejected: missing Admin account record (cannot risk locking out administration).',
      });
      return;
    }

    try {
      await persistNowToCloudSql({
        snapshotType: 'pre_restore',
        label: `Pre-Cloud-Restore Safety (${backupDate || 'snapshot'})`,
        actorEmail: req.user?.email || 'admin',
      }).catch(() => {});
      const safety = await createVerifiedSqliteBackup('auto-pre-cloud-restore');
      const result = mergeRecordsNonDestructively(incomingRecords, 'force_restore');
      const restoredFilesCount = restoreMissingUploadedFiles(incomingFiles);
      const summary = getDatabaseVerificationSummary(db);
      const liveSync = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user?.email || 'admin',
        forceMirrorRecords: true,
      }).catch(() => null);

      logActivity(
        req.user,
        'CLOUD_BACKUP_RESTORED',
        'Backup',
        backupDate || 'cloud-snapshot',
        `Restored daily cloud backup (${backupDate}) across ${result.touchedTables.length} table(s) (${result.mergedCount} records) and saved permanently as live server state. Pre-restore safety snapshot: ${safety.filename}`
      );

      res.json({
        ok: true,
        backupDate,
        safety_backup: safety.filename,
        restored_tables: result.touchedTables,
        mergedCount: result.mergedCount,
        restoredFilesCount,
        permanent_server_synced: Boolean(liveSync?.ok),
        new_revision: liveSync?.revision || '',
        summary,
        verification: summary,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to restore cloud backup' });
    }
  }
);

// 6. Manual Save-Now commit endpoint (available to any authenticated user from the top Save button)
cloudSyncRouter.post('/sync/save-now', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  try {
    checkpointDatabase();
    const summary = getDatabaseVerificationSummary(db);
    const totalRecords = Object.values(summary.counts).reduce((a, b) => a + b, 0);
    const savedAt = new Date().toISOString();
    let cloudSynced = false;

    if (user.role === 'admin') {
      const liveSync = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: user.email,
      }).catch(() => null);
      cloudSynced = Boolean(liveSync?.ok);
    } else {
      scheduleCloudSqlPersist(user.email);
    }

    logActivity(
      user,
      'MANUAL_SAVE_COMMITTED',
      'System',
      user.id,
      `Manual Save confirmed (${totalRecords} total records, cloudSynced=${cloudSynced})`
    );

    res.json({
      ok: true,
      savedAt,
      totalRecords,
      cloudSynced,
      integrity: summary.integrity,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Manual save failed' });
  }
});

// 7. Monotonic Server Change Version (for instant catch-up check by linked PC Hard Disk Auto-Save)
cloudSyncRouter.get('/sync/change-version', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  res.json({
    ok: true,
    ...getCurrentDataChangeState(),
  });
});

// 8. Real-Time Server-Sent Events (SSE) stream notifying Admin PC Hard Disk Auto-Save immediately on any server change
cloudSyncRouter.get('/sync/change-stream', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify(getCurrentDataChangeState())}\n\n`);

  const onChange = (ev: DataChangeEvent) => {
    try {
      res.write(`event: db_change\ndata: ${JSON.stringify(ev)}\n\n`);
    } catch {
      // ignore socket write error on disconnect
    }
  };

  const unsubscribe = subscribeDataChanges(onChange);
  const heartbeat = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      // ignore socket heartbeat error
    }
  }, 25_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    unsubscribe();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
});

// 9. Lightweight Uploaded Files Manifest (for ultra-fast incremental PC Hard Disk sync without re-downloading existing files)
cloudSyncRouter.get('/sync/files-manifest', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(
      `SELECT id, storage_name, original_name, mime_type, size_bytes
       FROM files
       WHERE COALESCE(is_deleted, 0) = 0 AND size_bytes <= 52428800
       ORDER BY uploaded_at DESC
       LIMIT 5000`
    )
    .all() as Array<{
    id: string;
    storage_name: string;
    original_name: string;
    mime_type: string;
    size_bytes: number;
  }>;

  const files = rows.map((r) => ({
    fileId: r.id,
    storageName: path.basename(r.storage_name),
    originalName: r.original_name,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes || 0),
    sha256: '',
  }));

  res.json({ ok: true, files });
});

// 10. Batch File Content Export (only downloads missing/new files requested by PC Hard Disk Auto-Save)
cloudSyncRouter.post('/sync/files-export-batch', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const rawIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
  const fileIds = rawIds
    .map((x: unknown) => String(x || '').trim())
    .filter(Boolean)
    .slice(0, 15);

  if (fileIds.length === 0) {
    res.json({ ok: true, files: [] });
    return;
  }

  const ph = fileIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, storage_name, original_name, mime_type, size_bytes
       FROM files
       WHERE id IN (${ph})`
    )
    .all(...fileIds) as Array<{
    id: string;
    storage_name: string;
    original_name: string;
    mime_type: string;
    size_bytes: number;
  }>;

  const files: Array<{
    fileId: string;
    storageName: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    base64Data: string;
  }> = [];

  let totalRawBytes = 0;
  for (const row of rows) {
    const cleanName = path.basename(row.storage_name);
    const activePath = path.resolve(UPLOADS_DIR, cleanName);
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
    if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) continue;
    const chosenPath = fs.existsSync(activePath) ? activePath : fs.existsSync(mirrorPath) ? mirrorPath : null;
    if (!chosenPath) continue;
    try {
      const buf = fs.readFileSync(chosenPath);
      if (buf.length > 18 * 1024 * 1024) continue;
      if (files.length > 0 && totalRawBytes + buf.length > 6 * 1024 * 1024) break;
      totalRawBytes += buf.length;
      const computedSha = crypto.createHash('sha256').update(buf).digest('hex');
      files.push({
        fileId: row.id,
        storageName: cleanName,
        originalName: row.original_name,
        mimeType: row.mime_type,
        sizeBytes: buf.length,
        sha256: computedSha,
        base64Data: buf.toString('base64'),
      });
    } catch {
      // Skip unreadable file without failing batch
    }
  }

  res.json({ ok: true, files });
});

