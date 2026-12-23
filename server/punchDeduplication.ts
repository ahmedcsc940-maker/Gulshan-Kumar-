import { db } from './db.ts';

export const DEFAULT_PUNCH_COOLDOWN_MINUTES = 30;
export const MIN_PUNCH_COOLDOWN_MINUTES = 0;
export const MAX_PUNCH_COOLDOWN_MINUTES = 180;

export function clampPunchCooldownMinutes(val: unknown, fallback = DEFAULT_PUNCH_COOLDOWN_MINUTES): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_PUNCH_COOLDOWN_MINUTES, Math.min(MAX_PUNCH_COOLDOWN_MINUTES, Math.round(n)));
}

export function getPunchCooldownMinutes(): number {
  try {
    const row = db
      .prepare(`SELECT punch_cooldown_minutes FROM biometric_device_configs WHERE id = 1`)
      .get() as { punch_cooldown_minutes?: number } | undefined;
    if (row && row.punch_cooldown_minutes !== undefined && row.punch_cooldown_minutes !== null) {
      return clampPunchCooldownMinutes(row.punch_cooldown_minutes, DEFAULT_PUNCH_COOLDOWN_MINUTES);
    }
  } catch {
    // Fallback cleanly during early bootstrap
  }
  return DEFAULT_PUNCH_COOLDOWN_MINUTES;
}

/**
 * Parses YYYY-MM-DD and HH:MM[:SS] (or a full YYYY-MM-DD HH:MM:SS timestamp)
 * into a deterministic UTC epoch millisecond value for accurate relative interval comparison.
 */
export function parsePunchDateTimeToMs(dateIso: string, timeStr: string, fullTimestamp?: string): number | null {
  const ts = String(fullTimestamp || '').trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?/.test(ts)) {
    const normalized = ts.replace(' ', 'T');
    const withSec = normalized.length === 16 ? `${normalized}:00` : normalized.slice(0, 19);
    const ms = Date.parse(`${withSec}Z`);
    if (!Number.isNaN(ms)) return ms;
  }

  const d = String(dateIso || '').trim();
  const t = String(timeStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(t);
  if (!tm) return null;
  const hh = tm[1].padStart(2, '0');
  const mm = tm[2].padStart(2, '0');
  const ss = (tm[3] || '00').padStart(2, '0');
  const ms = Date.parse(`${d}T${hh}:${mm}:${ss}Z`);
  return Number.isNaN(ms) ? null : ms;
}

export interface IgnoredCooldownPunch<T> {
  item: T;
  anchorMs: number;
  diffMinutes: number;
}

/**
 * Filters a list of punch events using the 1st-punch cooldown rule:
 * - The 1st punch is always counted and becomes the anchor.
 * - Any same-time punch (0 min) or repeat punch within `cooldownMinutes` (default 30 min)
 *   after the anchor punch is NOT counted (`ignored`).
 * - Once a punch occurs strictly AFTER `cooldownMinutes` from the anchor, it is counted
 *   and becomes the new anchor.
 */
export function filterPunchesByCooldown<T extends { ms: number }>(
  punches: T[],
  cooldownMinutes: number = getPunchCooldownMinutes()
): {
  accepted: T[];
  ignored: IgnoredCooldownPunch<T>[];
  cooldownMinutes: number;
} {
  const cooldown = clampPunchCooldownMinutes(cooldownMinutes, DEFAULT_PUNCH_COOLDOWN_MINUTES);
  const sorted = [...punches].sort((a, b) => a.ms - b.ms);
  const accepted: T[] = [];
  const ignored: IgnoredCooldownPunch<T>[] = [];
  const cooldownMs = cooldown * 60 * 1000;

  let anchorMs: number | null = null;
  for (const p of sorted) {
    if (!Number.isFinite(p.ms)) continue;
    if (anchorMs === null) {
      accepted.push(p);
      anchorMs = p.ms;
      continue;
    }
    const diffMs = p.ms - anchorMs;
    if (cooldownMs > 0 && diffMs <= cooldownMs) {
      ignored.push({
        item: p,
        anchorMs,
        diffMinutes: Math.max(0, Math.round((diffMs / 60000) * 10) / 10),
      });
    } else {
      accepted.push(p);
      anchorMs = p.ms;
    }
  }

  return { accepted, ignored, cooldownMinutes: cooldown };
}

function addDaysIso(isoDate: string, delta: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

/**
 * Checks whether a candidate punch timestamp falls within `cooldownMinutes` (default 30)
 * of the worker/employee's most recent accepted punch across biometric_raw_punches,
 * biometric_manual_punches, and selfie_punches.
 */
export function checkPunchCooldownStatus(opts: {
  workerId?: number | null;
  deviceEmpCode?: string | null;
  candidateTimestamp: string; // YYYY-MM-DD HH:MM:SS
  cooldownMinutes?: number;
}): {
  withinCooldown: boolean;
  cooldownMinutes: number;
  anchorTimestamp: string | null;
  anchorTime: string | null;
  elapsedMinutes: number;
  remainingMinutes: number;
} {
  const cooldown = clampPunchCooldownMinutes(
    opts.cooldownMinutes ?? getPunchCooldownMinutes(),
    DEFAULT_PUNCH_COOLDOWN_MINUTES
  );
  const candDate = opts.candidateTimestamp.slice(0, 10);
  const candTime = opts.candidateTimestamp.slice(11, 19);
  const candMs = parsePunchDateTimeToMs(candDate, candTime, opts.candidateTimestamp);

  if (cooldown <= 0 || candMs === null) {
    return {
      withinCooldown: false,
      cooldownMinutes: cooldown,
      anchorTimestamp: null,
      anchorTime: null,
      elapsedMinutes: 0,
      remainingMinutes: 0,
    };
  }

  const prevDate = addDaysIso(candDate, -1);
  const nextDate = addDaysIso(candDate, 1);
  const workerId = opts.workerId && opts.workerId > 0 ? opts.workerId : null;
  const empCode = String(opts.deviceEmpCode || '').trim().toLowerCase();

  // Resolve any linked emp codes / worker IDs so biometric + selfie + manual share one cooldown timeline
  const empCodes = new Set<string>();
  if (empCode) empCodes.add(empCode);
  let resolvedWorkerId = workerId;

  if (resolvedWorkerId) {
    const mapRows = db
      .prepare(`SELECT LOWER(TRIM(device_emp_code)) AS code FROM biometric_employee_mappings WHERE worker_id = ? AND is_active = 1`)
      .all(resolvedWorkerId) as Array<{ code: string }>;
    for (const r of mapRows) {
      if (r.code) empCodes.add(r.code);
    }
  } else if (empCode) {
    const mapRow = db
      .prepare(`SELECT worker_id FROM biometric_employee_mappings WHERE LOWER(TRIM(device_emp_code)) = ? AND is_active = 1 LIMIT 1`)
      .get(empCode) as { worker_id: number } | undefined;
    if (mapRow?.worker_id) resolvedWorkerId = mapRow.worker_id;
  }

  const priorEvents: Array<{ ms: number; timestamp: string; time: string }> = [];

  if (resolvedWorkerId || empCodes.size > 0) {
    const codeList = Array.from(empCodes);
    const codePlaceholders = codeList.map(() => '?').join(', ');

    const rawSql = resolvedWorkerId && codeList.length > 0
      ? `SELECT punch_timestamp, punch_date, punch_time FROM biometric_raw_punches
         WHERE punch_date >= ? AND punch_date <= ? AND (worker_id = ? OR LOWER(TRIM(device_emp_code)) IN (${codePlaceholders}))`
      : resolvedWorkerId
      ? `SELECT punch_timestamp, punch_date, punch_time FROM biometric_raw_punches
         WHERE punch_date >= ? AND punch_date <= ? AND worker_id = ?`
      : `SELECT punch_timestamp, punch_date, punch_time FROM biometric_raw_punches
         WHERE punch_date >= ? AND punch_date <= ? AND LOWER(TRIM(device_emp_code)) IN (${codePlaceholders})`;

    const rawParams = resolvedWorkerId && codeList.length > 0
      ? [prevDate, nextDate, resolvedWorkerId, ...codeList]
      : resolvedWorkerId
      ? [prevDate, nextDate, resolvedWorkerId]
      : [prevDate, nextDate, ...codeList];

    const rawRows = db.prepare(rawSql).all(...rawParams) as Array<{
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
    }>;
    for (const r of rawRows) {
      const ms = parsePunchDateTimeToMs(r.punch_date, r.punch_time, r.punch_timestamp);
      if (ms !== null && ms <= candMs) {
        priorEvents.push({ ms, timestamp: r.punch_timestamp, time: r.punch_time });
      }
    }

    const manSql = resolvedWorkerId && codeList.length > 0
      ? `SELECT punch_timestamp, punch_date, punch_time FROM biometric_manual_punches
         WHERE is_active = 1 AND punch_date >= ? AND punch_date <= ? AND (worker_id = ? OR LOWER(TRIM(device_emp_code)) IN (${codePlaceholders}))`
      : resolvedWorkerId
      ? `SELECT punch_timestamp, punch_date, punch_time FROM biometric_manual_punches
         WHERE is_active = 1 AND punch_date >= ? AND punch_date <= ? AND worker_id = ?`
      : `SELECT punch_timestamp, punch_date, punch_time FROM biometric_manual_punches
         WHERE is_active = 1 AND punch_date >= ? AND punch_date <= ? AND LOWER(TRIM(device_emp_code)) IN (${codePlaceholders})`;

    const manRows = db.prepare(manSql).all(...rawParams) as Array<{
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
    }>;
    for (const r of manRows) {
      const ms = parsePunchDateTimeToMs(r.punch_date, r.punch_time, r.punch_timestamp);
      if (ms !== null && ms <= candMs) {
        priorEvents.push({ ms, timestamp: r.punch_timestamp, time: r.punch_time });
      }
    }

    if (resolvedWorkerId) {
      const selfieRows = db
        .prepare(
          `SELECT punch_timestamp, punch_date, punch_time FROM selfie_punches
           WHERE worker_id = ? AND punch_date >= ? AND punch_date <= ?`
        )
        .all(resolvedWorkerId, prevDate, nextDate) as Array<{
        punch_timestamp: string;
        punch_date: string;
        punch_time: string;
      }>;
      for (const r of selfieRows) {
        const ms = parsePunchDateTimeToMs(r.punch_date, r.punch_time, r.punch_timestamp);
        if (ms !== null && ms <= candMs) {
          priorEvents.push({ ms, timestamp: r.punch_timestamp, time: r.punch_time });
        }
      }
    }
  }

  if (priorEvents.length === 0) {
    return {
      withinCooldown: false,
      cooldownMinutes: cooldown,
      anchorTimestamp: null,
      anchorTime: null,
      elapsedMinutes: 0,
      remainingMinutes: 0,
    };
  }

  const { accepted } = filterPunchesByCooldown(priorEvents, cooldown);
  const lastAccepted = accepted[accepted.length - 1];
  if (!lastAccepted) {
    return {
      withinCooldown: false,
      cooldownMinutes: cooldown,
      anchorTimestamp: null,
      anchorTime: null,
      elapsedMinutes: 0,
      remainingMinutes: 0,
    };
  }

  const diffMs = candMs - lastAccepted.ms;
  const cooldownMs = cooldown * 60 * 1000;
  if (diffMs >= 0 && diffMs <= cooldownMs) {
    const elapsedMin = Math.round((diffMs / 60000) * 10) / 10;
    const remainingMin = Math.max(1, Math.ceil((cooldownMs - diffMs) / 60000));
    return {
      withinCooldown: true,
      cooldownMinutes: cooldown,
      anchorTimestamp: lastAccepted.timestamp,
      anchorTime: lastAccepted.time,
      elapsedMinutes: elapsedMin,
      remainingMinutes: remainingMin,
    };
  }

  return {
    withinCooldown: false,
    cooldownMinutes: cooldown,
    anchorTimestamp: lastAccepted.timestamp,
    anchorTime: lastAccepted.time,
    elapsedMinutes: Math.round((diffMs / 60000) * 10) / 10,
    remainingMinutes: 0,
  };
}
