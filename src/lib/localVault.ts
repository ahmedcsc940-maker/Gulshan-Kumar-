/**
 * Browser IndexedDB Permanent Safety Vault (Zero Cloud Quota Fallback)
 *
 * Mirrors verified database snapshots locally in the Admin's browser IndexedDB.
 * If the Cloud Run container restarts/resets its ephemeral disk AND Google Cloud Sync
 * is not connected (or quota-paused), this vault detects the container reset and
 * automatically merges newer saved records back into SQLite non-destructively.
 */

const DB_NAME = 'siteledger_permanent_vault_v1';
const STORE_NAME = 'snapshots';
const SNAPSHOT_KEY = 'latest_admin_snapshot';

export interface LocalVaultSnapshot {
  revision: string;
  savedAt: string;
  totalRecords: number;
  businessRecordCount: number;
  records: Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }>;
  files: Array<{ storageName: string; base64Data: string }>;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local vault'));
  });
}

export async function loadLocalVaultSnapshot(): Promise<LocalVaultSnapshot | null> {
  try {
    const db = await openVaultDb();
    return await new Promise<LocalVaultSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(SNAPSHOT_KEY);
      req.onsuccess = () => resolve((req.result as LocalVaultSnapshot) || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function writeLocalVaultSnapshot(snapshot: LocalVaultSnapshot): Promise<void> {
  const db = await openVaultDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(snapshot, SNAPSHOT_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to write local vault'));
    };
  });
}

function countBusinessRecords(counts: Record<string, number> | undefined): number {
  if (!counts) return 0;
  return Object.entries(counts)
    .filter(([k]) => !['users', 'statutory_configs', 'email_settings', 'activity_logs', 'user_work_state'].includes(k))
    .reduce((acc, [, v]) => acc + Number(v || 0), 0);
}

function buildSyncHeaders(cmdToken?: string | null, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (cmdToken) {
    headers['Authorization'] = `Bearer ${cmdToken}`;
  }
  return headers;
}

/**
 * Saves a verified full snapshot of the live SQLite database into Browser IndexedDB.
 * Guarded against overwriting a richer vault snapshot with a freshly-wiped container.
 */
export async function saveLocalVaultSnapshot(
  cmdToken?: string | null,
  opts?: { revision?: string; includeFiles?: boolean; force?: boolean }
): Promise<LocalVaultSnapshot | null> {
  try {
    const authHeaders = buildSyncHeaders(cmdToken);
    const [expRes, statusRes] = await Promise.all([
      fetch('/api/sync/export', {
        headers: authHeaders,
        credentials: 'include',
        cache: 'no-store',
      }),
      fetch('/api/sync/status', {
        headers: authHeaders,
        credentials: 'include',
        cache: 'no-store',
      }),
    ]);
    if (!expRes.ok) return null;
    const exported = (await expRes.json()) as {
      exportedAt: string;
      totalRecords: number;
      records: Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }>;
      summary?: { counts?: Record<string, number> };
    };
    const serverStatus = statusRes.ok
      ? ((await statusRes.json()) as { revision?: string; businessRecordCount?: number })
      : {};

    const incomingBusinessCount =
      typeof serverStatus.businessRecordCount === 'number'
        ? serverStatus.businessRecordCount
        : countBusinessRecords(exported.summary?.counts);

    const existing = await loadLocalVaultSnapshot();
    // Safety guard: never clobber a richer vault if the server container has no revision (just reset)
    if (
      !opts?.force &&
      existing &&
      !serverStatus.revision &&
      existing.businessRecordCount > incomingBusinessCount
    ) {
      return existing;
    }

    let files: Array<{ storageName: string; base64Data: string }> = existing?.files || [];
    if (opts?.includeFiles || files.length === 0) {
      try {
        const filesRes = await fetch('/api/sync/files-export', {
          headers: authHeaders,
          credentials: 'include',
          cache: 'no-store',
        });
        if (filesRes.ok) {
          const fJson = (await filesRes.json()) as {
            files?: Array<{ storageName: string; base64Data: string }>;
          };
          if (Array.isArray(fJson.files)) {
            files = fJson.files.map((f) => ({
              storageName: f.storageName,
              base64Data: f.base64Data,
            }));
          }
        }
      } catch {
        // Keep existing cached files if export fails
      }
    }

    const revision = opts?.revision || new Date().toISOString();
    const snapshot: LocalVaultSnapshot = {
      revision,
      savedAt: new Date().toISOString(),
      totalRecords: exported.records.length,
      businessRecordCount: incomingBusinessCount,
      records: exported.records.map((r) => ({
        tableName: r.tableName,
        recordId: r.recordId,
        fields: r.fields,
      })),
      files,
    };

    await writeLocalVaultSnapshot(snapshot);
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Checks whether the Cloud Run container reset to an older snapshot than the Admin's
 * Browser IndexedDB Vault, and if so automatically restores missing/newer records
 * non-destructively into SQLite.
 */
export async function autoRecoverFromLocalVaultIfNeeded(cmdToken?: string | null): Promise<{
  recovered: boolean;
  mergedCount: number;
  restoredFilesCount: number;
}> {
  const vault = await loadLocalVaultSnapshot();
  if (!vault || vault.records.length === 0) {
    return { recovered: false, mergedCount: 0, restoredFilesCount: 0 };
  }

  try {
    const statusRes = await fetch('/api/sync/status', {
      headers: buildSyncHeaders(cmdToken),
      credentials: 'include',
      cache: 'no-store',
    });
    if (!statusRes.ok) {
      return { recovered: false, mergedCount: 0, restoredFilesCount: 0 };
    }
    const serverStatus = (await statusRes.json()) as {
      revision?: string;
      businessRecordCount?: number;
      totalRecordCount?: number;
    };

    const serverRev = String(serverStatus.revision || '');
    const serverBiz = Number(serverStatus.businessRecordCount || 0);
    const serverTotal = Number(serverStatus.totalRecordCount || 0);

    const containerLooksReset =
      (!serverRev && (vault.businessRecordCount > serverBiz || vault.totalRecords > serverTotal)) ||
      (Boolean(serverRev) && vault.revision > serverRev);

    if (!containerLooksReset) {
      return { recovered: false, mergedCount: 0, restoredFilesCount: 0 };
    }

    const hydRes = await fetch('/api/sync/hydrate', {
      method: 'POST',
      headers: buildSyncHeaders(cmdToken, { 'Content-Type': 'application/json' }),
      credentials: 'include',
      body: JSON.stringify({
        records: vault.records,
        files: vault.files || [],
        revision: vault.revision,
        source: 'browser-safety-vault',
      }),
    });
    if (!hydRes.ok) {
      return { recovered: false, mergedCount: 0, restoredFilesCount: 0 };
    }
    const result = (await hydRes.json()) as {
      mergedCount?: number;
      restoredFilesCount?: number;
    };
    const mergedCount = Number(result.mergedCount || 0);
    const restoredFilesCount = Number(result.restoredFilesCount || 0);
    return {
      recovered: mergedCount > 0 || restoredFilesCount > 0,
      mergedCount,
      restoredFilesCount,
    };
  } catch {
    return { recovered: false, mergedCount: 0, restoredFilesCount: 0 };
  }
}
