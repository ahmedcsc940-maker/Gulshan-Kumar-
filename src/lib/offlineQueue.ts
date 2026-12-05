import { markOfflineQueued, setNetworkAndQueueStatus } from './cloudSync';

export interface QueuedMutation {
  id: string;
  idempotencyKey: string;
  path: string;
  method: string;
  body: unknown;
  createdAt: string;
  attempts: number;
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
        const items = (req.result || []) as QueuedMutation[];
        items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function getOfflineQueueCount(): Promise<number> {
  const list = await getQueuedMutations();
  return list.length;
}

export async function enqueueOfflineMutation(
  path: string,
  method: string,
  body: unknown,
  idempotencyKey: string
): Promise<QueuedMutation> {
  const item: QueuedMutation = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    idempotencyKey,
    path,
    method: method.toUpperCase(),
    body,
    createdAt: new Date().toISOString(),
    attempts: 0,
  };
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
  const count = await getOfflineQueueCount();
  markOfflineQueued(count);
  return item;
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

let flushingPromise: Promise<{ synced: number; remaining: number; failed: number }> | null = null;

export async function flushOfflineQueue(
  getToken: () => string | null
): Promise<{ synced: number; remaining: number; failed: number }> {
  if (flushingPromise) return flushingPromise;
  flushingPromise = (async () => {
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
    const queued = await getQueuedMutations();
    if (!isOnline || queued.length === 0) {
      setNetworkAndQueueStatus(isOnline, queued.length);
      return { synced: 0, remaining: queued.length, failed: 0 };
    }
    const token = getToken();
    if (!token) {
      setNetworkAndQueueStatus(isOnline, queued.length);
      return { synced: 0, remaining: queued.length, failed: 0 };
    }

    let synced = 0;
    let failed = 0;
    for (const item of queued) {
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
        if (res.ok || res.status === 409) {
          await removeQueuedMutation(item.id);
          synced++;
        } else if (res.status === 401 || res.status === 403) {
          // Stop flushing until re-authenticated
          break;
        } else if (res.status >= 400 && res.status < 500) {
          // Permanent validation error: drop to avoid blocking queue
          await removeQueuedMutation(item.id);
          failed++;
        } else {
          failed++;
          break;
        }
      } catch {
        failed++;
        break;
      }
    }

    const remaining = await getOfflineQueueCount();
    setNetworkAndQueueStatus(typeof navigator === 'undefined' ? true : navigator.onLine, remaining);
    return { synced, remaining, failed };
  })().finally(() => {
    flushingPromise = null;
  });

  return flushingPromise;
}

let listenersBound = false;

export function initOfflineQueueSync(getToken: () => string | null): () => void {
  const syncNow = () => {
    void flushOfflineQueue(getToken);
  };
  const onOffline = async () => {
    const count = await getOfflineQueueCount();
    setNetworkAndQueueStatus(false, count);
  };
  const onOnline = () => {
    void flushOfflineQueue(getToken);
  };

  if (typeof window !== 'undefined' && !listenersBound) {
    listenersBound = true;
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    void getOfflineQueueCount().then((cnt) => {
      setNetworkAndQueueStatus(navigator.onLine, cnt);
      if (navigator.onLine && cnt > 0) {
        syncNow();
      }
    });
  }

  return () => {
    if (typeof window !== 'undefined' && listenersBound) {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      listenersBound = false;
    }
  };
}
