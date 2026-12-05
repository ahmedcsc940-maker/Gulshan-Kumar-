import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { formatINR } from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  Modal,
  SectionHeader,
  StatCell,
  StatusText,
  dangerBtnCls,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

interface LocOpt {
  id: number;
  name: string;
}

interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
}

interface AttendanceBatchRow {
  batch_key: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  client_name: string;
  month: string;
  batch_status: 'Draft' | 'Submitted' | 'Approved' | 'Rejected';
  total_entries: number;
  worker_count: number;
  draft_count: number;
  submitted_count: number;
  approved_count: number;
  rejected_count: number;
  present_days: number;
  half_days: number;
  absent_days: number;
  leave_days: number;
  total_worked_days: number;
  total_overtime_hours: number;
  earned_wages: number;
  submitted_by_name: string | null;
  submitted_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejected_by_name: string | null;
  rejected_at: string | null;
  rejection_reason: string;
  has_locked_payroll: boolean;
}

interface BatchCounts {
  pending_batches: number;
  draft_batches: number;
  approved_batches: number;
  rejected_batches: number;
  total_batches: number;
}

interface BatchWorkerRow {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  work_type: string;
  daily_wage: number;
  present_days: number;
  half_days: number;
  absent_days: number;
  leave_days: number;
  off_holiday_days: number;
  overtime_hours: number;
  worked_days: number;
  earned_wages: number;
  approval_status: string;
  rejection_reason: string;
}

interface BatchDailyRow {
  id: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  attendance_date: string;
  status: string;
  working_hours: number;
  overtime_hours: number;
  punch_reference: string;
  remarks: string;
  approval_status: string;
  submitted_by_name: string | null;
  approved_by_name: string | null;
  rejected_by_name: string | null;
  rejection_reason: string;
}

export function AttendanceApprovalModule({
  user,
  onNavigate,
  onCountsChanged,
}: {
  user: AuthUser;
  onNavigate?: (moduleId: string) => void;
  onCountsChanged?: (pendingCount: number) => void;
}) {
  const isAdmin = user.role === 'admin';
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [batches, setBatches] = useState<AttendanceBatchRow[]>([]);
  const [counts, setCounts] = useState<BatchCounts>({
    pending_batches: 0,
    draft_batches: 0,
    approved_batches: 0,
    rejected_batches: 0,
    total_batches: 0,
  });

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'Approved' | 'Rejected' | 'Draft'>('all');
  const [filterLocation, setFilterLocation] = useState('');
  const [filterContract, setFilterContract] = useState('');
  const [filterMonth, setFilterMonth] = useState('');

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'workers' | 'daily'>('workers');
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailWorkers, setDetailWorkers] = useState<BatchWorkerRow[]>([]);
  const [detailRecords, setDetailRecords] = useState<BatchDailyRow[]>([]);

  const [rejectTarget, setRejectTarget] = useState<AttendanceBatchRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [lastApprovedBatch, setLastApprovedBatch] = useState<{ location_name: string; month: string } | null>(null);

  async function loadBase() {
    try {
      const [locRes, conRes] = await Promise.all([
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setLocations(locRes.locations || []);
      setContracts(conRes.contracts || []);
    } catch {
      // Non-blocking
    }
  }

  async function loadBatches() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (filterLocation) qs.set('location_id', filterLocation);
      if (filterContract) qs.set('contract_id', filterContract);
      if (filterMonth) qs.set('month', filterMonth);

      const res = await apiFetch<{ batches: AttendanceBatchRow[]; counts: BatchCounts }>(
        `/api/attendance/approvals?${qs.toString()}`
      );
      setBatches(res.batches || []);
      if (res.counts) {
        setCounts(res.counts);
        onCountsChanged?.(res.counts.pending_batches);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance approvals');
    } finally {
      setLoading(false);
    }
  }

  async function loadBatchDetails(batch: AttendanceBatchRow) {
    setDetailsLoading(true);
    try {
      const qs = new URLSearchParams({
        location_id: String(batch.location_id),
        month: batch.month,
        contract_id: batch.contract_id ? String(batch.contract_id) : '0',
      });
      const res = await apiFetch<{ workers: BatchWorkerRow[]; records: BatchDailyRow[] }>(
        `/api/attendance/approvals/details?${qs.toString()}`
      );
      setDetailWorkers(res.workers || []);
      setDetailRecords(res.records || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load batch attendance details');
    } finally {
      setDetailsLoading(false);
    }
  }

  useEffect(() => {
    loadBase();
  }, []);

  useEffect(() => {
    loadBatches();
  }, [statusFilter, filterLocation, filterContract, filterMonth]);

  function toggleExpand(batch: AttendanceBatchRow) {
    if (expandedKey === batch.batch_key) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(batch.batch_key);
    setDetailTab('workers');
    void loadBatchDetails(batch);
  }

  async function handleApproveBatch(batch: AttendanceBatchRow) {
    if (!isAdmin) return;
    setError('');
    setSuccess('');
    setBusyKey(batch.batch_key);
    try {
      const res = await apiFetch<{
        approvedCount: number;
        workerCount: number;
        workedDays: number;
        approved_by: string;
      }>('/api/attendance/approve', {
        method: 'POST',
        body: {
          location_id: batch.location_id,
          contract_id: batch.contract_id,
          exact_contract: true,
          month: batch.month,
        },
      });
      setLastApprovedBatch({ location_name: batch.location_name, month: batch.month });
      setSuccess(
        `Approved ${res.approvedCount} attendance record(s) for ${batch.location_name} (${batch.work_order_number} · ${batch.month}) — ${res.workerCount} worker(s), ${res.workedDays} worked days unlocked for Monthly Payroll.`
      );
      await loadBatches();
      if (expandedKey === batch.batch_key) {
        await loadBatchDetails(batch);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to approve attendance batch');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRejectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || !rejectTarget) return;
    setError('');
    setSuccess('');
    setBusyKey(rejectTarget.batch_key);
    try {
      const res = await apiFetch<{ rejectedCount: number }>('/api/attendance/reject', {
        method: 'POST',
        body: {
          location_id: rejectTarget.location_id,
          contract_id: rejectTarget.contract_id,
          exact_contract: true,
          month: rejectTarget.month,
          reason: rejectReason,
        },
      });
      const rejectedBatch = rejectTarget;
      setRejectTarget(null);
      setRejectReason('');
      setLastApprovedBatch(null);
      setSuccess(
        `Rejected ${res.rejectedCount} attendance record(s) for ${rejectedBatch.location_name} (${rejectedBatch.month}). Site Manager can now correct and resubmit.`
      );
      await loadBatches();
      if (expandedKey === rejectedBatch.batch_key) {
        await loadBatchDetails(rejectedBatch);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reject attendance');
    } finally {
      setBusyKey(null);
    }
  }

  const filteredContracts = contracts.filter(
    (c) => !filterLocation || c.location_id === Number(filterLocation)
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Attendance Approval"
        subtitle="Review site-wise and work-order-wise submitted attendance before unlocking worked days for Monthly Payroll."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('attendance')}
                  className={secondaryBtnCls}
                >
                  <CalendarCheck className="w-4 h-4" />
                  Attendance Register
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('payroll')}
                  className={primaryBtnCls}
                >
                  Monthly Payroll
                  <ArrowRight className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        }
      />

      {!isAdmin && (
        <InlineAlert
          type="info"
          message="Only Admin can approve or reject attendance batches. You can review submission statuses for your assigned locations below."
        />
      )}

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

      {success && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
            <span>{success}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {lastApprovedBatch && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('payroll')}
                className="px-3 py-1.5 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md inline-flex items-center gap-1.5"
              >
                Generate Payroll for {lastApprovedBatch.month}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSuccess('');
                setLastApprovedBatch(null);
              }}
              className="text-xs font-medium text-emerald-800 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Pending Approval (Submitted)"
          value={counts.pending_batches}
          subtext="Awaiting Admin verification"
          tone={counts.pending_batches > 0 ? 'warning' : 'default'}
        />
        <StatCell
          label="Approved Batches"
          value={counts.approved_batches}
          subtext="Unlocked for Monthly Payroll"
          tone="positive"
        />
        <StatCell
          label="Rejected Batches"
          value={counts.rejected_batches}
          subtext="Returned to Manager for correction"
          tone={counts.rejected_batches > 0 ? 'danger' : 'default'}
        />
        <StatCell
          label="Draft (Unsubmitted)"
          value={counts.draft_batches}
          subtext="Saved in Attendance Register"
        />
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
          {(
            [
              { id: 'all', label: `All (${counts.total_batches})` },
              { id: 'pending', label: `Pending Approval (${counts.pending_batches})` },
              { id: 'Approved', label: `Approved (${counts.approved_batches})` },
              { id: 'Rejected', label: `Rejected (${counts.rejected_batches})` },
              { id: 'Draft', label: `Draft (${counts.draft_batches})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setStatusFilter(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                statusFilter === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterLocation}
            onChange={(e) => {
              setFilterLocation(e.target.value);
              setFilterContract('');
            }}
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          >
            <option value="">All Sites</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <select
            value={filterContract}
            onChange={(e) => setFilterContract(e.target.value)}
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          >
            <option value="">All Work Orders</option>
            {filteredContracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.work_order_number}
              </option>
            ))}
          </select>
          <input
            type="month"
            value={filterMonth}
            onChange={(e) => setFilterMonth(e.target.value)}
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          />
          {filterMonth && (
            <button
              type="button"
              onClick={() => setFilterMonth('')}
              className="px-2.5 py-1.5 text-xs text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Clear Month
            </button>
          )}
          <button type="button" onClick={loadBatches} className={secondaryBtnCls}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Batches List */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
          Loading attendance approval queue...
        </div>
      ) : batches.length === 0 ? (
        <EmptyState
          title="No Attendance Batches Match This Filter"
          description="Mark and submit daily worker attendance in the Attendance Register to review and approve it here before generating monthly payroll."
          actionLabel={onNavigate ? 'Open Attendance Register' : undefined}
          onAction={onNavigate ? () => onNavigate('attendance') : undefined}
        />
      ) : (
        <div className="space-y-4">
          {batches.map((b) => {
            const isExpanded = expandedKey === b.batch_key;
            const canApprove = isAdmin && (b.submitted_count > 0 || b.draft_count > 0);
            const canReject = isAdmin && !b.has_locked_payroll && b.batch_status !== 'Rejected';
            const isBusy = busyKey === b.batch_key;

            return (
              <div
                key={b.batch_key}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-2xs"
              >
                <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="font-mono text-sm font-semibold text-[#0B4EA2]">{b.month}</span>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <h3 className="text-base font-semibold text-slate-900 truncate">{b.location_name}</h3>
                      <span className="text-xs font-mono text-slate-600 bg-slate-100 px-2 py-0.5 rounded">
                        {b.work_order_number}
                      </span>
                      <StatusText status={b.batch_status} />
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span>
                        Workers: <strong className="font-mono text-slate-900">{b.worker_count}</strong>
                      </span>
                      <span>
                        Worked Days: <strong className="font-mono text-slate-900">{b.total_worked_days}</strong>
                      </span>
                      <span>
                        Present/Half/Absent/Leave:{' '}
                        <strong className="font-mono text-slate-800">
                          {b.present_days}P / {b.half_days}H / {b.absent_days}A / {b.leave_days}L
                        </strong>
                      </span>
                      <span>
                        OT Hours: <strong className="font-mono text-[#0B4EA2]">{b.total_overtime_hours}h</strong>
                      </span>
                      <span>
                        Est. Normal Wages: <strong className="font-mono text-slate-900">{formatINR(b.earned_wages)}</strong>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <span>
                        Records: {b.total_entries} total (
                        {b.submitted_count > 0 && <span className="text-amber-700 font-medium">{b.submitted_count} Submitted</span>}
                        {b.submitted_count > 0 && (b.draft_count > 0 || b.approved_count > 0 || b.rejected_count > 0) && ', '}
                        {b.draft_count > 0 && <span className="text-slate-700 font-medium">{b.draft_count} Draft</span>}
                        {b.draft_count > 0 && (b.approved_count > 0 || b.rejected_count > 0) && ', '}
                        {b.approved_count > 0 && <span className="text-emerald-700 font-medium">{b.approved_count} Approved</span>}
                        {b.approved_count > 0 && b.rejected_count > 0 && ', '}
                        {b.rejected_count > 0 && <span className="text-red-700 font-medium">{b.rejected_count} Rejected</span>}
                        )
                      </span>
                      {b.submitted_by_name && b.submitted_at && (
                        <span>
                          Submitted by <strong className="text-slate-700">{b.submitted_by_name}</strong> ({b.submitted_at})
                        </span>
                      )}
                      {b.approved_by_name && b.approved_at && b.batch_status === 'Approved' && (
                        <span className="text-emerald-700">
                          Approved by <strong>{b.approved_by_name}</strong> ({b.approved_at})
                        </span>
                      )}
                      {b.rejected_by_name && b.rejected_at && b.batch_status === 'Rejected' && (
                        <span className="text-red-700">
                          Rejected by <strong>{b.rejected_by_name}</strong> ({b.rejected_at})
                        </span>
                      )}
                    </div>

                    {b.batch_status === 'Rejected' && b.rejection_reason && (
                      <div className="mt-2 bg-red-50 border border-red-200 rounded px-3 py-2 text-xs text-red-800">
                        <strong>Rejection Reason:</strong> {b.rejection_reason}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleExpand(b)}
                      className={secondaryBtnCls}
                    >
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      {isExpanded ? 'Hide Breakdown' : 'Review Workers'}
                    </button>

                    {canApprove && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleApproveBatch(b)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md transition-colors"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        {isBusy ? 'Approving...' : 'Approve Attendance'}
                      </button>
                    )}

                    {canReject && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setRejectTarget(b);
                          setRejectReason('');
                        }}
                        className={dangerBtnCls}
                      >
                        <XCircle className="w-4 h-4" />
                        Reject
                      </button>
                    )}

                    {b.batch_status === 'Approved' && onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('payroll')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#0B4EA2] bg-[#0B4EA2]/5 hover:bg-[#0B4EA2]/10 border border-[#0B4EA2]/25 rounded-md"
                      >
                        Monthly Payroll
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {b.has_locked_payroll && (
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                        <Clock className="w-3.5 h-3.5" />
                        Payroll Locked
                      </span>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-slate-200 bg-slate-50/60 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-md">
                        <button
                          type="button"
                          onClick={() => setDetailTab('workers')}
                          className={`px-3 py-1 text-xs font-medium rounded ${
                            detailTab === 'workers' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                          }`}
                        >
                          Worker Summary ({detailWorkers.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailTab('daily')}
                          className={`px-3 py-1 text-xs font-medium rounded ${
                            detailTab === 'daily' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600'
                          }`}
                        >
                          Daily Entries ({detailRecords.length})
                        </button>
                      </div>
                    </div>

                    {detailsLoading ? (
                      <div className="py-6 text-center text-xs text-slate-500">Loading worker attendance details...</div>
                    ) : detailTab === 'workers' ? (
                      <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                              <th className="py-2.5 px-3">Worker</th>
                              <th className="py-2.5 px-3 text-right">Daily Wage</th>
                              <th className="py-2.5 px-3 text-right">Present</th>
                              <th className="py-2.5 px-3 text-right">Half</th>
                              <th className="py-2.5 px-3 text-right">Absent</th>
                              <th className="py-2.5 px-3 text-right">Leave/Off</th>
                              <th className="py-2.5 px-3 text-right">OT Hrs</th>
                              <th className="py-2.5 px-3 text-right">Worked Days</th>
                              <th className="py-2.5 px-3 text-right">Est. Wages</th>
                              <th className="py-2.5 px-3">Approval Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {detailWorkers.map((w) => (
                              <tr key={w.worker_id} className="hover:bg-slate-50">
                                <td className="py-2.5 px-3">
                                  <div className="font-medium text-slate-900">{w.worker_name}</div>
                                  <div className="font-mono text-[11px] text-slate-500">
                                    {w.staff_code ? `${w.staff_code} · ` : ''}
                                    {w.work_type}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatINR(w.daily_wage)}</td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">{w.present_days}</td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-700">{w.half_days}</td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-700">{w.absent_days}</td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                                  {w.leave_days} / {w.off_holiday_days}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0B4EA2]">{w.overtime_hours}</td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                                  {w.worked_days}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">
                                  {formatINR(w.earned_wages)}
                                </td>
                                <td className="py-2.5 px-3">
                                  <StatusText status={w.approval_status} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="bg-white border border-slate-200 rounded-md overflow-x-auto max-h-96 overflow-y-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                            <tr>
                              <th className="py-2.5 px-3">Date</th>
                              <th className="py-2.5 px-3">Worker</th>
                              <th className="py-2.5 px-3">Attendance</th>
                              <th className="py-2.5 px-3 text-right">Hrs / OT</th>
                              <th className="py-2.5 px-3">Approval Status</th>
                              <th className="py-2.5 px-3">Remarks / Punch</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {detailRecords.map((r) => (
                              <tr key={r.id} className="hover:bg-slate-50">
                                <td className="py-2 px-3 font-mono">{r.attendance_date}</td>
                                <td className="py-2 px-3 font-medium text-slate-900">
                                  {r.worker_name}{' '}
                                  {r.staff_code && <span className="font-mono text-slate-500">({r.staff_code})</span>}
                                </td>
                                <td className="py-2 px-3">
                                  <StatusText status={r.status} />
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums">
                                  {r.working_hours}h / {r.overtime_hours}h OT
                                </td>
                                <td className="py-2 px-3">
                                  <StatusText status={r.approval_status} />
                                </td>
                                <td className="py-2 px-3 text-slate-600">
                                  {r.punch_reference ? <span className="font-mono">[{r.punch_reference}] </span> : null}
                                  {r.remarks || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Reject Modal */}
      <Modal
        open={Boolean(rejectTarget)}
        title="Reject Attendance Batch"
        subtitle={
          rejectTarget
            ? `${rejectTarget.location_name} · ${rejectTarget.work_order_number} · ${rejectTarget.month}`
            : ''
        }
        onClose={() => setRejectTarget(null)}
      >
        <form onSubmit={handleRejectSubmit} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
            Rejecting this attendance batch returns it to the Site Manager for correction and blocks Monthly Payroll generation until it is corrected, resubmitted, and approved.
          </div>
          <div>
            <label className={labelCls}>Rejection Reason (Required) *</label>
            <textarea
              rows={3}
              required
              minLength={5}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain what needs correction (e.g., verify OT hours for 12-Dec or missing half-day entry)..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRejectTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey !== null || rejectReason.trim().length < 5}
              className="px-4 py-2 text-sm font-medium text-white bg-[#D32F2F] hover:bg-[#B71C1C] disabled:opacity-50 rounded-md"
            >
              Confirm Rejection
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
