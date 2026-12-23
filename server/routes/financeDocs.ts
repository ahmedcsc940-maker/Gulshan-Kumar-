import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { Router } from 'express';
import multer from 'multer';
import { getCurrentDataChangeState } from '../dataChangeEvents.ts';
import {
  BACKUPS_DIR,
  SCHEMA_VERSION,
  UPLOADS_BACKUP_DIR,
  UPLOADS_DIR,
  checkpointDatabase,
  createVerifiedSqliteBackup,
  db,
  get24HourBackupStatus,
  getBackupConfig,
  getDatabaseVerificationSummary,
  getStorageDurabilitySummary,
  getSystemHealthReport,
  importAndRestoreSqliteBackupBuffer,
  listBackupManifestEntries,
  listSchemaMigrations,
  mirrorUploadedFilesToBackup,
  recordBackupRun,
  restoreMirroredUploadsToActive,
  restoreVerifiedSqliteBackup,
  testRestoreSqliteBackupDryRun,
} from '../db.ts';
import {
  encryptBackupBuffer,
  getBackupEncryptionKeyInfo,
} from '../backupEncryption.ts';
import {
  buildScopeFilterSql,
  buildWorkOrderScopeSql,
  canAccessContract,
  canAccessWorkerRow,
  getManagerLocationIds,
  getUserWorkOrderIds,
  hasGranularPermission,
  logActivity,
  requireAuth,
  requirePermission,
  requireRole,
  resolveContractLocationId,
  verifyAuditLogChain,
  type AuthedRequest,
} from '../auth.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';
import {
  isPdfBuffer,
  memoryUpload,
  resolveAuthorizedFile,
  saveEditedPdfRevision,
  savePrivateFile,
} from '../fileStorage.ts';
import { parseBankStatementBuffer } from '../bankParser.ts';
import { buildExpenseFingerprint, extractExpensesFromFile } from '../expenseExtractor.ts';
import {
  hasActiveGoogleDriveConnection,
  uploadLocalBackupToGoogleDrive,
} from '../googleDriveBackup.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import {
  mergeEnum,
  mergeNullableId,
  mergeNumber,
  mergeText,
  parseClearFields,
} from '../safeUpdate.ts';

export const financeDocsRouter = Router();

const DEFAULT_EXPENSE_CATEGORIES = [
  'Site Expenses',
  'Fuel',
  'Transport',
  'Food',
  'Ration',
  'Room Rent',
  'Materials',
  'Labour',
  'Scaffolding',
  'Painting',
  'Other',
];

function normalizeExpenseCategory(raw: unknown): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!cleaned) return '';
  const matchedDefault = DEFAULT_EXPENSE_CATEGORIES.find(
    (c) => c.toLowerCase() === cleaned.toLowerCase()
  );
  return matchedDefault || cleaned;
}

function normalizeSpentByName(raw: unknown): string {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function normalizeVendorName(raw: unknown): string {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

const DEFAULT_CREDIT_CATEGORIES = [
  'Client Payment',
  'RA Bill Payment',
  'Advance Received',
  'Refund',
  'Transfer',
  'Other',
];

function normalizeCreditCategory(raw: unknown): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!cleaned) return '';
  const matchedDefault = DEFAULT_CREDIT_CATEGORIES.find(
    (c) => c.toLowerCase() === cleaned.toLowerCase()
  );
  return matchedDefault || cleaned;
}

type SavedOptionType = 'category' | 'spent_by' | 'vendor_name' | 'credit_category' | 'received_from' | 'account_name';

export function rememberExpenseOption(
  optionType: SavedOptionType,
  label: string,
  userId?: number | null
): void {
  const clean =
    optionType === 'category'
      ? normalizeExpenseCategory(label)
      : optionType === 'credit_category'
      ? normalizeCreditCategory(label)
      : optionType === 'vendor_name' || optionType === 'received_from' || optionType === 'account_name'
      ? normalizeVendorName(label)
      : normalizeSpentByName(label);
  if (!clean) return;
  if (
    optionType === 'category' &&
    DEFAULT_EXPENSE_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase())
  ) {
    return;
  }
  if (
    optionType === 'credit_category' &&
    DEFAULT_CREDIT_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase())
  ) {
    return;
  }
  try {
    db.prepare(
      `INSERT INTO expense_saved_options (option_type, label, usage_count, last_used_at, created_by)
       VALUES (?, ?, 1, datetime('now'), ?)
       ON CONFLICT(option_type, label) DO UPDATE SET
         usage_count = usage_count + 1,
         last_used_at = datetime('now')`
    ).run(optionType, clean, userId ?? null);
  } catch {
    // Non-fatal helper
  }
}

export function getExpenseMetaPayload() {
  const savedRows = db
    .prepare(
      `SELECT id, option_type, label, usage_count, last_used_at
       FROM expense_saved_options
       ORDER BY last_used_at DESC, usage_count DESC, label ASC`
    )
    .all() as Array<{
    id: number;
    option_type: SavedOptionType;
    label: string;
    usage_count: number;
    last_used_at: string;
  }>;

  const historicalCats = db
    .prepare(
      `SELECT DISTINCT TRIM(category) as category
       FROM expenses
       WHERE is_deleted = 0 AND TRIM(COALESCE(category, '')) != ''`
    )
    .all() as Array<{ category: string }>;

  const historicalSpenders = db
    .prepare(
      `SELECT TRIM(spent_by) as spent_by, MAX(id) as latest_id
       FROM expenses
       WHERE is_deleted = 0 AND TRIM(COALESCE(spent_by, '')) != ''
       GROUP BY LOWER(TRIM(spent_by))
       ORDER BY latest_id DESC`
    )
    .all() as Array<{ spent_by: string; latest_id: number }>;

  const historicalVendors = db
    .prepare(
      `SELECT TRIM(vendor_name) as vendor_name, MAX(id) as latest_id
       FROM expenses
       WHERE is_deleted = 0 AND TRIM(COALESCE(vendor_name, '')) != ''
       GROUP BY LOWER(TRIM(vendor_name))
       ORDER BY latest_id DESC`
    )
    .all() as Array<{ vendor_name: string; latest_id: number }>;

  let historicalCreditCats: Array<{ category: string }> = [];
  let historicalReceivedFrom: Array<{ received_from: string }> = [];
  let historicalAccounts: Array<{ account_name: string }> = [];
  try {
    historicalCreditCats = db
      .prepare(
        `SELECT DISTINCT TRIM(category) as category FROM daily_credits
         WHERE is_deleted = 0 AND TRIM(COALESCE(category, '')) != ''`
      )
      .all() as Array<{ category: string }>;
    historicalReceivedFrom = db
      .prepare(
        `SELECT TRIM(received_from) as received_from, MAX(id) as latest_id FROM daily_credits
         WHERE is_deleted = 0 AND TRIM(COALESCE(received_from, '')) != ''
         GROUP BY LOWER(TRIM(received_from)) ORDER BY latest_id DESC`
      )
      .all() as Array<{ received_from: string }>;
    historicalAccounts = db
      .prepare(
        `SELECT TRIM(account_name) as account_name, MAX(id) as latest_id FROM daily_credits
         WHERE is_deleted = 0 AND TRIM(COALESCE(account_name, '')) != ''
         GROUP BY LOWER(TRIM(account_name)) ORDER BY latest_id DESC`
      )
      .all() as Array<{ account_name: string }>;
  } catch {
    // Non-fatal if table not initialized yet
  }

  const activeUsers = db
    .prepare(`SELECT full_name FROM users WHERE is_active = 1 AND TRIM(COALESCE(full_name, '')) != '' ORDER BY full_name ASC`)
    .all() as Array<{ full_name: string }>;

  const seenCat = new Set<string>(DEFAULT_EXPENSE_CATEGORIES.map((c) => c.toLowerCase()));
  const customCategories: string[] = [];
  for (const r of savedRows) {
    if (r.option_type !== 'category') continue;
    const key = r.label.trim().toLowerCase();
    if (!key || seenCat.has(key)) continue;
    seenCat.add(key);
    customCategories.push(r.label.trim());
  }
  for (const r of historicalCats) {
    const key = r.category.trim().toLowerCase();
    if (!key || seenCat.has(key)) continue;
    seenCat.add(key);
    customCategories.push(r.category.trim());
  }

  const seenCreditCat = new Set<string>(DEFAULT_CREDIT_CATEGORIES.map((c) => c.toLowerCase()));
  const customCreditCategories: string[] = [];
  for (const r of savedRows) {
    if (r.option_type !== 'credit_category') continue;
    const key = r.label.trim().toLowerCase();
    if (!key || seenCreditCat.has(key)) continue;
    seenCreditCat.add(key);
    customCreditCategories.push(r.label.trim());
  }
  for (const r of historicalCreditCats) {
    const key = r.category.trim().toLowerCase();
    if (!key || seenCreditCat.has(key)) continue;
    seenCreditCat.add(key);
    customCreditCategories.push(r.category.trim());
  }

  const seenSpender = new Set<string>();
  const spentByNames: string[] = [];
  const pushSpender = (raw: string) => {
    const clean = normalizeSpentByName(raw);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenSpender.has(key)) return;
    seenSpender.add(key);
    spentByNames.push(clean);
  };

  for (const r of savedRows) {
    if (r.option_type === 'spent_by') pushSpender(r.label);
  }
  for (const r of historicalSpenders) {
    pushSpender(r.spent_by);
  }
  for (const u of activeUsers) {
    pushSpender(u.full_name);
  }

  const seenVendor = new Set<string>();
  const vendorNames: string[] = [];
  const pushVendor = (raw: string) => {
    const clean = normalizeVendorName(raw);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenVendor.has(key)) return;
    seenVendor.add(key);
    vendorNames.push(clean);
  };

  for (const r of savedRows) {
    if (r.option_type === 'vendor_name') pushVendor(r.label);
  }
  for (const r of historicalVendors) {
    pushVendor(r.vendor_name);
  }

  const seenReceivedFrom = new Set<string>();
  const receivedFromNames: string[] = [];
  const pushReceivedFrom = (raw: string) => {
    const clean = normalizeVendorName(raw);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenReceivedFrom.has(key)) return;
    seenReceivedFrom.add(key);
    receivedFromNames.push(clean);
  };
  for (const r of savedRows) {
    if (r.option_type === 'received_from') pushReceivedFrom(r.label);
  }
  for (const r of historicalReceivedFrom) {
    pushReceivedFrom(r.received_from);
  }

  const seenAccounts = new Set<string>(['cash in hand', 'main bank account']);
  const accountNames: string[] = ['Cash in Hand', 'Main Bank Account'];
  const pushAccount = (raw: string) => {
    const clean = normalizeVendorName(raw);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenAccounts.has(key)) return;
    seenAccounts.add(key);
    accountNames.push(clean);
  };
  for (const r of savedRows) {
    if (r.option_type === 'account_name') pushAccount(r.label);
  }
  for (const r of historicalAccounts) {
    pushAccount(r.account_name);
  }

  return {
    default_categories: DEFAULT_EXPENSE_CATEGORIES,
    custom_categories: customCategories,
    categories: [...DEFAULT_EXPENSE_CATEGORIES, ...customCategories],
    default_credit_categories: DEFAULT_CREDIT_CATEGORIES,
    custom_credit_categories: customCreditCategories,
    credit_categories: [...DEFAULT_CREDIT_CATEGORIES, ...customCreditCategories],
    spent_by_names: spentByNames,
    saved_spent_by: savedRows
      .filter((r) => r.option_type === 'spent_by')
      .map((r) => ({ id: r.id, label: r.label, usage_count: r.usage_count })),
    vendor_names: vendorNames,
    saved_vendors: savedRows
      .filter((r) => r.option_type === 'vendor_name')
      .map((r) => ({ id: r.id, label: r.label, usage_count: r.usage_count })),
    received_from_names: receivedFromNames,
    saved_received_from: savedRows
      .filter((r) => r.option_type === 'received_from')
      .map((r) => ({ id: r.id, label: r.label, usage_count: r.usage_count })),
    account_names: accountNames,
    saved_custom_categories: savedRows
      .filter(
        (r) =>
          r.option_type === 'category' &&
          !DEFAULT_EXPENSE_CATEGORIES.some((d) => d.toLowerCase() === r.label.trim().toLowerCase())
      )
      .map((r) => ({ id: r.id, label: r.label, usage_count: r.usage_count })),
    saved_credit_categories: savedRows
      .filter(
        (r) =>
          r.option_type === 'credit_category' &&
          !DEFAULT_CREDIT_CATEGORIES.some((d) => d.toLowerCase() === r.label.trim().toLowerCase())
      )
      .map((r) => ({ id: r.id, label: r.label, usage_count: r.usage_count })),
  };
}

const MANDATORY_WORKER_DOCS = ['Aadhaar', 'PAN', 'Bank Passbook', 'Photograph'];

function workOrderScopeSql(req: AuthedRequest, contractCol: string): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const clause = buildWorkOrderScopeSql(req.user!, contractCol, params);
  return { clause, params };
}

// ================= PRIVATE FILE DOWNLOAD / VIEW =================

financeDocsRouter.get('/files/:id', requireAuth, (req: AuthedRequest, res) => {
  const allowDeleted = req.user!.role === 'admin' && req.query.archived === '1';
  const result = resolveAuthorizedFile(String(req.params.id), req.user!, allowDeleted);
  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  const { record, diskPath } = result;
  const SAFE_INLINE_MIMES = new Set([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/plain',
  ]);
  const mime = String(record.mime_type || 'application/octet-stream').toLowerCase();
  const safeFilename = String(record.original_name || 'document')
    .replace(/[\r\n"\\;<>]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .slice(0, 180);
  const wantInline = req.query.download !== '1' && SAFE_INLINE_MIMES.has(mime);
  const disposition = wantInline ? 'inline' : 'attachment';

  const SENSITIVE_MODULES = new Set([
    'worker_document',
    'bank_statement',
    'admin_folder_doc',
    'registration_doc',
    'expense_receipt',
  ]);
  if (SENSITIVE_MODULES.has(record.module)) {
    logActivity(
      req.user,
      'SENSITIVE_FILE_ACCESSED',
      'Documents',
      record.id,
      `Accessed ${record.module} "${safeFilename}" (${disposition})`
    );
  }

  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  fs.createReadStream(diskPath).pipe(res);
});

// ================= PDF EDITOR LIBRARY & SAFE REVISION SAVE =================

financeDocsRouter.get('/pdf-files', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  let where = `f.is_deleted = 0 AND (LOWER(f.original_name) LIKE '%.pdf' OR LOWER(f.mime_type) = 'application/pdf')`;
  const params: unknown[] = [];

  if (user.role === 'admin') {
    // Full visibility across all active PDF files
  } else if (user.role === 'manager') {
    const woIds = getUserWorkOrderIds(user.id);
    if (woIds.length > 0) {
      where += ` AND (f.contract_id IN (${woIds.map(() => '?').join(',')}) OR f.uploaded_by = ? OR (f.module = 'iocl_template' AND f.location_id IS NULL))`;
      params.push(...woIds, user.id);
    } else {
      where += ` AND (f.uploaded_by = ? OR (f.module = 'iocl_template' AND f.location_id IS NULL))`;
      params.push(user.id);
    }
  } else {
    if (!user.worker_id) {
      res.json({ files: [] });
      return;
    }
    where += ` AND f.module = 'worker_document' AND f.worker_id = ?`;
    params.push(user.worker_id);
  }

  if (req.query.location_id && user.role !== 'staff') {
    where += ` AND f.location_id = ?`;
    params.push(Number(req.query.location_id));
  }

  const files = db
    .prepare(
      `SELECT f.id, f.original_name, f.mime_type, f.size_bytes, f.module,
              f.location_id, f.worker_id, f.uploaded_by, f.uploaded_at,
              l.name as location_name,
              u.full_name as uploaded_by_name
       FROM files f
       LEFT JOIN locations l ON l.id = f.location_id
       LEFT JOIN users u ON u.id = f.uploaded_by
       WHERE ${where}
       ORDER BY f.uploaded_at DESC
       LIMIT 300`
    )
    .all(...params);

  res.json({ files });
});

financeDocsRouter.post(
  '/pdf-files/save',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('pdf'),
  (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Edited PDF file is required' });
      return;
    }
    if (!isPdfBuffer(req.file.buffer)) {
      res.status(400).json({ error: 'Uploaded file is not a valid PDF document' });
      return;
    }

    const conId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locId = req.body?.location_id ? Number(req.body.location_id) : null;
    if (req.user!.role === 'manager') {
      if (conId && !canAccessContract(req.user!, conId)) {
        res.status(403).json({ error: 'You do not have access to save PDFs for this work order' });
        return;
      }
      if (!conId) {
        const assignedWos = getUserWorkOrderIds(req.user!.id);
        if (assignedWos.length === 0) {
          res.status(403).json({ error: 'No assigned work order found for your account' });
          return;
        }
      }
    }
    if (conId) {
      const derivedLoc = resolveContractLocationId(conId);
      if (derivedLoc) locId = derivedLoc;
    }

    const customName = String(req.body?.filename || req.file.originalname || 'edited-document.pdf').trim();
    const finalName = customName.toLowerCase().endsWith('.pdf') ? customName : `${customName}.pdf`;
    req.file.originalname = finalName;
    req.file.mimetype = 'application/pdf';

    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'edited_pdf',
        uploadedBy: req.user!.id,
        locationId: locId,
        contractId: conId,
      });

      const note = String(req.body?.note || '').trim();
      logActivity(
        req.user,
        'PDF_EDITED_SAVED_COPY',
        'PDF Editor',
        saved.id,
        `Saved edited PDF copy "${saved.original_name}" (${saved.size_bytes} bytes)${note ? ` — ${note}` : ''}`
      );
      res.status(201).json({ file: saved });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save edited PDF' });
    }
  }
);

financeDocsRouter.post(
  '/files/:id/save-revision',
  requireAuth,
  memoryUpload.single('pdf'),
  (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Edited PDF file is required' });
      return;
    }

    const customName = String(req.body?.filename || '').trim();
    if (customName) {
      req.file.originalname = customName.toLowerCase().endsWith('.pdf') ? customName : `${customName}.pdf`;
    }
    req.file.mimetype = 'application/pdf';

    const result = saveEditedPdfRevision({
      fileId: String(req.params.id),
      file: req.file,
      user: req.user!,
      note: String(req.body?.note || ''),
    });

    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({
      ok: true,
      file: result.record,
      archived_previous_id: result.archivedPreviousId,
    });
  }
);

// ================= DAILY EXPENSES & RATION / ROOM RENT =================

function generateNextVoucherNumber(): string {
  const year = new Date().getFullYear();
  const prefix = `EXP-${year}-`;
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM expenses WHERE voucher_number LIKE ?`)
    .get(`${prefix}%`) as { c: number };
  return `${prefix}${String(row.c + 1).padStart(4, '0')}`;
}

financeDocsRouter.get('/expenses/meta', requireAuth, requireRole('admin', 'manager'), (_req: AuthedRequest, res) => {
  res.json(getExpenseMetaPayload());
});

financeDocsRouter.post('/expenses/meta', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const validTypes: SavedOptionType[] = [
    'category',
    'spent_by',
    'vendor_name',
    'credit_category',
    'received_from',
    'account_name',
  ];
  const optionType = validTypes.includes(req.body?.option_type) ? (req.body.option_type as SavedOptionType) : null;
  if (!optionType) {
    res.status(400).json({ error: 'Invalid option_type' });
    return;
  }
  const cleanLabel =
    optionType === 'category'
      ? normalizeExpenseCategory(req.body?.label)
      : optionType === 'credit_category'
      ? normalizeCreditCategory(req.body?.label)
      : optionType === 'vendor_name' || optionType === 'received_from' || optionType === 'account_name'
      ? normalizeVendorName(req.body?.label)
      : normalizeSpentByName(req.body?.label);
  if (!cleanLabel) {
    res.status(400).json({ error: 'Please enter a valid name' });
    return;
  }
  rememberExpenseOption(optionType, cleanLabel, req.user!.id);
  res.status(201).json({ ok: true, label: cleanLabel, ...getExpenseMetaPayload() });
});

financeDocsRouter.delete(
  '/expenses/meta/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_edit', 'expenses_delete'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid saved option ID' });
      return;
    }
    db.prepare(`DELETE FROM expense_saved_options WHERE id = ?`).run(id);
    res.json({ ok: true, ...getExpenseMetaPayload() });
  }
);

financeDocsRouter.get(
  '/expenses',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_view', 'expenses_add', 'expenses_edit', 'expenses_approve', 'reports_view'),
  (req: AuthedRequest, res) => {
    const params: unknown[] = [];
    let where = buildScopeFilterSql(req.user!, 'e.location_id', 'e.contract_id', params);

    if (req.query.only_ration_rent === '1') {
      where += ` AND e.category IN ('Ration', 'Room Rent')`;
    } else if (req.query.category && normalizeExpenseCategory(req.query.category)) {
      where += ' AND LOWER(e.category) = LOWER(?)';
      params.push(normalizeExpenseCategory(req.query.category));
    }
    if (req.query.location_id) {
      where += ' AND e.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      where += ' AND e.contract_id = ?';
      params.push(Number(req.query.contract_id));
    }
    if (req.query.month) {
      where += ' AND substr(e.expense_date, 1, 7) = ?';
      params.push(String(req.query.month));
    }
    if (req.query.from_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from_date))) {
      where += ' AND e.expense_date >= ?';
      params.push(String(req.query.from_date));
    }
    if (req.query.to_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to_date))) {
      where += ' AND e.expense_date <= ?';
      params.push(String(req.query.to_date));
    }
    if (req.query.payment_mode && String(req.query.payment_mode).trim()) {
      where += ' AND LOWER(TRIM(COALESCE(e.payment_mode, \'\'))) = LOWER(?)';
      params.push(String(req.query.payment_mode).trim());
    }
    if (req.query.status) {
      where += ' AND e.status = ?';
      params.push(String(req.query.status));
    }
    if (req.query.spent_by && String(req.query.spent_by).trim()) {
      where += ` AND LOWER(COALESCE(NULLIF(TRIM(e.spent_by), ''), u.full_name, '')) LIKE ?`;
      params.push(`%${String(req.query.spent_by).trim().toLowerCase()}%`);
    }
    if (req.query.vendor_name && String(req.query.vendor_name).trim()) {
      where += ` AND LOWER(TRIM(COALESCE(e.vendor_name, ''))) LIKE ?`;
      params.push(`%${String(req.query.vendor_name).trim().toLowerCase()}%`);
    }

    const expenses = db
      .prepare(
        `SELECT e.*,
                CASE WHEN f.is_deleted = 1 THEN NULL ELSE e.receipt_file_id END as receipt_file_id,
                l.name as location_name, c.work_order_number,
                CASE WHEN f.is_deleted = 1 THEN NULL ELSE f.original_name END as receipt_filename,
                u.full_name as created_by_name,
                au.full_name as approved_by_name
         FROM expenses e
         LEFT JOIN locations l ON l.id = e.location_id
         LEFT JOIN contracts c ON c.id = e.contract_id
         LEFT JOIN files f ON f.id = e.receipt_file_id
         LEFT JOIN users u ON u.id = e.created_by
         LEFT JOIN users au ON au.id = e.approved_by
         WHERE e.is_deleted = 0 AND ${where}
         ORDER BY e.expense_date DESC, e.id DESC`
      )
      .all(...params);

    res.json({ expenses });
  }
);

financeDocsRouter.post(
  '/expenses',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_add'),
  memoryUpload.single('receipt'),
  (req: AuthedRequest, res) => {
    const {
      location_id = null,
      contract_id = null,
      expense_date,
      category,
      vendor_name = '',
      spent_by = '',
      description,
      amount,
      payment_mode = 'Cash',
      reference_number = '',
      source = 'Manual',
      allow_duplicate = '0',
    } = req.body ?? {};

    const cleanCategory = normalizeExpenseCategory(category);
    const numAmount = Math.round(Number(amount) * 100) / 100;
    if (!expense_date || !cleanCategory || !description || !Number.isFinite(numAmount) || numAmount <= 0) {
      res.status(400).json({ error: 'Date, valid category, description, and positive amount are required' });
      return;
    }

    let locId = location_id ? Number(location_id) : null;
    const conId = contract_id ? Number(contract_id) : null;
    if (conId) {
      const woRow = db
        .prepare(`SELECT location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(conId) as { location_id: number } | undefined;
      if (!woRow) {
        res.status(404).json({ error: 'Selected work order not found' });
        return;
      }
      locId = woRow.location_id;
    }
    if (req.user!.role === 'manager') {
      if (!conId || !canAccessContract(req.user!, conId, locId)) {
        res.status(403).json({ error: 'You must select one of your assigned Work Orders for expenses' });
        return;
      }
    }

    const cleanDesc = String(description).trim();
    const cleanRef = String(reference_number || '').trim().slice(0, 120);
    const vendorClean = normalizeVendorName(vendor_name);
    const fp = buildExpenseFingerprint({
      locationId: locId,
      expenseDate: String(expense_date),
      amount: numAmount,
      vendorName: vendorClean,
      description: cleanRef ? `${cleanDesc} ${cleanRef}` : cleanDesc,
    });

    // Duplicate entry protection — non-Admin blocked strictly; Admin must explicitly approve duplicate override
    const existingDup = db
      .prepare(
        `SELECT id, voucher_number, expense_date, amount, description FROM expenses
         WHERE is_deleted = 0 AND status != 'Reversed' AND fingerprint = ? AND fingerprint != ''
         LIMIT 1`
      )
      .get(fp) as { id: number; voucher_number: string; expense_date: string; amount: number; description: string } | undefined;
    if (existingDup) {
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Expenses',
          entityLabel: 'Expense Voucher',
          fieldLabel: 'Expense Entry',
          attemptedValue: `${cleanDesc} — INR ${numAmount} (${expense_date})`,
          matches: [
            {
              id: existingDup.id,
              label: existingDup.voucher_number || `Expense #${existingDup.id}`,
              details: `${existingDup.expense_date} · INR ${existingDup.amount} · ${existingDup.description}`,
            },
          ],
          extraOverrideFlag: allow_duplicate,
          extraResponseFields: { duplicate_voucher: existingDup.voucher_number },
        })
      ) {
        return;
      }
    }

    try {
      let receiptFileId: string | null = null;
      if (req.file) {
        const saved = savePrivateFile({
          file: req.file,
          module: 'receipt',
          uploadedBy: req.user!.id,
          locationId: locId,
        });
        receiptFileId = saved.id;
      }

      const canAutoApprove =
        req.user!.role === 'admin' ||
        (hasGranularPermission(req.user!, 'expenses_approve') && hasGranularPermission(req.user!, 'can_self_approve'));
      const initialStatus = canAutoApprove ? 'Approved' : 'Pending';
      const validSource = source === 'RationRoomRent' ? 'RationRoomRent' : 'Manual';
      const voucherNumber = generateNextVoucherNumber();
      const spentByClean = normalizeSpentByName(spent_by) || normalizeSpentByName(req.user!.full_name);

      // deduct_from_salary is hard-enforced to 0 (Ration & Room Rent are ALWAYS Company Expenses)
      const info = db
        .prepare(
          `INSERT INTO expenses
           (voucher_number, location_id, contract_id, expense_date, category, vendor_name, spent_by, description, amount, payment_mode, reference_number, fingerprint, deduct_from_salary, receipt_file_id, status, source, approved_by, approved_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          voucherNumber,
          locId,
          conId,
          String(expense_date),
          cleanCategory,
          vendorClean,
          spentByClean,
          cleanDesc,
          numAmount,
          String(payment_mode).trim() || 'Cash',
          cleanRef,
          fp,
          receiptFileId,
          initialStatus,
          validSource,
          canAutoApprove ? req.user!.id : null,
          canAutoApprove ? new Date().toISOString() : null,
          req.user!.id
        );

      rememberExpenseOption('spent_by', spentByClean, req.user!.id);
      if (vendorClean) rememberExpenseOption('vendor_name', vendorClean, req.user!.id);
      rememberExpenseOption('category', cleanCategory, req.user!.id);

      logActivity(
        req.user,
        'EXPENSE_CREATED',
        validSource === 'RationRoomRent' ? 'Ration & Room Rent' : 'Expenses',
        info.lastInsertRowid,
        `${voucherNumber} ${cleanCategory}: INR ${numAmount} · Spent by: ${spentByClean || req.user!.full_name} (${initialStatus})`
      );
      res.status(201).json({ id: info.lastInsertRowid, voucher_number: voucherNumber, status: initialStatus });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save expense' });
    }
  }
);

financeDocsRouter.put(
  '/expenses/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_edit'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM expenses WHERE id = ? AND is_deleted = 0`).get(id) as
      | {
          id: number;
          location_id: number | null;
          contract_id: number | null;
          expense_date: string;
          category: string;
          vendor_name: string;
          spent_by?: string;
          description: string;
          amount: number;
          payment_mode: string;
          reference_number?: string;
          status: string;
          created_by: number;
          voucher_number: string;
          row_version?: number;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (req.user!.role === 'manager') {
      if (!existing.location_id || !canAccessContract(req.user!, existing.contract_id, existing.location_id)) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }
      if (existing.status !== 'Pending') {
        res.status(403).json({ error: 'Approved or rejected expenses can only be edited by Admin' });
        return;
      }
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const expectedVersionRaw = body.expected_version;
    const hasExpectedVersion = expectedVersionRaw !== undefined && expectedVersionRaw !== null && expectedVersionRaw !== '';
    const expectedVersion = hasExpectedVersion ? Number(expectedVersionRaw) : null;
    const currentVersion = Number(existing.row_version || 1);
    if (hasExpectedVersion && (!Number.isFinite(expectedVersion) || expectedVersion !== currentVersion)) {
      res.status(409).json({
        error: `This expense was modified by another user (expected version ${expectedVersionRaw}, current version ${currentVersion}). Please refresh and review before saving again.`,
        current_version: currentVersion,
      });
      return;
    }

    const clearFields = parseClearFields(body);
    let targetLocId = mergeNullableId(body.location_id, existing.location_id, 'location_id', clearFields);
    const targetContractId = mergeNullableId(body.contract_id, existing.contract_id, 'contract_id', clearFields);
    if (targetContractId) {
      const woRow = db
        .prepare(`SELECT location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(targetContractId) as { location_id: number } | undefined;
      if (woRow) targetLocId = woRow.location_id;
    }
    const nextDate = mergeText(body.expense_date, existing.expense_date, 'expense_date', clearFields, { required: true });
    const nextCategory = normalizeExpenseCategory(body.category) || existing.category;
    const nextVendor = mergeText(body.vendor_name, existing.vendor_name, 'vendor_name', clearFields);
    const nextSpentBy = normalizeSpentByName(
      mergeText(body.spent_by, existing.spent_by || '', 'spent_by', clearFields)
    );
    const nextDesc = mergeText(body.description, existing.description, 'description', clearFields, { required: true });
    const nextAmount = mergeNumber(body.amount, existing.amount, 'amount', new Set(), { min: 0.01, round2: true });
    const nextPaymentMode = mergeText(body.payment_mode, existing.payment_mode, 'payment_mode', clearFields, { required: true }) || 'Cash';
    const nextRef = mergeText(body.reference_number, existing.reference_number || '', 'reference_number', clearFields).slice(0, 120);

    if (!nextDate || !nextDesc || nextAmount <= 0) {
      res.status(400).json({ error: 'Date, valid category, description, and positive amount are required' });
      return;
    }
    if (req.user!.role === 'manager' && (!targetContractId || !canAccessContract(req.user!, targetContractId, targetLocId))) {
      res.status(403).json({ error: 'You can only assign expenses to your assigned Work Orders' });
      return;
    }

    const updateRes = db.transaction(() => {
      if (hasExpectedVersion) {
        return db
          .prepare(
            `UPDATE expenses
             SET location_id = ?, contract_id = ?, expense_date = ?, category = ?, vendor_name = ?, spent_by = ?,
                 description = ?, amount = ?, payment_mode = ?, reference_number = ?, updated_by = ?, updated_at = datetime('now'),
                 row_version = COALESCE(row_version, 1) + 1
             WHERE id = ? AND COALESCE(row_version, 1) = ?`
          )
          .run(
            targetLocId,
            targetContractId,
            nextDate,
            nextCategory,
            nextVendor,
            nextSpentBy,
            nextDesc,
            nextAmount,
            nextPaymentMode,
            nextRef,
            req.user!.id,
            id,
            expectedVersion
          );
      }
      return db
        .prepare(
          `UPDATE expenses
           SET location_id = ?, contract_id = ?, expense_date = ?, category = ?, vendor_name = ?, spent_by = ?,
               description = ?, amount = ?, payment_mode = ?, reference_number = ?, updated_by = ?, updated_at = datetime('now'),
               row_version = COALESCE(row_version, 1) + 1
           WHERE id = ?`
        )
        .run(
          targetLocId,
          targetContractId,
          nextDate,
          nextCategory,
          nextVendor,
          nextSpentBy,
          nextDesc,
          nextAmount,
          nextPaymentMode,
          nextRef,
          req.user!.id,
          id
        );
    })();

    if (updateRes.changes === 0) {
      res.status(409).json({
        error: 'This expense was concurrently updated by another user. Please refresh and try again.',
      });
      return;
    }

    rememberExpenseOption('spent_by', nextSpentBy, req.user!.id);
    if (nextVendor) rememberExpenseOption('vendor_name', nextVendor, req.user!.id);
    rememberExpenseOption('category', nextCategory, req.user!.id);
    logActivity(req.user, 'EXPENSE_UPDATED', 'Expenses', id, `Updated ${existing.voucher_number || `#${id}`} (${nextCategory}, INR ${nextAmount})`);
    res.json({ ok: true, row_version: currentVersion + 1 });
  }
);

financeDocsRouter.patch(
  '/expenses/:id/approval',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_approve'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const { status, reason = '' } = req.body ?? {};
    if (!['Approved', 'Rejected'].includes(status)) {
      res.status(400).json({ error: 'Status must be Approved or Rejected' });
      return;
    }

    const exp = db
      .prepare(`SELECT id, location_id, contract_id, created_by, voucher_number, status FROM expenses WHERE id = ? AND is_deleted = 0`)
      .get(id) as
      | { id: number; location_id: number | null; contract_id: number | null; created_by: number | null; voucher_number: string; status: string }
      | undefined;
    if (!exp) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }

    if (req.user!.role !== 'admin') {
      if (!exp.location_id || !canAccessContract(req.user!, exp.contract_id, exp.location_id)) {
        res.status(403).json({ error: 'Not authorized to approve expenses outside your assigned scope' });
        return;
      }
      if (exp.created_by === req.user!.id && !hasGranularPermission(req.user!, 'can_self_approve')) {
        res.status(403).json({
          error: 'Self-approval is disabled for your account. Another authorized approver or Admin must review this entry.',
        });
        return;
      }
    }

    const cleanReason = String(reason || '').trim().slice(0, 300);
    db.prepare(
      `UPDATE expenses
       SET status = ?, rejection_reason = ?, approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    ).run(status, status === 'Rejected' ? cleanReason : '', req.user!.id, id);

    logActivity(
      req.user,
      `EXPENSE_${status.toUpperCase()}`,
      'Expenses',
      id,
      `${req.user!.full_name} marked expense ${exp.voucher_number || `#${id}`} as ${status}${cleanReason ? ` (Reason: ${cleanReason})` : ''}`
    );
    res.json({ ok: true, status });
  }
);

// Controlled reversal for approved financial expense records (preserves full audit trail)
financeDocsRouter.post('/expenses/:id/reverse', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    res.status(400).json({ error: 'A reversal reason (at least 5 characters) is mandatory for financial audit compliance' });
    return;
  }

  const exp = db.prepare(`SELECT id, status, voucher_number, amount, category FROM expenses WHERE id = ?`).get(id) as
    | { id: number; status: string; voucher_number: string; amount: number; category: string }
    | undefined;
  if (!exp) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
  if (exp.status === 'Reversed') {
    res.status(409).json({ error: 'Expense is already reversed' });
    return;
  }

  db.prepare(
    `UPDATE expenses
     SET status = 'Reversed', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, req.user!.id, id);

  logActivity(
    req.user,
    'EXPENSE_REVERSED',
    'Expenses',
    id,
    `Reversed ${exp.voucher_number || `#${id}`} (${exp.category}, INR ${exp.amount}). Reason: ${reason}`
  );
  res.json({ ok: true, status: 'Reversed' });
});

// Site Expense PDF/Image OCR Extraction (Preview & Month-wise Classification — does NOT post until validated!)
financeDocsRouter.post(
  '/expenses/extract-pdf',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  async (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF or bill image to extract site expenses' });
      return;
    }
    const conId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locId = req.body?.location_id ? Number(req.body.location_id) : null;
    if (req.user!.role === 'manager') {
      if (!conId || !canAccessContract(req.user!, conId)) {
        res.status(403).json({ error: 'You must select an assigned Work Order when uploading expense PDFs' });
        return;
      }
      locId = resolveContractLocationId(conId) ?? locId;
    } else if (conId && !locId) {
      locId = resolveContractLocationId(conId);
    }

    try {
      const savedFile = savePrivateFile({
        file: req.file,
        module: 'expense_pdf',
        uploadedBy: req.user!.id,
        locationId: locId,
        contractId: conId,
      });

      const extracted = await extractExpensesFromFile({
        buffer: req.file.buffer,
        mimeType: req.file.mimetype || 'application/pdf',
        originalName: req.file.originalname,
        locationId: locId,
      });

      res.json({
        file_id: savedFile.id,
        original_filename: savedFile.original_name,
        location_id: locId,
        ...extracted,
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to extract expenses from uploaded document',
      });
    }
  }
);

// Idempotent commit of previewed & validated OCR expense rows
financeDocsRouter.post('/expenses/commit-extracted', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const { file_id = null, location_id = null, contract_id = null, rows } = req.body ?? {};
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'At least one validated expense row is required to commit' });
    return;
  }

  const defaultConId = contract_id ? Number(contract_id) : null;
  let defaultLocId = location_id ? Number(location_id) : null;
  if (req.user!.role === 'manager') {
    if (!defaultConId || !canAccessContract(req.user!, defaultConId)) {
      res.status(403).json({ error: 'You must assign extracted expenses to an assigned Work Order' });
      return;
    }
    defaultLocId = resolveContractLocationId(defaultConId) ?? defaultLocId;
  } else if (defaultConId && !defaultLocId) {
    defaultLocId = resolveContractLocationId(defaultConId);
  }

  const initialStatus = req.user!.role === 'admin' ? 'Approved' : 'Pending';
  let inserted = 0;
  let skippedDuplicates = 0;
  let materialsPosted = 0;

  db.transaction(() => {
    for (const r of rows) {
      const amount = Math.round(Number(r.amount) * 100) / 100;
      const desc = String(r.description || '').trim();
      const expDate = String(r.expense_date || '').trim();
      if (!expDate || !desc || !Number.isFinite(amount) || amount <= 0) continue;

      const rowConId = r.contract_id ? Number(r.contract_id) : defaultConId;
      if (req.user!.role === 'manager' && (!rowConId || !canAccessContract(req.user!, rowConId))) continue;
      const rowLocId = (rowConId ? resolveContractLocationId(rowConId) : null) ?? (r.location_id ? Number(r.location_id) : defaultLocId);

      const category = normalizeExpenseCategory(r.category) || 'Other';
      const vendorName = String(r.vendor_name || '').trim();
      const fp = buildExpenseFingerprint({
        locationId: rowLocId,
        expenseDate: expDate,
        amount,
        vendorName,
        description: desc,
      });

      const dup = db
        .prepare(`SELECT id FROM expenses WHERE fingerprint = ? AND status != 'Reversed' LIMIT 1`)
        .get(fp);
      if (dup) {
        skippedDuplicates++;
        continue;
      }

      const voucherNumber = String(r.voucher_number || '').trim() || generateNextVoucherNumber();
      const rowSpentBy = normalizeSpentByName(r.spent_by || req.body?.spent_by || req.user!.full_name || '');
      rememberExpenseOption('spent_by', rowSpentBy, req.user!.id);
      if (vendorName) rememberExpenseOption('vendor_name', vendorName, req.user!.id);
      rememberExpenseOption('category', category, req.user!.id);
      db.prepare(
        `INSERT INTO expenses (
          voucher_number, location_id, contract_id, expense_date, category, vendor_name, spent_by, description, amount,
          payment_mode, deduct_from_salary, receipt_file_id, status, source, fingerprint, approved_by, approved_at, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'PdfOcr', ?, ?, ?, ?)`
      ).run(
        voucherNumber,
        rowLocId,
        rowConId,
        expDate,
        category,
        vendorName,
        rowSpentBy,
        desc,
        amount,
        String(r.payment_mode || 'Bank Transfer').trim() || 'Bank Transfer',
        file_id ? String(file_id) : null,
        initialStatus,
        fp,
        initialStatus === 'Approved' ? req.user!.id : null,
        initialStatus === 'Approved' ? new Date().toISOString() : null,
        req.user!.id
      );
      inserted++;

      // Optional user-confirmed auto-post to Material Stock Register for Material Purchase rows
      if (r.post_to_materials === true && rowLocId) {
        const qty = Math.max(1, Number(r.material_quantity) || 1);
        const unit = String(r.material_unit || 'Lot').trim() || 'Lot';
        const unitRate = Math.round((amount / qty) * 100) / 100;
        db.prepare(
          `INSERT INTO materials (
            location_id, contract_id, entry_type, description, quantity, unit, unit_rate, entry_date,
            supplier, challan_number, amount, payment_status, remarks, created_by
          ) VALUES (?, ?, 'Inward', ?, ?, ?, ?, ?, ?, ?, ?, 'Paid', ?, ?)`
        ).run(
          rowLocId,
          rowConId,
          desc,
          qty,
          unit,
          unitRate,
          expDate,
          vendorName,
          voucherNumber,
          amount,
          `Auto-posted from Expense ${voucherNumber}`,
          req.user!.id
        );
        materialsPosted++;
      }
    }
  })();

  logActivity(
    req.user,
    'EXPENSES_OCR_COMMITTED',
    'Expenses',
    file_id || '',
    `Committed ${inserted} extracted expense(s) (${skippedDuplicates} duplicate(s) skipped${materialsPosted ? `, ${materialsPosted} posted to Material Stock` : ''}) as ${initialStatus}`
  );
  res.status(201).json({ ok: true, inserted, skippedDuplicates, materialsPosted, status: initialStatus });
});

financeDocsRouter.delete(
  '/expenses/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_delete'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const exp = db
      .prepare(`SELECT status, voucher_number, description, location_id, contract_id FROM expenses WHERE id = ? AND is_deleted = 0`)
      .get(id) as
      | { status: string; voucher_number: string; description: string; location_id: number | null; contract_id: number | null }
      | undefined;
    if (!exp) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (req.user!.role !== 'admin') {
      if (!exp.location_id || !canAccessContract(req.user!, exp.contract_id, exp.location_id)) {
        res.status(403).json({ error: 'Not authorized to delete expenses outside your assigned scope' });
        return;
      }
      if (exp.status !== 'Pending') {
        res.status(403).json({ error: 'Only Pending expenses can be deleted by non-admin users' });
        return;
      }
    }
    if (exp.status === 'Approved') {
      res.status(409).json({
        error: 'Approved financial expenses cannot be deleted. Use Controlled Reversal with a mandatory reason to preserve the audit trail.',
      });
      return;
    }
    const reason = String(req.body?.reason || req.query.reason || `Archived by ${req.user!.full_name}`).trim().slice(0, 300);
    db.transaction(() => {
      db.prepare(
        `UPDATE expenses
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
             updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, reason, req.user!.id, id);
    })();
    logActivity(req.user, 'EXPENSE_SOFT_DELETED', 'Expenses', id, `Archived expense ${exp.voucher_number || `#${id}`} (${exp.description}). Reason: ${reason}`);
    res.json({ ok: true, soft_deleted: true });
  }
);

// ================= BANK STATEMENT UPLOAD & AUTOMATIC EXPENSE DETECTION =================

// Step 1: Parse & Preview (Admin & assigned-site Managers; does NOT save to DB yet)
financeDocsRouter.post(
  '/bank-statements/preview',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('statement'),
  async (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF, Excel (.xls/.xlsx), or CSV bank statement file' });
      return;
    }

    const conId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locId = req.body?.location_id ? Number(req.body.location_id) : null;
    const bankAccount = String(req.body?.bank_account || '').trim();
    if (req.user!.role === 'manager') {
      if (!conId || !canAccessContract(req.user!, conId)) {
        res.status(403).json({ error: 'You must select an assigned Work Order when uploading bank statements' });
        return;
      }
      locId = resolveContractLocationId(conId) ?? locId;
    } else if (conId && !locId) {
      locId = resolveContractLocationId(conId);
    }

    try {
      const parsed = await parseBankStatementBuffer(req.file.buffer, req.file.originalname);
      const savedFile = savePrivateFile({
        file: req.file,
        module: 'bank_statement',
        uploadedBy: req.user!.id,
        locationId: locId,
        contractId: conId,
      });

      const debitTotal = parsed.rows
        .filter((r) => r.tx_type === 'Debit')
        .reduce((acc, r) => acc + r.amount, 0);
      const creditTotal = parsed.rows
        .filter((r) => r.tx_type === 'Credit')
        .reduce((acc, r) => acc + r.amount, 0);

      res.json({
        file_id: savedFile.id,
        original_filename: savedFile.original_name,
        file_type: parsed.fileType,
        bank_account: bankAccount,
        location_id: locId,
        balance_validation: parsed.balance_validation,
        rows: parsed.rows.map((r) => ({ ...r, location_id: locId || '' })),
        stats: {
          total_rows: parsed.rows.length,
          debit_rows: parsed.rows.filter((r) => r.tx_type === 'Debit').length,
          credit_rows: parsed.rows.filter((r) => r.tx_type === 'Credit').length,
          duplicate_rows: parsed.rows.filter((r) => r.is_duplicate).length,
          review_required_rows: parsed.rows.filter((r) => r.status === 'Review Required').length,
          own_transfer_rows: parsed.rows.filter((r) => r.classification_tag === 'Own Account Transfer').length,
          debit_total: Math.round(debitTotal * 100) / 100,
          credit_total_excluded: Math.round(creditTotal * 100) / 100,
        },
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to parse bank statement file',
      });
    }
  }
);

// Step 2: Save previewed rows into pending Admin approval queue (does NOT create expenses until Boss Admin approves!)
financeDocsRouter.post('/bank-statements/commit', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const { file_id, original_filename, file_type, bank_account = '', location_id = null, contract_id = null, rows } = req.body ?? {};
  if (!file_id || !Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Parsed rows and file reference are required' });
    return;
  }

  const uploadConId = contract_id ? Number(contract_id) : null;
  let uploadLocId = location_id ? Number(location_id) : null;
  if (req.user!.role === 'manager') {
    if (!uploadConId || !canAccessContract(req.user!, uploadConId)) {
      res.status(403).json({ error: 'You must assign uploaded bank statements to an assigned Work Order' });
      return;
    }
    uploadLocId = resolveContractLocationId(uploadConId) ?? uploadLocId;
  } else if (uploadConId && !uploadLocId) {
    uploadLocId = resolveContractLocationId(uploadConId);
  }

  const cleanBankAccount = String(bank_account || '').trim();

  const commitStats = db.transaction(() => {
    // Idempotent duplicate protection: skip rows whose fingerprint already exists in active bank_transactions
    const existingFpStmt = db.prepare(
      `SELECT bt.id FROM bank_transactions bt
       JOIN bank_uploads bu ON bu.id = bt.upload_id
       WHERE bu.is_deleted = 0 AND bt.fingerprint = ?
       LIMIT 1`
    );

    const uniqueRows: typeof rows = [];
    let skippedDuplicates = 0;
    const seenInBatch = new Set<string>();

    for (const r of rows) {
      const fp = String(r.fingerprint || `${r.tx_date}-${r.amount}`);
      if (seenInBatch.has(fp) || existingFpStmt.get(fp)) {
        skippedDuplicates++;
        continue;
      }
      seenInBatch.add(fp);
      uniqueRows.push({ ...r, fingerprint: fp });
    }

    const debitCount = uniqueRows.filter((r: { tx_type: string }) => r.tx_type === 'Debit').length;
    const creditCount = uniqueRows.filter((r: { tx_type: string }) => r.tx_type === 'Credit').length;
    const revCount = uniqueRows.filter((r: { status: string }) => r.status === 'Review Required').length;

    const uInfo = db
      .prepare(
        `INSERT INTO bank_uploads (file_id, original_filename, file_type, bank_account, location_id, uploaded_by, total_rows, debit_rows, credit_rows, duplicate_rows, review_required_rows)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(file_id),
        String(original_filename || 'statement'),
        String(file_type || 'CSV'),
        cleanBankAccount,
        uploadLocId,
        req.user!.id,
        uniqueRows.length,
        debitCount,
        creditCount,
        skippedDuplicates,
        revCount
      );
    const id = Number(uInfo.lastInsertRowid);

    const insertTx = db.prepare(
      `INSERT INTO bank_transactions
       (upload_id, bank_account, tx_date, description, tx_reference, debit, credit, balance, amount, tx_type, suggested_category, classification_tag, confidence, is_duplicate, duplicate_reason, status, fingerprint, location_id, contract_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const r of uniqueRows) {
      const txType = r.tx_type === 'Credit' ? 'Credit' : 'Debit';
      const status =
        txType === 'Credit'
          ? 'Excluded Credit'
          : r.status === 'Review Required' || r.is_duplicate
          ? 'Review Required'
          : 'Pending Approval';

      let rowConId = r.contract_id ? Number(r.contract_id) : uploadConId;
      if (req.user!.role === 'manager' && (!rowConId || !canAccessContract(req.user!, rowConId))) {
        rowConId = uploadConId;
      }
      const rowLocId = (rowConId ? resolveContractLocationId(rowConId) : null) ?? (r.location_id ? Number(r.location_id) : uploadLocId);

      insertTx.run(
        id,
        cleanBankAccount,
        String(r.tx_date),
        String(r.description || 'Bank Entry').trim(),
        String(r.tx_reference || '').trim(),
        txType === 'Debit' ? Math.abs(Number(r.amount) || 0) : 0,
        txType === 'Credit' ? Math.abs(Number(r.amount) || 0) : 0,
        r.balance !== null && r.balance !== undefined && r.balance !== '' ? Number(r.balance) : null,
        Math.abs(Number(r.amount) || 0),
        txType,
        normalizeExpenseCategory(r.suggested_category) || 'Other',
        String(r.classification_tag || '').trim(),
        ['high', 'medium', 'low'].includes(r.confidence) ? r.confidence : 'medium',
        0,
        '',
        status,
        String(r.fingerprint),
        rowLocId,
        rowConId
      );
    }

    return { uploadId: id, insertedCount: uniqueRows.length, skippedDuplicates };
  })();

  logActivity(
    req.user,
    'BANK_STATEMENT_SAVED',
    'Bank Statements',
    commitStats.uploadId,
    `Idempotent import from ${original_filename}: ${commitStats.insertedCount} new transaction(s), ${commitStats.skippedDuplicates} duplicate(s) skipped`
  );
  res.status(201).json({
    upload_id: commitStats.uploadId,
    inserted_count: commitStats.insertedCount,
    skipped_duplicates: commitStats.skippedDuplicates,
  });
});

financeDocsRouter.get('/bank-statements', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const isAdmin = req.user!.role === 'admin';
  const woIds = isAdmin ? [] : getUserWorkOrderIds(req.user!.id);
  const filterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;

  let uploadWhere = 'bu.is_deleted = 0';
  const uploadParams: unknown[] = [];
  let txWhere = 'bu.is_deleted = 0';
  const txParams: unknown[] = [];

  if (!isAdmin) {
    if (woIds.length === 0) {
      res.json({ uploads: [], transactions: [] });
      return;
    }
    if (filterContractId && !woIds.includes(filterContractId)) {
      res.json({ uploads: [], transactions: [] });
      return;
    }
    const ph = woIds.map(() => '?').join(',');
    uploadWhere += ` AND (bu.uploaded_by = ? OR EXISTS (SELECT 1 FROM bank_transactions bt2 WHERE bt2.upload_id = bu.id AND bt2.contract_id IN (${ph})))`;
    uploadParams.push(req.user!.id, ...woIds);
    txWhere += ` AND bt.contract_id IN (${ph})`;
    txParams.push(...woIds);
  }

  if (filterContractId && Number.isInteger(filterContractId) && filterContractId > 0) {
    txWhere += ' AND bt.contract_id = ?';
    txParams.push(filterContractId);
    uploadWhere += ' AND EXISTS (SELECT 1 FROM bank_transactions bt3 WHERE bt3.upload_id = bu.id AND bt3.contract_id = ?)';
    uploadParams.push(filterContractId);
  }

  const uploads = db
    .prepare(
      `SELECT bu.*, u.full_name as uploaded_by_name, l.name as location_name
       FROM bank_uploads bu
       LEFT JOIN users u ON u.id = bu.uploaded_by
       LEFT JOIN locations l ON l.id = bu.location_id
       WHERE ${uploadWhere}
       ORDER BY bu.created_at DESC`
    )
    .all(...uploadParams);

  const transactions = db
    .prepare(
      `SELECT bt.*, l.name as location_name, c.work_order_number, bu.original_filename
       FROM bank_transactions bt
       JOIN bank_uploads bu ON bu.id = bt.upload_id
       LEFT JOIN locations l ON l.id = bt.location_id
       LEFT JOIN contracts c ON c.id = bt.contract_id
       WHERE ${txWhere}
       ORDER BY bt.tx_date DESC, bt.id DESC`
    )
    .all(...txParams);

  res.json({ uploads, transactions });
});

// Step 2b: Allocate site/contract/category on bank transaction (Admin or assigned-site Manager)
financeDocsRouter.patch('/bank-statements/transactions/:id/allocate', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { location_id = null, contract_id = null, suggested_category } = req.body ?? {};
  const tx = db
    .prepare(`SELECT bt.id, bt.status, bt.location_id, bt.contract_id, bt.suggested_category, bu.uploaded_by FROM bank_transactions bt JOIN bank_uploads bu ON bu.id = bt.upload_id WHERE bt.id = ?`)
    .get(id) as
    | { id: number; status: string; location_id: number | null; contract_id: number | null; suggested_category: string; uploaded_by: number }
    | undefined;
  if (!tx) {
    res.status(404).json({ error: 'Bank transaction not found' });
    return;
  }
  if (tx.status === 'Approved' || tx.status === 'Linked Receipt') {
    res.status(409).json({ error: 'Approved or linked transactions cannot be reallocated here' });
    return;
  }
  const targetConId = contract_id ? Number(contract_id) : null;
  let targetLocId = location_id ? Number(location_id) : null;
  if (req.user!.role === 'manager') {
    const canSeeExisting = tx.contract_id ? canAccessContract(req.user!, tx.contract_id) : tx.uploaded_by === req.user!.id;
    if (!canSeeExisting || !targetConId || !canAccessContract(req.user!, targetConId)) {
      res.status(403).json({ error: 'You can only allocate transactions to your assigned work orders' });
      return;
    }
    targetLocId = resolveContractLocationId(targetConId) ?? targetLocId;
  } else if (targetConId && !targetLocId) {
    targetLocId = resolveContractLocationId(targetConId);
  }
  const finalCategory = normalizeExpenseCategory(suggested_category) || tx.suggested_category;

  db.prepare(
    `UPDATE bank_transactions SET location_id = ?, contract_id = ?, suggested_category = ? WHERE id = ?`
  ).run(targetLocId, targetConId, finalCategory, id);

  logActivity(req.user, 'BANK_TX_ALLOCATED', 'Bank Statements', id, `Allocated bank tx #${id} to WO #${targetConId || 'unallocated'} (${finalCategory})`);
  res.json({ ok: true });
});

// Step 3: Boss Admin approves or rejects a bank transaction (approval creates real company expense; credits cannot become expenses!)
financeDocsRouter.patch('/bank-statements/transactions/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { action, suggested_category, location_id = null, contract_id = null } = req.body ?? {};
  if (!['approve', 'reject'].includes(action)) {
    res.status(400).json({ error: 'Action must be approve or reject' });
    return;
  }

  const tx = db.prepare(`SELECT * FROM bank_transactions WHERE id = ?`).get(id) as
    | {
        id: number;
        tx_date: string;
        description: string;
        amount: number;
        tx_type: string;
        suggested_category: string;
        status: string;
        location_id: number | null;
        contract_id: number | null;
        expense_id: number | null;
      }
    | undefined;

  if (!tx) {
    res.status(404).json({ error: 'Bank transaction not found' });
    return;
  }
  if (tx.tx_type === 'Credit') {
    res.status(400).json({ error: 'Credit entries are excluded from company expenses and cannot be approved as expenses' });
    return;
  }
  if (tx.status === 'Approved' && tx.expense_id) {
    res.status(409).json({ error: 'Transaction has already been approved into expenses' });
    return;
  }

  const finalCategory = normalizeExpenseCategory(suggested_category) || tx.suggested_category;
  const finalLocationId = location_id ? Number(location_id) : tx.location_id;
  const finalContractId = contract_id ? Number(contract_id) : tx.contract_id;

  if (action === 'reject') {
    db.prepare(
      `UPDATE bank_transactions
       SET status = 'Rejected', reviewed_by = ?, reviewed_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, id);
    logActivity(req.user, 'BANK_TX_REJECTED', 'Bank Statements', id, `Rejected bank debit: ${tx.description}`);
    res.json({ ok: true, status: 'Rejected' });
    return;
  }

  const expenseId = db.transaction(() => {
    const existingExp = db.prepare(`SELECT id FROM expenses WHERE bank_tx_id = ?`).get(tx.id);
    if (existingExp) {
      throw new Error('This bank transaction is already posted as an expense');
    }
    const voucherNumber = generateNextVoucherNumber();
    const expInfo = db
      .prepare(
        `INSERT INTO expenses
         (voucher_number, location_id, contract_id, expense_date, category, description, amount, payment_mode, deduct_from_salary, status, source, bank_tx_id, approved_by, approved_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Bank Transfer', 0, 'Approved', 'BankStatement', ?, ?, datetime('now'), ?)`
      )
      .run(
        voucherNumber,
        finalLocationId,
        finalContractId,
        tx.tx_date,
        finalCategory,
        tx.description,
        tx.amount,
        tx.id,
        req.user!.id,
        req.user!.id
      );

    const newExpId = Number(expInfo.lastInsertRowid);
    db.prepare(
      `UPDATE bank_transactions
       SET status = 'Approved', suggested_category = ?, location_id = ?, contract_id = ?, expense_id = ?, reviewed_by = ?, reviewed_at = datetime('now')
       WHERE id = ?`
    ).run(finalCategory, finalLocationId, finalContractId, newExpId, req.user!.id, tx.id);

    return newExpId;
  })();

  logActivity(
    req.user,
    'BANK_TX_APPROVED',
    'Bank Statements',
    id,
    `Boss Admin approved INR ${tx.amount} (${finalCategory}) -> Expense #${expenseId}`
  );
  res.json({ ok: true, status: 'Approved', expense_id: expenseId });
});

// Bank Statement Transaction Matching & Reconciliation candidates (Admin)
financeDocsRouter.get('/bank-statements/reconciliation', requireAuth, requireRole('admin'), (_req, res) => {
  const expenses = db
    .prepare(
      `SELECT e.id, e.voucher_number, e.expense_date, e.category, e.description, e.amount, e.status, l.name as location_name
       FROM expenses e
       LEFT JOIN locations l ON l.id = e.location_id
       WHERE e.status = 'Approved' AND e.bank_tx_id IS NULL
       ORDER BY e.expense_date DESC LIMIT 120`
    )
    .all();

  const payrollRuns = db
    .prepare(
      `SELECT pr.id, pr.payroll_month, pr.total_net_payable, pr.status, pr.payment_date, pr.payment_reference, l.name as location_name
       FROM payroll_runs pr
       JOIN locations l ON l.id = pr.location_id
       WHERE pr.status IN ('Approved', 'Paid')
       ORDER BY pr.payroll_month DESC LIMIT 60`
    )
    .all();

  const raBills = db
    .prepare(
      `SELECT rb.id, rb.bill_number, rb.submission_date, rb.bill_amount, rb.approved_amount, rb.received_amount, rb.status,
              l.name as location_name, c.work_order_number
       FROM ra_bills rb
       JOIN locations l ON l.id = rb.location_id
       JOIN contracts c ON c.id = rb.contract_id
       WHERE rb.status != 'Reversed'
       ORDER BY rb.submission_date DESC LIMIT 80`
    )
    .all();

  res.json({ expenses, payrollRuns, raBills });
});

financeDocsRouter.post('/bank-statements/transactions/:id/match', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { entity_type, entity_id } = req.body ?? {};
  if (!['expense', 'payroll_run', 'ra_bill'].includes(String(entity_type)) || !Number(entity_id)) {
    res.status(400).json({ error: 'Valid entity_type (expense, payroll_run, ra_bill) and entity_id are required' });
    return;
  }

  const tx = db.prepare(`SELECT * FROM bank_transactions WHERE id = ?`).get(id) as
    | { id: number; tx_type: string; amount: number; tx_date: string; description: string; tx_reference: string; location_id: number | null; contract_id: number | null }
    | undefined;
  if (!tx) {
    res.status(404).json({ error: 'Bank transaction not found' });
    return;
  }

  const targetId = Number(entity_id);
  if (entity_type === 'expense') {
    if (tx.tx_type !== 'Debit') {
      res.status(400).json({ error: 'Only Debit bank transactions can be matched to expenses' });
      return;
    }
    const exp = db.prepare(`SELECT id, location_id, contract_id, voucher_number FROM expenses WHERE id = ? AND status != 'Reversed'`).get(targetId) as
      | { id: number; location_id: number | null; contract_id: number | null; voucher_number: string }
      | undefined;
    if (!exp) {
      res.status(404).json({ error: 'Target expense not found' });
      return;
    }
    db.transaction(() => {
      db.prepare(`UPDATE expenses SET bank_tx_id = ? WHERE id = ?`).run(tx.id, exp.id);
      db.prepare(
        `UPDATE bank_transactions
         SET status = 'Approved', expense_id = ?, location_id = COALESCE(location_id, ?), contract_id = COALESCE(contract_id, ?),
             matched_entity_type = 'expense', matched_entity_id = ?, reconciled_at = datetime('now'), reconciled_by = ?,
             reviewed_by = ?, reviewed_at = datetime('now')
         WHERE id = ?`
      ).run(exp.id, exp.location_id, exp.contract_id, exp.id, req.user!.id, req.user!.id, tx.id);
    })();
    logActivity(req.user, 'BANK_TX_RECONCILED', 'Bank Statements', tx.id, `Reconciled Debit #${tx.id} with Expense ${exp.voucher_number || `#${exp.id}`}`);
    res.json({ ok: true, matched_entity_type: 'expense', matched_entity_id: exp.id });
    return;
  }

  if (entity_type === 'payroll_run') {
    if (tx.tx_type !== 'Debit') {
      res.status(400).json({ error: 'Only Debit bank transactions can be matched to payroll disbursements' });
      return;
    }
    const pr = db.prepare(`SELECT id, location_id, contract_id, payroll_month FROM payroll_runs WHERE id = ? AND status IN ('Approved', 'Paid')`).get(targetId) as
      | { id: number; location_id: number; contract_id: number | null; payroll_month: string }
      | undefined;
    if (!pr) {
      res.status(404).json({ error: 'Target Approved/Paid payroll run not found' });
      return;
    }
    db.prepare(
      `UPDATE bank_transactions
       SET status = 'Approved', location_id = COALESCE(location_id, ?), contract_id = COALESCE(contract_id, ?),
           matched_entity_type = 'payroll_run', matched_entity_id = ?, reconciled_at = datetime('now'), reconciled_by = ?,
           reviewed_by = ?, reviewed_at = datetime('now')
       WHERE id = ?`
    ).run(pr.location_id, pr.contract_id, pr.id, req.user!.id, req.user!.id, tx.id);
    logActivity(req.user, 'BANK_TX_RECONCILED', 'Bank Statements', tx.id, `Reconciled Debit #${tx.id} with Payroll Run #${pr.id} (${pr.payroll_month})`);
    res.json({ ok: true, matched_entity_type: 'payroll_run', matched_entity_id: pr.id });
    return;
  }

  // ra_bill matching (Credit -> RA Bill payment reconciliation & receipt)
  if (tx.tx_type !== 'Credit') {
    res.status(400).json({ error: 'Only Credit bank transactions can be reconciled against RA Bill receipts' });
    return;
  }
  const bill = db.prepare(`SELECT * FROM ra_bills WHERE id = ? AND status != 'Reversed'`).get(targetId) as
    | { id: number; location_id: number; contract_id: number; bill_number: string; bill_amount: number; approved_amount: number; received_amount: number }
    | undefined;
  if (!bill) {
    res.status(404).json({ error: 'Target RA Bill not found' });
    return;
  }

  const receiptId = db.transaction(() => {
    const recNo = `RCP-BNK-${Date.now().toString().slice(-6)}`;
    const rInfo = db
      .prepare(
        `INSERT INTO customer_receipts (receipt_number, receipt_date, location_id, contract_id, ra_bill_id, bank_tx_id, amount, payment_mode, bank_reference, remarks, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Bank Transfer', ?, ?, ?)`
      )
      .run(
        recNo,
        tx.tx_date,
        bill.location_id,
        bill.contract_id,
        bill.id,
        tx.id,
        tx.amount,
        tx.tx_reference || `BANK-TX-${tx.id}`,
        `Reconciled from Bank Statement: ${tx.description}`,
        req.user!.id
      );
    const newRecId = Number(rInfo.lastInsertRowid);

    const newReceived = Math.round((bill.received_amount + tx.amount) * 100) / 100;
    const base = bill.approved_amount > 0 ? bill.approved_amount : bill.bill_amount;
    const nextBillStatus = newReceived >= base - 0.01 ? 'Received' : 'Partially Received';

    db.prepare(`UPDATE ra_bills SET received_amount = ?, status = ? WHERE id = ?`).run(newReceived, nextBillStatus, bill.id);
    db.prepare(
      `UPDATE bank_transactions
       SET status = 'Linked Receipt', receipt_id = ?, location_id = ?, contract_id = ?,
           matched_entity_type = 'ra_bill', matched_entity_id = ?, reconciled_at = datetime('now'), reconciled_by = ?,
           reviewed_by = ?, reviewed_at = datetime('now')
       WHERE id = ?`
    ).run(newRecId, bill.location_id, bill.contract_id, bill.id, req.user!.id, req.user!.id, tx.id);

    return newRecId;
  })();

  logActivity(
    req.user,
    'BANK_CREDIT_RECONCILED_RA',
    'Bank Statements',
    tx.id,
    `Reconciled Credit INR ${tx.amount} -> RA Bill ${bill.bill_number} (Receipt #${receiptId})`
  );
  res.json({ ok: true, receipt_id: receiptId, matched_entity_type: 'ra_bill', matched_entity_id: bill.id });
});

// ================= RA BILL MANAGEMENT (ADMIN + ASSIGNED-SITE MANAGERS) =================

const VALID_RA_STATUSES = [
  'Draft',
  'Submitted',
  'Under Review',
  'Correction Required',
  'Approved',
  'Payment Pending',
  'Partially Paid',
  'Paid',
  'Pending',
  'Partially Received',
  'Received',
  'Reversed',
];

financeDocsRouter.get('/ra-bills', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 'rb.contract_id');
  const params: unknown[] = [...scope.params];
  let extra = '';
  if (req.query.contract_id && Number(req.query.contract_id) > 0) {
    extra += ' AND rb.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  if (req.query.location_id && Number(req.query.location_id) > 0) {
    extra += ' AND rb.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  const bills = db
    .prepare(
      `SELECT rb.*, c.work_order_number, c.client_name, l.name as location_name,
              CASE WHEN f.is_deleted = 1 THEN NULL ELSE rb.file_id END as file_id,
              CASE WHEN f.is_deleted = 1 THEN NULL ELSE f.original_name END as attachment_name,
              u.full_name as created_by_name, au.full_name as approved_by_name
       FROM ra_bills rb
       JOIN contracts c ON c.id = rb.contract_id
       JOIN locations l ON l.id = rb.location_id
       LEFT JOIN files f ON f.id = rb.file_id
       LEFT JOIN users u ON u.id = rb.created_by
       LEFT JOIN users au ON au.id = rb.approved_by
       WHERE rb.is_deleted = 0 AND ${scope.clause}${extra}
       ORDER BY rb.submission_date DESC, rb.id DESC`
    )
    .all(...params) as Array<{
    id: number;
    bill_amount: number;
    approved_amount: number;
    received_amount: number;
    [k: string]: unknown;
  }>;

  const receiptStmt = db.prepare(
    `SELECT id, receipt_number, receipt_date, amount, payment_mode, bank_reference, remarks
     FROM customer_receipts
     WHERE ra_bill_id = ?
     ORDER BY receipt_date DESC, id DESC`
  );

  const enriched = bills.map((b) => {
    const base = b.approved_amount > 0 ? b.approved_amount : b.bill_amount;
    const retention = Number(b.retention_amount || 0);
    const tds = Number(b.tds_deducted || 0);
    const netReceivable = Math.max(0, Math.round((base - retention - tds) * 100) / 100);
    const linkedReceipts = receiptStmt.all(b.id) as Array<Record<string, unknown>>;
    return {
      ...b,
      net_receivable: netReceivable,
      receipts: linkedReceipts,
      receipt_count: linkedReceipts.length,
      outstanding_amount: b.status === 'Reversed' ? 0 : Math.max(0, Math.round((netReceivable - b.received_amount) * 100) / 100),
    };
  });

  res.json({ bills: enriched });
});

financeDocsRouter.post(
  '/ra-bills',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('attachment'),
  (req: AuthedRequest, res) => {
    const {
      contract_id,
      bill_number,
      bill_period = '',
      submission_date,
      payment_due_date = '',
      actual_payment_date = '',
      bill_amount,
      approved_amount = 0,
      received_amount = 0,
      measurement_status = 'Not Started',
      measurement_ref = '',
      retention_amount = 0,
      tds_deducted = 0,
      gst_amount = 0,
      status = 'Submitted',
      remarks = '',
    } = req.body ?? {};

    if (!contract_id || !bill_number || !submission_date || !bill_amount) {
      res.status(400).json({ error: 'Contract, RA bill number, submission date, and bill amount are required' });
      return;
    }

    const contract = db
      .prepare(`SELECT id, location_id FROM contracts WHERE id = ?`)
      .get(Number(contract_id)) as { id: number; location_id: number } | undefined;
    if (!contract) {
      res.status(404).json({ error: 'Contract not found' });
      return;
    }
    if (!canAccessContract(req.user!, contract.id)) {
      res.status(403).json({ error: 'Not authorized to create RA Bills for this work order' });
      return;
    }

    const cleanBillNo = String(bill_number).trim();
    const raDupMatches = findTableDuplicates({
      table: 'ra_bills',
      column: 'bill_number',
      value: cleanBillNo,
      mode: 'code',
      extraWhere: [
        { sql: 'contract_id = ?', params: [contract.id] },
        { sql: "status != 'Reversed'" },
      ],
      selectCols: ['submission_date', 'bill_amount', 'status'],
      formatDetails: (r) => `${r.submission_date || ''} · INR ${r.bill_amount || 0} · ${r.status || ''}`,
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'RA Bills',
        entityLabel: 'RA Bill',
        fieldLabel: 'Bill Number',
        attemptedValue: cleanBillNo,
        matches: raDupMatches,
      })
    ) {
      return;
    }

    const validMeasStatus = ['Not Started', 'In Progress', 'Verified', 'Approved'].includes(String(measurement_status))
      ? String(measurement_status)
      : 'Not Started';

    const isAdmin = req.user!.role === 'admin';
    const finalApproved = isAdmin ? Number(approved_amount) || 0 : 0;
    const finalReceived = isAdmin ? Number(received_amount) || 0 : 0;
    const requestedStatus = VALID_RA_STATUSES.includes(String(status)) ? String(status) : 'Submitted';
    const finalStatus = isAdmin ? requestedStatus : ['Draft', 'Submitted'].includes(requestedStatus) ? requestedStatus : 'Submitted';

    try {
      let fileId: string | null = null;
      if (req.file) {
        const saved = savePrivateFile({
          file: req.file,
          module: 'ra_bill',
          uploadedBy: req.user!.id,
          locationId: contract.location_id,
          contractId: contract.id,
        });
        fileId = saved.id;
      }

      const info = db
        .prepare(
          `INSERT INTO ra_bills (
            contract_id, location_id, bill_number, bill_period, submission_date, payment_due_date, actual_payment_date,
            bill_amount, approved_amount, received_amount,
            measurement_status, measurement_ref, retention_amount, tds_deducted, gst_amount,
            status, remarks, file_id, approved_by, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          contract.id,
          contract.location_id,
          String(bill_number).trim(),
          String(bill_period).trim(),
          String(submission_date),
          String(payment_due_date).trim(),
          isAdmin ? String(actual_payment_date).trim() : '',
          Number(bill_amount) || 0,
          finalApproved,
          finalReceived,
          validMeasStatus,
          String(measurement_ref).trim(),
          Number(retention_amount) || 0,
          Number(tds_deducted) || 0,
          Number(gst_amount) || 0,
          finalStatus,
          String(remarks).trim(),
          fileId,
          isAdmin && ['Approved', 'Payment Pending', 'Partially Paid', 'Paid', 'Partially Received', 'Received'].includes(finalStatus)
            ? req.user!.id
            : null,
          req.user!.id
        );

      logActivity(
        req.user,
        'RA_BILL_CREATED',
        'RA Bills',
        info.lastInsertRowid,
        `RA Bill ${bill_number} — INR ${bill_amount} (Measurement: ${validMeasStatus}, Status: ${finalStatus})`
      );
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create RA Bill' });
    }
  }
);

financeDocsRouter.put('/ra-bills/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM ra_bills WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        contract_id: number;
        location_id: number;
        bill_number: string;
        bill_period: string;
        submission_date: string;
        payment_due_date: string;
        actual_payment_date: string;
        bill_amount: number;
        approved_amount: number;
        received_amount: number;
        measurement_status: string;
        measurement_ref: string;
        retention_amount: number;
        tds_deducted: number;
        gst_amount: number;
        status: string;
        remarks: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'RA Bill not found' });
    return;
  }
  if (!canAccessContract(req.user!, existing.contract_id)) {
    res.status(403).json({ error: 'Not authorized for this RA Bill work order' });
    return;
  }
  if (existing.status === 'Reversed') {
    res.status(409).json({ error: 'Reversed RA Bills are locked for audit history' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const nextBillNo = mergeText(body.bill_number, existing.bill_number, 'bill_number', clearFields, { required: true });
  const raEditDupMatches = findTableDuplicates({
    table: 'ra_bills',
    column: 'bill_number',
    value: nextBillNo,
    mode: 'code',
    excludeId: id,
    extraWhere: [
      { sql: 'contract_id = ?', params: [existing.contract_id] },
      { sql: "status != 'Reversed'" },
    ],
    selectCols: ['submission_date', 'bill_amount', 'status'],
    formatDetails: (r) => `${r.submission_date || ''} · INR ${r.bill_amount || 0} · ${r.status || ''}`,
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'RA Bills',
      entityLabel: 'RA Bill',
      fieldLabel: 'Bill Number',
      attemptedValue: nextBillNo,
      matches: raEditDupMatches,
    })
  ) {
    return;
  }
  const nextBillPeriod = mergeText(body.bill_period, existing.bill_period, 'bill_period', clearFields);
  const nextSubDate = mergeText(body.submission_date, existing.submission_date, 'submission_date', clearFields, { required: true });
  const nextDueDate = mergeText(body.payment_due_date, existing.payment_due_date, 'payment_due_date', clearFields);
  const nextActualPayDate = mergeText(body.actual_payment_date, existing.actual_payment_date, 'actual_payment_date', clearFields);
  const nextBillAmt = mergeNumber(body.bill_amount, existing.bill_amount, 'bill_amount', new Set(), { min: 0, round2: true });
  const nextApprovedAmt = mergeNumber(body.approved_amount, existing.approved_amount, 'approved_amount', clearFields, { min: 0, round2: true });
  const nextReceivedAmt = mergeNumber(body.received_amount, existing.received_amount, 'received_amount', clearFields, { min: 0, round2: true });
  const nextRetention = mergeNumber(body.retention_amount, existing.retention_amount, 'retention_amount', clearFields, { min: 0, round2: true });
  const nextTds = mergeNumber(body.tds_deducted, existing.tds_deducted, 'tds_deducted', clearFields, { min: 0, round2: true });
  const nextGst = mergeNumber(body.gst_amount, existing.gst_amount, 'gst_amount', clearFields, { min: 0, round2: true });
  const finalMeasStatus = mergeEnum(
    body.measurement_status,
    existing.measurement_status,
    ['Not Started', 'In Progress', 'Verified', 'Approved'],
    'Not Started'
  );
  const nextMeasRef = mergeText(body.measurement_ref, existing.measurement_ref, 'measurement_ref', clearFields);
  const nextRemarks = mergeText(body.remarks, existing.remarks, 'remarks', clearFields);

  if (req.user!.role === 'manager') {
    if (!['Draft', 'Submitted', 'Pending', 'Correction Required'].includes(existing.status)) {
      res.status(403).json({ error: 'Staff can only edit Draft, Submitted, Correction Required, or Pending RA Bills' });
      return;
    }
    if (body.status && !['Draft', 'Submitted', 'Under Review', 'Pending'].includes(String(body.status))) {
      res.status(403).json({ error: 'Only Admin can approve RA Bills or mark payments received' });
      return;
    }
    const staffNextStatus = mergeEnum(body.status, existing.status, ['Draft', 'Submitted', 'Under Review', 'Pending', 'Correction Required'], existing.status);
    db.transaction(() => {
      db.prepare(
        `UPDATE ra_bills
         SET bill_number = ?, bill_period = ?, submission_date = ?, payment_due_date = ?, bill_amount = ?,
             measurement_status = ?, measurement_ref = ?, status = ?, remarks = ?,
             updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        nextBillNo,
        nextBillPeriod,
        nextSubDate,
        nextDueDate,
        nextBillAmt,
        finalMeasStatus,
        nextMeasRef,
        staffNextStatus,
        nextRemarks,
        req.user!.id,
        id
      );
    })();
    logActivity(req.user, 'RA_BILL_EDITED', 'RA Bills', id, `Staff updated RA Bill #${id} (${nextBillNo})`);
    res.json({ ok: true });
    return;
  }

  const nextStatus = mergeEnum(body.status, existing.status, VALID_RA_STATUSES, existing.status || 'Submitted');
  db.transaction(() => {
    db.prepare(
      `UPDATE ra_bills
       SET bill_number = ?, bill_period = ?, submission_date = ?, payment_due_date = ?, actual_payment_date = ?,
           bill_amount = ?, approved_amount = ?, received_amount = ?,
           measurement_status = ?, measurement_ref = ?, retention_amount = ?, tds_deducted = ?, gst_amount = ?,
           status = ?, remarks = ?,
           approved_by = CASE WHEN ? IN ('Approved', 'Payment Pending', 'Partially Paid', 'Paid', 'Partially Received', 'Received') THEN ? ELSE approved_by END,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextBillNo,
      nextBillPeriod,
      nextSubDate,
      nextDueDate,
      nextActualPayDate,
      nextBillAmt,
      nextApprovedAmt,
      nextReceivedAmt,
      finalMeasStatus,
      nextMeasRef,
      nextRetention,
      nextTds,
      nextGst,
      nextStatus,
      nextRemarks,
      nextStatus,
      req.user!.id,
      req.user!.id,
      id
    );
  })();
  logActivity(
    req.user,
    'RA_BILL_UPDATED',
    'RA Bills',
    id,
    `Admin updated RA Bill #${id} (${nextStatus}, Measurement: ${finalMeasStatus}, Received INR ${nextReceivedAmt})`
  );
  res.json({ ok: true });
});

financeDocsRouter.post('/ra-bills/:id/reverse', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    res.status(400).json({ error: 'A reversal reason (minimum 5 characters) is mandatory for audit compliance' });
    return;
  }
  const bill = db.prepare(`SELECT id, bill_number, status, bill_amount FROM ra_bills WHERE id = ? AND is_deleted = 0`).get(id) as
    | { id: number; bill_number: string; status: string; bill_amount: number }
    | undefined;
  if (!bill) {
    res.status(404).json({ error: 'RA Bill not found' });
    return;
  }
  if (bill.status === 'Reversed') {
    res.status(409).json({ error: 'RA Bill is already reversed' });
    return;
  }
  db.prepare(
    `UPDATE ra_bills SET status = 'Reversed', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now'), updated_by = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(reason, req.user!.id, req.user!.id, id);
  logActivity(req.user, 'RA_BILL_REVERSED', 'RA Bills', id, `Reversed RA Bill ${bill.bill_number} (INR ${bill.bill_amount}): ${reason}`);
  res.json({ ok: true, status: 'Reversed' });
});

financeDocsRouter.delete('/ra-bills/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const bill = db.prepare(`SELECT status, bill_number FROM ra_bills WHERE id = ? AND is_deleted = 0`).get(id) as
    | { status: string; bill_number: string }
    | undefined;
  if (!bill) {
    res.status(404).json({ error: 'RA Bill not found' });
    return;
  }
  if (['Approved', 'Partially Received', 'Received', 'Paid', 'Partially Paid'].includes(bill.status)) {
    res.status(409).json({
      error: 'Approved or received RA Bills cannot be deleted directly. Use Controlled Reversal with a mandatory reason.',
    });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by Admin').trim().slice(0, 300);
  db.transaction(() => {
    db.prepare(
      `UPDATE ra_bills
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);
  })();
  logActivity(req.user, 'RA_BILL_SOFT_DELETED', 'RA Bills', id, `Archived unapproved RA Bill ${bill.bill_number} (#${id}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= HR DOCUMENT MANAGEMENT & BULK UPLOAD =================

function resolveHrLocationAndWorkOrder(
  user: NonNullable<AuthedRequest['user']>,
  input: {
    location_id?: unknown;
    manual_location?: unknown;
    contract_id?: unknown;
    manual_work_order?: unknown;
  }
):
  | {
      locationId: number;
      manualLocation: string;
      contractId: number | null;
      manualWorkOrder: string;
      resolvedLocationName: string;
      resolvedWorkOrderNumber: string;
    }
  | { error: string; status: number } {
  const rawLocId = input.location_id ? Number(input.location_id) : 0;
  const manualLoc = String(input.manual_location ?? '').trim().slice(0, 160);
  const rawContractId = input.contract_id ? Number(input.contract_id) : 0;
  const manualWo = String(input.manual_work_order ?? '').trim().slice(0, 160);

  let contractId: number | null = null;
  let manualWorkOrderToSave = manualWo;
  let resolvedWorkOrderNumber = manualWo;
  let contractLocationId = 0;

  if (Number.isInteger(rawContractId) && rawContractId > 0) {
    const contractRow = db
      .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ?`)
      .get(rawContractId) as { id: number; location_id: number; work_order_number: string } | undefined;
    if (!contractRow) {
      return { error: 'Selected contract / work order was not found', status: 400 };
    }
    if (!canAccessContract(user, contractRow.id)) {
      return { error: 'Not authorized for this work order', status: 403 };
    }
    contractId = contractRow.id;
    contractLocationId = contractRow.location_id;
    resolvedWorkOrderNumber = manualWo || contractRow.work_order_number;
  } else if (manualWo) {
    const existingContract = db
      .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE LOWER(TRIM(work_order_number)) = LOWER(?) LIMIT 1`)
      .get(manualWo) as { id: number; location_id: number; work_order_number: string } | undefined;
    if (existingContract && canAccessContract(user, existingContract.id)) {
      contractId = existingContract.id;
      contractLocationId = existingContract.location_id;
    } else if (user.role !== 'admin') {
      return { error: 'You must select one of your assigned Work Orders for HR documents', status: 403 };
    }
    manualWorkOrderToSave = manualWo;
    resolvedWorkOrderNumber = manualWo;
  } else {
    return { error: 'Work Order is required (select an assigned Work Order)', status: 400 };
  }

  let locationId = 0;
  let manualLocationToSave = manualLoc;
  let resolvedLocationName = manualLoc;

  if (contractLocationId > 0) {
    const locRow = db.prepare(`SELECT id, name FROM locations WHERE id = ?`).get(contractLocationId) as
      | { id: number; name: string }
      | undefined;
    locationId = contractLocationId;
    resolvedLocationName = manualLoc || locRow?.name || '';
  } else if (Number.isInteger(rawLocId) && rawLocId > 0) {
    const locRow = db.prepare(`SELECT id, name FROM locations WHERE id = ?`).get(rawLocId) as
      | { id: number; name: string }
      | undefined;
    if (!locRow) {
      return { error: 'Selected location was not found', status: 400 };
    }
    locationId = locRow.id;
    resolvedLocationName = manualLoc || locRow.name;
  } else if (manualLoc && user.role === 'admin') {
    const existingLoc = db
      .prepare(`SELECT id, name FROM locations WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1`)
      .get(manualLoc) as { id: number; name: string } | undefined;
    if (existingLoc) {
      locationId = existingLoc.id;
      resolvedLocationName = manualLoc;
    } else {
      const createdLoc = db
        .prepare(
          `INSERT INTO locations (name, address, work_type, is_active, created_by)
           VALUES (?, 'Entered via HR Documents', 'Multiple', 1, ?)`
        )
        .run(manualLoc, user.id);
      locationId = Number(createdLoc.lastInsertRowid);
      resolvedLocationName = manualLoc;
    }
  } else {
    return { error: 'Location is required (select an existing site or Work Order)', status: 400 };
  }

  return {
    locationId,
    manualLocation: manualLocationToSave,
    contractId,
    manualWorkOrder: manualWorkOrderToSave,
    resolvedLocationName,
    resolvedWorkOrderNumber,
  };
}

financeDocsRouter.get('/hr-documents', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 'h.contract_id');
  const params: unknown[] = [...scope.params];
  let where = `${scope.clause} AND h.is_deleted = 0`;

  if (req.query.location_id) {
    where += ' AND h.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    where += ' AND h.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  if (req.query.doc_year) {
    where += ' AND h.doc_year = ?';
    params.push(Number(req.query.doc_year));
  }
  if (req.query.doc_month) {
    where += ' AND h.doc_month = ?';
    params.push(Number(req.query.doc_month));
  }

  const documents = db
    .prepare(
      `SELECT h.*,
              COALESCE(NULLIF(TRIM(h.manual_location), ''), l.name, f.location_label, '') as location_name,
              COALESCE(NULLIF(TRIM(h.manual_work_order), ''), c.work_order_number, f.work_order_number, '') as work_order_number,
              f.original_name, f.size_bytes, f.mime_type,
              f.location_label as file_location_label, f.work_order_number as file_work_order_number,
              u.full_name as uploaded_by_name, vu.full_name as verified_by_name
       FROM hr_documents h
       LEFT JOIN locations l ON l.id = h.location_id
       LEFT JOIN contracts c ON c.id = h.contract_id
       LEFT JOIN files f ON f.id = h.file_id AND f.is_deleted = 0
       LEFT JOIN users u ON u.id = h.uploaded_by
       LEFT JOIN users vu ON vu.id = h.verified_by
       WHERE ${where}
       ORDER BY h.doc_year DESC, h.doc_month DESC, h.uploaded_at DESC`
    )
    .all(...params);

  const batchScope = workOrderScopeSql(req, 'b.contract_id');
  const bulkBatches = db
    .prepare(
      `SELECT b.*,
              COALESCE(NULLIF(TRIM(b.manual_location), ''), l.name, '') as location_name,
              COALESCE(NULLIF(TRIM(b.manual_work_order), ''), c.work_order_number, '') as work_order_number,
              u.full_name as uploaded_by_name
       FROM hr_bulk_batches b
       LEFT JOIN locations l ON l.id = b.location_id
       LEFT JOIN contracts c ON c.id = b.contract_id
       LEFT JOIN users u ON u.id = b.uploaded_by
       WHERE ${batchScope.clause}
       ORDER BY b.uploaded_at DESC LIMIT 30`
    )
    .all(...batchScope.params);

  res.json({ documents, bulkBatches });
});

financeDocsRouter.post(
  '/hr-documents',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    const {
      location_id,
      manual_location = '',
      contract_id = null,
      manual_work_order = '',
      doc_month,
      doc_year,
      document_type,
      status = 'Uploaded',
      remarks = '',
    } = req.body ?? {};

    if (!doc_month || !doc_year || !document_type) {
      res.status(400).json({ error: 'Month, year, and document type are required' });
      return;
    }

    const resolved = resolveHrLocationAndWorkOrder(req.user!, {
      location_id,
      manual_location,
      contract_id,
      manual_work_order,
    });
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    try {
      let fileId: string | null = null;
      if (req.file) {
        const saved = savePrivateFile({
          file: req.file,
          module: 'hr_document',
          uploadedBy: req.user!.id,
          locationId: resolved.locationId,
          contractId: resolved.contractId,
          locationLabel: resolved.resolvedLocationName,
          workOrderNumber: resolved.resolvedWorkOrderNumber,
        });
        fileId = saved.id;
      }

      const finalStatus = fileId ? (req.user!.role === 'admin' && status === 'Verified' ? 'Verified' : 'Uploaded') : 'Pending';

      const info = db
        .prepare(
          `INSERT INTO hr_documents (location_id, contract_id, manual_location, manual_work_order, doc_month, doc_year, document_type, file_id, status, remarks, uploaded_by, verified_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resolved.locationId,
          resolved.contractId,
          resolved.manualLocation,
          resolved.manualWorkOrder,
          Number(doc_month),
          Number(doc_year),
          String(document_type).trim(),
          fileId,
          finalStatus,
          String(remarks).trim(),
          req.user!.id,
          finalStatus === 'Verified' ? req.user!.id : null
        );

      logActivity(
        req.user,
        'HR_DOC_UPLOADED',
        'HR Documents',
        info.lastInsertRowid,
        `${document_type} (${doc_month}/${doc_year}) — ${resolved.resolvedLocationName} · WO: ${resolved.resolvedWorkOrderNumber} — ${finalStatus}`
      );
      res.status(201).json({
        id: Number(info.lastInsertRowid),
        location_id: resolved.locationId,
        location_name: resolved.resolvedLocationName,
        work_order_number: resolved.resolvedWorkOrderNumber,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload HR document' });
    }
  }
);

// Bulk Multi-File HR Upload (up to 25 files in one operation with duplicate filename warnings & per-file results)
financeDocsRouter.post(
  '/hr-documents/bulk',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.array('files', 25),
  (req: AuthedRequest, res) => {
    const {
      location_id,
      manual_location = '',
      contract_id = null,
      manual_work_order = '',
      doc_month,
      doc_year,
      document_type,
      remarks = '',
    } = req.body ?? {};
    const files = (req.files as Express.Multer.File[]) || [];

    if (!doc_month || !doc_year || !document_type || files.length === 0) {
      res.status(400).json({ error: 'Month, year, document type, and at least one file are required' });
      return;
    }

    const resolved = resolveHrLocationAndWorkOrder(req.user!, {
      location_id,
      manual_location,
      contract_id,
      manual_work_order,
    });
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const locId = resolved.locationId;

    const batchInsert = db
      .prepare(
        `INSERT INTO hr_bulk_batches (location_id, contract_id, manual_location, manual_work_order, doc_month, doc_year, document_type, total_files, succeeded_files, failed_files, duplicate_warnings, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`
      )
      .run(
        locId,
        resolved.contractId,
        resolved.manualLocation,
        resolved.manualWorkOrder,
        Number(doc_month),
        Number(doc_year),
        String(document_type).trim(),
        files.length,
        req.user!.id
      );
    const batchRowId = Number(batchInsert.lastInsertRowid);
    const batchLabel = `HRB-${batchRowId}`;

    const existingNames = new Set(
      (
        db
          .prepare(
            `SELECT lower(f.original_name) as fname
             FROM hr_documents h
             JOIN files f ON f.id = h.file_id
             WHERE h.location_id = ? AND h.doc_month = ? AND h.doc_year = ? AND h.document_type = ? AND h.is_deleted = 0 AND f.is_deleted = 0`
          )
          .all(locId, Number(doc_month), Number(doc_year), String(document_type).trim()) as Array<{ fname: string }>
      ).map((r) => r.fname)
    );

    const results: Array<{
      filename: string;
      ok: boolean;
      id?: number;
      file_id?: string;
      duplicateWarning?: boolean;
      error?: string;
    }> = [];
    let succeeded = 0;
    let failed = 0;
    let duplicateWarnings = 0;

    for (const file of files) {
      const lowerName = file.originalname.toLowerCase();
      const duplicateWarning = existingNames.has(lowerName);
      if (duplicateWarning) duplicateWarnings++;
      try {
        const saved = savePrivateFile({
          file,
          module: 'hr_document',
          uploadedBy: req.user!.id,
          locationId: locId,
          contractId: resolved.contractId,
          locationLabel: resolved.resolvedLocationName,
          workOrderNumber: resolved.resolvedWorkOrderNumber,
        });
        const info = db
          .prepare(
            `INSERT INTO hr_documents (location_id, contract_id, manual_location, manual_work_order, doc_month, doc_year, document_type, file_id, batch_id, status, remarks, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Uploaded', ?, ?)`
          )
          .run(
            locId,
            resolved.contractId,
            resolved.manualLocation,
            resolved.manualWorkOrder,
            Number(doc_month),
            Number(doc_year),
            String(document_type).trim(),
            saved.id,
            batchRowId,
            String(remarks).trim(),
            req.user!.id
          );
        existingNames.add(lowerName);
        succeeded++;
        results.push({
          filename: file.originalname,
          ok: true,
          id: Number(info.lastInsertRowid),
          file_id: saved.id,
          duplicateWarning,
        });
      } catch (err: unknown) {
        failed++;
        results.push({
          filename: file.originalname,
          ok: false,
          duplicateWarning,
          error: err instanceof Error ? err.message : 'Upload failed',
        });
      }
    }

    db.prepare(
      `UPDATE hr_bulk_batches
       SET succeeded_files = ?, failed_files = ?, duplicate_warnings = ?
       WHERE id = ?`
    ).run(succeeded, failed, duplicateWarnings, batchRowId);

    logActivity(
      req.user,
      'HR_BULK_UPLOADED',
      'HR Documents',
      batchLabel,
      `Bulk uploaded ${succeeded}/${files.length} ${document_type} files (${doc_month}/${doc_year}) — ${resolved.resolvedLocationName} · WO: ${resolved.resolvedWorkOrderNumber}`
    );
    res.status(201).json({
      batch_id: batchLabel,
      total: files.length,
      succeeded,
      failed,
      location_name: resolved.resolvedLocationName,
      work_order_number: resolved.resolvedWorkOrderNumber,
      results,
    });
  }
);

financeDocsRouter.patch('/hr-documents/:id/status', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { status } = req.body ?? {};
  if (!['Pending', 'Uploaded', 'Verified'].includes(status)) {
    res.status(400).json({ error: 'Invalid HR document status' });
    return;
  }
  db.prepare(`UPDATE hr_documents SET status = ?, verified_by = ? WHERE id = ?`).run(
    status,
    status === 'Verified' ? req.user!.id : null,
    id
  );
  logActivity(req.user, 'HR_DOC_STATUS', 'HR Documents', id, `Updated HR document #${id} status to ${status}`);
  res.json({ ok: true });
});

// ================= WORKER DOCUMENT UPLOAD =================

financeDocsRouter.get('/worker-documents', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.role === 'staff') {
    if (!user.worker_id) {
      res.json({ documents: [], compliance: [] });
      return;
    }
    const documents = db
      .prepare(
        `SELECT wd.*, w.name as worker_name, l.name as location_name, f.original_name, f.size_bytes, f.mime_type
         FROM worker_documents wd
         JOIN workers w ON w.id = wd.worker_id
         JOIN locations l ON l.id = w.location_id
         JOIN files f ON f.id = wd.file_id
         WHERE wd.worker_id = ? AND wd.is_deleted = 0 AND f.is_deleted = 0
         ORDER BY wd.upload_date DESC`
      )
      .all(user.worker_id);
    res.json({ documents, compliance: [] });
    return;
  }

  const scope = workOrderScopeSql(req, 'w.contract_id');
  const params: unknown[] = [...scope.params];
  const workerParams: unknown[] = [...scope.params];
  let extra = '';
  let workerExtra = '';
  if (req.query.worker_id) {
    extra += ' AND wd.worker_id = ?';
    params.push(Number(req.query.worker_id));
  }
  if (req.query.contract_id && Number(req.query.contract_id) > 0) {
    const cid = Number(req.query.contract_id);
    extra += ' AND w.contract_id = ?';
    params.push(cid);
    workerExtra += ' AND w.contract_id = ?';
    workerParams.push(cid);
  }

  const documents = db
    .prepare(
      `SELECT wd.*, w.name as worker_name, w.staff_code, w.mobile as worker_mobile, w.contract_id,
              COALESCE(c.work_order_number, '') as work_order_number, l.name as location_name,
              f.original_name, f.size_bytes, f.mime_type, u.full_name as uploaded_by_name
       FROM worker_documents wd
       JOIN workers w ON w.id = wd.worker_id
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       JOIN files f ON f.id = wd.file_id
       LEFT JOIN users u ON u.id = wd.uploaded_by
       WHERE ${scope.clause} AND wd.is_deleted = 0 AND f.is_deleted = 0${extra}
       ORDER BY wd.upload_date DESC, wd.id DESC`
    )
    .all(...params) as Array<{ worker_id: number; document_type: string; expiry_date: string }>;

  const workers = db
    .prepare(
      `SELECT w.id, w.name, w.staff_code, w.mobile, w.contract_id, COALESCE(c.work_order_number, '') as work_order_number, l.name as location_name
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE ${scope.clause} AND w.is_active = 1 AND w.is_deleted = 0${workerExtra}
       ORDER BY w.name ASC`
    )
    .all(...workerParams) as Array<{ id: number; name: string; staff_code: string; mobile: string; location_name: string }>;

  const today = new Date().toISOString().slice(0, 10);
  const in30Days = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);

  const compliance = workers.map((w) => {
    const wDocs = documents.filter((d) => d.worker_id === w.id);
    const presentTypes = new Set(wDocs.map((d) => d.document_type));
    const missing = MANDATORY_WORKER_DOCS.filter((t) => !presentTypes.has(t));
    const expired = wDocs.filter((d) => d.expiry_date && d.expiry_date < today).map((d) => d.document_type);
    const expiringSoon = wDocs
      .filter((d) => d.expiry_date && d.expiry_date >= today && d.expiry_date <= in30Days)
      .map((d) => d.document_type);
    return {
      worker_id: w.id,
      staff_code: w.staff_code || '',
      worker_name: w.name,
      location_name: w.location_name,
      uploaded_count: wDocs.length,
      missing,
      expired,
      expiring_soon: expiringSoon,
    };
  });

  res.json({ documents, compliance });
});

financeDocsRouter.post(
  '/worker-documents',
  requireAuth,
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const { worker_id, document_type, document_number = '', upload_date, expiry_date = '', remarks = '' } = req.body ?? {};
    const validTypes = [
      'Aadhaar',
      'PAN',
      'Bank Passbook',
      'Cancelled Cheque',
      'Photograph',
      'Police Verification',
      'Medical Certificate',
      'Gate Pass',
      'UAN Card',
      'ESIC Card',
      'PMJJBY Enrolment',
      'PMSBY Enrolment',
      'Other',
    ];

    if (!req.file) {
      res.status(400).json({ error: 'Please select a PDF or image file to upload' });
      return;
    }
    if (!validTypes.includes(String(document_type))) {
      res.status(400).json({ error: 'Invalid worker document type' });
      return;
    }

    let targetWorkerId = Number(worker_id);
    if (user.role === 'staff') {
      if (!user.worker_id) {
        res.status(403).json({ error: 'Your Staff account is not linked to a worker profile yet. Contact Admin.' });
        return;
      }
      targetWorkerId = user.worker_id;
    }

    const worker = db
      .prepare(`SELECT id, name, location_id, contract_id FROM workers WHERE id = ?`)
      .get(targetWorkerId) as { id: number; name: string; location_id: number; contract_id: number | null } | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (user.role === 'manager' && !canAccessWorkerRow(user, worker)) {
      res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders' });
      return;
    }

    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'worker_document',
        uploadedBy: user.id,
        locationId: worker.location_id,
        contractId: worker.contract_id,
        workerId: worker.id,
      });

      const info = db
        .prepare(
          `INSERT INTO worker_documents (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, remarks, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          worker.id,
          String(document_type),
          String(document_number).trim(),
          saved.id,
          String(upload_date || new Date().toISOString().slice(0, 10)),
          String(expiry_date || ''),
          user.role === 'admin' ? 'Verified' : 'Pending',
          String(remarks).trim(),
          user.id
        );

      // If a Gate Pass document is uploaded with an expiry/renewal date or pass number, auto-sync the Manpower worker's Gate Pass Renewal Date!
      if (String(document_type) === 'Gate Pass') {
        const cleanExp = String(expiry_date || '').trim();
        const cleanNum = String(document_number || '').trim();
        const todayIso = new Date().toISOString().slice(0, 10);
        const in30Iso = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
        const nextStatus = cleanExp
          ? cleanExp < todayIso
            ? 'Expired'
            : cleanExp <= in30Iso
            ? 'Expiring Soon'
            : 'Active'
          : 'Active';
        if (cleanExp || cleanNum) {
          db.prepare(
            `UPDATE workers
             SET gate_pass_number = CASE WHEN ? != '' THEN ? ELSE gate_pass_number END,
                 gate_pass_expiry = CASE WHEN ? != '' THEN ? ELSE gate_pass_expiry END,
                 gate_pass_status = CASE WHEN ? != '' THEN ? ELSE gate_pass_status END,
                 updated_by = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(cleanNum, cleanNum, cleanExp, cleanExp, cleanExp, nextStatus, user.id, worker.id);
        }
      }

      logActivity(
        user,
        'WORKER_DOC_UPLOADED',
        'Worker Documents',
        info.lastInsertRowid,
        `${document_type} uploaded for ${worker.name}${String(document_type) === 'Gate Pass' && expiry_date ? ` (Renewal Date auto-set: ${expiry_date})` : ''}`
      );
      res.status(201).json({ id: info.lastInsertRowid, file_id: saved.id });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload worker document' });
    }
  }
);

financeDocsRouter.patch('/worker-documents/:id/verify', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { verification_status } = req.body ?? {};
  if (!['Pending', 'Verified', 'Rejected'].includes(String(verification_status))) {
    res.status(400).json({ error: 'Verification status must be Pending, Verified, or Rejected' });
    return;
  }
  const doc = db
    .prepare(`SELECT wd.id, w.location_id, w.contract_id, w.name as worker_name, wd.document_type FROM worker_documents wd JOIN workers w ON w.id = wd.worker_id WHERE wd.id = ?`)
    .get(id) as { id: number; location_id: number; contract_id: number | null; worker_name: string; document_type: string } | undefined;
  if (!doc) {
    res.status(404).json({ error: 'Worker document not found' });
    return;
  }
  if (!canAccessContract(req.user!, doc.contract_id)) {
    res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders' });
    return;
  }

  db.prepare(`UPDATE worker_documents SET verification_status = ? WHERE id = ?`).run(String(verification_status), id);
  logActivity(req.user, 'WORKER_DOC_VERIFIED', 'Worker Documents', id, `${doc.document_type} for ${doc.worker_name} marked ${verification_status}`);
  res.json({ ok: true });
});

// ================= MEASUREMENT EXCEL UPLOAD (WITH VERSIONING) =================

financeDocsRouter.get('/measurements', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 'mf.contract_id');
  const params: unknown[] = [...scope.params];
  let extra = '';
  if (req.query.location_id) {
    extra += ' AND mf.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    extra += ' AND mf.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const files = db
    .prepare(
      `SELECT mf.*, l.name as location_name, c.client_name,
              f.original_name, f.size_bytes, u.full_name as uploaded_by_name
       FROM measurement_files mf
       JOIN locations l ON l.id = mf.location_id
       JOIN contracts c ON c.id = mf.contract_id
       JOIN files f ON f.id = mf.file_id
       LEFT JOIN users u ON u.id = mf.uploaded_by
       WHERE ${scope.clause} AND mf.is_deleted = 0 AND f.is_deleted = 0${extra}
       ORDER BY mf.uploaded_at DESC, mf.version_number DESC`
    )
    .all(...params);

  const totalsByContract = db
    .prepare(
      `SELECT mf.location_id, l.name as location_name, mf.contract_id, mf.work_order_number,
              COUNT(*) as total_files, MAX(mf.uploaded_at) as last_upload
       FROM measurement_files mf
       JOIN locations l ON l.id = mf.location_id
       WHERE ${scope.clause} AND mf.is_deleted = 0${extra}
       GROUP BY mf.location_id, mf.contract_id
       ORDER BY total_files DESC`
    )
    .all(...params);

  res.json({ files, totalsByContract });
});

financeDocsRouter.post(
  '/measurements',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    const { location_id, contract_id, measurement_date, work_type, sheet_title, notes = '' } = req.body ?? {};
    if (!req.file) {
      res.status(400).json({ error: 'Please select an Excel (.xls or .xlsx) measurement file' });
      return;
    }
    if (!contract_id || !measurement_date || !work_type || !sheet_title) {
      res.status(400).json({ error: 'Work Order, measurement date, work type, and sheet title are required' });
      return;
    }
    const targetContractId = Number(contract_id);
    if (!canAccessContract(req.user!, targetContractId)) {
      res.status(403).json({ error: 'Access denied for this work order' });
      return;
    }

    const contract = db
      .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ?`)
      .get(targetContractId) as { id: number; location_id: number; work_order_number: string } | undefined;
    if (!contract) {
      res.status(404).json({ error: 'Contract not found' });
      return;
    }
    const resolvedLocId = contract.location_id || Number(location_id);

    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'measurement',
        uploadedBy: req.user!.id,
        locationId: resolvedLocId,
        contractId: contract.id,
      });

      const prev = db
        .prepare(
          `SELECT COALESCE(MAX(version_number), 0) as max_v
           FROM measurement_files
           WHERE location_id = ? AND contract_id = ? AND work_type = ? AND lower(sheet_title) = lower(?)`
        )
        .get(resolvedLocId, contract.id, String(work_type), String(sheet_title).trim()) as {
        max_v: number;
      };

      const nextVersion = prev.max_v + 1;

      const info = db
        .prepare(
          `INSERT INTO measurement_files (location_id, contract_id, work_order_number, measurement_date, work_type, sheet_title, version_number, file_id, notes, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resolvedLocId,
          contract.id,
          contract.work_order_number,
          String(measurement_date),
          String(work_type).trim(),
          String(sheet_title).trim(),
          nextVersion,
          saved.id,
          String(notes).trim(),
          req.user!.id
        );

      logActivity(
        req.user,
        'MEASUREMENT_UPLOADED',
        'Measurements',
        info.lastInsertRowid,
        `${sheet_title} v${nextVersion} (${contract.work_order_number})`
      );
      res.status(201).json({ id: info.lastInsertRowid, version_number: nextVersion });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload measurement sheet' });
    }
  }
);

// ================= DASHBOARD, REPORTS & NOTIFICATIONS =================

financeDocsRouter.get('/dashboard/summary', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const today = new Date().toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const isLite = req.query.lite === '1' || req.query.lite === 'true';

  if (user.role === 'staff') {
    res.json({ role: 'staff' });
    return;
  }

  const isAdmin = user.role === 'admin';
  const assignedWoIds = isAdmin ? null : getUserWorkOrderIds(user.id);
  const rawFilterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const filterContractId =
    rawFilterContractId && Number.isInteger(rawFilterContractId) && rawFilterContractId > 0 ? rawFilterContractId : null;

  let effectiveWoIds: number[] | null = assignedWoIds;
  if (filterContractId) {
    if (isAdmin) {
      effectiveWoIds = [filterContractId];
    } else if (assignedWoIds && assignedWoIds.includes(filterContractId)) {
      effectiveWoIds = [filterContractId];
    } else {
      effectiveWoIds = [];
    }
  }

  const woIn = (col: string) => {
    if (effectiveWoIds === null) return { clause: '1=1', params: [] as unknown[] };
    if (effectiveWoIds.length === 0) return { clause: '1=0', params: [] as unknown[] };
    if (effectiveWoIds.length === 1) return { clause: `${col} = ?`, params: [effectiveWoIds[0]] as unknown[] };
    return { clause: `${col} IN (${effectiveWoIds.map(() => '?').join(',')})`, params: [...effectiveWoIds] };
  };

  const conS = woIn('id');
  const conJoinS = woIn('c.id');
  const totalLocations =
    effectiveWoIds === null
      ? (db.prepare(`SELECT COUNT(*) as c FROM locations WHERE is_deleted = 0`).get() as { c: number }).c
      : (
          db
            .prepare(
              `SELECT COUNT(DISTINCT c.location_id) as c
               FROM contracts c
               JOIN locations l ON l.id = c.location_id
               WHERE c.is_deleted = 0 AND l.is_deleted = 0 AND ${conJoinS.clause}`
            )
            .get(...conJoinS.params) as { c: number }
        ).c;

  const totalContracts = (db.prepare(`SELECT COUNT(*) as c FROM contracts WHERE is_deleted = 0 AND ${conS.clause}`).get(...conS.params) as { c: number }).c;
  const activeContracts = (db.prepare(`SELECT COUNT(*) as c FROM contracts WHERE is_deleted = 0 AND ${conS.clause} AND status = 'Active'`).get(...conS.params) as { c: number }).c;

  const wS = woIn('contract_id');
  const totalWorkers = (db.prepare(`SELECT COUNT(*) as c FROM workers WHERE is_deleted = 0 AND ${wS.clause} AND is_active = 1`).get(...wS.params) as { c: number }).c;

  const totalManagers = isAdmin
    ? (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'manager' AND is_active = 1`).get() as { c: number }).c
    : 0;
  const totalStaff = isAdmin
    ? (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'staff' AND is_active = 1`).get() as { c: number }).c
    : 0;

  const attS = woIn('COALESCE(a.contract_id, w.contract_id)');
  const todayAttendance = db
    .prepare(
      `SELECT
        SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_day,
        SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       WHERE ${attS.clause} AND a.attendance_date = ?`
    )
    .get(...attS.params, today) as { present: number | null; half_day: number | null; absent: number | null };

  const lpS = woIn('COALESCE(lp.contract_id, w.contract_id)');
  const totalLabourPaid = (
    db
      .prepare(
        `SELECT COALESCE(SUM(lp.amount), 0) as s
         FROM labour_payments lp
         JOIN workers w ON w.id = lp.worker_id
         WHERE ${lpS.clause} AND lp.payment_type IN ('Wage', 'Advance')`
      )
      .get(...lpS.params) as { s: number }
  ).s;

  const expS = woIn('contract_id');
  const totalApprovedExpenses = (
    db
      .prepare(`SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Approved'`)
      .get(...expS.params) as { s: number }
  ).s;

  const pendingExpenseCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM expenses WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Pending'`)
      .get(...expS.params) as { c: number }
  ).c;

  const rationRentTotal = (
    db
      .prepare(`SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE is_deleted = 0 AND ${expS.clause} AND category IN ('Ration', 'Room Rent') AND status != 'Rejected'`)
      .get(...expS.params) as { s: number }
  ).s;

  // Company-wide Income & RA Bills are strictly Admin-only (scoped by contract_id when filtered)
  let totalIncomeReceived = 0;
  let totalRaBilled = 0;
  let totalRaOutstanding = 0;
  let pendingBankReviewCount = 0;
  const raS = woIn('contract_id');
  const raAliasS = woIn('rb.contract_id');
  const btS = woIn('contract_id');

  if (isAdmin) {
    const raAgg = db
      .prepare(
        `SELECT
          COALESCE(SUM(bill_amount), 0) as billed,
          COALESCE(SUM(received_amount), 0) as received,
          COALESCE(SUM(CASE WHEN (CASE WHEN approved_amount > 0 THEN approved_amount ELSE bill_amount END) - received_amount > 0
                            THEN (CASE WHEN approved_amount > 0 THEN approved_amount ELSE bill_amount END) - received_amount ELSE 0 END), 0) as outstanding
         FROM ra_bills
         WHERE is_deleted = 0 AND status != 'Reversed' AND ${raS.clause}`
      )
      .get(...raS.params) as { billed: number; received: number; outstanding: number };

    totalRaBilled = raAgg.billed;
    totalIncomeReceived = raAgg.received;
    totalRaOutstanding = raAgg.outstanding;

    pendingBankReviewCount = (
      db
        .prepare(`SELECT COUNT(*) as c FROM bank_transactions WHERE status IN ('Pending Approval', 'Review Required') AND ${btS.clause}`)
        .get(...btS.params) as { c: number }
    ).c;
  }

  // Monthly cashflow trend (last 6 months)
  const monthlyExpenses = db
    .prepare(
      `SELECT substr(expense_date, 1, 7) as month, COALESCE(SUM(amount), 0) as expenses
       FROM expenses
       WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Approved'
       GROUP BY substr(expense_date, 1, 7)
       ORDER BY month ASC`
    )
    .all(...expS.params) as Array<{ month: string; expenses: number }>;

  const monthlyIncome = isAdmin
    ? (db
        .prepare(
          `SELECT substr(submission_date, 1, 7) as month, COALESCE(SUM(received_amount), 0) as income
           FROM ra_bills
           WHERE is_deleted = 0 AND status != 'Reversed' AND ${raS.clause}
           GROUP BY substr(submission_date, 1, 7)
           ORDER BY month ASC`
        )
        .all(...raS.params) as Array<{ month: string; income: number }>)
    : [];

  const monthMap = new Map<string, { month: string; income: number; expenses: number }>();
  for (const e of monthlyExpenses) {
    monthMap.set(e.month, { month: e.month, income: 0, expenses: e.expenses });
  }
  for (const i of monthlyIncome) {
    const cur = monthMap.get(i.month) || { month: i.month, income: 0, expenses: 0 };
    cur.income = i.income;
    monthMap.set(i.month, cur);
  }
  const monthlySeries = Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month)).slice(-6);

  // Location-wise breakdown (strictly limited to assigned/selected Work Orders; deferred when ?lite=1)
  const locConS = woIn('c.id');
  const locWS = woIn('w.contract_id');
  const locExpS = woIn('e.contract_id');
  const locLpS = woIn('COALESCE(lp.contract_id, w2.contract_id)');
  const locPrS = woIn('pr.contract_id');
  const locWhereClause =
    effectiveWoIds === null
      ? '1=1'
      : `EXISTS (SELECT 1 FROM contracts c0 WHERE c0.location_id = l.id AND c0.is_deleted = 0 AND ${woIn('c0.id').clause})`;
  const locWhereParams = effectiveWoIds === null ? [] : woIn('c0.id').params;

  const locationReport = isLite
    ? []
    : db
        .prepare(
          `SELECT l.id, l.name, l.work_type,
                  (SELECT COUNT(*) FROM contracts c WHERE c.location_id = l.id AND c.is_deleted = 0 AND ${locConS.clause}) as contracts,
                  (SELECT COUNT(*) FROM workers w WHERE w.location_id = l.id AND w.is_active = 1 AND w.is_deleted = 0 AND ${locWS.clause}) as workers,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.location_id = l.id AND e.is_deleted = 0 AND e.status = 'Approved' AND ${locExpS.clause}) as approved_expenses,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.location_id = l.id AND e.is_deleted = 0 AND e.category IN ('Ration', 'Room Rent') AND e.status != 'Rejected' AND ${locExpS.clause}) as ration_rent,
                  (SELECT COALESCE(SUM(lp.amount), 0) FROM labour_payments lp JOIN workers w2 ON w2.id = lp.worker_id WHERE lp.location_id = l.id AND lp.payment_type IN ('Wage', 'Advance') AND ${locLpS.clause}) as labour_paid,
                  ${
                    isAdmin
                      ? `(SELECT COALESCE(SUM(rb.received_amount), 0) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed' AND ${raAliasS.clause}) as ra_received`
                      : `0 as ra_received`
                  }
           FROM locations l
           WHERE l.is_deleted = 0 AND ${locWhereClause}
           ORDER BY l.name ASC`
        )
        .all(
          ...locConS.params,
          ...locWS.params,
          ...locExpS.params,
          ...locExpS.params,
          ...locLpS.params,
          ...(isAdmin ? raAliasS.params : []),
          ...locWhereParams
        );

  // Work Order-wise breakdown (primary operational view across every contract; deferred when ?lite=1)
  const workOrderReport = isLite
    ? []
    : db
        .prepare(
          `SELECT c.id, c.work_order_number, c.client_name, c.status, c.start_date, c.end_date, c.contract_value,
                  c.location_id, l.name as location_name, l.work_type,
                  (SELECT COUNT(*) FROM workers w WHERE w.contract_id = c.id AND w.is_active = 1 AND w.is_deleted = 0) as workers,
                  (SELECT COUNT(*) FROM attendance a JOIN workers w2 ON w2.id = a.worker_id WHERE COALESCE(a.contract_id, w2.contract_id) = c.id AND a.attendance_date = ? AND a.status = 'Present') as today_present,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.contract_id = c.id AND e.is_deleted = 0 AND e.status = 'Approved') as approved_expenses,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.contract_id = c.id AND e.is_deleted = 0 AND e.category IN ('Ration', 'Room Rent') AND e.status != 'Rejected') as ration_rent,
                  (SELECT COALESCE(SUM(lp.amount), 0) FROM labour_payments lp JOIN workers w3 ON w3.id = lp.worker_id WHERE COALESCE(lp.contract_id, w3.contract_id) = c.id AND lp.payment_type IN ('Wage', 'Advance')) as labour_paid,
                  (SELECT COALESCE(SUM(pr.total_net_payable), 0) FROM payroll_runs pr WHERE pr.contract_id = c.id AND pr.status IN ('Approved', 'Paid')) as payroll_paid,
                  ${
                    isAdmin
                      ? `(SELECT COALESCE(SUM(rb.bill_amount), 0) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed') as ra_billed,
                         (SELECT COALESCE(SUM(rb.received_amount), 0) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed') as ra_received`
                      : `0 as ra_billed, 0 as ra_received`
                  }
           FROM contracts c
           JOIN locations l ON l.id = c.location_id
           WHERE c.is_deleted = 0 AND ${conJoinS.clause}
           ORDER BY CASE WHEN c.status = 'Active' THEN 0 ELSE 1 END, c.id DESC`
        )
        .all(today, ...conJoinS.params);

  // Expense breakdown by category (deferred when ?lite=1)
  const categoryBreakdown = isLite
    ? []
    : db
        .prepare(
          `SELECT category, COALESCE(SUM(amount), 0) as total
           FROM expenses
           WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Approved'
           GROUP BY category
           ORDER BY total DESC`
        )
        .all(...expS.params);

  // Financial Year (Indian FY: April to March) YTD + Selected Month consolidated reporting
  const selectedMonth =
    typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : currentMonth;
  const nowDate = new Date();
  const defaultFyStartYear = nowDate.getMonth() + 1 >= 4 ? nowDate.getFullYear() : nowDate.getFullYear() - 1;
  const fyStartYear = req.query.fy && /^\d{4}$/.test(String(req.query.fy)) ? Number(req.query.fy) : defaultFyStartYear;
  const fyStartDate = `${fyStartYear}-04-01`;
  const fyEndDate = `${fyStartYear + 1}-03-31`;
  const fyStartMonth = `${fyStartYear}-04`;
  const fyEndMonth = `${fyStartYear + 1}-03`;

  const prS = woIn('contract_id');
  const ytdPayroll = db
    .prepare(
      `SELECT COALESCE(SUM(total_gross), 0) as gross,
              COALESCE(SUM(total_net_payable), 0) as net_payable,
              COALESCE(SUM(total_pf_employee + total_pf_employer), 0) as pf_total,
              COALESCE(SUM(total_esi_employee + total_esi_employer), 0) as esi_total
       FROM payroll_runs
       WHERE ${prS.clause} AND status IN ('Approved', 'Paid') AND payroll_month >= ? AND payroll_month <= ?`
    )
    .get(...prS.params, fyStartMonth, fyEndMonth) as {
    gross: number;
    net_payable: number;
    pf_total: number;
    esi_total: number;
  };

  const monthPayroll = db
    .prepare(
      `SELECT COALESCE(SUM(total_gross), 0) as gross,
              COALESCE(SUM(total_net_payable), 0) as net_payable,
              COALESCE(SUM(total_pf_employee + total_pf_employer + total_esi_employee + total_esi_employer), 0) as statutory_total
       FROM payroll_runs
       WHERE ${prS.clause} AND status IN ('Approved', 'Paid') AND payroll_month = ?`
    )
    .get(...prS.params, selectedMonth) as { gross: number; net_payable: number; statutory_total: number };

  const ytdExpenses = (
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as s FROM expenses
         WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Approved' AND expense_date >= ? AND expense_date <= ?`
      )
      .get(...expS.params, fyStartDate, fyEndDate) as { s: number }
  ).s;

  const monthExpenses = (
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as s FROM expenses
         WHERE is_deleted = 0 AND ${expS.clause} AND status = 'Approved' AND substr(expense_date, 1, 7) = ?`
      )
      .get(...expS.params, selectedMonth) as { s: number }
  ).s;

  const ytdRa = isAdmin
    ? (db
        .prepare(
          `SELECT COALESCE(SUM(bill_amount), 0) as billed, COALESCE(SUM(received_amount), 0) as received
           FROM ra_bills WHERE is_deleted = 0 AND status != 'Reversed' AND ${raS.clause} AND submission_date >= ? AND submission_date <= ?`
        )
        .get(...raS.params, fyStartDate, fyEndDate) as { billed: number; received: number })
    : { billed: 0, received: 0 };

  const siteMonthlyYtdReport = isLite
    ? []
    : db
        .prepare(
          `SELECT l.id, l.name, l.work_type,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.location_id = l.id AND e.is_deleted = 0 AND e.status = 'Approved' AND substr(e.expense_date, 1, 7) = ? AND ${locExpS.clause}) as month_expenses,
                  (SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.location_id = l.id AND e.is_deleted = 0 AND e.status = 'Approved' AND e.expense_date >= ? AND e.expense_date <= ? AND ${locExpS.clause}) as ytd_expenses,
                  (SELECT COALESCE(SUM(pr.total_net_payable), 0) FROM payroll_runs pr WHERE pr.location_id = l.id AND pr.status IN ('Approved', 'Paid') AND pr.payroll_month = ? AND ${locPrS.clause}) as month_payroll,
                  (SELECT COALESCE(SUM(pr.total_net_payable), 0) FROM payroll_runs pr WHERE pr.location_id = l.id AND pr.status IN ('Approved', 'Paid') AND pr.payroll_month >= ? AND pr.payroll_month <= ? AND ${locPrS.clause}) as ytd_payroll,
                  (SELECT COALESCE(SUM(pr.total_pf_employee + pr.total_pf_employer + pr.total_esi_employee + pr.total_esi_employer), 0) FROM payroll_runs pr WHERE pr.location_id = l.id AND pr.status IN ('Approved', 'Paid') AND pr.payroll_month >= ? AND pr.payroll_month <= ? AND ${locPrS.clause}) as ytd_statutory,
                  ${
                    isAdmin
                      ? `(SELECT COALESCE(SUM(rb.bill_amount), 0) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed' AND rb.submission_date >= ? AND rb.submission_date <= ? AND ${raAliasS.clause}) as ytd_ra_billed,
                         (SELECT COALESCE(SUM(rb.received_amount), 0) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed' AND rb.submission_date >= ? AND rb.submission_date <= ? AND ${raAliasS.clause}) as ytd_ra_received`
                      : `0 as ytd_ra_billed, 0 as ytd_ra_received`
                  }
           FROM locations l
           WHERE l.is_deleted = 0 AND ${locWhereClause}
           ORDER BY l.name ASC`
        )
        .all(
          selectedMonth,
          ...locExpS.params,
          fyStartDate,
          fyEndDate,
          ...locExpS.params,
          selectedMonth,
          ...locPrS.params,
          fyStartMonth,
          fyEndMonth,
          ...locPrS.params,
          fyStartMonth,
          fyEndMonth,
          ...locPrS.params,
          ...(isAdmin ? [fyStartDate, fyEndDate, ...raAliasS.params, fyStartDate, fyEndDate, ...raAliasS.params] : []),
          ...locWhereParams
        );

  const attScopeS = woIn('COALESCE(a.contract_id, w.contract_id)');
  const pendingAttendanceApprovalBatches = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM (
           SELECT a.location_id, COALESCE(a.contract_id, w.contract_id, 0) as cid, substr(a.attendance_date, 1, 7) as m
           FROM attendance a
           JOIN workers w ON w.id = a.worker_id
           WHERE ${attScopeS.clause} AND a.approval_status = 'Submitted'
           GROUP BY a.location_id, COALESCE(a.contract_id, w.contract_id, 0), substr(a.attendance_date, 1, 7)
         )`
      )
      .get(...attScopeS.params) as { c: number }
  ).c;

  const rejectedAttendanceBatches = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM (
           SELECT a.location_id, COALESCE(a.contract_id, w.contract_id, 0) as cid, substr(a.attendance_date, 1, 7) as m
           FROM attendance a
           JOIN workers w ON w.id = a.worker_id
           WHERE ${attScopeS.clause} AND a.approval_status = 'Rejected'
           GROUP BY a.location_id, COALESCE(a.contract_id, w.contract_id, 0), substr(a.attendance_date, 1, 7)
         )`
      )
      .get(...attScopeS.params) as { c: number }
  ).c;

  res.json({
    role: user.role,
    lite: isLite,
    contractId: filterContractId,
    currentMonth,
    selectedMonth,
    financialYear: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`,
    fyStartYear,
    kpis: {
      totalLocations,
      totalContracts,
      activeContracts,
      totalManagers,
      totalStaff,
      totalWorkers,
      todayPresent: todayAttendance.present || 0,
      todayHalfDay: todayAttendance.half_day || 0,
      todayAbsent: todayAttendance.absent || 0,
      totalLabourPaid: Math.round(totalLabourPaid * 100) / 100,
      totalApprovedExpenses: Math.round(totalApprovedExpenses * 100) / 100,
      pendingExpenseCount,
      rationRentTotal: Math.round(rationRentTotal * 100) / 100,
      totalIncomeReceived: Math.round(totalIncomeReceived * 100) / 100,
      totalRaBilled: Math.round(totalRaBilled * 100) / 100,
      totalRaOutstanding: Math.round(totalRaOutstanding * 100) / 100,
      pendingBankReviewCount,
      pendingAttendanceApprovalBatches,
      rejectedAttendanceBatches,
    },
    periodSummary: {
      month_expenses: Math.round(monthExpenses * 100) / 100,
      month_payroll_gross: Math.round(monthPayroll.gross * 100) / 100,
      month_payroll_net: Math.round(monthPayroll.net_payable * 100) / 100,
      month_statutory: Math.round(monthPayroll.statutory_total * 100) / 100,
      ytd_expenses: Math.round(ytdExpenses * 100) / 100,
      ytd_payroll_gross: Math.round(ytdPayroll.gross * 100) / 100,
      ytd_payroll_net: Math.round(ytdPayroll.net_payable * 100) / 100,
      ytd_pf_total: Math.round(ytdPayroll.pf_total * 100) / 100,
      ytd_esi_total: Math.round(ytdPayroll.esi_total * 100) / 100,
      ytd_ra_billed: Math.round(ytdRa.billed * 100) / 100,
      ytd_ra_received: Math.round(ytdRa.received * 100) / 100,
    },
    monthlySeries,
    workOrderReport,
    locationReport,
    siteMonthlyYtdReport,
    categoryBreakdown,
  });
});

// ================= REAL-TIME NOTIFICATIONS ENGINE =================

export interface DashboardAlertItem {
  id: string;
  category: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  module: string;
}

export function buildUserNotifications(req: AuthedRequest): { alerts: DashboardAlertItem[]; count: number } {
  const user = req.user!;
  const today = new Date().toISOString().slice(0, 10);
  const in30Days = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
  const now = new Date();
  const curMonth = now.getMonth() + 1;
  const curYear = now.getFullYear();

  const alerts: DashboardAlertItem[] = [];

  if (user.role === 'staff') {
    if (user.worker_id) {
      const docs = db
        .prepare(`SELECT document_type, expiry_date FROM worker_documents WHERE worker_id = ? AND is_deleted = 0`)
        .all(user.worker_id) as Array<{ document_type: string; expiry_date: string }>;
      const types = new Set(docs.map((d) => d.document_type));
      for (const reqDoc of MANDATORY_WORKER_DOCS) {
        if (!types.has(reqDoc)) {
          alerts.push({
            id: `staff-missing-${reqDoc}`,
            category: 'Worker Documents',
            severity: 'warning',
            title: `Missing ${reqDoc}`,
            detail: `Please upload your ${reqDoc} in Personal Documents.`,
            module: 'staff-portal',
          });
        }
      }
      for (const d of docs) {
        if (d.expiry_date && d.expiry_date < today) {
          alerts.push({
            id: `staff-exp-${d.document_type}`,
            category: 'Worker Documents',
            severity: 'critical',
            title: `${d.document_type} Expired`,
            detail: `Expired on ${d.expiry_date}. Upload a renewed document.`,
            module: 'staff-portal',
          });
        } else if (d.expiry_date && d.expiry_date <= in30Days) {
          alerts.push({
            id: `staff-soon-${d.document_type}`,
            category: 'Worker Documents',
            severity: 'warning',
            title: `${d.document_type} Expiring Soon`,
            detail: `Expires on ${d.expiry_date}.`,
            module: 'staff-portal',
          });
        }
      }
      const wProfile = db
        .prepare(`SELECT gate_pass_number, gate_pass_expiry FROM workers WHERE id = ?`)
        .get(user.worker_id) as { gate_pass_number: string; gate_pass_expiry: string } | undefined;
      if (wProfile?.gate_pass_expiry && wProfile.gate_pass_expiry <= in30Days) {
        const exp = wProfile.gate_pass_expiry < today;
        alerts.push({
          id: 'staff-gate-pass',
          category: 'Gate Pass',
          severity: exp ? 'critical' : 'warning',
          title: `Gate Pass ${wProfile.gate_pass_number || ''} ${exp ? 'Expired' : 'Expiring Soon'}`,
          detail: `${exp ? 'Expired on' : 'Expires on'} ${wProfile.gate_pass_expiry}.`,
          module: 'staff-portal',
        });
      }
    }
    return { alerts, count: alerts.length };
  }

  const isAdmin = user.role === 'admin';
  const cNotifScope = workOrderScopeSql(req, 'c.id');

  // 1. Missing HR documents & 2. Pending today's attendance (Admin: grouped single-pass queries instead of N+1 per location)
  if (isAdmin) {
    const activeLocs = db
      .prepare(`SELECT id, name FROM locations WHERE is_deleted = 0 AND is_active = 1`)
      .all() as Array<{ id: number; name: string }>;

    if (activeLocs.length > 0) {
      const hrRows = db
        .prepare(
          `SELECT location_id, COUNT(*) as c
           FROM hr_documents
           WHERE doc_month = ? AND doc_year = ? AND status != 'Pending' AND is_deleted = 0
           GROUP BY location_id`
        )
        .all(curMonth, curYear) as Array<{ location_id: number; c: number }>;
      const hrMap = new Map(hrRows.map((r) => [r.location_id, r.c]));

      const workerRows = db
        .prepare(
          `SELECT location_id, COUNT(*) as c
           FROM workers
           WHERE is_active = 1 AND is_deleted = 0
           GROUP BY location_id`
        )
        .all() as Array<{ location_id: number; c: number }>;
      const workerMap = new Map(workerRows.map((r) => [r.location_id, r.c]));

      const attRows = db
        .prepare(
          `SELECT location_id, COUNT(*) as c
           FROM attendance
           WHERE attendance_date = ?
           GROUP BY location_id`
        )
        .all(today) as Array<{ location_id: number; c: number }>;
      const attMap = new Map(attRows.map((r) => [r.location_id, r.c]));

      for (const loc of activeLocs) {
        if ((hrMap.get(loc.id) || 0) === 0) {
          alerts.push({
            id: `hr-missing-${loc.id}`,
            category: 'Missing HR Documents',
            severity: 'warning',
            title: `HR Docs Missing — ${loc.name}`,
            detail: `No monthly HR compliance documents uploaded for ${curMonth}/${curYear}.`,
            module: 'hr-documents',
          });
        }

        const workerCnt = workerMap.get(loc.id) || 0;
        if (workerCnt > 0) {
          const markedCnt = attMap.get(loc.id) || 0;
          if (markedCnt < workerCnt) {
            alerts.push({
              id: `att-pending-${loc.id}`,
              category: 'Pending Attendance',
              severity: 'info',
              title: `Attendance Incomplete — ${loc.name}`,
              detail: `${markedCnt} of ${workerCnt} active workers marked for ${today}.`,
              module: 'attendance',
            });
          }
        }
      }
    }
  } else {
    const assignedWos = db
      .prepare(
        `SELECT c.id, c.work_order_number, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0 AND ${cNotifScope.clause}`
      )
      .all(...cNotifScope.params) as Array<{ id: number; work_order_number: string; location_name: string }>;

    for (const wo of assignedWos) {
      const hrCount = (
        db
          .prepare(`SELECT COUNT(*) as c FROM hr_documents WHERE contract_id = ? AND doc_month = ? AND doc_year = ? AND status != 'Pending' AND is_deleted = 0`)
          .get(wo.id, curMonth, curYear) as { c: number }
      ).c;
      if (hrCount === 0) {
        alerts.push({
          id: `hr-missing-wo-${wo.id}`,
          category: 'Missing HR Documents',
          severity: 'warning',
          title: `HR Docs Missing — WO ${wo.work_order_number}`,
          detail: `No monthly HR compliance documents uploaded for ${curMonth}/${curYear} (${wo.location_name}).`,
          module: 'hr-documents',
        });
      }

      const workerCnt = (
        db.prepare(`SELECT COUNT(*) as c FROM workers WHERE contract_id = ? AND is_active = 1 AND is_deleted = 0`).get(wo.id) as { c: number }
      ).c;
      if (workerCnt > 0) {
        const markedCnt = (
          db
            .prepare(
              `SELECT COUNT(*) as c
               FROM attendance a
               JOIN workers w ON w.id = a.worker_id
               WHERE COALESCE(a.contract_id, w.contract_id) = ? AND a.attendance_date = ?`
            )
            .get(wo.id, today) as { c: number }
        ).c;
        if (markedCnt < workerCnt) {
          alerts.push({
            id: `att-pending-wo-${wo.id}`,
            category: 'Pending Attendance',
            severity: 'info',
            title: `Attendance Incomplete — WO ${wo.work_order_number}`,
            detail: `${markedCnt} of ${workerCnt} active workers marked for ${today}.`,
            module: 'attendance',
          });
        }
      }
    }
  }

  // 3. Expiring / expired worker documents & Gate Passes
  const wScope = workOrderScopeSql(req, 'w.contract_id');
  const expiringDocs = db
    .prepare(
      `SELECT wd.id, wd.document_type, wd.expiry_date, w.name as worker_name, COALESCE(l.name, 'Unassigned Site') as location_name
       FROM worker_documents wd
       JOIN workers w ON w.id = wd.worker_id
       LEFT JOIN locations l ON l.id = w.location_id
       WHERE ${wScope.clause} AND wd.is_deleted = 0 AND wd.expiry_date != '' AND wd.expiry_date <= ?
       ORDER BY wd.expiry_date ASC LIMIT 20`
    )
    .all(...wScope.params, in30Days) as Array<{
    id: number;
    document_type: string;
    expiry_date: string;
    worker_name: string;
    location_name: string;
  }>;

  for (const d of expiringDocs) {
    const isExpired = d.expiry_date < today;
    alerts.push({
      id: `wdoc-${d.id}`,
      category: 'Worker Documents',
      severity: isExpired ? 'critical' : 'warning',
      title: `${d.worker_name}: ${d.document_type} ${isExpired ? 'Expired' : 'Expiring'}`,
      detail: `${d.location_name} — ${isExpired ? 'Expired on' : 'Expires on'} ${d.expiry_date}.`,
      module: 'worker-documents',
    });
  }

  const expiringGatePasses = db
    .prepare(
      `SELECT w.id, w.name, w.staff_code, w.gate_pass_number, w.gate_pass_expiry, COALESCE(l.name, 'Unassigned Site') as location_name
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       WHERE ${wScope.clause} AND w.is_deleted = 0 AND w.is_active = 1 AND w.gate_pass_expiry != '' AND w.gate_pass_expiry <= ?
       ORDER BY w.gate_pass_expiry ASC LIMIT 50`
    )
    .all(...wScope.params, in30Days) as Array<{
    id: number;
    name: string;
    staff_code: string;
    gate_pass_number: string;
    gate_pass_expiry: string;
    location_name: string;
  }>;

  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (const gp of expiringGatePasses) {
    const expMs = Date.parse(`${gp.gate_pass_expiry}T00:00:00Z`);
    const daysDiff = Number.isFinite(expMs) && Number.isFinite(todayMs) ? Math.round((expMs - todayMs) / 86400000) : 0;
    const isExpired = gp.gate_pass_expiry < today;
    const isUrgent = isExpired || daysDiff <= 7;
    const timingLabel = isExpired
      ? `Expired ${Math.abs(daysDiff)} day(s) ago (${gp.gate_pass_expiry})`
      : daysDiff === 0
      ? `Expires Today (${gp.gate_pass_expiry})`
      : `Renewal due in ${daysDiff} day(s) (${gp.gate_pass_expiry})`;
    alerts.push({
      id: `gatepass-${gp.id}`,
      category: 'Gate Pass Renewal',
      severity: isUrgent ? 'critical' : 'warning',
      title: `${gp.name}${gp.staff_code ? ` (${gp.staff_code})` : ''}: Gate Pass ${isExpired ? 'Expired' : 'Renewal Due'}`,
      detail: `${gp.location_name} (${gp.gate_pass_number || 'No #'}) — ${timingLabel}.`,
      module: 'worker-documents',
    });
  }

  // 3b. Pending Staff Self-Registrations
  const regScope = workOrderScopeSql(req, 'sr.requested_contract_id');
  const pendingRegs = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM staff_registrations sr
         WHERE ${isAdmin ? `sr.status IN ('Pending Manager Review', 'Pending Admin Approval')` : `${regScope.clause} AND sr.status = 'Pending Manager Review'`}`
      )
      .get(...(isAdmin ? [] : regScope.params)) as { c: number }
  ).c;
  if (pendingRegs > 0) {
    alerts.push({
      id: 'staff-reg-pending',
      category: 'Staff Approvals',
      severity: 'warning',
      title: `${pendingRegs} Staff Self-Registration${pendingRegs > 1 ? 's' : ''} Pending Verification`,
      detail: isAdmin
        ? 'Review Aadhaar, Gate Pass, and Manager recommendations to issue Staff IDs.'
        : 'Review applicant Gate Pass & Aadhaar details for your assigned work orders.',
      module: 'staff-approvals',
    });
  }

  // 3c. Pending Attendance Approvals (Admin) & Rejected Attendance (Manager)
  const attNotifScope = workOrderScopeSql(req, 'COALESCE(a.contract_id, w.contract_id)');
  if (isAdmin) {
    const pendingAttBatches = db
      .prepare(
        `SELECT a.location_id, l.name as location_name, substr(a.attendance_date, 1, 7) as month,
                COALESCE(c.work_order_number, a.work_order_number, 'General Site') as work_order_number,
                COUNT(a.id) as entry_count
         FROM attendance a
         JOIN locations l ON l.id = a.location_id
         LEFT JOIN contracts c ON c.id = a.contract_id
         WHERE a.approval_status = 'Submitted'
         GROUP BY a.location_id, COALESCE(a.contract_id, 0), substr(a.attendance_date, 1, 7)
         ORDER BY month DESC LIMIT 15`
      )
      .all() as Array<{ location_id: number; location_name: string; month: string; work_order_number: string; entry_count: number }>;

    for (const b of pendingAttBatches) {
      alerts.push({
        id: `att-approval-${b.location_id}-${b.month}-${b.work_order_number}`,
        category: 'Attendance Approval',
        severity: 'warning',
        title: `Attendance Awaiting Approval — ${b.location_name} (${b.month})`,
        detail: `${b.entry_count} submitted attendance entries (${b.work_order_number}) pending Admin approval for payroll.`,
        module: 'attendance-approval',
      });
    }
  } else {
    const rejectedAttBatches = db
      .prepare(
        `SELECT a.location_id, l.name as location_name, substr(a.attendance_date, 1, 7) as month,
                MAX(a.rejection_reason) as rejection_reason, COUNT(a.id) as entry_count
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         JOIN locations l ON l.id = a.location_id
         WHERE ${attNotifScope.clause} AND a.approval_status = 'Rejected'
         GROUP BY a.location_id, COALESCE(a.contract_id, w.contract_id, 0), substr(a.attendance_date, 1, 7)
         ORDER BY month DESC LIMIT 10`
      )
      .all(...attNotifScope.params) as Array<{ location_id: number; location_name: string; month: string; rejection_reason: string; entry_count: number }>;

    for (const b of rejectedAttBatches) {
      alerts.push({
        id: `att-rejected-${b.location_id}-${b.month}`,
        category: 'Attendance Rejected',
        severity: 'critical',
        title: `Attendance Rejected — ${b.location_name} (${b.month})`,
        detail: `${b.entry_count} record(s) rejected by Admin${b.rejection_reason ? `: ${b.rejection_reason}` : ''}. Correct and resubmit.`,
        module: 'attendance',
      });
    }
  }

  // 4. Pending labour payments
  const pendingWorkers = db
    .prepare(
      `SELECT w.id, w.name,
              COALESCE((SELECT SUM(CASE WHEN a.status='Present' THEN a.wage_snapshot WHEN a.status='Half-Day' THEN a.wage_snapshot*0.5 ELSE 0 END) FROM attendance a WHERE a.worker_id = w.id), 0) -
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type IN ('Wage', 'Recovery')), 0) as pending
       FROM workers w
       WHERE ${wScope.clause} AND w.is_active = 1`
    )
    .all(...wScope.params) as Array<{ id: number; name: string; pending: number }>;

  const unpaidWorkers = pendingWorkers.filter((p) => p.pending > 0);
  if (unpaidWorkers.length > 0) {
    const totalPending = unpaidWorkers.reduce((s, p) => s + p.pending, 0);
    alerts.push({
      id: `labour-pending-summary`,
      category: 'Pending Labour Payments',
      severity: 'warning',
      title: `${unpaidWorkers.length} Workers Have Pending Wages`,
      detail: `Total unpaid wage balance: INR ${Math.round(totalPending).toLocaleString('en-IN')}.`,
      module: 'labour-payments',
    });
  }

  // 5. Pending expense approvals & bank statement review (Admin)
  if (isAdmin) {
    const pendingExp = (
      db.prepare(`SELECT COUNT(*) as c FROM expenses WHERE is_deleted = 0 AND status = 'Pending'`).get() as { c: number }
    ).c;
    if (pendingExp > 0) {
      alerts.push({
        id: 'exp-pending-approval',
        category: 'Pending Expense Approvals',
        severity: 'warning',
        title: `${pendingExp} Expense Entries Awaiting Approval`,
        detail: 'Review and approve or reject site manager expense submissions.',
        module: 'expenses',
      });
    }

    const bankPending = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM bank_transactions bt
           JOIN bank_uploads bu ON bu.id = bt.upload_id
           WHERE bu.is_deleted = 0 AND bt.status IN ('Pending Approval', 'Review Required')`
        )
        .get() as { c: number }
    ).c;
    if (bankPending > 0) {
      alerts.push({
        id: 'bank-pending-approval',
        category: 'Bank Statement Approvals',
        severity: 'warning',
        title: `${bankPending} Bank Debits Require Boss Admin Action`,
        detail: 'Approve detected expenses or resolve items flagged as Review Required.',
        module: 'bank-statements',
      });
    }

    const unallocatedBank = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM bank_transactions bt
           JOIN bank_uploads bu ON bu.id = bt.upload_id
           WHERE bu.is_deleted = 0 AND bt.location_id IS NULL AND bt.status != 'Rejected'`
        )
        .get() as { c: number }
    ).c;
    if (unallocatedBank > 0) {
      alerts.push({
        id: 'bank-unallocated',
        category: 'Unallocated Bank Queue',
        severity: 'info',
        title: `${unallocatedBank} Bank Transactions Unallocated to a Site`,
        detail: 'Assign site and work order in Bank Statements for accurate site-wise reports.',
        module: 'bank-statements',
      });
    }
  }

  // 6. Pending RA Bills (Admin all sites, Manager assigned work orders)
  const raScope = workOrderScopeSql(req, 'rb.contract_id');
  const pendingBills = db
    .prepare(
      `SELECT rb.id, rb.bill_number, rb.bill_amount, rb.received_amount
       FROM ra_bills rb
       WHERE rb.is_deleted = 0 AND rb.status != 'Reversed' AND ${raScope.clause} AND rb.status != 'Received'
       ORDER BY rb.submission_date ASC LIMIT 10`
    )
    .all(...raScope.params) as Array<{ id: number; bill_number: string; bill_amount: number; received_amount: number }>;
  for (const b of pendingBills) {
    const rem = Math.max(0, b.bill_amount - b.received_amount);
    if (rem > 0) {
      alerts.push({
        id: `ra-pending-${b.id}`,
        category: 'Pending RA Bills',
        severity: 'info',
        title: `RA Bill ${b.bill_number} Outstanding`,
        detail: `Outstanding receivable: INR ${Math.round(rem).toLocaleString('en-IN')}.`,
        module: 'ra-bills',
      });
    }
  }

  // 7. Contract expiry alerts (expiring in 30 days or past end_date while Active)
  const cScope = workOrderScopeSql(req, 'c.id');
  const expiringContracts = db
    .prepare(
      `SELECT c.id, c.work_order_number, c.client_name, c.end_date, l.name as location_name
       FROM contracts c
       JOIN locations l ON l.id = c.location_id
       WHERE c.is_deleted = 0 AND ${cScope.clause} AND c.status = 'Active' AND c.end_date <= ?
       ORDER BY c.end_date ASC LIMIT 15`
    )
    .all(...cScope.params, in30Days) as Array<{
    id: number;
    work_order_number: string;
    client_name: string;
    end_date: string;
    location_name: string;
  }>;

  for (const c of expiringContracts) {
    const overdue = c.end_date < today;
    alerts.push({
      id: `contract-exp-${c.id}`,
      category: 'Contract Expiry',
      severity: overdue ? 'critical' : 'warning',
      title: `WO ${c.work_order_number} ${overdue ? 'Expired' : 'Expiring Soon'}`,
      detail: `${c.client_name} (${c.location_name}) — End date: ${c.end_date}.`,
      module: 'contracts',
    });
  }

  // 8. Accommodation Rent Reminders, Low Kitchen Stock & Low Full LPG Cylinder Alerts
  const canSeeAccAlerts =
    isAdmin ||
    hasGranularPermission(user, 'accommodation_view') ||
    hasGranularPermission(user, 'accommodation_manage') ||
    hasGranularPermission(user, 'rent_manage') ||
    hasGranularPermission(user, 'kitchen_manage') ||
    hasGranularPermission(user, 'cylinder_manage');

  if (canSeeAccAlerts) {
    const in7Days = new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10);
    const mgrLocIds = isAdmin ? [] : getManagerLocationIds(user.id);
    const explicitRoomLocs = isAdmin
      ? []
      : (db
          .prepare(
            `SELECT DISTINCT ar.location_id, ara.room_id
             FROM accommodation_room_access ara
             JOIN accommodation_rooms ar ON ar.id = ara.room_id
             WHERE ara.user_id = ? AND ar.is_deleted = 0`
          )
          .all(user.id) as Array<{ location_id: number; room_id: number }>);
    const allowedLocIds = Array.from(new Set([...mgrLocIds, ...explicitRoomLocs.map((r) => r.location_id)]));

    if (isAdmin || allowedLocIds.length > 0) {
      const locSql = isAdmin ? '1=1' : `rr.location_id IN (${allowedLocIds.map(() => '?').join(',')})`;
      const locParams = isAdmin ? [] : allowedLocIds;

      const dueRents = db
        .prepare(
          `SELECT rr.id, rr.rent_month, rr.rent_year, rr.due_date, rr.balance_due,
                  ar.room_code, l.name as location_name
           FROM accommodation_rent_records rr
           JOIN accommodation_rooms ar ON ar.id = rr.room_id
           JOIN locations l ON l.id = rr.location_id
           WHERE rr.is_deleted = 0 AND ar.is_deleted = 0 AND rr.balance_due > 0 AND rr.due_date <= ? AND ${locSql}
           ORDER BY rr.due_date ASC LIMIT 12`
        )
        .all(in7Days, ...locParams) as Array<{
        id: number;
        rent_month: number;
        rent_year: number;
        due_date: string;
        balance_due: number;
        room_code: string;
        location_name: string;
      }>;

      for (const r of dueRents) {
        const isOverdue = r.due_date < today;
        alerts.push({
          id: `acc-rent-${r.id}`,
          category: 'Room Rent Reminder',
          severity: isOverdue ? 'critical' : 'warning',
          title: `Room ${r.room_code} Rent ${isOverdue ? 'Overdue' : 'Due Soon'}`,
          detail: `${r.location_name} (${String(r.rent_month).padStart(2, '0')}/${r.rent_year}) — Due ${r.due_date}, Balance: INR ${Math.round(r.balance_due).toLocaleString('en-IN')}.`,
          module: 'acc-rent',
        });
      }

      const kLocSql = isAdmin ? '1=1' : `ki.location_id IN (${allowedLocIds.map(() => '?').join(',')})`;
      const lowKitchen = db
        .prepare(
          `SELECT ki.id, ki.item_name, ki.current_stock, ki.min_stock_level, ki.unit, l.name as location_name
           FROM kitchen_inventory_items ki
           JOIN locations l ON l.id = ki.location_id
           WHERE ki.is_deleted = 0 AND ki.current_stock <= ki.min_stock_level AND ${kLocSql}
           ORDER BY ki.current_stock ASC LIMIT 12`
        )
        .all(...locParams) as Array<{
        id: number;
        item_name: string;
        current_stock: number;
        min_stock_level: number;
        unit: string;
        location_name: string;
      }>;

      for (const item of lowKitchen) {
        alerts.push({
          id: `kitchen-low-${item.id}`,
          category: 'Kitchen Low Stock',
          severity: item.current_stock <= 0 ? 'critical' : 'warning',
          title: `Low Kitchen Stock: ${item.item_name}`,
          detail: `${item.location_name} — Current: ${item.current_stock} ${item.unit} (Min alert: ${item.min_stock_level} ${item.unit}).`,
          module: 'acc-kitchen',
        });
      }

      const cLocSql = isAdmin ? '1=1' : `lc.location_id IN (${allowedLocIds.map(() => '?').join(',')})`;
      const lowLpg = db
        .prepare(
          `SELECT lc.id, lc.cylinder_type, lc.full_count, lc.empty_count, lc.min_full_alert, l.name as location_name
           FROM lpg_cylinders lc
           JOIN locations l ON l.id = lc.location_id
           WHERE lc.is_deleted = 0 AND lc.full_count <= lc.min_full_alert AND ${cLocSql}
           ORDER BY lc.full_count ASC LIMIT 10`
        )
        .all(...locParams) as Array<{
        id: number;
        cylinder_type: string;
        full_count: number;
        empty_count: number;
        min_full_alert: number;
        location_name: string;
      }>;

      for (const cyl of lowLpg) {
        alerts.push({
          id: `lpg-low-${cyl.id}`,
          category: 'LPG Cylinder Alert',
          severity: cyl.full_count <= 0 ? 'critical' : 'warning',
          title: `Low Full LPG Cylinders: ${cyl.cylinder_type}`,
          detail: `${cyl.location_name} — Full: ${cyl.full_count} (Min: ${cyl.min_full_alert}), Empty: ${cyl.empty_count}. Order refill immediately.`,
          module: 'acc-cylinders',
        });
      }
    }
  }

  // 9. Low-Stock & Out-of-Stock Site Materials (Painting, Blasting, Scaffolding & Store Items)
  const canSeeMaterialAlerts =
    isAdmin ||
    hasGranularPermission(user, 'materials_view') ||
    hasGranularPermission(user, 'materials_manage');

  if (canSeeMaterialAlerts) {
    const mScope = workOrderScopeSql(req, 'mi.contract_id');
    const stockItems = db
      .prepare(
        `SELECT mi.id, mi.name as material_name, mi.category, mi.unit, mi.opening_stock, mi.min_stock_level,
                l.name as location_name,
                COALESCE((
                  SELECT SUM(
                    CASE
                      WHEN t.transaction_type IN ('Received', 'Returned', 'Transfer In') THEN t.quantity
                      WHEN t.transaction_type IN ('Issued', 'Transfer Out') THEN -t.quantity
                      WHEN t.transaction_type = 'Adjustment' THEN t.quantity
                      ELSE 0
                    END
                  )
                  FROM material_stock_transactions t
                  WHERE t.material_item_id = mi.id AND t.is_deleted = 0
                ), 0) as tx_delta
         FROM material_items mi
         JOIN locations l ON l.id = mi.location_id
         WHERE mi.is_deleted = 0 AND ${mScope.clause}`
      )
      .all(...mScope.params) as Array<{
      id: number;
      material_name: string;
      category: string;
      unit: string;
      opening_stock: number;
      min_stock_level: number;
      location_name: string;
      tx_delta: number;
    }>;

    let matAlertCount = 0;
    for (const item of stockItems) {
      if (matAlertCount >= 12) break;
      const available = Math.round((Number(item.opening_stock || 0) + Number(item.tx_delta || 0)) * 1000) / 1000;
      const minLvl = Number(item.min_stock_level || 0);
      if (available <= 0 || (minLvl > 0 && available <= minLvl)) {
        matAlertCount++;
        alerts.push({
          id: `material-low-${item.id}`,
          category: 'Material Low Stock',
          severity: available <= 0 ? 'critical' : 'warning',
          title: `${available <= 0 ? 'Out of Stock' : 'Low Stock'}: ${item.material_name}`,
          detail: `${item.location_name} (${item.category}) — Available: ${available} ${item.unit} (Min: ${minLvl} ${item.unit}).`,
          module: 'materials',
        });
      }
    }
  }

  // 10. Pending Attendance Approvals, Leave Requests & Bank Verifications
  if (isAdmin || hasGranularPermission(user, 'attendance_approve')) {
    const attScope = workOrderScopeSql(req, 'a.contract_id');
    const pendingAtt = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT a.attendance_date || ':' || COALESCE(a.contract_id, 0)) as c
           FROM attendance a
           WHERE a.approval_status = 'Pending Approval' AND ${attScope.clause}`
        )
        .get(...attScope.params) as { c: number }
    ).c;
    if (pendingAtt > 0) {
      alerts.push({
        id: 'att-pending-approvals',
        category: 'Pending Approvals',
        severity: 'warning',
        title: `${pendingAtt} Attendance Sheet(s) Awaiting Approval`,
        detail: 'Review and approve submitted site attendance sheets before payroll generation.',
        module: 'attendance-approval',
      });
    }
  }

  if (isAdmin || hasGranularPermission(user, 'attendance_manage')) {
    const lvScope = workOrderScopeSql(req, 'w.contract_id');
    const pendingLeaves = (
      db
        .prepare(
          `SELECT COUNT(*) as c
           FROM worker_leave_requests lr
           LEFT JOIN workers w ON w.id = lr.worker_id
           WHERE lr.is_deleted = 0 AND lr.status = 'Pending' AND (${isAdmin ? '1=1' : lvScope.clause})`
        )
        .get(...(isAdmin ? [] : lvScope.params)) as { c: number }
    ).c;
    if (pendingLeaves > 0) {
      alerts.push({
        id: 'leave-pending-approvals',
        category: 'Pending Approvals',
        severity: 'info',
        title: `${pendingLeaves} Leave Request(s) Pending Review`,
        detail: 'Approve or reject staff and worker leave applications.',
        module: 'leave-management',
      });
    }
  }

  if (isAdmin) {
    const pendingBankVerify = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM worker_bank_accounts
           WHERE is_deleted = 0 AND verification_status = 'Pending'`
        )
        .get() as { c: number }
    ).c;
    if (pendingBankVerify > 0) {
      alerts.push({
        id: 'bank-acct-pending-verify',
        category: 'Pending Approvals',
        severity: 'info',
        title: `${pendingBankVerify} Worker Bank Account(s) Awaiting Verification`,
        detail: 'Verify passbook/IFSC details in Bank Account Details before salary transfer.',
        module: 'bank-accounts',
      });
    }
  }

  return { alerts, count: alerts.length };
}

financeDocsRouter.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
  res.json(buildUserNotifications(req));
});

// ================= ACTIVITY LOGS, UPLOAD HISTORY & BACKUP (ADMIN) =================

financeDocsRouter.get('/admin/audit', requireAuth, requireRole('admin'), (_req, res) => {
  const activityLogs = db
    .prepare(`SELECT * FROM activity_logs ORDER BY id DESC LIMIT 200`)
    .all();

  const uploadHistory = db
    .prepare(
      `SELECT f.id, f.original_name, f.module, f.size_bytes, f.uploaded_at, f.is_deleted, f.delete_reason,
              u.full_name as uploaded_by_name, l.name as location_name,
              CASE
                WHEN EXISTS (SELECT 1 FROM bank_uploads bu WHERE bu.file_id = f.id) THEN 'Linked to Bank Import (Transactions Preserved)'
                WHEN EXISTS (SELECT 1 FROM expenses e WHERE e.receipt_file_id = f.id) THEN 'Linked to Site Expense (Ledger Preserved)'
                WHEN EXISTS (SELECT 1 FROM ra_bills rb WHERE rb.file_id = f.id) THEN 'Linked to RA Bill'
                WHEN EXISTS (SELECT 1 FROM hr_documents hd WHERE hd.file_id = f.id) THEN 'Linked to HR Document'
                WHEN EXISTS (SELECT 1 FROM worker_documents wd WHERE wd.file_id = f.id) THEN 'Linked to Worker KYC'
                WHEN EXISTS (SELECT 1 FROM measurement_files mf WHERE mf.file_id = f.id) THEN 'Linked to Measurement Sheet'
                ELSE 'Standalone Upload'
              END as linked_status
       FROM files f
       LEFT JOIN users u ON u.id = f.uploaded_by
       LEFT JOIN locations l ON l.id = f.location_id
       ORDER BY f.uploaded_at DESC LIMIT 250`
    )
    .all();

  const tableNames = [
    'users',
    'staff_registrations',
    'locations',
    'contracts',
    'painting_works',
    'scaffolding_records',
    'workers',
    'attendance',
    'attendance_audit',
    'labour_payments',
    'worker_deductions',
    'statutory_configs',
    'payroll_runs',
    'payroll_items',
    'payroll_adjustments',
    'iocl_form_submissions',
    'worker_correction_requests',
    'materials',
    'expenses',
    'bank_uploads',
    'bank_transactions',
    'ra_bills',
    'customer_receipts',
    'hr_documents',
    'hr_bulk_batches',
    'worker_documents',
    'measurement_files',
    'files',
    'activity_logs',
  ];

  const tableStats = tableNames.map((name) => {
    const cnt = (db.prepare(`SELECT COUNT(*) as c FROM ${name}`).get() as { c: number }).c;
    return { table: name, rows: cnt };
  });

  res.json({
    activityLogs,
    uploadHistory,
    tableStats,
    schemaMigrations: listSchemaMigrations(),
    auditChain: verifyAuditLogChain(),
  });
});

financeDocsRouter.get('/admin/security-events', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const severity = String(req.query.severity || '').trim().toLowerCase();
  const moduleFilter = String(req.query.module || '').trim();
  const q = String(req.query.q || '').trim();
  const limit = Math.max(10, Math.min(500, Number(req.query.limit || 200)));

  const where: string[] = [];
  const params: unknown[] = [];

  if (severity === 'info' || severity === 'warning' || severity === 'critical') {
    where.push(`COALESCE(severity, 'info') = ?`);
    params.push(severity);
  }
  if (moduleFilter) {
    where.push(`module = ?`);
    params.push(moduleFilter);
  }
  if (q) {
    const like = `%${q}%`;
    where.push(`(action LIKE ? OR details LIKE ? OR user_name LIKE ? OR module LIKE ?)`);
    params.push(like, like, like, like);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const events = db
    .prepare(
      `SELECT id, user_id, user_name, user_role, action, module, entity_id, details,
              COALESCE(severity, 'info') as severity,
              CASE WHEN COALESCE(entry_hash, '') != '' THEN 1 ELSE 0 END as hash_chained,
              created_at
       FROM activity_logs
       ${whereSql}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...params, limit);

  let failedLoginBuckets = 0;
  let activeLockouts = 0;
  let totalFailedAttempts = 0;
  try {
    const throttleRow = db
      .prepare(
        `SELECT COUNT(*) as buckets,
                COALESCE(SUM(failed_count), 0) as total_fails,
                SUM(CASE WHEN locked_until != '' AND locked_until > datetime('now') THEN 1 ELSE 0 END) as locked
         FROM auth_login_attempts
         WHERE failed_count > 0`
      )
      .get() as { buckets?: number; total_fails?: number; locked?: number } | undefined;
    failedLoginBuckets = Number(throttleRow?.buckets || 0);
    totalFailedAttempts = Number(throttleRow?.total_fails || 0);
    activeLockouts = Number(throttleRow?.locked || 0);
  } catch {
    // table may not exist on older snapshots
  }

  let mfaEnabledAdmins = 0;
  let totalActiveAdmins = 0;
  try {
    totalActiveAdmins = Number(
      (db.prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1`).get() as { c: number })?.c || 0
    );
    mfaEnabledAdmins = Number(
      (db.prepare(`SELECT COUNT(*) as c FROM admin_mfa_configs WHERE is_enabled = 1`).get() as { c: number })?.c || 0
    );
  } catch {
    // non-fatal
  }

  const recentCounts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN COALESCE(severity, 'info') = 'critical' THEN 1 ELSE 0 END) as critical_count,
         SUM(CASE WHEN COALESCE(severity, 'info') = 'warning' THEN 1 ELSE 0 END) as warning_count,
         SUM(CASE WHEN action LIKE '%SENSITIVE%' OR action LIKE '%DOWNLOAD%' THEN 1 ELSE 0 END) as sensitive_downloads,
         SUM(CASE WHEN action LIKE '%RESTORE%' OR action LIKE '%BACKUP%' THEN 1 ELSE 0 END) as backup_events
       FROM activity_logs
       WHERE created_at >= datetime('now', '-7 days')`
    )
    .get() as {
    critical_count?: number;
    warning_count?: number;
    sensitive_downloads?: number;
    backup_events?: number;
  };

  const auditChain = verifyAuditLogChain();
  const alerts: Array<{ severity: 'warning' | 'critical'; title: string; detail: string }> = [];
  if (!auditChain.verified) {
    alerts.push({
      severity: 'critical',
      title: 'Audit Log Chain Mismatch Detected',
      detail: `${auditChain.broken_links.length} audit log entry link(s) failed SHA-256 verification. Investigate database integrity immediately.`,
    });
  }
  if (activeLockouts > 0) {
    alerts.push({
      severity: 'critical',
      title: `${activeLockouts} Active Login Brute-Force Lockout(s)`,
      detail: `${totalFailedAttempts} recent failed login attempt(s) recorded across ${failedLoginBuckets} tracked account/IP bucket(s).`,
    });
  }
  if (totalActiveAdmins > 0 && mfaEnabledAdmins === 0) {
    alerts.push({
      severity: 'warning',
      title: 'Admin Authenticator 2FA Not Enrolled Yet',
      detail: 'Enable TOTP Authenticator MFA inside Owner & Gmail Account Settings to protect Admin access with a second factor.',
    });
  }

  res.json({
    ok: true,
    events,
    summary: {
      active_lockouts: activeLockouts,
      failed_login_attempts_tracked: totalFailedAttempts,
      failed_login_buckets: failedLoginBuckets,
      mfa_enabled_admins: mfaEnabledAdmins,
      total_active_admins: totalActiveAdmins,
      critical_events_7d: Number(recentCounts?.critical_count || 0),
      warning_events_7d: Number(recentCounts?.warning_count || 0),
      sensitive_downloads_7d: Number(recentCounts?.sensitive_downloads || 0),
      backup_events_7d: Number(recentCounts?.backup_events || 0),
    },
    alerts,
    audit_chain: auditChain,
    schema_migrations: listSchemaMigrations(),
  });
});

financeDocsRouter.get('/admin/backups/status', requireAuth, requireRole('admin'), (_req, res) => {
  const entries = listBackupManifestEntries(200);
  const lastLocal = entries.find((e) => e.local_status === 'verified') || null;
  const lastDrive = entries.find((e) => e.remote_status === 'uploaded_verified') || null;
  const failedDrive = entries.filter((e) => e.remote_status === 'upload_failed').slice(0, 5);
  const keyInfo = getBackupEncryptionKeyInfo();
  const cfg = getBackupConfig();

  let driveMappedDocs = 0;
  let totalActiveDocs = 0;
  try {
    totalActiveDocs = Number(
      (db.prepare(`SELECT COUNT(*) as c FROM files WHERE COALESCE(is_deleted, 0) = 0`).get() as { c: number })?.c || 0
    );
    driveMappedDocs = Number(
      (db.prepare(`SELECT COUNT(*) as c FROM drive_file_mappings WHERE verified = 1`).get() as { c: number })?.c || 0
    );
  } catch {
    // non-fatal
  }

  res.json({
    ok: true,
    encryption: {
      enabled: true,
      algorithm: 'AES-256-GCM',
      key_storage: keyInfo.configured_via === 'env' ? 'Environment Variable (BACKUP_ENCRYPTION_KEY)' : 'Isolated Server Key File (outside backup folder)',
      key_fingerprint: keyInfo.key_fingerprint,
      key_stored_separately: true,
    },
    last_local_backup: lastLocal,
    last_drive_backup: lastDrive,
    recent_drive_errors: failedDrive.map((f) => ({
      filename: f.filename,
      error: f.remote_error,
      created_at: f.created_at,
    })),
    documents_sync: {
      total_active_documents: totalActiveDocs,
      drive_verified_documents: driveMappedDocs,
    },
    retention: {
      hourly: cfg.retention_hourly,
      daily: cfg.retention_daily,
      weekly: cfg.retention_weekly,
      monthly: cfg.retention_monthly,
      min_protected_backups: 2,
      recovery_window_hours: cfg.recovery_window_hours,
    },
    schema_version: SCHEMA_VERSION,
    applied_migrations_count: listSchemaMigrations().length,
  });
});

financeDocsRouter.get('/admin/backup', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const tables = [
    'locations',
    'location_managers',
    'contracts',
    'painting_works',
    'scaffolding_records',
    'workers',
    'worker_bank_account_audit',
    'attendance',
    'attendance_audit',
    'labour_payments',
    'worker_deductions',
    'statutory_configs',
    'payroll_runs',
    'payroll_items',
    'payroll_adjustments',
    'iocl_form_submissions',
    'worker_correction_requests',
    'worker_leave_requests',
    'materials',
    'material_items',
    'material_stock_transactions',
    'expenses',
    'bank_uploads',
    'bank_transactions',
    'ra_bills',
    'customer_receipts',
    'hr_documents',
    'hr_bulk_batches',
    'worker_documents',
    'measurement_files',
    'ration_files',
    'admin_folders',
    'admin_folder_files',
    'supervisor_profiles',
    'files',
    'email_logs',
    'email_signatures',
    'email_contacts',
    'activity_logs',
  ];

  const snapshot: Record<string, unknown> = {
    exported_at: new Date().toISOString(),
    exported_by: req.user!.email,
    currency: 'INR',
    // Exclude password hashes, SMTP secrets, raw encrypted bank blobs, Aadhaar hashes, and active session tokens from JSON exports
    users: db
      .prepare(`SELECT id, staff_code, full_name, email, mobile, role, sub_role, is_active, can_view_full_bank_details, worker_id, created_at FROM users`)
      .all(),
    worker_bank_accounts: db
      .prepare(
        `SELECT id, record_code, worker_id, location_id, designation, account_status, account_holder_name, bank_name, branch_name,
                account_number_masked, account_last4, ifsc_code, account_type, upi_id_masked,
                verification_status, verified_by, verified_at, rejection_reason, proof_file_id, remarks,
                is_deleted, created_at, updated_at, row_version
         FROM worker_bank_accounts`
      )
      .all(),
    email_settings: db
      .prepare(`SELECT id, smtp_host, smtp_port, smtp_secure, smtp_user, from_name, from_email, reply_to, is_enabled, updated_at FROM email_settings`)
      .all(),
    staff_registrations: db
      .prepare(
        `SELECT id, full_name, father_name, designation, skill_category, mobile, date_of_birth, email, address, work_type, aadhaar_masked, aadhaar_verification_status,
                pan_number, uan_number, esic_ip_number, gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status,
                requested_location_id, requested_contract_id, status, approved_staff_code, created_at
         FROM staff_registrations`
      )
      .all(),
  };

  for (const t of tables) {
    snapshot[t] = db.prepare(`SELECT * FROM ${t}`).all();
  }

  logActivity(req.user, 'BACKUP_EXPORTED', 'Backup', '', 'Admin downloaded full database backup JSON');
  const filename = `siteledger-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(snapshot, null, 2));
});

// ================= VERIFIED SQLITE DATABASE BACKUP & SAFE RESTORE (ADMIN) =================

financeDocsRouter.get('/admin/backups', requireAuth, requireRole('admin'), (_req, res) => {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const manifestEntries = listBackupManifestEntries(300);
  const manifestByFilename = new Map(manifestEntries.map((m) => [m.filename, m]));

  const files = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const fullPath = path.resolve(BACKUPS_DIR, f);
      const st = fs.statSync(fullPath);
      const m = manifestByFilename.get(f);
      return {
        filename: f,
        size_bytes: st.size,
        created_at: m?.created_at || st.mtime.toISOString(),
        backup_id: m?.backup_id,
        backup_type: m?.backup_type,
        schema_version: m?.schema_version ?? null,
        sha256: m?.sha256 || '',
        local_status: m?.local_status || 'verified',
        integrity_check: m?.integrity_check || 'ok',
        tables_verified: m?.tables_verified ?? null,
        total_rows: m?.total_rows ?? null,
        remote_status: m?.remote_status || 'not_uploaded',
        remote_file_id: m?.remote_file_id || '',
        remote_uploaded_at: m?.remote_uploaded_at || '',
        remote_error: m?.remote_error || '',
        last_restore_tested_at: m?.last_restore_tested_at || '',
        last_restore_test_status: m?.last_restore_test_status || '',
      };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  // Separate uploaded files storage summary
  let uploadFileCount = 0;
  let uploadTotalBytes = 0;
  if (fs.existsSync(UPLOADS_DIR)) {
    for (const f of fs.readdirSync(UPLOADS_DIR)) {
      const fp = path.resolve(UPLOADS_DIR, f);
      try {
        const st = fs.statSync(fp);
        if (st.isFile()) {
          uploadFileCount++;
          uploadTotalBytes += st.size;
        }
      } catch {
        // skip unreadable entries
      }
    }
  }

  let recentRuns: Array<Record<string, unknown>> = [];
  let unresolvedBackupAlerts: Array<Record<string, unknown>> = [];
  try {
    recentRuns = db.prepare(`SELECT * FROM backup_runs ORDER BY id DESC LIMIT 20`).all() as Array<Record<string, unknown>>;
    unresolvedBackupAlerts = db
      .prepare(`SELECT * FROM system_health_events WHERE category = 'backup' AND resolved_at IS NULL ORDER BY id DESC LIMIT 10`)
      .all() as Array<Record<string, unknown>>;
  } catch {
    // non-fatal
  }

  res.json({
    backups: files,
    liveSummary: getDatabaseVerificationSummary(db),
    uploadsSummary: {
      file_count: uploadFileCount,
      total_bytes: uploadTotalBytes,
    },
    backup24hStatus: get24HourBackupStatus(),
    recentRuns,
    unresolvedBackupAlerts,
  });
});

financeDocsRouter.post('/admin/backups/create', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  try {
    const label = String(req.body?.label || 'manual').trim();
    const mirror = mirrorUploadedFilesToBackup();
    const result = await createVerifiedSqliteBackup(label);
    recordBackupRun('manual', 'ok', result.filename, result.size_bytes, `mirrored=${mirror.mirroredFiles}`);
    logActivity(
      req.user,
      'SQLITE_BACKUP_CREATED',
      'Backup',
      result.filename,
      `Created verified SQLite backup ${result.filename} (${result.size_bytes} bytes, integrity=${result.integrity}, mirrored_files=${mirror.mirroredFiles})`
    );

    const driveTokenHdr = typeof req.headers['x-google-drive-token'] === 'string' ? req.headers['x-google-drive-token'].trim() : null;
    const driveUpload: {
      attempted: boolean;
      status: 'uploaded_verified' | 'upload_failed' | 'not_connected';
      drive_file_id?: string;
      checksum_verified?: boolean;
      already_uploaded?: boolean;
      error?: string;
    } = {
      attempted: false,
      status: 'not_connected',
    };

    if (hasActiveGoogleDriveConnection(driveTokenHdr, req.user!.id)) {
      driveUpload.attempted = true;
      try {
        const uploaded = await uploadLocalBackupToGoogleDrive(result.filename, driveTokenHdr, req.user!.id);
        driveUpload.status = 'uploaded_verified';
        driveUpload.drive_file_id = uploaded.drive_file_id;
        driveUpload.checksum_verified = uploaded.checksum_verified;
        driveUpload.already_uploaded = uploaded.already_uploaded;
        logActivity(
          req.user,
          'DRIVE_BACKUP_UPLOADED',
          'Backup',
          result.filename,
          `Uploaded verified backup ${result.filename} to Google Drive (fileId=${uploaded.drive_file_id}, md5_verified=${uploaded.checksum_verified})`
        );
      } catch (driveErr: unknown) {
        driveUpload.status = 'upload_failed';
        driveUpload.error = driveErr instanceof Error ? driveErr.message : 'Google Drive upload failed';
      }
    }

    let permanentServerBackup: {
      saved: boolean;
      snapshot_key?: string;
      sha256?: string;
      revision?: string;
      total_rows?: number;
      error?: string;
    } = { saved: false };

    try {
      const savedSnap = await persistNowToCloudSql({
        snapshotType: 'backup',
        label: label || 'manual-admin',
        actorEmail: req.user?.email || 'admin',
      });
      if (savedSnap.ok) {
        permanentServerBackup = {
          saved: true,
          snapshot_key: savedSnap.snapshotKey,
          sha256: savedSnap.sha256,
          revision: savedSnap.revision,
          total_rows: savedSnap.totalRows,
        };
      }
    } catch (serverErr: unknown) {
      permanentServerBackup = {
        saved: false,
        error: serverErr instanceof Error ? serverErr.message : 'Permanent server backup could not be saved',
      };
    }

    res.status(201).json({
      ok: true,
      backup: result,
      drive_upload: driveUpload,
      permanent_server_backup: permanentServerBackup,
      backup24hStatus: get24HourBackupStatus(),
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to create verified SQLite backup';
    recordBackupRun('manual', 'failed', '', 0, msg);
    res.status(500).json({ error: msg });
  }
});

financeDocsRouter.get('/admin/backups/files-archive', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT id, original_name, storage_name, mime_type, size_bytes, module, location_id, uploaded_at
       FROM files
       WHERE COALESCE(is_deleted, 0) = 0
       ORDER BY uploaded_at DESC`
    )
    .all() as Array<{
      id: string;
      original_name: string;
      storage_name: string;
      mime_type: string;
      size_bytes: number;
      module: string;
      location_id: number | null;
      uploaded_at: string;
    }>;

  const filesPayload: Array<Record<string, unknown>> = [];
  let totalIncludedBytes = 0;
  const skippedFiles: Array<{ id: string; original_name: string; reason: string }> = [];

  for (const row of rows) {
    const clean = path.basename(row.storage_name || '');
    if (!clean) continue;
    const activePath = path.resolve(UPLOADS_DIR, clean);
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, clean);
    const chosenPath = fs.existsSync(activePath) ? activePath : fs.existsSync(mirrorPath) ? mirrorPath : null;
    if (!chosenPath) {
      skippedFiles.push({ id: row.id, original_name: row.original_name, reason: 'File missing on disk and mirror' });
      continue;
    }
    const stat = fs.statSync(chosenPath);
    if (stat.size > 15 * 1024 * 1024 || totalIncludedBytes + stat.size > 120 * 1024 * 1024) {
      skippedFiles.push({ id: row.id, original_name: row.original_name, reason: 'Skipped to keep archive within memory cap' });
      continue;
    }
    const buf = fs.readFileSync(chosenPath);
    totalIncludedBytes += buf.length;
    filesPayload.push({
      id: row.id,
      original_name: row.original_name,
      storage_name: row.storage_name,
      mime_type: row.mime_type,
      size_bytes: buf.length,
      module: row.module,
      location_id: row.location_id,
      uploaded_at: row.uploaded_at,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      data_base64: buf.toString('base64'),
    });
  }

  logActivity(req.user, 'FILES_ARCHIVE_EXPORTED', 'Backup', '', `Admin exported ${filesPayload.length} uploaded files with SHA-256 checksums`);
  const filename = `siteledger-files-archive-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(
    JSON.stringify({
      exported_at: new Date().toISOString(),
      exported_by: req.user!.email,
      total_files: filesPayload.length,
      total_bytes: totalIncludedBytes,
      skipped_files: skippedFiles,
      files: filesPayload,
    })
  );
});

financeDocsRouter.post('/admin/backups/:filename/test-restore', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  try {
    const filename = String(req.params.filename || '');
    const report = testRestoreSqliteBackupDryRun(filename);
    try {
      db.prepare(
        `UPDATE backup_manifest SET last_restore_tested_at = ?, last_restore_test_status = ? WHERE filename = ?`
      ).run(new Date().toISOString(), report.ok ? 'passed' : 'warning', path.basename(filename));
    } catch {
      // non-fatal
    }
    logActivity(
      req.user,
      'SQLITE_BACKUP_DRY_RUN_TESTED',
      'Backup',
      filename,
      `Dry-run restore test on ${filename}: ok=${report.ok}, integrity=${report.integrity_check}, rows=${report.total_rows}`
    );
    res.json(report);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Dry-run restore test failed' });
  }
});

financeDocsRouter.get('/admin/system-health', requireAuth, requireRole('admin'), (_req, res) => {
  res.json(getSystemHealthReport());
});

financeDocsRouter.post('/admin/system-health/heal-uploads', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const restored = restoreMirroredUploadsToActive();
  const mirrored = mirrorUploadedFilesToBackup();
  logActivity(
    req.user,
    'UPLOADS_HEALED',
    'SystemHealth',
    '',
    `Healed uploads from mirror: restored=${restored.restored}, stillMissing=${restored.stillMissing}, newlyMirrored=${mirrored.newlyMirrored}`
  );
  res.json({ ok: true, restored, mirrored, health: getSystemHealthReport() });
});

financeDocsRouter.post('/admin/system-health/events/:id/resolve', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid alert ID' });
    return;
  }
  db.prepare(`UPDATE system_health_events SET resolved_at = datetime('now'), resolved_by = ? WHERE id = ?`).run(req.user!.id, id);
  res.json({ ok: true });
});

financeDocsRouter.get('/admin/backups/live-db-snapshot', requireAuth, requireRole('admin'), async (_req: AuthedRequest, res) => {
  const tmpPath = path.join(os.tmpdir(), `gk-cms-live-export-${crypto.randomBytes(8).toString('hex')}.db`);
  try {
    checkpointDatabase({ sync: true });
    await db.backup(tmpPath);
    // Verify SQLite B-tree integrity of snapshot before serving to Hard Disk Auto-Save
    const verifyDb = new Database(tmpPath, { readonly: true });
    try {
      const qc = verifyDb.pragma('quick_check') as Array<{ quick_check: string }>;
      if (qc[0]?.quick_check !== 'ok') {
        throw new Error(`Snapshot integrity verification failed: ${qc[0]?.quick_check || 'corrupt'}`);
      }
    } finally {
      verifyDb.close();
    }
    const buf = fs.readFileSync(tmpPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const changeState = getCurrentDataChangeState();
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', 'attachment; filename="GK_CMS_Live_Database.db"');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Backup-SHA256', sha256);
    res.setHeader('X-Backup-Size', String(buf.length));
    res.setHeader('X-Backup-Integrity', 'ok');
    res.setHeader('X-Change-Seq', String(changeState.seq));
    res.send(buf);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create live SQLite snapshot' });
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup errors
    }
  }
});

financeDocsRouter.get('/admin/backups/:filename/download', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const raw = String(req.params.filename || '');
  const clean = path.basename(raw);
  if (!clean.endsWith('.db') || clean !== raw) {
    res.status(400).json({ error: 'Invalid backup filename' });
    return;
  }
  const target = path.resolve(BACKUPS_DIR, clean);
  if (!target.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(target)) {
    res.status(404).json({ error: 'Backup file not found' });
    return;
  }
  logActivity(req.user, 'SQLITE_BACKUP_DOWNLOADED', 'Backup', clean, `Downloaded SQLite backup ${clean}`);
  res.setHeader('Content-Type', 'application/x-sqlite3');
  res.setHeader('Content-Disposition', `attachment; filename="${clean}"`);
  fs.createReadStream(target).pipe(res);
});

financeDocsRouter.get(
  '/admin/backups/:filename/download-encrypted',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const raw = String(req.params.filename || '');
    const clean = path.basename(raw);
    if (!clean.endsWith('.db') || clean !== raw) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const target = path.resolve(BACKUPS_DIR, clean);
    if (!target.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    const plainBuf = fs.readFileSync(target);
    const { encryptedBuffer, encryptedSha256, header } = encryptBackupBuffer(plainBuf, {
      filename: clean,
      schemaVersion: SCHEMA_VERSION,
    });
    const encName = `${clean}.gkenc`;
    logActivity(
      req.user,
      'ENCRYPTED_BACKUP_DOWNLOADED',
      'Backup',
      encName,
      `Downloaded AES-256-GCM encrypted backup ${encName} (plain_sha256=${header.sha256_plain.slice(0, 16)}, enc_sha256=${encryptedSha256.slice(0, 16)})`
    );
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encName}"`);
    res.setHeader('X-Backup-SHA256', encryptedSha256);
    res.setHeader('X-Backup-Encryption', 'AES-256-GCM');
    res.send(encryptedBuffer);
  }
);

const sqliteBackupUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB max SQLite backup file
    files: 1,
  },
});

financeDocsRouter.post(
  '/admin/backups/upload-restore',
  requireAuth,
  requireRole('admin'),
  sqliteBackupUpload.single('file'),
  async (req: AuthedRequest, res) => {
    const confirmation = String(req.body?.confirmation || '').trim();
    if (confirmation !== 'RESTORE BACKUP') {
      res.status(400).json({
        error: 'Explicit confirmation required: type RESTORE BACKUP exactly to restore an uploaded database backup.',
      });
      return;
    }

    if (!req.file || !req.file.buffer) {
      res.status(400).json({ error: 'Please select a .db or .db.gkenc SQLite backup file to upload.' });
      return;
    }

    const lowerName = req.file.originalname.toLowerCase();
    if (!lowerName.endsWith('.db') && !lowerName.endsWith('.gkenc')) {
      res.status(400).json({ error: 'Only .db or AES-256-GCM encrypted .db.gkenc backup files from GK CMS are supported.' });
      return;
    }

    try {
      await persistNowToCloudSql({
        snapshotType: 'pre_restore',
        label: `Pre-Upload-Restore Safety (${req.file.originalname})`,
        actorEmail: req.user?.email || 'admin',
      }).catch(() => {});
      const result = await importAndRestoreSqliteBackupBuffer(req.file.buffer, req.file.originalname);
      const liveSync = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user?.email || 'admin',
        forceMirrorRecords: true,
      }).catch(() => null);
      logActivity(
        req.user,
        'SQLITE_BACKUP_UPLOAD_RESTORED',
        'Backup',
        result.uploaded_filename,
        `Uploaded and restored SQLite backup "${req.file.originalname}" across ${result.restored_tables.length} tables and saved permanently as live server state (pre-restore safety backup: ${result.safety_backup})`
      );
      res.json({
        ok: true,
        ...result,
        permanent_server_synced: Boolean(liveSync?.ok),
        new_revision: liveSync?.revision || '',
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to validate and restore uploaded backup' });
    }
  }
);

financeDocsRouter.post('/admin/backups/:filename/restore', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const confirmation = String(req.body?.confirmation || '').trim();
  if (confirmation !== 'RESTORE BACKUP') {
    res.status(400).json({
      error: 'Explicit confirmation required: type RESTORE BACKUP exactly to proceed with verified database restore.',
    });
    return;
  }

  try {
    const filename = String(req.params.filename || '');
    await persistNowToCloudSql({
      snapshotType: 'pre_restore',
      label: `Pre-Restore Safety (${filename})`,
      actorEmail: req.user?.email || 'admin',
    }).catch(() => {});
    const result = await restoreVerifiedSqliteBackup(filename);
    const liveSync = await persistNowToCloudSql({
      snapshotType: 'live',
      actorEmail: req.user?.email || 'admin',
      forceMirrorRecords: true,
    }).catch(() => null);
    logActivity(
      req.user,
      'SQLITE_BACKUP_RESTORED',
      'Backup',
      filename,
      `Restored verified SQLite backup ${filename} across ${result.restored_tables.length} tables and saved permanently as live server state (pre-restore safety backup: ${result.safety_backup})`
    );
    res.json({
      ok: true,
      ...result,
      permanent_server_synced: Boolean(liveSync?.ok),
      new_revision: liveSync?.revision || '',
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to restore backup' });
  }
});

// ================= RECENT SAVED WORK & POST-LOGIN WORKSPACE RESUME =================

function mapActivityToModuleId(entity: string, action: string, role: string): { module_id: string; module_label: string } {
  if (role === 'staff') {
    return { module_id: 'staff-portal', module_label: 'Worker Portal' };
  }
  const e = `${entity || ''} ${action || ''}`.toLowerCase().replace(/[\s_-]+/g, ' ');
  if (e.includes('leave')) return { module_id: 'leave-management', module_label: 'Staff & Worker Leave' };
  if (e.includes('attendance approv') || e.includes('attendance batch')) return { module_id: 'attendance-approval', module_label: 'Attendance Approval' };
  if (e.includes('attendance')) return { module_id: 'attendance', module_label: 'Attendance Register' };
  if (e.includes('payroll') || e.includes('statutory')) return { module_id: 'payroll', module_label: 'Payroll & Payslips' };
  if (e.includes('labour payment') || e.includes('deduction')) return { module_id: 'labour-payments', module_label: 'Labour Payments' };
  if (e.includes('worker bank') || e.includes('bank account')) return { module_id: 'bank-accounts', module_label: 'Bank Account Details' };
  if (e.includes('worker doc')) return { module_id: 'worker-documents', module_label: 'Worker Documents' };
  if (e.includes('staff registration')) return { module_id: 'staff-registrations', module_label: 'Worker Registrations' };
  if (e.includes('worker') || e.includes('manpower')) return { module_id: 'manpower', module_label: 'Manpower' };
  if (e.includes('site financial')) return { module_id: 'site-financials', module_label: 'Site Financials' };
  if (e.includes('expense')) return { module_id: 'expenses', module_label: 'Daily Expenses' };
  if (e.includes('ra bill') || e.includes('receipt')) return { module_id: 'ra-bills', module_label: 'RA Bills' };
  if (e.includes('bank statement') || e.includes('bank tx')) return { module_id: 'bank-statements', module_label: 'Bank Statements' };
  if (e.includes('material')) return { module_id: 'materials', module_label: 'Materials' };
  if (e.includes('painting')) return { module_id: 'painting', module_label: 'Painting Work' };
  if (e.includes('scaffolding')) return { module_id: 'scaffolding', module_label: 'Scaffolding Work' };
  if (e.includes('contract')) return { module_id: 'contracts', module_label: 'Contracts & WO' };
  if (e.includes('location')) return { module_id: 'locations', module_label: 'Locations' };
  if (e.includes('hr doc')) return { module_id: 'hr-documents', module_label: 'HR Documents' };
  if (e.includes('folder')) return { module_id: 'document-folders', module_label: 'Document & Folder Manager' };
  if (e.includes('measurement')) return { module_id: 'measurements', module_label: 'Measurement Excel' };
  if (e.includes('ration')) return { module_id: 'ration-files', module_label: 'Ration Files' };
  if (e.includes('iocl')) return { module_id: 'iocl-forms', module_label: 'IOCL Forms & Annexure IV' };
  if (e.includes('supervisor')) return { module_id: 'supervisors', module_label: 'Supervisor Management' };
  if (e.includes('email')) return { module_id: 'email-center', module_label: 'Email Center' };
  if (e.includes('archive')) return { module_id: 'archived-files', module_label: 'Archived & Recovery' };
  if (e.includes('systemhealth') || e.includes('system health') || e.includes('uploads healed')) return { module_id: 'system-health', module_label: 'System Health' };
  if (e.includes('backup') || e.includes('drive backup')) return { module_id: 'audit-backup', module_label: 'Backup & Audit' };
  if (e.includes('user')) return { module_id: 'users', module_label: 'User Accounts' };
  return { module_id: 'dashboard', module_label: 'Dashboard' };
}

export function buildUserRecentWork(user: NonNullable<AuthedRequest['user']>) {
  const isAdmin = user.role === 'admin';
  const isWorker = user.role === 'staff';

  const stateRow = db
    .prepare(`SELECT last_module, last_visited_at FROM user_work_state WHERE user_id = ?`)
    .get(user.id) as { last_module: string; last_visited_at: string } | undefined;

  let rows: Array<{
    id: number;
    user_id: number | null;
    user_name: string;
    user_role: string;
    action: string;
    module: string;
    entity_id: string;
    details: string;
    created_at: string;
  }> = [];

  if (isAdmin) {
    rows = db
      .prepare(
        `SELECT id, user_id, user_name, user_role, action, module, entity_id, details, created_at
         FROM activity_logs
         WHERE action NOT IN ('LOGIN', 'LOGOUT', 'OTP_SENT', 'OTP_VERIFIED', 'SYSTEM_HEALTH_CHECK')
         ORDER BY id DESC
         LIMIT 20`
      )
      .all() as typeof rows;
  } else if (isWorker) {
    rows = db
      .prepare(
        `SELECT id, user_id, user_name, user_role, action, module, entity_id, details, created_at
         FROM activity_logs
         WHERE user_id = ?
           AND action NOT IN ('LOGIN', 'LOGOUT', 'OTP_SENT', 'OTP_VERIFIED')
         ORDER BY id DESC
         LIMIT 15`
      )
      .all(user.id) as typeof rows;
  } else {
    // Manager / HR / Supervisor: show their own recent saved work (strictly excludes Admin-only financial/backup logs)
    rows = db
      .prepare(
        `SELECT id, user_id, user_name, user_role, action, module, entity_id, details, created_at
         FROM activity_logs
         WHERE user_id = ?
           AND action NOT IN ('LOGIN', 'LOGOUT', 'OTP_SENT', 'OTP_VERIFIED')
           AND module NOT IN ('Backup', 'GoogleDriveBackup', 'Bank Statements', 'RA Bills', 'Users', 'SystemHealth')
         ORDER BY id DESC
         LIMIT 20`
      )
      .all(user.id) as typeof rows;
  }

  const recentWork = rows.map((r) => {
    const mapped = mapActivityToModuleId(r.module, r.action, user.role);
    return {
      id: r.id,
      action: r.action,
      entity: r.module,
      entity_id: r.entity_id,
      details: r.details,
      user_email: r.user_name,
      user_name: r.user_name,
      user_role: r.user_role,
      created_at: r.created_at,
      module_id: mapped.module_id,
      module_label: mapped.module_label,
    };
  });

  const durability = getStorageDurabilitySummary();

  return {
    last_module: stateRow?.last_module || null,
    last_visited_at: stateRow?.last_visited_at || null,
    recent_work: recentWork,
    storage_status: isAdmin
      ? durability
      : {
          wal_checkpointed_at: durability.wal_checkpointed_at,
          total_verified_backups: durability.total_verified_backups,
          latest_backup_at: durability.latest_backup?.created_at || null,
          local_status: durability.latest_backup?.local_status || 'verified',
        },
  };
}

financeDocsRouter.get('/work/recent', requireAuth, (req: AuthedRequest, res) => {
  res.json(buildUserRecentWork(req.user!));
});

financeDocsRouter.post('/work/state', requireAuth, (req: AuthedRequest, res) => {
  const rawModule = String(req.body?.last_module || '').trim();
  if (!/^[a-z0-9-]{2,48}$/.test(rawModule)) {
    res.status(400).json({ error: 'Invalid module identifier' });
    return;
  }
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_work_state (user_id, last_module, last_visited_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       last_module = excluded.last_module,
       last_visited_at = excluded.last_visited_at,
       updated_at = excluded.updated_at`
  ).run(req.user!.id, rawModule, nowIso, nowIso);
  checkpointDatabase();
  res.json({ ok: true, last_module: rawModule, last_visited_at: nowIso });
});

