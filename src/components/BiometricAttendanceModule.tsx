import React, { useEffect, useState } from 'react';
import {
  Fingerprint,
  RefreshCw,
  PlugZap,
  ShieldAlert,
  CheckCircle2,
  XCircle,
  Clock,
  Upload,
  Link2,
  Trash2,
  FileSpreadsheet,
  Sliders,
  History,
  AlertTriangle,
  Send,
  Info,
  Calendar,
  Pencil,
  UserPlus,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api';
import { PunchingMachineWorkersPanel } from './PunchingMachineWorkersPanel';
import {
  AdminManualPunchModal,
  MissingPunchesQueuePanel,
  type AdminPunchTarget,
  type ManualPunchBadgeItem,
} from './AdminManualPunchModal';
import {
  SectionHeader,
  StatCell,
  StatusText,
  InlineAlert,
  Modal,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
  dangerBtnCls,
} from './ui';

interface BiometricConfig {
  device_model: string;
  device_number: string;
  device_location: string;
  device_serial: string;
  local_ip: string;
  local_port: number;
  provider: string;
  api_base_url: string;
  api_endpoint: 'DownloadPunchData' | 'DownloadInOutPunchData';
  corporate_id: string;
  api_username: string;
  has_api_password: boolean;
  credentials_complete: boolean;
  missing_credentials: string[];
  saved_permanently?: boolean;
  credentials_source?: 'database' | 'server_env' | 'none';
  auth_append_true: number;
  auto_sync_enabled: number;
  sync_interval_minutes: number;
  connection_status: 'not_configured' | 'connected' | 'error';
  last_tested_at: string;
  last_sync_at: string;
  last_error: string;
  shift_start: string;
  shift_end: string;
  is_overnight_shift: number;
  grace_minutes: number;
  punch_cooldown_minutes?: number;
  half_day_hours: number;
  full_day_hours: number;
  overtime_after_hours: number;
  missing_punch_rule: 'half_day' | 'present_review' | 'absent_review';
  post_approval_status: 'Draft' | 'Submitted';
}

interface BiometricStats {
  mapped_employees: number;
  total_raw_punches: number;
  unmapped_emp_codes: number;
  biometric_attendance_rows: number;
}

interface SyncLogRow {
  id: number;
  sync_type: string;
  status: string;
  from_date: string;
  to_date: string;
  fetched_count: number;
  inserted_punches: number;
  duplicate_punches: number;
  calculated_days: number;
  posted_attendance: number;
  skipped_approved: number;
  unmapped_emp_codes: string[];
  error_message: string;
  http_status: number | null;
  triggered_by_name: string;
  started_at: string;
  completed_at: string;
}

interface MappingRow {
  id: number;
  device_emp_code: string;
  device_emp_name: string;
  original_machine_name?: string;
  raw_punch_count?: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  work_type: string;
  worker_active: number;
  location_name: string;
  work_order_number: string;
  notes: string;
}

interface WorkerIdentityAuditRow {
  id: number;
  event_type: 'RENAME_WORKER' | 'MAP_MACHINE_WORKER' | 'REMAP_MACHINE_WORKER' | 'UNMAP_MACHINE_WORKER';
  worker_id: number | null;
  staff_code: string;
  device_emp_code: string;
  original_machine_name: string;
  old_worker_name: string;
  new_worker_name: string;
  old_worker_id: number | null;
  new_worker_id: number | null;
  remarks: string;
  changed_by_name: string;
  changed_at: string;
}

interface WorkerOpt {
  id: number;
  name: string;
  staff_code: string;
  work_type: string;
  is_active: number;
  location_name: string;
  work_order_number: string;
}

interface UnmappedEmpCode {
  device_emp_code: string;
  sample_name: string;
  punch_count: number;
  first_date: string;
  last_date: string;
}

interface CalculatedRow {
  attendance_date: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  location_name: string;
  work_order_number: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  late_minutes: number;
  status: 'Present' | 'Half-Day' | 'Absent';
  missing_punch: boolean;
  is_overnight: boolean;
  note: string;
  existing_approval_status: string;
  manual_punch_count?: number;
  manual_punches?: ManualPunchBadgeItem[];
}

interface RawPunchRow {
  id: number;
  source_tx_id: string;
  source_type: string;
  device_serial: string;
  device_emp_code: string;
  device_emp_name: string;
  resolved_worker_id: number | null;
  worker_name: string | null;
  staff_code: string | null;
  location_name: string | null;
  work_order_number: string | null;
  punch_timestamp: string;
  punch_date: string;
  punch_time: string;
  punch_direction: string;
  is_manual_punch?: number;
  manual_punch_id?: number | null;
  manual_reason?: string;
  manual_created_by_name?: string;
}

const todayIso = () => new Date().toISOString().slice(0, 10);
const daysAgoIso = (days: number) => {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return dt.toISOString().slice(0, 10);
};

function fmtDateTime(iso: string): string {
  if (!iso) return 'Never';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BiometricAttendanceModule({
  onNavigate,
}: {
  onNavigate?: (moduleId: string) => void;
}) {
  const [tab, setTab] = useState<'connection' | 'rules' | 'mapping' | 'machine-manpower' | 'missing-punches' | 'records' | 'import-logs'>('connection');
  const [recordSubTab, setRecordSubTab] = useState<'calculated' | 'raw'>('calculated');
  const [adminPunchOpen, setAdminPunchOpen] = useState(false);
  const [adminPunchTarget, setAdminPunchTarget] = useState<AdminPunchTarget | null>(null);

  const [config, setConfig] = useState<BiometricConfig | null>(null);
  const [stats, setStats] = useState<BiometricStats>({
    mapped_employees: 0,
    total_raw_punches: 0,
    unmapped_emp_codes: 0,
    biometric_attendance_rows: 0,
  });
  const [syncLogs, setSyncLogs] = useState<SyncLogRow[]>([]);
  const [architectureNotice, setArchitectureNotice] = useState('');

  // Form states for Connection & Rules
  const [deviceModel, setDeviceModel] = useState('ZK902');
  const [deviceNumber, setDeviceNumber] = useState('1');
  const [deviceLocation, setDeviceLocation] = useState('Default');
  const [deviceSerial, setDeviceSerial] = useState('A250903816');
  const [localIp, setLocalIp] = useState('192.168.001.224');
  const [localPort, setLocalPort] = useState('5005');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://api.etimeoffice.com/api');
  const [apiEndpoint, setApiEndpoint] = useState<'DownloadPunchData' | 'DownloadInOutPunchData'>('DownloadPunchData');
  const [corporateId, setCorporateId] = useState('');
  const [apiUsername, setApiUsername] = useState('');
  const [apiPassword, setApiPassword] = useState('');
  const [authAppendTrue, setAuthAppendTrue] = useState(true);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState('60');

  // Shift rules state
  const [shiftStart, setShiftStart] = useState('09:00');
  const [shiftEnd, setShiftEnd] = useState('18:00');
  const [isOvernightShift, setIsOvernightShift] = useState(false);
  const [graceMinutes, setGraceMinutes] = useState('15');
  const [punchCooldownMinutes, setPunchCooldownMinutes] = useState('30');
  const [halfDayHours, setHalfDayHours] = useState('4');
  const [fullDayHours, setFullDayHours] = useState('7.5');
  const [overtimeAfterHours, setOvertimeAfterHours] = useState('8');
  const [missingPunchRule, setMissingPunchRule] = useState<'half_day' | 'present_review' | 'absent_review'>('half_day');
  const [postApprovalStatus, setPostApprovalStatus] = useState<'Draft' | 'Submitted'>('Draft');

  // Sync & view date range
  const [fromDate, setFromDate] = useState(daysAgoIso(6));
  const [toDate, setToDate] = useState(todayIso());
  const [postOnSync, setPostOnSync] = useState(true);

  // Mapping state
  const [mappings, setMappings] = useState<MappingRow[]>([]);
  const [workers, setWorkers] = useState<WorkerOpt[]>([]);
  const [unmappedCodes, setUnmappedCodes] = useState<UnmappedEmpCode[]>([]);
  const [newEmpCode, setNewEmpCode] = useState('');
  const [newEmpName, setNewEmpName] = useState('');
  const [newWorkerId, setNewWorkerId] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [quickAssignWorker, setQuickAssignWorker] = useState<Record<string, string>>({});
  const [identityAudit, setIdentityAudit] = useState<WorkerIdentityAuditRow[]>([]);
  const [remapTargetEmp, setRemapTargetEmp] = useState<string | null>(null);
  const [remapWorkerId, setRemapWorkerId] = useState('');
  const [renameTarget, setRenameTarget] = useState<{
    worker_id: number;
    worker_name: string;
    staff_code: string;
    device_emp_code: string;
    original_machine_name: string;
  } | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameRemarks, setRenameRemarks] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  // Records state
  const [calculatedRows, setCalculatedRows] = useState<CalculatedRow[]>([]);
  const [rawPunches, setRawPunches] = useState<RawPunchRow[]>([]);

  // Import file fallback state
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPostToAtt, setImportPostToAtt] = useState(true);
  const [importResult, setImportResult] = useState<Record<string, unknown> | null>(null);

  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const [postingCalc, setPostingCalc] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  function hydrateFormFromConfig(c: BiometricConfig) {
    setDeviceModel(c.device_model || 'ZK902');
    setDeviceNumber(c.device_number || '1');
    setDeviceLocation(c.device_location || 'Default');
    setDeviceSerial(c.device_serial || 'A250903816');
    setLocalIp(c.local_ip || '192.168.001.224');
    setLocalPort(String(c.local_port || 5005));
    setApiBaseUrl(c.api_base_url || 'https://api.etimeoffice.com/api');
    setApiEndpoint(c.api_endpoint || 'DownloadPunchData');
    setCorporateId(c.corporate_id || '');
    setApiUsername(c.api_username || '');
    setApiPassword('');
    setAuthAppendTrue(Boolean(c.auth_append_true));
    setAutoSyncEnabled(Boolean(c.auto_sync_enabled));
    setSyncIntervalMinutes(String(c.sync_interval_minutes || 60));
    setShiftStart(c.shift_start || '09:00');
    setShiftEnd(c.shift_end || '18:00');
    setIsOvernightShift(Boolean(c.is_overnight_shift));
    setGraceMinutes(String(c.grace_minutes ?? 15));
    setPunchCooldownMinutes(String(c.punch_cooldown_minutes ?? 30));
    setHalfDayHours(String(c.half_day_hours ?? 4));
    setFullDayHours(String(c.full_day_hours ?? 7.5));
    setOvertimeAfterHours(String(c.overtime_after_hours ?? 8));
    setMissingPunchRule(c.missing_punch_rule || 'half_day');
    setPostApprovalStatus(c.post_approval_status || 'Draft');
  }

  async function loadOverview() {
    setLoading(true);
    try {
      const res = await apiFetch<{
        config: BiometricConfig;
        stats: BiometricStats;
        sync_logs: SyncLogRow[];
        architecture_notice: string;
      }>('/api/biometric/config');
      setConfig(res.config);
      hydrateFormFromConfig(res.config);
      setStats(res.stats);
      setSyncLogs(res.sync_logs || []);
      setArchitectureNotice(res.architecture_notice || '');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load biometric configuration');
    } finally {
      setLoading(false);
    }
  }

  async function loadMappings() {
    try {
      const [res, auditRes] = await Promise.all([
        apiFetch<{
          mappings: MappingRow[];
          workers: WorkerOpt[];
          unmapped_codes: UnmappedEmpCode[];
        }>('/api/biometric/mappings'),
        apiFetch<{ logs: WorkerIdentityAuditRow[] }>('/api/worker-identity-audit?limit=100').catch(() => ({ logs: [] })),
      ]);
      setMappings(res.mappings || []);
      setWorkers(res.workers || []);
      setUnmappedCodes(res.unmapped_codes || []);
      setIdentityAudit(auditRes.logs || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load employee mappings');
    }
  }

  async function loadRecords() {
    try {
      const qs = new URLSearchParams({ from_date: fromDate, to_date: toDate }).toString();
      const [calcRes, rawRes] = await Promise.all([
        apiFetch<{ records: CalculatedRow[] }>(`/api/biometric/calculated?${qs}`),
        apiFetch<{ raw_punches: RawPunchRow[] }>(`/api/biometric/raw-punches?${qs}`),
      ]);
      setCalculatedRows(calcRes.records || []);
      setRawPunches(rawRes.raw_punches || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load biometric attendance records');
    }
  }

  useEffect(() => {
    void loadOverview();
    void loadMappings();
  }, []);

  useEffect(() => {
    if (tab === 'records') {
      void loadRecords();
    } else if (tab === 'mapping') {
      void loadMappings();
    }
  }, [tab, fromDate, toDate]);

  async function handleSaveConfig(clearPassword = false, testAfterSave = false) {
    setSavingConfig(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        saved_permanently?: boolean;
        cloud_persisted?: boolean;
        connection_test?: {
          ok: boolean;
          connection_status: string;
          message: string;
        } | null;
        config: BiometricConfig;
      }>('/api/biometric/config', {
        method: 'PUT',
        body: {
          device_model: deviceModel,
          device_number: deviceNumber,
          device_location: deviceLocation,
          device_serial: deviceSerial,
          local_ip: localIp,
          local_port: Number(localPort) || 5005,
          api_base_url: apiBaseUrl,
          api_endpoint: apiEndpoint,
          corporate_id: corporateId,
          api_username: apiUsername,
          api_password: apiPassword || undefined,
          clear_api_password: clearPassword,
          test_after_save: testAfterSave,
          auth_append_true: authAppendTrue,
          auto_sync_enabled: autoSyncEnabled,
          sync_interval_minutes: Number(syncIntervalMinutes) || 60,
          shift_start: shiftStart,
          shift_end: shiftEnd,
          is_overnight_shift: isOvernightShift,
          grace_minutes: Number(graceMinutes) || 0,
          punch_cooldown_minutes:
            punchCooldownMinutes.trim() === '' || Number.isNaN(Number(punchCooldownMinutes))
              ? 30
              : Math.max(0, Math.min(180, Math.round(Number(punchCooldownMinutes)))),
          half_day_hours: Number(halfDayHours) || 4,
          full_day_hours: Number(fullDayHours) || 7.5,
          overtime_after_hours: Number(overtimeAfterHours) || 8,
          missing_punch_rule: missingPunchRule,
          post_approval_status: postApprovalStatus,
        },
      });
      setConfig(res.config);
      hydrateFormFromConfig(res.config);
      if (clearPassword) {
        setSuccess('Saved eTimeOffice API password cleared.');
      } else if (res.connection_test) {
        if (res.connection_test.ok) {
          setSuccess(
            `Saved permanently (no re-login required). ${res.connection_test.message}`
          );
        } else {
          setError(
            `Credentials were saved permanently, but eTimeOffice Cloud API connection test failed: ${res.connection_test.message}`
          );
        }
      } else if (res.saved_permanently) {
        setSuccess(
          'eTimeOffice Corporate ID, API Username, and encrypted API Password saved permanently. You will not need to re-enter them on reload or server restart.'
        );
      } else {
        setSuccess('Biometric device settings and shift calculation rules saved.');
      }
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        connection_status: string;
        message: string;
        config: BiometricConfig;
      }>('/api/biometric/test-connection', { method: 'POST', body: {} });
      setConfig(res.config);
      if (res.ok) {
        setSuccess(res.message);
      } else {
        setError(res.message);
      }
      await loadOverview();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Connection test failed');
    } finally {
      setTestingConn(false);
    }
  }

  async function handleManualSync() {
    setSyncingNow(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        fetched_count?: number;
        inserted_punches?: number;
        duplicate_punches?: number;
        calculated_days?: number;
        posted_attendance?: number;
        skipped_approved?: number;
        unmapped_emp_codes?: string[];
        error?: string;
      }>('/api/biometric/sync', {
        method: 'POST',
        body: {
          from_date: fromDate,
          to_date: toDate,
          post_to_attendance: postOnSync,
        },
      });
      setSuccess(
        `Sync completed (${fromDate} to ${toDate}): ${res.inserted_punches ?? 0} new punches, ${res.duplicate_punches ?? 0} duplicates skipped, ${res.posted_attendance ?? 0} attendance rows posted (${res.skipped_approved ?? 0} already-approved rows preserved).`
      );
      await Promise.all([loadOverview(), loadMappings(), loadRecords()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Manual sync failed');
      await loadOverview();
    } finally {
      setSyncingNow(false);
    }
  }

  async function handleSaveMapping(empCode: string, workerIdVal: string, empNameVal = '', notesVal = '') {
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        device_emp_code: string;
        worker_name: string;
        linked_raw_punches: number;
      }>('/api/biometric/mappings', {
        method: 'POST',
        body: {
          device_emp_code: empCode,
          device_emp_name: empNameVal,
          worker_id: Number(workerIdVal),
          notes: notesVal,
        },
      });
      setSuccess(
        `Mapped eTimeOffice ID "${res.device_emp_code}" → ${res.worker_name} (${res.linked_raw_punches} existing raw punches linked).`
      );
      setNewEmpCode('');
      setNewEmpName('');
      setNewWorkerId('');
      setNewNotes('');
      await Promise.all([loadOverview(), loadMappings()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save employee mapping');
    }
  }

  async function handleDeleteMapping(id: number, empCode: string) {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/biometric/mappings/${id}`, { method: 'DELETE' });
      setSuccess(`Removed mapping for eTimeOffice ID "${empCode}". Existing raw punches and attendance records remain intact.`);
      await Promise.all([loadOverview(), loadMappings()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove mapping');
    }
  }

  function openRenameModal(m: MappingRow) {
    setRenameTarget({
      worker_id: m.worker_id,
      worker_name: m.worker_name,
      staff_code: m.staff_code,
      device_emp_code: m.device_emp_code,
      original_machine_name: m.original_machine_name || m.device_emp_name || '',
    });
    setRenameName(m.worker_name);
    setRenameRemarks('');
  }

  async function handleSubmitRename(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget) return;
    const clean = renameName.trim();
    if (clean.length < 2) {
      setError('Worker name must be at least 2 characters.');
      return;
    }
    setSavingRename(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        unchanged?: boolean;
        worker: { id: number; name: string; old_name: string; original_machine_name: string };
      }>(`/api/workers/${renameTarget.worker_id}/rename`, {
        method: 'PATCH',
        body: { name: clean, remarks: renameRemarks.trim() },
      });
      setSuccess(
        res.unchanged
          ? `Worker name is already "${res.worker.name}".`
          : `Renamed GK CMS worker from "${res.worker.old_name}" to "${res.worker.name}". Worker ID, login account, bank details, wages, attendance history, and original machine name ("${res.worker.original_machine_name || '—'}") were preserved.`
      );
      setRenameTarget(null);
      await Promise.all([loadOverview(), loadMappings()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rename worker');
    } finally {
      setSavingRename(false);
    }
  }

  async function handleRecalculateAndPost() {
    setPostingCalc(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        calculated_days: number;
        posted_attendance: number;
        skipped_approved: number;
        skipped_unmapped: number;
        post_approval_status: string;
      }>('/api/biometric/recalculate-and-post', {
        method: 'POST',
        body: { from_date: fromDate, to_date: toDate },
      });
      setSuccess(
        `Calculated ${res.calculated_days} daily record(s) and posted ${res.posted_attendance} row(s) as "${res.post_approval_status}" into Attendance Register. Preserved ${res.skipped_approved} already-Approved row(s); skipped ${res.skipped_unmapped} unmapped employee day(s).`
      );
      await Promise.all([loadOverview(), loadRecords()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to post calculated attendance');
    } finally {
      setPostingCalc(false);
    }
  }

  async function handleImportFile(e: React.FormEvent) {
    e.preventDefault();
    if (!importFile) {
      setError('Please select an eTimeOffice Excel (.xlsx/.xls) or CSV (.csv) file first.');
      return;
    }
    setImportingFile(true);
    setError('');
    setSuccess('');
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', importFile);
      formData.append('post_to_attendance', importPostToAtt ? 'true' : 'false');
      const token = getAuthToken();
      const resp = await fetch('/api/biometric/import-file', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: formData,
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Import failed');
      }
      setImportResult(data);
      setImportFile(null);
      setSuccess(
        `Imported "${data.filename}": ${data.inserted_punches} new punches saved, ${data.duplicate_punches} duplicates prevented, ${data.posted_attendance} attendance rows posted (${data.skipped_approved} Approved rows protected).`
      );
      await Promise.all([loadOverview(), loadMappings(), loadRecords()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Attendance file import failed');
    } finally {
      setImportingFile(false);
    }
  }

  const connStatusLabel =
    config?.connection_status === 'connected'
      ? 'Connected'
      : config?.connection_status === 'error'
      ? 'Error'
      : config?.credentials_complete
      ? 'Saved (Ready)'
      : 'Not Configured';

  const connStatusTone: 'positive' | 'danger' | 'warning' =
    config?.connection_status === 'connected'
      ? 'positive'
      : config?.connection_status === 'error'
      ? 'danger'
      : 'warning';

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Biometric Attendance Integration — eTimeOffice (ZK902)"
        subtitle="Admin-only eTimeOffice Cloud API sync, explicit employee mapping, shift & overnight rules, and Excel/CSV fallback import."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onNavigate && (
              <>
                <button type="button" onClick={() => onNavigate('wo-attendance-assignment')} className={secondaryBtnCls}>
                  <Link2 className="w-4 h-4 text-[#0B4EA2]" />
                  Manual WO Assignment
                </button>
                <button type="button" onClick={() => onNavigate('attendance-suite')} className={secondaryBtnCls}>
                  <Sliders className="w-4 h-4 text-[#0B4EA2]" />
                  Shift/Policy Master &amp; Reports
                </button>
                <button type="button" onClick={() => onNavigate('attendance')} className={secondaryBtnCls}>
                  <Calendar className="w-4 h-4" />
                  Attendance Register
                </button>
                <button type="button" onClick={() => onNavigate('attendance-approval')} className={primaryBtnCls}>
                  <CheckCircle2 className="w-4 h-4" />
                  Attendance Approval
                </button>
              </>
            )}
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Top KPI strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="eTimeOffice Cloud API Status"
          value={connStatusLabel}
          subtext={config?.last_tested_at ? `Tested: ${fmtDateTime(config.last_tested_at)}` : 'Credentials required for live sync'}
          tone={connStatusTone}
        />
        <StatCell
          label="Last Successful Cloud Sync"
          value={config?.last_sync_at ? fmtDateTime(config.last_sync_at) : 'Never'}
          subtext={config?.auto_sync_enabled ? `Auto-sync every ${config.sync_interval_minutes} min` : 'Auto-sync disabled'}
        />
        <StatCell
          label="Mapped Biometric Employees"
          value={stats.mapped_employees}
          subtext={
            stats.unmapped_emp_codes > 0
              ? `${stats.unmapped_emp_codes} unmapped Empcode(s) waiting`
              : 'All seen Empcodes mapped'
          }
          tone={stats.unmapped_emp_codes > 0 ? 'warning' : 'positive'}
        />
        <StatCell
          label="Stored Raw Punches / Register Rows"
          value={`${stats.total_raw_punches} / ${stats.biometric_attendance_rows}`}
          subtext="Raw punches stored separately from attendance"
        />
      </div>

      {/* Navigation Tabs */}
      <div className="border-b border-slate-200 flex flex-wrap gap-1">
        {[
          { id: 'connection', label: 'eTimeOffice Cloud Sync', icon: <PlugZap className="w-4 h-4" /> },
          { id: 'rules', label: 'Shift & Rules', icon: <Sliders className="w-4 h-4" /> },
          {
            id: 'mapping',
            label: `Employee Mapping${unmappedCodes.length > 0 ? ` (${unmappedCodes.length} Unmapped)` : ''}`,
            icon: <Link2 className="w-4 h-4" />,
          },
          {
            id: 'machine-manpower',
            label: 'Save to Manpower (WO-Wise)',
            icon: <UserPlus className="w-4 h-4" />,
          },
          {
            id: 'missing-punches',
            label: 'Missing Punches (Admin Punch)',
            icon: <Clock className="w-4 h-4" />,
          },
          { id: 'records', label: 'Calculated & Raw Punches', icon: <Fingerprint className="w-4 h-4" /> },
          { id: 'import-logs', label: 'Excel/CSV Fallback & Logs', icon: <FileSpreadsheet className="w-4 h-4" /> },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              tab === t.id
                ? 'border-[#0B4EA2] text-[#0B4EA2]'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'machine-manpower' && (
        <PunchingMachineWorkersPanel
          onChanged={() => {
            void loadOverview();
            void loadMappings();
          }}
        />
      )}

      {tab === 'missing-punches' && (
        <MissingPunchesQueuePanel
          onChanged={() => {
            void loadOverview();
            void loadRecords();
          }}
        />
      )}

      {loading && !config ? (
        <div className="p-10 text-center text-sm text-slate-500">Loading biometric device integration settings...</div>
      ) : null}

      {/* TAB 1: CONNECTION & SYNC */}
      {tab === 'connection' && config && (
        <div className="space-y-5">
          {/* Honest Missing-Credentials / Status Banner */}
          {config.connection_status !== 'connected' && (
            <div
              className={`rounded-lg border p-4 flex items-start gap-3 ${
                config.connection_status === 'error'
                  ? 'bg-red-50/70 border-red-200 text-red-900'
                  : 'bg-amber-50/80 border-amber-200 text-amber-950'
              }`}
            >
              {config.connection_status === 'error' ? (
                <XCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              )}
              <div className="text-sm space-y-1">
                <div className="font-semibold">
                  {config.connection_status === 'error'
                    ? 'eTimeOffice Cloud API Connection Failed'
                    : config.credentials_complete
                    ? 'Credentials Saved Permanently — Click "Test Connection" to Verify Live Sync'
                    : 'Live eTimeOffice Cloud API Sync Not Configured Yet'}
                </div>
                {config.missing_credentials.length > 0 ? (
                  <p className="text-xs leading-relaxed">
                    Missing required eTimeOffice API credentials:{' '}
                    <span className="font-semibold">{config.missing_credentials.join(', ')}</span>. Enter them below once
                    and click <strong>Save Permanently &amp; Connect</strong> — they will stay saved across refreshes and
                    restarts. Or import eTimeOffice Excel/CSV exports in the{' '}
                    <button
                      type="button"
                      onClick={() => setTab('import-logs')}
                      className="underline font-semibold hover:opacity-80"
                    >
                      Excel/CSV Fallback tab
                    </button>
                    .
                  </p>
                ) : null}
                {config.last_error && (
                  <p className="text-xs font-mono bg-white/70 border border-current/15 rounded px-2.5 py-1.5 mt-1">
                    Last status message: {config.last_error}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Cloud vs LAN Architecture Info */}
          <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-4 flex items-start gap-3">
            <Info className="w-5 h-5 text-[#0B4EA2] shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 space-y-1 leading-relaxed">
              <div className="font-semibold text-slate-900">
                Safe Integration Architecture (ZK902 → eTimeOffice Cloud → GK CMS Server)
              </div>
              <p>{architectureNotice}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* ZK902 Hardware Profile */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Biometric Terminal Metadata</h2>
                  <p className="text-xs text-slate-500">Registered Team Office / ZK902 hardware reference</p>
                </div>
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  SN: {deviceSerial}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className={labelCls}>Device Model</label>
                  <input value={deviceModel} onChange={(e) => setDeviceModel(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Device Number</label>
                  <input value={deviceNumber} onChange={(e) => setDeviceNumber(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Device Serial Number</label>
                  <input value={deviceSerial} onChange={(e) => setDeviceSerial(e.target.value)} className={`${inputCls} font-mono`} />
                </div>
                <div>
                  <label className={labelCls}>Device Location</label>
                  <input value={deviceLocation} onChange={(e) => setDeviceLocation(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Local LAN IP (Reference Only)</label>
                  <input value={localIp} onChange={(e) => setLocalIp(e.target.value)} className={`${inputCls} font-mono`} />
                </div>
                <div>
                  <label className={labelCls}>Local LAN Port (Reference Only)</label>
                  <input
                    type="number"
                    value={localPort}
                    onChange={(e) => setLocalPort(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Note: Local LAN IP ({localIp}:{localPort}) is stored for hardware reference only and is never polled directly from the cloud server.
              </p>
            </div>

            {/* eTimeOffice Cloud API Credentials */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">eTimeOffice Cloud API Credentials</h2>
                  <p className="text-xs text-slate-500">
                    Saved permanently &amp; encrypted server-side (AES-256-GCM) — survives reloads &amp; restarts, no repeated login needed
                  </p>
                </div>
                {config.credentials_complete && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {config.credentials_source === 'server_env'
                      ? 'Saved via Server Secrets'
                      : 'Saved Permanently'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2">
                  <label className={labelCls}>Official API Base URL (HTTPS only)</label>
                  <input
                    value={apiBaseUrl}
                    onChange={(e) => setApiBaseUrl(e.target.value)}
                    placeholder="https://api.etimeoffice.com/api"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>eTimeOffice API Endpoint</label>
                  <select
                    value={apiEndpoint}
                    onChange={(e) => setApiEndpoint(e.target.value as 'DownloadPunchData' | 'DownloadInOutPunchData')}
                    className={inputCls}
                  >
                    <option value="DownloadPunchData">DownloadPunchData (Recommended — Raw Timestamps &amp; Total Punches)</option>
                    <option value="DownloadInOutPunchData">DownloadInOutPunchData (Daily First-In / Last-Out Summary)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Corporate ID</label>
                  <input
                    value={corporateId}
                    onChange={(e) => setCorporateId(e.target.value)}
                    placeholder="e.g. GULSHANKUMAR"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>API Username</label>
                  <input
                    value={apiUsername}
                    onChange={(e) => setApiUsername(e.target.value)}
                    placeholder="eTimeOffice API Username"
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>
                    API Password {config.has_api_password ? '(Encrypted password saved — leave blank to keep)' : '(Required)'}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={apiPassword}
                      onChange={(e) => setApiPassword(e.target.value)}
                      placeholder={config.has_api_password ? '•••••••••••• (saved securely)' : 'Enter eTimeOffice API Password'}
                      autoComplete="new-password"
                      className={inputCls}
                    />
                    {config.has_api_password && (
                      <button
                        type="button"
                        onClick={() => handleSaveConfig(true)}
                        disabled={savingConfig}
                        className={dangerBtnCls}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={authAppendTrue}
                    onChange={(e) => setAuthAppendTrue(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Use eTimeOffice v2 Basic Auth (`:true` suffix)
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSyncEnabled}
                    onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Enable Automatic Periodic Sync
                </label>
              </div>

              {autoSyncEnabled && (
                <div>
                  <label className={labelCls}>Auto-Sync Interval</label>
                  <select
                    value={syncIntervalMinutes}
                    onChange={(e) => setSyncIntervalMinutes(e.target.value)}
                    className={inputCls}
                  >
                    <option value="15">Every 15 minutes</option>
                    <option value="30">Every 30 minutes</option>
                    <option value="60">Every 60 minutes (Recommended)</option>
                    <option value="240">Every 4 hours</option>
                    <option value="1440">Once daily (24 hours)</option>
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleSaveConfig(false, true)}
                  disabled={savingConfig || testingConn}
                  className={primaryBtnCls}
                >
                  <PlugZap className="w-4 h-4" />
                  {savingConfig ? 'Saving & Connecting...' : 'Save Permanently & Connect'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveConfig(false, false)}
                  disabled={savingConfig || testingConn}
                  className={secondaryBtnCls}
                >
                  Save Only
                </button>
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testingConn || savingConfig}
                  className={secondaryBtnCls}
                >
                  <RefreshCw className={`w-4 h-4 ${testingConn ? 'animate-spin' : ''}`} />
                  {testingConn ? 'Testing...' : 'Test Connection'}
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Enter Corporate ID, API Username, and API Password once and click <strong>Save Permanently &amp; Connect</strong>. Credentials stay encrypted on the server and persist automatically across sessions, server restarts, and updates.
              </p>
            </div>
          </div>

          {/* Manual Sync Control Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Manual Cloud Synchronization</h2>
                <p className="text-xs text-slate-500">
                  Pull raw punches from eTimeOffice Cloud API for a date range, deduplicate safely, and optionally post calculated attendance for Admin Approval.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className={labelCls}>From Date</label>
                  <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>To Date</label>
                  <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputCls} />
                </div>
                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={syncingNow}
                  className={primaryBtnCls}
                >
                  <RefreshCw className={`w-4 h-4 ${syncingNow ? 'animate-spin' : ''}`} />
                  {syncingNow ? 'Syncing...' : 'Sync Now'}
                </button>
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={postOnSync}
                onChange={(e) => setPostOnSync(e.target.checked)}
                className="rounded border-slate-300"
              />
              Automatically calculate daily attendance and post mapped workers into Attendance Register as{' '}
              <span className="font-semibold">{postApprovalStatus}</span> (existing Approved records are never overwritten)
            </label>
          </div>

          {/* Step-by-step official activation guide */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">How to Enable Official eTimeOffice Cloud API on ZK902 (SN: {deviceSerial})</h3>
            <ol className="list-decimal list-inside text-xs text-slate-600 space-y-1.5 leading-relaxed">
              <li>
                On your <strong>ZK902</strong> device (Menu → Comm → Cloud Server / ADMS Settings), ensure it is connected to internet Wi-Fi/LAN and pushing punches to your <strong>eTimeOffice Cloud</strong> account.
              </li>
              <li>
                Log in to your <strong>Team Office Softech / eTimeOffice Cloud</strong> admin portal and confirm device serial <code className="font-mono bg-slate-100 px-1 rounded">{deviceSerial}</code> is online and uploading punches.
              </li>
              <li>
                Request or enable <strong>REST API Access</strong> from Team Office Softech support / portal to obtain your <strong>Corporate ID</strong>, <strong>API Username</strong>, and <strong>API Password</strong>.
              </li>
              <li>
                Enter those credentials above, click <strong>Save Settings</strong>, and click <strong>Test Connection</strong>. Until API access is active, use the <strong>Excel/CSV Fallback</strong> tab to import eTimeOffice exports directly into the exact same pipeline.
              </li>
            </ol>
          </div>
        </div>
      )}

      {/* TAB 2: SHIFT & ATTENDANCE CALCULATION RULES */}
      {tab === 'rules' && config && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5 max-w-4xl">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Shift Timings, Grace Period &amp; Missing-Punch Rules</h2>
            <p className="text-xs text-slate-500">
              Controls how raw biometric punches are transformed into daily First-In, Last-Out, Late Arrival, Working Hours, Overtime, and Present/Half-Day/Absent status.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Shift Start Time (24h HH:MM)</label>
              <input type="time" value={shiftStart} onChange={(e) => setShiftStart(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Shift End Time (24h HH:MM)</label>
              <input type="time" value={shiftEnd} onChange={(e) => setShiftEnd(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Grace Period (Minutes)</label>
              <input
                type="number"
                min="0"
                max="180"
                value={graceMinutes}
                onChange={(e) => setGraceMinutes(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>

            <div>
              <label className={labelCls}>Half-Day Minimum Hours</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="12"
                value={halfDayHours}
                onChange={(e) => setHalfDayHours(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className={labelCls}>Full-Day Minimum Hours</label>
              <input
                type="number"
                step="0.5"
                min="1"
                max="20"
                value={fullDayHours}
                onChange={(e) => setFullDayHours(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className={labelCls}>Overtime Threshold (Hours)</label>
              <input
                type="number"
                step="0.5"
                min="1"
                max="24"
                value={overtimeAfterHours}
                onChange={(e) => setOvertimeAfterHours(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div>
              <label className={labelCls}>Missing-Punch Rule (Only 1 Punch Recorded)</label>
              <select
                value={missingPunchRule}
                onChange={(e) => setMissingPunchRule(e.target.value as 'half_day' | 'present_review' | 'absent_review')}
                className={inputCls}
              >
                <option value="half_day">Mark Half-Day (uses Half-Day Hours &amp; flags review)</option>
                <option value="present_review">Mark Present (Needs Admin Review)</option>
                <option value="absent_review">Mark Absent (0 hrs — Needs Admin Review)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Approval Status When Posted to Attendance Register</label>
              <select
                value={postApprovalStatus}
                onChange={(e) => setPostApprovalStatus(e.target.value as 'Draft' | 'Submitted')}
                className={inputCls}
              >
                <option value="Draft">Draft (Review in Attendance Register before submitting)</option>
                <option value="Submitted">Submitted (Queue directly in Attendance Approval)</option>
              </select>
            </div>
          </div>

          <div className="p-3.5 rounded-md bg-blue-50/70 border border-blue-200 grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
            <div>
              <label className={labelCls}>Same-Time / Repeat Punch Cooldown (Minutes)</label>
              <input
                type="number"
                min="0"
                max="180"
                value={punchCooldownMinutes}
                onChange={(e) => setPunchCooldownMinutes(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
            <p className="sm:col-span-2 text-xs text-slate-700">
              After a worker&apos;s 1st punch, any duplicate or same-time punch within this window (default <strong>30 minutes</strong>) is ignored in total punch counts, Punch-Out pairing, working hours, dashboard totals, and Selfie Punch. Raw logs stay preserved for audit.
            </p>
          </div>

          <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 space-y-1.5">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={isOvernightShift}
                onChange={(e) => setIsOvernightShift(e.target.checked)}
                className="rounded border-slate-300"
              />
              Enable Overnight Shift Pairing (e.g. 22:00 → 06:00 next morning)
            </label>
            <p className="text-xs text-slate-600 pl-6">
              When enabled (or when Shift End is earlier than Shift Start), early-morning punch-outs are automatically paired with the previous calendar night&apos;s shift start date instead of splitting across two days.
            </p>
          </div>

          <div className="flex justify-end pt-2 border-t border-slate-100">
            <button type="button" onClick={() => handleSaveConfig(false)} disabled={savingConfig} className={primaryBtnCls}>
              {savingConfig ? 'Saving...' : 'Save Shift & Calculation Rules'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 3: EXPLICIT EMPLOYEE ID MAPPING */}
      {tab === 'mapping' && (
        <div className="space-y-5">
          {/* Unmapped eTimeOffice IDs Alert */}
          {unmappedCodes.length > 0 && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-700" />
                Unmapped eTimeOffice Employee IDs Detected ({unmappedCodes.length})
              </div>
              <p className="text-xs text-amber-900">
                GK CMS never auto-creates duplicate workers. Explicitly map each eTimeOffice Empcode below to an existing GK CMS worker so their punches calculate and post cleanly.
              </p>
              <div className="overflow-x-auto bg-white border border-amber-200 rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-amber-50/70 border-b border-amber-200 text-slate-600">
                      <th className="py-2 px-3">eTimeOffice Empcode</th>
                      <th className="py-2 px-3">Device Name</th>
                      <th className="py-2 px-3">Raw Punches</th>
                      <th className="py-2 px-3">Assign Existing GK CMS Worker</th>
                      <th className="py-2 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unmappedCodes.map((u) => (
                      <tr key={u.device_emp_code}>
                        <td className="py-2 px-3 font-mono font-semibold text-slate-900">{u.device_emp_code}</td>
                        <td className="py-2 px-3 text-slate-700">{u.sample_name || '—'}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">
                          {u.punch_count} ({u.first_date} → {u.last_date})
                        </td>
                        <td className="py-2 px-3">
                          <select
                            value={quickAssignWorker[u.device_emp_code] || ''}
                            onChange={(e) =>
                              setQuickAssignWorker((prev) => ({ ...prev, [u.device_emp_code]: e.target.value }))
                            }
                            className="w-full min-w-[220px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded"
                          >
                            <option value="">— Select existing worker —</option>
                            {workers.map((w) => (
                              <option key={w.id} value={String(w.id)}>
                                {w.staff_code ? `${w.staff_code} · ` : ''}
                                {w.name} ({w.location_name || 'No Site'}
                                {w.work_order_number ? ` · ${w.work_order_number}` : ''})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            disabled={!quickAssignWorker[u.device_emp_code]}
                            onClick={() =>
                              handleSaveMapping(u.device_emp_code, quickAssignWorker[u.device_emp_code], u.sample_name)
                            }
                            className="px-3 py-1 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded disabled:opacity-40"
                          >
                            Map Worker
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Manual Add Mapping Form */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Map eTimeOffice Employee ID to Existing GK CMS Worker</h2>
              <p className="text-xs text-slate-500">
                Link biometric Empcodes directly to existing worker IDs. Existing worker records, IDs, wages, and history are preserved.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5 items-end">
              <div>
                <label className={labelCls}>eTimeOffice Empcode *</label>
                <input
                  value={newEmpCode}
                  onChange={(e) => setNewEmpCode(e.target.value)}
                  placeholder="e.g. 101 or EMP001"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Name in eTimeOffice (Optional)</label>
                <input
                  value={newEmpName}
                  onChange={(e) => setNewEmpName(e.target.value)}
                  placeholder="Optional reference name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Existing GK CMS Worker *</label>
                <select value={newWorkerId} onChange={(e) => setNewWorkerId(e.target.value)} className={inputCls}>
                  <option value="">— Select Worker —</option>
                  {workers.map((w) => (
                    <option key={w.id} value={String(w.id)}>
                      {w.staff_code ? `${w.staff_code} · ` : ''}
                      {w.name} ({w.location_name || 'Site'}
                      {w.work_order_number ? ` · ${w.work_order_number}` : ''})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <button
                  type="button"
                  disabled={!newEmpCode.trim() || !newWorkerId}
                  onClick={() => handleSaveMapping(newEmpCode, newWorkerId, newEmpName, newNotes)}
                  className={`${primaryBtnCls} w-full`}
                >
                  <Link2 className="w-4 h-4" />
                  Save Mapping
                </button>
              </div>
            </div>
            <div>
              <label className={labelCls}>Notes (Optional)</label>
              <input
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="e.g. Enrolled on ZK902 Gate 1"
                className={inputCls}
              />
            </div>
          </div>

          {/* Active Mappings Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Active Employee Mappings ({mappings.length})</h3>
                <p className="text-xs text-slate-500">
                  Original Team Office machine name and mapped GK CMS worker name are shown separately. Renaming a GK CMS worker preserves IDs, logins, attendance, bank details, wages, and raw machine names.
                </p>
              </div>
            </div>
            {mappings.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No biometric employee mappings configured yet. Add a mapping above or import punches to discover unmapped Empcodes.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Team Office ID</th>
                    <th className="py-3 px-4">Original Team Office Name</th>
                    <th className="py-3 px-4">Mapped GK CMS Worker &amp; ID</th>
                    <th className="py-3 px-4">Site &amp; Work Order</th>
                    <th className="py-3 px-4">Notes</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mappings.map((m) => {
                    const origName = m.original_machine_name || m.device_emp_name || '';
                    const isRemapping = remapTargetEmp === m.device_emp_code;
                    return (
                      <tr key={m.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {m.device_emp_code}
                          {typeof m.raw_punch_count === 'number' && (
                            <div className="text-[10px] font-sans font-normal text-slate-400">
                              {m.raw_punch_count} raw punch{m.raw_punch_count === 1 ? '' : 'es'}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-xs font-medium text-slate-800">{origName || '—'}</div>
                          <div className="text-[10px] text-slate-400">Preserved from machine</div>
                        </td>
                        <td className="py-3 px-4">
                          {isRemapping ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <select
                                value={remapWorkerId}
                                onChange={(e) => setRemapWorkerId(e.target.value)}
                                className="px-2 py-1 text-xs border border-slate-300 rounded bg-white max-w-[220px]"
                              >
                                <option value="">— Select GK CMS Worker —</option>
                                {workers.map((w) => (
                                  <option key={w.id} value={String(w.id)}>
                                    {w.staff_code ? `${w.staff_code} · ` : ''}
                                    {w.name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={!remapWorkerId}
                                onClick={async () => {
                                  await handleSaveMapping(m.device_emp_code, remapWorkerId, origName, m.notes);
                                  setRemapTargetEmp(null);
                                  setRemapWorkerId('');
                                }}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded disabled:opacity-40"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRemapTargetEmp(null);
                                  setRemapWorkerId('');
                                }}
                                className="px-2 py-1 text-[11px] text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="font-medium text-slate-900">{m.worker_name}</div>
                              <div className="text-xs font-mono text-slate-500">
                                {m.staff_code || `Worker #${m.worker_id}`} · {m.work_type || 'Manpower'}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {m.location_name || '—'}
                          {m.work_order_number ? ` · ${m.work_order_number}` : ''}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500">{m.notes || '—'}</td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openRenameModal(m)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                              title="Edit GK CMS worker name without changing ID or raw machine name"
                            >
                              <Pencil className="w-3 h-3" />
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRemapTargetEmp(m.device_emp_code);
                                setRemapWorkerId(String(m.worker_id));
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded"
                              title="Re-map this machine ID to a different existing GK CMS worker"
                            >
                              <Link2 className="w-3 h-3" />
                              Re-map
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMapping(m.id, m.device_emp_code)}
                              className={dangerBtnCls}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Unlink
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Worker Name & Mapping Audit History */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <History className="w-4 h-4 text-[#0B4EA2]" />
                  Worker Name &amp; Mapping Audit History ({identityAudit.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Tracks every Admin rename, mapping, re-mapping, and unlink event while keeping raw Team Office names unchanged.
                </p>
              </div>
            </div>
            {identityAudit.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No worker name or mapping changes recorded yet.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">When</th>
                    <th className="py-2.5 px-4">Event</th>
                    <th className="py-2.5 px-4">Team Office ID &amp; Raw Name</th>
                    <th className="py-2.5 px-4">Change (Old → New GK CMS Worker)</th>
                    <th className="py-2.5 px-4">Changed By</th>
                    <th className="py-2.5 px-4">Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {identityAudit.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 whitespace-nowrap text-slate-600">{fmtDateTime(a.changed_at)}</td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                            a.event_type === 'RENAME_WORKER'
                              ? 'bg-blue-50 text-[#0B4EA2] border border-blue-200'
                              : a.event_type === 'REMAP_MACHINE_WORKER'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : a.event_type === 'UNMAP_MACHINE_WORKER'
                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          }`}
                        >
                          {a.event_type.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-mono font-semibold text-slate-800">{a.device_emp_code || '—'}</div>
                        <div className="text-[11px] text-slate-500">{a.original_machine_name || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <span className="text-slate-500">{a.old_worker_name || 'Unmapped'}</span>
                        <span className="mx-1.5 text-slate-400">→</span>
                        <span className="font-semibold text-slate-900">{a.new_worker_name || 'Unmapped'}</span>
                        {a.staff_code && <span className="ml-1.5 font-mono text-[10px] text-slate-400">({a.staff_code})</span>}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{a.changed_by_name || 'Admin'}</td>
                      <td className="py-2.5 px-4 text-slate-500">{a.remarks || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Admin Rename Worker Modal */}
          {renameTarget && (
            <Modal
              open={Boolean(renameTarget)}
              onClose={() => !savingRename && setRenameTarget(null)}
              title="Edit GK CMS Worker Name"
              maxWidth="max-w-md"
            >
              <form onSubmit={handleSubmitRename} className="space-y-4">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                  <div>
                    <span className="text-slate-500">Worker ID / Staff Code:</span>{' '}
                    <span className="font-mono font-semibold text-slate-900">
                      {renameTarget.staff_code || `#${renameTarget.worker_id}`}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Original Team Office Name (kept unchanged for audit):</span>{' '}
                    <span className="font-semibold text-slate-900">
                      {renameTarget.original_machine_name || '—'} ({renameTarget.device_emp_code})
                    </span>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Updated GK CMS Worker Name *</label>
                  <input
                    type="text"
                    value={renameName}
                    onChange={(e) => setRenameName(e.target.value)}
                    maxLength={120}
                    required
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Audit Remarks (Optional)</label>
                  <input
                    type="text"
                    value={renameRemarks}
                    onChange={(e) => setRenameRemarks(e.target.value)}
                    placeholder="e.g. Corrected spelling as per Aadhaar / gate pass"
                    maxLength={240}
                    className={inputCls}
                  />
                </div>
                <p className="text-[11px] text-slate-500">
                  Existing Worker ID, login account, attendance history, bank details, wage records, and original machine punching records remain untouched.
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={savingRename}
                    onClick={() => setRenameTarget(null)}
                    className={secondaryBtnCls}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={savingRename} className={primaryBtnCls}>
                    {savingRename ? 'Saving...' : 'Save Worker Name'}
                  </button>
                </div>
              </form>
            </Modal>
          )}
        </div>
      )}

      {/* TAB 4: CALCULATED ATTENDANCE & RAW PUNCHES */}
      {tab === 'records' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className={labelCls}>From Date</label>
                <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>To Date</label>
                <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputCls} />
              </div>
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
                <button
                  type="button"
                  onClick={() => setRecordSubTab('calculated')}
                  className={`px-3 py-1.5 text-xs font-medium rounded ${
                    recordSubTab === 'calculated' ? 'bg-white text-[#0B4EA2] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Calculated Attendance ({calculatedRows.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRecordSubTab('raw')}
                  className={`px-3 py-1.5 text-xs font-medium rounded ${
                    recordSubTab === 'raw' ? 'bg-white text-[#0B4EA2] shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Raw Punch Logs ({rawPunches.length})
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setAdminPunchTarget(null);
                  setAdminPunchOpen(true);
                }}
                className={secondaryBtnCls}
              >
                <Clock className="w-4 h-4 text-[#0B4EA2]" />
                Admin Manual Punch
              </button>
              <button
                type="button"
                onClick={handleRecalculateAndPost}
                disabled={postingCalc || calculatedRows.length === 0}
                className={primaryBtnCls}
              >
                <Send className="w-4 h-4" />
                {postingCalc ? 'Posting...' : `Post to Attendance Register (${postApprovalStatus})`}
              </button>
            </div>
          </div>

          {recordSubTab === 'calculated' ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              {calculatedRows.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No biometric punch records found between {fromDate} and {toDate}. Sync via eTimeOffice Cloud API or import an Excel/CSV export first.
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Shift Date</th>
                      <th className="py-3 px-4">Worker / Empcode</th>
                      <th className="py-3 px-4">First-In</th>
                      <th className="py-3 px-4">Last-Out</th>
                      <th className="py-3 px-4 text-center">Punches</th>
                      <th className="py-3 px-4 text-right">Work Hrs / OT</th>
                      <th className="py-3 px-4 text-right">Late Arrival</th>
                      <th className="py-3 px-4">Calculated Status</th>
                      <th className="py-3 px-4">Register Approval</th>
                      <th className="py-3 px-4">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {calculatedRows.map((r) => (
                      <tr key={`${r.attendance_date}-${r.device_emp_code}`} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono text-xs text-slate-800">{r.attendance_date}</td>
                        <td className="py-3 px-4">
                          {r.worker_id ? (
                            <>
                              <div className="font-medium text-slate-900">{r.worker_name}</div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {r.staff_code} · Bio ID: {r.device_emp_code}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="font-medium text-amber-800">Unmapped ({r.device_emp_code})</div>
                              <div className="text-[11px] text-slate-500">{r.device_emp_name || 'Map in Employee Mapping tab'}</div>
                            </>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-800">{r.first_in || '—'}</td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-800">{r.last_out || '—'}</td>
                        <td className="py-3 px-4 text-center font-mono text-xs">{r.total_punches}</td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                          {r.working_hours}h {r.overtime_hours > 0 ? `/ +${r.overtime_hours}h OT` : ''}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs">
                          {r.late_minutes > 0 ? (
                            <span className="text-amber-700 font-semibold">{r.late_minutes} min</span>
                          ) : (
                            <span className="text-emerald-700">On time</span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <StatusText status={r.status} />
                        </td>
                        <td className="py-3 px-4 text-xs">
                          {r.existing_approval_status ? (
                            <StatusText status={r.existing_approval_status} />
                          ) : (
                            <span className="text-slate-400">Not posted</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 max-w-[260px] space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {r.missing_punch && (
                              <span className="inline-block text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                Missing Punch
                              </span>
                            )}
                            {(r.manual_punch_count || 0) > 0 && (
                              <span className="inline-block text-[11px] font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
                                Admin Punch ({r.manual_punch_count})
                              </span>
                            )}
                          </div>
                          <div>{r.note || '—'}</div>
                          <button
                            type="button"
                            onClick={() => {
                              setAdminPunchTarget({
                                worker_id: r.worker_id,
                                device_emp_code: r.device_emp_code,
                                worker_name: r.worker_name || r.device_emp_name || r.device_emp_code,
                                staff_code: r.staff_code,
                                attendance_date: r.attendance_date,
                                first_in: r.first_in,
                                last_out: r.last_out,
                                total_punches: r.total_punches,
                                existing_approval_status: r.existing_approval_status,
                                manual_punches: r.manual_punches,
                              });
                              setAdminPunchOpen(true);
                            }}
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold hover:underline ${
                              r.missing_punch ? 'text-amber-800' : 'text-[#0B4EA2]'
                            }`}
                          >
                            <Clock className="w-3 h-3" />
                            {r.missing_punch ? 'Add Missing Punch' : 'Admin Punch / Undo'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              {rawPunches.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  No raw biometric punches stored for {fromDate} to {toDate}.
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Punch Timestamp</th>
                      <th className="py-3 px-4">eTimeOffice ID</th>
                      <th className="py-3 px-4">Mapped Worker</th>
                      <th className="py-3 px-4">Direction</th>
                      <th className="py-3 px-4">Source</th>
                      <th className="py-3 px-4">Device Serial</th>
                      <th className="py-3 px-4">Source Tx / Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rawPunches.map((rp) => (
                      <tr key={rp.id} className={`hover:bg-slate-50/70 ${rp.is_manual_punch ? 'bg-blue-50/30' : ''}`}>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-900">{rp.punch_timestamp}</td>
                        <td className="py-2.5 px-4 font-mono text-xs font-semibold text-slate-800">{rp.device_emp_code}</td>
                        <td className="py-2.5 px-4 text-xs">
                          {rp.worker_name ? (
                            <span className="text-slate-900 font-medium">
                              {rp.worker_name} ({rp.staff_code})
                            </span>
                          ) : (
                            <span className="text-amber-700">Unmapped</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-600">{rp.punch_direction || '—'}</td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          {rp.source_type === 'admin_manual_punch' ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200 font-medium">
                              Admin Manual Punch
                            </span>
                          ) : rp.source_type === 'cloud_api' ? (
                            'eTimeOffice Cloud API'
                          ) : (
                            'Excel / CSV Import'
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-xs text-slate-500">{rp.device_serial || '—'}</td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {rp.is_manual_punch
                            ? `${rp.manual_created_by_name || 'Admin'}${rp.manual_reason ? ` · ${rp.manual_reason}` : ''}`
                            : rp.source_tx_id || 'Dedup Key'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: EXCEL / CSV FALLBACK IMPORT & SYNC LOGS */}
      {tab === 'import-logs' && (
        <div className="space-y-5">
          {/* Excel / CSV Fallback Importer */}
          <form onSubmit={handleImportFile} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">Excel / CSV Attendance Import Fallback</h2>
              <p className="text-xs text-slate-500">
                Use this whenever eTimeOffice Cloud API credentials are not yet active. Export Raw Punch Data or Daily In/Out Attendance from eTimeOffice as <code className="font-mono">.xlsx</code> or <code className="font-mono">.csv</code> and upload it here.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              <div className="md:col-span-2">
                <label className={labelCls}>Select eTimeOffice Excel (.xlsx/.xls) or CSV (.csv) File</label>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                  className={inputCls}
                />
              </div>
              <div>
                <button type="submit" disabled={importingFile || !importFile} className={`${primaryBtnCls} w-full`}>
                  <Upload className="w-4 h-4" />
                  {importingFile ? 'Importing...' : 'Import Attendance File'}
                </button>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={importPostToAtt}
                onChange={(e) => setImportPostToAtt(e.target.checked)}
                className="rounded border-slate-300"
              />
              Post calculated attendance for mapped workers into Attendance Register as <span className="font-semibold">{postApprovalStatus}</span> (existing Approved records are protected)
            </label>

            <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded px-3 py-2">
              Supported columns (auto-detected): <span className="font-mono">Empcode / Employee ID</span>,{' '}
              <span className="font-mono">Name</span>, <span className="font-mono">PunchDate / Date</span>,{' '}
              <span className="font-mono">PunchTime / InTime / OutTime</span>, <span className="font-mono">Direction</span>,{' '}
              <span className="font-mono">Device Serial</span>. Safe to re-upload the same file — duplicates are automatically skipped.
            </div>

            {importResult && (
              <div className="rounded-md bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <div className="text-emerald-700">New Punches Saved</div>
                  <div className="text-base font-mono font-semibold">{String(importResult.inserted_punches ?? 0)}</div>
                </div>
                <div>
                  <div className="text-emerald-700">Duplicates Prevented</div>
                  <div className="text-base font-mono font-semibold">{String(importResult.duplicate_punches ?? 0)}</div>
                </div>
                <div>
                  <div className="text-emerald-700">Posted to Register</div>
                  <div className="text-base font-mono font-semibold">{String(importResult.posted_attendance ?? 0)}</div>
                </div>
                <div>
                  <div className="text-emerald-700">Approved Rows Protected</div>
                  <div className="text-base font-mono font-semibold">{String(importResult.skipped_approved ?? 0)}</div>
                </div>
              </div>
            )}
          </form>

          {/* Sync & Error Logs Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-semibold text-slate-900">Synchronization &amp; Error Logs ({syncLogs.length})</h3>
              </div>
              <button type="button" onClick={loadOverview} className={secondaryBtnCls}>
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh Logs
              </button>
            </div>
            {syncLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No synchronization runs recorded yet. Click &quot;Test Connection&quot; or import an Excel/CSV file to log activity.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 font-medium text-slate-500">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Operation</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Date Range</th>
                    <th className="py-3 px-4 text-right">New / Dup Punches</th>
                    <th className="py-3 px-4 text-right">Posted / Kept Approved</th>
                    <th className="py-3 px-4">Details / Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {syncLogs.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">{fmtDateTime(l.started_at)}</td>
                      <td className="py-2.5 px-4 font-medium text-slate-800 whitespace-nowrap">
                        {l.sync_type.replace(/_/g, ' ')}
                        {l.triggered_by_name && <div className="text-[11px] font-normal text-slate-500">{l.triggered_by_name}</div>}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        {l.status === 'success' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Success
                          </span>
                        ) : l.status === 'partial' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                            <Clock className="w-3.5 h-3.5" /> Partial
                          </span>
                        ) : l.status === 'not_configured' ? (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                            <ShieldAlert className="w-3.5 h-3.5" /> Not Configured
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                            <XCircle className="w-3.5 h-3.5" /> Failed
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {l.from_date ? `${l.from_date} → ${l.to_date}` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {l.inserted_punches} / {l.duplicate_punches}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                        {l.posted_attendance} / {l.skipped_approved}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 max-w-sm">
                        {l.error_message ? (
                          <span className="text-red-700">{l.error_message}</span>
                        ) : l.unmapped_emp_codes.length > 0 ? (
                          <span className="text-amber-800">Unmapped IDs: {l.unmapped_emp_codes.join(', ')}</span>
                        ) : (
                          'OK'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      <AdminManualPunchModal
        open={adminPunchOpen}
        target={adminPunchTarget}
        onClose={() => setAdminPunchOpen(false)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadOverview();
          void loadRecords();
        }}
      />
    </div>
  );
}
