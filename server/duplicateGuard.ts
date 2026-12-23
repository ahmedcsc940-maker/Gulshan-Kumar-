import type { Response } from 'express';
import { db } from './db.ts';
import { logActivity, type AuthUser, type AuthedRequest } from './auth.ts';

export interface DuplicateMatchSummary {
  id: number | string;
  label: string;
  details?: string;
}

export type DuplicatePolicyMode = 'strict' | 'optional_allow';
export type DuplicateMarkStatus = 'Pending' | 'Merged' | 'Ignored' | 'Allowed' | 'Skipped';

export interface DuplicatePolicyConfig {
  mode: DuplicatePolicyMode;
  allow_non_admin_optional: boolean;
}

export interface DuplicateCheckSpec {
  entityType: string;
  entityLabel: string;
  fieldLabel: string;
  attemptedValue: string;
  matches: DuplicateMatchSummary[];
  /**
   * Set to false when a hard database UNIQUE constraint prevents saving a second
   * identical value even with Admin override (e.g. login email, work order number, shift code).
   */
  canAdminOverride?: boolean;
  /**
   * Optional legacy/route-specific boolean flag (e.g. allow_duplicate, confirm_duplicate_review).
   * Restricted to Admin role in strict mode (or authorized callers when optional duplicate system is enabled).
   */
  extraOverrideFlag?: unknown;
  /**
   * Optional extra payload fields merged into the 409 JSON response (e.g. for backward
   * compatibility with dedicated Manpower duplicate UI).
   */
  extraResponseFields?: Record<string, unknown>;
}

const ENTITY_TYPE_TO_TABLE: Record<string, string> = {
  manpower: 'workers',
  workers: 'workers',
  worker: 'workers',
  locations: 'locations',
  location: 'locations',
  sites: 'locations',
  site: 'locations',
  users: 'users',
  user: 'users',
  supervisors: 'supervisors',
  supervisor: 'supervisors',
  'material stock': 'material_items',
  'material items': 'material_items',
  materials: 'material_items',
  'material letterheads': 'material_letterheads',
  'email contacts': 'email_contacts',
  'email center': 'email_contacts',
  accommodation: 'accommodation_rooms',
  'accommodation rooms': 'accommodation_rooms',
  'kitchen stock': 'kitchen_inventory_items',
  'kitchen inventory': 'kitchen_inventory_items',
  'room persons': 'accommodation_persons',
  'room inventory': 'room_inventory_items',
  'document folders': 'document_folders',
  'office folders': 'office_folders',
  'office documents': 'office_documents',
  'attendance shifts': 'attendance_shifts',
  'attendance policies': 'attendance_policies',
};

const MERGEABLE_INCOMING_TABLES = new Set([
  'workers',
  'locations',
  'supervisors',
  'material_items',
  'email_contacts',
  'accommodation_rooms',
  'kitchen_inventory_items',
  'accommodation_persons',
  'room_inventory_items',
  'material_letterheads',
  'document_folders',
  'office_folders',
  'office_documents',
  'attendance_shifts',
  'attendance_policies',
]);

export function resolveEntityTableName(entityType: string): string {
  const key = String(entityType || '').trim().toLowerCase();
  return ENTITY_TYPE_TO_TABLE[key] || '';
}

export function canMergeIncomingTable(tableName: string): boolean {
  return MERGEABLE_INCOMING_TABLES.has(tableName);
}

let cachedPolicy: { expiresAt: number; value: DuplicatePolicyConfig } | null = null;

export function invalidateDuplicatePolicyCache(): void {
  cachedPolicy = null;
}

export function getDuplicatePolicy(): DuplicatePolicyConfig {
  const now = Date.now();
  if (cachedPolicy && now < cachedPolicy.expiresAt) {
    return cachedPolicy.value;
  }
  try {
    const rows = db
      .prepare(`SELECT key, value FROM app_settings WHERE key IN ('duplicate_policy_mode', 'duplicate_allow_non_admin_optional')`)
      .all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const rawMode = String(map.get('duplicate_policy_mode') || 'strict').trim().toLowerCase();
    const mode: DuplicatePolicyMode = rawMode === 'optional_allow' ? 'optional_allow' : 'strict';
    const allowNonAdmin = map.get('duplicate_allow_non_admin_optional') === '1';
    const value: DuplicatePolicyConfig = { mode, allow_non_admin_optional: allowNonAdmin };
    cachedPolicy = { expiresAt: now + 5000, value };
    return value;
  } catch {
    return { mode: 'strict', allow_non_admin_optional: false };
  }
}

export function setDuplicatePolicy(
  policy: DuplicatePolicyConfig,
  actor?: AuthUser | null
): DuplicatePolicyConfig {
  const cleanMode: DuplicatePolicyMode = policy.mode === 'optional_allow' ? 'optional_allow' : 'strict';
  const cleanNonAdmin = cleanMode === 'optional_allow' && Boolean(policy.allow_non_admin_optional);
  const actorId = actor?.id ?? null;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_by, updated_at)
       VALUES ('duplicate_policy_mode', ?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`
    ).run(cleanMode, actorId);
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_by, updated_at)
       VALUES ('duplicate_allow_non_admin_optional', ?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`
    ).run(cleanNonAdmin ? '1' : '0', actorId);
  })();

  invalidateDuplicatePolicyCache();
  return { mode: cleanMode, allow_non_admin_optional: cleanNonAdmin };
}

export function recordEntityDuplicateMark(params: {
  entityType: string;
  tableName?: string;
  recordId?: number | null;
  matchedRecordId?: number | null;
  fieldLabel?: string;
  normalizedValue: string;
  displayValue: string;
  markStatus: DuplicateMarkStatus;
  notes?: string;
  actor?: AuthUser | null;
}): number | null {
  try {
    const info = db
      .prepare(
        `INSERT INTO entity_duplicate_marks (
           entity_type, table_name, record_id, matched_record_id, field_label,
           normalized_value, display_value, mark_status, notes, marked_by, marked_by_name, marked_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
      )
      .run(
        String(params.entityType || 'General').slice(0, 80),
        String(params.tableName || resolveEntityTableName(params.entityType)).slice(0, 80),
        params.recordId ?? null,
        params.matchedRecordId ?? null,
        String(params.fieldLabel || 'Name').slice(0, 80),
        String(params.normalizedValue || '').slice(0, 200),
        String(params.displayValue || '').slice(0, 200),
        params.markStatus,
        String(params.notes || '').slice(0, 300),
        params.actor?.id ?? null,
        params.actor?.full_name || params.actor?.email || 'Admin'
      );
    return Number(info.lastInsertRowid);
  } catch {
    return null;
  }
}

/**
 * Normalizes a human-readable entity name for duplicate comparison:
 * trims leading/trailing spaces, collapses multiple internal spaces, and lowercases.
 */
export function normalizeEntityName(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Normalizes a code/identifier (e.g. Work Order No, Bill No, Room Code, Shift Code):
 * trims, collapses internal spaces, and uppercases.
 */
export function normalizeEntityCode(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Normalizes a phone/mobile number by stripping whitespace and punctuation.
 * Uses the last 10 digits when 10+ digits exist so "+91 98765 43210" matches "9876543210".
 */
export function normalizeEntityPhone(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function isTruthyFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const clean = val.trim().toLowerCase();
    return clean === 'true' || clean === '1' || clean === 'yes';
  }
  return false;
}

/**
 * Returns true if the caller explicitly asked to override a duplicate block.
 * NOTE: Do NOT trust this alone — always use `isAdminDuplicateOverrideAuthorized`.
 */
export function isDuplicateOverrideRequested(req: AuthedRequest, extraOverrideFlag?: unknown): boolean {
  const headerVal = req.headers['x-allow-duplicate-override'];
  const headerFlag = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const body = (req.body ?? {}) as Record<string, unknown>;
  return (
    isTruthyFlag(headerFlag) ||
    isTruthyFlag(body.allow_duplicate_override) ||
    isTruthyFlag(extraOverrideFlag)
  );
}

export function getRequestedDuplicateDecision(req: AuthedRequest): 'Allowed' | 'Ignored' {
  const headerVal = req.headers['x-duplicate-decision'];
  const rawHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw = String(rawHeader || body.duplicate_decision || '').trim().toLowerCase();
  return raw === 'ignore' || raw === 'ignored' ? 'Ignored' : 'Allowed';
}

/**
 * Server-side RBAC check:
 * - In default `strict` mode: ONLY an authenticated Admin (`role === 'admin'`) who explicitly requested
 *   a duplicate override is permitted. Non-Admin callers ALWAYS receive `false`.
 * - In Admin-enabled `optional_allow` mode with `allow_non_admin_optional = true`: authenticated
 *   managers who explicitly confirm override (Allow/Ignore) are also permitted, and every override
 *   is recorded and marked in `entity_duplicate_marks` + `activity_logs`.
 */
export function isAdminDuplicateOverrideAuthorized(req: AuthedRequest, extraOverrideFlag?: unknown): boolean {
  if (!req.user) return false;
  if (!isDuplicateOverrideRequested(req, extraOverrideFlag)) return false;
  if (req.user.role === 'admin') return true;
  const policy = getDuplicatePolicy();
  if (policy.mode === 'optional_allow' && policy.allow_non_admin_optional && req.user.role === 'manager') {
    return true;
  }
  return false;
}

/**
 * Sends a structured 409 Conflict response when a duplicate name/entity is detected.
 * Includes `table_name`, `can_merge_incoming`, `policy_mode`, and `existing_matches` so the UI
 * can present Merge / Skip / Ignore / Allow Duplicate actions cleanly.
 */
export function sendDuplicateBlockedResponse(
  req: AuthedRequest,
  res: Response,
  spec: DuplicateCheckSpec
): void {
  const policy = getDuplicatePolicy();
  const isAdmin = req.user?.role === 'admin';
  const canOptionalUserOverride =
    isAdmin || (policy.mode === 'optional_allow' && policy.allow_non_admin_optional && req.user?.role === 'manager');
  const canOverride = spec.canAdminOverride !== false;
  const tableName = resolveEntityTableName(spec.entityType);
  const canMergeIncoming = isAdmin && canMergeIncomingTable(tableName) && spec.matches.length > 0;
  const top = spec.matches[0];
  const topHint = top ? `${top.label}${top.details ? ` (${top.details})` : ''}` : '';

  if (!canOverride) {
    res.status(409).json({
      error: `Duplicate ${spec.entityLabel} blocked: ${spec.fieldLabel} "${spec.attemptedValue}" already exists${topHint ? ` (${topHint})` : ''}. Please use a unique ${spec.fieldLabel}.`,
      code: 'DUPLICATE_ENTITY_HARD_BLOCKED',
      admin_override_allowed: false,
      policy_mode: policy.mode,
      table_name: tableName,
      can_merge_incoming: false,
      entity_type: spec.entityType,
      entity_label: spec.entityLabel,
      field_label: spec.fieldLabel,
      attempted_value: spec.attemptedValue,
      existing_matches: spec.matches,
      ...(spec.extraResponseFields || {}),
    });
    return;
  }

  if (canOptionalUserOverride) {
    res.status(409).json({
      error: `Duplicate ${spec.entityLabel} detected: ${spec.fieldLabel} "${spec.attemptedValue}" already exists${topHint ? ` (${topHint})` : ''}. Choose Merge with Existing, Skip, Ignore Warning, or Allow Duplicate Entry.`,
      code: 'DUPLICATE_ENTITY_REQUIRES_ADMIN_APPROVAL',
      admin_override_allowed: true,
      requires_confirmation: true,
      policy_mode: policy.mode,
      table_name: tableName,
      can_merge_incoming: canMergeIncoming,
      entity_type: spec.entityType,
      entity_label: spec.entityLabel,
      field_label: spec.fieldLabel,
      attempted_value: spec.attemptedValue,
      existing_matches: spec.matches,
      ...(spec.extraResponseFields || {}),
    });
    return;
  }

  res.status(409).json({
    error: `Duplicate ${spec.entityLabel} blocked: ${spec.fieldLabel} "${spec.attemptedValue}" already exists${topHint ? ` (${topHint})` : ''}. Duplicate entries are not allowed automatically — only the Administrator can merge, ignore, or approve duplicate entries.`,
    code: 'DUPLICATE_ENTITY_BLOCKED',
    admin_override_allowed: false,
    policy_mode: policy.mode,
    table_name: tableName,
    can_merge_incoming: false,
    entity_type: spec.entityType,
    entity_label: spec.entityLabel,
    field_label: spec.fieldLabel,
    attempted_value: spec.attemptedValue,
    existing_matches: spec.matches,
    ...(spec.extraResponseFields || {}),
  });
}

/**
 * Enforces no automatic duplicates across any entity create/update route.
 * Returns `true` if the operation may proceed (no duplicate found, OR explicitly approved/ignored).
 * Returns `false` after writing a 409 Conflict response if blocked.
 */
export function enforceNoDuplicateEntity(
  req: AuthedRequest,
  res: Response,
  spec: DuplicateCheckSpec
): boolean {
  if (!spec.matches || spec.matches.length === 0) {
    return true;
  }

  const canOverride = spec.canAdminOverride !== false;
  if (canOverride && isAdminDuplicateOverrideAuthorized(req, spec.extraOverrideFlag)) {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const decision = getRequestedDuplicateDecision(req);
    const reason = String(body.duplicate_override_reason || body.duplicate_review_notes || '').trim().slice(0, 240);
    const matchedIds = spec.matches.map((m) => `#${m.id}`).join(', ');
    const firstMatchId = Number(spec.matches[0]?.id) || null;
    const tableName = resolveEntityTableName(spec.entityType);

    recordEntityDuplicateMark({
      entityType: spec.entityType,
      tableName,
      matchedRecordId: firstMatchId,
      fieldLabel: spec.fieldLabel,
      normalizedValue: normalizeEntityName(spec.attemptedValue),
      displayValue: spec.attemptedValue,
      markStatus: decision,
      notes: reason || `${decision === 'Ignored' ? 'Warning ignored' : 'Duplicate explicitly allowed'} against ${matchedIds}`,
      actor: req.user,
    });

    logActivity(
      req.user,
      decision === 'Ignored' ? 'ADMIN_DUPLICATE_IGNORED' : 'ADMIN_DUPLICATE_OVERRIDE',
      spec.entityType,
      '',
      `${req.user?.role === 'admin' ? 'Admin' : 'Authorized user'} marked duplicate ${spec.entityLabel} as ${decision} (${spec.fieldLabel}: "${spec.attemptedValue}") matching existing record(s) ${matchedIds}${reason ? ` — Reason: ${reason}` : ''}`
    );
    return true;
  }

  sendDuplicateBlockedResponse(req, res, spec);
  return false;
}

export interface FindTableDuplicatesOptions {
  /** Internal SQLite table name (must be a trusted constant from server code) */
  table: string;
  /** Column to compare against `value` */
  column: string;
  /** Value being created or updated */
  value: string;
  /** Optional normalization mode (default 'name') */
  mode?: 'name' | 'code' | 'phone';
  /** Optional record ID to exclude (for PUT / PATCH updates so a record doesn't collide with itself) */
  excludeId?: number | null;
  /** Whether the table has an `is_deleted` soft-delete column (default true) */
  hasIsDeleted?: boolean;
  /** Optional extra parameterized WHERE conditions (e.g. [{ sql: 'location_id = ?', params: [locId] }]) */
  extraWhere?: Array<{ sql: string; params?: unknown[] }>;
  /** Optional extra columns to select for display details */
  selectCols?: string[];
  /** Formatter for the details string shown in the Admin confirmation dialog */
  formatDetails?: (row: Record<string, unknown>) => string;
  /** Formatter for the primary label shown in the Admin confirmation dialog */
  formatLabel?: (row: Record<string, unknown>) => string;
}

const SAFE_SQL_IDENT = /^[a-z_][a-z0-9_]*$/i;

/**
 * Finds existing rows in a table whose normalized column value matches `value`,
 * using parameterized SQL queries and JS-side whitespace/case normalization so
 * "  Site   Alpha " reliably matches "site alpha".
 */
export function findTableDuplicates(opts: FindTableDuplicatesOptions): DuplicateMatchSummary[] {
  const mode = opts.mode || 'name';
  const normalize =
    mode === 'code'
      ? normalizeEntityCode
      : mode === 'phone'
      ? normalizeEntityPhone
      : normalizeEntityName;

  const targetNorm = normalize(opts.value);
  if (!targetNorm) return [];

  if (!SAFE_SQL_IDENT.test(opts.table) || !SAFE_SQL_IDENT.test(opts.column)) {
    throw new Error('Invalid duplicate guard identifier');
  }

  const selectSet = new Set<string>(['id', opts.column]);
  for (const col of opts.selectCols || []) {
    if (SAFE_SQL_IDENT.test(col)) selectSet.add(col);
  }

  const whereParts: string[] = [];
  const params: unknown[] = [];

  if (opts.hasIsDeleted !== false) {
    whereParts.push(`COALESCE(is_deleted, 0) = 0`);
  }
  if (opts.excludeId !== undefined && opts.excludeId !== null && Number.isFinite(opts.excludeId)) {
    whereParts.push(`id != ?`);
    params.push(opts.excludeId);
  }
  for (const extra of opts.extraWhere || []) {
    whereParts.push(`(${extra.sql})`);
    if (Array.isArray(extra.params)) {
      params.push(...extra.params);
    }
  }

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const sql = `SELECT ${Array.from(selectSet).join(', ')} FROM ${opts.table} ${whereClause}`;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

  const matches: DuplicateMatchSummary[] = [];
  for (const row of rows) {
    const candidateNorm = normalize(row[opts.column]);
    if (candidateNorm && candidateNorm === targetNorm) {
      const label = opts.formatLabel
        ? opts.formatLabel(row)
        : String(row[opts.column] ?? `#${row.id}`).trim();
      const details = opts.formatDetails ? opts.formatDetails(row) : undefined;
      matches.push({
        id: Number(row.id) || String(row.id ?? ''),
        label,
        ...(details ? { details } : {}),
      });
      if (matches.length >= 10) break;
    }
  }
  return matches;
}
