import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessWorker,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { savePrivateFile } from '../fileStorage.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';
import { broadcastPunchingUpdate } from '../punchingEvents.ts';
import {
  checkPunchCooldownStatus,
  filterPunchesByCooldown,
  getPunchCooldownMinutes,
  parsePunchDateTimeToMs,
} from '../punchDeduplication.ts';

export const attendanceSuiteRouter = Router();

const MAX_SELFIE_BYTES = 5 * 1024 * 1024; // 5 MB

const uploadSelfie = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SELFIE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = (file.originalname || '').toLowerCase().split('.').pop() || '';
    const mime = (file.mimetype || '').toLowerCase();
    if (['jpg', 'jpeg', 'png', 'webp'].includes(ext) || mime.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, or WebP selfie photos are supported.'));
    }
  },
});

export interface ShiftRow {
  id: number;
  shift_code: string;
  shift_name: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  is_overnight: number;
  grace_minutes: number;
  early_exit_grace_minutes: number;
  half_day_hours: number;
  full_day_hours: number;
  overtime_after_hours: number;
  is_default: number;
  is_active: number;
}

export interface PolicyRow {
  id: number;
  policy_code: string;
  policy_name: string;
  late_grace_minutes: number;
  early_out_grace_minutes: number;
  max_lates_for_half_day: number;
  missing_punch_rule: 'half_day' | 'present_review' | 'absent_review';
  weekly_off_day: string;
  overtime_enabled: number;
  min_overtime_minutes: number;
  auto_post_status: 'Draft' | 'Submitted';
  require_selfie_gps: number;
  is_default: number;
  is_active: number;
}

export interface EffectiveWorkerRules {
  shift_id: number | null;
  shift_name: string;
  start_time: string;
  end_time: string;
  is_overnight: boolean;
  grace_minutes: number;
  early_exit_grace_minutes: number;
  half_day_hours: number;
  full_day_hours: number;
  overtime_after_hours: number;
  policy_id: number | null;
  policy_name: string;
  missing_punch_rule: 'half_day' | 'present_review' | 'absent_review';
  weekly_off_day: string;
  overtime_allowed: boolean;
  min_overtime_minutes: number;
  auto_post_status: 'Draft' | 'Submitted';
  selfie_punch_enabled: boolean;
  biometric_enabled: boolean;
  auto_attendance_enabled: boolean;
  require_selfie_gps: boolean;
}

const VALID_DAYS = new Set(['None', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isValidHHMM(v: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(v.trim());
}

function isValidIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v.trim());
}

function isValidIsoMonth(v: string): boolean {
  return /^\d{4}-\d{2}$/.test(v.trim());
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function parseTimeToMinutes(hhmm: string): number {
  const parts = String(hhmm || '09:00').trim().split(':');
  return Number(parts[0] || 0) * 60 + Number(parts[1] || 0);
}

function addDaysIso(isoDate: string, delta: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function getDayNameOfIso(isoDate: string): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return '';
  return DAY_NAMES[dt.getUTCDay()] || '';
}

function listDatesInRange(fromDate: string, toDate: string): string[] {
  const dates: string[] = [];
  let cur = fromDate;
  let guard = 0;
  while (cur <= toDate && guard < 370) {
    dates.push(cur);
    cur = addDaysIso(cur, 1);
    guard += 1;
  }
  return dates;
}

function getDefaultShift(): ShiftRow | null {
  return (
    (db.prepare(`SELECT * FROM attendance_shifts WHERE is_active = 1 ORDER BY is_default DESC, id ASC LIMIT 1`).get() as
      | ShiftRow
      | undefined) || null
  );
}

function getDefaultPolicy(): PolicyRow | null {
  return (
    (db.prepare(`SELECT * FROM attendance_policies WHERE is_active = 1 ORDER BY is_default DESC, id ASC LIMIT 1`).get() as
      | PolicyRow
      | undefined) || null
  );
}

export function resolveEffectiveWorkerRules(workerId: number): EffectiveWorkerRules {
  const cfg = db
    .prepare(`SELECT * FROM employee_attendance_configs WHERE worker_id = ?`)
    .get(workerId) as
    | {
        worker_id: number;
        shift_id: number | null;
        policy_id: number | null;
        weekly_off_day: string;
        selfie_punch_enabled: number;
        biometric_enabled: number;
        overtime_allowed: number;
        auto_attendance_enabled: number;
      }
    | undefined;

  const shift: ShiftRow | null =
    (cfg?.shift_id
      ? (db.prepare(`SELECT * FROM attendance_shifts WHERE id = ? AND is_active = 1`).get(cfg.shift_id) as ShiftRow | undefined)
      : undefined) || getDefaultShift();

  const policy: PolicyRow | null =
    (cfg?.policy_id
      ? (db.prepare(`SELECT * FROM attendance_policies WHERE id = ? AND is_active = 1`).get(cfg.policy_id) as PolicyRow | undefined)
      : undefined) || getDefaultPolicy();

  const startTime = shift?.start_time || '09:00';
  const endTime = shift?.end_time || '18:00';
  const isOvernight = Boolean(
    (shift?.is_overnight ?? 0) === 1 || parseTimeToMinutes(endTime) <= parseTimeToMinutes(startTime)
  );
  const grace = policy ? policy.late_grace_minutes : shift?.grace_minutes ?? 15;

  return {
    shift_id: shift?.id ?? null,
    shift_name: shift?.shift_name || 'General Shift (09:00 - 18:00)',
    start_time: startTime,
    end_time: endTime,
    is_overnight: isOvernight,
    grace_minutes: Math.max(0, Number(grace || 0)),
    early_exit_grace_minutes: Math.max(0, Number(policy?.early_out_grace_minutes ?? shift?.early_exit_grace_minutes ?? 15)),
    half_day_hours: Math.max(0.5, Number(shift?.half_day_hours ?? 4)),
    full_day_hours: Math.max(1, Number(shift?.full_day_hours ?? 7.5)),
    overtime_after_hours: Math.max(1, Number(shift?.overtime_after_hours ?? 8)),
    policy_id: policy?.id ?? null,
    policy_name: policy?.policy_name || 'Standard Site Policy',
    missing_punch_rule: policy?.missing_punch_rule || 'half_day',
    weekly_off_day: cfg?.weekly_off_day || policy?.weekly_off_day || 'Sunday',
    overtime_allowed: Boolean((cfg?.overtime_allowed ?? 1) === 1 && (policy?.overtime_enabled ?? 1) === 1),
    min_overtime_minutes: Math.max(0, Number(policy?.min_overtime_minutes ?? 30)),
    auto_post_status: policy?.auto_post_status === 'Submitted' ? 'Submitted' : 'Draft',
    selfie_punch_enabled: (cfg?.selfie_punch_enabled ?? 1) === 1,
    biometric_enabled: (cfg?.biometric_enabled ?? 1) === 1,
    auto_attendance_enabled: (cfg?.auto_attendance_enabled ?? 1) === 1,
    require_selfie_gps: (policy?.require_selfie_gps ?? 0) === 1,
  };
}

/**
 * Unified Automatic Attendance Calculation & Register Posting for a Worker (or all workers)
 * Merges BOTH biometric_raw_punches AND selfie_punches, applies each worker's OWN
 * Shift Master + Policy Master + Weekly Off rules, and NEVER overwrites Approved attendance!
 */
export function runAutoAttendanceForDateRange(params: {
  fromDate: string;
  toDate: string;
  workerId?: number | null;
  includeWeeklyOff?: boolean;
  actorUserId: number | null;
}): {
  processed_workers: number;
  calculated_days: number;
  posted_attendance: number;
  weekly_off_marked: number;
  skipped_approved: number;
  results: Array<{
    worker_id: number;
    worker_name: string;
    attendance_date: string;
    shift_name: string;
    source: string;
    first_in: string;
    last_out: string;
    total_punches: number;
    working_hours: number;
    overtime_hours: number;
    late_minutes: number;
    status: string;
    approval_status: string;
    skipped_approved: boolean;
  }>;
} {
  const { fromDate, toDate, workerId = null, includeWeeklyOff = false, actorUserId } = params;
  const nowIso = new Date().toISOString();

  const workers = (
    workerId
      ? db
          .prepare(
            `SELECT w.id, w.name, w.staff_code, w.location_id, w.contract_id, w.daily_wage,
                    COALESCE(c.work_order_number, '') as work_order_number
             FROM workers w
             LEFT JOIN contracts c ON c.id = w.contract_id
             WHERE w.id = ? AND w.location_id IS NOT NULL`
          )
          .all(workerId)
      : db
          .prepare(
            `SELECT w.id, w.name, w.staff_code, w.location_id, w.contract_id, w.daily_wage,
                    COALESCE(c.work_order_number, '') as work_order_number
             FROM workers w
             LEFT JOIN contracts c ON c.id = w.contract_id
             WHERE w.is_active = 1 AND w.location_id IS NOT NULL`
          )
          .all()
  ) as Array<{
    id: number;
    name: string;
    staff_code: string;
    location_id: number;
    contract_id: number | null;
    daily_wage: number;
    work_order_number: string;
  }>;

  const queryToDate = addDaysIso(toDate, 1);

  const existingAttStmt = db.prepare(
    `SELECT id, status, approval_status, is_approved FROM attendance WHERE worker_id = ? AND attendance_date = ?`
  );
  const upsertAttStmt = db.prepare(
    `INSERT INTO attendance (
      worker_id, location_id, contract_id, work_order_number, attendance_date,
      status, working_hours, overtime_hours, punch_reference,
      first_in, last_out, total_punches, late_minutes, attendance_source, shift_name,
      wage_snapshot, marked_by, remarks,
      is_approved, approval_status, submitted_by, submitted_at, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    ON CONFLICT(worker_id, attendance_date) DO UPDATE SET
      status = excluded.status,
      working_hours = excluded.working_hours,
      overtime_hours = excluded.overtime_hours,
      punch_reference = excluded.punch_reference,
      first_in = excluded.first_in,
      last_out = excluded.last_out,
      total_punches = excluded.total_punches,
      late_minutes = excluded.late_minutes,
      attendance_source = excluded.attendance_source,
      shift_name = excluded.shift_name,
      remarks = excluded.remarks,
      approval_status = excluded.approval_status,
      submitted_by = COALESCE(excluded.submitted_by, attendance.submitted_by),
      submitted_at = COALESCE(excluded.submitted_at, attendance.submitted_at),
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
    WHERE attendance.is_approved = 0 AND attendance.approval_status != 'Approved'`
  );

  const bioPunchesStmt = db.prepare(
    `SELECT punch_timestamp, punch_date, punch_time, punch_direction, device_emp_code
     FROM (
       SELECT rp.punch_timestamp, rp.punch_date, rp.punch_time, rp.punch_direction, rp.device_emp_code
       FROM biometric_raw_punches rp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(rp.device_emp_code)) AND m.is_active = 1
       WHERE COALESCE(m.worker_id, rp.worker_id) = ?
         AND rp.punch_date >= ? AND rp.punch_date <= ?
       UNION ALL
       SELECT mp.punch_timestamp, mp.punch_date, mp.punch_time, mp.punch_direction,
              COALESCE(NULLIF(TRIM(mp.device_emp_code), ''), 'W-' || mp.worker_id) as device_emp_code
       FROM biometric_manual_punches mp
       LEFT JOIN biometric_employee_mappings m2
         ON LOWER(TRIM(m2.device_emp_code)) = LOWER(TRIM(mp.device_emp_code))
         AND TRIM(COALESCE(mp.device_emp_code, '')) != ''
         AND m2.is_active = 1
       WHERE mp.is_active = 1
         AND COALESCE(m2.worker_id, mp.worker_id) = ?
         AND mp.punch_date >= ? AND mp.punch_date <= ?
     )
     ORDER BY punch_timestamp ASC`
  );

  const selfiePunchesStmt = db.prepare(
    `SELECT punch_timestamp, punch_date, punch_time, punch_type as punch_direction
     FROM selfie_punches
     WHERE worker_id = ? AND punch_date >= ? AND punch_date <= ?
     ORDER BY punch_timestamp ASC`
  );

  let calculatedDays = 0;
  let postedAttendance = 0;
  let weeklyOffMarked = 0;
  let skippedApproved = 0;
  const results: Array<{
    worker_id: number;
    worker_name: string;
    attendance_date: string;
    shift_name: string;
    source: string;
    first_in: string;
    last_out: string;
    total_punches: number;
    working_hours: number;
    overtime_hours: number;
    late_minutes: number;
    status: string;
    approval_status: string;
    skipped_approved: boolean;
  }> = [];

  const allDates = listDatesInRange(fromDate, toDate);
  const cooldownMinutes = getPunchCooldownMinutes();

  const runTx = db.transaction(() => {
    for (const w of workers) {
      const rules = resolveEffectiveWorkerRules(w.id);
      if (!rules.auto_attendance_enabled && !workerId) continue;

      const shiftStartMin = parseTimeToMinutes(rules.start_time);
      const shiftEndMin = parseTimeToMinutes(rules.end_time);
      const overnightMorningCutoffMin = Math.min(14 * 60, shiftEndMin + 240);

      const combined: Array<{ ts: string; date: string; time: string; ms: number; src: 'Biometric' | 'Selfie'; ref: string }> = [];

      if (rules.biometric_enabled) {
        const bRows = bioPunchesStmt.all(w.id, fromDate, queryToDate, w.id, fromDate, queryToDate) as Array<{
          punch_timestamp: string;
          punch_date: string;
          punch_time: string;
          device_emp_code: string;
        }>;
        for (const r of bRows) {
          const ms = Date.parse(r.punch_timestamp.replace(' ', 'T') + 'Z');
          if (!Number.isNaN(ms)) {
            combined.push({ ts: r.punch_timestamp, date: r.punch_date, time: r.punch_time, ms, src: 'Biometric', ref: `BIO:${r.device_emp_code}` });
          }
        }
      }

      const sRows = selfiePunchesStmt.all(w.id, fromDate, queryToDate) as Array<{
        punch_timestamp: string;
        punch_date: string;
        punch_time: string;
      }>;
      for (const r of sRows) {
        const ms = Date.parse(r.punch_timestamp.replace(' ', 'T') + 'Z');
        if (!Number.isNaN(ms)) {
          combined.push({ ts: r.punch_timestamp, date: r.punch_date, time: r.punch_time, ms, src: 'Selfie', ref: 'SELFIE' });
        }
      }

      const byShiftDate = new Map<string, typeof combined>();
      for (const p of combined) {
        const tMin = parseTimeToMinutes(p.time);
        let shiftDate = p.date;
        if (rules.is_overnight && tMin < overnightMorningCutoffMin) {
          shiftDate = addDaysIso(p.date, -1);
        }
        if (shiftDate < fromDate || shiftDate > toDate) continue;
        const arr = byShiftDate.get(shiftDate) || [];
        arr.push(p);
        byShiftDate.set(shiftDate, arr);
      }

      for (const [shiftDate, rawShiftPunches] of byShiftDate.entries()) {
        const { accepted: punches, ignored: ignoredCooldown } = filterPunchesByCooldown(rawShiftPunches, cooldownMinutes);
        const totalPunches = punches.length;
        if (totalPunches === 0) continue;
        const first = punches[0];
        const last = punches[totalPunches - 1];
        const firstIn = first.time.slice(0, 5);
        const spanNextDay = last.date > shiftDate;
        const lastOut = totalPunches > 1 ? `${last.time.slice(0, 5)}${spanNextDay ? ' (+1d)' : ''}` : '';

        const shiftStartMs = Date.parse(
          `${shiftDate}T${pad2(Math.floor(shiftStartMin / 60))}:${pad2(shiftStartMin % 60)}:00Z`
        );
        const diffMin = Math.round((first.ms - shiftStartMs) / 60000);
        const lateMinutes = diffMin > rules.grace_minutes ? diffMin : 0;

        const durationHours = totalPunches > 1 ? Math.max(0, (last.ms - first.ms) / 3600000) : 0;
        const missingPunch = totalPunches < 2 || durationHours < 0.05;

        let status: 'Present' | 'Half-Day' | 'Absent' = 'Present';
        let workingHours = Math.round(durationHours * 100) / 100;
        let overtimeHours = 0;
        const notes: string[] = [];

        if (missingPunch) {
          if (rules.missing_punch_rule === 'present_review') {
            status = 'Present';
            workingHours = rules.full_day_hours;
            notes.push('Single punch — Present (Review)');
          } else if (rules.missing_punch_rule === 'absent_review') {
            status = 'Absent';
            workingHours = 0;
            notes.push('Single punch — Absent (Review)');
          } else {
            status = 'Half-Day';
            workingHours = rules.half_day_hours;
            notes.push('Single punch — Half-Day per policy');
          }
        } else {
          if (workingHours >= rules.full_day_hours) {
            status = 'Present';
          } else if (workingHours >= rules.half_day_hours) {
            status = 'Half-Day';
          } else {
            status = 'Absent';
          }
          if (rules.overtime_allowed && workingHours > rules.overtime_after_hours) {
            const extraMin = Math.round((workingHours - rules.overtime_after_hours) * 60);
            if (extraMin >= rules.min_overtime_minutes) {
              overtimeHours = Math.round((workingHours - rules.overtime_after_hours) * 100) / 100;
            }
          }
        }

        if (lateMinutes > 0) notes.push(`Late ${lateMinutes}m`);
        if (rules.is_overnight && spanNextDay) notes.push('Overnight');
        if (ignoredCooldown.length > 0) {
          notes.push(`${ignoredCooldown.length} repeat <=${cooldownMinutes}m not counted`);
        }

        const sources = new Set(punches.map((p) => p.src));
        const sourceLabel = sources.size > 1 ? 'Biometric+Selfie' : punches[0].src === 'Selfie' ? 'Selfie' : 'Biometric';
        const punchRef = punches[0].ref;

        calculatedDays += 1;
        const existing = existingAttStmt.get(w.id, shiftDate) as
          | { id: number; status: string; approval_status: string; is_approved: number }
          | undefined;

        if (existing && (existing.is_approved === 1 || existing.approval_status === 'Approved')) {
          skippedApproved += 1;
          results.push({
            worker_id: w.id,
            worker_name: w.name,
            attendance_date: shiftDate,
            shift_name: rules.shift_name,
            source: sourceLabel,
            first_in: firstIn,
            last_out: lastOut,
            total_punches: totalPunches,
            working_hours: workingHours,
            overtime_hours: overtimeHours,
            late_minutes: lateMinutes,
            status,
            approval_status: 'Approved',
            skipped_approved: true,
          });
          continue;
        }

        const remarks = [
          `Auto (${sourceLabel} · ${rules.shift_name})`,
          firstIn ? `In ${firstIn}` : '',
          lastOut ? `Out ${lastOut}` : '',
          `${totalPunches}p`,
          ...notes,
        ]
          .filter(Boolean)
          .join(' · ');

        const info = upsertAttStmt.run(
          w.id,
          w.location_id,
          w.contract_id ?? null,
          w.work_order_number || '',
          shiftDate,
          status,
          workingHours,
          overtimeHours,
          punchRef,
          firstIn,
          lastOut,
          totalPunches,
          lateMinutes,
          sourceLabel,
          rules.shift_name,
          Number(w.daily_wage || 0),
          actorUserId,
          remarks,
          rules.auto_post_status,
          rules.auto_post_status === 'Submitted' ? actorUserId : null,
          rules.auto_post_status === 'Submitted' ? nowIso : null,
          actorUserId,
          nowIso
        );
        if (info.changes > 0) postedAttendance += 1;

        results.push({
          worker_id: w.id,
          worker_name: w.name,
          attendance_date: shiftDate,
          shift_name: rules.shift_name,
          source: sourceLabel,
          first_in: firstIn,
          last_out: lastOut,
          total_punches: totalPunches,
          working_hours: workingHours,
          overtime_hours: overtimeHours,
          late_minutes: lateMinutes,
          status,
          approval_status: rules.auto_post_status,
          skipped_approved: false,
        });
      }

      // Optional Weekly Off auto-marking for days with zero punches & zero existing attendance rows
      if (includeWeeklyOff && rules.weekly_off_day && rules.weekly_off_day !== 'None') {
        for (const isoDate of allDates) {
          if (byShiftDate.has(isoDate)) continue;
          if (getDayNameOfIso(isoDate) !== rules.weekly_off_day) continue;
          const existing = existingAttStmt.get(w.id, isoDate) as { id: number } | undefined;
          if (existing) continue;
          const info = upsertAttStmt.run(
            w.id,
            w.location_id,
            w.contract_id ?? null,
            w.work_order_number || '',
            isoDate,
            'Weekly Off',
            0,
            0,
            'AUTO:WO',
            '',
            '',
            0,
            0,
            'Auto Policy',
            rules.shift_name,
            Number(w.daily_wage || 0),
            actorUserId,
            `Auto Weekly Off (${rules.weekly_off_day} · ${rules.policy_name})`,
            rules.auto_post_status,
            rules.auto_post_status === 'Submitted' ? actorUserId : null,
            rules.auto_post_status === 'Submitted' ? nowIso : null,
            actorUserId,
            nowIso
          );
          if (info.changes > 0) weeklyOffMarked += 1;
        }
      }
    }
  });

  runTx();

  return {
    processed_workers: workers.length,
    calculated_days: calculatedDays,
    posted_attendance: postedAttendance,
    weekly_off_marked: weeklyOffMarked,
    skipped_approved: skippedApproved,
    results,
  };
}

// ============================================================================
// 1. MASTER -> SHIFT MASTER (Admin-only)
// ============================================================================

attendanceSuiteRouter.get('/attendance-suite/shifts', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  const shifts = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM employee_attendance_configs c WHERE c.shift_id = s.id) as assigned_workers
       FROM attendance_shifts s
       ORDER BY s.is_default DESC, s.is_active DESC, s.shift_code ASC`
    )
    .all();
  res.json({ shifts });
});

attendanceSuiteRouter.post('/attendance-suite/shifts', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const shift_code = String(b.shift_code || '').trim().toUpperCase().slice(0, 24);
  const shift_name = String(b.shift_name || '').trim().slice(0, 100);
  const start_time = String(b.start_time || '09:00').trim();
  const end_time = String(b.end_time || '18:00').trim();
  if (!shift_code || !shift_name) {
    res.status(400).json({ error: 'Shift Code and Shift Name are required.' });
    return;
  }
  if (!isValidHHMM(start_time) || !isValidHHMM(end_time)) {
    res.status(400).json({ error: 'Shift Start and End times must be valid HH:MM format.' });
    return;
  }
  const break_minutes = Math.max(0, Math.min(240, Number(b.break_minutes ?? 30) || 0));
  const is_overnight = b.is_overnight ? 1 : parseTimeToMinutes(end_time) <= parseTimeToMinutes(start_time) ? 1 : 0;
  const grace_minutes = Math.max(0, Math.min(180, Number(b.grace_minutes ?? 15) || 0));
  const early_exit_grace_minutes = Math.max(0, Math.min(180, Number(b.early_exit_grace_minutes ?? 15) || 0));
  const half_day_hours = Math.max(0.5, Math.min(12, Number(b.half_day_hours ?? 4) || 4));
  const full_day_hours = Math.max(half_day_hours, Math.min(20, Number(b.full_day_hours ?? 7.5) || 7.5));
  const overtime_after_hours = Math.max(full_day_hours, Math.min(24, Number(b.overtime_after_hours ?? 8) || 8));
  const is_default = b.is_default ? 1 : 0;

  const shiftCodeMatches = findTableDuplicates({
    table: 'attendance_shifts',
    column: 'shift_code',
    value: shift_code,
    mode: 'code',
    hasIsDeleted: false,
    selectCols: ['shift_name', 'start_time', 'end_time'],
    formatDetails: (r) => `${r.shift_name || ''} (${r.start_time || ''}-${r.end_time || ''})`,
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Shift Master',
      fieldLabel: 'Shift Code',
      attemptedValue: shift_code,
      matches: shiftCodeMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  const shiftNameMatches = findTableDuplicates({
    table: 'attendance_shifts',
    column: 'shift_name',
    value: shift_name,
    hasIsDeleted: false,
    selectCols: ['shift_code', 'start_time', 'end_time'],
    formatDetails: (r) => `${r.shift_code || ''} (${r.start_time || ''}-${r.end_time || ''})`,
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Shift Master',
      fieldLabel: 'Shift Name',
      attemptedValue: shift_name,
      matches: shiftNameMatches,
    })
  ) {
    return;
  }

  try {
    const runTx = db.transaction(() => {
      if (is_default === 1) {
        db.prepare(`UPDATE attendance_shifts SET is_default = 0`).run();
      }
      const info = db
        .prepare(
          `INSERT INTO attendance_shifts (
            shift_code, shift_name, start_time, end_time, break_minutes, is_overnight,
            grace_minutes, early_exit_grace_minutes, half_day_hours, full_day_hours, overtime_after_hours,
            is_default, is_active, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          shift_code,
          shift_name,
          start_time,
          end_time,
          break_minutes,
          is_overnight,
          grace_minutes,
          early_exit_grace_minutes,
          half_day_hours,
          full_day_hours,
          overtime_after_hours,
          is_default,
          req.user!.id,
          req.user!.id
        );
      return Number(info.lastInsertRowid);
    });
    const id = runTx();
    logActivity(req.user, 'CREATE_SHIFT_MASTER', 'attendance_suite', id, JSON.stringify({ shift_code, shift_name, start_time, end_time }));
    res.status(201).json({ ok: true, id });
  } catch (err: unknown) {
    const msg = err instanceof Error && /UNIQUE/i.test(err.message) ? `Shift Code "${shift_code}" already exists.` : 'Failed to create shift.';
    res.status(400).json({ error: msg });
  }
});

attendanceSuiteRouter.put('/attendance-suite/shifts/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM attendance_shifts WHERE id = ?`).get(id) as ShiftRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Shift not found.' });
    return;
  }
  const b = (req.body || {}) as Record<string, unknown>;
  const shift_code = String(b.shift_code ?? existing.shift_code).trim().toUpperCase().slice(0, 24);
  const shift_name = String(b.shift_name ?? existing.shift_name).trim().slice(0, 100);
  const start_time = String(b.start_time ?? existing.start_time).trim();
  const end_time = String(b.end_time ?? existing.end_time).trim();
  if (!isValidHHMM(start_time) || !isValidHHMM(end_time)) {
    res.status(400).json({ error: 'Shift Start and End times must be valid HH:MM format.' });
    return;
  }
  const break_minutes = Math.max(0, Math.min(240, Number(b.break_minutes ?? existing.break_minutes) || 0));
  const is_overnight = b.is_overnight !== undefined ? (b.is_overnight ? 1 : 0) : existing.is_overnight;
  const grace_minutes = Math.max(0, Math.min(180, Number(b.grace_minutes ?? existing.grace_minutes) || 0));
  const early_exit_grace_minutes = Math.max(0, Math.min(180, Number(b.early_exit_grace_minutes ?? existing.early_exit_grace_minutes) || 0));
  const half_day_hours = Math.max(0.5, Math.min(12, Number(b.half_day_hours ?? existing.half_day_hours) || 4));
  const full_day_hours = Math.max(half_day_hours, Math.min(20, Number(b.full_day_hours ?? existing.full_day_hours) || 7.5));
  const overtime_after_hours = Math.max(full_day_hours, Math.min(24, Number(b.overtime_after_hours ?? existing.overtime_after_hours) || 8));
  const is_default = b.is_default !== undefined ? (b.is_default ? 1 : 0) : existing.is_default;
  const is_active = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;

  const editShiftCodeMatches = findTableDuplicates({
    table: 'attendance_shifts',
    column: 'shift_code',
    value: shift_code,
    mode: 'code',
    excludeId: id,
    hasIsDeleted: false,
    selectCols: ['shift_name'],
    formatDetails: (r) => String(r.shift_name || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Shift Master',
      fieldLabel: 'Shift Code',
      attemptedValue: shift_code,
      matches: editShiftCodeMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  const editShiftNameMatches = findTableDuplicates({
    table: 'attendance_shifts',
    column: 'shift_name',
    value: shift_name,
    excludeId: id,
    hasIsDeleted: false,
    selectCols: ['shift_code'],
    formatDetails: (r) => String(r.shift_code || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Shift Master',
      fieldLabel: 'Shift Name',
      attemptedValue: shift_name,
      matches: editShiftNameMatches,
    })
  ) {
    return;
  }

  try {
    db.transaction(() => {
      if (is_default === 1) {
        db.prepare(`UPDATE attendance_shifts SET is_default = 0`).run();
      }
      db.prepare(
        `UPDATE attendance_shifts
         SET shift_code = ?, shift_name = ?, start_time = ?, end_time = ?, break_minutes = ?,
             is_overnight = ?, grace_minutes = ?, early_exit_grace_minutes = ?,
             half_day_hours = ?, full_day_hours = ?, overtime_after_hours = ?,
             is_default = ?, is_active = ?, updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        shift_code,
        shift_name,
        start_time,
        end_time,
        break_minutes,
        is_overnight,
        grace_minutes,
        early_exit_grace_minutes,
        half_day_hours,
        full_day_hours,
        overtime_after_hours,
        is_default,
        is_active,
        req.user!.id,
        id
      );
    })();
    logActivity(req.user, 'UPDATE_SHIFT_MASTER', 'attendance_suite', id, JSON.stringify({ shift_code, shift_name }));
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error && /UNIQUE/i.test(err.message) ? `Shift Code "${shift_code}" already exists.` : 'Failed to update shift.';
    res.status(400).json({ error: msg });
  }
});

attendanceSuiteRouter.delete('/attendance-suite/shifts/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const count = (db.prepare(`SELECT COUNT(*) as c FROM attendance_shifts`).get() as { c: number }).c;
  if (count <= 1) {
    res.status(400).json({ error: 'At least one Shift Master entry must remain active.' });
    return;
  }
  const info = db.prepare(`DELETE FROM attendance_shifts WHERE id = ?`).run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Shift not found.' });
    return;
  }
  logActivity(req.user, 'DELETE_SHIFT_MASTER', 'attendance_suite', id, '');
  res.json({ ok: true });
});

// ============================================================================
// 2. MASTER -> POLICY MASTER (Admin-only)
// ============================================================================

attendanceSuiteRouter.get('/attendance-suite/policies', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  const policies = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM employee_attendance_configs c WHERE c.policy_id = p.id) as assigned_workers
       FROM attendance_policies p
       ORDER BY p.is_default DESC, p.is_active DESC, p.policy_code ASC`
    )
    .all();
  res.json({ policies });
});

attendanceSuiteRouter.post('/attendance-suite/policies', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const policy_code = String(b.policy_code || '').trim().toUpperCase().slice(0, 24);
  const policy_name = String(b.policy_name || '').trim().slice(0, 100);
  if (!policy_code || !policy_name) {
    res.status(400).json({ error: 'Policy Code and Policy Name are required.' });
    return;
  }
  const late_grace_minutes = Math.max(0, Math.min(180, Number(b.late_grace_minutes ?? 15) || 0));
  const early_out_grace_minutes = Math.max(0, Math.min(180, Number(b.early_out_grace_minutes ?? 15) || 0));
  const max_lates_for_half_day = Math.max(0, Math.min(31, Number(b.max_lates_for_half_day ?? 3) || 0));
  const missingRaw = String(b.missing_punch_rule || 'half_day');
  const missing_punch_rule = missingRaw === 'present_review' || missingRaw === 'absent_review' ? missingRaw : 'half_day';
  const weeklyOffRaw = String(b.weekly_off_day || 'Sunday');
  const weekly_off_day = VALID_DAYS.has(weeklyOffRaw) ? weeklyOffRaw : 'Sunday';
  const overtime_enabled = b.overtime_enabled !== false ? 1 : 0;
  const min_overtime_minutes = Math.max(0, Math.min(480, Number(b.min_overtime_minutes ?? 30) || 0));
  const auto_post_status = b.auto_post_status === 'Submitted' ? 'Submitted' : 'Draft';
  const require_selfie_gps = b.require_selfie_gps ? 1 : 0;
  const is_default = b.is_default ? 1 : 0;

  const policyCodeMatches = findTableDuplicates({
    table: 'attendance_policies',
    column: 'policy_code',
    value: policy_code,
    mode: 'code',
    hasIsDeleted: false,
    selectCols: ['policy_name'],
    formatDetails: (r) => String(r.policy_name || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Attendance Policy',
      fieldLabel: 'Policy Code',
      attemptedValue: policy_code,
      matches: policyCodeMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  const policyNameMatches = findTableDuplicates({
    table: 'attendance_policies',
    column: 'policy_name',
    value: policy_name,
    hasIsDeleted: false,
    selectCols: ['policy_code'],
    formatDetails: (r) => String(r.policy_code || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Attendance Policy',
      fieldLabel: 'Policy Name',
      attemptedValue: policy_name,
      matches: policyNameMatches,
    })
  ) {
    return;
  }

  try {
    const id = db.transaction(() => {
      if (is_default === 1) {
        db.prepare(`UPDATE attendance_policies SET is_default = 0`).run();
      }
      const info = db
        .prepare(
          `INSERT INTO attendance_policies (
            policy_code, policy_name, late_grace_minutes, early_out_grace_minutes, max_lates_for_half_day,
            missing_punch_rule, weekly_off_day, overtime_enabled, min_overtime_minutes, auto_post_status,
            require_selfie_gps, is_default, is_active, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          policy_code,
          policy_name,
          late_grace_minutes,
          early_out_grace_minutes,
          max_lates_for_half_day,
          missing_punch_rule,
          weekly_off_day,
          overtime_enabled,
          min_overtime_minutes,
          auto_post_status,
          require_selfie_gps,
          is_default,
          req.user!.id,
          req.user!.id
        );
      return Number(info.lastInsertRowid);
    })();
    logActivity(req.user, 'CREATE_POLICY_MASTER', 'attendance_suite', id, JSON.stringify({ policy_code, policy_name }));
    res.status(201).json({ ok: true, id });
  } catch (err: unknown) {
    const msg = err instanceof Error && /UNIQUE/i.test(err.message) ? `Policy Code "${policy_code}" already exists.` : 'Failed to create policy.';
    res.status(400).json({ error: msg });
  }
});

attendanceSuiteRouter.put('/attendance-suite/policies/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM attendance_policies WHERE id = ?`).get(id) as PolicyRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Policy not found.' });
    return;
  }
  const b = (req.body || {}) as Record<string, unknown>;
  const policy_code = String(b.policy_code ?? existing.policy_code).trim().toUpperCase().slice(0, 24);
  const policy_name = String(b.policy_name ?? existing.policy_name).trim().slice(0, 100);
  const late_grace_minutes = Math.max(0, Math.min(180, Number(b.late_grace_minutes ?? existing.late_grace_minutes) || 0));
  const early_out_grace_minutes = Math.max(0, Math.min(180, Number(b.early_out_grace_minutes ?? existing.early_out_grace_minutes) || 0));
  const max_lates_for_half_day = Math.max(0, Math.min(31, Number(b.max_lates_for_half_day ?? existing.max_lates_for_half_day) || 0));
  const missingRaw = String(b.missing_punch_rule ?? existing.missing_punch_rule);
  const missing_punch_rule = missingRaw === 'present_review' || missingRaw === 'absent_review' ? missingRaw : 'half_day';
  const weeklyOffRaw = String(b.weekly_off_day ?? existing.weekly_off_day);
  const weekly_off_day = VALID_DAYS.has(weeklyOffRaw) ? weeklyOffRaw : existing.weekly_off_day;
  const overtime_enabled = b.overtime_enabled !== undefined ? (b.overtime_enabled ? 1 : 0) : existing.overtime_enabled;
  const min_overtime_minutes = Math.max(0, Math.min(480, Number(b.min_overtime_minutes ?? existing.min_overtime_minutes) || 0));
  const auto_post_status =
    b.auto_post_status !== undefined ? (b.auto_post_status === 'Submitted' ? 'Submitted' : 'Draft') : existing.auto_post_status;
  const require_selfie_gps = b.require_selfie_gps !== undefined ? (b.require_selfie_gps ? 1 : 0) : existing.require_selfie_gps;
  const is_default = b.is_default !== undefined ? (b.is_default ? 1 : 0) : existing.is_default;
  const is_active = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;

  const editPolicyCodeMatches = findTableDuplicates({
    table: 'attendance_policies',
    column: 'policy_code',
    value: policy_code,
    mode: 'code',
    excludeId: id,
    hasIsDeleted: false,
    selectCols: ['policy_name'],
    formatDetails: (r) => String(r.policy_name || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Attendance Policy',
      fieldLabel: 'Policy Code',
      attemptedValue: policy_code,
      matches: editPolicyCodeMatches,
      canAdminOverride: false,
    })
  ) {
    return;
  }

  const editPolicyNameMatches = findTableDuplicates({
    table: 'attendance_policies',
    column: 'policy_name',
    value: policy_name,
    excludeId: id,
    hasIsDeleted: false,
    selectCols: ['policy_code'],
    formatDetails: (r) => String(r.policy_code || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Attendance Master',
      entityLabel: 'Attendance Policy',
      fieldLabel: 'Policy Name',
      attemptedValue: policy_name,
      matches: editPolicyNameMatches,
    })
  ) {
    return;
  }

  try {
    db.transaction(() => {
      if (is_default === 1) {
        db.prepare(`UPDATE attendance_policies SET is_default = 0`).run();
      }
      db.prepare(
        `UPDATE attendance_policies
         SET policy_code = ?, policy_name = ?, late_grace_minutes = ?, early_out_grace_minutes = ?,
             max_lates_for_half_day = ?, missing_punch_rule = ?, weekly_off_day = ?,
             overtime_enabled = ?, min_overtime_minutes = ?, auto_post_status = ?,
             require_selfie_gps = ?, is_default = ?, is_active = ?, updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        policy_code,
        policy_name,
        late_grace_minutes,
        early_out_grace_minutes,
        max_lates_for_half_day,
        missing_punch_rule,
        weekly_off_day,
        overtime_enabled,
        min_overtime_minutes,
        auto_post_status,
        require_selfie_gps,
        is_default,
        is_active,
        req.user!.id,
        id
      );
    })();
    logActivity(req.user, 'UPDATE_POLICY_MASTER', 'attendance_suite', id, JSON.stringify({ policy_code, policy_name }));
    res.json({ ok: true });
  } catch (err: unknown) {
    const msg = err instanceof Error && /UNIQUE/i.test(err.message) ? `Policy Code "${policy_code}" already exists.` : 'Failed to update policy.';
    res.status(400).json({ error: msg });
  }
});

attendanceSuiteRouter.delete('/attendance-suite/policies/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const count = (db.prepare(`SELECT COUNT(*) as c FROM attendance_policies`).get() as { c: number }).c;
  if (count <= 1) {
    res.status(400).json({ error: 'At least one Policy Master entry must remain active.' });
    return;
  }
  const info = db.prepare(`DELETE FROM attendance_policies WHERE id = ?`).run(id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Policy not found.' });
    return;
  }
  logActivity(req.user, 'DELETE_POLICY_MASTER', 'attendance_suite', id, '');
  res.json({ ok: true });
});

// ============================================================================
// 3. MASTER -> EMPLOYEE MASTER & EMPLOYEE CONFIGURATION (Admin-only)
// ============================================================================

attendanceSuiteRouter.get('/attendance-suite/employee-configs', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const defaultShift = getDefaultShift();
  const defaultPolicy = getDefaultPolicy();
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const extraParams: unknown[] = [];
  let extraWhere = '';
  if (contractId && Number.isInteger(contractId) && contractId > 0) {
    extraWhere += ' AND w.contract_id = ?';
    extraParams.push(contractId);
  }

  const employees = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, w.mobile, w.designation, w.work_type,
              w.daily_wage, w.joining_date, w.is_active, w.location_id, w.contract_id,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              m.device_emp_code,
              COALESCE(
                (SELECT rp.device_emp_name FROM biometric_raw_punches rp
                 WHERE m.device_emp_code IS NOT NULL
                   AND LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))
                   AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
                 ORDER BY rp.id DESC LIMIT 1),
                m.device_emp_name,
                ''
              ) as original_machine_name,
              ec.shift_id, ec.policy_id, ec.weekly_off_day,
              COALESCE(ec.selfie_punch_enabled, 1) as selfie_punch_enabled,
              COALESCE(ec.biometric_enabled, 1) as biometric_enabled,
              COALESCE(ec.overtime_allowed, 1) as overtime_allowed,
              COALESCE(ec.auto_attendance_enabled, 1) as auto_attendance_enabled,
              COALESCE(ec.geofence_note, '') as geofence_note,
              COALESCE(s.shift_name, ?) as effective_shift_name,
              COALESCE(p.policy_name, ?) as effective_policy_name
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN biometric_employee_mappings m ON m.worker_id = w.id AND m.is_active = 1
       LEFT JOIN employee_attendance_configs ec ON ec.worker_id = w.id
       LEFT JOIN attendance_shifts s ON s.id = ec.shift_id
       LEFT JOIN attendance_policies p ON p.id = ec.policy_id
       WHERE w.is_deleted = 0${extraWhere}
       ORDER BY w.is_active DESC, w.name ASC`
    )
    .all(defaultShift?.shift_name || 'General Shift', defaultPolicy?.policy_name || 'Standard Site Policy', ...extraParams);

  const shifts = db.prepare(`SELECT * FROM attendance_shifts WHERE is_active = 1 ORDER BY is_default DESC, shift_code ASC`).all();
  const policies = db.prepare(`SELECT * FROM attendance_policies WHERE is_active = 1 ORDER BY is_default DESC, policy_code ASC`).all();

  res.json({ employees, shifts, policies, default_shift_id: defaultShift?.id ?? null, default_policy_id: defaultPolicy?.id ?? null });
});

attendanceSuiteRouter.put('/attendance-suite/employee-configs/:workerId', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const workerId = Number(req.params.workerId);
  const worker = db.prepare(`SELECT id, name FROM workers WHERE id = ?`).get(workerId) as { id: number; name: string } | undefined;
  if (!worker) {
    res.status(404).json({ error: 'Worker not found.' });
    return;
  }

  const b = (req.body || {}) as Record<string, unknown>;
  const shift_id = b.shift_id ? Number(b.shift_id) : null;
  const policy_id = b.policy_id ? Number(b.policy_id) : null;
  const weeklyOffRaw = String(b.weekly_off_day || '').trim();
  const weekly_off_day = weeklyOffRaw === '' || VALID_DAYS.has(weeklyOffRaw) ? weeklyOffRaw : '';
  const selfie_punch_enabled = b.selfie_punch_enabled !== false ? 1 : 0;
  const biometric_enabled = b.biometric_enabled !== false ? 1 : 0;
  const overtime_allowed = b.overtime_allowed !== false ? 1 : 0;
  const auto_attendance_enabled = b.auto_attendance_enabled !== false ? 1 : 0;
  const geofence_note = String(b.geofence_note || '').trim().slice(0, 180);
  const device_emp_code = typeof b.device_emp_code === 'string' ? b.device_emp_code.trim().slice(0, 64) : undefined;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO employee_attendance_configs (
        worker_id, shift_id, policy_id, weekly_off_day,
        selfie_punch_enabled, biometric_enabled, overtime_allowed, auto_attendance_enabled,
        geofence_note, updated_by, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(worker_id) DO UPDATE SET
        shift_id = excluded.shift_id,
        policy_id = excluded.policy_id,
        weekly_off_day = excluded.weekly_off_day,
        selfie_punch_enabled = excluded.selfie_punch_enabled,
        biometric_enabled = excluded.biometric_enabled,
        overtime_allowed = excluded.overtime_allowed,
        auto_attendance_enabled = excluded.auto_attendance_enabled,
        geofence_note = excluded.geofence_note,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')`
    ).run(
      workerId,
      shift_id,
      policy_id,
      weekly_off_day,
      selfie_punch_enabled,
      biometric_enabled,
      overtime_allowed,
      auto_attendance_enabled,
      geofence_note,
      req.user!.id
    );

    if (device_emp_code !== undefined && device_emp_code !== '') {
      db.prepare(
        `INSERT INTO biometric_employee_mappings (device_emp_code, device_emp_name, worker_id, is_active, created_by, updated_by)
         VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(device_emp_code) DO UPDATE SET
           worker_id = excluded.worker_id,
           is_active = 1,
           updated_by = excluded.updated_by,
           updated_at = datetime('now')`
      ).run(device_emp_code, worker.name, workerId, req.user!.id, req.user!.id);
      db.prepare(`UPDATE biometric_raw_punches SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`).run(
        workerId,
        device_emp_code
      );
    }
  })();

  logActivity(
    req.user,
    'UPDATE_EMPLOYEE_ATTENDANCE_CONFIG',
    'attendance_suite',
    workerId,
    JSON.stringify({ shift_id, policy_id, selfie_punch_enabled, overtime_allowed, device_emp_code })
  );

  res.json({ ok: true });
});

attendanceSuiteRouter.post('/attendance-suite/employee-configs/bulk', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const workerIds = Array.isArray(b.worker_ids)
    ? b.worker_ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (workerIds.length === 0) {
    res.status(400).json({ error: 'Select at least one employee to configure.' });
    return;
  }

  const shift_id = b.shift_id !== undefined && b.shift_id !== '' ? Number(b.shift_id) : undefined;
  const policy_id = b.policy_id !== undefined && b.policy_id !== '' ? Number(b.policy_id) : undefined;
  const weekly_off_day =
    typeof b.weekly_off_day === 'string' && (b.weekly_off_day === '' || VALID_DAYS.has(b.weekly_off_day))
      ? b.weekly_off_day
      : undefined;
  const selfie_punch_enabled = b.selfie_punch_enabled !== undefined ? (b.selfie_punch_enabled ? 1 : 0) : undefined;
  const overtime_allowed = b.overtime_allowed !== undefined ? (b.overtime_allowed ? 1 : 0) : undefined;
  const auto_attendance_enabled = b.auto_attendance_enabled !== undefined ? (b.auto_attendance_enabled ? 1 : 0) : undefined;

  let updated = 0;
  db.transaction(() => {
    for (const wid of workerIds) {
      const cur = db.prepare(`SELECT * FROM employee_attendance_configs WHERE worker_id = ?`).get(wid) as
        | {
            shift_id: number | null;
            policy_id: number | null;
            weekly_off_day: string;
            selfie_punch_enabled: number;
            biometric_enabled: number;
            overtime_allowed: number;
            auto_attendance_enabled: number;
            geofence_note: string;
          }
        | undefined;
      db.prepare(
        `INSERT INTO employee_attendance_configs (
          worker_id, shift_id, policy_id, weekly_off_day,
          selfie_punch_enabled, biometric_enabled, overtime_allowed, auto_attendance_enabled,
          geofence_note, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(worker_id) DO UPDATE SET
          shift_id = excluded.shift_id,
          policy_id = excluded.policy_id,
          weekly_off_day = excluded.weekly_off_day,
          selfie_punch_enabled = excluded.selfie_punch_enabled,
          overtime_allowed = excluded.overtime_allowed,
          auto_attendance_enabled = excluded.auto_attendance_enabled,
          updated_by = excluded.updated_by,
          updated_at = datetime('now')`
      ).run(
        wid,
        shift_id !== undefined ? shift_id : cur?.shift_id ?? null,
        policy_id !== undefined ? policy_id : cur?.policy_id ?? null,
        weekly_off_day !== undefined ? weekly_off_day : cur?.weekly_off_day ?? '',
        selfie_punch_enabled !== undefined ? selfie_punch_enabled : cur?.selfie_punch_enabled ?? 1,
        cur?.biometric_enabled ?? 1,
        overtime_allowed !== undefined ? overtime_allowed : cur?.overtime_allowed ?? 1,
        auto_attendance_enabled !== undefined ? auto_attendance_enabled : cur?.auto_attendance_enabled ?? 1,
        cur?.geofence_note ?? '',
        req.user!.id
      );
      updated += 1;
    }
  })();

  logActivity(req.user, 'BULK_UPDATE_EMPLOYEE_CONFIG', 'attendance_suite', updated, JSON.stringify({ count: updated, shift_id, policy_id }));
  res.json({ ok: true, updated_count: updated });
});

// ============================================================================
// 4. DATA -> SELFIE PUNCH (Admin, Work-Order Manager, and Staff for self!)
// ============================================================================

attendanceSuiteRouter.get('/attendance-suite/selfie-punches', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const date = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date : '';
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : '';
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : '';
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;

  const params: unknown[] = [];
  let where = '1=1';

  if (user.role === 'staff') {
    if (!user.worker_id) {
      res.json({ punches: [], eligible_workers: [] });
      return;
    }
    where += ' AND sp.worker_id = ?';
    params.push(user.worker_id);
  } else if (user.role === 'manager') {
    where += ' AND ' + buildWorkOrderScopeSql(user, 'w.contract_id', params);
  }

  if (contractId && Number.isInteger(contractId) && contractId > 0 && user.role !== 'staff') {
    where += ' AND w.contract_id = ?';
    params.push(contractId);
  }

  if (date) {
    where += ' AND sp.punch_date = ?';
    params.push(date);
  } else {
    if (fromDate) {
      where += ' AND sp.punch_date >= ?';
      params.push(fromDate);
    }
    if (toDate) {
      where += ' AND sp.punch_date <= ?';
      params.push(toDate);
    }
  }

  const punches = db
    .prepare(
      `SELECT sp.*, w.name as worker_name, w.staff_code, l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number,
              u.full_name as punched_by_name
       FROM selfie_punches sp
       JOIN workers w ON w.id = sp.worker_id
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN users u ON u.id = sp.user_id
       WHERE ${where}
       ORDER BY sp.punch_timestamp DESC
       LIMIT 300`
    )
    .all(...params);

  // Eligible workers the current user is permitted to submit a selfie punch for
  const wParams: unknown[] = [];
  let wWhere = 'w.is_active = 1 AND COALESCE(ec.selfie_punch_enabled, 1) = 1';
  if (user.role === 'staff') {
    wWhere += ' AND w.id = ?';
    wParams.push(user.worker_id || -1);
  } else if (user.role === 'manager') {
    wWhere += ' AND ' + buildWorkOrderScopeSql(user, 'w.contract_id', wParams);
  }
  if (contractId && Number.isInteger(contractId) && contractId > 0 && user.role !== 'staff') {
    wWhere += ' AND w.contract_id = ?';
    wParams.push(contractId);
  }

  const eligibleWorkers = db
    .prepare(
      `SELECT w.id, w.name, w.staff_code, l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number,
              COALESCE(s.shift_name, 'General Shift (09:00 - 18:00)') as shift_name
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN employee_attendance_configs ec ON ec.worker_id = w.id
       LEFT JOIN attendance_shifts s ON s.id = ec.shift_id
       WHERE ${wWhere}
       ORDER BY w.name ASC`
    )
    .all(...wParams);

  res.json({ punches, eligible_workers: eligibleWorkers });
});

attendanceSuiteRouter.post(
  '/attendance-suite/selfie-punches',
  requireAuth,
  (req, res, next) => {
    uploadSelfie.single('photo')(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Selfie photo upload failed' });
        return;
      }
      next();
    });
  },
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const body = (req.body || {}) as Record<string, unknown>;
    const requestedWorkerId = user.role === 'staff' ? Number(user.worker_id) : Number(body.worker_id);

    if (!Number.isInteger(requestedWorkerId) || requestedWorkerId <= 0) {
      res.status(400).json({ error: 'Valid worker selection is required for Selfie Punch.' });
      return;
    }

    if (user.role === 'staff' && requestedWorkerId !== user.worker_id) {
      res.status(403).json({ error: 'Staff users can only record Selfie Punches for their own account.' });
      return;
    }
    if (user.role === 'manager' && !canAccessWorker(user, requestedWorkerId)) {
      res.status(403).json({ error: 'Access denied: worker is outside your assigned work orders.' });
      return;
    }

    const worker = db
      .prepare(
        `SELECT w.id, w.name, w.location_id, w.contract_id, l.name as location_name,
                COALESCE(c.work_order_number, '') as work_order_number
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.id = ?`
      )
      .get(requestedWorkerId) as
      | {
          id: number;
          name: string;
          location_id: number | null;
          contract_id: number | null;
          location_name: string | null;
          work_order_number: string;
        }
      | undefined;

    if (!worker) {
      res.status(404).json({ error: 'Worker record not found.' });
      return;
    }

    const rules = resolveEffectiveWorkerRules(worker.id);
    if (!rules.selfie_punch_enabled) {
      res.status(403).json({ error: 'Selfie Punch is disabled for this employee in Employee Configuration.' });
      return;
    }

    const latitude = body.latitude !== undefined && body.latitude !== '' ? Number(body.latitude) : null;
    const longitude = body.longitude !== undefined && body.longitude !== '' ? Number(body.longitude) : null;
    const accuracy = body.accuracy_meters !== undefined && body.accuracy_meters !== '' ? Number(body.accuracy_meters) : null;

    if (rules.require_selfie_gps && (latitude === null || longitude === null || Number.isNaN(latitude) || Number.isNaN(longitude))) {
      res.status(400).json({ error: 'GPS location is required by this employee’s Attendance Policy. Enable location access and retry.' });
      return;
    }

    const punchType = String(body.punch_type || 'IN').toUpperCase() === 'OUT' ? 'OUT' : 'IN';
    const locationAddress = String(body.location_address || '').trim().slice(0, 240);
    const remarks = String(body.remarks || '').trim().slice(0, 240);
    const deviceInfo = String(body.device_info || req.headers['user-agent'] || '').trim().slice(0, 180);

    // Optional IST / client-local timestamp override only within +-15 minutes, else server IST time (UTC+5:30)
    const nowUtcMs = Date.now();
    const istDate = new Date(nowUtcMs + 330 * 60 * 1000);
    const punchDate = istDate.toISOString().slice(0, 10);
    const punchTime = istDate.toISOString().slice(11, 19);
    const punchTimestamp = `${punchDate} ${punchTime}`;

    const cooldownCheck = checkPunchCooldownStatus({
      workerId: worker.id,
      candidateTimestamp: punchTimestamp,
    });
    if (cooldownCheck.withinCooldown) {
      res.status(409).json({
        error: `Same-time / repeat punch not counted: ${worker.name} already punched at ${
          cooldownCheck.anchorTime || cooldownCheck.anchorTimestamp
        }. Next punch will be counted after ${cooldownCheck.cooldownMinutes} minutes (wait ${cooldownCheck.remainingMinutes} min).`,
        cooldown_blocked: true,
        cooldown_minutes: cooldownCheck.cooldownMinutes,
        anchor_time: cooldownCheck.anchorTime,
        remaining_minutes: cooldownCheck.remainingMinutes,
      });
      return;
    }

    let selfieFileId: string | null = null;
    if (req.file && req.file.buffer && req.file.buffer.length > 0) {
      try {
        const saved = savePrivateFile({
          file: req.file,
          module: 'selfie_punch',
          uploadedBy: user.id,
          locationId: worker.location_id,
          contractId: worker.contract_id,
          locationLabel: worker.location_name || '',
          workOrderNumber: worker.work_order_number || '',
          workerId: worker.id,
        });
        selfieFileId = saved.id;
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store selfie photo.' });
        return;
      }
    }

    const info = db
      .prepare(
        `INSERT INTO selfie_punches (
          worker_id, user_id, punch_type, punch_timestamp, punch_date, punch_time,
          selfie_file_id, latitude, longitude, accuracy_meters, location_address, remarks, device_info
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        worker.id,
        user.id,
        punchType,
        punchTimestamp,
        punchDate,
        punchTime,
        selfieFileId,
        Number.isFinite(latitude) ? latitude : null,
        Number.isFinite(longitude) ? longitude : null,
        Number.isFinite(accuracy) ? accuracy : null,
        locationAddress,
        remarks,
        deviceInfo
      );

    const punchId = Number(info.lastInsertRowid);

    // Immediately auto-calculate & update attendance for this worker using their assigned Shift + Policy!
    const fromDate = rules.is_overnight ? addDaysIso(punchDate, -1) : punchDate;
    const autoCalc = runAutoAttendanceForDateRange({
      fromDate,
      toDate: punchDate,
      workerId: worker.id,
      includeWeeklyOff: false,
      actorUserId: user.id,
    });

    logActivity(
      user,
      'SELFIE_PUNCH',
      'attendance_suite',
      punchId,
      JSON.stringify({ worker_id: worker.id, punch_type: punchType, punch_timestamp: punchTimestamp, selfie_file_id: selfieFileId })
    );

    broadcastPunchingUpdate({
      reason: 'selfie_punch',
      punch_date: punchDate,
      inserted_count: 1,
      latest_punch: {
        person_name: worker.name,
        person_code: `WRK-${worker.id}`,
        punch_time: punchTime,
        direction: punchType,
        source: 'Mobile Selfie Punch',
      },
    });

    res.status(201).json({
      ok: true,
      punch_id: punchId,
      worker_id: worker.id,
      worker_name: worker.name,
      punch_type: punchType,
      punch_timestamp: punchTimestamp,
      selfie_file_id: selfieFileId,
      auto_attendance: autoCalc.results[autoCalc.results.length - 1] || null,
    });
  }
);

// ============================================================================
// 5. AUTO-ATTENDANCE ENGINE TRIGGER (Admin-only)
// ============================================================================

attendanceSuiteRouter.post('/attendance-suite/auto-calculate', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const b = (req.body || {}) as Record<string, unknown>;
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = typeof b.from_date === 'string' && isValidIsoDate(b.from_date) ? b.from_date : today;
  const toDate = typeof b.to_date === 'string' && isValidIsoDate(b.to_date) ? b.to_date : fromDate;
  if (fromDate > toDate) {
    res.status(400).json({ error: 'From Date cannot be after To Date.' });
    return;
  }
  const includeWeeklyOff = b.include_weekly_off === true;
  const workerId = b.worker_id ? Number(b.worker_id) : null;

  const summary = runAutoAttendanceForDateRange({
    fromDate,
    toDate,
    workerId,
    includeWeeklyOff,
    actorUserId: req.user!.id,
  });

  logActivity(
    req.user,
    'AUTO_CALCULATE_ATTENDANCE',
    'attendance_suite',
    summary.posted_attendance,
    JSON.stringify({
      from_date: fromDate,
      to_date: toDate,
      posted: summary.posted_attendance,
      weekly_off: summary.weekly_off_marked,
      skipped_approved: summary.skipped_approved,
    })
  );

  res.json({ ok: true, from_date: fromDate, to_date: toDate, ...summary });
});

// ============================================================================
// 6. REPORT -> ALL 7 eTimeOffice REPORTS (Admin-only)
//    Daily, Monthly, Periodic, Location, Leave, Salary, Yearly
// ============================================================================

// 6.1 Combined Daily Report (Team Office Machine Data + Current App Data + Combined View)
function parseHhmmToMinutes(val: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(val || '').trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function roundHours2(v: number): number {
  return Math.round(v * 100) / 100;
}

interface DailyReportRow {
  row_key: string;
  date: string;
  record_origin: 'machine' | 'app';
  source_code: 'machine' | 'app_manual' | 'app_selfie' | 'app_biometric' | 'not_marked';
  source_label: string;
  worker_id: number | null;
  staff_code: string;
  device_emp_code: string;
  worker_name: string;
  original_machine_name: string;
  work_type: string;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  assignment_status: 'Assigned' | 'Unassigned' | 'Worker Default';
  shift_name: string;
  status: string;
  approval_status: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  late_minutes: number;
  working_hours: number | null;
  overtime_hours: number;
  attendance_source: string;
  remarks: string;
  is_missing_punch: boolean;
  is_unmatched_worker: boolean;
  is_conflicting_attendance: boolean;
  is_duplicate_record: boolean;
  discrepancy_reasons: string[];
  has_synced_app_record: boolean;
  has_admin_manual_punch?: boolean;
  admin_manual_punches?: Array<{
    id: number;
    punch_time: string;
    punch_direction: string;
    reason: string;
    created_by_name: string;
  }>;
}

attendanceSuiteRouter.get('/attendance-suite/reports/daily', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const date =
    typeof req.query.date === 'string' && isValidIsoDate(req.query.date)
      ? req.query.date
      : new Date().toISOString().slice(0, 10);
  const viewRaw = String(req.query.view || 'combined').trim().toLowerCase();
  const view: 'combined' | 'machine' | 'app' =
    viewRaw === 'machine' || viewRaw === 'app' ? viewRaw : 'combined';
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const workerSearch = String(req.query.worker || '').trim().toLowerCase();
  const sourceFilter = String(req.query.source || 'all').trim().toLowerCase();
  const statusFilter = String(req.query.status || 'all').trim();
  const issueFilter = String(req.query.issue || 'all').trim().toLowerCase();

  const defaultShift = getDefaultShift();
  const deviceCfg = db
    .prepare(
      `SELECT api_base_url, corporate_id, shift_start, grace_minutes, half_day_hours, full_day_hours,
              missing_punch_rule, last_sync_at, connection_status, last_error
       FROM biometric_device_configs WHERE id = 1`
    )
    .get() as
    | {
        api_base_url: string;
        corporate_id: string;
        shift_start: string;
        grace_minutes: number;
        half_day_hours: number;
        full_day_hours: number;
        missing_punch_rule: string;
        last_sync_at: string;
        connection_status: string;
        last_error: string;
      }
    | undefined;

  const shiftStartMin = parseHhmmToMinutes(deviceCfg?.shift_start || defaultShift?.start_time || '09:00') ?? 540;
  const graceMinutes = Number(deviceCfg?.grace_minutes ?? defaultShift?.grace_minutes ?? 15);
  const halfDayHours = Number(deviceCfg?.half_day_hours ?? defaultShift?.half_day_hours ?? 4);
  const fullDayHours = Number(deviceCfg?.full_day_hours ?? defaultShift?.full_day_hours ?? 8);
  const missingPunchRule = String(deviceCfg?.missing_punch_rule || 'half_day');

  // 1. Load active workers & their attendance row for the date (Current App Data)
  const appDbRows = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, w.work_type,
              w.location_id as worker_location_id, w.contract_id as worker_contract_id,
              l.name as worker_location_name, COALESCE(c.work_order_number, '') as worker_work_order_number,
              a.id as attendance_id,
              a.location_id as att_location_id,
              al.name as att_location_name,
              a.contract_id as att_contract_id,
              COALESCE(ac.work_order_number, a.work_order_number, '') as att_work_order_number,
              COALESCE(a.shift_name, s.shift_name, ?) as shift_name,
              COALESCE(a.status, 'Not Marked') as status,
              COALESCE(a.approval_status, '—') as approval_status,
              COALESCE(a.first_in, '') as first_in,
              COALESCE(a.last_out, '') as last_out,
              COALESCE(a.total_punches, 0) as total_punches,
              COALESCE(a.late_minutes, 0) as late_minutes,
              a.working_hours as raw_working_hours,
              COALESCE(a.overtime_hours, 0) as overtime_hours,
              COALESCE(a.attendance_source, CASE WHEN a.id IS NULL THEN 'Not Marked' ELSE 'Manual' END) as attendance_source,
              COALESCE(a.remarks, '') as remarks,
              COALESCE(m.device_emp_code, '') as device_emp_code,
              COALESCE(
                (SELECT rp.device_emp_name FROM biometric_raw_punches rp
                 WHERE m.device_emp_code IS NOT NULL
                   AND LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))
                   AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
                 ORDER BY rp.id DESC LIMIT 1),
                m.device_emp_name,
                ''
              ) as original_machine_name
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN attendance a ON a.worker_id = w.id AND a.attendance_date = ?
       LEFT JOIN locations al ON al.id = a.location_id
       LEFT JOIN contracts ac ON ac.id = a.contract_id
       LEFT JOIN employee_attendance_configs ec ON ec.worker_id = w.id
       LEFT JOIN attendance_shifts s ON s.id = ec.shift_id
       LEFT JOIN biometric_employee_mappings m ON m.worker_id = w.id AND m.is_active = 1
       WHERE w.is_active = 1 AND w.is_deleted = 0
       ORDER BY l.name ASC, w.name ASC`
    )
    .all(defaultShift?.shift_name || 'General Shift', date) as Array<Record<string, unknown>>;

  // 2. Load ALL Team Office machine raw punches + Admin manual punches for this date
  const rawPunches = db
    .prepare(
      `SELECT * FROM (
         SELECT id, device_emp_code, device_emp_name, worker_id, punch_date, punch_time, punch_timestamp,
                punch_direction, device_serial, source_type,
                0 as is_manual_punch, NULL as manual_punch_id, '' as manual_reason, '' as manual_created_by_name
         FROM biometric_raw_punches
         WHERE punch_date = ?
         UNION ALL
         SELECT (100000000 + mp.id) as id,
                COALESCE(
                  NULLIF(TRIM(mp.device_emp_code), ''),
                  (SELECT m2.device_emp_code FROM biometric_employee_mappings m2 WHERE m2.worker_id = mp.worker_id AND m2.is_active = 1 ORDER BY m2.id DESC LIMIT 1),
                  CASE WHEN mp.worker_id IS NOT NULL THEN 'W-' || mp.worker_id ELSE '' END
                ) as device_emp_code,
                COALESCE(NULLIF(TRIM(mp.worker_name), ''), '') as device_emp_name,
                mp.worker_id, mp.punch_date, mp.punch_time, mp.punch_timestamp,
                mp.punch_direction, 'ADMIN-MANUAL' as device_serial, 'admin_manual_punch' as source_type,
                1 as is_manual_punch, mp.id as manual_punch_id, mp.reason as manual_reason, mp.created_by_name as manual_created_by_name
         FROM biometric_manual_punches mp
         WHERE mp.is_active = 1 AND mp.punch_date = ?
       ) AS combined_punches
       ORDER BY device_emp_code COLLATE NOCASE ASC, punch_timestamp ASC, id ASC`
    )
    .all(date, date) as Array<{
    id: number;
    device_emp_code: string;
    device_emp_name: string;
    worker_id: number | null;
    punch_date: string;
    punch_time: string;
    punch_timestamp: string;
    punch_direction: string;
    device_serial: string;
    source_type: string;
    is_manual_punch: number;
    manual_punch_id: number | null;
    manual_reason: string;
    manual_created_by_name: string;
  }>;

  // Load active mappings + date-wise assignments for fast lookup
  const mappingRows = db
    .prepare(
      `SELECT m.device_emp_code, m.device_emp_name, m.worker_id,
              w.name as worker_name, w.staff_code, w.work_type,
              w.location_id as worker_location_id, w.contract_id as worker_contract_id,
              COALESCE(l.name, '') as worker_location_name,
              COALESCE(c.work_order_number, '') as worker_work_order_number,
              COALESCE(s.shift_name, ?) as shift_name
       FROM biometric_employee_mappings m
       JOIN workers w ON w.id = m.worker_id AND w.is_deleted = 0
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN employee_attendance_configs ec ON ec.worker_id = w.id
       LEFT JOIN attendance_shifts s ON s.id = ec.shift_id
       WHERE m.is_active = 1`
    )
    .all(defaultShift?.shift_name || 'General Shift') as Array<{
    device_emp_code: string;
    device_emp_name: string;
    worker_id: number;
    worker_name: string;
    staff_code: string;
    work_type: string;
    worker_location_id: number | null;
    worker_contract_id: number | null;
    worker_location_name: string;
    worker_work_order_number: string;
    shift_name: string;
  }>;
  const mappingByEmp = new Map(mappingRows.map((m) => [m.device_emp_code.trim().toLowerCase(), m]));

  const assignmentRows = db
    .prepare(
      `SELECT a.device_emp_code, a.worker_id, a.location_id, a.contract_id, a.work_order_number,
              COALESCE(l.name, '') as location_name, a.remarks
       FROM biometric_attendance_assignments a
       LEFT JOIN locations l ON l.id = a.location_id
       WHERE a.attendance_date = ?`
    )
    .all(date) as Array<{
    device_emp_code: string;
    worker_id: number | null;
    location_id: number | null;
    contract_id: number | null;
    work_order_number: string;
    location_name: string;
    remarks: string;
  }>;
  const assignmentByEmp = new Map(assignmentRows.map((a) => [a.device_emp_code.trim().toLowerCase(), a]));

  // Group raw punches per normalized device_emp_code
  const punchesByEmp = new Map<string, typeof rawPunches>();
  for (const p of rawPunches) {
    const key = p.device_emp_code.trim().toLowerCase();
    const list = punchesByEmp.get(key) || [];
    list.push(p);
    punchesByEmp.set(key, list);
  }

  // Index app rows by worker_id so we can detect conflicts / synced pairs without silently merging
  const appRowByWorkerId = new Map<number, Record<string, unknown>>();
  for (const r of appDbRows) {
    appRowByWorkerId.set(Number(r.worker_id), r);
  }

  // Build Machine Rows
  const machineRows: DailyReportRow[] = [];
  const machineRowByWorkerId = new Map<number, DailyReportRow>();

  for (const [empKey, list] of punchesByEmp.entries()) {
    const sorted = [...list].sort((a, b) => a.punch_timestamp.localeCompare(b.punch_timestamp));
    const empCode = sorted[0].device_emp_code.trim();
    const originalMachineName =
      [...sorted].reverse().find((p) => String(p.device_emp_name || '').trim())?.device_emp_name?.trim() || '';

    const mapped = mappingByEmp.get(empKey);
    const assign = assignmentByEmp.get(empKey);
    const workerId = mapped?.worker_id ?? null;
    const isUnmatched = !workerId;

    const cooldownMinutes = getPunchCooldownMinutes();
    const timedList = sorted
      .map((p) => {
        const hhmm = String(p.punch_time || '').slice(0, 5);
        const mins = parseHhmmToMinutes(hhmm);
        const ms = parsePunchDateTimeToMs(p.punch_date || date, p.punch_time, p.punch_timestamp);
        if (mins === null || ms === null) return null;
        return { p, time: hhmm, minutes: mins, ms };
      })
      .filter((x): x is { p: (typeof sorted)[number]; time: string; minutes: number; ms: number } => Boolean(x));

    const { accepted: distinctTimes, ignored: ignoredCooldown } = filterPunchesByCooldown(timedList, cooldownMinutes);
    const duplicatePunchCount = ignoredCooldown.length;

    const firstIn = distinctTimes.length > 0 ? distinctTimes[0].time : String(sorted[0].punch_time || '').slice(0, 5);
    const hasDistinctOut = distinctTimes.length >= 2;
    const lastOut = hasDistinctOut ? distinctTimes[distinctTimes.length - 1].time : '';
    const isMissingPunch = !hasDistinctOut;

    // STRICT: Only calculate working_hours when BOTH valid Punch-In and distinct Punch-Out exist! Never invent hours!
    let workingHours: number | null = null;
    if (hasDistinctOut) {
      const inMin = distinctTimes[0].minutes;
      const outMin = distinctTimes[distinctTimes.length - 1].minutes;
      const diffMins = outMin >= inMin ? outMin - inMin : 1440 - inMin + outMin;
      if (diffMins > 0) {
        workingHours = roundHours2(diffMins / 60);
      }
    }

    const firstInMin = distinctTimes.length > 0 ? distinctTimes[0].minutes : null;
    const lateMinutes =
      firstInMin !== null && firstInMin > shiftStartMin + graceMinutes ? firstInMin - shiftStartMin : 0;

    let status = 'Present';
    if (isMissingPunch) {
      if (missingPunchRule === 'absent') status = 'Absent';
      else if (missingPunchRule === 'present') status = 'Present';
      else status = 'Half-Day';
    } else if (workingHours !== null) {
      if (workingHours >= fullDayHours) status = 'Present';
      else if (workingHours >= halfDayHours) status = 'Half-Day';
      else status = 'Absent';
    }

    const overtimeHours =
      workingHours !== null && workingHours > fullDayHours ? roundHours2(workingHours - fullDayHours) : 0;

    const reasons: string[] = [];
    if (isUnmatched) reasons.push(`Unmatched machine ID "${empCode}" — map to an existing GK CMS worker`);
    if (isMissingPunch) reasons.push('Missing punch (only 1 valid punch recorded; working hours not invented)');
    if (duplicatePunchCount > 0) {
      reasons.push(`Repeat punches within ${cooldownMinutes} min ignored (${duplicatePunchCount} repeat punch${duplicatePunchCount > 1 ? 'es' : ''} not counted)`);
    }

    const linkedApp = workerId ? appRowByWorkerId.get(workerId) : undefined;
    const appHasEntry = Boolean(linkedApp && linkedApp.attendance_id);
    const appSource = String(linkedApp?.attendance_source || '');
    const hasSyncedApp = appHasEntry && appSource.toLowerCase() === 'biometric';
    const hasSeparateApp = appHasEntry && appSource.toLowerCase() !== 'biometric';

    let isConflicting = false;
    if (hasSeparateApp && linkedApp) {
      const appStatus = String(linkedApp.status || '');
      const appIn = String(linkedApp.first_in || '').slice(0, 5);
      const appOut = String(linkedApp.last_out || '').slice(0, 5);
      if (appStatus !== status || (appIn && firstIn && appIn !== firstIn) || (appOut && lastOut && appOut !== lastOut)) {
        isConflicting = true;
        reasons.push(`Conflict with Current App (${appSource}) record: App=${appStatus} vs Machine=${status}`);
      } else {
        reasons.push(`Also exists in Current App (${appSource}) for same date — preserved separately without silent merge`);
      }
    }

    const effLocationId = assign?.location_id ?? mapped?.worker_location_id ?? null;
    const effLocationName = assign?.location_name || mapped?.worker_location_name || 'Unassigned';
    const effContractId = assign?.contract_id ?? mapped?.worker_contract_id ?? null;
    const effWorkOrder = assign?.work_order_number || mapped?.worker_work_order_number || '';
    const assignmentStatus: 'Assigned' | 'Unassigned' | 'Worker Default' = assign
      ? 'Assigned'
      : effContractId || effLocationId
        ? 'Worker Default'
        : 'Unassigned';

    const manualPunchItems = sorted
      .filter((p) => p.is_manual_punch === 1 && p.manual_punch_id)
      .map((p) => ({
        id: Number(p.manual_punch_id),
        punch_time: String(p.punch_time || '').slice(0, 5),
        punch_direction: String(p.punch_direction || 'OUT'),
        reason: p.manual_reason || '',
        created_by_name: p.manual_created_by_name || 'Admin',
      }));
    const hasManualPunch = manualPunchItems.length > 0;
    const rawMachineOnly = sorted.filter((p) => p.is_manual_punch !== 1);
    const resolvedOriginalMachineName =
      [...rawMachineOnly].reverse().find((p) => String(p.device_emp_name || '').trim())?.device_emp_name?.trim() ||
      originalMachineName;

    const effWorkerId = workerId ?? sorted.find((p) => p.worker_id)?.worker_id ?? null;
    const effUnmatched = !effWorkerId;

    const machineRow: DailyReportRow = {
      row_key: `machine:${empKey}:${date}`,
      date,
      record_origin: 'machine',
      source_code: 'machine',
      source_label: hasManualPunch
        ? rawMachineOnly.length > 0
          ? 'Team Office + Admin Punch'
          : 'Admin Manual Punch'
        : hasSyncedApp
          ? 'Team Office Machine (Synced)'
          : 'Team Office Machine',
      worker_id: effWorkerId,
      staff_code: mapped?.staff_code || '',
      device_emp_code: empCode,
      worker_name: mapped?.worker_name || resolvedOriginalMachineName || empCode,
      original_machine_name: resolvedOriginalMachineName,
      work_type: mapped?.work_type || 'Biometric',
      location_id: effLocationId,
      location_name: effLocationName,
      contract_id: effContractId,
      work_order_number: effWorkOrder,
      assignment_status: assignmentStatus,
      shift_name: mapped?.shift_name || defaultShift?.shift_name || 'General Shift',
      status,
      approval_status: hasSyncedApp ? String(linkedApp?.approval_status || 'Approved') : 'Pending Sync',
      first_in: firstIn,
      last_out: lastOut,
      total_punches: distinctTimes.length || (sorted.length > 0 ? 1 : 0),
      late_minutes: lateMinutes,
      working_hours: workingHours,
      overtime_hours: overtimeHours,
      attendance_source: hasManualPunch ? 'Team Office + Admin Punch' : 'Team Office Machine',
      remarks:
        assign?.remarks ||
        (hasManualPunch
          ? `Admin punch (${manualPunchItems.map((m) => `${m.punch_direction} ${m.punch_time}`).join(', ')})`
          : isMissingPunch
            ? 'Missing Out/In punch'
            : ''),
      is_missing_punch: isMissingPunch,
      is_unmatched_worker: effUnmatched,
      is_conflicting_attendance: isConflicting,
      is_duplicate_record: duplicatePunchCount > 0 || (hasSeparateApp && !isConflicting),
      discrepancy_reasons: reasons,
      has_synced_app_record: hasSyncedApp,
      has_admin_manual_punch: hasManualPunch,
      admin_manual_punches: manualPunchItems,
    };

    machineRows.push(machineRow);
    if (effWorkerId) machineRowByWorkerId.set(effWorkerId, machineRow);
  }

  // Build Current App Rows
  const appRows: DailyReportRow[] = appDbRows.map((r) => {
    const workerId = Number(r.worker_id);
    const hasEntry = Boolean(r.attendance_id);
    const rawSource = String(r.attendance_source || (hasEntry ? 'Manual' : 'Not Marked'));
    const lowerSource = rawSource.toLowerCase();

    let sourceCode: DailyReportRow['source_code'] = 'not_marked';
    let sourceLabel = 'Not Marked';
    if (hasEntry) {
      if (lowerSource === 'biometric') {
        sourceCode = 'app_biometric';
        sourceLabel = 'Current App (Biometric Sync)';
      } else if (lowerSource.includes('selfie')) {
        sourceCode = 'app_selfie';
        sourceLabel = 'Current App (Selfie)';
      } else {
        sourceCode = 'app_manual';
        sourceLabel = `Current App (${rawSource})`;
      }
    }

    const firstIn = String(r.first_in || '').slice(0, 5);
    const lastOut = String(r.last_out || '').slice(0, 5);
    const totalPunches = Number(r.total_punches || 0);
    const isMissingPunch = hasEntry && ((Boolean(firstIn) !== Boolean(lastOut)) || totalPunches === 1);

    // STRICT: Do not invent working hours if punch is missing or no valid in/out pair exists
    let workingHours: number | null = null;
    if (hasEntry && firstIn && lastOut && !isMissingPunch) {
      const inMin = parseHhmmToMinutes(firstIn);
      const outMin = parseHhmmToMinutes(lastOut);
      if (inMin !== null && outMin !== null) {
        const diffMins = outMin >= inMin ? outMin - inMin : 1440 - inMin + outMin;
        if (diffMins > 0) workingHours = roundHours2(diffMins / 60);
      }
    } else if (hasEntry && !firstIn && !lastOut && r.raw_working_hours !== null && Number(r.raw_working_hours) > 0 && lowerSource !== 'biometric') {
      workingHours = roundHours2(Number(r.raw_working_hours));
    }

    const matchingMachine = machineRowByWorkerId.get(workerId);
    const reasons: string[] = [];
    if (isMissingPunch) reasons.push('Missing punch in Current App record (working hours not invented)');

    let isConflicting = false;
    let isDuplicate = false;
    if (matchingMachine && hasEntry && sourceCode !== 'app_biometric') {
      if (matchingMachine.is_conflicting_attendance) {
        isConflicting = true;
        reasons.push(`Conflict with Team Office Machine record: App=${String(r.status)} vs Machine=${matchingMachine.status}`);
      } else {
        isDuplicate = true;
        reasons.push('Duplicate source entry: both Current App and Team Office Machine records exist for this date');
      }
    }

    const effLocationId = (r.att_location_id ?? r.worker_location_id ?? null) as number | null;
    const effLocationName = String(r.att_location_name || r.worker_location_name || 'Unassigned');
    const effContractId = (r.att_contract_id ?? r.worker_contract_id ?? null) as number | null;
    const effWorkOrder = String(r.att_work_order_number || r.worker_work_order_number || '');

    return {
      row_key: `app:${workerId}:${date}`,
      date,
      record_origin: 'app',
      source_code: sourceCode,
      source_label: sourceLabel,
      worker_id: workerId,
      staff_code: String(r.staff_code || ''),
      device_emp_code: String(r.device_emp_code || ''),
      worker_name: String(r.worker_name || ''),
      original_machine_name: String(r.original_machine_name || ''),
      work_type: String(r.work_type || ''),
      location_id: effLocationId,
      location_name: effLocationName,
      contract_id: effContractId,
      work_order_number: effWorkOrder,
      assignment_status: effContractId || effLocationId ? 'Worker Default' : 'Unassigned',
      shift_name: String(r.shift_name || 'General Shift'),
      status: String(r.status || 'Not Marked'),
      approval_status: String(r.approval_status || '—'),
      first_in: firstIn,
      last_out: lastOut,
      total_punches: totalPunches,
      late_minutes: Number(r.late_minutes || 0),
      working_hours: workingHours,
      overtime_hours: Number(r.overtime_hours || 0),
      attendance_source: rawSource,
      remarks: String(r.remarks || ''),
      is_missing_punch: isMissingPunch,
      is_unmatched_worker: false,
      is_conflicting_attendance: isConflicting,
      is_duplicate_record: isDuplicate,
      discrepancy_reasons: reasons,
      has_synced_app_record: sourceCode === 'app_biometric',
    };
  });

  // Build Combined Rows: all machine rows + all app rows that are NOT already represented by an identical synced biometric row
  const combinedRows: DailyReportRow[] = [...machineRows];
  for (const appRow of appRows) {
    const hasMachine = appRow.worker_id !== null && machineRowByWorkerId.has(appRow.worker_id);
    if (hasMachine && (appRow.source_code === 'app_biometric' || appRow.source_code === 'not_marked')) {
      // Already represented by the Team Office Machine row — avoid duplicate clutter
      continue;
    }
    // If worker has BOTH a machine row AND a manual/selfie app row, keep BOTH rows visible for transparency (never silently merge or delete!)
    combinedRows.push(appRow);
  }

  // Apply uniform filter function across Machine, App, and Combined rows
  const matchesFilters = (row: DailyReportRow): boolean => {
    if (locationId && row.location_id !== locationId) return false;
    if (contractId && row.contract_id !== contractId) return false;
    if (workerSearch) {
      const hay = `${row.worker_name} ${row.original_machine_name} ${row.staff_code} ${row.device_emp_code} ${row.work_order_number} ${row.location_name}`.toLowerCase();
      if (!hay.includes(workerSearch)) return false;
    }
    if (sourceFilter && sourceFilter !== 'all') {
      if (sourceFilter === 'machine' && row.record_origin !== 'machine') return false;
      if (sourceFilter === 'app' && row.record_origin !== 'app') return false;
      if (['app_manual', 'app_selfie', 'app_biometric', 'not_marked'].includes(sourceFilter) && row.source_code !== sourceFilter) {
        return false;
      }
    }
    if (statusFilter && statusFilter !== 'all' && row.status !== statusFilter) return false;
    if (issueFilter && issueFilter !== 'all') {
      if (issueFilter === 'any_issue') {
        if (!row.is_missing_punch && !row.is_unmatched_worker && !row.is_conflicting_attendance && !row.is_duplicate_record) {
          return false;
        }
      } else if (issueFilter === 'missing_punch' && !row.is_missing_punch) return false;
      else if (issueFilter === 'unmatched' && !row.is_unmatched_worker) return false;
      else if (issueFilter === 'conflict' && !row.is_conflicting_attendance) return false;
      else if (issueFilter === 'duplicate' && !row.is_duplicate_record) return false;
      else if (issueFilter === 'unassigned' && row.assignment_status === 'Assigned') return false;
    }
    return true;
  };

  const filteredMachineRows = machineRows.filter(matchesFilters);
  const filteredAppRows = appRows.filter(matchesFilters);
  const filteredCombinedRows = combinedRows.filter(matchesFilters);

  const activeRows =
    view === 'machine' ? filteredMachineRows : view === 'app' ? filteredAppRows : filteredCombinedRows;

  // Deduplicated Totals (keyed by worker_id or device_emp_code so a worker with conflicting Machine + Manual App rows is NEVER counted twice!)
  const dedupMap = new Map<string, DailyReportRow>();
  for (const row of activeRows) {
    const dedupKey = row.worker_id ? `w:${row.worker_id}` : `emp:${row.device_emp_code.toLowerCase()}`;
    const existing = dedupMap.get(dedupKey);
    // Prefer Machine row as canonical representative for unique headcount when both exist, while keeping conflict count accurate
    if (!existing || (existing.record_origin === 'app' && row.record_origin === 'machine')) {
      dedupMap.set(dedupKey, row);
    }
  }
  const uniqueRows = Array.from(dedupMap.values());

  const totals = {
    total_rows: activeRows.length,
    total_workers: uniqueRows.length,
    present: uniqueRows.filter((r) => r.status === 'Present').length,
    half_day: uniqueRows.filter((r) => r.status === 'Half-Day').length,
    absent: uniqueRows.filter((r) => r.status === 'Absent').length,
    leave: uniqueRows.filter((r) => r.status === 'Leave').length,
    weekly_off: uniqueRows.filter((r) => r.status === 'Weekly Off' || r.status === 'Holiday').length,
    not_marked: uniqueRows.filter((r) => r.status === 'Not Marked').length,
    late_count: uniqueRows.filter((r) => Number(r.late_minutes || 0) > 0).length,
    machine_count: filteredMachineRows.length,
    app_count: filteredAppRows.length,
    combined_count: filteredCombinedRows.length,
    missing_punch_count: activeRows.filter((r) => r.is_missing_punch).length,
    unmatched_count: activeRows.filter((r) => r.is_unmatched_worker).length,
    conflict_count: new Set(
      activeRows
        .filter((r) => r.is_conflicting_attendance)
        .map((r) => (r.worker_id ? `w:${r.worker_id}` : `emp:${r.device_emp_code.toLowerCase()}`))
    ).size,
    duplicate_count: activeRows.filter((r) => r.is_duplicate_record).length,
  };

  const lastSyncStatus = String(deviceCfg?.connection_status || '');
  const lastSyncError = String(deviceCfg?.last_error || '');
  const machineServerStatus = {
    configured: Boolean(deviceCfg?.corporate_id || process.env.ETIMEOFFICE_CORPORATE_ID),
    last_sync_at: deviceCfg?.last_sync_at || '',
    last_sync_status: lastSyncStatus,
    last_sync_message: lastSyncError,
    unavailable:
      lastSyncStatus.toLowerCase() === 'error' ||
      lastSyncStatus.toLowerCase() === 'failed' ||
      lastSyncStatus.toLowerCase() === 'disconnected',
    imported_punches_for_date: rawPunches.length,
  };

  res.json({
    date,
    view,
    totals,
    rows: activeRows,
    machine_rows: filteredMachineRows,
    app_rows: filteredAppRows,
    combined_rows: filteredCombinedRows,
    machine_server_status: machineServerStatus,
  });
});

// 6.2 Monthly Report & 6.3 Periodic Report (shared helper)
function queryRangeWorkerReport(fromDate: string, toDate: string, locationId: number | null, contractId: number | null) {
  const params: unknown[] = [fromDate, toDate];
  let where = 'w.is_active = 1';
  if (locationId) {
    where += ' AND w.location_id = ?';
    params.push(locationId);
  }
  if (contractId) {
    where += ' AND w.contract_id = ?';
    params.push(contractId);
  }

  return db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, w.work_type, w.daily_wage,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              COALESCE(s.shift_name, 'General Shift') as shift_name,
              COUNT(a.id) as marked_days,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              SUM(CASE WHEN a.status IN ('Weekly Off', 'Holiday') THEN 1 ELSE 0 END) as weekly_off_days,
              SUM(CASE WHEN COALESCE(a.late_minutes, 0) > 0 THEN 1 ELSE 0 END) as late_days,
              ROUND(SUM(COALESCE(a.working_hours, 0)), 2) as total_working_hours,
              ROUND(SUM(COALESCE(a.overtime_hours, 0)), 2) as total_overtime_hours,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END), 2) as worked_days,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END), 2) as earned_wages
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN employee_attendance_configs ec ON ec.worker_id = w.id
       LEFT JOIN attendance_shifts s ON s.id = ec.shift_id
       LEFT JOIN attendance a ON a.worker_id = w.id AND a.attendance_date >= ? AND a.attendance_date <= ?
       WHERE ${where}
       GROUP BY w.id
       ORDER BY l.name ASC, w.name ASC`
    )
    .all(...params);
}

attendanceSuiteRouter.get('/attendance-suite/reports/monthly', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const month = typeof req.query.month === 'string' && isValidIsoMonth(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const fromDate = `${month}-01`;
  const toDate = `${month}-${pad2(lastDay)}`;
  const rows = queryRangeWorkerReport(fromDate, toDate, locationId, contractId);
  res.json({ month, from_date: fromDate, to_date: toDate, rows });
});

attendanceSuiteRouter.get('/attendance-suite/reports/periodic', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : addDaysIso(today, -14);
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : today;
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const rows = queryRangeWorkerReport(fromDate, toDate, locationId, contractId);
  res.json({ from_date: fromDate, to_date: toDate, rows });
});

// 6.4 Location Report (Site + Work Order strength & attendance %)
attendanceSuiteRouter.get('/attendance-suite/reports/location', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : `${today.slice(0, 7)}-01`;
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : today;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const params: unknown[] = [fromDate, toDate];
  let extraWhere = '1=1';
  if (contractId && Number.isInteger(contractId) && contractId > 0) {
    extraWhere += ' AND c.id = ?';
    params.push(contractId);
  }

  const rows = db
    .prepare(
      `SELECT l.id as location_id, l.name as location_name,
              COALESCE(c.work_order_number, 'General Site') as work_order_number,
              COUNT(DISTINCT w.id) as active_workers,
              COUNT(a.id) as total_entries,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END), 2) as total_man_days,
              ROUND(SUM(COALESCE(a.overtime_hours, 0)), 2) as total_overtime_hours,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END), 2) as earned_wages
       FROM locations l
       LEFT JOIN workers w ON w.location_id = l.id AND w.is_active = 1
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN attendance a ON a.worker_id = w.id AND a.attendance_date >= ? AND a.attendance_date <= ?
       WHERE ${extraWhere}
       GROUP BY l.id, COALESCE(c.id, 0)
       ORDER BY l.name ASC, work_order_number ASC`
    )
    .all(...params);

  res.json({ from_date: fromDate, to_date: toDate, rows });
});

// 6.5 Leave Report
attendanceSuiteRouter.get('/attendance-suite/reports/leave', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : '';
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;

  const params: unknown[] = [];
  let where = 'lr.is_deleted = 0';
  if (fromDate) {
    where += ' AND lr.from_date >= ?';
    params.push(fromDate);
  }
  if (toDate) {
    where += ' AND lr.to_date <= ?';
    params.push(toDate);
  }
  if (['Pending', 'Approved', 'Rejected', 'Cancelled'].includes(status)) {
    where += ' AND lr.status = ?';
    params.push(status);
  }
  if (contractId && Number.isInteger(contractId) && contractId > 0) {
    where += ' AND w.contract_id = ?';
    params.push(contractId);
  }

  const rows = db
    .prepare(
      `SELECT lr.id, lr.worker_id, w.staff_code, w.name as worker_name,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              lr.leave_type, lr.from_date as start_date, lr.to_date as end_date, lr.total_days, lr.reason,
              lr.status, lr.review_remarks as review_notes, lr.created_at, lr.reviewed_at,
              u.full_name as reviewed_by_name
       FROM worker_leave_requests lr
       JOIN workers w ON w.id = lr.worker_id
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN users u ON u.id = lr.reviewed_by
       WHERE ${where}
       ORDER BY lr.from_date DESC, lr.id DESC
       LIMIT 500`
    )
    .all(...params);

  res.json({ rows });
});

// 6.6 Salary Report (Monthly earned wages + OT + deductions + net payable)
attendanceSuiteRouter.get('/attendance-suite/reports/salary', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const month = typeof req.query.month === 'string' && isValidIsoMonth(req.query.month) ? req.query.month : new Date().toISOString().slice(0, 7);
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;

  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const fromDate = `${month}-01`;
  const toDate = `${month}-${pad2(lastDay)}`;

  const otRow = db.prepare(`SELECT overtime_multiplier FROM statutory_configs ORDER BY id DESC LIMIT 1`).get() as
    | { overtime_multiplier?: number }
    | undefined;
  const otMult = Number(otRow?.overtime_multiplier || 2.0);

  const params: unknown[] = [fromDate, toDate, month];
  let where = 'w.is_active = 1';
  if (locationId) {
    where += ' AND w.location_id = ?';
    params.push(locationId);
  }
  if (contractId) {
    where += ' AND w.contract_id = ?';
    params.push(contractId);
  }

  const rawRows = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, w.work_type, w.daily_wage,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END), 2) as worked_days,
              ROUND(SUM(COALESCE(a.overtime_hours, 0)), 2) as overtime_hours,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END), 2) as basic_earned,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.status = 'Approved' AND d.deduction_month = ?), 0) as approved_deductions
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN attendance a ON a.worker_id = w.id AND a.attendance_date >= ? AND a.attendance_date <= ?
       WHERE ${where}
       GROUP BY w.id
       ORDER BY l.name ASC, w.name ASC`
    )
    .all(month, fromDate, toDate, ...params.slice(3)) as Array<Record<string, unknown>>;

  const rows = rawRows.map((r) => {
    const dailyWage = Number(r.daily_wage || 0);
    const basicEarned = Number(r.basic_earned || 0);
    const otHours = Number(r.overtime_hours || 0);
    const hourlyRate = dailyWage / 8;
    const otWages = Math.round(otHours * hourlyRate * otMult * 100) / 100;
    const grossPayable = Math.round((basicEarned + otWages) * 100) / 100;
    const deductions = Math.round(Number(r.approved_deductions || 0) * 100) / 100;
    const netPayable = Math.round(Math.max(0, grossPayable - deductions) * 100) / 100;
    return {
      ...r,
      ot_wages: otWages,
      gross_payable: grossPayable,
      deductions,
      net_payable: netPayable,
    };
  });

  const totals = {
    total_worked_days: Math.round(rows.reduce((s, r) => s + Number((r as Record<string, unknown>).worked_days || 0), 0) * 100) / 100,
    total_basic: Math.round(rows.reduce((s, r) => s + Number((r as Record<string, unknown>).basic_earned || 0), 0) * 100) / 100,
    total_ot_wages: Math.round(rows.reduce((s, r) => s + Number(r.ot_wages || 0), 0) * 100) / 100,
    total_deductions: Math.round(rows.reduce((s, r) => s + Number(r.deductions || 0), 0) * 100) / 100,
    total_net_payable: Math.round(rows.reduce((s, r) => s + Number(r.net_payable || 0), 0) * 100) / 100,
  };

  res.json({ month, ot_multiplier: otMult, totals, rows });
});

// 6.7 Yearly Report (Month-by-month Jan-Dec breakdown)
attendanceSuiteRouter.get('/attendance-suite/reports/yearly', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const year = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : new Date().toISOString().slice(0, 4);
  const locationId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;

  const params: unknown[] = [year];
  let where = 'substr(a.attendance_date, 1, 4) = ?';
  if (locationId) {
    where += ' AND a.location_id = ?';
    params.push(locationId);
  }
  if (contractId && Number.isInteger(contractId) && contractId > 0) {
    where += ' AND COALESCE(a.contract_id, w.contract_id) = ?';
    params.push(contractId);
  }

  const monthlyTotals = db
    .prepare(
      `SELECT substr(a.attendance_date, 1, 7) as month,
              COUNT(DISTINCT a.worker_id) as active_workers,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END), 2) as total_man_days,
              ROUND(SUM(COALESCE(a.overtime_hours, 0)), 2) as total_overtime_hours,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END), 2) as earned_wages
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       WHERE ${where}
       GROUP BY substr(a.attendance_date, 1, 7)
       ORDER BY month ASC`
    )
    .all(...params);

  const workerYearParams: unknown[] = [year];
  let workerWhere = 'w.is_active = 1';
  if (locationId) {
    workerWhere += ' AND w.location_id = ?';
    workerYearParams.push(locationId);
  }
  if (contractId && Number.isInteger(contractId) && contractId > 0) {
    workerWhere += ' AND w.contract_id = ?';
    workerYearParams.push(contractId);
  }

  const workerTotals = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END), 2) as total_worked_days,
              ROUND(SUM(COALESCE(a.overtime_hours, 0)), 2) as total_overtime_hours,
              ROUND(SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END), 2) as earned_wages
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       LEFT JOIN attendance a ON a.worker_id = w.id AND substr(a.attendance_date, 1, 4) = ?
       WHERE ${workerWhere}
       GROUP BY w.id
       ORDER BY total_worked_days DESC, w.name ASC`
    )
    .all(...workerYearParams);

  res.json({ year, monthly_totals: monthlyTotals, worker_totals: workerTotals });
});
