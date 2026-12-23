import crypto from 'crypto';
import net from 'net';
import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { encryptBankSecret, decryptBankSecret } from '../bankCrypto.ts';
import { ensureContainerHydratedFromCloudSql, persistNowToCloudSql, scheduleCloudSqlPersist } from '../cloudSqlPersistence.ts';
import { resolveEffectiveWorkerRules } from './attendanceSuite.ts';
import { broadcastPunchingUpdate, type LatestPunchSummary } from '../punchingEvents.ts';
import {
  checkPunchCooldownStatus,
  clampPunchCooldownMinutes,
  DEFAULT_PUNCH_COOLDOWN_MINUTES,
  filterPunchesByCooldown,
  getPunchCooldownMinutes,
} from '../punchDeduplication.ts';

function getIstTodayIso(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const biometricAttendanceRouter = Router();

const ALLOWED_ETIME_HOSTS = new Set(['api.etimeoffice.com']);
const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB

const uploadImportFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_FILE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = (file.originalname || '').toLowerCase().split('.').pop() || '';
    if (['xlsx', 'xls', 'csv'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel (.xlsx, .xls) and CSV (.csv) attendance export files are supported.'));
    }
  },
});

export interface BiometricDeviceConfigRow {
  id: number;
  device_model: string;
  device_number: string;
  device_location: string;
  device_serial: string;
  local_ip: string;
  local_port: number;
  provider: string;
  api_base_url: string;
  api_endpoint: 'DownloadPunchData' | 'DownloadInOutPunchData';
  corporate_id: string;
  api_username: string;
  api_password_enc: string;
  auth_append_true: number;
  auto_sync_enabled: number;
  sync_interval_minutes: number;
  connection_status: 'not_configured' | 'connected' | 'error';
  last_tested_at: string;
  last_sync_at: string;
  last_error: string;
  shift_start: string;
  shift_end: string;
  is_overnight_shift: number;
  grace_minutes: number;
  half_day_hours: number;
  full_day_hours: number;
  overtime_after_hours: number;
  missing_punch_rule: 'half_day' | 'present_review' | 'absent_review';
  post_approval_status: 'Draft' | 'Submitted';
  punch_cooldown_minutes?: number;
  updated_by: number | null;
  updated_at: string;
}

export interface NormalizedPunchInput {
  source_tx_id: string;
  source_type: 'cloud_api' | 'excel_csv';
  device_serial: string;
  device_emp_code: string;
  device_emp_name: string;
  punch_timestamp: string; // YYYY-MM-DD HH:MM:SS
  punch_date: string; // YYYY-MM-DD
  punch_time: string; // HH:MM:SS
  punch_direction: string; // IN | OUT | ''
  raw_in_time: string;
  raw_out_time: string;
  raw_payload_json: string;
}

export interface ManualPunchSummary {
  id: number;
  punch_date: string;
  punch_time: string;
  punch_direction: 'IN' | 'OUT';
  reason: string;
  created_by_name: string;
  created_at: string;
}

export interface CalculatedDailyAttendance {
  attendance_date: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  late_minutes: number;
  status: 'Present' | 'Half-Day' | 'Absent';
  missing_punch: boolean;
  is_overnight: boolean;
  shift_name: string;
  policy_name: string;
  auto_post_status: 'Draft' | 'Submitted';
  biometric_enabled: boolean;
  note: string;
  existing_approval_status: string;
  manual_punch_count: number;
  manual_punches: ManualPunchSummary[];
  ignored_repeat_punches?: number;
}

export function getDeviceConfigRow(): BiometricDeviceConfigRow {
  const row = db.prepare(`SELECT * FROM biometric_device_configs WHERE id = 1`).get() as BiometricDeviceConfigRow | undefined;
  if (row) return row;
  db.prepare(
    `INSERT OR IGNORE INTO biometric_device_configs (
      id, device_model, device_number, device_location, device_serial, local_ip, local_port,
      provider, api_base_url, api_endpoint, connection_status
    ) VALUES (
      1, 'ZK902', '1', 'Default', 'A250903816', '192.168.001.224', 5005,
      'etimeoffice_cloud', 'https://api.etimeoffice.com/api', 'DownloadPunchData', 'not_configured'
    )`
  ).run();
  return db.prepare(`SELECT * FROM biometric_device_configs WHERE id = 1`).get() as BiometricDeviceConfigRow;
}

function resolveEffectiveCredentials(cfg: BiometricDeviceConfigRow): {
  corporate_id: string;
  api_username: string;
  api_password: string;
  has_db_password: boolean;
  from_env: boolean;
  missing: string[];
} {
  const dbCorp = String(cfg.corporate_id || '').trim();
  const dbUser = String(cfg.api_username || '').trim();
  const dbPass = decryptBankSecret(cfg.api_password_enc || '');

  const envCorp = String(process.env.ETIMEOFFICE_CORPORATE_ID || '').trim();
  const envUser = String(process.env.ETIMEOFFICE_API_USERNAME || '').trim();
  const envPass = String(process.env.ETIMEOFFICE_API_PASSWORD || '').trim();

  const corporate_id = dbCorp || envCorp;
  const api_username = dbUser || envUser;
  const api_password = dbPass || envPass;
  const from_env = (!dbCorp && Boolean(envCorp)) || (!dbUser && Boolean(envUser)) || (!dbPass && Boolean(envPass));

  const missing: string[] = [];
  if (!corporate_id) missing.push('Corporate ID');
  if (!api_username) missing.push('API Username');
  if (!api_password) missing.push('API Password');

  return {
    corporate_id,
    api_username,
    api_password,
    has_db_password: dbPass.length > 0,
    from_env,
    missing,
  };
}

function sanitizeConfigForClient(cfg: BiometricDeviceConfigRow) {
  const { api_password_enc: _unused, ...rest } = cfg;
  const eff = resolveEffectiveCredentials(cfg);
  const credentialsComplete = eff.missing.length === 0;
  return {
    ...rest,
    corporate_id: eff.corporate_id,
    api_username: eff.api_username,
    has_api_password: eff.api_password.length > 0,
    credentials_complete: credentialsComplete,
    missing_credentials: eff.missing,
    saved_permanently: credentialsComplete,
    credentials_source: !credentialsComplete ? 'none' : eff.from_env ? 'server_env' : 'database',
  };
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    return true; // Do not allow raw IP addresses for eTimeOffice Cloud API
  }
  if (ipVer === 6) return true;
  return false;
}

export function validateETimeOfficeApiUrl(rawUrl: string): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'eTimeOffice Cloud API Base URL is required (expected https://api.etimeoffice.com/api).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid API Base URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      error:
        'Only HTTPS eTimeOffice Cloud API URLs are permitted. Local LAN IPs (such as 192.168.001.224:5005) cannot be reached directly from cloud-hosted GK CMS.',
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHost(host)) {
    return {
      ok: false,
      error:
        'Private or local network IP addresses (such as 192.168.x.x) are blocked for security and cannot be reached from the cloud server. Use https://api.etimeoffice.com/api with ZK902 Cloud Push enabled.',
    };
  }
  if (!ALLOWED_ETIME_HOSTS.has(host) && !host.endsWith('.etimeoffice.com')) {
    return {
      ok: false,
      error: 'Only official eTimeOffice Cloud API hosts (https://api.etimeoffice.com/api) are allowed.',
    };
  }
  return { ok: true, normalized: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}

function isValidTimeHHMM(val: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(val.trim());
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function formatDateToETimeDMY(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function parseTimeToMinutes(hhmm: string): number {
  const parts = String(hhmm || '').trim().split(':');
  const h = Number(parts[0] || 0);
  const m = Number(parts[1] || 0);
  return h * 60 + m;
}

function parseFlexibleTimestamp(rawVal: unknown, fallbackDateIso = ''): { date: string; time: string; timestamp: string } | null {
  if (rawVal === null || rawVal === undefined) return null;

  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    const y = rawVal.getUTCFullYear();
    const mo = pad2(rawVal.getUTCMonth() + 1);
    const da = pad2(rawVal.getUTCDate());
    const hh = pad2(rawVal.getUTCHours());
    const mi = pad2(rawVal.getUTCMinutes());
    const ss = pad2(rawVal.getUTCSeconds());
    const date = `${y}-${mo}-${da}`;
    const time = `${hh}:${mi}:${ss}`;
    return { date, time, timestamp: `${date} ${time}` };
  }

  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 20000 && rawVal < 80000) {
    // Excel serial date number
    const epochMs = Date.UTC(1899, 11, 30) + Math.round(rawVal * 86400 * 1000);
    const dt = new Date(epochMs);
    if (!Number.isNaN(dt.getTime())) {
      const date = dt.toISOString().slice(0, 10);
      const time = dt.toISOString().slice(11, 19);
      return { date, time, timestamp: `${date} ${time}` };
    }
  }

  const s = String(rawVal).trim().replace(/\s+/g, ' ');
  if (!s || s === '--:--' || s === '-' || s.toLowerCase() === 'null' || s.toLowerCase() === 'n/a') return null;

  // ISO format: YYYY-MM-DD[ T_]HH:mm[:ss]
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T _](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\s*(AM|PM))?)?/i);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const da = Number(m[3]);
    let hh = m[4] !== undefined ? Number(m[4]) : 0;
    const mi = m[5] !== undefined ? Number(m[5]) : 0;
    const ss = m[6] !== undefined ? Number(m[6]) : 0;
    const ampm = (m[7] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    if (ampm === 'AM' && hh === 12) hh = 0;
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59) {
      const date = `${y}-${pad2(mo)}-${pad2(da)}`;
      const time = `${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
      return { date, time, timestamp: `${date} ${time}` };
    }
  }

  // Indian / eTimeOffice format: DD/MM/YYYY[ _]HH:mm[:ss] or DD-MM-YYYY ...
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:[T _](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\s*(AM|PM))?)?/i);
  if (m) {
    const da = Number(m[1]);
    const mo = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    let hh = m[4] !== undefined ? Number(m[4]) : 0;
    const mi = m[5] !== undefined ? Number(m[5]) : 0;
    const ss = m[6] !== undefined ? Number(m[6]) : 0;
    const ampm = (m[7] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    if (ampm === 'AM' && hh === 12) hh = 0;
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59) {
      const date = `${y}-${pad2(mo)}-${pad2(da)}`;
      const time = `${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
      return { date, time, timestamp: `${date} ${time}` };
    }
  }

  // Time only: HH:mm[:ss] [AM|PM] paired with fallbackDateIso
  if (fallbackDateIso && isValidIsoDate(fallbackDateIso)) {
    m = s.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\s*(AM|PM))?$/i);
    if (m) {
      let hh = Number(m[1]);
      const mi = Number(m[2]);
      const ss = m[3] !== undefined ? Number(m[3]) : 0;
      const ampm = (m[4] || '').toUpperCase();
      if (ampm === 'PM' && hh < 12) hh += 12;
      if (ampm === 'AM' && hh === 12) hh = 0;
      if (hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59) {
        const time = `${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
        return { date: fallbackDateIso, time, timestamp: `${fallbackDateIso} ${time}` };
      }
    }
  }

  return null;
}

function parseFlexibleTimeOnly(rawVal: unknown): string {
  if (rawVal === null || rawVal === undefined) return '';
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    return `${pad2(rawVal.getUTCHours())}:${pad2(rawVal.getUTCMinutes())}:${pad2(rawVal.getUTCSeconds())}`;
  }
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0 && rawVal < 1) {
    const totalSecs = Math.round(rawVal * 86400);
    const hh = Math.floor(totalSecs / 3600) % 24;
    const mi = Math.floor((totalSecs % 3600) / 60);
    const ss = totalSecs % 60;
    return `${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
  }
  const s = String(rawVal).trim();
  if (!s || s === '--:--' || s === '-' || s === '00:00' && false) return '';
  const m = s.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\s*(AM|PM))?/i);
  if (!m) return '';
  let hh = Number(m[1]);
  const mi = Number(m[2]);
  const ss = m[3] !== undefined ? Number(m[3]) : 0;
  const ampm = (m[4] || '').toUpperCase();
  if (ampm === 'PM' && hh < 12) hh += 12;
  if (ampm === 'AM' && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return '';
  return `${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`;
}

function normalizeDirection(raw: unknown): string {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  if (s === 'IN' || s === 'I' || s === '0' || s === 'CHECK-IN' || s === 'CHECKIN') return 'IN';
  if (s === 'OUT' || s === 'O' || s === '1' || s === 'CHECK-OUT' || s === 'CHECKOUT') return 'OUT';
  return s.slice(0, 12);
}

export function buildPunchDedupKey(input: {
  source_tx_id?: string;
  device_serial?: string;
  device_emp_code: string;
  punch_timestamp: string;
  punch_direction?: string;
  raw_in_time?: string;
  raw_out_time?: string;
}): string {
  const tx = String(input.source_tx_id || '').trim();
  const emp = String(input.device_emp_code || '').trim().toUpperCase();
  const serial = String(input.device_serial || '').trim().toUpperCase();
  const basis = tx
    ? `tx:${tx}|emp:${emp}|ts:${input.punch_timestamp}`
    : `ser:${serial}|emp:${emp}|ts:${input.punch_timestamp}|dir:${String(input.punch_direction || '').toUpperCase()}|in:${input.raw_in_time || ''}|out:${input.raw_out_time || ''}`;
  return crypto.createHash('sha256').update(basis).digest('hex');
}

function buildBasicAuthHeader(cfg: BiometricDeviceConfigRow): { ok: true; header: string } | { ok: false; missing: string[] } {
  const eff = resolveEffectiveCredentials(cfg);
  if (eff.missing.length > 0) return { ok: false, missing: eff.missing };
  const rawToken = cfg.auth_append_true
    ? `${eff.corporate_id}:${eff.api_username}:${eff.api_password}:true`
    : `${eff.corporate_id}:${eff.api_username}:${eff.api_password}`;
  return { ok: true, header: `Basic ${Buffer.from(rawToken, 'utf8').toString('base64')}` };
}

function extractETimeRecords(payload: unknown): { records: Array<Record<string, unknown>>; apiError: string } {
  if (Array.isArray(payload)) {
    return { records: payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')), apiError: '' };
  }
  if (!payload || typeof payload !== 'object') {
    return { records: [], apiError: 'Unexpected empty or non-JSON response from eTimeOffice API.' };
  }
  const obj = payload as Record<string, unknown>;
  const errFlag = obj.Error ?? obj.error ?? obj.IsError;
  const msg = String(obj.Msg ?? obj.Message ?? obj.msg ?? obj.message ?? '').trim();

  const listCandidate =
    obj.PunchData ??
    obj.InOutPunchData ??
    obj.punchData ??
    obj.inOutPunchData ??
    obj.Data ??
    obj.data ??
    obj.Records;

  if (errFlag === true || String(errFlag).toLowerCase() === 'true') {
    // eTimeOffice sometimes sets Error:true with "No Data Found" when range has 0 punches
    if (/no\s+(record|data|punch)/i.test(msg)) {
      return { records: [], apiError: '' };
    }
    return { records: [], apiError: msg || 'eTimeOffice API returned an error response.' };
  }
  if (Array.isArray(listCandidate)) {
    return {
      records: listCandidate.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')),
      apiError: '',
    };
  }
  if (msg && /invalid|unauthoriz|denied|fail|error|expired|wrong/i.test(msg)) {
    return { records: [], apiError: msg };
  }
  return { records: [], apiError: '' };
}

function normalizeETimeApiRows(
  rows: Array<Record<string, unknown>>,
  endpoint: 'DownloadPunchData' | 'DownloadInOutPunchData',
  defaultSerial: string
): NormalizedPunchInput[] {
  const out: NormalizedPunchInput[] = [];

  for (const row of rows) {
    const getField = (...keys: string[]): unknown => {
      for (const k of keys) {
        if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') return row[k];
      }
      const lowerMap = new Map<string, unknown>();
      for (const [rk, rv] of Object.entries(row)) {
        lowerMap.set(rk.toLowerCase().replace(/[^a-z0-9]/g, ''), rv);
      }
      for (const k of keys) {
        const val = lowerMap.get(k.toLowerCase().replace(/[^a-z0-9]/g, ''));
        if (val !== undefined && val !== null && String(val).trim() !== '') return val;
      }
      return '';
    };

    const empCode = String(getField('Empcode', 'EmpCode', 'EmployeeCode', 'EmployeeId', 'UserId', 'CardNo')).trim();
    if (!empCode) continue;

    const empName = String(getField('Name', 'EmpName', 'EmployeeName')).trim();
    const serial = String(getField('mcid', 'DeviceSerial', 'SerialNo', 'MachineNo', 'DeviceId')).trim() || defaultSerial;
    const txId = String(getField('Id', 'LogId', 'TransactionId', 'TxId', 'PunchId')).trim();
    const rawJson = JSON.stringify(row);

    const inTime = parseFlexibleTimeOnly(getField('INTime', 'InTime', 'FirstIn', 'PunchIn'));
    const outTime = parseFlexibleTimeOnly(getField('OUTTime', 'OutTime', 'LastOut', 'PunchOut'));

    if (endpoint === 'DownloadInOutPunchData' || (inTime || outTime)) {
      const dateRaw = getField('DateString', 'PunchDate', 'Date', 'AttDate', 'AttendanceDate');
      const parsedDate = parseFlexibleTimestamp(dateRaw);
      if (!parsedDate) continue;
      if (inTime) {
        out.push({
          source_tx_id: txId ? `${txId}:IN` : '',
          source_type: 'cloud_api',
          device_serial: serial,
          device_emp_code: empCode,
          device_emp_name: empName,
          punch_timestamp: `${parsedDate.date} ${inTime}`,
          punch_date: parsedDate.date,
          punch_time: inTime,
          punch_direction: 'IN',
          raw_in_time: inTime,
          raw_out_time: outTime,
          raw_payload_json: rawJson,
        });
      }
      if (outTime && outTime !== inTime) {
        // If outTime < inTime on an overnight record, keep timestamp on next day if clearly overnight
        const outDate = inTime && parseTimeToMinutes(outTime) < parseTimeToMinutes(inTime)
          ? addDaysIso(parsedDate.date, 1)
          : parsedDate.date;
        out.push({
          source_tx_id: txId ? `${txId}:OUT` : '',
          source_type: 'cloud_api',
          device_serial: serial,
          device_emp_code: empCode,
          device_emp_name: empName,
          punch_timestamp: `${outDate} ${outTime}`,
          punch_date: outDate,
          punch_time: outTime,
          punch_direction: 'OUT',
          raw_in_time: inTime,
          raw_out_time: outTime,
          raw_payload_json: rawJson,
        });
      }
      continue;
    }

    // Raw punch mode (DownloadPunchData)
    const punchRaw = getField('PunchDate', 'PunchDateTime', 'DateTime', 'LogDate', 'TimeStamp');
    const parsedTs = parseFlexibleTimestamp(punchRaw);
    if (!parsedTs) continue;
    const dir = normalizeDirection(getField('Direction', 'InOut', 'PunchType', 'M_Flag'));
    out.push({
      source_tx_id: txId,
      source_type: 'cloud_api',
      device_serial: serial,
      device_emp_code: empCode,
      device_emp_name: empName,
      punch_timestamp: parsedTs.timestamp,
      punch_date: parsedTs.date,
      punch_time: parsedTs.time,
      punch_direction: dir,
      raw_in_time: '',
      raw_out_time: '',
      raw_payload_json: rawJson,
    });
  }

  return out;
}

async function fetchFromETimeOfficeCloud(
  cfg: BiometricDeviceConfigRow,
  fromDateIso: string,
  toDateIso: string
): Promise<{
  ok: boolean;
  httpStatus: number;
  punches: NormalizedPunchInput[];
  fetchedCount: number;
  error: string;
}> {
  const urlCheck = validateETimeOfficeApiUrl(cfg.api_base_url);
  if (!urlCheck.ok) {
    return { ok: false, httpStatus: 0, punches: [], fetchedCount: 0, error: urlCheck.error };
  }
  const auth = buildBasicAuthHeader(cfg);
  if (!auth.ok) {
    return {
      ok: false,
      httpStatus: 0,
      punches: [],
      fetchedCount: 0,
      error: `Missing required eTimeOffice API credentials: ${auth.missing.join(', ')}.`,
    };
  }

  const endpoint = cfg.api_endpoint === 'DownloadInOutPunchData' ? 'DownloadInOutPunchData' : 'DownloadPunchData';
  const fromDmy = formatDateToETimeDMY(fromDateIso);
  const toDmy = formatDateToETimeDMY(toDateIso);
  const query =
    endpoint === 'DownloadPunchData'
      ? `Empcode=ALL&FromDate=${encodeURIComponent(`${fromDmy}_00:00`)}&ToDate=${encodeURIComponent(`${toDmy}_23:59`)}`
      : `Empcode=ALL&FromDate=${encodeURIComponent(fromDmy)}&ToDate=${encodeURIComponent(toDmy)}`;

  const fullUrl = `${urlCheck.normalized}/${endpoint}?${query}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(fullUrl, {
      method: 'GET',
      headers: {
        Authorization: auth.header,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const httpStatus = response.status;
    const rawText = await response.text();
    if (!response.ok) {
      const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 220);
      return {
        ok: false,
        httpStatus,
        punches: [],
        fetchedCount: 0,
        error: `eTimeOffice API returned HTTP ${httpStatus}${snippet ? `: ${snippet}` : ''}`,
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        httpStatus,
        punches: [],
        fetchedCount: 0,
        error: 'eTimeOffice API returned a non-JSON response. Verify API URL and account permissions.',
      };
    }

    const { records, apiError } = extractETimeRecords(parsedJson);
    if (apiError) {
      return { ok: false, httpStatus, punches: [], fetchedCount: 0, error: apiError };
    }

    const punches = normalizeETimeApiRows(records, endpoint, cfg.device_serial);
    return {
      ok: true,
      httpStatus,
      punches,
      fetchedCount: records.length,
      error: '',
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Connection to eTimeOffice Cloud API timed out after 8 seconds.'
        : err instanceof Error
        ? `Network error contacting eTimeOffice Cloud API: ${err.message}`
        : 'Unknown network error contacting eTimeOffice Cloud API.';
    return { ok: false, httpStatus: 0, punches: [], fetchedCount: 0, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export function ingestRawPunches(
  punches: NormalizedPunchInput[],
  syncLogId: number | null,
  importedBy: number | null
): {
  inserted: number;
  duplicates: number;
  unmappedCodes: string[];
} {
  const mappingRows = db
    .prepare(`SELECT LOWER(TRIM(device_emp_code)) as emp_key, worker_id FROM biometric_employee_mappings WHERE is_active = 1`)
    .all() as Array<{ emp_key: string; worker_id: number }>;
  const mapByEmp = new Map<string, number>();
  for (const r of mappingRows) mapByEmp.set(r.emp_key, Number(r.worker_id));

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO biometric_raw_punches (
      dedup_key, source_tx_id, source_type, device_serial,
      device_emp_code, device_emp_name, worker_id,
      punch_timestamp, punch_date, punch_time, punch_direction,
      raw_in_time, raw_out_time, raw_payload_json, sync_log_id, imported_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let inserted = 0;
  let duplicates = 0;
  const unmappedSet = new Set<string>();
  let latestPunch: LatestPunchSummary | null = null;
  let latestDate = '';
  let latestSourceType = '';

  const runTx = db.transaction(() => {
    for (const p of punches) {
      const empClean = p.device_emp_code.trim();
      if (!empClean || !p.punch_timestamp || !p.punch_date) continue;
      const mappedWorkerId = mapByEmp.get(empClean.toLowerCase()) ?? null;
      if (!mappedWorkerId) unmappedSet.add(empClean);

      const dedupKey = buildPunchDedupKey({
        source_tx_id: p.source_tx_id,
        device_serial: p.device_serial,
        device_emp_code: empClean,
        punch_timestamp: p.punch_timestamp,
        punch_direction: p.punch_direction,
        raw_in_time: p.raw_in_time,
        raw_out_time: p.raw_out_time,
      });

      const cooldownCheck = checkPunchCooldownStatus({
        workerId: mappedWorkerId,
        deviceEmpCode: empClean,
        candidateTimestamp: p.punch_timestamp,
      });

      const info = insertStmt.run(
        dedupKey,
        p.source_tx_id,
        p.source_type,
        p.device_serial,
        empClean,
        p.device_emp_name,
        mappedWorkerId,
        p.punch_timestamp,
        p.punch_date,
        p.punch_time,
        p.punch_direction,
        p.raw_in_time,
        p.raw_out_time,
        p.raw_payload_json,
        syncLogId,
        importedBy
      );

      if (info.changes > 0) {
        inserted += 1;
        if (!latestDate || p.punch_date > latestDate) latestDate = p.punch_date;
        latestSourceType = p.source_type;
        if (!cooldownCheck.withinCooldown) {
          latestPunch = {
            person_name: p.device_emp_name || empClean,
            person_code: empClean,
            punch_time: p.punch_time,
            direction: p.punch_direction || 'PUNCH',
            source: p.source_type === 'excel_csv' ? 'Imported File' : 'Biometric Machine',
          };
        }
      } else {
        duplicates += 1;
      }
    }
  });
  runTx();

  if (inserted > 0) {
    broadcastPunchingUpdate({
      reason: latestSourceType === 'excel_csv' ? 'excel_import' : 'cloud_sync',
      punch_date: latestDate || getIstTodayIso(),
      inserted_count: inserted,
      latest_punch: latestPunch,
    });
  }

  return {
    inserted,
    duplicates,
    unmappedCodes: Array.from(unmappedSet).sort(),
  };
}

export function calculateDailyAttendanceFromRawPunches(
  fromDateIso: string,
  toDateIso: string,
  cfg: BiometricDeviceConfigRow
): CalculatedDailyAttendance[] {
  const defaultShiftStartMin = parseTimeToMinutes(cfg.shift_start || '09:00');
  const defaultShiftEndMin = parseTimeToMinutes(cfg.shift_end || '18:00');
  const defaultIsOvernight = Boolean(cfg.is_overnight_shift === 1 || defaultShiftEndMin <= defaultShiftStartMin);

  // Always pull one extra day after toDateIso so any worker assigned an Overnight Shift in Shift Master pairs cleanly
  const queryToDate = addDaysIso(toDateIso, 1);

  const rawRows = db
    .prepare(
      `SELECT rp.*,
              COALESCE(m.worker_id, rp.worker_id) as resolved_worker_id,
              w.name as worker_name, w.staff_code, w.location_id, w.contract_id,
              l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number
       FROM biometric_raw_punches rp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(rp.device_emp_code)) AND m.is_active = 1
       LEFT JOIN workers w ON w.id = COALESCE(m.worker_id, rp.worker_id)
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE rp.punch_date >= ? AND rp.punch_date <= ?
       ORDER BY rp.device_emp_code ASC, rp.punch_timestamp ASC`
    )
    .all(fromDateIso, queryToDate) as Array<{
      id: number;
      device_emp_code: string;
      device_emp_name: string;
      resolved_worker_id: number | null;
      worker_name: string | null;
      staff_code: string | null;
      location_id: number | null;
      location_name: string | null;
      contract_id: number | null;
      work_order_number: string | null;
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
      punch_direction: string;
    }>;

  // Also load Admin Manual Punches (kept separately from immutable biometric_raw_punches)
  const manualRows = db
    .prepare(
      `SELECT mp.id,
              COALESCE(
                NULLIF(TRIM(mp.device_emp_code), ''),
                (SELECT m2.device_emp_code FROM biometric_employee_mappings m2 WHERE m2.worker_id = mp.worker_id AND m2.is_active = 1 ORDER BY m2.id DESC LIMIT 1),
                CASE WHEN mp.worker_id IS NOT NULL THEN 'W-' || mp.worker_id ELSE '' END
              ) as device_emp_code,
              COALESCE(NULLIF(TRIM(mp.worker_name), ''), w.name, '') as device_emp_name,
              COALESCE(m.worker_id, mp.worker_id) as resolved_worker_id,
              w.name as worker_name, w.staff_code,
              COALESCE(mp.location_id, w.location_id) as location_id,
              l.name as location_name,
              COALESCE(mp.contract_id, w.contract_id) as contract_id,
              COALESCE(c.work_order_number, '') as work_order_number,
              mp.punch_timestamp, mp.punch_date, mp.punch_time, mp.punch_direction,
              mp.reason, mp.created_by_name, mp.created_at
       FROM biometric_manual_punches mp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(mp.device_emp_code))
         AND TRIM(COALESCE(mp.device_emp_code, '')) != ''
         AND m.is_active = 1
       LEFT JOIN workers w ON w.id = COALESCE(m.worker_id, mp.worker_id) AND w.is_deleted = 0
       LEFT JOIN locations l ON l.id = COALESCE(mp.location_id, w.location_id)
       LEFT JOIN contracts c ON c.id = COALESCE(mp.contract_id, w.contract_id)
       WHERE mp.is_active = 1
         AND mp.punch_date >= ? AND mp.punch_date <= ?
       ORDER BY mp.punch_timestamp ASC, mp.id ASC`
    )
    .all(fromDateIso, queryToDate) as Array<{
      id: number;
      device_emp_code: string;
      device_emp_name: string;
      resolved_worker_id: number | null;
      worker_name: string | null;
      staff_code: string | null;
      location_id: number | null;
      location_name: string | null;
      contract_id: number | null;
      work_order_number: string | null;
      punch_timestamp: string;
      punch_date: string;
      punch_time: string;
      punch_direction: 'IN' | 'OUT';
      reason: string;
      created_by_name: string;
      created_at: string;
    }>;

  // Cache per-worker effective Shift Master + Policy Master rules
  const workerRulesCache = new Map<number, ReturnType<typeof resolveEffectiveWorkerRules>>();
  const getRulesForRow = (workerId: number | null) => {
    if (workerId && workerId > 0) {
      let cached = workerRulesCache.get(workerId);
      if (!cached) {
        cached = resolveEffectiveWorkerRules(workerId);
        workerRulesCache.set(workerId, cached);
      }
      return cached;
    }
    return {
      shift_id: null,
      shift_name: `Device Shift (${cfg.shift_start} - ${cfg.shift_end})`,
      start_time: cfg.shift_start || '09:00',
      end_time: cfg.shift_end || '18:00',
      is_overnight: defaultIsOvernight,
      grace_minutes: Math.max(0, Number(cfg.grace_minutes || 0)),
      early_exit_grace_minutes: 15,
      half_day_hours: Math.max(0.5, Number(cfg.half_day_hours || 4)),
      full_day_hours: Math.max(1, Number(cfg.full_day_hours || 7.5)),
      overtime_after_hours: Math.max(1, Number(cfg.overtime_after_hours || 8)),
      policy_id: null,
      policy_name: 'Device Default Policy',
      missing_punch_rule: cfg.missing_punch_rule || 'half_day',
      weekly_off_day: 'Sunday',
      overtime_allowed: true,
      min_overtime_minutes: 0,
      auto_post_status: cfg.post_approval_status === 'Submitted' ? ('Submitted' as const) : ('Draft' as const),
      selfie_punch_enabled: true,
      biometric_enabled: true,
      auto_attendance_enabled: true,
      require_selfie_gps: false,
    };
  };

  // Group punches by (empCode, shiftDate) using each worker's OWN Shift Master overnight rule
  const grouped = new Map<
    string,
    {
      shiftDate: string;
      empCode: string;
      empName: string;
      workerId: number | null;
      workerName: string;
      staffCode: string;
      locationId: number | null;
      locationName: string;
      contractId: number | null;
      workOrderNumber: string;
      punches: Array<{ ts: string; date: string; time: string; ms: number; dir: string }>;
      manualPunches: ManualPunchSummary[];
    }
  >();

  for (const r of rawRows) {
    const resolvedWid = r.resolved_worker_id ? Number(r.resolved_worker_id) : null;
    const rules = getRulesForRow(resolvedWid);
    const shiftEndMin = parseTimeToMinutes(rules.end_time);
    const overnightMorningCutoffMin = Math.min(14 * 60, shiftEndMin + 240);

    const timeMin = parseTimeToMinutes(r.punch_time);
    let shiftDate = r.punch_date;
    if (rules.is_overnight && timeMin < overnightMorningCutoffMin) {
      shiftDate = addDaysIso(r.punch_date, -1);
    }
    if (shiftDate < fromDateIso || shiftDate > toDateIso) continue;

    const ms = Date.parse(r.punch_timestamp.replace(' ', 'T') + 'Z');
    if (Number.isNaN(ms)) continue;

    const key = `${r.device_emp_code.toUpperCase()}|${shiftDate}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        shiftDate,
        empCode: r.device_emp_code,
        empName: r.device_emp_name || '',
        workerId: resolvedWid,
        workerName: r.worker_name || '',
        staffCode: r.staff_code || '',
        locationId: r.location_id ? Number(r.location_id) : null,
        locationName: r.location_name || '',
        contractId: r.contract_id ? Number(r.contract_id) : null,
        workOrderNumber: r.work_order_number || '',
        punches: [],
        manualPunches: [],
      };
      grouped.set(key, entry);
    }
    if (!entry.empName && r.device_emp_name) entry.empName = r.device_emp_name;
    entry.punches.push({ ts: r.punch_timestamp, date: r.punch_date, time: r.punch_time, ms, dir: r.punch_direction });
  }

  for (const mp of manualRows) {
    if (!mp.device_emp_code) continue;
    const resolvedWid = mp.resolved_worker_id ? Number(mp.resolved_worker_id) : null;
    const rules = getRulesForRow(resolvedWid);
    const shiftEndMin = parseTimeToMinutes(rules.end_time);
    const overnightMorningCutoffMin = Math.min(14 * 60, shiftEndMin + 240);

    const timeMin = parseTimeToMinutes(mp.punch_time);
    let shiftDate = mp.punch_date;
    if (rules.is_overnight && mp.punch_direction === 'OUT' && timeMin < overnightMorningCutoffMin) {
      shiftDate = addDaysIso(mp.punch_date, -1);
    }
    if (shiftDate < fromDateIso || shiftDate > toDateIso) continue;

    const ms = Date.parse(mp.punch_timestamp.replace(' ', 'T') + 'Z');
    if (Number.isNaN(ms)) continue;

    const key = `${mp.device_emp_code.toUpperCase()}|${shiftDate}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        shiftDate,
        empCode: mp.device_emp_code,
        empName: mp.device_emp_name || '',
        workerId: resolvedWid,
        workerName: mp.worker_name || '',
        staffCode: mp.staff_code || '',
        locationId: mp.location_id ? Number(mp.location_id) : null,
        locationName: mp.location_name || '',
        contractId: mp.contract_id ? Number(mp.contract_id) : null,
        workOrderNumber: mp.work_order_number || '',
        punches: [],
        manualPunches: [],
      };
      grouped.set(key, entry);
    }
    if (!entry.empName && mp.device_emp_name) entry.empName = mp.device_emp_name;
    entry.punches.push({ ts: mp.punch_timestamp, date: mp.punch_date, time: mp.punch_time, ms, dir: mp.punch_direction });
    entry.manualPunches.push({
      id: mp.id,
      punch_date: mp.punch_date,
      punch_time: mp.punch_time.slice(0, 5),
      punch_direction: mp.punch_direction,
      reason: mp.reason || '',
      created_by_name: mp.created_by_name || 'Admin',
      created_at: mp.created_at || '',
    });
  }

  // Load existing attendance approval status for mapped workers in date range
  const existingAttRows = db
    .prepare(
      `SELECT worker_id, attendance_date, approval_status, is_approved
       FROM attendance
       WHERE attendance_date >= ? AND attendance_date <= ?`
    )
    .all(fromDateIso, toDateIso) as Array<{
      worker_id: number;
      attendance_date: string;
      approval_status: string;
      is_approved: number;
    }>;
  const existingAttMap = new Map<string, string>();
  for (const er of existingAttRows) {
    const st = er.is_approved === 1 ? 'Approved' : er.approval_status || 'Draft';
    existingAttMap.set(`${er.worker_id}|${er.attendance_date}`, st);
  }

  const results: CalculatedDailyAttendance[] = [];

  const cooldownMinutes = clampPunchCooldownMinutes(
    cfg.punch_cooldown_minutes ?? getPunchCooldownMinutes(),
    DEFAULT_PUNCH_COOLDOWN_MINUTES
  );

  for (const g of grouped.values()) {
    const rules = getRulesForRow(g.workerId);
    const shiftStartMin = parseTimeToMinutes(rules.start_time);
    const grace = Math.max(0, Number(rules.grace_minutes || 0));
    const halfHrs = Math.max(0.5, Number(rules.half_day_hours || 4));
    const fullHrs = Math.max(halfHrs, Number(rules.full_day_hours || 7.5));
    const otAfterHrs = Math.max(fullHrs, Number(rules.overtime_after_hours || 8));

    const { accepted: countedPunches, ignored: ignoredCooldownPunches } = filterPunchesByCooldown(g.punches, cooldownMinutes);
    const totalPunches = countedPunches.length;
    if (totalPunches === 0) continue;
    const first = countedPunches[0];
    const last = countedPunches[totalPunches - 1];

    const firstIn = first.time.slice(0, 5);
    const spanNextDay = last.date > g.shiftDate;
    const lastOut = totalPunches > 1 ? `${last.time.slice(0, 5)}${spanNextDay ? ' (+1d)' : ''}` : '';

    // Compute late minutes relative to worker's assigned Shift Master start time
    const shiftStartMs = Date.parse(`${g.shiftDate}T${pad2(Math.floor(shiftStartMin / 60))}:${pad2(shiftStartMin % 60)}:00Z`);
    const diffAfterStartMin = Math.round((first.ms - shiftStartMs) / 60000);
    const lateMinutes = diffAfterStartMin > grace ? diffAfterStartMin : 0;

    const durationHours = totalPunches > 1 ? Math.max(0, (last.ms - first.ms) / 3600000) : 0;
    const missingPunch = totalPunches < 2 || durationHours < 0.05;

    let status: 'Present' | 'Half-Day' | 'Absent' = 'Present';
    let workingHours = Math.round(durationHours * 100) / 100;
    let overtimeHours = 0;
    const notes: string[] = [];

    if (missingPunch) {
      if (rules.missing_punch_rule === 'present_review') {
        status = 'Present';
        workingHours = fullHrs;
        notes.push('Single/missing punch — marked Present (Review Required)');
      } else if (rules.missing_punch_rule === 'absent_review') {
        status = 'Absent';
        workingHours = 0;
        notes.push('Single/missing punch — marked Absent (Review Required)');
      } else {
        status = 'Half-Day';
        workingHours = halfHrs;
        notes.push('Single/missing punch — marked Half-Day per policy');
      }
    } else {
      if (workingHours >= fullHrs) {
        status = 'Present';
      } else if (workingHours >= halfHrs) {
        status = 'Half-Day';
      } else {
        status = 'Absent';
      }
      if (rules.overtime_allowed && workingHours > otAfterHrs) {
        const extraMin = Math.round((workingHours - otAfterHrs) * 60);
        if (extraMin >= rules.min_overtime_minutes) {
          overtimeHours = Math.round((workingHours - otAfterHrs) * 100) / 100;
        }
      }
    }

    if (lateMinutes > 0) {
      notes.push(`Late by ${lateMinutes}m (grace ${grace}m)`);
    }
    if (rules.is_overnight && spanNextDay) {
      notes.push('Overnight shift');
    }
    if (g.manualPunches.length > 0) {
      notes.push(`Admin punch (${g.manualPunches.map((mp) => `${mp.punch_direction} ${mp.punch_time}`).join(', ')})`);
    }
    if (ignoredCooldownPunches.length > 0) {
      notes.push(`${ignoredCooldownPunches.length} repeat punch(es) within ${cooldownMinutes}m not counted`);
    }

    const existingApproval = g.workerId ? existingAttMap.get(`${g.workerId}|${g.shiftDate}`) || '' : '';

    results.push({
      attendance_date: g.shiftDate,
      device_emp_code: g.empCode,
      device_emp_name: g.empName,
      worker_id: g.workerId,
      worker_name: g.workerName,
      staff_code: g.staffCode,
      location_id: g.locationId,
      location_name: g.locationName,
      contract_id: g.contractId,
      work_order_number: g.workOrderNumber,
      first_in: firstIn,
      last_out: lastOut,
      total_punches: totalPunches,
      working_hours: workingHours,
      overtime_hours: overtimeHours,
      late_minutes: lateMinutes,
      status,
      missing_punch: missingPunch,
      is_overnight: rules.is_overnight && spanNextDay,
      shift_name: rules.shift_name,
      policy_name: rules.policy_name,
      auto_post_status: rules.auto_post_status,
      biometric_enabled: rules.biometric_enabled,
      note: notes.join(' · '),
      existing_approval_status: existingApproval,
      manual_punch_count: g.manualPunches.length,
      manual_punches: g.manualPunches,
      ignored_repeat_punches: ignoredCooldownPunches.length,
    });
  }

  results.sort((a, b) => b.attendance_date.localeCompare(a.attendance_date) || a.device_emp_code.localeCompare(b.device_emp_code));
  return results;
}

export function postCalculatedToAttendanceRegister(
  calculated: CalculatedDailyAttendance[],
  cfg: BiometricDeviceConfigRow,
  actorUserId: number | null
): {
  posted: number;
  skippedApproved: number;
  skippedUnmapped: number;
  skippedNoLocation: number;
} {
  let posted = 0;
  let skippedApproved = 0;
  let skippedUnmapped = 0;
  let skippedNoLocation = 0;

  const nowIso = new Date().toISOString();

  const workerStmt = db.prepare(
    `SELECT w.id, w.location_id, w.contract_id, w.daily_wage,
            COALESCE(c.work_order_number, '') as work_order_number
     FROM workers w
     LEFT JOIN contracts c ON c.id = w.contract_id
     WHERE w.id = ?`
  );
  const manualAssignStmt = db.prepare(
    `SELECT location_id, contract_id, work_order_number
     FROM biometric_attendance_assignments
     WHERE attendance_date = ?
       AND (LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?)) OR worker_id = ?)
     ORDER BY updated_at DESC
     LIMIT 1`
  );
  const existingStmt = db.prepare(
    `SELECT id, approval_status, is_approved FROM attendance WHERE worker_id = ? AND attendance_date = ?`
  );
  const upsertStmt = db.prepare(
    `INSERT INTO attendance (
      worker_id, location_id, contract_id, work_order_number, attendance_date,
      status, working_hours, overtime_hours, punch_reference,
      first_in, last_out, total_punches, late_minutes, attendance_source, shift_name,
      wage_snapshot, marked_by, remarks,
      is_approved, approval_status, submitted_by, submitted_at, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Biometric', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    ON CONFLICT(worker_id, attendance_date) DO UPDATE SET
      location_id = CASE WHEN ? = 1 THEN excluded.location_id ELSE attendance.location_id END,
      contract_id = CASE WHEN ? = 1 THEN excluded.contract_id ELSE attendance.contract_id END,
      work_order_number = CASE WHEN ? = 1 THEN excluded.work_order_number ELSE attendance.work_order_number END,
      status = excluded.status,
      working_hours = excluded.working_hours,
      overtime_hours = excluded.overtime_hours,
      punch_reference = excluded.punch_reference,
      first_in = excluded.first_in,
      last_out = excluded.last_out,
      total_punches = excluded.total_punches,
      late_minutes = excluded.late_minutes,
      attendance_source = 'Biometric',
      shift_name = excluded.shift_name,
      remarks = excluded.remarks,
      approval_status = excluded.approval_status,
      submitted_by = COALESCE(excluded.submitted_by, attendance.submitted_by),
      submitted_at = COALESCE(excluded.submitted_at, attendance.submitted_at),
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
    WHERE attendance.is_approved = 0 AND attendance.approval_status != 'Approved'`
  );

  const runTx = db.transaction(() => {
    for (const row of calculated) {
      if (!row.worker_id) {
        skippedUnmapped += 1;
        continue;
      }
      if (!row.biometric_enabled) {
        continue;
      }
      const w = workerStmt.get(row.worker_id) as
        | { id: number; location_id: number | null; contract_id: number | null; daily_wage: number; work_order_number: string }
        | undefined;
      const manualAssign = manualAssignStmt.get(row.attendance_date, row.device_emp_code, row.worker_id) as
        | { location_id: number; contract_id: number | null; work_order_number: string }
        | undefined;
      const hasManual = manualAssign ? 1 : 0;
      const effectiveLocId = manualAssign?.location_id ?? w?.location_id ?? null;
      const effectiveContractId = manualAssign ? manualAssign.contract_id : (w?.contract_id ?? null);
      const effectiveWoNumber = manualAssign ? (manualAssign.work_order_number || '') : (w?.work_order_number || '');

      if (!w || !effectiveLocId) {
        skippedNoLocation += 1;
        continue;
      }

      const existing = existingStmt.get(w.id, row.attendance_date) as
        | { id: number; approval_status: string; is_approved: number }
        | undefined;
      if (existing && (existing.is_approved === 1 || existing.approval_status === 'Approved')) {
        skippedApproved += 1;
        continue;
      }

      const targetApprovalStatus = row.auto_post_status === 'Submitted' ? 'Submitted' : 'Draft';

      const remarksParts = [
        `Biometric (${cfg.device_model} #${cfg.device_number} · ${row.shift_name})`,
        row.first_in ? `In ${row.first_in}` : '',
        row.last_out ? `Out ${row.last_out}` : '',
        `${row.total_punches} punch${row.total_punches === 1 ? '' : 'es'}`,
        row.note,
      ].filter(Boolean);

      const info = upsertStmt.run(
        w.id,
        effectiveLocId,
        effectiveContractId,
        effectiveWoNumber,
        row.attendance_date,
        row.status,
        row.working_hours,
        row.overtime_hours,
        `BIO:${row.device_emp_code}`,
        row.first_in,
        row.last_out,
        row.total_punches,
        row.late_minutes,
        row.shift_name,
        Number(w.daily_wage || 0),
        actorUserId,
        remarksParts.join(' · '),
        targetApprovalStatus,
        targetApprovalStatus === 'Submitted' ? actorUserId : null,
        targetApprovalStatus === 'Submitted' ? nowIso : null,
        actorUserId,
        nowIso,
        hasManual,
        hasManual,
        hasManual
      );
      if (info.changes > 0) posted += 1;
    }
  });

  runTx();
  return { posted, skippedApproved, skippedUnmapped, skippedNoLocation };
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

async function parseSpreadsheetToGrid(buffer: Buffer, filename: string): Promise<unknown[][]> {
  const ext = filename.toLowerCase().split('.').pop() || '';
  if (ext === 'csv') {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map(parseCsvLine);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const grid: unknown[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals: unknown[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      let v: unknown = cell.value;
      if (v && typeof v === 'object' && 'result' in (v as Record<string, unknown>)) {
        v = (v as { result: unknown }).result;
      } else if (v && typeof v === 'object' && 'text' in (v as Record<string, unknown>)) {
        v = (v as { text: unknown }).text;
      }
      vals[colNumber - 1] = v ?? '';
    });
    if (vals.some((c) => String(c ?? '').trim() !== '')) {
      grid.push(vals);
    }
  });
  return grid;
}

export function extractPunchesFromSpreadsheetGrid(
  grid: unknown[][],
  defaultSerial: string
): { punches: NormalizedPunchInput[]; skippedRows: number; detectedMode: 'raw_punches' | 'in_out_summary' } {
  if (grid.length === 0) return { punches: [], skippedRows: 0, detectedMode: 'raw_punches' };

  // Locate header row (first row among top 15 containing an employee code column + date/punch column)
  let headerIdx = -1;
  const colIndex: Record<string, number> = {};

  const normHdr = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

  const matchCol = (h: string): string | null => {
    if (['empcode', 'employeecode', 'empid', 'employeeid', 'userid', 'biometricid', 'cardno', 'enrollid', 'badgeid'].includes(h)) return 'empCode';
    if (['name', 'empname', 'employeename', 'workername', 'staffname'].includes(h)) return 'empName';
    if (['punchdate', 'punchdatetime', 'datetime', 'logdate', 'logdatetime', 'timestamp', 'punchtimestamp'].includes(h)) return 'punchDateTime';
    if (['date', 'datestring', 'attdate', 'attendancedate', 'workdate'].includes(h)) return 'date';
    if (['time', 'punchtime', 'logtime'].includes(h)) return 'time';
    if (['intime', 'firstin', 'punchin', 'in', 'checkin'].includes(h)) return 'inTime';
    if (['outtime', 'lastout', 'punchout', 'out', 'checkout'].includes(h)) return 'outTime';
    if (['direction', 'inout', 'punchtype', 'mflag', 'mode'].includes(h)) return 'direction';
    if (['serial', 'serialno', 'deviceserial', 'mcid', 'deviceno', 'machineno', 'device'].includes(h)) return 'serial';
    if (['txid', 'transactionid', 'logid', 'punchid', 'id'].includes(h)) return 'txId';
    return null;
  };

  for (let i = 0; i < Math.min(15, grid.length); i++) {
    const row = grid[i];
    const found: Record<string, number> = {};
    for (let c = 0; c < row.length; c++) {
      const role = matchCol(normHdr(row[c]));
      if (role && found[role] === undefined) found[role] = c;
    }
    if (found.empCode !== undefined && (found.punchDateTime !== undefined || found.date !== undefined || found.inTime !== undefined)) {
      headerIdx = i;
      Object.assign(colIndex, found);
      break;
    }
  }

  if (headerIdx < 0) {
    throw new Error(
      'Could not detect eTimeOffice columns. Expected header row with Empcode/Employee ID and Date / PunchDate (plus optional InTime/OutTime or PunchTime).'
    );
  }

  const isInOutMode = colIndex.inTime !== undefined || colIndex.outTime !== undefined;
  const punches: NormalizedPunchInput[] = [];
  let skippedRows = 0;

  for (let i = headerIdx + 1; i < grid.length; i++) {
    const row = grid[i];
    const empCode = String(row[colIndex.empCode] ?? '').trim();
    if (!empCode || /^(total|summary|grand total)$/i.test(empCode)) {
      skippedRows += 1;
      continue;
    }
    const empName = colIndex.empName !== undefined ? String(row[colIndex.empName] ?? '').trim() : '';
    const serial =
      (colIndex.serial !== undefined ? String(row[colIndex.serial] ?? '').trim() : '') || defaultSerial;
    const txId = colIndex.txId !== undefined ? String(row[colIndex.txId] ?? '').trim() : '';
    const rawJson = JSON.stringify(row);

    if (isInOutMode) {
      const dateRaw =
        colIndex.date !== undefined ? row[colIndex.date] : colIndex.punchDateTime !== undefined ? row[colIndex.punchDateTime] : '';
      const parsedDate = parseFlexibleTimestamp(dateRaw);
      const inT = colIndex.inTime !== undefined ? parseFlexibleTimeOnly(row[colIndex.inTime]) : '';
      const outT = colIndex.outTime !== undefined ? parseFlexibleTimeOnly(row[colIndex.outTime]) : '';
      if (!parsedDate || (!inT && !outT)) {
        skippedRows += 1;
        continue;
      }
      if (inT) {
        punches.push({
          source_tx_id: txId ? `${txId}:IN` : '',
          source_type: 'excel_csv',
          device_serial: serial,
          device_emp_code: empCode,
          device_emp_name: empName,
          punch_timestamp: `${parsedDate.date} ${inT}`,
          punch_date: parsedDate.date,
          punch_time: inT,
          punch_direction: 'IN',
          raw_in_time: inT,
          raw_out_time: outT,
          raw_payload_json: rawJson,
        });
      }
      if (outT && outT !== inT) {
        const outDate = inT && parseTimeToMinutes(outT) < parseTimeToMinutes(inT)
          ? addDaysIso(parsedDate.date, 1)
          : parsedDate.date;
        punches.push({
          source_tx_id: txId ? `${txId}:OUT` : '',
          source_type: 'excel_csv',
          device_serial: serial,
          device_emp_code: empCode,
          device_emp_name: empName,
          punch_timestamp: `${outDate} ${outT}`,
          punch_date: outDate,
          punch_time: outT,
          punch_direction: 'OUT',
          raw_in_time: inT,
          raw_out_time: outT,
          raw_payload_json: rawJson,
        });
      }
      continue;
    }

    // Raw timestamp punch row
    const dtVal = colIndex.punchDateTime !== undefined ? row[colIndex.punchDateTime] : row[colIndex.date];
    const timeVal = colIndex.time !== undefined ? row[colIndex.time] : '';
    let parsedTs = parseFlexibleTimestamp(dtVal);
    if (parsedTs && timeVal) {
      const tOnly = parseFlexibleTimeOnly(timeVal);
      if (tOnly) {
        parsedTs = { date: parsedTs.date, time: tOnly, timestamp: `${parsedTs.date} ${tOnly}` };
      }
    }
    if (!parsedTs) {
      skippedRows += 1;
      continue;
    }
    const dir = colIndex.direction !== undefined ? normalizeDirection(row[colIndex.direction]) : '';
    punches.push({
      source_tx_id: txId,
      source_type: 'excel_csv',
      device_serial: serial,
      device_emp_code: empCode,
      device_emp_name: empName,
      punch_timestamp: parsedTs.timestamp,
      punch_date: parsedTs.date,
      punch_time: parsedTs.time,
      punch_direction: dir,
      raw_in_time: '',
      raw_out_time: '',
      raw_payload_json: rawJson,
    });
  }

  return {
    punches,
    skippedRows,
    detectedMode: isInOutMode ? 'in_out_summary' : 'raw_punches',
  };
}

function recordSyncLog(params: {
  sync_type: 'test_connection' | 'manual_sync' | 'auto_sync' | 'excel_csv_import' | 'recalculate_post';
  status: 'success' | 'partial' | 'failed' | 'not_configured';
  from_date?: string;
  to_date?: string;
  fetched_count?: number;
  inserted_punches?: number;
  duplicate_punches?: number;
  calculated_days?: number;
  posted_attendance?: number;
  skipped_approved?: number;
  unmapped_emp_codes?: string[];
  error_message?: string;
  http_status?: number | null;
  triggered_by?: number | null;
  triggered_by_name?: string;
  started_at?: string;
}): number {
  const nowIso = new Date().toISOString();
  const res = db
    .prepare(
      `INSERT INTO biometric_sync_logs (
        sync_type, status, from_date, to_date,
        fetched_count, inserted_punches, duplicate_punches,
        calculated_days, posted_attendance, skipped_approved,
        unmapped_emp_codes_json, error_message, http_status,
        triggered_by, triggered_by_name, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.sync_type,
      params.status,
      params.from_date || '',
      params.to_date || '',
      params.fetched_count || 0,
      params.inserted_punches || 0,
      params.duplicate_punches || 0,
      params.calculated_days || 0,
      params.posted_attendance || 0,
      params.skipped_approved || 0,
      JSON.stringify(params.unmapped_emp_codes || []),
      params.error_message || '',
      params.http_status ?? null,
      params.triggered_by ?? null,
      params.triggered_by_name || '',
      params.started_at || nowIso,
      nowIso
    );
  return Number(res.lastInsertRowid);
}

export async function executeCloudSync(options: {
  syncType: 'manual_sync' | 'auto_sync';
  fromDate: string;
  toDate: string;
  postToAttendance: boolean;
  actorUserId: number | null;
  actorName: string;
}) {
  const startedAt = new Date().toISOString();
  const cfg = getDeviceConfigRow();
  const authCheck = buildBasicAuthHeader(cfg);

  if (!authCheck.ok) {
    const errMsg = `Cannot sync: missing eTimeOffice Cloud API credentials (${authCheck.missing.join(', ')}). Configure API credentials or use the Excel/CSV Import Fallback.`;
    db.prepare(
      `UPDATE biometric_device_configs
       SET connection_status = 'not_configured', last_error = ?, updated_at = datetime('now')
       WHERE id = 1`
    ).run(errMsg);
    const logId = recordSyncLog({
      sync_type: options.syncType,
      status: 'not_configured',
      from_date: options.fromDate,
      to_date: options.toDate,
      error_message: errMsg,
      triggered_by: options.actorUserId,
      triggered_by_name: options.actorName,
      started_at: startedAt,
    });
    return {
      ok: false,
      status: 'not_configured' as const,
      missing_credentials: authCheck.missing,
      error: errMsg,
      log_id: logId,
    };
  }

  const fetched = await fetchFromETimeOfficeCloud(cfg, options.fromDate, options.toDate);
  if (!fetched.ok) {
    db.prepare(
      `UPDATE biometric_device_configs
       SET connection_status = 'error', last_error = ?, last_tested_at = ?, updated_at = datetime('now')
       WHERE id = 1`
    ).run(fetched.error, new Date().toISOString());
    const logId = recordSyncLog({
      sync_type: options.syncType,
      status: 'failed',
      from_date: options.fromDate,
      to_date: options.toDate,
      error_message: fetched.error,
      http_status: fetched.httpStatus || null,
      triggered_by: options.actorUserId,
      triggered_by_name: options.actorName,
      started_at: startedAt,
    });
    return {
      ok: false,
      status: 'failed' as const,
      http_status: fetched.httpStatus,
      error: fetched.error,
      log_id: logId,
    };
  }

  const logId = recordSyncLog({
    sync_type: options.syncType,
    status: 'success',
    from_date: options.fromDate,
    to_date: options.toDate,
    fetched_count: fetched.fetchedCount,
    http_status: fetched.httpStatus,
    triggered_by: options.actorUserId,
    triggered_by_name: options.actorName,
    started_at: startedAt,
  });

  const ingested = ingestRawPunches(fetched.punches, logId, options.actorUserId);
  const calculated = calculateDailyAttendanceFromRawPunches(options.fromDate, options.toDate, cfg);
  const postStats = options.postToAttendance
    ? postCalculatedToAttendanceRegister(calculated, cfg, options.actorUserId)
    : { posted: 0, skippedApproved: 0, skippedUnmapped: 0, skippedNoLocation: 0 };

  const status: 'success' | 'partial' = ingested.unmappedCodes.length > 0 ? 'partial' : 'success';
  const nowIso = new Date().toISOString();

  db.prepare(
    `UPDATE biometric_sync_logs
     SET status = ?, inserted_punches = ?, duplicate_punches = ?,
         calculated_days = ?, posted_attendance = ?, skipped_approved = ?,
         unmapped_emp_codes_json = ?, completed_at = ?
     WHERE id = ?`
  ).run(
    status,
    ingested.inserted,
    ingested.duplicates,
    calculated.length,
    postStats.posted,
    postStats.skippedApproved,
    JSON.stringify(ingested.unmappedCodes),
    nowIso,
    logId
  );

  db.prepare(
    `UPDATE biometric_device_configs
     SET connection_status = 'connected', last_tested_at = ?, last_sync_at = ?, last_error = '', updated_at = datetime('now')
     WHERE id = 1`
  ).run(nowIso, nowIso);

  return {
    ok: true,
    status,
    log_id: logId,
    fetched_count: fetched.fetchedCount,
    inserted_punches: ingested.inserted,
    duplicate_punches: ingested.duplicates,
    calculated_days: calculated.length,
    posted_attendance: postStats.posted,
    skipped_approved: postStats.skippedApproved,
    unmapped_emp_codes: ingested.unmappedCodes,
  };
}

// ---------------------------------------------------------------------------
// Routes — ALL strictly Admin-only (requireAuth + requireRole('admin'))
// ---------------------------------------------------------------------------

biometricAttendanceRouter.get('/biometric/config', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  const cfg = getDeviceConfigRow();
  const sanitized = sanitizeConfigForClient(cfg);

  const stats = {
    mapped_employees: Number(
      (db.prepare(`SELECT COUNT(*) as c FROM biometric_employee_mappings WHERE is_active = 1`).get() as { c: number })?.c || 0
    ),
    total_raw_punches: Number(
      (db.prepare(`SELECT COUNT(*) as c FROM biometric_raw_punches`).get() as { c: number })?.c || 0
    ),
    unmapped_emp_codes: Number(
      (
        db
          .prepare(
            `SELECT COUNT(DISTINCT UPPER(TRIM(rp.device_emp_code))) as c
             FROM biometric_raw_punches rp
             LEFT JOIN biometric_employee_mappings m
               ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(rp.device_emp_code)) AND m.is_active = 1
             WHERE m.id IS NULL`
          )
          .get() as { c: number }
      )?.c || 0
    ),
    biometric_attendance_rows: Number(
      (db.prepare(`SELECT COUNT(*) as c FROM attendance WHERE attendance_source = 'Biometric'`).get() as { c: number })?.c || 0
    ),
  };

  const recentLogs = db
    .prepare(`SELECT * FROM biometric_sync_logs ORDER BY id DESC LIMIT 30`)
    .all() as Array<Record<string, unknown>>;

  res.json({
    config: sanitized,
    stats,
    sync_logs: recentLogs.map((l) => ({
      ...l,
      unmapped_emp_codes: (() => {
        try {
          return JSON.parse(String(l.unmapped_emp_codes_json || '[]'));
        } catch {
          return [];
        }
      })(),
    })),
    architecture_notice:
      'GK CMS is cloud-hosted and cannot connect directly to private LAN IP 192.168.001.224:5005. Configure the ZK902 device to push punches to eTimeOffice Cloud, then supply your eTimeOffice Corporate ID, API Username, and API Password below — or use the Excel/CSV Attendance Import Fallback.',
  });
});

biometricAttendanceRouter.put('/biometric/config', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const current = getDeviceConfigRow();
  const body = (req.body || {}) as Record<string, unknown>;

  const device_model = String(body.device_model ?? current.device_model).trim().slice(0, 64) || 'ZK902';
  const device_number = String(body.device_number ?? current.device_number).trim().slice(0, 32) || '1';
  const device_location = String(body.device_location ?? current.device_location).trim().slice(0, 120) || 'Default';
  const device_serial = String(body.device_serial ?? current.device_serial).trim().slice(0, 64) || 'A250903816';
  const local_ip = String(body.local_ip ?? current.local_ip).trim().slice(0, 64) || '192.168.001.224';
  const local_port = Math.max(1, Math.min(65535, Number(body.local_port ?? current.local_port) || 5005));

  const apiBaseInput = String(body.api_base_url ?? current.api_base_url).trim();
  const urlCheck = validateETimeOfficeApiUrl(apiBaseInput);
  if (!urlCheck.ok) {
    res.status(400).json({ error: urlCheck.error });
    return;
  }

  const api_endpoint =
    body.api_endpoint === 'DownloadInOutPunchData'
      ? 'DownloadInOutPunchData'
      : body.api_endpoint === 'DownloadPunchData'
      ? 'DownloadPunchData'
      : current.api_endpoint;

  const corporate_id = String(body.corporate_id ?? current.corporate_id).trim().slice(0, 120);
  const api_username = String(body.api_username ?? current.api_username).trim().slice(0, 120);
  const clearPassword = body.clear_api_password === true;
  const newPasswordPlain = typeof body.api_password === 'string' ? body.api_password.trim() : '';
  let api_password_enc = current.api_password_enc;
  if (clearPassword) {
    api_password_enc = '';
  } else if (newPasswordPlain.length > 0) {
    api_password_enc = encryptBankSecret(newPasswordPlain);
  }

  const auth_append_true = body.auth_append_true !== undefined ? (body.auth_append_true ? 1 : 0) : current.auth_append_true;
  const auto_sync_enabled = body.auto_sync_enabled !== undefined ? (body.auto_sync_enabled ? 1 : 0) : current.auto_sync_enabled;
  const sync_interval_minutes = Math.max(5, Math.min(1440, Number(body.sync_interval_minutes ?? current.sync_interval_minutes) || 60));

  const shift_start = String(body.shift_start ?? current.shift_start).trim();
  const shift_end = String(body.shift_end ?? current.shift_end).trim();
  if (!isValidTimeHHMM(shift_start) || !isValidTimeHHMM(shift_end)) {
    res.status(400).json({ error: 'Shift start and shift end must be valid HH:MM times (e.g. 09:00, 18:00, 22:00).' });
    return;
  }

  const is_overnight_shift = body.is_overnight_shift !== undefined ? (body.is_overnight_shift ? 1 : 0) : current.is_overnight_shift;
  const grace_minutes = Math.max(0, Math.min(180, Number(body.grace_minutes ?? current.grace_minutes) || 0));
  const half_day_hours = Math.max(0.5, Math.min(12, Number(body.half_day_hours ?? current.half_day_hours) || 4));
  const full_day_hours = Math.max(half_day_hours, Math.min(20, Number(body.full_day_hours ?? current.full_day_hours) || 7.5));
  const overtime_after_hours = Math.max(full_day_hours, Math.min(24, Number(body.overtime_after_hours ?? current.overtime_after_hours) || 8));

  const missingRuleRaw = String(body.missing_punch_rule ?? current.missing_punch_rule);
  const missing_punch_rule: 'half_day' | 'present_review' | 'absent_review' =
    missingRuleRaw === 'present_review' || missingRuleRaw === 'absent_review' ? missingRuleRaw : 'half_day';

  const postStatusRaw = String(body.post_approval_status ?? current.post_approval_status);
  const post_approval_status: 'Draft' | 'Submitted' = postStatusRaw === 'Submitted' ? 'Submitted' : 'Draft';
  const punch_cooldown_minutes = clampPunchCooldownMinutes(
    body.punch_cooldown_minutes !== undefined ? body.punch_cooldown_minutes : current.punch_cooldown_minutes,
    DEFAULT_PUNCH_COOLDOWN_MINUTES
  );

  const hasPasswordNow = Boolean(
    (api_password_enc && decryptBankSecret(api_password_enc).length > 0) ||
      String(process.env.ETIMEOFFICE_API_PASSWORD || '').trim().length > 0
  );
  const effectiveCorpNow = corporate_id || String(process.env.ETIMEOFFICE_CORPORATE_ID || '').trim();
  const effectiveUserNow = api_username || String(process.env.ETIMEOFFICE_API_USERNAME || '').trim();
  const credentialsComplete = Boolean(effectiveCorpNow && effectiveUserNow && hasPasswordNow);
  const credentialsChanged =
    corporate_id !== current.corporate_id ||
    api_username !== current.api_username ||
    newPasswordPlain.length > 0 ||
    clearPassword ||
    urlCheck.normalized !== current.api_base_url;

  const nextConnStatus = !credentialsComplete
    ? 'not_configured'
    : credentialsChanged
    ? 'not_configured'
    : current.connection_status;

  db.prepare(
    `UPDATE biometric_device_configs
     SET device_model = ?, device_number = ?, device_location = ?, device_serial = ?,
         local_ip = ?, local_port = ?, api_base_url = ?, api_endpoint = ?,
         corporate_id = ?, api_username = ?, api_password_enc = ?, auth_append_true = ?,
         auto_sync_enabled = ?, sync_interval_minutes = ?, connection_status = ?,
         last_error = CASE WHEN ? = 1 THEN '' ELSE last_error END,
         shift_start = ?, shift_end = ?, is_overnight_shift = ?, grace_minutes = ?,
         half_day_hours = ?, full_day_hours = ?, overtime_after_hours = ?,
         missing_punch_rule = ?, post_approval_status = ?, punch_cooldown_minutes = ?,
         updated_by = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    device_model,
    device_number,
    device_location,
    device_serial,
    local_ip,
    local_port,
    urlCheck.normalized,
    api_endpoint,
    corporate_id,
    api_username,
    api_password_enc,
    auth_append_true,
    auto_sync_enabled,
    sync_interval_minutes,
    nextConnStatus,
    credentialsComplete ? 1 : 0,
    shift_start,
    shift_end,
    is_overnight_shift,
    grace_minutes,
    half_day_hours,
    full_day_hours,
    overtime_after_hours,
    missing_punch_rule,
    post_approval_status,
    punch_cooldown_minutes,
    req.user!.id
  );

  // Flush WAL immediately so saved credentials & encryption key are durable on disk
  checkpointDatabase();

  // Optionally run immediate live connection test right after saving
  let connectionTest: {
    ok: boolean;
    connection_status: string;
    message: string;
    http_status?: number;
    sample_records_today?: number;
  } | null = null;

  if (body.test_after_save === true && credentialsComplete) {
    const savedCfg = getDeviceConfigRow();
    const startedAt = new Date().toISOString();
    const today = getIstTodayIso();
    const probe = await fetchFromETimeOfficeCloud(savedCfg, today, today);
    const nowIso = new Date().toISOString();
    if (probe.ok) {
      db.prepare(
        `UPDATE biometric_device_configs
         SET connection_status = 'connected', last_tested_at = ?, last_error = '', updated_at = datetime('now')
         WHERE id = 1`
      ).run(nowIso);
      recordSyncLog({
        sync_type: 'test_connection',
        status: 'success',
        from_date: today,
        to_date: today,
        fetched_count: probe.fetchedCount,
        http_status: probe.httpStatus,
        triggered_by: req.user!.id,
        triggered_by_name: req.user!.full_name,
        started_at: startedAt,
      });
      connectionTest = {
        ok: true,
        connection_status: 'connected',
        http_status: probe.httpStatus,
        sample_records_today: probe.fetchedCount,
        message: `Connected permanently to eTimeOffice Cloud API (${savedCfg.api_endpoint}). ${probe.fetchedCount} record(s) visible for ${today}.`,
      };
    } else {
      db.prepare(
        `UPDATE biometric_device_configs
         SET connection_status = 'error', last_tested_at = ?, last_error = ?, updated_at = datetime('now')
         WHERE id = 1`
      ).run(nowIso, probe.error);
      recordSyncLog({
        sync_type: 'test_connection',
        status: 'failed',
        from_date: today,
        to_date: today,
        error_message: probe.error,
        http_status: probe.httpStatus || null,
        triggered_by: req.user!.id,
        triggered_by_name: req.user!.full_name,
        started_at: startedAt,
      });
      connectionTest = {
        ok: false,
        connection_status: 'error',
        http_status: probe.httpStatus,
        message: probe.error,
      };
    }
    checkpointDatabase();
  }

  // Replicate asynchronously to permanent Cloud SQL vault so saving biometric config returns immediately
  scheduleCloudSqlPersist(req.user?.email || 'admin');
  const cloudPersisted = true;

  logActivity(
    req.user,
    'UPDATE_BIOMETRIC_CONFIG',
    'biometric_attendance',
    1,
    JSON.stringify({
      device_serial,
      api_endpoint,
      auto_sync_enabled,
      sync_interval_minutes,
      shift_start,
      shift_end,
      is_overnight_shift,
      credentials_complete: credentialsComplete,
      cloud_persisted: cloudPersisted,
    })
  );

  res.json({
    ok: true,
    saved_permanently: credentialsComplete,
    cloud_persisted: cloudPersisted,
    connection_test: connectionTest,
    config: sanitizeConfigForClient(getDeviceConfigRow()),
  });
});

biometricAttendanceRouter.post('/biometric/test-connection', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const startedAt = new Date().toISOString();
  const cfg = getDeviceConfigRow();
  const authCheck = buildBasicAuthHeader(cfg);

  if (!authCheck.ok) {
    const errMsg = `eTimeOffice Cloud API credentials are not configured. Missing: ${authCheck.missing.join(', ')}. Live sync is disabled until Admin enters valid credentials; you can use Excel/CSV Import Fallback in the meantime.`;
    db.prepare(
      `UPDATE biometric_device_configs
       SET connection_status = 'not_configured', last_tested_at = ?, last_error = ?, updated_at = datetime('now')
       WHERE id = 1`
    ).run(startedAt, errMsg);
    recordSyncLog({
      sync_type: 'test_connection',
      status: 'not_configured',
      error_message: errMsg,
      triggered_by: req.user!.id,
      triggered_by_name: req.user!.full_name,
      started_at: startedAt,
    });
    res.json({
      ok: false,
      connection_status: 'not_configured',
      missing_credentials: authCheck.missing,
      message: errMsg,
      config: sanitizeConfigForClient(getDeviceConfigRow()),
    });
    return;
  }

  const today = getIstTodayIso();
  const probe = await fetchFromETimeOfficeCloud(cfg, today, today);
  const nowIso = new Date().toISOString();

  if (!probe.ok) {
    db.prepare(
      `UPDATE biometric_device_configs
       SET connection_status = 'error', last_tested_at = ?, last_error = ?, updated_at = datetime('now')
       WHERE id = 1`
    ).run(nowIso, probe.error);
    recordSyncLog({
      sync_type: 'test_connection',
      status: 'failed',
      from_date: today,
      to_date: today,
      error_message: probe.error,
      http_status: probe.httpStatus || null,
      triggered_by: req.user!.id,
      triggered_by_name: req.user!.full_name,
      started_at: startedAt,
    });
    res.json({
      ok: false,
      connection_status: 'error',
      http_status: probe.httpStatus,
      message: probe.error,
      config: sanitizeConfigForClient(getDeviceConfigRow()),
    });
    return;
  }

  db.prepare(
    `UPDATE biometric_device_configs
     SET connection_status = 'connected', last_tested_at = ?, last_error = '', updated_at = datetime('now')
     WHERE id = 1`
  ).run(nowIso);
  recordSyncLog({
    sync_type: 'test_connection',
    status: 'success',
    from_date: today,
    to_date: today,
    fetched_count: probe.fetchedCount,
    http_status: probe.httpStatus,
    triggered_by: req.user!.id,
    triggered_by_name: req.user!.full_name,
    started_at: startedAt,
  });

  checkpointDatabase();
  scheduleCloudSqlPersist(req.user?.email || 'admin');

  res.json({
    ok: true,
    connection_status: 'connected',
    http_status: probe.httpStatus,
    sample_records_today: probe.fetchedCount,
    message: `Connected to eTimeOffice Cloud API (${cfg.api_endpoint}). ${probe.fetchedCount} record(s) visible for ${today}.`,
    config: sanitizeConfigForClient(getDeviceConfigRow()),
  });
});

biometricAttendanceRouter.post('/biometric/sync', requireAuth, requireRole('admin'), async (req: AuthedRequest, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const today = getIstTodayIso();
  const fromDate = typeof body.from_date === 'string' && isValidIsoDate(body.from_date) ? body.from_date : today;
  const toDate = typeof body.to_date === 'string' && isValidIsoDate(body.to_date) ? body.to_date : fromDate;
  if (fromDate > toDate) {
    res.status(400).json({ error: 'From Date cannot be after To Date.' });
    return;
  }
  const postToAttendance = body.post_to_attendance !== false;

  const result = await executeCloudSync({
    syncType: 'manual_sync',
    fromDate,
    toDate,
    postToAttendance,
    actorUserId: req.user!.id,
    actorName: req.user!.full_name,
  });

  if (!result.ok) {
    res.status(result.status === 'not_configured' ? 400 : 502).json({
      ...result,
      config: sanitizeConfigForClient(getDeviceConfigRow()),
    });
    return;
  }

  logActivity(
    req.user,
    'BIOMETRIC_CLOUD_SYNC',
    'biometric_attendance',
    result.log_id,
    JSON.stringify({
      from_date: fromDate,
      to_date: toDate,
      inserted_punches: result.inserted_punches,
      duplicate_punches: result.duplicate_punches,
      posted_attendance: result.posted_attendance,
      skipped_approved: result.skipped_approved,
    })
  );

  res.json({
    ...result,
    config: sanitizeConfigForClient(getDeviceConfigRow()),
  });
});

biometricAttendanceRouter.post(
  '/biometric/import-file',
  requireAuth,
  requireRole('admin'),
  (req, res, next) => {
    uploadImportFile.single('file')(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload error' });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res) => {
    const startedAt = new Date().toISOString();
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'Please upload an eTimeOffice Excel (.xlsx/.xls) or CSV (.csv) attendance file.' });
      return;
    }

    const cfg = getDeviceConfigRow();
    const postToAttendance = String(req.body?.post_to_attendance ?? 'true') !== 'false';

    try {
      const grid = await parseSpreadsheetToGrid(file.buffer, file.originalname);
      const { punches, skippedRows, detectedMode } = extractPunchesFromSpreadsheetGrid(grid, cfg.device_serial);

      if (punches.length === 0) {
        const msg = 'No valid biometric punch rows were found in the uploaded file.';
        recordSyncLog({
          sync_type: 'excel_csv_import',
          status: 'failed',
          error_message: msg,
          triggered_by: req.user!.id,
          triggered_by_name: req.user!.full_name,
          started_at: startedAt,
        });
        res.status(400).json({ error: msg });
        return;
      }

      const dates = punches.map((p) => p.punch_date).sort();
      const minDate = dates[0];
      const maxDate = dates[dates.length - 1];

      const logId = recordSyncLog({
        sync_type: 'excel_csv_import',
        status: 'success',
        from_date: minDate,
        to_date: maxDate,
        fetched_count: punches.length,
        triggered_by: req.user!.id,
        triggered_by_name: req.user!.full_name,
        started_at: startedAt,
      });

      const ingested = ingestRawPunches(punches, logId, req.user!.id);
      const calculated = calculateDailyAttendanceFromRawPunches(minDate, maxDate, cfg);
      const postStats = postToAttendance
        ? postCalculatedToAttendanceRegister(calculated, cfg, req.user!.id)
        : { posted: 0, skippedApproved: 0, skippedUnmapped: 0, skippedNoLocation: 0 };

      const status: 'success' | 'partial' = ingested.unmappedCodes.length > 0 ? 'partial' : 'success';

      db.prepare(
        `UPDATE biometric_sync_logs
         SET status = ?, inserted_punches = ?, duplicate_punches = ?,
             calculated_days = ?, posted_attendance = ?, skipped_approved = ?,
             unmapped_emp_codes_json = ?, completed_at = ?
         WHERE id = ?`
      ).run(
        status,
        ingested.inserted,
        ingested.duplicates,
        calculated.length,
        postStats.posted,
        postStats.skippedApproved,
        JSON.stringify(ingested.unmappedCodes),
        new Date().toISOString(),
        logId
      );

      logActivity(
        req.user,
        'BIOMETRIC_EXCEL_CSV_IMPORT',
        'biometric_attendance',
        logId,
        JSON.stringify({
          filename: file.originalname,
          detected_mode: detectedMode,
          inserted_punches: ingested.inserted,
          duplicate_punches: ingested.duplicates,
          posted_attendance: postStats.posted,
          skipped_approved: postStats.skippedApproved,
        })
      );

      res.json({
        ok: true,
        status,
        log_id: logId,
        filename: file.originalname,
        detected_mode: detectedMode,
        date_range: { from_date: minDate, to_date: maxDate },
        parsed_punches: punches.length,
        skipped_rows: skippedRows,
        inserted_punches: ingested.inserted,
        duplicate_punches: ingested.duplicates,
        calculated_days: calculated.length,
        posted_attendance: postStats.posted,
        skipped_approved: postStats.skippedApproved,
        skipped_unmapped: postStats.skippedUnmapped,
        unmapped_emp_codes: ingested.unmappedCodes,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to parse attendance file.';
      recordSyncLog({
        sync_type: 'excel_csv_import',
        status: 'failed',
        error_message: msg,
        triggered_by: req.user!.id,
        triggered_by_name: req.user!.full_name,
        started_at: startedAt,
      });
      res.status(400).json({ error: msg });
    }
  }
);

biometricAttendanceRouter.get('/biometric/mappings', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  const mappings = db
    .prepare(
      `SELECT m.*, w.name as worker_name, w.staff_code, w.work_type, w.is_active as worker_active,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              COALESCE(
                (SELECT rp.device_emp_name FROM biometric_raw_punches rp
                 WHERE LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))
                   AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
                 ORDER BY rp.id DESC LIMIT 1),
                m.device_emp_name,
                ''
              ) as original_machine_name,
              (SELECT COUNT(*) FROM biometric_raw_punches rp
               WHERE LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))) as raw_punch_count
       FROM biometric_employee_mappings m
       JOIN workers w ON w.id = m.worker_id
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       ORDER BY m.device_emp_code ASC`
    )
    .all();

  const workers = db
    .prepare(
      `SELECT w.id, w.name, w.staff_code, w.work_type, w.is_active,
              l.name as location_name, COALESCE(c.work_order_number, '') as work_order_number,
              COALESCE(
                (SELECT m.device_emp_code FROM biometric_employee_mappings m
                 WHERE m.worker_id = w.id AND m.is_active = 1
                 ORDER BY m.id DESC LIMIT 1),
                ''
              ) as device_emp_code,
              COALESCE(
                (SELECT rp.device_emp_name FROM biometric_employee_mappings m
                 LEFT JOIN biometric_raw_punches rp
                   ON LOWER(TRIM(rp.device_emp_code)) = LOWER(TRIM(m.device_emp_code))
                  AND TRIM(COALESCE(rp.device_emp_name, '')) != ''
                 WHERE m.worker_id = w.id AND m.is_active = 1
                 ORDER BY rp.id DESC LIMIT 1),
                (SELECT m.device_emp_name FROM biometric_employee_mappings m
                 WHERE m.worker_id = w.id AND m.is_active = 1
                 ORDER BY m.id DESC LIMIT 1),
                ''
              ) as original_machine_name
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE w.is_deleted = 0
       ORDER BY w.is_active DESC, w.name ASC`
    )
    .all();

  const unmappedCodes = db
    .prepare(
      `SELECT rp.device_emp_code,
              MAX(rp.device_emp_name) as sample_name,
              COUNT(*) as punch_count,
              MIN(rp.punch_date) as first_date,
              MAX(rp.punch_date) as last_date
       FROM biometric_raw_punches rp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(rp.device_emp_code)) AND m.is_active = 1
       WHERE m.id IS NULL
       GROUP BY LOWER(TRIM(rp.device_emp_code))
       ORDER BY punch_count DESC, rp.device_emp_code ASC`
    )
    .all();

  res.json({ mappings, workers, unmapped_codes: unmappedCodes });
});

biometricAttendanceRouter.post('/biometric/mappings', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const device_emp_code = String(body.device_emp_code || '').trim().slice(0, 64);
  const device_emp_name = String(body.device_emp_name || '').trim().slice(0, 120);
  const worker_id = Number(body.worker_id);
  const notes = String(body.notes || '').trim().slice(0, 240);

  if (!device_emp_code) {
    res.status(400).json({ error: 'eTimeOffice Employee ID (Empcode) is required.' });
    return;
  }
  if (!Number.isInteger(worker_id) || worker_id <= 0) {
    res.status(400).json({ error: 'Please select an existing GK CMS worker to map.' });
    return;
  }

  const worker = db.prepare(`SELECT id, name, staff_code FROM workers WHERE id = ? AND is_deleted = 0`).get(worker_id) as
    | { id: number; name: string; staff_code: string }
    | undefined;
  if (!worker) {
    res.status(404).json({ error: 'Selected GK CMS worker does not exist. Mapping never auto-creates users.' });
    return;
  }

  const prevMapping = db
    .prepare(
      `SELECT m.id, m.worker_id, m.device_emp_name, COALESCE(w.name, '') as old_worker_name
       FROM biometric_employee_mappings m
       LEFT JOIN workers w ON w.id = m.worker_id
       WHERE LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(?))
       LIMIT 1`
    )
    .get(device_emp_code) as
    | { id: number; worker_id: number; device_emp_name: string; old_worker_name: string }
    | undefined;

  const rawNameRow = db
    .prepare(
      `SELECT device_emp_name FROM biometric_raw_punches
       WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?)) AND TRIM(COALESCE(device_emp_name, '')) != ''
       ORDER BY id DESC LIMIT 1`
    )
    .get(device_emp_code) as { device_emp_name?: string } | undefined;

  const originalMachineName = rawNameRow?.device_emp_name || device_emp_name || prevMapping?.device_emp_name || '';
  const eventType = prevMapping && prevMapping.worker_id !== worker_id ? 'REMAP_MACHINE_WORKER' : 'MAP_MACHINE_WORKER';
  const nowIso = new Date().toISOString();
  const actorName = req.user!.full_name || req.user!.email;

  let linkedChanges = 0;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO biometric_employee_mappings (
        device_emp_code, device_emp_name, worker_id, is_active, notes, created_by, updated_by
      ) VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(device_emp_code) DO UPDATE SET
        device_emp_name = CASE WHEN excluded.device_emp_name != '' THEN excluded.device_emp_name ELSE biometric_employee_mappings.device_emp_name END,
        worker_id = excluded.worker_id,
        is_active = 1,
        notes = excluded.notes,
        updated_by = excluded.updated_by,
        updated_at = datetime('now')`
    ).run(device_emp_code, originalMachineName, worker_id, notes, req.user!.id, req.user!.id);

    // Back-link existing raw punches worker_id while preserving original device_emp_name unchanged for audit
    const linked = db
      .prepare(`UPDATE biometric_raw_punches SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`)
      .run(worker_id, device_emp_code);
    linkedChanges = linked.changes;

    // Also update worker_id on any existing date-wise work order assignments for this device_emp_code
    db.prepare(
      `UPDATE biometric_attendance_assignments SET worker_id = ? WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`
    ).run(worker_id, device_emp_code);

    db.prepare(
      `INSERT INTO worker_identity_audit (
         event_type, worker_id, staff_code, device_emp_code, original_machine_name,
         old_worker_name, new_worker_name, old_worker_id, new_worker_id,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      eventType,
      worker_id,
      worker.staff_code || '',
      device_emp_code,
      originalMachineName,
      prevMapping?.old_worker_name || '',
      worker.name,
      prevMapping?.worker_id ?? null,
      worker_id,
      notes || (eventType === 'REMAP_MACHINE_WORKER' ? 'Admin remapped machine employee ID' : 'Admin mapped machine employee ID'),
      req.user!.id,
      actorName,
      nowIso
    );
  })();

  checkpointDatabase();
  void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

  logActivity(
    req.user,
    eventType === 'REMAP_MACHINE_WORKER' ? 'REMAP_BIOMETRIC_MAPPING' : 'UPSERT_BIOMETRIC_MAPPING',
    'biometric_attendance',
    worker_id,
    JSON.stringify({
      device_emp_code,
      original_machine_name: originalMachineName,
      old_worker_id: prevMapping?.worker_id ?? null,
      worker_id,
      worker_name: worker.name,
      linked_raw_punches: linkedChanges,
    })
  );

  res.status(201).json({
    ok: true,
    event_type: eventType,
    device_emp_code,
    original_machine_name: originalMachineName,
    worker_id,
    worker_name: worker.name,
    linked_raw_punches: linkedChanges,
  });
});

biometricAttendanceRouter.delete('/biometric/mappings/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid mapping ID.' });
    return;
  }
  const existing = db
    .prepare(
      `SELECT m.id, m.device_emp_code, m.device_emp_name, m.worker_id,
              COALESCE(w.name, '') as worker_name, COALESCE(w.staff_code, '') as staff_code
       FROM biometric_employee_mappings m
       LEFT JOIN workers w ON w.id = m.worker_id
       WHERE m.id = ?`
    )
    .get(id) as
    | { id: number; device_emp_code: string; device_emp_name: string; worker_id: number; worker_name: string; staff_code: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Mapping not found.' });
    return;
  }

  const rawNameRow = db
    .prepare(
      `SELECT device_emp_name FROM biometric_raw_punches
       WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?)) AND TRIM(COALESCE(device_emp_name, '')) != ''
       ORDER BY id DESC LIMIT 1`
    )
    .get(existing.device_emp_code) as { device_emp_name?: string } | undefined;
  const originalMachineName = rawNameRow?.device_emp_name || existing.device_emp_name || '';

  db.transaction(() => {
    db.prepare(`DELETE FROM biometric_employee_mappings WHERE id = ?`).run(id);
    // Unlink raw punches worker_id while preserving raw punches & original machine name completely untouched
    db.prepare(`UPDATE biometric_raw_punches SET worker_id = NULL WHERE LOWER(TRIM(device_emp_code)) = LOWER(TRIM(?))`).run(
      existing.device_emp_code
    );
    db.prepare(
      `INSERT INTO worker_identity_audit (
         event_type, worker_id, staff_code, device_emp_code, original_machine_name,
         old_worker_name, new_worker_name, old_worker_id, new_worker_id,
         remarks, changed_by, changed_by_name, changed_at
       ) VALUES ('UNMAP_MACHINE_WORKER', ?, ?, ?, ?, ?, '', ?, NULL, ?, ?, ?, ?)`
    ).run(
      existing.worker_id,
      existing.staff_code || '',
      existing.device_emp_code,
      originalMachineName,
      existing.worker_name || '',
      existing.worker_id,
      'Admin removed machine-to-worker mapping (raw punches preserved)',
      req.user!.id,
      req.user!.full_name || req.user!.email,
      new Date().toISOString()
    );
  })();

  checkpointDatabase();
  void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

  logActivity(
    req.user,
    'DELETE_BIOMETRIC_MAPPING',
    'biometric_attendance',
    id,
    JSON.stringify({
      device_emp_code: existing.device_emp_code,
      original_machine_name: originalMachineName,
      worker_id: existing.worker_id,
    })
  );
  res.json({ ok: true });
});

biometricAttendanceRouter.get('/biometric/raw-punches', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : '';
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : '';
  const empCode = typeof req.query.emp_code === 'string' ? req.query.emp_code.trim() : '';
  const onlyUnmapped = req.query.unmapped === '1';

  const clauses: string[] = ['1=1'];
  const params: unknown[] = [];
  if (fromDate) {
    clauses.push('rp.punch_date >= ?');
    params.push(fromDate);
  }
  if (toDate) {
    clauses.push('rp.punch_date <= ?');
    params.push(toDate);
  }
  if (empCode) {
    clauses.push('LOWER(rp.device_emp_code) LIKE ?');
    params.push(`%${empCode.toLowerCase()}%`);
  }
  if (onlyUnmapped) {
    clauses.push('m.id IS NULL');
  }

  const rawList = db
    .prepare(
      `SELECT rp.*,
              COALESCE(m.worker_id, rp.worker_id) as resolved_worker_id,
              w.name as worker_name, w.staff_code, l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number,
              0 as is_manual_punch,
              NULL as manual_punch_id,
              '' as manual_reason,
              '' as manual_created_by_name
       FROM biometric_raw_punches rp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(rp.device_emp_code)) AND m.is_active = 1
       LEFT JOIN workers w ON w.id = COALESCE(m.worker_id, rp.worker_id)
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY rp.punch_timestamp DESC
       LIMIT 500`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const manualClauses: string[] = ['mp.is_active = 1'];
  const manualParams: unknown[] = [];
  if (fromDate) {
    manualClauses.push('mp.punch_date >= ?');
    manualParams.push(fromDate);
  }
  if (toDate) {
    manualClauses.push('mp.punch_date <= ?');
    manualParams.push(toDate);
  }
  if (empCode) {
    manualClauses.push('LOWER(mp.device_emp_code) LIKE ?');
    manualParams.push(`%${empCode.toLowerCase()}%`);
  }
  if (onlyUnmapped) {
    manualClauses.push('COALESCE(m.worker_id, mp.worker_id) IS NULL');
  }

  const manualList = db
    .prepare(
      `SELECT (100000000 + mp.id) as id,
              'ADMIN-' || mp.id as source_tx_id,
              'admin_manual_punch' as source_type,
              'ADMIN-MANUAL' as device_serial,
              COALESCE(NULLIF(TRIM(mp.device_emp_code), ''), CASE WHEN mp.worker_id IS NOT NULL THEN 'W-' || mp.worker_id ELSE '' END) as device_emp_code,
              COALESCE(NULLIF(TRIM(mp.worker_name), ''), w.name, '') as device_emp_name,
              COALESCE(m.worker_id, mp.worker_id) as resolved_worker_id,
              w.name as worker_name, w.staff_code,
              l.name as location_name,
              COALESCE(c.work_order_number, '') as work_order_number,
              mp.punch_timestamp, mp.punch_date, mp.punch_time, mp.punch_direction,
              1 as is_manual_punch,
              mp.id as manual_punch_id,
              mp.reason as manual_reason,
              mp.created_by_name as manual_created_by_name
       FROM biometric_manual_punches mp
       LEFT JOIN biometric_employee_mappings m
         ON LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(mp.device_emp_code))
         AND TRIM(COALESCE(mp.device_emp_code, '')) != ''
         AND m.is_active = 1
       LEFT JOIN workers w ON w.id = COALESCE(m.worker_id, mp.worker_id) AND w.is_deleted = 0
       LEFT JOIN locations l ON l.id = COALESCE(mp.location_id, w.location_id)
       LEFT JOIN contracts c ON c.id = COALESCE(mp.contract_id, w.contract_id)
       WHERE ${manualClauses.join(' AND ')}
       ORDER BY mp.punch_timestamp DESC
       LIMIT 200`
    )
    .all(...manualParams) as Array<Record<string, unknown>>;

  const merged = [...rawList, ...manualList]
    .sort((a, b) => String(b.punch_timestamp || '').localeCompare(String(a.punch_timestamp || '')))
    .slice(0, 500);

  res.json({ raw_punches: merged });
});

biometricAttendanceRouter.get('/biometric/calculated', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const defaultFrom = addDaysIso(today, -6);
  const fromDate = typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date : defaultFrom;
  const toDate = typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date : today;
  const cfg = getDeviceConfigRow();
  const rows = calculateDailyAttendanceFromRawPunches(fromDate, toDate, cfg);
  res.json({
    from_date: fromDate,
    to_date: toDate,
    rules: {
      shift_start: cfg.shift_start,
      shift_end: cfg.shift_end,
      is_overnight_shift: Boolean(cfg.is_overnight_shift),
      grace_minutes: cfg.grace_minutes,
      half_day_hours: cfg.half_day_hours,
      full_day_hours: cfg.full_day_hours,
      overtime_after_hours: cfg.overtime_after_hours,
      missing_punch_rule: cfg.missing_punch_rule,
      post_approval_status: cfg.post_approval_status,
      punch_cooldown_minutes: clampPunchCooldownMinutes(cfg.punch_cooldown_minutes, DEFAULT_PUNCH_COOLDOWN_MINUTES),
    },
    records: rows,
  });
});

biometricAttendanceRouter.post('/biometric/recalculate-and-post', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const startedAt = new Date().toISOString();
  const body = (req.body || {}) as Record<string, unknown>;
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = typeof body.from_date === 'string' && isValidIsoDate(body.from_date) ? body.from_date : today;
  const toDate = typeof body.to_date === 'string' && isValidIsoDate(body.to_date) ? body.to_date : fromDate;
  if (fromDate > toDate) {
    res.status(400).json({ error: 'From Date cannot be after To Date.' });
    return;
  }

  const cfg = getDeviceConfigRow();
  const calculated = calculateDailyAttendanceFromRawPunches(fromDate, toDate, cfg);
  const postStats = postCalculatedToAttendanceRegister(calculated, cfg, req.user!.id);
  const unmapped = Array.from(new Set(calculated.filter((c) => !c.worker_id).map((c) => c.device_emp_code))).sort();

  const logId = recordSyncLog({
    sync_type: 'recalculate_post',
    status: unmapped.length > 0 ? 'partial' : 'success',
    from_date: fromDate,
    to_date: toDate,
    calculated_days: calculated.length,
    posted_attendance: postStats.posted,
    skipped_approved: postStats.skippedApproved,
    unmapped_emp_codes: unmapped,
    triggered_by: req.user!.id,
    triggered_by_name: req.user!.full_name,
    started_at: startedAt,
  });

  logActivity(
    req.user,
    'BIOMETRIC_RECALCULATE_POST',
    'biometric_attendance',
    logId,
    JSON.stringify({
      from_date: fromDate,
      to_date: toDate,
      calculated_days: calculated.length,
      posted_attendance: postStats.posted,
      skipped_approved: postStats.skippedApproved,
    })
  );

  res.json({
    ok: true,
    log_id: logId,
    calculated_days: calculated.length,
    posted_attendance: postStats.posted,
    skipped_approved: postStats.skippedApproved,
    skipped_unmapped: postStats.skippedUnmapped,
    unmapped_emp_codes: unmapped,
    post_approval_status: cfg.post_approval_status,
  });
});

// ---------------------------------------------------------------------------
// Configurable Background Auto-Sync Scheduler (only runs when enabled & configured)
// ---------------------------------------------------------------------------
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let autoSyncRunning = false;

export function startBiometricAutoSyncScheduler(): void {
  if (autoSyncTimer) return;
  autoSyncTimer = setInterval(async () => {
    if (autoSyncRunning) return;
    try {
      await ensureContainerHydratedFromCloudSql();
      const cfg = getDeviceConfigRow();
      if (!cfg.auto_sync_enabled) return;
      const auth = buildBasicAuthHeader(cfg);
      if (!auth.ok) return;

      const intervalMs = Math.max(1, Number(cfg.sync_interval_minutes || 15)) * 60 * 1000;
      const lastSyncMs = cfg.last_sync_at ? Date.parse(cfg.last_sync_at) : 0;
      if (lastSyncMs && !Number.isNaN(lastSyncMs) && Date.now() - lastSyncMs < intervalMs) {
        return;
      }

      autoSyncRunning = true;
      const today = getIstTodayIso();
      const syncResult = await executeCloudSync({
        syncType: 'auto_sync',
        fromDate: today,
        toDate: today,
        postToAttendance: true,
        actorUserId: null,
        actorName: 'Auto-Sync Scheduler',
      });
      if (
        syncResult.ok &&
        (Number(syncResult.inserted_punches || 0) > 0 || Number(syncResult.posted_attendance || 0) > 0)
      ) {
        checkpointDatabase();
        scheduleCloudSqlPersist('biometric-auto-sync');
      }
    } catch {
      // Never crash main server process from background biometric poll
    } finally {
      autoSyncRunning = false;
    }
  }, 30 * 1000);
  if (typeof autoSyncTimer.unref === 'function') {
    autoSyncTimer.unref();
  }
}

// ============================================================================
// ADMIN MANUAL PUNCH / MISSING PUNCH REGULARIZATION (ADMIN ONLY)
// ============================================================================

function normalizePunchTimeHHMMSS(raw: unknown): string | null {
  const s = String(raw || '').trim();
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(s);
  if (!m) return null;
  return `${m[1]}:${m[2]}:${m[3] || '00'}`;
}

// 1. GET /api/biometric/manual-punches — List active Admin manual punches
biometricAttendanceRouter.get(
  '/biometric/manual-punches',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const date = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date.trim() : '';
    const fromDate =
      typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date) ? req.query.from_date.trim() : '';
    const toDate =
      typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date) ? req.query.to_date.trim() : '';
    const workerId = req.query.worker_id ? Number(req.query.worker_id) : null;
    const empCode = String(req.query.device_emp_code || '').trim();
    const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;

    const where: string[] = ['mp.is_active = 1'];
    const params: unknown[] = [];

    if (date) {
      where.push('mp.punch_date = ?');
      params.push(date);
    } else {
      if (fromDate) {
        where.push('mp.punch_date >= ?');
        params.push(fromDate);
      }
      if (toDate) {
        where.push('mp.punch_date <= ?');
        params.push(toDate);
      }
    }
    if (workerId && Number.isInteger(workerId) && workerId > 0) {
      where.push('mp.worker_id = ?');
      params.push(workerId);
    }
    if (empCode) {
      where.push('LOWER(TRIM(mp.device_emp_code)) = LOWER(TRIM(?))');
      params.push(empCode);
    }
    if (contractId && Number.isInteger(contractId) && contractId > 0) {
      where.push('COALESCE(mp.contract_id, w.contract_id) = ?');
      params.push(contractId);
    }

    const punches = db
      .prepare(
        `SELECT mp.id, mp.device_emp_code, mp.worker_id,
                COALESCE(w.name, NULLIF(TRIM(mp.worker_name), ''), mp.device_emp_code) as worker_name,
                COALESCE(w.staff_code, '') as staff_code,
                mp.punch_timestamp, mp.punch_date, mp.punch_time, mp.punch_direction,
                COALESCE(mp.location_id, w.location_id) as location_id,
                COALESCE(l.name, '') as location_name,
                COALESCE(mp.contract_id, w.contract_id) as contract_id,
                COALESCE(c.work_order_number, '') as work_order_number,
                mp.reason, mp.created_by_name, mp.created_at
         FROM biometric_manual_punches mp
         LEFT JOIN workers w ON w.id = mp.worker_id AND w.is_deleted = 0
         LEFT JOIN locations l ON l.id = COALESCE(mp.location_id, w.location_id)
         LEFT JOIN contracts c ON c.id = COALESCE(mp.contract_id, w.contract_id)
         WHERE ${where.join(' AND ')}
         ORDER BY mp.punch_date DESC, mp.punch_time DESC, mp.id DESC
         LIMIT 300`
      )
      .all(...params);

    res.json({ manual_punches: punches });
  }
);

// 2. GET /api/biometric/missing-punches — Queue of all missing punches + workers/contracts for quick Admin Punch
biometricAttendanceRouter.get(
  '/biometric/missing-punches',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const singleDate = typeof req.query.date === 'string' && isValidIsoDate(req.query.date) ? req.query.date.trim() : '';
    const fromDate = singleDate
      ? singleDate
      : typeof req.query.from_date === 'string' && isValidIsoDate(req.query.from_date)
      ? req.query.from_date.trim()
      : addDaysIso(today, -14);
    const toDate = singleDate
      ? singleDate
      : typeof req.query.to_date === 'string' && isValidIsoDate(req.query.to_date)
      ? req.query.to_date.trim()
      : today;
    const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
    const search = String(req.query.search || '').trim().toLowerCase();

    const cfg = getDeviceConfigRow();
    let calcRows = calculateDailyAttendanceFromRawPunches(fromDate, toDate, cfg);
    const missingRowsAll = calcRows.filter((r) => r.missing_punch);
    const regularizedRowsAll = calcRows.filter((r) => r.manual_punch_count > 0);

    let missingRows = missingRowsAll;
    let regularizedRows = regularizedRowsAll;

    if (contractId && Number.isInteger(contractId) && contractId > 0) {
      missingRows = missingRows.filter((r) => !r.contract_id || r.contract_id === contractId);
      regularizedRows = regularizedRows.filter((r) => !r.contract_id || r.contract_id === contractId);
    }
    if (search) {
      const match = (r: CalculatedDailyAttendance) =>
        r.device_emp_code.toLowerCase().includes(search) ||
        r.worker_name.toLowerCase().includes(search) ||
        r.device_emp_name.toLowerCase().includes(search) ||
        r.staff_code.toLowerCase().includes(search) ||
        r.work_order_number.toLowerCase().includes(search);
      missingRows = missingRows.filter(match);
      regularizedRows = regularizedRows.filter(match);
    }

    const workers = db
      .prepare(
        `SELECT w.id, w.staff_code, w.name, w.location_id, w.contract_id,
                COALESCE(l.name, '') as location_name,
                COALESCE(c.work_order_number, '') as work_order_number,
                COALESCE(
                  (SELECT m.device_emp_code FROM biometric_employee_mappings m
                   WHERE m.worker_id = w.id AND m.is_active = 1
                   ORDER BY m.id DESC LIMIT 1),
                  ''
                ) as device_emp_code
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.is_active = 1 AND w.is_deleted = 0
         ORDER BY w.name ASC`
      )
      .all();

    const contracts = db
      .prepare(
        `SELECT c.id, c.location_id, c.work_order_number, c.client_name, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0
         ORDER BY CASE WHEN c.status = 'Active' THEN 0 ELSE 1 END, c.work_order_number ASC`
      )
      .all();

    res.json({
      from_date: fromDate,
      to_date: toDate,
      summary: {
        missing_count: missingRows.length,
        regularized_count: regularizedRows.length,
      },
      missing_punches: missingRows,
      regularized_days: regularizedRows,
      workers,
      contracts,
    });
  }
);

// 3. POST /api/biometric/manual-punch — Admin enters Missing Punch (IN, OUT, or both)
biometricAttendanceRouter.post(
  '/biometric/manual-punch',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const b = (req.body || {}) as Record<string, unknown>;

    const punchDate = typeof b.punch_date === 'string' && isValidIsoDate(b.punch_date) ? b.punch_date.trim() : '';
    if (!punchDate) {
      res.status(400).json({ error: 'Valid Punch Date (YYYY-MM-DD) is required.' });
      return;
    }

    const rawWorkerId = b.worker_id !== undefined && b.worker_id !== null && String(b.worker_id).trim() !== ''
      ? Number(b.worker_id)
      : null;
    if (rawWorkerId !== null && (!Number.isInteger(rawWorkerId) || rawWorkerId <= 0)) {
      res.status(400).json({ error: 'Invalid worker ID.' });
      return;
    }

    let empCode = String(b.device_emp_code || '').trim().slice(0, 64);
    let resolvedWorker:
      | {
          id: number;
          name: string;
          staff_code: string;
          location_id: number | null;
          contract_id: number | null;
          daily_wage: number;
          work_order_number: string;
        }
      | undefined;

    if (rawWorkerId) {
      resolvedWorker = db
        .prepare(
          `SELECT w.id, w.name, COALESCE(w.staff_code, '') as staff_code,
                  w.location_id, w.contract_id, w.daily_wage,
                  COALESCE(c.work_order_number, '') as work_order_number
           FROM workers w
           LEFT JOIN contracts c ON c.id = w.contract_id
           WHERE w.id = ? AND w.is_deleted = 0`
        )
        .get(rawWorkerId) as typeof resolvedWorker;
      if (!resolvedWorker) {
        res.status(404).json({ error: 'Selected worker not found.' });
        return;
      }
      if (!empCode) {
        const mapRow = db
          .prepare(
            `SELECT device_emp_code FROM biometric_employee_mappings
             WHERE worker_id = ? AND is_active = 1
             ORDER BY id DESC LIMIT 1`
          )
          .get(resolvedWorker.id) as { device_emp_code: string } | undefined;
        empCode = mapRow?.device_emp_code || `W-${resolvedWorker.id}`;
      }
    } else if (empCode) {
      const mapRow = db
        .prepare(
          `SELECT w.id, w.name, COALESCE(w.staff_code, '') as staff_code,
                  w.location_id, w.contract_id, w.daily_wage,
                  COALESCE(c.work_order_number, '') as work_order_number
           FROM biometric_employee_mappings m
           JOIN workers w ON w.id = m.worker_id AND w.is_deleted = 0
           LEFT JOIN contracts c ON c.id = w.contract_id
           WHERE LOWER(TRIM(m.device_emp_code)) = LOWER(TRIM(?)) AND m.is_active = 1
           ORDER BY m.id DESC LIMIT 1`
        )
        .get(empCode) as typeof resolvedWorker;
      resolvedWorker = mapRow;
    } else {
      res.status(400).json({ error: 'Select a worker or provide a punching machine Employee ID.' });
      return;
    }

    // Collect punches to insert: supports single (punch_time + punch_direction) OR in_time &/or out_time
    const punchesToInsert: Array<{ date: string; time: string; timestamp: string; direction: 'IN' | 'OUT' }> = [];
    const inTimeNorm = b.in_time ? normalizePunchTimeHHMMSS(b.in_time) : null;
    const outTimeNorm = b.out_time ? normalizePunchTimeHHMMSS(b.out_time) : null;
    const singleTimeNorm = b.punch_time ? normalizePunchTimeHHMMSS(b.punch_time) : null;

    if (b.in_time && !inTimeNorm) {
      res.status(400).json({ error: 'Invalid Punch-In time format. Use HH:MM (24-hour).' });
      return;
    }
    if (b.out_time && !outTimeNorm) {
      res.status(400).json({ error: 'Invalid Punch-Out time format. Use HH:MM (24-hour).' });
      return;
    }
    if (b.punch_time && !singleTimeNorm) {
      res.status(400).json({ error: 'Invalid Punch time format. Use HH:MM (24-hour).' });
      return;
    }

    if (inTimeNorm) {
      punchesToInsert.push({
        date: punchDate,
        time: inTimeNorm,
        timestamp: `${punchDate} ${inTimeNorm}`,
        direction: 'IN',
      });
    }
    if (outTimeNorm) {
      const outDate = b.out_next_day === true ? addDaysIso(punchDate, 1) : punchDate;
      punchesToInsert.push({
        date: outDate,
        time: outTimeNorm,
        timestamp: `${outDate} ${outTimeNorm}`,
        direction: 'OUT',
      });
    }
    if (punchesToInsert.length === 0 && singleTimeNorm) {
      const dirRaw = String(b.punch_direction || 'OUT').trim().toUpperCase();
      const dir: 'IN' | 'OUT' = dirRaw === 'IN' ? 'IN' : 'OUT';
      const effDate = dir === 'OUT' && b.out_next_day === true ? addDaysIso(punchDate, 1) : punchDate;
      punchesToInsert.push({
        date: effDate,
        time: singleTimeNorm,
        timestamp: `${effDate} ${singleTimeNorm}`,
        direction: dir,
      });
    }

    if (punchesToInsert.length === 0) {
      res.status(400).json({ error: 'Please enter at least one valid Punch-In or Punch-Out time.' });
      return;
    }

    // Optional Work Order / Location override
    let targetContractId: number | null = resolvedWorker?.contract_id ?? null;
    let targetLocationId: number | null = resolvedWorker?.location_id ?? null;
    let targetWoNumber = resolvedWorker?.work_order_number || '';

    if (b.contract_id !== undefined && b.contract_id !== null && String(b.contract_id).trim() !== '') {
      const cid = Number(b.contract_id);
      if (!Number.isInteger(cid) || cid <= 0) {
        res.status(400).json({ error: 'Invalid Work Order ID.' });
        return;
      }
      const cRow = db
        .prepare(`SELECT id, location_id, work_order_number FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(cid) as { id: number; location_id: number; work_order_number: string } | undefined;
      if (!cRow) {
        res.status(404).json({ error: 'Selected Work Order not found.' });
        return;
      }
      targetContractId = cRow.id;
      targetLocationId = cRow.location_id;
      targetWoNumber = cRow.work_order_number;
    } else if (b.location_id !== undefined && b.location_id !== null && String(b.location_id).trim() !== '') {
      const lid = Number(b.location_id);
      if (!Number.isInteger(lid) || lid <= 0) {
        res.status(400).json({ error: 'Invalid Location ID.' });
        return;
      }
      const lRow = db.prepare(`SELECT id FROM locations WHERE id = ? AND is_deleted = 0`).get(lid) as
        | { id: number }
        | undefined;
      if (!lRow) {
        res.status(404).json({ error: 'Selected Location not found.' });
        return;
      }
      targetLocationId = lRow.id;
    }

    const reason = String(b.reason || 'Admin missing punch entry').trim().slice(0, 300);
    const actorId = req.user!.id;
    const actorName = req.user!.full_name || req.user!.email;
    const workerDisplayName = resolvedWorker?.name || String(b.worker_name || empCode).trim().slice(0, 120);
    const syncToAttendance = b.sync_to_attendance !== false;
    const overrideApproved = b.override_approved === true;

    const insertedPunches: Array<{ id: number; punch_date: string; punch_time: string; punch_direction: 'IN' | 'OUT' }> = [];

    const insertStmt = db.prepare(
      `INSERT INTO biometric_manual_punches (
         device_emp_code, worker_id, worker_name,
         punch_timestamp, punch_date, punch_time, punch_direction,
         location_id, contract_id, reason, is_active, created_by, created_by_name
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );

    db.transaction(() => {
      for (const p of punchesToInsert) {
        const info = insertStmt.run(
          empCode,
          resolvedWorker?.id ?? null,
          workerDisplayName,
          p.timestamp,
          p.date,
          p.time,
          p.direction,
          targetLocationId,
          targetContractId,
          reason,
          actorId,
          actorName
        );
        insertedPunches.push({
          id: Number(info.lastInsertRowid),
          punch_date: p.date,
          punch_time: p.time.slice(0, 5),
          punch_direction: p.direction,
        });
      }

      // If Admin explicitly selected a Work Order, record date-wise assignment so WO reports reflect it immediately
      if (targetContractId && targetLocationId && b.contract_id) {
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO biometric_attendance_assignments (
             device_emp_code, worker_id, attendance_date, attendance_month,
             location_id, contract_id, work_order_number,
             assignment_mode, remarks, assigned_by, assigned_by_name, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'individual', ?, ?, ?, ?, ?)
           ON CONFLICT(device_emp_code, attendance_date) DO UPDATE SET
             worker_id = COALESCE(excluded.worker_id, biometric_attendance_assignments.worker_id),
             location_id = excluded.location_id,
             contract_id = excluded.contract_id,
             work_order_number = excluded.work_order_number,
             remarks = excluded.remarks,
             assigned_by = excluded.assigned_by,
             assigned_by_name = excluded.assigned_by_name,
             updated_at = excluded.updated_at`
        ).run(
          empCode,
          resolvedWorker?.id ?? null,
          punchDate,
          punchDate.slice(0, 7),
          targetLocationId,
          targetContractId,
          targetWoNumber,
          `Admin manual punch: ${reason}`.slice(0, 300),
          actorId,
          actorName,
          nowIso,
          nowIso
        );
      }
    })();

    if (insertedPunches.length > 0) {
      const lastManual = insertedPunches[insertedPunches.length - 1];
      broadcastPunchingUpdate({
        reason: 'manual_punch',
        punch_date: punchDate,
        inserted_count: insertedPunches.length,
        latest_punch: {
          person_name: workerDisplayName,
          person_code: empCode,
          punch_time: lastManual.punch_time,
          direction: lastManual.punch_direction,
          source: 'Admin Manual Punch',
        },
      });
    }

    // Recalculate that worker's day immediately
    const cfg = getDeviceConfigRow();
    const recalcRows = calculateDailyAttendanceFromRawPunches(punchDate, punchDate, cfg).filter(
      (r) =>
        r.device_emp_code.trim().toLowerCase() === empCode.toLowerCase() ||
        (resolvedWorker && r.worker_id === resolvedWorker.id)
    );
    const recalcDay = recalcRows[0] || null;

    let attendanceUpdated = false;
    if (syncToAttendance && recalcDay && recalcDay.worker_id) {
      const postStats = postCalculatedToAttendanceRegister([recalcDay], cfg, actorId);
      attendanceUpdated = postStats.posted > 0;

      // If row was already approved and Admin explicitly asked to override approved attendance
      if (!attendanceUpdated && overrideApproved && postStats.skippedApproved > 0) {
        const nowIso = new Date().toISOString();
        const upd = db
          .prepare(
            `UPDATE attendance
             SET status = ?, working_hours = ?, overtime_hours = ?,
                 first_in = ?, last_out = ?, total_punches = ?, late_minutes = ?,
                 remarks = ?, updated_by = ?, updated_at = ?
             WHERE worker_id = ? AND attendance_date = ?`
          )
          .run(
            recalcDay.status,
            recalcDay.working_hours,
            recalcDay.overtime_hours,
            recalcDay.first_in,
            recalcDay.last_out,
            recalcDay.total_punches,
            recalcDay.late_minutes,
            `${recalcDay.note || 'Admin missing punch regularized'} · Reason: ${reason}`.slice(0, 400),
            actorId,
            nowIso,
            recalcDay.worker_id,
            punchDate
          );
        attendanceUpdated = upd.changes > 0;
      }
    }

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

    logActivity(
      req.user,
      'ADMIN_MANUAL_PUNCH',
      'Attendance',
      resolvedWorker?.id ?? undefined,
      `Admin added manual punch for ${workerDisplayName} (${empCode}) on ${punchDate}: ${insertedPunches
        .map((p) => `${p.punch_direction} ${p.punch_time}`)
        .join(', ')} · Reason: ${reason}`
    );

    res.status(201).json({
      ok: true,
      inserted_punches: insertedPunches,
      recalculated_day: recalcDay,
      attendance_updated: attendanceUpdated,
    });
  }
);

// 4. DELETE /api/biometric/manual-punch/:id — Admin soft-deletes (undoes) a manual punch with audit trail
biometricAttendanceRouter.delete(
  '/biometric/manual-punch/:id',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid manual punch ID.' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM biometric_manual_punches WHERE id = ? AND is_active = 1`)
      .get(id) as
      | {
          id: number;
          device_emp_code: string;
          worker_id: number | null;
          worker_name: string;
          punch_date: string;
          punch_time: string;
          punch_direction: string;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Admin manual punch record not found or already removed.' });
      return;
    }

    db.prepare(
      `UPDATE biometric_manual_punches
       SET is_active = 0, deleted_by = ?, deleted_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, id);

    // Re-sync that worker/date if unapproved attendance exists
    const cfg = getDeviceConfigRow();
    const recalc = calculateDailyAttendanceFromRawPunches(existing.punch_date, existing.punch_date, cfg).filter(
      (r) =>
        r.device_emp_code.trim().toLowerCase() === existing.device_emp_code.trim().toLowerCase() ||
        (existing.worker_id && r.worker_id === existing.worker_id)
    );
    if (recalc.length > 0 && recalc[0].worker_id) {
      postCalculatedToAttendanceRegister(recalc, cfg, req.user!.id);
    }

    checkpointDatabase();
    void persistNowToCloudSql({ snapshotType: 'live', actorEmail: req.user!.email }).catch(() => {});

    logActivity(
      req.user,
      'DELETE_ADMIN_MANUAL_PUNCH',
      'Attendance',
      existing.worker_id ?? undefined,
      `Admin removed manual punch #${id} (${existing.punch_direction} ${existing.punch_time.slice(0, 5)}) for ${
        existing.worker_name || existing.device_emp_code
      } on ${existing.punch_date}`
    );

    res.json({ ok: true, id });
  }
);

