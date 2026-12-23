import {
  markMutationCancelled,
  markMutationFailed,
  markMutationSaving,
  notifyMutationConfirmed,
  retryFailedCloudSync,
} from './cloudSync';
import { enqueueOfflineMutation, isEligibleForOfflineQueue } from './offlineQueue';

export type UserRole = 'admin' | 'manager' | 'staff';
export type LoginPortal = 'admin' | 'manager' | 'hr' | 'staff';

export interface SupervisorPermissions {
  can_submit_attendance: boolean;
  can_view_workers: boolean;
  can_view_materials: boolean;
  can_record_material_issue: boolean;
  can_submit_work_progress: boolean;
  can_upload_site_docs: boolean;
}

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
  accommodation_view?: boolean;
  accommodation_manage?: boolean;
  rent_manage?: boolean;
  kitchen_manage?: boolean;
  cylinder_manage?: boolean;
}

export function isHrUser(user?: { role?: string; sub_role?: string } | null): boolean {
  return Boolean(user && user.role === 'manager' && /\bhr\b/i.test(user.sub_role || ''));
}

export function isSupervisorUser(
  user?: { role?: string; sub_role?: string; is_supervisor?: boolean } | null
): boolean {
  if (!user || user.role === 'admin') return false;
  return Boolean(user.is_supervisor || /\bsupervisor\b/i.test(user.sub_role || ''));
}

export function hasGranularPermission(
  user: AuthUser | null | undefined,
  perm: keyof GranularPermissions
): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (perm === 'workers_delete') return false;
  if (user.granular_permissions) {
    return Boolean(user.granular_permissions[perm]);
  }
  return false;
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

export function getRoleLabel(role: UserRole | LoginPortal | string | null | undefined, subRole?: string | null): string {
  if (role === 'admin') return 'Admin';
  if (role === 'hr') return 'HR';
  if (role === 'manager') {
    if (subRole && /\bsupervisor\b/i.test(subRole)) return 'Supervisor';
    if (subRole && /\bhr\b/i.test(subRole)) return 'HR';
    return 'Staff';
  }
  if (role === 'staff') return 'Worker';
  return role ? String(role) : '';
}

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
  can_view_full_bank_details?: number | boolean;
  permissions?: SupervisorPermissions;
  granular_permissions?: GranularPermissions;
  use_custom_permissions?: number;
  assigned_location_ids?: number[];
  assigned_work_order_ids?: number[];
  admin_otp_enabled?: number;
  mobile_verified?: number;
  mfa_enabled?: boolean;
}

// Keep auth token in memory, mirrored to tab-scoped sessionStorage (cleared on tab close/logout/401, never localStorage)
// so same-tab refreshes inside preview iframes remain signed in even when browsers restrict third-party cookies.
const TAB_SESSION_TOKEN_KEY = 'gk_cms_tab_session_token';

function readTabSessionToken(): string | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(TAB_SESSION_TOKEN_KEY);
    return raw && raw.trim().length >= 16 ? raw.trim() : null;
  } catch {
    return null;
  }
}

function writeTabSessionToken(token: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    if (token && token.trim()) {
      window.sessionStorage.setItem(TAB_SESSION_TOKEN_KEY, token.trim());
    } else {
      window.sessionStorage.removeItem(TAB_SESSION_TOKEN_KEY);
    }
  } catch {
    // Ignore storage restrictions in sandboxed environments
  }
}

let memoryToken: string | null = readTabSessionToken();
const sessionExpiredListeners = new Set<() => void>();
let lastSessionExpiredNotifyMs = 0;

export function subscribeSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired(): void {
  const now = Date.now();
  if (now - lastSessionExpiredNotifyMs < 3000) return;
  lastSessionExpiredNotifyMs = now;
  for (const fn of sessionExpiredListeners) {
    try {
      fn();
    } catch {
      // keep listeners isolated
    }
  }
}

export interface AdminDuplicateMatchItem {
  id: number | string;
  label: string;
  details?: string;
}

export interface AdminDuplicatePromptPayload {
  error: string;
  code: string;
  entity_type?: string;
  entity_label?: string;
  field_label?: string;
  attempted_value?: string;
  table_name?: string;
  can_merge_incoming?: boolean;
  policy_mode?: 'strict' | 'optional_allow';
  existing_matches?: AdminDuplicateMatchItem[];
}

export type AdminDuplicatePromptDecision =
  | { action: 'skip' }
  | { action: 'merge'; targetId: number; notes?: string }
  | { action: 'ignore'; notes?: string }
  | { action: 'allow'; notes?: string };

type AdminDuplicatePromptHandler = (
  payload: AdminDuplicatePromptPayload
) => Promise<AdminDuplicatePromptDecision>;
let adminDuplicatePromptHandler: AdminDuplicatePromptHandler | null = null;

export function registerAdminDuplicatePromptHandler(
  handler: AdminDuplicatePromptHandler | null
): () => void {
  adminDuplicatePromptHandler = handler;
  return () => {
    if (adminDuplicatePromptHandler === handler) {
      adminDuplicatePromptHandler = null;
    }
  };
}

// Active Work Order workspace context (synchronized by WorkOrderProvider)
export interface GlobalActiveWorkOrderRef {
  id: number;
  location_id: number;
  work_order_number: string;
}

let activeWorkOrderRef: GlobalActiveWorkOrderRef | null = null;

export function setGlobalActiveWorkOrder(wo: GlobalActiveWorkOrderRef | null): void {
  activeWorkOrderRef = wo;
}

export function getGlobalActiveWorkOrder(): GlobalActiveWorkOrderRef | null {
  return activeWorkOrderRef;
}

// Explicit allowlist of Work Order-scoped GET endpoints
const WORK_ORDER_SCOPED_GET_PATHS = new Set<string>([
  '/api/dashboard/summary',
  '/api/supervisor/dashboard',
  '/api/painting',
  '/api/scaffolding',
  '/api/materials',
  '/api/material-stock/overview',
  '/api/workers',
  '/api/attendance',
  '/api/attendance/approvals',
  '/api/attendance/approvals/details',
  '/api/labour-payments',
  '/api/expenses',
  '/api/daily-credits',
  '/api/daily-finance/summary',
  '/api/ration-files',
  '/api/bank-statements',
  '/api/ra-bills',
  '/api/customer-receipts',
  '/api/site-financials',
  '/api/hr-documents',
  '/api/worker-documents',
  '/api/measurements',
  '/api/payroll',
  '/api/payroll/attendance-readiness',
  '/api/deductions',
  '/api/iocl-forms/history',
  '/api/leave-requests',
  '/api/leave-requests/pending-count',
  '/api/worker-bank-accounts',
  '/api/worker-bank-accounts/export-data',
  '/api/staff-registrations',
  '/api/worker-corrections',
  '/api/attendance-suite/employee-configs',
  '/api/attendance-suite/selfie-punches',
  '/api/attendance-suite/reports/daily',
  '/api/attendance-suite/reports/monthly',
  '/api/attendance-suite/reports/periodic',
  '/api/attendance-suite/reports/location',
  '/api/attendance-suite/reports/leave',
  '/api/attendance-suite/reports/salary',
  '/api/attendance-suite/reports/yearly',
  '/api/biometric-assignments/records',
  '/api/biometric-assignments/reports',
]);

// Explicit allowlist of Work Order-scoped POST endpoints where missing contract_id defaults to active Work Order
const WORK_ORDER_SCOPED_POST_PATHS = new Set<string>([
  '/api/painting',
  '/api/scaffolding',
  '/api/materials',
  '/api/material-stock/items',
  '/api/material-stock/transactions',
  '/api/workers',
  '/api/attendance/bulk',
  '/api/attendance/submit',
  '/api/labour-payments',
  '/api/expenses',
  '/api/daily-credits',
  '/api/ration-files',
  '/api/ra-bills',
  '/api/customer-receipts',
  '/api/hr-documents',
  '/api/measurements',
  '/api/deductions',
  '/api/payroll/generate',
]);

function applyActiveWorkOrderToPath(path: string, method: string, skip?: boolean): string {
  if (skip || !activeWorkOrderRef || method !== 'GET') return path;
  const qIndex = path.indexOf('?');
  const pathname = qIndex >= 0 ? path.slice(0, qIndex) : path;
  if (!WORK_ORDER_SCOPED_GET_PATHS.has(pathname)) return path;
  const params = new URLSearchParams(qIndex >= 0 ? path.slice(qIndex + 1) : '');
  if (params.has('contract_id')) return path;
  params.set('contract_id', String(activeWorkOrderRef.id));
  return `${pathname}?${params.toString()}`;
}

function applyActiveWorkOrderToBody(path: string, method: string, rawBody: unknown, skip?: boolean): unknown {
  if (skip || !activeWorkOrderRef || method !== 'POST') return rawBody;
  const qIndex = path.indexOf('?');
  const pathname = qIndex >= 0 ? path.slice(0, qIndex) : path;
  if (!WORK_ORDER_SCOPED_POST_PATHS.has(pathname)) return rawBody;

  if (rawBody instanceof FormData) {
    const existingContract = rawBody.get('contract_id');
    if (!existingContract || String(existingContract).trim() === '') {
      rawBody.set('contract_id', String(activeWorkOrderRef.id));
    }
    const existingLoc = rawBody.get('location_id');
    if (!existingLoc || String(existingLoc).trim() === '') {
      rawBody.set('location_id', String(activeWorkOrderRef.location_id));
    }
    return rawBody;
  }

  if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) {
    const obj = rawBody as Record<string, unknown>;
    const needsContract = obj.contract_id === undefined || obj.contract_id === null || obj.contract_id === '';
    const needsLocation = obj.location_id === undefined || obj.location_id === null || obj.location_id === '';
    if (needsContract || needsLocation) {
      return {
        ...obj,
        ...(needsContract ? { contract_id: activeWorkOrderRef.id } : {}),
        ...(needsLocation ? { location_id: activeWorkOrderRef.location_id } : {}),
      };
    }
  }
  return rawBody;
}

// Short-window duplicate-submit guard + in-memory last-failed mutation for safe Retry
interface PendingMutationReplay {
  path: string;
  method: string;
  body: unknown;
  idempotencyKey?: string;
  extraHeaders?: Record<string, string>;
}

const recentMutationKeys = new Map<string, { key: string; ts: number; inFlight?: Promise<unknown> }>();
let lastFailedMutation: PendingMutationReplay | null = null;

export function setAuthToken(token: string | null): void {
  const clean = token && token.trim() ? token.trim() : null;
  memoryToken = clean;
  writeTabSessionToken(clean);
  if (!clean) {
    lastFailedMutation = null;
    recentMutationKeys.clear();
    activeWorkOrderRef = null;
  }
}

export function getAuthToken(): string | null {
  if (!memoryToken) {
    memoryToken = readTabSessionToken();
  }
  return memoryToken;
}

export function hasFailedDatabaseMutation(): boolean {
  return Boolean(lastFailedMutation);
}

export async function retryLastFailedSave(): Promise<boolean> {
  if (lastFailedMutation) {
    const attempt = { ...lastFailedMutation };
    try {
      await apiFetch(attempt.path, {
        method: attempt.method,
        body: attempt.body,
        idempotencyKey: attempt.idempotencyKey,
        extraHeaders: attempt.extraHeaders,
        allowOfflineQueue: false,
      });
      lastFailedMutation = null;
      return true;
    } catch {
      return false;
    }
  }
  await retryFailedCloudSync();
  return true;
}

function isTrackedDatabaseMutation(path: string, method: string): boolean {
  const upper = method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(upper)) return false;
  if (path.startsWith('/api/sync/')) return false;
  if (path.startsWith('/api/pdf-tools/')) return false;
  if (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/mfa/') ||
    path.startsWith('/api/auth/logout') ||
    path.startsWith('/api/auth/otp/') ||
    path.startsWith('/api/dashboard/today-punching/fast-sync')
  ) {
    return false;
  }
  return path.startsWith('/api/');
}

function computeMutationFingerprint(method: string, path: string, bodyString: string | undefined): string {
  // Simple deterministic FNV-1a hash of payload to coalesce rapid double-clicks on Save
  const raw = `${method.toUpperCase()}|${path}|${bodyString || ''}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${method.toUpperCase()}:${path}:${(hash >>> 0).toString(16)}:${raw.length}`;
}

export async function apiFetch<T = unknown>(
  rawPath: string,
  options: {
    method?: string;
    body?: unknown;
    isFormData?: boolean;
    idempotencyKey?: string;
    allowOfflineQueue?: boolean;
    extraHeaders?: Record<string, string>;
    skipActiveWorkOrder?: boolean;
    skipDuplicatePrompt?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const path = applyActiveWorkOrderToPath(rawPath, method, options.skipActiveWorkOrder);
  const resolvedBodyInput = applyActiveWorkOrderToBody(path, method, options.body, options.skipActiveWorkOrder);
  const tracked = isTrackedDatabaseMutation(path, method);
  const isFormData = resolvedBodyInput instanceof FormData || Boolean(options.isFormData);
  const serializedBody =
    resolvedBodyInput === undefined || resolvedBodyInput instanceof FormData
      ? undefined
      : typeof resolvedBodyInput === 'string'
      ? resolvedBodyInput
      : JSON.stringify(resolvedBodyInput);

  let idempotencyKey = options.idempotencyKey;
  let fingerprint: string | null = null;

  if (!idempotencyKey && tracked && !isFormData && ['POST', 'PUT', 'PATCH'].includes(method)) {
    fingerprint = computeMutationFingerprint(method, path, serializedBody);
    const now = Date.now();
    // Prune stale dedup entries (> 5s)
    for (const [fp, entry] of recentMutationKeys.entries()) {
      if (now - entry.ts > 5000 && !entry.inFlight) {
        recentMutationKeys.delete(fp);
      }
    }
    const existing = recentMutationKeys.get(fingerprint);
    if (existing?.inFlight) {
      // Exact duplicate rapid double-click while previous request is in flight: reuse same promise
      return existing.inFlight as Promise<T>;
    }
    if (existing && now - existing.ts < 2500) {
      // Rapid second click right after completion: reuse same X-Idempotency-Key so server replays cleanly
      idempotencyKey = existing.key;
    } else {
      idempotencyKey = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
  }

  if (tracked) {
    markMutationSaving();
  }

  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  if (idempotencyKey) {
    headers['X-Idempotency-Key'] = idempotencyKey;
  }
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      if (v) headers[k] = v;
    }
  }

  let body: BodyInit | undefined;
  if (resolvedBodyInput instanceof FormData) {
    body = resolvedBodyInput;
  } else if (serializedBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = serializedBody;
  }

  const canQueueOffline =
    options.allowOfflineQueue !== false &&
    Boolean(idempotencyKey) &&
    isEligibleForOfflineQueue(path, method, isFormData);

  if (canQueueOffline && typeof navigator !== 'undefined' && !navigator.onLine && idempotencyKey) {
    await enqueueOfflineMutation(path, method, resolvedBodyInput, idempotencyKey);
    return { ok: true, queued_offline: true } as T;
  }

  const executeRequest = async (): Promise<T> => {
    let res: Response;
    const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 25000;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutHandle =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      res = await fetch(path, {
        method,
        headers,
        body,
        cache: 'no-store',
        credentials: 'include',
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (networkErr: unknown) {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      const isTimeout =
        (networkErr instanceof DOMException && networkErr.name === 'AbortError') ||
        (networkErr instanceof Error && networkErr.name === 'AbortError');
      if (!isTimeout && canQueueOffline && idempotencyKey) {
        await enqueueOfflineMutation(path, method, options.body, idempotencyKey);
        return { ok: true, queued_offline: true } as T;
      }
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const rawNetMsg = networkErr instanceof Error ? networkErr.message : '';
      const msg = isTimeout
        ? `Request timed out after ${Math.round(timeoutMs / 1000)}s. Please check your connection and try again.`
        : isOffline
        ? 'You appear to be offline. Please check your internet connection and try again.'
        : /failed to fetch|networkerror|load failed/i.test(rawNetMsg)
        ? 'Unable to reach the server right now. Please check your connection and try again.'
        : rawNetMsg || 'Network connection failed. Please try again.';
      if (tracked && !isFormData) {
        lastFailedMutation = {
          path,
          method,
          body: options.body,
          idempotencyKey,
          extraHeaders: options.extraHeaders,
        };
      }
      if (tracked) markMutationFailed(msg);
      const netErrObj = new Error(msg) as Error & { status?: number; code?: string };
      netErrObj.code = isTimeout ? 'TIMEOUT' : isOffline ? 'OFFLINE' : 'NETWORK_ERROR';
      throw netErrObj;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    if (!res.ok) {
      let errMsg =
        res.status === 503
          ? 'Database or server is temporarily unavailable. Please wait a moment and try again.'
          : res.status >= 500
          ? 'Server encountered an unexpected error. Please try again in a moment.'
          : `Request failed (${res.status})`;
      let errPayload: unknown = undefined;
      let errCode: string | undefined = undefined;
      try {
        const data = await res.json();
        errPayload = data;
        if (data && typeof data.error === 'string' && data.error.trim()) errMsg = data.error;
        if (data && typeof data.code === 'string' && data.code.trim()) errCode = data.code;
      } catch {
        // Ignore JSON parse errors on error response
      }
      // Allow retrying transient server/conflict failures with the same idempotency key
      if (tracked && !isFormData && (res.status >= 500 || res.status === 408 || res.status === 429 || res.status === 503)) {
        lastFailedMutation = {
          path,
          method,
          body: options.body,
          idempotencyKey,
          extraHeaders: options.extraHeaders,
        };
      }
      if (
        res.status === 401 &&
        !path.startsWith('/api/auth/') &&
        !path.startsWith('/api/public/')
      ) {
        notifySessionExpired();
      }
      if (
        res.status === 409 &&
        !options.skipDuplicatePrompt &&
        headers['X-Allow-Duplicate-Override'] !== '1' &&
        adminDuplicatePromptHandler &&
        errPayload &&
        typeof errPayload === 'object' &&
        (errPayload as Record<string, unknown>).code === 'DUPLICATE_ENTITY_REQUIRES_ADMIN_APPROVAL' &&
        (errPayload as Record<string, unknown>).admin_override_allowed === true &&
        (errPayload as Record<string, unknown>).use_dedicated_worker_modal !== true
      ) {
        const promptData = errPayload as Record<string, unknown>;
        const tableName = typeof promptData.table_name === 'string' ? promptData.table_name : '';
        const decision = await adminDuplicatePromptHandler({
          error: errMsg,
          code: String(promptData.code || 'DUPLICATE_ENTITY_REQUIRES_ADMIN_APPROVAL'),
          entity_type: typeof promptData.entity_type === 'string' ? promptData.entity_type : undefined,
          entity_label: typeof promptData.entity_label === 'string' ? promptData.entity_label : undefined,
          field_label: typeof promptData.field_label === 'string' ? promptData.field_label : undefined,
          attempted_value: typeof promptData.attempted_value === 'string' ? promptData.attempted_value : undefined,
          table_name: tableName || undefined,
          can_merge_incoming: promptData.can_merge_incoming === true,
          policy_mode: promptData.policy_mode === 'optional_allow' ? 'optional_allow' : 'strict',
          existing_matches: Array.isArray(promptData.existing_matches)
            ? (promptData.existing_matches as AdminDuplicateMatchItem[])
            : [],
        });

        if (decision.action === 'merge' && tableName && decision.targetId > 0) {
          const incomingData =
            resolvedBodyInput &&
            typeof resolvedBodyInput === 'object' &&
            !(resolvedBodyInput instanceof FormData) &&
            !Array.isArray(resolvedBodyInput)
              ? (resolvedBodyInput as Record<string, unknown>)
              : {};
          return apiFetch<T>('/api/duplicates/merge-incoming', {
            method: 'POST',
            body: {
              table_name: tableName,
              target_id: decision.targetId,
              incoming_data: incomingData,
              notes: decision.notes || '',
            },
            skipDuplicatePrompt: true,
          });
        }

        if (decision.action === 'ignore' || decision.action === 'allow') {
          const retryBody =
            options.body &&
            typeof options.body === 'object' &&
            !(options.body instanceof FormData) &&
            !Array.isArray(options.body)
              ? {
                  ...(options.body as Record<string, unknown>),
                  allow_duplicate_override: true,
                  duplicate_decision: decision.action,
                  ...(decision.notes ? { duplicate_override_reason: decision.notes } : {}),
                }
              : options.body;
          return apiFetch<T>(rawPath, {
            ...options,
            body: retryBody,
            idempotencyKey: undefined,
            skipDuplicatePrompt: true,
            extraHeaders: {
              ...(options.extraHeaders || {}),
              'X-Allow-Duplicate-Override': '1',
              'X-Duplicate-Decision': decision.action,
            },
          });
        }

        errMsg = 'Skipped duplicate entry (existing record kept unchanged).';
        errCode = 'DUPLICATE_SKIPPED';
      }
      if (tracked) {
        if (errCode === 'DUPLICATE_SKIPPED') {
          markMutationCancelled();
        } else {
          markMutationFailed(errMsg);
        }
      }
      const errObj = new Error(errMsg) as Error & { status?: number; code?: string; payload?: unknown };
      errObj.status = res.status;
      errObj.code = errCode;
      errObj.payload = errPayload;
      throw errObj;
    }

    const json = (await res.json()) as T;
    // Confirm Saved ONLY AFTER server database transaction succeeded (HTTP 2xx)
    if (tracked) {
      if (lastFailedMutation && lastFailedMutation.idempotencyKey === idempotencyKey) {
        lastFailedMutation = null;
      }
      notifyMutationConfirmed(path);
    }
    return json;
  };

  if (fingerprint && idempotencyKey) {
    const promise = executeRequest();
    recentMutationKeys.set(fingerprint, { key: idempotencyKey, ts: Date.now(), inFlight: promise });
    try {
      const result = await promise;
      recentMutationKeys.set(fingerprint, { key: idempotencyKey, ts: Date.now() });
      return result;
    } catch (err) {
      // Remove inFlight so manual retry isn't stuck on rejected promise
      recentMutationKeys.delete(fingerprint);
      throw err;
    }
  }

  return executeRequest();
}

export async function downloadPrivateFile(
  fileId: string,
  filename: string,
  mode: 'download' | 'view' = 'download',
  includeArchived = false
): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }

  const params = new URLSearchParams();
  if (mode === 'download') params.set('download', '1');
  if (includeArchived) params.set('archived', '1');
  const qs = params.toString();
  const url = `/api/files/${encodeURIComponent(fileId)}${qs ? `?${qs}` : ''}`;
  const res = await fetch(url, { headers, credentials: 'include' });
  if (!res.ok) {
    let msg = 'Could not access private file';
    try {
      const data = await res.json();
      if (data.error) msg = data.error;
    } catch {
      // fallback
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  if (mode === 'download') {
    a.download = filename || 'document';
  } else {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
}

export async function fetchPrivateFileArrayBuffer(fileId: string): Promise<ArrayBuffer> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, { headers, credentials: 'include' });
  if (!res.ok) {
    let msg = 'Could not load PDF file';
    try {
      const data = await res.json();
      if (data.error) msg = data.error;
    } catch {
      // fallback
    }
    throw new Error(msg);
  }
  return res.arrayBuffer();
}

export async function apiFetchBlob(
  url: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {}
): Promise<{ blob: Blob; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const method = options.method || 'GET';
  let bodyInit: BodyInit | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      bodyInit = options.body;
    } else {
      headers['Content-Type'] = 'application/json';
      bodyInit = JSON.stringify(options.body);
    }
  }
  const res = await fetch(url, { method, headers, body: bodyInit, credentials: 'include' });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) msg = String(data.error);
    } catch {
      // fallback
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  return { blob, headers: res.headers };
}

export async function softDeletePrivateFile(fileId: string, reason: string): Promise<void> {
  await apiFetch(`/api/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    body: { reason },
  });
}

export async function downloadBackupJson(): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const res = await fetch('/api/admin/backup', { headers, credentials: 'include' });
  if (!res.ok) {
    throw new Error('Failed to export database backup');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = `siteledger-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}

export async function downloadAuthorizedBackup(filename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const res = await fetch(`/api/admin/backups/${encodeURIComponent(filename)}/download`, {
    headers,
    credentials: 'include',
  });
  if (!res.ok) {
    let msg = 'Failed to download SQLite backup file';
    try {
      const data = await res.json();
      if (data.error) msg = data.error;
    } catch {
      // fallback
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}

export async function downloadFilesArchive(): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  const res = await fetch('/api/admin/backups/files-archive', { headers, credentials: 'include' });
  if (!res.ok) {
    throw new Error('Failed to export uploaded files archive');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = `siteledger-files-archive-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}

/**
 * Compares the originally loaded record against the edited form state for
 * optional fields. Returns field names that previously had a value and were
 * intentionally emptied by the user, so the backend only clears fields when
 * explicitly requested and never overwrites saved data with accidental blanks.
 */
export function computeClearFields(
  original: Record<string, unknown> | null | undefined,
  current: Record<string, unknown>,
  optionalFields: string[]
): string[] {
  if (!original) return [];
  const cleared: string[] = [];
  for (const field of optionalFields) {
    const prev = original[field];
    const next = current[field];
    const hadValue =
      prev !== null &&
      prev !== undefined &&
      (typeof prev === 'string' ? prev.trim() !== '' : Array.isArray(prev) ? prev.length > 0 : true);
    const isNowEmpty =
      next === null ||
      next === undefined ||
      (typeof next === 'string' ? next.trim() === '' : Array.isArray(next) ? next.length === 0 : false);
    if (hadValue && isNowEmpty) {
      cleared.push(field);
    }
  }
  return cleared;
}

