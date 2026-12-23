import crypto from 'crypto';
import express, { Router, type Request, type Response } from 'express';
import { db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import { decryptBankSecret, encryptBankSecret } from '../bankCrypto.ts';
import { buildPunchDedupKey } from './biometricAttendance.ts';
import { broadcastPunchingUpdate, type LatestPunchSummary } from '../punchingEvents.ts';
import { checkPunchCooldownStatus } from '../punchDeduplication.ts';

export const biometricDevicesRouter = Router();
export const biometricIclockRouter = Router();

export type BiometricProtocol =
  | 'zkteco_adms_push'
  | 'local_bridge_push'
  | 'etimeoffice_cloud'
  | 'essl_http_api'
  | 'hikvision_isapi'
  | 'generic_rest_pull';

const VALID_PROTOCOLS = new Set<BiometricProtocol>([
  'zkteco_adms_push',
  'local_bridge_push',
  'etimeoffice_cloud',
  'essl_http_api',
  'hikvision_isapi',
  'generic_rest_pull',
]);

const VALID_CORRECTION_TYPES = new Set([
  'MISSING_IN',
  'MISSING_OUT',
  'TIME_ADJUSTMENT',
  'DIRECTION_FIX',
  'REMARK_ONLY',
]);

interface BiometricDeviceRow {
  id: number;
  device_code: string;
  device_name: string;
  device_serial: string;
  vendor: string;
  device_model: string;
  protocol: BiometricProtocol;
  ip_address: string;
  port: number;
  api_endpoint_url: string;
  location_id: number | null;
  contract_id: number | null;
  auth_username: string;
  auth_secret_enc: string;
  push_token_enc: string;
  push_token_hash: string;
  sync_interval_minutes: number;
  auto_sync_enabled: number;
  is_active: number;
  connection_status: 'not_configured' | 'online' | 'offline' | 'error';
  last_heartbeat_at: string;
  last_tested_at: string;
  last_sync_at: string;
  last_error: string;
  notes: string;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

interface ParsedMachinePunch {
  device_event_id: string;
  device_emp_code: string;
  device_emp_name: string;
  punch_timestamp: string;
  punch_date: string;
  punch_time: string;
  punch_direction: string;
  verify_mode: string;
  raw_payload: unknown;
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(aHex, 'utf8'), Buffer.from(bHex, 'utf8'));
  } catch {
    return false;
  }
}

function generateDevicePushToken(): string {
  return `gkbio_${crypto.randomBytes(24).toString('hex')}`;
}

function normalizeDirection(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return '';
  if (s === '0' || s === 'IN' || s === 'I' || s === 'CHECK-IN' || s === 'CHECKIN' || s === 'BREAK-IN' || s === 'OT-IN') {
    return 'IN';
  }
  if (s === '1' || s === 'OUT' || s === 'O' || s === 'CHECK-OUT' || s === 'CHECKOUT' || s === 'BREAK-OUT' || s === 'OT-OUT') {
    return 'OUT';
  }
  if (s === '4') return 'IN';
  if (s === '5') return 'OUT';
  return s.slice(0, 12);
}

function normalizeVerifyMode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const map: Record<string, string> = {
    '0': 'Password',
    '1': 'Fingerprint',
    '2': 'Card',
    '3': 'Password',
    '4': 'Card',
    '15': 'Face',
    '25': 'Palm',
  };
  return map[s] || s.slice(0, 24);
}

function normalizeTimestampParts(raw: string): { timestamp: string; date: string; time: string } | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  // YYYY-MM-DD HH:MM:SS or YYYY-MM-DDTHH:MM:SS
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (isoMatch) {
    const [, y, m, d, hh, mm, ss = '00'] = isoMatch;
    const h = hh.padStart(2, '0');
    return {
      timestamp: `${y}-${m}-${d} ${h}:${mm}:${ss}`,
      date: `${y}-${m}-${d}`,
      time: `${h}:${mm}:${ss}`,
    };
  }

  // DD/MM/YYYY HH:MM:SS or DD-MM-YYYY HH:MM:SS
  const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh, min, ss = '00'] = dmyMatch;
    const date = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    const time = `${hh.padStart(2, '0')}:${min}:${ss}`;
    return { timestamp: `${date} ${time}`, date, time };
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(parsed);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    const h = get('hour') === '24' ? '00' : get('hour');
    const time = `${h}:${get('minute')}:${get('second')}`;
    return { timestamp: `${date} ${time}`, date, time };
  }

  return null;
}

function classifyHostSafety(rawHostOrIp: string): {
  allowed: boolean;
  isPrivateLan: boolean;
  reason: string;
} {
  const host = String(rawHostOrIp || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) {
    return { allowed: false, isPrivateLan: false, reason: 'Host or IP address is empty.' };
  }

  // Block loopback & metadata hosts strictly
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.startsWith('127.') ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return {
      allowed: false,
      isPrivateLan: false,
      reason: 'Loopback, link-local, and internal metadata addresses are blocked for security.',
    };
  }

  // Detect RFC1918 private LAN IPs (honest diagnostic for cloud-hosted apps)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map((n) => Number(n));
    if ([a, b, c, d].some((octet) => octet < 0 || octet > 255)) {
      return { allowed: false, isPrivateLan: false, reason: 'Invalid IPv4 address format.' };
    }
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return {
        allowed: false,
        isPrivateLan: true,
        reason:
          `Private office LAN IP (${a}.${b}.${c}.${d}) cannot be dialed directly from a cloud-hosted server. ` +
          `Configure the physical machine to push directly via ZKTeco/eSSL ADMS Push (/iclock/cdata) or run an on-site LAN Bridge posting to /api/biometric/push/<device_code>.`,
      };
    }
  }

  return { allowed: true, isPrivateLan: false, reason: '' };
}

function validateOutboundUrl(rawUrl: string): {
  ok: boolean;
  url?: URL;
  isPrivateLan?: boolean;
  error?: string;
} {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, error: 'API Endpoint URL is required for pull protocols.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid API Endpoint URL format. Include http:// or https://.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// endpoints are permitted.' };
  }
  const hostCheck = classifyHostSafety(parsed.hostname);
  if (!hostCheck.allowed) {
    return { ok: false, isPrivateLan: hostCheck.isPrivateLan, error: hostCheck.reason };
  }
  return { ok: true, url: parsed };
}

function getBaseServerUrl(req: Request): string {
  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL.trim())) {
    return process.env.APP_URL.trim().replace(/\/+$/, '');
  }
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function sanitizeDeviceForClient(
  row: BiometricDeviceRow & {
    location_name?: string | null;
    work_order_number?: string | null;
    punch_count?: number;
    access_count?: number;
  },
  req: Request,
  isAdmin: boolean
) {
  const baseUrl = getBaseServerUrl(req);
  const admsPushUrl = `${baseUrl}/iclock/cdata?SN=${encodeURIComponent(row.device_serial)}`;
  const bridgePushUrl = `${baseUrl}/api/biometric/push/${encodeURIComponent(row.device_code)}`;
  return {
    id: row.id,
    device_code: row.device_code,
    device_name: row.device_name,
    device_serial: row.device_serial,
    vendor: row.vendor,
    device_model: row.device_model,
    protocol: row.protocol,
    ip_address: isAdmin ? row.ip_address : '',
    port: isAdmin ? row.port : 0,
    api_endpoint_url: isAdmin ? row.api_endpoint_url : '',
    location_id: row.location_id,
    location_name: row.location_name || 'Unassigned Site',
    contract_id: row.contract_id,
    work_order_number: row.work_order_number || '',
    auth_username: isAdmin ? row.auth_username : '',
    has_auth_secret: Boolean(row.auth_secret_enc && row.auth_secret_enc.length > 0),
    has_push_token: Boolean(row.push_token_hash && row.push_token_hash.length > 0),
    sync_interval_minutes: row.sync_interval_minutes,
    auto_sync_enabled: row.auto_sync_enabled === 1,
    is_active: row.is_active === 1,
    connection_status: row.connection_status,
    last_heartbeat_at: row.last_heartbeat_at,
    last_tested_at: row.last_tested_at,
    last_sync_at: row.last_sync_at,
    last_error: row.last_error,
    notes: row.notes,
    punch_count: Number(row.punch_count || 0),
    access_count: Number(row.access_count || 0),
    adms_push_url: isAdmin ? admsPushUrl : '',
    bridge_push_url: isAdmin ? bridgePushUrl : '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function getUserDevicePermission(userId: number, deviceId: number): {
  can_view_logs: boolean;
  can_trigger_sync: boolean;
  can_manage_device: boolean;
} {
  const row = db
    .prepare(
      `SELECT can_view_logs, can_trigger_sync, can_manage_device
       FROM biometric_device_access
       WHERE user_id = ? AND device_id = ?`
    )
    .get(userId, deviceId) as
    | { can_view_logs: number; can_trigger_sync: number; can_manage_device: number }
    | undefined;
  return {
    can_view_logs: Boolean(row?.can_view_logs),
    can_trigger_sync: Boolean(row?.can_trigger_sync),
    can_manage_device: Boolean(row?.can_manage_device),
  };
}

/**
 * Ingest genuine machine punches into immutable `biometric_raw_punches` with:
 * - SHA-256 unique dedup_key (duplicate event prevention)
 * - Existing GK CMS Worker ID lookup via biometric_employee_mappings (NEVER alters existing Worker IDs)
 * - Full device_id, device_serial, device_event_id, verify_mode tracking
 */
function ingestMachinePunchesForDevice(
  device: BiometricDeviceRow,
  events: ParsedMachinePunch[],
  syncType: 'auto_sync' | 'manual_sync',
  triggeredByUserId: number | null,
  triggeredByLabel: string,
  fromDate = '',
  toDate = ''
): {
  sync_log_id: number;
  fetched_count: number;
  inserted_punches: number;
  duplicate_punches: number;
  unmapped_emp_codes: string[];
  mapped_worker_count: number;
} {
  const mappingRows = db
    .prepare(`SELECT LOWER(TRIM(device_emp_code)) AS emp_key, worker_id FROM biometric_employee_mappings WHERE is_active = 1`)
    .all() as Array<{ emp_key: string; worker_id: number }>;
  const mapByEmp = new Map<string, number>();
  for (const r of mappingRows) mapByEmp.set(r.emp_key, Number(r.worker_id));

  // Create sync log entry first so raw punches link to sync_log_id
  const logInsert = db
    .prepare(
      `INSERT INTO biometric_sync_logs (
        sync_type, status, from_date, to_date, fetched_count, inserted_punches, duplicate_punches,
        unmapped_emp_codes_json, error_message, http_status, triggered_by, triggered_by_name,
        device_id, device_serial, started_at, completed_at
      ) VALUES (?, 'success', ?, ?, ?, 0, 0, '[]', '', 200, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(
      syncType,
      fromDate,
      toDate,
      events.length,
      triggeredByUserId,
      triggeredByLabel,
      device.id,
      device.device_serial
    );
  const syncLogId = Number(logInsert.lastInsertRowid);

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO biometric_raw_punches (
      dedup_key, source_tx_id, source_type, device_serial,
      device_emp_code, device_emp_name, worker_id,
      punch_timestamp, punch_date, punch_time, punch_direction,
      raw_in_time, raw_out_time, raw_payload_json, sync_log_id, imported_by,
      device_id, device_event_id, verify_mode
    ) VALUES (?, ?, 'cloud_api', ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?)`
  );

  let inserted = 0;
  let duplicates = 0;
  const unmappedSet = new Set<string>();
  const mappedWorkerIds = new Set<number>();
  let minDate = fromDate;
  let maxDate = toDate;
  let lastInsertedPunch: LatestPunchSummary | null = null;

  const runTx = db.transaction(() => {
    for (const ev of events) {
      const empClean = ev.device_emp_code.trim();
      if (!empClean || !ev.punch_timestamp || !ev.punch_date) continue;

      if (!minDate || ev.punch_date < minDate) minDate = ev.punch_date;
      if (!maxDate || ev.punch_date > maxDate) maxDate = ev.punch_date;

      const mappedWorkerId = mapByEmp.get(empClean.toLowerCase()) ?? null;
      if (mappedWorkerId) {
        mappedWorkerIds.add(mappedWorkerId);
      } else {
        unmappedSet.add(empClean);
      }

      const dedupKey = buildPunchDedupKey({
        source_tx_id: ev.device_event_id ? `${device.device_serial}:${ev.device_event_id}` : '',
        device_serial: device.device_serial,
        device_emp_code: empClean,
        punch_timestamp: ev.punch_timestamp,
        punch_direction: ev.punch_direction,
      });

      const cooldownCheck = checkPunchCooldownStatus({
        workerId: mappedWorkerId,
        deviceEmpCode: empClean,
        candidateTimestamp: ev.punch_timestamp,
      });

      const info = insertStmt.run(
        dedupKey,
        ev.device_event_id,
        device.device_serial,
        empClean,
        ev.device_emp_name,
        mappedWorkerId,
        ev.punch_timestamp,
        ev.punch_date,
        ev.punch_time,
        ev.punch_direction,
        JSON.stringify({
          protocol: device.protocol,
          device_code: device.device_code,
          device_serial: device.device_serial,
          verify_mode: ev.verify_mode,
          raw: ev.raw_payload,
        }),
        syncLogId,
        triggeredByUserId,
        device.id,
        ev.device_event_id,
        ev.verify_mode
      );

      if (info.changes > 0) {
        inserted += 1;
        if (!cooldownCheck.withinCooldown) {
          lastInsertedPunch = {
            person_name: ev.device_emp_name || empClean,
            person_code: empClean,
            punch_time: ev.punch_time,
            direction: ev.punch_direction || 'PUNCH',
            source: device.device_name || device.device_serial || 'Biometric Machine',
          };
        }
      } else {
        duplicates += 1;
      }
    }
  });
  runTx();

  const unmappedList = Array.from(unmappedSet).sort();
  db.prepare(
    `UPDATE biometric_sync_logs
     SET from_date = ?, to_date = ?, inserted_punches = ?, duplicate_punches = ?,
         unmapped_emp_codes_json = ?, completed_at = datetime('now')
     WHERE id = ?`
  ).run(minDate, maxDate, inserted, duplicates, JSON.stringify(unmappedList), syncLogId);

  db.prepare(
    `UPDATE biometric_devices
     SET connection_status = 'online',
         last_heartbeat_at = datetime('now'),
         last_sync_at = datetime('now'),
         last_error = '',
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(device.id);

  if (inserted > 0) {
    broadcastPunchingUpdate({
      reason: 'biometric_push',
      punch_date: maxDate || minDate,
      inserted_count: inserted,
      latest_punch: lastInsertedPunch,
    });
  }

  return {
    sync_log_id: syncLogId,
    fetched_count: events.length,
    inserted_punches: inserted,
    duplicate_punches: duplicates,
    unmapped_emp_codes: unmappedList,
    mapped_worker_count: mappedWorkerIds.size,
  };
}

function recordDeviceErrorLog(
  device: BiometricDeviceRow,
  syncType: 'test_connection' | 'manual_sync',
  errorMessage: string,
  httpStatus: number | null,
  triggeredByUserId: number | null,
  triggeredByName: string,
  fromDate = '',
  toDate = '',
  nextStatus: 'offline' | 'error' = 'error'
) {
  db.prepare(
    `INSERT INTO biometric_sync_logs (
      sync_type, status, from_date, to_date, fetched_count, inserted_punches, duplicate_punches,
      unmapped_emp_codes_json, error_message, http_status, triggered_by, triggered_by_name,
      device_id, device_serial, started_at, completed_at
    ) VALUES (?, 'failed', ?, ?, 0, 0, 0, '[]', ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(
    syncType,
    fromDate,
    toDate,
    errorMessage.slice(0, 800),
    httpStatus,
    triggeredByUserId,
    triggeredByName,
    device.id,
    device.device_serial
  );

  db.prepare(
    `UPDATE biometric_devices
     SET connection_status = ?,
         last_tested_at = datetime('now'),
         last_error = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextStatus, errorMessage.slice(0, 500), device.id);
}

// ============================================================================
// 1. DIRECT PHYSICAL MACHINE PUSH — ZKTeco / eSSL ADMS iClock Protocol
//    Mounted at root `/` so physical machines send directly to:
//      GET  /iclock/cdata?SN=<serial>&options=all&token=<push_token>
//      POST /iclock/cdata?SN=<serial>&table=ATTLOG&token=<push_token>
//      GET  /iclock/getrequest?SN=<serial>&token=<push_token>
// ============================================================================
function authenticatePushDeviceBySerial(req: Request): { device?: BiometricDeviceRow; error?: string; status?: number } {
  const sn = String(req.query.SN || req.query.sn || req.headers['x-device-serial'] || '').trim();
  if (!sn) return { error: 'Missing device serial (SN).', status: 400 };

  const device = db
    .prepare(`SELECT * FROM biometric_devices WHERE UPPER(TRIM(device_serial)) = UPPER(?) AND is_active = 1`)
    .get(sn) as BiometricDeviceRow | undefined;

  if (!device) {
    return { error: `Unregistered or inactive device serial: ${sn}`, status: 404 };
  }

  const providedToken = String(
    req.headers['x-device-token'] ||
      (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : '') ||
      req.query.token ||
      ''
  ).trim();

  if (!device.push_token_hash) {
    return { error: 'Device push token is not configured in Admin Device Management.', status: 401 };
  }
  if (!providedToken || !timingSafeHexEqual(sha256Hex(providedToken), device.push_token_hash)) {
    return { error: 'Unauthorized device push token.', status: 401 };
  }

  return { device };
}

biometricIclockRouter.get('/iclock/cdata', (req: Request, res: Response) => {
  const auth = authenticatePushDeviceBySerial(req);
  if (!auth.device) {
    res.status(auth.status || 401).type('text/plain').send(`ERROR: ${auth.error}`);
    return;
  }

  db.prepare(
    `UPDATE biometric_devices
     SET connection_status = 'online',
         last_heartbeat_at = datetime('now'),
         last_error = '',
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(auth.device.id);

  // Standard ZKTeco ADMS handshake response
  res
    .status(200)
    .type('text/plain')
    .send(
      [
        `GET OPTION FROM: ${auth.device.device_serial}`,
        'ATTLOGStamp=0',
        'OPERLOGStamp=9999',
        'ATTPHOTOStamp=None',
        'ErrorDelay=30',
        'Delay=10',
        'TransTimes=00:00;14:05',
        'TransInterval=1',
        'TransFlag=TransData AttLog',
        'Realtime=1',
        'Encrypt=None',
      ].join('\n')
    );
});

biometricIclockRouter.post(
  '/iclock/cdata',
  express.text({ type: ['text/plain', 'application/octet-stream', 'application/x-www-form-urlencoded', '*/*'], limit: '2mb' }),
  (req: Request, res: Response) => {
    const auth = authenticatePushDeviceBySerial(req);
    if (!auth.device) {
      res.status(auth.status || 401).type('text/plain').send(`ERROR: ${auth.error}`);
      return;
    }

    const table = String(req.query.table || req.query.TABLE || 'ATTLOG').trim().toUpperCase();
    if (table !== 'ATTLOG') {
      // Acknowledge OPERLOG / non-attendance tables cleanly while updating heartbeat
      db.prepare(
        `UPDATE biometric_devices
         SET connection_status = 'online', last_heartbeat_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(auth.device.id);
      res.status(200).type('text/plain').send('OK: 0');
      return;
    }

    const rawBody = typeof req.body === 'string' ? req.body : '';
    const lines = rawBody
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('OPLOG'));

    const parsedEvents: ParsedMachinePunch[] = [];
    for (const line of lines) {
      // ZKTeco ADMS ATTLOG tab-separated format:
      // PIN\tYYYY-MM-DD HH:MM:SS\tStatus\tVerify\tWorkCode\tReserved1\tReserved2
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      const empCode = String(parts[0] || '').trim();
      const rawTs = String(parts[1] || '').trim();
      const statusCol = parts[2] ?? '';
      const verifyCol = parts[3] ?? '';
      const tsParts = normalizeTimestampParts(rawTs);
      if (!empCode || !tsParts) continue;

      parsedEvents.push({
        device_event_id: `ADMS-${empCode}-${tsParts.timestamp.replace(/[^\d]/g, '')}`,
        device_emp_code: empCode,
        device_emp_name: '',
        punch_timestamp: tsParts.timestamp,
        punch_date: tsParts.date,
        punch_time: tsParts.time,
        punch_direction: normalizeDirection(statusCol),
        verify_mode: normalizeVerifyMode(verifyCol),
        raw_payload: { line, table },
      });
    }

    if (parsedEvents.length === 0) {
      db.prepare(
        `UPDATE biometric_devices
         SET connection_status = 'online', last_heartbeat_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(auth.device.id);
      res.status(200).type('text/plain').send('OK: 0');
      return;
    }

    const result = ingestMachinePunchesForDevice(
      auth.device,
      parsedEvents,
      'auto_sync',
      null,
      `ADMS Push (${auth.device.device_serial})`
    );

    res.status(200).type('text/plain').send(`OK: ${result.inserted_punches}`);
  }
);

biometricIclockRouter.get('/iclock/getrequest', (req: Request, res: Response) => {
  const auth = authenticatePushDeviceBySerial(req);
  if (!auth.device) {
    res.status(auth.status || 401).type('text/plain').send(`ERROR: ${auth.error}`);
    return;
  }

  db.prepare(
    `UPDATE biometric_devices
     SET connection_status = 'online', last_heartbeat_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(auth.device.id);

  res.status(200).type('text/plain').send('OK');
});

// ============================================================================
// 2. LOCAL LAN BRIDGE / REALTIME WEBHOOK PUSH
//    POST /api/biometric/push/:deviceCode
//    Headers: X-Device-Token: <push_token> (or Authorization: Bearer <push_token>)
//    Body: { device_serial?: string, events: [{ event_id?, emp_code, emp_name?, timestamp, direction?, verify_mode? }] }
// ============================================================================
biometricDevicesRouter.post('/biometric/push/:deviceCode', (req: Request, res: Response) => {
  try {
    const deviceCode = String(req.params.deviceCode || '').trim();
    if (!deviceCode) {
      res.status(400).json({ error: 'Device code is required.' });
      return;
    }

    const device = db
      .prepare(`SELECT * FROM biometric_devices WHERE UPPER(TRIM(device_code)) = UPPER(?) AND is_active = 1`)
      .get(deviceCode) as BiometricDeviceRow | undefined;

    if (!device) {
      res.status(404).json({ error: 'Registered active biometric device not found for this device code.' });
      return;
    }

    const providedToken = String(
      req.headers['x-device-token'] ||
        (typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
          ? req.headers.authorization.slice(7)
          : '') ||
        ''
    ).trim();

    if (!device.push_token_hash || !providedToken || !timingSafeHexEqual(sha256Hex(providedToken), device.push_token_hash)) {
      res.status(401).json({ error: 'Invalid or missing device push token.' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const bodySerial = String(body.device_serial || '').trim();
    if (bodySerial && bodySerial.toUpperCase() !== device.device_serial.toUpperCase()) {
      res.status(400).json({ error: 'Device serial mismatch for this push endpoint.' });
      return;
    }

    const rawEvents = Array.isArray(body.events) ? body.events : [];
    if (rawEvents.length === 0) {
      // Heartbeat-only push
      db.prepare(
        `UPDATE biometric_devices
         SET connection_status = 'online', last_heartbeat_at = datetime('now'), last_error = '', updated_at = datetime('now')
         WHERE id = ?`
      ).run(device.id);
      res.json({
        ok: true,
        device_code: device.device_code,
        device_serial: device.device_serial,
        heartbeat_only: true,
        inserted_punches: 0,
        duplicate_punches: 0,
        unmapped_emp_codes: [],
      });
      return;
    }

    if (rawEvents.length > 5000) {
      res.status(400).json({ error: 'Maximum 5000 punch events per push batch.' });
      return;
    }

    const parsedEvents: ParsedMachinePunch[] = [];
    for (const item of rawEvents) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const empCode = String(obj.emp_code || obj.device_emp_code || obj.pin || obj.employee_id || '').trim();
      const rawTs = String(obj.timestamp || obj.punch_timestamp || obj.punch_time || obj.time || '').trim();
      const tsParts = normalizeTimestampParts(rawTs);
      if (!empCode || !tsParts) continue;

      parsedEvents.push({
        device_event_id: String(obj.event_id || obj.device_event_id || obj.tx_id || '').trim(),
        device_emp_code: empCode,
        device_emp_name: String(obj.emp_name || obj.device_emp_name || obj.name || '').trim().slice(0, 120),
        punch_timestamp: tsParts.timestamp,
        punch_date: tsParts.date,
        punch_time: tsParts.time,
        punch_direction: normalizeDirection(obj.direction ?? obj.punch_direction ?? obj.status),
        verify_mode: normalizeVerifyMode(obj.verify_mode ?? obj.verify ?? ''),
        raw_payload: obj,
      });
    }

    const result = ingestMachinePunchesForDevice(
      device,
      parsedEvents,
      'auto_sync',
      null,
      `Bridge Push (${device.device_code})`
    );

    res.json({
      ok: true,
      device_id: device.id,
      device_code: device.device_code,
      device_serial: device.device_serial,
      ...result,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to ingest device push events.' });
  }
});

// ============================================================================
// 3. MULTI-DEVICE HEALTH & CRUD (Admin manages; granted users can view/sync)
// ============================================================================
biometricDevicesRouter.get('/biometric/devices/health', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const isAdmin = user.role === 'admin';

  const rows = isAdmin
    ? (db
        .prepare(
          `SELECT id, device_code, device_name, device_serial, protocol, connection_status,
                  last_heartbeat_at, last_sync_at, last_error, is_active
           FROM biometric_devices WHERE is_active = 1 ORDER BY id ASC`
        )
        .all() as Array<Pick<BiometricDeviceRow, 'id' | 'device_code' | 'device_name' | 'device_serial' | 'protocol' | 'connection_status' | 'last_heartbeat_at' | 'last_sync_at' | 'last_error' | 'is_active'>>)
    : (db
        .prepare(
          `SELECT d.id, d.device_code, d.device_name, d.device_serial, d.protocol, d.connection_status,
                  d.last_heartbeat_at, d.last_sync_at, d.last_error, d.is_active
           FROM biometric_devices d
           JOIN biometric_device_access a ON a.device_id = d.id AND a.user_id = ? AND a.can_view_logs = 1
           WHERE d.is_active = 1
           ORDER BY d.id ASC`
        )
        .all(user.id) as Array<Pick<BiometricDeviceRow, 'id' | 'device_code' | 'device_name' | 'device_serial' | 'protocol' | 'connection_status' | 'last_heartbeat_at' | 'last_sync_at' | 'last_error' | 'is_active'>>);

  const online = rows.filter((d) => d.connection_status === 'online').length;
  const offlineOrError = rows.filter((d) => d.connection_status === 'offline' || d.connection_status === 'error').length;
  const notConfigured = rows.filter((d) => d.connection_status === 'not_configured').length;

  res.json({
    ok: true,
    total_active_devices: rows.length,
    online_devices: online,
    offline_or_error_devices: offlineOrError,
    not_configured_devices: notConfigured,
    warning:
      rows.length === 0
        ? 'No physical punching machines registered yet.'
        : offlineOrError > 0
        ? `${offlineOrError} punching machine(s) are offline or reporting sync errors. No attendance is fabricated while offline.`
        : online === 0
        ? 'Registered punching machines have not synced live events yet.'
        : '',
    devices: rows,
  });
});

biometricDevicesRouter.get('/biometric/devices', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const isAdmin = user.role === 'admin';
  const includeInactive = isAdmin && String(req.query.include_inactive || '') === '1';

  const rows = isAdmin
    ? (db
        .prepare(
          `SELECT d.*,
                  l.name AS location_name,
                  c.work_order_number,
                  (SELECT COUNT(*) FROM biometric_raw_punches rp WHERE rp.device_id = d.id OR (rp.device_id IS NULL AND UPPER(TRIM(rp.device_serial)) = UPPER(TRIM(d.device_serial)))) AS punch_count,
                  (SELECT COUNT(*) FROM biometric_device_access a WHERE a.device_id = d.id) AS access_count
           FROM biometric_devices d
           LEFT JOIN locations l ON l.id = d.location_id
           LEFT JOIN contracts c ON c.id = d.contract_id
           ${includeInactive ? '' : 'WHERE d.is_active = 1'}
           ORDER BY d.is_active DESC, d.id ASC`
        )
        .all() as Array<
        BiometricDeviceRow & {
          location_name: string | null;
          work_order_number: string | null;
          punch_count: number;
          access_count: number;
        }
      >)
    : (db
        .prepare(
          `SELECT d.*,
                  l.name AS location_name,
                  c.work_order_number,
                  (SELECT COUNT(*) FROM biometric_raw_punches rp WHERE rp.device_id = d.id OR (rp.device_id IS NULL AND UPPER(TRIM(rp.device_serial)) = UPPER(TRIM(d.device_serial)))) AS punch_count,
                  0 AS access_count,
                  a.can_view_logs,
                  a.can_trigger_sync
           FROM biometric_devices d
           JOIN biometric_device_access a ON a.device_id = d.id AND a.user_id = ? AND a.can_view_logs = 1
           LEFT JOIN locations l ON l.id = d.location_id
           LEFT JOIN contracts c ON c.id = d.contract_id
           WHERE d.is_active = 1
           ORDER BY d.id ASC`
        )
        .all(user.id) as Array<
        BiometricDeviceRow & {
          location_name: string | null;
          work_order_number: string | null;
          punch_count: number;
          access_count: number;
          can_view_logs?: number;
          can_trigger_sync?: number;
        }
      >);

  const locations = db.prepare(`SELECT id, name FROM locations ORDER BY name ASC`).all();
  const contracts = db
    .prepare(
      `SELECT id, location_id, work_order_number, client_name
       FROM contracts WHERE COALESCE(is_deleted, 0) = 0 ORDER BY work_order_number ASC`
    )
    .all();

  res.json({
    ok: true,
    is_admin: isAdmin,
    devices: rows.map((r) => ({
      ...sanitizeDeviceForClient(r, req, isAdmin),
      can_view_logs: isAdmin ? true : Boolean((r as { can_view_logs?: number }).can_view_logs),
      can_trigger_sync: isAdmin ? true : Boolean((r as { can_trigger_sync?: number }).can_trigger_sync),
      can_manage_device: isAdmin,
    })),
    locations,
    contracts,
  });
});

biometricDevicesRouter.post('/biometric/devices', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  try {
    const b = (req.body || {}) as Record<string, unknown>;
    const device_name = String(b.device_name || '').trim();
    const device_serial = String(b.device_serial || '').trim();
    const protocol = String(b.protocol || 'zkteco_adms_push').trim() as BiometricProtocol;

    if (!device_name || device_name.length > 120) {
      res.status(400).json({ error: 'Device name is required (max 120 characters).' });
      return;
    }
    if (!device_serial || device_serial.length > 80) {
      res.status(400).json({ error: 'Device serial number is required (max 80 characters).' });
      return;
    }
    if (!VALID_PROTOCOLS.has(protocol)) {
      res.status(400).json({ error: 'Unsupported biometric device protocol.' });
      return;
    }

    const dupSerial = db
      .prepare(`SELECT id FROM biometric_devices WHERE UPPER(TRIM(device_serial)) = UPPER(?)`)
      .get(device_serial);
    if (dupSerial) {
      res.status(409).json({ error: `A punching machine with serial "${device_serial}" already exists.` });
      return;
    }

    const rawCode = String(b.device_code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const nextNum =
      Number((db.prepare(`SELECT COALESCE(MAX(id), 0) + 1 AS n FROM biometric_devices`).get() as { n: number })?.n || 1);
    const device_code = rawCode || `DEV-${String(nextNum).padStart(2, '0')}`;

    const dupCode = db
      .prepare(`SELECT id FROM biometric_devices WHERE UPPER(TRIM(device_code)) = UPPER(?)`)
      .get(device_code);
    if (dupCode) {
      res.status(409).json({ error: `Device code "${device_code}" is already in use.` });
      return;
    }

    const vendor = String(b.vendor || 'ZKTeco').trim().slice(0, 80);
    const device_model = String(b.device_model || 'ZK902').trim().slice(0, 80);
    const ip_address = String(b.ip_address || '').trim().slice(0, 80);
    const port = Math.min(65535, Math.max(1, Number(b.port || 4370) || 4370));
    const api_endpoint_url = String(b.api_endpoint_url || '').trim().slice(0, 300);
    const location_id = b.location_id ? Number(b.location_id) : null;
    const contract_id = b.contract_id ? Number(b.contract_id) : null;
    const auth_username = String(b.auth_username || '').trim().slice(0, 120);
    const auth_secret_plain = String(b.auth_secret || '').trim();
    const auth_secret_enc = auth_secret_plain ? encryptBankSecret(auth_secret_plain) : '';
    const sync_interval_minutes = Math.min(1440, Math.max(5, Number(b.sync_interval_minutes || 15) || 15));
    const auto_sync_enabled = b.auto_sync_enabled ? 1 : 0;
    const notes = String(b.notes || '').trim().slice(0, 500);

    // Always provision a secure random push token for ADMS / Bridge push authentication
    const generatedPushToken = generateDevicePushToken();
    const push_token_enc = encryptBankSecret(generatedPushToken);
    const push_token_hash = sha256Hex(generatedPushToken);

    const info = db
      .prepare(
        `INSERT INTO biometric_devices (
          device_code, device_name, device_serial, vendor, device_model, protocol,
          ip_address, port, api_endpoint_url, location_id, contract_id,
          auth_username, auth_secret_enc, push_token_enc, push_token_hash,
          sync_interval_minutes, auto_sync_enabled, is_active, connection_status,
          notes, created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'not_configured', ?, ?, ?, datetime('now'), datetime('now'))`
      )
      .run(
        device_code,
        device_name,
        device_serial,
        vendor,
        device_model,
        protocol,
        ip_address,
        port,
        api_endpoint_url,
        location_id,
        contract_id,
        auth_username,
        auth_secret_enc,
        push_token_enc,
        push_token_hash,
        sync_interval_minutes,
        auto_sync_enabled,
        notes,
        req.user!.id,
        req.user!.id
      );

    const created = db
      .prepare(
        `SELECT d.*, l.name AS location_name, c.work_order_number
         FROM biometric_devices d
         LEFT JOIN locations l ON l.id = d.location_id
         LEFT JOIN contracts c ON c.id = d.contract_id
         WHERE d.id = ?`
      )
      .get(info.lastInsertRowid) as BiometricDeviceRow & { location_name?: string; work_order_number?: string };

    logActivity(
      req.user,
      'BIOMETRIC_DEVICE_CREATED',
      'biometric_device',
      created.id,
      `Added punching machine ${created.device_code} (${created.device_name}, SN: ${created.device_serial}, protocol: ${created.protocol})`
    );

    res.status(201).json({
      ok: true,
      device: sanitizeDeviceForClient(created, req, true),
      generated_push_token: generatedPushToken,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create biometric device.' });
  }
});

biometricDevicesRouter.put('/biometric/devices/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid device ID.' });
      return;
    }

    const existing = db.prepare(`SELECT * FROM biometric_devices WHERE id = ?`).get(id) as BiometricDeviceRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Biometric device not found.' });
      return;
    }

    const b = (req.body || {}) as Record<string, unknown>;
    const device_name = b.device_name !== undefined ? String(b.device_name).trim() : existing.device_name;
    const device_serial = b.device_serial !== undefined ? String(b.device_serial).trim() : existing.device_serial;
    const protocol = (b.protocol !== undefined ? String(b.protocol).trim() : existing.protocol) as BiometricProtocol;

    if (!device_name) {
      res.status(400).json({ error: 'Device name is required.' });
      return;
    }
    if (!device_serial) {
      res.status(400).json({ error: 'Device serial is required.' });
      return;
    }
    if (!VALID_PROTOCOLS.has(protocol)) {
      res.status(400).json({ error: 'Unsupported protocol.' });
      return;
    }

    const serialConflict = db
      .prepare(`SELECT id FROM biometric_devices WHERE UPPER(TRIM(device_serial)) = UPPER(?) AND id != ?`)
      .get(device_serial, id);
    if (serialConflict) {
      res.status(409).json({ error: `Another machine already uses serial "${device_serial}".` });
      return;
    }

    const vendor = b.vendor !== undefined ? String(b.vendor).trim().slice(0, 80) : existing.vendor;
    const device_model = b.device_model !== undefined ? String(b.device_model).trim().slice(0, 80) : existing.device_model;
    const ip_address = b.ip_address !== undefined ? String(b.ip_address).trim().slice(0, 80) : existing.ip_address;
    const port = b.port !== undefined ? Math.min(65535, Math.max(1, Number(b.port) || 4370)) : existing.port;
    const api_endpoint_url =
      b.api_endpoint_url !== undefined ? String(b.api_endpoint_url).trim().slice(0, 300) : existing.api_endpoint_url;
    const location_id =
      b.location_id !== undefined ? (b.location_id ? Number(b.location_id) : null) : existing.location_id;
    const contract_id =
      b.contract_id !== undefined ? (b.contract_id ? Number(b.contract_id) : null) : existing.contract_id;
    const auth_username =
      b.auth_username !== undefined ? String(b.auth_username).trim().slice(0, 120) : existing.auth_username;
    const newSecret = typeof b.auth_secret === 'string' ? b.auth_secret.trim() : '';
    const auth_secret_enc = newSecret ? encryptBankSecret(newSecret) : existing.auth_secret_enc;
    const sync_interval_minutes =
      b.sync_interval_minutes !== undefined
        ? Math.min(1440, Math.max(5, Number(b.sync_interval_minutes) || 15))
        : existing.sync_interval_minutes;
    const auto_sync_enabled =
      b.auto_sync_enabled !== undefined ? (b.auto_sync_enabled ? 1 : 0) : existing.auto_sync_enabled;
    const is_active = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;
    const notes = b.notes !== undefined ? String(b.notes).trim().slice(0, 500) : existing.notes;

    // Ensure push token exists even for migrated legacy rows
    let push_token_enc = existing.push_token_enc;
    let push_token_hash = existing.push_token_hash;
    let generated_push_token: string | undefined;
    if (!push_token_hash) {
      generated_push_token = generateDevicePushToken();
      push_token_enc = encryptBankSecret(generated_push_token);
      push_token_hash = sha256Hex(generated_push_token);
    }

    db.prepare(
      `UPDATE biometric_devices
       SET device_name = ?, device_serial = ?, vendor = ?, device_model = ?, protocol = ?,
           ip_address = ?, port = ?, api_endpoint_url = ?, location_id = ?, contract_id = ?,
           auth_username = ?, auth_secret_enc = ?, push_token_enc = ?, push_token_hash = ?,
           sync_interval_minutes = ?, auto_sync_enabled = ?, is_active = ?, notes = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      device_name,
      device_serial,
      vendor,
      device_model,
      protocol,
      ip_address,
      port,
      api_endpoint_url,
      location_id,
      contract_id,
      auth_username,
      auth_secret_enc,
      push_token_enc,
      push_token_hash,
      sync_interval_minutes,
      auto_sync_enabled,
      is_active,
      notes,
      req.user!.id,
      id
    );

    const updated = db
      .prepare(
        `SELECT d.*, l.name AS location_name, c.work_order_number
         FROM biometric_devices d
         LEFT JOIN locations l ON l.id = d.location_id
         LEFT JOIN contracts c ON c.id = d.contract_id
         WHERE d.id = ?`
      )
      .get(id) as BiometricDeviceRow & { location_name?: string; work_order_number?: string };

    logActivity(
      req.user,
      'BIOMETRIC_DEVICE_UPDATED',
      'biometric_device',
      id,
      `Updated punching machine ${updated.device_code} (${updated.device_name})`
    );

    res.json({
      ok: true,
      device: sanitizeDeviceForClient(updated, req, true),
      ...(generated_push_token ? { generated_push_token } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update biometric device.' });
  }
});

biometricDevicesRouter.delete('/biometric/devices/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const existing = db.prepare(`SELECT * FROM biometric_devices WHERE id = ?`).get(id) as BiometricDeviceRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Biometric device not found.' });
    return;
  }

  // Soft-disable so historical punch events and audit trails are never destroyed
  db.prepare(
    `UPDATE biometric_devices
     SET is_active = 0, auto_sync_enabled = 0, connection_status = 'offline', updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.user!.id, id);

  logActivity(
    req.user,
    'BIOMETRIC_DEVICE_DISABLED',
    'biometric_device',
    id,
    `Disabled punching machine ${existing.device_code} (${existing.device_name}). Historical punch logs preserved.`
  );

  res.json({ ok: true, message: 'Device disabled. Historical machine punch records and audit logs remain preserved.' });
});

biometricDevicesRouter.post(
  '/biometric/devices/:id/rotate-token',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM biometric_devices WHERE id = ?`).get(id) as BiometricDeviceRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Biometric device not found.' });
      return;
    }

    const newToken = generateDevicePushToken();
    db.prepare(
      `UPDATE biometric_devices
       SET push_token_enc = ?, push_token_hash = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(encryptBankSecret(newToken), sha256Hex(newToken), req.user!.id, id);

    logActivity(
      req.user,
      'BIOMETRIC_DEVICE_TOKEN_ROTATED',
      'biometric_device',
      id,
      `Rotated push authentication token for ${existing.device_code} (${existing.device_serial})`
    );

    const baseUrl = getBaseServerUrl(req);
    res.json({
      ok: true,
      device_id: id,
      device_code: existing.device_code,
      generated_push_token: newToken,
      adms_push_url: `${baseUrl}/iclock/cdata?SN=${encodeURIComponent(existing.device_serial)}&token=${encodeURIComponent(newToken)}`,
      bridge_push_url: `${baseUrl}/api/biometric/push/${encodeURIComponent(existing.device_code)}`,
    });
  }
);

// ============================================================================
// 4. CONNECTIVITY TESTING & REAL PROTOCOL PULL SYNC
// ============================================================================
biometricDevicesRouter.post(
  '/biometric/devices/:id/test-connection',
  requireAuth,
  requireRole('admin'),
  async (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const device = db.prepare(`SELECT * FROM biometric_devices WHERE id = ?`).get(id) as BiometricDeviceRow | undefined;
    if (!device) {
      res.status(404).json({ error: 'Biometric device not found.' });
      return;
    }

    const startedMs = Date.now();

    // Push-based protocols: evaluate push token readiness + real recent heartbeat (NEVER fake online)
    if (device.protocol === 'zkteco_adms_push' || device.protocol === 'local_bridge_push') {
      const baseUrl = getBaseServerUrl(req);
      const endpointUrl =
        device.protocol === 'zkteco_adms_push'
          ? `${baseUrl}/iclock/cdata?SN=${encodeURIComponent(device.device_serial)}`
          : `${baseUrl}/api/biometric/push/${encodeURIComponent(device.device_code)}`;

      const hasToken = Boolean(device.push_token_hash);
      let isRecentlyOnline = false;
      if (device.last_heartbeat_at) {
        const hb = new Date(
          /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(device.last_heartbeat_at)
            ? device.last_heartbeat_at.replace(' ', 'T') + 'Z'
            : device.last_heartbeat_at
        );
        if (!Number.isNaN(hb.getTime())) {
          const ageMinutes = (Date.now() - hb.getTime()) / 60000;
          isRecentlyOnline = ageMinutes <= Math.max(30, device.sync_interval_minutes * 2);
        }
      }

      const nextStatus: BiometricDeviceRow['connection_status'] = !hasToken
        ? 'not_configured'
        : isRecentlyOnline
        ? 'online'
        : 'offline';

      const msg = !hasToken
        ? 'Push token is not provisioned yet. Generate/rotate a push token first.'
        : isRecentlyOnline
        ? `Device "${device.device_name}" is actively pushing real events (last heartbeat: ${device.last_heartbeat_at} UTC).`
        : device.last_heartbeat_at
        ? `No recent heartbeat from machine (last seen ${device.last_heartbeat_at} UTC). Verify the physical machine or LAN bridge can reach ${endpointUrl}.`
        : `Push endpoint is active and ready at ${endpointUrl}, but no physical machine heartbeat has been received yet.`;

      db.prepare(
        `UPDATE biometric_devices
         SET connection_status = ?, last_tested_at = datetime('now'), last_error = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextStatus, nextStatus === 'online' ? '' : msg, device.id);

      db.prepare(
        `INSERT INTO biometric_sync_logs (
          sync_type, status, fetched_count, inserted_punches, duplicate_punches,
          unmapped_emp_codes_json, error_message, http_status, triggered_by, triggered_by_name,
          device_id, device_serial, started_at, completed_at
        ) VALUES ('test_connection', ?, 0, 0, 0, '[]', ?, 200, ?, ?, ?, ?, datetime('now'), datetime('now'))`
      ).run(
        nextStatus === 'online' ? 'success' : 'failed',
        nextStatus === 'online' ? '' : msg,
        req.user!.id,
        req.user!.full_name,
        device.id,
        device.device_serial
      );

      res.json({
        ok: nextStatus === 'online',
        reachable: isRecentlyOnline,
        status: nextStatus,
        latency_ms: Date.now() - startedMs,
        endpoint: endpointUrl,
        message: msg,
      });
      return;
    }

    // Pull-based HTTP/API protocols: validate URL safety & private LAN honesty before any network call
    const targetUrlStr =
      device.api_endpoint_url ||
      (device.ip_address ? `http://${device.ip_address}:${device.port}` : '');
    const check = validateOutboundUrl(targetUrlStr);
    if (!check.ok || !check.url) {
      recordDeviceErrorLog(
        device,
        'test_connection',
        check.error || 'Invalid device endpoint URL.',
        0,
        req.user!.id,
        req.user!.full_name,
        '',
        '',
        check.isPrivateLan ? 'offline' : 'error'
      );
      res.status(200).json({
        ok: false,
        reachable: false,
        status: check.isPrivateLan ? 'offline' : 'error',
        is_private_lan: Boolean(check.isPrivateLan),
        latency_ms: Date.now() - startedMs,
        message: check.error,
      });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const headers: Record<string, string> = { Accept: 'application/json, text/plain, */*' };
      const plainSecret = device.auth_secret_enc ? decryptBankSecret(device.auth_secret_enc) : '';
      if (device.auth_username && plainSecret) {
        headers.Authorization = `Basic ${Buffer.from(`${device.auth_username}:${plainSecret}`, 'utf8').toString('base64')}`;
      } else if (plainSecret) {
        headers.Authorization = `Bearer ${plainSecret}`;
      }

      const probeResp = await fetch(check.url.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedMs;
      const reachable = probeResp.status < 500;
      const nextStatus: BiometricDeviceRow['connection_status'] = reachable ? 'online' : 'error';
      const msg = reachable
        ? `Endpoint responded with HTTP ${probeResp.status} in ${latencyMs} ms.`
        : `Endpoint returned server error HTTP ${probeResp.status} in ${latencyMs} ms.`;

      db.prepare(
        `UPDATE biometric_devices
         SET connection_status = ?, last_tested_at = datetime('now'),
             last_heartbeat_at = CASE WHEN ? = 'online' THEN datetime('now') ELSE last_heartbeat_at END,
             last_error = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextStatus, nextStatus, reachable ? '' : msg, device.id);

      db.prepare(
        `INSERT INTO biometric_sync_logs (
          sync_type, status, fetched_count, inserted_punches, duplicate_punches,
          unmapped_emp_codes_json, error_message, http_status, triggered_by, triggered_by_name,
          device_id, device_serial, started_at, completed_at
        ) VALUES ('test_connection', ?, 0, 0, 0, '[]', ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
      ).run(
        reachable ? 'success' : 'failed',
        reachable ? '' : msg,
        probeResp.status,
        req.user!.id,
        req.user!.full_name,
        device.id,
        device.device_serial
      );

      res.json({
        ok: reachable,
        reachable,
        status: nextStatus,
        http_status: probeResp.status,
        latency_ms: latencyMs,
        message: msg,
      });
    } catch (err) {
      const latencyMs = Date.now() - startedMs;
      const errMsg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Connection timed out after 6 seconds. Machine or cloud API is unreachable.'
          : err instanceof Error
          ? `Connection failed: ${err.message}`
          : 'Connection failed.';

      recordDeviceErrorLog(device, 'test_connection', errMsg, 0, req.user!.id, req.user!.full_name, '', '', 'offline');
      res.json({
        ok: false,
        reachable: false,
        status: 'offline',
        latency_ms: latencyMs,
        message: errMsg,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
);

biometricDevicesRouter.post('/biometric/devices/:id/sync', requireAuth, async (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const user = req.user!;
  const isAdmin = user.role === 'admin';
  if (!isAdmin) {
    const perm = getUserDevicePermission(user.id, id);
    if (!perm.can_trigger_sync) {
      res.status(403).json({ error: 'You do not have permission to trigger sync on this punching machine.' });
      return;
    }
  }

  const device = db.prepare(`SELECT * FROM biometric_devices WHERE id = ? AND is_active = 1`).get(id) as
    | BiometricDeviceRow
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'Active biometric device not found.' });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.from_date || '')) ? String(body.from_date) : today;
  const toDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.to_date || '')) ? String(body.to_date) : today;

  // Push protocols receive events directly from the machine/bridge
  if (device.protocol === 'zkteco_adms_push' || device.protocol === 'local_bridge_push') {
    const existingCount =
      Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM biometric_raw_punches
               WHERE (device_id = ? OR UPPER(TRIM(device_serial)) = UPPER(?))
                 AND punch_date >= ? AND punch_date <= ?`
            )
            .get(device.id, device.device_serial, fromDate, toDate) as { c: number }
        )?.c || 0
      );
    res.json({
      ok: true,
      mode: 'push',
      device_code: device.device_code,
      from_date: fromDate,
      to_date: toDate,
      stored_events_in_range: existingCount,
      message:
        device.connection_status === 'online'
          ? `This machine uses real-time push (${device.protocol}). ${existingCount} real machine punch event(s) are stored for ${fromDate} to ${toDate}.`
          : `This machine uses push (${device.protocol}) and is currently ${device.connection_status}. No punches were fabricated. Ensure the physical machine or LAN bridge is online and sending to the configured push URL.`,
    });
    return;
  }

  // Pull HTTP/Cloud protocols
  const targetUrlStr =
    device.api_endpoint_url || (device.ip_address ? `http://${device.ip_address}:${device.port}` : '');
  const check = validateOutboundUrl(targetUrlStr);
  if (!check.ok || !check.url) {
    recordDeviceErrorLog(
      device,
      'manual_sync',
      check.error || 'Invalid endpoint URL.',
      0,
      user.id,
      user.full_name,
      fromDate,
      toDate,
      check.isPrivateLan ? 'offline' : 'error'
    );
    res.status(400).json({ error: check.error, is_private_lan: Boolean(check.isPrivateLan) });
    return;
  }

  const pullUrl = new URL(check.url.toString());
  if (!pullUrl.searchParams.has('FromDate') && !pullUrl.searchParams.has('from_date')) {
    pullUrl.searchParams.set('from_date', fromDate);
    pullUrl.searchParams.set('to_date', toDate);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const plainSecret = device.auth_secret_enc ? decryptBankSecret(device.auth_secret_enc) : '';
    if (device.auth_username && plainSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${device.auth_username}:${plainSecret}`, 'utf8').toString('base64')}`;
    } else if (plainSecret) {
      headers.Authorization = `Bearer ${plainSecret}`;
    }

    const resp = await fetch(pullUrl.toString(), { method: 'GET', headers, signal: controller.signal });
    if (!resp.ok) {
      const errMsg = `Remote device/cloud API returned HTTP ${resp.status}. No attendance was fabricated.`;
      recordDeviceErrorLog(device, 'manual_sync', errMsg, resp.status, user.id, user.full_name, fromDate, toDate, 'error');
      res.status(502).json({ error: errMsg, http_status: resp.status });
      return;
    }

    const payload = (await resp.json().catch(() => null)) as unknown;
    const rawList: Array<Record<string, unknown>> = Array.isArray(payload)
      ? payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      : payload && typeof payload === 'object'
      ? ((
          (payload as Record<string, unknown>).events ||
          (payload as Record<string, unknown>).PunchData ||
          (payload as Record<string, unknown>).InOutPunchData ||
          (payload as Record<string, unknown>).Data ||
          (payload as Record<string, unknown>).data ||
          (payload as Record<string, unknown>).Records ||
          []
        ) as Array<Record<string, unknown>>)
      : [];

    const parsedEvents: ParsedMachinePunch[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const empCode = String(
        item.emp_code ?? item.Empcode ?? item.EmpCode ?? item.employee_id ?? item.pin ?? item.UserId ?? ''
      ).trim();
      const rawTs = String(
        item.timestamp ?? item.PunchDate ?? item.punch_timestamp ?? item.DateTime ?? item.LogDate ?? ''
      ).trim();
      const tsParts = normalizeTimestampParts(rawTs);
      if (!empCode || !tsParts) continue;

      parsedEvents.push({
        device_event_id: String(item.event_id ?? item.Id ?? item.tx_id ?? '').trim(),
        device_emp_code: empCode,
        device_emp_name: String(item.emp_name ?? item.Name ?? item.EmployeeName ?? '').trim().slice(0, 120),
        punch_timestamp: tsParts.timestamp,
        punch_date: tsParts.date,
        punch_time: tsParts.time,
        punch_direction: normalizeDirection(item.direction ?? item.Status ?? item.InOut ?? item.punch_direction),
        verify_mode: normalizeVerifyMode(item.verify_mode ?? item.VerifyMode ?? ''),
        raw_payload: item,
      });
    }

    const result = ingestMachinePunchesForDevice(
      device,
      parsedEvents,
      'manual_sync',
      user.id,
      user.full_name,
      fromDate,
      toDate
    );

    logActivity(
      user,
      'BIOMETRIC_DEVICE_SYNCED',
      'biometric_device',
      device.id,
      `Synced ${device.device_code} (${fromDate} to ${toDate}): ${result.inserted_punches} inserted, ${result.duplicate_punches} duplicates skipped`
    );

    res.json({
      ok: true,
      mode: 'pull',
      device_code: device.device_code,
      from_date: fromDate,
      to_date: toDate,
      ...result,
    });
  } catch (err) {
    const errMsg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Sync timed out after 12 seconds. Machine is unreachable.'
        : err instanceof Error
        ? `Sync failed: ${err.message}`
        : 'Sync failed.';
    recordDeviceErrorLog(device, 'manual_sync', errMsg, 0, user.id, user.full_name, fromDate, toDate, 'offline');
    res.status(502).json({ error: errMsg });
  } finally {
    clearTimeout(timeout);
  }
});

// ============================================================================
// 5. PER-DEVICE SYNC LOGS & AUTHORIZED ACCESS PERMISSIONS
// ============================================================================
biometricDevicesRouter.get('/biometric/devices/:id/logs', requireAuth, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const user = req.user!;
  if (user.role !== 'admin') {
    const perm = getUserDevicePermission(user.id, id);
    if (!perm.can_view_logs) {
      res.status(403).json({ error: 'You do not have permission to view sync logs for this device.' });
      return;
    }
  }

  const device = db
    .prepare(`SELECT id, device_code, device_name, device_serial FROM biometric_devices WHERE id = ?`)
    .get(id) as { id: number; device_code: string; device_name: string; device_serial: string } | undefined;
  if (!device) {
    res.status(404).json({ error: 'Biometric device not found.' });
    return;
  }

  const limit = Math.min(100, Math.max(5, Number(req.query.limit || 30) || 30));
  const logs = db
    .prepare(
      `SELECT id, sync_type, status, from_date, to_date, fetched_count, inserted_punches, duplicate_punches,
              unmapped_emp_codes_json, error_message, http_status, triggered_by_name, started_at, completed_at
       FROM biometric_sync_logs
       WHERE device_id = ? OR UPPER(TRIM(device_serial)) = UPPER(?)
       ORDER BY id DESC LIMIT ?`
    )
    .all(device.id, device.device_serial, limit) as Array<Record<string, unknown>>;

  res.json({
    ok: true,
    device,
    logs: logs.map((l) => ({
      ...l,
      unmapped_emp_codes: (() => {
        try {
          return JSON.parse(String(l.unmapped_emp_codes_json || '[]'));
        } catch {
          return [];
        }
      })(),
    })),
  });
});

biometricDevicesRouter.get(
  '/biometric/devices/:id/access',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const grants = db
      .prepare(
        `SELECT a.id, a.device_id, a.user_id, a.can_view_logs, a.can_trigger_sync, a.can_manage_device,
                a.granted_by_name, a.updated_at, u.full_name AS user_name, u.email AS user_email, u.role AS user_role
         FROM biometric_device_access a
         JOIN users u ON u.id = a.user_id
         WHERE a.device_id = ?
         ORDER BY u.full_name ASC`
      )
      .all(id);

    const eligibleUsers = db
      .prepare(
        `SELECT id, full_name AS name, email, role FROM users WHERE is_active = 1 AND role != 'admin' ORDER BY full_name ASC`
      )
      .all();

    res.json({ ok: true, grants, eligible_users: eligibleUsers });
  }
);

biometricDevicesRouter.put(
  '/biometric/devices/:id/access',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const deviceId = Number(req.params.id);
    const b = (req.body || {}) as Record<string, unknown>;
    const targetUserId = Number(b.user_id);
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      res.status(400).json({ error: 'Valid user_id is required.' });
      return;
    }

    const device = db.prepare(`SELECT id, device_code FROM biometric_devices WHERE id = ?`).get(deviceId) as
      | { id: number; device_code: string }
      | undefined;
    const targetUser = db
      .prepare(`SELECT id, full_name AS name, role FROM users WHERE id = ? AND is_active = 1`)
      .get(targetUserId) as { id: number; name: string; role: string } | undefined;

    if (!device || !targetUser) {
      res.status(404).json({ error: 'Device or target user not found.' });
      return;
    }

    const canViewLogs = b.can_view_logs ? 1 : 0;
    const canTriggerSync = b.can_trigger_sync ? 1 : 0;
    // Credentials & device configuration remain strictly Admin-only (can_manage_device stays 0 for non-admins)
    const canManageDevice = 0;

    if (!canViewLogs && !canTriggerSync) {
      db.prepare(`DELETE FROM biometric_device_access WHERE device_id = ? AND user_id = ?`).run(deviceId, targetUserId);
    } else {
      db.prepare(
        `INSERT INTO biometric_device_access (
          device_id, user_id, can_view_logs, can_trigger_sync, can_manage_device,
          granted_by, granted_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ON CONFLICT(device_id, user_id) DO UPDATE SET
          can_view_logs = excluded.can_view_logs,
          can_trigger_sync = excluded.can_trigger_sync,
          can_manage_device = 0,
          granted_by = excluded.granted_by,
          granted_by_name = excluded.granted_by_name,
          updated_at = datetime('now')`
      ).run(deviceId, targetUserId, canViewLogs, canTriggerSync, canManageDevice, req.user!.id, req.user!.full_name);
    }

    logActivity(
      req.user,
      'BIOMETRIC_DEVICE_ACCESS_UPDATED',
      'biometric_device',
      deviceId,
      `Updated access for ${targetUser.name} on ${device.device_code} (view_logs=${canViewLogs}, trigger_sync=${canTriggerSync})`
    );

    res.json({ ok: true });
  }
);

biometricDevicesRouter.delete(
  '/biometric/devices/:id/access/:userId',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const deviceId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);
    db.prepare(`DELETE FROM biometric_device_access WHERE device_id = ? AND user_id = ?`).run(deviceId, targetUserId);
    logActivity(
      req.user,
      'BIOMETRIC_DEVICE_ACCESS_REVOKED',
      'biometric_device',
      deviceId,
      `Revoked device access for user #${targetUserId}`
    );
    res.json({ ok: true });
  }
);

// ============================================================================
// 6. IMMUTABLE RAW PUNCH CORRECTIONS (Admin-only, separate audited table)
//    Original machine punches in `biometric_raw_punches` are NEVER modified.
// ============================================================================
biometricDevicesRouter.get(
  '/biometric/corrections',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const fromDate = String(req.query.from_date || '').trim();
    const toDate = String(req.query.to_date || '').trim();
    const whereParts: string[] = ['c.is_active = 1'];
    const params: unknown[] = [];
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      whereParts.push('c.attendance_date >= ?');
      params.push(fromDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      whereParts.push('c.attendance_date <= ?');
      params.push(toDate);
    }

    const corrections = db
      .prepare(
        `SELECT c.*,
                rp.punch_timestamp AS immutable_raw_timestamp,
                rp.punch_direction AS immutable_raw_direction,
                rp.device_event_id AS immutable_raw_event_id,
                w.staff_code AS worker_staff_code,
                d.device_code,
                d.device_name
         FROM biometric_punch_corrections c
         LEFT JOIN biometric_raw_punches rp ON rp.id = c.raw_punch_id
         LEFT JOIN workers w ON w.id = c.worker_id
         LEFT JOIN biometric_devices d ON d.id = c.device_id
         WHERE ${whereParts.join(' AND ')}
         ORDER BY c.id DESC
         LIMIT 200`
      )
      .all(...params);

    const recentRawPunches = db
      .prepare(
        `SELECT rp.id, rp.device_id, rp.device_serial, rp.device_event_id, rp.device_emp_code, rp.device_emp_name,
                rp.worker_id, w.name AS worker_name, w.staff_code,
                rp.punch_timestamp, rp.punch_date, rp.punch_time, rp.punch_direction, rp.verify_mode, rp.source_type
         FROM biometric_raw_punches rp
         LEFT JOIN workers w ON w.id = rp.worker_id
         ORDER BY rp.punch_timestamp DESC, rp.id DESC
         LIMIT 100`
      )
      .all();

    res.json({ ok: true, corrections, recent_raw_punches: recentRawPunches });
  }
);

biometricDevicesRouter.post(
  '/biometric/corrections',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    try {
      const b = (req.body || {}) as Record<string, unknown>;
      const rawPunchId = b.raw_punch_id ? Number(b.raw_punch_id) : null;
      const correction_type = String(b.correction_type || 'TIME_ADJUSTMENT').trim().toUpperCase();
      const reason = String(b.reason || '').trim();
      const corrected_timestamp = String(b.corrected_timestamp || '').trim();
      const corrected_direction = String(b.corrected_direction || '').trim().toUpperCase();

      if (!VALID_CORRECTION_TYPES.has(correction_type)) {
        res.status(400).json({ error: 'Invalid correction_type.' });
        return;
      }
      if (!reason || reason.length < 5) {
        res.status(400).json({ error: 'A clear Admin correction reason (min 5 characters) is mandatory.' });
        return;
      }

      let rawRow:
        | {
            id: number;
            device_id: number | null;
            device_serial: string;
            device_emp_code: string;
            device_emp_name: string;
            worker_id: number | null;
            punch_timestamp: string;
            punch_date: string;
            punch_direction: string;
          }
        | undefined;

      if (rawPunchId) {
        rawRow = db
          .prepare(
            `SELECT id, device_id, device_serial, device_emp_code, device_emp_name, worker_id,
                    punch_timestamp, punch_date, punch_direction
             FROM biometric_raw_punches WHERE id = ?`
          )
          .get(rawPunchId) as typeof rawRow;
        if (!rawRow) {
          res.status(404).json({ error: 'Referenced raw machine punch was not found.' });
          return;
        }
      }

      const workerId = rawRow?.worker_id ?? (b.worker_id ? Number(b.worker_id) : null);
      const workerRow = workerId
        ? (db.prepare(`SELECT id, name FROM workers WHERE id = ?`).get(workerId) as { id: number; name: string } | undefined)
        : undefined;

      const attendanceDate =
        rawRow?.punch_date ||
        (String(b.attendance_date || '').trim().match(/^\d{4}-\d{2}-\d{2}$/) ? String(b.attendance_date).trim() : '') ||
        (corrected_timestamp ? normalizeTimestampParts(corrected_timestamp)?.date || '' : '');

      if (!attendanceDate) {
        res.status(400).json({ error: 'attendance_date or raw_punch_id is required.' });
        return;
      }

      const normalizedCorrectedTs = corrected_timestamp ? normalizeTimestampParts(corrected_timestamp)?.timestamp || corrected_timestamp : '';

      const info = db
        .prepare(
          `INSERT INTO biometric_punch_corrections (
            raw_punch_id, device_id, device_serial, device_emp_code, worker_id, worker_name,
            attendance_date, correction_type, original_timestamp, original_direction,
            corrected_timestamp, corrected_direction, reason,
            corrected_by, corrected_by_name, corrected_by_role, corrected_at, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 1)`
        )
        .run(
          rawRow?.id ?? null,
          rawRow?.device_id ?? (b.device_id ? Number(b.device_id) : null),
          rawRow?.device_serial || String(b.device_serial || '').trim(),
          rawRow?.device_emp_code || String(b.device_emp_code || '').trim(),
          workerId,
          workerRow?.name || rawRow?.device_emp_name || String(b.worker_name || '').trim(),
          attendanceDate,
          correction_type,
          rawRow?.punch_timestamp || '',
          rawRow?.punch_direction || '',
          normalizedCorrectedTs,
          corrected_direction,
          reason.slice(0, 500),
          req.user!.id,
          req.user!.full_name,
          req.user!.role
        );

      logActivity(
        req.user,
        'BIOMETRIC_PUNCH_CORRECTED',
        'biometric_punch_correction',
        Number(info.lastInsertRowid),
        `Recorded separate ${correction_type} correction for raw punch #${rawRow?.id ?? 'N/A'} (${attendanceDate}). Original machine event preserved immutably. Reason: ${reason.slice(0, 180)}`
      );

      const created = db
        .prepare(`SELECT * FROM biometric_punch_corrections WHERE id = ?`)
        .get(info.lastInsertRowid);

      res.status(201).json({
        ok: true,
        correction: created,
        note: 'Separate correction recorded with audit trail. Original raw machine punch remains immutable.',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to record punch correction.' });
    }
  }
);

biometricDevicesRouter.delete(
  '/biometric/corrections/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM biometric_punch_corrections WHERE id = ?`).get(id) as
      | { id: number; raw_punch_id: number | null; attendance_date: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Correction record not found.' });
      return;
    }

    db.prepare(`UPDATE biometric_punch_corrections SET is_active = 0 WHERE id = ?`).run(id);
    logActivity(
      req.user,
      'BIOMETRIC_PUNCH_CORRECTION_REVERTED',
      'biometric_punch_correction',
      id,
      `Reverted Admin punch correction #${id} (${existing.attendance_date}). Original machine punch untouched.`
    );
    res.json({ ok: true });
  }
);
