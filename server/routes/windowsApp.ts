import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import JSZip from 'jszip';
import multer from 'multer';
import { UPLOADS_BACKUP_DIR, UPLOADS_DIR, checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import { createDrAgentToken } from '../disasterRecovery.ts';

export const windowsAppRouter = Router();

const MAX_WIN_APP_BYTES = 200 * 1024 * 1024; // 200 MB max (.exe / .msi / .zip installer)
const TMP_WIN_DIR = path.resolve(UPLOADS_DIR, '.tmp-winapp');
const WINDOWS_PROJECT_DIR = path.resolve(process.cwd(), 'windows-app');
const ALLOWED_INSTALLER_EXTS = new Set(['.exe', '.msi', '.zip']);

interface WindowsAppReleaseRow {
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

interface ExternalWinConfigRow {
  external_exe_url: string;
  version_name: string;
  release_notes: string;
  updated_by: string;
  updated_at: string;
}

let winTablesReady = false;
function ensureWindowsAppTables() {
  if (winTablesReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS windows_app_releases (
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

    CREATE TABLE IF NOT EXISTS windows_app_download_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      external_exe_url TEXT NOT NULL DEFAULT '',
      version_name TEXT NOT NULL DEFAULT '',
      release_notes TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  winTablesReady = true;
}

const winUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        fs.mkdirSync(TMP_WIN_DIR, { recursive: true });
        cb(null, TMP_WIN_DIR);
      } catch (err) {
        cb(err as Error, TMP_WIN_DIR);
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `win-upload-${crypto.randomUUID()}.tmp`);
    },
  }),
  limits: {
    fileSize: MAX_WIN_APP_BYTES,
    files: 1,
  },
});

function handleWinSingleUpload(req: Request, res: Response, next: NextFunction) {
  winUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Windows installer exceeds maximum supported size (200 MB).' });
        return;
      }
      res.status(400).json({ error: `Upload error: ${err.message}` });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to receive Windows installer file.' });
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

async function isValidWindowsInstallerFile(
  filePath: string,
  ext: string
): Promise<{ valid: boolean; sizeBytes: number; reason?: string }> {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 128) {
    return { valid: false, sizeBytes: stat.size, reason: 'File is too small to be a valid Windows application package.' };
  }

  const header = Buffer.alloc(64);
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(fd, header, 0, 64, 0);
    if (ext === '.exe') {
      // Standard Windows PE executable starts with 'MZ' (0x4D 0x5A) and has e_lfanew pointing to 'PE\0\0'
      if (bytesRead < 64 || header[0] !== 0x4d || header[1] !== 0x5a) {
        return { valid: false, sizeBytes: stat.size, reason: 'Invalid Windows .exe header (missing MZ executable signature).' };
      }
      const peOffset = header.readUInt32LE(60);
      if (peOffset >= 64 && peOffset + 4 <= stat.size) {
        const peSig = Buffer.alloc(4);
        const peRead = fs.readSync(fd, peSig, 0, 4, peOffset);
        if (peRead === 4 && peSig[0] === 0x50 && peSig[1] === 0x45 && peSig[2] === 0x00 && peSig[3] === 0x00) {
          return { valid: true, sizeBytes: stat.size };
        }
        return { valid: false, sizeBytes: stat.size, reason: 'Invalid Windows PE executable signature.' };
      }
      return { valid: false, sizeBytes: stat.size, reason: 'Malformed Windows .exe PE header offset.' };
    }

    if (ext === '.msi') {
      // MSI installers use Microsoft Compound File Binary Format (D0 CF 11 E0 A1 B1 1A E1)
      const isCfbf =
        bytesRead >= 8 &&
        header[0] === 0xd0 &&
        header[1] === 0xcf &&
        header[2] === 0x11 &&
        header[3] === 0xe0 &&
        header[4] === 0xa1 &&
        header[5] === 0xb1 &&
        header[6] === 0x1a &&
        header[7] === 0xe1;
      if (!isCfbf) {
        return { valid: false, sizeBytes: stat.size, reason: 'Invalid Windows .msi installer signature.' };
      }
      return { valid: true, sizeBytes: stat.size };
    }

    if (ext === '.zip') {
      const hasZipMagic =
        bytesRead >= 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
      if (!hasZipMagic) {
        return { valid: false, sizeBytes: stat.size, reason: 'Invalid ZIP archive header.' };
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  if (ext === '.zip') {
    try {
      const buf = fs.readFileSync(filePath);
      await JSZip.loadAsync(buf);
      return { valid: true, sizeBytes: stat.size };
    } catch {
      return { valid: false, sizeBytes: stat.size, reason: 'Corrupted or unreadable ZIP package.' };
    }
  }

  return { valid: false, sizeBytes: stat.size, reason: 'Unsupported Windows package format. Upload .exe, .msi, or .zip.' };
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

function getLatestActiveWinRelease(): WindowsAppReleaseRow | undefined {
  ensureWindowsAppTables();
  return db
    .prepare(
      `SELECT id, version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active, download_count, created_at
       FROM windows_app_releases
       WHERE is_active = 1
       ORDER BY id DESC
       LIMIT 1`
    )
    .get() as WindowsAppReleaseRow | undefined;
}

function resolveWinFilePath(storageName: string): string | null {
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

function deleteConfinedWinFiles(storageName: string) {
  const cleanName = path.basename(storageName).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanName) return;
  const activePath = path.resolve(UPLOADS_DIR, cleanName);
  const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, cleanName);
  if (activePath.startsWith(UPLOADS_DIR + path.sep)) safeUnlink(activePath);
  if (mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) safeUnlink(mirrorPath);
}

function sanitizeWinDownloadFilename(versionName: string, originalName: string): string {
  const ext = path.extname(originalName).toLowerCase();
  const safeExt = ALLOWED_INSTALLER_EXTS.has(ext) ? ext : '.exe';
  const safeVersion = versionName.replace(/[^a-zA-Z0-9._-]/g, '_') || '1.0.0';
  return `GK-CMS-Windows-v${safeVersion}${safeExt}`;
}

function getInstallerContentType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.msi') return 'application/x-msi';
  if (ext === '.zip') return 'application/zip';
  return 'application/vnd.microsoft.portable-executable';
}

function getExternalWinConfig(): ExternalWinConfigRow {
  ensureWindowsAppTables();
  const row = db
    .prepare(
      `SELECT external_exe_url, version_name, release_notes, updated_by, updated_at
       FROM windows_app_download_config WHERE id = 1`
    )
    .get() as ExternalWinConfigRow | undefined;
  return (
    row || {
      external_exe_url: '',
      version_name: '',
      release_notes: '',
      updated_by: '',
      updated_at: '',
    }
  );
}

function isValidExternalExeUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { valid: true, normalized: '' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Please enter a valid HTTPS URL for the Windows .exe installer.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', error: 'External Windows .exe download URL must use secure https://.' };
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
    return { valid: false, normalized: '', error: 'External download URL must point to a public HTTPS host.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

function buildAllowedOriginsCSharpList(appOrigin: string): string {
  const origins = new Set<string>();
  const clean = appOrigin.trim().replace(/\/+$/, '');
  if (clean && /^https?:\/\//i.test(clean)) {
    origins.add(clean);
    if (clean.includes('://ais-dev-')) origins.add(clean.replace('://ais-dev-', '://ais-pre-'));
    if (clean.includes('://ais-pre-')) origins.add(clean.replace('://ais-pre-', '://ais-dev-'));
  }
  origins.add('http://localhost:3000');
  origins.add('http://127.0.0.1:3000');
  return Array.from(origins)
    .map((o) => `            "${o.replace(/["\\\r\n]/g, '')}"`)
    .join(',\r\n');
}

// 1. Public metadata endpoint: checks whether a compiled Windows .exe / .msi / .zip release is published
windowsAppRouter.get('/public/windows-app/info', (_req: Request, res: Response) => {
  const release = getLatestActiveWinRelease();
  const extCfg = getExternalWinConfig();
  const kitAvailable = fs.existsSync(path.join(WINDOWS_PROJECT_DIR, 'GK_CMS_Desktop.cs'));

  if (release) {
    const filePath = resolveWinFilePath(release.storage_name);
    if (filePath) {
      res.json({
        available: true,
        source: 'uploaded_exe',
        kit_available: kitAvailable,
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
          download_url: '/api/public/windows-app/download',
          is_external: false,
        },
      });
      return;
    }
  }

  const extCheck = isValidExternalExeUrl(extCfg.external_exe_url);
  if (extCheck.valid && extCheck.normalized) {
    res.json({
      available: true,
      source: 'external_url',
      kit_available: kitAvailable,
      release: {
        id: 0,
        version_name: extCfg.version_name || '1.1.0',
        release_notes: extCfg.release_notes || '',
        original_name: `GK-CMS-Windows-v${extCfg.version_name || '1.1.0'}.exe`,
        size_bytes: 0,
        sha256: '',
        uploaded_by: extCfg.updated_by || 'admin',
        download_count: 0,
        created_at: extCfg.updated_at || '',
        download_url: extCheck.normalized,
        is_external: true,
      },
    });
    return;
  }

  res.json({
    available: false,
    source: 'none',
    kit_available: kitAvailable,
    release: null,
    message:
      'Use the 1-Click Windows .exe App Builder Kit below to generate GK_CMS_Desktop.exe natively on Windows, or install immediately via Edge/Chrome Desktop App mode.',
  });
});

// 2. Public binary download for the active Windows installer (.exe / .msi / .zip)
windowsAppRouter.get('/public/windows-app/download', (_req: Request, res: Response) => {
  const release = getLatestActiveWinRelease();
  if (!release) {
    res.status(404).json({ error: 'No Windows .exe installer has been published by Admin yet.' });
    return;
  }
  const filePath = resolveWinFilePath(release.storage_name);
  if (!filePath) {
    res.status(404).json({ error: 'Published Windows installer file could not be found on disk.' });
    return;
  }

  try {
    db.prepare(`UPDATE windows_app_releases SET download_count = COALESCE(download_count, 0) + 1 WHERE id = ?`).run(
      release.id
    );
  } catch {
    // non-fatal counter update
  }

  const downloadName = sanitizeWinDownloadFilename(release.version_name, release.original_name);
  res.setHeader('Content-Type', getInstallerContentType(downloadName));
  res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(filePath);
});

async function buildWindowsExeKitZipBuffer(
  safeOrigin: string,
  autoConfig?: Record<string, unknown>
): Promise<Buffer> {
  const safeAppUrl = `${safeOrigin}/`.replace(/["\\\r\n]/g, '');
  const allowedOriginsCs = buildAllowedOriginsCSharpList(safeOrigin);

  const zip = new JSZip();
  const rootFolder = zip.folder('GK-CMS-Windows-App-Kit')!;

  const addDirRecursive = (absDir: string, relPrefix: string) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      const fullPath = path.resolve(absDir, entry.name);
      if (!fullPath.startsWith(WINDOWS_PROJECT_DIR + path.sep)) continue;
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        addDirRecursive(fullPath, relPath);
      } else if (entry.isFile()) {
        if (relPath === 'GK_CMS_Desktop.cs') {
          let content = fs.readFileSync(fullPath, 'utf8');
          content = content.replace('__GK_CMS_APP_URL__', safeAppUrl);
          content = content.replace('"__GK_CMS_ALLOWED_ORIGINS__"', allowedOriginsCs);
          rootFolder.file(relPath, content);
        } else if (relPath === 'electron-app/main.js') {
          let content = fs.readFileSync(fullPath, 'utf8');
          content = content.replace('__GK_CMS_APP_URL__', safeAppUrl);
          rootFolder.file(relPath, content);
        } else {
          rootFolder.file(relPath, fs.readFileSync(fullPath));
        }
      }
    }
  };

  addDirRecursive(WINDOWS_PROJECT_DIR, '');

  if (autoConfig && Object.keys(autoConfig).length > 0) {
    rootFolder.file('gk_cms_autoconfig.json', JSON.stringify(autoConfig, null, 2));
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

// 3. Authenticated users: Download ready-to-compile Native Windows .exe Builder Kit + Electron project (.zip)
windowsAppRouter.get('/windows-app/download-exe-kit', requireAuth, async (req: AuthedRequest, res: Response) => {
  try {
    if (!fs.existsSync(path.join(WINDOWS_PROJECT_DIR, 'GK_CMS_Desktop.cs'))) {
      res.status(404).json({ error: 'Windows Desktop App kit files are not available on the server.' });
      return;
    }

    const rawOrigin = getRequestOrigin(req);
    const parsedOrigin = new URL(rawOrigin);
    const safeOrigin = `${parsedOrigin.protocol}//${parsedOrigin.host}`;
    const buffer = await buildWindowsExeKitZipBuffer(safeOrigin);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="GK-CMS-Windows-App-EXE-Kit.zip"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to generate Windows App .exe Builder Kit.',
    });
  }
});

// 3b. Admin-only: 1-Click Auto-Link & Download Pre-Configured Windows Startup DR Kit (.zip)
windowsAppRouter.post(
  '/admin/windows-app/download-linked-dr-kit',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    try {
      if (!fs.existsSync(path.join(WINDOWS_PROJECT_DIR, 'GK_CMS_Desktop.cs'))) {
        res.status(404).json({ error: 'Windows Desktop App kit files are not available on the server.' });
        return;
      }

      const rawOrigin = getRequestOrigin(req);
      const parsedOrigin = new URL(rawOrigin);
      const safeOrigin = `${parsedOrigin.protocol}//${parsedOrigin.host}`;
      const safeAppUrl = `${safeOrigin}/`;

      const agentName = String(req.body?.agent_name || 'Office Main Windows PC').trim().slice(0, 80) || 'Office Main Windows PC';
      const drPrimaryFolder = String(req.body?.primary_folder || '').trim().slice(0, 220);
      const drSecondaryFolder = String(req.body?.secondary_folder || '').trim().slice(0, 220);
      const bridgeToken = String(req.body?.bridge_token || '').trim().slice(0, 128);

      const created = createDrAgentToken(agentName, req.user!.email, undefined, {
        replaceUnusedSameName: true,
      });
      checkpointDatabase();
      await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
      logActivity(
        req.user,
        'dr_linked_kit_downloaded',
        `Generated 1-Click Pre-Linked Windows Startup Kit for "${created.agent.agent_name}" (${created.agent.token_prefix})`
      );

      const autoConfig: Record<string, unknown> = {
        appUrl: safeAppUrl,
        drToken: created.raw_token,
        drEnabled: true,
        drStartWithWindows: true,
        ...(drPrimaryFolder ? { drPrimaryFolder } : {}),
        ...(drSecondaryFolder ? { drSecondaryFolder } : {}),
        ...(bridgeToken ? { bridgeToken } : {}),
      };

      const buffer = await buildWindowsExeKitZipBuffer(safeOrigin, autoConfig);

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="GK-CMS-Windows-DR-Linked-Kit.zip"');
      res.setHeader('X-DR-Agent-Name', created.agent.agent_name);
      res.setHeader('X-DR-Token-Prefix', created.agent.token_prefix);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to build 1-Click Pre-Linked Windows Startup Kit.',
      });
    }
  }
);

// 4. Admin-only: Get & update external HTTPS Windows .exe URL configuration
windowsAppRouter.get('/admin/windows-app/external-url', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  res.json({ ok: true, config: getExternalWinConfig() });
});

windowsAppRouter.put(
  '/admin/windows-app/external-url',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureWindowsAppTables();
    const rawUrl = String(req.body?.external_exe_url || '').trim();
    const versionName = String(req.body?.version_name || '').trim().slice(0, 40);
    const releaseNotes = String(req.body?.release_notes || '').trim().slice(0, 500);

    const urlCheck = isValidExternalExeUrl(rawUrl);
    if (!urlCheck.valid) {
      res.status(400).json({ error: urlCheck.error || 'Invalid external Windows .exe URL.' });
      return;
    }

    db.prepare(
      `INSERT INTO windows_app_download_config (id, external_exe_url, version_name, release_notes, updated_by, updated_at)
       VALUES (1, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         external_exe_url = excluded.external_exe_url,
         version_name = excluded.version_name,
         release_notes = excluded.release_notes,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(urlCheck.normalized, versionName, releaseNotes, req.user!.email);
    checkpointDatabase();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'WINDOWS_APP_EXTERNAL_URL_UPDATED',
      'System',
      versionName || 'external',
      urlCheck.normalized
        ? `Configured external Windows .exe URL (${urlCheck.normalized}, v${versionName || '1.1.0'})`
        : 'Cleared external Windows .exe download URL'
    );

    res.json({ ok: true, config: getExternalWinConfig() });
  }
);

// 5. Admin-only: List all uploaded Windows .exe / .msi / .zip releases
windowsAppRouter.get('/admin/windows-app/releases', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
  ensureWindowsAppTables();
  const rows = db
    .prepare(
      `SELECT id, version_name, release_notes, original_name, storage_name, file_id, size_bytes, sha256, uploaded_by, is_active, download_count, created_at
       FROM windows_app_releases
       ORDER BY id DESC`
    )
    .all() as WindowsAppReleaseRow[];

  const releases = rows.map((r) => ({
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
    file_exists: Boolean(resolveWinFilePath(r.storage_name)),
    download_url: r.is_active ? '/api/public/windows-app/download' : `/api/admin/windows-app/releases/${r.id}/download`,
  }));

  res.json({ ok: true, releases });
});

// 6. Admin-only: Download a specific historical Windows release by ID
windowsAppRouter.get(
  '/admin/windows-app/releases/:id/download',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    ensureWindowsAppTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }
    const release = db
      .prepare(`SELECT id, version_name, original_name, storage_name FROM windows_app_releases WHERE id = ?`)
      .get(id) as { id: number; version_name: string; original_name: string; storage_name: string } | undefined;
    if (!release) {
      res.status(404).json({ error: 'Windows app release not found.' });
      return;
    }
    const filePath = resolveWinFilePath(release.storage_name);
    if (!filePath) {
      res.status(404).json({ error: 'Installer file could not be found on disk.' });
      return;
    }

    const downloadName = sanitizeWinDownloadFilename(release.version_name, release.original_name);
    res.setHeader('Content-Type', getInstallerContentType(downloadName));
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  }
);

// 7. Admin-only: Upload & publish compiled Windows .exe / .msi / .zip installer
windowsAppRouter.post(
  '/admin/windows-app/upload',
  requireAuth,
  requireRole('admin'),
  handleWinSingleUpload,
  async (req: AuthedRequest, res: Response) => {
    ensureWindowsAppTables();
    const tempPath = req.file?.path;
    if (!req.file || !tempPath) {
      res.status(400).json({ error: 'Please select a valid .exe, .msi, or .zip Windows installer file to upload.' });
      return;
    }

    try {
      const originalName = path.basename(String(req.file.originalname || '')).slice(0, 180);
      const ext = path.extname(originalName).toLowerCase();
      if (!ALLOWED_INSTALLER_EXTS.has(ext)) {
        safeUnlink(tempPath);
        res.status(400).json({ error: 'Only valid Windows .exe, .msi, or .zip installer files are allowed.' });
        return;
      }

      const validation = await isValidWindowsInstallerFile(tempPath, ext);
      if (!validation.valid) {
        safeUnlink(tempPath);
        res.status(400).json({
          error: validation.reason || 'Uploaded file is not a valid Windows executable or installer package.',
        });
        return;
      }

      const versionName = String(req.body?.version_name || '1.1.0').trim().slice(0, 40) || '1.1.0';
      const releaseNotes = String(req.body?.release_notes || '').trim().slice(0, 500);
      const sha256 = await computeFileSha256(tempPath);
      const fileId = crypto.randomUUID();
      const storageName = `gk-cms-windows-${fileId}${ext}`;

      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });

      const activePath = path.resolve(UPLOADS_DIR, storageName);
      const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, storageName);
      if (!activePath.startsWith(UPLOADS_DIR + path.sep) || !mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
        safeUnlink(tempPath);
        res.status(400).json({ error: 'Invalid storage filename.' });
        return;
      }

      fs.copyFileSync(tempPath, activePath);
      fs.chmodSync(activePath, 0o600);
      fs.copyFileSync(activePath, mirrorPath);
      fs.chmodSync(mirrorPath, 0o600);
      safeUnlink(tempPath);

      try {
        db.transaction(() => {
          db.prepare(
            `INSERT INTO files (id, original_name, storage_name, mime_type, size_bytes, uploaded_by, module)
             VALUES (?, ?, ?, ?, ?, ?, 'windows_app')`
          ).run(fileId, originalName, storageName, getInstallerContentType(originalName), validation.sizeBytes, req.user!.id);

          db.prepare(`UPDATE windows_app_releases SET is_active = 0 WHERE is_active = 1`).run();
          db.prepare(
            `INSERT INTO windows_app_releases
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
        deleteConfinedWinFiles(storageName);
        throw dbErr;
      }

      checkpointDatabase();

      const syncPromise = persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user!.email,
        forceMirrorRecords: true,
      }).catch(() => {});
      if (validation.sizeBytes <= 15 * 1024 * 1024) {
        await syncPromise;
      }

      logActivity(
        req.user,
        'WINDOWS_APP_PUBLISHED',
        'System',
        versionName,
        `Published Windows App v${versionName} (${originalName}, ${validation.sizeBytes} bytes, sha256=${sha256.slice(0, 16)})`
      );

      res.status(201).json({
        ok: true,
        release: getLatestActiveWinRelease(),
        download_url: '/api/public/windows-app/download',
      });
    } catch (err) {
      safeUnlink(tempPath);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save uploaded Windows installer.' });
    }
  }
);

// 8. Admin-only: Activate / switch active Windows release
windowsAppRouter.put(
  '/admin/windows-app/releases/:id/activate',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureWindowsAppTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }

    const release = db
      .prepare(`SELECT id, version_name, storage_name FROM windows_app_releases WHERE id = ?`)
      .get(id) as { id: number; version_name: string; storage_name: string } | undefined;

    if (!release) {
      res.status(404).json({ error: 'Windows release not found.' });
      return;
    }
    const filePath = resolveWinFilePath(release.storage_name);
    if (!filePath) {
      res.status(404).json({ error: 'Cannot activate this release because its installer file is missing on disk.' });
      return;
    }

    db.transaction(() => {
      db.prepare(`UPDATE windows_app_releases SET is_active = 0 WHERE is_active = 1`).run();
      db.prepare(`UPDATE windows_app_releases SET is_active = 1 WHERE id = ?`).run(id);
    })();
    checkpointDatabase();

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'WINDOWS_APP_ACTIVATED',
      'System',
      release.version_name,
      `Switched active Windows App download to v${release.version_name} (release #${id})`
    );

    res.json({
      ok: true,
      release: getLatestActiveWinRelease(),
      download_url: '/api/public/windows-app/download',
    });
  }
);

// 9. Admin-only: Delete a Windows release
windowsAppRouter.delete(
  '/admin/windows-app/releases/:id',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    ensureWindowsAppTables();
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid release ID.' });
      return;
    }

    const release = db
      .prepare(`SELECT id, version_name, original_name, storage_name, file_id FROM windows_app_releases WHERE id = ?`)
      .get(id) as { id: number; version_name: string; original_name: string; storage_name: string; file_id: string } | undefined;

    if (!release) {
      res.status(404).json({ error: 'Windows release not found.' });
      return;
    }

    db.transaction(() => {
      db.prepare(`DELETE FROM windows_app_releases WHERE id = ?`).run(id);
      if (release.file_id) {
        db.prepare(`DELETE FROM files WHERE id = ? AND module = 'windows_app'`).run(release.file_id);
      }
    })();
    checkpointDatabase();

    deleteConfinedWinFiles(release.storage_name);

    await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user!.email,
    }).catch(() => {});

    logActivity(
      req.user,
      'WINDOWS_APP_DELETED',
      'System',
      release.version_name,
      `Deleted Windows App release v${release.version_name} (${release.original_name}, release #${id})`
    );

    res.json({ ok: true, deleted_id: id });
  }
);
