import { Router, type Response } from 'express';
import { db } from '../db.ts';
import {
  getManagerLocationIds,
  getUserWorkOrderIds,
  hasGranularPermission,
  requireAuth,
  type AuthedRequest,
} from '../auth.ts';

export const todayPunchingRouter = Router();

/**
 * Returns current date and time in Asia/Kolkata (IST) timezone.
 * ISO date: YYYY-MM-DD, display date: DD-MM-YYYY.
 */
export function getCurrentIstDateInfo(now: Date = new Date()): {
  isoDate: string;
  displayDate: string;
  timeIst: string;
  timestampIst: string;
} {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') === '24' ? '00' : get('hour');
  const minute = get('minute');
  const second = get('second');

  return {
    isoDate: `${year}-${month}-${day}`,
    displayDate: `${day}-${month}-${year}`,
    timeIst: `${hour}:${minute}:${second}`,
    timestampIst: `${day}-${month}-${year} ${hour}:${minute}:${second} IST`,
  };
}

function formatDisplayDate(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function parseTimeToMinutes(timeStr: string): number | null {
  if (!timeStr) return null;
  const cleaned = String(timeStr).trim();
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(cleaned);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function normalizeTimeHHMMSS(raw: string): string {
  if (!raw) return '';
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(raw).trim());
  if (!m) return '';
  const hh = m[1].padStart(2, '0');
  const mm = m[2].padStart(2, '0');
  const ss = (m[3] || '00').padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatUtcOrLocalTimestampToIst(raw: string | null | undefined): string | null {
  if (!raw || !String(raw).trim()) return null;
  const s = String(raw).trim();
  // SQLite datetime('now') is 'YYYY-MM-DD HH:MM:SS' in UTC
  const sqliteUtc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s);
  const dt = new Date(sqliteUtc ? s.replace(' ', 'T') + 'Z' : s);
  if (Number.isNaN(dt.getTime())) return s;
  return getCurrentIstDateInfo(dt).timestampIst;
}

function classifyPersonType(workType: string | null | undefined, userRole: string | null | undefined): 'Worker' | 'Staff' {
  if (userRole === 'admin' || userRole === 'manager') return 'Staff';
  const wt = String(workType || '').toLowerCase();
  if (/\b(staff|supervisor|manager|admin|hr|office|accountant|engineer|safety|store|coordinator|owner|clerk|incharge)\b/i.test(wt)) {
    return 'Staff';
  }
  return 'Worker';
}

type PunchSourceLabel = 'Machine' | 'Imported File' | 'Manual Entry';

interface PunchEventDetail {
  event_id: string;
  punch_date: string;
  punch_time: string;
  punch_direction: string;
  punch_source: PunchSourceLabel;
  source_detail: string;
  device_serial: string;
  remarks: string;
}

interface PersonAccumulator {
  person_key: string;
  worker_id: number | null;
  person_code: string;
  person_name: string;
  person_type: 'Worker' | 'Staff';
  work_type: string;
  mobile: string;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  work_order_title: string;
  shift_id: number | null;
  shift_name: string;
  shift_start: string;
  grace_minutes: number;
  punch_events: PunchEventDetail[];
  sources: Set<PunchSourceLabel>;
  attendance_status: string | null;
  attendance_approval_status: string | null;
  has_actual_punch: boolean;
}

todayPunchingRouter.get('/dashboard/today-punching', requireAuth, (req: AuthedRequest, res: Response) => {
  try {
    const user = req.user!;
    const canView =
      user.role === 'admin' ||
      user.role === 'staff' ||
      hasGranularPermission(user, 'attendance_view') ||
      hasGranularPermission(user, 'dashboard_view');

    if (!canView) {
      res.status(403).json({ error: 'You do not have permission to view punching records.' });
      return;
    }

    const istNow = getCurrentIstDateInfo();
    const rawDate = String(req.query.date || '').trim();
    const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : istNow.isoDate;
    const selectedDateDisplay = formatDisplayDate(selectedDate);
    const isToday = selectedDate === istNow.isoDate;

    const filterLocationId = req.query.location_id ? Number(req.query.location_id) : null;
    const filterContractId = req.query.contract_id ? Number(req.query.contract_id) : null;
    const filterPersonType = String(req.query.person_type || 'all').trim();
    const filterShiftId = req.query.shift_id ? Number(req.query.shift_id) : null;
    const search = String(req.query.search || '').trim().toLowerCase();

    // Role & location/work-order scope
    const isAdmin = user.role === 'admin';
    const isSelfWorkerOnly = user.role === 'staff';
    const allowedLocationIds = isAdmin || isSelfWorkerOnly ? null : getManagerLocationIds(user.id);
    const allowedWorkOrderIds = isAdmin || isSelfWorkerOnly ? null : getUserWorkOrderIds(user.id);
    const hasWorkOrderRestrictions = Array.isArray(allowedWorkOrderIds) && allowedWorkOrderIds.length > 0;
    const canViewMobile = isAdmin || hasGranularPermission(user, 'workers_view');

    // Load biometric device config & latest sync logs
    const deviceCfg = db
      .prepare(
        `SELECT device_model, device_serial, device_location, connection_status, last_sync_at, last_tested_at,
                last_error, corporate_id, api_username, shift_start, shift_end, grace_minutes
         FROM biometric_device_configs WHERE id = 1`
      )
      .get() as
      | {
          device_model: string;
          device_serial: string;
          device_location: string;
          connection_status: string;
          last_sync_at: string;
          last_tested_at: string;
          last_error: string;
          corporate_id: string;
          api_username: string;
          shift_start: string;
          shift_end: string;
          grace_minutes: number;
        }
      | undefined;

    const latestSyncForDate = db
      .prepare(
        `SELECT id, sync_type, status, from_date, to_date, fetched_count, inserted_punches, completed_at, error_message
         FROM biometric_sync_logs
         WHERE status IN ('success', 'partial')
           AND sync_type IN ('manual_sync', 'auto_sync', 'excel_csv_import')
           AND (
             (from_date != '' AND to_date != '' AND from_date <= ? AND to_date >= ?)
             OR substr(completed_at, 1, 10) = ?
           )
         ORDER BY id DESC LIMIT 1`
      )
      .get(selectedDate, selectedDate, selectedDate) as
      | {
          id: number;
          sync_type: string;
          status: string;
          from_date: string;
          to_date: string;
          fetched_count: number;
          inserted_punches: number;
          completed_at: string;
          error_message: string;
        }
      | undefined;

    const latestAnySync = db
      .prepare(
        `SELECT id, sync_type, status, completed_at, error_message
         FROM biometric_sync_logs
         WHERE sync_type IN ('manual_sync', 'auto_sync', 'excel_csv_import', 'test_connection')
         ORDER BY id DESC LIMIT 1`
      )
      .get() as
      | { id: number; sync_type: string; status: string; completed_at: string; error_message: string }
      | undefined;

    // Reference lookup maps
    const locationsRows = db
      .prepare(`SELECT id, name FROM locations ORDER BY name ASC`)
      .all() as Array<{ id: number; name: string }>;
    const locationMap = new Map<number, string>(locationsRows.map((l) => [l.id, l.name]));

    const contractsRows = db
      .prepare(
        `SELECT id, location_id, work_order_number, COALESCE(NULLIF(description, ''), client_name, '') AS title
         FROM contracts
         WHERE COALESCE(is_deleted, 0) = 0
         ORDER BY work_order_number ASC`
      )
      .all() as Array<{ id: number; location_id: number; work_order_number: string; title: string }>;
    const contractMap = new Map<number, { location_id: number; work_order_number: string; title: string }>(
      contractsRows.map((c) => [c.id, c])
    );

    const shiftsRows = db
      .prepare(
        `SELECT id, shift_code, shift_name, start_time, end_time, grace_minutes, is_default
         FROM attendance_shifts WHERE is_active = 1 ORDER BY is_default DESC, shift_name ASC`
      )
      .all() as Array<{
      id: number;
      shift_code: string;
      shift_name: string;
      start_time: string;
      end_time: string;
      grace_minutes: number;
      is_default: number;
    }>;
    const shiftMap = new Map(shiftsRows.map((s) => [s.id, s]));
    const defaultShift = shiftsRows.find((s) => s.is_default === 1) || shiftsRows[0] || null;
    const fallbackShiftStart = deviceCfg?.shift_start || defaultShift?.start_time || '09:00';
    const fallbackGraceMinutes = Number(deviceCfg?.grace_minutes ?? defaultShift?.grace_minutes ?? 15);

    // Load workers + shift configs + linked user role + biometric mappings
    const workersRows = db
      .prepare(
        `SELECT w.id, w.staff_code, w.name, w.mobile, w.location_id, w.contract_id, w.work_type, w.is_active,
                eac.shift_id,
                u.role AS linked_user_role
         FROM workers w
         LEFT JOIN employee_attendance_configs eac ON eac.worker_id = w.id
         LEFT JOIN users u ON u.worker_id = w.id AND u.is_active = 1`
      )
      .all() as Array<{
      id: number;
      staff_code: string;
      name: string;
      mobile: string;
      location_id: number;
      contract_id: number | null;
      work_type: string;
      is_active: number;
      shift_id: number | null;
      linked_user_role: string | null;
    }>;
    const workerById = new Map(workersRows.map((w) => [w.id, w]));

    const mappingRows = db
      .prepare(`SELECT device_emp_code, device_emp_name, worker_id FROM biometric_employee_mappings WHERE is_active = 1`)
      .all() as Array<{ device_emp_code: string; device_emp_name: string; worker_id: number }>;
    const workerIdByDeviceCode = new Map<string, number>();
    const deviceCodeByWorkerId = new Map<number, string>();
    for (const m of mappingRows) {
      const codeKey = String(m.device_emp_code || '').trim().toUpperCase();
      if (codeKey) {
        workerIdByDeviceCode.set(codeKey, m.worker_id);
        if (!deviceCodeByWorkerId.has(m.worker_id)) {
          deviceCodeByWorkerId.set(m.worker_id, m.device_emp_code);
        }
      }
    }

    // Load date-specific biometric work-order assignments
    const bioAssignRows = db
      .prepare(
        `SELECT device_emp_code, worker_id, location_id, contract_id, work_order_number
         FROM biometric_attendance_assignments
         WHERE attendance_date = ?`
      )
      .all(selectedDate) as Array<{
      device_emp_code: string;
      worker_id: number | null;
      location_id: number;
      contract_id: number | null;
      work_order_number: string;
    }>;
    const bioAssignByCode = new Map<string, (typeof bioAssignRows)[number]>();
    const bioAssignByWorkerId = new Map<number, (typeof bioAssignRows)[number]>();
    for (const a of bioAssignRows) {
      if (a.device_emp_code) bioAssignByCode.set(a.device_emp_code.trim().toUpperCase(), a);
      if (a.worker_id) bioAssignByWorkerId.set(a.worker_id, a);
    }

    // 1. Raw biometric punches (Machine cloud_api or Imported File excel_csv)
    const rawPunches = db
      .prepare(
        `SELECT id, source_type, device_serial, device_emp_code, device_emp_name, worker_id,
                punch_timestamp, punch_date, punch_time, punch_direction, raw_in_time, raw_out_time
         FROM biometric_raw_punches
         WHERE punch_date = ?
         ORDER BY punch_time ASC, id ASC`
      )
      .all(selectedDate) as Array<{
      id: number;
      source_type: 'cloud_api' | 'excel_csv';
      device_serial: string;
      device_emp_code: string;
      device_emp_name: string;
      worker_id: number | null;
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
      punch_direction: string;
      raw_in_time: string;
      raw_out_time: string;
    }>;

    // 2. Admin manual biometric punches (miss-punch fixes)
    const manualPunches = db
      .prepare(
        `SELECT id, device_emp_code, worker_id, worker_name, punch_timestamp, punch_date, punch_time,
                punch_direction, location_id, contract_id, reason
         FROM biometric_manual_punches
         WHERE punch_date = ? AND is_active = 1
         ORDER BY punch_time ASC, id ASC`
      )
      .all(selectedDate) as Array<{
      id: number;
      device_emp_code: string;
      worker_id: number | null;
      worker_name: string;
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
      punch_direction: string;
      location_id: number | null;
      contract_id: number | null;
      reason: string;
    }>;

    // 3. Selfie punches (mobile/app punches -> Manual Entry source)
    const selfiePunches = db
      .prepare(
        `SELECT id, worker_id, punch_type, punch_timestamp, punch_date, punch_time, location_address, remarks
         FROM selfie_punches
         WHERE punch_date = ?
         ORDER BY punch_time ASC, id ASC`
      )
      .all(selectedDate) as Array<{
      id: number;
      worker_id: number;
      punch_type: string;
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
      location_address: string;
      remarks: string;
    }>;

    // 4. Formal attendance records for this date (preserves existing approval workflow)
    const attendanceRows = db
      .prepare(
        `SELECT id, worker_id, location_id, contract_id, work_order_number, status, is_approved, approval_status, remarks, created_at
         FROM attendance
         WHERE attendance_date = ?`
      )
      .all(selectedDate) as Array<{
      id: number;
      worker_id: number;
      location_id: number;
      contract_id: number | null;
      work_order_number: string;
      status: string;
      is_approved: number;
      approval_status: string;
      remarks: string;
      created_at: string;
    }>;
    const attendanceByWorkerId = new Map(attendanceRows.map((a) => [a.worker_id, a]));

    // Helper to get or initialize a unique person accumulator
    const personsMap = new Map<string, PersonAccumulator>();

    function getOrCreatePerson(opts: {
      workerId: number | null;
      deviceEmpCode?: string;
      fallbackName?: string;
      overrideLocationId?: number | null;
      overrideContractId?: number | null;
    }): PersonAccumulator {
      const codeNorm = String(opts.deviceEmpCode || '').trim().toUpperCase();
      const resolvedWorkerId = opts.workerId || (codeNorm ? workerIdByDeviceCode.get(codeNorm) ?? null : null);
      const worker = resolvedWorkerId ? workerById.get(resolvedWorkerId) : undefined;
      const personKey = worker ? `worker:${worker.id}` : `code:${codeNorm || (opts.fallbackName || 'unknown').toLowerCase()}`;

      const existing = personsMap.get(personKey);
      if (existing) {
        if (!existing.location_id && opts.overrideLocationId) {
          existing.location_id = opts.overrideLocationId;
          existing.location_name = locationMap.get(opts.overrideLocationId) || '';
        }
        if (!existing.contract_id && opts.overrideContractId) {
          existing.contract_id = opts.overrideContractId;
          const c = contractMap.get(opts.overrideContractId);
          if (c) {
            existing.work_order_number = c.work_order_number;
            existing.work_order_title = c.title;
          }
        }
        return existing;
      }

      const bioAssign =
        (codeNorm ? bioAssignByCode.get(codeNorm) : undefined) ||
        (worker ? bioAssignByWorkerId.get(worker.id) : undefined);
      const attRow = worker ? attendanceByWorkerId.get(worker.id) : undefined;

      const resolvedLocationId =
        bioAssign?.location_id ??
        opts.overrideLocationId ??
        attRow?.location_id ??
        worker?.location_id ??
        null;

      const resolvedContractId =
        bioAssign?.contract_id ??
        opts.overrideContractId ??
        attRow?.contract_id ??
        worker?.contract_id ??
        null;

      const contractObj = resolvedContractId ? contractMap.get(resolvedContractId) : undefined;
      const resolvedWorkOrder =
        bioAssign?.work_order_number ||
        contractObj?.work_order_number ||
        attRow?.work_order_number ||
        '';

      const shiftObj = (worker?.shift_id ? shiftMap.get(worker.shift_id) : undefined) || defaultShift;

      const personCode =
        worker?.staff_code?.trim() ||
        (opts.deviceEmpCode || '').trim() ||
        (worker ? deviceCodeByWorkerId.get(worker.id) || `W-${worker.id}` : 'UNMAPPED');

      const acc: PersonAccumulator = {
        person_key: personKey,
        worker_id: worker ? worker.id : null,
        person_code: personCode,
        person_name: worker?.name || opts.fallbackName || personCode,
        person_type: classifyPersonType(worker?.work_type, worker?.linked_user_role),
        work_type: worker?.work_type || 'Unmapped Biometric',
        mobile: worker?.mobile || '',
        location_id: resolvedLocationId,
        location_name: resolvedLocationId ? locationMap.get(resolvedLocationId) || '' : '',
        contract_id: resolvedContractId,
        work_order_number: resolvedWorkOrder,
        work_order_title: contractObj?.title || '',
        shift_id: shiftObj ? shiftObj.id : null,
        shift_name: shiftObj ? shiftObj.shift_name : `General (${fallbackShiftStart})`,
        shift_start: shiftObj ? shiftObj.start_time : fallbackShiftStart,
        grace_minutes: shiftObj ? shiftObj.grace_minutes : fallbackGraceMinutes,
        punch_events: [],
        sources: new Set<PunchSourceLabel>(),
        attendance_status: attRow ? attRow.status : null,
        attendance_approval_status: attRow ? attRow.approval_status : null,
        has_actual_punch: false,
      };
      personsMap.set(personKey, acc);
      return acc;
    }

    // Feed raw biometric punches
    let machinePunchEventCount = 0;
    let importedPunchEventCount = 0;
    for (const p of rawPunches) {
      const sourceLabel: PunchSourceLabel = p.source_type === 'excel_csv' ? 'Imported File' : 'Machine';
      if (sourceLabel === 'Machine') machinePunchEventCount++;
      else importedPunchEventCount++;

      const person = getOrCreatePerson({
        workerId: p.worker_id,
        deviceEmpCode: p.device_emp_code,
        fallbackName: p.device_emp_name || p.device_emp_code,
      });
      person.sources.add(sourceLabel);
      person.has_actual_punch = true;

      // Support InOut summary rows that carry both raw_in_time and raw_out_time
      const inT = normalizeTimeHHMMSS(p.raw_in_time);
      const outT = normalizeTimeHHMMSS(p.raw_out_time);
      if (inT && outT && inT !== outT) {
        person.punch_events.push({
          event_id: `raw-${p.id}-in`,
          punch_date: p.punch_date,
          punch_time: inT,
          punch_direction: 'IN',
          punch_source: sourceLabel,
          source_detail: p.source_type === 'excel_csv' ? 'Imported Biometric File' : 'Biometric Machine',
          device_serial: p.device_serial || '',
          remarks: '',
        });
        person.punch_events.push({
          event_id: `raw-${p.id}-out`,
          punch_date: p.punch_date,
          punch_time: outT,
          punch_direction: 'OUT',
          punch_source: sourceLabel,
          source_detail: p.source_type === 'excel_csv' ? 'Imported Biometric File' : 'Biometric Machine',
          device_serial: p.device_serial || '',
          remarks: '',
        });
      } else {
        const pt = normalizeTimeHHMMSS(p.punch_time || p.raw_in_time || p.raw_out_time);
        person.punch_events.push({
          event_id: `raw-${p.id}`,
          punch_date: p.punch_date,
          punch_time: pt,
          punch_direction: p.punch_direction || 'PUNCH',
          punch_source: sourceLabel,
          source_detail: p.source_type === 'excel_csv' ? 'Imported Biometric File' : 'Biometric Machine',
          device_serial: p.device_serial || '',
          remarks: '',
        });
      }
    }

    // Feed manual biometric punches
    for (const mp of manualPunches) {
      const person = getOrCreatePerson({
        workerId: mp.worker_id,
        deviceEmpCode: mp.device_emp_code,
        fallbackName: mp.worker_name || mp.device_emp_code,
        overrideLocationId: mp.location_id,
        overrideContractId: mp.contract_id,
      });
      person.sources.add('Manual Entry');
      person.has_actual_punch = true;
      person.punch_events.push({
        event_id: `manual-${mp.id}`,
        punch_date: mp.punch_date,
        punch_time: normalizeTimeHHMMSS(mp.punch_time),
        punch_direction: mp.punch_direction || 'OUT',
        punch_source: 'Manual Entry',
        source_detail: 'Admin Manual Punch',
        device_serial: '',
        remarks: mp.reason || '',
      });
    }

    // Feed selfie punches
    for (const sp of selfiePunches) {
      const person = getOrCreatePerson({
        workerId: sp.worker_id,
      });
      person.sources.add('Manual Entry');
      person.has_actual_punch = true;
      person.punch_events.push({
        event_id: `selfie-${sp.id}`,
        punch_date: sp.punch_date,
        punch_time: normalizeTimeHHMMSS(sp.punch_time),
        punch_direction: sp.punch_type || 'IN',
        punch_source: 'Manual Entry',
        source_detail: 'Mobile Selfie Punch',
        device_serial: '',
        remarks: sp.remarks || sp.location_address || '',
      });
    }

    // Feed manual attendance rows that do not have punch records (distinguished as Manual Entry)
    for (const att of attendanceRows) {
      const personKey = `worker:${att.worker_id}`;
      if (!personsMap.has(personKey)) {
        const person = getOrCreatePerson({
          workerId: att.worker_id,
          overrideLocationId: att.location_id,
          overrideContractId: att.contract_id,
        });
        person.sources.add('Manual Entry');
        person.attendance_status = att.status;
        person.attendance_approval_status = att.approval_status;
      }
    }

    // Scope & filter helper
    function isPersonAllowedAndMatchesFilters(p: PersonAccumulator): boolean {
      if (isSelfWorkerOnly) {
        if (!user.worker_id || p.worker_id !== user.worker_id) return false;
      } else if (!isAdmin) {
        if (allowedLocationIds !== null) {
          if (p.location_id === null || !allowedLocationIds.includes(p.location_id)) return false;
        }
        if (hasWorkOrderRestrictions && allowedWorkOrderIds) {
          if (p.contract_id === null || !allowedWorkOrderIds.includes(p.contract_id)) return false;
        }
      }

      if (filterLocationId && Number.isFinite(filterLocationId)) {
        if (p.location_id !== filterLocationId) return false;
      }
      if (filterContractId && Number.isFinite(filterContractId)) {
        if (p.contract_id !== filterContractId) return false;
      }
      if (filterPersonType && filterPersonType !== 'all') {
        if (p.person_type.toLowerCase() !== filterPersonType.toLowerCase()) return false;
      }
      if (filterShiftId && Number.isFinite(filterShiftId)) {
        if (p.shift_id !== filterShiftId) return false;
      }
      if (search) {
        const hay = `${p.person_code} ${p.person_name} ${p.work_order_number} ${p.location_name} ${p.work_type}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    }

    // Build final consolidated unique-person register & detailed event list
    const registerRows: Array<{
      person_key: string;
      worker_id: number | null;
      person_code: string;
      person_name: string;
      person_type: 'Worker' | 'Staff';
      work_type: string;
      mobile: string | null;
      location_id: number | null;
      location_name: string;
      contract_id: number | null;
      work_order_number: string;
      work_order_title: string;
      shift_id: number | null;
      shift_name: string;
      punch_in_date: string | null;
      punch_in_time: string | null;
      punch_out_date: string | null;
      punch_out_time: string | null;
      punch_count: number;
      is_late: boolean | null;
      late_minutes: number | null;
      attendance_status: string;
      attendance_approval_status: string | null;
      punch_source: PunchSourceLabel;
      all_sources: PunchSourceLabel[];
      has_actual_punch: boolean;
      punch_events: PunchEventDetail[];
    }> = [];

    let uniqueWorkersPunched = 0;
    let uniqueStaffPunched = 0;
    let totalPunchEvents = 0;
    let presentCount = 0;
    let lateCount = 0;
    let explicitAbsentCount = 0;
    let earliestPunchIn: string | null = null;
    let latestPunchOut: string | null = null;

    for (const p of personsMap.values()) {
      if (!isPersonAllowedAndMatchesFilters(p)) continue;

      // Sort person's punch events chronologically
      p.punch_events.sort((a, b) => a.punch_time.localeCompare(b.punch_time));

      const timedEvents = p.punch_events.filter((e) => Boolean(e.punch_time));
      const firstEvent = timedEvents[0] || null;
      const lastEvent = timedEvents.length > 1 ? timedEvents[timedEvents.length - 1] : null;

      const punchInTime = firstEvent ? firstEvent.punch_time : null;
      const punchOutTime = lastEvent && lastEvent.punch_time !== punchInTime ? lastEvent.punch_time : null;

      if (punchInTime && (!earliestPunchIn || punchInTime < earliestPunchIn)) {
        earliestPunchIn = punchInTime;
      }
      if (punchOutTime && (!latestPunchOut || punchOutTime > latestPunchOut)) {
        latestPunchOut = punchOutTime;
      }

      // Compute lateness ONLY when an actual punch-in time exists
      let isLate: boolean | null = null;
      let lateMinutes: number | null = null;
      if (punchInTime && p.shift_start) {
        const punchMin = parseTimeToMinutes(punchInTime);
        const shiftMin = parseTimeToMinutes(p.shift_start);
        if (punchMin !== null && shiftMin !== null) {
          const threshold = shiftMin + (Number.isFinite(p.grace_minutes) ? p.grace_minutes : 15);
          if (punchMin > threshold) {
            isLate = true;
            lateMinutes = punchMin - shiftMin;
          } else {
            isLate = false;
            lateMinutes = 0;
          }
        }
      }

      // Primary source priority: Machine > Imported File > Manual Entry
      const primarySource: PunchSourceLabel = p.sources.has('Machine')
        ? 'Machine'
        : p.sources.has('Imported File')
        ? 'Imported File'
        : 'Manual Entry';

      // Attendance status (preserve manual approval status, never fabricate Absent)
      let displayStatus = 'Punched In';
      if (p.attendance_status) {
        displayStatus = p.attendance_status;
      } else if (p.has_actual_punch) {
        displayStatus = isLate ? 'Late' : 'Present';
      }

      // Update unique-person summary counters strictly ONCE per person
      if (p.has_actual_punch) {
        if (p.person_type === 'Staff') uniqueStaffPunched++;
        else uniqueWorkersPunched++;
        presentCount++;
        if (isLate) lateCount++;
        totalPunchEvents += p.punch_events.length;
      } else if (p.attendance_status === 'Present' || p.attendance_status === 'Half-Day') {
        presentCount++;
      } else if (p.attendance_status === 'Absent') {
        explicitAbsentCount++;
      }

      const allowMobileForRow = canViewMobile || (isSelfWorkerOnly && p.worker_id === user.worker_id);

      registerRows.push({
        person_key: p.person_key,
        worker_id: p.worker_id,
        person_code: p.person_code,
        person_name: p.person_name,
        person_type: p.person_type,
        work_type: p.work_type,
        mobile: allowMobileForRow ? p.mobile || '' : null,
        location_id: p.location_id,
        location_name: p.location_name || 'Unassigned Site',
        contract_id: p.contract_id,
        work_order_number: p.work_order_number || 'Unassigned WO',
        work_order_title: p.work_order_title,
        shift_id: p.shift_id,
        shift_name: p.shift_name,
        punch_in_date: firstEvent ? formatDisplayDate(firstEvent.punch_date) : null,
        punch_in_time: punchInTime,
        punch_out_date: punchOutTime && lastEvent ? formatDisplayDate(lastEvent.punch_date) : null,
        punch_out_time: punchOutTime,
        punch_count: p.punch_events.length,
        is_late: isLate,
        late_minutes: lateMinutes,
        attendance_status: displayStatus,
        attendance_approval_status: p.attendance_approval_status,
        punch_source: primarySource,
        all_sources: Array.from(p.sources),
        has_actual_punch: p.has_actual_punch,
        punch_events: p.punch_events,
      });
    }

    // Sort register: actual punches first (by earliest punch-in), then manual entries by name
    registerRows.sort((a, b) => {
      if (a.has_actual_punch !== b.has_actual_punch) return a.has_actual_punch ? -1 : 1;
      if (a.punch_in_time && b.punch_in_time) return a.punch_in_time.localeCompare(b.punch_in_time);
      return a.person_name.localeCompare(b.person_name);
    });

    // Load active multi-device punching machine registry health (honest status, never fabricates attendance)
    const registeredDevices = db
      .prepare(
        `SELECT id, device_code, device_name, device_serial, protocol, connection_status, last_heartbeat_at, last_sync_at, last_error
         FROM biometric_devices WHERE is_active = 1 ORDER BY id ASC`
      )
      .all() as Array<{
      id: number;
      device_code: string;
      device_name: string;
      device_serial: string;
      protocol: string;
      connection_status: string;
      last_heartbeat_at: string;
      last_sync_at: string;
      last_error: string;
    }>;
    const onlineDeviceCount = registeredDevices.filter((d) => d.connection_status === 'online').length;
    const offlineOrErrorDevices = registeredDevices.filter(
      (d) => d.connection_status === 'offline' || d.connection_status === 'error'
    );

    // Determine honest sync status
    const hasDeviceCredentials =
      Boolean(deviceCfg?.corporate_id && deviceCfg?.api_username) || registeredDevices.length > 0;
    const hasMachineOrImportDataForDate =
      machinePunchEventCount > 0 || importedPunchEventCount > 0 || Boolean(latestSyncForDate);

    let syncStatus: 'synced' | 'not_synced' | 'disconnected' = 'not_synced';
    let syncMessage = 'Punching data not synced';

    if (hasMachineOrImportDataForDate) {
      syncStatus = 'synced';
      syncMessage =
        machinePunchEventCount > 0
          ? offlineOrErrorDevices.length > 0
            ? `Biometric punching data synced (${offlineOrErrorDevices.length} registered machine(s) currently offline/error)`
            : 'Biometric punching data synced'
          : importedPunchEventCount > 0
          ? 'Imported biometric punching data available'
          : 'Biometric sync completed for this date (0 machine punches recorded)';
    } else if (deviceCfg?.connection_status === 'error' || offlineOrErrorDevices.length > 0) {
      syncStatus = 'disconnected';
      const firstErr = offlineOrErrorDevices[0]?.last_error || deviceCfg?.last_error || '';
      syncMessage = firstErr
        ? `Punching machine offline / disconnected — ${firstErr.slice(0, 140)}`
        : 'Punching data not synced — Biometric machine is offline or disconnected.';
    } else if (!hasDeviceCredentials || deviceCfg?.connection_status === 'not_configured') {
      syncStatus = 'not_synced';
      syncMessage = 'Punching data not synced — Biometric machine is not configured or connected yet.';
    } else {
      syncStatus = 'not_synced';
      syncMessage = 'Punching data not synced for this date.';
    }

    // Reliable Present / Absent / Late flags:
    // NEVER fabricate absent counts when punching data is missing or unsynced.
    const hasReliablePresentData = presentCount > 0 || syncStatus === 'synced';
    const hasReliableLateData = uniqueWorkersPunched + uniqueStaffPunched > 0;
    const hasExplicitAttendanceForDate = attendanceRows.length > 0;

    let absentCount: number | null = null;
    let absentNote = 'Punching data not synced — absent count hidden to prevent false absences.';
    if (hasExplicitAttendanceForDate) {
      absentCount = explicitAbsentCount;
      absentNote = 'Based on recorded attendance register entries.';
    } else if (syncStatus === 'synced' && !isToday && !isSelfWorkerOnly) {
      // Only for past dates where machine actually synced: count scoped active mapped workers with zero punches
      const punchedWorkerIds = new Set(registerRows.map((r) => r.worker_id).filter((id): id is number => id !== null));
      let absentMapped = 0;
      for (const w of workersRows) {
        if (!w.is_active) continue;
        if (!deviceCodeByWorkerId.has(w.id)) continue;
        if (allowedLocationIds !== null && !allowedLocationIds.includes(w.location_id)) continue;
        if (hasWorkOrderRestrictions && allowedWorkOrderIds && (!w.contract_id || !allowedWorkOrderIds.includes(w.contract_id))) {
          continue;
        }
        if (filterLocationId && w.location_id !== filterLocationId) continue;
        if (filterContractId && w.contract_id !== filterContractId) continue;
        if (!punchedWorkerIds.has(w.id)) absentMapped++;
      }
      absentCount = absentMapped;
      absentNote = 'Based on synced biometric log vs active mapped workers for completed date.';
    } else if (syncStatus === 'synced' && isToday) {
      absentCount = null;
      absentNote = 'Day in progress — workers may still punch in.';
    }

    const latestDeviceSyncRaw = registeredDevices
      .map((d) => d.last_sync_at || d.last_heartbeat_at)
      .filter(Boolean)
      .sort()
      .pop();
    const lastDataSyncRaw =
      latestSyncForDate?.completed_at || latestDeviceSyncRaw || deviceCfg?.last_sync_at || latestAnySync?.completed_at || null;

    // Scoped filter options for UI dropdowns
    const scopedLocations = locationsRows.filter((l) => isAdmin || allowedLocationIds === null || allowedLocationIds.includes(l.id));
    const scopedContracts = contractsRows.filter((c) => {
      if (isAdmin) return true;
      if (allowedLocationIds !== null && !allowedLocationIds.includes(c.location_id)) return false;
      if (hasWorkOrderRestrictions && allowedWorkOrderIds && !allowedWorkOrderIds.includes(c.id)) return false;
      return true;
    });

    res.json({
      ok: true,
      timezone: 'Asia/Kolkata',
      today_ist_iso: istNow.isoDate,
      today_ist_display: istNow.displayDate,
      selected_date: selectedDate,
      selected_date_display: selectedDateDisplay,
      is_today: isToday,
      generated_at_ist: istNow.timestampIst,
      can_view_mobile: canViewMobile || isSelfWorkerOnly,
      sync_status: syncStatus,
      sync_message: syncMessage,
      device_status: {
        device_model: registeredDevices[0]?.device_name || deviceCfg?.device_model || 'ZK902',
        device_serial: registeredDevices[0]?.device_serial || deviceCfg?.device_serial || '',
        connection_status:
          onlineDeviceCount > 0
            ? 'connected'
            : offlineOrErrorDevices.length > 0
            ? 'error'
            : deviceCfg?.connection_status || 'not_configured',
        active_device_count: registeredDevices.length,
        online_device_count: onlineDeviceCount,
        offline_device_count: offlineOrErrorDevices.length,
        last_sync_at_ist: formatUtcOrLocalTimestampToIst(lastDataSyncRaw),
        last_error: offlineOrErrorDevices[0]?.last_error || deviceCfg?.last_error || '',
      },
      summary: {
        unique_workers_punched: uniqueWorkersPunched,
        unique_staff_punched: uniqueStaffPunched,
        total_unique_persons_punched: uniqueWorkersPunched + uniqueStaffPunched,
        total_punch_events: totalPunchEvents,
        present_count: hasReliablePresentData ? presentCount : null,
        absent_count: absentCount,
        absent_note: absentNote,
        late_count: hasReliableLateData ? lateCount : null,
        first_punch_in_time: earliestPunchIn,
        last_punch_out_time: latestPunchOut,
        last_data_sync_time: formatUtcOrLocalTimestampToIst(lastDataSyncRaw),
      },
      register: registerRows,
      filters: {
        locations: scopedLocations,
        contracts: scopedContracts,
        shifts: shiftsRows.map((s) => ({
          id: s.id,
          shift_code: s.shift_code,
          shift_name: s.shift_name,
          start_time: s.start_time,
          end_time: s.end_time,
        })),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load Today\'s Punching dashboard.' });
  }
});
