import { db } from './db.ts';
import { buildWorkOrderScopeSql, isSupervisorUser, type AuthUser } from './auth.ts';
import {
  encryptBankSecret,
  extractAccountLast4,
  hashBankAccountNumber,
  isValidAccountNumber,
  isValidIfscCode,
  isValidUpiId,
  maskAccountNumber,
  maskUpiId,
  normalizeAccountNumber,
  normalizeUpiId,
} from './bankCrypto.ts';
import { lookupIfscBatch, normalizeAndFixIfsc, type IfscLookupResult } from './ifscLookup.ts';

export type BankImportRowStatus = 'NEW_VALID' | 'EXISTING_DUPLICATE' | 'MANUAL_REVIEW' | 'INVALID';

export interface BankImportPreviewSummary {
  total_rows: number;
  new_valid: number;
  existing_duplicates: number;
  invalid_rows: number;
  manual_review: number;
}

export interface BankImportPreviewRow extends Record<string, unknown> {
  _row_no: number;
  _selected: boolean;
  _status: BankImportRowStatus;
  _status_label: string;
  _reason: string;
  _note: string;
  _resolved_worker_id: number | null;
  _resolved_staff_code: string;
  _resolved_worker_name: string;
  _account_number_masked: string;
  _branch_auto_detected: boolean;
  _bank_auto_detected: boolean;
  _conflict_worker_id?: number | null;
  _conflict_worker_name?: string;
  _conflict_staff_code?: string;
  _existing_record_code?: string;
}

export interface BankImportPreviewResult {
  rows: BankImportPreviewRow[];
  summary: BankImportPreviewSummary;
  warnings: string[];
}

export interface BankImportOutcomeRow {
  row_no: number;
  worker_id: number | null;
  staff_code: string;
  worker_name: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  account_number_masked: string;
  record_code?: string;
  status: BankImportRowStatus | 'FAILED' | 'ADDED';
  reason: string;
}

export interface BankImportCommitResult {
  total_submitted: number;
  added_count: number;
  skipped_existing_count: number;
  manual_review_count: number;
  invalid_count: number;
  failed_count: number;
  added_rows: BankImportOutcomeRow[];
  skipped_rows: BankImportOutcomeRow[];
  manual_review_rows: BankImportOutcomeRow[];
  invalid_rows: BankImportOutcomeRow[];
  failed_rows: BankImportOutcomeRow[];
}

interface ScopedWorker {
  id: number;
  name: string;
  staff_code: string;
  location_id: number;
  designation: string;
}

type WorkerResolution =
  | { kind: 'matched'; worker: ScopedWorker }
  | { kind: 'ambiguous'; count: number; candidates: string[] }
  | { kind: 'not_found' };

interface ExistingBankAccountInfo {
  id: number;
  record_code: string;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  bank_name: string;
  ifsc_code: string;
  account_number_masked: string;
  account_number_hash: string;
  is_deleted: number;
}

function cleanText(val: unknown, maxLen = 160): string {
  return String(val ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function resolveBankImportWorker(
  user: AuthUser,
  workerIdOrCode: string,
  workerName: string
): WorkerResolution {
  const scopeParams: unknown[] = [];
  const scopeClause =
    user.role === 'admin' ? '1=1' : buildWorkOrderScopeSql(user, 'w.contract_id', scopeParams);

  const code = cleanText(workerIdOrCode, 60);
  const name = cleanText(workerName, 140);

  if (code) {
    // 1. Exact match by staff_code (case-insensitive)
    const byStaffCode = db
      .prepare(
        `SELECT w.id, w.name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.location_id, COALESCE(NULLIF(w.designation, ''), 'Worker') as designation
         FROM workers w
         WHERE COALESCE(w.is_deleted, 0) = 0
           AND LOWER(TRIM(COALESCE(w.staff_code, ''))) = LOWER(?)
           AND (${scopeClause})
         LIMIT 2`
      )
      .all(code, ...scopeParams) as ScopedWorker[];

    if (byStaffCode.length === 1) {
      return { kind: 'matched', worker: byStaffCode[0] };
    }
    if (byStaffCode.length > 1) {
      return {
        kind: 'ambiguous',
        count: byStaffCode.length,
        candidates: byStaffCode.map((w) => `${w.name} (${w.staff_code})`),
      };
    }

    // 2. Match numeric ID or W-<id> format
    const numericMatch = code.match(/^(?:W-)?(\d+)$/i);
    if (numericMatch) {
      const numericId = Number(numericMatch[1]);
      const byId = db
        .prepare(
          `SELECT w.id, w.name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                  w.location_id, COALESCE(NULLIF(w.designation, ''), 'Worker') as designation
           FROM workers w
           WHERE COALESCE(w.is_deleted, 0) = 0
             AND w.id = ?
             AND (${scopeClause})
           LIMIT 1`
        )
        .get(numericId, ...scopeParams) as ScopedWorker | undefined;
      if (byId) {
        return { kind: 'matched', worker: byId };
      }
    }
  }

  if (name) {
    const byName = db
      .prepare(
        `SELECT w.id, w.name, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.location_id, COALESCE(NULLIF(w.designation, ''), 'Worker') as designation
         FROM workers w
         WHERE COALESCE(w.is_deleted, 0) = 0
           AND LOWER(TRIM(w.name)) = LOWER(?)
           AND (${scopeClause})
         LIMIT 5`
      )
      .all(name, ...scopeParams) as ScopedWorker[];

    if (byName.length === 1) {
      return { kind: 'matched', worker: byName[0] };
    }
    if (byName.length > 1) {
      return {
        kind: 'ambiguous',
        count: byName.length,
        candidates: byName.map((w) => `${w.name} (${w.staff_code})`),
      };
    }
  }

  return { kind: 'not_found' };
}

function findActiveBankByAccountHash(accountHash: string): ExistingBankAccountInfo | undefined {
  if (!accountHash) return undefined;
  return db
    .prepare(
      `SELECT wba.id,
              COALESCE(NULLIF(wba.record_code, ''), 'BNK-' || printf('%04d', wba.id)) as record_code,
              wba.worker_id,
              COALESCE(w.name, wba.account_holder_name, 'Unknown Worker') as worker_name,
              COALESCE(NULLIF(w.staff_code, ''), 'W-' || wba.worker_id) as staff_code,
              wba.bank_name,
              wba.ifsc_code,
              wba.account_number_masked,
              wba.account_number_hash,
              COALESCE(wba.is_deleted, 0) as is_deleted
       FROM worker_bank_accounts wba
       LEFT JOIN workers w ON w.id = wba.worker_id
       WHERE wba.account_number_hash = ?
         AND COALESCE(wba.is_deleted, 0) = 0
       LIMIT 1`
    )
    .get(accountHash) as ExistingBankAccountInfo | undefined;
}

function findAnyBankByWorkerId(workerId: number): ExistingBankAccountInfo | undefined {
  return db
    .prepare(
      `SELECT wba.id,
              COALESCE(NULLIF(wba.record_code, ''), 'BNK-' || printf('%04d', wba.id)) as record_code,
              wba.worker_id,
              COALESCE(w.name, wba.account_holder_name, 'Unknown Worker') as worker_name,
              COALESCE(NULLIF(w.staff_code, ''), 'W-' || wba.worker_id) as staff_code,
              wba.bank_name,
              wba.ifsc_code,
              wba.account_number_masked,
              wba.account_number_hash,
              COALESCE(wba.is_deleted, 0) as is_deleted
       FROM worker_bank_accounts wba
       LEFT JOIN workers w ON w.id = wba.worker_id
       WHERE wba.worker_id = ?
       LIMIT 1`
    )
    .get(workerId) as ExistingBankAccountInfo | undefined;
}

function allocateNextRecordCode(reservedCodes: Set<string>): string {
  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(id), 0) as max_id FROM worker_bank_accounts`)
    .get() as { max_id: number };
  let seq = Number(maxRow?.max_id || 0) + 1;
  while (seq < 1000000) {
    const candidate = `BNK-${String(seq).padStart(4, '0')}`;
    if (!reservedCodes.has(candidate)) {
      const exists = db
        .prepare(`SELECT 1 FROM worker_bank_accounts WHERE record_code = ? LIMIT 1`)
        .get(candidate);
      if (!exists) {
        reservedCodes.add(candidate);
        return candidate;
      }
    }
    seq += 1;
  }
  const fallback = `BNK-${Date.now()}`;
  reservedCodes.add(fallback);
  return fallback;
}

function statusLabelFor(status: BankImportRowStatus): string {
  switch (status) {
    case 'NEW_VALID':
      return 'New Valid';
    case 'EXISTING_DUPLICATE':
      return 'Existing Duplicate (Skipped)';
    case 'MANUAL_REVIEW':
      return 'Manual Review Required';
    case 'INVALID':
      return 'Invalid / Incomplete';
  }
}

interface NormalizedBankInput {
  rowNo: number;
  workerIdOrCode: string;
  workerName: string;
  bankName: string;
  accountHolderName: string;
  accountNumber: string;
  accountNumberMasked: string;
  accountNumberHash: string;
  ifscCode: string;
  branchName: string;
  upiId: string;
  remarks: string;
  branchAutoDetected: boolean;
  bankAutoDetected: boolean;
}

function normalizeRowFields(
  raw: Record<string, unknown>,
  rowIndex: number,
  ifscMap: Map<string, IfscLookupResult>
): NormalizedBankInput {
  const rowNo = Number(raw._row_no) > 0 ? Number(raw._row_no) : rowIndex + 1;
  const workerIdOrCode = cleanText(raw.worker_id_or_code ?? raw.staff_code ?? raw.worker_id ?? '', 60);
  const workerName = cleanText(raw.worker_name ?? raw.employee_name ?? raw.name ?? '', 140);
  let bankName = cleanText(raw.bank_name ?? '', 120);
  const accountHolderName = cleanText(raw.account_holder_name ?? raw.holder_name ?? '', 120);
  const accountNumber = normalizeAccountNumber(String(raw.account_number ?? raw.account_no ?? ''));
  const ifscCode = normalizeAndFixIfsc(String(raw.ifsc_code ?? raw.ifsc ?? ''));
  let branchName = cleanText(raw.branch_name ?? raw.branch ?? '', 120);
  const upiId = normalizeUpiId(String(raw.upi_id ?? ''));
  const remarks = cleanText(raw.remarks ?? '', 400);

  let branchAutoDetected = false;
  let bankAutoDetected = false;

  if (isValidIfscCode(ifscCode)) {
    const lookedUp = ifscMap.get(ifscCode);
    if (lookedUp) {
      if (!branchName && lookedUp.branch_name) {
        branchName = lookedUp.branch_name.slice(0, 120);
        branchAutoDetected = true;
      }
      if (!bankName && lookedUp.bank_name) {
        bankName = lookedUp.bank_name.slice(0, 120);
        bankAutoDetected = true;
      }
    }
  }

  const accountNumberMasked = accountNumber ? maskAccountNumber(accountNumber) : '';
  const accountNumberHash = isValidAccountNumber(accountNumber) ? hashBankAccountNumber(accountNumber) : '';

  return {
    rowNo,
    workerIdOrCode,
    workerName,
    bankName,
    accountHolderName,
    accountNumber,
    accountNumberMasked,
    accountNumberHash,
    ifscCode,
    branchName,
    upiId,
    remarks,
    branchAutoDetected,
    bankAutoDetected,
  };
}

interface ClassificationOutcome {
  status: BankImportRowStatus;
  reason: string;
  worker: ScopedWorker | null;
  conflictWorkerId?: number | null;
  conflictWorkerName?: string;
  conflictStaffCode?: string;
  existingRecordCode?: string;
}

function classifySingleBankRow(
  user: AuthUser,
  input: NormalizedBankInput,
  seenFileHashes: Map<string, { rowNo: number; workerId: number; staffCode: string; workerName: string }>,
  seenFileWorkers: Map<number, { rowNo: number; accountHash: string; masked: string }>
): ClassificationOutcome {
  // 1. Validate core account & IFSC syntax first
  const validationErrors: string[] = [];
  if (!input.accountNumber) {
    validationErrors.push('Account number is missing');
  } else if (!isValidAccountNumber(input.accountNumber)) {
    validationErrors.push('Account number must be 9–18 numeric digits');
  }

  if (!input.ifscCode) {
    validationErrors.push('IFSC code is missing');
  } else if (!isValidIfscCode(input.ifscCode)) {
    validationErrors.push('Invalid 11-character RBI IFSC format (e.g. SBIN0001234)');
  }

  if (!input.bankName) {
    validationErrors.push('Bank name is missing');
  }

  if (input.upiId && !isValidUpiId(input.upiId)) {
    validationErrors.push('Invalid UPI ID format');
  }

  if (!input.workerIdOrCode && !input.workerName) {
    validationErrors.push('Worker ID or Worker Name is required');
  }

  // Check if this account number ALREADY belongs to someone in DB before rejecting worker lookup
  const existingByHash = input.accountNumberHash ? findActiveBankByAccountHash(input.accountNumberHash) : undefined;

  if (validationErrors.length > 0) {
    return {
      status: 'INVALID',
      reason: validationErrors.join('; '),
      worker: null,
    };
  }

  // 2. Resolve worker in authorized scope
  const workerRes = resolveBankImportWorker(user, input.workerIdOrCode, input.workerName);
  if (workerRes.kind === 'ambiguous') {
    return {
      status: 'MANUAL_REVIEW',
      reason: `Multiple workers (${workerRes.count}) share the name "${input.workerName}" (${workerRes.candidates.join(', ')}). Enter exact Worker ID to prevent mis-linking.`,
      worker: null,
    };
  }
  if (workerRes.kind === 'not_found') {
    if (existingByHash) {
      return {
        status: 'MANUAL_REVIEW',
        reason: `Account ${input.accountNumberMasked} already belongs to existing worker ${existingByHash.worker_name} (${existingByHash.staff_code}, ${existingByHash.record_code}), and imported worker "${input.workerIdOrCode || input.workerName}" was not found. Flagged for manual review.`,
        worker: null,
        conflictWorkerId: existingByHash.worker_id,
        conflictWorkerName: existingByHash.worker_name,
        conflictStaffCode: existingByHash.staff_code,
        existingRecordCode: existingByHash.record_code,
      };
    }
    return {
      status: 'INVALID',
      reason: `Worker "${input.workerIdOrCode || input.workerName}" not found in your authorized manpower records.`,
      worker: null,
    };
  }

  const worker = workerRes.worker;

  // 3. Check existing database by account_number_hash (global uniqueness across all workers)
  if (existingByHash) {
    if (existingByHash.worker_id === worker.id) {
      return {
        status: 'EXISTING_DUPLICATE',
        reason: `Account ${existingByHash.account_number_masked} already exists for ${worker.name} (${worker.staff_code}, ${existingByHash.record_code}). Skipped safely — existing record preserved untouched.`,
        worker,
        existingRecordCode: existingByHash.record_code,
      };
    }
    return {
      status: 'MANUAL_REVIEW',
      reason: `Account ${existingByHash.account_number_masked} already belongs to another worker: ${existingByHash.worker_name} (${existingByHash.staff_code}, ${existingByHash.record_code}). Flagged for manual review — never auto-transferred.`,
      worker,
      conflictWorkerId: existingByHash.worker_id,
      conflictWorkerName: existingByHash.worker_name,
      conflictStaffCode: existingByHash.staff_code,
      existingRecordCode: existingByHash.record_code,
    };
  }

  // 4. Check existing database by worker_id (both active AND soft-deleted, since worker_id is UNIQUE)
  const existingByWorker = findAnyBankByWorkerId(worker.id);
  if (existingByWorker) {
    if (existingByWorker.is_deleted === 0 && existingByWorker.account_number_hash === input.accountNumberHash) {
      return {
        status: 'EXISTING_DUPLICATE',
        reason: `Bank account already exists for ${worker.name} (${worker.staff_code}, ${existingByWorker.record_code}). Skipped safely — existing record preserved untouched.`,
        worker,
        existingRecordCode: existingByWorker.record_code,
      };
    }
    if (existingByWorker.is_deleted === 0) {
      return {
        status: 'MANUAL_REVIEW',
        reason: `${worker.name} (${worker.staff_code}) already has an existing bank account (${existingByWorker.record_code}, ${existingByWorker.account_number_masked} / ${existingByWorker.ifsc_code}). Existing record will NOT be overwritten — review manually.`,
        worker,
        existingRecordCode: existingByWorker.record_code,
      };
    }
    return {
      status: 'MANUAL_REVIEW',
      reason: `${worker.name} (${worker.staff_code}) has an archived bank account record (${existingByWorker.record_code}). Skipped during INSERT-only import — review manually.`,
      worker,
      existingRecordCode: existingByWorker.record_code,
    };
  }

  // 5. Check duplicates / conflicts within the uploaded file itself
  const prevByHash = seenFileHashes.get(input.accountNumberHash);
  if (prevByHash) {
    if (prevByHash.workerId === worker.id) {
      return {
        status: 'EXISTING_DUPLICATE',
        reason: `Duplicate of row #${prevByHash.rowNo} in this file for ${worker.name} (${worker.staff_code}). Skipped safely.`,
        worker,
      };
    }
    return {
      status: 'MANUAL_REVIEW',
      reason: `Account ${input.accountNumberMasked} conflicts with row #${prevByHash.rowNo} (${prevByHash.workerName} / ${prevByHash.staffCode}) in this file. Flagged for manual review.`,
      worker,
      conflictWorkerId: prevByHash.workerId,
      conflictWorkerName: prevByHash.workerName,
      conflictStaffCode: prevByHash.staffCode,
    };
  }

  const prevByWorker = seenFileWorkers.get(worker.id);
  if (prevByWorker) {
    if (prevByWorker.accountHash === input.accountNumberHash) {
      return {
        status: 'EXISTING_DUPLICATE',
        reason: `Duplicate of row #${prevByWorker.rowNo} in this file for ${worker.name} (${worker.staff_code}). Skipped safely.`,
        worker,
      };
    }
    return {
      status: 'MANUAL_REVIEW',
      reason: `${worker.name} (${worker.staff_code}) appears again with a different account number (first seen in row #${prevByWorker.rowNo} with ${prevByWorker.masked}). Flagged for manual review.`,
      worker,
    };
  }

  // Valid new record! Reserve in file-level trackers so subsequent rows detect duplicates accurately
  seenFileHashes.set(input.accountNumberHash, {
    rowNo: input.rowNo,
    workerId: worker.id,
    staffCode: worker.staff_code,
    workerName: worker.name,
  });
  seenFileWorkers.set(worker.id, {
    rowNo: input.rowNo,
    accountHash: input.accountNumberHash,
    masked: input.accountNumberMasked,
  });

  const autoNotes: string[] = [];
  if (input.bankAutoDetected) autoNotes.push(`Bank auto-detected (${input.bankName})`);
  if (input.branchAutoDetected) autoNotes.push(`Branch auto-detected from IFSC (${input.branchName})`);
  const extra = autoNotes.length > 0 ? ` · ${autoNotes.join('; ')}` : '';

  return {
    status: 'NEW_VALID',
    reason: `Ready to insert for ${worker.name} (${worker.staff_code})${extra}`,
    worker,
  };
}

/**
 * Validates and classifies extracted bank account rows against live database records
 * WITHOUT writing or modifying any database rows.
 * Also auto-detects missing Branch Name / Bank Name from valid 11-character IFSC codes.
 */
export async function previewBankAccountImportRows(
  user: AuthUser,
  rawRows: Record<string, unknown>[]
): Promise<BankImportPreviewResult> {
  const ifscCodesToLookup: string[] = [];
  for (const raw of rawRows) {
    const ifsc = normalizeAndFixIfsc(String(raw.ifsc_code ?? raw.ifsc ?? ''));
    const hasBranch = cleanText(raw.branch_name ?? raw.branch ?? '').length > 0;
    const hasBank = cleanText(raw.bank_name ?? '').length > 0;
    if (isValidIfscCode(ifsc) && (!hasBranch || !hasBank)) {
      ifscCodesToLookup.push(ifsc);
    }
  }

  const ifscMap = ifscCodesToLookup.length > 0 ? await lookupIfscBatch(ifscCodesToLookup) : new Map<string, IfscLookupResult>();

  const seenFileHashes = new Map<string, { rowNo: number; workerId: number; staffCode: string; workerName: string }>();
  const seenFileWorkers = new Map<number, { rowNo: number; accountHash: string; masked: string }>();

  const summary: BankImportPreviewSummary = {
    total_rows: rawRows.length,
    new_valid: 0,
    existing_duplicates: 0,
    invalid_rows: 0,
    manual_review: 0,
  };

  let autoDetectedBranchCount = 0;

  const previewRows: BankImportPreviewRow[] = rawRows.map((raw, index) => {
    const input = normalizeRowFields(raw, index, ifscMap);
    if (input.branchAutoDetected) autoDetectedBranchCount += 1;

    const classification = classifySingleBankRow(user, input, seenFileHashes, seenFileWorkers);

    if (classification.status === 'NEW_VALID') summary.new_valid += 1;
    else if (classification.status === 'EXISTING_DUPLICATE') summary.existing_duplicates += 1;
    else if (classification.status === 'MANUAL_REVIEW') summary.manual_review += 1;
    else summary.invalid_rows += 1;

    const resolvedWorker = classification.worker;

    return {
      ...raw,
      worker_id_or_code: resolvedWorker?.staff_code || input.workerIdOrCode,
      worker_name: resolvedWorker?.name || input.workerName,
      bank_name: input.bankName,
      account_holder_name: input.accountHolderName || resolvedWorker?.name || input.workerName,
      account_number: input.accountNumber,
      ifsc_code: input.ifscCode,
      branch_name: input.branchName,
      upi_id: input.upiId,
      remarks: input.remarks,
      _row_no: input.rowNo,
      _selected: classification.status === 'NEW_VALID',
      _status: classification.status,
      _status_label: statusLabelFor(classification.status),
      _reason: classification.reason,
      _note: classification.reason,
      _resolved_worker_id: resolvedWorker?.id ?? null,
      _resolved_staff_code: resolvedWorker?.staff_code || '',
      _resolved_worker_name: resolvedWorker?.name || '',
      _account_number_masked: input.accountNumberMasked,
      _branch_auto_detected: input.branchAutoDetected,
      _bank_auto_detected: input.bankAutoDetected,
      ...(classification.conflictWorkerId ? { _conflict_worker_id: classification.conflictWorkerId } : {}),
      ...(classification.conflictWorkerName ? { _conflict_worker_name: classification.conflictWorkerName } : {}),
      ...(classification.conflictStaffCode ? { _conflict_staff_code: classification.conflictStaffCode } : {}),
      ...(classification.existingRecordCode ? { _existing_record_code: classification.existingRecordCode } : {}),
    };
  });

  const warnings: string[] = [];
  if (autoDetectedBranchCount > 0) {
    warnings.push(`Auto-detected branch name from IFSC code for ${autoDetectedBranchCount} row(s).`);
  }
  if (summary.existing_duplicates > 0) {
    warnings.push(
      `${summary.existing_duplicates} existing duplicate account(s) detected — they will be skipped safely and existing database records will NOT be modified.`
    );
  }
  if (summary.manual_review > 0) {
    warnings.push(
      `${summary.manual_review} row(s) flagged for manual review (account belongs to another worker, worker already has a different/archived account, or ambiguous name) — they will NOT be auto-transferred or overwritten.`
    );
  }
  if (summary.invalid_rows > 0) {
    warnings.push(
      `${summary.invalid_rows} invalid/incomplete row(s) detected — fix them or proceed to import only the ${summary.new_valid} valid new account(s).`
    );
  }

  return { rows: previewRows, summary, warnings };
}

/**
 * STRICT INSERT-ONLY Bank Account Import Commit.
 * - NEVER deletes, overwrites, resets, updates, or replaces any existing bank account or worker record.
 * - Re-validates every row inside the SQLite transaction right before inserting.
 * - Uses per-row SAVEPOINT isolation so a single row error NEVER blocks or rolls back valid new records
 *   and NEVER touches previously saved database data.
 * - Writes an immutable 'CREATED' audit trail entry for every newly inserted account.
 */
export async function commitBankAccountImportRows(
  user: AuthUser,
  rawRows: Record<string, unknown>[],
  meta?: { source_filename?: string; source_type?: string }
): Promise<BankImportCommitResult> {
  if ((user.role !== 'admin' && user.role !== 'manager') || isSupervisorUser(user)) {
    throw new Error('Access denied: Only authorized Admin or Manager accounts can import worker bank accounts.');
  }

  // Pre-resolve missing branches/bank names from IFSC before opening SQLite transaction (no async inside better-sqlite3 transaction)
  const ifscCodesToLookup: string[] = [];
  for (const raw of rawRows) {
    const ifsc = normalizeAndFixIfsc(String(raw.ifsc_code ?? raw.ifsc ?? ''));
    const hasBranch = cleanText(raw.branch_name ?? raw.branch ?? '').length > 0;
    const hasBank = cleanText(raw.bank_name ?? '').length > 0;
    if (isValidIfscCode(ifsc) && (!hasBranch || !hasBank)) {
      ifscCodesToLookup.push(ifsc);
    }
  }
  const ifscMap = ifscCodesToLookup.length > 0 ? await lookupIfscBatch(ifscCodesToLookup) : new Map<string, IfscLookupResult>();

  const result: BankImportCommitResult = {
    total_submitted: rawRows.length,
    added_count: 0,
    skipped_existing_count: 0,
    manual_review_count: 0,
    invalid_count: 0,
    failed_count: 0,
    added_rows: [],
    skipped_rows: [],
    manual_review_rows: [],
    invalid_rows: [],
    failed_rows: [],
  };

  const sourceTag = [meta?.source_type, meta?.source_filename].filter(Boolean).join(': ').slice(0, 140);

  const insertAccountStmt = db.prepare(
    `INSERT INTO worker_bank_accounts (
      record_code, worker_id, location_id, designation, account_status,
      bank_name, account_holder_name,
      account_number_enc, account_number_masked, account_last4, account_number_hash,
      ifsc_code, branch_name, upi_id_enc, upi_id_masked,
      verification_status, verification_remarks,
      created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, datetime('now'), datetime('now'))`
  );

  const insertAuditStmt = db.prepare(
    `INSERT INTO worker_bank_account_audit (
      bank_account_id, worker_id, location_id, action,
      previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
      actor_id, actor_name, actor_role
    ) VALUES (?, ?, ?, 'CREATED', '{}', ?, ?, ?, ?, ?, ?)`
  );

  const runBatch = db.transaction(() => {
    const seenFileHashes = new Map<string, { rowNo: number; workerId: number; staffCode: string; workerName: string }>();
    const seenFileWorkers = new Map<number, { rowNo: number; accountHash: string; masked: string }>();
    const reservedCodes = new Set<string>();

    for (let i = 0; i < rawRows.length; i++) {
      const raw = rawRows[i] || {};
      const input = normalizeRowFields(raw, i, ifscMap);
      const classification = classifySingleBankRow(user, input, seenFileHashes, seenFileWorkers);

      const baseOutcome = {
        row_no: input.rowNo,
        worker_id: classification.worker?.id ?? null,
        staff_code: classification.worker?.staff_code || input.workerIdOrCode,
        worker_name: classification.worker?.name || input.workerName,
        bank_name: input.bankName,
        ifsc_code: input.ifscCode,
        branch_name: input.branchName,
        account_number_masked: input.accountNumberMasked,
      };

      if (classification.status === 'EXISTING_DUPLICATE') {
        result.skipped_existing_count += 1;
        result.skipped_rows.push({
          ...baseOutcome,
          record_code: classification.existingRecordCode,
          status: 'EXISTING_DUPLICATE',
          reason: classification.reason,
        });
        continue;
      }

      if (classification.status === 'MANUAL_REVIEW') {
        result.manual_review_count += 1;
        result.manual_review_rows.push({
          ...baseOutcome,
          record_code: classification.existingRecordCode,
          status: 'MANUAL_REVIEW',
          reason: classification.reason,
        });
        continue;
      }

      if (classification.status === 'INVALID' || !classification.worker) {
        result.invalid_count += 1;
        result.invalid_rows.push({
          ...baseOutcome,
          status: 'INVALID',
          reason: classification.reason,
        });
        continue;
      }

      const worker = classification.worker;
      const savepointName = `bank_imp_r_${i}`;
      const recordCode = allocateNextRecordCode(reservedCodes);
      const accountHolder = input.accountHolderName || worker.name;
      const accountEnc = encryptBankSecret(input.accountNumber);
      const accountLast4 = extractAccountLast4(input.accountNumber);
      const upiEnc = input.upiId ? encryptBankSecret(input.upiId) : '';
      const upiMasked = input.upiId ? maskUpiId(input.upiId) : '';
      const importRemarks = (
        input.remarks ||
        (sourceTag ? `Imported via Bank Account Import (${sourceTag})` : 'Imported via Bank Account Import')
      ).slice(0, 400);

      try {
        db.exec(`SAVEPOINT ${savepointName}`);

        const info = insertAccountStmt.run(
          recordCode,
          worker.id,
          worker.location_id,
          worker.designation || 'Worker',
          input.bankName,
          accountHolder,
          accountEnc,
          input.accountNumberMasked,
          accountLast4,
          input.accountNumberHash,
          input.ifscCode,
          input.branchName,
          upiEnc,
          upiMasked,
          importRemarks,
          user.id,
          user.id
        );

        const newBankAccountId = Number(info.lastInsertRowid);
        const changedFields = [
          'bank_name',
          'account_holder_name',
          'account_number',
          'ifsc_code',
          ...(input.branchName ? ['branch_name'] : []),
          ...(upiMasked ? ['upi_id'] : []),
        ];

        const maskedSnapshot = {
          record_code: recordCode,
          designation: worker.designation || 'Worker',
          bank_name: input.bankName,
          account_holder_name: accountHolder,
          account_number_masked: input.accountNumberMasked,
          ifsc_code: input.ifscCode,
          branch_name: input.branchName,
          upi_id_masked: upiMasked,
          proof_file_id: null,
          account_status: 'Active',
          verification_status: 'Pending',
          verification_remarks: importRemarks,
        };

        insertAuditStmt.run(
          newBankAccountId,
          worker.id,
          worker.location_id,
          JSON.stringify(maskedSnapshot),
          changedFields.join(', '),
          importRemarks,
          user.id,
          user.full_name,
          user.role
        );

        db.exec(`RELEASE SAVEPOINT ${savepointName}`);

        result.added_count += 1;
        result.added_rows.push({
          ...baseOutcome,
          record_code: recordCode,
          status: 'ADDED',
          reason: input.branchAutoDetected
            ? `Added (${recordCode}) · Branch auto-detected from IFSC`
            : `Added (${recordCode})`,
        });
      } catch (err: unknown) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          db.exec(`RELEASE SAVEPOINT ${savepointName}`);
        } catch {
          // Ignore savepoint cleanup error if already rolled back
        }

        const rawMsg = err instanceof Error ? err.message : 'Database insert error';
        if (/UNIQUE constraint failed/i.test(rawMsg)) {
          result.skipped_existing_count += 1;
          result.skipped_rows.push({
            ...baseOutcome,
            status: 'EXISTING_DUPLICATE',
            reason: 'Skipped safely: database uniqueness constraint prevented duplicate account or duplicate worker bank entry.',
          });
        } else {
          result.failed_count += 1;
          result.failed_rows.push({
            ...baseOutcome,
            status: 'FAILED',
            reason: `Insert failed (isolated to this row; existing records untouched): ${rawMsg}`,
          });
        }
      }
    }
  });

  runBatch();
  return result;
}
