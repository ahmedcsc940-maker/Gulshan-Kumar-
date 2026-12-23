import { Router } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import { generateNextStaffCode, logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { persistNowToCloudSql } from '../cloudSqlPersistence.ts';
import {
  calculateDailyAttendanceFromRawPunches,
  getDeviceConfigRow,
  postCalculatedToAttendanceRegister,
} from './biometricAttendance.ts';
import {
  evaluateWorkerDuplicateAgainstDb,
  normalizeWorkerDob,
  normalizeWorkerName,
  upsertWorkerDuplicateReview,
  type DuplicateCheckStatus,
  type DuplicateWarningLabel,
  type DuplicateWorkerMatch,
} from '../workerDuplicateDetector.ts';
import {
  filterPunchesByCooldown,
  getPunchCooldownMinutes,
  parsePunchDateTimeToMs,
} from '../punchDeduplication.ts';

export const biometricWorkOrderAssignmentsRouter = Router();

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(val || '').trim());
}

function isValidIsoMonth(val: string): boolean {
  return /^\d{4}-\d{2}$/.test(String(val || '').trim());
}

function monthBounds(month: string): { fromDate: string; toDate: string } {
  const [yStr, mStr] = month.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    fromDate: `${month}-01`,
    toDate: `${month}-${String(lastDay).padStart(2, '0')}`,
  };
}

function resolveDateRangeFromQuery(q: Record<string, unknown>): {
  fromDate: string;
  toDate: string;
  month: string;
} {
  const singleDate = typeof q.date === 'string' && isValidIsoDate(q.date) ? q.date.trim() : '';
  if (singleDate) {
    return { fromDate: singleDate, toDate: singleDate, month: singleDate.slice(0, 7) };
  }
  const fromQ = typeof q.from_date === 'string' && isValidIsoDate(q.from_date) ? q.from_date.trim() : '';
  const toQ = typeof q.to_date === 'string' && isValidIsoDate(q.to_date) ? q.to_date.trim() : '';
  if (fromQ && toQ && fromQ <= toQ) {
    return { fromDate: fromQ, toDate: toQ, month: fromQ.slice(0, 7) };
  }
  const monthQ = typeof q.month === 'string' && isValidIsoMonth(q.month)
    ? q.month.trim()
    : new Date().toISOString().slice(0, 7);
  const bounds = monthBounds(monthQ);
  return { fromDate: bounds.fromDate, toDate: bounds.toDate, month: monthQ };
}

interface AssignmentRow {
  id: number;
  device_emp_code: string;
  worker_id: number | null;
  attendance_date: string;
  attendance_month: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  client_name: string;
  assignment_mode: 'individual' | 'bulk' | 'monthly';
  remarks: string;
  assigned_by: number | null;
  assigned_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface UnifiedImportedAttendanceRow {
  record_key: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  attendance_date: string;
  attendance_month: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  late_minutes: number;
  status: string;
  shift_name: string;
  source_origin: 'raw_punches' | 'attendance_register' | 'both';
  attendance_id: number | null;
  approval_status: string;
  is_assigned: boolean;
  assigned_location_id: number | null;
  assigned_location_name: string;
  assigned_contract_id: number | null;
  assigned_work_order_number: string;
  assigned_client_name: string;
  assignment_mode: string;
  assignment_remarks: string;
  assigned_by_name: string;
  assigned_at: string;
  default_location_id: number | null;
  default_location_name: string;
  default_contract_id: number | null;
  default_work_order_number: string;
  is_unmatched: boolean;
  missing_punch: boolean;
  manual_punch_count: number;
  manual_punches: Array<{
    id: number;
    punch_date: string;
    punch_time: string;
    punch_direction: 'IN' | 'OUT';
    reason: string;
    created_by_name: string;
    created_at: string;
  }>;
  has_duplicate_flag: boolean;
  duplicate_flag_reason: string;
}

/**
 * Builds the unified Team Office imported attendance dataset for a date range,
 * joining raw punches + existing Biometric attendance rows + explicit manual Work Order assignments,
 * without ever mutating original punching timestamps.
 */
function buildUnifiedImportedRecords(fromDate: string, toDate: string): UnifiedImportedAttendanceRow[] {
  const cfg = getDeviceConfigRow();
  const calculated = calculateDailyAttendanceFromRawPunches(fromDate, toDate, cfg);

  // Detect repeat punches within cooldown window (default 30 min) after 1st punch
  const cooldownMinutes = getPunchCooldownMinutes();
  const cooldownSec = cooldownMinutes * 60;
  const dupPunchesByEmpDate = new Map<string, string>();
  const rawPunchRows = db
    .prepare(
      `SELECT LOWER(TRIM(device_emp_code)) as emp_key, punch_date, punch_timestamp
       FROM biometric_raw_punches
       WHERE punch_date >= ? AND punch_date <= ?
       ORDER BY emp_key ASC, punch_timestamp ASC`
    )
    .all(fromDate, toDate) as Array<{ emp_key: string; punch_date: string; punch_timestamp: string }>;

  let prevKey = '';
  let anchorMs = 0;
  for (const rp of rawPunchRows) {
    const key = `${rp.emp_key}|${rp.punch_date}`;
    const ms = Date.parse(rp.punch_timestamp.replace(' ', 'T') + 'Z');
    if (key !== prevKey) {
      prevKey = key;
      anchorMs = Number.isNaN(ms) ? 0 : ms;
      continue;
    }
    if (!Number.isNaN(ms) && anchorMs > 0) {
      const diffSec = Math.abs(ms - anchorMs) / 1000;
      if (cooldownSec > 0 && diffSec <= cooldownSec) {
        const diffMin = Math.round(diffSec / 60);
        dupPunchesByEmpDate.set(
          key,
          `Repeat punch within ${cooldownMinutes} min (${diffMin}m after punch) ignored & not counted`
        );
      } else {
        anchorMs = ms;
      }
    }
  }

  // Detect if multiple Team Office Empcodes are mapped to the same worker_id (potential duplicate identity)
  const dupMappedWorkers = new Map<number, string[]>();
  const mappingRows = db
    .prepare(
      `SELECT device_emp_code, worker_id FROM biometric_employee_mappings WHERE is_active = 1`
    )
    .all() as Array<{ device_emp_code: string; worker_id: number }>;
  const empCodeByWorkerId = new Map<number, string>();
  for (const m of mappingRows) {
    const arr = dupMappedWorkers.get(m.worker_id) || [];
    arr.push(m.device_emp_code);
    dupMappedWorkers.set(m.worker_id, arr);
    if (!empCodeByWorkerId.has(m.worker_id)) {
      empCodeByWorkerId.set(m.worker_id, m.device_emp_code);
    }
  }

  // Load explicit manual Work Order assignments for this range
  const assignRows = db
    .prepare(
      `SELECT a.*,
              COALESCE(l.name, '') as location_name,
              COALESCE(c.client_name, '') as client_name,
              COALESCE(NULLIF(a.work_order_number, ''), COALESCE(c.work_order_number, '')) as resolved_wo
       FROM biometric_attendance_assignments a
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       WHERE a.attendance_date >= ? AND a.attendance_date <= ?`
    )
    .all(fromDate, toDate) as Array<AssignmentRow & { resolved_wo: string }>;

  const assignByEmpDate = new Map<string, AssignmentRow>();
  const assignByWorkerDate = new Map<string, AssignmentRow>();
  for (const a of assignRows) {
    const normalized: AssignmentRow = {
      ...a,
      work_order_number: a.resolved_wo || a.work_order_number || '',
    };
    assignByEmpDate.set(`${a.device_emp_code.trim().toLowerCase()}|${a.attendance_date}`, normalized);
    if (a.worker_id) {
      assignByWorkerDate.set(`${a.worker_id}|${a.attendance_date}`, normalized);
    }
  }

  // Load existing Biometric attendance rows in the attendance register for this range
  const existingBioAttRows = db
    .prepare(
      `SELECT a.id, a.worker_id, a.attendance_date, a.location_id, a.contract_id,
              COALESCE(NULLIF(a.work_order_number, ''), COALESCE(c.work_order_number, '')) as work_order_number,
              COALESCE(c.client_name, '') as client_name,
              COALESCE(l.name, '') as location_name,
              a.status, a.working_hours, a.overtime_hours, a.first_in, a.last_out,
              a.total_punches, a.late_minutes, a.shift_name, a.approval_status, a.punch_reference,
              w.name as worker_name, COALESCE(w.staff_code, '') as staff_code,
              w.location_id as worker_default_location_id,
              COALESCE(wl.name, '') as worker_default_location_name,
              w.contract_id as worker_default_contract_id,
              COALESCE(wc.work_order_number, '') as worker_default_wo
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN contracts c ON c.id = a.contract_id
       LEFT JOIN locations wl ON wl.id = w.location_id
       LEFT JOIN contracts wc ON wc.id = w.contract_id
       WHERE a.attendance_date >= ? AND a.attendance_date <= ?
         AND a.attendance_source = 'Biometric'`
    )
    .all(fromDate, toDate) as Array<{
      id: number;
      worker_id: number;
      attendance_date: string;
      location_id: number | null;
      contract_id: number | null;
      work_order_number: string;
      client_name: string;
      location_name: string;
      status: string;
      working_hours: number;
      overtime_hours: number;
      first_in: string | null;
      last_out: string | null;
      total_punches: number;
      late_minutes: number;
      shift_name: string | null;
      approval_status: string;
      punch_reference: string | null;
      worker_name: string;
      staff_code: string;
      worker_default_location_id: number | null;
      worker_default_location_name: string;
      worker_default_contract_id: number | null;
      worker_default_wo: string;
    }>;

  const attByWorkerDate = new Map<string, (typeof existingBioAttRows)[number]>();
  for (const r of existingBioAttRows) {
    attByWorkerDate.set(`${r.worker_id}|${r.attendance_date}`, r);
  }

  const seenWorkerDates = new Set<string>();
  const rows: UnifiedImportedAttendanceRow[] = [];

  for (const calc of calculated) {
    const empLower = calc.device_emp_code.trim().toLowerCase();
    const empDateKey = `${empLower}|${calc.attendance_date}`;
    const workerDateKey = calc.worker_id ? `${calc.worker_id}|${calc.attendance_date}` : '';
    if (workerDateKey) seenWorkerDates.add(workerDateKey);

    const att = workerDateKey ? attByWorkerDate.get(workerDateKey) : undefined;
    const manual = assignByEmpDate.get(empDateKey) || (workerDateKey ? assignByWorkerDate.get(workerDateKey) : undefined);

    const dupReasons: string[] = [];
    const rapidDup = dupPunchesByEmpDate.get(empDateKey);
    if (rapidDup) dupReasons.push(rapidDup);
    if (calc.worker_id && (dupMappedWorkers.get(calc.worker_id)?.length || 0) > 1) {
      dupReasons.push(`Multiple Team Office IDs (${dupMappedWorkers.get(calc.worker_id)!.join(', ')}) mapped to this worker`);
    }

    rows.push({
      record_key: `${calc.device_emp_code}|${calc.attendance_date}`,
      device_emp_code: calc.device_emp_code,
      device_emp_name: calc.device_emp_name,
      worker_id: calc.worker_id,
      worker_name: calc.worker_name || calc.device_emp_name || calc.device_emp_code,
      staff_code: calc.staff_code || '',
      attendance_date: calc.attendance_date,
      attendance_month: calc.attendance_date.slice(0, 7),
      first_in: calc.first_in || att?.first_in || '',
      last_out: calc.last_out || att?.last_out || '',
      total_punches: calc.total_punches || att?.total_punches || 0,
      working_hours: calc.working_hours,
      overtime_hours: calc.overtime_hours,
      late_minutes: calc.late_minutes,
      status: calc.status,
      shift_name: calc.shift_name || att?.shift_name || '',
      source_origin: att ? 'both' : 'raw_punches',
      attendance_id: att?.id ?? null,
      approval_status: att?.approval_status || calc.existing_approval_status || 'Not Posted',
      is_assigned: Boolean(manual),
      assigned_location_id: manual?.location_id ?? null,
      assigned_location_name: manual?.location_name || '',
      assigned_contract_id: manual?.contract_id ?? null,
      assigned_work_order_number: manual?.work_order_number || '',
      assigned_client_name: manual?.client_name || '',
      assignment_mode: manual?.assignment_mode || '',
      assignment_remarks: manual?.remarks || '',
      assigned_by_name: manual?.assigned_by_name || '',
      assigned_at: manual?.updated_at || '',
      default_location_id: calc.location_id ?? att?.worker_default_location_id ?? null,
      default_location_name: calc.location_name || att?.worker_default_location_name || '',
      default_contract_id: calc.contract_id ?? att?.worker_default_contract_id ?? null,
      default_work_order_number: calc.work_order_number || att?.worker_default_wo || '',
      is_unmatched: !calc.worker_id,
      missing_punch: calc.missing_punch,
      manual_punch_count: calc.manual_punch_count || 0,
      manual_punches: calc.manual_punches || [],
      has_duplicate_flag: dupReasons.length > 0,
      duplicate_flag_reason: dupReasons.join(' · '),
    });
  }

  // Also include any pre-existing Biometric attendance register rows that don't have raw punch rows in this range
  for (const att of existingBioAttRows) {
    const workerDateKey = `${att.worker_id}|${att.attendance_date}`;
    if (seenWorkerDates.has(workerDateKey)) continue;

    const refEmp = String(att.punch_reference || '').startsWith('BIO:')
      ? String(att.punch_reference).slice(4).trim()
      : empCodeByWorkerId.get(att.worker_id) || att.staff_code || `W-${att.worker_id}`;
    const empDateKey = `${refEmp.toLowerCase()}|${att.attendance_date}`;
    const manual = assignByEmpDate.get(empDateKey) || assignByWorkerDate.get(workerDateKey);

    rows.push({
      record_key: `${refEmp}|${att.attendance_date}`,
      device_emp_code: refEmp,
      device_emp_name: att.worker_name,
      worker_id: att.worker_id,
      worker_name: att.worker_name,
      staff_code: att.staff_code || '',
      attendance_date: att.attendance_date,
      attendance_month: att.attendance_date.slice(0, 7),
      first_in: att.first_in || '',
      last_out: att.last_out || '',
      total_punches: Number(att.total_punches || 0),
      working_hours: Number(att.working_hours || 0),
      overtime_hours: Number(att.overtime_hours || 0),
      late_minutes: Number(att.late_minutes || 0),
      status: att.status,
      shift_name: att.shift_name || '',
      source_origin: 'attendance_register',
      attendance_id: att.id,
      approval_status: att.approval_status || 'Draft',
      is_assigned: Boolean(manual),
      assigned_location_id: manual?.location_id ?? null,
      assigned_location_name: manual?.location_name || '',
      assigned_contract_id: manual?.contract_id ?? null,
      assigned_work_order_number: manual?.work_order_number || '',
      assigned_client_name: manual?.client_name || '',
      assignment_mode: manual?.assignment_mode || '',
      assignment_remarks: manual?.remarks || '',
      assigned_by_name: manual?.assigned_by_name || '',
      assigned_at: manual?.updated_at || '',
      default_location_id: att.worker_default_location_id ?? att.location_id ?? null,
      default_location_name: att.worker_default_location_name || att.location_name || '',
      default_contract_id: att.worker_default_contract_id ?? att.contract_id ?? null,
      default_work_order_number: att.worker_default_wo || att.work_order_number || '',
      is_unmatched: false,
      missing_punch: Number(att.total_punches || 0) < 2 || !att.first_in || !att.last_out,
      manual_punch_count: 0,
      manual_punches: [],
      has_duplicate_flag: false,
      duplicate_flag_reason: '',
    });
  }

  // Flag duplicate worker_id + attendance_date if two different Empcodes resolve to the same worker on the same date
  const workerDateCounts = new Map<string, number>();
  for (const r of rows) {
    if (r.worker_id) {
      const k = `${r.worker_id}|${r.attendance_date}`;
      workerDateCounts.set(k, (workerDateCounts.get(k) || 0) + 1);
    }
  }
  for (const r of rows) {
    if (r.worker_id && (workerDateCounts.get(`${r.worker_id}|${r.attendance_date}`) || 0) > 1) {
      r.has_duplicate_flag = true;
      r.duplicate_flag_reason = [
        r.duplicate_flag_reason,
        'Duplicate attendance date across multiple Team Office IDs',
      ]
        .filter(Boolean)
        .join(' · ');
    }
  }

  rows.sort((a, b) => b.attendance_date.localeCompare(a.attendance_date) || a.worker_name.localeCompare(b.worker_name));
  return rows;
}

function resolveTargetLocationAndContract(
  locationIdRaw: unknown,
  contractIdRaw: unknown
):
  | { ok: true; locationId: number; locationName: string; contractId: number | null; workOrderNumber: string }
  | { ok: false; error: string } {
  const contractId = contractIdRaw !== undefined && contractIdRaw !== null && String(contractIdRaw).trim() !== ''
    ? Number(contractIdRaw)
    : null;
  let locationId = locationIdRaw !== undefined && locationIdRaw !== null && String(locationIdRaw).trim() !== ''
    ? Number(locationIdRaw)
    : null;

  let workOrderNumber = '';
  if (contractId !== null) {
    if (!Number.isInteger(contractId) || contractId <= 0) {
      return { ok: false, error: 'Invalid Work Order selected.' };
    }
    const contract = db
      .prepare(
        `SELECT id, location_id, work_order_number FROM contracts WHERE id = ? AND COALESCE(is_deleted, 0) = 0`
      )
      .get(contractId) as { id: number; location_id: number; work_order_number: string } | undefined;
    if (!contract) {
      return { ok: false, error: 'Selected Work Order was not found or has been archived.' };
    }
    workOrderNumber = contract.work_order_number;
    if (!locationId) {
      locationId = contract.location_id;
    }
  }

  if (!locationId || !Number.isInteger(locationId) || locationId <= 0) {
    return { ok: false, error: 'Please select a valid Location (or a Work Order linked to a Location).' };
  }

  const loc = db
    .prepare(`SELECT id, name FROM locations WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(locationId) as { id: number; name: string } | undefined;
  if (!loc) {
    return { ok: false, error: 'Selected Location was not found or has been archived.' };
  }

  return {
    ok: true,
    locationId: loc.id,
    locationName: loc.name,
    contractId,
    workOrderNumber,
  };
}

// ============================================================================
// 1. GET /api/biometric-assignments/records — Admin Workspace + All Filters
// ============================================================================
biometricWorkOrderAssignmentsRouter.get(
  '/biometric-assignments/records',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const { fromDate, toDate, month } = resolveDateRangeFromQuery(req.query as Record<string, unknown>);
    const assignmentStatus = String(req.query.assignment_status || 'all').toLowerCase();
    const filterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
    const filterLocationId = req.query.location_id ? Number(req.query.location_id) : null;
    const flagFilter = String(req.query.flag || 'all').toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();

    const allRows = buildUnifiedImportedRecords(fromDate, toDate);

    const summary = {
      total_records: allRows.length,
      assigned_count: allRows.filter((r) => r.is_assigned).length,
      unassigned_count: allRows.filter((r) => !r.is_assigned).length,
      unmatched_count: allRows.filter((r) => r.is_unmatched).length,
      missing_punch_count: allRows.filter((r) => r.missing_punch).length,
      duplicate_flagged_count: allRows.filter((r) => r.has_duplicate_flag).length,
    };

    const filtered = allRows.filter((r) => {
      if (assignmentStatus === 'assigned' && !r.is_assigned) return false;
      if (assignmentStatus === 'unassigned' && r.is_assigned) return false;
      if (filterContractId && r.assigned_contract_id !== filterContractId) return false;
      if (filterLocationId && r.assigned_location_id !== filterLocationId) return false;
      if (flagFilter === 'unmatched' && !r.is_unmatched) return false;
      if (flagFilter === 'missing_punch' && !r.missing_punch) return false;
      if (flagFilter === 'duplicates' && !r.has_duplicate_flag) return false;
      if (search) {
        const hay = `${r.worker_name} ${r.staff_code} ${r.device_emp_code} ${r.device_emp_name} ${r.assigned_work_order_number} ${r.assigned_location_name}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const locations = db
      .prepare(
        `SELECT id, name, address, work_type, is_active
         FROM locations
         WHERE COALESCE(is_deleted, 0) = 0
         ORDER BY name ASC`
      )
      .all();

    const contracts = db
      .prepare(
        `SELECT c.id, c.location_id, c.work_order_number, c.client_name, c.status,
                COALESCE(l.name, '') as location_name
         FROM contracts c
         LEFT JOIN locations l ON l.id = c.location_id
         WHERE COALESCE(c.is_deleted, 0) = 0
         ORDER BY c.work_order_number ASC`
      )
      .all();

    // Unique employees present in this month/date window (for Monthly Assignment workflow)
    const workerSummaryMap = new Map<
      string,
      {
        device_emp_code: string;
        worker_id: number | null;
        worker_name: string;
        staff_code: string;
        is_unmatched: boolean;
        total_days: number;
        assigned_days: number;
        unassigned_days: number;
      }
    >();
    for (const r of allRows) {
      const k = r.device_emp_code.toLowerCase();
      const cur = workerSummaryMap.get(k) || {
        device_emp_code: r.device_emp_code,
        worker_id: r.worker_id,
        worker_name: r.worker_name,
        staff_code: r.staff_code,
        is_unmatched: r.is_unmatched,
        total_days: 0,
        assigned_days: 0,
        unassigned_days: 0,
      };
      cur.total_days += 1;
      if (r.is_assigned) cur.assigned_days += 1;
      else cur.unassigned_days += 1;
      workerSummaryMap.set(k, cur);
    }

    res.json({
      from_date: fromDate,
      to_date: toDate,
      month,
      summary,
      records: filtered,
      month_workers: Array.from(workerSummaryMap.values()).sort((a, b) => a.worker_name.localeCompare(b.worker_name)),
      locations,
      contracts,
    });
  }
);

// ============================================================================
// 2. POST /api/biometric-assignments/assign — Individual & Bulk Date-Wise Assignment
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric-assignments/assign',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Select at least one attendance record to assign.' });
      return;
    }
    if (rawItems.length > 500) {
      res.status(400).json({ error: 'Maximum 500 records can be assigned in a single batch.' });
      return;
    }

    const target = resolveTargetLocationAndContract(body.location_id, body.contract_id);
    if (!target.ok) {
      res.status(400).json({ error: target.error });
      return;
    }

    const mode: 'individual' | 'bulk' | 'monthly' =
      body.mode === 'bulk' || body.mode === 'monthly'
        ? body.mode
        : rawItems.length > 1
        ? 'bulk'
        : 'individual';
    const remarks = String(body.remarks || '').trim().slice(0, 300);

    const validItems: Array<{ device_emp_code: string; worker_id: number | null; attendance_date: string }> = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const empCode = String(obj.device_emp_code || '').trim();
      const attDate = String(obj.attendance_date || '').trim();
      const wid = obj.worker_id ? Number(obj.worker_id) : null;
      if (!empCode || !isValidIsoDate(attDate)) continue;
      validItems.push({
        device_emp_code: empCode,
        worker_id: wid && Number.isInteger(wid) && wid > 0 ? wid : null,
        attendance_date: attDate,
      });
    }

    if (validItems.length === 0) {
      res.status(400).json({ error: 'No valid attendance date records were provided.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const actorId = req.user!.id;
    const actorName = req.user!.full_name || req.user!.email;

    const findExistingAssign = db.prepare(
      `SELECT a.*, COALESCE(l.name, '') as location_name
       FROM biometric_attendance_assignments a
       LEFT JOIN locations l ON l.id = a.location_id
       WHERE LOWER(TRIM(a.device_emp_code)) = LOWER(TRIM(?)) AND a.attendance_date = ?`
    );
    const resolveWorkerByEmp = db.prepare(
      `SELECT m.worker_id, w.name as worker_name
       FROM biometric_employee_mappings m
       JOIN workers w ON w.id = m.worker_id
       WHERE LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(?)) AND m.is_active = 1
       LIMIT 1`
    );
    const getWorkerName = db.prepare(`SELECT name FROM workers WHERE id = ?`);
    const upsertAssign = db.prepare(
      `INSERT INTO biometric_attendance_assignments (
         device_emp_code, worker_id, attendance_date, attendance_month,
         location_id, contract_id, work_order_number,
         assignment_mode, remarks, assigned_by, assigned_by_name, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_emp_code, attendance_date) DO UPDATE SET
         worker_id = COALESCE(excluded.worker_id, biometric_attendance_assignments.worker_id),
         attendance_month = excluded.attendance_month,
         location_id = excluded.location_id,
         contract_id = excluded.contract_id,
         work_order_number = excluded.work_order_number,
         assignment_mode = excluded.assignment_mode,
         remarks = excluded.remarks,
         assigned_by = excluded.assigned_by,
         assigned_by_name = excluded.assigned_by_name,
         updated_at = excluded.updated_at`
    );
    // Sync ONLY Work Order & Location on matching attendance row — NEVER modify timestamps, punches, hours, or create duplicates!
    const syncAttendanceWoStmt = db.prepare(
      `UPDATE attendance
       SET location_id = ?, contract_id = ?, work_order_number = ?, updated_by = ?, updated_at = ?
       WHERE worker_id = ? AND attendance_date = ?`
    );
    const insertAuditStmt = db.prepare(
      `INSERT INTO biometric_assignment_audit (
         device_emp_code, worker_id, worker_name, attendance_date, action, assignment_mode,
         old_location_id, old_location_name, old_contract_id, old_work_order_number,
         new_location_id, new_location_name, new_contract_id, new_work_order_number,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let assignedCount = 0;
    let reassignedCount = 0;
    let attendanceSyncedCount = 0;

    const runTx = db.transaction(() => {
      for (const item of validItems) {
        const mapped = resolveWorkerByEmp.get(item.device_emp_code) as
          | { worker_id: number; worker_name: string }
          | undefined;
        const resolvedWorkerId = item.worker_id ?? mapped?.worker_id ?? null;
        const workerNameRow = resolvedWorkerId
          ? (getWorkerName.get(resolvedWorkerId) as { name?: string } | undefined)
          : undefined;
        const resolvedWorkerName = workerNameRow?.name || mapped?.worker_name || item.device_emp_code;

        const existing = findExistingAssign.get(item.device_emp_code, item.attendance_date) as
          | (AssignmentRow & { location_name: string })
          | undefined;

        upsertAssign.run(
          item.device_emp_code,
          resolvedWorkerId,
          item.attendance_date,
          item.attendance_date.slice(0, 7),
          target.locationId,
          target.contractId,
          target.workOrderNumber,
          mode,
          remarks,
          actorId,
          actorName,
          nowIso,
          nowIso
        );

        if (resolvedWorkerId) {
          const upd = syncAttendanceWoStmt.run(
            target.locationId,
            target.contractId,
            target.workOrderNumber,
            actorId,
            nowIso,
            resolvedWorkerId,
            item.attendance_date
          );
          if (upd.changes > 0) attendanceSyncedCount += 1;
        }

        const action: 'ASSIGN' | 'REASSIGN' = existing ? 'REASSIGN' : 'ASSIGN';
        if (existing) reassignedCount += 1;
        else assignedCount += 1;

        insertAuditStmt.run(
          item.device_emp_code,
          resolvedWorkerId,
          resolvedWorkerName,
          item.attendance_date,
          action,
          mode,
          existing?.location_id ?? null,
          existing?.location_name || '',
          existing?.contract_id ?? null,
          existing?.work_order_number || '',
          target.locationId,
          target.locationName,
          target.contractId,
          target.workOrderNumber,
          remarks,
          actorId,
          actorName,
          nowIso
        );
      }
    });

    runTx();
    checkpointDatabase();

    let cloudPersisted = false;
    try {
      const syncRes = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user?.email || 'admin',
      });
      cloudPersisted = Boolean(syncRes?.ok);
    } catch {
      cloudPersisted = false;
    }

    logActivity(
      req.user,
      'ASSIGN_BIOMETRIC_WORK_ORDER',
      'biometric_attendance_assignments',
      undefined,
      JSON.stringify({
        mode,
        total: validItems.length,
        assigned: assignedCount,
        reassigned: reassignedCount,
        attendance_synced: attendanceSyncedCount,
        location_id: target.locationId,
        contract_id: target.contractId,
        work_order_number: target.workOrderNumber,
      })
    );

    res.json({
      ok: true,
      mode,
      total_processed: validItems.length,
      assigned_count: assignedCount,
      reassigned_count: reassignedCount,
      attendance_synced_count: attendanceSyncedCount,
      location_name: target.locationName,
      work_order_number: target.workOrderNumber,
      cloud_persisted: cloudPersisted,
    });
  }
);

// ============================================================================
// 3. POST /api/biometric-assignments/assign-monthly — Monthly Assignment Workflow
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric-assignments/assign-monthly',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const month = typeof body.month === 'string' && isValidIsoMonth(body.month) ? body.month.trim() : '';
    if (!month) {
      res.status(400).json({ error: 'Valid month (YYYY-MM) is required.' });
      return;
    }

    const rawEmpCodes = Array.isArray(body.device_emp_codes)
      ? body.device_emp_codes.map((c) => String(c || '').trim()).filter(Boolean)
      : [];
    if (rawEmpCodes.length === 0) {
      res.status(400).json({ error: 'Select at least one worker for monthly assignment.' });
      return;
    }

    const target = resolveTargetLocationAndContract(body.location_id, body.contract_id);
    if (!target.ok) {
      res.status(400).json({ error: target.error });
      return;
    }

    const overwriteExisting = body.overwrite_existing === true;
    const remarks = String(body.remarks || '').trim().slice(0, 300);
    const empSet = new Set(rawEmpCodes.map((c) => c.toLowerCase()));
    const { fromDate, toDate } = monthBounds(month);

    const monthRows = buildUnifiedImportedRecords(fromDate, toDate).filter((r) =>
      empSet.has(r.device_emp_code.toLowerCase())
    );

    if (monthRows.length === 0) {
      res.status(400).json({
        error: `No imported Team Office attendance records were found for the selected worker(s) in ${month}.`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const actorId = req.user!.id;
    const actorName = req.user!.full_name || req.user!.email;

    const findExistingAssign = db.prepare(
      `SELECT a.*, COALESCE(l.name, '') as location_name
       FROM biometric_attendance_assignments a
       LEFT JOIN locations l ON l.id = a.location_id
       WHERE LOWER(TRIM(a.device_emp_code)) = LOWER(TRIM(?)) AND a.attendance_date = ?`
    );
    const upsertAssign = db.prepare(
      `INSERT INTO biometric_attendance_assignments (
         device_emp_code, worker_id, attendance_date, attendance_month,
         location_id, contract_id, work_order_number,
         assignment_mode, remarks, assigned_by, assigned_by_name, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'monthly', ?, ?, ?, ?, ?)
       ON CONFLICT(device_emp_code, attendance_date) DO UPDATE SET
         worker_id = COALESCE(excluded.worker_id, biometric_attendance_assignments.worker_id),
         attendance_month = excluded.attendance_month,
         location_id = excluded.location_id,
         contract_id = excluded.contract_id,
         work_order_number = excluded.work_order_number,
         assignment_mode = 'monthly',
         remarks = excluded.remarks,
         assigned_by = excluded.assigned_by,
         assigned_by_name = excluded.assigned_by_name,
         updated_at = excluded.updated_at`
    );
    const syncAttendanceWoStmt = db.prepare(
      `UPDATE attendance
       SET location_id = ?, contract_id = ?, work_order_number = ?, updated_by = ?, updated_at = ?
       WHERE worker_id = ? AND attendance_date = ?`
    );
    const insertAuditStmt = db.prepare(
      `INSERT INTO biometric_assignment_audit (
         device_emp_code, worker_id, worker_name, attendance_date, action, assignment_mode,
         old_location_id, old_location_name, old_contract_id, old_work_order_number,
         new_location_id, new_location_name, new_contract_id, new_work_order_number,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES (?, ?, ?, ?, ?, 'monthly', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let assignedCount = 0;
    let reassignedCount = 0;
    let skippedExistingCount = 0;
    let attendanceSyncedCount = 0;

    const runTx = db.transaction(() => {
      for (const r of monthRows) {
        const existing = findExistingAssign.get(r.device_emp_code, r.attendance_date) as
          | (AssignmentRow & { location_name: string })
          | undefined;
        if (existing && !overwriteExisting) {
          skippedExistingCount += 1;
          continue;
        }

        upsertAssign.run(
          r.device_emp_code,
          r.worker_id,
          r.attendance_date,
          month,
          target.locationId,
          target.contractId,
          target.workOrderNumber,
          remarks,
          actorId,
          actorName,
          nowIso,
          nowIso
        );

        if (r.worker_id) {
          const upd = syncAttendanceWoStmt.run(
            target.locationId,
            target.contractId,
            target.workOrderNumber,
            actorId,
            nowIso,
            r.worker_id,
            r.attendance_date
          );
          if (upd.changes > 0) attendanceSyncedCount += 1;
        }

        const action: 'ASSIGN' | 'REASSIGN' = existing ? 'REASSIGN' : 'ASSIGN';
        if (existing) reassignedCount += 1;
        else assignedCount += 1;

        insertAuditStmt.run(
          r.device_emp_code,
          r.worker_id,
          r.worker_name,
          r.attendance_date,
          action,
          existing?.location_id ?? null,
          existing?.location_name || '',
          existing?.contract_id ?? null,
          existing?.work_order_number || '',
          target.locationId,
          target.locationName,
          target.contractId,
          target.workOrderNumber,
          remarks || `Monthly assignment (${month})`,
          actorId,
          actorName,
          nowIso
        );
      }
    });

    runTx();
    checkpointDatabase();

    let cloudPersisted = false;
    try {
      const syncRes = await persistNowToCloudSql({
        snapshotType: 'live',
        actorEmail: req.user?.email || 'admin',
      });
      cloudPersisted = Boolean(syncRes?.ok);
    } catch {
      cloudPersisted = false;
    }

    logActivity(
      req.user,
      'ASSIGN_BIOMETRIC_WORK_ORDER_MONTHLY',
      'biometric_attendance_assignments',
      undefined,
      JSON.stringify({
        month,
        workers_selected: rawEmpCodes.length,
        assigned: assignedCount,
        reassigned: reassignedCount,
        skipped_existing: skippedExistingCount,
        location_id: target.locationId,
        contract_id: target.contractId,
        work_order_number: target.workOrderNumber,
      })
    );

    res.json({
      ok: true,
      month,
      assigned_count: assignedCount,
      reassigned_count: reassignedCount,
      skipped_existing_count: skippedExistingCount,
      attendance_synced_count: attendanceSyncedCount,
      location_name: target.locationName,
      work_order_number: target.workOrderNumber,
      cloud_persisted: cloudPersisted,
    });
  }
);

// ============================================================================
// 4. POST /api/biometric-assignments/unassign — Clear Assignment (With Audit)
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric-assignments/unassign',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const empCode = String(body.device_emp_code || '').trim();
    const attDate = String(body.attendance_date || '').trim();
    const remarks = String(body.remarks || '').trim().slice(0, 300);

    if (!empCode || !isValidIsoDate(attDate)) {
      res.status(400).json({ error: 'Valid Employee Code and Attendance Date are required.' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT a.*, COALESCE(l.name, '') as location_name, COALESCE(w.name, a.device_emp_code) as worker_name
         FROM biometric_attendance_assignments a
         LEFT JOIN locations l ON l.id = a.location_id
         LEFT JOIN workers w ON w.id = a.worker_id
         WHERE LOWER(TRIM(a.device_emp_code)) = LOWER(TRIM(?)) AND a.attendance_date = ?`
      )
      .get(empCode, attDate) as (AssignmentRow & { location_name: string; worker_name: string }) | undefined;

    if (!existing) {
      res.status(404).json({ error: 'No manual Work Order assignment found for this date.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const actorId = req.user!.id;
    const actorName = req.user!.full_name || req.user!.email;

    db.transaction(() => {
      db.prepare(`DELETE FROM biometric_attendance_assignments WHERE id = ?`).run(existing.id);
      db.prepare(
        `INSERT INTO biometric_assignment_audit (
           device_emp_code, worker_id, worker_name, attendance_date, action, assignment_mode,
           old_location_id, old_location_name, old_contract_id, old_work_order_number,
           new_location_id, new_location_name, new_contract_id, new_work_order_number,
           remarks, changed_by, changed_by_name, changed_at
         ) VALUES (?, ?, ?, ?, 'UNASSIGN', 'individual', ?, ?, ?, ?, NULL, '', NULL, '', ?, ?, ?, ?)`
      ).run(
        existing.device_emp_code,
        existing.worker_id,
        existing.worker_name,
        existing.attendance_date,
        existing.location_id,
        existing.location_name,
        existing.contract_id,
        existing.work_order_number,
        remarks || 'Manual assignment cleared',
        actorId,
        actorName,
        nowIso
      );
    })();

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user?.email || 'admin' }).catch(() => {});

    res.json({ ok: true });
  }
);

// ============================================================================
// 5. GET /api/biometric-assignments/reports — Separate Reports by WO / Location / Worker / Month
// ============================================================================
biometricWorkOrderAssignmentsRouter.get(
  '/biometric-assignments/reports',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const { fromDate, toDate, month } = resolveDateRangeFromQuery(req.query as Record<string, unknown>);
    const filterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
    const filterLocationId = req.query.location_id ? Number(req.query.location_id) : null;
    const filterEmpCode = String(req.query.device_emp_code || '').trim().toLowerCase();
    const onlyAssigned = req.query.include_unassigned !== 'true';

    const allRows = buildUnifiedImportedRecords(fromDate, toDate);
    const scoped = allRows.filter((r) => {
      if (onlyAssigned && !r.is_assigned) return false;
      if (filterContractId && r.assigned_contract_id !== filterContractId) return false;
      if (filterLocationId && r.assigned_location_id !== filterLocationId) return false;
      if (filterEmpCode && r.device_emp_code.toLowerCase() !== filterEmpCode) return false;
      return true;
    });

    const round2 = (n: number) => Math.round(n * 100) / 100;

    // 1. Report By Work Order
    const woMap = new Map<
      string,
      {
        contract_id: number | null;
        work_order_number: string;
        client_name: string;
        location_name: string;
        workers: Set<string>;
        total_days: number;
        present_days: number;
        half_days: number;
        absent_days: number;
        late_days: number;
        total_hours: number;
        overtime_hours: number;
      }
    >();

    // 2. Report By Location
    const locMap = new Map<
      string,
      {
        location_id: number | null;
        location_name: string;
        work_orders: Set<string>;
        workers: Set<string>;
        total_days: number;
        present_days: number;
        half_days: number;
        absent_days: number;
        total_hours: number;
        overtime_hours: number;
      }
    >();

    // 3. Report By Worker
    const workerMap = new Map<
      string,
      {
        device_emp_code: string;
        worker_id: number | null;
        worker_name: string;
        staff_code: string;
        is_unmatched: boolean;
        work_orders: Set<string>;
        locations: Set<string>;
        total_days: number;
        present_days: number;
        half_days: number;
        absent_days: number;
        late_days: number;
        total_hours: number;
        overtime_hours: number;
      }
    >();

    // 4. Report By Month
    const monthMap = new Map<
      string,
      {
        month: string;
        workers: Set<string>;
        work_orders: Set<string>;
        total_days: number;
        assigned_days: number;
        unassigned_days: number;
        present_days: number;
        half_days: number;
        absent_days: number;
        total_hours: number;
        overtime_hours: number;
      }
    >();

    for (const r of scoped) {
      const woLabel = r.is_assigned
        ? r.assigned_work_order_number || `Location Only (${r.assigned_location_name})`
        : 'Unassigned';
      const locLabel = r.is_assigned ? r.assigned_location_name || 'Unknown Location' : 'Unassigned';
      const woKey = r.is_assigned ? `${r.assigned_contract_id ?? 'loc'}|${woLabel}` : 'unassigned';
      const locKey = r.is_assigned ? `${r.assigned_location_id ?? 'none'}|${locLabel}` : 'unassigned';
      const empKey = r.device_emp_code.toLowerCase();
      const mKey = r.attendance_month;

      const isPresent = r.status === 'Present';
      const isHalf = r.status === 'Half-Day';
      const isAbsent = r.status === 'Absent';
      const isLate = r.late_minutes > 0;

      // By Work Order
      const woEntry = woMap.get(woKey) || {
        contract_id: r.assigned_contract_id,
        work_order_number: woLabel,
        client_name: r.assigned_client_name || '',
        location_name: locLabel,
        workers: new Set<string>(),
        total_days: 0,
        present_days: 0,
        half_days: 0,
        absent_days: 0,
        late_days: 0,
        total_hours: 0,
        overtime_hours: 0,
      };
      woEntry.workers.add(empKey);
      woEntry.total_days += 1;
      if (isPresent) woEntry.present_days += 1;
      if (isHalf) woEntry.half_days += 1;
      if (isAbsent) woEntry.absent_days += 1;
      if (isLate) woEntry.late_days += 1;
      woEntry.total_hours += r.working_hours;
      woEntry.overtime_hours += r.overtime_hours;
      woMap.set(woKey, woEntry);

      // By Location
      const locEntry = locMap.get(locKey) || {
        location_id: r.assigned_location_id,
        location_name: locLabel,
        work_orders: new Set<string>(),
        workers: new Set<string>(),
        total_days: 0,
        present_days: 0,
        half_days: 0,
        absent_days: 0,
        total_hours: 0,
        overtime_hours: 0,
      };
      if (r.assigned_work_order_number) locEntry.work_orders.add(r.assigned_work_order_number);
      locEntry.workers.add(empKey);
      locEntry.total_days += 1;
      if (isPresent) locEntry.present_days += 1;
      if (isHalf) locEntry.half_days += 1;
      if (isAbsent) locEntry.absent_days += 1;
      locEntry.total_hours += r.working_hours;
      locEntry.overtime_hours += r.overtime_hours;
      locMap.set(locKey, locEntry);

      // By Worker
      const wEntry = workerMap.get(empKey) || {
        device_emp_code: r.device_emp_code,
        worker_id: r.worker_id,
        worker_name: r.worker_name,
        staff_code: r.staff_code,
        is_unmatched: r.is_unmatched,
        work_orders: new Set<string>(),
        locations: new Set<string>(),
        total_days: 0,
        present_days: 0,
        half_days: 0,
        absent_days: 0,
        late_days: 0,
        total_hours: 0,
        overtime_hours: 0,
      };
      if (r.assigned_work_order_number) wEntry.work_orders.add(r.assigned_work_order_number);
      if (r.assigned_location_name) wEntry.locations.add(r.assigned_location_name);
      wEntry.total_days += 1;
      if (isPresent) wEntry.present_days += 1;
      if (isHalf) wEntry.half_days += 1;
      if (isAbsent) wEntry.absent_days += 1;
      if (isLate) wEntry.late_days += 1;
      wEntry.total_hours += r.working_hours;
      wEntry.overtime_hours += r.overtime_hours;
      workerMap.set(empKey, wEntry);

      // By Month
      const mEntry = monthMap.get(mKey) || {
        month: mKey,
        workers: new Set<string>(),
        work_orders: new Set<string>(),
        total_days: 0,
        assigned_days: 0,
        unassigned_days: 0,
        present_days: 0,
        half_days: 0,
        absent_days: 0,
        total_hours: 0,
        overtime_hours: 0,
      };
      mEntry.workers.add(empKey);
      if (r.assigned_work_order_number) mEntry.work_orders.add(r.assigned_work_order_number);
      mEntry.total_days += 1;
      if (r.is_assigned) mEntry.assigned_days += 1;
      else mEntry.unassigned_days += 1;
      if (isPresent) mEntry.present_days += 1;
      if (isHalf) mEntry.half_days += 1;
      if (isAbsent) mEntry.absent_days += 1;
      mEntry.total_hours += r.working_hours;
      mEntry.overtime_hours += r.overtime_hours;
      monthMap.set(mKey, mEntry);
    }

    res.json({
      from_date: fromDate,
      to_date: toDate,
      month,
      totals: {
        total_records: scoped.length,
        assigned_records: scoped.filter((r) => r.is_assigned).length,
        unassigned_records: scoped.filter((r) => !r.is_assigned).length,
        present_days: scoped.filter((r) => r.status === 'Present').length,
        half_days: scoped.filter((r) => r.status === 'Half-Day').length,
        absent_days: scoped.filter((r) => r.status === 'Absent').length,
        total_hours: round2(scoped.reduce((s, r) => s + r.working_hours, 0)),
        overtime_hours: round2(scoped.reduce((s, r) => s + r.overtime_hours, 0)),
      },
      by_work_order: Array.from(woMap.values())
        .map((x) => ({
          contract_id: x.contract_id,
          work_order_number: x.work_order_number,
          client_name: x.client_name,
          location_name: x.location_name,
          unique_workers: x.workers.size,
          total_days: x.total_days,
          present_days: x.present_days,
          half_days: x.half_days,
          absent_days: x.absent_days,
          late_days: x.late_days,
          total_hours: round2(x.total_hours),
          overtime_hours: round2(x.overtime_hours),
        }))
        .sort((a, b) => a.work_order_number.localeCompare(b.work_order_number)),
      by_location: Array.from(locMap.values())
        .map((x) => ({
          location_id: x.location_id,
          location_name: x.location_name,
          work_orders_count: x.work_orders.size,
          work_orders_list: Array.from(x.work_orders).sort().join(', '),
          unique_workers: x.workers.size,
          total_days: x.total_days,
          present_days: x.present_days,
          half_days: x.half_days,
          absent_days: x.absent_days,
          total_hours: round2(x.total_hours),
          overtime_hours: round2(x.overtime_hours),
        }))
        .sort((a, b) => a.location_name.localeCompare(b.location_name)),
      by_worker: Array.from(workerMap.values())
        .map((x) => ({
          device_emp_code: x.device_emp_code,
          worker_id: x.worker_id,
          worker_name: x.worker_name,
          staff_code: x.staff_code,
          is_unmatched: x.is_unmatched,
          work_orders_list: Array.from(x.work_orders).sort().join(', ') || '—',
          locations_list: Array.from(x.locations).sort().join(', ') || '—',
          total_days: x.total_days,
          present_days: x.present_days,
          half_days: x.half_days,
          absent_days: x.absent_days,
          late_days: x.late_days,
          total_hours: round2(x.total_hours),
          overtime_hours: round2(x.overtime_hours),
        }))
        .sort((a, b) => a.worker_name.localeCompare(b.worker_name)),
      by_month: Array.from(monthMap.values())
        .map((x) => ({
          month: x.month,
          unique_workers: x.workers.size,
          work_orders_count: x.work_orders.size,
          total_days: x.total_days,
          assigned_days: x.assigned_days,
          unassigned_days: x.unassigned_days,
          present_days: x.present_days,
          half_days: x.half_days,
          absent_days: x.absent_days,
          total_hours: round2(x.total_hours),
          overtime_hours: round2(x.overtime_hours),
        }))
        .sort((a, b) => b.month.localeCompare(a.month)),
      detailed_rows: scoped,
    });
  }
);

// ============================================================================
// 6. GET /api/biometric-assignments/audit — Audit History of Assignment Changes
// ============================================================================
biometricWorkOrderAssignmentsRouter.get(
  '/biometric-assignments/audit',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const month = typeof req.query.month === 'string' && isValidIsoMonth(req.query.month) ? req.query.month.trim() : '';
    const date = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date.trim() : '';
    const search = String(req.query.search || '').trim();
    const limit = Math.max(10, Math.min(500, Number(req.query.limit) || 150));

    const where: string[] = [];
    const params: unknown[] = [];
    if (date) {
      where.push('attendance_date = ?');
      params.push(date);
    } else if (month) {
      where.push("substr(attendance_date, 1, 7) = ?");
      params.push(month);
    }
    if (search) {
      where.push(
        '(LOWER(device_emp_code) LIKE ? OR LOWER(worker_name) LIKE ? OR LOWER(new_work_order_number) LIKE ? OR LOWER(old_work_order_number) LIKE ? OR LOWER(changed_by_name) LIKE ?)'
      );
      const pattern = `%${search.toLowerCase()}%`;
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const logs = db
      .prepare(
        `SELECT * FROM biometric_assignment_audit
         ${whereSql}
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(...params, limit);

    res.json({ logs });
  }
);

// ============================================================================
// 7. PATCH /api/workers/:id/rename — Admin-only Worker Rename (Preserves All Linked Data)
// ============================================================================
biometricWorkOrderAssignmentsRouter.patch(
  '/workers/:id/rename',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const workerId = Number(req.params.id);
    if (!Number.isInteger(workerId) || workerId <= 0) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const nextName = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const remarks = String(body.remarks || '').trim().slice(0, 240);
    const hasContractUpdate = body.contract_id !== undefined && body.contract_id !== null && String(body.contract_id).trim() !== '';
    const nextContractId = hasContractUpdate ? Number(body.contract_id) : null;

    if (!nextName || nextName.length < 2) {
      res.status(400).json({ error: 'Worker name must be at least 2 characters.' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT w.id, w.name, w.staff_code, w.contract_id, w.location_id,
                COALESCE(c.work_order_number, '') as work_order_number
         FROM workers w
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.id = ? AND w.is_deleted = 0`
      )
      .get(workerId) as
      | {
          id: number;
          name: string;
          staff_code: string;
          contract_id: number | null;
          location_id: number;
          work_order_number: string;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Worker not found.' });
      return;
    }

    let resolvedContract: { id: number; location_id: number; work_order_number: string } | null = null;
    if (nextContractId) {
      if (!Number.isInteger(nextContractId) || nextContractId <= 0) {
        res.status(400).json({ error: 'Invalid Work Order ID.' });
        return;
      }
      const cRow = db
        .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(nextContractId) as { id: number; location_id: number; work_order_number: string } | undefined;
      if (!cRow) {
        res.status(404).json({ error: 'Selected Work Order not found.' });
        return;
      }
      resolvedContract = cRow;
    }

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
      .get(workerId) as { device_emp_code: string; original_machine_name: string } | undefined;

    const oldName = String(existing.name || '').trim();
    const contractChanged = Boolean(resolvedContract && resolvedContract.id !== existing.contract_id);
    if (oldName === nextName && !contractChanged) {
      res.json({
        ok: true,
        unchanged: true,
        worker: {
          id: existing.id,
          name: existing.name,
          old_name: oldName,
          staff_code: existing.staff_code || '',
          contract_id: existing.contract_id,
          work_order_number: existing.work_order_number || '',
          device_emp_code: mapping?.device_emp_code || '',
          original_machine_name: mapping?.original_machine_name || '',
        },
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const actorName = req.user!.full_name || req.user!.email;
    const finalContractId = resolvedContract ? resolvedContract.id : existing.contract_id;
    const finalLocationId = resolvedContract ? resolvedContract.location_id : existing.location_id;
    const finalWoNumber = resolvedContract ? resolvedContract.work_order_number : existing.work_order_number;

    db.transaction(() => {
      // Strictly update workers.name (and optional Work Order/Location) — preserve id, staff_code, login account, attendance, bank, wages, and raw machine names
      db.prepare(
        `UPDATE workers
         SET name = ?, contract_id = ?, location_id = ?, updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextName, finalContractId, finalLocationId, req.user!.id, workerId);

      const woChangeNote = contractChanged
        ? ` | Work Order changed: ${existing.work_order_number || 'Unassigned'} -> ${finalWoNumber}`
        : '';

      db.prepare(
        `INSERT INTO worker_identity_audit (
           event_type, worker_id, staff_code, device_emp_code, original_machine_name,
           old_worker_name, new_worker_name, old_worker_id, new_worker_id,
           remarks, changed_by, changed_by_name, changed_at
         ) VALUES ('RENAME_WORKER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        workerId,
        existing.staff_code || '',
        mapping?.device_emp_code || '',
        mapping?.original_machine_name || '',
        oldName,
        nextName,
        workerId,
        workerId,
        `${remarks || 'Admin updated GK CMS worker profile'}${woChangeNote}`.slice(0, 300),
        req.user!.id,
        actorName,
        nowIso
      );
    })();

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

    logActivity(
      req.user,
      'RENAME_WORKER',
      'Manpower',
      workerId,
      `Updated worker #${workerId} (${existing.staff_code || 'no-code'}): "${oldName}" -> "${nextName}"${
        contractChanged ? `, WO -> ${finalWoNumber}` : ''
      } (raw machine name preserved: "${mapping?.original_machine_name || '—'}")`
    );

    res.json({
      ok: true,
      unchanged: false,
      worker: {
        id: workerId,
        name: nextName,
        old_name: oldName,
        staff_code: existing.staff_code || '',
        contract_id: finalContractId,
        location_id: finalLocationId,
        work_order_number: finalWoNumber || '',
        device_emp_code: mapping?.device_emp_code || '',
        original_machine_name: mapping?.original_machine_name || '',
      },
    });
  }
);

// ============================================================================
// 8. GET /api/worker-identity-audit — Admin-only Name & Mapping Audit History
// ============================================================================
biometricWorkOrderAssignmentsRouter.get(
  '/worker-identity-audit',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const workerId = req.query.worker_id ? Number(req.query.worker_id) : null;
    const empCode = String(req.query.device_emp_code || '').trim();
    const eventType = String(req.query.event_type || '').trim();
    const search = String(req.query.search || '').trim();
    const limit = Math.max(10, Math.min(500, Number(req.query.limit) || 150));

    const where: string[] = [];
    const params: unknown[] = [];

    if (workerId && Number.isInteger(workerId) && workerId > 0) {
      where.push('(worker_id = ? OR old_worker_id = ? OR new_worker_id = ?)');
      params.push(workerId, workerId, workerId);
    }
    if (empCode) {
      where.push('LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))');
      params.push(empCode);
    }
    if (['RENAME_WORKER', 'MAP_MACHINE_WORKER', 'REMAP_MACHINE_WORKER', 'UNMAP_MACHINE_WORKER'].includes(eventType)) {
      where.push('event_type = ?');
      params.push(eventType);
    }
    if (search) {
      const p = `%${search.toLowerCase()}%`;
      where.push(
        '(LOWER(device_emp_code) LIKE ? OR LOWER(original_machine_name) LIKE ? OR LOWER(old_worker_name) LIKE ? OR LOWER(new_worker_name) LIKE ? OR LOWER(staff_code) LIKE ? OR LOWER(changed_by_name) LIKE ?)'
      );
      params.push(p, p, p, p, p, p);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const logs = db
      .prepare(
        `SELECT * FROM worker_identity_audit
         ${whereSql}
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(...params, limit);

    res.json({ logs });
  }
);

// ============================================================================
// 9. GET /api/biometric/machine-workers — All Team Office Punching Machine Workers
//    Shows original machine name, mapped GK CMS Manpower worker, Work Order, punch stats
// ============================================================================
biometricWorkOrderAssignmentsRouter.get(
  '/biometric/machine-workers',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const statusFilter = String(req.query.status || 'all').toLowerCase();
    const filterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
    const search = String(req.query.search || '').trim().toLowerCase();

    const cooldownMinutes = getPunchCooldownMinutes();
    const rawPunchAll = db
      .prepare(
        `SELECT TRIM(device_emp_code) as device_emp_code,
                TRIM(COALESCE(device_emp_name, '')) as raw_emp_name,
                punch_date, punch_time, punch_timestamp
         FROM biometric_raw_punches
         WHERE TRIM(COALESCE(device_emp_code, '')) != ''
         ORDER BY LOWER(TRIM(device_emp_code)) ASC, punch_timestamp ASC`
      )
      .all() as Array<{
      device_emp_code: string;
      raw_emp_name: string;
      punch_date: string;
      punch_time: string;
      punch_timestamp: string;
    }>;

    const rawGrouped = new Map<
      string,
      {
        device_emp_code: string;
        raw_emp_name: string;
        punches: Array<{ ms: number; punch_date: string }>;
      }
    >();
    for (const r of rawPunchAll) {
      const k = r.device_emp_code.toLowerCase();
      let g = rawGrouped.get(k);
      if (!g) {
        g = { device_emp_code: r.device_emp_code, raw_emp_name: r.raw_emp_name, punches: [] };
        rawGrouped.set(k, g);
      }
      if (!g.raw_emp_name && r.raw_emp_name) g.raw_emp_name = r.raw_emp_name;
      const ms = parsePunchDateTimeToMs(r.punch_date, r.punch_time, r.punch_timestamp);
      if (ms !== null) g.punches.push({ ms, punch_date: r.punch_date });
    }

    const rawAgg: Array<{
      device_emp_code: string;
      raw_emp_name: string;
      total_punches: number;
      first_punch_date: string;
      last_punch_date: string;
    }> = [];
    for (const g of rawGrouped.values()) {
      const { accepted } = filterPunchesByCooldown(g.punches, cooldownMinutes);
      const dates = g.punches.map((p) => p.punch_date).filter(Boolean).sort();
      rawAgg.push({
        device_emp_code: g.device_emp_code,
        raw_emp_name: g.raw_emp_name,
        total_punches: accepted.length,
        first_punch_date: dates[0] || '',
        last_punch_date: dates[dates.length - 1] || '',
      });
    }

    const mappings = db
      .prepare(
        `SELECT m.id as mapping_id, m.device_emp_code, m.device_emp_name, m.worker_id,
                w.staff_code, w.name as worker_name, w.mobile, w.designation, w.work_type,
                w.daily_wage, w.location_id, w.contract_id, w.is_active as worker_is_active,
                COALESCE(l.name, '') as location_name,
                COALESCE(c.work_order_number, '') as work_order_number,
                COALESCE(c.client_name, '') as client_name
         FROM biometric_employee_mappings m
         LEFT JOIN workers w ON w.id = m.worker_id AND w.is_deleted = 0
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE m.is_active = 1`
      )
      .all() as Array<{
      mapping_id: number;
      device_emp_code: string;
      device_emp_name: string;
      worker_id: number | null;
      staff_code: string | null;
      worker_name: string | null;
      mobile: string | null;
      designation: string | null;
      work_type: string | null;
      daily_wage: number | null;
      location_id: number | null;
      contract_id: number | null;
      worker_is_active: number | null;
      location_name: string;
      work_order_number: string;
      client_name: string;
    }>;

    const byKey = new Map<
      string,
      {
        device_emp_code: string;
        original_machine_name: string;
        total_punches: number;
        first_punch_date: string;
        last_punch_date: string;
        mapped_worker_id: number | null;
        staff_code: string;
        worker_name: string;
        mobile: string;
        designation: string;
        work_type: string;
        daily_wage: number;
        location_id: number | null;
        location_name: string;
        contract_id: number | null;
        work_order_number: string;
        client_name: string;
        is_saved_in_manpower: boolean;
      }
    >();

    for (const r of rawAgg) {
      const k = r.device_emp_code.trim().toLowerCase();
      byKey.set(k, {
        device_emp_code: r.device_emp_code.trim(),
        original_machine_name: r.raw_emp_name || '',
        total_punches: Number(r.total_punches || 0),
        first_punch_date: r.first_punch_date || '',
        last_punch_date: r.last_punch_date || '',
        mapped_worker_id: null,
        staff_code: '',
        worker_name: '',
        mobile: '',
        designation: '',
        work_type: 'General',
        daily_wage: 0,
        location_id: null,
        location_name: '',
        contract_id: null,
        work_order_number: '',
        client_name: '',
        is_saved_in_manpower: false,
      });
    }

    for (const m of mappings) {
      const k = String(m.device_emp_code || '').trim().toLowerCase();
      if (!k) continue;
      const existing = byKey.get(k);
      const validWorkerId = m.worker_id && m.worker_name ? m.worker_id : null;
      if (existing) {
        if (!existing.original_machine_name && m.device_emp_name) {
          existing.original_machine_name = m.device_emp_name;
        }
        if (validWorkerId) {
          existing.mapped_worker_id = validWorkerId;
          existing.staff_code = m.staff_code || '';
          existing.worker_name = m.worker_name || '';
          existing.mobile = m.mobile || '';
          existing.designation = m.designation || '';
          existing.work_type = m.work_type || 'General';
          existing.daily_wage = Number(m.daily_wage || 0);
          existing.location_id = m.location_id;
          existing.location_name = m.location_name || '';
          existing.contract_id = m.contract_id;
          existing.work_order_number = m.work_order_number || '';
          existing.client_name = m.client_name || '';
          existing.is_saved_in_manpower = true;
        }
      } else {
        byKey.set(k, {
          device_emp_code: String(m.device_emp_code).trim(),
          original_machine_name: m.device_emp_name || '',
          total_punches: 0,
          first_punch_date: '',
          last_punch_date: '',
          mapped_worker_id: validWorkerId,
          staff_code: m.staff_code || '',
          worker_name: m.worker_name || '',
          mobile: m.mobile || '',
          designation: m.designation || '',
          work_type: m.work_type || 'General',
          daily_wage: Number(m.daily_wage || 0),
          location_id: m.location_id,
          location_name: m.location_name || '',
          contract_id: m.contract_id,
          work_order_number: m.work_order_number || '',
          client_name: m.client_name || '',
          is_saved_in_manpower: Boolean(validWorkerId),
        });
      }
    }

    // Detect existing Manpower workers with matching normalized name so Admin can merge directly (single or bulk)
    const existingManpowerRows = db
      .prepare(
        `SELECT
           w.id as worker_id,
           COALESCE(w.staff_code, '') as staff_code,
           w.name,
           COALESCE(w.mobile, '') as mobile,
           COALESCE(w.designation, '') as designation,
           COALESCE(w.work_type, 'General') as work_type,
           COALESCE(w.daily_wage, 0) as daily_wage,
           w.location_id,
           w.contract_id,
           COALESCE(l.name, '') as location_name,
           COALESCE(c.work_order_number, '') as work_order_number,
           COALESCE(c.client_name, '') as client_name,
           COALESCE((
             SELECT GROUP_CONCAT(bm.device_emp_code, ', ')
             FROM biometric_employee_mappings bm
             WHERE bm.worker_id = w.id AND bm.is_active = 1
           ), '') as existing_device_codes
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.is_deleted = 0
         ORDER BY w.name ASC, w.id ASC`
      )
      .all() as Array<{
      worker_id: number;
      staff_code: string;
      name: string;
      mobile: string;
      designation: string;
      work_type: string;
      daily_wage: number;
      location_id: number | null;
      contract_id: number | null;
      location_name: string;
      work_order_number: string;
      client_name: string;
      existing_device_codes: string;
    }>;

    const manpowerByNormalizedName = new Map<string, typeof existingManpowerRows>();
    for (const mp of existingManpowerRows) {
      const norm = normalizeWorkerName(mp.name);
      if (!norm) continue;
      const list = manpowerByNormalizedName.get(norm) || [];
      list.push(mp);
      manpowerByNormalizedName.set(norm, list);
    }

    let workers = Array.from(byKey.values()).map((w) => {
      const normMachineName = !w.is_saved_in_manpower ? normalizeWorkerName(w.original_machine_name) : '';
      const sameNameMatches = normMachineName ? manpowerByNormalizedName.get(normMachineName) || [] : [];
      return {
        ...w,
        same_name_matches: sameNameMatches,
      };
    });

    const summary = {
      total_machine_workers: workers.length,
      saved_in_manpower: workers.filter((w) => w.is_saved_in_manpower).length,
      not_saved_unmatched: workers.filter((w) => !w.is_saved_in_manpower).length,
      same_name_match_count: workers.filter((w) => !w.is_saved_in_manpower && w.same_name_matches.length > 0).length,
    };

    if (statusFilter === 'unmatched' || statusFilter === 'unsaved') {
      workers = workers.filter((w) => !w.is_saved_in_manpower);
    } else if (statusFilter === 'saved' || statusFilter === 'mapped') {
      workers = workers.filter((w) => w.is_saved_in_manpower);
    } else if (statusFilter === 'same_name' || statusFilter === 'merge_ready') {
      workers = workers.filter((w) => !w.is_saved_in_manpower && w.same_name_matches.length > 0);
    }

    if (filterContractId && Number.isInteger(filterContractId) && filterContractId > 0) {
      workers = workers.filter((w) => !w.is_saved_in_manpower || w.contract_id === filterContractId);
    }

    if (search) {
      workers = workers.filter(
        (w) =>
          w.device_emp_code.toLowerCase().includes(search) ||
          w.original_machine_name.toLowerCase().includes(search) ||
          w.worker_name.toLowerCase().includes(search) ||
          w.staff_code.toLowerCase().includes(search) ||
          w.work_order_number.toLowerCase().includes(search) ||
          w.same_name_matches.some(
            (m) =>
              m.name.toLowerCase().includes(search) ||
              m.staff_code.toLowerCase().includes(search) ||
              m.work_order_number.toLowerCase().includes(search)
          )
      );
    }

    workers.sort((a, b) => {
      if (a.is_saved_in_manpower !== b.is_saved_in_manpower) {
        return a.is_saved_in_manpower ? 1 : -1;
      }
      if (!a.is_saved_in_manpower && !b.is_saved_in_manpower) {
        const aHasMatch = a.same_name_matches.length > 0 ? 1 : 0;
        const bHasMatch = b.same_name_matches.length > 0 ? 1 : 0;
        if (aHasMatch !== bHasMatch) return bHasMatch - aHasMatch;
      }
      return (b.last_punch_date || '').localeCompare(a.last_punch_date || '') || a.device_emp_code.localeCompare(b.device_emp_code);
    });

    const contracts = db
      .prepare(
        `SELECT c.id, c.location_id, c.work_order_number, c.client_name, c.status, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0
         ORDER BY CASE WHEN c.status = 'Active' THEN 0 ELSE 1 END, c.work_order_number ASC`
      )
      .all();

    res.json({ summary, workers, contracts, existing_workers: existingManpowerRows });
  }
);

// Helper: save one punching machine worker into GK CMS Manpower table (Work Order-wise)
function saveSingleMachineWorkerToManpower(input: {
  device_emp_code: string;
  name: string;
  original_machine_name?: string;
  contract_id: number;
  designation?: string;
  work_type?: string;
  daily_wage?: number;
  mobile?: string;
  date_of_birth?: string;
  joining_date?: string;
  remarks?: string;
  confirm_duplicate_review?: boolean;
  actorId: number;
  actorName: string;
}):
  | {
      ok: true;
      worker_id: number;
      staff_code: string;
      name: string;
      original_machine_name: string;
      contract_id: number;
      location_id: number;
      work_order_number: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
      duplicate_status?: DuplicateCheckStatus;
      warning_label?: DuplicateWarningLabel | null;
      duplicate_matches?: DuplicateWorkerMatch[];
      requires_confirmation?: boolean;
    } {
  const empCode = String(input.device_emp_code || '').trim().slice(0, 64);
  const cleanName = String(input.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const contractId = Number(input.contract_id);

  if (!empCode) {
    return { ok: false, status: 400, error: 'Punching machine Employee ID (device_emp_code) is required.' };
  }
  if (!cleanName || cleanName.length < 2) {
    return { ok: false, status: 400, error: 'Worker name must be at least 2 characters.' };
  }
  if (!Number.isInteger(contractId) || contractId <= 0) {
    return { ok: false, status: 400, error: 'Please select a valid Work Order.' };
  }

  const contract = db
    .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ? AND is_deleted = 0`)
    .get(contractId) as { id: number; location_id: number; work_order_number: string } | undefined;
  if (!contract) {
    return { ok: false, status: 404, error: 'Selected Work Order not found.' };
  }

  const existingMapping = db
    .prepare(
      `SELECT m.worker_id, w.name as worker_name, w.staff_code
       FROM biometric_employee_mappings m
       JOIN workers w ON w.id = m.worker_id AND w.is_deleted = 0
       WHERE LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(?)) AND m.is_active = 1
       LIMIT 1`
    )
    .get(empCode) as { worker_id: number; worker_name: string; staff_code: string } | undefined;

  if (existingMapping) {
    return {
      ok: false,
      status: 409,
      error: `Machine ID ${empCode} is already saved in Manpower as "${existingMapping.worker_name}" (${existingMapping.staff_code || `ID #${existingMapping.worker_id}`}). Use Rename / Edit WO instead.`,
    };
  }

  const rawPunchRow = db
    .prepare(
      `SELECT
         (SELECT rp.device_emp_name FROM biometric_raw_punches rp
          WHERE LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(?))
            AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
          ORDER BY rp.id DESC LIMIT 1) as raw_name,
         (SELECT MIN(rp2.punch_date) FROM biometric_raw_punches rp2
          WHERE LOWER(TRIM(rp2.device_emp_code)) = LOWER(TRIM(?))) as first_date`
    )
    .get(empCode, empCode) as { raw_name: string | null; first_date: string | null } | undefined;

  const originalMachineName =
    String(rawPunchRow?.raw_name || input.original_machine_name || cleanName).trim().slice(0, 120);
  const joiningDate =
    input.joining_date && isValidIsoDate(input.joining_date)
      ? input.joining_date
      : rawPunchRow?.first_date && isValidIsoDate(rawPunchRow.first_date)
      ? rawPunchRow.first_date
      : new Date().toISOString().slice(0, 10);

  const staffCode = generateNextStaffCode();
  const designation = String(input.designation || 'Worker').trim().slice(0, 80);
  const workType = String(input.work_type || 'General').trim().slice(0, 60);
  const dailyWage = Math.max(0, Number(input.daily_wage) || 0);
  const mobile = String(input.mobile || '').trim().slice(0, 20);
  const dateOfBirth = normalizeWorkerDob(input.date_of_birth);
  const nowIso = new Date().toISOString();

  // Smart duplicate check (Name + DOB + Mobile). Same name with different DOB & mobile is allowed without warning.
  const dupEval = evaluateWorkerDuplicateAgainstDb({
    name: cleanName,
    date_of_birth: dateOfBirth,
    mobile,
  });
  if (dupEval.status !== 'NONE' && !input.confirm_duplicate_review) {
    const top = dupEval.matches[0];
    return {
      ok: false,
      status: 409,
      error: `${dupEval.warning_label}: ${top?.reason || 'Matching worker details found'} (${top?.name} ${top?.staff_code || `#${top?.worker_id}`}).`,
      duplicate_status: dupEval.status,
      warning_label: dupEval.warning_label,
      duplicate_matches: dupEval.matches,
      requires_confirmation: true,
    };
  }

  const newWorkerId = db.transaction(() => {
    const insertRes = db
      .prepare(
        `INSERT INTO workers
         (staff_code, name, date_of_birth, designation, skill_category, mobile, daily_wage, location_id, contract_id, work_type, joining_date, is_active, created_by, updated_by)
         VALUES (?, ?, ?, ?, 'Unskilled', ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(
        staffCode,
        cleanName,
        dateOfBirth,
        designation,
        mobile,
        dailyWage,
        contract.location_id,
        contract.id,
        workType,
        joiningDate,
        input.actorId,
        input.actorId
      );

    const workerId = Number(insertRes.lastInsertRowid);
    if (dupEval.status !== 'NONE' && dupEval.matches.length > 0) {
      for (const m of dupEval.matches) {
        upsertWorkerDuplicateReview({
          worker_a_id: workerId,
          worker_b_id: m.worker_id,
          match_type: m.match_type,
          match_reason: m.reason,
          review_status: 'Pending',
          review_notes: `Saved from biometric machine (${empCode}) by ${input.actorName} after review confirmation (${m.reason})`,
          reviewer: null,
        });
      }
    }

    db.prepare(
      `INSERT INTO biometric_employee_mappings
       (device_emp_code, device_emp_name, worker_id, is_active, notes, created_by, updated_by, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, datetime('now'))
       ON CONFLICT(device_emp_code) DO UPDATE SET
         device_emp_name = CASE WHEN TRIM(COALESCE(biometric_employee_mappings.device_emp_name, '')) != '' THEN biometric_employee_mappings.device_emp_name ELSE excluded.device_emp_name END,
         worker_id = excluded.worker_id,
         is_active = 1,
         notes = excluded.notes,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(
      empCode,
      originalMachineName,
      workerId,
      `Saved to Manpower under WO ${contract.work_order_number}`,
      input.actorId,
      input.actorId
    );

    // Link existing raw punches and manual assignments for this machine code to the newly created worker
    db.prepare(
      `UPDATE biometric_raw_punches SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`
    ).run(workerId, empCode);

    db.prepare(
      `UPDATE biometric_attendance_assignments SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?)) AND worker_id IS NULL`
    ).run(workerId, empCode);

    db.prepare(
      `INSERT INTO worker_identity_audit (
         event_type, worker_id, staff_code, device_emp_code, original_machine_name,
         old_worker_name, new_worker_name, old_worker_id, new_worker_id,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES ('MAP_MACHINE_WORKER', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
    ).run(
      workerId,
      staffCode,
      empCode,
      originalMachineName,
      originalMachineName,
      cleanName,
      workerId,
      `${input.remarks || 'Saved Team Office punching machine worker to Manpower list'} (WO: ${contract.work_order_number})`.slice(0, 300),
      input.actorId,
      input.actorName,
      nowIso
    );

    return workerId;
  })();

  // Sync recent raw punches for this newly saved worker into the Attendance Register under this Work Order
  try {
    const cfg = getDeviceConfigRow();
    const toDate = new Date().toISOString().slice(0, 10);
    const d90 = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
    const calc = calculateDailyAttendanceFromRawPunches(d90, toDate, cfg).filter(
      (r) => r.device_emp_code.trim().toLowerCase() === empCode.toLowerCase()
    );
    if (calc.length > 0) {
      postCalculatedToAttendanceRegister(calc, cfg, input.actorId);
    }
  } catch {
    // Do not fail worker creation if attendance sync encounters an edge case
  }

  return {
    ok: true,
    worker_id: newWorkerId,
    staff_code: staffCode,
    name: cleanName,
    original_machine_name: originalMachineName,
    contract_id: contract.id,
    location_id: contract.location_id,
    work_order_number: contract.work_order_number,
  };
}

// ============================================================================
// 10. POST /api/biometric/save-to-manpower — Save Single Machine Worker to Manpower (WO-wise + Rename)
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric/save-to-manpower',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const actorName = req.user!.full_name || req.user!.email;

    const result = saveSingleMachineWorkerToManpower({
      device_emp_code: String(b.device_emp_code || ''),
      name: String(b.name || ''),
      original_machine_name: b.original_machine_name ? String(b.original_machine_name) : undefined,
      contract_id: Number(b.contract_id),
      designation: b.designation ? String(b.designation) : undefined,
      work_type: b.work_type ? String(b.work_type) : undefined,
      daily_wage: b.daily_wage !== undefined ? Number(b.daily_wage) : 0,
      mobile: b.mobile ? String(b.mobile) : '',
      date_of_birth: b.date_of_birth ? String(b.date_of_birth) : '',
      joining_date: b.joining_date ? String(b.joining_date) : undefined,
      remarks: b.remarks ? String(b.remarks) : undefined,
      confirm_duplicate_review:
        Boolean(b.confirm_duplicate_review) ||
        Boolean(b.allow_duplicate_override) ||
        req.headers['x-allow-duplicate-override'] === '1',
      actorId: req.user!.id,
      actorName,
    });

    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        ...(result.duplicate_status
          ? {
              code: 'DUPLICATE_ENTITY_REQUIRES_ADMIN_APPROVAL',
              admin_override_allowed: true,
              entity_type: 'Manpower',
              entity_label: 'Worker',
              field_label: 'Worker Name',
              attempted_value: String(b.name || ''),
              existing_matches: (result.duplicate_matches || []).map((m) => ({
                id: m.worker_id,
                label: `${m.name} (${m.staff_code || `#${m.worker_id}`})`,
                details: [m.location_name, m.mobile, m.date_of_birth].filter(Boolean).join(' · '),
              })),
              duplicate_status: result.duplicate_status,
              warning_label: result.warning_label,
              duplicate_matches: result.duplicate_matches,
              requires_confirmation: result.requires_confirmation,
            }
          : {}),
      });
      return;
    }

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

    logActivity(
      req.user,
      'SAVE_MACHINE_WORKER_TO_MANPOWER',
      'Manpower',
      result.worker_id,
      `Saved machine worker ${b.device_emp_code} ("${result.original_machine_name}") to Manpower as "${result.name}" (${result.staff_code}) under WO ${result.work_order_number}`
    );

    res.status(201).json({ ok: true, worker: result });
  }
);

// ============================================================================
// Helper: merge one punching machine worker into an EXISTING Manpower worker
// Preserves existing Worker ID, Staff Code, Name, Mobile, Bank, Wages & History.
// Links biometric device_emp_code + raw punches + attendance register safely.
// ============================================================================
function mergeSingleMachineWorkerIntoExistingManpower(input: {
  device_emp_code: string;
  target_worker_id: number;
  original_machine_name?: string;
  contract_id?: number | null;
  update_work_order?: boolean;
  remarks?: string;
  actorId: number;
  actorName: string;
}):
  | {
      ok: true;
      device_emp_code: string;
      original_machine_name: string;
      worker_id: number;
      staff_code: string;
      worker_name: string;
      contract_id: number | null;
      location_id: number | null;
      work_order_number: string;
      linked_punches: number;
      updated_work_order: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
    } {
  const empCode = String(input.device_emp_code || '').trim().slice(0, 64);
  const targetWorkerId = Number(input.target_worker_id);

  if (!empCode) {
    return { ok: false, status: 400, error: 'Punching machine Employee ID (device_emp_code) is required.' };
  }
  if (!Number.isInteger(targetWorkerId) || targetWorkerId <= 0) {
    return { ok: false, status: 400, error: 'Please select a valid existing Manpower worker to merge into.' };
  }

  const targetWorker = db
    .prepare(
      `SELECT w.id, COALESCE(w.staff_code, '') as staff_code, w.name, w.location_id, w.contract_id,
              COALESCE(c.work_order_number, '') as work_order_number
       FROM workers w
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE w.id = ? AND w.is_deleted = 0`
    )
    .get(targetWorkerId) as
    | {
        id: number;
        staff_code: string;
        name: string;
        location_id: number | null;
        contract_id: number | null;
        work_order_number: string;
      }
    | undefined;

  if (!targetWorker) {
    return { ok: false, status: 404, error: `Existing Manpower worker #${targetWorkerId} not found.` };
  }

  const existingMapping = db
    .prepare(
      `SELECT m.worker_id, w.name as worker_name, COALESCE(w.staff_code, '') as staff_code
       FROM biometric_employee_mappings m
       JOIN workers w ON w.id = m.worker_id AND w.is_deleted = 0
       WHERE LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(?)) AND m.is_active = 1
       LIMIT 1`
    )
    .get(empCode) as { worker_id: number; worker_name: string; staff_code: string } | undefined;

  if (existingMapping) {
    if (existingMapping.worker_id === targetWorker.id) {
      return {
        ok: false,
        status: 409,
        error: `Machine ID ${empCode} is already linked to "${targetWorker.name}" (${targetWorker.staff_code || `ID #${targetWorker.id}`}).`,
      };
    }
    return {
      ok: false,
      status: 409,
      error: `Machine ID ${empCode} is already linked to another Manpower worker "${existingMapping.worker_name}" (${existingMapping.staff_code || `ID #${existingMapping.worker_id}`}).`,
    };
  }

  let nextContractId = targetWorker.contract_id;
  let nextLocationId = targetWorker.location_id;
  let nextWorkOrderNumber = targetWorker.work_order_number;
  let updatedWorkOrder = false;

  const requestedContractId =
    input.contract_id !== undefined && input.contract_id !== null && Number.isInteger(Number(input.contract_id)) && Number(input.contract_id) > 0
      ? Number(input.contract_id)
      : null;

  if (requestedContractId && (input.update_work_order || !targetWorker.contract_id)) {
    const contractRow = db
      .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ? AND is_deleted = 0`)
      .get(requestedContractId) as { id: number; location_id: number; work_order_number: string } | undefined;
    if (!contractRow) {
      return { ok: false, status: 404, error: 'Selected Work Order not found.' };
    }
    nextContractId = contractRow.id;
    nextLocationId = contractRow.location_id;
    nextWorkOrderNumber = contractRow.work_order_number;
    updatedWorkOrder = contractRow.id !== targetWorker.contract_id;
  }

  const rawPunchRow = db
    .prepare(
      `SELECT
         (SELECT rp.device_emp_name FROM biometric_raw_punches rp
          WHERE LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(?))
            AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
          ORDER BY rp.id DESC LIMIT 1) as raw_name`
    )
    .get(empCode) as { raw_name: string | null } | undefined;

  const originalMachineName = String(rawPunchRow?.raw_name || input.original_machine_name || targetWorker.name)
    .trim()
    .slice(0, 120);
  const nowIso = new Date().toISOString();
  const cleanRemarks = String(input.remarks || '').trim().slice(0, 240);

  const linkedPunches = db.transaction(() => {
    if (updatedWorkOrder && nextContractId && nextLocationId) {
      db.prepare(
        `UPDATE workers
         SET contract_id = ?, location_id = ?, updated_by = ?, updated_at = datetime('now')
         WHERE id = ? AND is_deleted = 0`
      ).run(nextContractId, nextLocationId, input.actorId, targetWorker.id);
    }

    db.prepare(
      `INSERT INTO biometric_employee_mappings
       (device_emp_code, device_emp_name, worker_id, is_active, notes, created_by, updated_by, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, datetime('now'))
       ON CONFLICT(device_emp_code) DO UPDATE SET
         device_emp_name = CASE WHEN TRIM(COALESCE(biometric_employee_mappings.device_emp_name, '')) != '' THEN biometric_employee_mappings.device_emp_name ELSE excluded.device_emp_name END,
         worker_id = excluded.worker_id,
         is_active = 1,
         notes = excluded.notes,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(
      empCode,
      originalMachineName,
      targetWorker.id,
      `Merged machine worker (${empCode}) into existing Manpower ${targetWorker.staff_code || `#${targetWorker.id}`}${nextWorkOrderNumber ? ` (WO ${nextWorkOrderNumber})` : ''}`.slice(0, 250),
      input.actorId,
      input.actorId
    );

    const punchRes = db
      .prepare(`UPDATE biometric_raw_punches SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`)
      .run(targetWorker.id, empCode);

    db.prepare(
      `UPDATE biometric_attendance_assignments SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?)) AND worker_id IS NULL`
    ).run(targetWorker.id, empCode);

    db.prepare(
      `INSERT INTO worker_identity_audit (
         event_type, worker_id, staff_code, device_emp_code, original_machine_name,
         old_worker_name, new_worker_name, old_worker_id, new_worker_id,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES ('MAP_MACHINE_WORKER', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
    ).run(
      targetWorker.id,
      targetWorker.staff_code,
      empCode,
      originalMachineName,
      originalMachineName,
      targetWorker.name,
      targetWorker.id,
      `[MERGE_MACHINE_TO_MANPOWER] ${cleanRemarks || 'Merged same-name punching machine worker into existing Manpower record'}${nextWorkOrderNumber ? ` (WO: ${nextWorkOrderNumber})` : ''}`.slice(0, 300),
      input.actorId,
      input.actorName,
      nowIso
    );

    return Number(punchRes.changes || 0);
  })();

  // Sync recent raw punches for this newly merged machine worker into the Attendance Register
  try {
    const cfg = getDeviceConfigRow();
    const toDate = new Date().toISOString().slice(0, 10);
    const d90 = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
    const calc = calculateDailyAttendanceFromRawPunches(d90, toDate, cfg).filter(
      (r) => r.device_emp_code.trim().toLowerCase() === empCode.toLowerCase()
    );
    if (calc.length > 0) {
      postCalculatedToAttendanceRegister(calc, cfg, input.actorId);
    }
  } catch {
    // Do not fail merge if attendance sync encounters an edge case
  }

  return {
    ok: true,
    device_emp_code: empCode,
    original_machine_name: originalMachineName,
    worker_id: targetWorker.id,
    staff_code: targetWorker.staff_code,
    worker_name: targetWorker.name,
    contract_id: nextContractId,
    location_id: nextLocationId,
    work_order_number: nextWorkOrderNumber,
    linked_punches: linkedPunches,
    updated_work_order: updatedWorkOrder,
  };
}

// ============================================================================
// 11. POST /api/biometric/save-to-manpower/bulk — Bulk Save Machine Workers under a Work Order
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric/save-to-manpower/bulk',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const contractId = Number(b.contract_id);
    const items = Array.isArray(b.workers) ? (b.workers as Array<Record<string, unknown>>) : [];
    const defaultDesignation = b.designation ? String(b.designation) : 'Worker';
    const defaultWorkType = b.work_type ? String(b.work_type) : 'General';
    const defaultDailyWage = b.daily_wage !== undefined ? Number(b.daily_wage) : 0;

    if (!Number.isInteger(contractId) || contractId <= 0) {
      res.status(400).json({ error: 'Please select a valid Work Order.' });
      return;
    }
    if (items.length === 0) {
      res.status(400).json({ error: 'Select at least one punching machine worker to save.' });
      return;
    }
    if (items.length > 500) {
      res.status(400).json({ error: 'Cannot bulk save more than 500 machine workers at once.' });
      return;
    }

    const actorName = req.user!.full_name || req.user!.email;
    const saved: Array<Record<string, unknown>> = [];
    const skipped: Array<{ device_emp_code: string; reason: string }> = [];
    const duplicate_conflicts: Array<{
      device_emp_code: string;
      original_machine_name: string;
      attempted_name: string;
      reason: string;
      matches: DuplicateWorkerMatch[];
    }> = [];

    for (const item of items) {
      const empCode = String(item.device_emp_code || '').trim();
      const origName = item.original_machine_name ? String(item.original_machine_name) : '';
      const name = String(item.name || origName || empCode).trim();
      const r = saveSingleMachineWorkerToManpower({
        device_emp_code: empCode,
        name,
        original_machine_name: origName || undefined,
        contract_id: contractId,
        designation: item.designation ? String(item.designation) : defaultDesignation,
        work_type: item.work_type ? String(item.work_type) : defaultWorkType,
        daily_wage: item.daily_wage !== undefined ? Number(item.daily_wage) : defaultDailyWage,
        mobile: item.mobile ? String(item.mobile) : '',
        date_of_birth: item.date_of_birth ? String(item.date_of_birth) : '',
        confirm_duplicate_review: Boolean(item.confirm_duplicate_review) || Boolean(b.confirm_duplicate_review),
        actorId: req.user!.id,
        actorName,
      });
      if (r.ok) {
        saved.push(r);
      } else {
        skipped.push({ device_emp_code: empCode, reason: r.error });
        if (r.duplicate_matches && r.duplicate_matches.length > 0) {
          duplicate_conflicts.push({
            device_emp_code: empCode,
            original_machine_name: origName || name,
            attempted_name: name,
            reason: r.error,
            matches: r.duplicate_matches,
          });
        }
      }
    }

    if (saved.length > 0) {
      checkpointDatabase();
      void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
      logActivity(
        req.user,
        'BULK_SAVE_MACHINE_WORKERS_TO_MANPOWER',
        'Manpower',
        contractId,
        `Bulk saved ${saved.length} punching machine worker(s) to Manpower under WO #${contractId}`
      );
    }

    res.json({
      ok: true,
      saved_count: saved.length,
      skipped_count: skipped.length,
      duplicate_conflict_count: duplicate_conflicts.length,
      saved_workers: saved,
      skipped,
      duplicate_conflicts,
    });
  }
);

// ============================================================================
// 12. POST /api/biometric/merge-to-manpower — Merge Single Machine Worker into Existing Manpower
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric/merge-to-manpower',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const actorName = req.user!.full_name || req.user!.email;

    const result = mergeSingleMachineWorkerIntoExistingManpower({
      device_emp_code: String(b.device_emp_code || ''),
      target_worker_id: Number(b.target_worker_id),
      original_machine_name: b.original_machine_name ? String(b.original_machine_name) : undefined,
      contract_id: b.contract_id !== undefined && b.contract_id !== null && b.contract_id !== '' ? Number(b.contract_id) : null,
      update_work_order: Boolean(b.update_work_order),
      remarks: b.remarks ? String(b.remarks) : undefined,
      actorId: req.user!.id,
      actorName,
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

    logActivity(
      req.user,
      'MERGE_MACHINE_WORKER_TO_MANPOWER',
      'Manpower',
      result.worker_id,
      `Merged machine worker ${result.device_emp_code} ("${result.original_machine_name}") into existing Manpower "${result.worker_name}" (${result.staff_code || `#${result.worker_id}`}) — ${result.linked_punches} raw punch(es) linked`
    );

    res.json({ ok: true, merged: result });
  }
);

// ============================================================================
// 13. POST /api/biometric/merge-to-manpower/bulk — Bulk Merge Machine Workers into Existing Manpower
// ============================================================================
biometricWorkOrderAssignmentsRouter.post(
  '/biometric/merge-to-manpower/bulk',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>;
    const rawItems = Array.isArray(b.items) ? (b.items as Array<Record<string, unknown>>) : [];
    const defaultContractId =
      b.contract_id !== undefined && b.contract_id !== null && b.contract_id !== '' ? Number(b.contract_id) : null;
    const defaultUpdateWo = Boolean(b.update_work_order);
    const defaultRemarks = b.remarks ? String(b.remarks) : '';

    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Select at least one punching machine worker to merge.' });
      return;
    }
    if (rawItems.length > 500) {
      res.status(400).json({ error: 'Cannot bulk merge more than 500 machine workers at once.' });
      return;
    }

    const actorName = req.user!.full_name || req.user!.email;
    const merged: Array<Record<string, unknown>> = [];
    const skipped: Array<{ device_emp_code: string; target_worker_id: number | null; reason: string }> = [];

    for (const item of rawItems) {
      const empCode = String(item.device_emp_code || '').trim();
      const targetWorkerId = Number(item.target_worker_id);
      const itemContractId =
        item.contract_id !== undefined && item.contract_id !== null && item.contract_id !== ''
          ? Number(item.contract_id)
          : defaultContractId;
      const itemUpdateWo = item.update_work_order !== undefined ? Boolean(item.update_work_order) : defaultUpdateWo;

      const r = mergeSingleMachineWorkerIntoExistingManpower({
        device_emp_code: empCode,
        target_worker_id: targetWorkerId,
        original_machine_name: item.original_machine_name ? String(item.original_machine_name) : undefined,
        contract_id: itemContractId,
        update_work_order: itemUpdateWo,
        remarks: item.remarks ? String(item.remarks) : defaultRemarks,
        actorId: req.user!.id,
        actorName,
      });

      if (r.ok) {
        merged.push(r);
      } else {
        skipped.push({
          device_emp_code: empCode,
          target_worker_id: Number.isInteger(targetWorkerId) && targetWorkerId > 0 ? targetWorkerId : null,
          reason: r.error,
        });
      }
    }

    if (merged.length > 0) {
      checkpointDatabase();
      void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});
      logActivity(
        req.user,
        'BULK_MERGE_MACHINE_WORKERS_TO_MANPOWER',
        'Manpower',
        '',
        `Bulk merged ${merged.length} punching machine worker(s) into existing Manpower records (${skipped.length} skipped)`
      );
    }

    res.json({
      ok: true,
      merged_count: merged.length,
      skipped_count: skipped.length,
      merged_workers: merged,
      skipped,
    });
  }
);



