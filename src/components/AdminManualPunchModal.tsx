import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Fingerprint,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { TODAY_ISO } from '../lib/exportUtils';
import {
  EmptyState,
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

export interface ManualPunchBadgeItem {
  id: number;
  punch_date?: string;
  punch_time: string;
  punch_direction: string;
  reason: string;
  created_by_name: string;
  created_at?: string;
}

export interface AdminPunchTarget {
  worker_id?: number | null;
  device_emp_code?: string;
  worker_name?: string;
  staff_code?: string;
  attendance_date?: string;
  first_in?: string;
  last_out?: string;
  total_punches?: number;
  contract_id?: number | null;
  work_order_number?: string;
  existing_approval_status?: string;
  manual_punches?: ManualPunchBadgeItem[];
}

interface WorkerOpt {
  id: number;
  staff_code: string;
  name: string;
  location_id: number | null;
  contract_id: number | null;
  location_name: string;
  work_order_number: string;
  device_emp_code: string;
}

interface ContractOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  location_name: string;
}

const REASON_PRESETS = [
  'Forgot to punch out',
  'Forgot to punch in',
  'Punching machine did not scan',
  'Worked at alternate site / field duty',
  'Power / network outage at gate',
];

function suggestPunchTimes(target: AdminPunchTarget | null): { inTime: string; outTime: string } {
  if (!target) return { inTime: '09:00', outTime: '18:00' };
  const hasIn = Boolean(target.first_in && target.first_in.trim() && target.first_in !== '—');
  const hasOut = Boolean(target.last_out && target.last_out.trim() && target.last_out !== '—');
  if (hasIn && !hasOut) {
    // Only single punch exists — if it's afternoon/evening (>= 13:00), likely missing IN; otherwise missing OUT
    const hour = Number((target.first_in || '').split(':')[0]);
    if (!Number.isNaN(hour) && hour >= 13) {
      return { inTime: '09:00', outTime: '' };
    }
    return { inTime: '', outTime: '18:00' };
  }
  if (!hasIn && hasOut) {
    return { inTime: '09:00', outTime: '' };
  }
  if (!hasIn && !hasOut) {
    return { inTime: '09:00', outTime: '18:00' };
  }
  return { inTime: '', outTime: '' };
}

export function AdminManualPunchModal({
  open,
  target,
  onClose,
  onSaved,
}: {
  open: boolean;
  target: AdminPunchTarget | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { activeContractId } = useActiveWorkOrder();

  const [workers, setWorkers] = useState<WorkerOpt[]>([]);
  const [contracts, setContracts] = useState<ContractOpt[]>([]);
  const [loadingOpts, setLoadingOpts] = useState(false);

  const [selectedWorkerId, setSelectedWorkerId] = useState('');
  const [manualEmpCode, setManualEmpCode] = useState('');
  const [punchDate, setPunchDate] = useState(TODAY_ISO());
  const [inTime, setInTime] = useState('');
  const [outTime, setOutTime] = useState('');
  const [outNextDay, setOutNextDay] = useState(false);
  const [contractId, setContractId] = useState('');
  const [reason, setReason] = useState('Forgot to punch out');
  const [overrideApproved, setOverrideApproved] = useState(false);
  const [existingManualPunches, setExistingManualPunches] = useState<ManualPunchBadgeItem[]>([]);

  const [saving, setSaving] = useState(false);
  const [undoingId, setUndoingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const isLockedTarget = Boolean(target && (target.worker_id || target.device_emp_code));

  useEffect(() => {
    if (!open) return;
    setError('');
    const suggested = suggestPunchTimes(target);
    setSelectedWorkerId(target?.worker_id ? String(target.worker_id) : '');
    setManualEmpCode(target?.device_emp_code || '');
    setPunchDate(target?.attendance_date || TODAY_ISO());
    setInTime(suggested.inTime);
    setOutTime(suggested.outTime);
    setOutNextDay(false);
    setContractId(target?.contract_id ? String(target.contract_id) : activeContractId || '');
    setReason(suggested.inTime && !suggested.outTime ? 'Forgot to punch in' : 'Forgot to punch out');
    setOverrideApproved(target?.existing_approval_status === 'Approved');
    setExistingManualPunches(target?.manual_punches || []);

    let cancelled = false;
    setLoadingOpts(true);
    apiFetch<{ workers: WorkerOpt[]; contracts: ContractOpt[] }>('/api/biometric/missing-punches', {
      skipActiveWorkOrder: true,
    })
      .then((res) => {
        if (cancelled) return;
        setWorkers(res.workers || []);
        setContracts(res.contracts || []);
      })
      .catch(() => {
        // Non-fatal if options fail; locked target still submits cleanly
      })
      .finally(() => {
        if (!cancelled) setLoadingOpts(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, target, activeContractId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!punchDate) {
      setError('Please select a valid punch date.');
      return;
    }
    if (!selectedWorkerId && !manualEmpCode.trim()) {
      setError('Please select a worker or enter a punching machine Employee ID.');
      return;
    }
    if (!inTime.trim() && !outTime.trim()) {
      setError('Please enter at least one Punch-In or Punch-Out time.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        inserted_punches: Array<{ id: number; punch_time: string; punch_direction: string }>;
        recalculated_day: {
          first_in: string;
          last_out: string;
          working_hours: number;
          status: string;
          missing_punch: boolean;
        } | null;
        attendance_updated: boolean;
      }>('/api/biometric/manual-punch', {
        method: 'POST',
        body: JSON.stringify({
          worker_id: selectedWorkerId ? Number(selectedWorkerId) : undefined,
          device_emp_code: manualEmpCode.trim() || undefined,
          worker_name: target?.worker_name || undefined,
          punch_date: punchDate,
          in_time: inTime.trim() || undefined,
          out_time: outTime.trim() || undefined,
          out_next_day: outNextDay,
          contract_id: contractId ? Number(contractId) : undefined,
          reason: reason.trim() || 'Admin missing punch entry',
          sync_to_attendance: true,
          override_approved: overrideApproved,
        }),
      });

      const summaryPunches = res.inserted_punches.map((p) => `${p.punch_direction} ${p.punch_time}`).join(' & ');
      const day = res.recalculated_day;
      const msg = day
        ? `Admin punch saved (${summaryPunches}) for ${punchDate} → Recalculated: In ${day.first_in || '—'} / Out ${day.last_out || '—'} (${day.working_hours}h · ${day.status}).`
        : `Admin punch saved (${summaryPunches}) for ${punchDate}.`;
      onSaved(msg);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save Admin manual punch.');
    } finally {
      setSaving(false);
    }
  }

  async function handleUndoManualPunch(id: number) {
    setUndoingId(id);
    setError('');
    try {
      await apiFetch(`/api/biometric/manual-punch/${id}`, { method: 'DELETE' });
      setExistingManualPunches((prev) => prev.filter((p) => p.id !== id));
      onSaved(`Removed Admin manual punch #${id} and recalculated attendance.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove manual punch.');
    } finally {
      setUndoingId(null);
    }
  }

  return (
    <Modal
      open={open}
      title={
        isLockedTarget
          ? `Admin Manual Punch — ${target?.worker_name || target?.device_emp_code}`
          : 'Admin Manual Punch (Missing Punch Entry)'
      }
      onClose={onClose}
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        {isLockedTarget ? (
          <div className="bg-amber-50/70 border border-amber-200 rounded-md p-3 text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600">Worker:</span>
              <span className="font-semibold text-slate-900">
                {target?.worker_name || target?.device_emp_code}
                {target?.staff_code ? ` (${target.staff_code})` : ''}
              </span>
            </div>
            {target?.device_emp_code && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Machine EmpCode:</span>
                <span className="font-mono font-semibold text-[#0B4EA2]">{target.device_emp_code}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600">Existing Machine Punches ({punchDate}):</span>
              <span className="font-mono text-slate-900">
                In: <strong>{target?.first_in || 'Missing'}</strong> · Out:{' '}
                <strong>{target?.last_out || 'Missing'}</strong>
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label className={labelCls}>Select Worker (Manpower List) *</label>
              <select
                value={selectedWorkerId}
                onChange={(e) => {
                  const wid = e.target.value;
                  setSelectedWorkerId(wid);
                  const w = workers.find((x) => String(x.id) === wid);
                  if (w) {
                    setManualEmpCode(w.device_emp_code || '');
                    if (w.contract_id && !contractId) {
                      setContractId(String(w.contract_id));
                    }
                  }
                }}
                className={inputCls}
                disabled={loadingOpts}
              >
                <option value="">
                  {loadingOpts ? 'Loading workers...' : '— Select worker from Manpower —'}
                </option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.staff_code ? `${w.staff_code} · ` : ''}
                    {w.name}
                    {w.device_emp_code ? ` [Bio: ${w.device_emp_code}]` : ''}
                    {w.work_order_number ? ` · ${w.work_order_number}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Or Machine EmpCode (Optional for Unmatched Machine IDs)</label>
              <input
                type="text"
                value={manualEmpCode}
                onChange={(e) => setManualEmpCode(e.target.value)}
                placeholder="e.g. 1042"
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>Punch Date *</label>
            <input
              type="date"
              required
              value={punchDate}
              onChange={(e) => setPunchDate(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </div>
          <div>
            <label className={labelCls}>Add Punch-In (Optional)</label>
            <input
              type="time"
              value={inTime}
              onChange={(e) => setInTime(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </div>
          <div>
            <label className={labelCls}>Add Punch-Out (Optional)</label>
            <input
              type="time"
              value={outTime}
              onChange={(e) => setOutTime(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={outNextDay}
            onChange={(e) => setOutNextDay(e.target.checked)}
            className="rounded border-slate-300"
          />
          Punch-Out is on the next morning (Overnight / Night Shift)
        </label>

        {contracts.length > 0 && (
          <div>
            <label className={labelCls}>Work Order (Optional Override)</label>
            <select value={contractId} onChange={(e) => setContractId(e.target.value)} className={inputCls}>
              <option value="">Keep worker&apos;s default / assigned Work Order</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number} — {c.location_name} ({c.client_name})
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className={labelCls}>Reason / Audit Note</label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is Admin punching manually?"
            className={inputCls}
          />
          <div className="flex flex-wrap gap-1.5 mt-1.5">
            {REASON_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setReason(preset)}
                className="text-[11px] px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={overrideApproved}
            onChange={(e) => setOverrideApproved(e.target.checked)}
            className="rounded border-slate-300"
          />
          Update Attendance Register even if this date was already Approved
        </label>

        {existingManualPunches.length > 0 && (
          <div className="bg-blue-50/70 border border-blue-200 rounded-md p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-800">
              Existing Admin Manual Punches on {punchDate}
            </div>
            <div className="space-y-1.5">
              {existingManualPunches.map((mp) => (
                <div
                  key={mp.id}
                  className="flex items-center justify-between gap-2 text-xs bg-white border border-blue-100 rounded px-2.5 py-1.5"
                >
                  <div>
                    <span className="font-mono font-semibold text-[#0B4EA2]">
                      {mp.punch_direction} {mp.punch_time}
                    </span>
                    <span className="text-slate-500 ml-2">by {mp.created_by_name}</span>
                    {mp.reason && <div className="text-[11px] text-slate-500">{mp.reason}</div>}
                  </div>
                  <button
                    type="button"
                    disabled={undoingId === mp.id}
                    onClick={() => void handleUndoManualPunch(mp.id)}
                    className={dangerBtnCls}
                    title="Undo this Admin manual punch"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {undoingId === mp.id ? '...' : 'Undo'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-500">
          Original Team Office machine punches remain 100% untouched. Admin manual punches are stored separately with full audit history and automatically recalculate working hours, status, Combined Daily Report, and Attendance Register.
        </p>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onClose} className={secondaryBtnCls} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className={primaryBtnCls} disabled={saving}>
            <CheckCircle2 className="w-4 h-4" />
            {saving ? 'Saving Punch...' : 'Save Admin Punch'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface MissingQueueRow {
  attendance_date: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  status: string;
  missing_punch: boolean;
  existing_approval_status: string;
  manual_punch_count: number;
  manual_punches: ManualPunchBadgeItem[];
}

function daysAgoIso(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - days);
  return dt.toISOString().slice(0, 10);
}

export function MissingPunchesQueuePanel({
  onChanged,
}: {
  onChanged?: () => void;
}) {
  const { activeContractId } = useActiveWorkOrder();
  const [fromDate, setFromDate] = useState(daysAgoIso(14));
  const [toDate, setToDate] = useState(TODAY_ISO());
  const [search, setSearch] = useState('');
  const [subView, setSubView] = useState<'missing' | 'regularized'>('missing');

  const [loading, setLoading] = useState(true);
  const [missingRows, setMissingRows] = useState<MissingQueueRow[]>([]);
  const [regularizedRows, setRegularizedRows] = useState<MissingQueueRow[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [modalTarget, setModalTarget] = useState<AdminPunchTarget | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ from_date: fromDate, to_date: toDate });
      if (activeContractId) qs.set('contract_id', activeContractId);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<{
        missing_punches: MissingQueueRow[];
        regularized_days: MissingQueueRow[];
      }>(`/api/biometric/missing-punches?${qs.toString()}`);
      setMissingRows(res.missing_punches || []);
      setRegularizedRows(res.regularized_days || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load missing punches queue.');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, activeContractId, search]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const activeList = subView === 'missing' ? missingRows : regularizedRows;

  return (
    <div className="space-y-4">
      <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-700 space-y-0.5">
            <div className="font-semibold text-slate-900 text-sm">
              Missing Punch Queue — Admin Manual Punch
            </div>
            <div>
              Complete missing Punch-In or Punch-Out entries for any worker. Original machine punches stay untouched while hours, status, Daily Report, and Attendance Register recalculate automatically.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setModalTarget(null);
            setModalOpen(true);
          }}
          className={primaryBtnCls}
        >
          <Plus className="w-4 h-4" />
          New Admin Punch
        </button>
      </div>

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <StatCell
          label="Pending Missing Punches"
          value={missingRows.length}
          tone={missingRows.length > 0 ? 'warning' : 'positive'}
          subtext={`${fromDate} to ${toDate}`}
        />
        <StatCell
          label="Admin Regularized Days"
          value={regularizedRows.length}
          tone="positive"
          subtext="Completed with Admin Manual Punch"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div>
          <label className={labelCls}>From Date</label>
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>To Date</label>
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputCls} />
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls}>Search Worker / Machine ID / WO</label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, Staff ID, EmpCode..."
              className={`${inputCls} pl-9`}
            />
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void loadQueue()} className={secondaryBtnCls} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSubView('missing')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
            subView === 'missing'
              ? 'bg-amber-600 text-white border-amber-600'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          Pending Missing Punches ({missingRows.length})
        </button>
        <button
          type="button"
          onClick={() => setSubView('regularized')}
          className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
            subView === 'regularized'
              ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          Admin Punched History ({regularizedRows.length})
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading missing punches...</div>
      ) : activeList.length === 0 ? (
        <EmptyState
          title={subView === 'missing' ? 'No missing punches in this period' : 'No Admin manual punches yet'}
          description={
            subView === 'missing'
              ? 'All workers with machine punches in this date range have both Punch-In and Punch-Out, or use "New Admin Punch" above to manually punch a worker who missed both punches.'
              : 'Whenever Admin enters a missing Punch-In or Punch-Out, it appears here with full audit history.'
          }
          actionLabel="Add Admin Manual Punch"
          onAction={() => {
            setModalTarget(null);
            setModalOpen(true);
          }}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Worker &amp; Machine ID</th>
                <th className="py-3 px-4">Work Order / Site</th>
                <th className="py-3 px-4">Punch In / Out</th>
                <th className="py-3 px-4">Hours &amp; Status</th>
                <th className="py-3 px-4">Admin Punch Details</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeList.map((r) => (
                <tr key={`${r.attendance_date}-${r.device_emp_code}`} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                    {r.attendance_date}
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.worker_name || r.device_emp_name || r.device_emp_code}</div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {r.staff_code ? `${r.staff_code} · ` : ''}Bio ID: {r.device_emp_code}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono text-slate-800">{r.work_order_number || '—'}</div>
                    <div className="text-[11px] text-slate-500">{r.location_name || '—'}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">
                    <div>
                      In: <strong className={r.first_in ? 'text-slate-900' : 'text-amber-700'}>{r.first_in || 'Missing'}</strong>
                    </div>
                    <div>
                      Out: <strong className={r.last_out ? 'text-slate-900' : 'text-amber-700'}>{r.last_out || 'Missing'}</strong>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs whitespace-nowrap">
                    <StatusText status={r.status} />
                    <div className="font-mono text-slate-600 mt-0.5">
                      {r.working_hours}h{r.overtime_hours > 0 ? ` (+${r.overtime_hours}h OT)` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    {r.manual_punches && r.manual_punches.length > 0 ? (
                      <div className="space-y-1">
                        {r.manual_punches.map((mp) => (
                          <div key={mp.id} className="inline-flex items-center gap-1 mr-1 px-1.5 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200 text-[11px] font-medium">
                            <Fingerprint className="w-3 h-3" />
                            {mp.punch_direction} {mp.punch_time} · {mp.created_by_name}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                        <AlertTriangle className="w-3 h-3" />
                        Missing Punch ({r.total_punches} punch)
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setModalTarget({
                          worker_id: r.worker_id,
                          device_emp_code: r.device_emp_code,
                          worker_name: r.worker_name || r.device_emp_name || r.device_emp_code,
                          staff_code: r.staff_code,
                          attendance_date: r.attendance_date,
                          first_in: r.first_in,
                          last_out: r.last_out,
                          total_punches: r.total_punches,
                          contract_id: r.contract_id,
                          work_order_number: r.work_order_number,
                          existing_approval_status: r.existing_approval_status,
                          manual_punches: r.manual_punches,
                        });
                        setModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-[#0B4EA2] text-white hover:bg-[#083B7D] transition-colors"
                    >
                      <Clock className="w-3.5 h-3.5" />
                      {r.missing_punch ? 'Punch Missing In/Out' : 'Edit / Undo Punch'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AdminManualPunchModal
        open={modalOpen}
        target={modalTarget}
        onClose={() => setModalOpen(false)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadQueue();
          onChanged?.();
        }}
      />
    </div>
  );
}
