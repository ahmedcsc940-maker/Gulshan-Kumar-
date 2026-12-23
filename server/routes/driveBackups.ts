import { Router } from 'express';
import {
  createVerifiedSqliteBackup,
  get24HourBackupStatus,
  getBackupConfig,
  listBackupManifestEntries,
  mirrorUploadedFilesToBackup,
  recordBackupRun,
  updateBackupConfig,
} from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import {
  clearOfflineDriveBufferAfterHddVerified,
  disconnectAdminDriveSession,
  getDriveDiagnostics,
  getGoogleDriveStatus,
  getOfflineDriveBufferStatus,
  listGoogleDriveBackups,
  safeRestoreFromGoogleDrive,
  syncOfflineBufferToDriveWhenHddOffline,
  syncUploadedDocumentsToGoogleDrive,
  testRestoreFromGoogleDrive,
  uploadLocalBackupToGoogleDrive,
  verifyAndStoreAdminDriveSession,
} from '../googleDriveBackup.ts';
import { getDrOfflineDriveConfig, updateDrOfflineDriveConfig } from '../disasterRecovery.ts';
import {
  listPermanentServerBackups,
  persistNowToCloudSql,
  restorePermanentServerBackup,
} from '../cloudSqlPersistence.ts';

export const driveBackupsRouter = Router();

function extractDriveToken(req: AuthedRequest): string | null {
  const hdr = req.headers['x-google-drive-token'];
  if (typeof hdr === 'string' && hdr.trim().length >= 20) {
    return hdr.trim();
  }
  return null;
}

function extractRequestOriginMeta(req: AuthedRequest): {
  origin: string | null;
  host: string | null;
  protocol: string | null;
} {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : null;
  const host = req.get('host') || null;
  const protoHeader = req.headers['x-forwarded-proto'];
  const protocol = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol || 'https';
  return { origin: originHeader || null, host, protocol };
}

// ================= BACKUP MANIFEST & SCHEDULE CONFIGURATION =================

driveBackupsRouter.get('/admin/backups/manifest', requireAuth, requireRole('admin'), (_req, res) => {
  res.json({ entries: listBackupManifestEntries(200) });
});

driveBackupsRouter.get('/admin/backups/config', requireAuth, requireRole('admin'), (_req, res) => {
  res.json({ config: getBackupConfig() });
});

driveBackupsRouter.put('/admin/backups/config', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  try {
    const updated = updateBackupConfig((req.body ?? {}) as Record<string, unknown>);
    logActivity(
      req.user,
      'BACKUP_CONFIG_UPDATED',
      'Backup',
      'backup_config',
      `Updated backup schedule: interval=${updated.interval_minutes}m, daily=${updated.retention_daily}, weekly=${updated.retention_weekly}, monthly=${updated.retention_monthly}, auto_drive=${updated.auto_upload_drive}`
    );
    res.json({ ok: true, config: updated });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update backup configuration' });
  }
});

// ================= PRIVATE GOOGLE DRIVE BACKUP DESTINATION =================

driveBackupsRouter.get('/admin/backups/drive/status', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const meta = extractRequestOriginMeta(req);
  const status = await getGoogleDriveStatus(extractDriveToken(req), {
    adminUserId: req.user!.id,
    ...meta,
  });
  res.json(status);
});

driveBackupsRouter.post('/admin/backups/drive/connect', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const meta = extractRequestOriginMeta(req);
  const token = extractDriveToken(req);
  if (!token) {
    res.status(400).json({
      connected: false,
      verified_with_google_api: false,
      error_code: 'MISSING_ACCESS_TOKEN',
      error: 'Missing X-Google-Drive-Token header. Complete Google sign-in and grant Google Drive file access.',
      diagnostics: getDriveDiagnostics({ ...meta, adminUserId: req.user!.id }),
    });
    return;
  }

  try {
    const expiresInSeconds = Number(req.body?.expires_in || 3300);
    const verified = await verifyAndStoreAdminDriveSession({
      adminUserId: req.user!.id,
      accessToken: token,
      expiresInSeconds: Number.isFinite(expiresInSeconds) ? expiresInSeconds : 3300,
      ...meta,
    });
    logActivity(
      req.user,
      'DRIVE_BACKUP_CONNECTED',
      'Backup',
      verified.folders.root_folder_id || '',
      `Verified Google Drive Backup connection for ${verified.user_email || 'Google Account'} (drive.file scope)`
    );
    res.json({ ok: true, ...verified });
  } catch (err: unknown) {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && Number((err as { status?: unknown }).status) >= 400
        ? Number((err as { status?: unknown }).status)
        : 400;
    const errorCode =
      typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : 'DRIVE_VERIFY_FAILED';
    const message = err instanceof Error ? err.message : 'Google Drive API verification failed';
    res.status(status >= 400 && status < 600 ? status : 400).json({
      ok: false,
      connected: false,
      verified_with_google_api: false,
      error_code: errorCode,
      error: message,
      diagnostics: getDriveDiagnostics({ ...meta, adminUserId: req.user!.id }),
    });
  }
});

driveBackupsRouter.post('/admin/backups/drive/disconnect', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  disconnectAdminDriveSession(req.user!.id);
  logActivity(
    req.user,
    'DRIVE_BACKUP_DISCONNECTED',
    'Backup',
    '',
    'Admin disconnected interactive Google Drive backup session'
  );
  res.json({ ok: true, disconnected: true });
});

driveBackupsRouter.get('/admin/backups/drive/files', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  try {
    const result = await listGoogleDriveBackups(extractDriveToken(req), req.user!.id);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list Google Drive backups' });
  }
});

driveBackupsRouter.post(
  '/admin/backups/drive/upload/:filename',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const filename = String(req.params.filename || '');
    try {
      const uploaded = await uploadLocalBackupToGoogleDrive(filename, extractDriveToken(req), req.user!.id);
      logActivity(
        req.user,
        'DRIVE_BACKUP_UPLOADED',
        'Backup',
        filename,
        `Uploaded verified backup ${filename} to private Google Drive (fileId=${uploaded.drive_file_id}, md5_verified=${uploaded.checksum_verified}, deduplicated=${uploaded.already_uploaded})`
      );
      res.json({ ok: true, ...uploaded });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload backup to Google Drive' });
    }
  }
);

driveBackupsRouter.post(
  '/admin/backups/drive/create-and-upload',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const label = String(req.body?.label || 'manual-drive').trim() || 'manual-drive';
    let localBackup: Awaited<ReturnType<typeof createVerifiedSqliteBackup>>;
    try {
      const mirror = mirrorUploadedFilesToBackup();
      localBackup = await createVerifiedSqliteBackup(label);
      recordBackupRun('manual-drive', 'ok', localBackup.filename, localBackup.size_bytes, `mirrored=${mirror.mirroredFiles}`);
      await persistNowToCloudSql({
        snapshotType: 'backup',
        label,
        actorEmail: req.user?.email || 'admin',
      }).catch(() => {});
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create local verified SQLite backup';
      recordBackupRun('manual-drive', 'failed', '', 0, msg);
      res.status(500).json({ error: msg });
      return;
    }

    try {
      const remote = await uploadLocalBackupToGoogleDrive(localBackup.filename, extractDriveToken(req), req.user!.id);
      logActivity(
        req.user,
        'DRIVE_BACKUP_CREATED_AND_UPLOADED',
        'Backup',
        localBackup.filename,
        `Created local verified backup ${localBackup.filename} and verified upload to private Google Drive (${remote.drive_file_id})`
      );
      res.status(201).json({
        ok: true,
        local_status: 'verified',
        remote_status: 'uploaded_verified',
        local_backup: localBackup,
        remote_backup: remote,
        backup24hStatus: get24HourBackupStatus(),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Drive upload failed';
      res.status(201).json({
        ok: true,
        local_status: 'verified',
        remote_status: 'upload_failed',
        local_backup: localBackup,
        remote_error: msg,
        backup24hStatus: get24HourBackupStatus(),
      });
    }
  }
);

driveBackupsRouter.post(
  '/admin/backups/drive/sync-documents',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    try {
      const report = await syncUploadedDocumentsToGoogleDrive(extractDriveToken(req), req.user!.id);
      logActivity(
        req.user,
        'DRIVE_DOCUMENTS_SYNCED',
        'Backup',
        '',
        `Synced uploaded documents to private Google Drive: ${report.newly_uploaded} new, ${report.already_synced} already synced, ${report.failed} failed`
      );
      res.json({ ok: true, ...report });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Document sync to Google Drive failed' });
    }
  }
);

driveBackupsRouter.post(
  '/admin/backups/drive/files/:driveFileId/test-restore',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    try {
      const driveFileId = String(req.params.driveFileId || '');
      const report = await testRestoreFromGoogleDrive(driveFileId, extractDriveToken(req), req.user!.id);
      logActivity(
        req.user,
        'DRIVE_BACKUP_TEST_RESTORE',
        'Backup',
        driveFileId,
        `Isolated dry-run test restore from Google Drive (${report.filename}): passed=${report.passed}, integrity=${report.integrity}, rows=${report.total_rows}`
      );
      res.json(report);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Google Drive test restore failed' });
    }
  }
);

driveBackupsRouter.post(
  '/admin/backups/drive/files/:driveFileId/restore',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const confirmation = String(req.body?.confirmation || '').trim();
    if (confirmation !== 'RESTORE BACKUP') {
      res.status(400).json({
        error: 'Explicit confirmation required: type RESTORE BACKUP exactly to restore a backup from Google Drive.',
      });
      return;
    }
    try {
      const driveFileId = String(req.params.driveFileId || '');
      await persistNowToCloudSql({
        snapshotType: 'pre_restore',
        label: `Pre-Drive-Restore Safety (${driveFileId})`,
        actorEmail: req.user?.email || 'admin',
      }).catch(() => {});
      const result = await safeRestoreFromGoogleDrive(driveFileId, extractDriveToken(req), req.user!.id);
      const liveSync = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user?.email || 'admin',
        forceMirrorRecords: true,
      }).catch(() => null);
      logActivity(
        req.user,
        'DRIVE_BACKUP_RESTORED',
        'Backup',
        driveFileId,
        `Restored verified Google Drive backup (${result.uploaded_filename}) across ${result.restored_tables.length} tables and saved permanently as live server state (pre-restore safety backup: ${result.safety_backup})`
      );
      res.json({
        ok: true,
        ...result,
        permanent_server_synced: Boolean(liveSync?.ok),
        new_revision: liveSync?.revision || '',
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Google Drive restore failed' });
    }
  }
);

// ================= PERMANENT SERVER BACKUP VAULT =================

driveBackupsRouter.get('/admin/backups/server-vault', requireAuth, requireRole('admin'), async (_req, res) => {
  try {
    const result = await listPermanentServerBackups();
    res.json({
      ok: true,
      available: result.configured,
      live: result.live,
      backups: result.backups,
    });
  } catch (err: unknown) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to load permanent server backups.',
    });
  }
});

driveBackupsRouter.post(
  '/admin/backups/server-vault/:snapshotKey/restore',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const confirmation = String(req.body?.confirmation || '').trim();
    if (confirmation !== 'RESTORE BACKUP') {
      res.status(400).json({
        error: 'Explicit confirmation required: type RESTORE BACKUP exactly to restore from a permanent server backup.',
      });
      return;
    }

    try {
      const snapshotKey = String(req.params.snapshotKey || '').trim();
      const result = await restorePermanentServerBackup(snapshotKey, req.user!.email);
      logActivity(
        req.user,
        'PERMANENT_SERVER_BACKUP_RESTORED',
        'Backup',
        snapshotKey,
        `Restored permanent server backup (${snapshotKey}) across ${result.restored_tables.length} tables and ${result.restored_files} uploaded files (pre-restore safety backup: ${result.safety_backup})`
      );
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Permanent server backup restore failed.',
      });
    }
  }
);

// ================= OFFLINE-ONLY GOOGLE DRIVE SAFETY BUFFER (ahmedcsc940@gmail.com) =================

driveBackupsRouter.get('/admin/dr/offline-buffer/status', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  try {
    const hintParam = String(req.query.hdd_online || '').trim().toLowerCase();
    const hddOnlineHint = hintParam === '1' || hintParam === 'true' ? true : hintParam === '0' || hintParam === 'false' ? false : undefined;
    const status = await getOfflineDriveBufferStatus({
      interactiveToken: extractDriveToken(req),
      adminUserId: req.user!.id,
      hddOnlineHint,
    });
    res.json(status);
  } catch (err: unknown) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to inspect Offline Google Drive Buffer status.',
    });
  }
});

driveBackupsRouter.put('/admin/dr/offline-buffer/config', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = getDrOfflineDriveConfig();
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : current.enabled;
    const nextAutoClear =
      body.auto_clear_on_hdd_sync !== undefined
        ? Boolean(body.auto_clear_on_hdd_sync)
        : current.auto_clear_on_hdd_sync;
    const consentConfirmed = Boolean(body.consent_confirmed);

    if (nextAutoClear && !current.auto_clear_on_hdd_sync && !consentConfirmed) {
      res.status(400).json({
        error:
          'Explicit confirmation is required before enabling automatic deletion of temporary Offline Buffer files from Google Drive after Hard Disk transfer.',
      });
      return;
    }

    const updated = updateDrOfflineDriveConfig({
      enabled: nextEnabled,
      target_email:
        typeof body.target_email === 'string' && body.target_email.trim()
          ? body.target_email.trim().toLowerCase()
          : current.target_email,
      auto_clear_on_hdd_sync: nextAutoClear,
      consent_confirmed_at:
        nextAutoClear && consentConfirmed
          ? new Date().toISOString()
          : !nextAutoClear
          ? null
          : current.consent_confirmed_at,
    });
    await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
    logActivity(
      req.user,
      'DR_OFFLINE_DRIVE_CONFIG_UPDATED',
      'Backup',
      updated.target_email,
      `Offline Drive Buffer ${updated.enabled ? 'enabled' : 'disabled'} (${updated.target_email}, auto_clear=${updated.auto_clear_on_hdd_sync})`
    );
    res.json({ ok: true, config: updated });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to save Offline Google Drive Buffer settings.',
    });
  }
});

driveBackupsRouter.post(
  '/admin/dr/offline-buffer/sync-when-offline',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    try {
      const hddOnlineHint =
        req.body?.hdd_online !== undefined ? Boolean(req.body.hdd_online) : undefined;
      const result = await syncOfflineBufferToDriveWhenHddOffline({
        interactiveToken: extractDriveToken(req),
        adminUserId: req.user!.id,
        hddOnlineHint,
        allowAnyAccount: Boolean(req.body?.allow_any_account),
      });
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Offline Drive Buffer sync failed.',
      });
    }
  }
);

driveBackupsRouter.post(
  '/admin/dr/offline-buffer/clear-after-hdd-sync',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    try {
      const confirmed = Boolean(req.body?.confirmed);
      if (!confirmed) {
        res.status(400).json({
          error: 'Explicit confirmation is required before deleting temporary Offline Buffer files from Google Drive.',
        });
        return;
      }
      const result = await clearOfflineDriveBufferAfterHddVerified({
        interactiveToken: extractDriveToken(req),
        adminUserId: req.user!.id,
        forceManual: Boolean(req.body?.force_manual),
      });
      await persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
      logActivity(
        req.user,
        'DR_OFFLINE_DRIVE_BUFFER_FREED',
        'Backup',
        '',
        result.message
      );
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to clear Google Drive Offline Buffer.',
      });
    }
  }
);
