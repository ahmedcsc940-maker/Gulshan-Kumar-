import { apiFetch } from './api';
import {
  getDrDirectFolderState,
  subscribeDrDirectCheckpointAck,
  subscribeDrDirectFolderState,
} from './drDirectFolderSync';
import { getGoogleDriveAccessToken } from './firebase';

export interface OfflineDriveBufferItem {
  drive_file_id: string;
  name: string;
  size_bytes: number;
  created_at: string;
  role: string;
  seq_id: number;
}

export interface OfflineDriveBufferConfig {
  enabled: boolean;
  target_email: string;
  auto_clear_on_hdd_sync: boolean;
  consent_confirmed_at: string | null;
  last_buffered_seq: number;
  last_buffered_at: string | null;
  last_cleared_at: string | null;
  last_cleared_count: number;
  pending_drive_cleanup: boolean;
  last_status: string;
  last_error: string;
}

export interface OfflineDriveBufferStatus {
  ok: boolean;
  config: OfflineDriveBufferConfig;
  hdd_online: boolean;
  hdd_offline: boolean;
  pending_count: number;
  latest_seq_id: number;
  last_verified_checkpoint_seq: number;
  last_verified_checkpoint_at: string | null;
  drive_connected: boolean;
  connected_email: string | null;
  email_matches_target: boolean;
  buffer_folder_name: string;
  buffer_files_count: number;
  buffer_total_bytes: number;
  buffer_files: OfflineDriveBufferItem[];
  effective_mode:
    | 'disabled'
    | 'idle_hdd_online_drive_free'
    | 'buffering_hdd_offline'
    | 'ready_to_free_drive'
    | 'drive_disconnected';
}

export interface OfflineDriveBufferClientState {
  loaded: boolean;
  busy: boolean;
  status: OfflineDriveBufferStatus | null;
  lastMessage: string;
  lastError: string;
}

let clientState: OfflineDriveBufferClientState = {
  loaded: false,
  busy: false,
  status: null,
  lastMessage: '',
  lastError: '',
};

const listeners = new Set<(next: OfflineDriveBufferClientState) => void>();
let observerStopFn: (() => void) | null = null;
let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightCycle: Promise<void> | null = null;

function emit(patch: Partial<OfflineDriveBufferClientState>): void {
  clientState = { ...clientState, ...patch };
  for (const l of listeners) {
    try {
      l(clientState);
    } catch {
      // isolate subscriber errors
    }
  }
}

export function getOfflineDriveBufferClientState(): OfflineDriveBufferClientState {
  return clientState;
}

export function subscribeOfflineDriveBufferState(
  listener: (next: OfflineDriveBufferClientState) => void
): () => void {
  listeners.add(listener);
  listener(clientState);
  return () => {
    listeners.delete(listener);
  };
}

function buildDriveHeaders(): Record<string, string> {
  const token = getGoogleDriveAccessToken();
  return token ? { 'X-Google-Drive-Token': token } : {};
}

export function isLocalBrowserHddWritable(): boolean {
  const dr = getDrDirectFolderState();
  return Boolean(
    dr.linked &&
      dr.autoSyncEnabled &&
      dr.permissionState === 'granted' &&
      !dr.tokenInvalid &&
      !dr.lastError
  );
}

export async function refreshOfflineDriveBufferStatus(): Promise<OfflineDriveBufferStatus> {
  const localWritable = isLocalBrowserHddWritable();
  const qs = localWritable ? '?hdd_online=1' : '';
  const res = await apiFetch<OfflineDriveBufferStatus>(`/api/admin/dr/offline-buffer/status${qs}`, {
    extraHeaders: buildDriveHeaders(),
  });
  emit({
    loaded: true,
    status: res,
    lastError: res.config?.last_error || '',
  });
  return res;
}

export async function saveOfflineDriveBufferConfig(opts: {
  enabled: boolean;
  targetEmail: string;
  autoClearOnHddSync: boolean;
  consentConfirmed?: boolean;
}): Promise<OfflineDriveBufferConfig> {
  emit({ busy: true, lastError: '' });
  try {
    const res = await apiFetch<{ ok: boolean; config: OfflineDriveBufferConfig }>(
      '/api/admin/dr/offline-buffer/config',
      {
        method: 'PUT',
        body: {
          enabled: opts.enabled,
          target_email: opts.targetEmail.trim().toLowerCase() || 'ahmedcsc940@gmail.com',
          auto_clear_on_hdd_sync: opts.autoClearOnHddSync,
          consent_confirmed: Boolean(opts.consentConfirmed),
        },
      }
    );
    await evaluateOfflineBufferLifecycle('config_updated');
    return res.config;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save Offline Drive Buffer config.';
    emit({ lastError: msg });
    throw err;
  } finally {
    emit({ busy: false });
  }
}

export async function syncOfflineDriveBufferNow(opts?: {
  allowAnyAccount?: boolean;
}): Promise<{ ok: boolean; mode: string; message: string }> {
  emit({ busy: true, lastError: '' });
  try {
    const localWritable = isLocalBrowserHddWritable();
    const res = await apiFetch<{ ok: boolean; mode: string; message: string }>(
      '/api/admin/dr/offline-buffer/sync-when-offline',
      {
        method: 'POST',
        extraHeaders: buildDriveHeaders(),
        body: {
          hdd_online: localWritable ? true : undefined,
          allow_any_account: Boolean(opts?.allowAnyAccount),
        },
      }
    );
    emit({ lastMessage: res.message, lastError: res.ok ? '' : res.message });
    await refreshOfflineDriveBufferStatus().catch(() => {});
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Offline Drive Buffer sync failed.';
    emit({ lastError: msg });
    throw err;
  } finally {
    emit({ busy: false });
  }
}

export async function clearOfflineDriveBufferAfterHddVerified(opts?: {
  confirmed: boolean;
  forceManual?: boolean;
}): Promise<{ ok: boolean; deleted_count: number; freed_bytes: number; message: string }> {
  emit({ busy: true, lastError: '' });
  try {
    const res = await apiFetch<{ ok: boolean; deleted_count: number; freed_bytes: number; message: string }>(
      '/api/admin/dr/offline-buffer/clear-after-hdd-sync',
      {
        method: 'POST',
        extraHeaders: buildDriveHeaders(),
        body: {
          confirmed: Boolean(opts?.confirmed),
          force_manual: Boolean(opts?.forceManual),
        },
      }
    );
    emit({ lastMessage: res.message, lastError: '' });
    await refreshOfflineDriveBufferStatus().catch(() => {});
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to free Google Drive Offline Buffer.';
    emit({ lastError: msg });
    throw err;
  } finally {
    emit({ busy: false });
  }
}

export async function evaluateOfflineBufferLifecycle(_reason = 'periodic'): Promise<void> {
  if (inFlightCycle) return inFlightCycle;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  inFlightCycle = (async () => {
    try {
      const status = await refreshOfflineDriveBufferStatus();
      if (!status.config.enabled) return;

      // Case 1: PC Hard Disk is online & verified (pending_count === 0) and temporary Drive buffer has files -> auto-free Drive!
      if (
        status.hdd_online &&
        status.pending_count === 0 &&
        status.buffer_files_count > 0 &&
        status.config.auto_clear_on_hdd_sync &&
        status.drive_connected &&
        status.email_matches_target
      ) {
        await clearOfflineDriveBufferAfterHddVerified({ confirmed: true, forceManual: false });
        return;
      }

      // Case 2: PC Hard Disk is offline AND there are unsynced changes -> temporarily buffer to ahmedcsc940@gmail.com Drive
      if (
        status.hdd_offline &&
        status.pending_count > 0 &&
        status.drive_connected &&
        status.email_matches_target &&
        status.latest_seq_id > status.config.last_buffered_seq
      ) {
        await syncOfflineDriveBufferNow();
      }
    } catch {
      // Keep non-fatal; server SQLite + Cloud SQL retain all changes safely
    }
  })().finally(() => {
    inFlightCycle = null;
  });

  return inFlightCycle;
}

export function triggerOfflineDriveBufferCheck(delayMs = 2500): void {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    void evaluateOfflineBufferLifecycle('mutation_or_ack');
  }, delayMs);
}

export function startOfflineDriveBufferObserver(): () => void {
  if (observerStopFn) return observerStopFn;

  void evaluateOfflineBufferLifecycle('observer_start');

  const unsubAck = subscribeDrDirectCheckpointAck(() => {
    // PC Hard Disk just verified a checkpoint — check immediately to free temporary Drive buffer!
    triggerOfflineDriveBufferCheck(800);
  });

  let prevWritable = isLocalBrowserHddWritable();
  const unsubDrState = subscribeDrDirectFolderState(() => {
    const nextWritable = isLocalBrowserHddWritable();
    if (nextWritable !== prevWritable) {
      prevWritable = nextWritable;
      triggerOfflineDriveBufferCheck(1200);
    }
  });

  const onMutationCommitted = () => {
    triggerOfflineDriveBufferCheck(3500);
  };
  const onOnline = () => {
    triggerOfflineDriveBufferCheck(1500);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('gk-server-mutation-committed', onMutationCommitted);
    window.addEventListener('online', onOnline);
  }

  const intervalId = setInterval(() => {
    void evaluateOfflineBufferLifecycle('periodic_30s');
  }, 30_000);

  const stop = () => {
    unsubAck();
    unsubDrState();
    clearInterval(intervalId);
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('gk-server-mutation-committed', onMutationCommitted);
      window.removeEventListener('online', onOnline);
    }
    observerStopFn = null;
  };

  observerStopFn = stop;
  return stop;
}

export function stopOfflineDriveBufferObserver(): void {
  if (observerStopFn) {
    observerStopFn();
  }
}
