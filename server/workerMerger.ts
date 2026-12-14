import crypto from 'crypto';
import { db } from './db.ts';
import type { AuthUser } from './auth.ts';
import {
  compareWorkerIdentity,
  DUPLICATE_NAME_WARNING_LABEL,
  isAuthorizedDuplicateDecisionAdmin,
  upsertWorkerDuplicateReview,
  type DuplicateCheckStatus,
} from './workerDuplicateDetector.ts';

let mergeHistoryTableReady = false;

function ensureMergeHistoryColumn(colName: string, definition: string): void {
  const cols = (db.prepare(`PRAGMA table_info(worker_merge_history)`).all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  if (!cols.includes(colName)) {
    db.exec(`ALTER TABLE worker_merge_history ADD COLUMN ${colName} ${definition}`);
  }
}

export function ensureWorkerMergeHistoryTable(): void {
  if (mergeHistoryTableReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_merge_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      primary_worker_id INTEGER NOT NULL,
      primary_staff_code TEXT NOT NULL DEFAULT '',
      primary_name TEXT NOT NULL DEFAULT '',
      duplicate_worker_id INTEGER NOT NULL,
      duplicate_staff_code TEXT NOT NULL DEFAULT '',
      duplicate_name TEXT NOT NULL DEFAULT '',
      match_type TEXT NOT NULL DEFAULT 'POSSIBLE_DUPLICATE',
      match_reason TEXT NOT NULL DEFAULT '',
      verification_notes TEXT NOT NULL DEFAULT '',
      filled_fields_json TEXT NOT NULL DEFAULT '[]',
      transfer_summary_json TEXT NOT NULL DEFAULT '{}',
      primary_snapshot_json TEXT NOT NULL DEFAULT '{}',
      duplicate_snapshot_json TEXT NOT NULL DEFAULT '{}',
      merged_by INTEGER,
      merged_by_name TEXT NOT NULL DEFAULT '',
      merged_by_role TEXT NOT NULL DEFAULT '',
      merged_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_worker_merge_history_primary ON worker_merge_history(primary_worker_id);
    CREATE INDEX IF NOT EXISTS idx_worker_merge_history_dup ON worker_merge_history(duplicate_worker_id);
  `);
  ensureMergeHistoryColumn('pre_merge_backup_filename', `TEXT NOT NULL DEFAULT ''`);
  ensureMergeHistoryColumn('merge_batch_id', `TEXT NOT NULL DEFAULT ''`);
  ensureMergeHistoryColumn('recovered_at', `TEXT`);
  ensureMergeHistoryColumn('recovered_by', `INTEGER`);
  ensureMergeHistoryColumn('recovered_by_name', `TEXT NOT NULL DEFAULT ''`);
  mergeHistoryTableReady = true;
}

export interface WorkerMergeProfileSummary {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation: string;
  skill_category: string;
  work_type: string;
  daily_wage: number;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  joining_date: string;
  address: string;
  aadhaar_masked: string;
  pan_number: string;
  uan_number: string;
  esic_ip_number: string;
  gate_pass_number: string;
  is_active: number;
  created_at: string;
  bank_account: {
    id: number;
    record_code: string;
    bank_name: string;
    ifsc_code: string;
    branch_name: string;
    account_number_masked: string;
    verification_status: string;
  } | null;
  linked_user: {
    id: number;
    email: string;
    full_name: string;
    role: string;
  } | null;
  counts: {
    attendance: number;
    labour_payments: number;
    labour_payments_total: number;
    advances: number;
    advances_total: number;
    documents: number;
    leaves: number;
    gate_passes: number;
    payroll_items: number;
    deductions: number;
    biometric_mappings: number;
    selfie_punches: number;
    files: number;
    total_linked: number;
  };
}

export interface WorkerMergeTransferPlan {
  attendance_to_move: number;
  attendance_date_conflicts: number;
  labour_payments_to_move: number;
  labour_payments_duplicate_excluded: number;
  advances_to_move: number;
  documents_to_move: number;
  leaves_to_move: number;
  gate_passes_to_move: number;
  payroll_items_to_move: number;
  payroll_run_conflicts: number;
  deductions_to_move: number;
  biometric_mappings_to_move: number;
  selfie_punches_to_move: number;
  files_to_move: number;
  bank_account_action:
    | 'KEEP_PRIMARY_ONLY'
    | 'MOVE_DUPLICATE_TO_PRIMARY'
    | 'KEEP_PRIMARY_ARCHIVE_DUPLICATE'
    | 'NONE';
  bank_account_note: string;
}

export interface WorkerMergePreview {
  primary_worker: WorkerMergeProfileSummary;
  duplicate_worker: WorkerMergeProfileSummary;
  /** All selected duplicate workers when merging 1 or multiple records into the Master Worker ID. */
  duplicate_workers: WorkerMergeProfileSummary[];
  recommended_primary_id: number;
  match_type: DuplicateCheckStatus;
  warning_label: string;
  match_reason: string;
  matched_fields: string[];
  differing_fields: string[];
  fields_to_backfill: Array<{ field: string; label: string; value: string; source_staff_code?: string }>;
  transfer_plan: WorkerMergeTransferPlan;
  warnings: string[];
}

export interface WorkerMergeExecutionResult {
  ok: true;
  merge_id: number;
  merge_ids: number[];
  merge_batch_id: string;
  pre_merge_backup_filename: string;
  primary_worker_id: number;
  primary_staff_code: string;
  primary_name: string;
  duplicate_worker_id: number;
  duplicate_staff_code: string;
  duplicate_name: string;
  merged_duplicates: Array<{
    merge_id: number;
    worker_id: number;
    staff_code: string;
    name: string;
    filled_fields: string[];
    transferred: Record<string, number>;
    bank_account_action: string;
  }>;
  filled_fields: string[];
  transferred: Record<string, number>;
  bank_account_action: string;
  message: string;
}

export interface WorkerMergeRecoveryResult {
  ok: true;
  merge_id: number;
  primary_worker_id: number;
  primary_staff_code: string;
  restored_worker_id: number;
  restored_staff_code: string;
  restored_name: string;
  restored_counts: Record<string, number>;
  message: string;
}

interface RawWorkerRow {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation: string;
  skill_category: string;
  work_type: string;
  daily_wage: number;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  joining_date: string;
  address: string;
  aadhaar_masked: string;
  aadhaar_status: string;
  aadhaar_hash: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_name: string;
  uan_number: string;
  esic_ip_number: string;
  gate_pass_number: string;
  gate_pass_company: string;
  gate_pass_expiry: string;
  gate_pass_status: string;
  photo_file_id: string | null;
  pmjjby_enrolled: number;
  pmsby_enrolled: number;
  is_active: number;
  created_at: string;
}

const BACKFILL_FIELDS: Array<{ key: keyof RawWorkerRow; label: string }> = [
  { key: 'father_name', label: 'Father / Husband Name' },
  { key: 'date_of_birth', label: 'Date of Birth' },
  { key: 'mobile', label: 'Mobile Number' },
  { key: 'designation', label: 'Designation' },
  { key: 'address', label: 'Address' },
  { key: 'joining_date', label: 'Joining Date' },
  { key: 'aadhaar_masked', label: 'Aadhaar (Masked)' },
  { key: 'pan_number', label: 'PAN Number' },
  { key: 'bank_account_number', label: 'Bank Account Number' },
  { key: 'bank_ifsc', label: 'Bank IFSC' },
  { key: 'bank_name', label: 'Bank Name' },
  { key: 'uan_number', label: 'UAN Number' },
  { key: 'esic_ip_number', label: 'ESIC IP Number' },
  { key: 'gate_pass_number', label: 'Gate Pass Number' },
  { key: 'gate_pass_company', label: 'Gate Pass Company' },
  { key: 'gate_pass_expiry', label: 'Gate Pass Expiry' },
  { key: 'photo_file_id', label: 'Worker Photo' },
];

function safeCount(sql: string, ...params: unknown[]): number {
  try {
    const row = db.prepare(sql).get(...params) as { c?: number } | undefined;
    return Number(row?.c || 0);
  } catch {
    return 0;
  }
}

function safeSelectIds(sql: string, ...params: unknown[]): number[] {
  try {
    const rows = db.prepare(sql).all(...params) as Array<{ id: number }>;
    return rows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

function safeUpdateCount(sql: string, ...params: unknown[]): number {
  try {
    const info = db.prepare(sql).run(...params);
    return Number(info.changes || 0);
  } catch {
    return 0;
  }
}

function safeUpdateByIds(table: string, col: string, newVal: number, ids: number[]): number {
  if (ids.length === 0) return 0;
  try {
    const placeholders = ids.map(() => '?').join(', ');
    const info = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE id IN (${placeholders})`).run(newVal, ...ids);
    return Number(info.changes || 0);
  } catch {
    return 0;
  }
}

function loadRawWorker(workerId: number): RawWorkerRow | undefined {
  return db
    .prepare(
      `SELECT w.id,
              COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
              COALESCE(w.name, '') as name,
              COALESCE(w.father_name, '') as father_name,
              COALESCE(w.date_of_birth, '') as date_of_birth,
              COALESCE(w.mobile, '') as mobile,
              COALESCE(w.designation, '') as designation,
              COALESCE(w.skill_category, '') as skill_category,
              COALESCE(w.work_type, '') as work_type,
              COALESCE(w.daily_wage, 0) as daily_wage,
              w.location_id,
              l.name as location_name,
              w.contract_id,
              c.work_order_number,
              COALESCE(w.joining_date, '') as joining_date,
              COALESCE(w.address, '') as address,
              COALESCE(w.aadhaar_masked, '') as aadhaar_masked,
              COALESCE(w.aadhaar_status, '') as aadhaar_status,
              COALESCE(w.aadhaar_hash, '') as aadhaar_hash,
              COALESCE(w.pan_number, '') as pan_number,
              COALESCE(w.bank_account_number, '') as bank_account_number,
              COALESCE(w.bank_ifsc, '') as bank_ifsc,
              COALESCE(w.bank_name, '') as bank_name,
              COALESCE(w.uan_number, '') as uan_number,
              COALESCE(w.esic_ip_number, '') as esic_ip_number,
              COALESCE(w.gate_pass_number, '') as gate_pass_number,
              COALESCE(w.gate_pass_company, '') as gate_pass_company,
              COALESCE(w.gate_pass_expiry, '') as gate_pass_expiry,
              COALESCE(w.gate_pass_status, '') as gate_pass_status,
              w.photo_file_id,
              COALESCE(w.pmjjby_enrolled, 0) as pmjjby_enrolled,
              COALESCE(w.pmsby_enrolled, 0) as pmsby_enrolled,
              COALESCE(w.is_active, 1) as is_active,
              COALESCE(w.created_at, '') as created_at
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE w.id = ? AND COALESCE(w.is_deleted, 0) = 0
       LIMIT 1`
    )
    .get(workerId) as RawWorkerRow | undefined;
}

function buildWorkerSummary(row: RawWorkerRow): WorkerMergeProfileSummary {
  const bankRow = db
    .prepare(
      `SELECT id,
              COALESCE(NULLIF(record_code, ''), 'BNK-' || printf('%04d', id)) as record_code,
              COALESCE(bank_name, '') as bank_name,
              COALESCE(ifsc_code, '') as ifsc_code,
              COALESCE(branch_name, '') as branch_name,
              COALESCE(account_number_masked, '') as account_number_masked,
              COALESCE(verification_status, 'Pending') as verification_status
       FROM worker_bank_accounts
       WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0
       LIMIT 1`
    )
    .get(row.id) as WorkerMergeProfileSummary['bank_account'] | undefined;

  const userRow = db
    .prepare(
      `SELECT id, email, full_name, role
       FROM users
       WHERE worker_id = ? AND is_active = 1
       LIMIT 1`
    )
    .get(row.id) as WorkerMergeProfileSummary['linked_user'] | undefined;

  const attendance = safeCount(`SELECT COUNT(*) as c FROM attendance WHERE worker_id = ?`, row.id);
  const payRow = db
    .prepare(
      `SELECT COUNT(*) as c, COALESCE(SUM(amount), 0) as total
       FROM labour_payments
       WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
    )
    .get(row.id) as { c?: number; total?: number } | undefined;
  const advRow = db
    .prepare(
      `SELECT COUNT(*) as c, COALESCE(SUM(amount), 0) as total
       FROM labour_payments
       WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0 AND payment_type = 'Advance'`
    )
    .get(row.id) as { c?: number; total?: number } | undefined;

  const labour_payments = Number(payRow?.c || 0);
  const labour_payments_total = Number(payRow?.total || 0);
  const advances = Number(advRow?.c || 0);
  const advances_total = Number(advRow?.total || 0);
  const documents = safeCount(
    `SELECT COUNT(*) as c FROM worker_documents WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`,
    row.id
  );
  const leaves = safeCount(
    `SELECT COUNT(*) as c FROM worker_leave_requests WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`,
    row.id
  );
  const gate_passes = safeCount(
    `SELECT COUNT(*) as c FROM gate_pass_forms WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`,
    row.id
  );
  const payroll_items = safeCount(`SELECT COUNT(*) as c FROM payroll_items WHERE worker_id = ?`, row.id);
  const deductions = safeCount(
    `SELECT COUNT(*) as c FROM worker_deductions WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`,
    row.id
  );
  const biometric_mappings = safeCount(`SELECT COUNT(*) as c FROM biometric_employee_mappings WHERE worker_id = ?`, row.id);
  const selfie_punches = safeCount(`SELECT COUNT(*) as c FROM selfie_punches WHERE worker_id = ?`, row.id);
  const files = safeCount(
    `SELECT COUNT(*) as c FROM files WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`,
    row.id
  );

  const total_linked =
    attendance +
    labour_payments +
    documents +
    leaves +
    gate_passes +
    payroll_items +
    deductions +
    biometric_mappings +
    selfie_punches +
    (bankRow ? 1 : 0);

  return {
    id: row.id,
    staff_code: row.staff_code,
    name: row.name,
    father_name: row.father_name,
    date_of_birth: row.date_of_birth,
    mobile: row.mobile,
    designation: row.designation,
    skill_category: row.skill_category,
    work_type: row.work_type,
    daily_wage: row.daily_wage,
    location_id: row.location_id,
    location_name: row.location_name,
    contract_id: row.contract_id,
    work_order_number: row.work_order_number,
    joining_date: row.joining_date,
    address: row.address,
    aadhaar_masked: row.aadhaar_masked,
    pan_number: row.pan_number,
    uan_number: row.uan_number,
    esic_ip_number: row.esic_ip_number,
    gate_pass_number: row.gate_pass_number,
    is_active: row.is_active,
    created_at: row.created_at,
    bank_account: bankRow || null,
    linked_user: userRow || null,
    counts: {
      attendance,
      labour_payments,
      labour_payments_total,
      advances,
      advances_total,
      documents,
      leaves,
      gate_passes,
      payroll_items,
      deductions,
      biometric_mappings,
      selfie_punches,
      files,
      total_linked,
    },
  };
}

function assertAdminMergeAuthority(user: AuthUser): void {
  if (!isAuthorizedDuplicateDecisionAdmin(user)) {
    throw new Error('Access denied: Only an authorized Admin can preview, execute, or recover manpower merges.');
  }
}

function paymentFingerprint(row: {
  payment_date: string;
  amount: number;
  payment_type: string;
  reference_no: string;
}): string | null {
  const ref = String(row.reference_no || '').trim().toLowerCase();
  if (!ref) return null; // Only consider exact duplicate when a non-empty reference_no matches exact date + amount + type
  return `${String(row.payment_date || '').trim()}|${Number(row.amount || 0).toFixed(2)}|${String(row.payment_type || '').trim()}|${ref}`;
}

/**
 * Builds a complete side-by-side preview and zero-double-counting merge plan
 * for merging 1 OR MULTIPLE selected duplicate worker records into a chosen Master Worker ID.
 */
export function buildMultiWorkerMergePreview(
  user: AuthUser,
  primaryWorkerId: number,
  duplicateWorkerIdsRaw: number[]
): WorkerMergePreview {
  assertAdminMergeAuthority(user);

  const primaryId = Number(primaryWorkerId);
  const dupIds = Array.from(
    new Set(
      (duplicateWorkerIdsRaw || [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== primaryId)
    )
  );

  if (!Number.isInteger(primaryId) || primaryId <= 0 || dupIds.length === 0) {
    throw new Error('Please select a valid Master Worker ID and at least one distinct duplicate worker record to merge.');
  }

  const primaryRaw = loadRawWorker(primaryId);
  if (!primaryRaw) {
    throw new Error('Selected Master Worker record was not found or has already been archived.');
  }

  const dupRaws: RawWorkerRow[] = [];
  for (const dId of dupIds) {
    const r = loadRawWorker(dId);
    if (!r) {
      throw new Error(`Selected duplicate worker #${dId} was not found or has already been merged/archived.`);
    }
    dupRaws.push(r);
  }

  const primarySummary = buildWorkerSummary(primaryRaw);
  const duplicateSummaries = dupRaws.map(buildWorkerSummary);
  const firstDup = duplicateSummaries[0];

  // Recommend keeping the record with the most linked data across the group
  const allSummaries = [primarySummary, ...duplicateSummaries];
  let recommendedPrimaryId = primarySummary.id;
  let bestScore = -1;
  for (const s of allSummaries) {
    const score = s.counts.total_linked * 10 + (s.bank_account ? 5 : 0);
    if (score > bestScore || (score === bestScore && s.id < recommendedPrimaryId)) {
      bestScore = score;
      recommendedPrimaryId = s.id;
    }
  }

  // Name-only comparison against first duplicate (and check if any differs)
  const cmp = compareWorkerIdentity(primaryRaw, dupRaws[0]);

  // Fields that will safely backfill blank fields on Master
  const fieldsToBackfill: Array<{ field: string; label: string; value: string; source_staff_code?: string }> = [];
  const filledKeySet = new Set<string>();
  for (const dRaw of dupRaws) {
    for (const f of BACKFILL_FIELDS) {
      const key = String(f.key);
      if (filledKeySet.has(key)) continue;
      const pVal = String(primaryRaw[f.key] ?? '').trim();
      const dVal = String(dRaw[f.key] ?? '').trim();
      if (!pVal && dVal) {
        filledKeySet.add(key);
        fieldsToBackfill.push({
          field: key,
          label: f.label,
          value: f.key === 'photo_file_id' ? 'Worker photo attached' : dVal,
          source_staff_code: dRaw.staff_code,
        });
      }
    }
  }

  // Exact conflict & anti-double-counting calculations across ALL selected duplicate workers
  const seenAttDates = new Set<string>(
    (
      db
        .prepare(`SELECT attendance_date FROM attendance WHERE worker_id = ?`)
        .all(primaryId) as Array<{ attendance_date: string }>
    ).map((r) => String(r.attendance_date))
  );

  let attendanceToMove = 0;
  let attendanceDateConflicts = 0;
  for (const dId of dupIds) {
    const dates = (
      db
        .prepare(`SELECT attendance_date FROM attendance WHERE worker_id = ?`)
        .all(dId) as Array<{ attendance_date: string }>
    ).map((r) => String(r.attendance_date));
    for (const dt of dates) {
      if (seenAttDates.has(dt)) {
        attendanceDateConflicts++;
      } else {
        seenAttDates.add(dt);
        attendanceToMove++;
      }
    }
  }

  const seenPayrollRuns = new Set<number>(
    (
      db
        .prepare(`SELECT payroll_run_id FROM payroll_items WHERE worker_id = ?`)
        .all(primaryId) as Array<{ payroll_run_id: number }>
    ).map((r) => Number(r.payroll_run_id))
  );

  let payrollItemsToMove = 0;
  let payrollRunConflicts = 0;
  for (const dId of dupIds) {
    const runs = (
      db
        .prepare(`SELECT payroll_run_id FROM payroll_items WHERE worker_id = ?`)
        .all(dId) as Array<{ payroll_run_id: number }>
    ).map((r) => Number(r.payroll_run_id));
    for (const runId of runs) {
      if (seenPayrollRuns.has(runId)) {
        payrollRunConflicts++;
      } else {
        seenPayrollRuns.add(runId);
        payrollItemsToMove++;
      }
    }
  }

  // Exact duplicate payment check (identical date + amount + type + non-empty reference_no)
  const seenPaymentKeys = new Set<string>();
  const primaryPayments = db
    .prepare(
      `SELECT payment_date, amount, payment_type, COALESCE(reference_no, '') as reference_no
       FROM labour_payments WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
    )
    .all(primaryId) as Array<{ payment_date: string; amount: number; payment_type: string; reference_no: string }>;
  for (const p of primaryPayments) {
    const fp = paymentFingerprint(p);
    if (fp) seenPaymentKeys.add(fp);
  }

  let labourPaymentsToMove = 0;
  let labourPaymentsDuplicateExcluded = 0;
  let advancesToMove = 0;
  for (const dId of dupIds) {
    const dupPays = db
      .prepare(
        `SELECT payment_date, amount, payment_type, COALESCE(reference_no, '') as reference_no
         FROM labour_payments WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
      )
      .all(dId) as Array<{ payment_date: string; amount: number; payment_type: string; reference_no: string }>;
    for (const p of dupPays) {
      const fp = paymentFingerprint(p);
      if (fp && seenPaymentKeys.has(fp)) {
        labourPaymentsDuplicateExcluded++;
      } else {
        if (fp) seenPaymentKeys.add(fp);
        labourPaymentsToMove++;
        if (p.payment_type === 'Advance') advancesToMove++;
      }
    }
  }

  const documentsToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.documents, 0);
  const leavesToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.leaves, 0);
  const gatePassesToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.gate_passes, 0);
  const deductionsToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.deductions, 0);
  const biometricMappingsToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.biometric_mappings, 0);
  const selfiePunchesToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.selfie_punches, 0);
  const filesToMove = duplicateSummaries.reduce((acc, d) => acc + d.counts.files, 0);

  // Bank account preservation check across Master + all selected duplicates
  const primaryAnyBank = db
    .prepare(
      `SELECT id, COALESCE(NULLIF(record_code, ''), 'BNK-' || printf('%04d', id)) as record_code, COALESCE(is_deleted, 0) as is_deleted
       FROM worker_bank_accounts WHERE worker_id = ? LIMIT 1`
    )
    .get(primaryId) as { id: number; record_code: string; is_deleted: number } | undefined;

  const dupBanks = duplicateSummaries.filter((d) => d.bank_account !== null).map((d) => ({
    staff_code: d.staff_code,
    bank: d.bank_account!,
  }));

  let bankAction: WorkerMergeTransferPlan['bank_account_action'] = 'NONE';
  let bankNote = 'No bank account is linked to the selected records.';
  if (primarySummary.bank_account && dupBanks.length > 0) {
    bankAction = 'KEEP_PRIMARY_ARCHIVE_DUPLICATE';
    bankNote = `Master's bank account (${primarySummary.bank_account.record_code} · ${primarySummary.bank_account.account_number_masked}) stays untouched. Duplicate bank record(s) (${dupBanks
      .map((b) => `${b.staff_code}: ${b.bank.record_code}`)
      .join(', ')}) will be marked Inactive and preserved in audit history (never deleted or overwritten).`;
  } else if (!primaryAnyBank && dupBanks.length > 0) {
    bankAction = 'MOVE_DUPLICATE_TO_PRIMARY';
    const firstBank = dupBanks[0];
    bankNote =
      dupBanks.length === 1
        ? `Bank account (${firstBank.bank.record_code} · ${firstBank.bank.account_number_masked}) from ${firstBank.staff_code} will transfer cleanly to Master ${primarySummary.staff_code}.`
        : `Bank account (${firstBank.bank.record_code}) from ${firstBank.staff_code} will transfer to Master ${primarySummary.staff_code}; additional duplicate bank record(s) will be marked Inactive and preserved in audit history.`;
  } else if (primarySummary.bank_account) {
    bankAction = 'KEEP_PRIMARY_ONLY';
    bankNote = `Master's existing bank account (${primarySummary.bank_account.record_code} · ${primarySummary.bank_account.account_number_masked}) remains untouched.`;
  } else if (primaryAnyBank && dupBanks.length > 0) {
    bankAction = 'KEEP_PRIMARY_ARCHIVE_DUPLICATE';
    bankNote = `Master has an archived bank record (${primaryAnyBank.record_code}); duplicate bank account(s) will be marked Inactive and preserved for audit safety.`;
  }

  const warnings: string[] = [];
  if (attendanceDateConflicts > 0) {
    warnings.push(
      `${attendanceDateConflicts} overlapping attendance date(s) exist across the selected records. Master's attendance entries are kept and duplicates are not double-counted; ${attendanceToMove} unique date(s) will transfer to Master.`
    );
  }
  if (payrollRunConflicts > 0) {
    warnings.push(
      `${payrollRunConflicts} overlapping salary/payroll run item(s) exist across the selected records and will remain archived on the original Worker ID so salary is never double-counted.`
    );
  }
  if (labourPaymentsDuplicateExcluded > 0) {
    warnings.push(
      `${labourPaymentsDuplicateExcluded} identical payment/advance entry(s) (matching date, amount, type & reference) will be excluded from double-counting and preserved in audit history.`
    );
  }
  if (bankAction === 'KEEP_PRIMARY_ARCHIVE_DUPLICATE') {
    warnings.push(bankNote);
  }
  const diffSites = dupRaws.filter((d) => d.location_id !== primaryRaw.location_id);
  if (diffSites.length > 0) {
    warnings.push(
      `Selected records span multiple sites (${Array.from(
        new Set([primaryRaw.location_name, ...diffSites.map((d) => d.location_name)])
      ).join(' vs ')}). Master's site (${primaryRaw.location_name}) will remain active.`
    );
  }
  const diffDobOrMobile = dupRaws.some(
    (d) =>
      (d.date_of_birth && primaryRaw.date_of_birth && d.date_of_birth !== primaryRaw.date_of_birth) ||
      (d.mobile && primaryRaw.mobile && d.mobile !== primaryRaw.mobile)
  );
  if (diffDobOrMobile) {
    warnings.push(
      'DOB or Mobile Number differs between selected same-name records. Confirm carefully that these records belong to the same individual before merging — otherwise cancel and click Ignore.'
    );
  }

  return {
    primary_worker: primarySummary,
    duplicate_worker: firstDup,
    duplicate_workers: duplicateSummaries,
    recommended_primary_id: recommendedPrimaryId,
    match_type: cmp.match_type === 'NONE' ? 'POSSIBLE_DUPLICATE' : cmp.match_type,
    warning_label: DUPLICATE_NAME_WARNING_LABEL,
    match_reason:
      dupRaws.length > 1
        ? `Merging ${dupRaws.length} duplicate manpower records into Master Worker ID ${primarySummary.staff_code} (${primarySummary.name}).`
        : cmp.reason || `Merging ${firstDup.staff_code} into Master Worker ID ${primarySummary.staff_code}.`,
    matched_fields: cmp.matched_fields,
    differing_fields: cmp.differing_fields,
    fields_to_backfill: fieldsToBackfill,
    transfer_plan: {
      attendance_to_move: attendanceToMove,
      attendance_date_conflicts: attendanceDateConflicts,
      labour_payments_to_move: labourPaymentsToMove,
      labour_payments_duplicate_excluded: labourPaymentsDuplicateExcluded,
      advances_to_move: advancesToMove,
      documents_to_move: documentsToMove,
      leaves_to_move: leavesToMove,
      gate_passes_to_move: gatePassesToMove,
      payroll_items_to_move: payrollItemsToMove,
      payroll_run_conflicts: payrollRunConflicts,
      deductions_to_move: deductionsToMove,
      biometric_mappings_to_move: biometricMappingsToMove,
      selfie_punches_to_move: selfiePunchesToMove,
      files_to_move: filesToMove,
      bank_account_action: bankAction,
      bank_account_note: bankNote,
    },
    warnings,
  };
}

export function buildWorkerMergePreview(
  user: AuthUser,
  primaryWorkerId: number,
  duplicateWorkerId: number
): WorkerMergePreview {
  return buildMultiWorkerMergePreview(user, primaryWorkerId, [duplicateWorkerId]);
}

/**
 * Atomically merges 1 OR MULTIPLE selected duplicate worker records into the chosen Master Worker ID.
 * - Requires Admin role + explicit verified_same_person === true.
 * - Preserves every original Worker ID and soft-archives merged duplicates (NEVER permanently deletes!).
 * - Zero double-counting of attendance, salary/payroll items, or identical payment entries.
 * - Records exact moved row IDs + pre_merge_backup_filename inside worker_merge_history for full audit & recovery.
 */
export function executeVerifiedMultiWorkerMerge(
  user: AuthUser,
  params: {
    primary_worker_id: number;
    duplicate_worker_ids: number[];
    verified_same_person: boolean;
    verification_notes?: string;
    pre_merge_backup_filename?: string;
  }
): WorkerMergeExecutionResult {
  assertAdminMergeAuthority(user);
  if (params.verified_same_person !== true) {
    throw new Error('Explicit Admin confirmation is required before merging duplicate manpower records.');
  }

  const primaryId = Number(params.primary_worker_id);
  const dupIds = Array.from(
    new Set(
      (params.duplicate_worker_ids || [])
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== primaryId)
    )
  );
  const verificationNotes = String(params.verification_notes || '').trim().slice(0, 400);
  const preMergeBackupFilename = String(params.pre_merge_backup_filename || '').trim().slice(0, 240);

  // Build fresh preview (validates Admin role, existence, non-equality)
  const preview = buildMultiWorkerMergePreview(user, primaryId, dupIds);
  ensureWorkerMergeHistoryTable();

  const mergeBatchId = `MRG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const mergedDuplicates: WorkerMergeExecutionResult['merged_duplicates'] = [];
  const aggregateTransferred: Record<string, number> = {};
  const aggregateFilledFields: string[] = [];

  db.transaction(() => {
    for (const dupId of dupIds) {
      // Re-read fresh primary state each iteration so backfills & conflicts stay exact in multi-merge!
      const primaryRaw = loadRawWorker(primaryId)!;
      const duplicateRaw = loadRawWorker(dupId)!;
      const primarySnapshot = buildWorkerSummary(primaryRaw);
      const duplicateSnapshot = buildWorkerSummary(duplicateRaw);

      const filledFields: string[] = [];
      const transferred: Record<string, number> = {};
      const movedIds: Record<string, number[]> = {};
      const excludedDuplicatePaymentIds: number[] = [];
      let movedBankId: number | null = null;
      let archivedBankId: number | null = null;
      let bankActionForDup: WorkerMergeTransferPlan['bank_account_action'] = 'NONE';
      let transferredUserId: number | null = null;
      const deactivatedUserIds: number[] = [];

      // 1. Safely backfill ONLY blank fields on Master (never overwrite existing values)
      const setClauses: string[] = [];
      const setParams: unknown[] = [];

      for (const f of BACKFILL_FIELDS) {
        const col = String(f.key);
        const pVal = String(primaryRaw[f.key] ?? '').trim();
        const dVal = String(duplicateRaw[f.key] ?? '').trim();
        if (!pVal && dVal) {
          setClauses.push(`${col} = ?`);
          setParams.push(dVal);
          filledFields.push(col);
          aggregateFilledFields.push(col);
        }
      }
      if (!String(primaryRaw.aadhaar_hash || '').trim() && String(duplicateRaw.aadhaar_hash || '').trim()) {
        setClauses.push(`aadhaar_hash = ?`);
        setParams.push(duplicateRaw.aadhaar_hash);
        if (!String(primaryRaw.aadhaar_status || '').trim() && String(duplicateRaw.aadhaar_status || '').trim()) {
          setClauses.push(`aadhaar_status = ?`);
          setParams.push(duplicateRaw.aadhaar_status);
        }
      }
      if (!primaryRaw.pmjjby_enrolled && duplicateRaw.pmjjby_enrolled) {
        setClauses.push(`pmjjby_enrolled = 1`);
        filledFields.push('pmjjby_enrolled');
        aggregateFilledFields.push('pmjjby_enrolled');
      }
      if (!primaryRaw.pmsby_enrolled && duplicateRaw.pmsby_enrolled) {
        setClauses.push(`pmsby_enrolled = 1`);
        filledFields.push('pmsby_enrolled');
        aggregateFilledFields.push('pmsby_enrolled');
      }

      if (setClauses.length > 0) {
        setClauses.push(`updated_by = ?`, `updated_at = datetime('now')`, `row_version = COALESCE(row_version, 1) + 1`);
        setParams.push(user.id, primaryId);
        db.prepare(`UPDATE workers SET ${setClauses.join(', ')} WHERE id = ?`).run(...setParams);
      }

      // 2. Transfer attendance (non-overlapping dates ONLY -> zero double-counting)
      const attIdsToMove = safeSelectIds(
        `SELECT id FROM attendance
         WHERE worker_id = ?
           AND attendance_date NOT IN (SELECT attendance_date FROM attendance WHERE worker_id = ?)`,
        dupId,
        primaryId
      );
      movedIds.attendance = attIdsToMove;
      transferred.attendance = safeUpdateByIds('attendance', 'worker_id', primaryId, attIdsToMove);

      const attAuditIds = safeSelectIds(`SELECT id FROM attendance_audit WHERE worker_id = ?`, dupId);
      movedIds.attendance_audit = attAuditIds;
      transferred.attendance_audit = safeUpdateByIds('attendance_audit', 'worker_id', primaryId, attAuditIds);

      // 3. Transfer labour_payments (wages, advances, recoveries) — exclude exact duplicate payment copies from double-counting
      const primaryPayKeys = new Set<string>();
      const curPrimaryPays = db
        .prepare(
          `SELECT payment_date, amount, payment_type, COALESCE(reference_no, '') as reference_no
           FROM labour_payments WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
        )
        .all(primaryId) as Array<{ payment_date: string; amount: number; payment_type: string; reference_no: string }>;
      for (const p of curPrimaryPays) {
        const fp = paymentFingerprint(p);
        if (fp) primaryPayKeys.add(fp);
      }

      const dupPayRows = db
        .prepare(
          `SELECT id, payment_date, amount, payment_type, COALESCE(reference_no, '') as reference_no
           FROM labour_payments WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
        )
        .all(dupId) as Array<{
        id: number;
        payment_date: string;
        amount: number;
        payment_type: string;
        reference_no: string;
      }>;
      const payIdsToMove: number[] = [];
      for (const p of dupPayRows) {
        const fp = paymentFingerprint(p);
        if (fp && primaryPayKeys.has(fp)) {
          excludedDuplicatePaymentIds.push(p.id);
        } else {
          if (fp) primaryPayKeys.add(fp);
          payIdsToMove.push(p.id);
        }
      }
      movedIds.labour_payments = payIdsToMove;
      transferred.labour_payments = safeUpdateByIds('labour_payments', 'worker_id', primaryId, payIdsToMove);
      if (excludedDuplicatePaymentIds.length > 0) {
        const placeholders = excludedDuplicatePaymentIds.map(() => '?').join(', ');
        try {
          db.prepare(
            `UPDATE labour_payments
             SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
             WHERE id IN (${placeholders})`
          ).run(
            user.id,
            `Excluded duplicate payment during merge into ${primaryRaw.staff_code}`,
            ...excludedDuplicatePaymentIds
          );
        } catch {
          // non-fatal if older table lacks soft-delete cols
        }
      }

      // 4. Transfer documents, leaves, gate passes, files, biometric, deductions, payroll items, etc.
      const moveTable = (table: string, col = 'worker_id') => {
        const ids = safeSelectIds(`SELECT id FROM ${table} WHERE ${col} = ?`, dupId);
        movedIds[table] = ids;
        transferred[table] = safeUpdateByIds(table, col, primaryId, ids);
      };

      moveTable('worker_documents');
      moveTable('worker_leave_requests');
      moveTable('gate_pass_forms');
      moveTable('gate_pass_form_audit');
      moveTable('files');
      moveTable('selfie_punches');
      moveTable('biometric_employee_mappings');
      moveTable('biometric_attendance_assignments');
      moveTable('biometric_manual_punches');
      moveTable('biometric_raw_punches');
      moveTable('biometric_assignment_audit');
      moveTable('payroll_adjustments');
      moveTable('worker_deductions');
      moveTable('worker_correction_requests');
      moveTable('material_stock_transactions');
      moveTable('accommodation_worker_transfers');
      moveTable('accommodation_persons', 'linked_worker_id');
      moveTable('staff_registrations', 'approved_worker_id');
      moveTable('supervisor_profiles');

      // Payroll items (non-overlapping payroll runs ONLY -> zero salary double-counting)
      const payrollIdsToMove = safeSelectIds(
        `SELECT id FROM payroll_items
         WHERE worker_id = ?
           AND payroll_run_id NOT IN (SELECT payroll_run_id FROM payroll_items WHERE worker_id = ?)`,
        dupId,
        primaryId
      );
      movedIds.payroll_items = payrollIdsToMove;
      transferred.payroll_items = safeUpdateByIds('payroll_items', 'worker_id', primaryId, payrollIdsToMove);

      // employee_attendance_configs (PRIMARY KEY worker_id)
      const primaryHasAttCfg =
        safeCount(`SELECT COUNT(*) as c FROM employee_attendance_configs WHERE worker_id = ?`, primaryId) > 0;
      if (!primaryHasAttCfg) {
        transferred.employee_attendance_configs = safeUpdateCount(
          `UPDATE employee_attendance_configs SET worker_id = ? WHERE worker_id = ?`,
          primaryId,
          dupId
        );
      } else {
        transferred.employee_attendance_configs = 0;
      }

      // accommodation_room_workers (UNIQUE active worker_id)
      const primaryHasRoom =
        safeCount(`SELECT COUNT(*) as c FROM accommodation_room_workers WHERE worker_id = ? AND is_active = 1`, primaryId) > 0;
      if (!primaryHasRoom) {
        const roomRowIds = safeSelectIds(`SELECT id FROM accommodation_room_workers WHERE worker_id = ?`, dupId);
        movedIds.accommodation_room_workers = roomRowIds;
        transferred.accommodation_room_workers = safeUpdateByIds(
          'accommodation_room_workers',
          'worker_id',
          primaryId,
          roomRowIds
        );
      } else {
        transferred.accommodation_room_workers = 0;
      }

      // 5. Bank Account handling (never overwrite Master's bank account; preserve every bank record!)
      const primaryAnyBank = db
        .prepare(`SELECT id FROM worker_bank_accounts WHERE worker_id = ? LIMIT 1`)
        .get(primaryId) as { id: number } | undefined;

      if (!primaryAnyBank && duplicateSnapshot.bank_account) {
        bankActionForDup = 'MOVE_DUPLICATE_TO_PRIMARY';
        movedBankId = duplicateSnapshot.bank_account.id;
        transferred.worker_bank_accounts = safeUpdateCount(
          `UPDATE worker_bank_accounts
           SET worker_id = ?, location_id = ?, updated_by = ?, updated_at = datetime('now'), row_version = COALESCE(row_version, 1) + 1
           WHERE id = ?`,
          primaryId,
          primaryRaw.location_id,
          user.id,
          movedBankId
        );
        safeUpdateCount(
          `UPDATE worker_bank_account_audit SET worker_id = ? WHERE bank_account_id = ?`,
          primaryId,
          movedBankId
        );
        db.prepare(
          `INSERT INTO worker_bank_account_audit (
            bank_account_id, worker_id, location_id, action,
            previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
            actor_id, actor_name, actor_role
          ) VALUES (?, ?, ?, 'UPDATED', '{}', ?, 'worker_merged', ?, ?, ?, ?)`
        ).run(
          movedBankId,
          primaryId,
          primaryRaw.location_id,
          JSON.stringify({
            record_code: duplicateSnapshot.bank_account.record_code,
            account_number_masked: duplicateSnapshot.bank_account.account_number_masked,
            ifsc_code: duplicateSnapshot.bank_account.ifsc_code,
          }),
          `Transferred from merged duplicate worker ${duplicateRaw.staff_code} into Master ${primaryRaw.staff_code}`,
          user.id,
          user.full_name,
          user.role
        );
      } else if (duplicateSnapshot.bank_account) {
        bankActionForDup = 'KEEP_PRIMARY_ARCHIVE_DUPLICATE';
        archivedBankId = duplicateSnapshot.bank_account.id;
        safeUpdateCount(
          `UPDATE worker_bank_accounts
           SET account_status = 'Inactive',
               verification_remarks = ?,
               updated_by = ?,
               updated_at = datetime('now'),
               row_version = COALESCE(row_version, 1) + 1
           WHERE id = ?`,
          `Worker merged into Master ${primaryRaw.staff_code} — Master bank account retained untouched`,
          user.id,
          archivedBankId
        );
        transferred.worker_bank_accounts = 0;
      } else if (primarySnapshot.bank_account) {
        bankActionForDup = 'KEEP_PRIMARY_ONLY';
        transferred.worker_bank_accounts = 0;
      }

      // 6. Worker portal login linking (only touches role = 'staff' accounts, never Admin/Manager)
      const primaryUser = db
        .prepare(`SELECT id FROM users WHERE worker_id = ? AND is_active = 1 LIMIT 1`)
        .get(primaryId) as { id: number } | undefined;
      const dupStaffUsers = db
        .prepare(`SELECT id FROM users WHERE worker_id = ? AND role = 'staff' AND is_active = 1`)
        .all(dupId) as Array<{ id: number }>;

      if (!primaryUser && dupStaffUsers.length > 0) {
        transferredUserId = dupStaffUsers[0].id;
        transferred.users = safeUpdateCount(
          `UPDATE users SET worker_id = ?, staff_code = ?, updated_at = datetime('now') WHERE id = ?`,
          primaryId,
          primaryRaw.staff_code,
          transferredUserId
        );
      } else if (primaryUser && dupStaffUsers.length > 0) {
        for (const u of dupStaffUsers) {
          deactivatedUserIds.push(u.id);
          safeUpdateCount(`UPDATE users SET is_active = 0, updated_at = datetime('now') WHERE id = ?`, u.id);
        }
        transferred.users = 0;
      }

      // 7. Soft-archive the duplicate worker (NEVER hard-delete; preserve original Worker ID!)
      const mergeReason = `Merged into Master ${primaryRaw.name} (${primaryRaw.staff_code}) [${mergeBatchId}]${
        verificationNotes ? ` · ${verificationNotes}` : ''
      }`.slice(0, 400);

      db.prepare(
        `UPDATE workers
         SET is_deleted = 1,
             is_active = 0,
             deleted_by = ?,
             deleted_at = datetime('now'),
             delete_reason = ?,
             updated_by = ?,
             updated_at = datetime('now'),
             row_version = COALESCE(row_version, 1) + 1
         WHERE id = ?`
      ).run(user.id, mergeReason, user.id, dupId);

      // 8. Record pair review status as Confirmed Same Person
      upsertWorkerDuplicateReview({
        worker_a_id: primaryId,
        worker_b_id: dupId,
        match_type: 'POSSIBLE_DUPLICATE',
        match_reason: preview.match_reason,
        review_status: 'Confirmed Same Person',
        review_notes: `MERGED into Master ${primaryRaw.staff_code} (${primaryRaw.name})${verificationNotes ? ` — ${verificationNotes}` : ''}`,
        reviewer: user,
      });

      // 9. Record worker_identity_audit entry
      try {
        db.prepare(
          `INSERT INTO worker_identity_audit (
            event_type, worker_id, staff_code, old_worker_name, new_worker_name,
            old_worker_id, new_worker_id, remarks, changed_by, changed_by_name
          ) VALUES ('WORKER_MERGED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          primaryId,
          primaryRaw.staff_code,
          duplicateRaw.name,
          primaryRaw.name,
          dupId,
          primaryId,
          mergeReason,
          user.id,
          user.full_name
        );
      } catch {
        // Non-fatal if older DB lacks column
      }

      // 10. Insert immutable worker_merge_history entry with exact moved IDs & backup filename
      const histInfo = db
        .prepare(
          `INSERT INTO worker_merge_history (
            primary_worker_id, primary_staff_code, primary_name,
            duplicate_worker_id, duplicate_staff_code, duplicate_name,
            match_type, match_reason, verification_notes,
            filled_fields_json, transfer_summary_json,
            primary_snapshot_json, duplicate_snapshot_json,
            merged_by, merged_by_name, merged_by_role,
            pre_merge_backup_filename, merge_batch_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          primaryId,
          primaryRaw.staff_code,
          primaryRaw.name,
          dupId,
          duplicateRaw.staff_code,
          duplicateRaw.name,
          'POSSIBLE_DUPLICATE',
          preview.match_reason,
          verificationNotes,
          JSON.stringify(filledFields),
          JSON.stringify({
            transferred,
            moved_ids: movedIds,
            excluded_duplicate_payment_ids: excludedDuplicatePaymentIds,
            moved_bank_id: movedBankId,
            archived_bank_id: archivedBankId,
            transferred_user_id: transferredUserId,
            deactivated_user_ids: deactivatedUserIds,
            bank_account_action: bankActionForDup,
          }),
          JSON.stringify(primarySnapshot),
          JSON.stringify(duplicateSnapshot),
          user.id,
          user.full_name,
          user.role,
          preMergeBackupFilename,
          mergeBatchId
        );

      const singleMergeId = Number(histInfo.lastInsertRowid);
      mergedDuplicates.push({
        merge_id: singleMergeId,
        worker_id: dupId,
        staff_code: duplicateRaw.staff_code,
        name: duplicateRaw.name,
        filled_fields: filledFields,
        transferred,
        bank_account_action: bankActionForDup,
      });

      for (const [k, v] of Object.entries(transferred)) {
        aggregateTransferred[k] = (aggregateTransferred[k] || 0) + Number(v || 0);
      }
    }
  })();

  const totalMoved = Object.values(aggregateTransferred).reduce((acc, n) => acc + Number(n || 0), 0);
  const dupLabels = mergedDuplicates.map((m) => `${m.name} (${m.staff_code})`).join(', ');

  return {
    ok: true,
    merge_id: mergedDuplicates[0].merge_id,
    merge_ids: mergedDuplicates.map((m) => m.merge_id),
    merge_batch_id: mergeBatchId,
    pre_merge_backup_filename: preMergeBackupFilename,
    primary_worker_id: preview.primary_worker.id,
    primary_staff_code: preview.primary_worker.staff_code,
    primary_name: preview.primary_worker.name,
    duplicate_worker_id: mergedDuplicates[0].worker_id,
    duplicate_staff_code: mergedDuplicates[0].staff_code,
    duplicate_name: mergedDuplicates[0].name,
    merged_duplicates: mergedDuplicates,
    filled_fields: Array.from(new Set(aggregateFilledFields)),
    transferred: aggregateTransferred,
    bank_account_action: preview.transfer_plan.bank_account_action,
    message: `Merged ${dupLabels} into Master ${preview.primary_worker.name} (${preview.primary_worker.staff_code}). ${totalMoved} linked record(s) transferred with zero double-counting.${
      preMergeBackupFilename ? ` Pre-merge backup: ${preMergeBackupFilename}.` : ''
    }`,
  };
}

export function executeVerifiedWorkerMerge(
  user: AuthUser,
  params: {
    primary_worker_id: number;
    duplicate_worker_id: number;
    verified_same_person: boolean;
    verification_notes?: string;
    pre_merge_backup_filename?: string;
  }
): WorkerMergeExecutionResult {
  return executeVerifiedMultiWorkerMerge(user, {
    primary_worker_id: params.primary_worker_id,
    duplicate_worker_ids: [params.duplicate_worker_id],
    verified_same_person: params.verified_same_person,
    verification_notes: params.verification_notes,
    pre_merge_backup_filename: params.pre_merge_backup_filename,
  });
}

/**
 * Targeted, non-destructive Admin recovery of a previously merged worker record.
 * Restores the soft-archived worker record back to active status and moves its recorded
 * linked rows back to the original Worker ID without rolling back unrelated newer entries.
 */
export function recoverMergedWorkerRecord(
  user: AuthUser,
  mergeHistoryId: number
): WorkerMergeRecoveryResult {
  assertAdminMergeAuthority(user);
  ensureWorkerMergeHistoryTable();

  const hist = db
    .prepare(`SELECT * FROM worker_merge_history WHERE id = ? LIMIT 1`)
    .get(mergeHistoryId) as
    | {
        id: number;
        primary_worker_id: number;
        primary_staff_code: string;
        primary_name: string;
        duplicate_worker_id: number;
        duplicate_staff_code: string;
        duplicate_name: string;
        transfer_summary_json: string;
        recovered_at: string | null;
      }
    | undefined;

  if (!hist) {
    throw new Error('Merge history record not found.');
  }
  if (hist.recovered_at) {
    throw new Error('This merged worker record has already been recovered.');
  }

  const dupRow = db
    .prepare(`SELECT id, staff_code, name, is_deleted FROM workers WHERE id = ? LIMIT 1`)
    .get(hist.duplicate_worker_id) as { id: number; staff_code: string; name: string; is_deleted: number } | undefined;
  if (!dupRow) {
    throw new Error('Original archived worker row no longer exists in the database.');
  }

  let parsedSummary: {
    moved_ids?: Record<string, number[]>;
    excluded_duplicate_payment_ids?: number[];
    moved_bank_id?: number | null;
    archived_bank_id?: number | null;
    transferred_user_id?: number | null;
    deactivated_user_ids?: number[];
  } = {};
  try {
    parsedSummary = JSON.parse(hist.transfer_summary_json || '{}');
  } catch {
    parsedSummary = {};
  }

  const restoredCounts: Record<string, number> = {};

  db.transaction(() => {
    // 1. Restore archived duplicate worker back to active
    db.prepare(
      `UPDATE workers
       SET is_deleted = 0,
           is_active = 1,
           deleted_by = NULL,
           deleted_at = NULL,
           delete_reason = '',
           updated_by = ?,
           updated_at = datetime('now'),
           row_version = COALESCE(row_version, 1) + 1
       WHERE id = ?`
    ).run(user.id, hist.duplicate_worker_id);

    // 2. Move recorded child row IDs back to the original Worker ID
    const movedIds = parsedSummary.moved_ids || {};
    const tableColumnMap: Record<string, string> = {
      attendance: 'worker_id',
      attendance_audit: 'worker_id',
      labour_payments: 'worker_id',
      worker_documents: 'worker_id',
      worker_leave_requests: 'worker_id',
      gate_pass_forms: 'worker_id',
      gate_pass_form_audit: 'worker_id',
      files: 'worker_id',
      selfie_punches: 'worker_id',
      biometric_employee_mappings: 'worker_id',
      biometric_attendance_assignments: 'worker_id',
      biometric_manual_punches: 'worker_id',
      biometric_raw_punches: 'worker_id',
      biometric_assignment_audit: 'worker_id',
      payroll_items: 'worker_id',
      payroll_adjustments: 'worker_id',
      worker_deductions: 'worker_id',
      worker_correction_requests: 'worker_id',
      material_stock_transactions: 'worker_id',
      accommodation_worker_transfers: 'worker_id',
      accommodation_room_workers: 'worker_id',
      accommodation_persons: 'linked_worker_id',
      staff_registrations: 'approved_worker_id',
      supervisor_profiles: 'worker_id',
    };

    for (const [table, ids] of Object.entries(movedIds)) {
      const col = tableColumnMap[table];
      if (!col || !Array.isArray(ids) || ids.length === 0) continue;
      restoredCounts[table] = safeUpdateByIds(table, col, hist.duplicate_worker_id, ids);
    }

    // 3. Restore any soft-marked duplicate payments on the duplicate worker
    if (Array.isArray(parsedSummary.excluded_duplicate_payment_ids) && parsedSummary.excluded_duplicate_payment_ids.length > 0) {
      const placeholders = parsedSummary.excluded_duplicate_payment_ids.map(() => '?').join(', ');
      try {
        const info = db
          .prepare(
            `UPDATE labour_payments
             SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = ''
             WHERE id IN (${placeholders}) AND worker_id = ?`
          )
          .run(...parsedSummary.excluded_duplicate_payment_ids, hist.duplicate_worker_id);
        restoredCounts.restored_excluded_payments = Number(info.changes || 0);
      } catch {
        // non-fatal
      }
    }

    // 4. Restore moved or archived bank account
    if (parsedSummary.moved_bank_id) {
      restoredCounts.worker_bank_accounts = safeUpdateCount(
        `UPDATE worker_bank_accounts
         SET worker_id = ?, updated_by = ?, updated_at = datetime('now'), row_version = COALESCE(row_version, 1) + 1
         WHERE id = ?`,
        hist.duplicate_worker_id,
        user.id,
        parsedSummary.moved_bank_id
      );
      safeUpdateCount(
        `UPDATE worker_bank_account_audit SET worker_id = ? WHERE bank_account_id = ?`,
        hist.duplicate_worker_id,
        parsedSummary.moved_bank_id
      );
    }
    if (parsedSummary.archived_bank_id) {
      safeUpdateCount(
        `UPDATE worker_bank_accounts
         SET account_status = 'Active', updated_by = ?, updated_at = datetime('now'), row_version = COALESCE(row_version, 1) + 1
         WHERE id = ?`,
        user.id,
        parsedSummary.archived_bank_id
      );
    }

    // 5. Restore worker portal user link
    if (parsedSummary.transferred_user_id) {
      safeUpdateCount(
        `UPDATE users SET worker_id = ?, staff_code = ?, updated_at = datetime('now') WHERE id = ?`,
        hist.duplicate_worker_id,
        hist.duplicate_staff_code,
        parsedSummary.transferred_user_id
      );
    }
    if (Array.isArray(parsedSummary.deactivated_user_ids)) {
      for (const uid of parsedSummary.deactivated_user_ids) {
        safeUpdateCount(`UPDATE users SET is_active = 1, updated_at = datetime('now') WHERE id = ?`, uid);
      }
    }

    // 6. Reset pairwise duplicate review status back to Pending
    upsertWorkerDuplicateReview({
      worker_a_id: hist.primary_worker_id,
      worker_b_id: hist.duplicate_worker_id,
      match_type: 'POSSIBLE_DUPLICATE',
      match_reason: 'Restored from merge history by Admin',
      review_status: 'Pending',
      review_notes: `Recovered from merge #${hist.id} by ${user.full_name}`,
      reviewer: user,
    });

    // 7. Mark merge history entry as recovered (keeping full audit record permanently)
    db.prepare(
      `UPDATE worker_merge_history
       SET recovered_at = datetime('now'), recovered_by = ?, recovered_by_name = ?
       WHERE id = ?`
    ).run(user.id, user.full_name, hist.id);

    // 8. Record worker_identity_audit entry
    try {
      db.prepare(
        `INSERT INTO worker_identity_audit (
          event_type, worker_id, staff_code, old_worker_name, new_worker_name,
          old_worker_id, new_worker_id, remarks, changed_by, changed_by_name
        ) VALUES ('WORKER_MERGE_RECOVERED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        hist.duplicate_worker_id,
        hist.duplicate_staff_code,
        hist.primary_name,
        hist.duplicate_name,
        hist.primary_worker_id,
        hist.duplicate_worker_id,
        `Admin recovered merged worker ${hist.duplicate_staff_code} from Master ${hist.primary_staff_code} (Merge #${hist.id})`,
        user.id,
        user.full_name
      );
    } catch {
      // non-fatal
    }
  })();

  const totalRestored = Object.values(restoredCounts).reduce((a, b) => a + Number(b || 0), 0);

  return {
    ok: true,
    merge_id: hist.id,
    primary_worker_id: hist.primary_worker_id,
    primary_staff_code: hist.primary_staff_code,
    restored_worker_id: hist.duplicate_worker_id,
    restored_staff_code: hist.duplicate_staff_code,
    restored_name: hist.duplicate_name,
    restored_counts: restoredCounts,
    message: `Recovered worker ${hist.duplicate_name} (${hist.duplicate_staff_code}) to active status and restored ${totalRestored} linked record(s).`,
  };
}
