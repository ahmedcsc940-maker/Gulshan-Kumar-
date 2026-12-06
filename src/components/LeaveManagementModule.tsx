import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarOff,
  CheckCircle2,
  XCircle,
  Plus,
  Search,
  UserMinus,
  UserCheck,
  Ban,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { exportStructuredReport, TODAY_ISO, type ExportFormat } from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  Modal,
  ReportExportMenu,
  SectionHeader,
  StatCell,
  StatusText,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

const LEAVE_TYPES = [
  'Casual Leave',
  'Sick Leave',
  'Medical Leave',
  'Emergency Leave',
  'Festival / Home Leave',
  'Unpaid Leave',
] as const;

interface LeaveRequestRow {
  id: number;
  worker_id: number;
  location_id: number;
  leave_type: string;
  from_date: string;
  to_date: string;
  total_days: number;
  is_half_day: number;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
  reviewed_by: number | null;
  reviewed_by_name?: string | null;
  review_remarks: string;
  reviewed_at?: string | null;
  synced_to_attendance: number;
  created_by_name?: string | null;
  created_at: string;
  worker_name: string;
  staff_code: string;
  worker_mobile: string;
  designation: string;
  worker_is_active: number;
  location_name: string;
}

interface LeaveSummary {
  pending: number;
  approved: number;
  rejected: number;
  cancelled: number;
  total_approved_days: number;
  currently_on_leave: number;
}

interface WorkerRow {
  id: number;
  staff_code: string;
  name: string;
  designation: string;
  mobile: string;
  location_id: number;
  location_name: string;
  joining_date: string;
  leaving_date?: string;
  exit_reason?: string;
  is_active: number;
  on_leave_today?: number;
}

interface LocationOption {
  id: number;
  name: string;
}

function calcInclusiveDays(fromDate: string, toDate: string, isHalfDay: boolean): number {
  if (!fromDate || !toDate || toDate < fromDate) return 0;
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  const diff = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  if (isHalfDay && diff === 1) return 0.5;
  return diff;
}

export function LeaveManagementModule({
  user,
  onPendingCountChanged,
}: {
  user: AuthUser;
  onPendingCountChanged?: (count: number) => void;
}) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<'applications' | 'exits'>('applications');
  const [requests, setRequests] = useState<LeaveRequestRow[]>([]);
  const [summary, setSummary] = useState<LeaveSummary>({
    pending: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    total_approved_days: 0,
    currently_on_leave: 0,
  });
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Filters
  const [statusFilter, setStatusFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [leaveTypeFilter, setLeaveTypeFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [exitStatusFilter, setExitStatusFilter] = useState<'all' | 'active' | 'left'>('all');

  // Record Leave Modal
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordBusy, setRecordBusy] = useState(false);
  const [recordForm, setRecordForm] = useState({
    worker_id: '',
    leave_type: 'Casual Leave',
    from_date: TODAY_ISO(),
    to_date: TODAY_ISO(),
    is_half_day: false,
    reason: '',
    auto_approve: isAdmin,
    overwrite_present: false,
  });

  // Review (Approve / Reject) Modal
  const [reviewTarget, setReviewTarget] = useState<{
    req: LeaveRequestRow;
    action: 'approve' | 'reject';
  } | null>(null);
  const [reviewRemarks, setReviewRemarks] = useState('');
  const [reviewOverwritePresent, setReviewOverwritePresent] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);

  // Cancel Leave Modal
  const [cancelTarget, setCancelTarget] = useState<LeaveRequestRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);

  // Worker Exit / Rejoin Modals
  const [exitTarget, setExitTarget] = useState<WorkerRow | null>(null);
  const [exitForm, setExitForm] = useState({ leaving_date: TODAY_ISO(), exit_reason: '' });
  const [exitBusy, setExitBusy] = useState(false);

  const [rejoinTarget, setRejoinTarget] = useState<WorkerRow | null>(null);
  const [rejoinRemarks, setRejoinRemarks] = useState('');
  const [rejoinBusy, setRejoinBusy] = useState(false);

  async function loadAll() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (locationFilter) qs.set('location_id', locationFilter);
      if (leaveTypeFilter) qs.set('leave_type', leaveTypeFilter);
      if (monthFilter) qs.set('month', monthFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());

      const [leaveRes, workersRes, locRes, pendingRes] = await Promise.all([
        apiFetch<{ requests: LeaveRequestRow[]; summary: LeaveSummary }>(
          `/api/leave-requests${qs.toString() ? `?${qs.toString()}` : ''}`
        ),
        apiFetch<{ workers: WorkerRow[] }>('/api/workers'),
        apiFetch<{ locations: LocationOption[] }>('/api/locations'),
        apiFetch<{ pending_count: number }>('/api/leave-requests/pending-count').catch(() => ({
          pending_count: 0,
        })),
      ]);

      setRequests(leaveRes.requests || []);
      setSummary(
        leaveRes.summary || {
          pending: 0,
          approved: 0,
          rejected: 0,
          cancelled: 0,
          total_approved_days: 0,
          currently_on_leave: 0,
        }
      );
      setWorkers(workersRes.workers || []);
      setLocations(locRes.locations || []);
      onPendingCountChanged?.(pendingRes.pending_count || 0);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load leave records');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [statusFilter, locationFilter, leaveTypeFilter, monthFilter]);

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return requests;
    return requests.filter(
      (r) =>
        r.worker_name.toLowerCase().includes(q) ||
        (r.staff_code || '').toLowerCase().includes(q) ||
        (r.worker_mobile || '').toLowerCase().includes(q) ||
        (r.reason || '').toLowerCase().includes(q) ||
        (r.location_name || '').toLowerCase().includes(q)
    );
  }, [requests, searchQuery]);

  const filteredWorkers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workers.filter((w) => {
      if (locationFilter && String(w.location_id) !== locationFilter) return false;
      if (exitStatusFilter === 'active' && !w.is_active) return false;
      if (exitStatusFilter === 'left' && w.is_active) return false;
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        (w.staff_code || '').toLowerCase().includes(q) ||
        (w.mobile || '').toLowerCase().includes(q) ||
        (w.location_name || '').toLowerCase().includes(q) ||
        (w.exit_reason || '').toLowerCase().includes(q)
      );
    });
  }, [workers, locationFilter, exitStatusFilter, searchQuery]);

  const activeWorkersCount = useMemo(() => workers.filter((w) => w.is_active === 1).length, [workers]);
  const leftWorkersCount = useMemo(() => workers.filter((w) => w.is_active === 0).length, [workers]);

  const previewDays = calcInclusiveDays(recordForm.from_date, recordForm.to_date, recordForm.is_half_day);
  const singleDaySelected = Boolean(recordForm.from_date && recordForm.from_date === recordForm.to_date);

  async function handleRecordLeave(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setRecordBusy(true);
    try {
      const res = await apiFetch<{
        id: number;
        status: string;
        total_days: number;
        synced_dates?: string[];
        skipped_dates?: string[];
      }>('/api/leave-requests', {
        method: 'POST',
        body: {
          worker_id: Number(recordForm.worker_id),
          leave_type: recordForm.leave_type,
          from_date: recordForm.from_date,
          to_date: recordForm.to_date,
          is_half_day: singleDaySelected && recordForm.is_half_day,
          reason: recordForm.reason.trim(),
          auto_approve: isAdmin && recordForm.auto_approve,
          overwrite_present: isAdmin && recordForm.overwrite_present,
        },
      });
      const syncMsg =
        res.status === 'Approved'
          ? ` Synced ${res.synced_dates?.length || 0} day(s) into Attendance Register${
              res.skipped_dates?.length
                ? ` (${res.skipped_dates.length} existing Present day(s) preserved)`
                : ''
            }.`
          : '';
      setSuccess(`Leave request #${res.id} saved (${res.total_days} day(s), Status: ${res.status}).${syncMsg}`);
      setRecordOpen(false);
      setRecordForm({
        worker_id: '',
        leave_type: 'Casual Leave',
        from_date: TODAY_ISO(),
        to_date: TODAY_ISO(),
        is_half_day: false,
        reason: '',
        auto_approve: isAdmin,
        overwrite_present: false,
      });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save leave request');
    } finally {
      setRecordBusy(false);
    }
  }

  async function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!reviewTarget) return;
    setError('');
    setSuccess('');
    setReviewBusy(true);
    try {
      const res = await apiFetch<{
        status: string;
        synced_dates?: string[];
        skipped_dates?: string[];
      }>(`/api/leave-requests/${reviewTarget.req.id}/review`, {
        method: 'PATCH',
        body: {
          action: reviewTarget.action,
          review_remarks: reviewRemarks.trim(),
          overwrite_present: reviewOverwritePresent,
        },
      });
      if (reviewTarget.action === 'approve') {
        setSuccess(
          `Approved leave for ${reviewTarget.req.worker_name}. Synced ${res.synced_dates?.length || 0} day(s) into Attendance Register${
            res.skipped_dates?.length
              ? ` (${res.skipped_dates.length} existing Present day(s) kept untouched)`
              : ''
          }.`
        );
      } else {
        setSuccess(`Rejected leave request #${reviewTarget.req.id} for ${reviewTarget.req.worker_name}.`);
      }
      setReviewTarget(null);
      setReviewRemarks('');
      setReviewOverwritePresent(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to review leave request');
    } finally {
      setReviewBusy(false);
    }
  }

  async function handleCancelSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelTarget) return;
    setError('');
    setSuccess('');
    setCancelBusy(true);
    try {
      const res = await apiFetch<{ reverted_attendance_days?: number }>(
        `/api/leave-requests/${cancelTarget.id}/cancel`,
        {
          method: 'POST',
          body: { reason: cancelReason.trim() },
        }
      );
      setSuccess(
        `Cancelled leave request #${cancelTarget.id} for ${cancelTarget.worker_name}${
          res.reverted_attendance_days
            ? ` and rolled back ${res.reverted_attendance_days} leave day(s) from Attendance Register.`
            : '.'
        }`
      );
      setCancelTarget(null);
      setCancelReason('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel leave request');
    } finally {
      setCancelBusy(false);
    }
  }

  async function handleMarkWorkerLeft(e: React.FormEvent) {
    e.preventDefault();
    if (!exitTarget) return;
    setError('');
    setSuccess('');
    setExitBusy(true);
    try {
      await apiFetch(`/api/workers/${exitTarget.id}/mark-left`, {
        method: 'POST',
        body: {
          leaving_date: exitForm.leaving_date,
          exit_reason: exitForm.exit_reason.trim(),
        },
      });
      setSuccess(
        `Marked ${exitTarget.name} (${exitTarget.staff_code || `#${exitTarget.id}`}) as Left / Inactive effective ${exitForm.leaving_date}. All historical attendance, payroll, bank, and document records are preserved.`
      );
      setExitTarget(null);
      setExitForm({ leaving_date: TODAY_ISO(), exit_reason: '' });
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to mark worker as left');
    } finally {
      setExitBusy(false);
    }
  }

  async function handleRejoinWorker(e: React.FormEvent) {
    e.preventDefault();
    if (!rejoinTarget) return;
    setError('');
    setSuccess('');
    setRejoinBusy(true);
    try {
      await apiFetch(`/api/workers/${rejoinTarget.id}/rejoin`, {
        method: 'POST',
        body: { remarks: rejoinRemarks.trim() || 'Reactivated / Rejoined site duty' },
      });
      setSuccess(`Reactivated ${rejoinTarget.name} (${rejoinTarget.staff_code || `#${rejoinTarget.id}`}) to Active duty.`);
      setRejoinTarget(null);
      setRejoinRemarks('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reactivate worker');
    } finally {
      setRejoinBusy(false);
    }
  }

  async function handleExport(format: ExportFormat) {
    if (tab === 'applications') {
      await exportStructuredReport({
        format,
        filenameBase: `staff-worker-leaves-${TODAY_ISO()}`,
        title: 'Staff & Worker Leave Register',
        subtitle: `Exported by ${user.full_name} · ${filteredRequests.length} record(s)`,
        columns: [
          'ID',
          'Worker ID',
          'Worker Name',
          'Site / Location',
          'Leave Type',
          'From Date',
          'To Date',
          'Days',
          'Status',
          'Reason',
          'Review Remarks',
        ],
        rows: filteredRequests.map((r) => [
          `#${r.id}`,
          r.staff_code || `W-${r.worker_id}`,
          r.worker_name,
          r.location_name,
          r.is_half_day ? `${r.leave_type} (Half-Day)` : r.leave_type,
          r.from_date,
          r.to_date,
          r.total_days,
          r.status,
          r.reason,
          r.review_remarks || '—',
        ]),
      });
    } else {
      await exportStructuredReport({
        format,
        filenameBase: `staff-worker-exit-register-${TODAY_ISO()}`,
        title: 'Staff & Worker Active / Left Register',
        subtitle: `Exported by ${user.full_name} · ${filteredWorkers.length} worker(s)`,
        columns: [
          'Worker ID',
          'Worker Name',
          'Designation',
          'Mobile',
          'Site / Location',
          'Status',
          'Joining Date',
          'Leaving Date',
          'Exit Reason',
        ],
        rows: filteredWorkers.map((w) => [
          w.staff_code || `W-${w.id}`,
          w.name,
          w.designation || '—',
          w.mobile,
          w.location_name,
          w.is_active ? (w.on_leave_today ? 'On Leave Today' : 'Active') : 'Left / Inactive',
          w.joining_date || '—',
          w.leaving_date || '—',
          w.exit_reason || '—',
        ]),
      });
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Staff & Worker Leave Management"
        subtitle="Only Admin can approve or reject leave applications (auto-synced to Attendance Register) and manage worker exits or rejoining without deleting historical records"
        actions={
          <>
            <button type="button" onClick={() => void loadAll()} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
            <ReportExportMenu
              onExport={handleExport}
              reportLabel={tab === 'applications' ? 'Staff & Worker Leave Register' : 'Worker Exit & Rejoin Register'}
            />
            <button type="button" onClick={() => setRecordOpen(true)} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Record Worker Leave
            </button>
          </>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Pending Leave Approvals"
          value={summary.pending}
          subtext="Awaiting Admin approval"
          tone={summary.pending > 0 ? 'warning' : 'default'}
        />
        <StatCell
          label="On Approved Leave Today"
          value={summary.currently_on_leave}
          subtext={`${summary.approved} approved request(s)`}
          tone={summary.currently_on_leave > 0 ? 'warning' : 'positive'}
        />
        <StatCell
          label="Approved Leave Days"
          value={summary.total_approved_days}
          subtext="Synced automatically to Attendance"
        />
        <StatCell
          label="Active vs Left Workforce"
          value={`${activeWorkersCount} / ${leftWorkersCount}`}
          subtext={`${leftWorkersCount} exited (all records preserved)`}
        />
      </div>

      {/* Mode Switch Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
          <button
            type="button"
            onClick={() => setTab('applications')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'applications' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CalendarOff className="w-3.5 h-3.5" />
            Leave Applications ({requests.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('exits')}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'exits' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserMinus className="w-3.5 h-3.5" />
            Staff / Worker Exit &amp; Rejoin ({leftWorkersCount} Left)
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search worker, ID, mobile, reason..."
              className={`${inputCls} pl-9`}
            />
          </div>

          <select
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
            className={inputCls}
            aria-label="Filter by location"
          >
            <option value="">All Sites / Locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>

          {tab === 'applications' ? (
            <>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className={inputCls}
                aria-label="Filter by status"
              >
                <option value="">All Statuses</option>
                <option value="Pending">Pending</option>
                <option value="Approved">Approved</option>
                <option value="Rejected">Rejected</option>
                <option value="Cancelled">Cancelled</option>
              </select>

              <select
                value={leaveTypeFilter}
                onChange={(e) => setLeaveTypeFilter(e.target.value)}
                className={inputCls}
                aria-label="Filter by leave type"
              >
                <option value="">All Leave Types</option>
                {LEAVE_TYPES.map((lt) => (
                  <option key={lt} value={lt}>
                    {lt}
                  </option>
                ))}
              </select>

              <input
                type="month"
                value={monthFilter}
                onChange={(e) => setMonthFilter(e.target.value)}
                className={inputCls}
                aria-label="Filter by month"
              />
            </>
          ) : (
            <select
              value={exitStatusFilter}
              onChange={(e) => setExitStatusFilter(e.target.value as 'all' | 'active' | 'left')}
              className={inputCls}
              aria-label="Filter worker duty status"
            >
              <option value="all">All Workers ({workers.length})</option>
              <option value="active">Active Only ({activeWorkersCount})</option>
              <option value="left">Left / Inactive Only ({leftWorkersCount})</option>
            </select>
          )}
        </div>
      </div>

      {/* TAB 1: LEAVE APPLICATIONS & APPROVALS */}
      {tab === 'applications' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500">Loading leave applications...</div>
          ) : filteredRequests.length === 0 ? (
            <EmptyState
              title="No leave applications found"
              description="Workers can apply for leave from their Worker Portal, or Admin/Managers can record worker leave directly here."
              actionLabel="Record Worker Leave"
              onAction={() => setRecordOpen(true)}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Worker</th>
                    <th className="px-4 py-3">Site</th>
                    <th className="px-4 py-3">Leave Type &amp; Dates</th>
                    <th className="px-4 py-3 text-right">Days</th>
                    <th className="px-4 py-3">Reason &amp; Remarks</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRequests.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{r.worker_name}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {r.staff_code || `W-${r.worker_id}`}
                          {r.designation ? ` · ${r.designation}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700 whitespace-nowrap">{r.location_name}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-slate-900">
                          {r.leave_type}
                          {r.is_half_day ? (
                            <span className="ml-1.5 text-xs text-amber-700 font-medium">(Half-Day)</span>
                          ) : null}
                        </div>
                        <div className="text-xs font-mono text-slate-500 mt-0.5">
                          {r.from_date === r.to_date ? r.from_date : `${r.from_date} → ${r.to_date}`}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {r.total_days}
                      </td>
                      <td className="px-4 py-3 max-w-xs">
                        <div className="text-slate-800">{r.reason}</div>
                        {r.review_remarks && (
                          <div className="text-xs text-slate-500 mt-0.5">
                            {r.reviewed_by_name ? `${r.reviewed_by_name}: ` : ''}
                            {r.review_remarks}
                          </div>
                        )}
                        {r.synced_to_attendance === 1 && r.status === 'Approved' && (
                          <div className="text-[11px] text-emerald-700 mt-0.5 font-medium">
                            Synced to Attendance Register
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText status={r.status} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isAdmin && r.status === 'Pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewTarget({ req: r, action: 'approve' });
                                  setReviewRemarks('');
                                  setReviewOverwritePresent(false);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded transition-colors"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewTarget({ req: r, action: 'reject' });
                                  setReviewRemarks('');
                                  setReviewOverwritePresent(false);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded transition-colors"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject
                              </button>
                            </>
                          )}
                          {!isAdmin && r.status === 'Pending' && (
                            <span className="text-xs text-amber-700 font-medium mr-1">Admin Approval Only</span>
                          )}
                          {(r.status === 'Pending' || (isAdmin && r.status === 'Approved')) && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelTarget(r);
                                setCancelReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded transition-colors"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          )}
                          {!isAdmin && r.status !== 'Pending' && (
                            <span className="text-xs text-slate-400">Admin Only</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: STAFF / WORKER EXIT & REJOIN */}
      {tab === 'exits' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500">Loading workforce register...</div>
          ) : filteredWorkers.length === 0 ? (
            <EmptyState
              title="No matching workers found"
              description="Try adjusting the site or status filter to view active or exited staff and workers."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Worker</th>
                    <th className="px-4 py-3">Site</th>
                    <th className="px-4 py-3">Joining Date</th>
                    <th className="px-4 py-3">Duty Status</th>
                    <th className="px-4 py-3">Leaving Date</th>
                    <th className="px-4 py-3">Exit Reason</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredWorkers.map((w) => (
                    <tr key={w.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{w.name}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {w.staff_code || `W-${w.id}`} · {w.mobile}
                          {w.designation ? ` · ${w.designation}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700 whitespace-nowrap">{w.location_name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {w.joining_date || '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {w.is_active ? (
                          <StatusText status={w.on_leave_today ? 'Leave' : 'Active'} />
                        ) : (
                          <StatusText status="Inactive" />
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                        {w.leaving_date || '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 max-w-xs">{w.exit_reason || '—'}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {!isAdmin ? (
                          <span className="text-xs text-slate-400">Admin Only</span>
                        ) : w.is_active ? (
                          <button
                            type="button"
                            onClick={() => {
                              setExitTarget(w);
                              setExitForm({ leaving_date: TODAY_ISO(), exit_reason: '' });
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded transition-colors"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            Mark Left / Exit
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setRejoinTarget(w);
                              setRejoinRemarks('');
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded transition-colors"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            Rejoin / Reactivate
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* MODAL: RECORD WORKER LEAVE */}
      <Modal
        open={recordOpen}
        title="Record Staff / Worker Leave"
        subtitle="Log leave on behalf of a worker or staff member with optional instant Attendance Register sync"
        onClose={() => !recordBusy && setRecordOpen(false)}
      >
        <form onSubmit={handleRecordLeave} className="space-y-4">
          <div>
            <label className={labelCls}>Select Worker / Staff *</label>
            <select
              required
              value={recordForm.worker_id}
              onChange={(e) => setRecordForm((f) => ({ ...f, worker_id: e.target.value }))}
              className={inputCls}
            >
              <option value="">-- Choose worker --</option>
              {workers
                .filter((w) => w.is_active === 1)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.staff_code || `W-${w.id}`}) — {w.location_name}
                  </option>
                ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Leave Type *</label>
              <select
                value={recordForm.leave_type}
                onChange={(e) => setRecordForm((f) => ({ ...f, leave_type: e.target.value }))}
                className={inputCls}
              >
                {LEAVE_TYPES.map((lt) => (
                  <option key={lt} value={lt}>
                    {lt}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col justify-end">
              <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700">
                Total Leave Duration:{' '}
                <span className="font-mono font-semibold text-slate-900">{previewDays} day(s)</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>From Date *</label>
              <input
                type="date"
                required
                value={recordForm.from_date}
                onChange={(e) =>
                  setRecordForm((f) => ({
                    ...f,
                    from_date: e.target.value,
                    to_date: f.to_date < e.target.value ? e.target.value : f.to_date,
                  }))
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>To Date *</label>
              <input
                type="date"
                required
                min={recordForm.from_date}
                value={recordForm.to_date}
                onChange={(e) =>
                  setRecordForm((f) => ({
                    ...f,
                    to_date: e.target.value,
                    is_half_day: e.target.value === f.from_date ? f.is_half_day : false,
                  }))
                }
                className={inputCls}
              />
            </div>
          </div>

          {singleDaySelected && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={recordForm.is_half_day}
                onChange={(e) => setRecordForm((f) => ({ ...f, is_half_day: e.target.checked }))}
                className="rounded border-slate-300 text-[#0B4EA2]"
              />
              Half-Day Leave (0.5 day — marks attendance as Half-Day)
            </label>
          )}

          <div>
            <label className={labelCls}>Reason for Leave *</label>
            <textarea
              required
              minLength={3}
              rows={3}
              value={recordForm.reason}
              onChange={(e) => setRecordForm((f) => ({ ...f, reason: e.target.value }))}
              placeholder="e.g. Medical checkup, family function, home visit..."
              className={inputCls}
            />
          </div>

          {isAdmin ? (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={recordForm.auto_approve}
                  onChange={(e) => setRecordForm((f) => ({ ...f, auto_approve: e.target.checked }))}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Approve immediately and sync to Attendance Register
              </label>
              {recordForm.auto_approve && (
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer pl-5">
                  <input
                    type="checkbox"
                    checked={recordForm.overwrite_present}
                    onChange={(e) => setRecordForm((f) => ({ ...f, overwrite_present: e.target.checked }))}
                    className="rounded border-slate-300 text-[#0B4EA2]"
                  />
                  Overwrite existing &quot;Present&quot; attendance entries (leave unchecked to protect worked days)
                </label>
              )}
            </div>
          ) : (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
              This leave request will be submitted as <strong>Pending</strong>. Only Admin can grant or reject leave approval.
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" disabled={recordBusy} onClick={() => setRecordOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={recordBusy} className={primaryBtnCls}>
              {recordBusy ? 'Saving...' : 'Save Leave Record'}
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: APPROVE / REJECT LEAVE */}
      <Modal
        open={Boolean(reviewTarget)}
        title={reviewTarget?.action === 'approve' ? 'Approve Leave Request' : 'Reject Leave Request'}
        subtitle={
          reviewTarget
            ? `${reviewTarget.req.worker_name} · ${reviewTarget.req.leave_type} (${reviewTarget.req.from_date} to ${reviewTarget.req.to_date}, ${reviewTarget.req.total_days} day(s))`
            : undefined
        }
        onClose={() => !reviewBusy && setReviewTarget(null)}
        maxWidth="max-w-md"
      >
        {reviewTarget && (
          <form onSubmit={handleReviewSubmit} className="space-y-4">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 space-y-1">
              <div>
                <span className="font-medium text-slate-900">Worker Reason:</span> {reviewTarget.req.reason}
              </div>
              {reviewTarget.action === 'approve' && (
                <div className="text-emerald-700 pt-1">
                  Approving will automatically mark{' '}
                  <span className="font-semibold">
                    {reviewTarget.req.is_half_day ? 'Half-Day' : 'Leave'}
                  </span>{' '}
                  in the Attendance Register for these date(s).
                </div>
              )}
            </div>

            <div>
              <label className={labelCls}>
                {reviewTarget.action === 'approve' ? 'Approval Remarks (Optional)' : 'Rejection Reason *'}
              </label>
              <textarea
                required={reviewTarget.action === 'reject'}
                minLength={reviewTarget.action === 'reject' ? 3 : 0}
                rows={3}
                value={reviewRemarks}
                onChange={(e) => setReviewRemarks(e.target.value)}
                placeholder={
                  reviewTarget.action === 'approve'
                    ? 'e.g. Approved by site in-charge'
                    : 'State why this leave request cannot be approved'
                }
                className={inputCls}
              />
            </div>

            {reviewTarget.action === 'approve' && (
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reviewOverwritePresent}
                  onChange={(e) => setReviewOverwritePresent(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Overwrite any existing &quot;Present&quot; attendance entries on these dates
              </label>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                disabled={reviewBusy}
                onClick={() => setReviewTarget(null)}
                className={secondaryBtnCls}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reviewBusy}
                className={
                  reviewTarget.action === 'approve'
                    ? primaryBtnCls
                    : 'inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors disabled:opacity-50'
                }
              >
                {reviewBusy
                  ? 'Processing...'
                  : reviewTarget.action === 'approve'
                  ? 'Confirm Approval & Sync Attendance'
                  : 'Confirm Rejection'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: CANCEL LEAVE */}
      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel Leave Request"
        subtitle={
          cancelTarget
            ? `${cancelTarget.worker_name} · ${cancelTarget.from_date} to ${cancelTarget.to_date} (${cancelTarget.status})`
            : undefined
        }
        onClose={() => !cancelBusy && setCancelTarget(null)}
        maxWidth="max-w-md"
      >
        {cancelTarget && (
          <form onSubmit={handleCancelSubmit} className="space-y-4">
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
              {cancelTarget.status === 'Approved'
                ? 'Cancelling an approved leave will also roll back the leave entries it created in the Attendance Register (any manually marked Present days remain untouched).'
                : 'This pending leave request will be marked as Cancelled.'}
            </div>
            <div>
              <label className={labelCls}>Cancellation Note (Optional)</label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Worker reported back to duty"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" disabled={cancelBusy} onClick={() => setCancelTarget(null)} className={secondaryBtnCls}>
                Keep Leave
              </button>
              <button
                type="submit"
                disabled={cancelBusy}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors disabled:opacity-50"
              >
                {cancelBusy ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: MARK WORKER LEFT / EXIT */}
      <Modal
        open={Boolean(exitTarget)}
        title="Mark Staff / Worker as Left (Exit)"
        subtitle={exitTarget ? `${exitTarget.name} (${exitTarget.staff_code || `W-${exitTarget.id}`}) · ${exitTarget.location_name}` : undefined}
        onClose={() => !exitBusy && setExitTarget(null)}
        maxWidth="max-w-md"
      >
        {exitTarget && (
          <form onSubmit={handleMarkWorkerLeft} className="space-y-4">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700">
              Marking a worker as Left sets them Inactive from active attendance duty while preserving 100% of their past attendance, payroll, salary payments, bank details, and uploaded documents. You can reactivate them anytime if they rejoin.
            </div>
            <div>
              <label className={labelCls}>Leaving / Exit Date *</label>
              <input
                type="date"
                required
                value={exitForm.leaving_date}
                onChange={(e) => setExitForm((f) => ({ ...f, leaving_date: e.target.value }))}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Exit / Leaving Reason *</label>
              <textarea
                required
                minLength={3}
                rows={3}
                value={exitForm.exit_reason}
                onChange={(e) => setExitForm((f) => ({ ...f, exit_reason: e.target.value }))}
                placeholder="e.g. Contract completed, resigned for personal reasons, shifted to hometown..."
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" disabled={exitBusy} onClick={() => setExitTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={exitBusy}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors disabled:opacity-50"
              >
                {exitBusy ? 'Saving...' : 'Confirm Mark Left'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: REJOIN WORKER */}
      <Modal
        open={Boolean(rejoinTarget)}
        title="Reactivate / Rejoin Staff or Worker"
        subtitle={rejoinTarget ? `${rejoinTarget.name} (${rejoinTarget.staff_code || `W-${rejoinTarget.id}`})` : undefined}
        onClose={() => !rejoinBusy && setRejoinTarget(null)}
        maxWidth="max-w-md"
      >
        {rejoinTarget && (
          <form onSubmit={handleRejoinWorker} className="space-y-4">
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900">
              Reactivating this worker restores them to Active duty with their existing Worker ID, KYC profile, and historical records intact.
            </div>
            <div>
              <label className={labelCls}>Rejoin Remarks (Optional)</label>
              <input
                type="text"
                value={rejoinRemarks}
                onChange={(e) => setRejoinRemarks(e.target.value)}
                placeholder="e.g. Returned for new painting work order"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" disabled={rejoinBusy} onClick={() => setRejoinTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={rejoinBusy} className={primaryBtnCls}>
                {rejoinBusy ? 'Reactivating...' : 'Confirm Rejoin'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
