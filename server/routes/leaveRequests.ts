import { Router } from 'express';
import { db } from '../db.ts';
import {
  canAccessLocation,
  getManagerLocationIds,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';

export const leaveRequestsRouter = Router();

export const VALID_LEAVE_TYPES = [
  'Casual Leave',
  'Sick Leave',
  'Medical Leave',
  'Emergency Leave',
  'Festival / Home Leave',
  'Unpaid Leave',
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val: string): boolean {
  if (!DATE_RE.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function enumerateDatesInclusive(fromDate: string, toDate: string): string[] {
  const [fy, fm, fd] = fromDate.split('-').map(Number);
  const [ty, tm, td] = toDate.split('-').map(Number);
  const start = new Date(Date.UTC(fy, fm - 1, fd));
  const end = new Date(Date.UTC(ty, tm - 1, td));
  const out: string[] = [];
  const cursor = new Date(start.getTime());
  while (cursor.getTime() <= end.getTime()) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (out.length > 95) break;
  }
  return out;
}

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

function syncApprovedLeaveToAttendance(opts: {
  leaveId: number;
  workerId: number;
  locationId: number;
  contractId: number | null;
  workOrderNumber: string;
  dailyWage: number;
  leaveType: string;
  fromDate: string;
  toDate: string;
  isHalfDay: boolean;
  overwritePresent: boolean;
  reviewerId: number;
  reviewerName: string;
}): { syncedDates: string[]; skippedDates: string[] } {
  const dates = enumerateDatesInclusive(opts.fromDate, opts.toDate);
  const targetStatus = opts.isHalfDay ? 'Half-Day' : 'Leave';
  const remarkTag = `Leave Request #${opts.leaveId} (${opts.leaveType})`;
  const syncedDates: string[] = [];
  const skippedDates: string[] = [];

  const getExistingStmt = db.prepare(
    `SELECT id, status FROM attendance WHERE worker_id = ? AND attendance_date = ?`
  );
  const insertAttStmt = db.prepare(
    `INSERT INTO attendance
      (worker_id, location_id, contract_id, work_order_number, attendance_date, status, wage_snapshot,
       is_approved, approval_status, submitted_by, submitted_at, approved_by, approved_at, remarks, marked_by, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'Approved', ?, datetime('now'), ?, datetime('now'), ?, ?, ?, datetime('now'))`
  );
  const updateAttStmt = db.prepare(
    `UPDATE attendance
     SET status = ?, is_approved = 1, approval_status = 'Approved', approved_by = ?, approved_at = datetime('now'),
         remarks = ?, updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  );
  const insertAuditStmt = db.prepare(
    `INSERT INTO attendance_audit
      (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const dt of dates) {
    const existing = getExistingStmt.get(opts.workerId, dt) as { id: number; status: string } | undefined;
    if (existing) {
      if (existing.status === 'Present' && !opts.overwritePresent) {
        skippedDates.push(dt);
        continue;
      }
      updateAttStmt.run(targetStatus, opts.reviewerId, remarkTag, opts.reviewerId, existing.id);
      insertAuditStmt.run(
        existing.id,
        opts.workerId,
        dt,
        existing.status,
        targetStatus,
        `Approved ${remarkTag}`,
        opts.reviewerId,
        opts.reviewerName
      );
      syncedDates.push(dt);
    } else {
      const info = insertAttStmt.run(
        opts.workerId,
        opts.locationId,
        opts.contractId,
        opts.workOrderNumber,
        dt,
        targetStatus,
        opts.dailyWage,
        opts.reviewerId,
        opts.reviewerId,
        remarkTag,
        opts.reviewerId,
        opts.reviewerId
      );
      insertAuditStmt.run(
        Number(info.lastInsertRowid),
        opts.workerId,
        dt,
        'Unmarked',
        targetStatus,
        `Approved ${remarkTag}`,
        opts.reviewerId,
        opts.reviewerName
      );
      syncedDates.push(dt);
    }
  }

  return { syncedDates, skippedDates };
}

// ================= LEAVE REQUESTS: LIST & SUMMARY =================

leaveRequestsRouter.get('/leave-requests/pending-count', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = locationScopeSql(req, 'lr.location_id');
  const row = db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM worker_leave_requests lr
       JOIN workers w ON w.id = lr.worker_id
       WHERE lr.is_deleted = 0 AND w.is_deleted = 0 AND lr.status = 'Pending' AND ${scope.clause}`
    )
    .get(...scope.params) as { cnt: number };
  res.json({ pending_count: Number(row?.cnt || 0) });
});

leaveRequestsRouter.get('/leave-requests', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const params: unknown[] = [];
  let where = 'lr.is_deleted = 0 AND w.is_deleted = 0';

  if (user.role === 'staff') {
    if (!user.worker_id) {
      res.json({
        requests: [],
        summary: { pending: 0, approved: 0, rejected: 0, cancelled: 0, total_approved_days: 0, currently_on_leave: 0 },
      });
      return;
    }
    where += ' AND lr.worker_id = ?';
    params.push(user.worker_id);
  } else {
    const scope = locationScopeSql(req, 'lr.location_id');
    where += ` AND ${scope.clause}`;
    params.push(...scope.params);
  }

  if (req.query.status && ['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(String(req.query.status))) {
    where += ' AND lr.status = ?';
    params.push(String(req.query.status));
  }
  if (req.query.location_id && user.role !== 'staff') {
    where += ' AND lr.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.worker_id && user.role !== 'staff') {
    where += ' AND lr.worker_id = ?';
    params.push(Number(req.query.worker_id));
  }
  if (req.query.leave_type && (VALID_LEAVE_TYPES as readonly string[]).includes(String(req.query.leave_type))) {
    where += ' AND lr.leave_type = ?';
    params.push(String(req.query.leave_type));
  }
  if (req.query.month && /^\d{4}-\d{2}$/.test(String(req.query.month))) {
    const m = String(req.query.month);
    where += ` AND (substr(lr.from_date, 1, 7) = ? OR substr(lr.to_date, 1, 7) = ?)`;
    params.push(m, m);
  }
  if (req.query.search && String(req.query.search).trim()) {
    const q = `%${String(req.query.search).trim().toLowerCase()}%`;
    where += ` AND (LOWER(w.name) LIKE ? OR LOWER(w.staff_code) LIKE ? OR LOWER(w.mobile) LIKE ? OR LOWER(lr.reason) LIKE ?)`;
    params.push(q, q, q, q);
  }

  const requests = db
    .prepare(
      `SELECT lr.*,
              w.name as worker_name, w.staff_code, w.mobile as worker_mobile, w.designation, w.is_active as worker_is_active,
              l.name as location_name,
              ru.full_name as reviewed_by_name,
              cu.full_name as created_by_name
       FROM worker_leave_requests lr
       JOIN workers w ON w.id = lr.worker_id
       JOIN locations l ON l.id = lr.location_id
       LEFT JOIN users ru ON ru.id = lr.reviewed_by
       LEFT JOIN users cu ON cu.id = lr.created_by
       WHERE ${where}
       ORDER BY CASE WHEN lr.status = 'Pending' THEN 0 ELSE 1 END, lr.from_date DESC, lr.id DESC
       LIMIT 300`
    )
    .all(...params) as Array<{
      id: number;
      status: string;
      from_date: string;
      to_date: string;
      total_days: number;
    }>;

  const today = new Date().toISOString().slice(0, 10);
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  let cancelled = 0;
  let total_approved_days = 0;
  let currently_on_leave = 0;

  for (const r of requests) {
    if (r.status === 'Pending') pending++;
    else if (r.status === 'Approved') {
      approved++;
      total_approved_days += Number(r.total_days || 0);
      if (r.from_date <= today && r.to_date >= today) currently_on_leave++;
    } else if (r.status === 'Rejected') rejected++;
    else if (r.status === 'Cancelled') cancelled++;
  }

  res.json({
    requests,
    summary: {
      pending,
      approved,
      rejected,
      cancelled,
      total_approved_days: Math.round(total_approved_days * 10) / 10,
      currently_on_leave,
    },
  });
});

// ================= APPLY / RECORD LEAVE REQUEST =================

leaveRequestsRouter.post('/leave-requests', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const body = (req.body ?? {}) as Record<string, unknown>;

  const leaveType = String(body.leave_type || 'Casual Leave').trim();
  const fromDate = String(body.from_date || '').trim();
  const toDate = String(body.to_date || body.from_date || '').trim();
  const isHalfDay = Boolean(body.is_half_day);
  const reason = String(body.reason || '').trim();
  const autoApproveRequested = Boolean(body.auto_approve) && (user.role === 'admin' || user.role === 'manager');
  const overwritePresent = Boolean(body.overwrite_present);

  if (!(VALID_LEAVE_TYPES as readonly string[]).includes(leaveType)) {
    res.status(400).json({ error: `Invalid leave type. Allowed: ${VALID_LEAVE_TYPES.join(', ')}` });
    return;
  }
  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate)) {
    res.status(400).json({ error: 'Valid From Date and To Date (YYYY-MM-DD) are required' });
    return;
  }
  if (toDate < fromDate) {
    res.status(400).json({ error: 'To Date cannot be earlier than From Date' });
    return;
  }
  if (reason.length < 3) {
    res.status(400).json({ error: 'Please provide a leave reason (minimum 3 characters)' });
    return;
  }

  const dates = enumerateDatesInclusive(fromDate, toDate);
  if (dates.length === 0 || dates.length > 90) {
    res.status(400).json({ error: 'Leave duration must be between 1 and 90 days per application' });
    return;
  }
  if (isHalfDay && dates.length > 1) {
    res.status(400).json({ error: 'Half-Day leave is only allowed for a single date (From Date must equal To Date)' });
    return;
  }
  const totalDays = isHalfDay ? 0.5 : dates.length;

  let targetWorkerId: number | null = null;
  if (user.role === 'staff') {
    if (!user.worker_id) {
      res.status(400).json({ error: 'Your account is not linked to a worker profile yet' });
      return;
    }
    targetWorkerId = user.worker_id;
  } else {
    targetWorkerId = Number(body.worker_id);
    if (!Number.isInteger(targetWorkerId) || targetWorkerId <= 0) {
      res.status(400).json({ error: 'Please select a valid worker/staff member' });
      return;
    }
  }

  const worker = db
    .prepare(
      `SELECT w.id, w.name, w.staff_code, w.location_id, w.contract_id, w.daily_wage, w.is_active,
              COALESCE(c.work_order_number, '') as work_order_number
       FROM workers w
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE w.id = ? AND w.is_deleted = 0`
    )
    .get(targetWorkerId) as
    | {
        id: number;
        name: string;
        staff_code: string;
        location_id: number;
        contract_id: number | null;
        daily_wage: number;
        is_active: number;
        work_order_number: string;
      }
    | undefined;

  if (!worker) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  if (user.role === 'manager' && !canAccessLocation(user, worker.location_id)) {
    res.status(403).json({ error: 'You are not authorized to record leave for workers at this location' });
    return;
  }

  // Prevent overlapping Pending or Approved leave requests for the same worker
  const overlap = db
    .prepare(
      `SELECT id, from_date, to_date, status
       FROM worker_leave_requests
       WHERE worker_id = ? AND is_deleted = 0 AND status IN ('Pending', 'Approved')
         AND NOT (to_date < ? OR from_date > ?)
       LIMIT 1`
    )
    .get(worker.id, fromDate, toDate) as { id: number; from_date: string; to_date: string; status: string } | undefined;

  if (overlap) {
    res.status(400).json({
      error: `Overlapping ${overlap.status} leave request (#${overlap.id}: ${overlap.from_date} to ${overlap.to_date}) already exists for ${worker.name}`,
    });
    return;
  }

  const outcome = db.transaction(() => {
    const initialStatus = autoApproveRequested ? 'Approved' : 'Pending';
    const info = db
      .prepare(
        `INSERT INTO worker_leave_requests
          (worker_id, user_id, location_id, leave_type, from_date, to_date, total_days, is_half_day, reason,
           status, reviewed_by, review_remarks, reviewed_at, synced_to_attendance, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        worker.id,
        user.role === 'staff' ? user.id : null,
        worker.location_id,
        leaveType,
        fromDate,
        toDate,
        totalDays,
        isHalfDay ? 1 : 0,
        reason,
        initialStatus,
        autoApproveRequested ? user.id : null,
        autoApproveRequested ? String(body.review_remarks || 'Auto-approved on entry').trim() : '',
        autoApproveRequested ? new Date().toISOString() : null,
        autoApproveRequested ? 1 : 0,
        user.id
      );

    const leaveId = Number(info.lastInsertRowid);
    let syncInfo: { syncedDates: string[]; skippedDates: string[] } = { syncedDates: [], skippedDates: [] };

    if (autoApproveRequested) {
      syncInfo = syncApprovedLeaveToAttendance({
        leaveId,
        workerId: worker.id,
        locationId: worker.location_id,
        contractId: worker.contract_id,
        workOrderNumber: worker.work_order_number,
        dailyWage: worker.daily_wage,
        leaveType,
        fromDate,
        toDate,
        isHalfDay,
        overwritePresent,
        reviewerId: user.id,
        reviewerName: user.full_name,
      });
    }

    return { leaveId, status: initialStatus, syncInfo };
  })();

  logActivity(
    user,
    autoApproveRequested ? 'LEAVE_RECORDED_AND_APPROVED' : 'LEAVE_REQUESTED',
    'Leave Management',
    outcome.leaveId,
    `${worker.name} (${worker.staff_code || `#${worker.id}`}): ${leaveType} ${fromDate} to ${toDate} (${totalDays} day(s)) — ${outcome.status}`
  );

  res.status(201).json({
    id: outcome.leaveId,
    status: outcome.status,
    total_days: totalDays,
    synced_dates: outcome.syncInfo.syncedDates,
    skipped_dates: outcome.syncInfo.skippedDates,
  });
});

// ================= APPROVE / REJECT LEAVE REQUEST =================

leaveRequestsRouter.patch('/leave-requests/:id/review', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { action, review_remarks = '', overwrite_present = false } = (req.body ?? {}) as Record<string, unknown>;

  if (action !== 'approve' && action !== 'reject') {
    res.status(400).json({ error: 'Action must be either approve or reject' });
    return;
  }

  const leave = db
    .prepare(
      `SELECT lr.*, w.name as worker_name, w.staff_code, w.contract_id, w.daily_wage,
              COALESCE(c.work_order_number, '') as work_order_number
       FROM worker_leave_requests lr
       JOIN workers w ON w.id = lr.worker_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE lr.id = ? AND lr.is_deleted = 0`
    )
    .get(id) as
    | {
        id: number;
        worker_id: number;
        location_id: number;
        leave_type: string;
        from_date: string;
        to_date: string;
        total_days: number;
        is_half_day: number;
        status: string;
        worker_name: string;
        staff_code: string;
        contract_id: number | null;
        daily_wage: number;
        work_order_number: string;
      }
    | undefined;

  if (!leave) {
    res.status(404).json({ error: 'Leave request not found' });
    return;
  }
  if (!canAccessLocation(req.user!, leave.location_id)) {
    res.status(403).json({ error: 'Access denied for this site location' });
    return;
  }
  if (leave.status !== 'Pending') {
    res.status(409).json({ error: `Leave request #${id} is already ${leave.status} and cannot be reviewed again` });
    return;
  }

  const remarks = String(review_remarks || '').trim().slice(0, 400);
  if (action === 'reject' && remarks.length < 3) {
    res.status(400).json({ error: 'Please provide a brief rejection reason (minimum 3 characters)' });
    return;
  }

  const result = db.transaction(() => {
    if (action === 'reject') {
      db.prepare(
        `UPDATE worker_leave_requests
         SET status = 'Rejected', reviewed_by = ?, review_remarks = ?, reviewed_at = datetime('now'),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, remarks, id);
      return { status: 'Rejected', syncedDates: [] as string[], skippedDates: [] as string[] };
    }

    db.prepare(
      `UPDATE worker_leave_requests
       SET status = 'Approved', reviewed_by = ?, review_remarks = ?, reviewed_at = datetime('now'),
           synced_to_attendance = 1, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, remarks, id);

    const syncInfo = syncApprovedLeaveToAttendance({
      leaveId: leave.id,
      workerId: leave.worker_id,
      locationId: leave.location_id,
      contractId: leave.contract_id,
      workOrderNumber: leave.work_order_number,
      dailyWage: leave.daily_wage,
      leaveType: leave.leave_type,
      fromDate: leave.from_date,
      toDate: leave.to_date,
      isHalfDay: Boolean(leave.is_half_day),
      overwritePresent: Boolean(overwrite_present),
      reviewerId: req.user!.id,
      reviewerName: req.user!.full_name,
    });

    return { status: 'Approved', ...syncInfo };
  })();

  logActivity(
    req.user,
    action === 'approve' ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED',
    'Leave Management',
    id,
    `${result.status} leave #${id} for ${leave.worker_name} (${leave.from_date} to ${leave.to_date})${
      result.syncedDates.length ? ` — synced ${result.syncedDates.length} day(s) to attendance` : ''
    }`
  );

  res.json({
    ok: true,
    status: result.status,
    synced_dates: result.syncedDates,
    skipped_dates: result.skippedDates,
  });
});

// ================= CANCEL LEAVE REQUEST (WITH ATOMIC ATTENDANCE ROLLBACK) =================

leaveRequestsRouter.post('/leave-requests/:id/cancel', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const user = req.user!;
  const reason = String(req.body?.reason || '').trim().slice(0, 300);

  const leave = db
    .prepare(
      `SELECT lr.*, w.name as worker_name
       FROM worker_leave_requests lr
       JOIN workers w ON w.id = lr.worker_id
       WHERE lr.id = ? AND lr.is_deleted = 0`
    )
    .get(id) as
    | {
        id: number;
        worker_id: number;
        location_id: number;
        from_date: string;
        to_date: string;
        status: string;
        synced_to_attendance: number;
        review_remarks: string;
        worker_name: string;
      }
    | undefined;

  if (!leave) {
    res.status(404).json({ error: 'Leave request not found' });
    return;
  }

  if (user.role === 'staff') {
    if (!user.worker_id || leave.worker_id !== user.worker_id) {
      res.status(403).json({ error: 'You can only cancel your own leave requests' });
      return;
    }
    if (leave.status !== 'Pending') {
      res.status(403).json({ error: 'Only Pending leave requests can be cancelled by staff. Contact your site manager or Admin.' });
      return;
    }
  } else {
    if (!canAccessLocation(user, leave.location_id)) {
      res.status(403).json({ error: 'Access denied for this site location' });
      return;
    }
    if (leave.status !== 'Pending' && leave.status !== 'Approved') {
      res.status(409).json({ error: `Cannot cancel a leave request that is already ${leave.status}` });
      return;
    }
  }

  const revertedAttendanceDays = db.transaction(() => {
    let reverted = 0;
    if (leave.status === 'Approved' && leave.synced_to_attendance) {
      const tagPrefix = `Leave Request #${leave.id} (%`;
      const syncedRows = db
        .prepare(
          `SELECT id, attendance_date, status
           FROM attendance
           WHERE worker_id = ? AND attendance_date >= ? AND attendance_date <= ?
             AND status IN ('Leave', 'Half-Day') AND remarks LIKE ?`
        )
        .all(leave.worker_id, leave.from_date, leave.to_date, tagPrefix) as Array<{
        id: number;
        attendance_date: string;
        status: string;
      }>;

      const delAttStmt = db.prepare(`DELETE FROM attendance WHERE id = ?`);
      const auditStmt = db.prepare(
        `INSERT INTO attendance_audit
          (attendance_id, worker_id, attendance_date, old_status, new_status, reason, changed_by, changed_by_name)
         VALUES (?, ?, ?, ?, 'Unmarked', ?, ?, ?)`
      );

      for (const row of syncedRows) {
        auditStmt.run(
          row.id,
          leave.worker_id,
          row.attendance_date,
          row.status,
          `Cancelled Leave Request #${leave.id}${reason ? `: ${reason}` : ''}`,
          user.id,
          user.full_name
        );
        delAttStmt.run(row.id);
        reverted++;
      }
    }

    const combinedRemarks = reason
      ? [leave.review_remarks, `Cancelled by ${user.full_name}: ${reason}`].filter(Boolean).join(' | ')
      : leave.review_remarks || `Cancelled by ${user.full_name}`;

    db.prepare(
      `UPDATE worker_leave_requests
       SET status = 'Cancelled', review_remarks = ?, synced_to_attendance = 0, updated_at = datetime('now')
       WHERE id = ?`
    ).run(combinedRemarks, leave.id);

    return reverted;
  })();

  logActivity(
    user,
    'LEAVE_CANCELLED',
    'Leave Management',
    leave.id,
    `Cancelled leave #${leave.id} for ${leave.worker_name} (${leave.from_date} to ${leave.to_date})${
      revertedAttendanceDays ? ` — rolled back ${revertedAttendanceDays} attendance day(s)` : ''
    }`
  );

  res.json({ ok: true, status: 'Cancelled', reverted_attendance_days: revertedAttendanceDays });
});

// ================= WORKER EXIT / LEFT-JOB & REJOIN (PRESERVES ALL HISTORY) =================

leaveRequestsRouter.post('/workers/:id/mark-left', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const worker = db
    .prepare(`SELECT id, name, staff_code, location_id, is_active FROM workers WHERE id = ? AND is_deleted = 0`)
    .get(id) as
    | { id: number; name: string; staff_code: string; location_id: number; is_active: number }
    | undefined;

  if (!worker) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  if (!canAccessLocation(req.user!, worker.location_id)) {
    res.status(403).json({ error: 'Access denied for this site location' });
    return;
  }

  const leavingDate = String(req.body?.leaving_date || new Date().toISOString().slice(0, 10)).trim();
  const exitReason = String(req.body?.exit_reason || '').trim().slice(0, 400);

  if (!isValidIsoDate(leavingDate)) {
    res.status(400).json({ error: 'Valid leaving date (YYYY-MM-DD) is required' });
    return;
  }
  if (exitReason.length < 3) {
    res.status(400).json({ error: 'Please specify an exit/leaving reason (minimum 3 characters)' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE workers
       SET is_active = 0, leaving_date = ?, exit_reason = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(leavingDate, exitReason, req.user!.id, id);
  })();

  logActivity(
    req.user,
    'WORKER_MARKED_LEFT',
    'Leave Management',
    id,
    `Marked ${worker.name} (${worker.staff_code || `#${id}`}) as Left/Inactive effective ${leavingDate}. Reason: ${exitReason}`
  );

  res.json({ ok: true, is_active: 0, leaving_date: leavingDate, exit_reason: exitReason });
});

leaveRequestsRouter.post('/workers/:id/rejoin', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const worker = db
    .prepare(`SELECT id, name, staff_code, location_id, is_active FROM workers WHERE id = ? AND is_deleted = 0`)
    .get(id) as
    | { id: number; name: string; staff_code: string; location_id: number; is_active: number }
    | undefined;

  if (!worker) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  if (!canAccessLocation(req.user!, worker.location_id)) {
    res.status(403).json({ error: 'Access denied for this site location' });
    return;
  }

  const remarks = String(req.body?.remarks || 'Reactivated / Rejoined site duty').trim().slice(0, 300);

  db.transaction(() => {
    db.prepare(
      `UPDATE workers
       SET is_active = 1, leaving_date = '', exit_reason = '', updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, id);
  })();

  logActivity(
    req.user,
    'WORKER_REJOINED',
    'Leave Management',
    id,
    `Reactivated / Rejoined ${worker.name} (${worker.staff_code || `#${id}`}). Remarks: ${remarks}`
  );

  res.json({ ok: true, is_active: 1 });
});
