import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import {
  getDuplicatePolicy,
  normalizeEntityName,
  recordEntityDuplicateMark,
  setDuplicatePolicy,
  type DuplicateMarkStatus,
  type DuplicatePolicyMode,
} from '../duplicateGuard.ts';
import { executeVerifiedWorkerMerge } from '../workerMerger.ts';

export const duplicateControlRouter = Router();

interface ScannableEntityConfig {
  entityType: string;
  tableName: string;
  nameCol: string;
  hasIsDeleted: boolean;
  extraCols: string[];
  detailFormatter: (row: Record<string, unknown>) => string;
  /** Child table foreign keys to repoint from duplicateId -> masterId when merging non-worker entities */
  relinkRefs?: Array<{ table: string; column: string }>;
  /** Editable columns that can be filled from incoming/duplicate payload if blank on master */
  fillableCols: string[];
  /** Whether soft-delete uses is_deleted = 1 (true) or is_active = 0 (false) */
  softDeleteWithIsDeleted?: boolean;
}

const SCANNABLE_ENTITIES: ScannableEntityConfig[] = [
  {
    entityType: 'Manpower',
    tableName: 'workers',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['staff_code', 'mobile', 'designation', 'work_type', 'daily_wage', 'location_id', 'contract_id', 'date_of_birth', 'father_name', 'address', 'gate_pass_number', 'gate_pass_expiry', 'created_at'],
    detailFormatter: (r) =>
      [String(r.staff_code || ''), String(r.designation || r.work_type || ''), String(r.mobile || '')]
        .filter(Boolean)
        .join(' · '),
    fillableCols: ['mobile', 'designation', 'work_type', 'date_of_birth', 'father_name', 'address', 'gate_pass_number', 'gate_pass_expiry'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Locations',
    tableName: 'locations',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['address', 'work_type', 'created_at'],
    detailFormatter: (r) => [String(r.work_type || ''), String(r.address || '')].filter(Boolean).join(' · '),
    relinkRefs: [
      { table: 'contracts', column: 'location_id' },
      { table: 'workers', column: 'location_id' },
      { table: 'material_items', column: 'location_id' },
      { table: 'accommodation_rooms', column: 'location_id' },
      { table: 'kitchen_inventory_items', column: 'location_id' },
    ],
    fillableCols: ['address', 'work_type'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Supervisors',
    tableName: 'supervisors',
    nameCol: 'full_name',
    hasIsDeleted: true,
    extraCols: ['mobile', 'email', 'designation', 'created_at'],
    detailFormatter: (r) => [String(r.designation || ''), String(r.mobile || ''), String(r.email || '')].filter(Boolean).join(' · '),
    fillableCols: ['mobile', 'email', 'designation'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Material Stock',
    tableName: 'material_items',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['material_code', 'category', 'unit', 'remarks', 'created_at'],
    detailFormatter: (r) => [String(r.material_code || ''), String(r.category || ''), String(r.unit || '')].filter(Boolean).join(' · '),
    relinkRefs: [{ table: 'material_transactions', column: 'item_id' }],
    fillableCols: ['category', 'unit', 'description', 'remarks'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Email Contacts',
    tableName: 'email_contacts',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['email', 'company', 'notes', 'created_at'],
    detailFormatter: (r) => [String(r.email || ''), String(r.company || '')].filter(Boolean).join(' · '),
    fillableCols: ['email', 'company', 'notes'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Accommodation Rooms',
    tableName: 'accommodation_rooms',
    nameCol: 'room_name',
    hasIsDeleted: true,
    extraCols: ['room_code', 'address', 'monthly_rent', 'owner_name', 'owner_phone', 'created_at'],
    detailFormatter: (r) => [String(r.room_code || ''), String(r.address || '')].filter(Boolean).join(' · '),
    relinkRefs: [
      { table: 'accommodation_allocations', column: 'room_id' },
      { table: 'room_inventory_items', column: 'room_id' },
    ],
    fillableCols: ['address', 'owner_name', 'owner_phone', 'notes'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Kitchen Stock',
    tableName: 'kitchen_inventory_items',
    nameCol: 'item_name',
    hasIsDeleted: true,
    extraCols: ['category', 'unit', 'notes', 'created_at'],
    detailFormatter: (r) => [String(r.category || ''), String(r.unit || '')].filter(Boolean).join(' · '),
    relinkRefs: [{ table: 'kitchen_stock_transactions', column: 'item_id' }],
    fillableCols: ['category', 'unit', 'notes'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Room Persons',
    tableName: 'accommodation_persons',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['mobile', 'role_label', 'notes', 'created_at'],
    detailFormatter: (r) => [String(r.role_label || ''), String(r.mobile || '')].filter(Boolean).join(' · '),
    fillableCols: ['mobile', 'role_label', 'notes'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Room Inventory',
    tableName: 'room_inventory_items',
    nameCol: 'item_name',
    hasIsDeleted: true,
    extraCols: ['category', 'quantity', 'condition_status', 'notes', 'created_at'],
    detailFormatter: (r) => [String(r.category || ''), r.quantity ? `Qty: ${r.quantity}` : ''].filter(Boolean).join(' · '),
    fillableCols: ['category', 'condition_status', 'notes'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Material Letterheads',
    tableName: 'material_letterheads',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['company_name', 'address', 'phone', 'email', 'created_at'],
    detailFormatter: (r) => [String(r.company_name || ''), String(r.phone || '')].filter(Boolean).join(' · '),
    fillableCols: ['company_name', 'address', 'phone', 'email'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Document Folders',
    tableName: 'document_folders',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['description', 'created_at'],
    detailFormatter: (r) => String(r.description || ''),
    fillableCols: ['description'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Office Folders',
    tableName: 'office_folders',
    nameCol: 'name',
    hasIsDeleted: true,
    extraCols: ['description', 'created_at'],
    detailFormatter: (r) => String(r.description || ''),
    relinkRefs: [{ table: 'office_documents', column: 'folder_id' }],
    fillableCols: ['description'],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Office Documents',
    tableName: 'office_documents',
    nameCol: 'display_name',
    hasIsDeleted: true,
    extraCols: ['doc_type', 'created_at'],
    detailFormatter: (r) => String(r.doc_type || ''),
    fillableCols: [],
    softDeleteWithIsDeleted: true,
  },
  {
    entityType: 'Attendance Shifts',
    tableName: 'attendance_shifts',
    nameCol: 'shift_name',
    hasIsDeleted: false,
    extraCols: ['shift_code', 'start_time', 'end_time', 'created_at'],
    detailFormatter: (r) => [String(r.shift_code || ''), `${r.start_time || ''}–${r.end_time || ''}`].filter(Boolean).join(' · '),
    fillableCols: [],
    softDeleteWithIsDeleted: false,
  },
  {
    entityType: 'Attendance Policies',
    tableName: 'attendance_policies',
    nameCol: 'policy_name',
    hasIsDeleted: false,
    extraCols: ['policy_code', 'created_at'],
    detailFormatter: (r) => String(r.policy_code || ''),
    fillableCols: [],
    softDeleteWithIsDeleted: false,
  },
  {
    entityType: 'Users',
    tableName: 'users',
    nameCol: 'full_name',
    hasIsDeleted: false,
    extraCols: ['email', 'mobile', 'role', 'sub_role', 'is_active', 'created_at'],
    detailFormatter: (r) => [String(r.role || ''), String(r.email || ''), String(r.mobile || '')].filter(Boolean).join(' · '),
    fillableCols: [],
    softDeleteWithIsDeleted: false,
  },
];

const CONFIG_BY_TABLE = new Map<string, ScannableEntityConfig>(
  SCANNABLE_ENTITIES.map((c) => [c.tableName, c])
);

function tableExists(tableName: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function getTableColumnSet(tableName: string): Set<string> {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(cols.map((c) => c.name));
}

// ============================================================================
// 1. GET /api/duplicates/policy — Read current Optional Duplicate Entry policy
// ============================================================================
duplicateControlRouter.get('/duplicates/policy', requireAuth, (req: AuthedRequest, res: Response) => {
  const policy = getDuplicatePolicy();
  res.json({
    ok: true,
    policy,
    is_admin: req.user!.role === 'admin',
  });
});

// ============================================================================
// 2. PUT /api/duplicates/policy — Admin-controlled Optional Duplicate Entry System toggle
// ============================================================================
duplicateControlRouter.put(
  '/duplicates/policy',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const rawMode = String(req.body?.mode || 'strict').trim().toLowerCase();
    const mode: DuplicatePolicyMode = rawMode === 'optional_allow' ? 'optional_allow' : 'strict';
    const allowNonAdmin = Boolean(req.body?.allow_non_admin_optional);

    const updated = setDuplicatePolicy({ mode, allow_non_admin_optional: allowNonAdmin }, req.user);
    checkpointDatabase();

    logActivity(
      req.user,
      'DUPLICATE_POLICY_UPDATED',
      'Duplicate Control',
      '',
      `Updated whole-web Duplicate Policy to "${updated.mode}" (allow_non_admin_optional=${updated.allow_non_admin_optional})`
    );

    res.json({ ok: true, policy: updated });
  }
);

// ============================================================================
// 3. GET /api/duplicates/scan-all — Whole-Web Duplicate Scanner + Mark Statuses
// ============================================================================
duplicateControlRouter.get(
  '/duplicates/scan-all',
  requireAuth,
  requireRole('admin'),
  (_req: AuthedRequest, res: Response) => {
    const policy = getDuplicatePolicy();

    // Load latest duplicate mark per (table_name, normalized_value)
    const allMarks = db
      .prepare(
        `SELECT id, entity_type, table_name, record_id, matched_record_id, field_label,
                normalized_value, display_value, mark_status, notes, marked_by_name, marked_at
         FROM entity_duplicate_marks
         ORDER BY id DESC
         LIMIT 500`
      )
      .all() as Array<{
      id: number;
      entity_type: string;
      table_name: string;
      record_id: number | null;
      matched_record_id: number | null;
      field_label: string;
      normalized_value: string;
      display_value: string;
      mark_status: DuplicateMarkStatus;
      notes: string;
      marked_by_name: string;
      marked_at: string;
    }>;

    const latestMarkByKey = new Map<string, (typeof allMarks)[number]>();
    for (const m of allMarks) {
      const k1 = `${m.table_name}::${m.normalized_value}`;
      const k2 = `${m.entity_type.toLowerCase()}::${m.normalized_value}`;
      if (m.table_name && !latestMarkByKey.has(k1)) latestMarkByKey.set(k1, m);
      if (!latestMarkByKey.has(k2)) latestMarkByKey.set(k2, m);
    }

    const groups: Array<{
      group_key: string;
      entity_type: string;
      table_name: string;
      display_name: string;
      normalized_value: string;
      can_merge: boolean;
      mark_status: DuplicateMarkStatus;
      mark_notes: string;
      marked_by_name: string;
      marked_at: string | null;
      records: Array<{
        id: number;
        label: string;
        details: string;
        created_at: string;
      }>;
    }> = [];

    for (const cfg of SCANNABLE_ENTITIES) {
      if (!tableExists(cfg.tableName)) continue;
      const colSet = getTableColumnSet(cfg.tableName);
      if (!colSet.has(cfg.nameCol)) continue;

      const selectCols = ['id', cfg.nameCol, ...cfg.extraCols.filter((c) => colSet.has(c))];
      const whereParts: string[] = [];
      if (cfg.hasIsDeleted && colSet.has('is_deleted')) {
        whereParts.push('COALESCE(is_deleted, 0) = 0');
      } else if (cfg.tableName === 'users' && colSet.has('is_active')) {
        whereParts.push('COALESCE(is_active, 1) = 1');
      }

      const sql = `SELECT ${selectCols.join(', ')} FROM ${cfg.tableName}${whereParts.length ? ` WHERE ${whereParts.join(' AND ')}` : ''} ORDER BY id ASC`;
      const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;

      const buckets = new Map<string, Array<Record<string, unknown>>>();
      for (const r of rows) {
        const norm = normalizeEntityName(r[cfg.nameCol]);
        if (!norm) continue;
        const arr = buckets.get(norm) || [];
        arr.push(r);
        buckets.set(norm, arr);
      }

      for (const [normVal, list] of buckets.entries()) {
        if (list.length < 2) continue;
        const mark =
          latestMarkByKey.get(`${cfg.tableName}::${normVal}`) ||
          latestMarkByKey.get(`${cfg.entityType.toLowerCase()}::${normVal}`);

        groups.push({
          group_key: `${cfg.tableName}::${normVal}`,
          entity_type: cfg.entityType,
          table_name: cfg.tableName,
          display_name: String(list[0][cfg.nameCol] || normVal).trim(),
          normalized_value: normVal,
          can_merge: cfg.tableName !== 'users' && cfg.tableName !== 'attendance_shifts' && cfg.tableName !== 'attendance_policies',
          mark_status: mark ? mark.mark_status : 'Pending',
          mark_notes: mark?.notes || '',
          marked_by_name: mark?.marked_by_name || '',
          marked_at: mark?.marked_at || null,
          records: list.map((r) => ({
            id: Number(r.id),
            label: String(r[cfg.nameCol] || `#${r.id}`).trim(),
            details: cfg.detailFormatter(r),
            created_at: String(r.created_at || ''),
          })),
        });
      }
    }

    const statusPriority: Record<DuplicateMarkStatus, number> = {
      Pending: 0,
      Allowed: 1,
      Ignored: 2,
      Skipped: 3,
      Merged: 4,
    };
    groups.sort(
      (a, b) =>
        statusPriority[a.mark_status] - statusPriority[b.mark_status] ||
        a.entity_type.localeCompare(b.entity_type) ||
        a.display_name.localeCompare(b.display_name)
    );

    const summary = {
      total_groups: groups.length,
      pending_count: groups.filter((g) => g.mark_status === 'Pending').length,
      allowed_count: groups.filter((g) => g.mark_status === 'Allowed').length,
      ignored_count: groups.filter((g) => g.mark_status === 'Ignored').length,
      skipped_count: groups.filter((g) => g.mark_status === 'Skipped').length,
      merged_history_count: allMarks.filter((m) => m.mark_status === 'Merged').length,
    };

    res.json({
      ok: true,
      policy,
      summary,
      groups,
      recent_marks: allMarks.slice(0, 80),
    });
  }
);

// ============================================================================
// 4. POST /api/duplicates/mark — Mark any duplicate group/entry as Ignored / Allowed / Skipped / Pending
// ============================================================================
duplicateControlRouter.post(
  '/duplicates/mark',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const entityType = String(req.body?.entity_type || '').trim();
    const tableName = String(req.body?.table_name || '').trim();
    const displayValue = String(req.body?.display_value || '').trim();
    const normalizedValue = normalizeEntityName(req.body?.normalized_value || displayValue);
    const rawStatus = String(req.body?.mark_status || '').trim();
    const notes = String(req.body?.notes || '').trim().slice(0, 300);
    const recordId = req.body?.record_id ? Number(req.body.record_id) : null;
    const matchedRecordId = req.body?.matched_record_id ? Number(req.body.matched_record_id) : null;

    const validStatuses: DuplicateMarkStatus[] = ['Pending', 'Merged', 'Ignored', 'Allowed', 'Skipped'];
    if (!entityType || !normalizedValue || !validStatuses.includes(rawStatus as DuplicateMarkStatus)) {
      res.status(400).json({ error: 'entity_type, display_value, and valid mark_status are required.' });
      return;
    }

    const markId = recordEntityDuplicateMark({
      entityType,
      tableName,
      recordId: Number.isInteger(recordId) ? recordId : null,
      matchedRecordId: Number.isInteger(matchedRecordId) ? matchedRecordId : null,
      fieldLabel: String(req.body?.field_label || 'Name'),
      normalizedValue,
      displayValue: displayValue || normalizedValue,
      markStatus: rawStatus as DuplicateMarkStatus,
      notes,
      actor: req.user,
    });

    checkpointDatabase();
    logActivity(
      req.user,
      'DUPLICATE_ENTRY_MARKED',
      entityType,
      recordId || '',
      `Marked duplicate ${entityType} "${displayValue || normalizedValue}" as ${rawStatus}${notes ? ` — ${notes}` : ''}`
    );

    res.json({ ok: true, id: markId, mark_status: rawStatus });
  }
);

// ============================================================================
// 5. POST /api/duplicates/merge-entity — Merge two existing duplicate records (whole web)
// ============================================================================
duplicateControlRouter.post(
  '/duplicates/merge-entity',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const tableName = String(req.body?.table_name || '').trim();
    const primaryId = Number(req.body?.primary_id);
    const duplicateId = Number(req.body?.duplicate_id);
    const notes = String(req.body?.notes || '').trim().slice(0, 260);

    const cfg = CONFIG_BY_TABLE.get(tableName);
    if (!cfg || !tableExists(tableName)) {
      res.status(400).json({ error: 'Unsupported entity type for merge.' });
      return;
    }
    if (tableName === 'users' || tableName === 'attendance_shifts' || tableName === 'attendance_policies') {
      res.status(400).json({ error: `Direct record merge is disabled for ${cfg.entityType} to protect account/policy integrity. Use Ignore or edit directly.` });
      return;
    }
    if (!Number.isInteger(primaryId) || !Number.isInteger(duplicateId) || primaryId <= 0 || duplicateId <= 0 || primaryId === duplicateId) {
      res.status(400).json({ error: 'Select two distinct records (primary record to keep and duplicate record to merge).' });
      return;
    }

    // For Manpower / Workers, delegate to the full audited workerMerger transaction!
    if (tableName === 'workers') {
      try {
        const result = executeVerifiedWorkerMerge(req.user!, {
          primary_worker_id: primaryId,
          duplicate_worker_id: duplicateId,
          verified_same_person: true,
          verification_notes: notes || 'Merged via Whole-Web Duplicate Control Center',
        });
        recordEntityDuplicateMark({
          entityType: 'Manpower',
          tableName: 'workers',
          recordId: primaryId,
          matchedRecordId: duplicateId,
          fieldLabel: 'Worker Name',
          normalizedValue: normalizeEntityName(result.primary_name),
          displayValue: result.primary_name,
          markStatus: 'Merged',
          notes: notes || `Merged Worker #${duplicateId} into #${primaryId}`,
          actor: req.user,
        });
        checkpointDatabase();
        res.json({ ok: true, entity_type: 'Manpower', primary_id: primaryId, duplicate_id: duplicateId, result });
        return;
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Worker merge failed' });
        return;
      }
    }

    const colSet = getTableColumnSet(tableName);
    const primary = db
      .prepare(`SELECT * FROM ${tableName} WHERE id = ?${cfg.hasIsDeleted && colSet.has('is_deleted') ? ' AND COALESCE(is_deleted, 0) = 0' : ''}`)
      .get(primaryId) as Record<string, unknown> | undefined;
    const duplicate = db
      .prepare(`SELECT * FROM ${tableName} WHERE id = ?${cfg.hasIsDeleted && colSet.has('is_deleted') ? ' AND COALESCE(is_deleted, 0) = 0' : ''}`)
      .get(duplicateId) as Record<string, unknown> | undefined;

    if (!primary || !duplicate) {
      res.status(404).json({ error: 'One or both selected records were not found or already archived.' });
      return;
    }

    const filledFields: string[] = [];
    let relinkedCount = 0;

    db.transaction(() => {
      // 1. Fill blank fields on primary from duplicate (never overwrite existing non-empty master values)
      const updates: string[] = [];
      const params: unknown[] = [];
      for (const col of cfg.fillableCols) {
        if (!colSet.has(col)) continue;
        const primaryVal = String(primary[col] ?? '').trim();
        const dupVal = String(duplicate[col] ?? '').trim();
        if (!primaryVal && dupVal) {
          updates.push(`${col} = ?`);
          params.push(dupVal);
          filledFields.push(col);
        }
      }
      if (updates.length > 0) {
        if (colSet.has('updated_at')) updates.push(`updated_at = datetime('now')`);
        params.push(primaryId);
        db.prepare(`UPDATE ${tableName} SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      }

      // 2. Repoint child foreign-key references safely (with collision-safe fallback for unique codes)
      for (const ref of cfg.relinkRefs || []) {
        if (!tableExists(ref.table)) continue;
        const refCols = getTableColumnSet(ref.table);
        if (!refCols.has(ref.column)) continue;
        try {
          const r = db
            .prepare(`UPDATE ${ref.table} SET ${ref.column} = ? WHERE ${ref.column} = ?`)
            .run(primaryId, duplicateId);
          relinkedCount += Number(r.changes || 0);
        } catch (err: unknown) {
          const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
          if (code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
          const childRows = db
            .prepare(`SELECT id FROM ${ref.table} WHERE ${ref.column} = ?`)
            .all(duplicateId) as Array<{ id: number }>;
          const codeCol = refCols.has('material_code')
            ? 'material_code'
            : refCols.has('room_code')
            ? 'room_code'
            : null;
          for (const child of childRows) {
            try {
              const r = db
                .prepare(`UPDATE ${ref.table} SET ${ref.column} = ? WHERE id = ?`)
                .run(primaryId, child.id);
              relinkedCount += Number(r.changes || 0);
            } catch {
              if (codeCol) {
                const r = db
                  .prepare(
                    `UPDATE ${ref.table}
                     SET ${ref.column} = ?, ${codeCol} = COALESCE(${codeCol}, '') || '-M' || CAST(id AS TEXT)
                     WHERE id = ?`
                  )
                  .run(primaryId, child.id);
                relinkedCount += Number(r.changes || 0);
              }
            }
          }
        }
      }

      // 3. Soft-archive the duplicate record (never hard-delete)
      if (colSet.has('is_deleted')) {
        const extraSet: string[] = ['is_deleted = 1'];
        const delParams: unknown[] = [];
        if (colSet.has('deleted_at')) extraSet.push(`deleted_at = datetime('now')`);
        if (colSet.has('deleted_by')) {
          extraSet.push('deleted_by = ?');
          delParams.push(req.user!.id);
        }
        if (colSet.has('delete_reason')) {
          extraSet.push('delete_reason = ?');
          delParams.push(`Merged into #${primaryId}${notes ? ` — ${notes}` : ''}`.slice(0, 240));
        }
        delParams.push(duplicateId);
        db.prepare(`UPDATE ${tableName} SET ${extraSet.join(', ')} WHERE id = ?`).run(...delParams);
      }
    })();

    const displayName = String(primary[cfg.nameCol] || `#${primaryId}`).trim();
    recordEntityDuplicateMark({
      entityType: cfg.entityType,
      tableName,
      recordId: primaryId,
      matchedRecordId: duplicateId,
      fieldLabel: 'Name',
      normalizedValue: normalizeEntityName(displayName),
      displayValue: displayName,
      markStatus: 'Merged',
      notes: notes || `Merged duplicate #${duplicateId} into master #${primaryId} (${relinkedCount} linked row(s) transferred)`,
      actor: req.user,
    });

    checkpointDatabase();
    logActivity(
      req.user,
      'DUPLICATE_ENTITY_MERGED',
      cfg.entityType,
      primaryId,
      `Merged duplicate ${cfg.entityType} #${duplicateId} into #${primaryId} ("${displayName}") — filled [${filledFields.join(', ') || 'none'}], transferred ${relinkedCount} linked row(s)`
    );

    res.json({
      ok: true,
      entity_type: cfg.entityType,
      primary_id: primaryId,
      duplicate_id: duplicateId,
      filled_fields: filledFields,
      relinked_rows: relinkedCount,
    });
  }
);

// ============================================================================
// 6. POST /api/duplicates/merge-incoming — Merge incoming form payload into existing matched record
//    Called directly from the Global Duplicate Action Dialog when Admin clicks "Merge with Existing"!
// ============================================================================
duplicateControlRouter.post(
  '/duplicates/merge-incoming',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const tableName = String(req.body?.table_name || '').trim();
    const targetId = Number(req.body?.target_id);
    const incoming = (req.body?.incoming_data && typeof req.body.incoming_data === 'object'
      ? req.body.incoming_data
      : {}) as Record<string, unknown>;
    const notes = String(req.body?.notes || '').trim().slice(0, 240);

    const cfg = CONFIG_BY_TABLE.get(tableName);
    if (!cfg || !tableExists(tableName) || tableName === 'users') {
      res.status(400).json({ error: 'Incoming merge is not supported for this record type.' });
      return;
    }
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Valid existing target_id is required to merge.' });
      return;
    }

    const colSet = getTableColumnSet(tableName);
    const existing = db
      .prepare(`SELECT * FROM ${tableName} WHERE id = ?${cfg.hasIsDeleted && colSet.has('is_deleted') ? ' AND COALESCE(is_deleted, 0) = 0' : ''}`)
      .get(targetId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: `Existing ${cfg.entityType} record #${targetId} not found.` });
      return;
    }

    const updatedFields: string[] = [];
    const setParts: string[] = [];
    const params: unknown[] = [];

    for (const col of cfg.fillableCols) {
      if (!colSet.has(col)) continue;
      const incomingVal = incoming[col];
      if (incomingVal === undefined || incomingVal === null) continue;
      const cleanIncoming = String(incomingVal).trim();
      if (!cleanIncoming) continue;
      const existingVal = String(existing[col] ?? '').trim();
      // Preserve existing non-empty fields; safely fill blank fields without overwriting existing info
      if (!existingVal) {
        setParts.push(`${col} = ?`);
        params.push(cleanIncoming.slice(0, 300));
        updatedFields.push(col);
      }
    }

    if (setParts.length > 0) {
      if (colSet.has('updated_by')) {
        setParts.push('updated_by = ?');
        params.push(req.user!.id);
      }
      if (colSet.has('updated_at')) {
        setParts.push(`updated_at = datetime('now')`);
      }
      params.push(targetId);
      db.prepare(`UPDATE ${tableName} SET ${setParts.join(', ')} WHERE id = ?`).run(...params);
    }

    const displayName = String(existing[cfg.nameCol] || `#${targetId}`).trim();
    recordEntityDuplicateMark({
      entityType: cfg.entityType,
      tableName,
      recordId: targetId,
      matchedRecordId: targetId,
      fieldLabel: 'Name',
      normalizedValue: normalizeEntityName(displayName),
      displayValue: displayName,
      markStatus: 'Merged',
      notes:
        notes ||
        `Merged incoming form entry into existing ${cfg.entityType} #${targetId}${updatedFields.length ? ` (filled: ${updatedFields.join(', ')})` : ' (kept existing record intact)'}`,
      actor: req.user,
    });

    checkpointDatabase();
    logActivity(
      req.user,
      'DUPLICATE_INCOMING_MERGED',
      cfg.entityType,
      targetId,
      `Merged incoming duplicate ${cfg.entityType} ("${displayName}") into existing record #${targetId} — filled blank fields: ${updatedFields.join(', ') || 'none'}`
    );

    const updatedRow = db.prepare(`SELECT * FROM ${tableName} WHERE id = ?`).get(targetId);
    res.json({
      ok: true,
      merged: true,
      id: targetId,
      entity_type: cfg.entityType,
      updated_fields: updatedFields,
      record: updatedRow,
    });
  }
);
