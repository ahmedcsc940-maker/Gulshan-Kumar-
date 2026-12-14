import path from 'path';
import multer from 'multer';
import { Type } from '@google/genai';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessWorker,
  canAccessWorkerRow,
  canViewFullBankDetails,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { DEFAULT_GEMINI_MODEL, extractGeminiErrorDetails, getGeminiClient } from '../geminiClient.ts';

function workOrderScopeSql(req: AuthedRequest, contractCol: string): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const clause = buildWorkOrderScopeSql(req.user!, contractCol, params);
  return { clause, params };
}
import { savePrivateFile } from '../fileStorage.ts';
import {
  decryptBankSecret,
  encryptBankSecret,
  extractAccountLast4,
  hashBankAccountNumber,
  isValidAccountNumber,
  isValidIfscCode,
  isValidUpiId,
  maskAccountNumber,
  maskUpiId,
  normalizeAccountNumber,
  normalizeIfscCode,
  normalizeUpiId,
} from '../bankCrypto.ts';
import { lookupIfscDetails } from '../ifscLookup.ts';
import {
  commitSmartBankSelectedRows,
  detectSmartBankAccountsFromFile,
  listSmartBankImportHistory,
  matchAndValidateSmartBankRows,
  type SmartBankCommitRowInput,
  type SmartBankRecheckInputRow,
} from '../smartBankAutoFill.ts';

export const workerBankAccountsRouter = Router();

// ==================== IFSC AUTO-DETECT (BANK & BRANCH) ====================
workerBankAccountsRouter.get('/worker-bank-accounts/ifsc/:code', requireAuth, async (req: AuthedRequest, res: Response) => {
  const rawCode = String(req.params.code || '').trim();
  const result = await lookupIfscDetails(rawCode);
  if (!isValidIfscCode(result.ifsc_code)) {
    res.status(400).json({
      ok: false,
      error: 'Invalid IFSC format. Must be 11 characters (e.g. SBIN0001234).',
      ...result,
    });
    return;
  }
  res.json({ ok: true, ...result });
});

const ALLOWED_PROOF_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_PROOF_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/octet-stream',
  '',
]);

function isValidProofFile(buf: Buffer | undefined, ext: string): boolean {
  if (!buf || buf.length < 4) return false;
  if (ext === '.pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function proofMimeForExt(ext: string): string {
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

const bankProofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max for Passbook / Cancelled Cheque
    files: 1,
  },
});

interface WorkerBankRow {
  id: number;
  record_code?: string;
  worker_id: number;
  location_id: number;
  designation?: string;
  bank_name: string;
  account_holder_name: string;
  account_number_enc: string;
  account_number_masked: string;
  account_last4: string;
  account_number_hash: string;
  ifsc_code: string;
  branch_name: string;
  upi_id_enc: string;
  upi_id_masked: string;
  proof_file_id: string | null;
  account_status?: 'Active' | 'Inactive';
  verification_status: 'Pending' | 'Verified' | 'Rejected';
  verification_remarks: string;
  verified_by: number | null;
  verified_at: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  is_deleted: number;
}

function buildMaskedSnapshot(row: Partial<WorkerBankRow>): Record<string, string | null> {
  return {
    record_code: row.record_code || '',
    designation: row.designation || 'Worker',
    bank_name: row.bank_name || '',
    account_holder_name: row.account_holder_name || '',
    account_number_masked: row.account_number_masked || '',
    ifsc_code: row.ifsc_code || '',
    branch_name: row.branch_name || '',
    upi_id_masked: row.upi_id_masked || '',
    proof_file_id: row.proof_file_id || null,
    account_status: row.account_status || 'Active',
    verification_status: row.verification_status || 'Pending',
    verification_remarks: row.verification_remarks || '',
  };
}

function sanitizeBankResponse<T extends Record<string, unknown>>(
  row: T,
  includeFull = false
): Omit<T, 'account_number_enc' | 'upi_id_enc' | 'account_number_hash'> & {
  account_number_full?: string;
  upi_id_full?: string;
} {
  const { account_number_enc, upi_id_enc, account_number_hash: _h, ...safe } = row;
  if (!includeFull) {
    return safe;
  }
  const decryptedAcct =
    typeof account_number_enc === 'string' && account_number_enc.trim()
      ? decryptBankSecret(account_number_enc)
      : '';
  const decryptedUpi =
    typeof upi_id_enc === 'string' && upi_id_enc.trim()
      ? decryptBankSecret(upi_id_enc)
      : '';
  return {
    ...safe,
    ...(decryptedAcct ? { account_number_full: decryptedAcct } : {}),
    ...(decryptedUpi ? { upi_id_full: decryptedUpi } : {}),
  };
}

/**
 * Non-destructive backfill: if existing workers already have legacy plaintext bank_account_number
 * on the workers table and no worker_bank_accounts row yet, migrate them into encrypted storage
 * with status 'Pending' without deleting or modifying any existing worker rows.
 */
function ensureLegacyWorkerBankBackfill(): void {
  const legacyWorkers = db
    .prepare(
      `SELECT w.id, w.name, w.location_id, w.bank_account_number, w.bank_ifsc, w.bank_name
       FROM workers w
       LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id
       WHERE COALESCE(w.is_deleted, 0) = 0
         AND wba.id IS NULL
         AND TRIM(COALESCE(w.bank_account_number, '')) != ''
         AND w.bank_account_number NOT LIKE 'XXXX%'`
    )
    .all() as Array<{
    id: number;
    name: string;
    location_id: number;
    bank_account_number: string;
    bank_ifsc: string;
    bank_name: string;
  }>;

  if (legacyWorkers.length === 0) return;

  const insertBank = db.prepare(
    `INSERT OR IGNORE INTO worker_bank_accounts (
      worker_id, location_id, bank_name, account_holder_name,
      account_number_enc, account_number_masked, account_last4, account_number_hash,
      ifsc_code, branch_name, upi_id_enc, upi_id_masked,
      verification_status, verification_remarks, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', 'Pending', 'Migrated from existing worker profile — pending verification', datetime('now'), datetime('now'))`
  );

  const insertAudit = db.prepare(
    `INSERT INTO worker_bank_account_audit (
      bank_account_id, worker_id, location_id, action,
      previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
      actor_id, actor_name, actor_role
    ) VALUES (?, ?, ?, 'CREATED', '{}', ?, 'legacy_migration', 'Encrypted migration from existing worker profile', NULL, 'System Migration', 'system')`
  );

  db.transaction(() => {
    for (const w of legacyWorkers) {
      const cleanAcct = normalizeAccountNumber(w.bank_account_number);
      if (!cleanAcct || cleanAcct.length < 4) continue;
      const hash = hashBankAccountNumber(cleanAcct);
      const dup = db
        .prepare(`SELECT id FROM worker_bank_accounts WHERE account_number_hash = ? AND is_deleted = 0 LIMIT 1`)
        .get(hash);
      if (dup) continue; // preserve existing record safely without failing startup

      const enc = encryptBankSecret(cleanAcct);
      const masked = maskAccountNumber(cleanAcct);
      const last4 = extractAccountLast4(cleanAcct);
      const ifsc = normalizeIfscCode(w.bank_ifsc || '');
      const bankName = String(w.bank_name || '').trim() || 'Not Specified';

      const info = insertBank.run(
        w.id,
        w.location_id,
        bankName,
        w.name,
        enc,
        masked,
        last4,
        hash,
        ifsc
      );
      if (info.changes > 0) {
        const bankId = Number(info.lastInsertRowid);
        insertAudit.run(
          bankId,
          w.id,
          w.location_id,
          JSON.stringify({
            bank_name: bankName,
            account_holder_name: w.name,
            account_number_masked: masked,
            ifsc_code: ifsc,
            branch_name: '',
            upi_id_masked: '',
            verification_status: 'Pending',
          })
        );
      }
    }
  })();
}

// ================= LIST ALL WORKER BANK ACCOUNTS (ROLE-SCOPED) =================

workerBankAccountsRouter.get(
  '/worker-bank-accounts',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot access Admin/Manager Bank Account Details.' });
      return;
    }
    try {
      ensureLegacyWorkerBankBackfill();
    } catch {
      // non-fatal backfill guard
    }

    const scope = workOrderScopeSql(req, 'w.contract_id');
    const params: unknown[] = [...scope.params];
    let extra = '';

    if (req.query.location_id) {
      extra += ' AND w.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      extra += ' AND w.contract_id = ?';
      params.push(Number(req.query.contract_id));
    }

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    if (statusFilter === 'Missing') {
      extra += ' AND wba.id IS NULL';
    } else if (['Pending', 'Verified', 'Rejected'].includes(statusFilter)) {
      extra += ' AND wba.verification_status = ?';
      params.push(statusFilter);
    }

    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    if (search) {
      const like = `%${search}%`;
      extra += ` AND (
        LOWER(COALESCE(w.staff_code, '')) LIKE ?
        OR LOWER(w.name) LIKE ?
        OR LOWER(COALESCE(w.mobile, '')) LIKE ?
        OR LOWER(COALESCE(wba.record_code, '')) LIKE ?
        OR LOWER(COALESCE(wba.bank_name, '')) LIKE ?
        OR LOWER(COALESCE(wba.account_holder_name, '')) LIKE ?
        OR LOWER(COALESCE(wba.ifsc_code, '')) LIKE ?
        OR LOWER(COALESCE(wba.branch_name, '')) LIKE ?
        OR LOWER(COALESCE(wba.account_last4, '')) LIKE ?
      )`;
      params.push(like, like, like, like, like, like, like, like, like);
    }

    const rows = db
      .prepare(
        `SELECT
           w.id as worker_id,
           COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
           w.name as worker_name,
           w.mobile as worker_mobile,
           w.designation,
           w.work_type,
           w.is_active as worker_is_active,
           w.location_id,
           l.name as location_name,
           w.contract_id,
           c.work_order_number,
           wba.id as bank_account_id,
           COALESCE(NULLIF(wba.record_code, ''), CASE WHEN wba.id IS NOT NULL THEN 'BNK-' || printf('%04d', wba.id) ELSE '' END) as record_code,
           COALESCE(NULLIF(wba.designation, ''), NULLIF(w.designation, ''), 'Worker') as bank_designation,
           wba.bank_name,
           wba.account_holder_name,
           wba.account_number_enc,
           wba.account_number_masked,
           wba.account_last4,
           wba.ifsc_code,
           wba.branch_name,
           wba.upi_id_enc,
           wba.upi_id_masked,
           wba.proof_file_id,
           f.original_name as proof_file_name,
           f.mime_type as proof_file_mime,
           COALESCE(NULLIF(wba.account_status, ''), 'Active') as account_status,
           wba.verification_status,
           wba.verification_remarks,
           wba.verified_by,
           vu.full_name as verified_by_name,
           wba.verified_at,
           wba.created_at as bank_created_at,
           wba.updated_at as bank_updated_at,
           COALESCE(wba.row_version, 1) as row_version,
           uu.full_name as updated_by_name,
           (SELECT COUNT(*) FROM worker_bank_account_audit a WHERE a.worker_id = w.id) as audit_count
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id AND COALESCE(wba.is_deleted, 0) = 0
         LEFT JOIN files f ON f.id = wba.proof_file_id AND COALESCE(f.is_deleted, 0) = 0
         LEFT JOIN users vu ON vu.id = wba.verified_by
         LEFT JOIN users uu ON uu.id = wba.updated_by
         WHERE COALESCE(w.is_deleted, 0) = 0 AND ${scope.clause}${extra}
         ORDER BY
           CASE WHEN wba.id IS NULL THEN 1 ELSE 0 END ASC,
           CASE wba.verification_status WHEN 'Pending' THEN 0 WHEN 'Rejected' THEN 1 WHEN 'Verified' THEN 2 ELSE 3 END ASC,
           w.name ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const allowFull = canViewFullBankDetails(req.user!);
    const safeRows = rows.map((r) => sanitizeBankResponse(r, allowFull));

    // Compute unscoped-by-status summary counts for this user's location scope (respecting optional location_id)
    const statParams: unknown[] = [...scope.params];
    let statLocFilter = '';
    if (req.query.location_id) {
      statLocFilter = ' AND w.location_id = ?';
      statParams.push(Number(req.query.location_id));
    }
    const statRow = db
      .prepare(
        `SELECT
           COUNT(w.id) as total_workers,
           SUM(CASE WHEN wba.id IS NOT NULL THEN 1 ELSE 0 END) as with_bank_details,
           SUM(CASE WHEN wba.verification_status = 'Verified' THEN 1 ELSE 0 END) as verified,
           SUM(CASE WHEN wba.verification_status = 'Pending' THEN 1 ELSE 0 END) as pending,
           SUM(CASE WHEN wba.verification_status = 'Rejected' THEN 1 ELSE 0 END) as rejected,
           SUM(CASE WHEN wba.id IS NULL THEN 1 ELSE 0 END) as missing
         FROM workers w
         LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id AND COALESCE(wba.is_deleted, 0) = 0
         WHERE COALESCE(w.is_deleted, 0) = 0 AND ${scope.clause}${statLocFilter}`
      )
      .get(...statParams) as {
      total_workers: number;
      with_bank_details: number;
      verified: number;
      pending: number;
      rejected: number;
      missing: number;
    };

    res.json({
      records: safeRows,
      stats: {
        total_workers: Number(statRow?.total_workers || 0),
        with_bank_details: Number(statRow?.with_bank_details || 0),
        verified: Number(statRow?.verified || 0),
        pending: Number(statRow?.pending || 0),
        rejected: Number(statRow?.rejected || 0),
        missing: Number(statRow?.missing || 0),
      },
      permissions: {
        can_verify: req.user!.role === 'admin',
        can_view_full_account: allowFull,
        can_export_unmasked: allowFull,
      },
    });
  }
);

// ================= GET SINGLE WORKER BANK DETAILS + AUDIT HISTORY =================

workerBankAccountsRouter.get(
  '/worker-bank-accounts/worker/:workerId',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot view worker bank account details.' });
      return;
    }
    try {
      ensureLegacyWorkerBankBackfill();
    } catch {
      // non-fatal
    }

    const workerId = Number(req.params.workerId);
    if (!Number.isInteger(workerId) || workerId <= 0) {
      res.status(400).json({ error: 'Invalid worker ID' });
      return;
    }

    const worker = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.name, w.mobile, w.designation, w.work_type, w.location_id, w.contract_id,
                l.name as location_name, c.work_order_number
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.id = ? AND COALESCE(w.is_deleted, 0) = 0`
      )
      .get(workerId) as
      | {
          id: number;
          staff_code: string;
          name: string;
          mobile: string;
          designation: string;
          work_type: string;
          location_id: number;
          contract_id: number | null;
          location_name: string;
          work_order_number: string | null;
        }
      | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (!canAccessWorkerRow(req.user!, worker)) {
      res.status(403).json({ error: 'Not authorized to access workers outside your assigned work orders.' });
      return;
    }

    const bankRow = db
      .prepare(
        `SELECT wba.*,
                f.original_name as proof_file_name,
                f.mime_type as proof_file_mime,
                vu.full_name as verified_by_name,
                cu.full_name as created_by_name,
                uu.full_name as updated_by_name
         FROM worker_bank_accounts wba
         LEFT JOIN files f ON f.id = wba.proof_file_id AND COALESCE(f.is_deleted, 0) = 0
         LEFT JOIN users vu ON vu.id = wba.verified_by
         LEFT JOIN users cu ON cu.id = wba.created_by
         LEFT JOIN users uu ON uu.id = wba.updated_by
         WHERE wba.worker_id = ? AND COALESCE(wba.is_deleted, 0) = 0`
      )
      .get(workerId) as Record<string, unknown> | undefined;

    const allowFull = canViewFullBankDetails(req.user!);
    if (bankRow && allowFull) {
      try {
        db.prepare(
          `INSERT INTO worker_bank_account_audit (
            bank_account_id, worker_id, location_id, action,
            previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
            actor_id, actor_name, actor_role
          ) VALUES (?, ?, ?, 'VIEWED', '{}', ?, 'viewed_full_details', ?, ?, ?, ?)`
        ).run(
          Number(bankRow.id),
          workerId,
          worker.location_id,
          JSON.stringify(buildMaskedSnapshot(bankRow as unknown as Partial<WorkerBankRow>)),
          'Authorized user viewed full bank details for payment/account management',
          req.user!.id,
          req.user!.full_name,
          req.user!.role
        );
        logActivity(
          req.user,
          'WORKER_BANK_VIEWED',
          'Worker Bank Accounts',
          Number(bankRow.id),
          `Viewed worker #${workerId} bank details (${String(bankRow.account_number_masked || '')})`
        );
      } catch {
        // non-blocking audit
      }
    }

    const auditHistory = db
      .prepare(
        `SELECT id, bank_account_id, worker_id, location_id, action,
                previous_snapshot_json, new_snapshot_json, changed_fields,
                remarks, actor_id, actor_name, actor_role, created_at
         FROM worker_bank_account_audit
         WHERE worker_id = ?
         ORDER BY id DESC
         LIMIT 100`
      )
      .all(workerId);

    res.json({
      worker,
      bank_account: bankRow ? sanitizeBankResponse(bankRow, allowFull) : null,
      audit_history: auditHistory,
      permissions: {
        can_verify: req.user!.role === 'admin',
        can_view_full_account: allowFull,
        can_edit: true,
      },
    });
  }
);

// ================= CREATE OR UPDATE WORKER BANK ACCOUNT DETAILS =================

workerBankAccountsRouter.post(
  '/worker-bank-accounts/worker/:workerId',
  requireAuth,
  requireRole('admin', 'manager'),
  bankProofUpload.single('proof_file'),
  async (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot modify bank account details.' });
      return;
    }
    const workerId = Number(req.params.workerId);
    if (!Number.isInteger(workerId) || workerId <= 0) {
      res.status(400).json({ error: 'Invalid worker ID' });
      return;
    }

    const worker = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.name, w.location_id, w.contract_id, l.name as location_name, c.work_order_number
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.id = ? AND COALESCE(w.is_deleted, 0) = 0`
      )
      .get(workerId) as
      | {
          id: number;
          staff_code: string;
          name: string;
          location_id: number;
          contract_id: number | null;
          location_name: string;
          work_order_number: string | null;
        }
      | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (!canAccessWorkerRow(req.user!, worker)) {
      res.status(403).json({ error: 'Not authorized to manage bank details for workers outside your assigned work orders.' });
      return;
    }

    const insertOnlyRaw = String(req.body?.insert_only || '').trim().toLowerCase();
    const isInsertOnly = insertOnlyRaw === 'true' || insertOnlyRaw === '1' || insertOnlyRaw === 'yes';

    if (isInsertOnly) {
      const anyExistingForWorker = db
        .prepare(
          `SELECT id, COALESCE(NULLIF(record_code, ''), 'BNK-' || printf('%04d', id)) as record_code,
                  account_number_masked, account_number_hash, COALESCE(is_deleted, 0) as is_deleted
           FROM worker_bank_accounts
           WHERE worker_id = ?
           LIMIT 1`
        )
        .get(workerId) as
        | { id: number; record_code: string; account_number_masked: string; account_number_hash: string; is_deleted: number }
        | undefined;

      if (anyExistingForWorker) {
        const incomingAcct = normalizeAccountNumber(req.body?.account_number || '');
        const incomingHash = incomingAcct ? hashBankAccountNumber(incomingAcct) : '';
        if (anyExistingForWorker.is_deleted === 0 && incomingHash && incomingHash === anyExistingForWorker.account_number_hash) {
          res.status(409).json({
            code: 'EXISTING_DUPLICATE',
            error: `Skipped safely: ${worker.name} (${worker.staff_code}) already has this exact bank account saved (${anyExistingForWorker.record_code} / ${anyExistingForWorker.account_number_masked}). Existing data was NOT modified.`,
          });
          return;
        }
        res.status(409).json({
          code: 'MANUAL_REVIEW',
          error:
            anyExistingForWorker.is_deleted === 0
              ? `Existing record protected: ${worker.name} (${worker.staff_code}) already has bank account ${anyExistingForWorker.record_code} (${anyExistingForWorker.account_number_masked}). Passbook import is INSERT-only and will NOT overwrite existing records. Open the worker's Bank Details editor if an intentional manual update is needed.`
              : `Existing record protected: ${worker.name} (${worker.staff_code}) has an archived bank account record (${anyExistingForWorker.record_code}). Passbook import is INSERT-only — please review manually.`,
        });
        return;
      }
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(workerId) as WorkerBankRow | undefined;

    let bankName = String(req.body?.bank_name || '').trim();
    const accountHolderName = String(req.body?.account_holder_name || '').trim();
    const rawAccountNumber = normalizeAccountNumber(req.body?.account_number || '');
    const rawConfirmAccountNumber = normalizeAccountNumber(req.body?.confirm_account_number || '');
    const ifscCode = normalizeIfscCode(req.body?.ifsc_code || '');
    let branchName = String(req.body?.branch_name || '').trim();
    const rawUpiId = normalizeUpiId(req.body?.upi_id || '');
    const clearUpi = String(req.body?.clear_upi || '') === 'true';
    const changeRemarks = String(req.body?.remarks || '').trim().slice(0, 400);

    // Auto-fill missing branch or bank name from validated IFSC code before strict validation
    if (isValidIfscCode(ifscCode) && (!branchName || !bankName)) {
      const lookedUp = await lookupIfscDetails(ifscCode);
      if (!branchName && lookedUp.branch_name) branchName = lookedUp.branch_name.slice(0, 120);
      if (!bankName && lookedUp.bank_name) bankName = lookedUp.bank_name.slice(0, 120);
    }

    // Strict field validation
    if (!bankName || bankName.length > 120) {
      res.status(400).json({ error: 'Bank Name is required (maximum 120 characters).' });
      return;
    }
    if (!accountHolderName || accountHolderName.length > 120) {
      res.status(400).json({ error: 'Account Holder Name is required (maximum 120 characters).' });
      return;
    }
    if (!branchName || branchName.length > 120) {
      res.status(400).json({ error: 'Branch Name is required (maximum 120 characters).' });
      return;
    }
    if (!isValidIfscCode(ifscCode)) {
      res.status(400).json({
        error: 'Invalid IFSC Code. Must follow RBI 11-character format (e.g. SBIN0001234 — 4 letters, 0, then 6 alphanumeric characters).',
      });
      return;
    }
    if (rawUpiId && !isValidUpiId(rawUpiId)) {
      res.status(400).json({ error: 'Invalid UPI ID format (example: name@oksbi or mobile@ybl).' });
      return;
    }

    // Account Number & Confirm Account Number validation
    const isUpdatingAccountNumber = !existing || rawAccountNumber.length > 0;
    if (isUpdatingAccountNumber) {
      if (!isValidAccountNumber(rawAccountNumber)) {
        res.status(400).json({ error: 'Account Number must contain 9 to 18 numeric digits.' });
        return;
      }
      if (!rawConfirmAccountNumber || rawAccountNumber !== rawConfirmAccountNumber) {
        res.status(400).json({ error: 'Account Number and Confirm Account Number do not match.' });
        return;
      }
    }

    // Validate optional proof file (PDF / JPG / PNG only — verified by extension + file header magic bytes)
    if (req.file) {
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      const mime = String(req.file.mimetype || '').toLowerCase();
      if (!ALLOWED_PROOF_EXTS.has(ext) || !ALLOWED_PROOF_MIMES.has(mime) || !isValidProofFile(req.file.buffer, ext)) {
        res.status(400).json({ error: 'Bank Passbook / Cancelled Cheque must be a valid PDF, JPG, or PNG file.' });
        return;
      }
    }

    // Encrypt & hash sensitive data
    let accountNumberEnc = existing?.account_number_enc || '';
    let accountNumberMasked = existing?.account_number_masked || '';
    let accountLast4 = existing?.account_last4 || '';
    let accountNumberHash = existing?.account_number_hash || '';

    if (isUpdatingAccountNumber) {
      accountNumberHash = hashBankAccountNumber(rawAccountNumber);
      // Duplicate account prevention across all other workers
      const duplicate = db
        .prepare(
          `SELECT wba.worker_id, w.name as worker_name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code
           FROM worker_bank_accounts wba
           JOIN workers w ON w.id = wba.worker_id
           WHERE wba.account_number_hash = ?
             AND COALESCE(wba.is_deleted, 0) = 0
             AND wba.worker_id != ?
           LIMIT 1`
        )
        .get(accountNumberHash, workerId) as
        | { worker_id: number; worker_name: string; staff_code: string }
        | undefined;

      if (duplicate) {
        res.status(409).json({
          error: `Duplicate bank account detected: this account number is already registered to ${duplicate.worker_name} (${duplicate.staff_code}).`,
        });
        return;
      }

      accountNumberEnc = encryptBankSecret(rawAccountNumber);
      accountNumberMasked = maskAccountNumber(rawAccountNumber);
      accountLast4 = extractAccountLast4(rawAccountNumber);
    }

    let upiIdEnc = existing?.upi_id_enc || '';
    let upiIdMasked = existing?.upi_id_masked || '';
    if (clearUpi) {
      upiIdEnc = '';
      upiIdMasked = '';
    } else if (rawUpiId) {
      upiIdEnc = encryptBankSecret(rawUpiId);
      upiIdMasked = maskUpiId(rawUpiId);
    }

    // Save optional proof document into private vault
    let proofFileId = existing?.proof_file_id || null;
    if (req.file) {
      try {
        const saved = savePrivateFile({
          file: req.file,
          module: 'worker_document',
          uploadedBy: req.user!.id,
          locationId: worker.location_id,
          contractId: worker.contract_id,
          locationLabel: worker.location_name,
          workOrderNumber: worker.work_order_number || '',
          workerId: worker.id,
        });
        proofFileId = saved.id;
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store bank proof document' });
        return;
      }
    }

    // Compute changed fields for audit history
    const changedFields: string[] = [];
    if (!existing) {
      changedFields.push('bank_name', 'account_holder_name', 'account_number', 'ifsc_code', 'branch_name');
      if (upiIdMasked) changedFields.push('upi_id');
      if (proofFileId) changedFields.push('proof_file');
    } else {
      if (existing.bank_name !== bankName) changedFields.push('bank_name');
      if (existing.account_holder_name !== accountHolderName) changedFields.push('account_holder_name');
      if (isUpdatingAccountNumber && existing.account_number_hash !== accountNumberHash) changedFields.push('account_number');
      if (existing.ifsc_code !== ifscCode) changedFields.push('ifsc_code');
      if (existing.branch_name !== branchName) changedFields.push('branch_name');
      if (existing.upi_id_masked !== upiIdMasked || clearUpi) changedFields.push('upi_id');
      if (req.file) changedFields.push('proof_file');
    }

    // Any change to sensitive fields or any edit by a Manager requires fresh Admin verification
    const sensitiveChanged =
      !existing ||
      changedFields.includes('account_number') ||
      changedFields.includes('ifsc_code') ||
      changedFields.includes('account_holder_name') ||
      changedFields.includes('bank_name');

    let nextStatus: 'Pending' | 'Verified' | 'Rejected' = existing?.verification_status || 'Pending';
    let nextVerifiedBy = existing?.verified_by || null;
    let nextVerifiedAt = existing?.verified_at || null;
    let nextVerificationRemarks = existing?.verification_remarks || '';

    if (!existing || req.user!.role !== 'admin' || sensitiveChanged || existing.verification_status === 'Rejected') {
      nextStatus = 'Pending';
      nextVerifiedBy = null;
      nextVerifiedAt = null;
      if (existing?.verification_status === 'Rejected') {
        nextVerificationRemarks = 'Updated after rejection — awaiting Admin verification';
      } else if (!existing) {
        nextVerificationRemarks = '';
      } else if (sensitiveChanged) {
        nextVerificationRemarks = 'Sensitive bank details updated — re-verification required';
      }
    }

    const prevSnapshot = existing ? buildMaskedSnapshot(existing) : {};
    const nextSnapshot = buildMaskedSnapshot({
      bank_name: bankName,
      account_holder_name: accountHolderName,
      account_number_masked: accountNumberMasked,
      ifsc_code: ifscCode,
      branch_name: branchName,
      upi_id_masked: upiIdMasked,
      proof_file_id: proofFileId,
      verification_status: nextStatus,
      verification_remarks: nextVerificationRemarks,
    });

    const workerDesigRow = db.prepare(`SELECT designation FROM workers WHERE id = ?`).get(worker.id) as { designation?: string } | undefined;
    const nextDesignation =
      req.body?.designation !== undefined && String(req.body.designation).trim() !== ''
        ? String(req.body.designation).trim().slice(0, 60)
        : existing?.designation || workerDesigRow?.designation || 'Worker';
    const rawAccountStatus = String(req.body?.account_status || existing?.account_status || 'Active').trim();
    const nextAccountStatus: 'Active' | 'Inactive' = rawAccountStatus === 'Inactive' ? 'Inactive' : 'Active';

    let bankAccountId: number;
    try {
      bankAccountId = db.transaction(() => {
        if (existing) {
          db.prepare(
            `UPDATE worker_bank_accounts
             SET location_id = ?,
                 designation = ?,
                 account_status = ?,
                 bank_name = ?,
                 account_holder_name = ?,
                 account_number_enc = ?,
                 account_number_masked = ?,
                 account_last4 = ?,
                 account_number_hash = ?,
                 ifsc_code = ?,
                 branch_name = ?,
                 upi_id_enc = ?,
                 upi_id_masked = ?,
                 proof_file_id = ?,
                 verification_status = ?,
                 verification_remarks = ?,
                 verified_by = ?,
                 verified_at = ?,
                 updated_by = ?,
                 updated_at = datetime('now'),
                 row_version = COALESCE(row_version, 1) + 1
             WHERE id = ?`
          ).run(
            worker.location_id,
            nextDesignation,
            nextAccountStatus,
            bankName,
            accountHolderName,
            accountNumberEnc,
            accountNumberMasked,
            accountLast4,
            accountNumberHash,
            ifscCode,
            branchName,
            upiIdEnc,
            upiIdMasked,
            proofFileId,
            nextStatus,
            nextVerificationRemarks,
            nextVerifiedBy,
            nextVerifiedAt,
            req.user!.id,
            existing.id
          );
          bankAccountId = existing.id;
        } else {
          // Reactivate previously soft-deleted row for this worker_id to avoid UNIQUE(worker_id) crash
          const softDeleted = db
            .prepare(`SELECT id, record_code FROM worker_bank_accounts WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 1 LIMIT 1`)
            .get(worker.id) as { id: number; record_code?: string } | undefined;

          if (softDeleted) {
            const code = softDeleted.record_code || `BNK-${String(softDeleted.id).padStart(4, '0')}`;
            db.prepare(
              `UPDATE worker_bank_accounts
               SET location_id = ?,
                   record_code = ?,
                   designation = ?,
                   account_status = ?,
                   bank_name = ?,
                   account_holder_name = ?,
                   account_number_enc = ?,
                   account_number_masked = ?,
                   account_last4 = ?,
                   account_number_hash = ?,
                   ifsc_code = ?,
                   branch_name = ?,
                   upi_id_enc = ?,
                   upi_id_masked = ?,
                   proof_file_id = ?,
                   verification_status = ?,
                   verification_remarks = ?,
                   verified_by = NULL,
                   verified_at = NULL,
                   is_deleted = 0,
                   deleted_by = NULL,
                   deleted_at = NULL,
                   delete_reason = '',
                   updated_by = ?,
                   updated_at = datetime('now'),
                   row_version = COALESCE(row_version, 1) + 1
               WHERE id = ?`
            ).run(
              worker.location_id,
              code,
              nextDesignation,
              nextAccountStatus,
              bankName,
              accountHolderName,
              accountNumberEnc,
              accountNumberMasked,
              accountLast4,
              accountNumberHash,
              ifscCode,
              branchName,
              upiIdEnc,
              upiIdMasked,
              proofFileId,
              nextStatus,
              nextVerificationRemarks,
              req.user!.id,
              softDeleted.id
            );
            bankAccountId = softDeleted.id;
          } else {
            const info = db
              .prepare(
                `INSERT INTO worker_bank_accounts (
                  worker_id, location_id, designation, account_status, bank_name, account_holder_name,
                  account_number_enc, account_number_masked, account_last4, account_number_hash,
                  ifsc_code, branch_name, upi_id_enc, upi_id_masked, proof_file_id,
                  verification_status, verification_remarks, created_by, updated_by, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
              )
              .run(
                worker.id,
                worker.location_id,
                nextDesignation,
                nextAccountStatus,
                bankName,
                accountHolderName,
                accountNumberEnc,
                accountNumberMasked,
                accountLast4,
                accountNumberHash,
                ifscCode,
                branchName,
                upiIdEnc,
                upiIdMasked,
                proofFileId,
                nextStatus,
                nextVerificationRemarks,
                req.user!.id,
                req.user!.id
              );
            bankAccountId = Number(info.lastInsertRowid);
            const generatedCode = `BNK-${String(bankAccountId).padStart(4, '0')}`;
            db.prepare(`UPDATE worker_bank_accounts SET record_code = ? WHERE id = ?`).run(
              generatedCode,
              bankAccountId
            );
          }
        }

        // Link proof document into worker_documents for unified document vault visibility
        if (req.file && proofFileId) {
          db.prepare(
            `INSERT INTO worker_documents (
              worker_id, document_type, document_number, file_id, upload_date, verification_status, remarks, uploaded_by
            ) VALUES (?, 'Bank Passbook', ?, ?, date('now'), ?, ?, ?)`
          ).run(
            worker.id,
            accountNumberMasked,
            proofFileId,
            nextStatus,
            `Uploaded via Worker Bank Account Details (${bankName}, ${ifscCode})`,
            req.user!.id
          );
        }

        // Keep legacy workers bank summary columns synced strictly with MASKED account number (skip during INSERT-only import)
        if (!isInsertOnly) {
          db.prepare(
            `UPDATE workers
             SET bank_name = ?, bank_ifsc = ?, bank_account_number = ?, updated_by = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(bankName, ifscCode, accountNumberMasked, req.user!.id, worker.id);
        }

        // Immutable audit history entry (masked snapshots only)
        db.prepare(
          `INSERT INTO worker_bank_account_audit (
            bank_account_id, worker_id, location_id, action,
            previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
            actor_id, actor_name, actor_role
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          bankAccountId,
          worker.id,
          worker.location_id,
          existing ? 'UPDATED' : 'CREATED',
          JSON.stringify(prevSnapshot),
          JSON.stringify(nextSnapshot),
          changedFields.join(', ') || 'no_field_change',
          changeRemarks || (existing ? 'Updated worker bank details' : 'Added worker bank account details'),
          req.user!.id,
          req.user!.full_name,
          req.user!.role
        );

        return bankAccountId;
      })();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save bank account details';
      if (msg.includes('UNIQUE constraint failed') && msg.includes('account_number_hash')) {
        res.status(409).json({ error: 'Duplicate bank account detected: this account number is already registered.' });
        return;
      }
      res.status(500).json({ error: msg });
      return;
    }

    checkpointDatabase();
    logActivity(
      req.user,
      existing ? 'WORKER_BANK_UPDATED' : 'WORKER_BANK_CREATED',
      'Worker Bank Accounts',
      bankAccountId,
      `${existing ? 'Updated' : 'Added'} bank account (${bankName} / ${accountNumberMasked} / ${ifscCode}) for ${worker.name} (${worker.staff_code})`
    );

    const savedRow = db
      .prepare(
        `SELECT wba.*, f.original_name as proof_file_name, f.mime_type as proof_file_mime,
                vu.full_name as verified_by_name, uu.full_name as updated_by_name
         FROM worker_bank_accounts wba
         LEFT JOIN files f ON f.id = wba.proof_file_id AND COALESCE(f.is_deleted, 0) = 0
         LEFT JOIN users vu ON vu.id = wba.verified_by
         LEFT JOIN users uu ON uu.id = wba.updated_by
         WHERE wba.id = ?`
      )
      .get(bankAccountId) as Record<string, unknown>;

    res.status(existing ? 200 : 201).json({
      bank_account: sanitizeBankResponse(savedRow),
      created: !existing,
    });
  }
);

// ================= ADMIN VERIFY / REJECT WORKER BANK ACCOUNT =================

workerBankAccountsRouter.patch(
  '/worker-bank-accounts/:id/verify',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account record ID' });
      return;
    }

    const status = String(req.body?.status || '').trim() as 'Pending' | 'Verified' | 'Rejected';
    const remarks = String(req.body?.remarks || '').trim().slice(0, 400);

    if (!['Pending', 'Verified', 'Rejected'].includes(status)) {
      res.status(400).json({ error: 'Verification status must be Pending, Verified, or Rejected.' });
      return;
    }
    if (status === 'Rejected' && remarks.length < 3) {
      res.status(400).json({ error: 'Please provide a rejection reason (at least 3 characters).' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT wba.*, w.name as worker_name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code
         FROM worker_bank_accounts wba
         JOIN workers w ON w.id = wba.worker_id
         WHERE wba.id = ? AND COALESCE(wba.is_deleted, 0) = 0`
      )
      .get(id) as (WorkerBankRow & { worker_name: string; staff_code: string }) | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Bank account record not found' });
      return;
    }

    const prevSnapshot = buildMaskedSnapshot(existing);
    const nextSnapshot = buildMaskedSnapshot({
      ...existing,
      verification_status: status,
      verification_remarks: remarks,
    });

    const auditAction =
      status === 'Verified' ? 'VERIFIED' : status === 'Rejected' ? 'REJECTED' : 'STATUS_RESET';

    db.transaction(() => {
      db.prepare(
        `UPDATE worker_bank_accounts
         SET verification_status = ?,
             verification_remarks = ?,
             verified_by = ?,
             verified_at = CASE WHEN ? IN ('Verified', 'Rejected') THEN datetime('now') ELSE NULL END,
             updated_by = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        status,
        remarks,
        status === 'Pending' ? null : req.user!.id,
        status,
        req.user!.id,
        id
      );

      db.prepare(
        `INSERT INTO worker_bank_account_audit (
          bank_account_id, worker_id, location_id, action,
          previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
          actor_id, actor_name, actor_role
        ) VALUES (?, ?, ?, ?, ?, ?, 'verification_status', ?, ?, ?, ?)`
      ).run(
        existing.id,
        existing.worker_id,
        existing.location_id,
        auditAction,
        JSON.stringify(prevSnapshot),
        JSON.stringify(nextSnapshot),
        remarks || `Admin set verification status to ${status}`,
        req.user!.id,
        req.user!.full_name,
        req.user!.role
      );
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      `WORKER_BANK_${auditAction}`,
      'Worker Bank Accounts',
      existing.id,
      `Admin marked bank account (${existing.account_number_masked}) for ${existing.worker_name} (${existing.staff_code}) as ${status}${remarks ? `: ${remarks}` : ''}`
    );

    res.json({ ok: true, verification_status: status });
  }
);

// ================= AUDIT HISTORY FOR A BANK ACCOUNT =================

workerBankAccountsRouter.get(
  '/worker-bank-accounts/:id/audit',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account ID' });
      return;
    }

    const bankRow = db
      .prepare(`SELECT id, worker_id, location_id FROM worker_bank_accounts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as { id: number; worker_id: number; location_id: number } | undefined;

    if (!bankRow) {
      res.status(404).json({ error: 'Bank account record not found' });
      return;
    }
    if (!canAccessWorker(req.user!, bankRow.worker_id)) {
      res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders.' });
      return;
    }

    const audit = db
      .prepare(
        `SELECT * FROM worker_bank_account_audit
         WHERE bank_account_id = ?
         ORDER BY id DESC
         LIMIT 150`
      )
      .all(id);

    res.json({ audit });
  }
);

// ================= ROLE-SCOPED EXCEL EXPORT DATA =================

workerBankAccountsRouter.get(
  '/worker-bank-accounts/export-data',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot export bank account details.' });
      return;
    }
    try {
      ensureLegacyWorkerBankBackfill();
    } catch {
      // non-fatal
    }

    const scope = workOrderScopeSql(req, 'w.contract_id');
    const params: unknown[] = [...scope.params];
    let extra = '';

    if (req.query.location_id) {
      extra += ' AND w.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      extra += ' AND w.contract_id = ?';
      params.push(Number(req.query.contract_id));
    }

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    if (['Pending', 'Verified', 'Rejected'].includes(statusFilter)) {
      extra += ' AND wba.verification_status = ?';
      params.push(statusFilter);
    }

    // Strict RBAC: ONLY Admin or explicitly Admin-authorized payment staff can request unmasked export
    const requestedUnmasked = String(req.query.include_unmasked || '') === '1';
    if (requestedUnmasked && !canViewFullBankDetails(req.user!)) {
      res.status(403).json({ error: 'Access denied: You are not authorized to export unmasked bank account numbers.' });
      return;
    }
    const includeUnmasked = requestedUnmasked && canViewFullBankDetails(req.user!);

    const rows = db
      .prepare(
        `SELECT
           wba.id as bank_account_id,
           w.id as worker_id,
           COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
           w.name as worker_name,
           w.mobile as worker_mobile,
           w.designation,
           w.work_type,
           l.name as location_name,
           c.work_order_number,
           wba.bank_name,
           wba.account_holder_name,
           wba.account_number_enc,
           wba.account_number_masked,
           wba.ifsc_code,
           wba.branch_name,
           wba.upi_id_enc,
           wba.upi_id_masked,
           wba.verification_status,
           wba.verification_remarks,
           vu.full_name as verified_by_name,
           wba.verified_at,
           wba.updated_at
         FROM worker_bank_accounts wba
         JOIN workers w ON w.id = wba.worker_id
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         LEFT JOIN users vu ON vu.id = wba.verified_by
         WHERE COALESCE(w.is_deleted, 0) = 0
           AND COALESCE(wba.is_deleted, 0) = 0
           AND ${scope.clause}${extra}
         ORDER BY l.name ASC, w.name ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const exportRows = rows.map((r) => {
      const accountDisplay = includeUnmasked
        ? decryptBankSecret(String(r.account_number_enc || '')) || String(r.account_number_masked || '')
        : String(r.account_number_masked || '');
      const upiDisplay = includeUnmasked
        ? decryptBankSecret(String(r.upi_id_enc || '')) || String(r.upi_id_masked || '')
        : String(r.upi_id_masked || '');

      return {
        staff_code: String(r.staff_code || ''),
        worker_name: String(r.worker_name || ''),
        worker_mobile: String(r.worker_mobile || ''),
        designation: String(r.designation || r.work_type || ''),
        location_name: String(r.location_name || ''),
        work_order_number: String(r.work_order_number || ''),
        bank_name: String(r.bank_name || ''),
        account_holder_name: String(r.account_holder_name || ''),
        account_number: accountDisplay,
        ifsc_code: String(r.ifsc_code || ''),
        branch_name: String(r.branch_name || ''),
        upi_id: upiDisplay,
        verification_status: String(r.verification_status || 'Pending'),
        verified_by_name: String(r.verified_by_name || ''),
        verified_at: String(r.verified_at || ''),
        verification_remarks: String(r.verification_remarks || ''),
      };
    });

    logActivity(
      req.user,
      'WORKER_BANK_EXPORTED',
      'Worker Bank Accounts',
      undefined,
      `Exported ${exportRows.length} worker bank account record(s) (${includeUnmasked ? 'Admin Unmasked NEFT' : 'Masked'})`
    );

    res.json({
      rows: exportRows,
      masked: !includeUnmasked,
      exported_at: new Date().toISOString(),
    });
  }
);

// ================= ADMIN: ACTIVATE / DEACTIVATE BANK ACCOUNT =================

workerBankAccountsRouter.patch(
  '/worker-bank-accounts/:id/status',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const accountStatus = String(req.body?.account_status || '').trim() as 'Active' | 'Inactive';
    const remarks = String(req.body?.remarks || '').trim().slice(0, 300);

    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account record ID' });
      return;
    }
    if (!['Active', 'Inactive'].includes(accountStatus)) {
      res.status(400).json({ error: 'Account status must be Active or Inactive.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as WorkerBankRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Bank account record not found.' });
      return;
    }

    const prevSnap = buildMaskedSnapshot(existing);
    const nextSnap = buildMaskedSnapshot({ ...existing, account_status: accountStatus });

    db.transaction(() => {
      db.prepare(
        `UPDATE worker_bank_accounts SET account_status = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(accountStatus, req.user!.id, id);

      db.prepare(
        `INSERT INTO worker_bank_account_audit (
          bank_account_id, worker_id, location_id, action,
          previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
          actor_id, actor_name, actor_role
        ) VALUES (?, ?, ?, ?, ?, ?, 'account_status', ?, ?, ?, ?)`
      ).run(
        existing.id,
        existing.worker_id,
        existing.location_id,
        accountStatus === 'Active' ? 'ACTIVATED' : 'DEACTIVATED',
        JSON.stringify(prevSnap),
        JSON.stringify(nextSnap),
        remarks || `Admin set bank account status to ${accountStatus}`,
        req.user!.id,
        req.user!.full_name,
        req.user!.role
      );
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      accountStatus === 'Active' ? 'WORKER_BANK_ACTIVATED' : 'WORKER_BANK_DEACTIVATED',
      'Worker Bank Accounts',
      id,
      `Set bank account ${existing.record_code || `#${id}`} (${existing.account_number_masked}) to ${accountStatus}`
    );
    res.json({ ok: true, account_status: accountStatus });
  }
);

// ================= AUTHORIZED: AUDIT COPY FULL ACCOUNT NUMBER (NEVER LOGS RAW NUMBER) =================

workerBankAccountsRouter.post(
  '/worker-bank-accounts/:id/audit-copy',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!canViewFullBankDetails(req.user!)) {
      res.status(403).json({ error: 'Access denied: You are not authorized to access or copy full bank account numbers.' });
      return;
    }

    const id = Number(req.params.id);
    const context = String(req.body?.context || 'Bank Account Details').trim().slice(0, 120);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account record ID' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as WorkerBankRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Bank account record not found.' });
      return;
    }
    if (!canAccessWorker(req.user!, existing.worker_id)) {
      res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders.' });
      return;
    }

    // Never store raw account numbers inside audit or activity logs!
    db.prepare(
      `INSERT INTO worker_bank_account_audit (
        bank_account_id, worker_id, location_id, action,
        previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
        actor_id, actor_name, actor_role
      ) VALUES (?, ?, ?, 'COPIED', '{}', ?, 'copied_account_number', ?, ?, ?, ?)`
    ).run(
      existing.id,
      existing.worker_id,
      existing.location_id,
      JSON.stringify(buildMaskedSnapshot(existing)),
      `Copied full bank account number from ${context}`,
      req.user!.id,
      req.user!.full_name,
      req.user!.role
    );

    logActivity(
      req.user,
      'WORKER_BANK_COPIED',
      'Worker Bank Accounts',
      id,
      `Copied bank account ${existing.record_code || `#${id}`} (${existing.account_number_masked}) from ${context}`
    );

    res.json({ ok: true, audited_at: new Date().toISOString() });
  }
);

// ================= AUTHORIZED: VERIFIED REVEAL FULL ACCOUNT DETAILS (LOGGED) =================

workerBankAccountsRouter.post(
  '/worker-bank-accounts/:id/reveal',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!canViewFullBankDetails(req.user!)) {
      res.status(403).json({ error: 'Access denied: You are not authorized to view full bank account details.' });
      return;
    }
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim().slice(0, 300);

    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account record ID' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({ error: 'Please enter a brief audit reason (at least 3 characters) to reveal full bank details.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as WorkerBankRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Bank account record not found.' });
      return;
    }
    if (!canAccessWorker(req.user!, existing.worker_id)) {
      res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders.' });
      return;
    }

    const decryptedAccount = decryptBankSecret(existing.account_number_enc);
    const decryptedUpi = existing.upi_id_enc ? decryptBankSecret(existing.upi_id_enc) : '';

    // Never store decrypted plaintext inside audit table!
    db.prepare(
      `INSERT INTO worker_bank_account_audit (
        bank_account_id, worker_id, location_id, action,
        previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
        actor_id, actor_name, actor_role
      ) VALUES (?, ?, ?, 'REVEALED', '{}', ?, 'revealed_to_authorized_user', ?, ?, ?, ?)`
    ).run(
      existing.id,
      existing.worker_id,
      existing.location_id,
      JSON.stringify(buildMaskedSnapshot(existing)),
      `Authorized user revealed full bank details. Reason: ${reason}`,
      req.user!.id,
      req.user!.full_name,
      req.user!.role
    );

    checkpointDatabase();
    logActivity(
      req.user,
      'WORKER_BANK_REVEALED',
      'Worker Bank Accounts',
      id,
      `Revealed full details for ${existing.record_code || `#${id}`} (${existing.account_number_masked}). Reason: ${reason}`
    );

    res.json({
      account_number: decryptedAccount,
      upi_id: decryptedUpi,
      ifsc_code: existing.ifsc_code,
      revealed_at: new Date().toISOString(),
    });
  }
);

// ================= ADMIN: SOFT-REMOVE BANK ACCOUNT WITH CONFIRMATION =================

workerBankAccountsRouter.delete(
  '/worker-bank-accounts/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const reason = String(req.body?.reason || req.query.reason || '').trim().slice(0, 300);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid bank account record ID' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({ error: 'A removal reason (at least 3 characters) is required for audit compliance.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as WorkerBankRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Bank account record not found.' });
      return;
    }

    const prevSnap = buildMaskedSnapshot(existing);
    db.transaction(() => {
      db.prepare(
        `UPDATE worker_bank_accounts
         SET is_deleted = 1, account_status = 'Inactive', deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
         WHERE id = ?`
      ).run(req.user!.id, reason, id);

      db.prepare(
        `INSERT INTO worker_bank_account_audit (
          bank_account_id, worker_id, location_id, action,
          previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
          actor_id, actor_name, actor_role
        ) VALUES (?, ?, ?, 'REMOVED', ?, '{}', 'is_deleted', ?, ?, ?, ?)`
      ).run(
        existing.id,
        existing.worker_id,
        existing.location_id,
        JSON.stringify(prevSnap),
        `Removed by Admin. Reason: ${reason}`,
        req.user!.id,
        req.user!.full_name,
        req.user!.role
      );
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      'WORKER_BANK_REMOVED',
      'Worker Bank Accounts',
      id,
      `Admin removed bank account ${existing.record_code || `#${id}`} (${existing.account_number_masked}). Reason: ${reason}`
    );
    res.json({ ok: true });
  }
);

// ================= WORKER SELF-SERVICE: VIEW OWN MASKED BANK ACCOUNT =================

workerBankAccountsRouter.get(
  '/staff/my-bank-account',
  requireAuth,
  requireRole('staff'),
  (req: AuthedRequest, res: Response) => {
    const workerId = req.user!.worker_id;
    if (!workerId) {
      res.status(404).json({ error: 'No worker profile linked to this account.' });
      return;
    }

    const worker = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.name, w.designation, w.location_id, l.name as location_name
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         WHERE w.id = ? AND COALESCE(w.is_deleted, 0) = 0`
      )
      .get(workerId) as Record<string, unknown> | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker profile not found.' });
      return;
    }

    const bankRow = db
      .prepare(
        `SELECT wba.*, f.original_name as proof_file_name
         FROM worker_bank_accounts wba
         LEFT JOIN files f ON f.id = wba.proof_file_id AND COALESCE(f.is_deleted, 0) = 0
         WHERE wba.worker_id = ? AND COALESCE(wba.is_deleted, 0) = 0`
      )
      .get(workerId) as Record<string, unknown> | undefined;

    res.json({
      worker,
      // Worker is authorized to view their OWN full bank details (strictly scoped to req.user!.worker_id)
      bank_account: bankRow ? sanitizeBankResponse(bankRow, true) : null,
    });
  }
);

// ================= WORKER SELF-SERVICE: SUBMIT BANK UPDATE REQUEST (ALWAYS PENDING ADMIN APPROVAL) =================

workerBankAccountsRouter.post(
  '/staff/my-bank-account/request',
  requireAuth,
  requireRole('staff'),
  bankProofUpload.single('proof_file'),
  (req: AuthedRequest, res: Response) => {
    const workerId = req.user!.worker_id;
    if (!workerId) {
      res.status(404).json({ error: 'No worker profile linked to this account.' });
      return;
    }

    const worker = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.name, w.designation, w.location_id, w.contract_id, l.name as location_name
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         WHERE w.id = ? AND COALESCE(w.is_deleted, 0) = 0`
      )
      .get(workerId) as
      | {
          id: number;
          staff_code: string;
          name: string;
          designation: string;
          location_id: number;
          contract_id: number | null;
          location_name: string;
        }
      | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker profile not found.' });
      return;
    }

    const bankName = String(req.body?.bank_name || '').trim();
    const accountHolderName = String(req.body?.account_holder_name || '').trim();
    const rawAccountNumber = normalizeAccountNumber(req.body?.account_number || '');
    const rawConfirmAccountNumber = normalizeAccountNumber(req.body?.confirm_account_number || '');
    const ifscCode = normalizeIfscCode(req.body?.ifsc_code || '');
    const branchName = String(req.body?.branch_name || '').trim();
    const rawUpiId = normalizeUpiId(req.body?.upi_id || '');
    const remarks = String(req.body?.remarks || '').trim().slice(0, 300);

    if (!bankName || !accountHolderName || !branchName) {
      res.status(400).json({ error: 'Bank Name, Account Holder Name, and Branch Name are required.' });
      return;
    }
    if (!isValidIfscCode(ifscCode)) {
      res.status(400).json({ error: 'Invalid IFSC Code format (e.g. SBIN0001234).' });
      return;
    }
    if (!isValidAccountNumber(rawAccountNumber)) {
      res.status(400).json({ error: 'Account Number must contain 9 to 18 numeric digits.' });
      return;
    }
    if (rawAccountNumber !== rawConfirmAccountNumber) {
      res.status(400).json({ error: 'Account Number and Confirm Account Number do not match.' });
      return;
    }
    if (rawUpiId && !isValidUpiId(rawUpiId)) {
      res.status(400).json({ error: 'Invalid UPI ID format.' });
      return;
    }

    const acctHash = hashBankAccountNumber(rawAccountNumber);
    const dup = db
      .prepare(
        `SELECT worker_id FROM worker_bank_accounts
         WHERE account_number_hash = ? AND COALESCE(is_deleted, 0) = 0 AND worker_id != ? LIMIT 1`
      )
      .get(acctHash, workerId);
    if (dup) {
      res.status(409).json({ error: 'This bank account number is already registered to another employee.' });
      return;
    }

    let proofFileId: string | null = null;
    if (req.file) {
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      const mime = String(req.file.mimetype || '').toLowerCase();
      if (!ALLOWED_PROOF_EXTS.has(ext) || !ALLOWED_PROOF_MIMES.has(mime)) {
        res.status(400).json({ error: 'Bank Passbook / Cancelled Cheque must be PDF, JPG, or PNG.' });
        return;
      }
      const saved = savePrivateFile({
        file: req.file,
        module: 'worker_document',
        uploadedBy: req.user!.id,
        locationId: worker.location_id,
        contractId: worker.contract_id,
        locationLabel: worker.location_name,
        workerId: worker.id,
      });
      proofFileId = saved.id;
    }

    const existing = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(workerId) as WorkerBankRow | undefined;

    const acctEnc = encryptBankSecret(rawAccountNumber);
    const acctMasked = maskAccountNumber(rawAccountNumber);
    const acctLast4 = extractAccountLast4(rawAccountNumber);
    const upiEnc = rawUpiId ? encryptBankSecret(rawUpiId) : existing?.upi_id_enc || '';
    const upiMasked = rawUpiId ? maskUpiId(rawUpiId) : existing?.upi_id_masked || '';
    const finalProofId = proofFileId || existing?.proof_file_id || null;

    const prevSnap = existing ? buildMaskedSnapshot(existing) : {};
    const nextSnap = buildMaskedSnapshot({
      bank_name: bankName,
      account_holder_name: accountHolderName,
      account_number_masked: acctMasked,
      ifsc_code: ifscCode,
      branch_name: branchName,
      upi_id_masked: upiMasked,
      proof_file_id: finalProofId,
      account_status: existing?.account_status || 'Active',
      verification_status: 'Pending',
      verification_remarks: 'Worker submitted bank details change request — awaiting Admin verification',
    });

    const bankId = db.transaction(() => {
      let id: number;
      if (existing) {
        db.prepare(
          `UPDATE worker_bank_accounts
           SET bank_name = ?, account_holder_name = ?, account_number_enc = ?, account_number_masked = ?,
               account_last4 = ?, account_number_hash = ?, ifsc_code = ?, branch_name = ?,
               upi_id_enc = ?, upi_id_masked = ?, proof_file_id = ?,
               verification_status = 'Pending',
               verification_remarks = 'Worker submitted bank details change request — awaiting Admin verification',
               verified_by = NULL, verified_at = NULL, updated_by = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          bankName,
          accountHolderName,
          acctEnc,
          acctMasked,
          acctLast4,
          acctHash,
          ifscCode,
          branchName,
          upiEnc,
          upiMasked,
          finalProofId,
          req.user!.id,
          existing.id
        );
        id = existing.id;
      } else {
        const info = db
          .prepare(
            `INSERT INTO worker_bank_accounts (
              worker_id, location_id, designation, bank_name, account_holder_name,
              account_number_enc, account_number_masked, account_last4, account_number_hash,
              ifsc_code, branch_name, upi_id_enc, upi_id_masked, proof_file_id,
              account_status, verification_status, verification_remarks, created_by, updated_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', 'Pending', 'Worker submitted bank details — awaiting Admin verification', ?, ?, datetime('now'), datetime('now'))`
          )
          .run(
            worker.id,
            worker.location_id,
            worker.designation || 'Worker',
            bankName,
            accountHolderName,
            acctEnc,
            acctMasked,
            acctLast4,
            acctHash,
            ifscCode,
            branchName,
            upiEnc,
            upiMasked,
            finalProofId,
            req.user!.id,
            req.user!.id
          );
        id = Number(info.lastInsertRowid);
        db.prepare(`UPDATE worker_bank_accounts SET record_code = ? WHERE id = ?`).run(
          `BNK-${String(id).padStart(4, '0')}`,
          id
        );
      }

      db.prepare(
        `INSERT INTO worker_bank_account_audit (
          bank_account_id, worker_id, location_id, action,
          previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
          actor_id, actor_name, actor_role
        ) VALUES (?, ?, ?, 'WORKER_REQUESTED', ?, ?, 'worker_self_service_update', ?, ?, ?, ?)`
      ).run(
        id,
        worker.id,
        worker.location_id,
        JSON.stringify(prevSnap),
        JSON.stringify(nextSnap),
        remarks || 'Worker submitted bank account update for Admin approval',
        req.user!.id,
        req.user!.full_name,
        req.user!.role
      );

      return id;
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      'WORKER_BANK_CHANGE_REQUESTED',
      'Worker Bank Accounts',
      bankId,
      `Worker ${worker.name} (${worker.staff_code}) submitted bank update (${bankName} / ${acctMasked}) — Pending Admin approval`
    );

    const savedRow = db
      .prepare(`SELECT * FROM worker_bank_accounts WHERE id = ?`)
      .get(bankId) as Record<string, unknown>;
    res.status(200).json({
      bank_account: sanitizeBankResponse(savedRow),
      message: 'Bank account change request submitted. It will remain Pending until verified by an Administrator.',
    });
  }
);

// ================= AI AUTO-DETECT FROM BANK PASSBOOK / CANCELLED CHEQUE =================

function normalizeExtractedIfsc(raw: unknown): string {
  const cleaned = normalizeIfscCode(String(raw || ''));
  // Classic OCR confusion: 5th character of Indian IFSC is ALWAYS digit '0', often misread as letter 'O'
  if (cleaned.length === 11 && cleaned[4] === 'O') {
    const fixed = `${cleaned.slice(0, 4)}0${cleaned.slice(5)}`;
    if (isValidIfscCode(fixed)) return fixed;
  }
  return cleaned;
}

function normalizeNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\b(mr|mrs|ms|shri|smt|kumari|md|mohd|s\/o|d\/o|w\/o|c\/o|late)\b\.?/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

workerBankAccountsRouter.post(
  '/worker-bank-accounts/ai-extract-passbook',
  requireAuth,
  requireRole('admin', 'manager'),
  bankProofUpload.single('passbook_file'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot access Bank Account Details auto-detect.' });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please upload a Bank Passbook or Cancelled Cheque (PDF, JPG, PNG, or WebP).' });
      return;
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (!ALLOWED_PROOF_EXTS.has(ext) || !ALLOWED_PROOF_MIMES.has(mime) || !isValidProofFile(file.buffer, ext)) {
      res.status(400).json({ error: 'Invalid file format. Please upload a valid PDF, JPG, PNG, or WebP image.' });
      return;
    }

    const requestedWorkerId = req.body?.worker_id ? Number(req.body.worker_id) : null;
    if (requestedWorkerId) {
      const workerRow = db
        .prepare(`SELECT id, contract_id FROM workers WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
        .get(requestedWorkerId) as { id: number; contract_id: number | null } | undefined;
      if (!workerRow) {
        res.status(404).json({ error: 'Selected worker not found.' });
        return;
      }
      if (!canAccessWorkerRow(user, workerRow)) {
        res.status(403).json({ error: 'Not authorized to access this worker.' });
        return;
      }
    }

    try {
      const ai = getGeminiClient();
      const prompt = `You are an expert Indian Banking & HR Payroll document reader for M/s Gulshan Kumar.
Carefully inspect this uploaded Bank Passbook page, Cancelled Cheque, or Bank Account proof image/PDF.
Extract all clearly visible bank account details into strict JSON matching the schema.

STRICT RULES:
1. Never guess or fabricate missing digits. Leave any unreadable or absent field as "".
2. bank_name: Full official Indian bank name (e.g. "State Bank of India", "Punjab National Bank", "Bank of Baroda", "HDFC Bank", "ICICI Bank", "Canara Bank", "Union Bank of India", "Assam Gramin Vikash Bank", etc.).
3. account_holder_name: Exact full name of the account holder printed on the passbook/cheque (remove prefixes like "Mr.", "Shri", "Name:" unless part of the name).
4. account_number: Digits ONLY (9 to 18 digits). Do not include spaces, dashes, or CIF/Customer ID numbers — make sure you pick the Account Number (A/c No / Account No), NOT the CIF number or MICR number.
5. ifsc_code: Exact 11-character uppercase Indian IFSC code (4 letters + digit 0 + 6 alphanumeric characters, e.g. SBIN0001234).
6. branch_name: Branch name / city printed on the passbook or cheque (e.g. "Noonmati Refinery", "Guwahati Main", "Bongaigaon").
7. upi_id: Only if a UPI ID / VPA (like name@oksbi) is explicitly printed.
8. document_type: Classify into one of "Bank Passbook", "Cancelled Cheque", "Bank Statement", or "Other".
9. confidence: "high", "medium", or "low" based on clarity.
10. warnings: Short helpful warnings if photo is blurry, cropped, handwritten, joint account, or if IFSC/Account Number is partially obscured.`;

      const response = await ai.models.generateContent({
        model: DEFAULT_GEMINI_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: proofMimeForExt(ext),
                  data: file.buffer.toString('base64'),
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              document_type: { type: Type.STRING },
              bank_name: { type: Type.STRING },
              account_holder_name: { type: Type.STRING },
              account_number: { type: Type.STRING },
              ifsc_code: { type: Type.STRING },
              branch_name: { type: Type.STRING },
              upi_id: { type: Type.STRING },
              micr_code: { type: Type.STRING },
              cif_number: { type: Type.STRING },
              confidence: { type: Type.STRING },
              warnings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['document_type', 'bank_name', 'account_holder_name', 'account_number', 'ifsc_code', 'branch_name'],
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}') as Record<string, unknown>;
      const warnings: string[] = Array.isArray(parsed.warnings)
        ? parsed.warnings.map((w) => String(w || '').trim()).filter(Boolean)
        : [];

      const docType = String(parsed.document_type || 'Bank Passbook').trim() || 'Bank Passbook';
      let bankName = String(parsed.bank_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const accountHolderName = String(parsed.account_holder_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const accountNumber = normalizeAccountNumber(String(parsed.account_number || ''));
      const ifscCode = normalizeExtractedIfsc(parsed.ifsc_code);
      let branchName = String(parsed.branch_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const upiId = normalizeUpiId(String(parsed.upi_id || ''));
      const micrCode = String(parsed.micr_code || '').replace(/\D/g, '').slice(0, 9);
      const cifNumber = String(parsed.cif_number || '').replace(/\s+/g, '').trim().slice(0, 30);
      const confidence: 'high' | 'medium' | 'low' =
        parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'low'
          ? parsed.confidence
          : 'medium';

      // Auto-detect Branch Name (and Bank Name if missing) from validated IFSC code
      if (ifscCode && isValidIfscCode(ifscCode)) {
        const ifscInfo = await lookupIfscDetails(ifscCode);
        if (!branchName && ifscInfo.branch_name) {
          branchName = ifscInfo.branch_name.slice(0, 120);
        }
        if (!bankName && ifscInfo.bank_name) {
          bankName = ifscInfo.bank_name.slice(0, 120);
        }
      }

      if (accountNumber && !isValidAccountNumber(accountNumber)) {
        warnings.push(
          `Detected account number has ${accountNumber.length} digits (expected 9–18 digits) — please verify against the passbook.`
        );
      }
      if (ifscCode && !isValidIfscCode(ifscCode)) {
        warnings.push(
          `Detected IFSC "${ifscCode}" does not match standard 11-character RBI IFSC format — please verify.`
        );
      }

      // Duplicate account check across workers
      let duplicateAccount: { worker_id: number; worker_name: string; staff_code: string } | null = null;
      if (accountNumber && accountNumber.length >= 6) {
        const acctHash = hashBankAccountNumber(accountNumber);
        const dup = db
          .prepare(
            `SELECT wba.worker_id, w.name as worker_name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code
             FROM worker_bank_accounts wba
             JOIN workers w ON w.id = wba.worker_id
             WHERE wba.account_number_hash = ?
               AND COALESCE(wba.is_deleted, 0) = 0
               AND (? IS NULL OR wba.worker_id != ?)
             LIMIT 1`
          )
          .get(acctHash, requestedWorkerId, requestedWorkerId) as
          | { worker_id: number; worker_name: string; staff_code: string }
          | undefined;
        if (dup) {
          duplicateAccount = dup;
          warnings.push(
            `This account number is already linked to ${dup.worker_name} (${dup.staff_code}).`
          );
        }
      }

      // Smart worker suggestion matching inside user's Work Order scope (helpful when uploading directly in Bank Account Details)
      const suggestedWorkers: Array<{
        worker_id: number;
        staff_code: string;
        worker_name: string;
        location_name: string;
        has_bank_account: boolean;
        match_reason: string;
        score: number;
      }> = [];

      if (accountHolderName || duplicateAccount) {
        const scope = workOrderScopeSql(req, 'w.contract_id');
        const accessibleWorkers = db
          .prepare(
            `SELECT w.id as worker_id,
                    COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                    w.name as worker_name,
                    l.name as location_name,
                    CASE WHEN wba.id IS NOT NULL THEN 1 ELSE 0 END as has_bank_account
             FROM workers w
             JOIN locations l ON l.id = w.location_id
             LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id AND COALESCE(wba.is_deleted, 0) = 0
             WHERE COALESCE(w.is_deleted, 0) = 0
               AND ${scope.clause}`
          )
          .all(...scope.params) as Array<{
          worker_id: number;
          staff_code: string;
          worker_name: string;
          location_name: string;
          has_bank_account: number;
        }>;

        const targetTokens = normalizeNameTokens(accountHolderName);
        const targetLower = accountHolderName.toLowerCase().replace(/\s+/g, ' ').trim();

        for (const w of accessibleWorkers) {
          let score = 0;
          let matchReason = '';

          if (duplicateAccount && duplicateAccount.worker_id === w.worker_id) {
            score = 100;
            matchReason = 'Exact Bank Account Number match';
          } else if (targetLower) {
            const wLower = w.worker_name.toLowerCase().replace(/\s+/g, ' ').trim();
            if (wLower === targetLower) {
              score = 95;
              matchReason = 'Exact Name match';
            } else if (wLower.includes(targetLower) || targetLower.includes(wLower)) {
              score = 80;
              matchReason = 'Strong Name match';
            } else if (targetTokens.length > 0) {
              const wTokens = normalizeNameTokens(w.worker_name);
              const shared = targetTokens.filter((t) => wTokens.includes(t));
              if (shared.length > 0) {
                const ratio = shared.length / Math.max(targetTokens.length, wTokens.length);
                if (ratio >= 0.45 || shared.length >= 2) {
                  score = Math.round(50 + ratio * 35);
                  matchReason = `Matched name (${shared.join(', ')})`;
                }
              }
            }
          }

          if (score > 0) {
            suggestedWorkers.push({
              worker_id: w.worker_id,
              staff_code: w.staff_code,
              worker_name: w.worker_name,
              location_name: w.location_name,
              has_bank_account: w.has_bank_account === 1,
              match_reason: matchReason,
              score,
            });
          }
        }
        suggestedWorkers.sort((a, b) => b.score - a.score);
      }

      logActivity(
        user,
        'BANK_PASSBOOK_AI_SCANNED',
        'Worker Bank Accounts',
        requestedWorkerId ?? undefined,
        `AI scanned ${docType} (${file.originalname})${bankName ? ` — ${bankName}` : ''}${
          accountNumber ? ` (${maskAccountNumber(accountNumber)})` : ''
        }`
      );

      res.json({
        ok: true,
        extracted: {
          document_type: docType,
          bank_name: bankName,
          account_holder_name: accountHolderName,
          account_number: accountNumber,
          account_number_masked: accountNumber ? maskAccountNumber(accountNumber) : '',
          ifsc_code: ifscCode,
          branch_name: branchName,
          upi_id: upiId && isValidUpiId(upiId) ? upiId : '',
          micr_code: micrCode,
          cif_number: cifNumber,
          confidence,
        },
        duplicate_account: duplicateAccount,
        suggested_workers: suggestedWorkers.slice(0, 5),
        warnings,
      });
    } catch (err: unknown) {
      const details = extractGeminiErrorDetails(err);
      res.status(details.status).json({ error: details.message });
    }
  }
);

// ================= SMART BANK ACCOUNT AUTO-FILL & ADMIN-CONTROLLED IMPORT =================

const smartBankUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max for Excel / PDF / Image
    files: 1,
  },
});

workerBankAccountsRouter.post(
  '/worker-bank-accounts/smart-import/detect',
  requireAuth,
  requireRole('admin', 'manager'),
  smartBankUpload.single('file'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot access Smart Bank Account Import.' });
      return;
    }
    const file = req.file;
    if (!file) {
      res.status(400).json({
        error: 'Please upload an Excel (.xlsx, .xls), PDF (.pdf), or Image (.jpg, .jpeg, .png) file.',
      });
      return;
    }
    try {
      const preview = await detectSmartBankAccountsFromFile(user, {
        buffer: file.buffer,
        originalname: file.originalname || 'upload',
      });
      res.json(preview);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to detect bank account details from file.';
      const status = /Unsupported file|Invalid |empty|corrupted/i.test(msg) ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  }
);

workerBankAccountsRouter.post(
  '/worker-bank-accounts/smart-import/recheck',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot access Smart Bank Account Import.' });
      return;
    }
    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as SmartBankRecheckInputRow[]) : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'No rows provided for validation.' });
      return;
    }
    if (rows.length > 500) {
      res.status(400).json({ error: 'Maximum 500 rows can be validated per batch.' });
      return;
    }
    try {
      const result = await matchAndValidateSmartBankRows(user, rows, {
        preserveExplicitWorkerIds: true,
      });
      res.json({ ok: true, ...result });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to re-validate bank account rows.',
      });
    }
  }
);

workerBankAccountsRouter.post(
  '/worker-bank-accounts/smart-import/commit',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot import bank account details.' });
      return;
    }

    const selectedRows = Array.isArray(req.body?.selected_rows)
      ? (req.body.selected_rows as SmartBankCommitRowInput[])
      : [];
    if (selectedRows.length === 0) {
      res.status(400).json({ error: 'Select at least one matched website worker record before importing.' });
      return;
    }
    if (selectedRows.length > 500) {
      res.status(400).json({ error: 'Maximum 500 records can be imported per batch.' });
      return;
    }

    try {
      const result = await commitSmartBankSelectedRows(user, selectedRows, {
        source_filename: String(req.body?.source_filename || 'Uploaded Document'),
        source_format: String(req.body?.source_format || 'FILE'),
        detection_method: String(req.body?.detection_method || 'Smart Bank Auto-Fill'),
        total_detected: Number(req.body?.total_detected) || selectedRows.length,
        matched_count: Number(req.body?.matched_count) || selectedRows.length,
        unmatched_count: Number(req.body?.unmatched_count) || 0,
        unmatched_names: Array.isArray(req.body?.unmatched_names)
          ? req.body.unmatched_names.map((n: unknown) => String(n || '').trim()).filter(Boolean)
          : [],
      });
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Smart Bank Account import failed.';
      const status = /Access denied/i.test(msg) ? 403 : /select at least one/i.test(msg) ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  }
);

workerBankAccountsRouter.get(
  '/worker-bank-accounts/smart-import/history',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot view Bank Import History.' });
      return;
    }
    const limit = Number(req.query.limit) || 50;
    const batches = listSmartBankImportHistory(limit);
    res.json({ ok: true, batches });
  }
);
