import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { UPLOADS_DIR, checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, resolveUserFromAuthHeader, type AuthedRequest } from '../auth.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import { broadcastDataChange } from '../dataChangeEvents.ts';
import {
  authenticateDrAgentToken,
  buildUploadedFilesManifest,
  createCompleteDrBundleZip,
  createDrAgentToken,
  createLiveDrSnapshotTempFile,
  ensureDisasterRecoveryTables,
  exportSanitizedConfiguration,
  exportUploadedFilesBatch,
  getDefaultDrContext,
  getDrOfflineDriveConfig,
  getDrOverview,
  recordDrHeartbeat,
  recordDrVerifiedCheckpoint,
  resolveDrAgentFileDownload,
  restoreCompleteDrPackage,
  revokeDrAgent,
  runDrDryRunVerification,
  toggleDrAgent,
  updateDrOfflineDriveConfig,
  type DrAgentRecord,
} from '../disasterRecovery.ts';

export const disasterRecoveryRouter = Router();

const MAX_DR_RESTORE_BYTES = 200 * 1024 * 1024; // 200 MB complete DR package (.zip / .db / .gkenc)
const TMP_DR_DIR = path.resolve(UPLOADS_DIR, '.tmp-dr');

const drUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        fs.mkdirSync(TMP_DR_DIR, { recursive: true });
        cb(null, TMP_DR_DIR);
      } catch (err) {
        cb(err as Error, TMP_DR_DIR);
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `dr-restore-${crypto.randomUUID()}.tmp`);
    },
  }),
  limits: {
    fileSize: MAX_DR_RESTORE_BYTES,
    files: 1,
  },
});

function handleDrUpload(req: Request, res: Response, next: NextFunction) {
  drUpload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Disaster recovery package exceeds 200 MB upload limit.' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to receive restore package.' });
  });
}

function safeUnlink(fp: string | null | undefined) {
  if (!fp) return;
  try {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch {
    // ignore cleanup failure
  }
}

interface DrAgentRequest extends AuthedRequest {
  drAgent?: DrAgentRecord | null;
}

/**
 * Authorizes either:
 * 1. A revocable scoped DR Agent Token (`X-DR-Agent-Token: GK_DR_...`) — read/heartbeat/ack only
 * 2. Or an authenticated Admin user
 */
function requireDrAgentOrAdmin(req: DrAgentRequest, res: Response, next: NextFunction) {
  ensureDisasterRecoveryTables();
  const rawAgentToken = String(req.headers['x-dr-agent-token'] || '').trim();
  if (rawAgentToken) {
    const agent = authenticateDrAgentToken(rawAgentToken);
    if (!agent) {
      res.status(401).json({ error: 'Invalid or paused DR Sync Agent token.' });
      return;
    }
    req.drAgent = agent;
    next();
    return;
  }

  const user = req.user || resolveUserFromAuthHeader(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required (provide Admin session or X-DR-Agent-Token).' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Admin role or valid DR Agent token required.' });
    return;
  }
  req.user = user;
  req.drAgent = null;
  next();
}

// ============================================================================
// ADMIN DR CONTROL & RESTORE ENDPOINTS
// ============================================================================

disasterRecoveryRouter.get(
  '/admin/dr/overview',
  requireAuth,
  requireRole('admin'),
  (_req: AuthedRequest, res: Response) => {
    try {
      res.json({ ok: true, ...getDrOverview() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load DR status.' });
    }
  }
);

disasterRecoveryRouter.post(
  '/admin/dr/agents',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    try {
      const agentName = String(req.body?.agent_name || 'Office Hard Disk PC').trim();
      const replaceUnused = Boolean(req.body?.replace_unused);
      const created = createDrAgentToken(agentName, req.user!.email, getDefaultDrContext(), {
        replaceUnusedSameName: replaceUnused,
      });
      checkpointDatabase();
      await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
      logActivity(req.user, 'dr_agent_created', `Created Windows DR Startup Sync token for "${created.agent.agent_name}"`);
      res.json({ ok: true, ...created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create DR Sync Agent token.' });
    }
  }
);

disasterRecoveryRouter.put(
  '/admin/dr/agents/:id/toggle',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid agent id.' });
      return;
    }
    const isActive = Boolean(req.body?.is_active);
    const updated = toggleDrAgent(id, isActive);
    if (!updated) {
      res.status(404).json({ error: 'DR agent not found.' });
      return;
    }
    checkpointDatabase();
    await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
    logActivity(req.user, 'dr_agent_toggled', `${isActive ? 'Enabled' : 'Paused'} DR agent #${id}`);
    res.json({ ok: true, id, is_active: isActive ? 1 : 0 });
  }
);

disasterRecoveryRouter.delete(
  '/admin/dr/agents/:id',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid agent id.' });
      return;
    }
    const removed = revokeDrAgent(id);
    if (!removed) {
      res.status(404).json({ error: 'DR agent not found.' });
      return;
    }
    checkpointDatabase();
    await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
    logActivity(req.user, 'dr_agent_revoked', `Revoked DR agent #${id}`);
    res.json({ ok: true, id });
  }
);

disasterRecoveryRouter.post(
  '/admin/dr/dry-run-verify',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    try {
      const report = await runDrDryRunVerification();
      logActivity(
        req.user,
        'dr_dry_run_verify',
        `Ran full DR verification (DB=${report.db_integrity}, files=${report.files_verified}/${report.files_checked})`
      );
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'DR dry-run verification failed.' });
    }
  }
);

disasterRecoveryRouter.get(
  '/admin/dr/download-bundle',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    try {
      const bundle = await createCompleteDrBundleZip();
      logActivity(
        req.user,
        'dr_bundle_downloaded',
        `Downloaded complete DR package (${bundle.totalRows} rows, ${bundle.fileCount} files)`
      );
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${bundle.filename}"`);
      res.setHeader('X-Backup-SHA256', bundle.dbSha256);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.send(bundle.buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build complete DR archive.' });
    }
  }
);

disasterRecoveryRouter.post(
  '/admin/dr/complete-restore',
  requireAuth,
  requireRole('admin'),
  handleDrUpload,
  async (req: AuthedRequest, res: Response) => {
    const tempPath = req.file?.path;
    try {
      const confirmPhrase = String(req.body?.confirm || '').trim();
      if (confirmPhrase !== 'RESTORE BACKUP') {
        res.status(400).json({ error: 'Type RESTORE BACKUP to confirm complete database & files restore.' });
        return;
      }
      if (!req.file || !tempPath) {
        res.status(400).json({ error: 'Please select a DR .zip bundle, .db backup, or .db.gkenc backup file.' });
        return;
      }
      const rawBuf = fs.readFileSync(tempPath);
      const report = await restoreCompleteDrPackage(
        rawBuf,
        req.file.originalname || 'dr-package',
        req.user!.email,
        getDefaultDrContext()
      );
      checkpointDatabase({ sync: true });
      await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user!.email,
      }).catch(() => {});
      broadcastDataChange('/admin/dr/complete-restore', { hasFileChange: true });
      logActivity(
        req.user,
        'dr_complete_restore',
        `Restored ${report.restored_tables.length} tables & ${report.restored_files_count} files from ${report.restored_from}`
      );
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Complete DR restore failed.' });
    } finally {
      safeUnlink(tempPath);
    }
  }
);

// ============================================================================
// SCOPED WINDOWS DR AGENT SYNC ENDPOINTS (X-DR-Agent-Token OR Admin Session)
// ============================================================================

disasterRecoveryRouter.get('/dr/agent/status', requireDrAgentOrAdmin, (req: DrAgentRequest, res: Response) => {
  ensureDisasterRecoveryTables();
  const pendingAgg = db
    .prepare(
      `SELECT COUNT(*) as pending_count,
              COALESCE(MAX(seq_id), 0) as latest_pending_seq
       FROM dr_backup_queue WHERE status = 'pending'`
    )
    .get() as { pending_count: number; latest_pending_seq: number };
  const maxSeqRow = db.prepare(`SELECT COALESCE(MAX(seq_id), 0) as max_seq FROM dr_backup_queue`).get() as {
    max_seq: number;
  };
  const files = buildUploadedFilesManifest();

  res.json({
    ok: true,
    agent_id: req.drAgent?.id || null,
    agent_name: req.drAgent?.agent_name || req.user?.email || 'admin',
    pending_count: Number(pendingAgg.pending_count || 0),
    latest_seq_id: Number(maxSeqRow.max_seq || 0),
    last_verified_seq: req.drAgent?.last_verified_seq || 0,
    last_verified_at: req.drAgent?.last_verified_at || null,
    files_count: files.length,
    server_time: new Date().toISOString(),
  });
});

disasterRecoveryRouter.get('/dr/agent/snapshot', requireDrAgentOrAdmin, async (req: DrAgentRequest, res: Response) => {
  let tmpPath: string | null = null;
  try {
    const snap = await createLiveDrSnapshotTempFile();
    tmpPath = snap.tmpPath;
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', 'attachment; filename="GK_CMS_Live_Database.db"');
    res.setHeader('X-Backup-SHA256', snap.sha256);
    res.setHeader('X-Backup-Size', String(snap.sizeBytes));
    res.setHeader('X-Backup-Integrity', snap.integrity);
    res.setHeader('X-Change-Seq', String(snap.latestQueueSeq));
    res.setHeader('Cache-Control', 'no-store');
    const stream = fs.createReadStream(snap.tmpPath);
    stream.on('close', () => safeUnlink(tmpPath));
    stream.on('error', () => safeUnlink(tmpPath));
    stream.pipe(res);
  } catch (err) {
    safeUnlink(tmpPath);
    if (!res.headersSent) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create verified DR snapshot.' });
    }
  }
});

disasterRecoveryRouter.get('/dr/agent/sanitized-config', requireDrAgentOrAdmin, (_req: DrAgentRequest, res: Response) => {
  try {
    res.json({ ok: true, config: exportSanitizedConfiguration() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to export sanitized config.' });
  }
});

disasterRecoveryRouter.get('/dr/agent/files-manifest', requireDrAgentOrAdmin, (_req: DrAgentRequest, res: Response) => {
  try {
    const files = buildUploadedFilesManifest();
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read uploaded files manifest.' });
  }
});

disasterRecoveryRouter.get('/dr/agent/file/:key', requireDrAgentOrAdmin, (req: DrAgentRequest, res: Response) => {
  try {
    const key = decodeURIComponent(String(req.params.key || '').trim());
    const resolved = resolveDrAgentFileDownload(key);
    if (!resolved) {
      res.status(404).json({ error: `Uploaded file "${key}" was not found on server disk.` });
      return;
    }
    res.setHeader('Content-Type', resolved.mimeType || 'application/octet-stream');
    res.setHeader('X-File-SHA256', resolved.sha256);
    res.setHeader('X-File-Size', String(resolved.sizeBytes));
    res.setHeader('X-Storage-Name', resolved.storageName);
    res.setHeader('Content-Length', String(resolved.sizeBytes));
    res.setHeader('Cache-Control', 'no-store');
    const stream = fs.createReadStream(resolved.diskPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: `Failed to stream file "${resolved.storageName}".` });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to stream uploaded file.' });
    }
  }
});

disasterRecoveryRouter.post('/dr/agent/files-batch', requireDrAgentOrAdmin, (req: DrAgentRequest, res: Response) => {
  try {
    const keys = Array.isArray(req.body?.keys)
      ? req.body.keys.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    if (keys.length === 0) {
      res.json({ ok: true, files: [] });
      return;
    }
    const files = exportUploadedFilesBatch(keys);
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to export uploaded file batch.' });
  }
});

disasterRecoveryRouter.post('/dr/agent/heartbeat', requireDrAgentOrAdmin, (req: DrAgentRequest, res: Response) => {
  try {
    const isFirstSeen = !req.drAgent?.last_seen_at;
    recordDrHeartbeat(req.drAgent?.id || null, {
      pcHostname: String(req.body?.pcHostname || ''),
      primaryDriveLabel: String(req.body?.primaryDriveLabel || ''),
      secondaryDriveLabel: String(req.body?.secondaryDriveLabel || ''),
      primaryFreeBytes:
        req.body?.primaryFreeBytes !== undefined ? Number(req.body.primaryFreeBytes) : undefined,
      secondaryFreeBytes:
        req.body?.secondaryFreeBytes !== undefined ? Number(req.body.secondaryFreeBytes) : undefined,
      errorMessage: String(req.body?.errorMessage || ''),
    });
    if (isFirstSeen) {
      void persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.drAgent?.agent_name || req.user?.email || 'dr-agent',
      }).catch(() => {});
    }
    res.json({ ok: true, server_time: new Date().toISOString() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Heartbeat update failed.' });
  }
});

disasterRecoveryRouter.post('/dr/agent/ack', requireDrAgentOrAdmin, (req: DrAgentRequest, res: Response) => {
  try {
    const result = recordDrVerifiedCheckpoint(req.drAgent?.id || null, {
      checkpointKey: String(req.body?.checkpointKey || ''),
      seqId: Number(req.body?.seqId || 0),
      dbSha256: String(req.body?.dbSha256 || ''),
      dbSizeBytes: Number(req.body?.dbSizeBytes || 0),
      fileCount: Number(req.body?.fileCount || 0),
      verifiedFilesCount: Number(req.body?.verifiedFilesCount || 0),
      primaryPath: String(req.body?.primaryPath || ''),
      secondaryPath: String(req.body?.secondaryPath || ''),
      secondaryVerified: Boolean(req.body?.secondaryVerified),
      primaryFreeBytes:
        req.body?.primaryFreeBytes !== undefined ? Number(req.body.primaryFreeBytes) : undefined,
      secondaryFreeBytes:
        req.body?.secondaryFreeBytes !== undefined ? Number(req.body.secondaryFreeBytes) : undefined,
      pcHostname: String(req.body?.pcHostname || ''),
      primaryDriveLabel: String(req.body?.primaryDriveLabel || ''),
      secondaryDriveLabel: String(req.body?.secondaryDriveLabel || ''),
    });
    const pendingRow = db
      .prepare(`SELECT COUNT(*) as pending_count FROM dr_backup_queue WHERE status = 'pending'`)
      .get() as { pending_count: number };
    const pendingRemaining = Number(pendingRow?.pending_count || 0);
    if (pendingRemaining === 0) {
      const offlineCfg = getDrOfflineDriveConfig();
      if (offlineCfg.enabled) {
        updateDrOfflineDriveConfig({
          last_status: offlineCfg.pending_drive_cleanup ? 'awaiting_drive_cleanup' : 'idle_hdd_online',
          last_error: '',
        });
      }
    }
    void persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.drAgent?.agent_name || req.user?.email || 'dr-agent',
    }).catch(() => {});
    res.json({ ok: true, ...result, pending_remaining: pendingRemaining });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid DR checkpoint acknowledgment.' });
  }
});
