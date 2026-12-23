import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import {
  BACKUPS_DIR,
  MANIFEST_FILE_PATH,
  SCHEMA_VERSION,
  UPLOADS_BACKUP_DIR,
  UPLOADS_DIR,
  db,
  getBackupConfig,
  importAndRestoreSqliteBackupBuffer,
  listBackupManifestEntries,
  recordHealthEvent,
  updateBackupManifestRemoteStatus,
  writeSanitizedBackupManifestFile,
} from './db.ts';
import {
  GK_CMS_APP_FINGERPRINT,
  decryptBackupBuffer,
  encryptBackupBuffer,
  isEncryptedBackupBuffer,
} from './backupEncryption.ts';
import {
  createLiveDrSnapshotTempFile,
  ensureDisasterRecoveryTables,
  getDrOfflineDriveConfig,
  recordDrLog,
  updateDrOfflineDriveConfig,
  type DrOfflineDriveConfig,
} from './disasterRecovery.ts';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export const DRIVE_ROOT_FOLDER_NAME = 'M/s Gulshan Kumar Contract Management System — Backups';
const DRIVE_SUBFOLDER_DB = 'Database Backups';
const DRIVE_SUBFOLDER_DOCS = 'Uploaded Documents';
const DRIVE_SUBFOLDER_MANIFESTS = 'Manifests';
export const DRIVE_SUBFOLDER_OFFLINE_BUFFER = 'Offline Buffer (Auto-Cleared on HDD Sync)';

export interface DriveAuthContext {
  accessToken: string;
  authMode: 'interactive_admin' | 'headless_server';
  adminUserId?: number;
}

export interface DriveFolderIds {
  root_folder_name: string;
  root_folder_id: string | null;
  db_backups_folder_id: string | null;
  uploaded_documents_folder_id: string | null;
  manifests_folder_id: string | null;
  offline_buffer_folder_id?: string | null;
}

export interface DriveEnvironmentDiagnostics {
  environment: 'aistudio_preview' | 'localhost' | 'production';
  current_origin: string | null;
  configured_app_url: string | null;
  oauth_scope: string;
  firebase_auth_configured: boolean;
  firebase_auth_domain: string | null;
  firebase_project_id: string | null;
  oauth_client_id_configured: boolean;
  oauth_client_id_hint: string | null;
  headless_env_configured: boolean;
  headless_env_vars: {
    GOOGLE_DRIVE_CLIENT_ID: boolean;
    GOOGLE_DRIVE_CLIENT_SECRET: boolean;
    GOOGLE_DRIVE_REFRESH_TOKEN: boolean;
  };
  server_session_active: boolean;
  server_session_email: string | null;
  server_session_expires_at: string | null;
  required_authorized_javascript_origins: string[];
  last_local_backup: {
    filename: string;
    created_at: string;
    local_status: string;
    size_bytes: number;
  } | null;
  last_remote_upload: {
    filename: string;
    remote_status: string;
    remote_uploaded_at: string;
    remote_file_id: string;
    remote_error: string;
  } | null;
  preview_notes: string[];
}

export interface GoogleDriveStatusResult {
  connected: boolean;
  verified_with_google_api: boolean;
  auth_mode: 'interactive_admin' | 'headless_server' | 'not_connected';
  headless_configured: boolean;
  server_session_active: boolean;
  user_email: string | null;
  user_name: string | null;
  quota: {
    limit_bytes: number | null;
    usage_bytes: number | null;
    usage_in_drive_bytes: number | null;
    percent_used: number | null;
  } | null;
  folders: DriveFolderIds;
  diagnostics: DriveEnvironmentDiagnostics;
  error?: string;
  error_code?: string;
}

export interface GoogleDriveBackupItem {
  drive_file_id: string;
  name: string;
  size_bytes: number;
  md5_checksum: string;
  sha256?: string;
  encrypted?: boolean;
  schema_version?: number | null;
  created_at: string;
  modified_at: string;
}

class DriveApiHttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface AdminDriveSession {
  adminUserId: number;
  accessToken: string;
  userEmail: string | null;
  userName: string | null;
  connectedAt: number;
  expiresAt: number;
}

// Strictly in-memory server-side session map bound to Admin user ID (never written to SQLite, disk, or logs)
const adminDriveSessions = new Map<number, AdminDriveSession>();
let cachedHeadlessToken: { token: string; expiresAt: number } | null = null;

interface FirebaseAppletConfigShape {
  projectId?: string;
  authDomain?: string;
  apiKey?: string;
  oAuthClientId?: string;
}

function readFirebaseAppletConfigSafe(): FirebaseAppletConfigShape {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfigShape;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getValidAdminDriveSession(adminUserId?: number | null): AdminDriveSession | null {
  const now = Date.now();
  if (typeof adminUserId === 'number' && adminUserId > 0) {
    const sess = adminDriveSessions.get(adminUserId);
    if (!sess) return null;
    if (now >= sess.expiresAt) {
      adminDriveSessions.delete(adminUserId);
      return null;
    }
    return sess;
  }
  // For background scheduled backups: find any valid unexpired Admin session
  for (const [uid, sess] of adminDriveSessions.entries()) {
    if (now >= sess.expiresAt) {
      adminDriveSessions.delete(uid);
      continue;
    }
    return sess;
  }
  return null;
}

export function disconnectAdminDriveSession(adminUserId: number): void {
  adminDriveSessions.delete(adminUserId);
}

export function isHeadlessDriveConfigured(): boolean {
  // Server-side Google Drive client secret / refresh token background mode is intentionally disabled
  return false;
}

export function hasActiveGoogleDriveConnection(interactiveToken?: string | null, adminUserId?: number | null): boolean {
  const cleanInteractive = String(interactiveToken || '').trim();
  if (cleanInteractive.length >= 20) return true;
  if (getValidAdminDriveSession(adminUserId)) return true;
  return isHeadlessDriveConfigured();
}

export function getDriveDiagnostics(opts?: {
  origin?: string | null;
  host?: string | null;
  protocol?: string | null;
  adminUserId?: number | null;
}): DriveEnvironmentDiagnostics {
  const fbCfg = readFirebaseAppletConfigSafe();
  const rawOrigin = String(opts?.origin || '').trim();
  const host = String(opts?.host || '').trim();
  const proto = String(opts?.protocol || 'https').trim() || 'https';
  const derivedOrigin = rawOrigin || (host ? `${proto}://${host}` : null);
  const configuredAppUrl = process.env.APP_URL?.trim() || null;

  const inspectUrl = derivedOrigin || configuredAppUrl || '';
  let environment: 'aistudio_preview' | 'localhost' | 'production' = 'production';
  if (/ais-(dev|pre)-[a-z0-9-]+\.([a-z0-9-]+\.)?run\.app/i.test(inspectUrl)) {
    environment = 'aistudio_preview';
  } else if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(inspectUrl)) {
    environment = 'localhost';
  }

  const clientId = String(fbCfg.oAuthClientId || '').trim();
  const clientIdHint = clientId
    ? clientId.length > 26
      ? `${clientId.slice(0, 14)}...${clientId.slice(-18)}`
      : clientId
    : null;

  const session = getValidAdminDriveSession(opts?.adminUserId);

  let lastLocalBackup: DriveEnvironmentDiagnostics['last_local_backup'] = null;
  let lastRemoteUpload: DriveEnvironmentDiagnostics['last_remote_upload'] = null;
  try {
    const entries = listBackupManifestEntries(50);
    const localVerified = entries.find((e) => e.local_status === 'verified') || entries[0] || null;
    if (localVerified) {
      lastLocalBackup = {
        filename: localVerified.filename,
        created_at: localVerified.created_at,
        local_status: localVerified.local_status,
        size_bytes: localVerified.size_bytes,
      };
    }
    const remoteEntry = entries.find(
      (e) => e.remote_status && e.remote_status !== 'not_uploaded'
    );
    if (remoteEntry) {
      lastRemoteUpload = {
        filename: remoteEntry.filename,
        remote_status: remoteEntry.remote_status,
        remote_uploaded_at: remoteEntry.remote_uploaded_at || '',
        remote_file_id: remoteEntry.remote_file_id || '',
        remote_error: remoteEntry.remote_error || '',
      };
    }
  } catch {
    // non-fatal
  }

  const requiredOrigins = Array.from(
    new Set(
      [
        derivedOrigin,
        configuredAppUrl ? configuredAppUrl.replace(/\/+$/, '') : null,
        fbCfg.authDomain ? `https://${fbCfg.authDomain}` : null,
      ].filter((v): v is string => Boolean(v && v.startsWith('http')))
    )
  );

  const previewNotes: string[] = [];
  if (environment === 'aistudio_preview') {
    previewNotes.push(
      'Running in Google AI Studio Preview. Preview runs inside an embedded iframe on an ephemeral *.run.app origin.'
    );
    previewNotes.push(
      'If Google sign-in popup is blocked or fails with auth/unauthorized-domain, open the Preview URL in a separate browser tab and ensure this origin is listed in Firebase Auth Authorized Domains & Google Cloud OAuth Authorized JavaScript Origins.'
    );
    if (!isHeadlessDriveConfigured()) {
      previewNotes.push(
        'Server-side Google Drive refresh-token auto-upload is turned off. Backups are saved automatically to local SQLite and permanent Cloud SQL vault.'
      );
    }
  } else if (environment === 'localhost') {
    previewNotes.push(
      'Running on localhost.'
    );
  } else if (!isHeadlessDriveConfigured()) {
    previewNotes.push(
      'Server-side Google Drive refresh-token auto-upload is turned off. Backups are saved automatically to local SQLite and permanent Cloud SQL vault.'
    );
  }

  return {
    environment,
    current_origin: derivedOrigin,
    configured_app_url: configuredAppUrl,
    oauth_scope: DRIVE_SCOPE,
    firebase_auth_configured: Boolean(fbCfg.apiKey && fbCfg.authDomain && fbCfg.projectId),
    firebase_auth_domain: fbCfg.authDomain || null,
    firebase_project_id: fbCfg.projectId || null,
    oauth_client_id_configured: Boolean(clientId),
    oauth_client_id_hint: clientIdHint,
    headless_env_configured: false,
    headless_env_vars: {
      GOOGLE_DRIVE_CLIENT_ID: false,
      GOOGLE_DRIVE_CLIENT_SECRET: false,
      GOOGLE_DRIVE_REFRESH_TOKEN: false,
    },
    server_session_active: Boolean(session),
    server_session_email: session?.userEmail || null,
    server_session_expires_at: session ? new Date(session.expiresAt).toISOString() : null,
    required_authorized_javascript_origins: requiredOrigins,
    last_local_backup: lastLocalBackup,
    last_remote_upload: lastRemoteUpload,
    preview_notes: previewNotes,
  };
}

async function fetchWithRetry(url: string, init: RequestInit, maxAttempts = 3): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await fetch(url, init);
      if ((resp.status === 429 || resp.status >= 500) && attempt < maxAttempts) {
        const delayMs = 400 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        const delayMs = 400 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network error communicating with Google Drive API');
}

async function getHeadlessAccessToken(): Promise<string> {
  cachedHeadlessToken = null;
  throw new DriveApiHttpError(
    400,
    'HEADLESS_DISABLED',
    'Server-side Google Drive refresh-token auto-upload is disabled.'
  );
}

export async function resolveDriveAuth(
  interactiveToken?: string | null,
  adminUserId?: number | null
): Promise<DriveAuthContext | null> {
  const cleanInteractive = String(interactiveToken || '').trim();
  if (cleanInteractive.length >= 20) {
    return {
      accessToken: cleanInteractive,
      authMode: 'interactive_admin',
      adminUserId: typeof adminUserId === 'number' ? adminUserId : undefined,
    };
  }
  const session = getValidAdminDriveSession(adminUserId);
  if (session) {
    return {
      accessToken: session.accessToken,
      authMode: 'interactive_admin',
      adminUserId: session.adminUserId,
    };
  }
  if (isHeadlessDriveConfigured()) {
    const token = await getHeadlessAccessToken();
    return { accessToken: token, authMode: 'headless_server' };
  }
  return null;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function classifyDriveHttpError(status: number, rawBody: string): DriveApiHttpError {
  let apiMessage = '';
  let reason = '';
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    apiMessage = parsed.error?.message || '';
    reason = parsed.error?.errors?.[0]?.reason || '';
  } catch {
    apiMessage = rawBody.slice(0, 200);
  }

  if (status === 401) {
    return new DriveApiHttpError(
      401,
      'TOKEN_EXPIRED_OR_REVOKED',
      `Google Drive rejected the OAuth token (HTTP 401: ${apiMessage || 'Invalid or expired credentials'}). Please sign in with Google again.`
    );
  }
  if (status === 403) {
    const lower = `${reason} ${apiMessage}`.toLowerCase();
    if (lower.includes('accessnotconfigured') || lower.includes('has not been used in project') || lower.includes('disabled')) {
      return new DriveApiHttpError(
        403,
        'DRIVE_API_NOT_ENABLED',
        `Google Drive API is not enabled on the Google Cloud project (${apiMessage || 'accessNotConfigured'}). Enable "Google Drive API" in Google Cloud Console.`
      );
    }
    if (lower.includes('insufficientpermissions') || lower.includes('insufficient authentication scopes') || lower.includes('scope')) {
      return new DriveApiHttpError(
        403,
        'INSUFFICIENT_SCOPE',
        `Google account did not grant the required Google Drive file permission (${DRIVE_SCOPE}). Sign in again and check the Drive permission box on Google's consent screen.`
      );
    }
    return new DriveApiHttpError(
      403,
      'DRIVE_PERMISSION_DENIED',
      `Google Drive denied access (HTTP 403: ${apiMessage || reason || 'Forbidden'}).`
    );
  }

  return new DriveApiHttpError(
    status,
    'DRIVE_API_ERROR',
    `Google Drive API error (HTTP ${status}): ${apiMessage || 'Unexpected response'}`
  );
}

async function driveJson<T>(
  accessToken: string,
  url: string,
  init: RequestInit = {},
  onUnauthorized?: () => void
): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${accessToken}`);
  const resp = await fetchWithRetry(url, { ...init, headers });
  if (!resp.ok) {
    if (resp.status === 401 && onUnauthorized) {
      onUnauthorized();
    }
    const txt = await resp.text().catch(() => '');
    throw classifyDriveHttpError(resp.status, txt);
  }
  return (await resp.json()) as T;
}

async function findOrCreateFolder(accessToken: string, name: string, parentId?: string): Promise<string> {
  const qParts = [
    `mimeType = 'application/vnd.google-apps.folder'`,
    `name = '${escapeDriveQueryValue(name)}'`,
    'trashed = false',
  ];
  if (parentId) {
    qParts.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  }
  const searchUrl = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(qParts.join(' and '))}&fields=files(id,name)&pageSize=5`;
  const searchRes = await driveJson<{ files?: Array<{ id: string; name: string }> }>(accessToken, searchUrl);
  if (searchRes.files && searchRes.files.length > 0) {
    return searchRes.files[0].id;
  }

  const createBody: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) createBody.parents = [parentId];

  const created = await driveJson<{ id: string }>(accessToken, `${DRIVE_API_BASE}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(createBody),
  });
  return created.id;
}

export async function ensureDriveBackupFolders(accessToken: string): Promise<DriveFolderIds> {
  const rootId = await findOrCreateFolder(accessToken, DRIVE_ROOT_FOLDER_NAME);
  const [dbFolderId, docsFolderId, manifestsFolderId, offlineBufferFolderId] = await Promise.all([
    findOrCreateFolder(accessToken, DRIVE_SUBFOLDER_DB, rootId),
    findOrCreateFolder(accessToken, DRIVE_SUBFOLDER_DOCS, rootId),
    findOrCreateFolder(accessToken, DRIVE_SUBFOLDER_MANIFESTS, rootId),
    findOrCreateFolder(accessToken, DRIVE_SUBFOLDER_OFFLINE_BUFFER, rootId),
  ]);
  return {
    root_folder_name: DRIVE_ROOT_FOLDER_NAME,
    root_folder_id: rootId,
    db_backups_folder_id: dbFolderId,
    uploaded_documents_folder_id: docsFolderId,
    manifests_folder_id: manifestsFolderId,
    offline_buffer_folder_id: offlineBufferFolderId,
  };
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentType: string,
  fileBytes: Buffer
): { boundary: string; body: Uint8Array<ArrayBuffer> } {
  const boundary = `siteledger_${crypto.randomBytes(12).toString('hex')}`;
  const part1 = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
    'utf8'
  );
  const part3 = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const combined = Buffer.concat([part1, fileBytes, part3]);
  const ab = new ArrayBuffer(combined.byteLength);
  const bytes = new Uint8Array(ab);
  bytes.set(combined);
  return { boundary, body: bytes };
}

async function uploadBufferToDrive(opts: {
  accessToken: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  appProperties?: Record<string, string>;
  replaceExistingId?: string;
}): Promise<{ id: string; name: string; size: number; md5Checksum: string; createdTime: string; modifiedTime: string }> {
  const metadata: Record<string, unknown> = {
    name: opts.fileName,
    ...(opts.replaceExistingId ? {} : { parents: [opts.folderId] }),
    ...(opts.appProperties ? { appProperties: opts.appProperties } : {}),
  };
  const { boundary, body } = buildMultipartBody(metadata, opts.mimeType, opts.buffer);
  const url = opts.replaceExistingId
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(opts.replaceExistingId)}?uploadType=multipart&fields=id,name,size,md5Checksum,createdTime,modifiedTime`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,size,md5Checksum,createdTime,modifiedTime`;

  const res = await driveJson<{
    id: string;
    name: string;
    size?: string;
    md5Checksum?: string;
    createdTime?: string;
    modifiedTime?: string;
  }>(opts.accessToken, url, {
    method: opts.replaceExistingId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  return {
    id: res.id,
    name: res.name,
    size: Number(res.size || 0),
    md5Checksum: res.md5Checksum || '',
    createdTime: res.createdTime || new Date().toISOString(),
    modifiedTime: res.modifiedTime || new Date().toISOString(),
  };
}

export async function verifyAndStoreAdminDriveSession(opts: {
  adminUserId: number;
  accessToken: string;
  expiresInSeconds?: number;
  origin?: string | null;
  host?: string | null;
  protocol?: string | null;
}): Promise<GoogleDriveStatusResult> {
  const token = String(opts.accessToken || '').trim();
  if (token.length < 20) {
    throw new DriveApiHttpError(
      400,
      'MISSING_ACCESS_TOKEN',
      'No valid Google Drive OAuth access token was received. Please complete Google sign-in and grant Drive access.'
    );
  }

  // Real Google Drive API verification BEFORE storing or claiming Connected
  const about = await driveJson<{
    user?: { displayName?: string; emailAddress?: string };
    storageQuota?: { limit?: string; usage?: string; usageInDrive?: string };
  }>(token, `${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive)`);

  const folders = await ensureDriveBackupFolders(token);
  const ttlMs = Math.max(300, Math.min(3500, Number(opts.expiresInSeconds || 3300))) * 1000;
  const now = Date.now();

  adminDriveSessions.set(opts.adminUserId, {
    adminUserId: opts.adminUserId,
    accessToken: token,
    userEmail: about.user?.emailAddress || null,
    userName: about.user?.displayName || null,
    connectedAt: now,
    expiresAt: now + ttlMs,
  });

  const limitBytes = about.storageQuota?.limit ? Number(about.storageQuota.limit) : null;
  const usageBytes = about.storageQuota?.usage ? Number(about.storageQuota.usage) : null;
  const usageInDriveBytes = about.storageQuota?.usageInDrive ? Number(about.storageQuota.usageInDrive) : null;
  const percentUsed =
    limitBytes && limitBytes > 0 && usageBytes !== null ? Math.round((usageBytes / limitBytes) * 1000) / 10 : null;

  return {
    connected: true,
    verified_with_google_api: true,
    auth_mode: 'interactive_admin',
    headless_configured: isHeadlessDriveConfigured(),
    server_session_active: true,
    user_email: about.user?.emailAddress || null,
    user_name: about.user?.displayName || null,
    quota: {
      limit_bytes: limitBytes,
      usage_bytes: usageBytes,
      usage_in_drive_bytes: usageInDriveBytes,
      percent_used: percentUsed,
    },
    folders,
    diagnostics: getDriveDiagnostics({
      origin: opts.origin,
      host: opts.host,
      protocol: opts.protocol,
      adminUserId: opts.adminUserId,
    }),
  };
}

export async function getGoogleDriveStatus(
  interactiveToken?: string | null,
  opts?: {
    adminUserId?: number | null;
    origin?: string | null;
    host?: string | null;
    protocol?: string | null;
  }
): Promise<GoogleDriveStatusResult> {
  const headlessConfigured = isHeadlessDriveConfigured();
  const emptyFolders: DriveFolderIds = {
    root_folder_name: DRIVE_ROOT_FOLDER_NAME,
    root_folder_id: null,
    db_backups_folder_id: null,
    uploaded_documents_folder_id: null,
    manifests_folder_id: null,
  };
  const buildDiag = () =>
    getDriveDiagnostics({
      origin: opts?.origin,
      host: opts?.host,
      protocol: opts?.protocol,
      adminUserId: opts?.adminUserId,
    });

  let auth: DriveAuthContext | null = null;
  try {
    auth = await resolveDriveAuth(interactiveToken, opts?.adminUserId);
  } catch (err) {
    const code = err instanceof DriveApiHttpError ? err.code : 'AUTH_FAILED';
    return {
      connected: false,
      verified_with_google_api: false,
      auth_mode: 'not_connected',
      headless_configured: headlessConfigured,
      server_session_active: false,
      user_email: null,
      user_name: null,
      quota: null,
      folders: emptyFolders,
      diagnostics: buildDiag(),
      error: err instanceof Error ? err.message : 'Unable to resolve Google Drive credentials',
      error_code: code,
    };
  }

  if (!auth) {
    return {
      connected: false,
      verified_with_google_api: false,
      auth_mode: 'not_connected',
      headless_configured: headlessConfigured,
      server_session_active: false,
      user_email: null,
      user_name: null,
      quota: null,
      folders: emptyFolders,
      diagnostics: buildDiag(),
    };
  }

  try {
    const evictIfUnauthorized = () => {
      if (auth?.authMode === 'interactive_admin' && auth.adminUserId) {
        adminDriveSessions.delete(auth.adminUserId);
      } else if (auth?.authMode === 'headless_server') {
        cachedHeadlessToken = null;
      }
    };

    const about = await driveJson<{
      user?: { displayName?: string; emailAddress?: string };
      storageQuota?: { limit?: string; usage?: string; usageInDrive?: string };
    }>(
      auth.accessToken,
      `${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress),storageQuota(limit,usage,usageInDrive)`,
      {},
      evictIfUnauthorized
    );

    const folders = await ensureDriveBackupFolders(auth.accessToken);
    const limitBytes = about.storageQuota?.limit ? Number(about.storageQuota.limit) : null;
    const usageBytes = about.storageQuota?.usage ? Number(about.storageQuota.usage) : null;
    const usageInDriveBytes = about.storageQuota?.usageInDrive ? Number(about.storageQuota.usageInDrive) : null;
    const percentUsed =
      limitBytes && limitBytes > 0 && usageBytes !== null ? Math.round((usageBytes / limitBytes) * 1000) / 10 : null;

    // Refresh server-side verified Admin session when an explicit valid header token succeeds
    if (auth.authMode === 'interactive_admin' && opts?.adminUserId && String(interactiveToken || '').trim().length >= 20) {
      const existing = adminDriveSessions.get(opts.adminUserId);
      if (!existing || existing.accessToken !== auth.accessToken) {
        const now = Date.now();
        adminDriveSessions.set(opts.adminUserId, {
          adminUserId: opts.adminUserId,
          accessToken: auth.accessToken,
          userEmail: about.user?.emailAddress || null,
          userName: about.user?.displayName || null,
          connectedAt: now,
          expiresAt: now + 3300 * 1000,
        });
      }
    }

    return {
      connected: true,
      verified_with_google_api: true,
      auth_mode: auth.authMode,
      headless_configured: headlessConfigured,
      server_session_active: Boolean(getValidAdminDriveSession(opts?.adminUserId)),
      user_email: about.user?.emailAddress || null,
      user_name: about.user?.displayName || null,
      quota: {
        limit_bytes: limitBytes,
        usage_bytes: usageBytes,
        usage_in_drive_bytes: usageInDriveBytes,
        percent_used: percentUsed,
      },
      folders,
      diagnostics: buildDiag(),
    };
  } catch (err) {
    const code = err instanceof DriveApiHttpError ? err.code : 'DRIVE_API_ERROR';
    return {
      connected: false,
      verified_with_google_api: false,
      auth_mode: 'not_connected',
      headless_configured: headlessConfigured,
      server_session_active: Boolean(getValidAdminDriveSession(opts?.adminUserId)),
      user_email: null,
      user_name: null,
      quota: null,
      folders: emptyFolders,
      diagnostics: buildDiag(),
      error: err instanceof Error ? err.message : 'Google Drive connection check failed',
      error_code: code,
    };
  }
}

export async function listGoogleDriveBackups(
  interactiveToken?: string | null,
  adminUserId?: number | null
): Promise<{
  folder_id: string;
  folder_name: string;
  files: GoogleDriveBackupItem[];
}> {
  const auth = await resolveDriveAuth(interactiveToken, adminUserId);
  if (!auth) {
    throw new Error('Google Drive is not connected. Connect your Google account first.');
  }
  const folders = await ensureDriveBackupFolders(auth.accessToken);
  const folderId = folders.db_backups_folder_id!;
  const q = `'${escapeDriveQueryValue(folderId)}' in parents and trashed = false`;
  const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,md5Checksum,createdTime,modifiedTime,appProperties)&orderBy=createdTime desc&pageSize=100`;
  const res = await driveJson<{
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      md5Checksum?: string;
      createdTime?: string;
      modifiedTime?: string;
      appProperties?: Record<string, string>;
    }>;
  }>(auth.accessToken, url, {}, () => {
    if (auth.adminUserId) adminDriveSessions.delete(auth.adminUserId);
  });

  const files: GoogleDriveBackupItem[] = (res.files || [])
    .filter((f) => f.name.endsWith('.db') || f.name.endsWith('.db.gkenc'))
    .map((f) => ({
      drive_file_id: f.id,
      name: f.name,
      size_bytes: Number(f.size || 0),
      md5_checksum: f.md5Checksum || '',
      sha256: f.appProperties?.plain_sha256 || f.appProperties?.sha256 || undefined,
      encrypted: f.name.endsWith('.gkenc') || f.appProperties?.encrypted === 'aes-256-gcm',
      schema_version: f.appProperties?.schema_version ? Number(f.appProperties.schema_version) : null,
      created_at: f.createdTime || '',
      modified_at: f.modifiedTime || '',
    }));

  return {
    folder_id: folderId,
    folder_name: `${DRIVE_ROOT_FOLDER_NAME} / ${DRIVE_SUBFOLDER_DB}`,
    files,
  };
}

async function uploadSanitizedManifestToDrive(accessToken: string, manifestsFolderId: string): Promise<void> {
  try {
    writeSanitizedBackupManifestFile();
    if (!fs.existsSync(MANIFEST_FILE_PATH)) return;
    const buf = fs.readFileSync(MANIFEST_FILE_PATH);
    const q = `'${escapeDriveQueryValue(manifestsFolderId)}' in parents and name = 'manifest.json' and trashed = false`;
    const found = await driveJson<{ files?: Array<{ id: string }> }>(
      accessToken,
      `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`
    );
    await uploadBufferToDrive({
      accessToken,
      folderId: manifestsFolderId,
      fileName: 'manifest.json',
      mimeType: 'application/json',
      buffer: buf,
      replaceExistingId: found.files?.[0]?.id,
    });
  } catch {
    // Non-fatal: manifest upload failure should not invalidate an already-verified DB backup upload
  }
}

export async function uploadLocalBackupToGoogleDrive(
  filename: string,
  interactiveToken?: string | null,
  adminUserId?: number | null
): Promise<{
  drive_file_id: string;
  folder_id: string;
  checksum_verified: boolean;
  already_uploaded: boolean;
  size_bytes: number;
  md5_checksum: string;
}> {
  const clean = path.basename(filename);
  if (!clean.endsWith('.db') || clean !== filename) {
    throw new Error('Invalid SQLite backup filename');
  }
  const fullPath = path.resolve(BACKUPS_DIR, clean);
  if (!fullPath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(fullPath)) {
    throw new Error('Local backup file not found');
  }

  const auth = await resolveDriveAuth(interactiveToken, adminUserId);
  if (!auth) {
    updateBackupManifestRemoteStatus(clean, {
      remote_status: 'upload_failed',
      remote_provider: 'google_drive',
      remote_error: 'Google Drive is not connected',
    });
    throw new Error('Google Drive is not connected. Click "Sign in with Google · Connect Drive Backup" first.');
  }

  const plainBuf = fs.readFileSync(fullPath);
  const plainSha256 = crypto.createHash('sha256').update(plainBuf).digest('hex');
  const manifestRow = db
    .prepare(`SELECT schema_version FROM backup_manifest WHERE filename = ? LIMIT 1`)
    .get(clean) as { schema_version?: number } | undefined;
  const schemaVer = Number(manifestRow?.schema_version || SCHEMA_VERSION);

  // Encrypt database backup at rest with AES-256-GCM before uploading to Google Drive
  // (encryption key is strictly stored separately on server and never inside Drive)
  const { encryptedBuffer, encryptedSha256 } = encryptBackupBuffer(plainBuf, {
    filename: clean,
    schemaVersion: schemaVer,
  });
  const driveFileName = `${clean}.gkenc`;
  const uploadMd5 = crypto.createHash('md5').update(encryptedBuffer).digest('hex');

  try {
    const folders = await ensureDriveBackupFolders(auth.accessToken);
    const dbFolderId = folders.db_backups_folder_id!;

    // Duplicate-upload protection: check if a verified copy of this exact plaintext SHA-256 already exists in Drive
    const dupQuery = `'${escapeDriveQueryValue(dbFolderId)}' in parents and (name = '${escapeDriveQueryValue(driveFileName)}' or name = '${escapeDriveQueryValue(clean)}') and trashed = false`;
    const existingRes = await driveJson<{
      files?: Array<{ id: string; md5Checksum?: string; size?: string; appProperties?: Record<string, string> }>;
    }>(
      auth.accessToken,
      `${DRIVE_API_BASE}/files?q=${encodeURIComponent(dupQuery)}&fields=files(id,md5Checksum,size,appProperties)&pageSize=5`
    );
    const exactDuplicate = (existingRes.files || []).find(
      (f) =>
        (f.appProperties?.plain_sha256 && f.appProperties.plain_sha256 === plainSha256) ||
        (f.appProperties?.sha256 && f.appProperties.sha256 === plainSha256)
    );
    if (exactDuplicate) {
      updateBackupManifestRemoteStatus(clean, {
        remote_status: 'uploaded_verified',
        remote_provider: 'google_drive',
        remote_file_id: exactDuplicate.id,
        remote_folder_id: dbFolderId,
        remote_md5: exactDuplicate.md5Checksum || uploadMd5,
        remote_uploaded_at: new Date().toISOString(),
        remote_error: '',
      });
      await uploadSanitizedManifestToDrive(auth.accessToken, folders.manifests_folder_id!);
      return {
        drive_file_id: exactDuplicate.id,
        folder_id: dbFolderId,
        checksum_verified: true,
        already_uploaded: true,
        size_bytes: Number(exactDuplicate.size || encryptedBuffer.length),
        md5_checksum: exactDuplicate.md5Checksum || uploadMd5,
      };
    }

    const uploaded = await uploadBufferToDrive({
      accessToken: auth.accessToken,
      folderId: dbFolderId,
      fileName: driveFileName,
      mimeType: 'application/octet-stream',
      buffer: encryptedBuffer,
      appProperties: {
        plain_sha256: plainSha256,
        enc_sha256: encryptedSha256,
        sha256: plainSha256,
        encrypted: 'aes-256-gcm',
        app_id: GK_CMS_APP_FINGERPRINT,
        schema_version: String(schemaVer),
        source: 'siteledger_verified_encrypted_backup',
      },
    });

    const sizeMatches = uploaded.size === encryptedBuffer.length;
    const md5Matches = Boolean(uploaded.md5Checksum) && uploaded.md5Checksum.toLowerCase() === uploadMd5.toLowerCase();
    if (!sizeMatches || (uploaded.md5Checksum && !md5Matches)) {
      throw new Error(
        `Uploaded encrypted Drive backup verification mismatch (size ${uploaded.size}/${encryptedBuffer.length}, md5 match=${md5Matches})`
      );
    }

    updateBackupManifestRemoteStatus(clean, {
      remote_status: 'uploaded_verified',
      remote_provider: 'google_drive',
      remote_file_id: uploaded.id,
      remote_folder_id: dbFolderId,
      remote_md5: uploaded.md5Checksum || uploadMd5,
      remote_uploaded_at: new Date().toISOString(),
      remote_error: '',
    });
    try {
      db.prepare(
        `UPDATE backup_manifest SET is_encrypted = 1, encryption_algo = 'aes-256-gcm', app_fingerprint = ? WHERE filename = ?`
      ).run(GK_CMS_APP_FINGERPRINT, clean);
    } catch {
      // non-fatal
    }

    await uploadSanitizedManifestToDrive(auth.accessToken, folders.manifests_folder_id!);

    return {
      drive_file_id: uploaded.id,
      folder_id: dbFolderId,
      checksum_verified: md5Matches || sizeMatches,
      already_uploaded: false,
      size_bytes: encryptedBuffer.length,
      md5_checksum: uploaded.md5Checksum || uploadMd5,
    };
  } catch (err) {
    if (err instanceof DriveApiHttpError && err.status === 401 && auth.adminUserId) {
      adminDriveSessions.delete(auth.adminUserId);
    }
    const msg = err instanceof Error ? err.message : 'Google Drive upload failed';
    updateBackupManifestRemoteStatus(clean, {
      remote_status: 'upload_failed',
      remote_provider: 'google_drive',
      remote_error: msg,
    });
    recordHealthEvent('warning', 'backup', `Google Drive backup upload failed for ${clean}: ${msg}`);
    throw err;
  }
}

export async function autoUploadScheduledBackupToDriveIfConfigured(filename: string): Promise<void> {
  // When Offline-Only Drive Buffer mode is enabled, keep Google Drive 100% free while PC Hard Disk is online
  try {
    const offlineCfg = getDrOfflineDriveConfig();
    if (offlineCfg.enabled) {
      return;
    }
  } catch {
    // ignore if DR tables not initialized
  }
  const cfg = getBackupConfig();
  if (!cfg.auto_upload_drive) {
    return;
  }
  if (!isHeadlessDriveConfigured() && !getValidAdminDriveSession(null)) {
    return;
  }
  try {
    await uploadLocalBackupToGoogleDrive(filename, null, null);
  } catch {
    // Error is already recorded in backup_manifest and system_health_events
  }
}

export async function syncUploadedDocumentsToGoogleDrive(
  interactiveToken?: string | null,
  adminUserId?: number | null
): Promise<{
  total_active_documents: number;
  already_synced: number;
  newly_uploaded: number;
  failed: number;
  errors: Array<{ file_id: string; original_name: string; error: string }>;
}> {
  const auth = await resolveDriveAuth(interactiveToken, adminUserId);
  if (!auth) {
    throw new Error('Google Drive is not connected. Click "Sign in with Google · Connect Drive Backup" first.');
  }

  const folders = await ensureDriveBackupFolders(auth.accessToken);
  const docsFolderId = folders.uploaded_documents_folder_id!;

  const rows = db
    .prepare(
      `SELECT f.id, f.original_name, f.storage_name, f.mime_type, f.module,
              f.drive_file_id, f.drive_md5,
              COALESCE(l.name, 'Head Office') as location_name
       FROM files f
       LEFT JOIN locations l ON l.id = f.location_id
       WHERE COALESCE(f.is_deleted, 0) = 0
       ORDER BY f.uploaded_at DESC`
    )
    .all() as Array<{
    id: string;
    original_name: string;
    storage_name: string;
    mime_type: string;
    module: string;
    drive_file_id: string;
    drive_md5: string;
    location_name: string;
  }>;

  let alreadySynced = 0;
  let newlyUploaded = 0;
  let failed = 0;
  const errors: Array<{ file_id: string; original_name: string; error: string }> = [];

  const updateStmt = db.prepare(
    `UPDATE files SET drive_file_id = ?, drive_md5 = ?, drive_synced_at = ?, drive_sync_status = ? WHERE id = ?`
  );
  const upsertMappingStmt = db.prepare(
    `INSERT INTO drive_file_mappings (file_id, drive_file_id, drive_folder_path, sha256, md5, size_bytes, verified, synced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(file_id) DO UPDATE SET
       drive_file_id = excluded.drive_file_id,
       drive_folder_path = excluded.drive_folder_path,
       sha256 = excluded.sha256,
       md5 = excluded.md5,
       size_bytes = excluded.size_bytes,
       verified = 1,
       synced_at = excluded.synced_at,
       updated_at = excluded.updated_at`
  );

  // Cache organized folder IDs: Uploaded Documents / <Location> / <Category>
  const folderCache = new Map<string, string>();
  const resolveOrganizedFolder = async (locationName: string, moduleName: string): Promise<{ folderId: string; folderPath: string }> => {
    const cleanLoc = (locationName || 'Head Office').replace(/[/\\:*?"<>|]/g, '_').trim().slice(0, 60) || 'Head Office';
    const cleanCat = (moduleName || 'general').replace(/[/\\:*?"<>|]/g, '_').trim().slice(0, 48) || 'general';
    const cacheKey = `${cleanLoc}::${cleanCat}`;
    const existing = folderCache.get(cacheKey);
    if (existing) {
      return { folderId: existing, folderPath: `${DRIVE_SUBFOLDER_DOCS}/${cleanLoc}/${cleanCat}` };
    }
    let locFolderId = folderCache.get(`LOC::${cleanLoc}`);
    if (!locFolderId) {
      locFolderId = await findOrCreateFolder(auth.accessToken, cleanLoc, docsFolderId);
      folderCache.set(`LOC::${cleanLoc}`, locFolderId);
    }
    const catFolderId = await findOrCreateFolder(auth.accessToken, cleanCat, locFolderId);
    folderCache.set(cacheKey, catFolderId);
    return { folderId: catFolderId, folderPath: `${DRIVE_SUBFOLDER_DOCS}/${cleanLoc}/${cleanCat}` };
  };

  for (const row of rows) {
    const cleanStorage = path.basename(row.storage_name || '');
    if (!cleanStorage) continue;

    const activePath = path.resolve(UPLOADS_DIR, cleanStorage);
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanStorage);
    const diskPath =
      activePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(activePath)
        ? activePath
        : mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep) && fs.existsSync(mirrorPath)
        ? mirrorPath
        : null;

    if (!diskPath) {
      failed++;
      errors.push({ file_id: row.id, original_name: row.original_name, error: 'Missing on local disk and mirror' });
      continue;
    }

    const buf = fs.readFileSync(diskPath);
    const md5 = crypto.createHash('md5').update(buf).digest('hex');
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

    if (row.drive_file_id && row.drive_md5 && row.drive_md5.toLowerCase() === md5.toLowerCase()) {
      alreadySynced++;
      try {
        const nowIso = new Date().toISOString();
        upsertMappingStmt.run(
          row.id,
          row.drive_file_id,
          `${DRIVE_SUBFOLDER_DOCS}/${row.location_name || 'Head Office'}/${row.module || 'general'}`,
          sha256,
          md5,
          buf.length,
          nowIso,
          nowIso
        );
      } catch {
        // non-fatal
      }
      continue;
    }

    try {
      const { folderId: targetFolderId, folderPath } = await resolveOrganizedFolder(row.location_name, row.module);
      const safeName = `${row.id.slice(0, 8)}_${row.original_name.replace(/[^\w.\- ()]/g, '_')}`;
      const uploaded = await uploadBufferToDrive({
        accessToken: auth.accessToken,
        folderId: targetFolderId,
        fileName: safeName,
        mimeType: row.mime_type || 'application/octet-stream',
        buffer: buf,
        appProperties: {
          siteledger_file_id: row.id,
          app_id: GK_CMS_APP_FINGERPRINT,
          sha256,
          original_name: row.original_name.slice(0, 100),
        },
      });
      // Verify upload size & checksum before recording verified mapping (never mark verified blindly)
      if (uploaded.size > 0 && uploaded.size !== buf.length) {
        throw new Error(`Drive upload size mismatch (${uploaded.size}/${buf.length} bytes)`);
      }
      if (uploaded.md5Checksum && uploaded.md5Checksum.toLowerCase() !== md5.toLowerCase()) {
        throw new Error('Drive upload MD5 checksum mismatch');
      }
      const nowIso = new Date().toISOString();
      updateStmt.run(uploaded.id, uploaded.md5Checksum || md5, nowIso, 'synced', row.id);
      upsertMappingStmt.run(row.id, uploaded.id, folderPath, sha256, uploaded.md5Checksum || md5, buf.length, nowIso, nowIso);
      newlyUploaded++;
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : 'Upload failed';
      updateStmt.run(row.drive_file_id || '', row.drive_md5 || '', new Date().toISOString(), 'failed', row.id);
      errors.push({ file_id: row.id, original_name: row.original_name, error: msg });
    }
  }

  return {
    total_active_documents: rows.length,
    already_synced: alreadySynced,
    newly_uploaded: newlyUploaded,
    failed,
    errors,
  };
}

async function downloadDriveFileBuffer(
  accessToken: string,
  driveFileId: string
): Promise<{ name: string; buffer: Buffer; md5Checksum: string }> {
  const meta = await driveJson<{ id: string; name: string; md5Checksum?: string; size?: string }>(
    accessToken,
    `${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?fields=id,name,md5Checksum,size`
  );
  const resp = await fetchWithRetry(`${DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok) {
    throw new Error(`Failed to download Google Drive backup (${resp.status})`);
  }
  const ab = await resp.arrayBuffer();
  const buffer = Buffer.from(ab);
  if (meta.md5Checksum) {
    const actualMd5 = crypto.createHash('md5').update(buffer).digest('hex');
    if (actualMd5.toLowerCase() !== meta.md5Checksum.toLowerCase()) {
      throw new Error('Downloaded Google Drive backup failed MD5 checksum verification');
    }
  }
  return { name: meta.name, buffer, md5Checksum: meta.md5Checksum || '' };
}

export async function testRestoreFromGoogleDrive(
  driveFileId: string,
  interactiveToken?: string | null,
  adminUserId?: number | null
): Promise<{
  filename: string;
  passed: boolean;
  integrity: string;
  sha256: string;
  size_bytes: number;
  active_admin_count: number;
  table_count: number;
  total_rows: number;
  warnings: string[];
  tested_at: string;
}> {
  const auth = await resolveDriveAuth(interactiveToken, adminUserId);
  if (!auth) {
    throw new Error('Google Drive is not connected');
  }
  const { name, buffer: rawBuffer } = await downloadDriveFileBuffer(auth.accessToken, driveFileId);
  let plainBuffer = rawBuffer;
  if (isEncryptedBackupBuffer(rawBuffer)) {
    const decrypted = decryptBackupBuffer(rawBuffer);
    plainBuffer = decrypted.plainBuffer;
  }
  const sha256 = crypto.createHash('sha256').update(plainBuffer).digest('hex');
  const tmpPath = path.join(os.tmpdir(), `siteledger_drive_test_${crypto.randomBytes(8).toString('hex')}.db`);

  try {
    fs.writeFileSync(tmpPath, plainBuffer);
    const warnings: string[] = [];
    const testDb = new Database(tmpPath, { readonly: true });
    let integrity = 'error';
    let tableCount = 0;
    let totalRows = 0;
    let activeAdminCount = 0;

    try {
      const checkRow = testDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      integrity = checkRow?.integrity_check || 'error';
      const tables = testDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>;
      tableCount = tables.length;

      for (const t of tables) {
        try {
          const r = testDb.prepare(`SELECT COUNT(*) as c FROM "${t.name.replace(/"/g, '""')}"`).get() as { c: number };
          totalRows += Number(r?.c || 0);
        } catch {
          warnings.push(`Could not count rows in table ${t.name}`);
        }
      }

      try {
        const adm = testDb
          .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1`)
          .get() as { c: number };
        activeAdminCount = Number(adm?.c || 0);
      } catch {
        warnings.push('Users table missing or unreadable');
      }

      if (activeAdminCount === 0) {
        warnings.push('No active Admin account detected in this Google Drive backup');
      }
      if (integrity !== 'ok') {
        warnings.push(`SQLite integrity check returned: ${integrity}`);
      }
    } finally {
      testDb.close();
    }

    const passed = integrity === 'ok' && activeAdminCount > 0 && tableCount >= 10;
    const testedAt = new Date().toISOString();
    try {
      db.prepare(
        `UPDATE backup_manifest SET last_restore_tested_at = ?, last_restore_test_status = ? WHERE filename = ? OR remote_file_id = ?`
      ).run(testedAt, passed ? 'passed' : 'warning', name.replace(/\.gkenc$/i, ''), driveFileId);
    } catch {
      // non-fatal
    }

    return {
      filename: name,
      passed,
      integrity,
      sha256,
      size_bytes: plainBuffer.length,
      active_admin_count: activeAdminCount,
      table_count: tableCount,
      total_rows: totalRows,
      warnings,
      tested_at: testedAt,
    };
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // non-fatal cleanup
    }
  }
}

export async function safeRestoreFromGoogleDrive(
  driveFileId: string,
  interactiveToken?: string | null,
  adminUserId?: number | null
) {
  const auth = await resolveDriveAuth(interactiveToken, adminUserId);
  if (!auth) {
    throw new Error('Google Drive is not connected');
  }
  const { name, buffer } = await downloadDriveFileBuffer(auth.accessToken, driveFileId);
  const normalizedName = name.endsWith('.db') || name.endsWith('.gkenc') ? name : `${name}.db`;
  return importAndRestoreSqliteBackupBuffer(buffer, normalizedName);
}

// ============================================================================
// OFFLINE-ONLY GOOGLE DRIVE SAFETY BUFFER (ahmedcsc940@gmail.com)
// - Stores encrypted backups ONLY while PC Hard Disk is offline/disconnected
// - Keeps Google Drive 100% free when PC Hard Disk is online
// - Deletes temporary buffer files automatically after verified Hard Disk sync
// ============================================================================

export interface OfflineDriveBufferItem {
  drive_file_id: string;
  name: string;
  size_bytes: number;
  created_at: string;
  role: string;
  seq_id: number;
}

export interface OfflineDriveBufferStatusResult {
  ok: boolean;
  config: DrOfflineDriveConfig;
  hdd_online: boolean;
  hdd_offline: boolean;
  pending_count: number;
  latest_seq_id: number;
  last_verified_checkpoint_seq: number;
  last_verified_checkpoint_at: string | null;
  drive_connected: boolean;
  connected_email: string | null;
  email_matches_target: boolean;
  buffer_folder_name: string;
  buffer_files_count: number;
  buffer_total_bytes: number;
  buffer_files: OfflineDriveBufferItem[];
  effective_mode:
    | 'disabled'
    | 'idle_hdd_online_drive_free'
    | 'buffering_hdd_offline'
    | 'ready_to_free_drive'
    | 'drive_disconnected';
}

function inspectHddQueueAndAgentState(hddOnlineHint?: boolean): {
  hddOnline: boolean;
  hddOffline: boolean;
  pendingCount: number;
  latestSeqId: number;
  lastCheckpointSeq: number;
  lastCheckpointAt: string | null;
} {
  ensureDisasterRecoveryTables();
  const pendingAgg = db
    .prepare(
      `SELECT COUNT(*) as pending_count
       FROM dr_backup_queue
       WHERE status = 'pending'`
    )
    .get() as { pending_count: number };
  const maxSeqRow = db
    .prepare(`SELECT COALESCE(MAX(seq_id), 0) as max_seq FROM dr_backup_queue`)
    .get() as { max_seq: number };
  const latestCp = db
    .prepare(`SELECT seq_id, created_at FROM dr_checkpoints ORDER BY id DESC LIMIT 1`)
    .get() as { seq_id: number; created_at: string } | undefined;

  const activeAgents = db
    .prepare(`SELECT last_seen_at, last_verified_at FROM dr_sync_agents WHERE is_active = 1`)
    .all() as Array<{ last_seen_at: string | null; last_verified_at: string | null }>;

  const nowMs = Date.now();
  const anyAgentOnlineRecently = activeAgents.some((a) => {
    const seenMs = a.last_seen_at ? new Date(a.last_seen_at).getTime() : 0;
    const verMs = a.last_verified_at ? new Date(a.last_verified_at).getTime() : 0;
    return Math.max(seenMs, verMs) > nowMs - 2 * 60 * 1000;
  });

  const pendingCount = Number(pendingAgg.pending_count || 0);
  const latestSeqId = Number(maxSeqRow.max_seq || 0);

  let hddOnline = false;
  if (hddOnlineHint === true) {
    hddOnline = true;
  } else if (hddOnlineHint === false) {
    hddOnline = anyAgentOnlineRecently && pendingCount === 0;
  } else {
    hddOnline = anyAgentOnlineRecently;
  }

  return {
    hddOnline,
    hddOffline: !hddOnline,
    pendingCount,
    latestSeqId,
    lastCheckpointSeq: Number(latestCp?.seq_id || 0),
    lastCheckpointAt: latestCp?.created_at || null,
  };
}

async function listOfflineBufferDriveFiles(
  accessToken: string,
  bufferFolderId: string
): Promise<OfflineDriveBufferItem[]> {
  const q = `'${escapeDriveQueryValue(bufferFolderId)}' in parents and trashed = false`;
  const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,size,createdTime,appProperties)&orderBy=createdTime desc&pageSize=100`;
  const res = await driveJson<{
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      createdTime?: string;
      appProperties?: Record<string, string>;
    }>;
  }>(accessToken, url);

  return (res.files || []).map((f) => ({
    drive_file_id: f.id,
    name: f.name,
    size_bytes: Number(f.size || 0),
    created_at: f.createdTime || '',
    role: f.appProperties?.gk_role || 'offline_hdd_buffer',
    seq_id: Number(f.appProperties?.seq_id || 0),
  }));
}

async function deleteDriveFilePermanently(accessToken: string, fileId: string): Promise<void> {
  const resp = await fetchWithRetry(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!resp.ok && resp.status !== 404) {
    const txt = await resp.text().catch(() => '');
    throw classifyDriveHttpError(resp.status, txt);
  }
}

export async function getOfflineDriveBufferStatus(opts: {
  interactiveToken?: string | null;
  adminUserId?: number | null;
  hddOnlineHint?: boolean;
} = {}): Promise<OfflineDriveBufferStatusResult> {
  const cfg = getDrOfflineDriveConfig();
  const hddState = inspectHddQueueAndAgentState(opts?.hddOnlineHint);

  let driveConnected = false;
  let connectedEmail: string | null = null;
  let bufferFiles: OfflineDriveBufferItem[] = [];

  try {
    const auth = await resolveDriveAuth(opts.interactiveToken, opts.adminUserId);
    if (auth) {
      const about = await driveJson<{ user?: { emailAddress?: string } }>(
        auth.accessToken,
        `${DRIVE_API_BASE}/about?fields=user(emailAddress)`,
        {},
        () => {
          if (auth.adminUserId) adminDriveSessions.delete(auth.adminUserId);
        }
      );
      connectedEmail = about.user?.emailAddress || null;
      driveConnected = true;

      const folders = await ensureDriveBackupFolders(auth.accessToken);
      if (folders.offline_buffer_folder_id) {
        bufferFiles = await listOfflineBufferDriveFiles(auth.accessToken, folders.offline_buffer_folder_id);
      }

      if (opts.adminUserId && String(opts.interactiveToken || '').trim().length >= 20) {
        const now = Date.now();
        adminDriveSessions.set(opts.adminUserId, {
          adminUserId: opts.adminUserId,
          accessToken: auth.accessToken,
          userEmail: connectedEmail,
          userName: connectedEmail,
          connectedAt: now,
          expiresAt: now + 3300 * 1000,
        });
      }
    }
  } catch {
    driveConnected = false;
  }

  const emailMatchesTarget = Boolean(
    connectedEmail && connectedEmail.trim().toLowerCase() === cfg.target_email.trim().toLowerCase()
  );
  const bufferTotalBytes = bufferFiles.reduce((acc, f) => acc + Number(f.size_bytes || 0), 0);

  let effectiveMode: OfflineDriveBufferStatusResult['effective_mode'] = 'idle_hdd_online_drive_free';
  if (!cfg.enabled) {
    effectiveMode = 'disabled';
  } else if (bufferFiles.length > 0 && hddState.hddOnline && hddState.pendingCount === 0) {
    effectiveMode = 'ready_to_free_drive';
  } else if (!driveConnected) {
    effectiveMode = 'drive_disconnected';
  } else if (hddState.hddOffline && (hddState.pendingCount > 0 || bufferFiles.length > 0)) {
    effectiveMode = 'buffering_hdd_offline';
  } else {
    effectiveMode = 'idle_hdd_online_drive_free';
  }

  return {
    ok: true,
    config: cfg,
    hdd_online: hddState.hddOnline,
    hdd_offline: hddState.hddOffline,
    pending_count: hddState.pendingCount,
    latest_seq_id: hddState.latestSeqId,
    last_verified_checkpoint_seq: hddState.lastCheckpointSeq,
    last_verified_checkpoint_at: hddState.lastCheckpointAt,
    drive_connected: driveConnected,
    connected_email: connectedEmail,
    email_matches_target: emailMatchesTarget,
    buffer_folder_name: `${DRIVE_ROOT_FOLDER_NAME} / ${DRIVE_SUBFOLDER_OFFLINE_BUFFER}`,
    buffer_files_count: bufferFiles.length,
    buffer_total_bytes: bufferTotalBytes,
    buffer_files: bufferFiles,
    effective_mode: effectiveMode,
  };
}

export async function syncOfflineBufferToDriveWhenHddOffline(opts: {
  interactiveToken?: string | null;
  adminUserId?: number | null;
  hddOnlineHint?: boolean;
  allowAnyAccount?: boolean;
} = {}): Promise<{
  ok: boolean;
  mode: string;
  message: string;
  seq_id?: number;
  uploaded_snapshot?: string;
  uploaded_docs?: number;
}> {
  const cfg = getDrOfflineDriveConfig();
  if (!cfg.enabled) {
    return {
      ok: true,
      mode: 'disabled',
      message: 'Offline-Only Google Drive Safety Buffer is turned off.',
    };
  }

  const hddState = inspectHddQueueAndAgentState(opts.hddOnlineHint);
  if (hddState.hddOnline && hddState.pendingCount === 0) {
    updateDrOfflineDriveConfig({
      last_status: cfg.pending_drive_cleanup ? 'awaiting_drive_cleanup' : 'idle_hdd_online',
      last_error: '',
    });
    return {
      ok: true,
      mode: 'skipped_hdd_online_drive_kept_free',
      message: 'PC Hard Disk is online and verified — Google Drive kept 100% free.',
    };
  }

  const auth = await resolveDriveAuth(opts.interactiveToken, opts.adminUserId);
  if (!auth) {
    return {
      ok: false,
      mode: 'drive_not_connected',
      message: `PC Hard Disk is offline (${hddState.pendingCount} pending change(s) saved safely in online DB/Cloud SQL). Sign in with ${cfg.target_email} Drive to also mirror offline buffer to Google Drive.`,
    };
  }

  const about = await driveJson<{ user?: { emailAddress?: string } }>(
    auth.accessToken,
    `${DRIVE_API_BASE}/about?fields=user(emailAddress)`
  );
  const connectedEmail = String(about.user?.emailAddress || '').trim();
  if (
    !opts.allowAnyAccount &&
    connectedEmail &&
    cfg.target_email &&
    connectedEmail.toLowerCase() !== cfg.target_email.toLowerCase()
  ) {
    const mismatchMsg = `Google Drive is signed in as ${connectedEmail}, but Offline Buffer is restricted to ${cfg.target_email}. Switch to ${cfg.target_email}.`;
    updateDrOfflineDriveConfig({ last_status: 'error', last_error: mismatchMsg });
    return {
      ok: false,
      mode: 'email_mismatch',
      message: mismatchMsg,
    };
  }

  const folders = await ensureDriveBackupFolders(auth.accessToken);
  const bufferFolderId = folders.offline_buffer_folder_id!;
  const existingFiles = await listOfflineBufferDriveFiles(auth.accessToken, bufferFolderId);

  const snap = await createLiveDrSnapshotTempFile();
  try {
    const plainBuf = fs.readFileSync(snap.tmpPath);
    const seqId = Math.max(hddState.latestSeqId, snap.latestQueueSeq);
    const snapName = `GK_CMS_OfflineBuffer_seq${seqId}.db.gkenc`;

    // Skip upload if exact same snapshot sha256 is already stored in Offline Buffer
    const qDup = `'${escapeDriveQueryValue(bufferFolderId)}' in parents and trashed = false`;
    const metaList = await driveJson<{
      files?: Array<{ id: string; name: string; appProperties?: Record<string, string> }>;
    }>(
      auth.accessToken,
      `${DRIVE_API_BASE}/files?q=${encodeURIComponent(qDup)}&fields=files(id,name,appProperties)&pageSize=100`
    );

    const existingSnapshots = (metaList.files || []).filter(
      (f) => f.name.endsWith('.db.gkenc') || f.appProperties?.gk_kind === 'offline_db_snapshot'
    );
    const exactSnap = existingSnapshots.find((f) => f.appProperties?.plain_sha256 === snap.sha256);

    let uploadedSnapshotName = exactSnap?.name || snapName;
    if (!exactSnap) {
      const { encryptedBuffer, encryptedSha256 } = encryptBackupBuffer(plainBuf, {
        filename: `GK_CMS_OfflineBuffer_seq${seqId}.db`,
        schemaVersion: SCHEMA_VERSION,
      });
      const uploaded = await uploadBufferToDrive({
        accessToken: auth.accessToken,
        folderId: bufferFolderId,
        fileName: snapName,
        mimeType: 'application/octet-stream',
        buffer: encryptedBuffer,
        appProperties: {
          gk_role: 'offline_hdd_buffer',
          gk_kind: 'offline_db_snapshot',
          seq_id: String(seqId),
          plain_sha256: snap.sha256,
          enc_sha256: encryptedSha256,
          app_id: GK_CMS_APP_FINGERPRINT,
        },
      });
      uploadedSnapshotName = uploaded.name;

      // Remove superseded older DB buffer files inside Offline Buffer so Drive stays compact
      for (const oldSnap of existingSnapshots) {
        if (oldSnap.id !== uploaded.id) {
          await deleteDriveFilePermanently(auth.accessToken, oldSnap.id).catch(() => {});
        }
      }
    }

    // Also buffer any newly uploaded files since the last verified PC Hard Disk checkpoint
    const sinceIso = hddState.lastCheckpointAt || '1970-01-01T00:00:00.000Z';
    const newDocRows = db
      .prepare(
        `SELECT id, original_name, storage_name, mime_type
         FROM files
         WHERE COALESCE(is_deleted, 0) = 0
           AND uploaded_at >= ?
         ORDER BY uploaded_at DESC
         LIMIT 25`
      )
      .all(sinceIso) as Array<{
      id: string;
      original_name: string;
      storage_name: string;
      mime_type: string;
    }>;

    const existingDocKeys = new Set(
      (metaList.files || [])
        .filter((f) => f.appProperties?.gk_kind === 'offline_doc')
        .map((f) => `${f.appProperties?.siteledger_file_id || ''}::${f.appProperties?.plain_sha256 || ''}`)
    );

    let uploadedDocs = 0;
    for (const row of newDocRows) {
      const clean = path.basename(String(row.storage_name || ''));
      if (!clean) continue;
      const activePath = path.resolve(UPLOADS_DIR, clean);
      const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, clean);
      const diskPath =
        activePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(activePath)
          ? activePath
          : mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep) && fs.existsSync(mirrorPath)
          ? mirrorPath
          : null;
      if (!diskPath) continue;
      const buf = fs.readFileSync(diskPath);
      if (buf.length > 15 * 1024 * 1024) continue;
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (existingDocKeys.has(`${row.id}::${sha}`)) continue;

      const safeDocName = `${row.id.slice(0, 8)}_${row.original_name.replace(/[^\w.\- ()]/g, '_')}`;
      await uploadBufferToDrive({
        accessToken: auth.accessToken,
        folderId: bufferFolderId,
        fileName: safeDocName,
        mimeType: row.mime_type || 'application/octet-stream',
        buffer: buf,
        appProperties: {
          gk_role: 'offline_hdd_buffer',
          gk_kind: 'offline_doc',
          seq_id: String(seqId),
          siteledger_file_id: row.id,
          plain_sha256: sha,
        },
      });
      uploadedDocs++;
    }

    const nowIso = new Date().toISOString();
    updateDrOfflineDriveConfig({
      last_buffered_seq: seqId,
      last_buffered_at: nowIso,
      pending_drive_cleanup: existingFiles.length > 0 || !exactSnap || uploadedDocs > 0 ? true : cfg.pending_drive_cleanup,
      last_status: 'buffering_hdd_offline',
      last_error: '',
    });
    recordDrLog(
      null,
      'drive_offline_buffer_synced',
      'info',
      `PC Hard Disk offline — buffered seq=${seqId} (${uploadedSnapshotName}, ${uploadedDocs} new doc(s)) temporarily to ${connectedEmail || cfg.target_email} Google Drive.`,
      `pending_ops=${hddState.pendingCount}`
    );

    return {
      ok: true,
      mode: 'buffered_hdd_offline',
      message: `PC Hard Disk is offline — temporarily buffered Seq #${seqId} (+${uploadedDocs} doc(s)) to ${connectedEmail || cfg.target_email} Google Drive.`,
      seq_id: seqId,
      uploaded_snapshot: uploadedSnapshotName,
      uploaded_docs: uploadedDocs,
    };
  } finally {
    try {
      if (fs.existsSync(snap.tmpPath)) fs.unlinkSync(snap.tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export async function clearOfflineDriveBufferAfterHddVerified(opts: {
  interactiveToken?: string | null;
  adminUserId?: number | null;
  forceManual?: boolean;
} = {}): Promise<{
  ok: boolean;
  deleted_count: number;
  freed_bytes: number;
  message: string;
}> {
  const cfg = getDrOfflineDriveConfig();
  const hddState = inspectHddQueueAndAgentState();

  if (!opts.forceManual && hddState.pendingCount > 0) {
    throw new Error(
      `Cannot free Google Drive buffer yet: ${hddState.pendingCount} pending operation(s) have not finished transferring and verifying on your PC Hard Disk.`
    );
  }
  if (!opts.forceManual && hddState.lastCheckpointSeq < cfg.last_buffered_seq) {
    throw new Error(
      `Waiting for PC Hard Disk checkpoint >= Seq #${cfg.last_buffered_seq} (currently verified Seq #${hddState.lastCheckpointSeq}) before freeing Google Drive.`
    );
  }

  const auth = await resolveDriveAuth(opts.interactiveToken, opts.adminUserId);
  if (!auth) {
    throw new Error(`Connect ${cfg.target_email} Google Drive to free the temporary Offline Buffer folder.`);
  }

  const folders = await ensureDriveBackupFolders(auth.accessToken);
  const bufferFolderId = folders.offline_buffer_folder_id!;
  const items = await listOfflineBufferDriveFiles(auth.accessToken, bufferFolderId);

  let deletedCount = 0;
  let freedBytes = 0;
  for (const item of items) {
    await deleteDriveFilePermanently(auth.accessToken, item.drive_file_id);
    deletedCount += 1;
    freedBytes += Number(item.size_bytes || 0);
  }

  const nowIso = new Date().toISOString();
  updateDrOfflineDriveConfig({
    pending_drive_cleanup: false,
    last_cleared_at: nowIso,
    last_cleared_count: deletedCount,
    last_status: 'transferred_drive_freed',
    last_error: '',
  });

  recordDrLog(
    null,
    'drive_offline_buffer_freed',
    'info',
    `Data verified on PC Hard Disk (Seq #${hddState.lastCheckpointSeq}) — cleared ${deletedCount} temporary Offline Buffer file(s) from Google Drive.`,
    `freed_bytes=${freedBytes}`
  );

  return {
    ok: true,
    deleted_count: deletedCount,
    freed_bytes: freedBytes,
    message:
      deletedCount > 0
        ? `PC Hard Disk transfer verified (Seq #${hddState.lastCheckpointSeq}). Cleared ${deletedCount} temporary file(s) — Google Drive is now free!`
        : `PC Hard Disk verified (Seq #${hddState.lastCheckpointSeq}). Offline Drive Buffer is already 100% free.`,
  };
}

