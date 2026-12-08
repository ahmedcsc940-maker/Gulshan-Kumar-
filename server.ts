import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import {
  checkpointDatabase,
  ensureStartupAutoBackup,
  initDatabase,
  registerPostBackupHook,
  scheduleDurableFlushAndAutoBackup,
  startDailyBackupScheduler,
} from './server/db.ts';
import { autoUploadScheduledBackupToDriveIfConfigured } from './server/googleDriveBackup.ts';
import {
  ensureContainerHydratedFromCloudSql,
  scheduleCloudSqlPersist,
} from './server/cloudSqlPersistence.ts';
import { ensureEnvBootstrapAdmin } from './server/auth.ts';
import { authUsersRouter } from './server/routes/authUsers.ts';
import { operationsRouter } from './server/routes/operations.ts';
import { financeDocsRouter } from './server/routes/financeDocs.ts';
import { siteFinancialsRouter } from './server/routes/siteFinancials.ts';
import { payrollIoclRouter } from './server/routes/payrollIocl.ts';
import { emailAndRationRouter } from './server/routes/emailAndRation.ts';
import { cloudSyncRouter } from './server/routes/cloudSync.ts';
import { workerBankAccountsRouter } from './server/routes/workerBankAccounts.ts';
import { documentFoldersRouter } from './server/routes/documentFolders.ts';
import { supervisorsRouter } from './server/routes/supervisors.ts';
import { materialStockRouter } from './server/routes/materialStock.ts';
import { leaveRequestsRouter } from './server/routes/leaveRequests.ts';
import { driveBackupsRouter } from './server/routes/driveBackups.ts';
import { androidApkRouter, serveAndroidAssetLinks } from './server/routes/androidApk.ts';
import { cleanupAllPdfTemp, initPdfTempCleanup, pdfToolsRouter } from './server/routes/pdfTools.ts';
import { permissionsAssignmentsRouter } from './server/routes/permissionsAssignments.ts';
import { dailyFinanceRouter } from './server/routes/dailyFinance.ts';
import { workerDocAiRouter } from './server/routes/workerDocAi.ts';
import { cashbookImportRouter } from './server/routes/cashbookImport.ts';
import { biometricAttendanceRouter, startBiometricAutoSyncScheduler } from './server/routes/biometricAttendance.ts';
import { biometricWorkOrderAssignmentsRouter } from './server/routes/biometricWorkOrderAssignments.ts';
import { attendanceSuiteRouter } from './server/routes/attendanceSuite.ts';
import { gatePassFormsRouter } from './server/routes/gatePassForms.ts';
import { accommodationKitchenRouter } from './server/routes/accommodationKitchen.ts';
import { aiPdfEditorRouter } from './server/routes/aiPdfEditor.ts';
import { idempotencyMiddleware } from './server/idempotency.ts';

function registerGracefulDbShutdown() {
  const flushAndExit = (signal: string) => {
    try {
      cleanupAllPdfTemp();
      checkpointDatabase();
    } finally {
      if (signal === 'SIGINT' || signal === 'SIGTERM') {
        process.exit(0);
      }
    }
  };
  process.once('SIGINT', () => flushAndExit('SIGINT'));
  process.once('SIGTERM', () => flushAndExit('SIGTERM'));
  process.once('beforeExit', () => {
    cleanupAllPdfTemp();
    checkpointDatabase();
  });
}

async function startServer() {
  registerGracefulDbShutdown();
  initDatabase();
  registerPostBackupHook(autoUploadScheduledBackupToDriveIfConfigured);
  ensureEnvBootstrapAdmin();
  initPdfTempCleanup();
  void ensureStartupAutoBackup();
  startDailyBackupScheduler();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // Prevent stale cached API reads after login/logout, lazily hydrate from permanent server on first request,
  // and flush SQLite WAL + persist permanently to Cloud SQL after every confirmed write
  app.use('/api', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');

    if (req.path !== '/health') {
      await ensureContainerHydratedFromCloudSql();
    }

    const method = req.method.toUpperCase();
    const isWrite = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    const isAuthTransient =
      req.path.startsWith('/auth/login') ||
      req.path.startsWith('/auth/logout') ||
      req.path.startsWith('/auth/otp') ||
      req.path.startsWith('/auth/admin/') ||
      req.path.startsWith('/pdf-tools/') ||
      req.path.startsWith('/pdf-ai/');
    const isBackupSelfRoute = req.path.startsWith('/admin/backups/');
    const isWorkStateRoute = req.path.startsWith('/work/state');

    if (isWrite && !isAuthTransient) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (!isBackupSelfRoute && !isWorkStateRoute) {
            scheduleDurableFlushAndAutoBackup();
          }
          if (!req.path.startsWith('/admin/backups/server-vault')) {
            scheduleCloudSqlPersist();
          }
        }
      });
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'SiteLedger — Contract Management Dashboard' });
  });

  app.use('/api', idempotencyMiddleware);
  app.use('/api', pdfToolsRouter);
  app.use('/api', aiPdfEditorRouter);
  app.use('/api', authUsersRouter);
  app.use('/api', operationsRouter);
  app.use('/api', financeDocsRouter);
  app.use('/api', siteFinancialsRouter);
  app.use('/api', payrollIoclRouter);
  app.use('/api', emailAndRationRouter);
  app.use('/api', workerBankAccountsRouter);
  app.use('/api', documentFoldersRouter);
  app.use('/api', supervisorsRouter);
  app.use('/api', materialStockRouter);
  app.use('/api', leaveRequestsRouter);
  app.use('/api', driveBackupsRouter);
  app.use('/api', androidApkRouter);
  app.use('/api', permissionsAssignmentsRouter);
  app.use('/api', dailyFinanceRouter);
  app.use('/api', workerDocAiRouter);
  app.use('/api', cashbookImportRouter);
  app.use('/api', biometricAttendanceRouter);
  app.use('/api', biometricWorkOrderAssignmentsRouter);
  app.use('/api', attendanceSuiteRouter);
  app.use('/api', gatePassFormsRouter);
  app.use('/api', accommodationKitchenRouter);
  app.use('/api', cloudSyncRouter);

  app.get('/.well-known/assetlinks.json', async (req, res) => {
    await ensureContainerHydratedFromCloudSql();
    serveAndroidAssetLinks(req, res);
  });

  const PDF_TOOL_SLUGS = [
    'pdf-editor',
    'pdf-to-jpg',
    'jpg-to-pdf',
    'pdf-resize',
    'pdf-compress',
    'merge-pdf',
    'split-pdf',
    'rotate-pdf',
    'protect-pdf',
    'unlock-pdf',
  ];

  app.get('/robots.txt', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    res.type('text/plain').send(
      `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${proto}://${host}/sitemap.xml\n`
    );
  });

  app.get('/sitemap.xml', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    const baseUrl = `${proto}://${host}`;
    const today = new Date().toISOString().slice(0, 10);
    const urls = [
      `<url><loc>${baseUrl}/</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>1.0</priority></url>`,
      ...PDF_TOOL_SLUGS.map(
        (slug) =>
          `<url><loc>${baseUrl}/tools/${slug}</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>0.9</priority></url>`
      ),
    ];
    res
      .type('application/xml')
      .send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
      );
  });

  // API 404 & Error handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'File exceeds the maximum allowed size of 50 MB per file.' });
      return;
    }
    if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') {
      res.status(413).json({ error: 'Too many files uploaded at once. Maximum is 25 files per batch.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(400).json({ error: message });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
    startBiometricAutoSyncScheduler();
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
