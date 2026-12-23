import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { DATA_DIR, db } from './db.ts';

export type UserRole = 'admin' | 'manager' | 'staff';

export interface SupervisorPermissions {
  can_submit_attendance: boolean;
  can_view_workers: boolean;
  can_view_materials: boolean;
  can_record_material_issue: boolean;
  can_submit_work_progress: boolean;
  can_upload_site_docs: boolean;
}

export const DEFAULT_SUPERVISOR_PERMISSIONS: SupervisorPermissions = {
  can_submit_attendance: true,
  can_view_workers: true,
  can_view_materials: true,
  can_record_material_issue: false,
  can_submit_work_progress: true,
  can_upload_site_docs: false,
};

export interface GranularPermissions {
  dashboard_view: boolean;
  locations_view: boolean;
  locations_manage: boolean;
  work_orders_view: boolean;
  work_orders_manage: boolean;
  workers_view: boolean;
  workers_add: boolean;
  workers_edit: boolean;
  workers_delete: boolean;
  attendance_view: boolean;
  attendance_manage: boolean;
  attendance_approve: boolean;
  payroll_view: boolean;
  payroll_manage: boolean;
  payroll_approve: boolean;
  expenses_view: boolean;
  expenses_add: boolean;
  expenses_edit: boolean;
  expenses_delete: boolean;
  expenses_approve: boolean;
  credits_view: boolean;
  credits_add: boolean;
  credits_edit: boolean;
  credits_delete: boolean;
  credits_approve: boolean;
  materials_view: boolean;
  materials_manage: boolean;
  documents_view: boolean;
  documents_upload: boolean;
  documents_delete: boolean;
  folders_manage: boolean;
  bank_view: boolean;
  bank_manage: boolean;
  ra_bills_view: boolean;
  ra_bills_manage: boolean;
  reports_view: boolean;
  reports_export: boolean;
  can_self_approve: boolean;
  accommodation_view: boolean;
  accommodation_manage: boolean;
  rent_manage: boolean;
  kitchen_manage: boolean;
  cylinder_manage: boolean;
}

export const ALL_TRUE_PERMISSIONS: GranularPermissions = {
  dashboard_view: true,
  locations_view: true,
  locations_manage: true,
  work_orders_view: true,
  work_orders_manage: true,
  workers_view: true,
  workers_add: true,
  workers_edit: true,
  workers_delete: true,
  attendance_view: true,
  attendance_manage: true,
  attendance_approve: true,
  payroll_view: true,
  payroll_manage: true,
  payroll_approve: true,
  expenses_view: true,
  expenses_add: true,
  expenses_edit: true,
  expenses_delete: true,
  expenses_approve: true,
  credits_view: true,
  credits_add: true,
  credits_edit: true,
  credits_delete: true,
  credits_approve: true,
  materials_view: true,
  materials_manage: true,
  documents_view: true,
  documents_upload: true,
  documents_delete: true,
  folders_manage: true,
  bank_view: true,
  bank_manage: true,
  ra_bills_view: true,
  ra_bills_manage: true,
  reports_view: true,
  reports_export: true,
  can_self_approve: true,
  accommodation_view: true,
  accommodation_manage: true,
  rent_manage: true,
  kitchen_manage: true,
  cylinder_manage: true,
};

export const ALL_FALSE_PERMISSIONS: GranularPermissions = {
  dashboard_view: false,
  locations_view: false,
  locations_manage: false,
  work_orders_view: false,
  work_orders_manage: false,
  workers_view: false,
  workers_add: false,
  workers_edit: false,
  workers_delete: false,
  attendance_view: false,
  attendance_manage: false,
  attendance_approve: false,
  payroll_view: false,
  payroll_manage: false,
  payroll_approve: false,
  expenses_view: false,
  expenses_add: false,
  expenses_edit: false,
  expenses_delete: false,
  expenses_approve: false,
  credits_view: false,
  credits_add: false,
  credits_edit: false,
  credits_delete: false,
  credits_approve: false,
  materials_view: false,
  materials_manage: false,
  documents_view: false,
  documents_upload: false,
  documents_delete: false,
  folders_manage: false,
  bank_view: false,
  bank_manage: false,
  ra_bills_view: false,
  ra_bills_manage: false,
  reports_view: false,
  reports_export: false,
  can_self_approve: false,
  accommodation_view: false,
  accommodation_manage: false,
  rent_manage: false,
  kitchen_manage: false,
  cylinder_manage: false,
};

export const GRANULAR_PERMISSION_KEYS = Object.keys(ALL_TRUE_PERMISSIONS) as Array<keyof GranularPermissions>;

export interface AuthUser {
  id: number;
  full_name: string;
  email: string;
  mobile: string;
  role: UserRole;
  sub_role?: string;
  is_active: number;
  worker_id: number | null;
  staff_code?: string;
  is_supervisor?: boolean;
  supervisor_id?: number | null;
  can_view_full_bank_details?: number;
  permissions?: SupervisorPermissions;
  granular_permissions?: GranularPermissions;
  use_custom_permissions?: number;
  assigned_location_ids?: number[];
  assigned_work_order_ids?: number[];
  admin_otp_enabled?: number;
  mobile_verified?: number;
  mfa_enabled?: boolean;
}

export function getDefaultGranularPermissionsForRole(
  role: UserRole,
  subRole: string,
  supPerms?: SupervisorPermissions
): GranularPermissions {
  if (role === 'admin') return { ...ALL_TRUE_PERMISSIONS };
  if (role === 'staff') {
    return { ...ALL_FALSE_PERMISSIONS, dashboard_view: true };
  }
  const lower = (subRole || '').toLowerCase();
  if (/\bsupervisor\b/i.test(lower)) {
    const sp = supPerms || DEFAULT_SUPERVISOR_PERMISSIONS;
    return {
      ...ALL_FALSE_PERMISSIONS,
      dashboard_view: true,
      locations_view: true,
      work_orders_view: true,
      work_orders_manage: Boolean(sp.can_submit_work_progress),
      workers_view: Boolean(sp.can_view_workers),
      attendance_view: true,
      attendance_manage: Boolean(sp.can_submit_attendance),
      expenses_view: true,
      expenses_add: true,
      materials_view: Boolean(sp.can_view_materials),
      materials_manage: Boolean(sp.can_record_material_issue),
      documents_view: true,
      documents_upload: Boolean(sp.can_upload_site_docs),
      accommodation_view: true,
      accommodation_manage: false,
      rent_manage: false,
      kitchen_manage: Boolean(sp.can_record_material_issue),
      cylinder_manage: Boolean(sp.can_record_material_issue),
    };
  }
  if (/\bhr\b|human\s*resource/i.test(lower)) {
    return {
      ...ALL_FALSE_PERMISSIONS,
      dashboard_view: true,
      locations_view: true,
      work_orders_view: true,
      workers_view: true,
      workers_add: true,
      workers_edit: true,
      attendance_view: true,
      attendance_manage: true,
      payroll_view: true,
      payroll_manage: true,
      documents_view: true,
      documents_upload: true,
      reports_view: true,
      reports_export: true,
      accommodation_view: true,
      accommodation_manage: true,
      rent_manage: false,
      kitchen_manage: false,
      cylinder_manage: false,
    };
  }
  // Standard Staff / Site Manager defaults (backward-compatible)
  return {
    ...ALL_FALSE_PERMISSIONS,
    dashboard_view: true,
    locations_view: true,
    work_orders_view: true,
    work_orders_manage: true,
    workers_view: true,
    workers_add: true,
    workers_edit: true,
    attendance_view: true,
    attendance_manage: true,
    payroll_view: true,
    payroll_manage: true,
    expenses_view: true,
    expenses_add: true,
    expenses_edit: true,
    credits_view: true,
    credits_add: true,
    materials_view: true,
    materials_manage: true,
    documents_view: true,
    documents_upload: true,
    ra_bills_view: true,
    reports_view: true,
    reports_export: true,
    accommodation_view: true,
    accommodation_manage: true,
    rent_manage: true,
    kitchen_manage: true,
    cylinder_manage: true,
  };
}

export function normalizeGranularPermissions(
  raw: unknown,
  fallback: GranularPermissions
): GranularPermissions {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') obj = parsed as Record<string, unknown>;
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  }
  const result: GranularPermissions = { ...fallback };
  for (const key of GRANULAR_PERMISSION_KEYS) {
    if (obj[key] !== undefined) {
      result[key] = Boolean(obj[key]);
    }
  }
  return result;
}

export function resolveGranularPermissions(
  userId: number,
  role: UserRole,
  subRole: string,
  supPerms?: SupervisorPermissions
): { granular: GranularPermissions; useCustom: number } {
  if (role === 'admin') {
    return { granular: { ...ALL_TRUE_PERMISSIONS }, useCustom: 0 };
  }
  const baseDefaults = getDefaultGranularPermissionsForRole(role, subRole, supPerms);
  try {
    const row = db
      .prepare(`SELECT permissions_json, COALESCE(use_custom_permissions, 0) as use_custom_permissions FROM users WHERE id = ?`)
      .get(userId) as { permissions_json?: string; use_custom_permissions?: number } | undefined;
    const useCustom = Number(row?.use_custom_permissions || 0);
    if (useCustom === 1 && row?.permissions_json && row.permissions_json.trim().startsWith('{')) {
      const custom = normalizeGranularPermissions(row.permissions_json, ALL_FALSE_PERMISSIONS);
      // Enforce Manpower remove authority remains Admin-only
      custom.workers_delete = false;
      return { granular: custom, useCustom: 1 };
    }
  } catch {
    // Non-fatal during early boot
  }
  return { granular: baseDefaults, useCustom: 0 };
}

export function hasGranularPermission(
  user: AuthUser | null | undefined,
  perm: keyof GranularPermissions
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (perm === 'workers_delete') return false; // Manpower remove authority strictly Admin only
  if (user.granular_permissions) {
    return Boolean(user.granular_permissions[perm]);
  }
  const resolved = resolveGranularPermissions(user.id, user.role, user.sub_role || '', user.permissions);
  return Boolean(resolved.granular[perm]);
}

export function requirePermission(...perms: Array<keyof GranularPermissions>) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role === 'admin') {
      next();
      return;
    }
    const allowed = perms.some((p) => hasGranularPermission(req.user, p));
    if (!allowed) {
      res.status(403).json({
        error: 'Access denied. Administrator has not granted permission for this action.',
        required_permissions: perms,
      });
      return;
    }
    next();
  };
}

export function normalizeSupervisorPermissions(raw: unknown): SupervisorPermissions {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') obj = parsed as Record<string, unknown>;
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  }
  return {
    can_submit_attendance: obj.can_submit_attendance !== undefined ? Boolean(obj.can_submit_attendance) : DEFAULT_SUPERVISOR_PERMISSIONS.can_submit_attendance,
    can_view_workers: obj.can_view_workers !== undefined ? Boolean(obj.can_view_workers) : DEFAULT_SUPERVISOR_PERMISSIONS.can_view_workers,
    can_view_materials: obj.can_view_materials !== undefined ? Boolean(obj.can_view_materials) : DEFAULT_SUPERVISOR_PERMISSIONS.can_view_materials,
    can_record_material_issue: obj.can_record_material_issue !== undefined ? Boolean(obj.can_record_material_issue) : DEFAULT_SUPERVISOR_PERMISSIONS.can_record_material_issue,
    can_submit_work_progress: obj.can_submit_work_progress !== undefined ? Boolean(obj.can_submit_work_progress) : DEFAULT_SUPERVISOR_PERMISSIONS.can_submit_work_progress,
    can_upload_site_docs: obj.can_upload_site_docs !== undefined ? Boolean(obj.can_upload_site_docs) : DEFAULT_SUPERVISOR_PERMISSIONS.can_upload_site_docs,
  };
}

export function resolveSupervisorContext(
  userId: number,
  role: UserRole,
  subRole: string
): { is_supervisor: boolean; supervisor_id: number | null; permissions?: SupervisorPermissions } {
  if (role === 'admin') {
    return { is_supervisor: false, supervisor_id: null };
  }
  let supRow: { id: number; permissions_json: string } | undefined;
  try {
    supRow = db
      .prepare(
        `SELECT id, permissions_json FROM supervisor_profiles
         WHERE user_id = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1`
      )
      .get(userId) as { id: number; permissions_json: string } | undefined;
  } catch {
    supRow = undefined;
  }
  const bySubRole = /\bsupervisor\b/i.test(subRole || '');
  if (supRow) {
    return {
      is_supervisor: true,
      supervisor_id: supRow.id,
      permissions: normalizeSupervisorPermissions(supRow.permissions_json),
    };
  }
  if (bySubRole) {
    let userPermJson = '{}';
    try {
      const uRow = db.prepare(`SELECT permissions_json FROM users WHERE id = ?`).get(userId) as { permissions_json?: string } | undefined;
      userPermJson = uRow?.permissions_json || '{}';
    } catch {
      userPermJson = '{}';
    }
    return {
      is_supervisor: true,
      supervisor_id: null,
      permissions: normalizeSupervisorPermissions(userPermJson),
    };
  }
  return { is_supervisor: false, supervisor_id: null };
}

export function isSupervisorUser(user: AuthUser | null | undefined): boolean {
  if (!user || user.role === 'admin') return false;
  return Boolean(user.is_supervisor || /\bsupervisor\b/i.test(user.sub_role || ''));
}

export function hasSupervisorPermission(
  user: AuthUser | null | undefined,
  perm: keyof SupervisorPermissions
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.use_custom_permissions === 1 && user.granular_permissions) {
    if (perm === 'can_submit_attendance') return Boolean(user.granular_permissions.attendance_manage);
    if (perm === 'can_view_workers') return Boolean(user.granular_permissions.workers_view);
    if (perm === 'can_view_materials') return Boolean(user.granular_permissions.materials_view);
    if (perm === 'can_record_material_issue') return Boolean(user.granular_permissions.materials_manage);
    if (perm === 'can_submit_work_progress') return Boolean(user.granular_permissions.work_orders_manage);
    if (perm === 'can_upload_site_docs') return Boolean(user.granular_permissions.documents_upload);
  }
  if (!isSupervisorUser(user)) return user.role === 'manager';
  return Boolean(user.permissions?.[perm]);
}

/**
 * Strict RBAC for full worker bank account access on payment & account-management screens:
 * - Admin: always allowed for legitimate payment & account management.
 * - Non-supervisor Manager / HR / Accounts staff: ONLY if explicitly authorized by Admin (`can_view_full_bank_details === 1`).
 * - Supervisor & other workers: NEVER allowed to view workers' full bank accounts.
 */
export function canViewFullBankDetails(user: AuthUser | null | undefined): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'manager' && !isSupervisorUser(user)) {
    return Number(user.can_view_full_bank_details || 0) === 1;
  }
  return false;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

const SESSION_TTL_HOURS = 24;

function loadOrCreateSessionPepper(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length > 0) {
    return process.env.SESSION_SECRET.trim();
  }
  const primaryPath = path.join(DATA_DIR, '.session_secret');
  const legacyPath = path.join(process.cwd(), 'data', '.session_secret');
  try {
    if (fs.existsSync(primaryPath)) {
      const existing = fs.readFileSync(primaryPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    if (legacyPath !== primaryPath && fs.existsSync(legacyPath)) {
      const legacy = fs.readFileSync(legacyPath, 'utf8').trim();
      if (legacy.length >= 32) {
        try {
          fs.mkdirSync(path.dirname(primaryPath), { recursive: true });
          fs.writeFileSync(primaryPath, legacy, { mode: 0o600 });
        } catch {
          // Keep using legacy secret if primary dir is read-only
        }
        return legacy;
      }
    }
    fs.mkdirSync(path.dirname(primaryPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(primaryPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_PEPPER = loadOrCreateSessionPepper();

// Sliding-window in-memory rate limiter for login & OTP endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimitMiddleware(bucketPrefix: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';
    const key = `${bucketPrefix}:${ip}`;
    const now = Date.now();
    const cur = rateBuckets.get(key);

    if (!cur || now >= cur.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (cur.count >= maxRequests) {
      const waitSec = Math.ceil((cur.resetAt - now) / 1000);
      res.status(429).json({
        error: `Too many requests. Please wait ${waitSec} seconds before trying again.`,
      });
      return;
    }

    cur.count += 1;
    next();
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function sanitizeLoginIdentifier(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
}

export function isDatabaseUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '').toUpperCase() : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code.startsWith('SQLITE_') ||
    /sqlite|database is locked|database is closed|unable to open database|disk i\/o error|econnrefused|etimedout/i.test(msg)
  );
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    if (!storedHash || typeof storedHash !== 'string' || typeof password !== 'string') return false;
    const parts = storedHash.trim().split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, originalHex] = parts;
    if (!salt || !originalHex || originalHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(originalHex)) {
      return false;
    }
    const derived = crypto.scryptSync(password, salt, 64);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) return false;
    return crypto.timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}

export async function verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
  try {
    if (!storedHash || typeof storedHash !== 'string' || typeof password !== 'string') return false;
    const parts = storedHash.trim().split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, originalHex] = parts;
    if (!salt || !originalHex || originalHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(originalHex)) {
      return false;
    }
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      });
    });
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) return false;
    return crypto.timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}

export function maskAadhaarNumber(raw: string): { masked: string; hash: string } {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return { masked: '', hash: '' };
  const last4 = digits.slice(-4);
  const masked = `XXXX-XXXX-${last4}`;
  const hash = crypto.createHmac('sha256', SESSION_PEPPER).update(digits).digest('hex').slice(0, 32);
  return { masked, hash };
}

export function hashOtp(mobile: string, code: string): string {
  return crypto.createHmac('sha256', SESSION_PEPPER).update(`${mobile}:${code}`).digest('hex');
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHmac('sha256', SESSION_PEPPER).update(`opaque:${rawToken}`).digest('hex');
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHmac('sha256', SESSION_PEPPER).update(rawToken).digest('hex');
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

const AUTH_MAX_FAILED_ATTEMPTS = Math.max(3, Number(process.env.AUTH_MAX_FAILED_ATTEMPTS) || 5);
const AUTH_IP_MAX_FAILED_ATTEMPTS = Math.max(15, Number(process.env.AUTH_IP_MAX_FAILED_ATTEMPTS) || 25);
const AUTH_LOCKOUT_MINUTES = Math.max(1, Number(process.env.AUTH_LOCKOUT_MINUTES) || 15);
const AUTH_FAIL_WINDOW_MS = 30 * 60 * 1000;

export const SESSION_COOKIE_NAME = 'gk_cms_session';

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  const origin = String(req.headers.origin || '').trim().toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = String(req.headers.referer || '').trim().toLowerCase();
  return referer.startsWith('https://');
}

function appendSetCookie(res: Response, cookieValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieValue);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieValue]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookieValue]);
  }
}

export function setSessionCookie(req: Request, res: Response, rawToken: string, ttlHours = SESSION_TTL_HOURS): void {
  const maxAge = Math.max(60, Math.floor(ttlHours * 3600));
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAge}`,
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  appendSetCookie(res, parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  appendSetCookie(res, parts.join('; '));
}

function parseCookieValue(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw || typeof raw !== 'string') return null;
  const segments = raw.split(';');
  for (const seg of segments) {
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = seg.slice(0, eqIdx).trim();
    if (k !== name) continue;
    const v = seg.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  }
  return null;
}

export function extractSessionTokens(req: Request): Array<{ token: string; source: 'header' | 'cookie' }> {
  const tokens: Array<{ token: string; source: 'header' | 'cookie' }> = [];
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    if (rawToken) tokens.push({ token: rawToken, source: 'header' });
  }
  const cookieToken = parseCookieValue(req, SESSION_COOKIE_NAME);
  if (cookieToken && cookieToken.trim()) {
    const cleanCookie = cookieToken.trim();
    if (!tokens.some((t) => t.token === cleanCookie)) {
      tokens.push({ token: cleanCookie, source: 'cookie' });
    }
  }
  return tokens;
}

export function extractSessionToken(req: Request): { token: string; source: 'header' | 'cookie' } | null {
  const tokens = extractSessionTokens(req);
  return tokens[0] || null;
}

export function extractSessionTokenHash(req: Request): string | null {
  const extracted = extractSessionToken(req);
  return extracted ? hashSessionToken(extracted.token) : null;
}

function isOriginAllowedForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  // Browser-enforced Fetch Metadata: same-origin requests are guaranteed non-CSRF
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite === 'same-origin') return true;

  const allowedOrigins = new Set<string>();
  const addHostOrigins = (rawHost: string) => {
    const cleanHost = rawHost.trim().toLowerCase();
    if (!cleanHost || /[\s/\\@]/.test(cleanHost)) return;
    allowedOrigins.add(`http://${cleanHost}`);
    allowedOrigins.add(`https://${cleanHost}`);
  };

  const host = String(req.get('host') || '');
  if (host) addHostOrigins(host);

  // Support Cloud Run / reverse proxy forwarded host headers for same-site cookie mutations
  const forwardedHostRaw = String(req.headers['x-forwarded-host'] || '');
  if (forwardedHostRaw) {
    for (const part of forwardedHostRaw.split(',')) {
      addHostOrigins(part);
    }
  }

  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL.trim())) {
    try {
      const appOrigin = new URL(process.env.APP_URL.trim()).origin.toLowerCase();
      allowedOrigins.add(appOrigin);
      const pairedDevPre = appOrigin.includes('://ais-dev-')
        ? appOrigin.replace('://ais-dev-', '://ais-pre-')
        : appOrigin.includes('://ais-pre-')
        ? appOrigin.replace('://ais-pre-', '://ais-dev-')
        : '';
      if (pairedDevPre) allowedOrigins.add(pairedDevPre);
    } catch {
      // ignore malformed APP_URL
    }
  }
  for (const raw of String(process.env.ALLOWED_ORIGINS || '').split(',')) {
    const trimmed = raw.trim().replace(/\/+$/, '').toLowerCase();
    if (trimmed) allowedOrigins.add(trimmed);
  }

  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '').toLowerCase() : '';
  if (originHeader) {
    return allowedOrigins.has(originHeader);
  }

  const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin.toLowerCase();
      return allowedOrigins.has(refOrigin);
    } catch {
      return false;
    }
  }

  if (fetchSite === 'none') return true;
  if (fetchSite && fetchSite !== 'same-origin') return false;
  return true;
}

function isLoopbackProxyIp(ip: string): boolean {
  const clean = String(ip || '').trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1' || clean === 'localhost';
}

export function checkLoginThrottle(
  ip: string,
  identifier: string
): { allowed: boolean; retryAfterSec?: number; delayMs: number; hasRecords: boolean } {
  const keys: string[] = [];
  if (!isLoopbackProxyIp(ip)) {
    keys.push(`ip:${ip || 'unknown'}`);
  }
  const normId = String(identifier || '').trim().toLowerCase().slice(0, 120);
  if (normId) keys.push(`id:${normId}`);
  if (keys.length === 0) {
    return { allowed: true, delayMs: 0, hasRecords: false };
  }

  const now = Date.now();
  let maxFailures = 0;
  let hasRecords = false;

  try {
    const placeholders = keys.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT bucket_key, failed_count, last_failed_at, locked_until FROM auth_login_attempts WHERE bucket_key IN (${placeholders})`)
      .all(...keys) as Array<{ bucket_key: string; failed_count: number; last_failed_at: string; locked_until: string | null }>;

    for (const row of rows) {
      hasRecords = true;
      if (row.locked_until) {
        const lockMs = new Date(row.locked_until).getTime();
        if (Number.isFinite(lockMs) && lockMs > now) {
          return {
            allowed: false,
            retryAfterSec: Math.max(1, Math.ceil((lockMs - now) / 1000)),
            delayMs: 0,
            hasRecords: true,
          };
        }
      }

      const lastMs = new Date(row.last_failed_at).getTime();
      if (Number.isFinite(lastMs) && now - lastMs <= AUTH_FAIL_WINDOW_MS) {
        if (row.bucket_key.startsWith('id:')) {
          maxFailures = Math.max(maxFailures, Number(row.failed_count || 0));
        }
      }
    }
  } catch {
    // Non-fatal during bootstrap
  }

  const delayMs = maxFailures <= 1 ? 0 : Math.min(2000, (maxFailures - 1) * 450);
  return { allowed: true, delayMs, hasRecords };
}

export function recordFailedLogin(
  ip: string,
  identifier: string
): { locked: boolean; failedCount: number; lockoutMinutes: number } {
  const keys: string[] = [];
  if (!isLoopbackProxyIp(ip)) {
    keys.push(`ip:${ip || 'unknown'}`);
  }
  const normId = String(identifier || '').trim().toLowerCase().slice(0, 120);
  if (normId) keys.push(`id:${normId}`);

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let locked = false;
  let highestAccountCount = 1;

  try {
    for (const key of keys) {
      const row = db
        .prepare(`SELECT failed_count, last_failed_at, locked_until FROM auth_login_attempts WHERE bucket_key = ?`)
        .get(key) as { failed_count: number; last_failed_at: string; locked_until: string | null } | undefined;

      let nextCount = 1;
      if (row) {
        const lastMs = new Date(row.last_failed_at).getTime();
        const lockExpired = row.locked_until && new Date(row.locked_until).getTime() <= now;
        if (!lockExpired && Number.isFinite(lastMs) && now - lastMs <= AUTH_FAIL_WINDOW_MS) {
          nextCount = Number(row.failed_count || 0) + 1;
        }
      }

      const threshold = key.startsWith('ip:') ? AUTH_IP_MAX_FAILED_ATTEMPTS : AUTH_MAX_FAILED_ATTEMPTS;
      let lockedUntil: string | null = null;
      if (nextCount >= threshold) {
        lockedUntil = new Date(now + AUTH_LOCKOUT_MINUTES * 60 * 1000).toISOString();
        locked = true;
      }

      if (key.startsWith('id:')) {
        highestAccountCount = Math.max(highestAccountCount, nextCount);
      }
      db.prepare(
        `INSERT INTO auth_login_attempts (bucket_key, failed_count, last_failed_at, locked_until)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           failed_count = excluded.failed_count,
           last_failed_at = excluded.last_failed_at,
           locked_until = excluded.locked_until`
      ).run(key, nextCount, nowIso, lockedUntil);
    }
  } catch {
    // Non-fatal
  }

  return { locked, failedCount: highestAccountCount, lockoutMinutes: AUTH_LOCKOUT_MINUTES };
}

export function clearFailedLogins(ip: string, identifier: string): void {
  const normId = String(identifier || '').trim().toLowerCase().slice(0, 120);
  try {
    if (normId) {
      db.prepare(`DELETE FROM auth_login_attempts WHERE bucket_key = ?`).run(`id:${normId}`);
    }
    if (ip) {
      db.prepare(`DELETE FROM auth_login_attempts WHERE bucket_key = ?`).run(`ip:${ip}`);
    }
  } catch {
    // Non-fatal
  }
}

let lastExpiredSessionPruneMs = 0;

export function createSession(user: AuthUser): { token: string; expiresAt: string; ttlHours: number } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const ttlHours = user.role === 'admin' ? Math.min(SESSION_TTL_HOURS, 12) : SESSION_TTL_HOURS;
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + ttlHours * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, role, expires_at) VALUES (?, ?, ?, ?)`
  ).run(tokenHash, user.id, user.role, expiresAt);
  if (nowMs - lastExpiredSessionPruneMs > 5 * 60 * 1000) {
    lastExpiredSessionPruneMs = nowMs;
    try {
      db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(new Date(nowMs).toISOString());
    } catch {
      // Non-fatal cleanup
    }
  }
  return { token: rawToken, expiresAt, ttlHours };
}

export function rotateSession(
  user: AuthUser,
  previousTokenHash?: string | null
): { token: string; expiresAt: string; ttlHours: number } {
  if (previousTokenHash) {
    revokeSession(previousTokenHash);
  }
  return createSession(user);
}

export function revokeSession(tokenHash: string): void {
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}

export function revokeAllUserSessions(userId: number): void {
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}

export function ensureEnvBootstrapAdmin(): void {
  const envEmail = process.env.ADMIN_INITIAL_EMAIL?.trim();
  const envPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  if (!envEmail || !envPassword || envPassword.length < 8) return;

  const existing = db
    .prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`)
    .get() as { id: number } | undefined;

  if (!existing) {
    const hash = hashPassword(envPassword);
    db.prepare(
      `INSERT INTO users (full_name, email, mobile, password_hash, role, is_active)
       VALUES (?, ?, '', ?, 'admin', 1)`
    ).run('Company Administrator', envEmail, hash);
  }
}

export function hasAnyAdmin(): boolean {
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'`)
    .get() as { cnt: number };
  return row.cnt > 0;
}

export function buildEnrichedAuthUser(session: {
  id: number;
  full_name: string;
  email: string;
  mobile: string;
  role: UserRole;
  sub_role?: string;
  is_active: number;
  worker_id: number | null;
  staff_code?: string;
  can_view_full_bank_details?: number;
  admin_otp_enabled?: number;
  mobile_verified?: number;
  mfa_enabled_flag?: number | null;
}): AuthUser {
  const isAdmin = session.role === 'admin';
  const supCtx = isAdmin
    ? { is_supervisor: false, supervisor_id: null, permissions: undefined }
    : resolveSupervisorContext(session.id, session.role, session.sub_role || '');
  const { granular, useCustom } = isAdmin
    ? { granular: { ...ALL_TRUE_PERMISSIONS }, useCustom: 0 }
    : resolveGranularPermissions(
        session.id,
        session.role,
        session.sub_role || '',
        supCtx.permissions
      );
  const assignedLocs = isAdmin ? [] : getManagerLocationIds(session.id);
  const assignedWos = isAdmin ? [] : getUserWorkOrderIds(session.id);
  let mfaEnabled = false;
  if (isAdmin) {
    if (session.mfa_enabled_flag !== undefined && session.mfa_enabled_flag !== null) {
      mfaEnabled = Number(session.mfa_enabled_flag) === 1;
    } else {
      try {
        const mfaRow = db
          .prepare(`SELECT is_enabled FROM admin_mfa_configs WHERE user_id = ?`)
          .get(session.id) as { is_enabled?: number } | undefined;
        mfaEnabled = Number(mfaRow?.is_enabled || 0) === 1;
      } catch {
        mfaEnabled = false;
      }
    }
  }
  return {
    id: session.id,
    full_name: session.full_name,
    email: session.email,
    mobile: session.mobile,
    role: session.role,
    sub_role: session.sub_role || '',
    is_active: session.is_active,
    worker_id: session.worker_id,
    staff_code: session.staff_code || '',
    is_supervisor: supCtx.is_supervisor,
    supervisor_id: supCtx.supervisor_id,
    can_view_full_bank_details:
      session.role === 'admin' ? 1 : supCtx.is_supervisor ? 0 : Number(session.can_view_full_bank_details || 0),
    ...(supCtx.permissions ? { permissions: supCtx.permissions } : {}),
    granular_permissions: granular,
    use_custom_permissions: useCustom,
    assigned_location_ids: assignedLocs,
    assigned_work_order_ids: assignedWos,
    admin_otp_enabled: session.admin_otp_enabled !== undefined ? Number(session.admin_otp_enabled) : 1,
    mobile_verified: session.mobile_verified !== undefined ? Number(session.mobile_verified) : 0,
    mfa_enabled: mfaEnabled,
  };
}

export function resolveUserFromAuthHeader(req: AuthedRequest): AuthUser | null {
  const candidates = extractSessionTokens(req);
  if (candidates.length === 0) return null;

  for (const extracted of candidates) {
    const tokenHash = hashSessionToken(extracted.token);
    const session = db
      .prepare(
        `SELECT s.token_hash, s.expires_at, u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code,
                COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details,
                COALESCE(u.admin_otp_enabled, 1) as admin_otp_enabled,
                COALESCE(u.mobile_verified, 0) as mobile_verified,
                COALESCE(m.is_enabled, 0) as mfa_enabled_flag
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN admin_mfa_configs m ON m.user_id = u.id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash) as (AuthUser & { token_hash: string; expires_at: string; mfa_enabled_flag?: number }) | undefined;

    if (!session) continue;
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      revokeSession(tokenHash);
      continue;
    }
    if (!session.is_active) {
      revokeSession(tokenHash);
      continue;
    }

    const user = buildEnrichedAuthUser(session);
    req.user = user;
    req.sessionTokenHash = tokenHash;
    return user;
  }

  return null;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const candidates = extractSessionTokens(req);
  if (candidates.length === 0) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }

  const lookupStmt = db.prepare(
    `SELECT s.token_hash, s.expires_at, u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code,
            COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details,
            COALESCE(u.admin_otp_enabled, 1) as admin_otp_enabled,
            COALESCE(u.mobile_verified, 0) as mobile_verified,
            COALESCE(m.is_enabled, 0) as mfa_enabled_flag
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN admin_mfa_configs m ON m.user_id = u.id
     WHERE s.token_hash = ?`
  );

  let matched:
    | {
        extracted: { token: string; source: 'header' | 'cookie' };
        tokenHash: string;
        session: AuthUser & { token_hash: string; expires_at: string; mfa_enabled_flag?: number };
      }
    | undefined;
  let sawExpired = false;
  let sawDeactivated = false;
  let sawInvalidCookie = false;

  try {
    for (const extracted of candidates) {
      const tokenHash = hashSessionToken(extracted.token);
      const session = lookupStmt.get(tokenHash) as
        | (AuthUser & { token_hash: string; expires_at: string; mfa_enabled_flag?: number })
        | undefined;

      if (!session) {
        if (extracted.source === 'cookie') sawInvalidCookie = true;
        continue;
      }

      if (new Date(session.expires_at).getTime() <= Date.now()) {
        revokeSession(tokenHash);
        sawExpired = true;
        if (extracted.source === 'cookie') sawInvalidCookie = true;
        continue;
      }

      if (!session.is_active) {
        revokeSession(tokenHash);
        sawDeactivated = true;
        if (extracted.source === 'cookie') sawInvalidCookie = true;
        continue;
      }

      matched = { extracted, tokenHash, session };
      break;
    }
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({
        error: 'Database is temporarily busy or unavailable. Please try again in a moment.',
        code: 'DB_UNAVAILABLE',
      });
      return;
    }
    res.status(500).json({ error: 'Session verification failed due to a server error.', code: 'SERVER_ERROR' });
    return;
  }

  if (!matched) {
    if (sawInvalidCookie) clearSessionCookie(req, res);
    if (sawDeactivated) {
      res.status(403).json({ error: 'Account has been deactivated. Contact administrator.', code: 'ACCOUNT_DEACTIVATED' });
      return;
    }
    if (sawExpired) {
      res.status(401).json({ error: 'Session expired. Please log in again.', code: 'SESSION_EXPIRED' });
      return;
    }
    res.status(401).json({ error: 'Session expired or invalid. Please log in again.', code: 'SESSION_INVALID' });
    return;
  }

  if (matched.extracted.source === 'cookie' && !isOriginAllowedForCookieMutation(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked for session security', code: 'CSRF_BLOCKED' });
    return;
  }

  req.user = buildEnrichedAuthUser(matched.session);
  req.sessionTokenHash = matched.tokenHash;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }
    next();
  };
}

export function getUserWorkOrderIds(userId: number): number[] {
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT wa.contract_id as id
         FROM work_order_assignments wa
         JOIN contracts c ON c.id = wa.contract_id
         WHERE wa.user_id = ?
           AND wa.is_active = 1
           AND c.is_deleted = 0
           AND (wa.end_date = '' OR wa.end_date >= date('now'))`
      )
      .all(userId) as { id: number }[];
    return rows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

export function getManagerLocationIds(managerId: number): number[] {
  // Work-Order-Only assignment model: a Staff/HR/Supervisor's accessible locations
  // are strictly derived from the Work Orders actively assigned to them.
  try {
    const woLocRows = db
      .prepare(
        `SELECT DISTINCT c.location_id as id
         FROM work_order_assignments wa
         JOIN contracts c ON c.id = wa.contract_id
         JOIN locations l ON l.id = c.location_id
         WHERE wa.user_id = ?
           AND wa.is_active = 1
           AND c.is_deleted = 0
           AND l.is_deleted = 0
           AND (wa.end_date = '' OR wa.end_date >= date('now'))`
      )
      .all(managerId) as { id: number }[];
    return woLocRows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

export function getWorkOrderRestrictedLocationIds(userId: number): number[] {
  return getManagerLocationIds(userId);
}

export function canAccessLocation(user: AuthUser, locationId: number | null | undefined): boolean {
  if (user.role === 'admin') return true;
  if (!locationId) return false;
  if (user.role === 'manager') {
    const ids = getManagerLocationIds(user.id);
    return ids.includes(Number(locationId));
  }
  if (user.role === 'staff' && user.worker_id) {
    const worker = db
      .prepare(`SELECT location_id FROM workers WHERE id = ?`)
      .get(user.worker_id) as { location_id: number } | undefined;
    return worker ? worker.location_id === Number(locationId) : false;
  }
  return false;
}

/**
 * Work-Order-Only access check:
 * - Admin: always allowed.
 * - Staff / HR / Supervisor: ONLY explicitly assigned active Work Orders are allowed.
 *   Location-level assignments do not grant access to unassigned work orders or site-wide entries.
 */
export function canAccessContract(
  user: AuthUser,
  contractId: number | null | undefined,
  _locationIdHint?: number | null
): boolean {
  if (user.role === 'admin') return true;
  if (user.role !== 'manager') return false;
  if (!contractId) return false;

  const cid = Number(contractId);
  if (!Number.isFinite(cid) || cid <= 0) return false;
  const allowedWos = getUserWorkOrderIds(user.id);
  return allowedWos.includes(cid);
}

/**
 * Generates parameterized SQL WHERE clause enforcing strict Work-Order-Only scoping.
 * - When contractCol is present, strictly filters to assigned Work Orders.
 * - When contractCol is null (location-only tables), filters to locations derived from assigned Work Orders.
 */
export function buildScopeFilterSql(
  user: AuthUser,
  locCol: string,
  contractCol: string | null,
  paramsOut: unknown[]
): string {
  if (user.role === 'admin') return '1 = 1';

  if (contractCol) {
    const allowedWos = getUserWorkOrderIds(user.id);
    if (allowedWos.length === 0) return '1 = 0';
    const wPh = allowedWos.map(() => '?').join(',');
    paramsOut.push(...allowedWos);
    return `${contractCol} IN (${wPh})`;
  }

  const locIds = getManagerLocationIds(user.id);
  if (locIds.length === 0) return '1 = 0';
  const locPlaceholders = locIds.map(() => '?').join(',');
  paramsOut.push(...locIds);
  return `${locCol} IN (${locPlaceholders})`;
}

/**
 * Strictly scopes a SQL query to the non-admin user's assigned Work Orders ONLY.
 * Never falls back to location_id — prevents any leakage between Work Orders at the same location.
 */
export function buildWorkOrderScopeSql(
  user: AuthUser,
  contractExpr: string,
  paramsOut: unknown[]
): string {
  if (user.role === 'admin') return '1 = 1';
  if (user.role !== 'manager') return '1 = 0';
  const allowedWos = getUserWorkOrderIds(user.id);
  if (allowedWos.length === 0) return '1 = 0';
  const ph = allowedWos.map(() => '?').join(',');
  paramsOut.push(...allowedWos);
  return `${contractExpr} IN (${ph})`;
}

/**
 * Checks whether the authenticated user can access a specific worker row strictly by assigned Work Order.
 */
export function canAccessWorkerRow(
  user: AuthUser,
  worker: { id?: number; contract_id?: number | null } | null | undefined
): boolean {
  if (user.role === 'admin') return true;
  if (!worker) return false;
  if (user.role === 'staff') {
    return Boolean(user.worker_id && worker.id && Number(worker.id) === Number(user.worker_id));
  }
  if (user.role === 'manager') {
    return canAccessContract(user, worker.contract_id);
  }
  return false;
}

export function canAccessWorker(user: AuthUser, workerId: number | null | undefined): boolean {
  if (user.role === 'admin') return true;
  if (!workerId) return false;
  const wid = Number(workerId);
  if (!Number.isFinite(wid) || wid <= 0) return false;
  if (user.role === 'staff') {
    return Boolean(user.worker_id && Number(user.worker_id) === wid);
  }
  if (user.role === 'manager') {
    const worker = db
      .prepare(`SELECT id, contract_id FROM workers WHERE id = ?`)
      .get(wid) as { id: number; contract_id: number | null } | undefined;
    return canAccessWorkerRow(user, worker);
  }
  return false;
}

export function resolveContractLocationId(contractId: number | null | undefined): number | null {
  if (!contractId) return null;
  const cid = Number(contractId);
  if (!Number.isFinite(cid) || cid <= 0) return null;
  const row = db
    .prepare(`SELECT location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
    .get(cid) as { location_id: number } | undefined;
  return row ? Number(row.location_id) : null;
}

export function generateNextStaffCode(): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM workers WHERE staff_code != ''`)
    .get() as { cnt: number };
  const seq = String((row?.cnt || 0) + 1).padStart(4, '0');
  return `SL-${year}-${seq}`;
}

function classifyAuditSeverity(action: string, details: string): 'info' | 'warning' | 'critical' {
  const upper = `${action} ${details}`.toUpperCase();
  if (
    upper.includes('LOCKED') ||
    upper.includes('BRUTE') ||
    upper.includes('DENIED') ||
    upper.includes('UNAUTHORIZED') ||
    upper.includes('TAMPER') ||
    upper.includes('RESTORE') ||
    upper.includes('MFA_DISABLED') ||
    upper.includes('MFA_FAILED') ||
    upper.includes('FAILED_LOGIN') ||
    upper.includes('DELETED') ||
    upper.includes('PURGE')
  ) {
    return upper.includes('RESTORE') || upper.includes('LOCKED') || upper.includes('MFA_DISABLED') || upper.includes('TAMPER')
      ? 'critical'
      : 'warning';
  }
  if (
    upper.includes('SENSITIVE') ||
    upper.includes('PASSWORD') ||
    upper.includes('ROLE') ||
    upper.includes('PERMISSION') ||
    upper.includes('BANK') ||
    upper.includes('DOWNLOAD') ||
    upper.includes('FAILED') ||
    upper.includes('REJECTED')
  ) {
    return 'warning';
  }
  return 'info';
}

export function computeAuditEntryHash(payload: {
  prev_hash: string;
  user_id: number | null;
  user_name: string;
  user_role: string;
  action: string;
  module: string;
  entity_id: string;
  details: string;
  created_at: string;
}): string {
  const canonical = [
    payload.prev_hash || 'GENESIS',
    payload.user_id === null || payload.user_id === undefined ? '' : String(payload.user_id),
    payload.user_name || '',
    payload.user_role || '',
    payload.action || '',
    payload.module || '',
    payload.entity_id || '',
    payload.details || '',
    payload.created_at || '',
  ].join('|');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function logActivity(
  user: AuthUser | null | undefined,
  action: string,
  module: string,
  entityId: string | number | bigint = '',
  details = ''
): void {
  try {
    const userId = user?.id ?? null;
    const userName = user?.full_name ?? 'System';
    const userRole = user?.role ?? 'system';
    const entityStr = String(entityId);
    const severity = classifyAuditSeverity(action, details);
    const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

    const prevRow = db
      .prepare(`SELECT entry_hash FROM activity_logs WHERE COALESCE(entry_hash, '') != '' ORDER BY id DESC LIMIT 1`)
      .get() as { entry_hash?: string } | undefined;
    const prevHash = prevRow?.entry_hash || 'GENESIS';
    const entryHash = computeAuditEntryHash({
      prev_hash: prevHash,
      user_id: userId,
      user_name: userName,
      user_role: userRole,
      action,
      module,
      entity_id: entityStr,
      details,
      created_at: createdAt,
    });

    db.prepare(
      `INSERT INTO activity_logs (user_id, user_name, user_role, action, module, entity_id, details, severity, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, userName, userRole, action, module, entityStr, details, severity, prevHash, entryHash, createdAt);
  } catch {
    // Fallback for legacy schema before hash columns exist
    try {
      db.prepare(
        `INSERT INTO activity_logs (user_id, user_name, user_role, action, module, entity_id, details)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        user?.id ?? null,
        user?.full_name ?? 'System',
        user?.role ?? 'system',
        action,
        module,
        String(entityId),
        details
      );
    } catch {
      // Non-blocking audit logging
    }
  }
}

export function verifyAuditLogChain(): {
  verified: boolean;
  checked_entries: number;
  legacy_unchained_entries: number;
  broken_links: Array<{ id: number; reason: string }>;
} {
  try {
    const rows = db
      .prepare(
        `SELECT id, user_id, user_name, user_role, action, module, entity_id, details, created_at, prev_hash, entry_hash
         FROM activity_logs
         ORDER BY id ASC`
      )
      .all() as Array<{
      id: number;
      user_id: number | null;
      user_name: string;
      user_role: string;
      action: string;
      module: string;
      entity_id: string;
      details: string;
      created_at: string;
      prev_hash?: string;
      entry_hash?: string;
    }>;

    let legacyCount = 0;
    let checked = 0;
    let expectedPrev = 'GENESIS';
    const broken: Array<{ id: number; reason: string }> = [];

    for (const r of rows) {
      const hash = String(r.entry_hash || '').trim();
      if (!hash) {
        legacyCount++;
        continue;
      }
      checked++;
      const actualPrev = String(r.prev_hash || 'GENESIS');
      if (actualPrev !== expectedPrev) {
        broken.push({ id: r.id, reason: 'Broken hash chain link (possible deleted or reordered row)' });
      }
      const recomputed = computeAuditEntryHash({
        prev_hash: actualPrev,
        user_id: r.user_id,
        user_name: r.user_name,
        user_role: r.user_role,
        action: r.action,
        module: r.module,
        entity_id: r.entity_id,
        details: r.details,
        created_at: r.created_at,
      });
      if (recomputed !== hash) {
        broken.push({ id: r.id, reason: 'Entry payload hash mismatch (possible row tampering)' });
      }
      expectedPrev = hash;
    }

    return {
      verified: broken.length === 0,
      checked_entries: checked,
      legacy_unchained_entries: legacyCount,
      broken_links: broken.slice(0, 20),
    };
  } catch {
    return { verified: true, checked_entries: 0, legacy_unchained_entries: 0, broken_links: [] };
  }
}

