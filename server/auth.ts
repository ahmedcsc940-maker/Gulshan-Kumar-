import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db.ts';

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
  const secretPath = path.join(process.cwd(), 'data', '.session_secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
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

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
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

function hashSessionToken(rawToken: string): string {
  return crypto.createHmac('sha256', SESSION_PEPPER).update(rawToken).digest('hex');
}

export function createSession(user: AuthUser): { token: string; expiresAt: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, role, expires_at) VALUES (?, ?, ?, ?)`
  ).run(tokenHash, user.id, user.role, expiresAt);
  return { token: rawToken, expiresAt };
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

export function resolveUserFromAuthHeader(req: AuthedRequest): AuthUser | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const session = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code, COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as (AuthUser & { token_hash: string; expires_at: string }) | undefined;

  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    revokeSession(tokenHash);
    return null;
  }
  if (!session.is_active) {
    revokeSession(tokenHash);
    return null;
  }

  const supCtx = resolveSupervisorContext(session.id, session.role, session.sub_role || '');
  const user: AuthUser = {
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
    can_view_full_bank_details: session.role === 'admin' ? 1 : supCtx.is_supervisor ? 0 : Number(session.can_view_full_bank_details || 0),
    ...(supCtx.permissions ? { permissions: supCtx.permissions } : {}),
  };
  req.user = user;
  req.sessionTokenHash = tokenHash;
  return user;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'Invalid authentication token' });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const session = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code, COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as (AuthUser & { token_hash: string; expires_at: string }) | undefined;

  if (!session) {
    res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
    return;
  }

  if (new Date(session.expires_at).getTime() <= Date.now()) {
    revokeSession(tokenHash);
    res.status(401).json({ error: 'Session expired. Please log in again.' });
    return;
  }

  if (!session.is_active) {
    revokeSession(tokenHash);
    res.status(403).json({ error: 'Account has been deactivated. Contact administrator.' });
    return;
  }

  const supCtx = resolveSupervisorContext(session.id, session.role, session.sub_role || '');
  req.user = {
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
    can_view_full_bank_details: session.role === 'admin' ? 1 : supCtx.is_supervisor ? 0 : Number(session.can_view_full_bank_details || 0),
    ...(supCtx.permissions ? { permissions: supCtx.permissions } : {}),
  };
  req.sessionTokenHash = tokenHash;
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

export function getManagerLocationIds(managerId: number): number[] {
  const rows = db
    .prepare(
      `SELECT id FROM locations WHERE manager_id = ?
       UNION
       SELECT location_id as id FROM location_managers WHERE manager_id = ?`
    )
    .all(managerId, managerId) as { id: number }[];
  const set = new Set<number>(rows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0));
  try {
    const sup = db
      .prepare(
        `SELECT location_id, assigned_location_ids_json FROM supervisor_profiles
         WHERE user_id = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1`
      )
      .get(managerId) as { location_id: number | null; assigned_location_ids_json: string } | undefined;
    if (sup) {
      if (sup.location_id) set.add(Number(sup.location_id));
      try {
        const parsed = JSON.parse(sup.assigned_location_ids_json || '[]');
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            const n = Number(id);
            if (Number.isFinite(n) && n > 0) set.add(n);
          }
        }
      } catch {
        // ignore invalid json
      }
    }
  } catch {
    // ignore if table not initialized yet
  }
  return Array.from(set);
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

export function generateNextStaffCode(): string {
  const year = new Date().getFullYear();
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM workers WHERE staff_code != ''`)
    .get() as { cnt: number };
  const seq = String((row?.cnt || 0) + 1).padStart(4, '0');
  return `SL-${year}-${seq}`;
}

export function logActivity(
  user: AuthUser | null | undefined,
  action: string,
  module: string,
  entityId: string | number | bigint = '',
  details = ''
): void {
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
