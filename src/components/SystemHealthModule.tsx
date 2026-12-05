import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  HardDrive,
  RefreshCw,
  Server,
  ShieldCheck,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api';
import { flushOfflineQueue, getOfflineQueueCount } from '../lib/offlineQueue';
import { formatBytes } from '../lib/exportUtils';
import { InlineAlert, primaryBtnCls, secondaryBtnCls, SectionHeader, StatCell } from './ui';

interface BackupRunRow {
  id: number;
  run_type: string;
  status: 'ok' | 'failed';
  filename: string;
  size_bytes: number;
  details: string;
  created_at: string;
}

interface HealthAlertRow {
  id: number;
  severity: 'info' | 'warning' | 'error';
  category: string;
  message: string;
  details: string;
  created_at: string;
}

interface SystemHealthResponse {
  status: 'healthy' | 'attention';
  checked_at: string;
  database: {
    integrity: string;
    schema_version?: number;
    size_bytes: number;
    wal_size_bytes: number;
    journal_mode: string;
    synchronous: string;
    foreign_keys?: string;
    busy_timeout_ms?: number;
    table_counts: Record<string, number>;
    total_records: number;
  };
  storage: {
    uploads_disk_count: number;
    uploads_bytes: number;
    active_file_records: number;
    missing_on_active_disk: number;
    healable_from_mirror: number;
    backups_count: number;
    backups_bytes: number;
  };
  storage_durability?: {
    data_directory: string;
    custom_persistent_volume_configured: boolean;
    ephemeral_container_warning: boolean;
    drive_headless_configured: boolean;
    live_db_drive_guard: string;
    hosting_recommendation: string;
  };
  backup_protection?: {
    latest_verified_backup_filename: string | null;
    latest_verified_backup_at: string | null;
    latest_verified_backup_sha256: string | null;
    backup_age_hours: number | null;
    recovery_window_hours: number;
    recovery_window_breached: boolean;
    verified_local_manifest_count: number;
    rejected_corrupt_count: number;
    remote_drive_verified_count: number;
    remote_drive_failed_count: number;
    latest_restore_test: BackupRunRow | null;
  };
  backups: {
    hourly_snapshots_count: number;
    hourly_retention_limit: number;
    daily_snapshots_count: number;
    mirrored_uploads_count: number;
    total_uploads_count: number;
    delete_protection_mode: string;
  };
  recent_backup_runs: BackupRunRow[];
  open_alerts: HealthAlertRow[];
  quotas_and_limits: {
    max_single_upload_mb: number;
    cloud_file_sync_limit_mb?: number;
    google_drive_quota_note?: string;
    retention_policy: string;
    billing_and_hosting_note: string;
  };
}

export function SystemHealthModule() {
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [pendingOffline, setPendingOffline] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadHealth() {
    setLoading(true);
    setError('');
    try {
      const [res, queued] = await Promise.all([
        apiFetch<SystemHealthResponse>('/api/admin/system-health'),
        getOfflineQueueCount().catch(() => 0),
      ]);
      setHealth(res);
      setPendingOffline(queued);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load system health report');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadHealth();
  }, []);

  async function handleHealUploads() {
    setBusyAction('heal');
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        restored: number;
        mirrored: number;
        health: SystemHealthResponse;
      }>('/api/admin/system-health/heal-uploads', { method: 'POST' });
      setHealth(res.health);
      setSuccess(
        `Upload storage sync complete: restored ${res.restored} missing active file(s) from mirror and verified ${res.mirrored} mirrored copy(ies).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to heal upload files');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleResolveAlert(id: number) {
    setBusyAction(`alert-${id}`);
    setError('');
    try {
      await apiFetch(`/api/admin/system-health/events/${id}/resolve`, { method: 'POST' });
      setSuccess(`Health alert #${id} marked resolved.`);
      await loadHealth();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to resolve alert');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFlushOffline() {
    setBusyAction('offline');
    setError('');
    try {
      const res = await flushOfflineQueue(getAuthToken);
      const remaining = await getOfflineQueueCount().catch(() => 0);
      setPendingOffline(remaining);
      setSuccess(
        res.synced > 0
          ? `Synced ${res.synced} queued offline change(s). Remaining pending: ${remaining}.`
          : `Offline sync check completed. Pending items: ${remaining}.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to flush offline queue');
    } finally {
      setBusyAction(null);
    }
  }

  const bp = health?.backup_protection;
  const durability = health?.storage_durability;

  return (
    <div className="space-y-6">
      <SectionHeader
        title="System Health, Storage Durability & Long-Term Backup Monitor"
        subtitle="SQLite WAL integrity, verified backup age & recovery-window compliance, Google Drive sync counts, isolated restore tests, and honest storage limits."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {pendingOffline > 0 && (
              <button
                type="button"
                disabled={busyAction === 'offline'}
                onClick={handleFlushOffline}
                className={secondaryBtnCls}
              >
                <WifiOff className="w-4 h-4" />
                {busyAction === 'offline' ? 'Syncing...' : `Sync Offline Queue (${pendingOffline})`}
              </button>
            )}
            <button
              type="button"
              disabled={busyAction === 'heal'}
              onClick={handleHealUploads}
              className={secondaryBtnCls}
            >
              <Wrench className="w-4 h-4" />
              {busyAction === 'heal' ? 'Checking Mirror...' : 'Verify & Heal Uploads'}
            </button>
            <button type="button" disabled={loading} onClick={loadHealth} className={primaryBtnCls}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh Status
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading && !health ? (
        <div className="p-8 text-center text-sm text-slate-500">Checking database integrity and storage health...</div>
      ) : health ? (
        <>
          {/* Overall Status Banner */}
          <div
            className={`rounded-lg border px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 ${
              health.status === 'healthy'
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                : 'bg-amber-50/80 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              {health.status === 'healthy' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0" />
              )}
              <span>
                Overall Persistence Status:{' '}
                {health.status === 'healthy'
                  ? 'Healthy — Database, Uploads & Verified Backup Window OK'
                  : 'Attention Required — Review Alerts / Backup Window Below'}
              </span>
            </div>
            <span className="text-xs font-mono opacity-80">Last checked: {health.checked_at}</span>
          </div>

          {/* Recovery Window Breach Alert */}
          {bp?.recovery_window_breached && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3.5 text-xs text-red-900 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Recovery Window Alert: No Verified Backup Within {bp.recovery_window_hours} Hour(s)
                </div>
                <div className="mt-0.5">
                  {bp.backup_age_hours === null
                    ? 'No verified SQLite backup exists in the manifest yet.'
                    : `Most recent verified backup is ${bp.backup_age_hours} hour(s) old, exceeding the configured ${bp.recovery_window_hours}-hour recovery window.`}{' '}
                  Open <strong>Backup &amp; Audit</strong> to create and verify a new SQLite backup and sync it to private Google Drive.
                </div>
              </div>
            </div>
          )}

          {/* Key Metric Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell
              label="SQLite Integrity & Schema"
              value={`${health.database.integrity.toUpperCase()} · v${health.database.schema_version ?? 12}`}
              subtext={`${health.database.journal_mode} · sync=${health.database.synchronous} · FK=${health.database.foreign_keys ?? 'ON'} · ${formatBytes(health.database.size_bytes)}`}
              tone={health.database.integrity === 'ok' ? 'positive' : 'danger'}
            />
            <StatCell
              label="Most Recent Verified Backup"
              value={
                bp?.backup_age_hours !== null && bp?.backup_age_hours !== undefined
                  ? `${bp.backup_age_hours}h ago`
                  : 'None'
              }
              subtext={
                bp?.latest_verified_backup_filename
                  ? `${bp.latest_verified_backup_filename} (window <= ${bp.recovery_window_hours}h)`
                  : 'Run a verified SQLite backup now'
              }
              tone={bp && !bp.recovery_window_breached ? 'positive' : 'warning'}
            />
            <StatCell
              label="Local vs Google Drive Verified"
              value={`${bp?.verified_local_manifest_count ?? health.storage.backups_count} local / ${bp?.remote_drive_verified_count ?? 0} Drive`}
              subtext={`${formatBytes(health.storage.backups_bytes)} local · ${bp?.rejected_corrupt_count ?? 0} corrupt rejected · ${bp?.remote_drive_failed_count ?? 0} Drive failed`}
              tone={(bp?.remote_drive_failed_count ?? 0) > 0 ? 'warning' : 'positive'}
            />
            <StatCell
              label="Uploaded Document Vault"
              value={`${health.storage.active_file_records} active`}
              subtext={`${formatBytes(health.storage.uploads_bytes)} · ${health.storage.missing_on_active_disk} missing (${health.storage.healable_from_mirror} healable) · Offline queue: ${pendingOffline}`}
              tone={health.storage.missing_on_active_disk === 0 ? 'positive' : 'warning'}
            />
          </div>

          {/* Backup Protection & Latest Restore Test */}
          {bp && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Cloud className="w-4 h-4 text-[#0B4EA2]" />
                Long-Term Backup Verification &amp; Isolated Restore-Test Telemetry
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                  <div className="text-slate-500">Latest Verified Checksum (SHA-256)</div>
                  <div className="font-mono font-semibold text-slate-900 break-all">
                    {bp.latest_verified_backup_sha256 ? bp.latest_verified_backup_sha256.slice(0, 32) + '...' : 'Not recorded'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Timestamp: {bp.latest_verified_backup_at || '—'}
                  </div>
                </div>
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                  <div className="text-slate-500">Latest Isolated Restore Test</div>
                  <div
                    className={`font-semibold ${
                      bp.latest_restore_test?.status === 'ok'
                        ? 'text-emerald-700'
                        : bp.latest_restore_test
                        ? 'text-red-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {bp.latest_restore_test
                      ? `${bp.latest_restore_test.status === 'ok' ? 'PASSED' : 'FAILED'} · ${bp.latest_restore_test.filename || 'snapshot'}`
                      : 'Not tested yet — run Test Restore'}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    {bp.latest_restore_test?.created_at || 'Run inside Backup & Audit'}
                  </div>
                </div>
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                  <div className="text-slate-500">Total Business Records &amp; WAL Buffer</div>
                  <div className="font-mono font-semibold text-slate-900">
                    {health.database.total_records} row(s) · WAL {formatBytes(health.database.wal_size_bytes)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Busy timeout: {health.database.busy_timeout_ms ?? 8000} ms · Multi-user WAL lock protection
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Storage Durability & Architecture Advisory */}
          {durability && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Server className="w-4 h-4 text-[#0B4EA2]" />
                  SQLite Storage Architecture &amp; Disk Durability Advisory
                </h3>
                <span
                  className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded border ${
                    durability.ephemeral_container_warning
                      ? 'bg-amber-50 text-amber-800 border-amber-300'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  }`}
                >
                  {durability.ephemeral_container_warning
                    ? 'EPHEMERAL CONTAINER DISK DETECTED'
                    : durability.custom_persistent_volume_configured
                    ? 'CUSTOM SQLITE_DATA_DIR CONFIGURED'
                    : 'SERVER-LOCAL DISK'}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                  <div className="text-slate-500">Active SQLite Data Directory</div>
                  <div className="font-mono font-semibold text-slate-900 break-all">{durability.data_directory}</div>
                  <div className="text-slate-600 pt-1">{durability.live_db_drive_guard}</div>
                </div>
                <div
                  className={`border rounded-md p-3 space-y-1 ${
                    durability.ephemeral_container_warning
                      ? 'border-amber-300 bg-amber-50/70 text-amber-950'
                      : 'border-slate-200 bg-slate-50/50 text-slate-800'
                  }`}
                >
                  <div className="font-semibold">
                    {durability.ephemeral_container_warning
                      ? 'Important Hosting Limitation Disclosure'
                      : 'Production Durability Guidance'}
                  </div>
                  <div>{durability.hosting_recommendation}</div>
                  <div className="text-[11px] opacity-80 pt-1">
                    Headless Drive OAuth Refresh Token:{' '}
                    <strong>{durability.drive_headless_configured ? 'Configured' : 'Interactive Admin OAuth mode'}</strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Open Health Alerts */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#0B4EA2]" />
                Open System, Backup &amp; Google Drive Alerts ({health.open_alerts.length})
              </h3>
            </div>
            {health.open_alerts.length === 0 ? (
              <div className="text-xs text-emerald-700 bg-emerald-50/60 border border-emerald-200 rounded-md px-3.5 py-2.5">
                No unresolved storage, backup, integrity, or Google Drive alerts.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                {health.open_alerts.map((al) => (
                  <div key={al.id} className="p-3 flex flex-wrap items-start justify-between gap-3 text-xs">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-mono uppercase text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                            al.severity === 'error'
                              ? 'bg-red-100 text-red-800'
                              : al.severity === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {al.severity}
                        </span>
                        <span className="font-mono text-slate-500">{al.category}</span>
                        <span className="font-mono text-slate-400">{al.created_at}</span>
                      </div>
                      <div className="font-medium text-slate-900">{al.message}</div>
                      {al.details && <div className="text-slate-600">{al.details}</div>}
                    </div>
                    <button
                      type="button"
                      disabled={busyAction === `alert-${al.id}`}
                      onClick={() => handleResolveAlert(al.id)}
                      className="text-xs font-medium text-[#0B4EA2] hover:underline shrink-0"
                    >
                      Mark Resolved
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Quotas, Limits & Long-Term Retention Policy */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
              Storage Quotas, Retention Policy &amp; Operational Limits (Honest Disclosure)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                <div className="text-slate-500">Upload Cap &amp; Delete Protection</div>
                <div className="font-semibold text-slate-900">
                  Max single file upload: {health.quotas_and_limits.max_single_upload_mb} MB
                </div>
                <div className="text-slate-600">{health.backups.delete_protection_mode}</div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1">
                <div className="text-slate-500">Google Drive Quota &amp; API Limits</div>
                <div className="text-slate-800">
                  {health.quotas_and_limits.google_drive_quota_note ||
                    'Google Drive storage is subject to Google account storage quotas and API rate limits (not unlimited or lifetime storage).'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-1 md:col-span-2">
                <div className="text-slate-500">Multi-Generation Retention Policy &amp; Hosting Costs</div>
                <div className="text-slate-800">{health.quotas_and_limits.retention_policy}</div>
                <div className="text-slate-600 pt-1">{health.quotas_and_limits.billing_and_hosting_note}</div>
              </div>
            </div>
          </div>

          {/* Recent Backup Runs */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#0B4EA2]" />
                Recent Automated, Manual &amp; Dry-Run Restore Test Logs
              </h3>
              <span className="text-xs font-mono text-slate-500">{health.recent_backup_runs.length} run(s)</span>
            </div>
            {health.recent_backup_runs.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">No backup runs logged yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4">Timestamp</th>
                      <th className="py-2.5 px-4">Type</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Filename</th>
                      <th className="py-2.5 px-4 text-right">Size</th>
                      <th className="py-2.5 px-4">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {health.recent_backup_runs.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{r.created_at}</td>
                        <td className="py-2.5 px-4 font-medium text-slate-800 capitalize">{r.run_type}</td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`font-mono uppercase text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              r.status === 'ok' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800">{r.filename || '—'}</td>
                        <td className="py-2.5 px-4 text-right font-mono">{formatBytes(r.size_bytes)}</td>
                        <td className="py-2.5 px-4 text-slate-600">{r.details || 'Verified'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Per-Table Record Counts */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 mb-3">
              <Database className="w-4 h-4 text-[#0B4EA2]" />
              Live Database Record Counts
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {Object.entries(health.database.table_counts).map(([tbl, count]) => (
                <div key={tbl} className="border border-slate-200 rounded-md px-3 py-2 bg-slate-50/50">
                  <div className="text-[11px] text-slate-500 truncate font-mono">{tbl}</div>
                  <div className="text-base font-mono font-semibold text-slate-900">{count}</div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
