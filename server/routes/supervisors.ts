import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  DEFAULT_SUPERVISOR_PERMISSIONS,
  getUserWorkOrderIds,
  hashPassword,
  isSupervisorUser,
  logActivity,
  normalizeSupervisorPermissions,
  requireAuth,
  requireRole,
  revokeAllUserSessions,
  type AuthedRequest,
  type SupervisorPermissions,
} from '../auth.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';

export const supervisorsRouter = Router();

function generateNextSupervisorCode(): string {
  const row = db
    .prepare(`SELECT MAX(id) as max_id FROM supervisor_profiles`)
    .get() as { max_id: number | null };
  const next = Number(row?.max_id || 0) + 1;
  return `SUP-${String(next).padStart(4, '0')}`;
}

function parseLocationIds(raw: unknown, primaryId: number | null): number[] {
  const set = new Set<number>();
  if (primaryId && Number.isInteger(primaryId) && primaryId > 0) {
    set.add(primaryId);
  }
  if (Array.isArray(raw)) {
    for (const v of raw) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0) set.add(n);
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const v of parsed) {
          const n = Number(v);
          if (Number.isInteger(n) && n > 0) set.add(n);
        }
      }
    } catch {
      for (const piece of raw.split(',')) {
        const n = Number(piece.trim());
        if (Number.isInteger(n) && n > 0) set.add(n);
      }
    }
  }
  return Array.from(set);
}

function syncSupervisorLocationsToUser(userId: number, locationIds: number[]): void {
  db.prepare(`DELETE FROM location_managers WHERE manager_id = ?`).run(userId);
  const insert = db.prepare(`INSERT OR IGNORE INTO location_managers (location_id, manager_id) VALUES (?, ?)`);
  for (const locId of locationIds) {
    insert.run(locId, userId);
  }
}

function enrichSupervisorRow(row: Record<string, unknown>): Record<string, unknown> & {
  assigned_location_ids: number[];
  assigned_locations: Array<{ id: number; name: string }>;
  permissions: SupervisorPermissions;
} {
  const locationIds = parseLocationIds(row.assigned_location_ids_json, row.location_id ? Number(row.location_id) : null);
  let assignedLocations: Array<{ id: number; name: string }> = [];
  if (locationIds.length > 0) {
    assignedLocations = db
      .prepare(`SELECT id, name FROM locations WHERE id IN (${locationIds.map(() => '?').join(',')}) ORDER BY name ASC`)
      .all(...locationIds) as Array<{ id: number; name: string }>;
  }
  return {
    ...row,
    assigned_location_ids: locationIds,
    assigned_locations: assignedLocations,
    permissions: normalizeSupervisorPermissions(row.permissions_json),
  };
}

// ================= ADMIN: LIST ALL SUPERVISORS =================

supervisorsRouter.get('/supervisors', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;

  const rows = db
    .prepare(
      `SELECT sp.*,
              l.name as primary_location_name,
              u.email as login_email,
              u.is_active as login_is_active,
              u.role as login_role,
              u.sub_role as login_sub_role
       FROM supervisor_profiles sp
       LEFT JOIN locations l ON l.id = sp.location_id
       LEFT JOIN users u ON u.id = sp.user_id
       WHERE COALESCE(sp.is_deleted, 0) = 0
       ORDER BY sp.id DESC`
    )
    .all() as Array<Record<string, unknown>>;

  let enriched = rows.map(enrichSupervisorRow);

  if (status && ['Active', 'Inactive', 'On Leave', 'Terminated'].includes(status)) {
    enriched = enriched.filter((r) => r.employment_status === status);
  }
  if (locationId && Number.isInteger(locationId) && locationId > 0) {
    enriched = enriched.filter((r) => r.assigned_location_ids.includes(locationId));
  }
  if (search) {
    enriched = enriched.filter((r) => {
      const hay = [
        r.supervisor_code,
        r.full_name,
        r.mobile,
        r.email,
        r.primary_location_name,
        ...r.assigned_locations.map((loc) => loc.name),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(search);
    });
  }

  res.json({
    supervisors: enriched,
    default_permissions: DEFAULT_SUPERVISOR_PERMISSIONS,
  });
});

// ================= ADMIN: CREATE SUPERVISOR PROFILE (+ OPTIONAL LOGIN) =================

supervisorsRouter.post('/supervisors', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const fullName = String(req.body?.full_name || '').trim();
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const joiningDate = String(req.body?.joining_date || '').trim() || new Date().toISOString().slice(0, 10);
  const employmentStatus = String(req.body?.employment_status || 'Active').trim();
  const remarks = String(req.body?.remarks || '').trim().slice(0, 400);
  const createLogin = Boolean(req.body?.create_login);
  const password = String(req.body?.password || '');

  const primaryLocationId = req.body?.location_id ? Number(req.body.location_id) : null;
  const assignedLocationIds = parseLocationIds(req.body?.assigned_location_ids, primaryLocationId);
  const effectivePrimaryLocationId = primaryLocationId || assignedLocationIds[0] || null;
  const permissions: SupervisorPermissions = normalizeSupervisorPermissions(req.body?.permissions);

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ error: 'Supervisor full name is required (at least 2 characters).' });
    return;
  }
  if (!/^\+?[0-9]{10,13}$/.test(mobile)) {
    res.status(400).json({ error: 'Enter a valid 10 to 13 digit mobile number.' });
    return;
  }
  if (!['Active', 'Inactive', 'On Leave', 'Terminated'].includes(employmentStatus)) {
    res.status(400).json({ error: 'Invalid employment status.' });
    return;
  }
  if (assignedLocationIds.length === 0) {
    res.status(400).json({ error: 'Assign at least one site/location to the Supervisor.' });
    return;
  }

  if (createLogin) {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'A valid email address is required when creating Supervisor login access.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Login password must be at least 8 characters long.' });
      return;
    }
    const existingUser = db
      .prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE OR (mobile != '' AND REPLACE(mobile, ' ', '') = ?) LIMIT 1`)
      .get(email, mobile);
    if (existingUser) {
      res.status(409).json({ error: 'A user account with this email or mobile number already exists.' });
      return;
    }
  }

  const supNameMatches = findTableDuplicates({
    table: 'supervisor_profiles',
    column: 'full_name',
    value: fullName,
    selectCols: ['supervisor_code', 'mobile', 'employment_status'],
    formatDetails: (r) => [String(r.supervisor_code || ''), String(r.mobile || ''), String(r.employment_status || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Supervisors',
      entityLabel: 'Supervisor',
      fieldLabel: 'Full Name',
      attemptedValue: fullName,
      matches: supNameMatches,
    })
  ) {
    return;
  }

  const supMobileMatches = findTableDuplicates({
    table: 'supervisor_profiles',
    column: 'mobile',
    value: mobile,
    mode: 'phone',
    selectCols: ['full_name', 'supervisor_code'],
    formatLabel: (r) => String(r.full_name || r.mobile || `#${r.id}`),
    formatDetails: (r) => [String(r.supervisor_code || ''), String(r.mobile || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Supervisors',
      entityLabel: 'Supervisor',
      fieldLabel: 'Mobile Number',
      attemptedValue: mobile,
      matches: supMobileMatches,
    })
  ) {
    return;
  }

  const supervisorCode = generateNextSupervisorCode();

  let createdId: number;
  try {
    createdId = db.transaction(() => {
      let linkedUserId: number | null = null;
      if (createLogin) {
        const userInfo = db
          .prepare(
            `INSERT INTO users (full_name, email, mobile, password_hash, role, sub_role, permissions_json, is_active, staff_code)
             VALUES (?, ?, ?, ?, 'manager', 'Supervisor', ?, ?, ?)`
          )
          .run(
            fullName,
            email,
            mobile,
            hashPassword(password),
            JSON.stringify(permissions),
            employmentStatus === 'Active' ? 1 : 0,
            supervisorCode
          );
        linkedUserId = Number(userInfo.lastInsertRowid);
        syncSupervisorLocationsToUser(linkedUserId, assignedLocationIds);
      }

      const info = db
        .prepare(
          `INSERT INTO supervisor_profiles (
            supervisor_code, full_name, mobile, email, designation,
            location_id, assigned_location_ids_json, joining_date, employment_status,
            user_id, permissions_json, remarks, created_by, updated_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'Supervisor', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
        )
        .run(
          supervisorCode,
          fullName,
          mobile,
          email,
          effectivePrimaryLocationId,
          JSON.stringify(assignedLocationIds),
          joiningDate,
          employmentStatus,
          linkedUserId,
          JSON.stringify(permissions),
          remarks,
          req.user!.id,
          req.user!.id
        );
      return Number(info.lastInsertRowid);
    })();
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create Supervisor profile' });
    return;
  }

  checkpointDatabase();
  const row = db
    .prepare(
      `SELECT sp.*, l.name as primary_location_name, u.email as login_email, u.is_active as login_is_active
       FROM supervisor_profiles sp
       LEFT JOIN locations l ON l.id = sp.location_id
       LEFT JOIN users u ON u.id = sp.user_id
       WHERE sp.id = ?`
    )
    .get(createdId) as Record<string, unknown>;

  logActivity(
    req.user,
    'SUPERVISOR_CREATED',
    'Supervisors',
    createdId,
    `Created Supervisor ${fullName} (${supervisorCode}) assigned to ${assignedLocationIds.length} site(s)`
  );
  res.status(201).json({ supervisor: enrichSupervisorRow(row) });
});

// ================= ADMIN: UPDATE SUPERVISOR PROFILE, PERMISSIONS & LOGIN ACCESS =================

supervisorsRouter.patch('/supervisors/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid Supervisor ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM supervisor_profiles WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(id) as
    | {
        id: number;
        supervisor_code: string;
        full_name: string;
        mobile: string;
        email: string;
        location_id: number | null;
        assigned_location_ids_json: string;
        joining_date: string;
        employment_status: string;
        user_id: number | null;
        permissions_json: string;
        remarks: string;
      }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Supervisor profile not found' });
    return;
  }

  const fullName = req.body?.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name;
  const mobile =
    req.body?.mobile !== undefined ? String(req.body.mobile).replace(/\s+/g, '').trim() : existing.mobile;
  const email = req.body?.email !== undefined ? String(req.body.email).trim().toLowerCase() : existing.email;
  const joiningDate =
    req.body?.joining_date !== undefined ? String(req.body.joining_date).trim() : existing.joining_date;
  const employmentStatus =
    req.body?.employment_status !== undefined ? String(req.body.employment_status).trim() : existing.employment_status;
  const remarks =
    req.body?.remarks !== undefined ? String(req.body.remarks).trim().slice(0, 400) : existing.remarks;

  const primaryLocationId =
    req.body?.location_id !== undefined
      ? req.body.location_id
        ? Number(req.body.location_id)
        : null
      : existing.location_id;

  const assignedLocationIds =
    req.body?.assigned_location_ids !== undefined
      ? parseLocationIds(req.body.assigned_location_ids, primaryLocationId)
      : parseLocationIds(existing.assigned_location_ids_json, primaryLocationId);

  const effectivePrimaryLoc = primaryLocationId || assignedLocationIds[0] || null;
  const permissions =
    req.body?.permissions !== undefined
      ? normalizeSupervisorPermissions(req.body.permissions)
      : normalizeSupervisorPermissions(existing.permissions_json);

  const createLogin = Boolean(req.body?.create_login) && !existing.user_id;
  const loginActive = req.body?.login_is_active !== undefined ? Boolean(req.body.login_is_active) : undefined;
  const newPassword = String(req.body?.password || '');

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ error: 'Supervisor full name is required.' });
    return;
  }
  if (!['Active', 'Inactive', 'On Leave', 'Terminated'].includes(employmentStatus)) {
    res.status(400).json({ error: 'Invalid employment status.' });
    return;
  }

  const supEditNameMatches = findTableDuplicates({
    table: 'supervisor_profiles',
    column: 'full_name',
    value: fullName,
    excludeId: id,
    selectCols: ['supervisor_code', 'mobile'],
    formatDetails: (r) => [String(r.supervisor_code || ''), String(r.mobile || '')].filter(Boolean).join(' · '),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Supervisors',
      entityLabel: 'Supervisor',
      fieldLabel: 'Full Name',
      attemptedValue: fullName,
      matches: supEditNameMatches,
    })
  ) {
    return;
  }

  if (mobile) {
    const supEditMobileMatches = findTableDuplicates({
      table: 'supervisor_profiles',
      column: 'mobile',
      value: mobile,
      mode: 'phone',
      excludeId: id,
      selectCols: ['full_name', 'supervisor_code'],
      formatLabel: (r) => String(r.full_name || r.mobile || `#${r.id}`),
      formatDetails: (r) => [String(r.supervisor_code || ''), String(r.mobile || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Supervisors',
        entityLabel: 'Supervisor',
        fieldLabel: 'Mobile Number',
        attemptedValue: mobile,
        matches: supEditMobileMatches,
      })
    ) {
      return;
    }
  }

  if (createLogin) {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Valid email is required to enable login access.' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }
    const dupUser = db
      .prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1`)
      .get(email);
    if (dupUser) {
      res.status(409).json({ error: 'A user account with this email already exists.' });
      return;
    }
  }

  db.transaction(() => {
    let linkedUserId = existing.user_id;

    if (createLogin) {
      const userInfo = db
        .prepare(
          `INSERT INTO users (full_name, email, mobile, password_hash, role, sub_role, permissions_json, is_active, staff_code)
           VALUES (?, ?, ?, ?, 'manager', 'Supervisor', ?, ?, ?)`
        )
        .run(
          fullName,
          email,
          mobile,
          hashPassword(newPassword),
          JSON.stringify(permissions),
          employmentStatus === 'Active' ? 1 : 0,
          existing.supervisor_code
        );
      linkedUserId = Number(userInfo.lastInsertRowid);
    } else if (linkedUserId) {
      const nextActive = loginActive !== undefined ? (loginActive ? 1 : 0) : employmentStatus === 'Active' ? 1 : 0;
      db.prepare(
        `UPDATE users
         SET full_name = ?, mobile = ?, sub_role = 'Supervisor', permissions_json = ?, is_active = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(fullName, mobile, JSON.stringify(permissions), nextActive, linkedUserId);
      if (newPassword && newPassword.length >= 8) {
        db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(newPassword), linkedUserId);
      }
      if (!nextActive) {
        revokeAllUserSessions(linkedUserId);
      }
    }

    if (linkedUserId) {
      syncSupervisorLocationsToUser(linkedUserId, assignedLocationIds);
    }

    db.prepare(
      `UPDATE supervisor_profiles
       SET full_name = ?, mobile = ?, email = ?, location_id = ?, assigned_location_ids_json = ?,
           joining_date = ?, employment_status = ?, user_id = ?, permissions_json = ?, remarks = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      fullName,
      mobile,
      email,
      effectivePrimaryLoc,
      JSON.stringify(assignedLocationIds),
      joiningDate,
      employmentStatus,
      linkedUserId,
      JSON.stringify(permissions),
      remarks,
      req.user!.id,
      id
    );
  })();

  checkpointDatabase();
  const row = db
    .prepare(
      `SELECT sp.*, l.name as primary_location_name, u.email as login_email, u.is_active as login_is_active
       FROM supervisor_profiles sp
       LEFT JOIN locations l ON l.id = sp.location_id
       LEFT JOIN users u ON u.id = sp.user_id
       WHERE sp.id = ?`
    )
    .get(id) as Record<string, unknown>;

  logActivity(
    req.user,
    'SUPERVISOR_UPDATED',
    'Supervisors',
    id,
    `Updated Supervisor ${fullName} (${existing.supervisor_code}) & permissions`
  );
  res.json({ supervisor: enrichSupervisorRow(row) });
});

// ================= ADMIN: SOFT-DELETE SUPERVISOR PROFILE =================

supervisorsRouter.delete('/supervisors/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare(`SELECT * FROM supervisor_profiles WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(id) as { id: number; supervisor_code: string; full_name: string; user_id: number | null } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Supervisor profile not found' });
    return;
  }

  const reason =
    String(req.body?.reason || req.query.reason || '').trim().slice(0, 300) ||
    'Removed Supervisor profile by Admin';

  db.transaction(() => {
    db.prepare(
      `UPDATE supervisor_profiles
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?, employment_status = 'Inactive'
       WHERE id = ?`
    ).run(req.user!.id, reason, id);

    if (existing.user_id) {
      db.prepare(`UPDATE users SET is_active = 0 WHERE id = ?`).run(existing.user_id);
      revokeAllUserSessions(existing.user_id);
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'SUPERVISOR_DELETED',
    'Supervisors',
    id,
    `Deactivated/removed Supervisor ${existing.full_name} (${existing.supervisor_code}). Reason: ${reason}`
  );
  res.json({ ok: true });
});

// ================= DEDICATED SUPERVISOR DASHBOARD (STRICTLY SCOPED) =================

supervisorsRouter.get('/supervisor/dashboard', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const isSup = isSupervisorUser(user);
  const permissions: SupervisorPermissions = isSup
    ? user.permissions || DEFAULT_SUPERVISOR_PERMISSIONS
    : {
        can_submit_attendance: true,
        can_view_workers: true,
        can_view_materials: true,
        can_record_material_issue: true,
        can_submit_work_progress: true,
        can_upload_site_docs: true,
      };

  const isAdmin = user.role === 'admin';
  const assignedWoIds = isAdmin ? [] : getUserWorkOrderIds(user.id);
  const rawFilterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const filterContractId =
    rawFilterContractId && Number.isInteger(rawFilterContractId) && rawFilterContractId > 0 ? rawFilterContractId : null;

  const effectiveWoIds = filterContractId
    ? isAdmin
      ? [filterContractId]
      : assignedWoIds.includes(filterContractId)
      ? [filterContractId]
      : []
    : isAdmin
    ? null
    : assignedWoIds;

  const profile =
    user.supervisor_id
      ? (db
          .prepare(
            `SELECT id, supervisor_code, full_name, mobile, email, designation, joining_date, employment_status
             FROM supervisor_profiles WHERE id = ?`
          )
          .get(user.supervisor_id) as Record<string, unknown> | undefined) || null
      : null;

  if (effectiveWoIds !== null && effectiveWoIds.length === 0) {
    res.json({
      profile,
      permissions,
      assigned_locations: [],
      summary: {
        total_workers: 0,
        today_present: 0,
        today_marked: 0,
        pending_attendance_drafts: 0,
        material_items_count: 0,
        low_stock_count: 0,
        work_progress_entries: 0,
      },
      workers: [],
      recent_work_progress: [],
    });
    return;
  }

  const woPh = effectiveWoIds ? effectiveWoIds.map(() => '?').join(',') : '';
  const woClause = (col: string) => (effectiveWoIds === null ? '1=1' : `${col} IN (${woPh})`);
  const woParams = effectiveWoIds === null ? [] : effectiveWoIds;

  const assignedLocations =
    effectiveWoIds === null
      ? db.prepare(`SELECT id, name, work_type, is_active FROM locations WHERE COALESCE(is_deleted, 0) = 0 ORDER BY name ASC`).all()
      : db
          .prepare(
            `SELECT DISTINCT l.id, l.name, l.work_type, l.is_active
             FROM locations l
             JOIN contracts c ON c.location_id = l.id
             WHERE COALESCE(l.is_deleted, 0) = 0 AND COALESCE(c.is_deleted, 0) = 0 AND c.id IN (${woPh})
             ORDER BY l.name ASC`
          )
          .all(...effectiveWoIds);

  const today = new Date().toISOString().slice(0, 10);

  let totalWorkers = 0;
  let workers: Array<Record<string, unknown>> = [];
  if (permissions.can_view_workers) {
    workers = db
      .prepare(
        `SELECT w.id, COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
                w.name, w.designation, w.work_type, w.mobile, w.is_active, w.location_id, w.contract_id,
                l.name as location_name, c.work_order_number
         FROM workers w
         JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE COALESCE(w.is_deleted, 0) = 0 AND ${woClause('w.contract_id')}
         ORDER BY w.name ASC
         LIMIT 200`
      )
      .all(...woParams) as Array<Record<string, unknown>>;
    totalWorkers = workers.length;
  }

  let todayPresent = 0;
  let todayMarked = 0;
  let pendingDrafts = 0;
  if (permissions.can_submit_attendance) {
    const attRow = db
      .prepare(
        `SELECT
           COUNT(*) as marked,
           SUM(CASE WHEN a.status IN ('Present', 'Half-Day') THEN 1 ELSE 0 END) as present_cnt
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE ${woClause('COALESCE(a.contract_id, w.contract_id)')} AND a.attendance_date = ?`
      )
      .get(...woParams, today) as { marked: number; present_cnt: number };
    todayMarked = Number(attRow?.marked || 0);
    todayPresent = Number(attRow?.present_cnt || 0);

    const draftRow = db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE ${woClause('COALESCE(a.contract_id, w.contract_id)')} AND a.approval_status IN ('Draft', 'Rejected')`
      )
      .get(...woParams) as { cnt: number };
    pendingDrafts = Number(draftRow?.cnt || 0);
  }

  let materialItemsCount = 0;
  let lowStockCount = 0;
  if (permissions.can_view_materials) {
    const items = db
      .prepare(
        `SELECT mi.id, mi.opening_stock, mi.min_stock_level,
                COALESCE((SELECT SUM(CASE
                  WHEN t.transaction_type IN ('Received', 'Returned', 'Transfer In') THEN t.quantity
                  WHEN t.transaction_type IN ('Issued', 'Transfer Out') THEN -t.quantity
                  WHEN t.transaction_type = 'Adjustment' THEN t.quantity
                  ELSE 0 END)
                  FROM material_stock_transactions t
                  WHERE t.material_item_id = mi.id AND COALESCE(t.is_deleted, 0) = 0 AND t.approval_status = 'Approved'), 0) as net_delta
         FROM material_items mi
         WHERE COALESCE(mi.is_deleted, 0) = 0 AND ${woClause('mi.contract_id')}`
      )
      .all(...woParams) as Array<{ opening_stock: number; min_stock_level: number; net_delta: number }>;
    materialItemsCount = items.length;
    lowStockCount = items.filter((it) => {
      const avail = Number(it.opening_stock || 0) + Number(it.net_delta || 0);
      return avail <= Number(it.min_stock_level || 0);
    }).length;
  }

  let workProgressEntries = 0;
  let recentWorkProgress: Array<Record<string, unknown>> = [];
  if (permissions.can_submit_work_progress) {
    recentWorkProgress = db
      .prepare(
        `SELECT pw.id, pw.work_date, pw.work_description as area_description,
                COALESCE(pw.quantity, pw.area, 0) as quantity_done,
                pw.unit,
                CASE
                  WHEN COALESCE(pw.progress_percent, 0) >= 100 THEN 'Completed'
                  WHEN COALESCE(pw.progress_percent, 0) > 0 THEN (CAST(ROUND(pw.progress_percent) AS TEXT) || '% Done')
                  ELSE 'In Progress'
                END as status,
                l.name as location_name,
                c.work_order_number
         FROM painting_works pw
         JOIN locations l ON l.id = pw.location_id
         LEFT JOIN contracts c ON c.id = pw.contract_id
         WHERE COALESCE(pw.is_deleted, 0) = 0 AND ${woClause('pw.contract_id')}
         ORDER BY pw.work_date DESC, pw.id DESC
         LIMIT 10`
      )
      .all(...woParams) as Array<Record<string, unknown>>;
    workProgressEntries = recentWorkProgress.length;
  }

  res.json({
    profile,
    permissions,
    assigned_locations: assignedLocations,
    summary: {
      total_workers: totalWorkers,
      today_present: todayPresent,
      today_marked: todayMarked,
      pending_attendance_drafts: pendingDrafts,
      material_items_count: materialItemsCount,
      low_stock_count: lowStockCount,
      work_progress_entries: workProgressEntries,
    },
    workers,
    recent_work_progress: recentWorkProgress,
  });
});
