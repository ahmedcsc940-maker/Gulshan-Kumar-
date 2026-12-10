import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import JSZip from 'jszip';
import multer from 'multer';
import { UPLOADS_BACKUP_DIR, UPLOADS_DIR, checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';

export const androidApkRouter = Router();

const MAX_APK_BYTES = 100 * 1024 * 1024; // 100 MB max APK
const TMP_APK_DIR = path.resolve(UPLOADS_DIR, '.tmp-apk');
const ANDROID_PROJECT_DIR = path.resolve(process.cwd(), 'android-app');
const SHA256_FINGERPRINT_REGEX = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const ANDROID_PACKAGE_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

interface AndroidApkReleaseRow {
  id: number;
  version_name: string;
  release_notes: string;
  original_name: string;
  storage_name: string;
  file_id: string;
  size_bytes: number;
  sha256: string;
  uploaded_by: string;
  is_active: number;
  download_count: number;
  created_at: string;
}

let tablesReady = false;
function ensureAndroidApkTables() {
  if (tablesReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS android_app_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version_name TEXT NOT NULL DEFAULT '1.0.0',
      release_notes TEXT NOT NULL DEFAULT '',
      original_name TEXT NOT NULL,
      storage_name TEXT NOT NULL,
      file_id TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      uploaded_by TEXT NOT NULL DEFAULT 'admin',
      is_active INTEGER NOT NULL DEFAULT 1,
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS android_assetlinks_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      package_name TEXT NOT NULL DEFAULT '',
      sha256_fingerprints TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS android_app_download_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      external_apk_url TEXT NOT NULL DEFAULT '',
      version_name TEXT NOT NULL DEFAULT '',
      package_name TEXT NOT NULL DEFAULT 'com.gulshankumar.cms',
      release_notes TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe migration for pre-existing databases created before download_count was added
  const cols = db.prepare(`PRAGMA table_info(android_app_releases)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'download_count')) {
    db.exec(`ALTER TABLE android_app_releases ADD COLUMN download_count INTEGER NOT NULL DEFAULT 0`);
  }

  tablesReady = true;
}

const apkUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        fs.mkdirSync(TMP_APK_DIR, { recursive: true });
        cb(null, TMP_APK_DIR);
      } catch (err) {
        cb(err as Error, TMP_APK_DIR);
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `upload-${crypto.randomUUID()}.tmp`);
    },
  }),
  limits: {
    fileSize: MAX_APK_BYTES,
    files: 1,
  },
});

function handleApkSingleUpload(req: Request, res: Response, next: NextFunction) {
  apkUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'APK file is too large. Maximum supported size is 100 MB.' });
        return;
      }
      res.status(400).json({ error: `Upload error: ${err.message}` });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to receive APK file.' });
  });
}

function safeUnlink(filePath: string | null | undefined) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup errors
  }
}

async function isValidApkFile(filePath: string): Promise<{ valid: boolean; sizeBytes: number; reason?: string }> {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 64) {
    return { valid: false, sizeBytes: stat.size, reason: 'File is too small to be a valid Android APK.' };
  }
  const header = Buffer.alloc(4);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    // Android APK files are ZIP archives starting with PK\x03\x04
    const hasZipMagic =
      bytesRead === 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
    if (!hasZipMagic) {
      return { valid: false, sizeBytes: stat.size, reason: 'Invalid ZIP/APK file header.' };
    }
  } finally {
    fs.closeSync(fd);
  }

  try {
    const buf = fs.readFileSync(filePath);
    const zip = await JSZip.loadAsync(buf);
    const hasManifest = Boolean(zip.files['AndroidManifest.xml']);
    if (!hasManifest) {
      return {
        valid: false,
        sizeBytes: stat.size,
        reason: 'ZIP archive does not contain AndroidManifest.xml (not a compiled Android APK).',
      };
    }
    return { valid: true, sizeBytes: stat.size };
  } catch {
    return { valid: false, sizeBytes: stat.size, reason: 'Corrupted or unreadable APK ZIP structure.' };
  }
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function parseFingerprints(raw: string): string[] {
  return Array.from(
    new Set(
      String(raw || '')
        .split(/[\n,]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => SHA256_FINGERPRINT_REGEX.test(s))
    )
  );
}

function getResolvedAssetLinksConfig(): {
  package_name: string;
  fingerprints: string[];
  source: 'database' | 'environment' | 'unconfigured';
  updated_at: string;
} {
  ensureAndroidApkTables();
  const cfg = db
    .prepare(`SELECT package_name, sha256_fingerprints, updated_at FROM android_assetlinks_config WHERE id = 1`)
    .get() as { package_name: string; sha256_fingerprints: string; updated_at: string } | undefined;

  const dbPkg = String(cfg?.package_name || '').trim();
  const dbFps = parseFingerprints(cfg?.sha256_fingerprints || '');
  if (dbPkg && ANDROID_PACKAGE_REGEX.test(dbPkg) && dbFps.length > 0) {
    return {
      package_name: dbPkg,
      fingerprints: dbFps,
      source: 'database',
      updated_at: cfg?.updated_at || '',
    };
  }

  const envPkg = String(process.env.ANDROID_PACKAGE_NAME || '').trim();
  const envFps = parseFingerprints(process.env.ANDROID_SHA256_FINGERPRINTS || '');
  if (envPkg && ANDROID_PACKAGE_REGEX.test(envPkg) && envFps.length > 0) {
    return {
      package_name: envPkg,
      fingerprints: envFps,
      source: 'environment',
      updated_at: '',
    };
  }

  return {
    package_name: dbPkg || envPkg || '',
    fingerprints: dbFps.length > 0 ? dbFps : envFps,
    source: 'unconfigured',
    updated_at: cfg?.updated_at || '',
  };
}

function buildAssetLinksPayload(pkg: string, fingerprints: string[]) {
  if (!pkg || !ANDROID_PACKAGE_REGEX.test(pkg) || fingerprints.length === 0) {
    return [];
  }
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: pkg,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}

/**
 * Extracts X.509 signing certificate SHA-256 fingerprints from an uploaded Android APK
 * (supports JAR v1 META-INF/*.RSA|DSA|EC blocks and scans DER X.509 certificates safely).
 */
async function extractApkSigningFingerprints(filePath: string): Promise<string[]> {
  const found = new Set<string>();
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_APK_BYTES) return [];
    const buf = fs.readFileSync(filePath);
    const zip = await JSZip.loadAsync(buf);
    const certEntries = Object.keys(zip.files).filter((name) =>
      /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(name)
    );

    for (const entryName of certEntries) {
      const derBuf = await zip.files[entryName].async('nodebuffer');
      // Scan PKCS#7 DER structure for embedded X.509 certificates (ASN.1 SEQUENCE 0x30 0x82 ...)
      for (let i = 0; i < derBuf.length - 4; i++) {
        if (derBuf[i] === 0x30 && derBuf[i + 1] === 0x82) {
          const len = ((derBuf[i + 2] << 8) | derBuf[i + 3]) + 4;
          if (len > 200 && i + len <= derBuf.length) {
            try {
              const cert = new crypto.X509Certificate(derBuf.subarray(i, i + len));
              if (cert.fingerprint256 && SHA256_FINGERPRINT_REGEX.test(cert.fingerprint256.toUpperCase())) {
                found.add(cert.fingerprint256.toUpperCase());
              }
            } catch {
              // Not a valid X.509 start offset; continue scanning
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: APK may use v2/v3-only signing or non-standard cert layout
  }
  return Array.from(found);
}

function getRequestOrigin(req: Request): string {
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const proto = protoHeader === 'http' || protoHeader === 'https' ? protoHeader : 'https';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function getLatestActiveRelease(): AndroidApkReleaseRow | undefined {
  ensureAndroidApkTables();
  return db
    .prepare(
      `SELECT id, version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active, download_count, created_at
       FROM android_app_releases
       WHERE is_active = 1
       ORDER BY id DESC
       LIMIT 1`
    )
    .get() as AndroidApkReleaseRow | undefined;
}

function resolveApkFilePath(storageName: string): string | null {
  const cleanName = path.basename(storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanName) return null;
  const activePath = path.resolve(UPLOADS_DIR, cleanName);
  const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
  if (activePath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(activePath)) {
    return activePath;
  }
  if (mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep) && fs.existsSync(mirrorPath)) {
    return mirrorPath;
  }
  return null;
}

function deleteConfinedApkFiles(storageName: string) {
  const cleanName = path.basename(storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanName) return;
  const activePath = path.resolve(UPLOADS_DIR, cleanName);
  const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
  if (activePath.startsWith(UPLOADS_DIR + path.sep)) safeUnlink(activePath);
  if (mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) safeUnlink(mirrorPath);
}

function sanitizeDownloadFilename(versionName: string): string {
  const safeVersion = versionName.replace(/[^a-zA-Z0-9._-]/g, '_') || '1.0.0';
  return `GK-CMS-v${safeVersion}.apk`;
}

/**
 * Public handler for /.well-known/assetlinks.json (Digital Asset Links for fullscreen Android TWA APK)
 */
export function serveAndroidAssetLinks(_req: Request, res: Response) {
  const resolved = getResolvedAssetLinksConfig();
  const payload = buildAssetLinksPayload(resolved.package_name, resolved.fingerprints);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json(payload);
}

interface ExternalApkConfigRow {
  external_apk_url: string;
  version_name: string;
  package_name: string;
  release_notes: string;
  updated_by: string;
  updated_at: string;
}

function getExternalApkConfig(): ExternalApkConfigRow {
  ensureAndroidApkTables();
  const row = db
    .prepare(
      `SELECT external_apk_url, version_name, package_name, release_notes, updated_by, updated_at
       FROM android_app_download_config WHERE id = 1`
    )
    .get() as ExternalApkConfigRow | undefined;
  return (
    row || {
      external_apk_url: '',
      version_name: '',
      package_name: 'com.gulshankumar.cms',
      release_notes: '',
      updated_by: '',
      updated_at: '',
    }
  );
}

function isValidExternalApkUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { valid: true, normalized: '' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Please enter a valid HTTPS URL for the Android APK.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', error: 'External APK download URL must use secure https://.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '169.254.169.254'
  ) {
    return { valid: false, normalized: '', error: 'External APK URL must point to a public HTTPS host.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

// 1. Public metadata endpoint: checks whether an official Android APK release (uploaded or external HTTPS URL) is available
androidApkRouter.get('/public/android-apk/info', (_req: Request, res: Response) => {
  const release = getLatestActiveRelease();
  const assetCfg = getResolvedAssetLinksConfig();
  const extCfg = getExternalApkConfig();
  const assetlinksConfigured = Boolean(assetCfg.package_name && assetCfg.fingerprints.length > 0);
  const resolvedPackageName = assetCfg.package_name || extCfg.package_name || 'com.gulshankumar.cms';

  if (release) {
    const filePath = resolveApkFilePath(release.storage_name);
    if (filePath) {
      res.json({
        available: true,
        source: 'uploaded_apk',
        release: {
          id: release.id,
          version_name: release.version_name,
          release_notes: release.release_notes,
          original_name: release.original_name,
          size_bytes: release.size_bytes,
          sha256: release.sha256,
          uploaded_by: release.uploaded_by,
          download_count: release.download_count || 0,
          created_at: release.created_at,
          download_url: '/api/public/android-apk/download',
          is_external: false,
        },
        assetlinks_configured: assetlinksConfigured,
        package_name: resolvedPackageName,
      });
      return;
    }
  }

  const extCheck = isValidExternalApkUrl(extCfg.external_apk_url);
  if (extCheck.valid && extCheck.normalized) {
    res.json({
      available: true,
      source: 'external_url',
      release: {
        id: 0,
        version_name: extCfg.version_name || '1.0.0',
        release_notes: extCfg.release_notes || '',
        original_name: `GK-CMS-v${extCfg.version_name || '1.0.0'}.apk`,
        size_bytes: 0,
        sha256: '',
        uploaded_by: extCfg.updated_by || 'admin',
        download_count: 0,
        created_at: extCfg.updated_at || '',
        download_url: extCheck.normalized,
        is_external: true,
      },
      assetlinks_configured: assetlinksConfigured,
      package_name: resolvedPackageName,
    });
    return;
  }

  res.json({
    available: false,
    source: 'none',
    release: null,
    assetlinks_configured: assetlinksConfigured,
    package_name: resolvedPackageName,
    message: 'No Android APK file has been published yet. You can install the app directly via your browser (PWA) or ask Admin to publish an APK.',
  });
});

// 1b. Admin-only: Get & update external HTTPS APK download URL configuration
androidApkRouter.get('/admin/android-apk/external-url', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  const cfg = getExternalApkConfig();
  res.json({ ok: true, config: cfg });
});

androidApkRouter.put(
  '/admin/android-apk/external-url',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const rawUrl = String(req.body?.external_apk_url || '').trim();
    const versionName = String(req.body?.version_name || '').trim().slice(0, 40);
    const packageName = String(req.body?.package_name || 'com.gulshankumar.cms').trim().slice(0, 120);
    const releaseNotes = String(req.body?.release_notes || '').trim().slice(0, 500);

    const urlCheck = isValidExternalApkUrl(rawUrl);
    if (!urlCheck.valid) {
      res.status(400).json({ error: urlCheck.error || 'Invalid external APK URL.' });
      return;
    }
    if (packageName && !ANDROID_PACKAGE_REGEX.test(packageName)) {
      res.status(400).json({ error: 'Invalid Android Application ID (example: com.gulshankumar.cms).' });
      return;
    }

    db.prepare(
      `INSERT INTO android_app_download_config (id, external_apk_url, version_name, package_name, release_notes, updated_by, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         external_apk_url = excluded.external_apk_url,
         version_name = excluded.version_name,
         package_name = excluded.package_name,
         release_notes = excluded.release_notes,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(urlCheck.normalized, versionName, packageName || 'com.gulshankumar.cms', releaseNotes, req.user!.email);
    checkpointDatabase();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_APK_EXTERNAL_URL_UPDATED',
      'System',
      versionName || 'external',
      urlCheck.normalized
        ? `Configured external Android APK URL (${urlCheck.normalized}, v${versionName || '1.0.0'})`
        : 'Cleared external Android APK download URL'
    );

    res.json({ ok: true, config: getExternalApkConfig() });
  }
);

// 2. Public direct APK binary download for ALL Staff, HR, Supervisors, Workers & Login page
androidApkRouter.get('/public/android-apk/download', (_req: Request, res: Response) => {
  const release = getLatestActiveRelease();
  if (!release) {
    res.status(404).json({ error: 'No Android APK release has been published by Admin yet.' });
    return;
  }
  const filePath = resolveApkFilePath(release.storage_name);
  if (!filePath) {
    res.status(404).json({ error: 'Published APK file could not be found on disk.' });
    return;
  }

  try {
    db.prepare(`UPDATE android_app_releases SET download_count = COALESCE(download_count, 0) + 1 WHERE id = ?`).run(
      release.id
    );
  } catch {
    // Never block staff download if counter update fails
  }

  const downloadName = sanitizeDownloadFilename(release.version_name);
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(filePath);
});

// 3. Admin-only: List all uploaded APK releases (history + active status + download counts)
androidApkRouter.get('/admin/android-apk/releases', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  ensureAndroidApkTables();
  const rows = db
    .prepare(
      `SELECT id, version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active, download_count, created_at
       FROM android_app_releases
       ORDER BY id DESC`
    )
    .all() as AndroidApkReleaseRow[];

  const releases = rows.map((r) => {
    const fileExists = Boolean(resolveApkFilePath(r.storage_name));
    return {
      id: r.id,
      version_name: r.version_name,
      release_notes: r.release_notes,
      original_name: r.original_name,
      size_bytes: r.size_bytes,
      sha256: r.sha256,
      uploaded_by: r.uploaded_by,
      is_active: Boolean(r.is_active),
      download_count: r.download_count || 0,
      created_at: r.created_at,
      file_exists: fileExists,
      download_url: r.is_active ? '/api/public/android-apk/download' : `/api/admin/android-apk/releases/${r.id}/download`,
    };
  });

  res.json({ ok: true, releases });
});

// 4. Admin-only: Download a specific historical release by ID
androidApkRouter.get(
  '/admin/android-apk/releases/:id/download',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }
    const release = db
      .prepare(`SELECT id, version_name, storage_name FROM android_app_releases WHERE id = ?`)
      .get(id) as { id: number; version_name: string; storage_name: string } | undefined;
    if (!release) {
      res.status(404).json({ error: 'APK release not found.' });
      return;
    }
    const filePath = resolveApkFilePath(release.storage_name);
    if (!filePath) {
      res.status(404).json({ error: 'APK file could not be found on disk.' });
      return;
    }

    const downloadName = sanitizeDownloadFilename(release.version_name);
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  }
);

// 5. Admin-only: Upload & publish official Android APK (up to 100 MB, disk-streamed, persisted to Cloud SQL)
androidApkRouter.post(
  '/admin/android-apk/upload',
  requireAuth,
  requireRole('admin'),
  handleApkSingleUpload,
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const tempPath = req.file?.path;
    if (!req.file || !tempPath) {
      res.status(400).json({ error: 'Please select a valid .apk file to upload.' });
      return;
    }

    try {
      const originalName = path.basename(String(req.file.originalname || '')).slice(0, 180);
      if (!originalName.toLowerCase().endsWith('.apk')) {
        safeUnlink(tempPath);
        res.status(400).json({ error: 'Only valid Android .apk files are allowed.' });
        return;
      }

      const validation = await isValidApkFile(tempPath);
      if (!validation.valid) {
        safeUnlink(tempPath);
        res.status(400).json({
          error: validation.reason || 'Uploaded file is not a valid Android APK package (invalid ZIP/APK header or missing AndroidManifest.xml).',
        });
        return;
      }

      const versionName = String(req.body?.version_name || '1.0.0').trim().slice(0, 40) || '1.0.0';
      const releaseNotes = String(req.body?.release_notes || '').trim().slice(0, 500);
      const sha256 = await computeFileSha256(tempPath);
      const fileId = crypto.randomUUID();
      const storageName = `gk-cms-android-${fileId}.apk`;

      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });

      const activePath = path.resolve(UPLOADS_DIR, storageName);
      const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, storageName);
      if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
        safeUnlink(tempPath);
        res.status(400).json({ error: 'Invalid storage filename.' });
        return;
      }

      // Copy from temp to active & backup mirror, then remove temp
      fs.copyFileSync(tempPath, activePath);
      fs.chmodSync(activePath, 0o600);
      fs.copyFileSync(activePath, mirrorPath);
      fs.chmodSync(mirrorPath, 0o600);
      safeUnlink(tempPath);

      try {
        db.transaction(() => {
          // Register in files table so Cloud SQL permanent_files mirrors it automatically across restarts
          db.prepare(
            `INSERT INTO files (id, original_name, storage_name, mime_type, size_bytes, uploaded_by, module)
             VALUES (?, ?, ?, 'application/vnd.android.package-archive', ?, ?, 'android_apk')`
          ).run(fileId, originalName, storageName, validation.sizeBytes, req.user!.id);

          db.prepare(`UPDATE android_app_releases SET is_active = 0 WHERE is_active = 1`).run();
          db.prepare(
            `INSERT INTO android_app_releases
              (version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active, download_count)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
          ).run(
            versionName,
            releaseNotes,
            originalName,
            storageName,
            fileId,
            validation.sizeBytes,
            sha256,
            req.user!.email
          );
        })();
      } catch (dbErr) {
        deleteConfinedApkFiles(storageName);
        throw dbErr;
      }

      checkpointDatabase();

      // For smaller APKs sync immediately; for large APKs sync asynchronously so upload response stays fast
      const syncPromise = persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user!.email,
        forceMirrorRecords: true,
      }).catch(() => {});
      if (validation.sizeBytes <= 15 * 1024 * 1024) {
        await syncPromise;
      }

      const detectedFingerprints = await extractApkSigningFingerprints(activePath);

      logActivity(
        req.user,
        'ANDROID_APK_PUBLISHED',
        'System',
        versionName,
        `Published official Android APK v${versionName} (${originalName}, ${validation.sizeBytes} bytes, sha256=${sha256.slice(0, 16)})`
      );

      res.status(201).json({
        ok: true,
        release: getLatestActiveRelease(),
        detected_cert_fingerprints: detectedFingerprints,
        download_url: '/api/public/android-apk/download',
      });
    } catch (err) {
      safeUnlink(tempPath);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save uploaded APK.' });
    }
  }
);

// 6. Admin-only: Activate / switch to an existing uploaded APK release
androidApkRouter.put(
  '/admin/android-apk/releases/:id/activate',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }

    const release = db
      .prepare(`SELECT id, version_name, storage_name FROM android_app_releases WHERE id = ?`)
      .get(id) as { id: number; version_name: string; storage_name: string } | undefined;

    if (!release) {
      res.status(404).json({ error: 'APK release not found.' });
      return;
    }

    const filePath = resolveApkFilePath(release.storage_name);
    if (!filePath) {
      res.status(404).json({ error: 'Cannot activate this release because its APK file is missing on disk.' });
      return;
    }

    db.transaction(() => {
      db.prepare(`UPDATE android_app_releases SET is_active = 0 WHERE is_active = 1`).run();
      db.prepare(`UPDATE android_app_releases SET is_active = 1 WHERE id = ?`).run(id);
    })();
    checkpointDatabase();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_APK_ACTIVATED',
      'System',
      release.version_name,
      `Switched active staff Android APK download to v${release.version_name} (release #${id})`
    );

    res.json({
      ok: true,
      release: getLatestActiveRelease(),
      download_url: '/api/public/android-apk/download',
    });
  }
);

// 7. Admin-only: Delete an uploaded APK release (removes DB row, files entry & confined APK files)
androidApkRouter.delete(
  '/admin/android-apk/releases/:id',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }

    const release = db
      .prepare(`SELECT id, version_name, original_name, storage_name, file_id, is_active FROM android_app_releases WHERE id = ?`)
      .get(id) as
      | { id: number; version_name: string; original_name: string; storage_name: string; file_id: string; is_active: number }
      | undefined;

    if (!release) {
      res.status(404).json({ error: 'APK release not found.' });
      return;
    }

    db.transaction(() => {
      db.prepare(`DELETE FROM android_app_releases WHERE id = ?`).run(id);
      if (release.file_id) {
        db.prepare(`DELETE FROM files WHERE id = ? AND module = 'android_apk'`).run(release.file_id);
      }
    })();
    checkpointDatabase();

    deleteConfinedApkFiles(release.storage_name);

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_APK_DELETED',
      'System',
      release.version_name,
      `Deleted Android APK release v${release.version_name} (${release.original_name}, release #${id})`
    );

    res.json({ ok: true, deleted_id: id });
  }
);

// 8. Admin-only: Configure Digital Asset Links (/.well-known/assetlinks.json) for fullscreen TWA APK
androidApkRouter.get('/admin/android-apk/assetlinks', requireAuth, requireRole('admin'), (_req, res) => {
  const resolved = getResolvedAssetLinksConfig();
  res.json({
    ok: true,
    package_name: resolved.package_name,
    sha256_fingerprints: resolved.fingerprints.join('\n'),
    source: resolved.source,
    updated_at: resolved.updated_at,
  });
});

androidApkRouter.put(
  '/admin/android-apk/assetlinks',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    const packageName = String(req.body?.package_name || '').trim();
    const rawFingerprints = String(req.body?.sha256_fingerprints || '').trim();

    if (packageName && !ANDROID_PACKAGE_REGEX.test(packageName)) {
      res.status(400).json({ error: 'Invalid Android package name format (example: com.gulshankumar.cms).' });
      return;
    }

    const fingerprints = rawFingerprints
      .split(/[\n,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    for (const fp of fingerprints) {
      if (!SHA256_FINGERPRINT_REGEX.test(fp)) {
        res.status(400).json({
          error: `Invalid SHA-256 fingerprint "${fp}". Expected 32 colon-separated hex pairs (AA:BB:CC:...).`,
        });
        return;
      }
    }

    const uniqueFingerprints = Array.from(new Set(fingerprints));

    db.prepare(
      `INSERT INTO android_assetlinks_config (id, package_name, sha256_fingerprints, updated_by, updated_at)
       VALUES (1, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         package_name = excluded.package_name,
         sha256_fingerprints = excluded.sha256_fingerprints,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(packageName, uniqueFingerprints.join('\n'), req.user!.email);
    checkpointDatabase();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_ASSETLINKS_UPDATED',
      'System',
      packageName || 'cleared',
      `Updated Android Digital Asset Links for package ${packageName || '(none)'} (${uniqueFingerprints.length} SHA-256 fingerprint(s))`
    );

    res.json({
      ok: true,
      package_name: packageName,
      sha256_fingerprints: uniqueFingerprints.join('\n'),
      well_known_url: '/.well-known/assetlinks.json',
      assetlinks_payload: buildAssetLinksPayload(packageName, uniqueFingerprints),
    });
  }
);

// 9. Admin-only: Verify Android Full-Screen / TWA Digital Asset Links & inspect active APK signing cert
androidApkRouter.get(
  '/admin/android-apk/verify-fullscreen',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    const origin = getRequestOrigin(req);
    const host = new URL(origin).host;
    const resolved = getResolvedAssetLinksConfig();
    const payload = buildAssetLinksPayload(resolved.package_name, resolved.fingerprints);
    const configured = payload.length > 0;

    let activeApkCertFingerprints: string[] = [];
    let activeApkVersion: string | null = null;
    const activeRelease = getLatestActiveRelease();
    if (activeRelease) {
      activeApkVersion = activeRelease.version_name;
      const filePath = resolveApkFilePath(activeRelease.storage_name);
      if (filePath) {
        activeApkCertFingerprints = await extractApkSigningFingerprints(filePath);
      }
    }

    const apkCertMatchesAssetLinks =
      activeApkCertFingerprints.length > 0 &&
      activeApkCertFingerprints.some((fp) => resolved.fingerprints.includes(fp));

    const twaManifest = {
      packageId: resolved.package_name || 'com.gulshankumar.cms',
      host,
      name: 'M/s Gulshan Kumar — CMS',
      launcherName: 'GK CMS',
      display: 'standalone',
      themeColor: '#0B4EA2',
      themeColorDark: '#093E82',
      navigationColor: '#FFFFFF',
      navigationColorDark: '#0F172A',
      navigationDividerColor: '#E2E8F0',
      backgroundColor: '#FFFFFF',
      enableNotifications: false,
      startUrl: '/',
      iconUrl: `${origin}/pwa-512x512.png`,
      maskableIconUrl: `${origin}/pwa-maskable-512x512.png`,
      splashScreenFadeOutDuration: 300,
      fallbackType: 'customtabs',
      orientation: 'portrait-primary',
      fingerprints: resolved.fingerprints.map((value) => ({ name: 'release', value })),
    };

    res.json({
      ok: true,
      origin,
      assetlinks_url: `${origin}/.well-known/assetlinks.json`,
      assetlinks_configured: configured,
      config_source: resolved.source,
      package_name: resolved.package_name,
      configured_fingerprints: resolved.fingerprints,
      assetlinks_payload: payload,
      active_apk_version: activeApkVersion,
      active_apk_cert_fingerprints: activeApkCertFingerprints,
      apk_cert_matches_assetlinks: apkCertMatchesAssetLinks,
      webview_project_available: fs.existsSync(path.join(ANDROID_PROJECT_DIR, 'settings.gradle.kts')),
      twa_manifest: twaManifest,
    });
  }
);

// 10. Admin-only: Download ready-to-build Native Android Studio Full-Screen WebView project (.zip)
androidApkRouter.get(
  '/admin/android-apk/download-webview-project',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    try {
      if (!fs.existsSync(path.join(ANDROID_PROJECT_DIR, 'settings.gradle.kts'))) {
        res.status(404).json({ error: 'Android standalone project template is not available on the server.' });
        return;
      }

      const rawOrigin = getRequestOrigin(req);
      const parsedOrigin = new URL(rawOrigin);
      const safeAppUrl = `${parsedOrigin.protocol}//${parsedOrigin.host}/`;
      const resolved = getResolvedAssetLinksConfig();
      const targetAppId =
        resolved.package_name && ANDROID_PACKAGE_REGEX.test(resolved.package_name)
          ? resolved.package_name
          : 'com.gulshankumar.cms';

      const zip = new JSZip();
      const rootFolder = zip.folder('GK-CMS-Android-Standalone')!;

      const addDirRecursive = (absDir: string, relPrefix: string) => {
        const entries = fs.readdirSync(absDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === '.gradle' || entry.name === 'build' || entry.name === '.idea') {
            continue;
          }
          const fullPath = path.resolve(absDir, entry.name);
          if (!fullPath.startsWith(ANDROID_PROJECT_DIR + path.sep)) continue;
          const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            addDirRecursive(fullPath, relPath);
          } else if (entry.isFile()) {
            if (relPath === 'app/build.gradle.kts') {
              let content = fs.readFileSync(fullPath, 'utf8');
              content = content.replace('__GK_CMS_APP_URL__', safeAppUrl);
              content = content.replace(
                'applicationId = "com.gulshankumar.cms"',
                `applicationId = "${targetAppId}"`
              );
              rootFolder.file(relPath, content);
            } else {
              rootFolder.file(relPath, fs.readFileSync(fullPath));
            }
          }
        }
      };

      addDirRecursive(ANDROID_PROJECT_DIR, '');

      const buffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="GK-CMS-Android-Standalone-Project.zip"');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Android Studio project archive.',
      });
    }
  }
);

