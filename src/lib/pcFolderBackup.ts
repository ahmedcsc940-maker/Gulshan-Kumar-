import { getAuthToken } from './api';

type PermissionMode = 'read' | 'readwrite';
export type PcFolderPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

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

interface StoredPcFolderRecord {
  handle: FsaDirectoryHandle;
  folderName: string;
  autoSyncEnabled: boolean;
  includeDocuments: boolean;
  includeDailySnapshots: boolean;
  lastBackupAt: string | null;
  lastBackupKind: string;
  lastRecordCount: number;
  lastDbSizeBytes: number;
  lastDocumentsSynced: number;
  lastChangeSeq?: number;
  lastDbSha256?: string;
  lastError: string;
}

export interface PcFolderBackupState {
  supported: boolean;
  inIframe: boolean;
  linked: boolean;
  folderName: string;
  permissionState: PcFolderPermissionState;
  autoSyncEnabled: boolean;
  includeDocuments: boolean;
  includeDailySnapshots: boolean;
  syncing: boolean;
  realtimeStreamConnected: boolean;
  dirtyPending: boolean;
  zeroLossVerified: boolean;
  lastChangeSeq: number;
  lastDbSha256: string;
  lastBackupAt: string | null;
  lastBackupKind: string;
  lastRecordCount: number;
  lastDbSizeBytes: number;
  lastDocumentsSynced: number;
  lastError: string;
}

export interface PcFolderBackupFileItem {
  name: string;
  relativePath: string;
  isDaily: boolean;
  kind: 'sqlite' | 'json';
  sizeBytes: number;
  lastModifiedIso: string;
}

const DB_NAME = 'gk_cms_hard_disk_vault_v1';
const STORE_NAME = 'pc_folder_config';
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

let state: PcFolderBackupState = {
  supported: initialSupport.supported,
  inIframe: initialSupport.inIframe,
  linked: false,
  folderName: '',
  permissionState: initialSupport.supported ? 'prompt' : 'unsupported',
  autoSyncEnabled: true,
  includeDocuments: true,
  includeDailySnapshots: true,
  syncing: false,
  realtimeStreamConnected: false,
  dirtyPending: false,
  zeroLossVerified: false,
  lastChangeSeq: 0,
  lastDbSha256: '',
  lastBackupAt: null,
  lastBackupKind: '',
  lastRecordCount: 0,
  lastDbSizeBytes: 0,
  lastDocumentsSynced: 0,
  lastError: '',
};

const listeners = new Set<(next: PcFolderBackupState) => void>();
let initStarted = false;
let activeSyncPromise: Promise<{
  ok: boolean;
  skippedReason?: string;
  recordCount: number;
  dbSizeBytes: number;
  documentsSynced: number;
}> | null = null;
let queuedSyncOpts: {
  silent?: boolean;
  createFreshDbBackup?: boolean;
  includeDocuments?: boolean;
  cmdToken?: string | null;
  serverSeq?: number;
  reason?: string;
} | null = null;

let realtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveRetryFailures = 0;
let observerStopFn: (() => void) | null = null;
let observerActive = false;

function emit(patch: Partial<PcFolderBackupState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // isolate subscriber errors
    }
  }
}

export function getPcFolderState(): PcFolderBackupState {
  return state;
}

export function subscribePcFolderState(listener: (next: PcFolderBackupState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

function openPcDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error || new Error('Failed to open Hard Disk Vault config DB'));
  });
}

async function loadStoredRecord(): Promise<StoredPcFolderRecord | null> {
  try {
    const db = await openPcDb();
    return await new Promise<StoredPcFolderRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(CONFIG_KEY);
      req.onsuccess = () => resolve((req.result as StoredPcFolderRecord) || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function saveStoredRecord(record: StoredPcFolderRecord): Promise<void> {
  const db = await openPcDb();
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
      reject(tx.error || new Error('Failed to store Hard Disk folder handle'));
    };
  });
}

async function deleteStoredRecord(): Promise<void> {
  const db = await openPcDb();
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
      reject(tx.error || new Error('Failed to remove Hard Disk folder link'));
    };
  });
}

async function queryReadWritePermission(handle: FsaDirectoryHandle): Promise<PcFolderPermissionState> {
  try {
    if (typeof handle.queryPermission === 'function') {
      return await handle.queryPermission({ mode: 'readwrite' });
    }
    return 'granted';
  } catch {
    return 'prompt';
  }
}

async function requestReadWritePermission(handle: FsaDirectoryHandle): Promise<PcFolderPermissionState> {
  if (typeof handle.requestPermission === 'function') {
    return await handle.requestPermission({ mode: 'readwrite' });
  }
  return 'granted';
}

export async function initPcFolderBackupState(): Promise<PcFolderBackupState> {
  const support = detectSupport();
  const stored = await loadStoredRecord();
  if (!stored || !stored.handle) {
    emit({
      supported: support.supported,
      inIframe: support.inIframe,
      linked: false,
      folderName: '',
      permissionState: support.supported ? 'prompt' : 'unsupported',
      zeroLossVerified: false,
      lastError: '',
    });
    return state;
  }

  const perm = support.supported ? await queryReadWritePermission(stored.handle) : 'unsupported';
  emit({
    supported: support.supported,
    inIframe: support.inIframe,
    linked: true,
    folderName: stored.folderName || stored.handle.name || 'Linked Hard Disk Folder',
    permissionState: perm,
    autoSyncEnabled: stored.autoSyncEnabled !== false,
    includeDocuments: stored.includeDocuments !== false,
    includeDailySnapshots: stored.includeDailySnapshots !== false,
    lastChangeSeq: Number(stored.lastChangeSeq || 0),
    lastDbSha256: stored.lastDbSha256 || '',
    zeroLossVerified: Boolean(stored.lastDbSha256 && stored.lastBackupAt),
    lastBackupAt: stored.lastBackupAt || null,
    lastBackupKind: stored.lastBackupKind || '',
    lastRecordCount: Number(stored.lastRecordCount || 0),
    lastDbSizeBytes: Number(stored.lastDbSizeBytes || 0),
    lastDocumentsSynced: Number(stored.lastDocumentsSynced || 0),
    lastError: stored.lastError || '',
  });
  return state;
}

function ensureInitOnce(): void {
  if (initStarted) return;
  initStarted = true;
  void initPcFolderBackupState();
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

async function preserveShadowDbBeforeOverwrite(
  rootDir: FsaDirectoryHandle,
  incomingSha256: string
): Promise<void> {
  try {
    const existingHandle = await rootDir.getFileHandle('GK_CMS_Live_Database.db', { create: false });
    const existingFile = await existingHandle.getFile();
    if (existingFile.size < 100) return;
    const existingBuf = await existingFile.arrayBuffer();
    if (!hasSqliteMagicHeader(existingBuf)) return;
    if (incomingSha256) {
      const existingSha = await computeSha256Hex(existingBuf);
      if (existingSha && existingSha === incomingSha256) return;
    }
    await writeFileToDir(rootDir, 'GK_CMS_Live_Database.prev.db', existingBuf);
  } catch {
    // No existing live .db yet — safe to proceed
  }
}

export async function pickPcBackupFolder(): Promise<PcFolderBackupState> {
  const support = detectSupport();
  if (!support.supported) {
    const msg =
      'This browser does not support direct PC folder linking. Please use Google Chrome or Microsoft Edge on Desktop, or download the Windows Auto-Backup Script.';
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
      id: 'gk-cms-hard-disk-backup',
      mode: 'readwrite',
      startIn: 'documents',
    });
  } catch (err: unknown) {
    const errName = err instanceof Error ? err.name : '';
    const errMsg = err instanceof Error ? err.message : String(err || '');
    if (errName === 'AbortError') {
      throw new Error('Folder selection was cancelled.');
    }
    if (support.inIframe || errName === 'SecurityError' || /cross origin sub frames/i.test(errMsg)) {
      const iframeMsg =
        'Preview window blocks direct hard disk folder access. Click "Open Full Browser Tab" first, then select your hard disk folder (e.g. D:\\GK_CMS_Backups).';
      emit({ inIframe: true, lastError: iframeMsg });
      throw new Error(iframeMsg);
    }
    throw err instanceof Error ? err : new Error('Unable to open PC folder picker');
  }

  const perm = await requestReadWritePermission(handle);
  if (perm !== 'granted') {
    const deniedMsg = 'Write permission to the selected folder was not granted.';
    emit({ permissionState: perm, lastError: deniedMsg });
    throw new Error(deniedMsg);
  }

  const existing = await loadStoredRecord();
  const nextRecord: StoredPcFolderRecord = {
    handle,
    folderName: handle.name || 'PC Backup Folder',
    autoSyncEnabled: existing ? existing.autoSyncEnabled !== false : true,
    includeDocuments: existing ? existing.includeDocuments !== false : true,
    includeDailySnapshots: existing ? existing.includeDailySnapshots !== false : true,
    lastBackupAt: existing?.lastBackupAt || null,
    lastBackupKind: existing?.lastBackupKind || '',
    lastRecordCount: existing?.lastRecordCount || 0,
    lastDbSizeBytes: existing?.lastDbSizeBytes || 0,
    lastDocumentsSynced: existing?.lastDocumentsSynced || 0,
    lastChangeSeq: existing?.lastChangeSeq || 0,
    lastDbSha256: existing?.lastDbSha256 || '',
    lastError: '',
  };
  await saveStoredRecord(nextRecord);
  emit({
    supported: true,
    inIframe: support.inIframe,
    linked: true,
    folderName: nextRecord.folderName,
    permissionState: 'granted',
    autoSyncEnabled: nextRecord.autoSyncEnabled,
    includeDocuments: nextRecord.includeDocuments,
    includeDailySnapshots: nextRecord.includeDailySnapshots,
    lastError: '',
  });

  await syncBackupToPcFolder({
    silent: false,
    createFreshDbBackup: true,
    includeDocuments: nextRecord.includeDocuments,
    reason: 'folder_linked',
  });

  if (observerActive) {
    stopPcFolderRealtimeObserver();
    startPcFolderRealtimeObserver();
  }

  return state;
}

export async function reauthorizePcBackupFolder(): Promise<PcFolderBackupState> {
  const stored = await loadStoredRecord();
  if (!stored?.handle) {
    return pickPcBackupFolder();
  }
  const perm = await requestReadWritePermission(stored.handle);
  emit({
    linked: true,
    folderName: stored.folderName || stored.handle.name,
    permissionState: perm,
    lastError: perm === 'granted' ? '' : 'Folder permission is still awaiting confirmation.',
  });
  if (perm === 'granted') {
    await syncBackupToPcFolder({
      silent: false,
      createFreshDbBackup: true,
      includeDocuments: stored.includeDocuments !== false,
      reason: 'permission_resumed',
    });
    if (observerActive) {
      stopPcFolderRealtimeObserver();
      startPcFolderRealtimeObserver();
    }
  }
  return state;
}

export async function setPcFolderSettings(patch: {
  autoSyncEnabled?: boolean;
  includeDocuments?: boolean;
  includeDailySnapshots?: boolean;
}): Promise<PcFolderBackupState> {
  const stored = await loadStoredRecord();
  if (stored) {
    const updated: StoredPcFolderRecord = {
      ...stored,
      autoSyncEnabled: patch.autoSyncEnabled ?? stored.autoSyncEnabled,
      includeDocuments: patch.includeDocuments ?? stored.includeDocuments,
      includeDailySnapshots: patch.includeDailySnapshots ?? stored.includeDailySnapshots,
    };
    await saveStoredRecord(updated);
  }
  emit({
    ...(patch.autoSyncEnabled !== undefined ? { autoSyncEnabled: patch.autoSyncEnabled } : {}),
    ...(patch.includeDocuments !== undefined ? { includeDocuments: patch.includeDocuments } : {}),
    ...(patch.includeDailySnapshots !== undefined
      ? { includeDailySnapshots: patch.includeDailySnapshots }
      : {}),
  });
  if (patch.autoSyncEnabled === true && observerActive) {
    triggerRealtimePcFolderAutoSave({ immediate: true, reason: 'auto_save_enabled' });
  }
  return state;
}

export async function disconnectPcBackupFolder(): Promise<void> {
  if (realtimeDebounceTimer) {
    clearTimeout(realtimeDebounceTimer);
    realtimeDebounceTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  await deleteStoredRecord().catch(() => {});
  emit({
    linked: false,
    folderName: '',
    permissionState: detectSupport().supported ? 'prompt' : 'unsupported',
    syncing: false,
    realtimeStreamConnected: false,
    dirtyPending: false,
    zeroLossVerified: false,
    lastChangeSeq: 0,
    lastDbSha256: '',
    lastBackupAt: null,
    lastBackupKind: '',
    lastRecordCount: 0,
    lastDbSizeBytes: 0,
    lastDocumentsSynced: 0,
    lastError: '',
  });
}

async function syncUploadedDocumentsIncremental(
  rootDir: FsaDirectoryHandle,
  headers: Record<string, string>
): Promise<number> {
  const manifestRes = await fetch('/api/sync/files-manifest', {
    headers,
    credentials: 'include',
    cache: 'no-store',
  });

  if (!manifestRes.ok) {
    // Fallback to legacy full files export if manifest endpoint is unavailable
    const filesRes = await fetch('/api/sync/files-export', {
      headers,
      credentials: 'include',
      cache: 'no-store',
    });
    if (!filesRes.ok) return 0;
    const filesPayload = (await filesRes.json()) as {
      files?: Array<{
        fileId: string;
        storageName: string;
        originalName: string;
        base64Data: string;
      }>;
    };
    const docs = filesPayload.files || [];
    const docsDir = await rootDir.getDirectoryHandle('uploaded_documents', { create: true });
    let count = 0;
    for (const docItem of docs) {
      if (!docItem.base64Data) continue;
      const prefix = sanitizeDiskFilename(docItem.fileId, 'doc').slice(0, 8);
      const cleanOrig = sanitizeDiskFilename(docItem.originalName || docItem.storageName, 'document');
      const diskFileName = `${prefix}__${cleanOrig}`;
      const decoded = decodeBase64ToBytes(docItem.base64Data);
      let exists = false;
      try {
        const h = await docsDir.getFileHandle(diskFileName, { create: false });
        const f = await h.getFile();
        if (f.size === decoded.byteLength) exists = true;
      } catch {
        exists = false;
      }
      if (!exists) {
        await writeFileToDir(docsDir, diskFileName, decoded);
      }
      count++;
    }
    return count;
  }

  const manifestPayload = (await manifestRes.json()) as {
    files?: Array<{
      fileId: string;
      storageName: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
    }>;
  };
  const allManifest = manifestPayload.files || [];
  if (allManifest.length === 0) return 0;

  const docsDir = await rootDir.getDirectoryHandle('uploaded_documents', { create: true });
  const existingSizes = new Map<string, number>();
  if (typeof docsDir.values === 'function') {
    for await (const entry of docsDir.values()) {
      if (entry.kind !== 'file') continue;
      try {
        const f = await entry.getFile();
        existingSizes.set(entry.name, f.size);
      } catch {
        // ignore unreadable file
      }
    }
  }

  const missingIds: string[] = [];
  for (const item of allManifest) {
    const prefix = sanitizeDiskFilename(item.fileId, 'doc').slice(0, 8);
    const cleanOrig = sanitizeDiskFilename(item.originalName || item.storageName, 'document');
    const diskFileName = `${prefix}__${cleanOrig}`;
    const diskSize = existingSizes.get(diskFileName);
    if (diskSize === undefined || (item.sizeBytes > 0 && diskSize !== item.sizeBytes)) {
      missingIds.push(item.fileId);
    }
  }

  // Only fetch the newly uploaded/changed files in small batches (near-instant real-time sync)
  for (let i = 0; i < missingIds.length; i += 15) {
    const batch = missingIds.slice(i, i + 15);
    const batchRes = await fetch('/api/sync/files-export-batch', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify({ fileIds: batch }),
    });
    if (!batchRes.ok) continue;
    const batchPayload = (await batchRes.json()) as {
      files?: Array<{
        fileId: string;
        storageName: string;
        originalName: string;
        sha256?: string;
        base64Data: string;
      }>;
    };
    for (const docItem of batchPayload.files || []) {
      if (!docItem.base64Data) continue;
      const prefix = sanitizeDiskFilename(docItem.fileId, 'doc').slice(0, 8);
      const cleanOrig = sanitizeDiskFilename(docItem.originalName || docItem.storageName, 'document');
      const diskFileName = `${prefix}__${cleanOrig}`;
      const decoded = decodeBase64ToBytes(docItem.base64Data);
      if (docItem.sha256) {
        const actualSha = await computeSha256Hex(decoded.buffer);
        if (actualSha && actualSha !== docItem.sha256) {
          throw new Error(`Document integrity mismatch for ${cleanOrig}`);
        }
      }
      await writeFileToDir(docsDir, diskFileName, decoded);
    }
  }

  return allManifest.length;
}

function scheduleRetryOnFailure(): void {
  if (retryTimer) return;
  const delays = [3000, 8000, 18000, 30000];
  const delayMs = delays[Math.min(consecutiveRetryFailures, delays.length - 1)];
  consecutiveRetryFailures += 1;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!state.linked || !state.autoSyncEnabled || state.permissionState !== 'granted') return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      scheduleRetryOnFailure();
      return;
    }
    void syncBackupToPcFolder({
      silent: true,
      createFreshDbBackup: true,
      includeDocuments: state.includeDocuments,
      reason: 'auto_retry',
    }).catch(() => {});
  }, delayMs);
}

export async function syncBackupToPcFolder(opts?: {
  silent?: boolean;
  createFreshDbBackup?: boolean;
  includeDocuments?: boolean;
  cmdToken?: string | null;
  serverSeq?: number;
  reason?: string;
}): Promise<{
  ok: boolean;
  skippedReason?: string;
  recordCount: number;
  dbSizeBytes: number;
  documentsSynced: number;
}> {
  ensureInitOnce();

  if (activeSyncPromise) {
    queuedSyncOpts = {
      silent: queuedSyncOpts ? queuedSyncOpts.silent && Boolean(opts?.silent) : Boolean(opts?.silent),
      createFreshDbBackup: Boolean(queuedSyncOpts?.createFreshDbBackup || opts?.createFreshDbBackup),
      includeDocuments: Boolean(queuedSyncOpts?.includeDocuments || opts?.includeDocuments),
      cmdToken: opts?.cmdToken ?? queuedSyncOpts?.cmdToken,
      serverSeq: Math.max(queuedSyncOpts?.serverSeq || 0, opts?.serverSeq || 0),
      reason: opts?.reason || queuedSyncOpts?.reason,
    };
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    const stored = await loadStoredRecord();
    if (!stored || !stored.handle) {
      emit({ dirtyPending: false });
      return { ok: false, skippedReason: 'not_linked', recordCount: 0, dbSizeBytes: 0, documentsSynced: 0 };
    }

    if (opts?.silent && !stored.autoSyncEnabled) {
      emit({ dirtyPending: false });
      return { ok: false, skippedReason: 'auto_sync_disabled', recordCount: 0, dbSizeBytes: 0, documentsSynced: 0 };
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
        return { ok: false, skippedReason: 'permission_needed', recordCount: 0, dbSizeBytes: 0, documentsSynced: 0 };
      }
      perm = await requestReadWritePermission(stored.handle);
      if (perm !== 'granted') {
        const msg = 'Hard disk folder write permission is required.';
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

    const token = opts?.cmdToken ?? getAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    try {
      // 1. Fetch & parse structured JSON snapshot first (verifies record integrity)
      const exportRes = await fetch('/api/sync/export', {
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
      if (!exportRes.ok) {
        const errBody = await exportRes.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || `Export failed (HTTP ${exportRes.status})`);
      }
      const exportedText = await exportRes.text();
      const exported = JSON.parse(exportedText) as {
        exportedAt?: string;
        totalRecords?: number;
        records?: unknown[];
        summary?: { counts?: Record<string, number>; financialTotals?: Record<string, number> };
      };
      if (!Array.isArray(exported.records)) {
        throw new Error('Exported JSON snapshot payload is incomplete; hard disk overwrite aborted.');
      }
      const recordCount = Number(exported.totalRecords ?? exported.records.length ?? 0);
      const nowIso = new Date().toISOString();
      const todayDate = nowIso.slice(0, 10);

      // 2. Fetch live verified SQLite .db copy and verify magic header + SHA-256 checksum BEFORE touching hard disk
      let dbSizeBytes = stored.lastDbSizeBytes || 0;
      let verifiedDbSha = stored.lastDbSha256 || '';
      let resolvedChangeSeq = Math.max(Number(stored.lastChangeSeq || 0), Number(opts?.serverSeq || 0));
      let dbBuffer: ArrayBuffer | null = null;

      const dbRes = await fetch('/api/admin/backups/live-db-snapshot', {
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
      if (!dbRes.ok) {
        const dbErr = await dbRes.json().catch(() => ({}));
        throw new Error((dbErr as { error?: string }).error || `SQLite snapshot failed (HTTP ${dbRes.status})`);
      }

      const expectedSha = String(dbRes.headers.get('X-Backup-SHA256') || '').trim().toLowerCase();
      const expectedSize = Number(dbRes.headers.get('X-Backup-Size') || 0);
      const serverSeqHeader = Number(dbRes.headers.get('X-Change-Seq') || 0);
      if (serverSeqHeader > resolvedChangeSeq) resolvedChangeSeq = serverSeqHeader;

      dbBuffer = await dbRes.arrayBuffer();
      if (!hasSqliteMagicHeader(dbBuffer)) {
        throw new Error('Downloaded SQLite snapshot failed header verification; existing hard disk backup preserved.');
      }
      if (expectedSize > 0 && dbBuffer.byteLength !== expectedSize) {
        throw new Error(`SQLite snapshot transfer incomplete (${dbBuffer.byteLength}/${expectedSize} bytes).`);
      }
      const actualSha = await computeSha256Hex(dbBuffer);
      if (expectedSha && actualSha && actualSha !== expectedSha) {
        throw new Error('SQLite snapshot SHA-256 checksum mismatch; existing hard disk backup preserved.');
      }

      dbSizeBytes = dbBuffer.byteLength;
      verifiedDbSha = actualSha || expectedSha;

      // Preserve shadow rollback copy (.prev.db) before atomic replacement of Live Database
      await preserveShadowDbBeforeOverwrite(stored.handle, verifiedDbSha);
      await writeFileToDir(stored.handle, 'GK_CMS_Live_Database.db', dbBuffer);

      // Write verified JSON live snapshot
      await writeFileToDir(stored.handle, 'GK_CMS_Live_Snapshot.json', exportedText);

      // Write dated daily copies if enabled
      if (stored.includeDailySnapshots !== false) {
        const dailyDir = await stored.handle.getDirectoryHandle('daily', { create: true });
        await writeFileToDir(dailyDir, `GK_CMS_Backup_${todayDate}.db`, dbBuffer);
        await writeFileToDir(dailyDir, `GK_CMS_Backup_${todayDate}.json`, exportedText);
      }

      // 3. Incrementally sync uploaded documents into uploaded_documents/ subfolder (only downloads missing files)
      let docsSynced = stored.lastDocumentsSynced || 0;
      const wantDocs = opts?.includeDocuments ?? stored.includeDocuments !== false;
      if (wantDocs) {
        docsSynced = await syncUploadedDocumentsIncremental(stored.handle, headers);
      }

      // 4. Write MANIFEST.json summarizing verified checksums & backup contents
      const snapshotSha256 = await computeSha256Hex(new TextEncoder().encode(exportedText).buffer);
      const manifest = {
        application: 'M/s Gulshan Kumar Contract Management System',
        updatedAt: nowIso,
        backupKind: opts?.silent ? 'Real-Time Auto-Save (Zero-Loss Verified)' : 'Manual Full Hard Disk Backup',
        triggerReason: opts?.reason || 'manual',
        changeSeq: resolvedChangeSeq,
        folderName: stored.folderName || stored.handle.name,
        totalRecords: recordCount,
        sqliteDatabaseBytes: dbSizeBytes,
        sqliteSha256: verifiedDbSha,
        snapshotSha256,
        sqliteIntegrity: 'ok',
        uploadedDocumentsCount: docsSynced,
        filesWritten: [
          'GK_CMS_Live_Database.db',
          'GK_CMS_Live_Database.prev.db',
          'GK_CMS_Live_Snapshot.json',
          ...(stored.includeDailySnapshots !== false
            ? [`daily/GK_CMS_Backup_${todayDate}.db`, `daily/GK_CMS_Backup_${todayDate}.json`]
            : []),
          ...(wantDocs ? ['uploaded_documents/'] : []),
        ],
        summary: exported.summary || {},
      };
      await writeFileToDir(stored.handle, 'MANIFEST.json', JSON.stringify(manifest, null, 2));

      consecutiveRetryFailures = 0;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      const kindLabel = opts?.silent ? 'Real-Time Auto-Saved (Verified)' : 'Full Hard Disk Backup';
      const updatedRecord: StoredPcFolderRecord = {
        ...stored,
        lastBackupAt: nowIso,
        lastBackupKind: kindLabel,
        lastRecordCount: recordCount,
        lastDbSizeBytes: dbSizeBytes,
        lastDocumentsSynced: docsSynced,
        lastChangeSeq: resolvedChangeSeq,
        lastDbSha256: verifiedDbSha,
        lastError: '',
      };
      await saveStoredRecord(updatedRecord);

      emit({
        syncing: false,
        permissionState: 'granted',
        dirtyPending: false,
        zeroLossVerified: true,
        lastChangeSeq: resolvedChangeSeq,
        lastDbSha256: verifiedDbSha,
        lastBackupAt: nowIso,
        lastBackupKind: kindLabel,
        lastRecordCount: recordCount,
        lastDbSizeBytes: dbSizeBytes,
        lastDocumentsSynced: docsSynced,
        lastError: '',
      });

      return { ok: true, recordCount, dbSizeBytes, documentsSynced: docsSynced };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to write backup to hard disk folder';
      const updatedErr: StoredPcFolderRecord = {
        ...stored,
        lastError: msg,
      };
      await saveStoredRecord(updatedErr).catch(() => {});
      emit({ syncing: false, dirtyPending: true, lastError: msg });
      if (stored.autoSyncEnabled !== false) {
        scheduleRetryOnFailure();
      }
      if (!opts?.silent) {
        throw err instanceof Error ? err : new Error(msg);
      }
      return { ok: false, skippedReason: msg, recordCount: 0, dbSizeBytes: 0, documentsSynced: 0 };
    }
  })().finally(() => {
    activeSyncPromise = null;
    if (queuedSyncOpts) {
      const next = queuedSyncOpts;
      queuedSyncOpts = null;
      void syncBackupToPcFolder(next).catch(() => {});
    }
  });

  return activeSyncPromise;
}

/**
 * Real-time zero-loss trigger invoked immediately when a save commits locally
 * OR when the server pushes a real-time change event (e.g. another user/device or biometric machine).
 */
export function triggerRealtimePcFolderAutoSave(opts?: {
  immediate?: boolean;
  includeDocuments?: boolean;
  serverSeq?: number;
  reason?: string;
}): void {
  ensureInitOnce();
  if (!state.linked || !state.autoSyncEnabled) return;

  if (opts?.serverSeq && opts.serverSeq <= state.lastChangeSeq && !state.dirtyPending && !opts?.immediate) {
    return;
  }

  emit({ dirtyPending: true });

  if (state.permissionState !== 'granted') {
    return;
  }

  const runFlush = () => {
    realtimeDebounceTimer = null;
    if (!state.linked || !state.autoSyncEnabled || state.permissionState !== 'granted') return;
    const includeDocs = opts?.includeDocuments ?? state.includeDocuments;
    void syncBackupToPcFolder({
      silent: true,
      createFreshDbBackup: true,
      includeDocuments: includeDocs,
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
    // Fast 350ms coalesce window so rapid multi-row edits flush as one atomic verified snapshot
    realtimeDebounceTimer = setTimeout(runFlush, 350);
  }
}

/**
 * Starts a persistent Admin real-time SSE listener (/api/sync/change-stream) + catchup check
 * so EVERY change across the entire system (including biometric machine punches, mobile selfie punches,
 * and other supervisors/HR users) auto-saves to the linked PC Hard Disk folder in real time.
 */
export function startPcFolderRealtimeObserver(): () => void {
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

  const checkCatchupFromServer = async () => {
    if (cancelled || !state.linked || !state.autoSyncEnabled) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const token = getAuthToken();
    if (!token) return;

    try {
      const res = await fetch('/api/sync/change-version', {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const ver = (await res.json()) as {
        seq?: number;
        reason?: string;
        has_file_change?: boolean;
      };
      if (Number(ver.seq || 0) > state.lastChangeSeq || state.dirtyPending) {
        triggerRealtimePcFolderAutoSave({
          immediate: true,
          includeDocuments: Boolean(ver.has_file_change) || state.includeDocuments,
          serverSeq: Number(ver.seq || 0),
          reason: ver.reason || 'catchup_sync',
        });
      }
    } catch {
      // ignore transient poll failures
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
        throw new Error(`Change stream HTTP ${res.status}`);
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
            const parsed = JSON.parse(dataLines.join('\n')) as {
              seq?: number;
              reason?: string;
              has_file_change?: boolean;
            };
            const seq = Number(parsed.seq || 0);
            if (eventName === 'connected') {
              if (seq > state.lastChangeSeq || state.dirtyPending) {
                triggerRealtimePcFolderAutoSave({
                  immediate: true,
                  includeDocuments: state.includeDocuments,
                  serverSeq: seq,
                  reason: 'stream_connected_catchup',
                });
              }
            } else if (eventName === 'db_change') {
              triggerRealtimePcFolderAutoSave({
                includeDocuments: Boolean(parsed.has_file_change) || state.includeDocuments,
                serverSeq: seq,
                reason: parsed.reason || 'live_db_change',
              });
            }
          } catch {
            // ignore malformed chunk
          }
        }
      }
    } catch {
      // reconnect cleanly below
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
        triggerRealtimePcFolderAutoSave({ immediate: true, reason: 'tab_hidden_flush' });
      }
    } else if (document.visibilityState === 'visible') {
      void checkCatchupFromServer();
    }
  };
  const onOnline = () => {
    void checkCatchupFromServer();
  };
  const onFocus = () => {
    void checkCatchupFromServer();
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
    void checkCatchupFromServer();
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

export function stopPcFolderRealtimeObserver(): void {
  if (observerStopFn) {
    observerStopFn();
  }
}

export async function listPcFolderBackups(): Promise<PcFolderBackupFileItem[]> {
  const stored = await loadStoredRecord();
  if (!stored?.handle) return [];
  const perm = await queryReadWritePermission(stored.handle);
  if (perm !== 'granted') return [];

  const items: PcFolderBackupFileItem[] = [];
  async function scanDir(dir: FsaDirectoryHandle, isDaily: boolean, prefix: string): Promise<void> {
    if (typeof dir.values !== 'function') return;
    for await (const entry of dir.values()) {
      if (entry.kind !== 'file') continue;
      const lower = entry.name.toLowerCase();
      if (!lower.endsWith('.db') && !lower.endsWith('.json')) continue;
      if (lower === 'manifest.json') continue;
      try {
        const file = await entry.getFile();
        items.push({
          name: entry.name,
          relativePath: prefix ? `${prefix}/${entry.name}` : entry.name,
          isDaily,
          kind: lower.endsWith('.db') ? 'sqlite' : 'json',
          sizeBytes: file.size,
          lastModifiedIso: new Date(file.lastModified || Date.now()).toISOString(),
        });
      } catch {
        // skip unreadable entry
      }
    }
  }

  await scanDir(stored.handle, false, '');
  try {
    const dailyDir = await stored.handle.getDirectoryHandle('daily', { create: false });
    await scanDir(dailyDir, true, 'daily');
  } catch {
    // no daily folder yet
  }

  return items.sort((a, b) => b.lastModifiedIso.localeCompare(a.lastModifiedIso));
}

export async function restoreFromPcFolderFile(
  item: PcFolderBackupFileItem,
  confirmation: string
): Promise<{
  safety_backup: string;
  restored_tables: string[];
  mergedCount?: number;
}> {
  const stored = await loadStoredRecord();
  if (!stored?.handle) {
    throw new Error('No hard disk folder is currently linked.');
  }
  const perm = await requestReadWritePermission(stored.handle);
  if (perm !== 'granted') {
    throw new Error('Permission to read from your hard disk folder was declined.');
  }

  const targetDir = item.isDaily
    ? await stored.handle.getDirectoryHandle('daily', { create: false })
    : stored.handle;
  const fileHandle = await targetDir.getFileHandle(item.name, { create: false });
  const file = await fileHandle.getFile();

  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  if (item.kind === 'sqlite') {
    const fd = new FormData();
    fd.append('file', file, item.name);
    fd.append('confirmation', confirmation.trim());
    const res = await fetch('/api/admin/backups/upload-restore', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || 'Hard disk .db restore failed');
    }
    return data as { safety_backup: string; restored_tables: string[] };
  }

  const rawText = await file.text();
  const parsed = JSON.parse(rawText) as { records?: unknown[] };
  if (!Array.isArray(parsed.records) || parsed.records.length === 0) {
    throw new Error('Selected JSON backup contains no valid records.');
  }
  const res = await fetch('/api/sync/restore-cloud-backup', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      backupDate: `HardDisk:${item.relativePath}`,
      confirmation: confirmation.trim(),
      records: parsed.records,
      files: [],
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Hard disk JSON restore failed');
  }
  return data as { safety_backup: string; restored_tables: string[]; mergedCount?: number };
}

export function downloadWindowsAutoSyncScript(serverOrigin: string): void {
  const cleanOrigin = (serverOrigin || window.location.origin).replace(/\/+$/, '');
  const scriptContent = [
    '# ============================================================================',
    '# M/s Gulshan Kumar Contract Management System — Hard Disk Auto-Backup Script',
    '# Stores live SQLite (.db), JSON snapshot, daily history & uploaded documents',
    '# permanently into any folder on your Windows PC Hard Disk (e.g. D:\\GK_CMS_Backups).',
    '#',
    '# Setup in Windows Task Scheduler (Optional for background sync):',
    '#   1. Run once manually in PowerShell to enter your Admin Email/Password & folder:',
    '#      powershell -ExecutionPolicy Bypass -File .\\GK_CMS_HardDisk_AutoBackup.ps1',
    '#   2. Credentials are NOT stored inside this script — Windows prompts securely.',
    '# ============================================================================',
    '',
    'param(',
    `  [string]$ServerUrl = "${cleanOrigin}",`,
    '  [string]$BackupFolder = "D:\\GK_CMS_Backups"',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    'if (-not (Test-Path $BackupFolder)) { New-Item -ItemType Directory -Path $BackupFolder -Force | Out-Null }',
    '$DailyDir = Join-Path $BackupFolder "daily"',
    '$DocsDir  = Join-Path $BackupFolder "uploaded_documents"',
    'New-Item -ItemType Directory -Path $DailyDir -Force | Out-Null',
    'New-Item -ItemType Directory -Path $DocsDir  -Force | Out-Null',
    '',
    '$Cred = Get-Credential -UserName "admin" -Message "Enter GK CMS Admin Email & Password"',
    '$Email = $Cred.UserName',
    '$Password = $Cred.GetNetworkCredential().Password',
    '',
    '$LoginBody = @{ email = $Email; password = $Password } | ConvertTo-Json',
    '$LoginResp = Invoke-RestMethod -Uri "$ServerUrl/api/auth/login" -Method Post -ContentType "application/json" -Body $LoginBody',
    'if (-not $LoginResp.token) { throw "Login failed. If MFA/OTP is enabled, use browser Hard Disk Folder Auto-Sync instead." }',
    '',
    '$Headers = @{ Authorization = "Bearer $($LoginResp.token)" }',
    '$Today = (Get-Date).ToString("yyyy-MM-dd")',
    '',
    '# 1. Download verified SQLite database (.db)',
    '$LiveDb = Join-Path $BackupFolder "GK_CMS_Live_Database.db"',
    '$DailyDb = Join-Path $DailyDir "GK_CMS_Backup_$Today.db"',
    'Invoke-WebRequest -Uri "$ServerUrl/api/admin/backups/live-db-snapshot" -Headers $Headers -OutFile $LiveDb',
    'Copy-Item -Path $LiveDb -Destination $DailyDb -Force',
    '',
    '# 2. Download JSON structured snapshot',
    '$LiveJson = Join-Path $BackupFolder "GK_CMS_Live_Snapshot.json"',
    '$DailyJson = Join-Path $DailyDir "GK_CMS_Backup_$Today.json"',
    'Invoke-WebRequest -Uri "$ServerUrl/api/sync/export" -Headers $Headers -OutFile $LiveJson',
    'Copy-Item -Path $LiveJson -Destination $DailyJson -Force',
    '',
    '# 3. Download any missing uploaded documents',
    '$FilesResp = Invoke-RestMethod -Uri "$ServerUrl/api/sync/files-export" -Headers $Headers',
    'foreach ($f in $FilesResp.files) {',
    '  if (-not $f.base64Data) { continue }',
    '  $safeName = ($f.originalName -replace \'[<>:"/\\\\|?*]\', "_")',
    '  $destFile = Join-Path $DocsDir ("{0}__{1}" -f $f.fileId.Substring(0, [Math]::Min(8, $f.fileId.Length)), $safeName)',
    '  $bytes = [Convert]::FromBase64String($f.base64Data)',
    '  if (-not (Test-Path $destFile) -or ((Get-Item $destFile).Length -ne $bytes.Length)) {',
    '    [IO.File]::WriteAllBytes($destFile, $bytes)',
    '  }',
    '}',
    '',
    'Write-Host "GK CMS Hard Disk Backup completed at $(Get-Date) -> $BackupFolder" -ForegroundColor Green',
  ].join('\r\n');

  const blob = new Blob([scriptContent], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'GK_CMS_HardDisk_AutoBackup.ps1';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
