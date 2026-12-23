import ExcelJS from 'exceljs';
import { Router } from 'express';
import { checkpointDatabase, createVerifiedSqliteBackup, db } from '../db.ts';
import {
  buildScopeFilterSql,
  buildWorkOrderScopeSql,
  canAccessContract,
  canAccessLocation,
  canAccessWorkerRow,
  canViewFullBankDetails,
  generateNextStaffCode,
  getManagerLocationIds,
  getUserWorkOrderIds,
  logActivity,
  maskAadhaarNumber,
  requireAuth,
  requirePermission,
  requireRole,
  resolveContractLocationId,
  type AuthedRequest,
} from '../auth.ts';
import { decryptBankSecret, maskAccountNumber } from '../bankCrypto.ts';
import { memoryUpload } from '../fileStorage.ts';
import {
  mergeBoolInt,
  mergeEnum,
  mergeNullableId,
  mergeNumber,
  mergeText,
  parseClearFields,
} from '../safeUpdate.ts';
import {
  compareWorkerIdentity,
  DUPLICATE_NAME_WARNING_LABEL,
  evaluateWorkerDuplicateAgainstDb,
  isAuthorizedDuplicateDecisionAdmin,
  isAuthorizedDuplicateReviewer,
  normalizeWorkerDob,
  normalizeWorkerMobile,
  scanExistingDuplicatePairsAndGroups,
  upsertWorkerDuplicateReview,
  type DuplicateCheckStatus,
  type DuplicateReviewStatus,
  type DuplicateWarningLabel,
} from '../workerDuplicateDetector.ts';
import {
  enforceNoDuplicateEntity,
  findTableDuplicates,
  isAdminDuplicateOverrideAuthorized,
  normalizeEntityName,
} from '../duplicateGuard.ts';
import {
  buildMultiWorkerMergePreview,
  ensureWorkerMergeHistoryTable,
  executeVerifiedMultiWorkerMerge,
  recoverMergedWorkerRecord,
} from '../workerMerger.ts';

export const operationsRouter = Router();

function locationScopeSql(req: AuthedRequest, columnAlias: string): { clause: string; params: unknown[] } {
  const user = req.user!;
  if (user.role === 'admin') return { clause: '1=1', params: [] };
  if (user.role === 'manager') {
    const ids = getManagerLocationIds(user.id);
    if (ids.length === 0) return { clause: '1=0', params: [] };
    return {
      clause: `${columnAlias} IN (${ids.map(() => '?').join(',')})`,
      params: ids,
    };
  }
  return { clause: '1=0', params: [] };
}

// ================= LOCATIONS =================

operationsRouter.get('/locations', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.role === 'staff') {
    if (!user.worker_id) {
      res.json({ locations: [] });
      return;
    }
    const locations = db
      .prepare(
        `SELECT l.*, u.full_name as manager_name
         FROM locations l
         LEFT JOIN users u ON u.id = l.manager_id
         WHERE l.is_deleted = 0 AND l.id = (SELECT location_id FROM workers WHERE id = ?)`
      )
      .all(user.worker_id);
    res.json({ locations });
    return;
  }

  const scope = locationScopeSql(req, 'l.id');
  const assignedWoIds = user.role === 'admin' ? null : getUserWorkOrderIds(user.id);
  const woCountClause =
    assignedWoIds === null
      ? '1=1'
      : assignedWoIds.length > 0
      ? `c.id IN (${assignedWoIds.map(() => '?').join(',')})`
      : '1=0';
  const workerWoCountClause =
    assignedWoIds === null
      ? '1=1'
      : assignedWoIds.length > 0
      ? `w.contract_id IN (${assignedWoIds.map(() => '?').join(',')})`
      : '1=0';
  const locQueryParams: unknown[] = [
    ...(assignedWoIds || []),
    ...(assignedWoIds || []),
    ...scope.params,
  ];
  const rawLocations = db
    .prepare(
      `SELECT l.*,
              u.full_name as manager_name,
              (SELECT COUNT(*) FROM contracts c WHERE c.location_id = l.id AND c.is_deleted = 0 AND ${woCountClause}) as contract_count,
              (SELECT COUNT(*) FROM workers w WHERE w.location_id = l.id AND w.is_active = 1 AND w.is_deleted = 0 AND ${workerWoCountClause}) as worker_count
       FROM locations l
       LEFT JOIN users u ON u.id = l.manager_id
       WHERE l.is_deleted = 0 AND ${scope.clause}
       ORDER BY l.created_at DESC`
    )
    .all(...locQueryParams) as Array<Record<string, unknown> & { id: number; manager_id: number | null; manager_name: string | null }>;

  const assignedLinks = db
    .prepare(
      `SELECT DISTINCT c.location_id, u.id, u.full_name, u.email, u.sub_role
       FROM work_order_assignments wa
       JOIN contracts c ON c.id = wa.contract_id
       JOIN users u ON u.id = wa.user_id
       WHERE wa.is_active = 1 AND c.is_deleted = 0 AND u.is_active = 1 AND ${woCountClause}
       ORDER BY u.full_name ASC`
    )
    .all(...(assignedWoIds || [])) as Array<{ location_id: number; id: number; full_name: string; email: string; sub_role: string }>;

  const staffByLoc = new Map<number, Array<{ id: number; full_name: string; email: string; sub_role: string }>>();
  for (const row of assignedLinks) {
    const list = staffByLoc.get(row.location_id) || [];
    list.push({ id: row.id, full_name: row.full_name, email: row.email, sub_role: row.sub_role || '' });
    staffByLoc.set(row.location_id, list);
  }

  const locations = rawLocations.map((loc) => {
    const assigned = staffByLoc.get(loc.id) || [];
    return {
      ...loc,
      assigned_staff: assigned,
      manager_name: assigned.length > 0 ? assigned.map((s) => s.full_name).join(', ') : null,
    };
  });

  const managers =
    user.role === 'admin'
      ? db
          .prepare(`SELECT id, full_name, email, sub_role FROM users WHERE role = 'manager' AND is_active = 1 ORDER BY full_name`)
          .all()
      : [];

  res.json({ locations, managers });
});

function syncContractTeamAssignments(
  contractId: number,
  locationId: number,
  userIds: unknown[],
  assignedBy: number | null
): number {
  const validUserIds = Array.from(
    new Set(userIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
  );
  if (validUserIds.length === 0) {
    db.prepare(`UPDATE work_order_assignments SET is_active = 0, updated_at = datetime('now') WHERE contract_id = ?`).run(contractId);
    return 0;
  }
  const ph = validUserIds.map(() => '?').join(',');
  db.prepare(
    `UPDATE work_order_assignments SET is_active = 0, updated_at = datetime('now')
     WHERE contract_id = ? AND user_id NOT IN (${ph})`
  ).run(contractId, ...validUserIds);

  const getUser = db.prepare(`SELECT id, role, sub_role, is_active FROM users WHERE id = ?`);
  const upsertWo = db.prepare(
    `INSERT INTO work_order_assignments (contract_id, location_id, user_id, designation, responsibilities, start_date, is_active, assigned_by)
     VALUES (?, ?, ?, ?, ?, date('now'), 1, ?)
     ON CONFLICT(contract_id, user_id) DO UPDATE SET
       location_id = excluded.location_id,
       designation = excluded.designation,
       is_active = 1,
       updated_at = datetime('now')`
  );
  let count = 0;
  for (const uid of validUserIds) {
    const u = getUser.get(uid) as { id: number; role: string; sub_role: string; is_active: number } | undefined;
    if (!u || u.role !== 'manager' || !u.is_active) continue;
    const sr = u.sub_role || '';
    const desig = /\bsupervisor\b/i.test(sr) ? 'Supervisor' : /\bhr\b|human\s*resource/i.test(sr) ? 'HR' : 'Staff';
    upsertWo.run(contractId, locationId, uid, desig, sr || desig, assignedBy);
    count++;
  }
  return count;
}

operationsRouter.post('/locations', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const { name, address, work_type } = req.body ?? {};
  if (!name || !address || !['Painting', 'Scaffolding', 'Manpower', 'Multiple'].includes(work_type)) {
    res.status(400).json({ error: 'Location name, address, and valid work type are required' });
    return;
  }

  const cleanName = String(name).trim();
  const locMatches = findTableDuplicates({
    table: 'locations',
    column: 'name',
    value: cleanName,
    selectCols: ['address', 'work_type'],
    formatDetails: (r) => [String(r.work_type || ''), String(r.address || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Locations',
      entityLabel: 'Site / Location',
      fieldLabel: 'Location Name',
      attemptedValue: cleanName,
      matches: locMatches,
    })
  ) {
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO locations (name, address, work_type, manager_id, created_by)
       VALUES (?, ?, ?, NULL, ?)`
    )
    .run(String(name).trim(), String(address).trim(), work_type, req.user!.id);
  const locId = Number(info.lastInsertRowid);

  logActivity(
    req.user,
    'LOCATION_CREATED',
    'Locations',
    locId,
    `Created location "${name}" (${work_type})`
  );
  res.status(201).json({ id: locId });
});

operationsRouter.put('/locations/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const locId = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM locations WHERE id = ? AND is_deleted = 0`).get(locId) as
    | { id: number; name: string; address: string; work_type: string; manager_id: number | null; is_active: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Location not found' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const nextName = mergeText(body.name, existing.name, 'name', clearFields, { required: true });
  const nextAddress = mergeText(body.address, existing.address, 'address', clearFields, { required: true });
  const nextWorkType = mergeEnum(
    body.work_type,
    existing.work_type,
    ['Painting', 'Scaffolding', 'Manpower', 'Multiple'],
    existing.work_type
  );
  const nextIsActive = mergeBoolInt(body.is_active, existing.is_active);

  if (!nextName || !nextAddress) {
    res.status(400).json({ error: 'Location name and address cannot be empty' });
    return;
  }

  const locEditMatches = findTableDuplicates({
    table: 'locations',
    column: 'name',
    value: nextName,
    excludeId: locId,
    selectCols: ['address', 'work_type'],
    formatDetails: (r) => [String(r.work_type || ''), String(r.address || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Locations',
      entityLabel: 'Site / Location',
      fieldLabel: 'Location Name',
      attemptedValue: nextName,
      matches: locEditMatches,
    })
  ) {
    return;
  }

  db.prepare(
    `UPDATE locations
     SET name = ?, address = ?, work_type = ?, is_active = ?,
         updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextName, nextAddress, nextWorkType, nextIsActive, req.user!.id, locId);

  logActivity(req.user, 'LOCATION_UPDATED', 'Locations', locId, `Updated location "${nextName}"`);
  res.json({ ok: true });
});

operationsRouter.delete('/locations/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const locId = Number(req.params.id);
  const existing = db.prepare(`SELECT id, name FROM locations WHERE id = ? AND is_deleted = 0`).get(locId) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Location not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by Admin').trim().slice(0, 300);

  // Soft-delete ONLY: preserves all linked contracts, workers, attendance, expenses, RA bills, and uploaded files
  db.transaction(() => {
    db.prepare(
      `UPDATE locations
       SET is_deleted = 1, is_active = 0, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, locId);
  })();

  logActivity(
    req.user,
    'LOCATION_SOFT_DELETED',
    'Locations',
    locId,
    `Archived location "${existing.name}" (#${locId}) — child records preserved. Reason: ${reason}`
  );
  res.json({ ok: true, soft_deleted: true });
});

// ================= CONTRACTS & WORK ORDERS =================

operationsRouter.get(
  '/contracts',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('work_orders_view', 'dashboard_view', 'workers_view', 'attendance_view', 'expenses_view', 'credits_view', 'materials_view', 'ra_bills_view'),
  (req: AuthedRequest, res) => {
    const params: unknown[] = [];
    const scopeClause = buildScopeFilterSql(req.user!, 'c.location_id', 'c.id', params);
    const locationId = req.query.location_id ? Number(req.query.location_id) : null;
    let filter = '';
    if (locationId) {
      filter = ' AND c.location_id = ?';
      params.push(locationId);
    }

    const isAdmin = req.user!.role === 'admin';
    const rawContracts = db
      .prepare(
        `SELECT c.id, c.location_id, c.work_order_number, c.client_name,
                ${isAdmin ? 'c.contract_value,' : '0 as contract_value,'}
                c.start_date, c.end_date, c.description, c.status, c.created_at,
                l.name as location_name,
                ${
                  isAdmin
                    ? `(SELECT COALESCE(SUM(rb.bill_amount), 0) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed') as total_billed,
                       (SELECT COALESCE(SUM(rb.received_amount), 0) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed') as total_received`
                    : `0 as total_billed, 0 as total_received`
                }
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0 AND l.is_deleted = 0 AND ${scopeClause}${filter}
         ORDER BY c.created_at DESC`
      )
      .all(...params) as Array<Record<string, unknown> & { id: number }>;

    const teamRows = db
      .prepare(
        `SELECT wa.contract_id, u.id, u.full_name, u.email, wa.designation, u.sub_role
         FROM work_order_assignments wa
         JOIN users u ON u.id = wa.user_id
         WHERE wa.is_active = 1 AND u.is_active = 1
         ORDER BY wa.designation ASC, u.full_name ASC`
      )
      .all() as Array<{ contract_id: number; id: number; full_name: string; email: string; designation: string; sub_role: string }>;

    const teamByContract = new Map<
      number,
      Array<{ id: number; full_name: string; email: string; designation: string; sub_role: string }>
    >();
    for (const row of teamRows) {
      const list = teamByContract.get(row.contract_id) || [];
      list.push({
        id: row.id,
        full_name: row.full_name,
        email: row.email,
        designation: row.designation || 'Staff',
        sub_role: row.sub_role || '',
      });
      teamByContract.set(row.contract_id, list);
    }

    const contracts = rawContracts.map((c) => ({
      ...c,
      assigned_team: teamByContract.get(c.id) || [],
    }));

    const managers = isAdmin
      ? db
          .prepare(`SELECT id, full_name, email, sub_role FROM users WHERE role = 'manager' AND is_active = 1 ORDER BY full_name`)
          .all()
      : [];

    res.json({ contracts, managers });
  }
);

operationsRouter.post('/contracts', requireAuth, requireRole('admin', 'manager'), requirePermission('work_orders_manage'), (req: AuthedRequest, res) => {
  const {
    location_id,
    work_order_number,
    client_name,
    contract_value = 0,
    start_date,
    end_date,
    description = '',
    status = 'Active',
    assigned_user_ids,
  } = req.body ?? {};
  if (!location_id || !work_order_number || !client_name || !start_date || !end_date) {
    res.status(400).json({ error: 'Location, work order number, client name, start date, and end date are required' });
    return;
  }
  if (!canAccessLocation(req.user!, Number(location_id))) {
    res.status(403).json({ error: 'Not authorized to create contracts for this location' });
    return;
  }

  const cleanWo = String(work_order_number).trim();
  const woMatches = findTableDuplicates({
    table: 'contracts',
    column: 'work_order_number',
    value: cleanWo,
    mode: 'code',
    selectCols: ['client_name', 'status'],
    formatDetails: (r) => [String(r.client_name || ''), String(r.status || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Contracts',
      entityLabel: 'Work Order / Contract',
      fieldLabel: 'Work Order Number',
      attemptedValue: cleanWo,
      matches: woMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  try {
    const locIdNum = Number(location_id);
    const createdId = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO contracts (location_id, work_order_number, client_name, contract_value, start_date, end_date, description, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          locIdNum,
          String(work_order_number).trim(),
          String(client_name).trim(),
          Number(contract_value) || 0,
          String(start_date),
          String(end_date),
          String(description).trim(),
          status,
          req.user!.id
        );
      const cid = Number(info.lastInsertRowid);
      if (req.user!.role === 'admin' && Array.isArray(assigned_user_ids)) {
        syncContractTeamAssignments(cid, locIdNum, assigned_user_ids, req.user!.id);
      }
      return cid;
    })();
    logActivity(req.user, 'CONTRACT_CREATED', 'Contracts', createdId, `WO ${work_order_number} (${client_name})`);
    res.status(201).json({ id: createdId });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      res.status(409).json({ error: 'Work order number already exists' });
      return;
    }
    res.status(400).json({ error: 'Failed to create contract' });
  }
});

operationsRouter.put('/contracts/:id', requireAuth, requireRole('admin', 'manager'), requirePermission('work_orders_manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!canAccessContract(req.user!, id)) {
    res.status(403).json({ error: 'Not authorized to modify this work order' });
    return;
  }
  const existing = db.prepare(`SELECT * FROM contracts WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        location_id: number;
        work_order_number: string;
        client_name: string;
        contract_value: number;
        start_date: string;
        end_date: string;
        description: string;
        status: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Contract not found' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const targetLocationId = mergeNullableId(body.location_id, existing.location_id, 'location_id', new Set()) ?? existing.location_id;
  if (req.user!.role !== 'admin' && targetLocationId !== existing.location_id) {
    res.status(403).json({ error: 'Only Admin can move a Work Order to a different location' });
    return;
  }

  const nextWo = mergeText(body.work_order_number, existing.work_order_number, 'work_order_number', clearFields, { required: true });
  const nextClient = mergeText(body.client_name, existing.client_name, 'client_name', clearFields, { required: true });
  const nextStart = mergeText(body.start_date, existing.start_date, 'start_date', clearFields, { required: true });
  const nextEnd = mergeText(body.end_date, existing.end_date, 'end_date', clearFields, { required: true });
  const nextDesc = mergeText(body.description, existing.description, 'description', clearFields);
  const nextStatus = mergeEnum(body.status, existing.status, ['Draft', 'Active', 'On Hold', 'Completed', 'Expired'], existing.status);
  const finalValue =
    req.user!.role === 'admin'
      ? mergeNumber(body.contract_value, existing.contract_value, 'contract_value', clearFields, { min: 0, round2: true })
      : existing.contract_value;

  const woEditMatches = findTableDuplicates({
    table: 'contracts',
    column: 'work_order_number',
    value: nextWo,
    mode: 'code',
    excludeId: id,
    selectCols: ['client_name', 'status'],
    formatDetails: (r) => [String(r.client_name || ''), String(r.status || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Contracts',
      entityLabel: 'Work Order / Contract',
      fieldLabel: 'Work Order Number',
      attemptedValue: nextWo,
      matches: woEditMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE contracts
         SET location_id = ?, work_order_number = ?, client_name = ?, contract_value = ?,
             start_date = ?, end_date = ?, description = ?, status = ?,
             updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        targetLocationId,
        nextWo,
        nextClient,
        finalValue,
        nextStart,
        nextEnd,
        nextDesc,
        nextStatus,
        req.user!.id,
        id
      );

      // Keep location_id synchronized on existing work order assignments if contract moved locations
      if (targetLocationId !== existing.location_id) {
        db.prepare(`UPDATE work_order_assignments SET location_id = ?, updated_at = datetime('now') WHERE contract_id = ?`).run(
          targetLocationId,
          id
        );
      }

      if (req.user!.role === 'admin' && Array.isArray(body.assigned_user_ids)) {
        syncContractTeamAssignments(id, targetLocationId, body.assigned_user_ids, req.user!.id);
      }
    })();
    logActivity(req.user, 'CONTRACT_UPDATED', 'Contracts', id, `Updated WO ${nextWo}`);
    res.json({ ok: true });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      res.status(409).json({ error: 'Work order number already exists' });
      return;
    }
    res.status(400).json({ error: 'Failed to update contract' });
  }
});

operationsRouter.delete('/contracts/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT id, work_order_number FROM contracts WHERE id = ? AND is_deleted = 0`).get(id) as
    | { id: number; work_order_number: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Contract not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by Admin').trim().slice(0, 300);

  db.transaction(() => {
    db.prepare(
      `UPDATE contracts
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);
  })();

  logActivity(req.user, 'CONTRACT_SOFT_DELETED', 'Contracts', id, `Archived WO ${existing.work_order_number} (#${id}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= PAINTING WORK MANAGEMENT =================

operationsRouter.get('/painting', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const params: unknown[] = [];
  const scopeClause = buildWorkOrderScopeSql(req.user!, 'p.contract_id', params);
  let extra = '';
  if (req.query.location_id) {
    extra += ' AND p.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    extra += ' AND p.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const records = db
    .prepare(
      `SELECT p.*, l.name as location_name, c.work_order_number, c.client_name
       FROM painting_works p
       JOIN locations l ON l.id = p.location_id
       JOIN contracts c ON c.id = p.contract_id
       WHERE p.is_deleted = 0 AND ${scopeClause}${extra}
       ORDER BY p.work_date DESC, p.id DESC`
    )
    .all(...params);
  res.json({ records });
});

operationsRouter.post('/painting', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const {
    location_id,
    contract_id,
    work_date,
    work_description,
    measurement_details = '',
    area = 0,
    unit = 'sq.ft',
    quantity = 1,
    rate = 0,
    progress_percent = 0,
    daily_progress_notes = '',
  } = req.body ?? {};

  const conId = Number(contract_id);
  const resolvedLocId = resolveContractLocationId(conId) || Number(location_id);
  if (!resolvedLocId || !conId || !work_date || !work_description) {
    res.status(400).json({ error: 'Work order, work date, and work description are required' });
    return;
  }
  if (!canAccessContract(req.user!, conId)) {
    res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order' });
    return;
  }

  const numArea = Number(area) || 0;
  const numQty = Number(quantity) || 1;
  const numRate = Number(rate) || 0;
  const amount = Math.round((numArea > 0 ? numArea * numQty * numRate : numQty * numRate) * 100) / 100;

  const info = db
    .prepare(
      `INSERT INTO painting_works
       (location_id, contract_id, work_date, work_description, measurement_details, area, unit, quantity, rate, amount, progress_percent, daily_progress_notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      resolvedLocId,
      conId,
      String(work_date),
      String(work_description).trim(),
      String(measurement_details).trim(),
      numArea,
      String(unit).trim() || 'sq.ft',
      numQty,
      numRate,
      amount,
      Math.max(0, Math.min(100, Number(progress_percent) || 0)),
      String(daily_progress_notes).trim(),
      req.user!.id
    );

  logActivity(req.user, 'PAINTING_LOGGED', 'Painting', info.lastInsertRowid, `${work_description} — INR ${amount}`);
  res.status(201).json({ id: info.lastInsertRowid, amount });
});

operationsRouter.put('/painting/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM painting_works WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        location_id: number;
        contract_id: number;
        work_date: string;
        work_description: string;
        measurement_details: string;
        area: number;
        unit: string;
        quantity: number;
        rate: number;
        amount: number;
        progress_percent: number;
        daily_progress_notes: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Painting work record not found' });
    return;
  }
  if (!canAccessContract(req.user!, existing.contract_id)) {
    res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const nextContract = mergeNullableId(body.contract_id, existing.contract_id, 'contract_id', new Set()) ?? existing.contract_id;
  if (!canAccessContract(req.user!, nextContract)) {
    res.status(403).json({ error: 'Access denied for target Work Order' });
    return;
  }
  const nextLoc =
    resolveContractLocationId(nextContract) ??
    mergeNullableId(body.location_id, existing.location_id, 'location_id', new Set()) ??
    existing.location_id;
  const nextDate = mergeText(body.work_date, existing.work_date, 'work_date', clearFields, { required: true });
  const nextDesc = mergeText(body.work_description, existing.work_description, 'work_description', clearFields, { required: true });
  const nextMeas = mergeText(body.measurement_details, existing.measurement_details, 'measurement_details', clearFields);
  const nextArea = mergeNumber(body.area, existing.area, 'area', clearFields, { min: 0 });
  const nextUnit = mergeText(body.unit, existing.unit, 'unit', clearFields, { required: true }) || 'sq.ft';
  const nextQty = mergeNumber(body.quantity, existing.quantity, 'quantity', clearFields, { min: 0 });
  const nextRate = mergeNumber(body.rate, existing.rate, 'rate', clearFields, { min: 0 });
  const nextProgress = Math.round(mergeNumber(body.progress_percent, existing.progress_percent, 'progress_percent', clearFields, { min: 0, max: 100 }));
  const nextNotes = mergeText(body.daily_progress_notes, existing.daily_progress_notes, 'daily_progress_notes', clearFields);
  const nextAmount = Math.round((nextArea > 0 ? nextArea * nextQty * nextRate : nextQty * nextRate) * 100) / 100;

  db.transaction(() => {
    db.prepare(
      `UPDATE painting_works
       SET location_id = ?, contract_id = ?, work_date = ?, work_description = ?, measurement_details = ?,
           area = ?, unit = ?, quantity = ?, rate = ?, amount = ?, progress_percent = ?, daily_progress_notes = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextLoc,
      nextContract,
      nextDate,
      nextDesc,
      nextMeas,
      nextArea,
      nextUnit,
      nextQty,
      nextRate,
      nextAmount,
      nextProgress,
      nextNotes,
      req.user!.id,
      id
    );
  })();

  logActivity(req.user, 'PAINTING_UPDATED', 'Painting', id, `Updated painting entry #${id} (${nextDesc}, INR ${nextAmount})`);
  res.json({ ok: true, amount: nextAmount });
});

operationsRouter.delete('/painting/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT location_id, work_description FROM painting_works WHERE id = ? AND is_deleted = 0`).get(id) as
    | { location_id: number; work_description: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Record not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by user').trim().slice(0, 300);
  db.transaction(() => {
    db.prepare(
      `UPDATE painting_works
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);
  })();
  logActivity(req.user, 'PAINTING_SOFT_DELETED', 'Painting', id, `Archived painting entry #${id} (${row.work_description}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= SCAFFOLDING WORK MANAGEMENT =================

operationsRouter.get('/scaffolding', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const params: unknown[] = [];
  const scopeClause = buildWorkOrderScopeSql(req.user!, 's.contract_id', params);
  let extra = '';
  if (req.query.location_id) {
    extra += ' AND s.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    extra += ' AND s.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const records = db
    .prepare(
      `SELECT s.*, l.name as location_name, c.work_order_number
       FROM scaffolding_records s
       JOIN locations l ON l.id = s.location_id
       JOIN contracts c ON c.id = s.contract_id
       WHERE s.is_deleted = 0 AND ${scopeClause}${extra}
       ORDER BY s.record_date DESC, s.id DESC`
    )
    .all(...params);

  const inventorySummary = db
    .prepare(
      `SELECT s.location_id, l.name as location_name, s.material_name, s.unit,
              SUM(CASE WHEN s.record_type = 'Issue' THEN s.quantity ELSE 0 END) as total_issued,
              SUM(CASE WHEN s.record_type = 'Return' THEN s.quantity ELSE 0 END) as total_returned,
              SUM(CASE WHEN s.record_type = 'Issue' THEN s.quantity WHEN s.record_type = 'Return' THEN -s.quantity ELSE 0 END) as net_on_site,
              SUM(s.expense_amount) as total_expense
       FROM scaffolding_records s
       JOIN locations l ON l.id = s.location_id
       WHERE s.is_deleted = 0 AND ${scopeClause}${extra}
       GROUP BY s.location_id, s.material_name, s.unit
       ORDER BY l.name, s.material_name`
    )
    .all(...params);

  res.json({ records, inventorySummary });
});

operationsRouter.post('/scaffolding', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const {
    location_id,
    contract_id,
    record_date,
    record_type,
    material_name,
    measurement = '',
    quantity = 0,
    unit = 'Nos',
    challan_number = '',
    expense_amount = 0,
    progress_notes = '',
  } = req.body ?? {};

  const conId = Number(contract_id);
  const resolvedLocId = resolveContractLocationId(conId) || Number(location_id);
  if (!resolvedLocId || !conId || !record_date || !['Issue', 'Return', 'Progress'].includes(record_type) || !material_name) {
    res.status(400).json({ error: 'Work order, date, record type, and material/item name are required' });
    return;
  }
  if (!canAccessContract(req.user!, conId)) {
    res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order' });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO scaffolding_records
       (location_id, contract_id, record_date, record_type, material_name, measurement, quantity, unit, challan_number, expense_amount, progress_notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      resolvedLocId,
      conId,
      String(record_date),
      record_type,
      String(material_name).trim(),
      String(measurement).trim(),
      Number(quantity) || 0,
      String(unit).trim() || 'Nos',
      String(challan_number).trim(),
      Number(expense_amount) || 0,
      String(progress_notes).trim(),
      req.user!.id
    );

  logActivity(req.user, 'SCAFFOLDING_LOGGED', 'Scaffolding', info.lastInsertRowid, `${record_type}: ${material_name} (${quantity} ${unit})`);
  res.status(201).json({ id: info.lastInsertRowid });
});

operationsRouter.put('/scaffolding/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM scaffolding_records WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        location_id: number;
        contract_id: number;
        record_date: string;
        record_type: string;
        material_name: string;
        measurement: string;
        quantity: number;
        unit: string;
        challan_number: string;
        expense_amount: number;
        progress_notes: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Scaffolding record not found' });
    return;
  }
  if (!canAccessContract(req.user!, existing.contract_id)) {
    res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const nextContract = mergeNullableId(body.contract_id, existing.contract_id, 'contract_id', new Set()) ?? existing.contract_id;
  if (!canAccessContract(req.user!, nextContract)) {
    res.status(403).json({ error: 'Access denied for target Work Order' });
    return;
  }
  const nextLoc =
    resolveContractLocationId(nextContract) ??
    mergeNullableId(body.location_id, existing.location_id, 'location_id', new Set()) ??
    existing.location_id;
  const nextDate = mergeText(body.record_date, existing.record_date, 'record_date', clearFields, { required: true });
  const nextType = mergeEnum(body.record_type, existing.record_type, ['Issue', 'Return', 'Progress'], existing.record_type);
  const nextMat = mergeText(body.material_name, existing.material_name, 'material_name', clearFields, { required: true });
  const nextMeas = mergeText(body.measurement, existing.measurement, 'measurement', clearFields);
  const nextQty = mergeNumber(body.quantity, existing.quantity, 'quantity', clearFields, { min: 0 });
  const nextUnit = mergeText(body.unit, existing.unit, 'unit', clearFields, { required: true }) || 'Nos';
  const nextChallan = mergeText(body.challan_number, existing.challan_number, 'challan_number', clearFields);
  const nextExp = mergeNumber(body.expense_amount, existing.expense_amount, 'expense_amount', clearFields, { min: 0, round2: true });
  const nextNotes = mergeText(body.progress_notes, existing.progress_notes, 'progress_notes', clearFields);

  db.transaction(() => {
    db.prepare(
      `UPDATE scaffolding_records
       SET location_id = ?, contract_id = ?, record_date = ?, record_type = ?, material_name = ?,
           measurement = ?, quantity = ?, unit = ?, challan_number = ?, expense_amount = ?, progress_notes = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextLoc,
      nextContract,
      nextDate,
      nextType,
      nextMat,
      nextMeas,
      nextQty,
      nextUnit,
      nextChallan,
      nextExp,
      nextNotes,
      req.user!.id,
      id
    );
  })();

  logActivity(req.user, 'SCAFFOLDING_UPDATED', 'Scaffolding', id, `Updated scaffolding entry #${id} (${nextMat})`);
  res.json({ ok: true });
});

operationsRouter.delete('/scaffolding/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT location_id, material_name FROM scaffolding_records WHERE id = ? AND is_deleted = 0`).get(id) as
    | { location_id: number; material_name: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Record not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by user').trim().slice(0, 300);
  db.transaction(() => {
    db.prepare(
      `UPDATE scaffolding_records
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);
  })();
  logActivity(req.user, 'SCAFFOLDING_SOFT_DELETED', 'Scaffolding', id, `Archived scaffolding entry #${id} (${row.material_name}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= MANPOWER / WORKERS =================

operationsRouter.get(
  '/workers',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_view', 'attendance_view', 'payroll_view'),
  (req: AuthedRequest, res) => {
    const params: unknown[] = [];
    const scopeClause = buildScopeFilterSql(req.user!, 'w.location_id', 'w.contract_id', params);
    let extra = '';
    if (req.query.location_id) {
      extra += ' AND w.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      extra += ' AND w.contract_id = ?';
      params.push(Number(req.query.contract_id));
    }

    const allowFullBank = canViewFullBankDetails(req.user!);
    const rawWorkers = db
      .prepare(
        `SELECT w.*, l.name as location_name, c.work_order_number,
                (SELECT u.email FROM users u WHERE u.worker_id = w.id LIMIT 1) as staff_email,
                (SELECT COUNT(*) FROM worker_documents wd WHERE wd.worker_id = w.id AND wd.is_deleted = 0) as doc_count,
                EXISTS(
                  SELECT 1 FROM worker_leave_requests lr
                  WHERE lr.worker_id = w.id AND lr.is_deleted = 0 AND lr.status = 'Approved'
                    AND lr.from_date <= date('now') AND lr.to_date >= date('now')
                ) as on_leave_today
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.is_deleted = 0 AND ${scopeClause}${extra}
         ORDER BY w.is_active DESC, w.name ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const workers = rawWorkers.map((w) => {
      const { aadhaar_hash: _ah, ...rest } = w;
      if (allowFullBank) return rest;
      return {
        ...rest,
        bank_account_number:
          typeof rest.bank_account_number === 'string' && rest.bank_account_number.trim()
            ? maskAccountNumber(rest.bank_account_number)
            : '',
      };
    });

    res.json({ workers });
  }
);

// ================= SAME-NAME DUPLICATE MANPOWER DETECTION, IGNORE & SAFE MERGE =================

operationsRouter.post(
  '/workers/check-duplicate',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_view', 'workers_add', 'workers_edit'),
  (req: AuthedRequest, res) => {
    const { name = '', exclude_worker_id = null } = req.body ?? {};
    const result = evaluateWorkerDuplicateAgainstDb({
      name: String(name || ''),
      exclude_worker_id: exclude_worker_id ? Number(exclude_worker_id) : null,
    });
    res.json(result);
  }
);

operationsRouter.get(
  '/workers/duplicate-scan',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_view'),
  (req: AuthedRequest, res) => {
    const params: unknown[] = [];
    const scopeSql = buildWorkOrderScopeSql(req.user!, 'w.contract_id', params);
    const { pairs, groups } = scanExistingDuplicatePairsAndGroups(scopeSql, params);
    const pendingCount = pairs.filter((p) => p.status === 'Pending').length;
    const approvedCount = pairs.filter((p) => p.status === 'Approved').length;
    const ignoredCount = pairs.filter((p) => p.status === 'Ignored').length;

    let mergedCount = 0;
    try {
      ensureWorkerMergeHistoryTable();
      const mRow = db
        .prepare(`SELECT COUNT(*) as c FROM worker_merge_history WHERE recovered_at IS NULL`)
        .get() as { c?: number } | undefined;
      mergedCount = Number(mRow?.c || 0);
    } catch {
      mergedCount = 0;
    }

    res.json({
      pairs,
      groups,
      counts: {
        total: pairs.length,
        total_groups: groups.length,
        possible_duplicates: pendingCount,
        verify_details: 0,
        pending_review: pendingCount,
        approved_pairs: approvedCount,
        ignored_pairs: ignoredCount,
        merged_records: mergedCount,
      },
      summary: {
        total_pairs: pairs.length,
        total_groups: groups.length,
        possible_duplicates: pendingCount,
        verify_details: 0,
        pending_review: pendingCount,
        approved_pairs: approvedCount,
        ignored_pairs: ignoredCount,
        merged_records: mergedCount,
      },
      can_review: isAuthorizedDuplicateReviewer(req.user),
      can_manage_duplicates: isAuthorizedDuplicateDecisionAdmin(req.user),
    });
  }
);

operationsRouter.post(
  '/workers/duplicate-reviews',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    if (!isAuthorizedDuplicateDecisionAdmin(req.user)) {
      res.status(403).json({ error: 'Only an authorized Admin can Ignore or reverse duplicate manpower decisions.' });
      return;
    }

    const workerAId = Number(req.body?.worker_a_id);
    const workerBId = Number(req.body?.worker_b_id);
    const rawStatus = String(req.body?.review_status || '').trim() as DuplicateReviewStatus;
    const reviewNotes = String(req.body?.review_notes || '').trim();

    if (
      !Number.isInteger(workerAId) ||
      !Number.isInteger(workerBId) ||
      workerAId <= 0 ||
      workerBId <= 0 ||
      workerAId === workerBId
    ) {
      res.status(400).json({ error: 'Two distinct valid Worker IDs are required.' });
      return;
    }
    if (!['Pending', 'Approved', 'Ignored', 'Confirmed Different People', 'Confirmed Same Person'].includes(rawStatus)) {
      res.status(400).json({ error: 'Invalid decision status. Must be Pending, Approved, or Ignored.' });
      return;
    }

    const workerA = db
      .prepare(`SELECT id, name, date_of_birth, mobile, staff_code, contract_id FROM workers WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(workerAId) as { id: number; name: string; date_of_birth: string; mobile: string; staff_code: string; contract_id: number | null } | undefined;
    const workerB = db
      .prepare(`SELECT id, name, date_of_birth, mobile, staff_code, contract_id FROM workers WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(workerBId) as { id: number; name: string; date_of_birth: string; mobile: string; staff_code: string; contract_id: number | null } | undefined;

    if (!workerA || !workerB) {
      res.status(404).json({ error: 'One or both worker records were not found or have already been merged.' });
      return;
    }

    const cmp = compareWorkerIdentity(workerA, workerB);
    const matchReason = cmp.reason || `Same-name duplicate review for ${workerA.name}`;
    const isApproving = rawStatus === 'Approved';
    const isIgnoring = rawStatus === 'Ignored' || rawStatus === 'Confirmed Different People';
    const normalizedUiStatus = isApproving ? 'Approved' : isIgnoring ? 'Ignored' : 'Pending';

    upsertWorkerDuplicateReview({
      worker_a_id: workerA.id,
      worker_b_id: workerB.id,
      match_type: 'POSSIBLE_DUPLICATE',
      match_reason: matchReason,
      review_status: rawStatus,
      review_notes: reviewNotes,
      reviewer: req.user,
    });
    checkpointDatabase();

    logActivity(
      req.user,
      isApproving
        ? 'WORKER_DUPLICATE_APPROVED'
        : isIgnoring
        ? 'WORKER_DUPLICATE_IGNORED'
        : 'WORKER_DUPLICATE_REVIEW_REVERSED',
      'Manpower',
      `${workerA.id}:${workerB.id}`,
      `${
        isApproving
          ? 'Admin approved duplicate-name pair as separate valid workers (preserving unique Worker IDs)'
          : isIgnoring
          ? 'Admin ignored duplicate warning for pair'
          : 'Admin reversed decision back to Pending for pair'
      } ${workerA.name} (${workerA.staff_code || `#${workerA.id}`}) & ${workerB.name} (${workerB.staff_code || `#${workerB.id}`})${reviewNotes ? ` — ${reviewNotes}` : ''}`
    );

    res.json({
      ok: true,
      review_status: normalizedUiStatus,
      note: isApproving
        ? 'Admin approved both records as separate valid workers. Both unique Worker IDs remain active and unchanged.'
        : isIgnoring
        ? 'Ignored warning saved for this exact pair only. Both manpower records remain separate and unchanged.'
        : 'Decision reversed — this pair is back in Pending Admin review.',
    });
  }
);

operationsRouter.post(
  '/workers/merge-preview',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    if (!isAuthorizedDuplicateDecisionAdmin(req.user)) {
      res.status(403).json({ error: 'Only an authorized Admin can preview and merge duplicate manpower records.' });
      return;
    }
    const primaryWorkerId = Number(req.body?.primary_worker_id);
    const dupIds: number[] = Array.isArray(req.body?.duplicate_worker_ids)
      ? req.body.duplicate_worker_ids.map((n: unknown) => Number(n))
      : req.body?.duplicate_worker_id
      ? [Number(req.body.duplicate_worker_id)]
      : [];
    try {
      const preview = buildMultiWorkerMergePreview(req.user!, primaryWorkerId, dupIds);
      res.json({ ok: true, preview });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to prepare worker merge summary preview';
      const status = /Access denied/i.test(msg) ? 403 : /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
);

operationsRouter.post(
  '/workers/merge',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    if (!isAuthorizedDuplicateDecisionAdmin(req.user)) {
      res.status(403).json({ error: 'Only an authorized Admin can merge duplicate manpower records.' });
      return;
    }
    const primaryWorkerId = Number(req.body?.primary_worker_id);
    const dupIds: number[] = Array.isArray(req.body?.duplicate_worker_ids)
      ? req.body.duplicate_worker_ids.map((n: unknown) => Number(n))
      : req.body?.duplicate_worker_id
      ? [Number(req.body.duplicate_worker_id)]
      : [];
    const verifiedSamePerson = req.body?.verified_same_person === true;
    const verificationNotes = String(req.body?.verification_notes || '').trim();

    if (!verifiedSamePerson) {
      res.status(400).json({ error: 'Final Admin confirmation is required before merging duplicate manpower records.' });
      return;
    }

    try {
      // Validate everything BEFORE taking the pre-merge backup
      buildMultiWorkerMergePreview(req.user!, primaryWorkerId, dupIds);

      // Mandatory verified SQLite database backup before merging
      const backup = await createVerifiedSqliteBackup('auto-pre-worker-merge');

      const result = executeVerifiedMultiWorkerMerge(req.user!, {
        primary_worker_id: primaryWorkerId,
        duplicate_worker_ids: dupIds,
        verified_same_person: true,
        verification_notes: verificationNotes,
        pre_merge_backup_filename: backup.filename,
      });
      checkpointDatabase();
      logActivity(
        req.user,
        'WORKER_VERIFIED_AND_MERGED',
        'Manpower',
        `${result.primary_worker_id}:${dupIds.join(',')}`,
        result.message
      );
      res.json(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Worker merge failed safely — no records were modified.';
      const status = /Access denied/i.test(msg) ? 403 : /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
);

operationsRouter.get(
  '/workers/merge-history',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    if (!isAuthorizedDuplicateReviewer(req.user)) {
      res.status(403).json({ error: 'Only authorized Admin or HR users can view worker merge history.' });
      return;
    }
    ensureWorkerMergeHistoryTable();
    const rows = db
      .prepare(
        `SELECT id, primary_worker_id, primary_staff_code, primary_name,
                duplicate_worker_id, duplicate_staff_code, duplicate_name,
                match_type, match_reason, verification_notes,
                filled_fields_json, transfer_summary_json,
                pre_merge_backup_filename, merge_batch_id,
                merged_by_name, merged_by_role, merged_at,
                recovered_at, recovered_by_name
         FROM worker_merge_history
         ORDER BY id DESC
         LIMIT 100`
      )
      .all();
    res.json({ ok: true, history: rows });
  }
);

operationsRouter.post(
  '/workers/merge-history/:id/recover',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    if (!isAuthorizedDuplicateDecisionAdmin(req.user)) {
      res.status(403).json({ error: 'Only an authorized Admin can recover a merged worker record.' });
      return;
    }
    const mergeId = Number(req.params.id);
    if (!Number.isInteger(mergeId) || mergeId <= 0) {
      res.status(400).json({ error: 'Valid merge history ID is required.' });
      return;
    }
    try {
      const safetyBackup = await createVerifiedSqliteBackup('auto-pre-merge-recover');
      const result = recoverMergedWorkerRecord(req.user!, mergeId);
      checkpointDatabase();
      logActivity(
        req.user,
        'WORKER_MERGE_RECOVERED',
        'Manpower',
        `${result.primary_worker_id}:${result.restored_worker_id}`,
        `${result.message} (Pre-recovery backup: ${safetyBackup.filename})`
      );
      res.json({ ...result, pre_recovery_backup_filename: safetyBackup.filename });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to recover merged worker record';
      const status = /Access denied/i.test(msg) ? 403 : /not found/i.test(msg) ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
);

operationsRouter.post('/workers', requireAuth, requireRole('admin', 'manager'), requirePermission('workers_add'), (req: AuthedRequest, res) => {
  const {
    name,
    father_name = '',
    designation = '',
    skill_category = 'Unskilled',
    mobile,
    date_of_birth = '',
    address = '',
    daily_wage = 0,
    location_id,
    contract_id = null,
    work_type = 'Manpower',
    joining_date = '',
    aadhaar_number = '',
    aadhaar_status = 'Pending',
    pan_number = '',
    bank_account_number = '',
    bank_ifsc = '',
    bank_name = '',
    uan_number = '',
    esic_ip_number = '',
    pmjjby_enrolled = false,
    pmsby_enrolled = false,
    pf_applicable = true,
    esi_applicable = true,
    gate_pass_number = '',
    gate_pass_company = '',
    gate_pass_expiry = '',
    gate_pass_status = 'Pending',
    confirm_duplicate_review = false,
    duplicate_review_notes = '',
  } = req.body ?? {};

  const conId = contract_id ? Number(contract_id) : null;
  const resolvedLocId = (conId ? resolveContractLocationId(conId) : null) || Number(location_id);
  if (!name || !mobile || !resolvedLocId) {
    res.status(400).json({ error: 'Worker name, mobile, and work order/location are required' });
    return;
  }
  if (req.user!.role !== 'admin') {
    if (!conId || !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Not authorized: please select an assigned Work Order to register workers' });
      return;
    }
  }

  const cleanMobile = String(mobile).replace(/\s+/g, '').trim();
  const cleanDob = normalizeWorkerDob(date_of_birth) || String(date_of_birth).trim();
  const dupEval = evaluateWorkerDuplicateAgainstDb({
    name: String(name).trim(),
    date_of_birth: cleanDob,
    mobile: cleanMobile,
  });

  if (dupEval.status !== 'NONE') {
    const workerMatches = dupEval.matches.map((m) => ({
      id: m.worker_id,
      label: `${m.name} (${m.staff_code || `#${m.worker_id}`})`,
      details: [m.location_name, m.mobile, m.date_of_birth].filter(Boolean).join(' · '),
    }));
    const isAdminUser = req.user!.role === 'admin';
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Manpower',
        entityLabel: 'Worker',
        fieldLabel: 'Worker Name',
        attemptedValue: String(name).trim(),
        matches: workerMatches,
        extraOverrideFlag: confirm_duplicate_review,
        extraResponseFields: {
          duplicate_status: dupEval.status,
          warning_label: dupEval.warning_label,
          duplicate_matches: dupEval.matches,
          requires_confirmation: isAdminUser,
          use_dedicated_worker_modal: isAdminUser,
        },
      })
    ) {
      return;
    }
  }

  const cleanUan = String(uan_number || '').trim();
  if (cleanUan) {
    const dupUan = db
      .prepare(`SELECT id, name, staff_code FROM workers WHERE uan_number = ? AND uan_number != '' AND is_deleted = 0 LIMIT 1`)
      .get(cleanUan) as { id: number; name: string; staff_code: string } | undefined;
    if (dupUan) {
      res.status(409).json({
        error: `Duplicate UAN detected: ${cleanUan} is already assigned to ${dupUan.name} (${dupUan.staff_code || `#${dupUan.id}`})`,
      });
      return;
    }
  }

  let aadhaarMasked = '';
  let aadhaarHash = '';
  if (String(aadhaar_number).trim()) {
    const digits = String(aadhaar_number).replace(/\D/g, '');
    if (digits.length !== 12) {
      res.status(400).json({ error: 'Aadhaar number must contain 12 digits (stored masked only)' });
      return;
    }
    const masked = maskAadhaarNumber(digits);
    aadhaarMasked = masked.masked;
    aadhaarHash = masked.hash;
    const dupAadhaar = db
      .prepare(`SELECT id, name, staff_code FROM workers WHERE aadhaar_hash = ? AND aadhaar_hash != '' AND is_deleted = 0 LIMIT 1`)
      .get(aadhaarHash) as { id: number; name: string; staff_code: string } | undefined;
    if (dupAadhaar) {
      res.status(409).json({
        error: `Duplicate Aadhaar detected: this Aadhaar is already linked to ${dupAadhaar.name} (${dupAadhaar.staff_code || `#${dupAadhaar.id}`})`,
      });
      return;
    }
  }

  const cleanPan = String(pan_number || '').trim().toUpperCase();
  if (cleanPan) {
    const dupPan = db
      .prepare(`SELECT id, name, staff_code FROM workers WHERE UPPER(pan_number) = ? AND pan_number != '' AND is_deleted = 0 LIMIT 1`)
      .get(cleanPan) as { id: number; name: string; staff_code: string } | undefined;
    if (dupPan) {
      res.status(409).json({
        error: `Duplicate PAN detected: ${cleanPan} is already assigned to ${dupPan.name} (${dupPan.staff_code || `#${dupPan.id}`})`,
      });
      return;
    }
  }

  const validAadhaarStatus = ['Pending', 'Manual Review', 'Verified', 'Rejected'].includes(String(aadhaar_status))
    ? String(aadhaar_status)
    : 'Pending';
  const cleanGpNo = String(gate_pass_number || '').trim();
  const cleanGpExpiry = normalizeWorkerDob(gate_pass_expiry) || String(gate_pass_expiry || '').trim();
  const todayIso = new Date().toISOString().slice(0, 10);
  let validGateStatus = ['Pending', 'Valid', 'Expired', 'Rejected'].includes(String(gate_pass_status))
    ? String(gate_pass_status)
    : 'Pending';
  if (validGateStatus !== 'Rejected') {
    if (cleanGpExpiry) {
      validGateStatus = cleanGpExpiry < todayIso ? 'Expired' : 'Valid';
    } else if (cleanGpNo && validGateStatus === 'Pending') {
      validGateStatus = 'Valid';
    }
  }
  const validSkill = ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'].includes(String(skill_category))
    ? String(skill_category)
    : 'Unskilled';
  const staffCode = generateNextStaffCode();

  const info = db
    .prepare(
      `INSERT INTO workers
       (staff_code, name, father_name, designation, skill_category, mobile, date_of_birth, address, daily_wage, location_id, contract_id, work_type, joining_date,
        aadhaar_masked, aadhaar_hash, aadhaar_status, pan_number, bank_account_number, bank_ifsc, bank_name,
        uan_number, esic_ip_number, pmjjby_enrolled, pmsby_enrolled, pf_applicable, esi_applicable,
        gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      staffCode,
      String(name).trim(),
      String(father_name).trim(),
      String(designation).trim(),
      validSkill,
      cleanMobile,
      cleanDob,
      String(address).trim(),
      Number(daily_wage) || 0,
      resolvedLocId,
      conId,
      String(work_type).trim() || 'Manpower',
      String(joining_date || new Date().toISOString().slice(0, 10)),
      aadhaarMasked,
      aadhaarHash,
      validAadhaarStatus,
      cleanPan,
      String(bank_account_number).trim(),
      String(bank_ifsc).trim().toUpperCase(),
      String(bank_name).trim(),
      cleanUan,
      String(esic_ip_number).trim(),
      pmjjby_enrolled ? 1 : 0,
      pmsby_enrolled ? 1 : 0,
      pf_applicable === false ? 0 : 1,
      esi_applicable === false ? 0 : 1,
      cleanGpNo,
      String(gate_pass_company).trim(),
      cleanGpExpiry,
      validGateStatus,
      req.user!.id
    );

  const newWorkerId = Number(info.lastInsertRowid);
  if (dupEval.status !== 'NONE' && dupEval.matches.length > 0) {
    const explicitApproveIds = new Set<number>(
      isAuthorizedDuplicateDecisionAdmin(req.user) && Array.isArray(req.body?.approve_duplicate_worker_ids)
        ? req.body.approve_duplicate_worker_ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)
        : []
    );
    const explicitIgnoreIds = new Set<number>(
      isAuthorizedDuplicateDecisionAdmin(req.user) && Array.isArray(req.body?.ignore_duplicate_worker_ids)
        ? req.body.ignore_duplicate_worker_ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)
        : []
    );
    for (const m of dupEval.matches) {
      const shouldApprovePair = explicitApproveIds.has(m.worker_id);
      const shouldIgnorePair = !shouldApprovePair && explicitIgnoreIds.has(m.worker_id);
      upsertWorkerDuplicateReview({
        worker_a_id: m.worker_id,
        worker_b_id: newWorkerId,
        match_type: 'POSSIBLE_DUPLICATE',
        match_reason: m.reason,
        review_status: shouldApprovePair ? 'Approved' : shouldIgnorePair ? 'Ignored' : 'Pending',
        review_notes:
          String(duplicate_review_notes || '').trim() ||
          (shouldApprovePair
            ? `Admin approved separate duplicate-name worker record during registration (unique Worker ID preserved)`
            : shouldIgnorePair
            ? `Admin chose Ignore Warning for this specific pair during registration`
            : `Flagged during registration (${m.warning_label}) — awaiting Admin Approve Duplicate, Merge, or Ignore`),
        reviewer: shouldApprovePair || shouldIgnorePair ? req.user : null,
      });
    }
  }

  logActivity(
    req.user,
    'WORKER_REGISTERED',
    'Manpower',
    newWorkerId,
    `Registered worker ${name} (${staffCode})${dupEval.status !== 'NONE' ? ` [Confirmed after ${dupEval.warning_label}]` : ''}`
  );
  res.status(201).json({
    id: newWorkerId,
    staff_code: staffCode,
    duplicate_warning: dupEval.warning_label || null,
  });
});

operationsRouter.put('/workers/:id', requireAuth, requireRole('admin', 'manager'), requirePermission('workers_edit'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM workers WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        name: string;
        mobile: string;
        address: string;
        daily_wage: number;
        location_id: number;
        contract_id: number | null;
        work_type: string;
        is_active: number;
        father_name: string;
        designation: string;
        skill_category: string;
        date_of_birth: string;
        aadhaar_masked: string;
        aadhaar_status: string;
        pan_number: string;
        bank_account_number: string;
        bank_ifsc: string;
        bank_name: string;
        uan_number: string;
        esic_ip_number: string;
        pmjjby_enrolled: number;
        pmsby_enrolled: number;
        pf_applicable: number;
        esi_applicable: number;
        gate_pass_number: string;
        gate_pass_company: string;
        gate_pass_expiry: string;
        gate_pass_status: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  if (!canAccessWorkerRow(req.user!, existing)) {
    res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Order' });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const requestedContractId = mergeNullableId(body.contract_id, existing.contract_id, 'contract_id', clearFields);
  if (req.user!.role !== 'admin' && !canAccessContract(req.user!, requestedContractId)) {
    res.status(403).json({ error: 'Access denied: you cannot move a worker outside your assigned Work Orders' });
    return;
  }
  const targetLocation =
    (requestedContractId ? resolveContractLocationId(requestedContractId) : null) ??
    mergeNullableId(body.location_id, existing.location_id, 'location_id', new Set()) ??
    existing.location_id;

  const nextUan = mergeText(body.uan_number, existing.uan_number, 'uan_number', clearFields);
  if (nextUan && nextUan !== existing.uan_number) {
    const dupUan = db
      .prepare(`SELECT id, name, staff_code FROM workers WHERE uan_number = ? AND id != ? AND is_deleted = 0 LIMIT 1`)
      .get(nextUan, id) as { id: number; name: string; staff_code: string } | undefined;
    if (dupUan) {
      res.status(409).json({
        error: `Duplicate UAN detected: ${nextUan} is already assigned to ${dupUan.name} (${dupUan.staff_code || `#${dupUan.id}`})`,
      });
      return;
    }
  }

  let aadhaarMasked = existing.aadhaar_masked || '';
  let aadhaarHash = String((existing as Record<string, unknown>).aadhaar_hash || '');
  if (typeof body.aadhaar_number === 'string' && body.aadhaar_number.trim() && !body.aadhaar_number.includes('X')) {
    const digits = body.aadhaar_number.replace(/\D/g, '');
    if (digits.length !== 12) {
      res.status(400).json({ error: 'Aadhaar number must contain 12 digits' });
      return;
    }
    const masked = maskAadhaarNumber(digits);
    const dupAadhaar = db
      .prepare(`SELECT id, name, staff_code FROM workers WHERE aadhaar_hash = ? AND id != ? AND aadhaar_hash != '' AND is_deleted = 0 LIMIT 1`)
      .get(masked.hash, id) as { id: number; name: string; staff_code: string } | undefined;
    if (dupAadhaar) {
      res.status(409).json({
        error: `Duplicate Aadhaar detected: this Aadhaar is already linked to ${dupAadhaar.name} (${dupAadhaar.staff_code || `#${dupAadhaar.id}`})`,
      });
      return;
    }
    aadhaarMasked = masked.masked;
    aadhaarHash = masked.hash;
  }

  const nextName = mergeText(body.name, existing.name, 'name', clearFields, { required: true });
  const nextFather = mergeText(body.father_name, existing.father_name, 'father_name', clearFields);
  const nextDesignation = mergeText(body.designation, existing.designation, 'designation', clearFields);
  const finalSkill = mergeEnum(
    body.skill_category,
    existing.skill_category,
    ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'],
    'Unskilled'
  );
  const nextMobile = mergeText(body.mobile, existing.mobile, 'mobile', clearFields, { required: true });
  const rawNextDob = mergeText(body.date_of_birth, existing.date_of_birth, 'date_of_birth', clearFields);
  const nextDob = normalizeWorkerDob(rawNextDob) || rawNextDob;

  const editDupEval = evaluateWorkerDuplicateAgainstDb({
    name: nextName,
    date_of_birth: nextDob,
    mobile: nextMobile,
    exclude_worker_id: id,
  });
  if (editDupEval.status !== 'NONE') {
    const editWorkerMatches = editDupEval.matches.map((m) => ({
      id: m.worker_id,
      label: `${m.name} (${m.staff_code || `#${m.worker_id}`})`,
      details: [m.location_name, m.mobile, m.date_of_birth].filter(Boolean).join(' · '),
    }));
    const isAdminUser = req.user!.role === 'admin';
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Manpower',
        entityLabel: 'Worker',
        fieldLabel: 'Worker Name',
        attemptedValue: nextName,
        matches: editWorkerMatches,
        extraOverrideFlag: body.confirm_duplicate_review,
        extraResponseFields: {
          duplicate_status: editDupEval.status,
          warning_label: editDupEval.warning_label,
          duplicate_matches: editDupEval.matches,
          requires_confirmation: isAdminUser,
          use_dedicated_worker_modal: isAdminUser,
        },
      })
    ) {
      return;
    }
  }

  const nextAddress = mergeText(body.address, existing.address, 'address', clearFields);
  const nextDailyWage = mergeNumber(body.daily_wage, existing.daily_wage, 'daily_wage', clearFields, { min: 0, round2: true });
  const nextContractId = requestedContractId;
  const nextWorkType = mergeText(body.work_type, existing.work_type, 'work_type', clearFields, { required: true }) || 'Manpower';
  const requestedIsActive = mergeBoolInt(body.is_active, existing.is_active);
  if (req.user!.role !== 'admin' && requestedIsActive !== existing.is_active) {
    res.status(403).json({ error: 'Only Admin has authority to remove, deactivate, or reactivate manpower' });
    return;
  }
  const nextIsActive = req.user!.role === 'admin' ? requestedIsActive : existing.is_active;
  const finalAadhaarStatus = mergeEnum(
    body.aadhaar_status,
    existing.aadhaar_status,
    ['Pending', 'Manual Review', 'Verified', 'Rejected'],
    'Pending'
  );
  const nextGpNo = mergeText(body.gate_pass_number, existing.gate_pass_number, 'gate_pass_number', clearFields);
  const nextGpCompany = mergeText(body.gate_pass_company, existing.gate_pass_company, 'gate_pass_company', clearFields);
  const rawNextGpExpiry = mergeText(body.gate_pass_expiry, existing.gate_pass_expiry, 'gate_pass_expiry', clearFields);
  const nextGpExpiry = rawNextGpExpiry ? normalizeWorkerDob(rawNextGpExpiry) || rawNextGpExpiry : '';
  const todayIso = new Date().toISOString().slice(0, 10);
  let finalGateStatus = mergeEnum(
    body.gate_pass_status,
    existing.gate_pass_status,
    ['Pending', 'Valid', 'Expired', 'Rejected'],
    'Pending'
  );
  if (finalGateStatus !== 'Rejected') {
    if (nextGpExpiry) {
      finalGateStatus = nextGpExpiry < todayIso ? 'Expired' : 'Valid';
    } else if (nextGpNo && finalGateStatus === 'Pending') {
      finalGateStatus = 'Valid';
    } else if (!nextGpNo && !nextGpExpiry && clearFields.has('gate_pass_number')) {
      finalGateStatus = 'Pending';
    }
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE workers
       SET name = ?, father_name = ?, designation = ?, skill_category = ?, mobile = ?, date_of_birth = ?, address = ?, daily_wage = ?, location_id = ?, contract_id = ?, work_type = ?, is_active = ?,
           aadhaar_masked = ?, aadhaar_hash = ?, aadhaar_status = ?, pan_number = ?, bank_account_number = ?, bank_ifsc = ?, bank_name = ?,
           uan_number = ?, esic_ip_number = ?, pmjjby_enrolled = ?, pmsby_enrolled = ?, pf_applicable = ?, esi_applicable = ?,
           gate_pass_number = ?, gate_pass_company = ?, gate_pass_expiry = ?, gate_pass_status = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextName,
      nextFather,
      nextDesignation,
      finalSkill,
      nextMobile,
      nextDob,
      nextAddress,
      nextDailyWage,
      targetLocation,
      nextContractId,
      nextWorkType,
      nextIsActive,
      aadhaarMasked,
      aadhaarHash,
      finalAadhaarStatus,
      mergeText(body.pan_number, existing.pan_number, 'pan_number', clearFields, { upper: true }),
      mergeText(body.bank_account_number, existing.bank_account_number, 'bank_account_number', clearFields),
      mergeText(body.bank_ifsc, existing.bank_ifsc, 'bank_ifsc', clearFields, { upper: true }),
      mergeText(body.bank_name, existing.bank_name, 'bank_name', clearFields),
      nextUan,
      mergeText(body.esic_ip_number, existing.esic_ip_number, 'esic_ip_number', clearFields),
      mergeBoolInt(body.pmjjby_enrolled, existing.pmjjby_enrolled),
      mergeBoolInt(body.pmsby_enrolled, existing.pmsby_enrolled),
      mergeBoolInt(body.pf_applicable, existing.pf_applicable ?? 1),
      mergeBoolInt(body.esi_applicable, existing.esi_applicable ?? 1),
      nextGpNo,
      nextGpCompany,
      nextGpExpiry,
      finalGateStatus,
      req.user!.id,
      id
    );

    if (nextName.trim() !== String(existing.name || '').trim()) {
      const mapping = db
        .prepare(
          `SELECT m.device_emp_code,
                  COALESCE(
                    (SELECT rp.device_emp_name FROM biometric_raw_punches rp
                     WHERE LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))
                       AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
                     ORDER BY rp.id DESC LIMIT 1),
                    m.device_emp_name,
                    ''
                  ) as original_machine_name
           FROM biometric_employee_mappings m
           WHERE m.worker_id = ? AND m.is_active = 1
           ORDER BY m.id DESC
           LIMIT 1`
        )
        .get(id) as { device_emp_code: string; original_machine_name: string } | undefined;

      db.prepare(
        `INSERT INTO worker_identity_audit (
           event_type, worker_id, staff_code, device_emp_code, original_machine_name,
           old_worker_name, new_worker_name, old_worker_id, new_worker_id,
           remarks, changed_by, changed_by_name, changed_at
         ) VALUES ('RENAME_WORKER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        String((existing as Record<string, unknown>).staff_code || ''),
        mapping?.device_emp_code || '',
        mapping?.original_machine_name || '',
        String(existing.name || '').trim(),
        nextName.trim(),
        id,
        id,
        'Renamed via worker profile edit',
        req.user!.id,
        req.user!.full_name || req.user!.email,
        new Date().toISOString()
      );
    }
  })();

  logActivity(req.user, 'WORKER_UPDATED', 'Manpower', id, `Updated worker ${nextName} (KYC/statutory profile)`);
  res.json({ ok: true });
});

operationsRouter.patch(
  '/workers/:id/gate-pass',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_edit'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare(
        `SELECT id, name, staff_code, location_id, contract_id, gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status
         FROM workers
         WHERE id = ? AND is_deleted = 0`
      )
      .get(id) as
      | {
          id: number;
          name: string;
          staff_code: string;
          location_id: number;
          contract_id: number | null;
          gate_pass_number: string;
          gate_pass_company: string;
          gate_pass_expiry: string;
          gate_pass_status: string;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (!canAccessWorkerRow(req.user!, existing)) {
      res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Order' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const gpNo = String(body.gate_pass_number ?? '').trim().slice(0, 60);
    const gpCompany = String(body.gate_pass_company ?? '').trim().slice(0, 120);
    const rawExpiry = String(body.gate_pass_expiry ?? '').trim().slice(0, 20);
    const gpExpiry = rawExpiry ? normalizeWorkerDob(rawExpiry) || rawExpiry : '';
    const todayIso = new Date().toISOString().slice(0, 10);

    let gpStatus = ['Pending', 'Valid', 'Expired', 'Rejected'].includes(String(body.gate_pass_status || ''))
      ? String(body.gate_pass_status)
      : 'Pending';
    if (gpStatus !== 'Rejected') {
      if (gpExpiry) {
        gpStatus = gpExpiry < todayIso ? 'Expired' : 'Valid';
      } else if (gpNo) {
        gpStatus = gpStatus === 'Expired' ? 'Expired' : 'Valid';
      } else {
        gpStatus = 'Pending';
      }
    }

    db.prepare(
      `UPDATE workers
       SET gate_pass_number = ?, gate_pass_company = ?, gate_pass_expiry = ?, gate_pass_status = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(gpNo, gpCompany, gpExpiry, gpStatus, req.user!.id, id);

    logActivity(
      req.user,
      'WORKER_GATE_PASS_UPDATED',
      'Manpower',
      id,
      `Updated Gate Pass for ${existing.name} (${existing.staff_code || `W-${id}`}): No="${gpNo || '—'}", Expiry="${gpExpiry || '—'}", Status=${gpStatus}`
    );

    res.json({
      ok: true,
      worker_id: id,
      gate_pass_number: gpNo,
      gate_pass_company: gpCompany,
      gate_pass_expiry: gpExpiry,
      gate_pass_status: gpStatus,
    });
  }
);

operationsRouter.post(
  '/workers/bulk-gate-pass',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_edit'),
  (req: AuthedRequest, res) => {
    const entries = Array.isArray(req.body?.entries) ? (req.body.entries as Array<Record<string, unknown>>) : [];
    if (entries.length === 0) {
      res.status(400).json({ error: 'No worker Gate Pass updates provided.' });
      return;
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    const selectStmt = db.prepare(
      `SELECT id, name, staff_code, location_id, contract_id FROM workers WHERE id = ? AND is_deleted = 0`
    );
    const updateStmt = db.prepare(
      `UPDATE workers
       SET gate_pass_number = ?, gate_pass_company = ?, gate_pass_expiry = ?, gate_pass_status = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    );

    let updatedCount = 0;
    const tx = db.transaction(() => {
      for (const item of entries) {
        const wid = Number(item.worker_id);
        if (!Number.isInteger(wid) || wid <= 0) continue;
        const worker = selectStmt.get(wid) as
          | { id: number; name: string; staff_code: string; location_id: number; contract_id: number | null }
          | undefined;
        if (!worker || !canAccessWorkerRow(req.user!, worker)) continue;

        const gpNo = String(item.gate_pass_number ?? '').trim().slice(0, 60);
        const gpCompany = String(item.gate_pass_company ?? '').trim().slice(0, 120);
        const rawExpiry = String(item.gate_pass_expiry ?? '').trim().slice(0, 20);
        const gpExpiry = rawExpiry ? normalizeWorkerDob(rawExpiry) || rawExpiry : '';
        let gpStatus = ['Pending', 'Valid', 'Expired', 'Rejected'].includes(String(item.gate_pass_status || ''))
          ? String(item.gate_pass_status)
          : 'Pending';
        if (gpStatus !== 'Rejected') {
          if (gpExpiry) {
            gpStatus = gpExpiry < todayIso ? 'Expired' : 'Valid';
          } else if (gpNo) {
            gpStatus = 'Valid';
          } else {
            gpStatus = 'Pending';
          }
        }
        updateStmt.run(gpNo, gpCompany, gpExpiry, gpStatus, req.user!.id, wid);
        updatedCount++;
      }
    });
    tx();

    logActivity(
      req.user,
      'WORKERS_BULK_GATE_PASS_UPDATED',
      'Manpower',
      updatedCount,
      `Bulk updated Gate Pass No / Expiry Date for ${updatedCount} worker(s)`
    );

    res.json({ ok: true, updated: updatedCount });
  }
);

operationsRouter.patch(
  '/workers/:id/daily-wage',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_edit'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid worker ID' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT id, name, staff_code, location_id, contract_id, daily_wage
         FROM workers
         WHERE id = ? AND is_deleted = 0`
      )
      .get(id) as
      | {
          id: number;
          name: string;
          staff_code: string;
          location_id: number;
          contract_id: number | null;
          daily_wage: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (!canAccessWorkerRow(req.user!, existing)) {
      res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Order' });
      return;
    }

    const rawWage = req.body?.daily_wage;
    const parsed = typeof rawWage === 'number' ? rawWage : Number(String(rawWage ?? '').trim());
    if (rawWage === '' || rawWage === null || rawWage === undefined || !Number.isFinite(parsed) || parsed < 0) {
      res.status(400).json({ error: 'Please enter a valid daily wage amount (0 or greater).' });
      return;
    }
    const nextWage = Math.round(parsed * 100) / 100;
    const prevWage = Number(existing.daily_wage || 0);

    db.prepare(
      `UPDATE workers
       SET daily_wage = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextWage, req.user!.id, id);

    logActivity(
      req.user,
      'WORKER_DAILY_WAGE_UPDATED',
      'Manpower',
      id,
      `Updated Daily Wage for ${existing.name} (${existing.staff_code || `W-${id}`}): ₹${prevWage} -> ₹${nextWage}`
    );

    res.json({
      ok: true,
      worker_id: id,
      previous_daily_wage: prevWage,
      daily_wage: nextWage,
    });
  }
);

operationsRouter.post(
  '/workers/bulk-daily-wage',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('workers_edit'),
  (req: AuthedRequest, res) => {
    const entries = Array.isArray(req.body?.entries) ? (req.body.entries as Array<Record<string, unknown>>) : [];
    if (entries.length === 0) {
      res.status(400).json({ error: 'No worker daily wage updates provided.' });
      return;
    }

    const selectStmt = db.prepare(
      `SELECT id, name, staff_code, location_id, contract_id, daily_wage FROM workers WHERE id = ? AND is_deleted = 0`
    );
    const updateStmt = db.prepare(
      `UPDATE workers
       SET daily_wage = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    );

    let updatedCount = 0;
    const summaryParts: string[] = [];
    const tx = db.transaction(() => {
      for (const item of entries) {
        const wid = Number(item.worker_id);
        if (!Number.isInteger(wid) || wid <= 0) continue;
        const worker = selectStmt.get(wid) as
          | {
              id: number;
              name: string;
              staff_code: string;
              location_id: number;
              contract_id: number | null;
              daily_wage: number;
            }
          | undefined;
        if (!worker || !canAccessWorkerRow(req.user!, worker)) continue;

        const rawWage = item.daily_wage;
        const parsed = typeof rawWage === 'number' ? rawWage : Number(String(rawWage ?? '').trim());
        if (rawWage === '' || rawWage === null || rawWage === undefined || !Number.isFinite(parsed) || parsed < 0) {
          continue;
        }
        const nextWage = Math.round(parsed * 100) / 100;
        const prevWage = Number(worker.daily_wage || 0);
        if (nextWage === prevWage) continue;

        updateStmt.run(nextWage, req.user!.id, wid);
        updatedCount++;
        if (summaryParts.length < 10) {
          summaryParts.push(`${worker.name}: ₹${prevWage}->₹${nextWage}`);
        }
      }
    });
    tx();

    if (updatedCount > 0) {
      logActivity(
        req.user,
        'WORKERS_BULK_DAILY_WAGE_UPDATED',
        'Manpower',
        updatedCount,
        `Bulk updated Daily Wage for ${updatedCount} worker(s)${summaryParts.length ? ` (${summaryParts.join(', ')}${updatedCount > summaryParts.length ? '...' : ''})` : ''}`
      );
    }

    res.json({ ok: true, updated: updatedCount });
  }
);

operationsRouter.delete('/workers/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT id, name, staff_code FROM workers WHERE id = ? AND is_deleted = 0`).get(id) as
    | { id: number; name: string; staff_code: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by Admin').trim().slice(0, 300);
  db.transaction(() => {
    db.prepare(
      `UPDATE workers
       SET is_deleted = 1, is_active = 0, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);
  })();
  logActivity(req.user, 'WORKER_SOFT_DELETED', 'Manpower', id, `Archived worker ${existing.name} (${existing.staff_code || `#${id}`}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= HR BULK WORKER MASTER EXCEL / CSV IMPORT (PREVIEW + SAFE COMMIT) =================

function parseWorkerCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n' && !inQuotes) {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

operationsRouter.post(
  '/workers/bulk-preview',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  async (req: AuthedRequest, res) => {
    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    const locationId = (contractId ? resolveContractLocationId(contractId) : null) || Number(req.body?.location_id);
    if (!req.file) {
      res.status(400).json({ error: 'Please select an Excel (.xlsx) or CSV (.csv) worker master sheet' });
      return;
    }
    if (req.user!.role !== 'admin') {
      if (!contractId || !canAccessContract(req.user!, contractId)) {
        res.status(403).json({ error: 'Please select an assigned Work Order for bulk worker import' });
        return;
      }
    } else if (!locationId) {
      res.status(400).json({ error: 'Please select a site/location for bulk worker import' });
      return;
    }

    const lower = req.file.originalname.toLowerCase();
    let matrix: unknown[][] = [];
    try {
      if (lower.endsWith('.csv')) {
        matrix = parseWorkerCsv(req.file.buffer.toString('utf8'));
      } else if (lower.endsWith('.xlsx')) {
        const wb = new ExcelJS.Workbook();
        const ab = new ArrayBuffer(req.file.buffer.byteLength);
        new Uint8Array(ab).set(req.file.buffer);
        await wb.xlsx.load(ab);
        const sheet = wb.worksheets[0];
        if (sheet) {
          sheet.eachRow({ includeEmpty: false }, (row) => {
            const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
            matrix.push(
              vals.map((v) => {
                if (v instanceof Date) return v.toISOString().slice(0, 10);
                if (v && typeof v === 'object' && 'result' in v) return (v as { result: unknown }).result;
                if (v && typeof v === 'object' && 'text' in v) return (v as { text: unknown }).text;
                return v;
              })
            );
          });
        }
      } else {
        res.status(400).json({ error: 'Only .xlsx and .csv files are supported for bulk worker upload' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Could not read spreadsheet. Ensure it is a valid .xlsx or .csv file.' });
      return;
    }

    if (matrix.length < 2) {
      res.status(400).json({ error: 'Spreadsheet has no data rows below the header row' });
      return;
    }

    const header = (matrix[0] || []).map((c) => String(c ?? '').trim().toLowerCase());
    const col = (re: RegExp, fallback = -1) => {
      const idx = header.findIndex((h) => re.test(h));
      return idx !== -1 ? idx : fallback;
    };

    const nameIdx = col(/\b(name|worker\s*name|employee\s*name|full\s*name)\b/, 0);
    const fatherIdx = col(/\b(father|father.?s\s*name|guardian)\b/, -1);
    const mobileIdx = col(/\b(mobile|phone|contact)\b/, 1);
    const codeIdx = col(/\b(worker\s*id|staff\s*code|emp\s*id|employee\s*id|code)\b/, -1);
    const dobIdx = col(/\b(dob|date\s*of\s*birth|birth)\b/, -1);
    const desigIdx = col(/\b(designation|trade|role|post)\b/, -1);
    const skillIdx = col(/\b(skill|category|skill\s*category)\b/, -1);
    const workTypeIdx = col(/\b(work\s*type|department)\b/, -1);
    const wageIdx = col(/\b(wage|daily\s*wage|rate|salary)\b/, -1);
    const uanIdx = col(/\b(uan|pf\s*no|epf)\b/, -1);
    const esicIdx = col(/\b(esic|esi|ip\s*no)\b/, -1);
    const panIdx = col(/\b(pan)\b/, -1);
    const bankAccIdx = col(/\b(bank\s*a\/c|account\s*no|bank\s*account)\b/, -1);
    const ifscIdx = col(/\b(ifsc)\b/, -1);
    const bankNameIdx = col(/\b(bank\s*name)\b/, -1);
    const gpIdx = col(/\b(gate\s*pass(\s*no|\s*number)?|pass\s*no|gp\s*no)\b/, -1);
    const gpExpiryIdx = col(/\b(gate\s*pass\s*exp\w*|pass\s*exp\w*|gp\s*exp\w*|expiry\s*date|valid\s*(till|upto))\b/, -1);
    const gpCompanyIdx = col(/\b(gate\s*pass\s*company|issuing\s*company)\b/, -1);
    const addrIdx = col(/\b(address)\b/, -1);

    const existingWorkers = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code, w.name,
                COALESCE(w.date_of_birth, '') as date_of_birth, COALESCE(w.mobile, '') as mobile,
                COALESCE(w.uan_number, '') as uan_number, l.name as location_name
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         WHERE COALESCE(w.is_deleted, 0) = 0`
      )
      .all() as Array<{
      id: number;
      staff_code: string;
      name: string;
      date_of_birth: string;
      mobile: string;
      uan_number: string;
      location_name: string;
    }>;

    const seenUans = new Set<string>();
    const acceptedSheetRows: Array<{ row_number: number; name: string; date_of_birth: string; mobile: string }> = [];
    const validRows: Array<Record<string, unknown>> = [];
    const errorRows: Array<{ row_number: number; name: string; mobile: string; error: string; errors: string[] }> = [];

    for (let i = 1; i < matrix.length; i++) {
      const r = matrix[i] || [];
      const read = (idx: number) => (idx >= 0 && idx < r.length ? String(r[idx] ?? '').trim() : '');
      const name = read(nameIdx);
      const mobile = read(mobileIdx).replace(/\s+/g, '');
      const rawDob = read(dobIdx);
      const normalizedDob = normalizeWorkerDob(rawDob) || rawDob;
      const staffCode = read(codeIdx).toUpperCase();
      const uan = read(uanIdx);
      const dailyWage = wageIdx >= 0 ? Number(read(wageIdx).replace(/[^0-9.]/g, '')) || 0 : 0;

      if (!name && !mobile) continue;
      const errors: string[] = [];
      if (!name || name.length < 2) errors.push('Missing worker name');
      if (!mobile || !/^\+?[0-9]{10,13}$/.test(mobile)) errors.push('Invalid 10-digit mobile number');
      if (uan && seenUans.has(uan)) errors.push('Duplicate UAN inside uploaded sheet');

      if (errors.length > 0) {
        errorRows.push({ row_number: i + 1, name, mobile, error: errors.join('; '), errors });
        continue;
      }

      if (uan) seenUans.add(uan);

      // Name-ONLY duplicate detection against ALL existing DB workers
      let dupStatus: DuplicateCheckStatus = 'NONE';
      let warningLabel: DuplicateWarningLabel = '';
      let dupReason = '';
      const matchedExistingList: Array<{
        worker_id: number;
        staff_code: string;
        name: string;
        date_of_birth: string;
        mobile: string;
        location_name: string;
      }> = [];

      for (const ew of existingWorkers) {
        const cmp = compareWorkerIdentity({ name }, ew);
        if (cmp.match_type === 'NONE') continue;
        matchedExistingList.push({
          worker_id: ew.id,
          staff_code: ew.staff_code,
          name: ew.name,
          date_of_birth: ew.date_of_birth,
          mobile: ew.mobile,
          location_name: ew.location_name,
        });
      }

      if (matchedExistingList.length > 0) {
        dupStatus = 'POSSIBLE_DUPLICATE';
        warningLabel = DUPLICATE_NAME_WARNING_LABEL;
        dupReason = `${DUPLICATE_NAME_WARNING_LABEL}: ${matchedExistingList.length} existing worker record(s) have the same name (${matchedExistingList
          .map((m) => `${m.staff_code} · ${m.location_name}`)
          .join(', ')}).`;
      }

      // Also detect duplicate names inside the same uploaded sheet (Name-ONLY)
      const matchedSheetRows: number[] = [];
      for (const prev of acceptedSheetRows) {
        const cmp = compareWorkerIdentity({ name }, prev);
        if (cmp.match_type !== 'NONE') {
          matchedSheetRows.push(prev.row_number);
        }
      }
      if (matchedSheetRows.length > 0) {
        dupStatus = 'POSSIBLE_DUPLICATE';
        warningLabel = DUPLICATE_NAME_WARNING_LABEL;
        const sheetNote = `Same name also appears in Sheet Row #${matchedSheetRows.join(', #')}.`;
        dupReason = dupReason ? `${dupReason} ${sheetNote}` : `${DUPLICATE_NAME_WARNING_LABEL}: ${sheetNote}`;
      }

      acceptedSheetRows.push({ row_number: i + 1, name, date_of_birth: normalizedDob, mobile });

      const rawSkill = read(skillIdx);
      const skillCategory = ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'].includes(rawSkill)
        ? rawSkill
        : 'Unskilled';

      const firstMatch = matchedExistingList[0];

      validRows.push({
        row_number: i + 1,
        staff_code: staffCode,
        name,
        father_name: read(fatherIdx),
        mobile,
        date_of_birth: normalizedDob,
        designation: read(desigIdx),
        skill_category: skillCategory,
        work_type: read(workTypeIdx) || 'Manpower',
        daily_wage: dailyWage,
        uan_number: uan,
        esic_ip_number: read(esicIdx),
        pan_number: read(panIdx).toUpperCase(),
        bank_account_number: read(bankAccIdx),
        bank_ifsc: read(ifscIdx).toUpperCase(),
        bank_name: read(bankNameIdx),
        gate_pass_number: read(gpIdx),
        gate_pass_expiry: gpExpiryIdx >= 0 ? normalizeWorkerDob(read(gpExpiryIdx)) || read(gpExpiryIdx) : '',
        gate_pass_company: read(gpCompanyIdx),
        address: read(addrIdx),
        location_id: locationId,
        contract_id: contractId,
        is_duplicate: dupStatus !== 'NONE',
        duplicate_status: dupStatus,
        warning_label: warningLabel,
        duplicate_reason: dupReason,
        matched_workers: matchedExistingList,
        existing_worker_id: firstMatch?.worker_id || null,
        existing_dob: firstMatch?.date_of_birth || '',
        existing_mobile: firstMatch?.mobile || '',
        existing_label: firstMatch ? `${firstMatch.name} (${firstMatch.staff_code})` : '',
        confirm_save_new: false,
      });
    }

    const duplicateCount = validRows.filter((r) => r.duplicate_status !== 'NONE').length;

    res.json({
      filename: req.file.originalname,
      location_id: locationId,
      contract_id: contractId,
      validRows,
      errorRows,
      stats: {
        total_parsed: validRows.length + errorRows.length,
        new_workers: validRows.filter((r) => r.duplicate_status === 'NONE').length,
        possible_duplicates: duplicateCount,
        verify_details: 0,
        duplicate_workers: duplicateCount,
        invalid_rows: errorRows.length,
      },
    });
  }
);

operationsRouter.post('/workers/bulk-commit', requireAuth, requireRole('admin', 'manager'), requirePermission('workers_add'), (req: AuthedRequest, res) => {
  const { location_id, contract_id = null, rows, allow_update_existing = false, confirm_duplicates = false } = req.body ?? {};
  const conId = contract_id ? Number(contract_id) : null;
  const locId = (conId ? resolveContractLocationId(conId) : null) || Number(location_id);
  if (!locId || !Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Valid work order/location and validated worker rows are required' });
    return;
  }
  if (req.user!.role !== 'admin' && (!conId || !canAccessContract(req.user!, conId))) {
    res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order' });
    return;
  }

  let inserted = 0;
  let updated = 0;
  let skippedDuplicates = 0;
  let flaggedInserted = 0;
  const today = new Date().toISOString().slice(0, 10);

  db.transaction(() => {
    for (const r of rows) {
      const name = String(r.name || '').trim();
      const mobile = String(r.mobile || '').replace(/\s+/g, '').trim();
      const dob = normalizeWorkerDob(r.date_of_birth) || String(r.date_of_birth || '').trim();
      if (!name || !mobile) continue;
      const uan = String(r.uan_number || '').trim();
      const code = String(r.staff_code || '').trim().toUpperCase();

      // Check explicit Worker ID / UAN match first
      const existingById =
        code || uan
          ? (db
              .prepare(
                `SELECT id, contract_id FROM workers
                 WHERE is_deleted = 0
                   AND ((staff_code != '' AND UPPER(staff_code) = ?)
                     OR (uan_number != '' AND uan_number = ?))
                 LIMIT 1`
              )
              .get(code || '__NONE__', uan || '__NONE__') as { id: number; contract_id: number | null } | undefined)
          : undefined;

      // Name-ONLY duplicate detection — never auto-merges or overwrites existing records!
      const dupEval = evaluateWorkerDuplicateAgainstDb({ name });
      const skill = ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'].includes(String(r.skill_category))
        ? String(r.skill_category)
        : 'Unskilled';

      // Only Admin is permitted to explicitly confirm saving duplicate worker names; non-Admin can never override.
      const rowConfirmedNew =
        req.user!.role === 'admin' &&
        (r.confirm_save_new === true ||
          confirm_duplicates === true ||
          isAdminDuplicateOverrideAuthorized(req));

      if (existingById) {
        // Explicit existing Staff Code / UAN conflict — never overwrite existing records automatically
        skippedDuplicates++;
        continue;
      }

      if (dupEval.status !== 'NONE' && !rowConfirmedNew) {
        // Duplicate Name Found and not explicitly confirmed by Admin to save as a separate record — skip safely!
        skippedDuplicates++;
        continue;
      }

      const finalCode = code || generateNextStaffCode();
      const gpNo = String(r.gate_pass_number || '').trim();
      const gpExp = String(r.gate_pass_expiry || '').trim();
      const gpComp = String(r.gate_pass_company || '').trim();
      const gpStat = gpExp ? (gpExp < today ? 'Expired' : 'Valid') : gpNo ? 'Valid' : 'Pending';
      const ins = db
        .prepare(
          `INSERT INTO workers
           (staff_code, name, father_name, designation, skill_category, mobile, date_of_birth, address, daily_wage, location_id, contract_id, work_type, joining_date,
            pan_number, bank_account_number, bank_ifsc, bank_name, uan_number, esic_ip_number, gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          finalCode,
          name,
          String(r.father_name || '').trim(),
          String(r.designation || '').trim(),
          skill,
          mobile,
          dob,
          String(r.address || '').trim(),
          Number(r.daily_wage) || 0,
          locId,
          contract_id ? Number(contract_id) : null,
          String(r.work_type || 'Manpower').trim() || 'Manpower',
          today,
          String(r.pan_number || '').trim().toUpperCase(),
          String(r.bank_account_number || '').trim(),
          String(r.bank_ifsc || '').trim().toUpperCase(),
          String(r.bank_name || '').trim(),
          uan,
          String(r.esic_ip_number || '').trim(),
          gpNo,
          gpComp,
          gpExp,
          gpStat,
          req.user!.id
        );
      inserted++;

      if (dupEval.status !== 'NONE' && dupEval.matches.length > 0) {
        flaggedInserted++;
        const newId = Number(ins.lastInsertRowid);
        for (const m of dupEval.matches) {
          upsertWorkerDuplicateReview({
            worker_a_id: m.worker_id,
            worker_b_id: newId,
            match_type: m.match_type,
            match_reason: m.reason,
            review_status: 'Pending',
            review_notes: `Bulk imported after ${m.warning_label} review confirmation`,
            reviewer: null,
          });
        }
      }
    }
  })();

  logActivity(
    req.user,
    'WORKERS_BULK_IMPORTED',
    'Manpower',
    locId,
    `Bulk worker import: ${inserted} created (${flaggedInserted} flagged for review), ${updated} updated, ${skippedDuplicates} duplicate(s) skipped safely`
  );
  res.status(201).json({ ok: true, inserted, updated, skippedDuplicates, flaggedInserted });
});

// ================= DAILY & WORK ORDER-WISE LABOUR ATTENDANCE =================

function deriveBatchApprovalStatus(counts: {
  total: number;
  draft: number;
  submitted: number;
  approved: number;
  rejected: number;
}): 'None' | 'Draft' | 'Submitted' | 'Approved' | 'Rejected' {
  if (counts.total === 0) return 'None';
  if (counts.rejected > 0) return 'Rejected';
  if (counts.submitted > 0) return 'Submitted';
  if (counts.draft > 0) return 'Draft';
  return 'Approved';
}

operationsRouter.get('/attendance', requireAuth, requireRole('admin', 'manager'), requirePermission('attendance_view', 'attendance_manage', 'attendance_approve', 'payroll_view'), (req: AuthedRequest, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : '';
  const weekStart = typeof req.query.week_start === 'string' ? req.query.week_start : '';
  const month = typeof req.query.month === 'string' ? req.query.month : ''; // YYYY-MM
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const approvalFilter = typeof req.query.approval_status === 'string' ? req.query.approval_status.trim() : '';

  const params: unknown[] = [];
  let where = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', params);

  if (date) {
    where += ' AND a.attendance_date = ?';
    params.push(date);
  } else if (weekStart) {
    const startDt = new Date(`${weekStart}T00:00:00Z`);
    const endDt = new Date(startDt.getTime() + 6 * 86400 * 1000);
    const weekEnd = Number.isNaN(endDt.getTime()) ? weekStart : endDt.toISOString().slice(0, 10);
    where += ' AND a.attendance_date >= ? AND a.attendance_date <= ?';
    params.push(weekStart, weekEnd);
  } else if (month) {
    where += ' AND substr(a.attendance_date, 1, 7) = ?';
    params.push(month);
  }
  if (locationId) {
    where += ' AND a.location_id = ?';
    params.push(locationId);
  }
  if (contractId) {
    where += ' AND a.contract_id = ?';
    params.push(contractId);
  }
  if (['Draft', 'Submitted', 'Approved', 'Rejected'].includes(approvalFilter)) {
    where += ' AND a.approval_status = ?';
    params.push(approvalFilter);
  }

  const records = db
    .prepare(
      `SELECT a.*, w.name as worker_name, w.staff_code, w.mobile as worker_mobile, w.work_type,
              l.name as location_name, COALESCE(c.work_order_number, a.work_order_number) as work_order_number,
              u.full_name as marked_by_name, uu.full_name as updated_by_name,
              us.full_name as submitted_by_name, ua.full_name as approved_by_name, ur.full_name as rejected_by_name
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       LEFT JOIN users u ON u.id = a.marked_by
       LEFT JOIN users uu ON uu.id = a.updated_by
       LEFT JOIN users us ON us.id = a.submitted_by
       LEFT JOIN users ua ON ua.id = a.approved_by
       LEFT JOIN users ur ON ur.id = a.rejected_by
       WHERE ${where}
       ORDER BY a.attendance_date DESC, w.name ASC`
    )
    .all(...params);

  // Period summary (Month or Week)
  const summaryMonth = month || (weekStart ? weekStart.slice(0, 7) : date ? date.slice(0, 7) : new Date().toISOString().slice(0, 7));
  const summaryParams: unknown[] = [];
  let summaryWhere = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', summaryParams);
  if (weekStart) {
    const startDt = new Date(`${weekStart}T00:00:00Z`);
    const endDt = new Date(startDt.getTime() + 6 * 86400 * 1000);
    const weekEnd = Number.isNaN(endDt.getTime()) ? weekStart : endDt.toISOString().slice(0, 10);
    summaryWhere += ' AND a.attendance_date >= ? AND a.attendance_date <= ?';
    summaryParams.push(weekStart, weekEnd);
  } else {
    summaryWhere += ' AND substr(a.attendance_date, 1, 7) = ?';
    summaryParams.push(summaryMonth);
  }
  if (locationId) {
    summaryWhere += ' AND a.location_id = ?';
    summaryParams.push(locationId);
  }
  if (contractId) {
    summaryWhere += ' AND a.contract_id = ?';
    summaryParams.push(contractId);
  }

  const monthlySummaryRaw = db
    .prepare(
      `SELECT a.worker_id, w.staff_code, w.name as worker_name, w.work_type, l.name as location_name,
              a.location_id, a.contract_id,
              COALESCE(c.work_order_number, a.work_order_number, 'General Site') as work_order_number,
              COUNT(a.id) as total_entries,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              SUM(CASE WHEN a.status IN ('Weekly Off', 'Holiday') THEN 1 ELSE 0 END) as off_holiday_days,
              SUM(COALESCE(a.overtime_hours, 0)) as total_overtime_hours,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as total_man_days,
              SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as earned_wages,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE ${summaryWhere}
       GROUP BY a.worker_id, a.contract_id
       ORDER BY work_order_number ASC, w.name ASC`
    )
    .all(...summaryParams) as Array<Record<string, unknown>>;

  const monthlySummary = monthlySummaryRaw.map((row) => ({
    ...row,
    approval_status: deriveBatchApprovalStatus({
      total: Number(row.total_entries || 0),
      draft: Number(row.draft_count || 0),
      submitted: Number(row.submitted_count || 0),
      approved: Number(row.approved_count || 0),
      rejected: Number(row.rejected_count || 0),
    }),
  }));

  // Separate Work Order-wise Register Summary
  const workOrderSummaryRaw = db
    .prepare(
      `SELECT a.location_id, a.contract_id,
              COALESCE(c.work_order_number, a.work_order_number, 'General Site (No WO)') as work_order_number,
              COALESCE(c.client_name, '') as client_name,
              l.name as location_name,
              COUNT(a.id) as total_entries,
              COUNT(DISTINCT a.worker_id) as worker_count,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(COALESCE(a.overtime_hours, 0)) as total_overtime_hours,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as total_man_days,
              SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as earned_wages,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE ${summaryWhere}
       GROUP BY a.location_id, a.contract_id
       ORDER BY l.name ASC, work_order_number ASC`
    )
    .all(...summaryParams) as Array<Record<string, unknown>>;

  const workOrderSummary = workOrderSummaryRaw.map((row) => ({
    ...row,
    approval_status: deriveBatchApprovalStatus({
      total: Number(row.total_entries || 0),
      draft: Number(row.draft_count || 0),
      submitted: Number(row.submitted_count || 0),
      approved: Number(row.approved_count || 0),
      rejected: Number(row.rejected_count || 0),
    }),
  }));

  // Period-level Approval Status Summary for the selected month + site + optional work order
  const monthParams: unknown[] = [];
  const monthScopeClause = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', monthParams);
  monthParams.push(summaryMonth);
  let monthWhere = `${monthScopeClause} AND substr(a.attendance_date, 1, 7) = ?`;
  if (locationId) {
    monthWhere += ' AND a.location_id = ?';
    monthParams.push(locationId);
  }
  if (contractId) {
    monthWhere += ' AND a.contract_id = ?';
    monthParams.push(contractId);
  }

  const periodAgg = db
    .prepare(
      `SELECT COUNT(a.id) as total_entries,
              COUNT(DISTINCT a.worker_id) as worker_count,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as total_worked_days,
              SUM(COALESCE(a.overtime_hours, 0)) as total_overtime_hours,
              MAX(a.submitted_at) as submitted_at,
              MAX(a.approved_at) as approved_at,
              MAX(a.rejected_at) as rejected_at,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason,
              MAX(us.full_name) as submitted_by_name,
              MAX(ua.full_name) as approved_by_name,
              MAX(ur.full_name) as rejected_by_name
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       LEFT JOIN users us ON us.id = a.submitted_by
       LEFT JOIN users ua ON ua.id = a.approved_by
       LEFT JOIN users ur ON ur.id = a.rejected_by
       WHERE ${monthWhere}`
    )
    .get(...monthParams) as {
    total_entries: number;
    worker_count: number;
    draft_count: number;
    submitted_count: number;
    approved_count: number;
    rejected_count: number;
    total_worked_days: number | null;
    total_overtime_hours: number | null;
    submitted_at: string | null;
    approved_at: string | null;
    rejected_at: string | null;
    rejection_reason: string | null;
    submitted_by_name: string | null;
    approved_by_name: string | null;
    rejected_by_name: string | null;
  };

  const periodApprovalSummary = {
    month: summaryMonth,
    location_id: locationId,
    contract_id: contractId,
    total_entries: Number(periodAgg?.total_entries || 0),
    worker_count: Number(periodAgg?.worker_count || 0),
    draft_count: Number(periodAgg?.draft_count || 0),
    submitted_count: Number(periodAgg?.submitted_count || 0),
    approved_count: Number(periodAgg?.approved_count || 0),
    rejected_count: Number(periodAgg?.rejected_count || 0),
    total_worked_days: Math.round(Number(periodAgg?.total_worked_days || 0) * 100) / 100,
    total_overtime_hours: Math.round(Number(periodAgg?.total_overtime_hours || 0) * 100) / 100,
    status: deriveBatchApprovalStatus({
      total: Number(periodAgg?.total_entries || 0),
      draft: Number(periodAgg?.draft_count || 0),
      submitted: Number(periodAgg?.submitted_count || 0),
      approved: Number(periodAgg?.approved_count || 0),
      rejected: Number(periodAgg?.rejected_count || 0),
    }),
    submitted_by_name: periodAgg?.submitted_by_name || null,
    submitted_at: periodAgg?.submitted_at || null,
    approved_by_name: periodAgg?.approved_by_name || null,
    approved_at: periodAgg?.approved_at || null,
    rejected_by_name: periodAgg?.rejected_by_name || null,
    rejected_at: periodAgg?.rejected_at || null,
    rejection_reason: periodAgg?.rejection_reason || '',
  };

  // Attendance correction & approval audit history
  const auditParams: unknown[] = [];
  const auditScopeClause = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', auditParams);
  const auditHistory = db
    .prepare(
      `SELECT aa.*, w.name as worker_name, w.staff_code, a.attendance_date, l.name as location_name,
              COALESCE(c.work_order_number, a.work_order_number, '') as work_order_number
       FROM attendance_audit aa
       JOIN attendance a ON a.id = aa.attendance_id
       JOIN workers w ON w.id = aa.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE ${auditScopeClause}
       ORDER BY aa.id DESC LIMIT 100`
    )
    .all(...auditParams);

  res.json({ records, monthlySummary, workOrderSummary, auditHistory, summaryMonth, periodApprovalSummary });
});

const VALID_ATTENDANCE_STATUSES = ['Present', 'Absent', 'Half-Day', 'Leave', 'Weekly Off', 'Holiday'];

operationsRouter.post('/attendance/bulk', requireAuth, requireRole('admin', 'manager'), requirePermission('attendance_manage'), (req: AuthedRequest, res) => {
  const { attendance_date, location_id, contract_id = null, entries, submit_for_approval = false } = req.body ?? {};
  const conId = contract_id ? Number(contract_id) : null;
  const resolvedLocId = (conId ? resolveContractLocationId(conId) : null) || Number(location_id);
  if (!attendance_date || !resolvedLocId || !Array.isArray(entries) || entries.length === 0) {
    res.status(400).json({ error: 'Date, work order/location, and at least one attendance entry are required' });
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(attendance_date))) {
    res.status(400).json({ error: 'Valid attendance date (YYYY-MM-DD) is required' });
    return;
  }
  if (req.user!.role !== 'admin') {
    if (conId && !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Not authorized to mark attendance for this Work Order' });
      return;
    }
  }

  let woNumber = '';
  if (conId) {
    const con = db
      .prepare(`SELECT work_order_number, location_id FROM contracts WHERE id = ?`)
      .get(conId) as { work_order_number: string; location_id: number } | undefined;
    if (!con || (location_id && con.location_id !== Number(location_id))) {
      res.status(400).json({ error: 'Selected Work Order does not belong to the chosen site' });
      return;
    }
    woNumber = con.work_order_number;
  }

  const isAdmin = req.user!.role === 'admin';
  const shouldSubmit = Boolean(submit_for_approval);
  const targetApprovalStatus = shouldSubmit ? 'Submitted' : 'Draft';

  const existingStmt = db.prepare(
    `SELECT id, status, approval_status FROM attendance WHERE worker_id = ? AND attendance_date = ?`
  );
  const insertStmt = db.prepare(
    `INSERT INTO attendance (
      worker_id, location_id, contract_id, work_order_number, attendance_date, status,
      working_hours, overtime_hours, punch_reference, wage_snapshot, remarks,
      is_approved, approval_status, submitted_by, submitted_at, marked_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
  );
  const updateStmt = db.prepare(
    `UPDATE attendance
     SET location_id = ?, contract_id = ?, work_order_number = ?, status = ?, working_hours = ?, overtime_hours = ?,
         punch_reference = ?, wage_snapshot = ?, remarks = ?,
         is_approved = ?, approval_status = ?,
         submitted_by = ?, submitted_at = ?,
         rejected_by = NULL, rejected_at = NULL, rejection_reason = '',
         updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  );
  const auditStmt = db.prepare(
    `INSERT INTO attendance_audit (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const workerStmt = db.prepare(`SELECT id, daily_wage, location_id, contract_id FROM workers WHERE id = ?`);

  // Check if a Manager is trying to edit already-Approved rows or workers outside their assigned Work Order
  if (!isAdmin) {
    for (const item of entries) {
      const worker = workerStmt.get(Number(item.worker_id)) as
        | { id: number; daily_wage: number; location_id: number; contract_id: number | null }
        | undefined;
      if (!worker || !canAccessWorkerRow(req.user!, worker)) {
        res.status(403).json({
          error: 'Access denied: one or more workers do not belong to your assigned Work Order.',
        });
        return;
      }
      const effConId = conId ?? worker.contract_id;
      if (!effConId || !canAccessContract(req.user!, effConId)) {
        res.status(403).json({
          error: 'Access denied: attendance can only be marked for your assigned Work Order.',
        });
        return;
      }
      const prev = existingStmt.get(Number(item.worker_id), String(attendance_date)) as
        | { id: number; status: string; approval_status: string }
        | undefined;
      if (prev && prev.approval_status === 'Approved') {
        res.status(409).json({
          error: `Attendance on ${attendance_date} is already Approved by Admin and locked. Ask Admin to reject/reopen it if correction is needed.`,
        });
        return;
      }
    }
  }

  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  let savedCount = 0;
  let correctedCount = 0;

  db.transaction(() => {
    for (const item of entries) {
      if (!VALID_ATTENDANCE_STATUSES.includes(item.status)) continue;
      const worker = workerStmt.get(Number(item.worker_id)) as
        | { id: number; daily_wage: number; location_id: number; contract_id: number | null }
        | undefined;
      if (!worker || !canAccessWorkerRow(req.user!, worker)) continue;
      const rowContractId = conId ?? worker.contract_id ?? null;
      const rowWoNumber =
        woNumber ||
        (rowContractId
          ? ((db.prepare(`SELECT work_order_number FROM contracts WHERE id = ?`).get(rowContractId) as { work_order_number: string } | undefined)
              ?.work_order_number ?? '')
          : '');

      const defaultHours = item.status === 'Present' ? 8 : item.status === 'Half-Day' ? 4 : 0;
      const workingHours =
        item.working_hours !== undefined && item.working_hours !== ''
          ? Math.max(0, Math.min(24, Number(item.working_hours) || 0))
          : defaultHours;
      const overtimeHours = Math.max(0, Math.min(16, Number(item.overtime_hours) || 0));
      const punchRef = String(item.punch_reference || '').trim().slice(0, 60);

      const prev = existingStmt.get(worker.id, String(attendance_date)) as
        | { id: number; status: string; approval_status: string }
        | undefined;
      if (prev) {
        // Keep Admin's already-approved record approved if edited by Admin without changing workflow, otherwise set Draft/Submitted
        const keepApproved = isAdmin && prev.approval_status === 'Approved' && !shouldSubmit;
        const nextApprovalStatus = keepApproved ? 'Approved' : targetApprovalStatus;
        const nextIsApproved = keepApproved ? 1 : 0;
        const nextSubmittedBy = shouldSubmit ? req.user!.id : null;
        const nextSubmittedAt = shouldSubmit ? nowIso : null;

        updateStmt.run(
          resolvedLocId,
          rowContractId,
          rowWoNumber,
          item.status,
          workingHours,
          overtimeHours,
          punchRef,
          worker.daily_wage,
          String(item.remarks || '').trim(),
          nextIsApproved,
          nextApprovalStatus,
          nextSubmittedBy,
          nextSubmittedAt,
          req.user!.id,
          prev.id
        );
        if (prev.status !== item.status || prev.approval_status !== nextApprovalStatus) {
          auditStmt.run(
            prev.id,
            worker.id,
            String(attendance_date),
            `${prev.status} (${prev.approval_status || 'Draft'})`,
            `${item.status} (${nextApprovalStatus})`,
            String(item.remarks || (prev.approval_status === 'Rejected' ? 'Corrected rejected attendance' : 'Updated via daily attendance register')).trim(),
            req.user!.id,
            req.user!.full_name
          );
          correctedCount++;
        }
      } else {
        insertStmt.run(
          worker.id,
          resolvedLocId,
          rowContractId,
          rowWoNumber,
          String(attendance_date),
          item.status,
          workingHours,
          overtimeHours,
          punchRef,
          worker.daily_wage,
          String(item.remarks || '').trim(),
          targetApprovalStatus,
          shouldSubmit ? req.user!.id : null,
          shouldSubmit ? nowIso : null,
          req.user!.id
        );
      }
      savedCount++;
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    shouldSubmit ? 'ATTENDANCE_SUBMITTED' : 'ATTENDANCE_MARKED',
    'Attendance',
    attendance_date,
    `${shouldSubmit ? 'Saved & submitted' : 'Saved draft'} attendance for ${savedCount} workers on ${attendance_date}${woNumber ? ` (${woNumber})` : ''}${correctedCount ? ` (${correctedCount} updated)` : ''}`
  );
  res.json({ ok: true, savedCount, correctedCount, approval_status: targetApprovalStatus });
});

operationsRouter.patch('/attendance/:id/correct', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { status, working_hours, overtime_hours, punch_reference, reason = '', remarks } = req.body ?? {};
  if (!VALID_ATTENDANCE_STATUSES.includes(String(status))) {
    res.status(400).json({ error: `Valid status (${VALID_ATTENDANCE_STATUSES.join(', ')}) is required` });
    return;
  }
  const cleanReason = String(reason).trim();
  if (cleanReason.length < 3) {
    res.status(400).json({ error: 'A correction reason (at least 3 characters) is required for audit trail' });
    return;
  }

  const row = db
    .prepare(
      `SELECT a.id, a.worker_id, a.location_id, a.contract_id, w.contract_id as worker_contract_id,
              a.attendance_date, a.status, a.working_hours, a.overtime_hours, a.punch_reference, a.remarks, a.approval_status, a.is_approved
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       WHERE a.id = ?`
    )
    .get(id) as
    | {
        id: number;
        worker_id: number;
        location_id: number;
        contract_id: number | null;
        worker_contract_id: number | null;
        attendance_date: string;
        status: string;
        working_hours: number;
        overtime_hours: number;
        punch_reference: string;
        remarks: string;
        approval_status: string;
        is_approved: number;
      }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Attendance record not found' });
    return;
  }
  if (!canAccessContract(req.user!, row.contract_id ?? row.worker_contract_id)) {
    res.status(403).json({ error: 'Not authorized to correct attendance for this Work Order' });
    return;
  }
  if (row.approval_status === 'Approved' && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Approved attendance is locked and can only be corrected by Admin.' });
    return;
  }

  // When a Manager corrects a Rejected or Submitted record, move it back to Draft so it can be cleanly resubmitted
  const nextApprovalStatus =
    req.user!.role === 'admin' && row.approval_status === 'Approved' ? 'Approved' : 'Draft';
  const nextIsApproved = nextApprovalStatus === 'Approved' ? 1 : 0;

  db.transaction(() => {
    db.prepare(
      `UPDATE attendance
       SET status = ?, working_hours = ?, overtime_hours = ?, punch_reference = ?, remarks = ?,
           approval_status = ?, is_approved = ?,
           rejected_by = CASE WHEN ? = 'Draft' THEN NULL ELSE rejected_by END,
           rejected_at = CASE WHEN ? = 'Draft' THEN NULL ELSE rejected_at END,
           rejection_reason = CASE WHEN ? = 'Draft' THEN '' ELSE rejection_reason END,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      String(status),
      working_hours !== undefined ? Math.max(0, Math.min(24, Number(working_hours) || 0)) : row.working_hours,
      overtime_hours !== undefined ? Math.max(0, Math.min(16, Number(overtime_hours) || 0)) : row.overtime_hours,
      punch_reference !== undefined ? String(punch_reference).trim() : row.punch_reference || '',
      remarks !== undefined ? String(remarks).trim() : row.remarks,
      nextApprovalStatus,
      nextIsApproved,
      nextApprovalStatus,
      nextApprovalStatus,
      nextApprovalStatus,
      req.user!.id,
      id
    );

    db.prepare(
      `INSERT INTO attendance_audit (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      row.worker_id,
      row.attendance_date,
      `${row.status} (${row.approval_status})`,
      `${String(status)} (${nextApprovalStatus})`,
      cleanReason,
      req.user!.id,
      req.user!.full_name
    );
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'ATTENDANCE_CORRECTED',
    'Attendance',
    id,
    `Corrected attendance #${id} (${row.attendance_date}) from ${row.status} to ${status}: ${cleanReason}`
  );
  res.json({ ok: true, approval_status: nextApprovalStatus });
});

// Submit monthly site/work-order attendance for Admin approval (Manager or Admin)
operationsRouter.post('/attendance/submit', requireAuth, requireRole('admin', 'manager'), requirePermission('attendance_manage'), (req: AuthedRequest, res) => {
  const { location_id, contract_id = null, month } = req.body ?? {};
  const conId = contract_id ? Number(contract_id) : null;
  const locId = (conId ? resolveContractLocationId(conId) : null) || Number(location_id);
  const cleanMonth = String(month || '').trim();

  if (!locId || !/^\d{4}-\d{2}$/.test(cleanMonth)) {
    res.status(400).json({ error: 'Work Order/location and valid month (YYYY-MM) are required to submit attendance.' });
    return;
  }
  if (req.user!.role !== 'admin') {
    if (conId && !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Not authorized to submit attendance for this Work Order.' });
      return;
    }
    if (getUserWorkOrderIds(req.user!.id).length === 0) {
      res.status(403).json({ error: 'No Work Orders assigned to your account.' });
      return;
    }
  }

  const filterParams: unknown[] = [locId, cleanMonth];
  let conClause = '';
  if (conId) {
    conClause = ' AND COALESCE(a.contract_id, w.contract_id) = ?';
    filterParams.push(conId);
  }
  const woScopeClause = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', filterParams);

  const targetRows = db
    .prepare(
      `SELECT a.id, a.worker_id, a.attendance_date, a.status, a.approval_status
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScopeClause} AND a.approval_status IN ('Draft', 'Rejected')`
    )
    .all(...filterParams) as Array<{
    id: number;
    worker_id: number;
    attendance_date: string;
    status: string;
    approval_status: string;
  }>;

  if (targetRows.length === 0) {
    const existingCounts = db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted,
                SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScopeClause}`
      )
      .get(...filterParams) as { total: number; submitted: number; approved: number };

    if (existingCounts.total === 0) {
      res.status(400).json({ error: `No attendance records found for ${cleanMonth} at this site. Mark daily attendance first.` });
      return;
    }
    if (existingCounts.submitted > 0) {
      res.status(400).json({ error: `Attendance for ${cleanMonth} is already Submitted and awaiting Admin approval.` });
      return;
    }
    res.status(400).json({ error: `Attendance for ${cleanMonth} is already Approved by Admin.` });
    return;
  }

  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const updateStmt = db.prepare(
    `UPDATE attendance
     SET approval_status = 'Submitted', is_approved = 0,
         submitted_by = ?, submitted_at = ?,
         rejected_by = NULL, rejected_at = NULL, rejection_reason = '',
         updated_by = ?, updated_at = ?
     WHERE id = ?`
  );
  const auditStmt = db.prepare(
    `INSERT INTO attendance_audit (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  db.transaction(() => {
    for (const r of targetRows) {
      updateStmt.run(req.user!.id, nowIso, req.user!.id, nowIso, r.id);
      auditStmt.run(
        r.id,
        r.worker_id,
        r.attendance_date,
        `${r.status} (${r.approval_status})`,
        `${r.status} (Submitted)`,
        r.approval_status === 'Rejected'
          ? `Resubmitted corrected attendance for ${cleanMonth} Admin approval`
          : `Submitted attendance for ${cleanMonth} Admin approval`,
        req.user!.id,
        req.user!.full_name
      );
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'ATTENDANCE_SUBMITTED',
    'Attendance',
    `${locId}:${cleanMonth}`,
    `Submitted ${targetRows.length} attendance record(s) for ${cleanMonth} approval`
  );

  res.json({
    ok: true,
    submittedCount: targetRows.length,
    month: cleanMonth,
    location_id: locId,
    contract_id: conId,
  });
});

// List site + work-order + month attendance batches for Attendance Approval dashboard
operationsRouter.get('/attendance/approvals', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const month = typeof req.query.month === 'string' ? req.query.month.trim() : '';

  const params: unknown[] = [];
  let where = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', params);

  if (locationId) {
    where += ' AND a.location_id = ?';
    params.push(locationId);
  }
  if (contractId) {
    where += ' AND a.contract_id = ?';
    params.push(contractId);
  }
  if (/^\d{4}-\d{2}$/.test(month)) {
    where += ' AND substr(a.attendance_date, 1, 7) = ?';
    params.push(month);
  }

  const rawBatches = db
    .prepare(
      `SELECT a.location_id,
              l.name as location_name,
              a.contract_id,
              COALESCE(c.work_order_number, a.work_order_number, 'General Site (No WO)') as work_order_number,
              COALESCE(c.client_name, '') as client_name,
              substr(a.attendance_date, 1, 7) as month,
              COUNT(a.id) as total_entries,
              COUNT(DISTINCT a.worker_id) as worker_count,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as total_worked_days,
              SUM(COALESCE(a.overtime_hours, 0)) as total_overtime_hours,
              SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as earned_wages,
              MAX(a.submitted_at) as submitted_at,
              MAX(a.approved_at) as approved_at,
              MAX(a.rejected_at) as rejected_at,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason,
              MAX(us.full_name) as submitted_by_name,
              MAX(ua.full_name) as approved_by_name,
              MAX(ur.full_name) as rejected_by_name
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       LEFT JOIN users us ON us.id = a.submitted_by
       LEFT JOIN users ua ON ua.id = a.approved_by
       LEFT JOIN users ur ON ur.id = a.rejected_by
       WHERE ${where}
       GROUP BY a.location_id, COALESCE(a.contract_id, 0), substr(a.attendance_date, 1, 7)
       ORDER BY month DESC,
                CASE
                  WHEN SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) > 0 THEN 0
                  WHEN SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) > 0 THEN 1
                  WHEN SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) > 0 THEN 2
                  ELSE 3
                END ASC,
                l.name ASC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const payrollLockStmt = db.prepare(
    `SELECT COUNT(*) as c FROM payroll_runs
     WHERE location_id = ? AND payroll_month = ? AND status IN ('Approved', 'Paid')
       AND (contract_id IS NULL OR COALESCE(contract_id, 0) = COALESCE(?, 0))`
  );

  const allBatches = rawBatches.map((b) => {
    const batchStatus = deriveBatchApprovalStatus({
      total: Number(b.total_entries || 0),
      draft: Number(b.draft_count || 0),
      submitted: Number(b.submitted_count || 0),
      approved: Number(b.approved_count || 0),
      rejected: Number(b.rejected_count || 0),
    });
    const locId = Number(b.location_id);
    const conId = b.contract_id ? Number(b.contract_id) : null;
    const lockRow = payrollLockStmt.get(locId, String(b.month), conId) as { c: number };
    return {
      ...b,
      submitted_count: Number(b.submitted_count || 0),
      batch_key: `${locId}-${conId ?? 0}-${String(b.month)}`,
      total_worked_days: Math.round(Number(b.total_worked_days || 0) * 100) / 100,
      total_overtime_hours: Math.round(Number(b.total_overtime_hours || 0) * 100) / 100,
      earned_wages: Math.round(Number(b.earned_wages || 0) * 100) / 100,
      batch_status: batchStatus,
      has_locked_payroll: (lockRow?.c || 0) > 0,
    };
  });

  const counts = {
    pending_batches: allBatches.filter((b) => b.batch_status === 'Submitted').length,
    draft_batches: allBatches.filter((b) => b.batch_status === 'Draft').length,
    approved_batches: allBatches.filter((b) => b.batch_status === 'Approved').length,
    rejected_batches: allBatches.filter((b) => b.batch_status === 'Rejected').length,
    total_batches: allBatches.length,
  };

  let filtered = allBatches;
  if (statusFilter === 'pending' || statusFilter === 'Submitted') {
    filtered = allBatches.filter((b) => b.batch_status === 'Submitted' || Number(b.submitted_count) > 0);
  } else if (['Draft', 'Approved', 'Rejected'].includes(statusFilter)) {
    filtered = allBatches.filter((b) => b.batch_status === statusFilter);
  }

  res.json({ batches: filtered, counts });
});

// Detailed worker & daily attendance breakdown for a batch before Admin approves/rejects
operationsRouter.get('/attendance/approvals/details', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const locId = Number(req.query.location_id);
  const month = typeof req.query.month === 'string' ? req.query.month.trim() : '';
  const hasContractParam = req.query.contract_id !== undefined;
  const conId = req.query.contract_id && Number(req.query.contract_id) > 0 ? Number(req.query.contract_id) : null;

  if (!locId || !/^\d{4}-\d{2}$/.test(month)) {
    res.status(400).json({ error: 'Valid location_id and month (YYYY-MM) are required.' });
    return;
  }
  if (req.user!.role !== 'admin') {
    if (conId && !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Access denied for this Work Order.' });
      return;
    }
    if (getUserWorkOrderIds(req.user!.id).length === 0) {
      res.status(403).json({ error: 'No Work Orders assigned to your account.' });
      return;
    }
  }

  const params: unknown[] = [locId, month];
  let conClause = '';
  if (hasContractParam) {
    if (conId) {
      conClause = ' AND COALESCE(a.contract_id, w.contract_id) = ?';
      params.push(conId);
    } else if (req.user!.role === 'admin') {
      conClause = ' AND a.contract_id IS NULL';
    }
  }
  const woScopeClause = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', params);

  const workersRaw = db
    .prepare(
      `SELECT a.worker_id, w.staff_code, w.name as worker_name, w.work_type, w.daily_wage,
              l.name as location_name,
              COALESCE(c.work_order_number, a.work_order_number, 'General Site') as work_order_number,
              COUNT(a.id) as total_entries,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              SUM(CASE WHEN a.status IN ('Weekly Off', 'Holiday') THEN 1 ELSE 0 END) as off_holiday_days,
              SUM(COALESCE(a.overtime_hours, 0)) as overtime_hours,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as worked_days,
              SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as earned_wages,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScopeClause}
       GROUP BY a.worker_id
       ORDER BY w.name ASC`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const workers = workersRaw.map((w) => ({
    ...w,
    worked_days: Math.round(Number(w.worked_days || 0) * 100) / 100,
    overtime_hours: Math.round(Number(w.overtime_hours || 0) * 100) / 100,
    earned_wages: Math.round(Number(w.earned_wages || 0) * 100) / 100,
    approval_status: deriveBatchApprovalStatus({
      total: Number(w.total_entries || 0),
      draft: Number(w.draft_count || 0),
      submitted: Number(w.submitted_count || 0),
      approved: Number(w.approved_count || 0),
      rejected: Number(w.rejected_count || 0),
    }),
  }));

  const records = db
    .prepare(
      `SELECT a.id, a.worker_id, w.name as worker_name, w.staff_code, a.attendance_date, a.status,
              a.working_hours, a.overtime_hours, a.punch_reference, a.wage_snapshot, a.remarks,
              a.approval_status, a.is_approved, a.submitted_at, a.approved_at, a.rejected_at, a.rejection_reason,
              us.full_name as submitted_by_name, ua.full_name as approved_by_name, ur.full_name as rejected_by_name
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       LEFT JOIN users us ON us.id = a.submitted_by
       LEFT JOIN users ua ON ua.id = a.approved_by
       LEFT JOIN users ur ON ur.id = a.rejected_by
       WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScopeClause}
       ORDER BY a.attendance_date DESC, w.name ASC`
    )
    .all(...params);

  res.json({ workers, records });
});

// Admin approves submitted (or draft) attendance batch — unlocks records for Monthly Payroll
operationsRouter.post('/attendance/approve', requireAuth, requireRole('admin', 'manager'), requirePermission('attendance_approve'), (req: AuthedRequest, res) => {
  const { location_id, contract_id, exact_contract = false, month, attendance_ids } = req.body ?? {};
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

  let targetRows: Array<{
    id: number;
    worker_id: number;
    location_id: number;
    contract_id: number | null;
    worker_contract_id: number | null;
    attendance_date: string;
    status: string;
    approval_status: string;
    overtime_hours: number;
  }> = [];

  if (Array.isArray(attendance_ids) && attendance_ids.length > 0) {
    const cleanIds = attendance_ids.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0);
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'No valid attendance record IDs provided.' });
      return;
    }
    targetRows = db
      .prepare(
        `SELECT a.id, a.worker_id, a.location_id, a.contract_id, w.contract_id as worker_contract_id, a.attendance_date, a.status, a.approval_status, a.overtime_hours
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.id IN (${cleanIds.map(() => '?').join(',')}) AND a.approval_status IN ('Submitted', 'Draft')`
      )
      .all(...cleanIds) as typeof targetRows;
  } else {
    const locId = Number(location_id);
    const cleanMonth = String(month || '').trim();
    if (!locId || !/^\d{4}-\d{2}$/.test(cleanMonth)) {
      res.status(400).json({ error: 'Valid location_id and month (YYYY-MM) are required.' });
      return;
    }
    const params: unknown[] = [locId, cleanMonth];
    let conClause = '';
    if (contract_id !== undefined && contract_id !== '' && Number(contract_id) > 0) {
      conClause = ' AND a.contract_id = ?';
      params.push(Number(contract_id));
    } else if (exact_contract) {
      conClause = ' AND a.contract_id IS NULL';
    }
    const woScope = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', params);
    targetRows = db
      .prepare(
        `SELECT a.id, a.worker_id, a.location_id, a.contract_id, w.contract_id as worker_contract_id, a.attendance_date, a.status, a.approval_status, a.overtime_hours
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScope} AND a.approval_status IN ('Submitted', 'Draft')`
      )
      .all(...params) as typeof targetRows;
  }

  if (req.user!.role !== 'admin' && targetRows.some((r) => !canAccessContract(req.user!, r.contract_id ?? r.worker_contract_id))) {
    res.status(403).json({ error: 'Access denied: cannot approve attendance outside your assigned Work Orders.' });
    return;
  }

  if (targetRows.length === 0) {
    res.status(400).json({
      error: 'No submitted or draft attendance records pending approval were found for this selection.',
    });
    return;
  }

  const updateStmt = db.prepare(
    `UPDATE attendance
     SET approval_status = 'Approved', is_approved = 1,
         approved_by = ?, approved_at = ?,
         rejected_by = NULL, rejected_at = NULL, rejection_reason = '',
         updated_by = ?, updated_at = ?
     WHERE id = ?`
  );
  const auditStmt = db.prepare(
    `INSERT INTO attendance_audit (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let workedDays = 0;
  const workerSet = new Set<number>();

  db.transaction(() => {
    for (const r of targetRows) {
      updateStmt.run(req.user!.id, nowIso, req.user!.id, nowIso, r.id);
      auditStmt.run(
        r.id,
        r.worker_id,
        r.attendance_date,
        `${r.status} (${r.approval_status})`,
        `${r.status} (Approved)`,
        'Approved by Admin for Monthly Payroll',
        req.user!.id,
        req.user!.full_name
      );
      workerSet.add(r.worker_id);
      if (r.status === 'Present') workedDays += 1;
      else if (r.status === 'Half-Day') workedDays += 0.5;
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'ATTENDANCE_APPROVED',
    'Attendance',
    `${location_id || 'batch'}:${month || ''}`,
    `Approved ${targetRows.length} attendance record(s) across ${workerSet.size} worker(s) (${workedDays} worked days)`
  );

  res.json({
    ok: true,
    approvedCount: targetRows.length,
    workerCount: workerSet.size,
    workedDays: Math.round(workedDays * 100) / 100,
    approved_by: req.user!.full_name,
    approved_at: nowIso,
  });
});

// Admin rejects attendance batch with mandatory reason — returns records to Manager for correction & resubmission
operationsRouter.post('/attendance/reject', requireAuth, requireRole('admin', 'manager'), requirePermission('attendance_approve'), (req: AuthedRequest, res) => {
  const { location_id, contract_id, exact_contract = false, month, reason, attendance_ids } = req.body ?? {};
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    res.status(400).json({ error: 'A rejection reason (at least 5 characters) is required so the Manager can correct and resubmit.' });
    return;
  }

  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  let targetRows: Array<{
    id: number;
    worker_id: number;
    location_id: number;
    contract_id: number | null;
    worker_contract_id: number | null;
    attendance_date: string;
    status: string;
    approval_status: string;
  }> = [];

  if (Array.isArray(attendance_ids) && attendance_ids.length > 0) {
    const cleanIds = attendance_ids.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0);
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'No valid attendance record IDs provided.' });
      return;
    }
    targetRows = db
      .prepare(
        `SELECT a.id, a.worker_id, a.location_id, a.contract_id, w.contract_id as worker_contract_id, a.attendance_date, a.status, a.approval_status
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.id IN (${cleanIds.map(() => '?').join(',')})`
      )
      .all(...cleanIds) as typeof targetRows;
  } else {
    const locId = Number(location_id);
    const cleanMonth = String(month || '').trim();
    if (!locId || !/^\d{4}-\d{2}$/.test(cleanMonth)) {
      res.status(400).json({ error: 'Valid location_id and month (YYYY-MM) are required.' });
      return;
    }
    const params: unknown[] = [locId, cleanMonth];
    let conClause = '';
    if (contract_id !== undefined && contract_id !== '' && Number(contract_id) > 0) {
      conClause = ' AND a.contract_id = ?';
      params.push(Number(contract_id));
    } else if (exact_contract) {
      conClause = ' AND a.contract_id IS NULL';
    }
    const woScope = buildWorkOrderScopeSql(req.user!, 'COALESCE(a.contract_id, w.contract_id)', params);
    targetRows = db
      .prepare(
        `SELECT a.id, a.worker_id, a.location_id, a.contract_id, w.contract_id as worker_contract_id, a.attendance_date, a.status, a.approval_status
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conClause} AND ${woScope}`
      )
      .all(...params) as typeof targetRows;
  }

  if (req.user!.role !== 'admin' && targetRows.some((r) => !canAccessContract(req.user!, r.contract_id ?? r.worker_contract_id))) {
    res.status(403).json({ error: 'Access denied: cannot reject attendance outside your assigned Work Orders.' });
    return;
  }

  if (targetRows.length === 0) {
    res.status(400).json({ error: 'No attendance records found for this selection.' });
    return;
  }

  // Prevent rejecting attendance already locked in an Approved or Paid payroll run
  const checkedKeys = new Set<string>();
  const lockStmt = db.prepare(
    `SELECT id, status FROM payroll_runs
     WHERE location_id = ? AND payroll_month = ? AND status IN ('Approved', 'Paid')
       AND (contract_id IS NULL OR COALESCE(contract_id, 0) = COALESCE(?, 0))
     LIMIT 1`
  );
  for (const r of targetRows) {
    const rowMonth = r.attendance_date.slice(0, 7);
    const key = `${r.location_id}-${r.contract_id ?? 0}-${rowMonth}`;
    if (!checkedKeys.has(key)) {
      checkedKeys.add(key);
      const locked = lockStmt.get(r.location_id, rowMonth, r.contract_id) as { id: number; status: string } | undefined;
      if (locked) {
        res.status(409).json({
          error: `Cannot reject attendance for ${rowMonth} because Payroll Run #${locked.id} is already ${locked.status}. Reverse that payroll run first.`,
        });
        return;
      }
    }
  }

  const updateStmt = db.prepare(
    `UPDATE attendance
     SET approval_status = 'Rejected', is_approved = 0,
         approved_by = NULL, approved_at = NULL,
         rejected_by = ?, rejected_at = ?, rejection_reason = ?,
         updated_by = ?, updated_at = ?
     WHERE id = ?`
  );
  const auditStmt = db.prepare(
    `INSERT INTO attendance_audit (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  db.transaction(() => {
    for (const r of targetRows) {
      updateStmt.run(req.user!.id, nowIso, cleanReason, req.user!.id, nowIso, r.id);
      auditStmt.run(
        r.id,
        r.worker_id,
        r.attendance_date,
        `${r.status} (${r.approval_status})`,
        `${r.status} (Rejected)`,
        `Rejected by Admin: ${cleanReason}`,
        req.user!.id,
        req.user!.full_name
      );
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'ATTENDANCE_REJECTED',
    'Attendance',
    `${location_id || 'batch'}:${month || ''}`,
    `Rejected ${targetRows.length} attendance record(s): ${cleanReason}`
  );

  res.json({
    ok: true,
    rejectedCount: targetRows.length,
    rejected_by: req.user!.full_name,
    rejected_at: nowIso,
    reason: cleanReason,
  });
});

// ================= DAILY LABOUR PAYMENTS =================

operationsRouter.get('/labour-payments', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const params: unknown[] = [];
  const scopeClause = buildWorkOrderScopeSql(req.user!, 'w.contract_id', params);
  let extra = '';
  if (req.query.location_id) {
    extra += ' AND w.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    extra += ' AND w.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const allowFullBank = canViewFullBankDetails(req.user!);

  // Note: Ration & Room Rent are NEVER deducted from worker salaries (enforced here and in DB schema)
  const workerBalances = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, w.mobile, w.daily_wage, w.work_type,
              l.id as location_id, l.name as location_name,
              wba.id as bank_account_id,
              wba.account_holder_name as bank_account_holder_name,
              wba.bank_name as bank_name,
              wba.branch_name as bank_branch_name,
              wba.ifsc_code as bank_ifsc_code,
              wba.account_number_enc as bank_account_number_enc,
              wba.account_number_masked as bank_account_number_masked,
              wba.account_last4 as bank_account_last4,
              wba.verification_status as bank_verification_status,
              COALESCE((SELECT SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END)
                        FROM attendance a WHERE a.worker_id = w.id), 0) as total_days_worked,
              COALESCE((SELECT SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END)
                        FROM attendance a WHERE a.worker_id = w.id), 0) as total_earned,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Wage'), 0) as total_wage_paid,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Advance'), 0) as total_advance_given,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Recovery'), 0) as total_advance_recovered,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.deduction_type = 'Advance Recovery' AND d.status = 'Approved'), 0) as payroll_advance_recovered,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Loan'), 0) as total_loan_given,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Loan Recovery'), 0) as total_loan_recovered,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.deduction_type = 'Loan Recovery' AND d.status = 'Approved'), 0) as payroll_loan_recovered
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id AND COALESCE(wba.is_deleted, 0) = 0
       WHERE COALESCE(w.is_deleted, 0) = 0 AND ${scopeClause}${extra}
       ORDER BY w.name ASC`
    )
    .all(...params) as Array<{
    worker_id: number;
    staff_code: string;
    worker_name: string;
    mobile: string;
    daily_wage: number;
    work_type: string;
    location_id: number;
    location_name: string;
    bank_account_id: number | null;
    bank_account_holder_name: string | null;
    bank_name: string | null;
    bank_branch_name: string | null;
    bank_ifsc_code: string | null;
    bank_account_number_enc: string | null;
    bank_account_number_masked: string | null;
    bank_account_last4: string | null;
    bank_verification_status: string | null;
    total_days_worked: number;
    total_earned: number;
    total_wage_paid: number;
    total_advance_given: number;
    total_advance_recovered: number;
    payroll_advance_recovered: number;
    total_loan_given: number;
    total_loan_recovered: number;
    payroll_loan_recovered: number;
  }>;

  const balancesWithPending = workerBalances.map((b) => {
    const { bank_account_number_enc, ...safeBalance } = b;
    const decryptedFull =
      allowFullBank && bank_account_number_enc ? decryptBankSecret(bank_account_number_enc) : '';
    const advRecovered = b.total_advance_recovered + b.payroll_advance_recovered;
    const loanRecovered = b.total_loan_recovered + b.payroll_loan_recovered;
    const outstanding_advance = Math.max(0, b.total_advance_given - advRecovered);
    const outstanding_loan = Math.max(0, b.total_loan_given - loanRecovered);
    const total_paid_out = b.total_wage_paid + b.total_advance_given + b.total_loan_given;
    const pending_payment = Math.round((b.total_earned - b.total_wage_paid - b.total_advance_recovered - b.total_loan_recovered) * 100) / 100;
    return {
      ...safeBalance,
      ...(allowFullBank && decryptedFull ? { account_number_full: decryptedFull } : {}),
      total_advance_recovered: Math.round(advRecovered * 100) / 100,
      total_loan_recovered: Math.round(loanRecovered * 100) / 100,
      outstanding_advance: Math.round(outstanding_advance * 100) / 100,
      outstanding_loan: Math.round(outstanding_loan * 100) / 100,
      total_paid_out: Math.round(total_paid_out * 100) / 100,
      pending_payment,
    };
  });

  const payParams: unknown[] = [];
  const payScopeClause = buildWorkOrderScopeSql(req.user!, 'COALESCE(lp.contract_id, w.contract_id)', payParams);
  let payExtra = '';
  if (req.query.worker_id) {
    payExtra += ' AND lp.worker_id = ?';
    payParams.push(Number(req.query.worker_id));
  }
  if (req.query.location_id) {
    payExtra += ' AND lp.location_id = ?';
    payParams.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    payExtra += ' AND COALESCE(lp.contract_id, w.contract_id) = ?';
    payParams.push(Number(req.query.contract_id));
  }

  const rawPayments = db
    .prepare(
      `SELECT lp.*, w.name as worker_name, w.staff_code, l.name as location_name, c.work_order_number, u.full_name as recorded_by_name,
              COALESCE(lp.bank_account_id, wba.id) as resolved_bank_account_id,
              wba.account_holder_name as bank_account_holder_name,
              COALESCE(NULLIF(wba.bank_name, ''), NULLIF(lp.bank_name_snapshot, '')) as bank_name,
              wba.branch_name as bank_branch_name,
              COALESCE(NULLIF(wba.ifsc_code, ''), NULLIF(lp.ifsc_snapshot, '')) as bank_ifsc_code,
              wba.account_number_enc as bank_account_number_enc,
              COALESCE(NULLIF(wba.account_number_masked, ''), CASE WHEN NULLIF(lp.account_last4_snapshot, '') IS NOT NULL THEN 'XXXX' || lp.account_last4_snapshot ELSE '' END) as account_number_masked,
              COALESCE(NULLIF(wba.account_last4, ''), NULLIF(lp.account_last4_snapshot, '')) as account_last4,
              wba.verification_status as bank_verification_status
       FROM labour_payments lp
       JOIN workers w ON w.id = lp.worker_id
       JOIN locations l ON l.id = lp.location_id
       LEFT JOIN contracts c ON c.id = lp.contract_id
       LEFT JOIN users u ON u.id = lp.created_by
       LEFT JOIN worker_bank_accounts wba ON wba.id = COALESCE(
         lp.bank_account_id,
         (SELECT id FROM worker_bank_accounts WHERE worker_id = lp.worker_id AND COALESCE(is_deleted, 0) = 0 LIMIT 1)
       )
       WHERE COALESCE(lp.is_deleted, 0) = 0 AND ${payScopeClause}${payExtra}
       ORDER BY lp.payment_date DESC, lp.id DESC`
    )
    .all(...payParams) as Array<Record<string, unknown>>;

  const payments = rawPayments.map((p) => {
    const { bank_account_number_enc, ...safe } = p;
    const decryptedFull =
      allowFullBank && typeof bank_account_number_enc === 'string' && bank_account_number_enc.trim()
        ? decryptBankSecret(bank_account_number_enc)
        : '';
    return {
      ...safe,
      ...(allowFullBank && decryptedFull ? { account_number_full: decryptedFull } : {}),
    };
  });

  res.json({
    workerBalances: balancesWithPending,
    payments,
    permissions: {
      can_view_full_bank_details: allowFullBank,
    },
  });
});

operationsRouter.post(
  '/labour-payments',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('payroll_manage'),
  (req: AuthedRequest, res) => {
    const {
      worker_id,
      payment_date,
      amount,
      payment_mode = 'Cash',
      payment_type = 'Wage',
      reference_no = '',
      remarks = '',
      allow_duplicate = false,
    } = req.body ?? {};

    const numAmount = Math.round(Number(amount) * 100) / 100;
    const cleanDate = String(payment_date || '').trim();
    const cleanMode = String(payment_mode || 'Cash').trim() || 'Cash';
    const cleanRef = String(reference_no || '').trim().slice(0, 100);
    const cleanRemarks = String(remarks || '').trim().slice(0, 400);

    if (
      !worker_id ||
      !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) ||
      !Number.isFinite(numAmount) ||
      numAmount <= 0 ||
      numAmount > 50_000_000 ||
      !['Wage', 'Advance', 'Recovery', 'Loan', 'Loan Recovery'].includes(payment_type)
    ) {
      res.status(400).json({
        error:
          'Worker, valid YYYY-MM-DD date, positive amount, and valid payment type (Wage, Advance, Recovery, Loan, Loan Recovery) are required',
      });
      return;
    }

    const worker = db
      .prepare(`SELECT id, name, location_id, contract_id FROM workers WHERE id = ? AND is_deleted = 0`)
      .get(Number(worker_id)) as { id: number; name: string; location_id: number; contract_id: number | null } | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker not found' });
      return;
    }
    if (!canAccessWorkerRow(req.user!, worker)) {
      res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Order' });
      return;
    }

    // Link payment record to the worker's active saved bank account (with non-sensitive snapshots for auditability)
    const activeBank = db
      .prepare(
        `SELECT id, bank_name, ifsc_code, account_last4
         FROM worker_bank_accounts
         WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0
         ORDER BY id DESC LIMIT 1`
      )
      .get(worker.id) as { id: number; bank_name: string; ifsc_code: string; account_last4: string } | undefined;

    const adminAllowedDupPayment = isAdminDuplicateOverrideAuthorized(req, allow_duplicate);

    const result = db.transaction(() => {
      if (!adminAllowedDupPayment) {
        if (cleanRef) {
          const dupRef = db
            .prepare(
              `SELECT id, payment_date, amount, payment_type FROM labour_payments
               WHERE worker_id = ? AND reference_no = ? AND ABS(amount - ?) < 0.01 AND is_deleted = 0
               LIMIT 1`
            )
            .get(worker.id, cleanRef, numAmount) as { id: number; payment_date: string; amount: number; payment_type: string } | undefined;
          if (dupRef) {
            return { duplicate: true as const, existingId: dupRef.id, existingRow: dupRef };
          }
        }
        const recentDup = db
          .prepare(
            `SELECT id, payment_date, amount, payment_type FROM labour_payments
             WHERE worker_id = ? AND payment_date = ? AND ABS(amount - ?) < 0.01
               AND payment_type = ? AND payment_mode = ? AND reference_no = ?
               AND is_deleted = 0
               AND created_at >= datetime('now', '-2 minutes')
             LIMIT 1`
          )
          .get(worker.id, cleanDate, numAmount, payment_type, cleanMode, cleanRef) as { id: number; payment_date: string; amount: number; payment_type: string } | undefined;
        if (recentDup) {
          return { duplicate: true as const, existingId: recentDup.id, existingRow: recentDup };
        }
      }

      const info = db
        .prepare(
          `INSERT INTO labour_payments (
             worker_id, location_id, contract_id, payment_date, amount, payment_mode, payment_type,
             reference_no, remarks, bank_account_id, bank_name_snapshot, ifsc_snapshot, account_last4_snapshot, created_by
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          worker.id,
          worker.location_id,
          worker.contract_id,
          cleanDate,
          numAmount,
          cleanMode,
          payment_type,
          cleanRef,
          cleanRemarks,
          activeBank?.id ?? null,
          activeBank?.bank_name ?? '',
          activeBank?.ifsc_code ?? '',
          activeBank?.account_last4 ?? '',
          req.user!.id
        );
      return { duplicate: false as const, insertedId: info.lastInsertRowid };
    })();

    if (result.duplicate) {
      enforceNoDuplicateEntity(req, res, {
        entityType: 'Labour Payments',
        entityLabel: 'Labour Payment',
        fieldLabel: 'Payment Entry',
        attemptedValue: `${worker.name} — INR ${numAmount} (${cleanDate})`,
        matches: [
          {
            id: result.existingId,
            label: `${worker.name} · INR ${result.existingRow?.amount ?? numAmount}`,
            details: `${result.existingRow?.payment_type || payment_type} on ${result.existingRow?.payment_date || cleanDate}`,
          },
        ],
        extraResponseFields: { existing_id: result.existingId },
      });
      return;
    }
    if (adminAllowedDupPayment && normalizeEntityName(worker.name)) {
      logActivity(
        req.user,
        'ADMIN_DUPLICATE_OVERRIDE',
        'Labour Payments',
        result.insertedId,
        `Admin explicitly approved duplicate labour payment INR ${numAmount} for ${worker.name} (${cleanDate})`
      );
    }

    const bankLogNote = activeBank?.account_last4
      ? ` (linked bank: ${activeBank.bank_name || 'Bank'} ${maskAccountNumber(activeBank.account_last4)})`
      : '';
    logActivity(
      req.user,
      'LABOUR_PAYMENT',
      'Labour Payments',
      result.insertedId,
      `${payment_type} INR ${numAmount} recorded for ${worker.name} (${cleanMode})${bankLogNote}`
    );
    res.status(201).json({ id: result.insertedId, bank_account_id: activeBank?.id ?? null });
  }
);

// ================= MATERIAL MANAGEMENT =================

operationsRouter.get('/materials', requireAuth, requireRole('admin', 'manager'), requirePermission('materials_view', 'materials_manage'), (req: AuthedRequest, res) => {
  const params: unknown[] = [];
  const scopeClause = buildWorkOrderScopeSql(req.user!, 'm.contract_id', params);
  let extra = '';
  if (req.query.location_id) {
    extra += ' AND m.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    extra += ' AND m.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const records = db
    .prepare(
      `SELECT m.*, l.name as location_name, c.work_order_number, cl.name as counterpart_location_name
       FROM materials m
       JOIN locations l ON l.id = m.location_id
       LEFT JOIN contracts c ON c.id = m.contract_id
       LEFT JOIN locations cl ON cl.id = m.counterpart_location_id
       WHERE m.is_deleted = 0 AND ${scopeClause}${extra}
       ORDER BY m.entry_date DESC, m.id DESC`
    )
    .all(...params) as Array<{
    location_id: number;
    entry_type: string;
    description: string;
    quantity: number;
    unit: string;
    unit_rate: number;
    amount: number;
    payment_status: string;
  }>;

  const stockSummaryRaw = db
    .prepare(
      `SELECT m.location_id, l.name as location_name, m.description, m.unit,
              SUM(CASE WHEN m.entry_type = 'Inward' THEN m.quantity ELSE 0 END) as total_inward,
              SUM(CASE WHEN m.entry_type = 'Return' THEN m.quantity ELSE 0 END) as total_return,
              SUM(CASE WHEN m.entry_type = 'Transfer In' THEN m.quantity ELSE 0 END) as total_transfer_in,
              SUM(CASE WHEN m.entry_type = 'Outward' THEN m.quantity ELSE 0 END) as total_outward,
              SUM(CASE WHEN m.entry_type = 'Consumption' THEN m.quantity ELSE 0 END) as total_consumption,
              SUM(CASE WHEN m.entry_type = 'Transfer Out' THEN m.quantity ELSE 0 END) as total_transfer_out,
              SUM(CASE WHEN m.entry_type IN ('Inward', 'Return', 'Transfer In') THEN m.quantity ELSE -m.quantity END) as net_stock,
              SUM(CASE WHEN m.entry_type = 'Inward' THEN m.amount ELSE 0 END) as purchase_cost,
              SUM(CASE WHEN m.entry_type = 'Consumption' THEN m.amount ELSE 0 END) as consumption_value
       FROM materials m
       JOIN locations l ON l.id = m.location_id
       WHERE m.is_deleted = 0 AND ${scopeClause}${extra}
       GROUP BY m.location_id, m.description, m.unit
       ORDER BY l.name, m.description`
    )
    .all(...params) as Array<{
    location_id: number;
    location_name: string;
    description: string;
    unit: string;
    total_inward: number;
    total_return: number;
    total_transfer_in: number;
    total_outward: number;
    total_consumption: number;
    total_transfer_out: number;
    net_stock: number;
    purchase_cost: number;
    consumption_value: number;
  }>;

  const stockSummary = stockSummaryRaw.map((s) => ({
    ...s,
    total_receipts: Math.round((s.total_inward + s.total_return + s.total_transfer_in) * 100) / 100,
    total_issues: Math.round((s.total_outward + s.total_consumption + s.total_transfer_out) * 100) / 100,
    reconciliation_status:
      s.net_stock < -0.001 ? 'Negative Discrepancy' : s.net_stock === 0 ? 'Fully Consumed' : 'Balanced',
  }));

  // Distinct Material Purchase Cost vs Available Stock Value vs Consumption Value
  const purchaseCost = records
    .filter((m) => m.entry_type === 'Inward')
    .reduce((s, m) => s + (m.amount || m.quantity * m.unit_rate), 0);

  const consumptionCost = records
    .filter((m) => m.entry_type === 'Consumption')
    .reduce((s, m) => s + (m.amount || m.quantity * m.unit_rate), 0);

  const pendingSupplierPayments = records
    .filter((m) => m.entry_type === 'Inward' && m.payment_status === 'Pending')
    .reduce((s, m) => s + (m.amount || m.quantity * m.unit_rate), 0);

  const agg = new Map<string, { qty: number; rateSum: number; rateQty: number }>();
  for (const m of records) {
    const key = `${m.location_id}|${m.description.toLowerCase()}|${m.unit}`;
    const cur = agg.get(key) || { qty: 0, rateSum: 0, rateQty: 0 };
    if (m.entry_type === 'Inward' || m.entry_type === 'Return' || m.entry_type === 'Transfer In') {
      cur.qty += m.quantity;
      const effRate = m.unit_rate > 0 ? m.unit_rate : m.quantity > 0 ? m.amount / m.quantity : 0;
      if (effRate > 0) {
        cur.rateSum += effRate * m.quantity;
        cur.rateQty += m.quantity;
      }
    } else {
      cur.qty -= m.quantity;
    }
    agg.set(key, cur);
  }

  let availableStockValue = 0;
  for (const st of agg.values()) {
    if (st.qty > 0 && st.rateQty > 0) {
      availableStockValue += st.qty * (st.rateSum / st.rateQty);
    }
  }

  res.json({
    records,
    stockSummary,
    financials: {
      purchase_cost: Math.round(purchaseCost * 100) / 100,
      consumption_cost: Math.round(consumptionCost * 100) / 100,
      available_stock_value: Math.round(availableStockValue * 100) / 100,
      pending_supplier_payments: Math.round(pendingSupplierPayments * 100) / 100,
      discrepancy_count: stockSummary.filter((s) => s.reconciliation_status === 'Negative Discrepancy').length,
    },
  });
});

operationsRouter.post('/materials', requireAuth, requireRole('admin', 'manager'), requirePermission('materials_manage'), (req: AuthedRequest, res) => {
  const {
    location_id,
    destination_location_id = null,
    contract_id = null,
    entry_type,
    description,
    quantity,
    unit = 'Nos',
    unit_rate = 0,
    entry_date,
    supplier = '',
    challan_number = '',
    amount = 0,
    payment_status = 'Paid',
    remarks = '',
  } = req.body ?? {};

  const conId = contract_id ? Number(contract_id) : null;
  const srcLocId = (conId ? resolveContractLocationId(conId) : null) || Number(location_id);
  if (!srcLocId || !['Inward', 'Outward', 'Consumption', 'Return', 'Transfer'].includes(entry_type) || !description || !entry_date) {
    res.status(400).json({ error: 'Work order/location, entry type (Inward/Outward/Consumption/Return/Transfer), description, and date are required' });
    return;
  }
  if (req.user!.role !== 'admin') {
    if (!conId || !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Access denied: please select an assigned Work Order for material entries' });
      return;
    }
  }

  const numQty = Number(quantity) || 0;
  if (numQty <= 0) {
    res.status(400).json({ error: 'Quantity must be greater than zero' });
    return;
  }
  const numRate = Math.max(0, Number(unit_rate) || 0);
  const numAmount = Number(amount) > 0 ? Math.round(Number(amount) * 100) / 100 : Math.round(numQty * numRate * 100) / 100;
  const effRate = numRate > 0 ? numRate : numQty > 0 ? Math.round((numAmount / numQty) * 100) / 100 : 0;
  const validPayStatus = payment_status === 'Pending' ? 'Pending' : 'Paid';

  if (entry_type === 'Transfer') {
    const destConId = req.body?.destination_contract_id ? Number(req.body.destination_contract_id) : null;
    const destLocId = (destConId ? resolveContractLocationId(destConId) : null) || Number(destination_location_id);
    if (!destLocId || (destLocId === srcLocId && (!destConId || destConId === conId))) {
      res.status(400).json({ error: 'A different destination site/Work Order is required for transfers' });
      return;
    }
    const destExists = db.prepare(`SELECT id, name FROM locations WHERE id = ?`).get(destLocId) as
      | { id: number; name: string }
      | undefined;
    if (!destExists) {
      res.status(404).json({ error: 'Destination site not found' });
      return;
    }
    if (req.user!.role === 'manager') {
      if (!destConId || !canAccessContract(req.user!, destConId)) {
        res.status(403).json({ error: 'Managers can only transfer to an assigned destination Work Order; ask Admin for cross-site transfer' });
        return;
      }
    }

    const transferGroupId = `TRF-${Date.now()}`;
    const createdIds = db.transaction(() => {
      const outInfo = db
        .prepare(
          `INSERT INTO materials
           (location_id, contract_id, entry_type, description, quantity, unit, unit_rate, entry_date, supplier, challan_number, amount, payment_status, transfer_group_id, counterpart_location_id, remarks, created_by)
           VALUES (?, ?, 'Transfer Out', ?, ?, ?, ?, ?, ?, ?, ?, 'Paid', ?, ?, ?, ?)`
        )
        .run(
          srcLocId,
          conId,
          String(description).trim(),
          numQty,
          String(unit).trim() || 'Nos',
          effRate,
          String(entry_date),
          String(supplier).trim(),
          String(challan_number).trim(),
          numAmount,
          transferGroupId,
          destLocId,
          String(remarks).trim(),
          req.user!.id
        );

      const inInfo = db
        .prepare(
          `INSERT INTO materials
           (location_id, contract_id, entry_type, description, quantity, unit, unit_rate, entry_date, supplier, challan_number, amount, payment_status, transfer_group_id, counterpart_location_id, remarks, created_by)
           VALUES (?, ?, 'Transfer In', ?, ?, ?, ?, ?, ?, ?, ?, 'Paid', ?, ?, ?, ?)`
        )
        .run(
          destLocId,
          destConId,
          String(description).trim(),
          numQty,
          String(unit).trim() || 'Nos',
          effRate,
          String(entry_date),
          String(supplier).trim(),
          String(challan_number).trim(),
          numAmount,
          transferGroupId,
          srcLocId,
          String(remarks).trim(),
          req.user!.id
        );

      return { outId: Number(outInfo.lastInsertRowid), inId: Number(inInfo.lastInsertRowid) };
    })();

    logActivity(
      req.user,
      'MATERIAL_TRANSFERRED',
      'Materials',
      transferGroupId,
      `Transferred ${numQty} ${unit} of ${description} from site #${srcLocId} to ${destExists.name} (${transferGroupId})`
    );
    res.status(201).json({ id: createdIds.outId, counterpart_id: createdIds.inId, transfer_group_id: transferGroupId });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO materials
       (location_id, contract_id, entry_type, description, quantity, unit, unit_rate, entry_date, supplier, challan_number, amount, payment_status, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      srcLocId,
      contract_id ? Number(contract_id) : null,
      entry_type,
      String(description).trim(),
      numQty,
      String(unit).trim() || 'Nos',
      effRate,
      String(entry_date),
      String(supplier).trim(),
      String(challan_number).trim(),
      numAmount,
      validPayStatus,
      String(remarks).trim(),
      req.user!.id
    );

  logActivity(req.user, 'MATERIAL_LOGGED', 'Materials', info.lastInsertRowid, `${entry_type}: ${description} (${numQty} ${unit})`);
  res.status(201).json({ id: info.lastInsertRowid });
});

operationsRouter.put('/materials/:id', requireAuth, requireRole('admin', 'manager'), requirePermission('materials_manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM materials WHERE id = ? AND is_deleted = 0`).get(id) as
    | {
        id: number;
        location_id: number;
        contract_id: number | null;
        entry_type: string;
        description: string;
        quantity: number;
        unit: string;
        unit_rate: number;
        entry_date: string;
        supplier: string;
        challan_number: string;
        amount: number;
        payment_status: string;
        remarks: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Material record not found' });
    return;
  }
  if (req.user!.role !== 'admin' && !canAccessContract(req.user!, existing.contract_id)) {
    res.status(403).json({ error: 'Access denied: material entry does not belong to your assigned Work Order' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const nextContract = mergeNullableId(body.contract_id, existing.contract_id, 'contract_id', clearFields);
  if (req.user!.role !== 'admin' && !canAccessContract(req.user!, nextContract)) {
    res.status(403).json({ error: 'Access denied for target Work Order' });
    return;
  }
  const nextLoc =
    (nextContract ? resolveContractLocationId(nextContract) : null) ??
    mergeNullableId(body.location_id, existing.location_id, 'location_id', new Set()) ??
    existing.location_id;
  const nextType = mergeEnum(
    body.entry_type,
    existing.entry_type,
    ['Inward', 'Outward', 'Consumption', 'Return', 'Transfer Out', 'Transfer In'],
    existing.entry_type
  );
  const nextDesc = mergeText(body.description, existing.description, 'description', clearFields, { required: true });
  const nextQty = mergeNumber(body.quantity, existing.quantity, 'quantity', clearFields, { min: 0 });
  const nextUnit = mergeText(body.unit, existing.unit, 'unit', clearFields, { required: true }) || 'Nos';
  const nextRate = mergeNumber(body.unit_rate, existing.unit_rate, 'unit_rate', clearFields, { min: 0, round2: true });
  const nextDate = mergeText(body.entry_date, existing.entry_date, 'entry_date', clearFields, { required: true });
  const nextSupplier = mergeText(body.supplier, existing.supplier, 'supplier', clearFields);
  const nextChallan = mergeText(body.challan_number, existing.challan_number, 'challan_number', clearFields);
  const nextPayStatus = mergeEnum(body.payment_status, existing.payment_status, ['Paid', 'Pending'], existing.payment_status);
  const nextRemarks = mergeText(body.remarks, existing.remarks, 'remarks', clearFields);
  const nextAmount =
    body.amount !== undefined && body.amount !== '' && Number(body.amount) > 0
      ? Math.round(Number(body.amount) * 100) / 100
      : body.quantity !== undefined || body.unit_rate !== undefined
      ? Math.round(nextQty * nextRate * 100) / 100
      : existing.amount;

  db.transaction(() => {
    db.prepare(
      `UPDATE materials
       SET location_id = ?, contract_id = ?, entry_type = ?, description = ?, quantity = ?, unit = ?,
           unit_rate = ?, entry_date = ?, supplier = ?, challan_number = ?, amount = ?, payment_status = ?, remarks = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextLoc,
      nextContract,
      nextType,
      nextDesc,
      nextQty,
      nextUnit,
      nextRate,
      nextDate,
      nextSupplier,
      nextChallan,
      nextAmount,
      nextPayStatus,
      nextRemarks,
      req.user!.id,
      id
    );
  })();

  logActivity(req.user, 'MATERIAL_UPDATED', 'Materials', id, `Updated material #${id} (${nextDesc})`);
  res.json({ ok: true });
});

operationsRouter.delete('/materials/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT location_id, transfer_group_id, description FROM materials WHERE id = ? AND is_deleted = 0`).get(id) as
    | { location_id: number; transfer_group_id: string; description: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Record not found' });
    return;
  }
  const reason = String(req.body?.reason || req.query.reason || 'Archived by user').trim().slice(0, 300);
  db.transaction(() => {
    if (row.transfer_group_id) {
      db.prepare(
        `UPDATE materials
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
             updated_by = ?, updated_at = datetime('now')
         WHERE transfer_group_id = ?`
      ).run(req.user!.id, reason, req.user!.id, row.transfer_group_id);
    } else {
      db.prepare(
        `UPDATE materials
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
             updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, reason, req.user!.id, id);
    }
  })();
  logActivity(req.user, 'MATERIAL_SOFT_DELETED', 'Materials', id, `Archived material entry #${id} (${row.description}). Reason: ${reason}`);
  res.json({ ok: true, soft_deleted: true });
});

// ================= STAFF SELF-SERVICE PORTAL =================

operationsRouter.get('/staff/my-portal', requireAuth, requireRole('staff'), (req: AuthedRequest, res) => {
  const workerId = req.user!.worker_id;
  if (!workerId) {
    res.json({
      linked: false,
      profile: null,
      attendance: [],
      payments: [],
      documents: [],
      summary: { total_days: 0, earned_wages: 0, wage_paid: 0, advance_given: 0, advance_recovered: 0, pending_payment: 0 },
    });
    return;
  }

  const profile = db
    .prepare(
      `SELECT w.*, l.name as location_name, l.address as location_address, l.work_type as location_work_type,
              c.work_order_number, c.client_name, c.description as contract_description, c.start_date, c.end_date,
              u.full_name as manager_name, u.mobile as manager_mobile
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN users u ON u.id = l.manager_id
       WHERE w.id = ?`
    )
    .get(workerId);

  const attendance = db
    .prepare(
      `SELECT a.id, a.attendance_date, a.status, a.working_hours, a.overtime_hours, a.approval_status, a.approved_at, a.wage_snapshot, a.remarks, l.name as location_name, c.work_order_number
       FROM attendance a
       JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE a.worker_id = ?
       ORDER BY a.attendance_date DESC`
    )
    .all(workerId) as Array<{ status: string; wage_snapshot: number }>;

  const payments = db
    .prepare(
      `SELECT lp.id, lp.payment_date, lp.amount, lp.payment_mode, lp.payment_type, lp.reference_no, lp.remarks
       FROM labour_payments lp
       WHERE lp.worker_id = ?
       ORDER BY lp.payment_date DESC`
    )
    .all(workerId) as Array<{ amount: number; payment_type: string }>;

  const documents = db
    .prepare(
      `SELECT wd.*, f.original_name, f.size_bytes, f.mime_type
       FROM worker_documents wd
       JOIN files f ON f.id = wd.file_id
       WHERE wd.worker_id = ? AND wd.is_deleted = 0 AND f.is_deleted = 0
       ORDER BY wd.upload_date DESC`
    )
    .all(workerId);

  const payslips = db
    .prepare(
      `SELECT pi.*, pr.payment_date, pr.payment_reference, l.name as location_name, c.work_order_number
       FROM payroll_items pi
       JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
       JOIN locations l ON l.id = pi.location_id
       LEFT JOIN contracts c ON c.id = pi.contract_id
       WHERE pi.worker_id = ? AND pi.status IN ('Approved', 'Paid')
       ORDER BY pi.payroll_month DESC, pi.id DESC`
    )
    .all(workerId);

  const deductions = db
    .prepare(
      `SELECT wd.id, wd.deduction_month, wd.deduction_type, wd.amount, wd.status,
              wd.source_reference, wd.remarks, wd.reversal_reason, wd.created_at
       FROM worker_deductions wd
       WHERE wd.worker_id = ?
       ORDER BY wd.deduction_month DESC, wd.id DESC`
    )
    .all(workerId) as Array<{ deduction_type: string; status: string; amount: number }>;

  let payroll_advance_recovered = 0;
  let payroll_loan_recovered = 0;
  let total_ration_deducted = 0;
  for (const d of deductions) {
    if (d.status === 'Approved') {
      if (d.deduction_type === 'Advance Recovery') payroll_advance_recovered += d.amount;
      if (d.deduction_type === 'Loan Recovery') payroll_loan_recovered += d.amount;
      if (d.deduction_type === 'Ration') total_ration_deducted += d.amount;
    }
  }

  let total_days = 0;
  let earned_wages = 0;
  for (const a of attendance) {
    if (a.status === 'Present') {
      total_days += 1;
      earned_wages += a.wage_snapshot;
    } else if (a.status === 'Half-Day') {
      total_days += 0.5;
      earned_wages += a.wage_snapshot * 0.5;
    }
  }

  let wage_paid = 0;
  let advance_given = 0;
  let advance_recovered = 0;
  let loan_given = 0;
  let loan_recovered = 0;
  for (const p of payments) {
    if (p.payment_type === 'Wage') wage_paid += p.amount;
    if (p.payment_type === 'Advance') advance_given += p.amount;
    if (p.payment_type === 'Recovery') advance_recovered += p.amount;
    if (p.payment_type === 'Loan') loan_given += p.amount;
    if (p.payment_type === 'Loan Recovery') loan_recovered += p.amount;
  }

  const outstanding_advance = Math.max(
    0,
    Math.round((advance_given - advance_recovered - payroll_advance_recovered) * 100) / 100
  );
  const outstanding_loan = Math.max(
    0,
    Math.round((loan_given - loan_recovered - payroll_loan_recovered) * 100) / 100
  );

  const correctionRequests = db
    .prepare(
      `SELECT id, category, message, status, admin_response, created_at, resolved_at
       FROM worker_correction_requests
       WHERE worker_id = ?
       ORDER BY id DESC LIMIT 30`
    )
    .all(workerId);

  const leaveRequests = db
    .prepare(
      `SELECT lr.id, lr.leave_type, lr.from_date, lr.to_date, lr.total_days, lr.is_half_day,
              lr.reason, lr.status, lr.review_remarks, lr.reviewed_at, lr.synced_to_attendance,
              lr.created_at, ru.full_name as reviewed_by_name
       FROM worker_leave_requests lr
       LEFT JOIN users ru ON ru.id = lr.reviewed_by
       WHERE lr.worker_id = ? AND lr.is_deleted = 0
       ORDER BY CASE WHEN lr.status = 'Pending' THEN 0 ELSE 1 END, lr.from_date DESC, lr.id DESC
       LIMIT 60`
    )
    .all(workerId) as Array<{ status: string; total_days: number }>;

  const leaveSummary = {
    pending: leaveRequests.filter((l) => l.status === 'Pending').length,
    approved: leaveRequests.filter((l) => l.status === 'Approved').length,
    rejected: leaveRequests.filter((l) => l.status === 'Rejected').length,
    cancelled: leaveRequests.filter((l) => l.status === 'Cancelled').length,
    total_approved_days:
      Math.round(
        leaveRequests
          .filter((l) => l.status === 'Approved')
          .reduce((acc, l) => acc + Number(l.total_days || 0), 0) * 10
      ) / 10,
  };

  res.json({
    linked: true,
    profile,
    attendance,
    payments,
    documents,
    payslips,
    deductions,
    correctionRequests,
    leaveRequests,
    leaveSummary,
    summary: {
      total_days,
      earned_wages: Math.round(earned_wages * 100) / 100,
      wage_paid: Math.round(wage_paid * 100) / 100,
      advance_given: Math.round(advance_given * 100) / 100,
      advance_recovered: Math.round((advance_recovered + payroll_advance_recovered) * 100) / 100,
      outstanding_advance,
      loan_given: Math.round(loan_given * 100) / 100,
      loan_recovered: Math.round((loan_recovered + payroll_loan_recovered) * 100) / 100,
      outstanding_loan,
      total_ration_deducted: Math.round(total_ration_deducted * 100) / 100,
      pending_payment: Math.round((earned_wages - wage_paid - advance_recovered - loan_recovered) * 100) / 100,
    },
  });
});

// Worker Self-Service Correction Request Submission
operationsRouter.post('/staff/correction-request', requireAuth, requireRole('staff'), (req: AuthedRequest, res) => {
  const workerId = req.user!.worker_id;
  if (!workerId) {
    res.status(400).json({ error: 'Your account is not linked to a worker profile yet' });
    return;
  }
  const { category = 'Profile / KYC', message = '' } = req.body ?? {};
  const cleanMsg = String(message).trim();
  if (cleanMsg.length < 5) {
    res.status(400).json({ error: 'Please describe the correction needed (minimum 5 characters)' });
    return;
  }

  const worker = db.prepare(`SELECT id, location_id, name FROM workers WHERE id = ?`).get(workerId) as
    | { id: number; location_id: number; name: string }
    | undefined;
  if (!worker) {
    res.status(404).json({ error: 'Worker profile not found' });
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO worker_correction_requests (worker_id, user_id, location_id, category, message, status)
       VALUES (?, ?, ?, ?, ?, 'Pending')`
    )
    .run(worker.id, req.user!.id, worker.location_id, String(category).trim() || 'Profile / KYC', cleanMsg);

  logActivity(req.user, 'WORKER_CORRECTION_REQUESTED', 'Worker Portal', info.lastInsertRowid, `${worker.name} (${category}): ${cleanMsg}`);
  res.status(201).json({ id: info.lastInsertRowid, status: 'Pending' });
});

operationsRouter.get('/worker-corrections', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const params: unknown[] = [];
  let scopeClause = buildWorkOrderScopeSql(req.user!, 'w.contract_id', params);
  if (req.query.contract_id && Number(req.query.contract_id) > 0) {
    scopeClause += ' AND w.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  const requests = db
    .prepare(
      `SELECT wcr.*, w.name as worker_name, w.staff_code, w.mobile, w.contract_id,
              COALESCE(c.work_order_number, '') as work_order_number,
              l.name as location_name, ru.full_name as resolved_by_name
       FROM worker_correction_requests wcr
       JOIN workers w ON w.id = wcr.worker_id
       JOIN locations l ON l.id = wcr.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN users ru ON ru.id = wcr.resolved_by
       WHERE ${scopeClause}
       ORDER BY CASE WHEN wcr.status = 'Pending' THEN 0 ELSE 1 END, wcr.id DESC
       LIMIT 100`
    )
    .all(...params);
  res.json({ requests });
});

operationsRouter.patch('/worker-corrections/:id', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { status, admin_response = '' } = req.body ?? {};
  if (!['Resolved', 'Rejected'].includes(String(status))) {
    res.status(400).json({ error: 'Status must be Resolved or Rejected' });
    return;
  }
  const existing = db
    .prepare(
      `SELECT wcr.id, wcr.location_id, w.contract_id as worker_contract_id
       FROM worker_correction_requests wcr
       JOIN workers w ON w.id = wcr.worker_id
       WHERE wcr.id = ?`
    )
    .get(id) as { id: number; location_id: number; worker_contract_id: number | null } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Correction request not found' });
    return;
  }
  if (!canAccessContract(req.user!, existing.worker_contract_id)) {
    res.status(403).json({ error: 'Access denied: worker does not belong to your assigned Work Order' });
    return;
  }
  db.prepare(
    `UPDATE worker_correction_requests SET status = ?, admin_response = ?, resolved_by = ?, resolved_at = datetime('now') WHERE id = ?`
  ).run(String(status), String(admin_response).trim(), req.user!.id, id);
  logActivity(req.user, 'WORKER_CORRECTION_UPDATED', 'Worker Portal', id, `Marked worker correction request #${id} as ${status}`);
  res.json({ ok: true });
});
