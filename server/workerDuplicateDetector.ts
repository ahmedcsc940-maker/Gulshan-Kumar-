import { db } from './db.ts';
import type { AuthUser } from './auth.ts';

export type DuplicateCheckStatus = 'NONE' | 'POSSIBLE_DUPLICATE' | 'VERIFY_WORKER_DETAILS';
export type DuplicateWarningLabel = '' | '⚠ Duplicate Name Found';
export type DuplicateReviewStatus = 'Pending' | 'Approved' | 'Ignored' | 'Merged' | 'Confirmed Same Person' | 'Confirmed Different People';
export type DbDuplicateReviewStatus = 'Pending' | 'Confirmed Same Person' | 'Confirmed Different People';
export type DuplicateDecisionAction = 'Pending' | 'Approved' | 'Ignored' | 'Merged';

export const DUPLICATE_NAME_WARNING_LABEL = '⚠ Duplicate Name Found' as const;

export interface WorkerIdentityCandidate {
  name?: string | null;
  date_of_birth?: string | null;
  mobile?: string | null;
  exclude_worker_id?: number | null;
}

export interface DuplicateWorkerMatch {
  worker_id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  is_active: number;
  match_type: Exclude<DuplicateCheckStatus, 'NONE'>;
  warning_label: Exclude<DuplicateWarningLabel, ''>;
  reason: string;
  matched_fields: Array<'name'>;
  differing_fields: Array<'date_of_birth' | 'mobile'>;
}

export interface DuplicateEvaluationResult {
  status: DuplicateCheckStatus;
  warning_label: DuplicateWarningLabel;
  summary_message: string;
  matches: DuplicateWorkerMatch[];
}

export interface DuplicateWorkerBrief {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  is_active: number;
  attendance_count?: number;
  payment_count?: number;
  document_count?: number;
  has_bank_account?: boolean;
}

export interface ExistingDuplicatePair {
  pair_key: string;
  worker_a: DuplicateWorkerBrief;
  worker_b: DuplicateWorkerBrief;
  match_type: Exclude<DuplicateCheckStatus, 'NONE'>;
  warning_label: Exclude<DuplicateWarningLabel, ''>;
  reason: string;
  /** Canonical UI/API status: 'Pending', 'Approved', or 'Ignored' (merged pairs live in Merge History). */
  status: 'Pending' | 'Approved' | 'Ignored';
  /** Backward-compatible review status field mapped to 'Pending' | 'Approved' | 'Ignored' */
  review_status: 'Pending' | 'Approved' | 'Ignored';
  decision_action?: DuplicateDecisionAction;
  reviewed_by_name: string;
  reviewed_at: string | null;
  review_notes: string;
}

export interface DuplicateNameGroup {
  normalized_name: string;
  display_name: string;
  workers: DuplicateWorkerBrief[];
  pairs: ExistingDuplicatePair[];
  pending_pair_count: number;
  approved_pair_count: number;
  ignored_pair_count: number;
  recommended_master_id: number;
}

/**
 * Normalizes a worker's full name for case- and whitespace-insensitive comparison.
 */
export function normalizeWorkerName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Normalizes a Date of Birth string into canonical YYYY-MM-DD (used for clean display/storage,
 * NEVER used to suppress or filter duplicate name detection).
 */
export function normalizeWorkerDob(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';

  const isoPrefix = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoPrefix) {
    const y = Number(isoPrefix[1]);
    const m = Number(isoPrefix[2]);
    const d = Number(isoPrefix[3]);
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmy) {
    let y = Number(dmy[3]);
    if (y < 100) y = y >= 40 ? 1900 + y : 2000 + y;
    const m = Number(dmy[2]);
    const d = Number(dmy[1]);
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return '';
}

/**
 * Normalizes Indian / international phone numbers for clean storage/display
 * (NEVER used to suppress duplicate name detection).
 */
export function normalizeWorkerMobile(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length >= 10 && digits.length <= 13) {
    return digits.slice(-10);
  }
  return digits.length >= 7 ? digits : '';
}

/**
 * Name-Only Duplicate Detection Rule:
 * - Compares ONLY the worker's normalized full name.
 * - Does NOT compare DOB, mobile number, Aadhaar number, or any other field.
 * - SAME NAME = SHOW DUPLICATE ("⚠ Duplicate Name Found"), even if DOB or mobile differs.
 */
export function compareWorkerIdentity(
  candidate: { name?: unknown; date_of_birth?: unknown; mobile?: unknown },
  existing: { name?: unknown; date_of_birth?: unknown; mobile?: unknown }
): {
  match_type: DuplicateCheckStatus;
  warning_label: DuplicateWarningLabel;
  reason: string;
  matched_fields: Array<'name'>;
  differing_fields: Array<'date_of_birth' | 'mobile'>;
} {
  const cName = normalizeWorkerName(candidate.name);
  const eName = normalizeWorkerName(existing.name);
  if (!cName || !eName || cName !== eName) {
    return {
      match_type: 'NONE',
      warning_label: '',
      reason: '',
      matched_fields: [],
      differing_fields: [],
    };
  }

  return {
    match_type: 'POSSIBLE_DUPLICATE',
    warning_label: DUPLICATE_NAME_WARNING_LABEL,
    reason: 'Same worker name exists in manpower records — Admin must review and choose Approve Duplicate, Merge Records, or Ignore Warning.',
    matched_fields: ['name'],
    differing_fields: [],
  };
}

interface DbWorkerBasicRow {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  is_active: number;
}

export function normalizeReviewPairIds(id1: number, id2: number): [number, number] {
  return id1 < id2 ? [id1, id2] : [id2, id1];
}

export function ensureWorkerDuplicateReviewsTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS worker_duplicate_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      worker_a_id INTEGER NOT NULL,
      worker_b_id INTEGER NOT NULL,
      match_type TEXT NOT NULL CHECK (match_type IN ('POSSIBLE_DUPLICATE', 'VERIFY_WORKER_DETAILS')),
      match_reason TEXT NOT NULL DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'Pending' CHECK (review_status IN ('Pending', 'Confirmed Same Person', 'Confirmed Different People')),
      decision_action TEXT NOT NULL DEFAULT '',
      reviewed_by INTEGER,
      reviewed_by_name TEXT DEFAULT '',
      reviewed_at TEXT,
      review_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(worker_a_id, worker_b_id),
      FOREIGN KEY (worker_a_id) REFERENCES workers(id) ON DELETE CASCADE,
      FOREIGN KEY (worker_b_id) REFERENCES workers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_worker_dup_reviews_status ON worker_duplicate_reviews(review_status);
  `);
  try {
    const cols = db.prepare(`PRAGMA table_info(worker_duplicate_reviews)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'decision_action')) {
      db.exec(`ALTER TABLE worker_duplicate_reviews ADD COLUMN decision_action TEXT NOT NULL DEFAULT ''`);
    }
  } catch {
    // non-fatal
  }
}

function loadIgnoredPairKeySet(): Set<string> {
  const resolved = new Set<string>();
  try {
    const rows = db
      .prepare(
        `SELECT worker_a_id, worker_b_id
         FROM worker_duplicate_reviews
         WHERE review_status = 'Confirmed Different People'`
      )
      .all() as Array<{ worker_a_id: number; worker_b_id: number }>;
    for (const r of rows) {
      const [a, b] = normalizeReviewPairIds(Number(r.worker_a_id), Number(r.worker_b_id));
      resolved.add(`${a}:${b}`);
    }
  } catch {
    // Non-fatal if table is newly initializing
  }
  return resolved;
}

export function mapApiStatusToDbStatus(status: DuplicateReviewStatus): DbDuplicateReviewStatus {
  if (status === 'Approved' || status === 'Ignored' || status === 'Confirmed Different People') {
    return 'Confirmed Different People';
  }
  if (status === 'Merged' || status === 'Confirmed Same Person') {
    return 'Confirmed Same Person';
  }
  return 'Pending';
}

export function mapApiStatusToDecisionAction(status: DuplicateReviewStatus): DuplicateDecisionAction {
  if (status === 'Approved') return 'Approved';
  if (status === 'Ignored' || status === 'Confirmed Different People') return 'Ignored';
  if (status === 'Merged' || status === 'Confirmed Same Person') return 'Merged';
  return 'Pending';
}

export function mapDbStatusToUiStatus(
  dbStatus: string | undefined,
  decisionAction?: string | null
): 'Pending' | 'Approved' | 'Ignored' {
  if (dbStatus === 'Confirmed Different People') {
    if (decisionAction === 'Approved') return 'Approved';
    return 'Ignored';
  }
  return 'Pending';
}

/**
 * Checks a candidate worker against existing non-deleted manpower records using NAME ONLY.
 * - When `exclude_worker_id` is supplied (editing an existing worker), any pair that the Admin
 *   explicitly marked as Ignored (`Confirmed Different People`) is skipped for that exact pair.
 * - New worker entries (no `exclude_worker_id`) ALWAYS detect all same-name existing workers.
 */
export function evaluateWorkerDuplicateAgainstDb(candidate: WorkerIdentityCandidate): DuplicateEvaluationResult {
  const normName = normalizeWorkerName(candidate.name);
  if (!normName) {
    return { status: 'NONE', warning_label: '', summary_message: '', matches: [] };
  }

  const rows = db
    .prepare(
      `SELECT w.id, COALESCE(w.staff_code, '') as staff_code, w.name, COALESCE(w.father_name, '') as father_name,
              COALESCE(w.date_of_birth, '') as date_of_birth, COALESCE(w.mobile, '') as mobile,
              COALESCE(w.designation, '') as designation, w.location_id, l.name as location_name,
              w.contract_id, c.work_order_number, w.is_active
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE COALESCE(w.is_deleted, 0) = 0`
    )
    .all() as DbWorkerBasicRow[];

  const excludeId = candidate.exclude_worker_id ? Number(candidate.exclude_worker_id) : null;
  const ignoredPairKeys = excludeId ? loadIgnoredPairKeySet() : null;

  const matches: DuplicateWorkerMatch[] = [];
  for (const row of rows) {
    if (excludeId && Number(row.id) === excludeId) {
      continue;
    }
    const cmp = compareWorkerIdentity(candidate, row);
    if (cmp.match_type === 'NONE') continue;

    // Respect explicit pairwise Ignore ONLY for that exact existing worker pair
    if (excludeId && ignoredPairKeys) {
      const [aId, bId] = normalizeReviewPairIds(excludeId, row.id);
      if (ignoredPairKeys.has(`${aId}:${bId}`)) {
        continue;
      }
    }

    matches.push({
      worker_id: row.id,
      staff_code: row.staff_code || `W-${row.id}`,
      name: row.name,
      father_name: row.father_name || '',
      date_of_birth: row.date_of_birth || '',
      mobile: row.mobile || '',
      designation: row.designation || '',
      location_id: row.location_id,
      location_name: row.location_name,
      contract_id: row.contract_id,
      work_order_number: row.work_order_number,
      is_active: row.is_active,
      match_type: cmp.match_type,
      warning_label: DUPLICATE_NAME_WARNING_LABEL,
      reason: cmp.reason,
      matched_fields: ['name'],
      differing_fields: [],
    });
  }

  matches.sort((a, b) => a.worker_id - b.worker_id);

  if (matches.length === 0) {
    return { status: 'NONE', warning_label: '', summary_message: '', matches: [] };
  }

  const displayName = String(candidate.name || matches[0].name).trim();
  const summaryMessage = `${DUPLICATE_NAME_WARNING_LABEL}: ${matches.length} existing manpower record(s) already have the name "${displayName}". Review Worker ID, DOB, Mobile Number, and Location below — Admin must choose Approve Duplicate, Merge Records, or Ignore Warning.`;

  return {
    status: 'POSSIBLE_DUPLICATE',
    warning_label: DUPLICATE_NAME_WARNING_LABEL,
    summary_message: summaryMessage,
    matches,
  };
}

function getLinkedCountMap(workerIds: number[]): Map<
  number,
  { attendance_count: number; payment_count: number; document_count: number; has_bank_account: boolean }
> {
  const map = new Map<
    number,
    { attendance_count: number; payment_count: number; document_count: number; has_bank_account: boolean }
  >();
  if (workerIds.length === 0) return map;
  for (const id of workerIds) {
    map.set(id, { attendance_count: 0, payment_count: 0, document_count: 0, has_bank_account: false });
  }
  const placeholders = workerIds.map(() => '?').join(', ');

  try {
    const attRows = db
      .prepare(`SELECT worker_id, COUNT(*) as c FROM attendance WHERE worker_id IN (${placeholders}) GROUP BY worker_id`)
      .all(...workerIds) as Array<{ worker_id: number; c: number }>;
    for (const r of attRows) {
      const entry = map.get(Number(r.worker_id));
      if (entry) entry.attendance_count = Number(r.c || 0);
    }
  } catch {
    // non-fatal
  }

  try {
    const payRows = db
      .prepare(
        `SELECT worker_id, COUNT(*) as c FROM labour_payments WHERE worker_id IN (${placeholders}) AND COALESCE(is_deleted, 0) = 0 GROUP BY worker_id`
      )
      .all(...workerIds) as Array<{ worker_id: number; c: number }>;
    for (const r of payRows) {
      const entry = map.get(Number(r.worker_id));
      if (entry) entry.payment_count = Number(r.c || 0);
    }
  } catch {
    // non-fatal
  }

  try {
    const docRows = db
      .prepare(
        `SELECT worker_id, COUNT(*) as c FROM worker_documents WHERE worker_id IN (${placeholders}) AND COALESCE(is_deleted, 0) = 0 GROUP BY worker_id`
      )
      .all(...workerIds) as Array<{ worker_id: number; c: number }>;
    for (const r of docRows) {
      const entry = map.get(Number(r.worker_id));
      if (entry) entry.document_count = Number(r.c || 0);
    }
  } catch {
    // non-fatal
  }

  try {
    const bankRows = db
      .prepare(
        `SELECT worker_id FROM worker_bank_accounts WHERE worker_id IN (${placeholders}) AND COALESCE(is_deleted, 0) = 0`
      )
      .all(...workerIds) as Array<{ worker_id: number }>;
    for (const r of bankRows) {
      const entry = map.get(Number(r.worker_id));
      if (entry) entry.has_bank_account = true;
    }
  } catch {
    // non-fatal
  }

  return map;
}

export function scanExistingDuplicatePairsAndGroups(
  scopeWhereSql = '1 = 1',
  scopeParams: unknown[] = []
): {
  pairs: ExistingDuplicatePair[];
  groups: DuplicateNameGroup[];
} {
  const rows = db
    .prepare(
      `SELECT w.id, COALESCE(w.staff_code, '') as staff_code, w.name, COALESCE(w.father_name, '') as father_name,
              COALESCE(w.date_of_birth, '') as date_of_birth, COALESCE(w.mobile, '') as mobile,
              COALESCE(w.designation, '') as designation, w.location_id, l.name as location_name,
              w.contract_id, c.work_order_number, w.is_active
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE COALESCE(w.is_deleted, 0) = 0 AND (${scopeWhereSql})
       ORDER BY w.id ASC`
    )
    .all(...scopeParams) as DbWorkerBasicRow[];

  // Group strictly by normalized worker name (Name-Only Duplicate Detection)
  const byName = new Map<string, DbWorkerBasicRow[]>();
  for (const r of rows) {
    const key = normalizeWorkerName(r.name);
    if (!key) continue;
    const list = byName.get(key) || [];
    list.push(r);
    byName.set(key, list);
  }

  // Collect IDs of all workers participating in any duplicate name group
  const dupWorkerIds: number[] = [];
  for (const group of byName.values()) {
    if (group.length >= 2) {
      for (const w of group) dupWorkerIds.push(w.id);
    }
  }
  const countsMap = getLinkedCountMap(dupWorkerIds);

  // Load saved pairwise review / approval / ignore decisions
  ensureWorkerDuplicateReviewsTable();
  const reviewMap = new Map<
    string,
    { db_status: string; decision_action: string; reviewed_by_name: string; reviewed_at: string | null; review_notes: string }
  >();
  try {
    const saved = db
      .prepare(
        `SELECT worker_a_id, worker_b_id, review_status, COALESCE(decision_action, '') as decision_action,
                reviewed_by_name, reviewed_at, review_notes
         FROM worker_duplicate_reviews`
      )
      .all() as Array<{
      worker_a_id: number;
      worker_b_id: number;
      review_status: string;
      decision_action: string;
      reviewed_by_name: string;
      reviewed_at: string | null;
      review_notes: string;
    }>;
    for (const s of saved) {
      const [a, b] = normalizeReviewPairIds(Number(s.worker_a_id), Number(s.worker_b_id));
      reviewMap.set(`${a}:${b}`, {
        db_status: s.review_status || 'Pending',
        decision_action: s.decision_action || '',
        reviewed_by_name: s.reviewed_by_name || '',
        reviewed_at: s.reviewed_at || null,
        review_notes: s.review_notes || '',
      });
    }
  } catch {
    // Non-fatal if table is newly initializing
  }

  const toBrief = (w: DbWorkerBasicRow): DuplicateWorkerBrief => {
    const c = countsMap.get(w.id);
    return {
      id: w.id,
      staff_code: w.staff_code || `W-${w.id}`,
      name: w.name,
      father_name: w.father_name || '',
      date_of_birth: w.date_of_birth || '',
      mobile: w.mobile || '',
      designation: w.designation || '',
      location_id: w.location_id,
      location_name: w.location_name,
      contract_id: w.contract_id,
      work_order_number: w.work_order_number,
      is_active: w.is_active,
      attendance_count: c?.attendance_count || 0,
      payment_count: c?.payment_count || 0,
      document_count: c?.document_count || 0,
      has_bank_account: Boolean(c?.has_bank_account),
    };
  };

  const pairs: ExistingDuplicatePair[] = [];
  const groups: DuplicateNameGroup[] = [];

  for (const [normName, groupRows] of byName.entries()) {
    if (groupRows.length < 2) continue;

    const briefs = groupRows.map(toBrief);
    const groupPairs: ExistingDuplicatePair[] = [];

    for (let i = 0; i < briefs.length; i++) {
      for (let j = i + 1; j < briefs.length; j++) {
        const wa = briefs[i];
        const wb = briefs[j];
        const [aId, bId] = normalizeReviewPairIds(wa.id, wb.id);
        const pairKey = `${aId}:${bId}`;
        const savedReview = reviewMap.get(pairKey);
        const uiStatus = mapDbStatusToUiStatus(savedReview?.db_status, savedReview?.decision_action);

        const pair: ExistingDuplicatePair = {
          pair_key: pairKey,
          worker_a: wa,
          worker_b: wb,
          match_type: 'POSSIBLE_DUPLICATE',
          warning_label: DUPLICATE_NAME_WARNING_LABEL,
          reason: `Same worker name "${wa.name}" found in manpower records.`,
          status: uiStatus,
          review_status: uiStatus,
          decision_action: uiStatus,
          reviewed_by_name: savedReview?.reviewed_by_name || '',
          reviewed_at: savedReview?.reviewed_at || null,
          review_notes: savedReview?.review_notes || '',
        };
        pairs.push(pair);
        groupPairs.push(pair);
      }
    }

    // Recommend master worker with most linked data (tie-breaker: bank account, then earliest ID)
    let recommendedMaster = briefs[0];
    let bestScore = -1;
    for (const w of briefs) {
      const score =
        ((w.attendance_count || 0) + (w.payment_count || 0) + (w.document_count || 0)) * 10 +
        (w.has_bank_account ? 5 : 0);
      if (score > bestScore || (score === bestScore && w.id < recommendedMaster.id)) {
        bestScore = score;
        recommendedMaster = w;
      }
    }

    const pendingPairCount = groupPairs.filter((p) => p.status === 'Pending').length;
    const approvedPairCount = groupPairs.filter((p) => p.status === 'Approved').length;
    const ignoredPairCount = groupPairs.filter((p) => p.status === 'Ignored').length;

    groups.push({
      normalized_name: normName,
      display_name: briefs[0].name,
      workers: briefs,
      pairs: groupPairs,
      pending_pair_count: pendingPairCount,
      approved_pair_count: approvedPairCount,
      ignored_pair_count: ignoredPairCount,
      recommended_master_id: recommendedMaster.id,
    });
  }

  // Sort pairs: Pending first, then by worker_a.id
  pairs.sort((a, b) => {
    const aPending = a.status === 'Pending' ? 0 : 1;
    const bPending = b.status === 'Pending' ? 0 : 1;
    if (aPending !== bPending) return aPending - bPending;
    return a.worker_a.id - b.worker_a.id;
  });

  // Sort groups: groups with pending pairs first, then larger groups first, then alphabetically
  groups.sort((a, b) => {
    const aHasPending = a.pending_pair_count > 0 ? 0 : 1;
    const bHasPending = b.pending_pair_count > 0 ? 0 : 1;
    if (aHasPending !== bHasPending) return aHasPending - bHasPending;
    if (b.workers.length !== a.workers.length) return b.workers.length - a.workers.length;
    return a.display_name.localeCompare(b.display_name);
  });

  return { pairs, groups };
}

export function scanExistingDuplicatePairs(
  scopeWhereSql = '1 = 1',
  scopeParams: unknown[] = []
): ExistingDuplicatePair[] {
  return scanExistingDuplicatePairsAndGroups(scopeWhereSql, scopeParams).pairs;
}

export function upsertWorkerDuplicateReview(params: {
  worker_a_id: number;
  worker_b_id: number;
  match_type?: Exclude<DuplicateCheckStatus, 'NONE'>;
  match_reason: string;
  review_status: DuplicateReviewStatus;
  review_notes?: string;
  reviewer?: AuthUser | null;
}): void {
  ensureWorkerDuplicateReviewsTable();
  const [aId, bId] = normalizeReviewPairIds(params.worker_a_id, params.worker_b_id);
  const dbStatus = mapApiStatusToDbStatus(params.review_status);
  const decisionAction = mapApiStatusToDecisionAction(params.review_status);
  const reviewedAt = dbStatus === 'Pending' ? null : new Date().toISOString().replace('T', ' ').slice(0, 19);
  const matchType: Exclude<DuplicateCheckStatus, 'NONE'> = params.match_type || 'POSSIBLE_DUPLICATE';

  db.prepare(
    `INSERT INTO worker_duplicate_reviews
       (worker_a_id, worker_b_id, match_type, match_reason, review_status, decision_action, reviewed_by, reviewed_by_name, reviewed_at, review_notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(worker_a_id, worker_b_id) DO UPDATE SET
       match_type = excluded.match_type,
       match_reason = excluded.match_reason,
       review_status = excluded.review_status,
       decision_action = excluded.decision_action,
       reviewed_by = excluded.reviewed_by,
       reviewed_by_name = excluded.reviewed_by_name,
       reviewed_at = excluded.reviewed_at,
       review_notes = excluded.review_notes,
       updated_at = datetime('now')`
  ).run(
    aId,
    bId,
    matchType,
    String(params.match_reason || '').slice(0, 300),
    dbStatus,
    decisionAction,
    params.reviewer?.id ?? null,
    params.reviewer?.full_name ?? '',
    reviewedAt,
    String(params.review_notes || '').trim().slice(0, 400)
  );
}

/**
 * Only authorized Admin controls Merge and Ignore decisions.
 */
export function isAuthorizedDuplicateDecisionAdmin(user: AuthUser | null | undefined): boolean {
  return Boolean(user && user.role === 'admin');
}

/**
 * Admin and HR can view duplicate scans; actual Merge & Ignore actions require Admin.
 */
export function isAuthorizedDuplicateReviewer(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'manager' && /\bhr\b|human\s*resource/i.test(user.sub_role || '')) {
    return true;
  }
  return false;
}
