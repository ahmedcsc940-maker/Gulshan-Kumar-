/**
 * Persistent IndexedDB store for Room-Wise People, Room Assignments,
 * LPG Cylinders, and Room Kitchen Inventory offline support.
 *
 * - Caches the latest fetched rooms payload so users can view and edit room
 *   persons & inventory even when offline or after refreshing the page offline.
 * - Stores local pending offline creates/updates keyed by unique `client_record_id`
 *   so changes appear immediately in the UI, survive page reloads, and reconcile
 *   cleanly without duplicates once background sync finishes.
 */

const DB_NAME = 'gk_cms_accommodation_offline_v1';
const DB_VERSION = 1;
const SNAPSHOT_STORE = 'snapshots';
const PENDING_STORE = 'pending_records';

export interface OfflinePendingRecord {
  client_record_id: string;
  kind: 'person_create' | 'person_update' | 'inventory_create' | 'inventory_update' | 'inventory_tx';
  room_id: number | null;
  payload: Record<string, unknown>;
  created_at: string;
}

function openStoreDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(PENDING_STORE)) {
        db.createObjectStore(PENDING_STORE, { keyPath: 'client_record_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open offline accommodation store'));
  });
}

export function generateClientRecordId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function saveRoomsOfflineSnapshot<T>(key: string, data: T): Promise<void> {
  try {
    const db = await openStoreDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
      tx.objectStore(SNAPSHOT_STORE).put({
        key,
        data,
        saved_at: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal in private browsing or restricted contexts
  }
}

export async function loadRoomsOfflineSnapshot<T>(key: string): Promise<{ data: T; saved_at: string } | null> {
  try {
    const db = await openStoreDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
      const req = tx.objectStore(SNAPSHOT_STORE).get(key);
      req.onsuccess = () => {
        const res = req.result as { key: string; data: T; saved_at: string } | undefined;
        resolve(res ? { data: res.data, saved_at: res.saved_at } : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function putPendingOfflineRecord(record: OfflinePendingRecord): Promise<void> {
  try {
    const db = await openStoreDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PENDING_STORE, 'readwrite');
      tx.objectStore(PENDING_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal
  }
}

export async function listPendingOfflineRecords(): Promise<OfflinePendingRecord[]> {
  try {
    const db = await openStoreDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PENDING_STORE, 'readonly');
      const req = tx.objectStore(PENDING_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as OfflinePendingRecord[];
        rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function removePendingOfflineRecords(clientRecordIds: string[]): Promise<void> {
  if (!clientRecordIds.length) return;
  try {
    const db = await openStoreDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PENDING_STORE, 'readwrite');
      const store = tx.objectStore(PENDING_STORE);
      for (const id of clientRecordIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // non-fatal
  }
}
