import { markOfflineQueued, setNetworkAndQueueStatus } from './cloudSync';

export interface QueuedMutation {
  id: string;
  idempotencyKey: string;
  path: string;
  method: string;
  body: unknown;
  createdAt: string;
  attempts: number;
  status?: 'pending' | 'failed';
  lastError?: string;
  clientRecordId?: string;
  entityLabel?: string;
}

export interface OfflineQueueSummary {
  pendingCount: number;
  failedCount: number;
  totalCount: number;
  items: QueuedMutation[];
}

const DB_NAME = 'siteledger_offline_queue_v1';
const STORE_NAME = 'mutations';

/**
 * Security guard: NEVER persist authentication, bank account, Aadhaar/KYC, or password payloads in IndexedDB.
 */
export function isEligibleForOfflineQueue(path: string, method: string, isFormData: boolean): boolean {
  if (isFormData) return false;
  const upper = method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH'].includes(upper)) return false;
  const lower = path.toLowerCase();
  if (
    lower.includes('/auth/') ||
    lower.includes('/worker-bank-accounts') ||
    lower.includes('/my-bank-account') ||
    lower.includes('/users') ||
    lower.includes('/sync/') ||
    lower.includes('/admin/backups') ||
    lower.includes('/pdf-tools')
  ) {
    return false;
  }
  return lower.startsWith('/api/');
}

function openQueueDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open offline queue'));
  });
}

export async function getQueuedMutations(): Promise<QueuedMutation[]> {
  try {
    const db = await openQueueDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = ((req.result || []) as QueuedMutation[]).map((it) => ({
          ...it,
          status: it.status === 'failed' ? ('failed' as const) : ('pending' as const),
        }));
        items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function getOfflineQueueSummary(): Promise<OfflineQueueSummary> {
  const items = await getQueuedMutations();
  let pendingCount = 0;
  let failedCount = 0;
  for (const item of items) {
    if (item.status === 'failed') failedCount++;
    else pendingCount++;
  }
  return {
    pendingCount,
    failedCount,
    totalCount: items.length,
    items,
  };
}

export async function getOfflineQueueCount(): Promise<number> {
  const summary = await getOfflineQueueSummary();
  return summary.pendingCount;
}

async function putQueuedMutation(item: QueuedMutation): Promise<void> {
  try {
    const db = await openQueueDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal
  }
}

async function removeQueuedMutation(id: string): Promise<void> {
  try {
    const db = await openQueueDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal
  }
}

export async function enqueueOfflineMutation(
  path: string,
  method: string,
  body: unknown,
  idempotencyKey: string,
  meta?: { clientRecordId?: string; entityLabel?: string }
): Promise<QueuedMutation> {
  const extractedClientId =
    meta?.clientRecordId ||
    (body && typeof body === 'object' && 'client_record_id' in body
      ? String((body as { client_record_id?: unknown }).client_record_id || '')
      : '');

  const item: QueuedMutation = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    idempotencyKey,
    path,
    method: method.toUpperCase(),
    body,
    createdAt: new Date().toISOString(),
    attempts: 0,
    status: 'pending',
    lastError: '',
    clientRecordId: extractedClientId || undefined,
    entityLabel: meta?.entityLabel || undefined,
  };
  await putQueuedMutation(item);
  const summary = await getOfflineQueueSummary();
  markOfflineQueued(summary.pendingCount, summary.failedCount);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gk-offline-queue-updated', { detail: summary }));
  }
  return item;
}

export async function discardOfflineMutation(id: string): Promise<OfflineQueueSummary> {
  await removeQueuedMutation(id);
  const summary = await getOfflineQueueSummary();
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  setNetworkAndQueueStatus(isOnline, summary.pendingCount, summary.failedCount);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gk-offline-queue-updated', { detail: summary }));
  }
  return summary;
}

export async function retryFailedOfflineMutations(
  getToken: () => string | null
): Promise<{ synced: number; remaining: number; failed: number }> {
  const items = await getQueuedMutations();
  for (const item of items) {
    if (item.status === 'failed') {
      await putQueuedMutation({ ...item, status: 'pending', lastError: '' });
    }
  }
  return flushOfflineQueue(getToken);
}

let flushingPromise: Promise<{ synced: number; remaining: number; failed: number }> | null = null;

export async function flushOfflineQueue(
  getToken: () => string | null
): Promise<{ synced: number; remaining: number; failed: number }> {
  if (flushingPromise) return flushingPromise;
  flushingPromise = (async () => {
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    const initialSummary = await getOfflineQueueSummary();
    const pendingItems = initialSummary.items.filter((i) => i.status !== 'failed');

    if (!isOnline || pendingItems.length === 0) {
      setNetworkAndQueueStatus(isOnline, initialSummary.pendingCount, initialSummary.failedCount);
      return { synced: 0, remaining: initialSummary.pendingCount, failed: initialSummary.failedCount };
    }
    const token = getToken();
    if (!token) {
      setNetworkAndQueueStatus(isOnline, initialSummary.pendingCount, initialSummary.failedCount);
      return { synced: 0, remaining: initialSummary.pendingCount, failed: initialSummary.failedCount };
    }

    let synced = 0;
    let failedNow = 0;
    const syncedClientIds: string[] = [];

    for (const item of pendingItems) {
      try {
        const res = await fetch(item.path, {
          method: item.method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Idempotency-Key': item.idempotencyKey,
          },
          body: item.body !== undefined ? JSON.stringify(item.body) : undefined,
        });

        if (res.ok) {
          await removeQueuedMutation(item.id);
          if (item.clientRecordId) syncedClientIds.push(item.clientRecordId);
          synced++;
        } else if (res.status === 401 || res.status === 403) {
          // Preserve item as pending/failed until user re-authenticates or has permission (never bypass backend auth)
          const errJson = await res.json().catch(() => ({}));
          await putQueuedMutation({
            ...item,
            attempts: item.attempts + 1,
            status: res.status === 403 ? 'failed' : 'pending',
            lastError:
              (errJson as { error?: string }).error ||
              (res.status === 403 ? 'Permission denied by server.' : 'Sign in again to complete sync.'),
          });
          if (res.status === 403) failedNow++;
          break;
        } else if (res.status === 409) {
          // Version / uniqueness conflict: mark failed with server explanation instead of overwriting newer server data
          const errJson = await res.json().catch(() => ({}));
          await putQueuedMutation({
            ...item,
            attempts: item.attempts + 1,
            status: 'failed',
            lastError:
              (errJson as { error?: string }).error ||
              'Conflict: this record was modified on the server while you were offline.',
          });
          failedNow++;
        } else if (res.status >= 400 && res.status < 500) {
          const errJson = await res.json().catch(() => ({}));
          await putQueuedMutation({
            ...item,
            attempts: item.attempts + 1,
            status: 'failed',
            lastError: (errJson as { error?: string }).error || `Server rejected sync (HTTP ${res.status}).`,
          });
          failedNow++;
        } else {
          // 5xx transient error: keep pending and retry on next cycle
          await putQueuedMutation({
            ...item,
            attempts: item.attempts + 1,
            status: 'pending',
            lastError: `Server temporarily unavailable (HTTP ${res.status}). Will retry.`,
          });
          failedNow++;
          break;
        }
      } catch {
        // Network dropped mid-sync: keep item pending
        break;
      }
    }

    const finalSummary = await getOfflineQueueSummary();
    setNetworkAndQueueStatus(
      typeof navigator === 'undefined' ? true : navigator.onLine,
      finalSummary.pendingCount,
      finalSummary.failedCount
    );

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gk-offline-queue-updated', { detail: finalSummary }));
      if (synced > 0 || failedNow > 0) {
        window.dispatchEvent(
          new CustomEvent('gk-offline-synced', {
            detail: {
              synced,
              remaining: finalSummary.pendingCount,
              failed: finalSummary.failedCount,
              syncedClientIds,
            },
          })
        );
      }
    }

    return { synced, remaining: finalSummary.pendingCount, failed: finalSummary.failedCount };
  })().finally(() => {
    flushingPromise = null;
  });

  return flushingPromise;
}

const AUTO_SYNC_INTERVAL_MS = 30_000;
const HEALTH_PROBE_TIMEOUT_MS = 4_000;

interface NetworkInformationLike {
  effectiveType?: string;
  saveData?: boolean;
  rtt?: number;
}

/**
 * Verifies that the browser is online and has a genuinely stable, reachable connection
 * to the backend server before attempting an automatic background queue flush.
 */
export async function hasStableConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }

  const navWithConn = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { connection?: NetworkInformationLike })
    : null;
  const conn = navWithConn?.connection;
  if (conn) {
    if (conn.effectiveType === 'slow-2g') {
      return false;
    }
    if (typeof conn.rtt === 'number' && conn.rtt > 3000) {
      return false;
    }
  }

  if (typeof fetch === 'undefined') return true;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? globalThis.setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS)
    : null;

  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timeoutId !== null) {
      globalThis.clearTimeout(timeoutId);
    }
  }
}

let listenersBound = false;
let autoSyncIntervalId: number | null = null;
let autoSyncCheckInFlight = false;

export function initOfflineQueueSync(
  getToken: () => string | null,
  intervalMs: number = AUTO_SYNC_INTERVAL_MS
): () => void {
  const attemptAutoSync = async (requireStabilityCheck: boolean) => {
    if (autoSyncCheckInFlight || flushingPromise) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const summary = await getOfflineQueueSummary();
      setNetworkAndQueueStatus(false, summary.pendingCount, summary.failedCount);
      return;
    }

    autoSyncCheckInFlight = true;
    try {
      const summary = await getOfflineQueueSummary();
      setNetworkAndQueueStatus(true, summary.pendingCount, summary.failedCount);
      if (summary.pendingCount === 0) return;
      if (!getToken()) return;

      if (requireStabilityCheck) {
        const stable = await hasStableConnection();
        if (!stable) return;
      }

      await flushOfflineQueue(getToken);
    } finally {
      autoSyncCheckInFlight = false;
    }
  };

  const onOffline = async () => {
    const summary = await getOfflineQueueSummary();
    setNetworkAndQueueStatus(false, summary.pendingCount, summary.failedCount);
  };
  const onOnline = () => {
    void attemptAutoSync(true);
  };
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void attemptAutoSync(true);
    }
  };

  if (typeof window !== 'undefined' && !listenersBound) {
    listenersBound = true;
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    // Immediate startup check
    void attemptAutoSync(true);

    // Automatic background 'Sync Now' polling interval (default: every 30 seconds)
    const safeInterval = Math.max(5_000, intervalMs);
    autoSyncIntervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void attemptAutoSync(true);
    }, safeInterval);
  }

  return () => {
    if (typeof window !== 'undefined' && listenersBound) {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (autoSyncIntervalId !== null) {
        window.clearInterval(autoSyncIntervalId);
        autoSyncIntervalId = null;
      }
      listenersBound = false;
    }
  };
}
