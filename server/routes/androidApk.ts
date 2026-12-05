import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { UPLOADS_BACKUP_DIR, UPLOADS_DIR, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';

export const androidApkRouter = Router();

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
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS android_assetlinks_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      package_name TEXT NOT NULL DEFAULT '',
      sha256_fingerprints TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  tablesReady = true;
}

const apkUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB max APK
    files: 1,
  },
});

function isValidApkBuffer(buf: Buffer): boolean {
  // Android APK files are ZIP archives starting with PK\x03\x04
  return buf.length >= 64 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function getLatestActiveRelease() {
  ensureAndroidApkTables();
  return db
    .prepare(
      `SELECT id, version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, created_at
       FROM android_app_releases
       WHERE is_active = 1
       ORDER BY id DESC
       LIMIT 1`
    )
    .get() as
    | {
        id: number;
        version_name: string;
        release_notes: string;
        original_name: string;
        storage_name: string;
        file_id: string;
        size_bytes: number;
        sha256: string;
        uploaded_by: string;
        created_at: string;
      }
    | undefined;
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

/**
 * Public handler for /.well-known/assetlinks.json (Digital Asset Links for fullscreen Android TWA APK)
 */
export function serveAndroidAssetLinks(_req: Request, res: Response) {
  ensureAndroidApkTables();
  const cfg = db
    .prepare(`SELECT package_name, sha256_fingerprints FROM android_assetlinks_config WHERE id = 1`)
    .get() as { package_name: string; sha256_fingerprints: string } | undefined;

  const pkg = String(cfg?.package_name || '').trim();
  const fingerprints = String(cfg?.sha256_fingerprints || '')
    .split(/[\n,]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));

  if (!pkg || fingerprints.length === 0) {
    res.type('application/json').json([]);
    return;
  }

  res.type('application/json').json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: pkg,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
}

// 1. Public metadata endpoint: checks whether an official Android APK release is published & downloadable
androidApkRouter.get('/public/android-apk/info', (_req: Request, res: Response) => {
  const release = getLatestActiveRelease();
  const assetCfg = db
    .prepare(`SELECT package_name, sha256_fingerprints, updated_at FROM android_assetlinks_config WHERE id = 1`)
    .get() as { package_name: string; sha256_fingerprints: string; updated_at: string } | undefined;

  if (!release) {
    res.json({
      available: false,
      release: null,
      assetlinks_configured: Boolean(assetCfg?.package_name && assetCfg?.sha256_fingerprints),
      package_name: assetCfg?.package_name || '',
    });
    return;
  }

  const filePath = resolveApkFilePath(release.storage_name);
  res.json({
    available: Boolean(filePath),
    release: filePath
      ? {
          id: release.id,
          version_name: release.version_name,
          release_notes: release.release_notes,
          original_name: release.original_name,
          size_bytes: release.size_bytes,
          sha256: release.sha256,
          created_at: release.created_at,
          download_url: '/api/public/android-apk/download',
        }
      : null,
    assetlinks_configured: Boolean(assetCfg?.package_name && assetCfg?.sha256_fingerprints),
    package_name: assetCfg?.package_name || '',
  });
});

// 2. Public direct APK binary download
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

  const safeVersion = release.version_name.replace(/[^a-zA-Z0-9._-]/g, '_') || '1.0.0';
  const downloadName = `GK-CMS-v${safeVersion}.apk`;

  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(filePath);
});

// 3. Admin-only: Upload & publish official signed Android APK (persisted permanently to Cloud SQL)
androidApkRouter.post(
  '/admin/android-apk/upload',
  requireAuth,
  requireRole('admin'),
  apkUpload.single('file'),
  async (req: AuthedRequest, res: Response) => {
    ensureAndroidApkTables();
    if (!req.file || !req.file.buffer) {
      res.status(400).json({ error: 'Please select a signed .apk file to upload.' });
      return;
    }

    if (!req.file.originalname.toLowerCase().endsWith('.apk')) {
      res.status(400).json({ error: 'Only valid Android .apk files are allowed.' });
      return;
    }

    if (!isValidApkBuffer(req.file.buffer)) {
      res.status(400).json({
        error: 'Uploaded file is not a valid Android APK package (invalid ZIP/APK header).',
      });
      return;
    }

    const versionName = String(req.body?.version_name || '1.0.0').trim().slice(0, 40) || '1.0.0';
    const releaseNotes = String(req.body?.release_notes || '').trim().slice(0, 500);
    const sha256 = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const fileId = crypto.randomUUID();
    const storageName = `gk-cms-android-${fileId}.apk`;

    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });

    const activePath = path.resolve(UPLOADS_DIR, storageName);
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, storageName);
    if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid storage filename.' });
      return;
    }

    fs.writeFileSync(activePath, req.file.buffer, { mode: 0o600 });
    fs.writeFileSync(mirrorPath, req.file.buffer, { mode: 0o600 });

    db.transaction(() => {
      // Register in files table so Cloud SQL permanent_files mirrors it automatically across restarts
      db.prepare(
        `INSERT INTO files (id, original_name, storage_name, mime_type, size_bytes, uploaded_by, entity_type)
         VALUES (?, ?, ?, 'application/vnd.android.package-archive', ?, ?, 'android_apk')`
      ).run(fileId, req.file!.originalname, storageName, req.file!.buffer.length, req.user!.id);

      db.prepare(`UPDATE android_app_releases SET is_active = 0 WHERE is_active = 1`).run();
      db.prepare(
        `INSERT INTO android_app_releases
          (version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        versionName,
        releaseNotes,
        req.file!.originalname,
        storageName,
        fileId,
        req.file!.buffer.length,
        sha256,
        req.user!.email
      );
    })();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
      forceMirrorRecords: true,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_APK_PUBLISHED',
      'System',
      versionName,
      `Published official Android APK v${versionName} (${req.file.originalname}, ${req.file.buffer.length} bytes, sha256=${sha256.slice(0, 16)})`
    );

    res.status(201).json({
      ok: true,
      release: getLatestActiveRelease(),
      download_url: '/api/public/android-apk/download',
    });
  }
);

// 4. Admin-only: Configure Digital Asset Links (/.well-known/assetlinks.json) for fullscreen TWA APK
androidApkRouter.get('/admin/android-apk/assetlinks', requireAuth, requireRole('admin'), (_req, res) => {
  ensureAndroidApkTables();
  const cfg = db
    .prepare(`SELECT package_name, sha256_fingerprints, updated_by, updated_at FROM android_assetlinks_config WHERE id = 1`)
    .get() as
    | { package_name: string; sha256_fingerprints: string; updated_by: string; updated_at: string }
    | undefined;
  res.json({
    ok: true,
    package_name: cfg?.package_name || '',
    sha256_fingerprints: cfg?.sha256_fingerprints || '',
    updated_at: cfg?.updated_at || '',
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

    if (packageName && !/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(packageName)) {
      res.status(400).json({ error: 'Invalid Android package name format (example: com.gulshankumar.cms).' });
      return;
    }

    const fingerprints = rawFingerprints
      .split(/[\n,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    for (const fp of fingerprints) {
      if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fp)) {
        res.status(400).json({
          error: `Invalid SHA-256 fingerprint "${fp}". Expected 32 colon-separated hex pairs (AA:BB:CC:...).`,
        });
        return;
      }
    }

    db.prepare(
      `INSERT INTO android_assetlinks_config (id, package_name, sha256_fingerprints, updated_by, updated_at)
       VALUES (1, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         package_name = excluded.package_name,
         sha256_fingerprints = excluded.sha256_fingerprints,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(packageName, fingerprints.join('\n'), req.user!.email);

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'ANDROID_ASSETLINKS_UPDATED',
      'System',
      packageName || 'cleared',
      `Updated Android Digital Asset Links for package ${packageName || '(none)'} (${fingerprints.length} SHA-256 fingerprint(s))`
    );

    res.json({
      ok: true,
      package_name: packageName,
      sha256_fingerprints: fingerprints.join('\n'),
      well_known_url: '/.well-known/assetlinks.json',
    });
  }
);
