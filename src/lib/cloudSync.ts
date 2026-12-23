import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BOOTSTRAP_ADMIN_EMAILS,
  OperationType,
  disableFirestoreNetwork,
  enableFirestoreNetwork,
  firebaseAuth,
  firestoreDb,
  handleFirestoreError,
  signInWithGoogleCloud,
  signOutGoogleCloud,
  testFirestoreConnection,
} from './firebase';
import { getAuthToken } from './api';
import { autoRecoverFromLocalVaultIfNeeded, saveLocalVaultSnapshot } from './localVault';
import {
  getPcFolderState,
  triggerRealtimePcFolderAutoSave,
} from './pcFolderBackup';
import {
  getDrDirectFolderState,
  triggerRealtimeDrDirectAutoSave,
} from './drDirectFolderSync';

export type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'pending' | 'failed';

export interface CloudSyncStatus {
  saveState: SaveState;
  saveLabel: string;
  lastSavedAt: string | null;
  lastError: string;
  isOnline: boolean;
  pendingOfflineCount: number;
  failedOfflineCount: number;
  cloudReady: boolean;
  cloudConnected: boolean;
  cloudUserEmail: string | null;
  cloudUserUid: string | null;
  hydrating: boolean;
  syncing: boolean;
  cloudRecordCount: number;
  lastHydratedCount: number;
  lastDailyBackupDate: string | null;
  lastRecoveryBanner: string;
}

export interface DailyCloudBackupSummary {
  backupId: string;
  backupDate: string;
  label: string;
  createdByEmail: string;
  totalRecords: number;
  totalShards: number;
  tableCounts: Record<string, number>;
  financialTotals: Record<string, number>;
  status: string;
  updatedAtIso: string;
}

interface ExportedRecord {
  recordKey: string;
  tableName: string;
  recordId: string;
  fields: Record<string, string | number | boolean | null>;
  isDeleted: boolean;
  deletedAt: string;
  deletedReason: string;
}

interface ExportResponse {
  ok: boolean;
  exportedAt: string;
  totalRecords: number;
  records: ExportedRecord[];
  summary: {
    integrity: string;
    counts: Record<string, number>;
    financialTotals: Record<string, number>;
  };
}

interface ServerSyncStatusResponse {
  ok: boolean;
  integrity: string;
  businessRecordCount: number;
  totalRecordCount: number;
  revision: string;
  lastSyncedAt: string;
  syncSource: string;
  latestActivityId: number;
  latestActivityAt: string;
}

const LIVE_SNAPSHOT_FIXED_DATE = '2099-12-31';

let status: CloudSyncStatus = {
  saveState: 'idle',
  saveLabel: 'Ready',
  lastSavedAt: null,
  lastError: '',
  isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  pendingOfflineCount: 0,
  failedOfflineCount: 0,
  cloudReady: false,
  cloudConnected: false,
  cloudUserEmail: null,
  cloudUserUid: null,
  hydrating: false,
  syncing: false,
  cloudRecordCount: 0,
  lastHydratedCount: 0,
  lastDailyBackupDate: null,
  lastRecoveryBanner: '',
};

const listeners = new Set<(s: CloudSyncStatus) => void>();
let firestoreQuotaPaused = false;
let initialStartupCheckDone = false;
let adminSessionActive = false;
let hydratedCallback: ((mergedCount: number, source: string) => void) | null = null;
let autoPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingIncludeFiles = false;
let activeHydrationPromise: Promise<{
  mergedCount: number;
  cloudRecordCount: number;
  restoredFilesCount: number;
  source: string;
}> | null = null;
let activeSavePromise: Promise<{ syncedCount: number; totalServerRecords: number }> | null = null;
const uploadedFileChunkIds = new Set<string>();

export function setCloudSyncAdminSessionActive(active: boolean): void {
  adminSessionActive = active;
}

function hasAdminApiAuth(): boolean {
  return Boolean(getAuthToken() || adminSessionActive);
}

export function isFirestoreQuotaError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('free daily read units') ||
    msg.includes('free daily write units')
  );
}

export function isFirestoreUnavailableError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    code.includes('unavailable') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('the client is offline') ||
    msg.includes('failed to get document because the client is offline')
  );
}

const FIRESTORE_QUOTA_FRIENDLY_MSG =
  'Firestore free daily quota limit reached (resets midnight Pacific). Local SQLite, Browser Safety Vault, and Google Drive Backup continue protecting your data.';

const FIRESTORE_UNAVAILABLE_FRIENDLY_MSG =
  'Cloud Firestore is temporarily unavailable. Local SQLite and Browser Safety Vault continue protecting your data.';

function handleCloudSyncFirestoreError(err: unknown, op: OperationType, path: string): never {
  if (isFirestoreQuotaError(err)) {
    firestoreQuotaPaused = true;
    void disableFirestoreNetwork();
    emit({
      hydrating: false,
      syncing: false,
      saveState: 'idle',
      saveLabel: 'Saved (Local Vault Active)',
      lastError: FIRESTORE_QUOTA_FRIENDLY_MSG,
    });
    throw new Error(FIRESTORE_QUOTA_FRIENDLY_MSG);
  }
  if (isFirestoreUnavailableError(err)) {
    void disableFirestoreNetwork();
    emit({
      hydrating: false,
      syncing: false,
      saveState: 'idle',
      saveLabel: 'Saved (Local Vault Active)',
      lastError: FIRESTORE_UNAVAILABLE_FRIENDLY_MSG,
    });
    throw new Error(FIRESTORE_UNAVAILABLE_FRIENDLY_MSG);
  }
  handleFirestoreError(err, op, path);
}

function emit(patch: Partial<CloudSyncStatus>) {
  status = { ...status, ...patch };
  for (const fn of listeners) {
    try {
      fn(status);
    } catch {
      // keep listeners isolated
    }
  }
}

export function getCloudSyncStatus(): CloudSyncStatus {
  return status;
}

export function clearRecoveryBanner(): void {
  emit({ lastRecoveryBanner: '' });
}

export function subscribeCloudSyncStatus(listener: (s: CloudSyncStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => {
    listeners.delete(listener);
  };
}

export function setNetworkAndQueueStatus(
  isOnline: boolean,
  pendingOfflineCount: number,
  failedOfflineCount = 0
): void {
  if (!isOnline) {
    emit({
      isOnline: false,
      pendingOfflineCount,
      failedOfflineCount,
      saveState: 'offline',
      saveLabel:
        pendingOfflineCount > 0
          ? `Offline · ${pendingOfflineCount} pending`
          : failedOfflineCount > 0
          ? `Offline · ${failedOfflineCount} failed`
          : 'Offline',
    });
    return;
  }
  if (failedOfflineCount > 0) {
    emit({
      isOnline: true,
      pendingOfflineCount,
      failedOfflineCount,
      saveState: 'failed',
      saveLabel: `Sync Failed (${failedOfflineCount})`,
    });
    return;
  }
  if (pendingOfflineCount > 0) {
    emit({
      isOnline: true,
      pendingOfflineCount,
      failedOfflineCount: 0,
      saveState: 'pending',
      saveLabel: `Pending Sync (${pendingOfflineCount})`,
    });
    return;
  }
  emit({
    isOnline: true,
    pendingOfflineCount: 0,
    failedOfflineCount: 0,
    ...(status.saveState === 'offline' || status.saveState === 'pending' || status.saveState === 'failed'
      ? {
          saveState: status.lastSavedAt ? 'saved' : 'idle',
          saveLabel: status.lastSavedAt ? `Online · Saved ${status.lastSavedAt}` : 'Online',
        }
      : {}),
  });
}

export function markOfflineQueued(pendingOfflineCount: number, failedOfflineCount = status.failedOfflineCount): void {
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  emit({
    isOnline: online,
    pendingOfflineCount,
    failedOfflineCount,
    saveState: online ? 'pending' : 'offline',
    saveLabel: online ? `Pending Sync (${pendingOfflineCount})` : `Offline · ${pendingOfflineCount} pending`,
    lastError: '',
  });
}

function formatClock(date = new Date()): string {
  return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function isBootstrapAdminUser(user: FirebaseUser | null): boolean {
  const email = (user?.email || '').trim().toLowerCase();
  return Boolean(user && user.emailVerified && BOOTSTRAP_ADMIN_EMAILS.includes(email));
}

function sanitizeKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

function getLiveSnapshotDocId(user: FirebaseUser): string {
  if (isBootstrapAdminUser(user)) return 'live_snapshot';
  return sanitizeKey(`${sanitizeKey(user.uid).slice(0, 12)}__live_snapshot`);
}

function getMetaDocId(user: FirebaseUser): string {
  if (isBootstrapAdminUser(user)) return 'sync_state';
  return sanitizeKey(`sync_${sanitizeKey(user.uid).slice(0, 12)}`);
}

function sanitizeFieldsMap(fields: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined || v === null) out[k] = null;
    else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else out[k] = String(v);
  }
  return out;
}

function packRecordsIntoShards(records: ExportedRecord[]): ExportedRecord[][] {
  // Byte-bounded shard packing (<= 60 records or <= 420 KB per shard) safely below Firestore's 1 MiB doc limit
  const MAX_RECORDS_PER_SHARD = 60;
  const MAX_SHARD_BYTES = 420 * 1024;
  const shardSlices: ExportedRecord[][] = [];
  let currentSlice: ExportedRecord[] = [];
  let currentBytes = 0;

  for (const rec of records) {
    const recBytes = JSON.stringify(rec).length;
    if (
      currentSlice.length > 0 &&
      (currentSlice.length >= MAX_RECORDS_PER_SHARD || currentBytes + recBytes > MAX_SHARD_BYTES)
    ) {
      shardSlices.push(currentSlice);
      currentSlice = [];
      currentBytes = 0;
    }
    currentSlice.push(rec);
    currentBytes += recBytes;
  }
  if (currentSlice.length > 0 || shardSlices.length === 0) {
    shardSlices.push(currentSlice);
  }
  return shardSlices;
}

async function ensureUserProfileDoc(user: FirebaseUser): Promise<void> {
  const uid = sanitizeKey(user.uid);
  const profilePath = `users/${uid}`;
  const ref = doc(firestoreDb, 'users', uid);
  const email = (user.email || 'user@siteledger.local').slice(0, 200);
  const displayName = (user.displayName || email).slice(0, 150);
  const role = isBootstrapAdminUser(user) ? 'admin' : 'staff';

  try {
    await user.getIdToken();
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      try {
        await setDoc(ref, {
          uid,
          email,
          displayName,
          role,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (createErr) {
        const retrySnap = await getDoc(ref);
        if (retrySnap.exists()) {
          await updateDoc(ref, {
            displayName,
            updatedAt: serverTimestamp(),
          });
        } else {
          throw createErr;
        }
      }
    }
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.WRITE, profilePath);
  }
}

async function fetchServerSyncStatus(user?: FirebaseUser | null): Promise<ServerSyncStatusResponse | null> {
  try {
    const headers: Record<string, string> = {};
    const cmdToken = getAuthToken();
    if (cmdToken) headers['Authorization'] = `Bearer ${cmdToken}`;
    if (user && user.emailVerified) {
      try {
        const idToken = await user.getIdToken();
        headers['X-Firebase-Id-Token'] = idToken;
      } catch {
        // fallback to cmdToken/cookie
      }
    }
    if (!headers['Authorization'] && !headers['X-Firebase-Id-Token'] && !adminSessionActive) return null;
    const res = await fetch('/api/sync/status', { headers, credentials: 'include', cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as ServerSyncStatusResponse;
  } catch {
    return null;
  }
}

async function markServerSynced(revision: string, source: string, user?: FirebaseUser | null): Promise<void> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const cmdToken = getAuthToken();
    if (cmdToken) headers['Authorization'] = `Bearer ${cmdToken}`;
    if (user && user.emailVerified) {
      try {
        headers['X-Firebase-Id-Token'] = await user.getIdToken();
      } catch {
        // ignore
      }
    }
    if (!headers['Authorization'] && !headers['X-Firebase-Id-Token'] && !adminSessionActive) return;
    await fetch('/api/sync/mark-synced', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ revision, source }),
    });
  } catch {
    // non-fatal
  }
}

async function writeShardedSnapshotDoc(params: {
  user: FirebaseUser;
  backupId: string;
  backupDate: string;
  label: string;
  exported: ExportResponse;
}): Promise<{ totalShards: number }> {
  const { user, backupId, backupDate, label, exported } = params;
  const ownerId = sanitizeKey(user.uid);
  const createdByEmail = (user.email || 'admin@siteledger.local').slice(0, 200);
  const shardSlices = packRecordsIntoShards(exported.records);

  const parentPath = `daily_backups/${backupId}`;
  const parentRef = doc(firestoreDb, 'daily_backups', backupId);

  try {
    const existingParent = await getDoc(parentRef);
    const existingTotalShards = existingParent.exists()
      ? Number(existingParent.data()?.totalShards || 0)
      : 0;

    if (existingParent.exists()) {
      await updateDoc(parentRef, {
        label: label.slice(0, 120),
        totalRecords: exported.records.length,
        totalShards: shardSlices.length,
        tableCounts: exported.summary.counts || {},
        financialTotals: exported.summary.financialTotals || {},
        status: 'Active',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(parentRef, {
        backupDate,
        label: label.slice(0, 120),
        ownerId,
        createdByEmail,
        totalRecords: exported.records.length,
        totalShards: shardSlices.length,
        tableCounts: exported.summary.counts || {},
        financialTotals: exported.summary.financialTotals || {},
        status: 'Active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    // Write all shards in tiny batches (<= 15 writes per batch) with ZERO per-shard getDoc reads!
    const BATCH_LIMIT = 15;
    for (let start = 0; start < shardSlices.length; start += BATCH_LIMIT) {
      const batch = writeBatch(firestoreDb);
      const end = Math.min(shardSlices.length, start + BATCH_LIMIT);
      for (let idx = start; idx < end; idx++) {
        const shardId = `shard_${idx}`;
        const shardRef = doc(firestoreDb, 'daily_backups', backupId, 'shards', shardId);
        const shardRecords = shardSlices[idx].map((r) => ({
          tableName: r.tableName,
          recordId: r.recordId,
          fields: sanitizeFieldsMap(r.fields),
        }));

        if (existingParent.exists() && idx < existingTotalShards) {
          batch.update(shardRef, {
            records: shardRecords,
            totalShards: shardSlices.length,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(shardRef, {
            backupDate,
            shardIndex: idx,
            totalShards: shardSlices.length,
            ownerId,
            records: shardRecords,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }

    return { totalShards: shardSlices.length };
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.WRITE, parentPath);
  }
}

async function upsertSyncMetaDoc(params: {
  user: FirebaseUser;
  totalRecords: number;
  lastDailyBackupDate: string;
  liveRevision: string;
}): Promise<void> {
  const { user, totalRecords, lastDailyBackupDate, liveRevision } = params;
  const metaDocId = getMetaDocId(user);
  const metaRef = doc(firestoreDb, 'cmd_meta', metaDocId);
  const syncedByEmail = (user.email || 'admin@siteledger.local').slice(0, 200);
  try {
    const existing = await getDoc(metaRef);
    if (existing.exists()) {
      await updateDoc(metaRef, {
        lastSyncedByEmail: syncedByEmail,
        totalRecords,
        lastDailyBackupDate: lastDailyBackupDate.slice(0, 10),
        liveRevision: liveRevision.slice(0, 64),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(metaRef, {
        ownerId: sanitizeKey(user.uid),
        lastSyncedByEmail: syncedByEmail,
        totalRecords,
        lastDailyBackupDate: lastDailyBackupDate.slice(0, 10),
        liveRevision: liveRevision.slice(0, 64),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.WRITE, `cmd_meta/${metaDocId}`);
  }
}

async function syncUploadedFilesToCloud(user: FirebaseUser, cmdToken?: string | null): Promise<void> {
  const headers: Record<string, string> = {};
  if (cmdToken) headers['Authorization'] = `Bearer ${cmdToken}`;
  const res = await fetch('/api/sync/files-export', {
    headers,
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) return;
  const data = (await res.json()) as {
    files?: Array<{
      fileId: string;
      storageName: string;
      originalName: string;
      mimeType: string;
      base64Data: string;
    }>;
  };
  const files = data.files || [];
  const CHUNK_SIZE = 500000;

  const uidPrefix = sanitizeKey(user.uid).slice(0, 12);
  const isBootstrap = isBootstrapAdminUser(user);

  for (const f of files) {
    const safeFileId = sanitizeKey(f.fileId);
    const totalChunks = Math.max(1, Math.ceil(f.base64Data.length / CHUNK_SIZE));
    for (let i = 0; i < totalChunks; i++) {
      const chunkKey = isBootstrap
        ? sanitizeKey(`${safeFileId}__c${i}`)
        : sanitizeKey(`${uidPrefix}__${safeFileId}__c${i}`);
      if (uploadedFileChunkIds.has(chunkKey)) continue;
      const ref = doc(firestoreDb, 'cmd_file_chunks', chunkKey);
      const chunkData = f.base64Data.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            fileId: safeFileId,
            storageName: f.storageName.slice(0, 255),
            originalName: f.originalName.slice(0, 255),
            mimeType: f.mimeType.slice(0, 128),
            chunkIndex: i,
            totalChunks,
            chunkData,
            ownerId: sanitizeKey(user.uid),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        uploadedFileChunkIds.add(chunkKey);
      } catch (err) {
        handleCloudSyncFirestoreError(err, OperationType.WRITE, `cmd_file_chunks/${chunkKey}`);
      }
    }
  }
}

async function readShardsFromBackupDoc(
  user: FirebaseUser,
  backupId: string
): Promise<Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }>> {
  const parentRef = doc(firestoreDb, 'daily_backups', backupId);
  const parentSnap = await getDoc(parentRef);
  if (!parentSnap.exists()) return [];
  const expectedTotalShards = Number(parentSnap.data()?.totalShards || 0);

  const shardsCol = collection(firestoreDb, 'daily_backups', backupId, 'shards');
  const shardsQuery = isBootstrapAdminUser(user)
    ? query(shardsCol, limit(100))
    : query(shardsCol, where('ownerId', '==', sanitizeKey(user.uid)), limit(100));

  const shardSnaps = await getDocs(shardsQuery);
  const allRecords: Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }> = [];
  shardSnaps.forEach((docSnap) => {
    const d = docSnap.data();
    const idx = Number(d?.shardIndex ?? -1);
    if (expectedTotalShards > 0 && idx >= expectedTotalShards) return;
    if (Array.isArray(d?.records)) {
      for (const r of d.records) {
        if (r && typeof r.tableName === 'string' && r.fields && typeof r.fields === 'object') {
          allRecords.push({
            tableName: r.tableName,
            recordId: String(r.recordId || ''),
            fields: r.fields as Record<string, unknown>,
          });
        }
      }
    }
  });
  return allRecords;
}

async function readCloudFileChunks(user: FirebaseUser): Promise<Array<{ storageName: string; base64Data: string }>> {
  const files: Array<{ storageName: string; base64Data: string }> = [];
  const chunksCol = collection(firestoreDb, 'cmd_file_chunks');
  const chunksQuery = isBootstrapAdminUser(user)
    ? query(chunksCol, limit(100))
    : query(chunksCol, where('ownerId', '==', sanitizeKey(user.uid)), limit(100));
  try {
    const chunkSnap = await getDocs(chunksQuery);
    const grouped = new Map<
      string,
      { storageName: string; totalChunks: number; parts: Map<number, string> }
    >();
    chunkSnap.forEach((docSnap) => {
      const d = docSnap.data();
      if (!d || typeof d.fileId !== 'string' || typeof d.chunkData !== 'string') return;
      const entry = grouped.get(d.fileId) || {
        storageName: String(d.storageName || ''),
        totalChunks: Number(d.totalChunks || 1),
        parts: new Map<number, string>(),
      };
      entry.parts.set(Number(d.chunkIndex || 0), d.chunkData);
      grouped.set(d.fileId, entry);
    });
    for (const entry of grouped.values()) {
      if (entry.parts.size !== entry.totalChunks || !entry.storageName) continue;
      let combined = '';
      for (let i = 0; i < entry.totalChunks; i++) {
        combined += entry.parts.get(i) || '';
      }
      if (combined) {
        files.push({ storageName: entry.storageName, base64Data: combined });
      }
    }
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.LIST, 'cmd_file_chunks');
  }
  return files;
}

/**
 * Legacy one-time fallback: reads old per-row `cmd_records` if a user had cloud data
 * saved before the compact Live Snapshot upgrade.
 */
async function readLegacyCmdRecords(
  user: FirebaseUser
): Promise<Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }>> {
  const recordsCol = collection(firestoreDb, 'cmd_records');
  const recordsQuery = isBootstrapAdminUser(user)
    ? query(recordsCol, limit(500))
    : query(recordsCol, where('ownerId', '==', sanitizeKey(user.uid)), limit(500));
  const records: Array<{ tableName: string; recordId: string; fields: Record<string, unknown> }> = [];
  try {
    const snap = await getDocs(recordsQuery);
    snap.forEach((docSnap) => {
      const d = docSnap.data();
      if (d && typeof d.tableName === 'string' && d.fields && typeof d.fields === 'object') {
        records.push({
          tableName: d.tableName,
          recordId: String(d.recordId || ''),
          fields: d.fields as Record<string, unknown>,
        });
      }
    });
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.LIST, 'cmd_records');
  }
  return records;
}

/**
 * Ultra-low-quota Permanent Cloud Live Snapshot:
 * Packs the entire live SQLite database into just 2-5 Firestore docs under
 * `daily_backups/live_snapshot`, updates `cmd_meta`, marks SQLite synced, and
 * mirrors a copy into Browser IndexedDB Vault.
 */
export async function saveLiveCloudSnapshot(opts?: { includeFiles?: boolean }): Promise<{
  syncedCount: number;
  totalServerRecords: number;
}> {
  if (activeSavePromise) return activeSavePromise;

  activeSavePromise = (async () => {
    const cmdToken = getAuthToken();
    if (!hasAdminApiAuth()) {
      return { syncedCount: 0, totalServerRecords: status.cloudRecordCount };
    }

    const revision = new Date().toISOString();
    // Always update Browser IndexedDB Vault first (zero cloud quota)
    await saveLocalVaultSnapshot(cmdToken, {
      revision,
      includeFiles: Boolean(opts?.includeFiles),
    }).catch(() => {});

    // Ensure linked PC Hard Disk folder mirrors any direct manual/cloud save calls too
    if (getPcFolderState().linked) {
      triggerRealtimePcFolderAutoSave({
        includeDocuments: Boolean(opts?.includeFiles),
        reason: 'cloud_snapshot',
      });
    }
    if (getDrDirectFolderState().linked) {
      triggerRealtimeDrDirectAutoSave({
        reason: 'cloud_snapshot',
      });
    }

    const user = firebaseAuth.currentUser;
    if (!user || !user.emailVerified || firestoreQuotaPaused) {
      await markServerSynced(revision, 'browser-safety-vault', user);
      return { syncedCount: 0, totalServerRecords: status.cloudRecordCount };
    }

    emit({ syncing: true, saveState: 'saving', saveLabel: 'Saving to Cloud...', lastError: '' });

    try {
      const exportHeaders: Record<string, string> = {};
      if (cmdToken) exportHeaders['Authorization'] = `Bearer ${cmdToken}`;
      const res = await fetch('/api/sync/export', {
        headers: exportHeaders,
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error((errBody as { error?: string }).error || `Export failed (${res.status})`);
      }
      const exported = (await res.json()) as ExportResponse;
      const liveId = getLiveSnapshotDocId(user);
      const today = revision.slice(0, 10);

      await writeShardedSnapshotDoc({
        user,
        backupId: liveId,
        backupDate: LIVE_SNAPSHOT_FIXED_DATE,
        label: `Live Cloud Sync (${today} ${formatClock()})`,
        exported,
      });

      if (opts?.includeFiles) {
        await syncUploadedFilesToCloud(user, cmdToken).catch(() => {});
      }

      await upsertSyncMetaDoc({
        user,
        totalRecords: exported.records.length,
        lastDailyBackupDate: status.lastDailyBackupDate || today,
        liveRevision: revision,
      });

      await markServerSynced(revision, 'firestore-live-snapshot', user);

      emit({
        syncing: false,
        saveState: 'saved',
        saveLabel: `Saved to Cloud · ${formatClock()}`,
        lastSavedAt: revision,
        lastError: '',
        cloudRecordCount: exported.records.length,
      });

      return { syncedCount: exported.records.length, totalServerRecords: exported.records.length };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cloud snapshot failed';
      emit({
        syncing: false,
        saveState: isFirestoreQuotaError(err) ? 'saved' : 'failed',
        saveLabel: isFirestoreQuotaError(err) ? `Saved (Local Vault) · ${formatClock()}` : 'Cloud Sync Failed',
        lastError: msg,
      });
      return { syncedCount: 0, totalServerRecords: status.cloudRecordCount };
    } finally {
      activeSavePromise = null;
    }
  })();

  return activeSavePromise;
}

/**
 * Backward-compatible alias used by Backup UI "Sync Now" button.
 * Uses the ultra-low-quota Live Cloud Snapshot engine (2-5 writes total).
 */
export async function syncServerRecordsToCloud(_tables?: string[]): Promise<{
  syncedCount: number;
  totalServerRecords: number;
}> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Connect Permanent Cloud Storage first to mirror records to Google Cloud.');
  }
  return saveLiveCloudSnapshot({ includeFiles: true });
}

/**
 * Called by apiFetch() right before sending a database mutation.
 */
export function markMutationSaving(): void {
  emit({
    saveState: 'saving',
    saveLabel: 'Saving...',
    lastError: '',
  });
}

/**
 * Called by apiFetch() when a database mutation fails on the server.
 */
export function markMutationFailed(message: string): void {
  emit({
    saveState: 'failed',
    saveLabel: 'Save Failed',
    lastError: message || 'Database save failed',
  });
}

/**
 * Called by apiFetch() when a user intentionally cancels/skips a mutation (e.g. Skip Duplicate).
 */
export function markMutationCancelled(): void {
  emit({
    saveState: status.lastSavedAt ? 'saved' : 'idle',
    saveLabel: status.lastSavedAt ? 'Ready' : 'Ready',
    lastError: '',
  });
}

/**
 * Called by apiFetch() ONLY AFTER the backend SQLite database confirms HTTP 2xx.
 * Immediately confirms the SQLite save AND schedules a debounced (3s) ultra-low-quota
 * permanent persistence sync (Browser IndexedDB Vault + 2-5 doc Firestore Live Snapshot).
 */
export function notifyMutationConfirmed(apiPath: string): void {
  const nowStr = formatClock();
  emit({
    saveState: 'saved',
    saveLabel: `Saved · ${nowStr}`,
    lastSavedAt: new Date().toISOString(),
    lastError: '',
  });

  // Skip auto-snapshot on login/logout/navigation-state/sync routes
  const lower = apiPath.toLowerCase();
  if (
    lower.includes('/auth/login') ||
    lower.includes('/auth/google-admin-login') ||
    lower.includes('/auth/mfa/') ||
    lower.includes('/auth/logout') ||
    lower.includes('/sync/') ||
    lower.includes('/work/state')
  ) {
    return;
  }

  const hasFileChange =
    lower.includes('/files') ||
    lower.includes('/documents') ||
    lower.includes('/bank-statements') ||
    lower.includes('/ra-bills') ||
    lower.includes('/measurements') ||
    lower.includes('/ration-files') ||
    lower.includes('/document-folders') ||
    lower.includes('/staff-registrations') ||
    lower.includes('/workers') ||
    lower.includes('/gate-pass') ||
    lower.includes('/selfie-punches') ||
    lower.includes('/material-applications');

  if (hasFileChange) {
    pendingIncludeFiles = true;
  }

  // Trigger real-time PC Hard Disk & DR Direct Folder auto-save immediately (<350ms) instead of waiting 3s
  if (hasAdminApiAuth()) {
    triggerRealtimePcFolderAutoSave({
      includeDocuments: hasFileChange || getPcFolderState().includeDocuments,
      reason: apiPath,
    });
    triggerRealtimeDrDirectAutoSave({
      reason: apiPath,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gk-server-mutation-committed', { detail: { apiPath } }));
    }
  }

  if (autoPersistTimer) clearTimeout(autoPersistTimer);
  autoPersistTimer = setTimeout(() => {
    autoPersistTimer = null;
    const includeFiles = pendingIncludeFiles;
    pendingIncludeFiles = false;
    // Wait if cold-start hydration is currently restoring data so we never overwrite newer cloud data
    if (activeHydrationPromise) return;
    if (!hasAdminApiAuth()) return;
    void saveLiveCloudSnapshot({ includeFiles });
  }, 3000);
}

/**
 * Smart 1-Read Cold-Start / Container-Reset Auto-Recovery:
 * 1. Checks server SQLite `/api/sync/status` (0 Firestore reads).
 * 2. If Firebase Google Cloud is connected, reads ONLY 1 doc (`cmd_meta/sync_state`).
 *    - If server already matches `liveRevision`, STOPS IMMEDIATELY (total cost = 1 read!).
 *    - If Cloud Run container restarted/reset, automatically restores the compact
 *      `live_snapshot` shards (2-5 reads) + missing uploaded files into SQLite!
 * 3. Falls back cleanly to Browser IndexedDB Permanent Safety Vault if Google Cloud
 *    is not connected or quota-paused.
 */
export async function hydrateServerFromCloud(opts?: { force?: boolean }): Promise<{
  mergedCount: number;
  cloudRecordCount: number;
  restoredFilesCount: number;
  source: string;
}> {
  if (activeHydrationPromise) {
    return activeHydrationPromise;
  }

  activeHydrationPromise = (async () => {
    const user = firebaseAuth.currentUser;
    const cmdToken = getAuthToken();

    // Path A: Firebase Google Cloud connected and quota available
    if (user && user.emailVerified && !firestoreQuotaPaused) {
      emit({ hydrating: true, saveState: 'saving', saveLabel: 'Checking Cloud Sync...', lastError: '' });
      try {
        const reachable = await testFirestoreConnection();
        if (!reachable) {
          firestoreQuotaPaused = true;
          emit({
            hydrating: false,
            saveState: 'idle',
            saveLabel: 'Saved (Local Vault Active)',
            lastError: FIRESTORE_UNAVAILABLE_FRIENDLY_MSG,
          });
          throw new Error(FIRESTORE_UNAVAILABLE_FRIENDLY_MSG);
        }
        await ensureUserProfileDoc(user);
        const serverStatus = await fetchServerSyncStatus(user);
        const metaRef = doc(firestoreDb, 'cmd_meta', getMetaDocId(user));
        const metaSnap = await getDoc(metaRef);
        const metaData = metaSnap.exists() ? metaSnap.data() : null;
        const cloudRevision = String(metaData?.liveRevision || '');
        const cloudTotal = Number(metaData?.totalRecords || 0);

        const alreadyUpToDate =
          !opts?.force &&
          Boolean(serverStatus) &&
          Boolean(cloudRevision) &&
          serverStatus!.revision === cloudRevision &&
          serverStatus!.totalRecordCount >= cloudTotal;

        if (alreadyUpToDate) {
          emit({
            hydrating: false,
            cloudRecordCount: Math.max(status.cloudRecordCount, cloudTotal),
            saveState: 'saved',
            saveLabel: `Cloud Synced · ${formatClock()}`,
            lastSavedAt: new Date().toISOString(),
            lastError: '',
          });
          initialStartupCheckDone = true;
          return {
            mergedCount: 0,
            cloudRecordCount: cloudTotal,
            restoredFilesCount: 0,
            source: 'up-to-date',
          };
        }

        // Container restarted, or first sync -> pull compact live_snapshot shards (2-5 reads!)
        const liveId = getLiveSnapshotDocId(user);
        let records = await readShardsFromBackupDoc(user, liveId);
        let source = 'Permanent Cloud';

        // One-time legacy recovery if live_snapshot doesn't exist yet
        if (records.length === 0) {
          const datedList = await listDailyCloudBackups().catch(() => []);
          if (datedList.length > 0) {
            records = await readShardsFromBackupDoc(user, datedList[0].backupId);
            source = `Cloud Backup (${datedList[0].backupDate})`;
          }
        }
        if (records.length === 0) {
          records = await readLegacyCmdRecords(user);
          if (records.length > 0) source = 'Permanent Cloud Archive';
        }

        const files = records.length > 0 ? await readCloudFileChunks(user).catch(() => []) : [];

        let mergedCount = 0;
        let restoredFilesCount = 0;

        if (records.length > 0 || files.length > 0) {
          const idToken = await user.getIdToken();
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'X-Firebase-Id-Token': idToken,
          };
          if (cmdToken) headers['Authorization'] = `Bearer ${cmdToken}`;

          const res = await fetch('/api/sync/hydrate', {
            method: 'POST',
            headers,
            credentials: 'include',
            body: JSON.stringify({
              records,
              files,
              revision: cloudRevision || new Date().toISOString(),
              source: 'firestore-live-snapshot',
            }),
          });

          if (res.ok) {
            const result = (await res.json()) as {
              mergedCount?: number;
              restoredFilesCount?: number;
            };
            mergedCount = Number(result.mergedCount || 0);
            restoredFilesCount = Number(result.restoredFilesCount || 0);
          }
        }

        // If local SQLite had newer records or live_snapshot didn't exist yet, push them to Permanent Cloud
        if (hasAdminApiAuth() && (!cloudRevision || (serverStatus && serverStatus.totalRecordCount > records.length))) {
          await saveLiveCloudSnapshot({ includeFiles: true });
        } else if (hasAdminApiAuth()) {
          // Keep Browser Safety Vault in sync with restored data
          await saveLocalVaultSnapshot(cmdToken, { revision: cloudRevision || new Date().toISOString() }).catch(() => {});
        }

        const banner =
          mergedCount > 0 || restoredFilesCount > 0
            ? `Server restart detected — automatically restored ${mergedCount} saved record(s)${restoredFilesCount > 0 ? ` & ${restoredFilesCount} document(s)` : ''} from ${source}.`
            : '';

        emit({
          hydrating: false,
          cloudRecordCount: Math.max(status.cloudRecordCount, records.length, cloudTotal),
          lastHydratedCount: mergedCount,
          lastRecoveryBanner: banner || status.lastRecoveryBanner,
          saveState: 'saved',
          saveLabel: `Cloud Synced · ${formatClock()}`,
          lastSavedAt: new Date().toISOString(),
          lastError: '',
        });

        initialStartupCheckDone = true;
        if (mergedCount > 0 || restoredFilesCount > 0) {
          hydratedCallback?.(mergedCount, source);
        }

        return {
          mergedCount,
          cloudRecordCount: Math.max(records.length, cloudTotal),
          restoredFilesCount,
          source,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Cloud hydration failed';
        const gracefulFallback = isFirestoreQuotaError(err) || isFirestoreUnavailableError(err);
        emit({
          hydrating: false,
          saveState: gracefulFallback ? 'idle' : 'failed',
          saveLabel: gracefulFallback ? 'Local Vault Active' : 'Cloud Sync Failed',
          lastError: msg,
        });
        // Fall through to Browser IndexedDB Safety Vault fallback!
      }
    }

    // Path B: Browser IndexedDB Safety Vault fallback (works even without Google sign-in or if Firestore quota paused!)
    if (hasAdminApiAuth()) {
      const vaultRes = await autoRecoverFromLocalVaultIfNeeded(cmdToken);
      if (vaultRes.recovered) {
        const banner = `Server restart detected — automatically restored ${vaultRes.mergedCount} saved record(s)${vaultRes.restoredFilesCount > 0 ? ` & ${vaultRes.restoredFilesCount} document(s)` : ''} from Browser Safety Vault.`;
        emit({
          lastHydratedCount: vaultRes.mergedCount,
          lastRecoveryBanner: banner,
          saveState: 'saved',
          saveLabel: `Restored · ${formatClock()}`,
          lastSavedAt: new Date().toISOString(),
        });
        hydratedCallback?.(vaultRes.mergedCount, 'Browser Safety Vault');
        return {
          mergedCount: vaultRes.mergedCount,
          cloudRecordCount: status.cloudRecordCount,
          restoredFilesCount: vaultRes.restoredFilesCount,
          source: 'Browser Safety Vault',
        };
      } else {
        // Seed/refresh the local vault from live SQLite if this browser doesn't have one yet
        await saveLocalVaultSnapshot(cmdToken).catch(() => {});
      }
    }

    return { mergedCount: 0, cloudRecordCount: status.cloudRecordCount, restoredFilesCount: 0, source: 'none' };
  })().finally(() => {
    activeHydrationPromise = null;
  });

  return activeHydrationPromise;
}

/**
 * Automatic daily cloud backup in Firestore (`daily_backups/{YYYY-MM-DD}` + sharded subcollection)
 * with 30-day retention policy. Also refreshes the live snapshot & Browser Safety Vault.
 */
export async function createDailyCloudBackup(customLabel?: string): Promise<DailyCloudBackupSummary> {
  const user = firebaseAuth.currentUser;
  const cmdToken = getAuthToken();
  if (!user || !user.emailVerified) {
    throw new Error('Google Cloud sign-in is required to create a permanent daily cloud backup.');
  }
  if (!hasAdminApiAuth()) {
    throw new Error('Admin CMD session is required to export database records.');
  }

  const exportHeaders: Record<string, string> = {};
  if (cmdToken) exportHeaders['Authorization'] = `Bearer ${cmdToken}`;
  const res = await fetch('/api/sync/export', {
    headers: exportHeaders,
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error('Failed to export live database for cloud backup.');
  }
  const exported = (await res.json()) as ExportResponse;
  const nowIso = new Date().toISOString();
  const backupDate = nowIso.slice(0, 10);
  const ownerId = sanitizeKey(user.uid);
  const backupId = isBootstrapAdminUser(user) ? backupDate : sanitizeKey(`${ownerId.slice(0, 12)}__${backupDate}`);
  const label = (customLabel || `Daily Verified Backup (${backupDate})`).slice(0, 120);
  const createdByEmail = (user.email || 'admin@siteledger.local').slice(0, 200);

  const { totalShards } = await writeShardedSnapshotDoc({
    user,
    backupId,
    backupDate,
    label,
    exported,
  });

  // Also update live_snapshot & sync_state so container restarts immediately recover this backup state
  const liveId = getLiveSnapshotDocId(user);
  await writeShardedSnapshotDoc({
    user,
    backupId: liveId,
    backupDate: LIVE_SNAPSHOT_FIXED_DATE,
    label: `Live Cloud Sync (${backupDate} ${formatClock()})`,
    exported,
  }).catch(() => {});

  await upsertSyncMetaDoc({
    user,
    totalRecords: exported.records.length,
    lastDailyBackupDate: backupDate,
    liveRevision: nowIso,
  }).catch(() => {});

  await syncUploadedFilesToCloud(user, cmdToken).catch(() => {});
  await markServerSynced(nowIso, 'firestore-daily-backup', user);
  await saveLocalVaultSnapshot(cmdToken, { revision: nowIso, includeFiles: true, force: true }).catch(() => {});

  emit({
    lastDailyBackupDate: backupDate,
    cloudRecordCount: exported.records.length,
    saveState: 'saved',
    saveLabel: `Backed up to Cloud · ${formatClock()}`,
    lastSavedAt: nowIso,
  });

  return {
    backupId,
    backupDate,
    label,
    createdByEmail,
    totalRecords: exported.records.length,
    totalShards,
    tableCounts: exported.summary.counts || {},
    financialTotals: exported.summary.financialTotals || {},
    status: 'Active',
    updatedAtIso: nowIso,
  };
}

export async function ensureTodayDailyCloudBackup(): Promise<void> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified || firestoreQuotaPaused) return;
  const today = new Date().toISOString().slice(0, 10);
  if (status.lastDailyBackupDate === today) return;

  const ownerId = sanitizeKey(user.uid);
  const backupId = isBootstrapAdminUser(user) ? today : sanitizeKey(`${ownerId.slice(0, 12)}__${today}`);

  try {
    const todaySnap = await getDoc(doc(firestoreDb, 'daily_backups', backupId));
    if (todaySnap.exists()) {
      emit({ lastDailyBackupDate: today });
      return;
    }
    await createDailyCloudBackup(`Auto Daily Backup (${today})`);
  } catch {
    // Non-blocking background daily backup check
  }
}

export async function listDailyCloudBackups(): Promise<DailyCloudBackupSummary[]> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified || firestoreQuotaPaused) return [];

  const backupsCol = collection(firestoreDb, 'daily_backups');
  const backupsQuery = isBootstrapAdminUser(user)
    ? query(backupsCol, limit(35))
    : query(backupsCol, where('ownerId', '==', sanitizeKey(user.uid)), limit(35));

  try {
    const snap = await getDocs(backupsQuery);
    const list: DailyCloudBackupSummary[] = [];
    snap.forEach((docSnap) => {
      // Hide internal rolling live_snapshot from the dated daily backups list
      if (docSnap.id === 'live_snapshot' || docSnap.id.endsWith('__live_snapshot')) return;
      const d = docSnap.data();
      if (!d || typeof d.backupDate !== 'string' || d.backupDate === LIVE_SNAPSHOT_FIXED_DATE) return;
      const ts = d.updatedAt as { toDate?: () => Date } | undefined;
      list.push({
        backupId: docSnap.id,
        backupDate: d.backupDate,
        label: String(d.label || `Daily Backup (${d.backupDate})`),
        createdByEmail: String(d.createdByEmail || ''),
        totalRecords: Number(d.totalRecords || 0),
        totalShards: Number(d.totalShards || 0),
        tableCounts: (d.tableCounts as Record<string, number>) || {},
        financialTotals: (d.financialTotals as Record<string, number>) || {},
        status: String(d.status || 'Active'),
        updatedAtIso: ts?.toDate ? ts.toDate().toISOString() : d.backupDate,
      });
    });
    return list.sort((a, b) => b.backupDate.localeCompare(a.backupDate));
  } catch (err) {
    handleCloudSyncFirestoreError(err, OperationType.LIST, 'daily_backups');
  }
}

export async function restoreDailyCloudBackup(
  backupIdOrDate: string,
  confirmation: string
): Promise<{
  safety_backup: string;
  restored_tables: string[];
  mergedCount: number;
  verification: {
    integrity: string;
    counts: Record<string, number>;
    financialTotals: Record<string, number>;
  };
}> {
  const user = firebaseAuth.currentUser;
  const cmdToken = getAuthToken();
  if (!user || !user.emailVerified) {
    throw new Error('Google Cloud sign-in is required to restore a cloud backup.');
  }
  if (!hasAdminApiAuth()) {
    throw new Error('Admin CMD session is required.');
  }

  const allRecords = await readShardsFromBackupDoc(user, backupIdOrDate);
  const allFiles = await readCloudFileChunks(user).catch(() => []);

  const restoreHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cmdToken) restoreHeaders['Authorization'] = `Bearer ${cmdToken}`;
  const res = await fetch('/api/sync/restore-cloud-backup', {
    method: 'POST',
    headers: restoreHeaders,
    credentials: 'include',
    body: JSON.stringify({
      backupDate: backupIdOrDate,
      confirmation,
      records: allRecords,
      files: allFiles,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Failed to restore daily cloud backup.');
  }

  // Mirror restored state into live_snapshot & Browser Safety Vault
  await saveLiveCloudSnapshot({ includeFiles: false }).catch(() => {});

  return data as {
    safety_backup: string;
    restored_tables: string[];
    mergedCount: number;
    verification: {
      integrity: string;
      counts: Record<string, number>;
      financialTotals: Record<string, number>;
    };
  };
}

export async function connectGoogleCloudAndSync(): Promise<{
  email: string;
  mergedCount: number;
  cloudRecordCount: number;
}> {
  firestoreQuotaPaused = false;
  await enableFirestoreNetwork();
  const signedIn = await signInWithGoogleCloud();
  const res = await hydrateServerFromCloud({ force: true });
  if (hasAdminApiAuth()) {
    await saveLiveCloudSnapshot({ includeFiles: true });
    await ensureTodayDailyCloudBackup();
  }
  return {
    email: signedIn.email,
    mergedCount: res.mergedCount,
    cloudRecordCount: Math.max(res.cloudRecordCount, status.cloudRecordCount),
  };
}

export async function switchGoogleCloudAccount(): Promise<{
  email: string;
  mergedCount: number;
  syncedCount: number;
}> {
  firestoreQuotaPaused = false;
  await enableFirestoreNetwork();
  await signOutGoogleCloud();
  emit({
    cloudConnected: false,
    cloudUserEmail: null,
    cloudUserUid: null,
    lastDailyBackupDate: null,
  });
  const signedIn = await signInWithGoogleCloud();
  const hydrated = await hydrateServerFromCloud({ force: true });
  let syncedCount = 0;
  if (hasAdminApiAuth()) {
    const pushed = await saveLiveCloudSnapshot({ includeFiles: true });
    syncedCount = pushed.syncedCount;
    await createDailyCloudBackup(`Account Switched Backup (${new Date().toISOString().slice(0, 10)})`).catch(() => {});
  }
  return {
    email: signedIn.email,
    mergedCount: hydrated.mergedCount,
    syncedCount,
  };
}

export async function disconnectGoogleCloud(): Promise<void> {
  await signOutGoogleCloud();
  await disableFirestoreNetwork();
  emit({
    cloudConnected: false,
    cloudUserEmail: null,
    cloudUserUid: null,
    saveState: 'idle',
    saveLabel: 'Local Vault Only',
  });
}

export async function retryFailedCloudSync(): Promise<void> {
  firestoreQuotaPaused = false;
  await enableFirestoreNetwork();
  await saveLiveCloudSnapshot({ includeFiles: true });
}

let authObserverInitialized = false;

/**
 * Observes Firebase Auth readiness and automatically performs a lightweight
 * 1-read check on startup to recover any saved cloud data if the Cloud Run
 * container restarted cleanly.
 */
export function initCloudPersistenceObserver(onHydrated?: (mergedCount: number, source?: string) => void): void {
  if (onHydrated) {
    hydratedCallback = onHydrated;
  }
  if (authObserverInitialized) return;
  authObserverInitialized = true;

  onAuthStateChanged(firebaseAuth, (fbUser) => {
    if (fbUser && fbUser.emailVerified) {
      emit({
        cloudReady: true,
        cloudConnected: true,
        cloudUserEmail: fbUser.email || null,
        cloudUserUid: fbUser.uid,
      });
      if (!initialStartupCheckDone) {
        void hydrateServerFromCloud();
      }
    } else {
      emit({
        cloudReady: true,
        cloudConnected: false,
        cloudUserEmail: null,
        cloudUserUid: null,
      });
    }
  });
}
