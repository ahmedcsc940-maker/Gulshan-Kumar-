import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import {
  checkpointDatabase,
  ensureStartupAutoBackup,
  initDatabase,
  scheduleDurableFlushAndAutoBackup,
  startDailyBackupScheduler,
} from './server/db.ts';
import {
  ensureContainerHydratedFromCloudSql,
  flushPendingCloudSqlPersistNow,
  scheduleCloudSqlPersist,
} from './server/cloudSqlPersistence.ts';
import { broadcastDataChange } from './server/dataChangeEvents.ts';
import { ensureEnvBootstrapAdmin, resolveUserFromAuthHeader } from './server/auth.ts';
import { ensureDisasterRecoveryTables, enqueueDurableBackupChange } from './server/disasterRecovery.ts';
import { disasterRecoveryRouter } from './server/routes/disasterRecovery.ts';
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
import { materialApplicationsRouter } from './server/routes/materialApplications.ts';
import { leaveRequestsRouter } from './server/routes/leaveRequests.ts';
import { driveBackupsRouter } from './server/routes/driveBackups.ts';
import { androidApkRouter, serveAndroidAssetLinks } from './server/routes/androidApk.ts';
import { windowsAppRouter } from './server/routes/windowsApp.ts';
import { cleanupAllPdfTemp, initPdfTempCleanup, pdfToolsRouter } from './server/routes/pdfTools.ts';
import { permissionsAssignmentsRouter } from './server/routes/permissionsAssignments.ts';
import { dailyFinanceRouter } from './server/routes/dailyFinance.ts';
import { workerDocAiRouter } from './server/routes/workerDocAi.ts';
import { cashbookImportRouter } from './server/routes/cashbookImport.ts';
import { biometricAttendanceRouter, startBiometricAutoSyncScheduler } from './server/routes/biometricAttendance.ts';
import { biometricDevicesRouter, biometricIclockRouter } from './server/routes/biometricDevices.ts';
import { biometricWorkOrderAssignmentsRouter } from './server/routes/biometricWorkOrderAssignments.ts';
import { attendanceSuiteRouter } from './server/routes/attendanceSuite.ts';
import { gatePassFormsRouter } from './server/routes/gatePassForms.ts';
import { accommodationKitchenRouter } from './server/routes/accommodationKitchen.ts';
import { roomPersonsAndInventoryRouter } from './server/routes/roomPersonsAndInventory.ts';
import { todayPunchingRouter } from './server/routes/todayPunching.ts';
import { aiPdfEditorRouter } from './server/routes/aiPdfEditor.ts';
import { officeDocumentsRouter } from './server/routes/officeDocuments.ts';
import { universalImportExportRouter } from './server/routes/universalImportExport.ts';
import { gatePassAutoDetectRouter } from './server/routes/gatePassAutoDetect.ts';
import { duplicateControlRouter } from './server/routes/duplicateControl.ts';
import { idempotencyMiddleware } from './server/idempotency.ts';

function registerGracefulDbShutdown() {
  const flushAndExit = async (signal: string) => {
    try {
      cleanupAllPdfTemp();
      checkpointDatabase({ sync: true });
      if (signal === 'SIGINT' || signal === 'SIGTERM') {
        await Promise.race([
          flushPendingCloudSqlPersistNow(),
          new Promise((r) => setTimeout(r, 2500)),
        ]);
      }
    } finally {
      if (signal === 'SIGINT' || signal === 'SIGTERM') {
        process.exit(0);
      }
    }
  };
  process.once('SIGINT', () => {
    void flushAndExit('SIGINT');
  });
  process.once('SIGTERM', () => {
    void flushAndExit('SIGTERM');
  });
  process.once('beforeExit', () => {
    cleanupAllPdfTemp();
    checkpointDatabase({ sync: true });
  });
}

async function startServer() {
  registerGracefulDbShutdown();
  initDatabase();
  ensureDisasterRecoveryTables();
  ensureEnvBootstrapAdmin();
  initPdfTempCleanup();
  void ensureStartupAutoBackup();
  startDailyBackupScheduler();

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const configuredOrigins = new Set<string>(
    String(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean)
  );
  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL.trim())) {
    try {
      const appOrigin = new URL(process.env.APP_URL.trim()).origin.toLowerCase();
      configuredOrigins.add(appOrigin);
      // Also allow the exact paired AI Studio preview origin (ais-dev-* <-> ais-pre-*)
      const pairedDevPre = appOrigin.includes('://ais-dev-')
        ? appOrigin.replace('://ais-dev-', '://ais-pre-')
        : appOrigin.includes('://ais-pre-')
        ? appOrigin.replace('://ais-pre-', '://ais-dev-')
        : '';
      if (pairedDevPre) configuredOrigins.add(pairedDevPre);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  // Strict security headers & explicit CORS allowlist (never wildcard '*' on authenticated APIs)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=(), payment=(), usb=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com https://*.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' http://127.0.0.1:* http://localhost:* https://firestore.googleapis.com https://*.googleapis.com wss://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://*.gstatic.com https://accounts.google.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com; frame-src 'self' blob: https://accounts.google.com https://*.firebaseapp.com; worker-src 'self' blob:; object-src 'none'; base-uri 'self'"
    );
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '');
    if (proto === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
    if (originHeader && req.path.startsWith('/api/')) {
      const originLower = originHeader.toLowerCase();
      const allowedSameOrigins = new Set<string>();
      const addHostOrigin = (rawHost: string) => {
        const cleanHost = rawHost.trim().toLowerCase();
        if (!cleanHost || /[\s/\\@]/.test(cleanHost)) return;
        allowedSameOrigins.add(`http://${cleanHost}`);
        allowedSameOrigins.add(`https://${cleanHost}`);
      };
      const host = req.get('host') || '';
      if (host) addHostOrigin(host);
      const fwdHost = String(req.headers['x-forwarded-host'] || '');
      if (fwdHost) {
        for (const part of fwdHost.split(',')) {
          addHostOrigin(part);
        }
      }
      const isAllowedOrigin =
        allowedSameOrigins.has(originLower) ||
        configuredOrigins.has(originLower);

      if (isAllowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Idempotency-Key, X-Firebase-Id-Token, X-Google-Drive-Token, X-Device-Token, X-DR-Agent-Token, X-Allow-Duplicate-Override, X-Duplicate-Decision');
        res.setHeader('Access-Control-Expose-Headers', 'X-Backup-SHA256, X-Backup-Size, X-Backup-Integrity, X-Change-Seq');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      } else if (req.method === 'OPTIONS') {
        res.status(403).json({ error: 'Origin not permitted by CORS policy' });
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // Prevent stale cached API reads after login/logout, lazily hydrate from permanent server on first request,
  // and flush SQLite WAL + persist permanently to Cloud SQL after every confirmed write
  app.use('/api', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');

    if (req.path !== '/health') {
      const isFastAuthPath =
        req.path === '/auth/status' ||
        req.path === '/auth/login' ||
        req.path === '/auth/me' ||
        req.path === '/auth/sync-state' ||
        req.path.startsWith('/auth/mfa/login-verify');
      await ensureContainerHydratedFromCloudSql({
        nonBlockingIfLocalAdmin: isFastAuthPath,
      });
    }

    const method = req.method.toUpperCase();
    const isWrite = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    const isAuthTransient =
      req.path.startsWith('/auth/login') ||
      req.path.startsWith('/auth/mfa/login-verify') ||
      req.path.startsWith('/auth/logout') ||
      req.path.startsWith('/auth/otp') ||
      req.path.startsWith('/auth/admin/') ||
      req.path.startsWith('/pdf-tools/') ||
      req.path.startsWith('/pdf-ai/');
    const isBackupSelfRoute = req.path.startsWith('/admin/backups/');
    const isWorkStateRoute = req.path.startsWith('/work/state');
    const isDrRoute = req.path.startsWith('/dr/') || req.path.startsWith('/admin/dr/');
    const lowerPath = req.path.toLowerCase();
    const hasFileChange =
      lowerPath.includes('/files') ||
      lowerPath.includes('/documents') ||
      lowerPath.includes('/bank-statements') ||
      lowerPath.includes('/ra-bills') ||
      lowerPath.includes('/measurements') ||
      lowerPath.includes('/ration-files') ||
      lowerPath.includes('/document-folders') ||
      lowerPath.includes('/staff-registrations') ||
      lowerPath.includes('/workers') ||
      lowerPath.includes('/gate-pass') ||
      lowerPath.includes('/selfie-punches') ||
      lowerPath.includes('/material-applications');

    if (isWrite && !isAuthTransient) {
      let durableCommitted = false;
      const commitDurableQueueBeforeResponse = () => {
        if (durableCommitted || isBackupSelfRoute || isWorkStateRoute || isDrRoute) return;
        const status = res.statusCode || 200;
        if (status >= 200 && status < 300 && !lowerPath.startsWith('/sync/')) {
          durableCommitted = true;
          try {
            const actor = resolveUserFromAuthHeader(req);
            enqueueDurableBackupChange(req.path, {
              httpMethod: method,
              requestPath: req.path,
              actorEmail: actor?.email || '',
              hasFileChange,
              checkpointWal: true,
            });
          } catch {
            // Non-blocking fallback: primary transaction already committed via synchronous=FULL
          }
        }
      };

      const origJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        commitDurableQueueBeforeResponse();
        return origJson(body);
      }) as typeof res.json;

      const origSend = res.send.bind(res);
      res.send = ((body?: unknown) => {
        commitDurableQueueBeforeResponse();
        return origSend(body as Parameters<typeof origSend>[0]);
      }) as typeof res.send;

      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (!isBackupSelfRoute && !isWorkStateRoute && !isDrRoute) {
            scheduleDurableFlushAndAutoBackup();
            if (!lowerPath.startsWith('/sync/')) {
              broadcastDataChange(req.path, { hasFileChange });
            }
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
  app.use('/api', materialApplicationsRouter);
  app.use('/api', leaveRequestsRouter);
  app.use('/api', driveBackupsRouter);
  app.use('/api', androidApkRouter);
  app.use('/api', windowsAppRouter);
  app.use('/api', permissionsAssignmentsRouter);
  app.use('/api', dailyFinanceRouter);
  app.use('/api', workerDocAiRouter);
  app.use('/api', cashbookImportRouter);
  // Direct ZKTeco / eSSL ADMS iClock physical punching machine push endpoints (/iclock/cdata, /iclock/getrequest)
  app.use('/', biometricIclockRouter);
  app.use('/api', biometricAttendanceRouter);
  app.use('/api', biometricDevicesRouter);
  app.use('/api', biometricWorkOrderAssignmentsRouter);
  app.use('/api', attendanceSuiteRouter);
  app.use('/api', gatePassFormsRouter);
  app.use('/api', accommodationKitchenRouter);
  app.use('/api', roomPersonsAndInventoryRouter);
  app.use('/api', todayPunchingRouter);
  app.use('/api', officeDocumentsRouter);
  app.use('/api', universalImportExportRouter);
  app.use('/api', gatePassAutoDetectRouter);
  app.use('/api', duplicateControlRouter);
  app.use('/api', disasterRecoveryRouter);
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

  const PUBLIC_WEBSITE_ROUTES: Array<{ path: string; changefreq: string; priority: string }> = [
    { path: '/', changefreq: 'weekly', priority: '1.0' },
    { path: '/about', changefreq: 'monthly', priority: '0.9' },
    { path: '/services', changefreq: 'monthly', priority: '0.9' },
    { path: '/projects', changefreq: 'monthly', priority: '0.8' },
    { path: '/contact', changefreq: 'monthly', priority: '0.8' },
    { path: '/privacy-policy', changefreq: 'yearly', priority: '0.4' },
    { path: '/terms', changefreq: 'yearly', priority: '0.4' },
  ];

  // Protect private/admin/login routes from search engine indexing even before SPA hydration
  app.use((req, res, next) => {
    const p = req.path.toLowerCase();
    if (
      p === '/gk-admin-access' ||
      p.startsWith('/gk-admin-access/') ||
      p === '/login' ||
      p.startsWith('/login/') ||
      p === '/portal-login' ||
      p.startsWith('/admin') ||
      p.startsWith('/dashboard') ||
      p.startsWith('/portal') ||
      p.startsWith('/staff') ||
      p.startsWith('/worker')
    ) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Cache-Control', 'no-store, private');
    }
    next();
  });

  app.get('/robots.txt', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    res.type('text/plain').send(
      [
        'User-agent: *',
        'Allow: /',
        'Allow: /about',
        'Allow: /services',
        'Allow: /projects',
        'Allow: /contact',
        'Allow: /privacy-policy',
        'Allow: /terms',
        'Allow: /tools/',
        'Disallow: /api/',
        'Disallow: /login',
        'Disallow: /portal-login',
        'Disallow: /gk-admin-access',
        'Disallow: /admin/',
        'Disallow: /dashboard',
        'Disallow: /portal',
        'Disallow: /staff',
        'Disallow: /worker',
        'Disallow: /uploads/',
        'Disallow: /backups/',
        `Sitemap: ${proto}://${host}/sitemap.xml`,
        '',
      ].join('\n')
    );
  });

  app.get('/sitemap.xml', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || 'localhost:3000';
    const baseUrl = `${proto}://${host}`;
    const today = new Date().toISOString().slice(0, 10);
    const urls = [
      ...PUBLIC_WEBSITE_ROUTES.map(
        (route) =>
          `<url><loc>${baseUrl}${route.path}</loc><lastmod>${today}</lastmod><changefreq>${route.changefreq}</changefreq><priority>${route.priority}</priority></url>`
      ),
      ...PDF_TOOL_SLUGS.map(
        (slug) =>
          `<url><loc>${baseUrl}/tools/${slug}</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>0.7</priority></url>`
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
    const rawMsg = err instanceof Error ? err.message : '';
    const isClientSyntaxErr =
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      String((err as { type?: unknown }).type) === 'entity.parse.failed';
    if (isClientSyntaxErr) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    // Never leak internal SQLite errors, stack traces, or filesystem paths
    const looksInternal =
      /sqlite|sql|enoent|eacces|eperm|\/app\/|\/data\/|syntax error|cannot read properties|undefined/i.test(rawMsg);
    if (!looksInternal && rawMsg && rawMsg.length <= 220) {
      res.status(400).json({ error: rawMsg });
      return;
    }
    console.error('[server error]', code || 'ERR', rawMsg.slice(0, 200));
    res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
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
      app.use(
        '/assets',
        express.static(path.join(distDir, 'assets'), {
          maxAge: '1y',
          immutable: true,
        })
      );
      app.use(
        express.static(distDir, {
          maxAge: '1h',
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('index.html') || filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js')) {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        })
      );
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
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
