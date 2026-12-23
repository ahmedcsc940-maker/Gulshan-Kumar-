import { apiFetch, getAuthToken } from './api';

type PermissionMode = 'read' | 'readwrite';
export type DrDirectPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

interface FsaWritableStream {
  write: (data: BufferSource | Blob | string) => Promise<void>;
  close: () => Promise<void>;
}

interface FsaFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<FsaWritableStream>;
}

interface FsaDirectoryHandle {
  kind: 'directory';
  name: string;
  queryPermission?: (desc?: { mode?: PermissionMode }) => Promise<'granted' | 'prompt' | 'denied'>;
  requestPermission?: (desc?: { mode?: PermissionMode }) => Promise<'granted' | 'prompt' | 'denied'>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsaFileHandle>;
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<FsaDirectoryHandle>;
  values?: () => AsyncIterable<FsaFileHandle | FsaDirectoryHandle>;
}

interface StoredDrDirectLink {
  handle: FsaDirectoryHandle;
  folderName: string;
  pcLabel: string;
  agentId: number;
  tokenPrefix: string;
  drToken: string;
  autoSyncEnabled: boolean;
  lastVerifiedSeq: number;
  lastDbSha256: string;
  lastDbSizeBytes: number;
  lastVerifiedAt: string | null;
  verifiedFilesCount: number;
  totalFilesCount: number;
  lastError: string;
  tokenInvalid?: boolean;
}

export interface DrDirectFolderState {
  supported: boolean;
  inIframe: boolean;
  linked: boolean;
  folderName: string;
  pcLabel: string;
  agentId: number | null;
  tokenPrefix: string;
  permissionState: DrDirectPermissionState;
  autoSyncEnabled: boolean;
  syncing: boolean;
  realtimeStreamConnected: boolean;
  dirtyPending: boolean;
  tokenInvalid: boolean;
  lastVerifiedSeq: number;
  lastDbSha256: string;
  lastDbSizeBytes: number;
  lastVerifiedAt: string | null;
  verifiedFilesCount: number;
  totalFilesCount: number;
  lastError: string;
}

const DB_NAME = 'gk_cms_dr_direct_office_v1';
const STORE_NAME = 'dr_pc_link';
const CONFIG_KEY = 'primary';

function detectSupport(): { supported: boolean; inIframe: boolean } {
  if (typeof window === 'undefined') {
    return { supported: false, inIframe: false };
  }
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }
  const hasPicker = typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
  return { supported: hasPicker, inIframe };
}

const initialSupport = detectSupport();

let state: DrDirectFolderState = {
  supported: initialSupport.supported,
  inIframe: initialSupport.inIframe,
  linked: false,
  folderName: '',
  pcLabel: '',
  agentId: null,
  tokenPrefix: '',
  permissionState: initialSupport.supported ? 'prompt' : 'unsupported',
  autoSyncEnabled: true,
  syncing: false,
  realtimeStreamConnected: false,
  dirtyPending: false,
  tokenInvalid: false,
  lastVerifiedSeq: 0,
  lastDbSha256: '',
  lastDbSizeBytes: 0,
  lastVerifiedAt: null,
  verifiedFilesCount: 0,
  totalFilesCount: 0,
  lastError: '',
};

const listeners = new Set<(next: DrDirectFolderState) => void>();
const checkpointAckListeners = new Set<() => void>();

let initStarted = false;
let activeSyncPromise: Promise<{
  ok: boolean;
  skippedReason?: string;
  seqId: number;
  dbSizeBytes: number;
  verifiedFilesCount: number;
  totalFilesCount: number;
}> | null = null;
let queuedSyncOpts: {
  silent?: boolean;
  forceFullCheck?: boolean;
  serverSeq?: number;
  reason?: string;
} | null = null;

let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveRetryFailures = 0;
let observerStopFn: (() => void) | null = null;
let observerActive = false;

function emit(patch: Partial<DrDirectFolderState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // isolate subscriber errors
    }
  }
}

function notifyCheckpointAck(): void {
  for (const listener of checkpointAckListeners) {
    try {
      listener();
    } catch {
      // isolate subscriber errors
    }
  }
}

export function getDrDirectFolderState(): DrDirectFolderState {
  return state;
}

export function subscribeDrDirectFolderState(listener: (next: DrDirectFolderState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeDrDirectCheckpointAck(listener: () => void): () => void {
  checkpointAckListeners.add(listener);
  return () => {
    checkpointAckListeners.delete(listener);
  };
}

function openDrDirectDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser'));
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
    req.onerror = () => reject(req.error || new Error('Failed to open DR Direct Folder DB'));
  });
}

async function loadStoredRecord(): Promise<StoredDrDirectLink | null> {
  try {
    const db = await openDrDirectDb();
    return await new Promise<StoredDrDirectLink | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(CONFIG_KEY);
      req.onsuccess = () => resolve((req.result as StoredDrDirectLink) || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function saveStoredRecord(record: StoredDrDirectLink): Promise<void> {
  const db = await openDrDirectDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(record, CONFIG_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to persist DR Direct Folder configuration'));
    };
  });
}

async function deleteStoredRecord(): Promise<void> {
  const db = await openDrDirectDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(CONFIG_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to clear DR Direct Folder link'));
    };
  });
}

async function queryReadWritePermission(handle: FsaDirectoryHandle): Promise<DrDirectPermissionState> {
  try {
    if (typeof handle.queryPermission === 'function') {
      return await handle.queryPermission({ mode: 'readwrite' });
    }
    return 'granted';
  } catch {
    return 'prompt';
  }
}

async function requestReadWritePermission(handle: FsaDirectoryHandle): Promise<DrDirectPermissionState> {
  if (typeof handle.requestPermission === 'function') {
    return await handle.requestPermission({ mode: 'readwrite' });
  }
  return 'granted';
}

export async function initDrDirectFolderState(): Promise<DrDirectFolderState> {
  const support = detectSupport();
  const stored = await loadStoredRecord();
  if (!stored || !stored.handle || !stored.drToken) {
    emit({
      supported: support.supported,
      inIframe: support.inIframe,
      linked: false,
      folderName: '',
      pcLabel: '',
      agentId: null,
      tokenPrefix: '',
      permissionState: support.supported ? 'prompt' : 'unsupported',
      tokenInvalid: false,
      lastError: '',
    });
    return state;
  }

  const perm = support.supported ? await queryReadWritePermission(stored.handle) : 'unsupported';
  emit({
    supported: support.supported,
    inIframe: support.inIframe,
    linked: true,
    folderName: stored.folderName || stored.handle.name || 'Linked PC Folder',
    pcLabel: stored.pcLabel || 'Office Windows PC',
    agentId: stored.agentId || null,
    tokenPrefix: stored.tokenPrefix || '',
    permissionState: perm,
    autoSyncEnabled: stored.autoSyncEnabled !== false,
    tokenInvalid: Boolean(stored.tokenInvalid),
    lastVerifiedSeq: Number(stored.lastVerifiedSeq || 0),
    lastDbSha256: stored.lastDbSha256 || '',
    lastDbSizeBytes: Number(stored.lastDbSizeBytes || 0),
    lastVerifiedAt: stored.lastVerifiedAt || null,
    verifiedFilesCount: Number(stored.verifiedFilesCount || 0),
    totalFilesCount: Number(stored.totalFilesCount || 0),
    lastError: stored.lastError || '',
  });
  return state;
}

function ensureInitOnce(): void {
  if (initStarted) return;
  initStarted = true;
  void initDrDirectFolderState();
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sanitizeDiskFilename(rawName: string, fallback: string): string {
  const cleaned = (rawName || fallback)
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
    return '';
  }
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hasSqliteMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 100) return false;
  const view = new Uint8Array(buffer, 0, 16);
  const expected = 'SQLite format 3\0';
  for (let i = 0; i < 16; i++) {
    if (view[i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

async function writeFileToDir(
  dir: FsaDirectoryHandle,
  filename: string,
  content: BufferSource | Blob | string
): Promise<void> {
  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(content);
  } finally {
    await writable.close();
  }
}

async function fileExistsInDir(dir: FsaDirectoryHandle, filename: string): Promise<boolean> {
  try {
    await dir.getFileHandle(filename, { create: false });
    return true;
  } catch {
    return false;
  }
}

async function preserveShadowDbBeforeOverwrite(
  liveDir: FsaDirectoryHandle,
  incomingSha256: string
): Promise<void> {
  try {
    const existingHandle = await liveDir.getFileHandle('GK_CMS_Live_Database.db', { create: false });
    const existingFile = await existingHandle.getFile();
    if (existingFile.size < 100) return;
    const existingBuf = await existingFile.arrayBuffer();
    if (!hasSqliteMagicHeader(existingBuf)) return;
    if (incomingSha256) {
      const existingSha = await computeSha256Hex(existingBuf);
      if (existingSha && existingSha === incomingSha256) return;
    }
    await writeFileToDir(liveDir, 'GK_CMS_Live_Database.prev.db', existingBuf);
  } catch {
    // No existing live db yet
  }
}

function formatVersionTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '_' +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

async function downloadSingleDrFileToDisk(
  docsDir: FsaDirectoryHandle,
  drToken: string,
  item: {
    fileId: string;
    storageName: string;
    sizeBytes: number;
    sha256: string;
  }
): Promise<boolean> {
  const key = item.storageName || item.fileId;
  const res = await fetch(`/api/dr/agent/file/${encodeURIComponent(key)}`, {
    headers: { 'X-DR-Agent-Token': drToken },
    cache: 'no-store',
  });
  if (res.status === 404) {
    // Skip orphaned manifest entry without failing the entire PC Hard Disk backup
    return false;
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: string }).error || `File download failed for "${item.storageName}" (HTTP ${res.status})`
    );
  }
  const buf = await res.arrayBuffer();
  const headerSha = String(res.headers.get('X-File-SHA256') || item.sha256 || '').trim().toLowerCase();
  if (headerSha) {
    const actualSha = await computeSha256Hex(buf);
    if (actualSha && actualSha !== headerSha) {
      throw new Error(`Integrity check failed for uploaded file "${item.storageName}"`);
    }
  }
  const cleanStorage = sanitizeDiskFilename(item.storageName, item.fileId || 'document');
  await writeFileToDir(docsDir, cleanStorage, buf);
  return true;
}

async function syncUploadedDocumentsViaDrAgent(
  docsDir: FsaDirectoryHandle,
  drToken: string
): Promise<{ totalFilesCount: number; verifiedFilesCount: number }> {
  const manifestRes = await fetch('/api/dr/agent/files-manifest', {
    headers: { 'X-DR-Agent-Token': drToken },
    cache: 'no-store',
  });
  if (!manifestRes.ok) {
    const errBody = await manifestRes.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: string }).error || `Uploaded files manifest request failed (HTTP ${manifestRes.status})`
    );
  }
  const manifestPayload = (await manifestRes.json()) as {
    ok?: boolean;
    files?: Array<{
      fileId: string;
      storageName: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
    }>;
  };
  const allFiles = manifestPayload.files || [];
  if (allFiles.length === 0) {
    return { totalFilesCount: 0, verifiedFilesCount: 0 };
  }

  const existingSizes = new Map<string, number>();
  if (typeof docsDir.values === 'function') {
    for await (const entry of docsDir.values()) {
      if (entry.kind !== 'file') continue;
      try {
        const f = await entry.getFile();
        existingSizes.set(entry.name, f.size);
      } catch {
        // skip unreadable entry
      }
    }
  }

  const itemsToFetch: typeof allFiles = [];
  let alreadyVerified = 0;

  for (const item of allFiles) {
    const cleanStorage = sanitizeDiskFilename(item.storageName, item.fileId || 'file');
    const diskSize = existingSizes.get(cleanStorage);
    if (diskSize !== undefined && (item.sizeBytes <= 0 || diskSize === item.sizeBytes)) {
      alreadyVerified += 1;
    } else {
      itemsToFetch.push(item);
    }
  }

  const CLIENT_BATCH_MAX_BYTES = 4 * 1024 * 1024; // 4 MB raw max per JSON+base64 request
  const CLIENT_BATCH_MAX_COUNT = 5;
  let newlyVerified = 0;

  // Separate large files (> 4 MB) for direct binary streaming, and pack smaller files by byte budget
  const smallFiles: typeof allFiles = [];
  const largeFiles: typeof allFiles = [];
  for (const item of itemsToFetch) {
    if (Number(item.sizeBytes || 0) > CLIENT_BATCH_MAX_BYTES) {
      largeFiles.push(item);
    } else {
      smallFiles.push(item);
    }
  }

  const batches: Array<typeof allFiles> = [];
  let currentBatch: typeof allFiles = [];
  let currentBytes = 0;
  for (const item of smallFiles) {
    const sz = Math.max(0, Number(item.sizeBytes || 0));
    if (
      currentBatch.length > 0 &&
      (currentBatch.length >= CLIENT_BATCH_MAX_COUNT || currentBytes + sz > CLIENT_BATCH_MAX_BYTES)
    ) {
      batches.push(currentBatch);
      currentBatch = [];
      currentBytes = 0;
    }
    currentBatch.push(item);
    currentBytes += sz;
  }
  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  for (const batch of batches) {
    const batchKeys = batch.map((x) => x.storageName);
    let batchFetchedNames = new Set<string>();
    let batchFailed = false;

    try {
      const batchRes = await fetch('/api/dr/agent/files-batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DR-Agent-Token': drToken,
        },
        cache: 'no-store',
        body: JSON.stringify({ keys: batchKeys }),
      });

      if (!batchRes.ok) {
        batchFailed = true;
      } else {
        const batchPayload = (await batchRes.json()) as {
          ok?: boolean;
          files?: Array<{
            storageName: string;
            sha256?: string;
            base64Data: string;
          }>;
        };
        for (const fileItem of batchPayload.files || []) {
          if (!fileItem.base64Data) continue;
          const cleanStorage = sanitizeDiskFilename(fileItem.storageName, 'document');
          const decoded = decodeBase64ToBytes(fileItem.base64Data);
          if (fileItem.sha256) {
            const actualSha = await computeSha256Hex(decoded.buffer);
            if (actualSha && actualSha !== fileItem.sha256.toLowerCase()) {
              throw new Error(`Integrity check failed for uploaded file "${cleanStorage}"`);
            }
          }
          await writeFileToDir(docsDir, cleanStorage, decoded);
          batchFetchedNames.add(fileItem.storageName);
          newlyVerified += 1;
        }
      }
    } catch {
      batchFailed = true;
    }

    // Fallback: stream any missing or failed batch file individually via binary GET /api/dr/agent/file/:key
    if (batchFailed || batchFetchedNames.size < batch.length) {
      for (const item of batch) {
        if (batchFetchedNames.has(item.storageName)) continue;
        const ok = await downloadSingleDrFileToDisk(docsDir, drToken, item);
        if (ok) newlyVerified += 1;
      }
    }
  }

  for (const largeItem of largeFiles) {
    const ok = await downloadSingleDrFileToDisk(docsDir, drToken, largeItem);
    if (ok) newlyVerified += 1;
  }

  return {
    totalFilesCount: allFiles.length,
    verifiedFilesCount: alreadyVerified + newlyVerified,
  };
}

function scheduleRetryOnFailure(): void {
  if (retryTimer) return;
  const delays = [3500, 9000, 20000, 35000];
  const delayMs = delays[Math.min(consecutiveRetryFailures, delays.length - 1)];
  consecutiveRetryFailures += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!state.linked || !state.autoSyncEnabled || state.tokenInvalid || state.permissionState !== 'granted') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      scheduleRetryOnFailure();
      return;
    }
    void syncDrDirectFolderNow({
      silent: true,
      forceFullCheck: true,
      reason: 'auto_retry',
    }).catch(() => {});
  }, delayMs);
}

/**
 * Prompts user to choose their permanent Windows PC folder (`window.showDirectoryPicker`),
 * issues a scoped & revocable DR sync token, stores both permanently in IndexedDB,
 * performs an immediate verified sync + checkpoint ACK, and activates live real-time auto-save.
 */
export async function linkDrPcFolderDirectly(pcLabel?: string): Promise<DrDirectFolderState> {
  const support = detectSupport();
  if (!support.supported) {
    const msg =
      'Direct PC Folder picking requires Google Chrome or Microsoft Edge on Windows Desktop. You can still use "1-Click Permanent Link (.cmd)" below.';
    emit({ supported: false, inIframe: support.inIframe, permissionState: 'unsupported', lastError: msg });
    throw new Error(msg);
  }

  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: {
        id?: string;
        mode?: PermissionMode;
        startIn?: string;
      }) => Promise<FsaDirectoryHandle>;
    }
  ).showDirectoryPicker;

  let handle: FsaDirectoryHandle;
  try {
    handle = await picker({
      id: 'gk-cms-dr-office-pc',
      mode: 'readwrite',
      startIn: 'documents',
    });
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : '';
    const errMsg = err instanceof Error ? err.message : String(err || '');
    if (errName === 'AbortError') {
      throw new Error('Folder selection was cancelled.');
    }
    if (support.inIframe || /cross origin sub frames/i.test(errMsg)) {
      const iframeMsg =
        'Preview window blocks direct hard disk folder selection. Click "Open App in Full Browser Tab" first, then select a folder inside D:\\ (e.g. D:\\GK_CMS_Backups).';
      emit({ inIframe: true, lastError: iframeMsg });
      throw new Error(iframeMsg);
    }
    if (errName === 'SecurityError' || errName === 'NotAllowedError' || /system files|permission|root/i.test(errMsg)) {
      const rootDriveMsg =
        'Chrome/Edge blocks selecting bare "D:\\" root directly. Open D: Drive, create/select a folder inside it (e.g. D:\\GK_CMS_Backups) — OR click "1-Click D:\\ Drive Link (.cmd)" to create and permanently link D:\\GK_CMS_Backups automatically.';
      emit({ lastError: rootDriveMsg });
      throw new Error(rootDriveMsg);
    }
    throw err instanceof Error ? err : new Error('Unable to open Windows PC folder picker.');
  }

  const perm = await requestReadWritePermission(handle);
  if (perm !== 'granted') {
    const deniedMsg = 'Read/Write permission to the chosen Windows PC folder was denied.';
    emit({ permissionState: perm, lastError: deniedMsg });
    throw new Error(deniedMsg);
  }

  const cleanLabel = (pcLabel || '').trim() || 'Office Main Windows PC';
  const created = await apiFetch<{
    ok: boolean;
    raw_token: string;
    agent: { id: number; agent_name: string; token_prefix: string };
  }>('/api/admin/dr/agents', {
    method: 'POST',
    body: { agent_name: cleanLabel, replace_unused: true },
  });

  if (!created?.raw_token || !created?.agent?.id) {
    throw new Error('Server did not return a scoped DR sync token.');
  }

  // Request persistent IndexedDB storage so Chromium keeps the directory handle & scoped token permanently
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch {
    // non-fatal
  }

  const nextRecord: StoredDrDirectLink = {
    handle,
    folderName: handle.name || 'GK_CMS_DR_Backups',
    pcLabel: created.agent.agent_name || cleanLabel,
    agentId: created.agent.id,
    tokenPrefix: created.agent.token_prefix || `${created.raw_token.slice(0, 14)}...`,
    drToken: created.raw_token,
    autoSyncEnabled: true,
    lastVerifiedSeq: 0,
    lastDbSha256: '',
    lastDbSizeBytes: 0,
    lastVerifiedAt: null,
    verifiedFilesCount: 0,
    totalFilesCount: 0,
    lastError: '',
    tokenInvalid: false,
  };

  await saveStoredRecord(nextRecord);
  emit({
    supported: true,
    inIframe: support.inIframe,
    linked: true,
    folderName: nextRecord.folderName,
    pcLabel: nextRecord.pcLabel,
    agentId: nextRecord.agentId,
    tokenPrefix: nextRecord.tokenPrefix,
    permissionState: 'granted',
    autoSyncEnabled: true,
    tokenInvalid: false,
    dirtyPending: true,
    lastVerifiedSeq: 0,
    lastDbSha256: '',
    lastDbSizeBytes: 0,
    lastVerifiedAt: null,
    verifiedFilesCount: 0,
    totalFilesCount: 0,
    lastError: '',
  });

  await syncDrDirectFolderNow({
    silent: false,
    forceFullCheck: true,
    reason: 'direct_folder_linked',
  });

  if (observerActive) {
    stopDrDirectFolderRealtimeObserver();
  }
  startDrDirectFolderRealtimeObserver();

  return state;
}

/**
 * After a full browser restart, Chromium asks for one click to re-confirm write permission
 * on the permanently saved IndexedDB DirectoryHandle without needing to re-select the folder.
 */
export async function resumeDrDirectFolderPermission(): Promise<DrDirectFolderState> {
  const stored = await loadStoredRecord();
  if (!stored?.handle || !stored?.drToken) {
    return linkDrPcFolderDirectly(state.pcLabel || undefined);
  }
  const perm = await requestReadWritePermission(stored.handle);
  emit({
    linked: true,
    folderName: stored.folderName || stored.handle.name,
    permissionState: perm,
    lastError: perm === 'granted' ? '' : 'Folder permission confirmation was cancelled.',
  });
  if (perm === 'granted') {
    await syncDrDirectFolderNow({
      silent: false,
      forceFullCheck: true,
      reason: 'permission_resumed',
    });
    if (observerActive) {
      stopDrDirectFolderRealtimeObserver();
    }
    startDrDirectFolderRealtimeObserver();
  }
  return state;
}

export async function setDrDirectAutoSyncEnabled(enabled: boolean): Promise<DrDirectFolderState> {
  const stored = await loadStoredRecord();
  if (stored) {
    await saveStoredRecord({ ...stored, autoSyncEnabled: enabled });
  }
  emit({ autoSyncEnabled: enabled });
  if (enabled && state.linked && state.permissionState === 'granted') {
    triggerRealtimeDrDirectAutoSave({ immediate: true, reason: 'auto_sync_enabled' });
  }
  return state;
}

export async function disconnectDrDirectFolder(alsoRevokeOnServer = false): Promise<void> {
  if (realtimeDebounceTimer) {
    clearTimeout(realtimeDebounceTimer);
    realtimeDebounceTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const stored = await loadStoredRecord();
  if (alsoRevokeOnServer && stored?.agentId) {
    try {
      await apiFetch(`/api/admin/dr/agents/${stored.agentId}`, { method: 'DELETE' });
    } catch {
      // non-fatal if already removed
    }
  }
  await deleteStoredRecord().catch(() => {});
  emit({
    linked: false,
    folderName: '',
    pcLabel: '',
    agentId: null,
    tokenPrefix: '',
    permissionState: detectSupport().supported ? 'prompt' : 'unsupported',
    syncing: false,
    dirtyPending: false,
    tokenInvalid: false,
    lastVerifiedSeq: 0,
    lastDbSha256: '',
    lastDbSizeBytes: 0,
    lastVerifiedAt: null,
    verifiedFilesCount: 0,
    totalFilesCount: 0,
    lastError: '',
  });
}

export async function syncDrDirectFolderNow(opts?: {
  silent?: boolean;
  forceFullCheck?: boolean;
  serverSeq?: number;
  reason?: string;
}): Promise<{
  ok: boolean;
  skippedReason?: string;
  seqId: number;
  dbSizeBytes: number;
  verifiedFilesCount: number;
  totalFilesCount: number;
}> {
  ensureInitOnce();

  if (activeSyncPromise) {
    queuedSyncOpts = {
      silent: queuedSyncOpts ? queuedSyncOpts.silent && Boolean(opts?.silent) : Boolean(opts?.silent),
      forceFullCheck: Boolean(queuedSyncOpts?.forceFullCheck || opts?.forceFullCheck),
      serverSeq: Math.max(queuedSyncOpts?.serverSeq || 0, opts?.serverSeq || 0),
      reason: opts?.reason || queuedSyncOpts?.reason,
    };
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    const stored = await loadStoredRecord();
    if (!stored || !stored.handle || !stored.drToken) {
      emit({ dirtyPending: false });
      return { ok: false, skippedReason: 'not_linked', seqId: 0, dbSizeBytes: 0, verifiedFilesCount: 0, totalFilesCount: 0 };
    }

    if (stored.tokenInvalid) {
      return { ok: false, skippedReason: 'token_invalid', seqId: stored.lastVerifiedSeq, dbSizeBytes: stored.lastDbSizeBytes, verifiedFilesCount: stored.verifiedFilesCount, totalFilesCount: stored.totalFilesCount };
    }

    if (opts?.silent && !stored.autoSyncEnabled) {
      return { ok: false, skippedReason: 'auto_sync_paused', seqId: stored.lastVerifiedSeq, dbSizeBytes: stored.lastDbSizeBytes, verifiedFilesCount: stored.verifiedFilesCount, totalFilesCount: stored.totalFilesCount };
    }

    let perm = await queryReadWritePermission(stored.handle);
    if (perm !== 'granted') {
      if (opts?.silent) {
        emit({
          linked: true,
          folderName: stored.folderName || stored.handle.name,
          permissionState: perm,
          dirtyPending: true,
        });
        return { ok: false, skippedReason: 'permission_needed', seqId: stored.lastVerifiedSeq, dbSizeBytes: stored.lastDbSizeBytes, verifiedFilesCount: stored.verifiedFilesCount, totalFilesCount: stored.totalFilesCount };
      }
      perm = await requestReadWritePermission(stored.handle);
      if (perm !== 'granted') {
        const msg = 'Write permission to your linked PC folder is required.';
        emit({ permissionState: perm, lastError: msg, dirtyPending: true });
        throw new Error(msg);
      }
    }

    emit({
      linked: true,
      folderName: stored.folderName || stored.handle.name,
      permissionState: 'granted',
      syncing: true,
      lastError: '',
    });

    const drHeaders = { 'X-DR-Agent-Token': stored.drToken };

    try {
      // 1. Check scoped agent status first
      const statusRes = await fetch('/api/dr/agent/status', {
        headers: drHeaders,
        cache: 'no-store',
      });
      if (statusRes.status === 401 || statusRes.status === 403) {
        const revokedMsg = 'Scoped DR sync token was paused or revoked on server. Click "Choose PC Folder Directly" to re-link.';
        await saveStoredRecord({ ...stored, tokenInvalid: true, lastError: revokedMsg }).catch(() => {});
        emit({ syncing: false, tokenInvalid: true, lastError: revokedMsg });
        if (!opts?.silent) throw new Error(revokedMsg);
        return { ok: false, skippedReason: 'token_invalid', seqId: stored.lastVerifiedSeq, dbSizeBytes: 0, verifiedFilesCount: 0, totalFilesCount: 0 };
      }
      if (!statusRes.ok) {
        throw new Error(`DR status check failed (HTTP ${statusRes.status})`);
      }

      const statusData = (await statusRes.json()) as {
        ok?: boolean;
        latest_seq_id?: number;
        last_verified_seq?: number;
        pending_count?: number;
        files_count?: number;
      };

      const latestSeq = Math.max(Number(statusData.latest_seq_id || 0), Number(opts?.serverSeq || 0));
      const pendingCount = Number(statusData.pending_count || 0);

      // Prepare sub-directories matching the official Windows DR layout
      const liveDir = await stored.handle.getDirectoryHandle('live', { create: true });
      const versionsDir = await stored.handle.getDirectoryHandle('versions', { create: true });
      const configDir = await stored.handle.getDirectoryHandle('config', { create: true });
      const docsDir = await stored.handle.getDirectoryHandle('uploaded_documents', { create: true });
      const checkpointsDir = await stored.handle.getDirectoryHandle('checkpoints', { create: true });

      const liveDbExists = await fileExistsInDir(liveDir, 'GK_CMS_Live_Database.db');
      const needsSync =
        !liveDbExists ||
        Boolean(opts?.forceFullCheck) ||
        pendingCount > 0 ||
        latestSeq > Number(stored.lastVerifiedSeq || 0) ||
        stored.lastVerifiedSeq === 0;

      if (!needsSync && opts?.silent) {
        emit({ syncing: false, dirtyPending: false });
        return {
          ok: true,
          skippedReason: 'up_to_date',
          seqId: stored.lastVerifiedSeq,
          dbSizeBytes: stored.lastDbSizeBytes,
          verifiedFilesCount: stored.verifiedFilesCount,
          totalFilesCount: stored.totalFilesCount,
        };
      }

      // 2. Download verified SQLite snapshot (.db) and check integrity + SHA-256 BEFORE overwriting disk
      const snapRes = await fetch('/api/dr/agent/snapshot', {
        headers: drHeaders,
        cache: 'no-store',
      });
      if (!snapRes.ok) {
        const errBody = await snapRes.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || `Snapshot download failed (HTTP ${snapRes.status})`);
      }

      const expectedSha = String(snapRes.headers.get('X-Backup-SHA256') || '').trim().toLowerCase();
      const expectedSize = Number(snapRes.headers.get('X-Backup-Size') || 0);
      const headerSeq = Number(snapRes.headers.get('X-Change-Seq') || 0);
      const resolvedSeq = Math.max(latestSeq, headerSeq);

      const dbBuffer = await snapRes.arrayBuffer();
      if (!hasSqliteMagicHeader(dbBuffer)) {
        throw new Error('Downloaded SQLite snapshot failed header check; existing PC backup preserved.');
      }
      if (expectedSize > 0 && dbBuffer.byteLength !== expectedSize) {
        throw new Error(`Snapshot transfer incomplete (${dbBuffer.byteLength}/${expectedSize} bytes).`);
      }
      const actualSha = await computeSha256Hex(dbBuffer);
      if (!actualSha || (expectedSha && actualSha !== expectedSha)) {
        throw new Error('Snapshot SHA-256 checksum mismatch; existing PC backup preserved.');
      }

      // Preserve shadow rollback copy then atomically update live DB
      await preserveShadowDbBeforeOverwrite(liveDir, actualSha);
      await writeFileToDir(liveDir, 'GK_CMS_Live_Database.db', dbBuffer);

      // Save immutable versioned archive if sequence/hash changed
      if (resolvedSeq !== stored.lastVerifiedSeq || actualSha !== stored.lastDbSha256) {
        const stamp = formatVersionTimestamp(new Date());
        const verName = `GK_CMS_v${resolvedSeq}_${stamp}.db`;
        const alreadyExists = await fileExistsInDir(versionsDir, verName);
        if (!alreadyExists) {
          await writeFileToDir(versionsDir, verName, dbBuffer);
        }
      }

      // 3. Save sanitized configuration & permissions
      const cfgRes = await fetch('/api/dr/agent/sanitized-config', {
        headers: drHeaders,
        cache: 'no-store',
      });
      if (cfgRes.ok) {
        const cfgText = await cfgRes.text();
        await writeFileToDir(configDir, 'permissions_and_config.json', cfgText);
      }

      // 4. Incrementally sync uploaded documents with per-file SHA-256 verification
      const docSync = await syncUploadedDocumentsViaDrAgent(docsDir, stored.drToken);

      // 5. Write local checkpoint proof file
      const nowIso = new Date().toISOString();
      const checkpointKey = `direct-pc-${stored.agentId}-seq${resolvedSeq}-${actualSha.slice(0, 12)}`;
      const localProof = {
        checkpointKey,
        agentId: stored.agentId,
        pcLabel: stored.pcLabel,
        folderName: stored.folderName,
        seqId: resolvedSeq,
        dbSha256: actualSha,
        dbSizeBytes: dbBuffer.byteLength,
        totalFilesCount: docSync.totalFilesCount,
        verifiedFilesCount: docSync.verifiedFilesCount,
        triggerReason: opts?.reason || 'realtime_sync',
        syncedAt: nowIso,
      };
      await writeFileToDir(checkpointsDir, `checkpoint_seq${resolvedSeq}.json`, JSON.stringify(localProof, null, 2));

      // 6. Acknowledge verified checkpoint back to server DR queue & DB (marks queue ops verified!)
      const ackRes = await fetch('/api/dr/agent/ack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DR-Agent-Token': stored.drToken,
        },
        cache: 'no-store',
        body: JSON.stringify({
          checkpointKey,
          seqId: resolvedSeq,
          dbSha256: actualSha,
          dbSizeBytes: dbBuffer.byteLength,
          fileCount: docSync.totalFilesCount,
          verifiedFilesCount: docSync.verifiedFilesCount,
          primaryPath: `${stored.folderName}/live/GK_CMS_Live_Database.db`,
          secondaryPath: '',
          secondaryVerified: false,
          primaryFreeBytes: -1,
          secondaryFreeBytes: -1,
          pcHostname: `${stored.pcLabel} (Direct Folder)`,
          primaryDriveLabel: `Direct Folder: ${stored.folderName}`,
          secondaryDriveLabel: '',
        }),
      });
      if (!ackRes.ok) {
        const ackErr = await ackRes.json().catch(() => ({}));
        throw new Error((ackErr as { error?: string }).error || `Checkpoint ACK failed (HTTP ${ackRes.status})`);
      }

      consecutiveRetryFailures = 0;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      const updated: StoredDrDirectLink = {
        ...stored,
        lastVerifiedSeq: resolvedSeq,
        lastDbSha256: actualSha,
        lastDbSizeBytes: dbBuffer.byteLength,
        lastVerifiedAt: nowIso,
        verifiedFilesCount: docSync.verifiedFilesCount,
        totalFilesCount: docSync.totalFilesCount,
        lastError: '',
        tokenInvalid: false,
      };
      await saveStoredRecord(updated);

      emit({
        syncing: false,
        permissionState: 'granted',
        dirtyPending: false,
        tokenInvalid: false,
        lastVerifiedSeq: resolvedSeq,
        lastDbSha256: actualSha,
        lastDbSizeBytes: dbBuffer.byteLength,
        lastVerifiedAt: nowIso,
        verifiedFilesCount: docSync.verifiedFilesCount,
        totalFilesCount: docSync.totalFilesCount,
        lastError: '',
      });

      notifyCheckpointAck();

      return {
        ok: true,
        seqId: resolvedSeq,
        dbSizeBytes: dbBuffer.byteLength,
        verifiedFilesCount: docSync.verifiedFilesCount,
        totalFilesCount: docSync.totalFilesCount,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Direct PC folder sync failed';
      await saveStoredRecord({ ...stored, lastError: msg }).catch(() => {});
      emit({ syncing: false, dirtyPending: true, lastError: msg });

      // Report truthful error heartbeat if server is reachable (never falsely mark success)
      fetch('/api/dr/agent/heartbeat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DR-Agent-Token': stored.drToken,
        },
        body: JSON.stringify({
          pcHostname: `${stored.pcLabel} (Direct Folder)`,
          primaryDriveLabel: `Direct Folder: ${stored.folderName}`,
          errorMessage: msg,
        }),
      }).catch(() => {});

      if (stored.autoSyncEnabled !== false && !stored.tokenInvalid) {
        scheduleRetryOnFailure();
      }
      if (!opts?.silent) {
        throw err instanceof Error ? err : new Error(msg);
      }
      return {
        ok: false,
        skippedReason: msg,
        seqId: stored.lastVerifiedSeq,
        dbSizeBytes: stored.lastDbSizeBytes,
        verifiedFilesCount: stored.verifiedFilesCount,
        totalFilesCount: stored.totalFilesCount,
      };
    }
  })().finally(() => {
    activeSyncPromise = null;
    if (queuedSyncOpts) {
      const next = queuedSyncOpts;
      queuedSyncOpts = null;
      void syncDrDirectFolderNow(next).catch(() => {});
    }
  });

  return activeSyncPromise;
}

/**
 * Triggers real-time DR Direct Folder auto-save (<350ms coalesce) on any mutation or SSE db_change event.
 */
export function triggerRealtimeDrDirectAutoSave(opts?: {
  immediate?: boolean;
  serverSeq?: number;
  reason?: string;
}): void {
  ensureInitOnce();
  if (!state.linked || !state.autoSyncEnabled || state.tokenInvalid) return;

  if (opts?.serverSeq && opts.serverSeq <= state.lastVerifiedSeq && !state.dirtyPending && !opts?.immediate) {
    return;
  }

  emit({ dirtyPending: true });

  if (state.permissionState !== 'granted') {
    return;
  }

  const runFlush = () => {
    realtimeDebounceTimer = null;
    if (!state.linked || !state.autoSyncEnabled || state.tokenInvalid || state.permissionState !== 'granted') return;
    void syncDrDirectFolderNow({
      silent: true,
      serverSeq: opts?.serverSeq,
      reason: opts?.reason || 'realtime_auto_save',
    }).catch(() => {});
  };

  if (realtimeDebounceTimer) {
    clearTimeout(realtimeDebounceTimer);
    realtimeDebounceTimer = null;
  }

  if (opts?.immediate) {
    runFlush();
  } else {
    realtimeDebounceTimer = setTimeout(runFlush, 350);
  }
}

/**
 * Persistent SSE listener (/api/sync/change-stream) + scoped DR status catchup poller
 * so every committed mutation anywhere in GK CMS auto-saves into the chosen PC folder in real time.
 */
export function startDrDirectFolderRealtimeObserver(): () => void {
  ensureInitOnce();
  if (observerActive && observerStopFn) {
    return observerStopFn;
  }
  observerActive = true;

  let cancelled = false;
  let activeController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackInterval: ReturnType<typeof setInterval> | null = null;
  let retryDelayMs = 2000;

  const checkCatchupViaDrAgent = async () => {
    if (cancelled || !state.linked || !state.autoSyncEnabled || state.tokenInvalid) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const stored = await loadStoredRecord();
    if (!stored?.drToken) return;

    try {
      const res = await fetch('/api/dr/agent/status', {
        headers: { 'X-DR-Agent-Token': stored.drToken },
        cache: 'no-store',
      });
      if (res.status === 401 || res.status === 403) {
        const msg = 'Scoped DR sync token was paused or revoked on server. Click "Choose PC Folder Directly" to re-link.';
        await saveStoredRecord({ ...stored, tokenInvalid: true, lastError: msg }).catch(() => {});
        emit({ tokenInvalid: true, lastError: msg });
        return;
      }
      if (!res.ok) return;
      const ver = (await res.json()) as { latest_seq_id?: number; pending_count?: number };
      const latestSeq = Number(ver.latest_seq_id || 0);
      if (latestSeq > state.lastVerifiedSeq || Number(ver.pending_count || 0) > 0 || state.dirtyPending) {
        triggerRealtimeDrDirectAutoSave({
          immediate: true,
          serverSeq: latestSeq,
          reason: 'dr_catchup_sync',
        });
      }
    } catch {
      // ignore transient network check error
    }
  };

  const connectStream = async () => {
    if (cancelled) return;
    const token = getAuthToken();
    if (!token) {
      reconnectTimer = setTimeout(connectStream, 3000);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emit({ realtimeStreamConnected: false });
      reconnectTimer = setTimeout(connectStream, 5000);
      return;
    }

    const controller = new AbortController();
    activeController = controller;

    try {
      const res = await fetch('/api/sync/change-stream', {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`DR SSE stream HTTP ${res.status}`);
      }

      retryDelayMs = 2000;
      emit({ realtimeStreamConnected: true });

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!cancelled) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() || '';

        for (const block of blocks) {
          if (!block.trim() || block.trim().startsWith(':')) continue;
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) continue;
          try {
            const parsed = JSON.parse(dataLines.join('\n')) as { seq?: number; reason?: string };
            const seq = Number(parsed.seq || 0);
            if (eventName === 'connected') {
              if (seq > state.lastVerifiedSeq || state.dirtyPending) {
                triggerRealtimeDrDirectAutoSave({
                  immediate: true,
                  serverSeq: seq,
                  reason: 'dr_stream_connected_catchup',
                });
              }
            } else if (eventName === 'db_change') {
              triggerRealtimeDrDirectAutoSave({
                serverSeq: seq,
                reason: parsed.reason || 'live_db_change',
              });
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('gk-server-mutation-committed', {
                    detail: { apiPath: parsed.reason || 'sse_db_change' },
                  })
                );
              }
            }
          } catch {
            // ignore malformed event
          }
        }
      }
    } catch {
      // reconnect with exponential backoff below
    }

    if (!cancelled) {
      emit({ realtimeStreamConnected: false });
      reconnectTimer = setTimeout(connectStream, retryDelayMs);
      retryDelayMs = Math.min(15_000, retryDelayMs * 2);
    }
  };

  void connectStream();

  const onVisibilityOrPageHide = () => {
    if (document.visibilityState === 'hidden') {
      if (state.dirtyPending || realtimeDebounceTimer) {
        triggerRealtimeDrDirectAutoSave({ immediate: true, reason: 'tab_hidden_flush' });
      }
    } else if (document.visibilityState === 'visible') {
      void checkCatchupViaDrAgent();
    }
  };
  const onOnline = () => {
    void checkCatchupViaDrAgent();
  };
  const onFocus = () => {
    void checkCatchupViaDrAgent();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityOrPageHide);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onVisibilityOrPageHide);
  }

  fallbackInterval = setInterval(() => {
    void checkCatchupViaDrAgent();
  }, 25_000);

  const stop = () => {
    cancelled = true;
    observerActive = false;
    observerStopFn = null;
    if (activeController) activeController.abort();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (fallbackInterval) clearInterval(fallbackInterval);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityOrPageHide);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pagehide', onVisibilityOrPageHide);
    }
    emit({ realtimeStreamConnected: false });
  };

  observerStopFn = stop;
  return stop;
}

export function stopDrDirectFolderRealtimeObserver(): void {
  if (observerStopFn) {
    observerStopFn();
  }
}
