import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Plus,
  RefreshCw,
  PlugZap,
  KeyRound,
  Users,
  History,
  Pencil,
  Trash2,
  Copy,
  Check,
  ShieldCheck,
  AlertTriangle,
  FileEdit,
  Wifi,
  WifiOff,
  Lock,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  InlineAlert,
  Modal,
  StatCell,
  StatusText,
  dangerBtnCls,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

type BiometricProtocol =
  | 'zkteco_adms_push'
  | 'local_bridge_push'
  | 'etimeoffice_cloud'
  | 'essl_http_api'
  | 'hikvision_isapi'
  | 'generic_rest_pull';

interface BiometricDeviceItem {
  id: number;
  device_code: string;
  device_name: string;
  device_serial: string;
  vendor: string;
  device_model: string;
  protocol: BiometricProtocol;
  ip_address: string;
  port: number;
  api_endpoint_url: string;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  auth_username: string;
  has_auth_secret: boolean;
  has_push_token: boolean;
  sync_interval_minutes: number;
  auto_sync_enabled: boolean;
  is_active: boolean;
  connection_status: 'not_configured' | 'online' | 'offline' | 'error';
  last_heartbeat_at: string;
  last_tested_at: string;
  last_sync_at: string;
  last_error: string;
  notes: string;
  punch_count: number;
  access_count: number;
  adms_push_url: string;
  bridge_push_url: string;
  can_view_logs: boolean;
  can_trigger_sync: boolean;
  can_manage_device: boolean;
}

interface LocationOption {
  id: number;
  name: string;
}

interface ContractOption {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}

interface DeviceAccessGrant {
  id: number;
  device_id: number;
  user_id: number;
  can_view_logs: number;
  can_trigger_sync: number;
  can_manage_device: number;
  granted_by_name: string;
  updated_at: string;
  user_name: string;
  user_email: string;
  user_role: string;
}

interface EligibleUser {
  id: number;
  name: string;
  email: string;
  role: string;
}

interface DeviceLogRow {
  id: number;
  sync_type: string;
  status: string;
  from_date: string;
  to_date: string;
  fetched_count: number;
  inserted_punches: number;
  duplicate_punches: number;
  unmapped_emp_codes: string[];
  error_message: string;
  http_status: number | null;
  triggered_by_name: string;
  started_at: string;
  completed_at: string;
}

interface PunchCorrectionRow {
  id: number;
  raw_punch_id: number | null;
  device_code: string | null;
  device_name: string | null;
  device_serial: string;
  device_emp_code: string;
  worker_id: number | null;
  worker_name: string;
  worker_staff_code: string | null;
  attendance_date: string;
  correction_type: string;
  original_timestamp: string;
  original_direction: string;
  corrected_timestamp: string;
  corrected_direction: string;
  reason: string;
  corrected_by_name: string;
  corrected_by_role: string;
  corrected_at: string;
  immutable_raw_timestamp: string | null;
  immutable_raw_direction: string | null;
}

interface RawPunchOption {
  id: number;
  device_id: number | null;
  device_serial: string;
  device_event_id: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string | null;
  staff_code: string | null;
  punch_timestamp: string;
  punch_date: string;
  punch_time: string;
  punch_direction: string;
  verify_mode: string;
  source_type: string;
}

const PROTOCOL_LABELS: Record<BiometricProtocol, string> = {
  zkteco_adms_push: 'ZKTeco / eSSL ADMS Direct Push (/iclock/cdata)',
  local_bridge_push: 'Local LAN Bridge / Webhook Push (/api/biometric/push)',
  etimeoffice_cloud: 'eTimeOffice Cloud API (Pull)',
  essl_http_api: 'eSSL / SmartOffice HTTP API (Pull)',
  hikvision_isapi: 'Hikvision ISAPI HTTP (Pull)',
  generic_rest_pull: 'Generic REST JSON API (Pull)',
};

const todayIso = () => new Date().toISOString().slice(0, 10);

function fmtTs(raw: string): string {
  if (!raw) return 'Never';
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + 'Z' : raw;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function BiometricDeviceManagementPanel({ onChanged }: { onChanged?: () => void }) {
  const [subView, setSubView] = useState<'devices' | 'corrections'>('devices');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [isAdmin, setIsAdmin] = useState(false);
  const [devices, setDevices] = useState<BiometricDeviceItem[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [includeInactive, setIncludeInactive] = useState(false);

  // Add / Edit Device Modal
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<BiometricDeviceItem | null>(null);
  const [savingDevice, setSavingDevice] = useState(false);
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formSerial, setFormSerial] = useState('');
  const [formVendor, setFormVendor] = useState('ZKTeco');
  const [formModel, setFormModel] = useState('ZK902');
  const [formProtocol, setFormProtocol] = useState<BiometricProtocol>('zkteco_adms_push');
  const [formIp, setFormIp] = useState('');
  const [formPort, setFormPort] = useState('4370');
  const [formEndpointUrl, setFormEndpointUrl] = useState('');
  const [formLocationId, setFormLocationId] = useState('');
  const [formContractId, setFormContractId] = useState('');
  const [formAuthUser, setFormAuthUser] = useState('');
  const [formAuthSecret, setFormAuthSecret] = useState('');
  const [formSyncInterval, setFormSyncInterval] = useState('15');
  const [formAutoSync, setFormAutoSync] = useState(true);
  const [formNotes, setFormNotes] = useState('');

  // One-time Push Token Display Modal
  const [tokenModal, setTokenModal] = useState<{
    device_code: string;
    token: string;
    adms_url: string;
    bridge_url: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState('');

  // Connectivity test & Sync state
  const [testingId, setTestingId] = useState<number | null>(null);
  const [syncModalDevice, setSyncModalDevice] = useState<BiometricDeviceItem | null>(null);
  const [syncFromDate, setSyncFromDate] = useState(todayIso());
  const [syncToDate, setSyncToDate] = useState(todayIso());
  const [syncingDevice, setSyncingDevice] = useState(false);

  // Logs Modal
  const [logsModalDevice, setLogsModalDevice] = useState<BiometricDeviceItem | null>(null);
  const [deviceLogs, setDeviceLogs] = useState<DeviceLogRow[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Access Permissions Modal
  const [accessModalDevice, setAccessModalDevice] = useState<BiometricDeviceItem | null>(null);
  const [accessGrants, setAccessGrants] = useState<DeviceAccessGrant[]>([]);
  const [eligibleUsers, setEligibleUsers] = useState<EligibleUser[]>([]);
  const [grantUserId, setGrantUserId] = useState('');
  const [grantViewLogs, setGrantViewLogs] = useState(true);
  const [grantTriggerSync, setGrantTriggerSync] = useState(false);
  const [savingAccess, setSavingAccess] = useState(false);

  // Immutable Punch Corrections state
  const [corrections, setCorrections] = useState<PunchCorrectionRow[]>([]);
  const [rawPunches, setRawPunches] = useState<RawPunchOption[]>([]);
  const [loadingCorrections, setLoadingCorrections] = useState(false);
  const [corrModalOpen, setCorrModalOpen] = useState(false);
  const [corrRawPunchId, setCorrRawPunchId] = useState('');
  const [corrType, setCorrType] = useState<'TIME_ADJUSTMENT' | 'DIRECTION_FIX' | 'MISSING_IN' | 'MISSING_OUT' | 'REMARK_ONLY'>('TIME_ADJUSTMENT');
  const [corrTimestamp, setCorrTimestamp] = useState('');
  const [corrDirection, setCorrDirection] = useState<'IN' | 'OUT' | ''>('');
  const [corrReason, setCorrReason] = useState('');
  const [savingCorr, setSavingCorr] = useState(false);

  async function loadDevices() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        is_admin: boolean;
        devices: BiometricDeviceItem[];
        locations: LocationOption[];
        contracts: ContractOption[];
      }>(`/api/biometric/devices${includeInactive ? '?include_inactive=1' : ''}`);
      setIsAdmin(Boolean(res.is_admin));
      setDevices(res.devices || []);
      setLocations(res.locations || []);
      setContracts(res.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load biometric devices.');
    } finally {
      setLoading(false);
    }
  }

  async function loadCorrections() {
    setLoadingCorrections(true);
    try {
      const res = await apiFetch<{
        corrections: PunchCorrectionRow[];
        recent_raw_punches: RawPunchOption[];
      }>('/api/biometric/corrections');
      setCorrections(res.corrections || []);
      setRawPunches(res.recent_raw_punches || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load punch corrections.');
    } finally {
      setLoadingCorrections(false);
    }
  }

  useEffect(() => {
    void loadDevices();
  }, [includeInactive]);

  useEffect(() => {
    if (subView === 'corrections' && isAdmin) {
      void loadCorrections();
    }
  }, [subView, isAdmin]);

  function openAddDeviceModal() {
    setEditingDevice(null);
    setFormCode('');
    setFormName('');
    setFormSerial('');
    setFormVendor('ZKTeco');
    setFormModel('ZK902');
    setFormProtocol('zkteco_adms_push');
    setFormIp('');
    setFormPort('4370');
    setFormEndpointUrl('');
    setFormLocationId('');
    setFormContractId('');
    setFormAuthUser('');
    setFormAuthSecret('');
    setFormSyncInterval('15');
    setFormAutoSync(true);
    setFormNotes('');
    setDeviceModalOpen(true);
  }

  function openEditDeviceModal(d: BiometricDeviceItem) {
    setEditingDevice(d);
    setFormCode(d.device_code);
    setFormName(d.device_name);
    setFormSerial(d.device_serial);
    setFormVendor(d.vendor);
    setFormModel(d.device_model);
    setFormProtocol(d.protocol);
    setFormIp(d.ip_address);
    setFormPort(String(d.port || 4370));
    setFormEndpointUrl(d.api_endpoint_url);
    setFormLocationId(d.location_id ? String(d.location_id) : '');
    setFormContractId(d.contract_id ? String(d.contract_id) : '');
    setFormAuthUser(d.auth_username);
    setFormAuthSecret(''); // Never pre-filled from server
    setFormSyncInterval(String(d.sync_interval_minutes || 15));
    setFormAutoSync(Boolean(d.auto_sync_enabled));
    setFormNotes(d.notes);
    setDeviceModalOpen(true);
  }

  async function handleSaveDevice(e: React.FormEvent) {
    e.preventDefault();
    setSavingDevice(true);
    setError('');
    setSuccess('');
    try {
      const payload: Record<string, unknown> = {
        device_code: formCode.trim(),
        device_name: formName.trim(),
        device_serial: formSerial.trim(),
        vendor: formVendor.trim(),
        device_model: formModel.trim(),
        protocol: formProtocol,
        ip_address: formIp.trim(),
        port: Number(formPort) || 4370,
        api_endpoint_url: formEndpointUrl.trim(),
        location_id: formLocationId ? Number(formLocationId) : null,
        contract_id: formContractId ? Number(formContractId) : null,
        auth_username: formAuthUser.trim(),
        sync_interval_minutes: Number(formSyncInterval) || 15,
        auto_sync_enabled: formAutoSync,
        notes: formNotes.trim(),
      };
      if (formAuthSecret.trim()) {
        payload.auth_secret = formAuthSecret.trim();
      }

      if (editingDevice) {
        const res = await apiFetch<{ device: BiometricDeviceItem; generated_push_token?: string }>(
          `/api/biometric/devices/${editingDevice.id}`,
          { method: 'PUT', body: payload }
        );
        setSuccess(`Updated punching machine "${res.device.device_name}" (${res.device.device_code}).`);
        if (res.generated_push_token) {
          setTokenModal({
            device_code: res.device.device_code,
            token: res.generated_push_token,
            adms_url: `${res.device.adms_push_url}&token=${encodeURIComponent(res.generated_push_token)}`,
            bridge_url: res.device.bridge_push_url,
          });
        }
      } else {
        const res = await apiFetch<{ device: BiometricDeviceItem; generated_push_token: string }>(
          '/api/biometric/devices',
          { method: 'POST', body: payload }
        );
        setSuccess(`Registered punching machine "${res.device.device_name}" (${res.device.device_code}). Copy the generated push token below.`);
        setTokenModal({
          device_code: res.device.device_code,
          token: res.generated_push_token,
          adms_url: `${res.device.adms_push_url}&token=${encodeURIComponent(res.generated_push_token)}`,
          bridge_url: res.device.bridge_push_url,
        });
      }

      setDeviceModalOpen(false);
      await loadDevices();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save punching machine.');
    } finally {
      setSavingDevice(false);
    }
  }

  async function handleTestConnection(d: BiometricDeviceItem) {
    setTestingId(d.id);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        reachable: boolean;
        status: string;
        latency_ms: number;
        message: string;
      }>(`/api/biometric/devices/${d.id}/test-connection`, { method: 'POST' });
      if (res.ok) {
        setSuccess(`[${d.device_code}] ${res.message}`);
      } else {
        setError(`[${d.device_code}] ${res.message}`);
      }
      await loadDevices();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Connectivity test failed.');
    } finally {
      setTestingId(null);
    }
  }

  async function handleRotateToken(d: BiometricDeviceItem) {
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        device_code: string;
        generated_push_token: string;
        adms_push_url: string;
        bridge_push_url: string;
      }>(`/api/biometric/devices/${d.id}/rotate-token`, { method: 'POST' });
      setTokenModal({
        device_code: res.device_code,
        token: res.generated_push_token,
        adms_url: res.adms_push_url,
        bridge_url: res.bridge_push_url,
      });
      setSuccess(`Rotated push token for ${d.device_code}. Update your physical machine or LAN bridge with the new token.`);
      await loadDevices();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rotate push token.');
    }
  }

  async function handleDisableDevice(d: BiometricDeviceItem) {
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ message: string }>(`/api/biometric/devices/${d.id}`, { method: 'DELETE' });
      setSuccess(res.message || `Disabled ${d.device_code}.`);
      await loadDevices();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to disable device.');
    }
  }

  async function handleRunDeviceSync(e: React.FormEvent) {
    e.preventDefault();
    if (!syncModalDevice) return;
    setSyncingDevice(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        mode: string;
        inserted_punches?: number;
        duplicate_punches?: number;
        unmapped_emp_codes?: string[];
        stored_events_in_range?: number;
        message?: string;
      }>(`/api/biometric/devices/${syncModalDevice.id}/sync`, {
        method: 'POST',
        body: { from_date: syncFromDate, to_date: syncToDate },
      });
      if (res.mode === 'push') {
        setSuccess(res.message || `Push device verified (${res.stored_events_in_range ?? 0} stored punches in range).`);
      } else {
        setSuccess(
          `[${syncModalDevice.device_code}] Sync complete: ${res.inserted_punches ?? 0} new punch(es) inserted, ${res.duplicate_punches ?? 0} duplicate(s) skipped${
            res.unmapped_emp_codes && res.unmapped_emp_codes.length > 0
              ? `, ${res.unmapped_emp_codes.length} unmapped ID(s): ${res.unmapped_emp_codes.join(', ')}`
              : ''
          }.`
        );
      }
      setSyncModalDevice(null);
      await loadDevices();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Device sync failed.');
    } finally {
      setSyncingDevice(false);
    }
  }

  async function openLogsModal(d: BiometricDeviceItem) {
    setLogsModalDevice(d);
    setLoadingLogs(true);
    setDeviceLogs([]);
    try {
      const res = await apiFetch<{ logs: DeviceLogRow[] }>(`/api/biometric/devices/${d.id}/logs?limit=40`);
      setDeviceLogs(res.logs || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load device logs.');
    } finally {
      setLoadingLogs(false);
    }
  }

  async function openAccessModal(d: BiometricDeviceItem) {
    setAccessModalDevice(d);
    setGrantUserId('');
    setGrantViewLogs(true);
    setGrantTriggerSync(false);
    try {
      const res = await apiFetch<{ grants: DeviceAccessGrant[]; eligible_users: EligibleUser[] }>(
        `/api/biometric/devices/${d.id}/access`
      );
      setAccessGrants(res.grants || []);
      setEligibleUsers(res.eligible_users || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load access permissions.');
    }
  }

  async function handleSaveAccessGrant(e: React.FormEvent) {
    e.preventDefault();
    if (!accessModalDevice || !grantUserId) return;
    setSavingAccess(true);
    try {
      await apiFetch(`/api/biometric/devices/${accessModalDevice.id}/access`, {
        method: 'PUT',
        body: {
          user_id: Number(grantUserId),
          can_view_logs: grantViewLogs,
          can_trigger_sync: grantTriggerSync,
        },
      });
      await openAccessModal(accessModalDevice);
      await loadDevices();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update device permissions.');
    } finally {
      setSavingAccess(false);
    }
  }

  async function handleRevokeAccess(userId: number) {
    if (!accessModalDevice) return;
    try {
      await apiFetch(`/api/biometric/devices/${accessModalDevice.id}/access/${userId}`, { method: 'DELETE' });
      await openAccessModal(accessModalDevice);
      await loadDevices();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke access.');
    }
  }

  async function handleCreateCorrection(e: React.FormEvent) {
    e.preventDefault();
    setSavingCorr(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/biometric/corrections', {
        method: 'POST',
        body: {
          raw_punch_id: corrRawPunchId ? Number(corrRawPunchId) : null,
          correction_type: corrType,
          corrected_timestamp: corrTimestamp.trim(),
          corrected_direction: corrDirection,
          reason: corrReason.trim(),
        },
      });
      setSuccess('Recorded audited Admin punch correction. Original raw machine punch remains completely immutable.');
      setCorrModalOpen(false);
      setCorrRawPunchId('');
      setCorrTimestamp('');
      setCorrDirection('');
      setCorrReason('');
      await loadCorrections();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record correction.');
    } finally {
      setSavingCorr(false);
    }
  }

  async function handleRevertCorrection(id: number) {
    try {
      await apiFetch(`/api/biometric/corrections/${id}`, { method: 'DELETE' });
      setSuccess('Reverted Admin correction. Original raw machine event remains intact.');
      await loadCorrections();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revert correction.');
    }
  }

  function copyText(key: string, value: string) {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1800);
  }

  const activeDevices = devices.filter((d) => d.is_active);
  const onlineCount = activeDevices.filter((d) => d.connection_status === 'online').length;
  const offlineCount = activeDevices.filter(
    (d) => d.connection_status === 'offline' || d.connection_status === 'error'
  ).length;
  const totalMachinePunches = devices.reduce((sum, d) => sum + Number(d.punch_count || 0), 0);

  return (
    <div className="space-y-5">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Hardware Connectivity Reality Banner */}
      <div className="bg-slate-50 border border-slate-200 rounded-md p-4 flex flex-col md:flex-row md:items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Cpu className="w-4 h-4 text-[#0B4EA2]" />
            Direct Physical Punching Machine Integration (Zero Fabricated Attendance)
          </div>
          <p className="text-xs text-slate-600 leading-relaxed max-w-4xl">
            Register multiple physical punching machines across sites and work orders. Supported protocols include{' '}
            <strong>ZKTeco / eSSL ADMS Direct Push</strong> (<code className="bg-white px-1 py-0.5 rounded border">/iclock/cdata</code>),{' '}
            <strong>Local LAN Bridge Push</strong> (<code className="bg-white px-1 py-0.5 rounded border">/api/biometric/push/:deviceCode</code>),{' '}
            <strong>eTimeOffice Cloud API</strong>, <strong>eSSL HTTP</strong>, and <strong>Hikvision ISAPI</strong>.
            If a physical device sits on a private office LAN (e.g. <code className="bg-white px-1 rounded border">192.168.x.x</code>), point the machine&apos;s ADMS Push Server URL to this app or run an on-site LAN bridge using the encrypted device token. Offline machines never fabricate attendance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSubView('devices')}
            className={subView === 'devices' ? primaryBtnCls : secondaryBtnCls}
          >
            <Cpu className="w-4 h-4" />
            Machines ({activeDevices.length})
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setSubView('corrections')}
              className={subView === 'corrections' ? primaryBtnCls : secondaryBtnCls}
            >
              <FileEdit className="w-4 h-4" />
              Immutable Punch Corrections
            </button>
          )}
        </div>
      </div>

      {/* Multi-device Health Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Active Registered Machines"
          value={activeDevices.length}
          subtext="Multi-site & work-order mapped"
        />
        <StatCell
          label="Machines Online"
          value={onlineCount}
          subtext={onlineCount > 0 ? 'Live heartbeat / sync verified' : 'Waiting for live machine event'}
          tone={onlineCount > 0 ? 'positive' : 'warning'}
        />
        <StatCell
          label="Offline / Sync Error"
          value={offlineCount}
          subtext={offlineCount > 0 ? 'Offline warning active — 0 fake punches' : 'No reported errors'}
          tone={offlineCount > 0 ? 'danger' : 'positive'}
        />
        <StatCell
          label="Immutable Raw Machine Punches"
          value={totalMachinePunches}
          subtext="Deduplicated by unique device event key"
        />
      </div>

      {subView === 'devices' && (
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Registered Physical Punching Machines</h3>
              <p className="text-xs text-slate-500">
                Credentials and push tokens are encrypted at rest and never exposed in API responses.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeInactive}
                    onChange={(e) => setIncludeInactive(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Show disabled
                </label>
              )}
              <button type="button" onClick={() => void loadDevices()} className={secondaryBtnCls} disabled={loading}>
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              {isAdmin && (
                <button type="button" onClick={openAddDeviceModal} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  Add Punching Machine
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading punching machines...</div>
          ) : devices.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">No physical punching machines registered yet.</p>
              <p className="text-xs text-slate-500">
                Click &quot;Add Punching Machine&quot; to configure a ZKTeco/eSSL ADMS machine, Local LAN Bridge, or Cloud API device.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {devices.map((d) => {
                const statusLabel =
                  d.connection_status === 'online'
                    ? 'Active'
                    : d.connection_status === 'offline'
                    ? 'Offline'
                    : d.connection_status === 'error'
                    ? 'Rejected'
                    : 'Pending';

                return (
                  <div key={d.id} className={`p-4 space-y-3 ${!d.is_active ? 'bg-slate-50 opacity-75' : ''}`}>
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold px-2 py-0.5 bg-slate-100 text-slate-800 rounded border border-slate-200">
                            {d.device_code}
                          </span>
                          <span className="text-sm font-semibold text-slate-900">{d.device_name}</span>
                          <StatusText
                            status={
                              d.connection_status === 'online'
                                ? 'Online'
                                : d.connection_status === 'offline'
                                ? 'Offline'
                                : d.connection_status === 'error'
                                ? 'Error'
                                : statusLabel
                            }
                          />
                          {!d.is_active && (
                            <span className="text-[11px] font-medium px-2 py-0.5 bg-slate-200 text-slate-700 rounded">
                              Disabled
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            <strong>Serial:</strong> <span className="font-mono">{d.device_serial}</span>
                          </span>
                          <span>
                            <strong>Model:</strong> {d.vendor} {d.device_model}
                          </span>
                          <span>
                            <strong>Protocol:</strong> {PROTOCOL_LABELS[d.protocol] || d.protocol}
                          </span>
                          <span>
                            <strong>Site:</strong> {d.location_name}
                            {d.work_order_number ? ` · WO ${d.work_order_number}` : ''}
                          </span>
                          <span>
                            <strong>Stored Punches:</strong> {d.punch_count}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            Last Heartbeat: <strong>{fmtTs(d.last_heartbeat_at)}</strong>
                          </span>
                          <span>
                            Last Sync: <strong>{fmtTs(d.last_sync_at)}</strong>
                          </span>
                          {isAdmin && (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <Lock className="w-3 h-3" />
                              {d.has_push_token ? 'Push Token Encrypted' : 'No Push Token'}
                              {d.has_auth_secret ? ' · API Secret Encrypted' : ''}
                            </span>
                          )}
                        </div>
                        {d.last_error && (
                          <div className="mt-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5 flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            <span>{d.last_error}</span>
                          </div>
                        )}
                      </div>

                      {/* Device Actions */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {isAdmin && d.is_active && (
                          <button
                            type="button"
                            onClick={() => void handleTestConnection(d)}
                            disabled={testingId === d.id}
                            className={secondaryBtnCls}
                          >
                            {testingId === d.id ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : d.connection_status === 'online' ? (
                              <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <WifiOff className="w-3.5 h-3.5 text-slate-600" />
                            )}
                            Test
                          </button>
                        )}
                        {d.can_trigger_sync && d.is_active && (
                          <button
                            type="button"
                            onClick={() => {
                              setSyncModalDevice(d);
                              setSyncFromDate(todayIso());
                              setSyncToDate(todayIso());
                            }}
                            className={secondaryBtnCls}
                          >
                            <PlugZap className="w-3.5 h-3.5 text-[#0B4EA2]" />
                            Sync / History
                          </button>
                        )}
                        {d.can_view_logs && (
                          <button type="button" onClick={() => void openLogsModal(d)} className={secondaryBtnCls}>
                            <History className="w-3.5 h-3.5" />
                            Logs
                          </button>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => void openAccessModal(d)}
                              className={secondaryBtnCls}
                              title="Manage authorized user access"
                            >
                              <Users className="w-3.5 h-3.5" />
                              Access ({d.access_count})
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRotateToken(d)}
                              className={secondaryBtnCls}
                              title="Rotate encrypted push token"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              Token
                            </button>
                            <button type="button" onClick={() => openEditDeviceModal(d)} className={secondaryBtnCls}>
                              <Pencil className="w-3.5 h-3.5" />
                              Edit
                            </button>
                            {d.is_active && (
                              <button
                                type="button"
                                onClick={() => void handleDisableDevice(d)}
                                className={dangerBtnCls}
                                title="Disable machine (preserves all punch history)"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Admin-only Push Endpoint Guide */}
                    {isAdmin && (d.protocol === 'zkteco_adms_push' || d.protocol === 'local_bridge_push') && (
                      <div className="bg-slate-50 border border-slate-200 rounded p-2.5 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-slate-600">
                            <strong>{d.protocol === 'zkteco_adms_push' ? 'ADMS Push URL:' : 'LAN Bridge Push Endpoint:'}</strong>{' '}
                            <code className="bg-white px-1.5 py-0.5 rounded border text-slate-800 break-all">
                              {d.protocol === 'zkteco_adms_push' ? d.adms_push_url : d.bridge_push_url}
                            </code>
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              copyText(
                                `url-${d.id}`,
                                d.protocol === 'zkteco_adms_push' ? d.adms_push_url : d.bridge_push_url
                              )
                            }
                            className="inline-flex items-center gap-1 text-[#0B4EA2] hover:underline font-medium"
                          >
                            {copiedKey === `url-${d.id}` ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            {copiedKey === `url-${d.id}` ? 'Copied' : 'Copy URL'}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          Authenticate incoming pushes using header <code className="bg-white px-1 rounded border">X-Device-Token</code> (or <code className="bg-white px-1 rounded border">&amp;token=...</code> for ADMS hardware). Click <strong>Token</strong> to generate/rotate a fresh token.
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Immutable Raw Machine Punch Corrections View */}
      {subView === 'corrections' && isAdmin && (
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                Audited Admin Punch Corrections (Original Machine Events Immutable)
              </h3>
              <p className="text-xs text-slate-500">
                Original raw machine punches are never edited or deleted. Every correction is stored separately with Admin identity, timestamp, and mandatory reason.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadCorrections()}
                className={secondaryBtnCls}
                disabled={loadingCorrections}
              >
                <RefreshCw className={`w-4 h-4 ${loadingCorrections ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  setCorrRawPunchId(rawPunches[0] ? String(rawPunches[0].id) : '');
                  setCorrType('TIME_ADJUSTMENT');
                  setCorrTimestamp('');
                  setCorrDirection('');
                  setCorrReason('');
                  setCorrModalOpen(true);
                }}
                className={primaryBtnCls}
              >
                <Plus className="w-4 h-4" />
                Record Correction
              </button>
            </div>
          </div>

          {loadingCorrections ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading punch corrections...</div>
          ) : corrections.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No Admin punch corrections recorded yet. All raw machine events remain unmodified.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Worker / Emp Code</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Immutable Original</th>
                    <th className="px-3 py-2.5">Admin Correction</th>
                    <th className="px-3 py-2.5">Reason &amp; Audit</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {corrections.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5 font-mono">{c.attendance_date}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">{c.worker_name || c.device_emp_code}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Emp: {c.device_emp_code || '—'} {c.worker_staff_code ? `· ID: ${c.worker_staff_code}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-800">{c.correction_type}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-600">
                        <div>{c.immutable_raw_timestamp || c.original_timestamp || '—'}</div>
                        <div className="text-[11px]">{c.immutable_raw_direction || c.original_direction || '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[#0B4EA2] font-medium">
                        <div>{c.corrected_timestamp || '—'}</div>
                        <div className="text-[11px]">{c.corrected_direction || '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 max-w-xs">
                        <div className="text-slate-800">{c.reason}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          By {c.corrected_by_name} ({c.corrected_by_role}) · {fmtTs(c.corrected_at)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleRevertCorrection(c.id)}
                          className="text-red-600 hover:underline font-medium"
                        >
                          Revert
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Punching Machine Modal */}
      <Modal
        open={deviceModalOpen}
        onClose={() => setDeviceModalOpen(false)}
        title={editingDevice ? `Edit Punching Machine — ${editingDevice.device_code}` : 'Add Physical Punching Machine'}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveDevice} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Device Name *</label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. IOCL Gate-1 ZK902"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Device Serial Number *</label>
              <input
                type="text"
                required
                value={formSerial}
                onChange={(e) => setFormSerial(e.target.value)}
                placeholder="e.g. A250903816"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Device Code (auto if blank)</label>
              <input
                type="text"
                value={formCode}
                onChange={(e) => setFormCode(e.target.value)}
                disabled={Boolean(editingDevice)}
                placeholder="e.g. DEV-02"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Connection Protocol *</label>
              <select
                value={formProtocol}
                onChange={(e) => setFormProtocol(e.target.value as BiometricProtocol)}
                className={inputCls}
              >
                {Object.entries(PROTOCOL_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Vendor</label>
              <input type="text" value={formVendor} onChange={(e) => setFormVendor(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Model</label>
              <input type="text" value={formModel} onChange={(e) => setFormModel(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Site / Location Mapping</label>
              <select value={formLocationId} onChange={(e) => setFormLocationId(e.target.value)} className={inputCls}>
                <option value="">-- Unassigned Site --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Work Order Mapping</label>
              <select value={formContractId} onChange={(e) => setFormContractId(e.target.value)} className={inputCls}>
                <option value="">-- All / Unassigned WO --</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Device IP / Host (optional reference)</label>
              <input
                type="text"
                value={formIp}
                onChange={(e) => setFormIp(e.target.value)}
                placeholder="e.g. 192.168.1.224 or cloud host"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Port</label>
              <input
                type="number"
                min={1}
                max={65535}
                value={formPort}
                onChange={(e) => setFormPort(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Pull API Endpoint URL (required for Cloud / HTTP Pull protocols)</label>
              <input
                type="text"
                value={formEndpointUrl}
                onChange={(e) => setFormEndpointUrl(e.target.value)}
                placeholder="https://api.etimeoffice.com/api/DownloadPunchData"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>API Username (optional)</label>
              <input
                type="text"
                value={formAuthUser}
                onChange={(e) => setFormAuthUser(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>
                API Password / Secret {editingDevice?.has_auth_secret ? '(leave blank to keep stored)' : '(encrypted at rest)'}
              </label>
              <input
                type="password"
                value={formAuthSecret}
                onChange={(e) => setFormAuthSecret(e.target.value)}
                placeholder={editingDevice?.has_auth_secret ? '•••••••• (saved)' : 'Enter secret or API key'}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Sync Interval (minutes)</label>
              <input
                type="number"
                min={5}
                max={1440}
                value={formSyncInterval}
                onChange={(e) => setFormSyncInterval(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formAutoSync}
                  onChange={(e) => setFormAutoSync(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Enable Scheduled Sync / Heartbeat Monitoring
              </label>
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Remarks / Installation Notes</label>
              <input
                type="text"
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="e.g. Installed at Main Security Gate"
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setDeviceModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={savingDevice} className={primaryBtnCls}>
              {savingDevice ? 'Saving...' : editingDevice ? 'Save Changes' : 'Register Machine'}
            </button>
          </div>
        </form>
      </Modal>

      {/* One-time Push Token Modal */}
      <Modal
        open={Boolean(tokenModal)}
        onClose={() => setTokenModal(null)}
        title={`Device Push Credentials — ${tokenModal?.device_code || ''}`}
        maxWidth="max-w-xl"
      >
        {tokenModal && (
          <div className="space-y-4 text-xs">
            <InlineAlert
              type="info"
              message="Copy and save this push token now. For security, it is stored encrypted and will not be shown again unless rotated."
            />
            <div className="space-y-2">
              <div>
                <div className="font-semibold text-slate-700 mb-1">Push Token (X-Device-Token header)</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 bg-slate-100 border border-slate-200 rounded p-2 font-mono break-all">
                    {tokenModal.token}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText('tok', tokenModal.token)}
                    className={secondaryBtnCls}
                  >
                    {copiedKey === 'tok' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
              </div>
              <div>
                <div className="font-semibold text-slate-700 mb-1">ZKTeco / eSSL ADMS Push URL</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 bg-slate-100 border border-slate-200 rounded p-2 font-mono break-all">
                    {tokenModal.adms_url}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText('adms', tokenModal.adms_url)}
                    className={secondaryBtnCls}
                  >
                    {copiedKey === 'adms' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
              </div>
              <div>
                <div className="font-semibold text-slate-700 mb-1">Local LAN Bridge Endpoint (POST JSON)</div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 bg-slate-100 border border-slate-200 rounded p-2 font-mono break-all">
                    {tokenModal.bridge_url}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText('bridge', tokenModal.bridge_url)}
                    className={secondaryBtnCls}
                  >
                    {copiedKey === 'bridge' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
              </div>
            </div>
            <div className="flex justify-end pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setTokenModal(null)} className={primaryBtnCls}>
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Sync / Historical Range Modal */}
      <Modal
        open={Boolean(syncModalDevice)}
        onClose={() => setSyncModalDevice(null)}
        title={`Sync Punching Machine — ${syncModalDevice?.device_code || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleRunDeviceSync} className="space-y-4">
          <p className="text-xs text-slate-600">
            Select a date range to pull real machine events (for Cloud/HTTP pull devices) or check stored live events (for ADMS/LAN Bridge push devices). Existing duplicates are skipped safely.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>From Date</label>
              <input
                type="date"
                required
                value={syncFromDate}
                onChange={(e) => setSyncFromDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>To Date</label>
              <input
                type="date"
                required
                value={syncToDate}
                onChange={(e) => setSyncToDate(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setSyncModalDevice(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={syncingDevice} className={primaryBtnCls}>
              {syncingDevice ? 'Syncing...' : 'Run Sync'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Device Sync Logs Modal */}
      <Modal
        open={Boolean(logsModalDevice)}
        onClose={() => setLogsModalDevice(null)}
        title={`Sync & Heartbeat Logs — ${logsModalDevice?.device_code || ''}`}
        maxWidth="max-w-3xl"
      >
        {loadingLogs ? (
          <div className="p-6 text-center text-sm text-slate-500">Loading logs...</div>
        ) : deviceLogs.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">No sync logs recorded for this device yet.</div>
        ) : (
          <div className="overflow-x-auto max-h-[60vh]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-2.5 py-2">Time</th>
                  <th className="px-2.5 py-2">Type / By</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="px-2.5 py-2">Inserted / Dup</th>
                  <th className="px-2.5 py-2">Details / Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {deviceLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-2.5 py-2 whitespace-nowrap">{fmtTs(l.completed_at || l.started_at)}</td>
                    <td className="px-2.5 py-2">
                      <div className="font-medium text-slate-800">{l.sync_type}</div>
                      <div className="text-[11px] text-slate-500">{l.triggered_by_name || 'System'}</div>
                    </td>
                    <td className="px-2.5 py-2">
                      <StatusText status={l.status === 'success' ? 'Completed' : l.status === 'partial' ? 'Pending' : 'Failed'} />
                    </td>
                    <td className="px-2.5 py-2 font-mono">
                      +{l.inserted_punches} / {l.duplicate_punches} dup
                    </td>
                    <td className="px-2.5 py-2 text-slate-600">
                      {l.error_message ||
                        (l.unmapped_emp_codes.length > 0
                          ? `Unmapped IDs: ${l.unmapped_emp_codes.join(', ')}`
                          : l.from_date
                          ? `Range ${l.from_date} to ${l.to_date}`
                          : 'OK')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* Per-Device Access Permissions Modal */}
      <Modal
        open={Boolean(accessModalDevice)}
        onClose={() => setAccessModalDevice(null)}
        title={`Device Access Permissions — ${accessModalDevice?.device_code || ''}`}
        maxWidth="max-w-xl"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Grant specific authorized managers permission to view sync logs or trigger sync on this machine. Device credentials, tokens, and configuration remain strictly Admin-only.
          </p>
          <form onSubmit={handleSaveAccessGrant} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end bg-slate-50 p-3 rounded border border-slate-200">
            <div className="sm:col-span-3">
              <label className={labelCls}>Select Authorized User</label>
              <select
                required
                value={grantUserId}
                onChange={(e) => setGrantUserId(e.target.value)}
                className={inputCls}
              >
                <option value="">-- Choose Manager / Staff --</option>
                {eligibleUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.role}) — {u.email}
                  </option>
                ))}
              </select>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={grantViewLogs}
                onChange={(e) => setGrantViewLogs(e.target.checked)}
                className="rounded border-slate-300"
              />
              View Logs
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={grantTriggerSync}
                onChange={(e) => setGrantTriggerSync(e.target.checked)}
                className="rounded border-slate-300"
              />
              Trigger Sync
            </label>
            <button type="submit" disabled={savingAccess} className={primaryBtnCls}>
              {savingAccess ? 'Saving...' : 'Grant Access'}
            </button>
          </form>

          <div className="divide-y divide-slate-200 border border-slate-200 rounded">
            {accessGrants.length === 0 ? (
              <div className="p-4 text-xs text-slate-500 text-center">
                Admin-only access (no non-admin users granted yet).
              </div>
            ) : (
              accessGrants.map((g) => (
                <div key={g.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900">
                      {g.user_name} <span className="text-slate-500 font-normal">({g.user_role})</span>
                    </div>
                    <div className="text-slate-500">
                      {g.can_view_logs ? 'View Logs' : ''}
                      {g.can_view_logs && g.can_trigger_sync ? ' · ' : ''}
                      {g.can_trigger_sync ? 'Trigger Sync' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRevokeAccess(g.user_id)}
                    className="text-red-600 hover:underline font-medium"
                  >
                    Revoke
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      {/* Record Immutable Punch Correction Modal */}
      <Modal
        open={corrModalOpen}
        onClose={() => setCorrModalOpen(false)}
        title="Record Separate Admin Punch Correction"
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleCreateCorrection} className="space-y-3">
          <InlineAlert
            type="info"
            message="The original raw machine punch is preserved immutably. Your correction is saved in a separate audited table."
          />
          <div>
            <label className={labelCls}>Original Raw Machine Punch *</label>
            <select
              required
              value={corrRawPunchId}
              onChange={(e) => setCorrRawPunchId(e.target.value)}
              className={inputCls}
            >
              <option value="">-- Select Raw Machine Event --</option>
              {rawPunches.map((rp) => (
                <option key={rp.id} value={rp.id}>
                  #{rp.id} | {rp.punch_timestamp} | {rp.worker_name || rp.device_emp_name || rp.device_emp_code} (Emp {rp.device_emp_code}) [{rp.punch_direction || 'PUNCH'}]
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Correction Type *</label>
              <select
                value={corrType}
                onChange={(e) => setCorrType(e.target.value as typeof corrType)}
                className={inputCls}
              >
                <option value="TIME_ADJUSTMENT">Time Adjustment</option>
                <option value="DIRECTION_FIX">Direction Fix (IN / OUT)</option>
                <option value="MISSING_IN">Missing IN Note</option>
                <option value="MISSING_OUT">Missing OUT Note</option>
                <option value="REMARK_ONLY">Audit Remark Only</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Corrected Direction</label>
              <select
                value={corrDirection}
                onChange={(e) => setCorrDirection(e.target.value as typeof corrDirection)}
                className={inputCls}
              >
                <option value="">-- Keep / N/A --</option>
                <option value="IN">IN</option>
                <option value="OUT">OUT</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Corrected Timestamp (YYYY-MM-DD HH:MM:SS)</label>
            <input
              type="text"
              value={corrTimestamp}
              onChange={(e) => setCorrTimestamp(e.target.value)}
              placeholder="e.g. 2026-12-12 09:05:00"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Mandatory Admin Reason *</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={corrReason}
              onChange={(e) => setCorrReason(e.target.value)}
              placeholder="Explain why this correction is required (stored in permanent audit log)..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setCorrModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={savingCorr} className={primaryBtnCls}>
              {savingCorr ? 'Recording...' : 'Save Audited Correction'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
