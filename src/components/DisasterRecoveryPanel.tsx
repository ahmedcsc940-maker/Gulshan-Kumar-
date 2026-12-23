import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  KeyRound,
  Pause,
  Play,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { formatBytes } from '../lib/exportUtils';
import {
  disconnectDrDirectFolder,
  getDrDirectFolderState,
  initDrDirectFolderState,
  linkDrPcFolderDirectly,
  resumeDrDirectFolderPermission,
  setDrDirectAutoSyncEnabled,
  subscribeDrDirectCheckpointAck,
  subscribeDrDirectFolderState,
  syncDrDirectFolderNow,
  type DrDirectFolderState,
} from '../lib/drDirectFolderSync';
import {
  connectGoogleDriveBackupAccess,
  connectGoogleDriveWithGis,
  getGoogleDriveAccessToken,
} from '../lib/firebase';
import {
  clearOfflineDriveBufferAfterHddVerified,
  getOfflineDriveBufferClientState,
  refreshOfflineDriveBufferStatus,
  saveOfflineDriveBufferConfig,
  subscribeOfflineDriveBufferState,
  syncOfflineDriveBufferNow,
  type OfflineDriveBufferClientState,
} from '../lib/offlineDriveBuffer';
import { buildPermanentSyncAgentPs1Content, downloadPermanentPcLinkCmdScript } from '../lib/permanentPcLink';
import {
  autoLinkDrOverBridge,
  generateClientPairingToken,
  loadBridgeConfig,
  pingDesktopBridge,
  saveBridgeConfig,
  type BridgeHealthInfo,
} from '../lib/windowsDesktopBridge';
import { InlineAlert, Modal, inputCls, labelCls, primaryBtnCls, secondaryBtnCls } from './ui';

interface DrAgentRow {
  id: number;
  agent_name: string;
  pc_hostname: string;
  token_prefix: string;
  is_active: number;
  primary_drive_label: string;
  secondary_drive_label: string;
  primary_free_bytes: number;
  secondary_free_bytes: number;
  last_seen_at: string | null;
  last_verified_at: string | null;
  last_verified_seq: number;
  last_error: string;
  last_error_at: string | null;
  created_by: string;
  created_at: string;
}

interface DrOverviewResponse {
  ok: boolean;
  health: 'healthy' | 'warning_overdue' | 'offline_queued' | 'storage_low' | 'error' | 'not_configured';
  checked_at: string;
  warnings: string[];
  last_successful_backup_at: string | null;
  backup_age_minutes: number | null;
  latest_checkpoint: {
    id: number;
    checkpoint_key: string;
    seq_id: number;
    db_sha256: string;
    db_size_bytes: number;
    file_count: number;
    verified_files_count: number;
    secondary_verified: number;
    created_at: string;
  } | null;
  queue: {
    pending_count: number;
    oldest_pending_at: string | null;
    pending_age_minutes: number;
    latest_seq_id: number;
    pending_items: Array<{
      seq_id: number;
      change_reason: string;
      http_method: string;
      request_path: string;
      actor_email: string;
      has_file_change: number;
      status: string;
      retry_count: number;
      last_error: string;
      created_at: string;
    }>;
  };
  storage: {
    server_free_bytes: number;
    server_total_bytes: number;
    server_disk_available: boolean;
  };
  agents: DrAgentRow[];
  checkpoints: Array<{
    id: number;
    checkpoint_key: string;
    agent_name?: string;
    pc_hostname?: string;
    seq_id: number;
    db_sha256: string;
    db_size_bytes: number;
    file_count: number;
    verified_files_count: number;
    primary_path: string;
    secondary_path: string;
    secondary_verified: number;
    created_at: string;
  }>;
  recent_errors: Array<{
    id: number;
    agent_name?: string;
    event_type: string;
    severity: string;
    message: string;
    details: string;
    created_at: string;
  }>;
  recent_logs: Array<{
    id: number;
    agent_name?: string;
    event_type: string;
    severity: string;
    message: string;
    details: string;
    created_at: string;
  }>;
  recovery_limits: {
    primary_commit_guarantee: string;
    online_mirror_note: string;
    pc_hard_disk_rpo: string;
    zero_data_loss_disclaimer: string;
  };
}

interface DrDryRunReport {
  ok: boolean;
  checked_at: string;
  db_backup_filename: string;
  db_integrity: string;
  db_sha256: string;
  active_admin_count: number;
  total_rows: number;
  files_checked: number;
  files_verified: number;
  files_missing: string[];
  files_sha_mismatch: string[];
  warnings: string[];
}

interface DrCompleteRestoreReport {
  ok: boolean;
  restored_from: string;
  safety_backup: string;
  restored_tables: string[];
  restored_files_count: number;
  skipped_files: string[];
}

function getHealthBadge(health: DrOverviewResponse['health']) {
  switch (health) {
    case 'healthy':
      return {
        label: 'Healthy & Verified',
        cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'offline_queued':
      return {
        label: 'PC Offline — Changes Queued Safely',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'warning_overdue':
      return {
        label: 'Overdue Warning (> 2 Hours)',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'storage_low':
      return {
        label: 'Storage Low Warning',
        cls: 'bg-red-50 text-red-800 border-red-200',
      };
    case 'error':
      return {
        label: 'Backup Error — Action Needed',
        cls: 'bg-red-50 text-red-800 border-red-200',
      };
    default:
      return {
        label: 'Startup Agent Not Linked Yet',
        cls: 'bg-slate-100 text-slate-700 border-slate-300',
      };
  }
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export const DisasterRecoveryPanel: React.FC<{ onDataRestored?: () => void }> = ({ onDataRestored }) => {
  const [overview, setOverview] = useState<DrOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyAction, setBusyAction] = useState<string>('');

  const [newPcName, setNewPcName] = useState('Office Main Windows PC');
  const [targetDriveFolder, setTargetDriveFolder] = useState('D:\\GK_CMS_Backups');
  const [generatedToken, setGeneratedToken] = useState<string>('');
  const [copiedToken, setCopiedToken] = useState(false);
  const [waitingForAgentId, setWaitingForAgentId] = useState<number | null>(null);
  const [liveBridgeInfo, setLiveBridgeInfo] = useState<BridgeHealthInfo | null>(null);
  const autoLinkedAttemptRef = useRef(false);

  const [dryRunReport, setDryRunReport] = useState<DrDryRunReport | null>(null);
  const [activeLogTab, setActiveLogTab] = useState<'queue' | 'checkpoints' | 'logs'>('queue');

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoreResult, setRestoreResult] = useState<DrCompleteRestoreReport | null>(null);
  const [directState, setDirectState] = useState<DrDirectFolderState>(() => getDrDirectFolderState());
  const [offlineDriveState, setOfflineDriveState] = useState<OfflineDriveBufferClientState>(() =>
    getOfflineDriveBufferClientState()
  );
  const [offlineDriveEmailInput, setOfflineDriveEmailInput] = useState('ahmedcsc940@gmail.com');
  const [enableBufferModalOpen, setEnableBufferModalOpen] = useState(false);
  const [clearBufferModalOpen, setClearBufferModalOpen] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      setError('');
      const res = await apiFetch<DrOverviewResponse>('/api/admin/dr/overview');
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Disaster Recovery status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubState = subscribeDrDirectFolderState(setDirectState);
    const unsubOfflineDrive = subscribeOfflineDriveBufferState((next) => {
      setOfflineDriveState(next);
      if (next.status?.config?.target_email) {
        setOfflineDriveEmailInput(next.status.config.target_email);
      }
    });
    const unsubAck = subscribeDrDirectCheckpointAck(() => {
      void loadOverview();
      void refreshOfflineDriveBufferStatus().catch(() => {});
    });
    void initDrDirectFolderState();
    void refreshOfflineDriveBufferStatus().catch(() => {});
    return () => {
      unsubState();
      unsubOfflineDrive();
      unsubAck();
    };
  }, [loadOverview]);

  useEffect(() => {
    void loadOverview();
    const timer = setInterval(() => {
      void loadOverview();
    }, 25000);
    return () => clearInterval(timer);
  }, [loadOverview]);

  const performLiveAutoLinkOnPc = useCallback(
    async (bridgeInfo: BridgeHealthInfo, silentAuto = false) => {
      const bridgeCfg = loadBridgeConfig();
      if (!bridgeCfg.token) return;
      try {
        if (!silentAuto) {
          setBusyAction('auto_link_pc');
          setError('');
        }
        const label = bridgeInfo.machineName || newPcName.trim() || 'Office Main Windows PC';
        const resolvedFolder = targetDriveFolder.trim() || 'D:\\GK_CMS_Backups';
        const res = await apiFetch<{ ok: boolean; raw_token: string; agent: DrAgentRow }>('/api/admin/dr/agents', {
          method: 'POST',
          body: { agent_name: label, replace_unused: true },
        });
        const ps1Body = buildPermanentSyncAgentPs1Content({
          appOrigin: window.location.origin,
          drToken: res.raw_token,
          bridgeToken: bridgeCfg.token,
          bridgePort: bridgeCfg.port,
          targetFolder: resolvedFolder,
        });
        const ps1Bytes = new TextEncoder().encode(ps1Body);
        let bin = '';
        for (let i = 0; i < ps1Bytes.length; i++) bin += String.fromCharCode(ps1Bytes[i]);
        const agentPs1Base64 = btoa(bin);

        const pushRes = await autoLinkDrOverBridge(bridgeCfg, {
          drToken: res.raw_token,
          appUrl: window.location.origin,
          drPrimaryFolder: resolvedFolder,
          startWithWindows: true,
          agentPs1Base64,
        });

        setWaitingForAgentId(res.agent.id);
        setLiveBridgeInfo((prev) => (prev ? { ...prev, drEnabled: true, drLinked: true } : prev));
        setNotice(
          `Permanently auto-linked Windows PC "${pushRes.pcHostname}" (Folder: ${pushRes.drPrimaryFolder}) — Windows DPAPI encrypted & Startup Service active!`
        );
        await loadOverview();
      } catch (err) {
        if (!silentAuto) {
          setError(err instanceof Error ? err.message : 'Auto-link to running Windows PC failed.');
        }
      } finally {
        if (!silentAuto) setBusyAction('');
      }
    },
    [newPcName, targetDriveFolder, loadOverview]
  );

  // Detect running Windows Desktop Bridge / GK_CMS_Desktop.exe and automatically push permanent DR link when unlinked
  useEffect(() => {
    if (!overview) return;
    const bridgeCfg = loadBridgeConfig();
    if (!bridgeCfg.token) return;
    let cancelled = false;
    void (async () => {
      try {
        const info = await pingDesktopBridge(bridgeCfg);
        if (cancelled || !info.ok) return;
        setLiveBridgeInfo(info);
        const hasVerifiedAgent = overview.agents.some(
          (a) => a.is_active === 1 && (Boolean(a.last_verified_at) || Boolean(a.last_seen_at))
        );
        const alreadyLinkedOnThisPc = Boolean(info.drLinked) && hasVerifiedAgent;
        if (!alreadyLinkedOnThisPc && !autoLinkedAttemptRef.current) {
          autoLinkedAttemptRef.current = true;
          await performLiveAutoLinkOnPc(info, true);
        }
      } catch {
        // Local bridge not currently reachable in this browser tab
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [overview, performLiveAutoLinkOnPc]);

  useEffect(() => {
    if (waitingForAgentId === null) return;
    let cancelled = false;
    let polls = 0;
    const timer = setInterval(async () => {
      if (cancelled) return;
      polls += 1;
      if (polls > 48) {
        setWaitingForAgentId(null);
        return;
      }
      try {
        const res = await apiFetch<DrOverviewResponse>('/api/admin/dr/overview');
        if (cancelled) return;
        setOverview(res);
        const linked = res.agents.find((a) => a.id === waitingForAgentId);
        if (linked && (linked.last_verified_at || linked.last_seen_at)) {
          setWaitingForAgentId(null);
          setNotice(
            `Permanent link verified! "${linked.pc_hostname || linked.agent_name}" synced and stored securely on disk (Seq #${linked.last_verified_seq}).`
          );
        }
      } catch {
        // continue polling silently until timeout
      }
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [waitingForAgentId]);

  const handleGenerateToken = async () => {
    try {
      setBusyAction('create_token');
      setError('');
      setNotice('');
      const res = await apiFetch<{ ok: boolean; raw_token: string; agent: DrAgentRow }>('/api/admin/dr/agents', {
        method: 'POST',
        body: { agent_name: newPcName.trim() || 'Office Main Windows PC' },
      });
      setGeneratedToken(res.raw_token);
      setCopiedToken(false);
      setNotice(
        `Created revocable DR Sync Token for "${res.agent.agent_name}". Copy it now and paste into GK_CMS_Desktop.exe -> Auto-Backup & DR Startup tab.`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create DR sync token.');
    } finally {
      setBusyAction('');
    }
  };

  const handleToggleAgent = async (agent: DrAgentRow) => {
    try {
      setBusyAction(`toggle_${agent.id}`);
      await apiFetch(`/api/admin/dr/agents/${agent.id}/toggle`, {
        method: 'PUT',
        body: { is_active: agent.is_active !== 1 },
      });
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update agent state.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRevokeAgent = async (agent: DrAgentRow) => {
    try {
      setBusyAction(`revoke_${agent.id}`);
      await apiFetch(`/api/admin/dr/agents/${agent.id}`, {
        method: 'DELETE',
      });
      if (directState.agentId === agent.id) {
        await disconnectDrDirectFolder(false);
      }
      setNotice(`Revoked DR sync token for "${agent.agent_name}".`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke DR sync token.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDryRunVerify = async () => {
    try {
      setBusyAction('dry_run');
      setError('');
      setNotice('');
      const report = await apiFetch<DrDryRunReport>('/api/admin/dr/dry-run-verify', {
        method: 'POST',
      });
      setDryRunReport(report);
      setNotice(
        report.ok
          ? `Dry-Run Verification PASSED: ${report.db_backup_filename} (${report.total_rows} rows) and ${report.files_verified}/${report.files_checked} uploaded files verified.`
          : `Verification detected ${report.warnings.length} warning(s) — check details below.`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dry-run verification failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDownloadCompleteBundle = async () => {
    try {
      setBusyAction('bundle');
      setError('');
      const { blob, headers } = await apiFetchBlob('/api/admin/dr/download-bundle');
      const disp = headers.get('content-disposition') || '';
      const m = disp.match(/filename="([^"]+)"/i);
      const filename = m?.[1] || `GK-CMS-Complete-DR-Package-${new Date().toISOString().slice(0, 10)}.zip`;
      triggerBlobDownload(blob, filename);
      setNotice(`Downloaded complete self-contained DR archive (${filename}) containing live database, sanitized config, and all uploaded documents.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download complete DR archive.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDownloadStartupKit = async () => {
    try {
      setBusyAction('win_kit');
      setError('');
      const { blob } = await apiFetchBlob('/api/windows-app/download-exe-kit');
      triggerBlobDownload(blob, 'GK-CMS-Windows-App-EXE-Kit.zip');
      setNotice(
        'Downloaded GK-CMS-Windows-App-EXE-Kit.zip — extract it on Windows, then double-click Install_Windows_Startup_DR.bat (or Build_GK_CMS_EXE.bat).'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Windows Startup DR Kit.');
    } finally {
      setBusyAction('');
    }
  };

  const ensurePairedBridgeConfig = () => {
    const cur = loadBridgeConfig();
    const token = cur.token.trim() || generateClientPairingToken();
    saveBridgeConfig({ port: cur.port, token });
    return { port: cur.port, token };
  };

  const handleDownloadPermanentLinkCmd = async () => {
    try {
      setBusyAction('perm_cmd');
      setError('');
      setNotice('');
      const pcLabel = newPcName.trim() || 'Office Main Windows PC';
      const resolvedFolder = targetDriveFolder.trim() || 'D:\\GK_CMS_Backups';
      const res = await apiFetch<{ ok: boolean; raw_token: string; agent: DrAgentRow }>('/api/admin/dr/agents', {
        method: 'POST',
        body: { agent_name: pcLabel, replace_unused: true },
      });
      const bridgeCfg = ensurePairedBridgeConfig();
      downloadPermanentPcLinkCmdScript({
        appOrigin: window.location.origin,
        drToken: res.raw_token,
        bridgeToken: bridgeCfg.token,
        bridgePort: bridgeCfg.port,
        targetFolder: resolvedFolder,
      });
      setGeneratedToken(res.raw_token);
      setCopiedToken(false);
      setWaitingForAgentId(res.agent.id);
      setNotice(
        `Downloaded GK_CMS_Permanent_PC_Link.cmd targeting "${resolvedFolder}"! Double-click it once on Windows — creates the folder on D: drive, encrypts token with DPAPI, syncs immediately, and runs permanently on Windows Startup.`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate 1-Click Permanent PC Link installer.');
    } finally {
      setBusyAction('');
    }
  };

  const handlePickDirectFolder = async () => {
    try {
      setBusyAction('direct_pick');
      setError('');
      setNotice('');
      const next = await linkDrPcFolderDirectly(newPcName.trim() || 'Office Main Windows PC');
      setNotice(
        `Permanently linked folder "${next.folderName}" (${next.tokenPrefix}) — verified Seq #${next.lastVerifiedSeq} & ${next.verifiedFilesCount}/${next.totalFilesCount} documents with Real-Time Auto-Save active!`
      );
      await loadOverview();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to link PC folder directly.';
      if (!/cancelled/i.test(msg)) {
        setError(msg);
      }
    } finally {
      setBusyAction('');
    }
  };

  const handleResumeDirectFolder = async () => {
    try {
      setBusyAction('direct_resume');
      setError('');
      setNotice('');
      const next = await resumeDrDirectFolderPermission();
      if (next.permissionState === 'granted') {
        setNotice(
          `Resumed real-time auto-save to "${next.folderName}" (verified Seq #${next.lastVerifiedSeq}).`
        );
        await loadOverview();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resume direct folder permission.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSyncDirectNow = async () => {
    try {
      setBusyAction('direct_sync');
      setError('');
      setNotice('');
      const res = await syncDrDirectFolderNow({
        silent: false,
        forceFullCheck: true,
        reason: 'manual_sync',
      });
      if (res.ok) {
        setNotice(
          `Synced & verified Seq #${res.seqId} (${formatBytes(res.dbSizeBytes)}, ${res.verifiedFilesCount}/${res.totalFilesCount} documents) directly into "${directState.folderName}".`
        );
        await loadOverview();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Direct PC folder sync failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDisconnectDirectFolder = async () => {
    try {
      setBusyAction('direct_disconnect');
      setError('');
      await disconnectDrDirectFolder(true);
      setNotice('Unlinked direct PC backup folder and revoked its scoped token.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink direct folder.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDownloadPreLinkedStartupKit = async () => {
    try {
      setBusyAction('linked_kit');
      setError('');
      setNotice('');
      const pcLabel = newPcName.trim() || 'Office Main Windows PC';
      const resolvedFolder = targetDriveFolder.trim() || 'D:\\GK_CMS_Backups';
      const bridgeCfg = ensurePairedBridgeConfig();
      const { blob, headers } = await apiFetchBlob('/api/admin/windows-app/download-linked-dr-kit', {
        method: 'POST',
        body: {
          agent_name: pcLabel,
          primary_folder: resolvedFolder,
          bridge_token: bridgeCfg.token,
        },
      });
      triggerBlobDownload(blob, 'GK-CMS-Windows-DR-Linked-Kit.zip');
      const tokenPrefix = headers.get('X-DR-Token-Prefix') || '';
      setNotice(
        `Downloaded Pre-Linked Windows App + DR Kit for "${pcLabel}"${tokenPrefix ? ` (${tokenPrefix})` : ''}! On Windows: Right-click ZIP -> Extract All, then double-click Install_Windows_Startup_DR.bat.`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create 1-Click Pre-Linked Startup Kit.');
    } finally {
      setBusyAction('');
    }
  };

  const handleConnectOfflineDrive = async () => {
    try {
      setBusyAction('connect_offline_drive');
      setError('');
      setNotice('');
      let conn: { accessToken: string; expiresIn: number; email: string };
      try {
        conn = await connectGoogleDriveBackupAccess();
      } catch (popupErr) {
        const msg = popupErr instanceof Error ? popupErr.message : '';
        if (/unauthorized-domain|operation-not-allowed|popup/i.test(msg)) {
          conn = await connectGoogleDriveWithGis();
        } else {
          throw popupErr;
        }
      }
      const verified = await apiFetch<{
        ok: boolean;
        user_email?: string | null;
      }>('/api/admin/backups/drive/connect', {
        method: 'POST',
        extraHeaders: { 'X-Google-Drive-Token': conn.accessToken },
        body: { expires_in: conn.expiresIn },
      });
      const signedEmail = (verified.user_email || conn.email || '').trim();
      await refreshOfflineDriveBufferStatus();
      setNotice(
        signedEmail
          ? `Connected Google Drive (${signedEmail}). Offline-Only Buffer will keep Drive free whenever PC Hard Disk is online.`
          : 'Connected Google Drive for Offline-Only Hard Disk Buffer.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect Google Drive account.');
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmEnableOfflineBuffer = async () => {
    try {
      setBusyAction('save_offline_drive_cfg');
      setError('');
      setNotice('');
      const cleanEmail = offlineDriveEmailInput.trim().toLowerCase() || 'ahmedcsc940@gmail.com';
      await saveOfflineDriveBufferConfig({
        enabled: true,
        targetEmail: cleanEmail,
        autoClearOnHddSync: true,
        consentConfirmed: true,
      });
      setEnableBufferModalOpen(false);
      setNotice(
        `Offline-Only Drive Safety Buffer enabled for ${cleanEmail}! Drive stays free when PC Hard Disk is online, backs up automatically only while HDD is offline, and auto-frees Drive once synced back to PC Hard Disk.`
      );
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enable Offline Drive Safety Buffer.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDisableOfflineBuffer = async () => {
    try {
      setBusyAction('save_offline_drive_cfg');
      setError('');
      await saveOfflineDriveBufferConfig({
        enabled: false,
        targetEmail: offlineDriveEmailInput.trim().toLowerCase() || 'ahmedcsc940@gmail.com',
        autoClearOnHddSync: false,
      });
      setNotice('Disabled Offline-Only Google Drive Safety Buffer.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disable Offline Drive Safety Buffer.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSyncOfflineBufferNow = async () => {
    try {
      setBusyAction('sync_offline_drive');
      setError('');
      setNotice('');
      if (!getGoogleDriveAccessToken() && !offlineDriveState.status?.drive_connected) {
        await handleConnectOfflineDrive();
      }
      const res = await syncOfflineDriveBufferNow();
      setNotice(res.message);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Offline Drive Buffer sync failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmClearOfflineBuffer = async () => {
    try {
      setBusyAction('clear_offline_drive');
      setError('');
      setNotice('');
      const forceManual = (offlineDriveState.status?.pending_count || 0) === 0 ? false : true;
      const res = await clearOfflineDriveBufferAfterHddVerified({
        confirmed: true,
        forceManual,
      });
      setClearBufferModalOpen(false);
      setNotice(res.message);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear Google Drive Offline Buffer.');
    } finally {
      setBusyAction('');
    }
  };

  const handleCompleteRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreFile) {
      setError('Select a DR .zip package, .db backup, or .db.gkenc backup file first.');
      return;
    }
    if (restoreConfirm.trim() !== 'RESTORE BACKUP') {
      setError('Type RESTORE BACKUP in the confirmation field to proceed.');
      return;
    }
    try {
      setBusyAction('restore');
      setError('');
      setNotice('');
      const formData = new FormData();
      formData.append('confirm', restoreConfirm.trim());
      formData.append('file', restoreFile);
      const res = await apiFetch<DrCompleteRestoreReport>('/api/admin/dr/complete-restore', {
        method: 'POST',
        body: formData,
      });
      setRestoreResult(res);
      setRestoreOpen(false);
      setRestoreFile(null);
      setRestoreConfirm('');
      setNotice(
        `Complete DR Restore succeeded: ${res.restored_tables.length} tables and ${res.restored_files_count} uploaded documents restored cleanly. Safety snapshot saved as ${res.safety_backup}.`
      );
      await loadOverview();
      if (onDataRestored) onDataRestored();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Complete DR restore failed.');
    } finally {
      setBusyAction('');
    }
  };

  const healthMeta = getHealthBadge(overview?.health || 'not_configured');
  const firstAgent = overview?.agents?.[0] || null;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
              Zero-Cost Disaster Recovery &amp; Windows Startup Auto-Sync
            </h3>
            <span className={`px-2.5 py-0.5 text-xs font-semibold rounded border ${healthMeta.cls}`}>
              {healthMeta.label}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Commits every app write durably via SQLite WAL (<span className="font-mono">synchronous=FULL</span>) with a
            persistent backup queue, Windows Startup auto-sync (DPAPI token + ReadOnly versioned archives + Drive #2
            mirror), and complete Database + Uploaded Files recovery.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className={secondaryBtnCls}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleDryRunVerify()}
            disabled={busyAction !== ''}
            className={secondaryBtnCls}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
            {busyAction === 'dry_run' ? 'Verifying...' : 'Verify Integrity'}
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadStartupKit()}
            disabled={busyAction !== ''}
            className={secondaryBtnCls}
          >
            <Download className="w-3.5 h-3.5 text-[#0B4EA2]" />
            {busyAction === 'win_kit' ? 'Preparing...' : 'Windows Startup Kit (.zip)'}
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadCompleteBundle()}
            disabled={busyAction !== ''}
            className={primaryBtnCls}
          >
            <Download className="w-3.5 h-3.5" />
            {busyAction === 'bundle' ? 'Packaging...' : 'Download Full DR Package (.zip)'}
          </button>
          <button
            type="button"
            onClick={() => {
              setRestoreOpen(true);
              setRestoreConfirm('');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Complete Restore (DB + Files)
          </button>
        </div>
      </div>

      {error && <InlineAlert type="error" message={error} />}
      {notice && <InlineAlert type="success" message={notice} />}

      {/* Truthful Overdue / Offline / Disk Warnings */}
      {overview && overview.warnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-md p-3.5 space-y-1.5">
          <div className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            Active Backup &amp; Storage Alerts
          </div>
          <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
            {overview.warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Restore Verification Banner */}
      {restoreResult && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 text-xs text-emerald-900">
          <strong>Last Complete DR Restore:</strong> Restored{' '}
          <span className="font-mono font-semibold">{restoreResult.restored_tables.length}</span> tables &amp;{' '}
          <span className="font-mono font-semibold">{restoreResult.restored_files_count}</span> uploaded files from{' '}
          <span className="font-mono">{restoreResult.restored_from}</span>. Pre-restore safety snapshot:{' '}
          <span className="font-mono">{restoreResult.safety_backup}</span>.
        </div>
      )}

      {/* Key Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50/60">
          <div className="text-slate-500">Last Verified PC Backup</div>
          <div className="mt-1 font-semibold text-slate-900">
            {overview?.last_successful_backup_at
              ? new Date(overview.last_successful_backup_at).toLocaleString('en-IN')
              : 'Not synced to PC yet'}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-500">
            {overview?.latest_checkpoint
              ? `Seq #${overview.latest_checkpoint.seq_id} · ${overview.latest_checkpoint.verified_files_count}/${overview.latest_checkpoint.file_count} docs · ${overview.latest_checkpoint.db_sha256.slice(0, 10)}...`
              : overview?.backup_age_minutes !== null && overview?.backup_age_minutes !== undefined
              ? `${overview.backup_age_minutes} min ago`
              : 'Awaiting first checkpoint'}
          </div>
        </div>

        <div className="border border-slate-200 rounded-md p-3 bg-slate-50/60">
          <div className="text-slate-500">Pending Durable Queue</div>
          <div
            className={`mt-1 font-semibold font-mono ${
              (overview?.queue.pending_count || 0) > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {overview?.queue.pending_count ?? 0} pending op(s) · Latest Seq #{overview?.queue.latest_seq_id ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {(overview?.queue.pending_count || 0) > 0
              ? `Oldest queued ${overview?.queue.pending_age_minutes || 0} min ago (safe in online DB until PC connects)`
              : 'All committed mutations verified on backup storage'}
          </div>
        </div>

        <div className="border border-slate-200 rounded-md p-3 bg-slate-50/60">
          <div className="text-slate-500">Available Storage Space</div>
          <div className="mt-1 font-semibold font-mono text-slate-900">
            Server:{' '}
            {overview?.storage.server_disk_available && overview.storage.server_free_bytes >= 0
              ? formatBytes(overview.storage.server_free_bytes)
              : 'Unknown'}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-600">
            {firstAgent
              ? `PC Drive #1: ${
                  firstAgent.primary_free_bytes >= 0
                    ? formatBytes(firstAgent.primary_free_bytes)
                    : firstAgent.primary_drive_label || 'Direct Folder'
                }${
                  firstAgent.secondary_drive_label
                    ? ` · Drive #2: ${
                        firstAgent.secondary_free_bytes >= 0 ? formatBytes(firstAgent.secondary_free_bytes) : 'Pending'
                      }`
                    : ''
                }`
              : 'PC Drive: Choose PC Folder'}
          </div>
        </div>

        <div className="border border-slate-200 rounded-md p-3 bg-slate-50/60">
          <div className="text-slate-500">Integrity &amp; Dual-Drive Guard</div>
          <div className="mt-1 font-semibold text-slate-900">
            {dryRunReport
              ? `${dryRunReport.ok ? 'Verified OK' : 'Warnings'} (${dryRunReport.files_verified}/${dryRunReport.files_checked} docs)`
              : overview?.latest_checkpoint?.secondary_verified
              ? 'Dual Physical Drives Verified'
              : 'Click Verify Integrity to test'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {dryRunReport
              ? `DB ${dryRunReport.db_integrity} · ${dryRunReport.total_rows} rows · ${dryRunReport.active_admin_count} admin`
              : 'ReadOnly version locks protect prior valid backups'}
          </div>
        </div>
      </div>

      {/* Windows Startup & Direct PC Folder Permanent Linker */}
      <div className="border border-slate-200 rounded-md p-4 bg-slate-50/50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-900 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[#0B4EA2]" />
                Link Office Windows PC (Scoped &amp; Revocable Sync Token)
              </span>
              {directState.linked && !directState.tokenInvalid && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3" />
                  Direct Folder Linked: {directState.folderName}
                </span>
              )}
              {!directState.linked &&
                firstAgent &&
                firstAgent.is_active === 1 &&
                (firstAgent.last_verified_at || firstAgent.last_seen_at) && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                    <CheckCircle2 className="w-3 h-3" />
                    Permanently Auto-Linked ({firstAgent.pc_hostname || firstAgent.agent_name})
                  </span>
                )}
              {liveBridgeInfo && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono rounded bg-blue-50 text-[#0B4EA2] border border-blue-200">
                  PC Online: {liveBridgeInfo.machineName}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Choose your PC backup folder once to permanently link it with a scoped revocable token and real-time
              auto-save on every record &amp; file change—no scripts, passwords, or token copy-paste needed.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newPcName}
              onChange={(e) => setNewPcName(e.target.value)}
              placeholder="PC Label (e.g. Office HDD PC)"
              title="PC Label"
              className="border border-slate-300 rounded-md px-2.5 py-1.5 text-xs bg-white text-slate-900 w-40"
            />
            <input
              type="text"
              value={targetDriveFolder}
              onChange={(e) => setTargetDriveFolder(e.target.value)}
              placeholder="D:\GK_CMS_Backups"
              title="Permanent Windows Drive Folder (default D:\GK_CMS_Backups)"
              className="border border-slate-300 rounded-md px-2.5 py-1.5 text-xs font-mono bg-white text-slate-900 w-44"
            />
            <button
              type="button"
              onClick={() => void handleDownloadPermanentLinkCmd()}
              disabled={busyAction !== ''}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              {busyAction === 'perm_cmd' ? 'Creating Link...' : '1-Click Permanent D:\\ Link (.cmd)'}
            </button>
            <button
              type="button"
              onClick={() => void handlePickDirectFolder()}
              disabled={busyAction !== '' || !directState.supported}
              className={primaryBtnCls}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              {busyAction === 'direct_pick'
                ? 'Linking Folder...'
                : directState.linked
                ? 'Change Browser Folder'
                : 'Choose Folder in D:\\ (Browser)'}
            </button>
            {liveBridgeInfo && (
              <button
                type="button"
                onClick={() => void performLiveAutoLinkOnPc(liveBridgeInfo, false)}
                disabled={busyAction !== ''}
                className={primaryBtnCls}
              >
                <PlugZap className="w-3.5 h-3.5" />
                {busyAction === 'auto_link_pc' ? 'Auto-Linking...' : 'Auto-Link Running PC'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleDownloadPreLinkedStartupKit()}
              disabled={busyAction !== ''}
              className={secondaryBtnCls}
            >
              <Download className="w-3.5 h-3.5 text-[#0B4EA2]" />
              {busyAction === 'linked_kit' ? 'Packaging...' : 'Full EXE Startup Kit (.zip)'}
            </button>
            <button
              type="button"
              onClick={() => void handleGenerateToken()}
              disabled={busyAction !== ''}
              className={secondaryBtnCls}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {busyAction === 'create_token' ? 'Generating...' : 'Token Only'}
            </button>
          </div>
        </div>

        <div className="bg-blue-50/70 border border-blue-200 rounded-md px-3 py-2 text-[11px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>D:\ Drive Permanent Link:</strong> For 100% unattended background auto-save to{' '}
            <span className="font-mono font-semibold text-slate-900">{targetDriveFolder || 'D:\\GK_CMS_Backups'}</span>{' '}
            even after PC reboot or browser close, click <strong>1-Click Permanent D:\ Link (.cmd)</strong> and double-click once on your PC.
            Or if using <strong>Choose Folder in D:\ (Browser)</strong>, open <span className="font-mono">D:</span> and select/create a subfolder (e.g.{' '}
            <span className="font-mono font-semibold">D:\GK_CMS_Backups</span>) because Chrome blocks bare <span className="font-mono">D:\</span> root.
          </span>
        </div>

        {directState.inIframe && !directState.linked && (
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <span>
              <strong>Preview Frame Notice:</strong> Browsers block direct PC folder selection inside an embedded preview
              iframe. Open GK CMS in a full browser tab to click <strong>Choose Folder in D:\ (Browser)</strong>.
            </span>
            <a
              href={typeof window !== 'undefined' ? window.location.href : '/'}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0B4EA2] hover:bg-[#083B7D] text-white font-semibold shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open App in Full Browser Tab
            </a>
          </div>
        )}

        {directState.linked && (
          <div
            className={`rounded-md border p-3.5 text-xs space-y-2 ${
              directState.tokenInvalid || directState.permissionState === 'denied'
                ? 'bg-red-50 border-red-200 text-red-900'
                : directState.permissionState === 'prompt'
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-emerald-50/80 border-emerald-200 text-emerald-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <FolderOpen className="w-4 h-4 shrink-0" />
                <span className="font-semibold">
                  Permanent Folder: <span className="font-mono">{directState.folderName}</span>
                </span>
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-white/80 border border-current/20">
                  {directState.tokenPrefix || 'Scoped Token'}
                </span>
                {directState.permissionState === 'granted' && !directState.tokenInvalid && (
                  <span className="px-2 py-0.5 rounded bg-emerald-700 text-white text-[11px] font-semibold">
                    {directState.syncing
                      ? 'Auto-Saving...'
                      : directState.realtimeStreamConnected
                      ? 'Real-Time Auto-Save · Live'
                      : 'Auto-Save · Armed'}
                  </span>
                )}
                {directState.permissionState === 'prompt' && (
                  <span className="px-2 py-0.5 rounded bg-amber-600 text-white text-[11px] font-semibold">
                    Click Resume After Restart
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {directState.tokenInvalid ? (
                  <button
                    type="button"
                    onClick={() => void handlePickDirectFolder()}
                    disabled={busyAction !== ''}
                    className="px-3 py-1.5 rounded bg-red-700 hover:bg-red-800 text-white font-semibold"
                  >
                    Re-Link PC Folder
                  </button>
                ) : directState.permissionState !== 'granted' ? (
                  <button
                    type="button"
                    onClick={() => void handleResumeDirectFolder()}
                    disabled={busyAction !== ''}
                    className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                  >
                    {busyAction === 'direct_resume' ? 'Resuming...' : 'Resume Auto-Save Permission (1 Click)'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSyncDirectNow()}
                    disabled={busyAction !== '' || directState.syncing}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                  >
                    <RefreshCw className={`w-3 h-3 ${directState.syncing ? 'animate-spin' : ''}`} />
                    {directState.syncing ? 'Syncing...' : 'Sync Folder Now'}
                  </button>
                )}

                <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-white/80 border border-slate-300 text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={directState.autoSyncEnabled}
                    onChange={(e) => void setDrDirectAutoSyncEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Real-Time Auto-Save</span>
                </label>

                <button
                  type="button"
                  onClick={() => void handleDisconnectDirectFolder()}
                  disabled={busyAction !== ''}
                  className="px-2.5 py-1.5 rounded border border-red-300 bg-white text-red-700 hover:bg-red-50 font-medium"
                >
                  Unlink
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono opacity-90">
              <span>
                Last Verified:{' '}
                {directState.lastVerifiedAt
                  ? new Date(directState.lastVerifiedAt).toLocaleString('en-IN')
                  : 'Waiting for first sync'}
              </span>
              <span>Seq #{directState.lastVerifiedSeq}</span>
              <span>
                Docs: {directState.verifiedFilesCount}/{directState.totalFilesCount}
              </span>
              {directState.lastDbSizeBytes > 0 && <span>DB: {formatBytes(directState.lastDbSizeBytes)}</span>}
              {directState.lastDbSha256 && <span>SHA-256: {directState.lastDbSha256.slice(0, 12)}...</span>}
            </div>
            {directState.lastError && <div className="text-[11px] font-medium text-red-700">{directState.lastError}</div>}
          </div>
        )}

        {waitingForAgentId !== null && (
          <div className="bg-blue-50 border border-blue-200 rounded-md p-3 text-xs text-blue-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              Waiting for <strong>GK_CMS_Permanent_PC_Link.cmd</strong> on your Windows PC — double-click it in Downloads and choose your PC backup folder to link permanently...
            </span>
            <button
              type="button"
              onClick={() => setWaitingForAgentId(null)}
              className="text-blue-700 font-semibold hover:underline"
            >
              Stop Waiting
            </button>
          </div>
        )}

        {generatedToken && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-emerald-900">
                One-Time DR Sync Token (Copy now — only its SHA-256 hash is kept on the server):
              </div>
              <div className="mt-1 font-mono text-xs text-emerald-950 break-all bg-white border border-emerald-200 rounded px-2.5 py-1.5">
                {generatedToken}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(generatedToken);
                setCopiedToken(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedToken ? 'Copied!' : 'Copy Token'}
            </button>
          </div>
        )}

        {overview && overview.agents.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3">PC Name / Host</th>
                  <th className="py-2 px-3">Drives &amp; Free Space</th>
                  <th className="py-2 px-3">Last Seen</th>
                  <th className="py-2 px-3">Last Verified Sync</th>
                  <th className="py-2 px-3">Status / Error</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.agents.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900">{a.agent_name}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {a.pc_hostname || 'Awaiting 1st check-in'} · {a.token_prefix}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-[11px] font-mono text-slate-700">
                      <div>
                        Drive #1: {a.primary_drive_label || 'Not reported'}{' '}
                        {a.primary_free_bytes >= 0 ? `(${formatBytes(a.primary_free_bytes)})` : ''}
                      </div>
                      {a.secondary_drive_label && (
                        <div className="text-emerald-700">
                          Drive #2: {a.secondary_drive_label}{' '}
                          {a.secondary_free_bytes >= 0 ? `(${formatBytes(a.secondary_free_bytes)})` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                      {a.last_seen_at ? new Date(a.last_seen_at).toLocaleString('en-IN') : 'Never'}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-800">
                      {a.last_verified_at
                        ? `${new Date(a.last_verified_at).toLocaleString('en-IN')} (Seq #${a.last_verified_seq})`
                        : 'Pending'}
                    </td>
                    <td className="py-2 px-3 text-[11px]">
                      {a.last_error ? (
                        <span className="text-red-700 font-medium">{a.last_error}</span>
                      ) : a.is_active === 1 ? (
                        <span className="text-emerald-700 font-medium">Active</span>
                      ) : (
                        <span className="text-slate-500">Paused</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleAgent(a)}
                        disabled={busyAction !== ''}
                        className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 font-medium"
                      >
                        {a.is_active === 1 ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                        {a.is_active === 1 ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRevokeAgent(a)}
                        disabled={busyAction !== ''}
                        className="inline-flex items-center gap-1 text-red-700 hover:underline font-medium"
                      >
                        <Trash2 className="w-3 h-3" />
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Offline-Only Google Drive Safety Buffer (ahmedcsc940@gmail.com) */}
      <div className="border border-slate-200 rounded-md p-4 bg-slate-50/50 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold text-slate-900 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5">
                <Cloud className="w-4 h-4 text-[#0B4EA2]" />
                Offline-Only Google Drive Safety Buffer (Auto-Freed When Hard Disk Syncs)
              </span>
              {offlineDriveState.status?.effective_mode === 'idle_hdd_online_drive_free' && (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                  HDD Online · Google Drive Kept 100% Free
                </span>
              )}
              {offlineDriveState.status?.effective_mode === 'buffering_hdd_offline' && (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-amber-100 text-amber-900 border border-amber-200">
                  HDD Offline · Temporary Buffer Active ({offlineDriveState.status.buffer_files_count} file(s))
                </span>
              )}
              {offlineDriveState.status?.effective_mode === 'ready_to_free_drive' && (
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-blue-100 text-[#0B4EA2] border border-blue-200">
                  HDD Verified · Ready to Free {offlineDriveState.status.buffer_files_count} Buffer File(s)
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-600 mt-1">
              All primary backups go to your PC Hard Disk (<span className="font-mono font-semibold">{targetDriveFolder || 'D:\\GK_CMS_Backups'}</span>).
              When your PC Hard Disk is offline and staff/workers register or save records, a temporary encrypted safety copy is kept in{' '}
              <span className="font-mono font-semibold text-slate-900">{offlineDriveEmailInput || 'ahmedcsc940@gmail.com'}</span> Google Drive—and automatically transferred &amp; cleared from Drive once your Hard Disk reconnects and verifies.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="email"
              value={offlineDriveEmailInput}
              onChange={(e) => setOfflineDriveEmailInput(e.target.value)}
              placeholder="ahmedcsc940@gmail.com"
              className="border border-slate-300 rounded-md px-2.5 py-1.5 text-xs font-mono bg-white text-slate-900 w-52"
            />
            <button
              type="button"
              onClick={() => void handleConnectOfflineDrive()}
              disabled={busyAction !== ''}
              className={secondaryBtnCls}
            >
              <Cloud className="w-3.5 h-3.5 text-[#0B4EA2]" />
              {busyAction === 'connect_offline_drive'
                ? 'Connecting...'
                : offlineDriveState.status?.drive_connected
                ? `Drive: ${offlineDriveState.status.connected_email || 'Connected'}`
                : `Connect ${offlineDriveEmailInput || 'ahmedcsc940@gmail.com'}`}
            </button>
            {offlineDriveState.status?.config?.enabled ? (
              <button
                type="button"
                onClick={() => void handleDisableOfflineBuffer()}
                disabled={busyAction !== ''}
                className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
              >
                Turn Off Buffer
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setEnableBufferModalOpen(true)}
                disabled={busyAction !== ''}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Enable Offline-Only Drive Buffer
              </button>
            )}
          </div>
        </div>

        {offlineDriveState.status && (
          <div className="bg-white border border-slate-200 rounded p-3 text-[11px] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-700 font-mono">
              <span>
                Drive Status:{' '}
                <strong className={offlineDriveState.status.drive_connected ? 'text-emerald-700' : 'text-amber-700'}>
                  {offlineDriveState.status.drive_connected
                    ? offlineDriveState.status.connected_email || 'Connected'
                    : 'Not signed in'}
                </strong>
              </span>
              {offlineDriveState.status.drive_connected && !offlineDriveState.status.email_matches_target && (
                <span className="text-red-700 font-semibold">
                  Expected {offlineDriveState.status.config.target_email}
                </span>
              )}
              <span>
                Offline Buffer Files:{' '}
                <strong>
                  {offlineDriveState.status.buffer_files_count} ({formatBytes(offlineDriveState.status.buffer_total_bytes)})
                </strong>
              </span>
              <span>
                PC Hard Disk:{' '}
                <strong className={offlineDriveState.status.hdd_online ? 'text-emerald-700' : 'text-amber-700'}>
                  {offlineDriveState.status.hdd_online ? 'Online' : 'Offline'}
                </strong>
              </span>
              {offlineDriveState.status.config.last_cleared_at && (
                <span>
                  Last Drive Freed: {new Date(offlineDriveState.status.config.last_cleared_at).toLocaleString('en-IN')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSyncOfflineBufferNow()}
                disabled={busyAction !== '' || !offlineDriveState.status.config.enabled}
                className={secondaryBtnCls}
              >
                <RefreshCw className={`w-3 h-3 ${busyAction === 'sync_offline_drive' ? 'animate-spin' : ''}`} />
                {busyAction === 'sync_offline_drive' ? 'Checking...' : 'Check / Buffer Offline Data'}
              </button>
              {offlineDriveState.status.buffer_files_count > 0 && (
                <button
                  type="button"
                  onClick={() => setClearBufferModalOpen(true)}
                  disabled={busyAction !== ''}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#0B4EA2] hover:bg-[#083B7D] text-white font-semibold"
                >
                  <Trash2 className="w-3 h-3" />
                  Free Drive Buffer ({offlineDriveState.status.buffer_files_count})
                </button>
              )}
            </div>
          </div>
        )}

        {offlineDriveState.lastError && (
          <div className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-1.5">
            {offlineDriveState.lastError}
          </div>
        )}
      </div>

      {/* Queue / Checkpoints / Error & Event Logs */}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs">
          <button
            type="button"
            onClick={() => setActiveLogTab('queue')}
            className={`px-3 py-1.5 rounded font-medium ${
              activeLogTab === 'queue' ? 'bg-[#0B4EA2] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Pending Queue ({overview?.queue.pending_count ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveLogTab('checkpoints')}
            className={`px-3 py-1.5 rounded font-medium ${
              activeLogTab === 'checkpoints'
                ? 'bg-[#0B4EA2] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Verified Checkpoints ({overview?.checkpoints.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveLogTab('logs')}
            className={`px-3 py-1.5 rounded font-medium ${
              activeLogTab === 'logs' ? 'bg-[#0B4EA2] text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            Sync &amp; Error Log ({overview?.recent_logs.length ?? 0})
          </button>
        </div>

        <div className="border border-slate-200 rounded-md overflow-x-auto">
          {activeLogTab === 'queue' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3">Seq</th>
                  <th className="py-2 px-3">Operation</th>
                  <th className="py-2 px-3">Actor</th>
                  <th className="py-2 px-3">Retries</th>
                  <th className="py-2 px-3">Queued At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!overview || overview.queue.pending_items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-slate-500">
                      Pending queue is empty — every committed write has been acknowledged by verified backup storage.
                    </td>
                  </tr>
                ) : (
                  overview.queue.pending_items.map((item) => (
                    <tr key={item.seq_id}>
                      <td className="py-2 px-3 font-mono font-semibold text-slate-900">#{item.seq_id}</td>
                      <td className="py-2 px-3 font-mono text-slate-800">
                        {item.http_method} {item.request_path || item.change_reason}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{item.actor_email || 'system'}</td>
                      <td className="py-2 px-3 font-mono text-amber-700">
                        {item.retry_count} {item.last_error ? `(${item.last_error})` : ''}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-500">
                        {new Date(item.created_at).toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeLogTab === 'checkpoints' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3">Seq</th>
                  <th className="py-2 px-3">PC / Host</th>
                  <th className="py-2 px-3">DB SHA-256 &amp; Size</th>
                  <th className="py-2 px-3">Uploaded Files</th>
                  <th className="py-2 px-3">Drive #2 Mirror</th>
                  <th className="py-2 px-3">Verified At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!overview || overview.checkpoints.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 px-3 text-center text-slate-500">
                      No PC Hard Disk checkpoints recorded yet.
                    </td>
                  </tr>
                ) : (
                  overview.checkpoints.map((cp) => (
                    <tr key={cp.id}>
                      <td className="py-2 px-3 font-mono font-semibold text-slate-900">#{cp.seq_id}</td>
                      <td className="py-2 px-3 text-slate-700">
                        {cp.agent_name || cp.pc_hostname || 'Windows PC'}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                        {cp.db_sha256.slice(0, 14)}... ({formatBytes(cp.db_size_bytes)})
                      </td>
                      <td className="py-2 px-3 font-mono text-emerald-700">
                        {cp.verified_files_count} / {cp.file_count} verified
                      </td>
                      <td className="py-2 px-3">
                        {cp.secondary_verified ? (
                          <span className="text-emerald-700 font-medium">Mirrored &amp; Locked</span>
                        ) : (
                          <span className="text-slate-400">Single Drive</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-500">
                        {new Date(cp.created_at).toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeLogTab === 'logs' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <th className="py-2 px-3">Severity</th>
                  <th className="py-2 px-3">Event</th>
                  <th className="py-2 px-3">Message</th>
                  <th className="py-2 px-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!overview || overview.recent_logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 px-3 text-center text-slate-500">
                      No DR events recorded yet.
                    </td>
                  </tr>
                ) : (
                  overview.recent_logs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-3 font-semibold uppercase text-[11px]">
                        <span
                          className={
                            l.severity === 'error'
                              ? 'text-red-700'
                              : l.severity === 'warning'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          }
                        >
                          {l.severity}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600">{l.event_type}</td>
                      <td className="py-2 px-3 text-slate-800">{l.message}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500">
                        {new Date(l.created_at).toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Honest RPO / Recovery Limits Disclosure */}
      {overview?.recovery_limits && (
        <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 text-xs text-slate-700 space-y-1.5">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-[#0B4EA2]" />
            Verified Recovery Limits &amp; Architecture Guarantees
          </div>
          <div>
            <strong>Primary Commit:</strong> {overview.recovery_limits.primary_commit_guarantee}
          </div>
          <div>
            <strong>PC Hard Disk Sync (RPO):</strong> {overview.recovery_limits.pc_hard_disk_rpo}
          </div>
          <div className="text-slate-600">
            <strong>Important Recovery Limit:</strong> {overview.recovery_limits.zero_data_loss_disclaimer}
          </div>
        </div>
      )}

      {/* Complete DB + Files Restore Modal */}
      <Modal
        open={restoreOpen}
        onClose={() => {
          if (busyAction !== 'restore') setRestoreOpen(false);
        }}
        title="Complete Disaster Recovery Restore (Database + Uploaded Documents)"
      >
        <form onSubmit={(e) => void handleCompleteRestore(e)} className="space-y-4 text-xs">
          <div className="bg-amber-50 border border-amber-200 rounded p-3 text-amber-900 space-y-1">
            <div>
              <strong>Safe Atomic Restore:</strong> Supports a Complete DR Bundle (<span className="font-mono">.zip</span>
              ), a verified SQLite snapshot (<span className="font-mono">.db</span>), or an encrypted snapshot (
              <span className="font-mono">.db.gkenc</span>).
            </div>
            <div>
              Before changing live data, the server verifies SHA-256 checksums, SQLite{' '}
              <span className="font-mono">integrity_check</span>, active Admin presence, and automatically saves a
              pre-restore safety snapshot of your current live database.
            </div>
          </div>

          <div>
            <label className={labelCls}>Select DR Package (.zip) or SQLite Backup (.db / .db.gkenc)</label>
            <input
              type="file"
              accept=".zip,.db,.gkenc"
              onChange={(e) => setRestoreFile(e.target.files?.[0] || null)}
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Type RESTORE BACKUP to confirm</label>
            <input
              type="text"
              value={restoreConfirm}
              onChange={(e) => setRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={inputCls}
            />
          </div>

            <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setRestoreOpen(false)}
              disabled={busyAction === 'restore'}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === 'restore' || !restoreFile || restoreConfirm.trim() !== 'RESTORE BACKUP'}
              className={primaryBtnCls}
            >
              {busyAction === 'restore' ? 'Restoring DB & Files...' : 'Verify & Restore Complete Backup'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Explicit Confirmation Modal: Enable Offline-Only Drive Safety Buffer + Auto-Clear */}
      <Modal
        open={enableBufferModalOpen}
        onClose={() => {
          if (busyAction !== 'save_offline_drive_cfg') setEnableBufferModalOpen(false);
        }}
        title="Confirm Offline-Only Google Drive Safety Buffer"
      >
        <div className="space-y-4 text-xs text-slate-700">
          <div className="bg-blue-50 border border-blue-200 rounded p-3 space-y-1.5">
            <div className="font-semibold text-slate-900">How Offline-Only Hard Disk Buffering Works:</div>
            <ul className="list-disc pl-4 space-y-1">
              <li>
                When your PC Hard Disk (<span className="font-mono font-semibold">{targetDriveFolder || 'D:\\GK_CMS_Backups'}</span>) is{' '}
                <strong>online</strong>, nothing is added to Google Drive—your Drive stays 100% free.
              </li>
              <li>
                When your PC Hard Disk is <strong>offline</strong>, new staff/worker registrations and records are temporarily backed up to{' '}
                <span className="font-mono font-semibold">{offlineDriveEmailInput || 'ahmedcsc940@gmail.com'}</span> inside{' '}
                <span className="font-mono">Offline Buffer (Auto-Cleared on HDD Sync)</span>.
              </li>
              <li>
                <strong>Automatic Drive Cleanup Consent:</strong> Once your PC Hard Disk comes back online and verifies SHA-256 sync (
                <span className="font-mono">pending_count = 0</span>), GK CMS will automatically delete the temporary files inside{' '}
                <span className="font-mono">Offline Buffer (Auto-Cleared on HDD Sync)</span> so Google Drive stays free.
              </li>
            </ul>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEnableBufferModalOpen(false)}
              disabled={busyAction === 'save_offline_drive_cfg'}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmEnableOfflineBuffer()}
              disabled={busyAction === 'save_offline_drive_cfg'}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-emerald-700 hover:bg-emerald-800 text-white"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {busyAction === 'save_offline_drive_cfg' ? 'Enabling...' : 'Confirm & Enable Auto-Clear Buffer'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Explicit Confirmation Modal: Clear Temporary Google Drive Offline Buffer */}
      <Modal
        open={clearBufferModalOpen}
        onClose={() => {
          if (busyAction !== 'clear_offline_drive') setClearBufferModalOpen(false);
        }}
        title="Confirm Freeing Temporary Google Drive Offline Buffer"
      >
        <div className="space-y-4 text-xs text-slate-700">
          <div className="bg-amber-50 border border-amber-200 rounded p-3 space-y-1.5 text-amber-950">
            <div>
              This will permanently delete{' '}
              <strong>{offlineDriveState.status?.buffer_files_count ?? 0}</strong> temporary buffer file(s) (
              {formatBytes(offlineDriveState.status?.buffer_total_bytes ?? 0)}) from{' '}
              <span className="font-mono font-semibold">
                {offlineDriveState.status?.connected_email || offlineDriveEmailInput || 'ahmedcsc940@gmail.com'}
              </span>
              &apos;s <span className="font-mono">Offline Buffer (Auto-Cleared on HDD Sync)</span> folder.
            </div>
            {(offlineDriveState.status?.pending_count || 0) > 0 && (
              <div className="text-red-700 font-semibold">
                Warning: {offlineDriveState.status?.pending_count} change(s) have not yet confirmed a verified PC Hard Disk checkpoint. Sync your Hard Disk folder first if possible.
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setClearBufferModalOpen(false)}
              disabled={busyAction === 'clear_offline_drive'}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmClearOfflineBuffer()}
              disabled={busyAction === 'clear_offline_drive'}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-[#0B4EA2] hover:bg-[#083B7D] text-white"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {busyAction === 'clear_offline_drive' ? 'Freeing Drive...' : 'Confirm & Free Google Drive'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
