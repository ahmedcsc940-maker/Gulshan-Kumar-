import { Router } from 'express';
import { db } from '../db.ts';
import {
  ALL_FALSE_PERMISSIONS,
  ALL_TRUE_PERMISSIONS,
  GRANULAR_PERMISSION_KEYS,
  getDefaultGranularPermissionsForRole,
  logActivity,
  normalizeGranularPermissions,
  requireAuth,
  requireRole,
  resolveGranularPermissions,
  resolveSupervisorContext,
  type AuthedRequest,
  type GranularPermissions,
  type UserRole,
} from '../auth.ts';

export const permissionsAssignmentsRouter = Router();

// All endpoints in this router live under /admin/* and are strictly Admin-only.
// Scoped to '/admin' so sibling /api routers (such as dailyFinanceRouter) are never intercepted.
permissionsAssignmentsRouter.use('/admin', requireAuth, requireRole('admin'));

function inferDesignation(subRole: string): 'Staff' | 'HR' | 'Supervisor' {
  const s = (subRole || '').toLowerCase();
  if (/\bsupervisor\b/i.test(s)) return 'Supervisor';
  if (/\bhr\b|human\s*resource/i.test(s)) return 'HR';
  return 'Staff';
}

function syncLocationManagersFromAssignments(userId: number): void {
  const activeLocs = db
    .prepare(
      `SELECT DISTINCT location_id FROM location_assignments
       WHERE user_id = ? AND is_active = 1 AND (end_date = '' OR end_date >= date('now'))`
    )
    .all(userId) as Array<{ location_id: number }>;

  db.prepare(`DELETE FROM location_managers WHERE manager_id = ?`).run(userId);
  const ins = db.prepare(`INSERT OR IGNORE INTO location_managers (location_id, manager_id) VALUES (?, ?)`);
  for (const row of activeLocs) {
    ins.run(row.location_id, userId);
  }
}

// ================= ADMIN OVERVIEW =================

permissionsAssignmentsRouter.get('/admin/permissions/overview', (_req: AuthedRequest, res) => {
  const rawUsers = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, sub_role, is_active, staff_code,
              COALESCE(can_view_full_bank_details, 0) as can_view_full_bank_details,
              COALESCE(permissions_json, '') as permissions_json,
              COALESCE(use_custom_permissions, 0) as use_custom_permissions,
              created_at
       FROM users
       WHERE role = 'manager'
       ORDER BY is_active DESC, full_name ASC`
    )
    .all() as Array<{
    id: number;
    full_name: string;
    email: string;
    mobile: string;
    role: UserRole;
    sub_role: string;
    is_active: number;
    staff_code: string;
    can_view_full_bank_details: number;
    permissions_json: string;
    use_custom_permissions: number;
    created_at: string;
  }>;

  const locationAssignments = db
    .prepare(
      `SELECT la.*,
              l.name as location_name, l.work_type,
              u.full_name as user_name, u.email as user_email, u.sub_role as user_sub_role, u.is_active as user_is_active,
              ab.full_name as assigned_by_name
       FROM location_assignments la
       JOIN locations l ON l.id = la.location_id
       JOIN users u ON u.id = la.user_id
       LEFT JOIN users ab ON ab.id = la.assigned_by
       WHERE l.is_deleted = 0
       ORDER BY la.is_active DESC, l.name ASC, u.full_name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const workOrderAssignments = db
    .prepare(
      `SELECT wa.*,
              c.work_order_number, c.description as work_order_description, c.client_name,
              c.start_date as work_start_date, c.end_date as work_end_date, c.status as contract_status,
              l.name as location_name,
              u.full_name as user_name, u.email as user_email, u.sub_role as user_sub_role, u.is_active as user_is_active,
              ab.full_name as assigned_by_name
       FROM work_order_assignments wa
       JOIN contracts c ON c.id = wa.contract_id
       JOIN locations l ON l.id = wa.location_id
       JOIN users u ON u.id = wa.user_id
       LEFT JOIN users ab ON ab.id = wa.assigned_by
       WHERE c.is_deleted = 0 AND l.is_deleted = 0
       ORDER BY wa.is_active DESC, c.work_order_number ASC, u.full_name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const locAssignByUser = new Map<number, number>();
  for (const la of locationAssignments) {
    if (Number(la.is_active) === 1) {
      const uid = Number(la.user_id);
      locAssignByUser.set(uid, (locAssignByUser.get(uid) || 0) + 1);
    }
  }

  const woAssignByUser = new Map<number, number>();
  for (const wa of workOrderAssignments) {
    if (Number(wa.is_active) === 1) {
      const uid = Number(wa.user_id);
      woAssignByUser.set(uid, (woAssignByUser.get(uid) || 0) + 1);
    }
  }

  const users = rawUsers.map((u) => {
    const supCtx = resolveSupervisorContext(u.id, u.role, u.sub_role || '');
    const { granular, useCustom } = resolveGranularPermissions(u.id, u.role, u.sub_role || '', supCtx.permissions);
    return {
      ...u,
      designation: inferDesignation(u.sub_role || ''),
      granular_permissions: granular,
      use_custom_permissions: useCustom,
      active_location_assignments: locAssignByUser.get(u.id) || 0,
      active_work_order_assignments: woAssignByUser.get(u.id) || 0,
    };
  });

  const locations = db
    .prepare(
      `SELECT id, name, address, work_type, is_active
       FROM locations
       WHERE is_deleted = 0
       ORDER BY is_active DESC, name ASC`
    )
    .all();

  const contracts = db
    .prepare(
      `SELECT c.id, c.location_id, c.work_order_number, c.client_name, c.description,
              c.start_date, c.end_date, c.status, l.name as location_name
       FROM contracts c
       JOIN locations l ON l.id = c.location_id
       WHERE c.is_deleted = 0 AND l.is_deleted = 0
       ORDER BY c.created_at DESC`
    )
    .all();

  res.json({
    users,
    locations,
    contracts,
    location_assignments: locationAssignments,
    work_order_assignments: workOrderAssignments,
  });
});

// ================= GRANULAR USER PERMISSIONS =================

permissionsAssignmentsRouter.put('/admin/permissions/users/:id', (req: AuthedRequest, res) => {
  const userId = Number(req.params.id);
  const { permissions, use_custom_permissions = true, can_view_full_bank_details } = req.body ?? {};

  const target = db
    .prepare(`SELECT id, full_name, email, role, sub_role, can_view_full_bank_details FROM users WHERE id = ?`)
    .get(userId) as
    | { id: number; full_name: string; email: string; role: UserRole; sub_role: string; can_view_full_bank_details: number }
    | undefined;

  if (!target) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }
  if (target.role === 'admin') {
    res.status(400).json({ error: 'Administrator accounts always retain full system control' });
    return;
  }

  const useCustomInt = use_custom_permissions ? 1 : 0;
  let normalized: GranularPermissions;
  if (useCustomInt === 1 && permissions && typeof permissions === 'object') {
    normalized = normalizeGranularPermissions(permissions, ALL_FALSE_PERMISSIONS);
    // Manpower remove authority remains strictly Admin only
    normalized.workers_delete = false;
  } else {
    const supCtx = resolveSupervisorContext(target.id, target.role, target.sub_role || '');
    normalized = getDefaultGranularPermissionsForRole(target.role, target.sub_role || '', supCtx.permissions);
  }

  const isSup = /\bsupervisor\b/i.test(target.sub_role || '');
  const nextFullBank =
    can_view_full_bank_details !== undefined
      ? isSup
        ? 0
        : can_view_full_bank_details
        ? 1
        : 0
      : Number(target.can_view_full_bank_details || 0);

  db.transaction(() => {
    db.prepare(
      `UPDATE users
       SET permissions_json = ?,
           use_custom_permissions = ?,
           can_view_full_bank_details = ?,
           updated_at = datetime('now'),
           row_version = COALESCE(row_version, 1) + 1
       WHERE id = ?`
    ).run(JSON.stringify(normalized), useCustomInt, nextFullBank, userId);

    // Keep linked supervisor_profiles.permissions_json in sync if present
    const supSync = {
      can_submit_attendance: normalized.attendance_manage,
      can_view_workers: normalized.workers_view,
      can_view_materials: normalized.materials_view,
      can_record_material_issue: normalized.materials_manage,
      can_submit_work_progress: normalized.work_orders_manage,
      can_upload_site_docs: normalized.documents_upload,
    };
    db.prepare(
      `UPDATE supervisor_profiles
       SET permissions_json = ?, updated_by = ?, updated_at = datetime('now')
       WHERE user_id = ? AND COALESCE(is_deleted, 0) = 0`
    ).run(JSON.stringify(supSync), req.user!.id, userId);
  })();

  const enabledKeys = GRANULAR_PERMISSION_KEYS.filter((k) => normalized[k]);
  logActivity(
    req.user,
    'USER_PERMISSIONS_UPDATED',
    'Permissions',
    userId,
    `Updated granular permissions for ${target.full_name} (${target.email}): ${enabledKeys.length}/${GRANULAR_PERMISSION_KEYS.length} enabled (custom=${useCustomInt})`
  );

  res.json({
    ok: true,
    user_id: userId,
    use_custom_permissions: useCustomInt,
    granular_permissions: normalized,
    can_view_full_bank_details: nextFullBank,
  });
});

// ================= UNLIMITED LOCATION-WISE ASSIGNMENTS =================

permissionsAssignmentsRouter.get('/admin/location-assignments', (req: AuthedRequest, res) => {
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const params: unknown[] = [];
  let filter = '';
  if (locationId) {
    filter += ' AND la.location_id = ?';
    params.push(locationId);
  }
  if (userId) {
    filter += ' AND la.user_id = ?';
    params.push(userId);
  }

  const assignments = db
    .prepare(
      `SELECT la.*,
              l.name as location_name, l.work_type,
              u.full_name as user_name, u.email as user_email, u.sub_role as user_sub_role, u.is_active as user_is_active,
              ab.full_name as assigned_by_name
       FROM location_assignments la
       JOIN locations l ON l.id = la.location_id
       JOIN users u ON u.id = la.user_id
       LEFT JOIN users ab ON ab.id = la.assigned_by
       WHERE l.is_deleted = 0${filter}
       ORDER BY la.is_active DESC, l.name ASC, u.full_name ASC`
    )
    .all(...params);

  res.json({ assignments });
});

permissionsAssignmentsRouter.post('/admin/location-assignments', (req: AuthedRequest, res) => {
  const {
    location_id,
    user_id,
    designation,
    responsibilities = '',
    start_date = '',
    end_date = '',
    is_active = 1,
    permissions_json = '',
  } = req.body ?? {};

  const locId = Number(location_id);
  const uid = Number(user_id);
  if (!locId || !uid) {
    res.status(400).json({ error: 'Location and User are required' });
    return;
  }

  const loc = db.prepare(`SELECT id, name FROM locations WHERE id = ? AND is_deleted = 0`).get(locId) as
    | { id: number; name: string }
    | undefined;
  if (!loc) {
    res.status(404).json({ error: 'Location not found' });
    return;
  }

  const targetUser = db
    .prepare(`SELECT id, full_name, role, sub_role FROM users WHERE id = ?`)
    .get(uid) as { id: number; full_name: string; role: string; sub_role: string } | undefined;
  if (!targetUser || targetUser.role !== 'manager') {
    res.status(400).json({ error: 'Only Staff, HR, or Supervisor accounts can be assigned to locations' });
    return;
  }

  const validDesignations = ['Staff', 'HR', 'Supervisor'] as const;
  const resolvedDesig = validDesignations.includes(designation)
    ? designation
    : inferDesignation(targetUser.sub_role || '');
  const cleanStart = String(start_date || new Date().toISOString().slice(0, 10)).trim();
  const cleanEnd = String(end_date || '').trim();
  const activeInt = is_active ? 1 : 0;
  const permStr =
    typeof permissions_json === 'string'
      ? permissions_json
      : permissions_json && typeof permissions_json === 'object'
      ? JSON.stringify(permissions_json)
      : '';

  const assignmentId = db.transaction(() => {
    db.prepare(
      `INSERT INTO location_assignments
        (location_id, user_id, designation, responsibilities, start_date, end_date, is_active, permissions_json, assigned_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(location_id, user_id) DO UPDATE SET
         designation = excluded.designation,
         responsibilities = excluded.responsibilities,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         is_active = excluded.is_active,
         permissions_json = excluded.permissions_json,
         assigned_by = excluded.assigned_by,
         updated_at = datetime('now')`
    ).run(
      locId,
      uid,
      resolvedDesig,
      String(responsibilities || '').trim().slice(0, 500),
      cleanStart,
      cleanEnd,
      activeInt,
      permStr,
      req.user!.id
    );

    syncLocationManagersFromAssignments(uid);

    const row = db
      .prepare(`SELECT id FROM location_assignments WHERE location_id = ? AND user_id = ?`)
      .get(locId, uid) as { id: number };
    return row.id;
  })();

  logActivity(
    req.user,
    'LOCATION_ASSIGNMENT_SAVED',
    'Permissions',
    assignmentId,
    `Assigned ${targetUser.full_name} (${resolvedDesig}) to location "${loc.name}" (active=${activeInt})`
  );

  res.status(201).json({ id: assignmentId, ok: true });
});

permissionsAssignmentsRouter.put('/admin/location-assignments/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM location_assignments WHERE id = ?`).get(id) as
    | {
        id: number;
        location_id: number;
        user_id: number;
        designation: string;
        responsibilities: string;
        start_date: string;
        end_date: string;
        is_active: number;
        permissions_json: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Location assignment not found' });
    return;
  }

  const { designation, responsibilities, start_date, end_date, is_active, permissions_json } = req.body ?? {};
  const nextDesig = ['Staff', 'HR', 'Supervisor'].includes(designation) ? designation : existing.designation;
  const nextResp = responsibilities !== undefined ? String(responsibilities).trim().slice(0, 500) : existing.responsibilities;
  const nextStart = start_date !== undefined ? String(start_date).trim() : existing.start_date;
  const nextEnd = end_date !== undefined ? String(end_date).trim() : existing.end_date;
  const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;
  const nextPerms =
    permissions_json !== undefined
      ? typeof permissions_json === 'string'
        ? permissions_json
        : JSON.stringify(permissions_json)
      : existing.permissions_json;

  db.transaction(() => {
    db.prepare(
      `UPDATE location_assignments
       SET designation = ?, responsibilities = ?, start_date = ?, end_date = ?, is_active = ?,
           permissions_json = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextDesig, nextResp, nextStart, nextEnd, nextActive, nextPerms, id);
    syncLocationManagersFromAssignments(existing.user_id);
  })();

  logActivity(
    req.user,
    'LOCATION_ASSIGNMENT_UPDATED',
    'Permissions',
    id,
    `Updated location assignment #${id} (user=${existing.user_id}, location=${existing.location_id}, active=${nextActive})`
  );
  res.json({ ok: true });
});

permissionsAssignmentsRouter.delete('/admin/location-assignments/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM location_assignments WHERE id = ?`).get(id) as
    | { id: number; location_id: number; user_id: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Location assignment not found' });
    return;
  }

  // Removing an assignment NEVER deletes the user account or historical records
  db.transaction(() => {
    db.prepare(`DELETE FROM location_assignments WHERE id = ?`).run(id);
    syncLocationManagersFromAssignments(existing.user_id);
  })();

  logActivity(
    req.user,
    'LOCATION_ASSIGNMENT_REMOVED',
    'Permissions',
    id,
    `Removed location assignment #${id} (user=${existing.user_id}, location=${existing.location_id}) — user account & history preserved`
  );
  res.json({ ok: true });
});

// ================= UNLIMITED WORK ORDER-WISE ASSIGNMENTS =================

permissionsAssignmentsRouter.get('/admin/work-order-assignments', (req: AuthedRequest, res) => {
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const params: unknown[] = [];
  let filter = '';
  if (contractId) {
    filter += ' AND wa.contract_id = ?';
    params.push(contractId);
  }
  if (userId) {
    filter += ' AND wa.user_id = ?';
    params.push(userId);
  }
  if (locationId) {
    filter += ' AND wa.location_id = ?';
    params.push(locationId);
  }

  const assignments = db
    .prepare(
      `SELECT wa.*,
              c.work_order_number, c.description as work_order_description, c.client_name,
              c.start_date as work_start_date, c.end_date as work_end_date, c.status as contract_status,
              l.name as location_name,
              u.full_name as user_name, u.email as user_email, u.sub_role as user_sub_role, u.is_active as user_is_active,
              ab.full_name as assigned_by_name
       FROM work_order_assignments wa
       JOIN contracts c ON c.id = wa.contract_id
       JOIN locations l ON l.id = wa.location_id
       JOIN users u ON u.id = wa.user_id
       LEFT JOIN users ab ON ab.id = wa.assigned_by
       WHERE c.is_deleted = 0 AND l.is_deleted = 0${filter}
       ORDER BY wa.is_active DESC, c.work_order_number ASC, u.full_name ASC`
    )
    .all(...params);

  res.json({ assignments });
});

permissionsAssignmentsRouter.post('/admin/work-order-assignments', (req: AuthedRequest, res) => {
  const {
    contract_id,
    user_id,
    designation,
    responsibilities = '',
    start_date = '',
    end_date = '',
    is_active = 1,
    permissions_json = '',
  } = req.body ?? {};

  const cid = Number(contract_id);
  const uid = Number(user_id);
  if (!cid || !uid) {
    res.status(400).json({ error: 'Work Order and User are required' });
    return;
  }

  const contract = db
    .prepare(`SELECT id, location_id, work_order_number, client_name, start_date, end_date FROM contracts WHERE id = ? AND is_deleted = 0`)
    .get(cid) as
    | { id: number; location_id: number; work_order_number: string; client_name: string; start_date: string; end_date: string }
    | undefined;
  if (!contract) {
    res.status(404).json({ error: 'Work Order / Contract not found' });
    return;
  }

  const targetUser = db
    .prepare(`SELECT id, full_name, role, sub_role FROM users WHERE id = ?`)
    .get(uid) as { id: number; full_name: string; role: string; sub_role: string } | undefined;
  if (!targetUser || targetUser.role !== 'manager') {
    res.status(400).json({ error: 'Only Staff, HR, or Supervisor accounts can be assigned to work orders' });
    return;
  }

  const validDesignations = ['Staff', 'HR', 'Supervisor'] as const;
  const resolvedDesig = validDesignations.includes(designation)
    ? designation
    : inferDesignation(targetUser.sub_role || '');
  const cleanStart = String(start_date || contract.start_date || new Date().toISOString().slice(0, 10)).trim();
  const cleanEnd = String(end_date || '').trim();
  const activeInt = is_active ? 1 : 0;
  const permStr =
    typeof permissions_json === 'string'
      ? permissions_json
      : permissions_json && typeof permissions_json === 'object'
      ? JSON.stringify(permissions_json)
      : '';

  const assignmentId = db.transaction(() => {
    db.prepare(
      `INSERT INTO work_order_assignments
        (contract_id, location_id, user_id, designation, responsibilities, start_date, end_date, is_active, permissions_json, assigned_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(contract_id, user_id) DO UPDATE SET
         location_id = excluded.location_id,
         designation = excluded.designation,
         responsibilities = excluded.responsibilities,
         start_date = excluded.start_date,
         end_date = excluded.end_date,
         is_active = excluded.is_active,
         permissions_json = excluded.permissions_json,
         assigned_by = excluded.assigned_by,
         updated_at = datetime('now')`
    ).run(
      cid,
      contract.location_id,
      uid,
      resolvedDesig,
      String(responsibilities || '').trim().slice(0, 500),
      cleanStart,
      cleanEnd,
      activeInt,
      permStr,
      req.user!.id
    );

    const row = db
      .prepare(`SELECT id FROM work_order_assignments WHERE contract_id = ? AND user_id = ?`)
      .get(cid, uid) as { id: number };
    return row.id;
  })();

  logActivity(
    req.user,
    'WORK_ORDER_ASSIGNMENT_SAVED',
    'Permissions',
    assignmentId,
    `Assigned ${targetUser.full_name} (${resolvedDesig}) to Work Order ${contract.work_order_number} (active=${activeInt})`
  );

  res.status(201).json({ id: assignmentId, ok: true });
});

// Bulk Work Order assignment:
// - mode='by_work_order': assign unlimited Staff, HR, and Supervisors to 1 Work Order
// - mode='by_user': assign unlimited Work Orders to 1 Staff, HR, or Supervisor
permissionsAssignmentsRouter.post('/admin/work-order-assignments/bulk', (req: AuthedRequest, res) => {
  const {
    mode,
    contract_id,
    user_id,
    user_ids = [],
    contract_ids = [],
    responsibilities = '',
    start_date = '',
    end_date = '',
    replace_existing = false,
  } = req.body ?? {};

  const cleanResp = String(responsibilities || '').trim().slice(0, 500);
  const cleanEnd = String(end_date || '').trim();
  const todayIso = new Date().toISOString().slice(0, 10);

  if (mode === 'by_work_order') {
    const cid = Number(contract_id);
    if (!cid) {
      res.status(400).json({ error: 'Work Order is required' });
      return;
    }
    const contract = db
      .prepare(`SELECT id, location_id, work_order_number, start_date FROM contracts WHERE id = ? AND is_deleted = 0`)
      .get(cid) as { id: number; location_id: number; work_order_number: string; start_date: string } | undefined;
    if (!contract) {
      res.status(404).json({ error: 'Work Order not found' });
      return;
    }

    const uniqueUserIds = Array.from(
      new Set(
        (Array.isArray(user_ids) ? user_ids : [])
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    );
    if (!replace_existing && uniqueUserIds.length === 0) {
      res.status(400).json({ error: 'Select at least one Staff, HR, or Supervisor to assign' });
      return;
    }

    const cleanStart = String(start_date || contract.start_date || todayIso).trim();
    const savedCount = db.transaction(() => {
      if (replace_existing) {
        if (uniqueUserIds.length === 0) {
          db.prepare(`DELETE FROM work_order_assignments WHERE contract_id = ?`).run(cid);
        } else {
          const ph = uniqueUserIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM work_order_assignments WHERE contract_id = ? AND user_id NOT IN (${ph})`).run(
            cid,
            ...uniqueUserIds
          );
        }
      }

      const getUser = db.prepare(`SELECT id, role, sub_role FROM users WHERE id = ?`);
      const upsert = db.prepare(
        `INSERT INTO work_order_assignments
          (contract_id, location_id, user_id, designation, responsibilities, start_date, end_date, is_active, assigned_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(contract_id, user_id) DO UPDATE SET
           location_id = excluded.location_id,
           designation = excluded.designation,
           responsibilities = CASE WHEN excluded.responsibilities != '' THEN excluded.responsibilities ELSE work_order_assignments.responsibilities END,
           start_date = excluded.start_date,
           end_date = excluded.end_date,
           is_active = 1,
           assigned_by = excluded.assigned_by,
           updated_at = datetime('now')`
      );
      let count = 0;
      for (const uid of uniqueUserIds) {
        const u = getUser.get(uid) as { id: number; role: string; sub_role: string } | undefined;
        if (!u || u.role !== 'manager') continue;
        const desig = inferDesignation(u.sub_role || '');
        upsert.run(cid, contract.location_id, uid, desig, cleanResp || u.sub_role || '', cleanStart, cleanEnd, req.user!.id);
        count++;
      }
      return count;
    })();

    logActivity(
      req.user,
      'WORK_ORDER_BULK_ASSIGNED',
      'Permissions',
      cid,
      `Assigned ${savedCount} team member(s) to Work Order ${contract.work_order_number}`
    );
    res.status(201).json({ ok: true, assigned_count: savedCount });
    return;
  }

  if (mode === 'by_user') {
    const uid = Number(user_id);
    if (!uid) {
      res.status(400).json({ error: 'Staff / HR / Supervisor user is required' });
      return;
    }
    const targetUser = db
      .prepare(`SELECT id, full_name, role, sub_role FROM users WHERE id = ?`)
      .get(uid) as { id: number; full_name: string; role: string; sub_role: string } | undefined;
    if (!targetUser || targetUser.role !== 'manager') {
      res.status(400).json({ error: 'Only Staff, HR, or Supervisor accounts can be assigned to work orders' });
      return;
    }

    const uniqueContractIds = Array.from(
      new Set(
        (Array.isArray(contract_ids) ? contract_ids : [])
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    );
    if (!replace_existing && uniqueContractIds.length === 0) {
      res.status(400).json({ error: 'Select at least one Work Order to assign' });
      return;
    }

    const desig = inferDesignation(targetUser.sub_role || '');
    const savedCount = db.transaction(() => {
      if (replace_existing) {
        if (uniqueContractIds.length === 0) {
          db.prepare(`DELETE FROM work_order_assignments WHERE user_id = ?`).run(uid);
        } else {
          const ph = uniqueContractIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM work_order_assignments WHERE user_id = ? AND contract_id NOT IN (${ph})`).run(
            uid,
            ...uniqueContractIds
          );
        }
      }

      const getContract = db.prepare(`SELECT id, location_id, start_date FROM contracts WHERE id = ? AND is_deleted = 0`);
      const upsert = db.prepare(
        `INSERT INTO work_order_assignments
          (contract_id, location_id, user_id, designation, responsibilities, start_date, end_date, is_active, assigned_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(contract_id, user_id) DO UPDATE SET
           location_id = excluded.location_id,
           designation = excluded.designation,
           responsibilities = CASE WHEN excluded.responsibilities != '' THEN excluded.responsibilities ELSE work_order_assignments.responsibilities END,
           start_date = excluded.start_date,
           end_date = excluded.end_date,
           is_active = 1,
           assigned_by = excluded.assigned_by,
           updated_at = datetime('now')`
      );
      let count = 0;
      for (const cid of uniqueContractIds) {
        const c = getContract.get(cid) as { id: number; location_id: number; start_date: string } | undefined;
        if (!c) continue;
        const cleanStart = String(start_date || c.start_date || todayIso).trim();
        upsert.run(cid, c.location_id, uid, desig, cleanResp || targetUser.sub_role || '', cleanStart, cleanEnd, req.user!.id);
        count++;
      }
      return count;
    })();

    logActivity(
      req.user,
      'USER_WORK_ORDERS_BULK_ASSIGNED',
      'Permissions',
      uid,
      `Assigned ${savedCount} Work Order(s) to ${targetUser.full_name} (${desig})`
    );
    res.status(201).json({ ok: true, assigned_count: savedCount });
    return;
  }

  res.status(400).json({ error: 'Invalid bulk assignment mode. Use "by_work_order" or "by_user".' });
});

permissionsAssignmentsRouter.put('/admin/work-order-assignments/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM work_order_assignments WHERE id = ?`).get(id) as
    | {
        id: number;
        contract_id: number;
        location_id: number;
        user_id: number;
        designation: string;
        responsibilities: string;
        start_date: string;
        end_date: string;
        is_active: number;
        permissions_json: string;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Work order assignment not found' });
    return;
  }

  const { designation, responsibilities, start_date, end_date, is_active, permissions_json } = req.body ?? {};
  const nextDesig = ['Staff', 'HR', 'Supervisor'].includes(designation) ? designation : existing.designation;
  const nextResp = responsibilities !== undefined ? String(responsibilities).trim().slice(0, 500) : existing.responsibilities;
  const nextStart = start_date !== undefined ? String(start_date).trim() : existing.start_date;
  const nextEnd = end_date !== undefined ? String(end_date).trim() : existing.end_date;
  const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active;
  const nextPerms =
    permissions_json !== undefined
      ? typeof permissions_json === 'string'
        ? permissions_json
        : JSON.stringify(permissions_json)
      : existing.permissions_json;

  db.prepare(
    `UPDATE work_order_assignments
     SET designation = ?, responsibilities = ?, start_date = ?, end_date = ?, is_active = ?,
         permissions_json = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextDesig, nextResp, nextStart, nextEnd, nextActive, nextPerms, id);

  logActivity(
    req.user,
    'WORK_ORDER_ASSIGNMENT_UPDATED',
    'Permissions',
    id,
    `Updated work order assignment #${id} (user=${existing.user_id}, contract=${existing.contract_id}, active=${nextActive})`
  );
  res.json({ ok: true });
});

permissionsAssignmentsRouter.delete('/admin/work-order-assignments/:id', (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM work_order_assignments WHERE id = ?`).get(id) as
    | { id: number; contract_id: number; user_id: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Work order assignment not found' });
    return;
  }

  // Removing a work order assignment NEVER deletes the user account or historical records
  db.prepare(`DELETE FROM work_order_assignments WHERE id = ?`).run(id);

  logActivity(
    req.user,
    'WORK_ORDER_ASSIGNMENT_REMOVED',
    'Permissions',
    id,
    `Removed work order assignment #${id} (user=${existing.user_id}, contract=${existing.contract_id}) — user account & history preserved`
  );
  res.json({ ok: true });
});

// Keep ALL_TRUE_PERMISSIONS reference clean if imported by admin presets
export const ADMIN_PERMISSION_PRESETS = {
  full_staff: getDefaultGranularPermissionsForRole('manager', 'Site Admin / Site In-Charge'),
  hr: getDefaultGranularPermissionsForRole('manager', 'HR Executive'),
  supervisor: getDefaultGranularPermissionsForRole('manager', 'Supervisor'),
  read_only: {
    ...ALL_FALSE_PERMISSIONS,
    dashboard_view: true,
    locations_view: true,
    work_orders_view: true,
    workers_view: true,
    attendance_view: true,
    expenses_view: true,
    credits_view: true,
    materials_view: true,
    documents_view: true,
    reports_view: true,
  },
  all_non_admin: { ...ALL_TRUE_PERMISSIONS, workers_delete: false, can_self_approve: false },
};
