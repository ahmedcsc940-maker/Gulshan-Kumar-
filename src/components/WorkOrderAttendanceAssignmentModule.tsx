import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Briefcase,
  Calendar,
  CalendarRange,
  CheckCircle2,
  CheckSquare,
  Clock,
  Fingerprint,
  History,
  Link2,
  MapPin,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import {
  PunchingMachineWorkersPanel,
  QuickRenameWorkerModal,
  type QuickRenameTarget,
} from './PunchingMachineWorkersPanel';
import {
  AdminManualPunchModal,
  type AdminPunchTarget,
  type ManualPunchBadgeItem,
} from './AdminManualPunchModal';
import { CURRENT_MONTH_ISO, exportStructuredReport, type ExportFormat } from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  ReportExportMenu,
  SectionHeader,
  StatCell,
  StatusText,
  dangerBtnCls,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

interface ImportedAttendanceRow {
  record_key: string;
  device_emp_code: string;
  device_emp_name: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  attendance_date: string;
  attendance_month: string;
  first_in: string;
  last_out: string;
  total_punches: number;
  working_hours: number;
  overtime_hours: number;
  late_minutes: number;
  status: string;
  shift_name: string;
  source_origin: 'raw_punches' | 'attendance_register' | 'both';
  attendance_id: number | null;
  approval_status: string;
  is_assigned: boolean;
  assigned_location_id: number | null;
  assigned_location_name: string;
  assigned_contract_id: number | null;
  assigned_work_order_number: string;
  assigned_client_name: string;
  assignment_mode: string;
  assignment_remarks: string;
  assigned_by_name: string;
  assigned_at: string;
  default_location_id: number | null;
  default_location_name: string;
  default_contract_id: number | null;
  default_work_order_number: string;
  is_unmatched: boolean;
  missing_punch?: boolean;
  manual_punch_count?: number;
  manual_punches?: ManualPunchBadgeItem[];
  has_duplicate_flag: boolean;
  duplicate_flag_reason: string;
}

interface MonthWorkerOption {
  device_emp_code: string;
  worker_id: number | null;
  worker_name: string;
  staff_code: string;
  is_unmatched: boolean;
  total_days: number;
  assigned_days: number;
  unassigned_days: number;
}

interface LocationOpt {
  id: number;
  name: string;
  address?: string;
  work_type?: string;
  is_active: number;
}

interface ContractOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  status: string;
  location_name: string;
}

interface RecordsResponse {
  from_date: string;
  to_date: string;
  month: string;
  summary: {
    total_records: number;
    assigned_count: number;
    unassigned_count: number;
    unmatched_count: number;
    missing_punch_count?: number;
    duplicate_flagged_count: number;
  };
  records: ImportedAttendanceRow[];
  month_workers: MonthWorkerOption[];
  locations: LocationOpt[];
  contracts: ContractOpt[];
}

interface ReportResponse {
  from_date: string;
  to_date: string;
  month: string;
  totals: {
    total_records: number;
    assigned_records: number;
    unassigned_records: number;
    present_days: number;
    half_days: number;
    absent_days: number;
    total_hours: number;
    overtime_hours: number;
  };
  by_work_order: Array<{
    contract_id: number | null;
    work_order_number: string;
    client_name: string;
    location_name: string;
    unique_workers: number;
    total_days: number;
    present_days: number;
    half_days: number;
    absent_days: number;
    late_days: number;
    total_hours: number;
    overtime_hours: number;
  }>;
  by_location: Array<{
    location_id: number | null;
    location_name: string;
    work_orders_count: number;
    work_orders_list: string;
    unique_workers: number;
    total_days: number;
    present_days: number;
    half_days: number;
    absent_days: number;
    total_hours: number;
    overtime_hours: number;
  }>;
  by_worker: Array<{
    device_emp_code: string;
    worker_id: number | null;
    worker_name: string;
    staff_code: string;
    is_unmatched: boolean;
    work_orders_list: string;
    locations_list: string;
    total_days: number;
    present_days: number;
    half_days: number;
    absent_days: number;
    late_days: number;
    total_hours: number;
    overtime_hours: number;
  }>;
  by_month: Array<{
    month: string;
    unique_workers: number;
    work_orders_count: number;
    total_days: number;
    assigned_days: number;
    unassigned_days: number;
    present_days: number;
    half_days: number;
    absent_days: number;
    total_hours: number;
    overtime_hours: number;
  }>;
  detailed_rows: ImportedAttendanceRow[];
}

interface AuditLogRow {
  id: number;
  device_emp_code: string;
  worker_id: number | null;
  worker_name: string;
  attendance_date: string;
  action: 'ASSIGN' | 'REASSIGN' | 'UNASSIGN';
  assignment_mode: 'individual' | 'bulk' | 'monthly';
  old_location_id: number | null;
  old_location_name: string;
  old_contract_id: number | null;
  old_work_order_number: string;
  new_location_id: number | null;
  new_location_name: string;
  new_contract_id: number | null;
  new_work_order_number: string;
  remarks: string;
  changed_by: number | null;
  changed_by_name: string;
  changed_at: string;
}

interface RowDraft {
  contract_id: string;
  location_id: string;
}

function fmtTimestamp(iso: string): string {
  if (!iso) return '—';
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

export function WorkOrderAttendanceAssignmentModule({
  onNavigate,
}: {
  onNavigate?: (moduleId: string) => void;
}) {
  const { activeContractId, activeContract } = useActiveWorkOrder();
  const [activeTab, setActiveTab] = useState<'assign' | 'machine_workers' | 'monthly' | 'reports' | 'audit'>('assign');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [renameTarget, setRenameTarget] = useState<QuickRenameTarget | null>(null);
  const [adminPunchOpen, setAdminPunchOpen] = useState(false);
  const [adminPunchTarget, setAdminPunchTarget] = useState<AdminPunchTarget | null>(null);

  // Filters for Date-Wise & Bulk Assignment tab
  const [month, setMonth] = useState(CURRENT_MONTH_ISO());
  const [specificDate, setSpecificDate] = useState('');
  const [assignmentStatus, setAssignmentStatus] = useState<'all' | 'unassigned' | 'assigned'>('all');
  const [filterContractId, setFilterContractId] = useState('');
  const [filterLocationId, setFilterLocationId] = useState('');
  const [flagFilter, setFlagFilter] = useState<'all' | 'unmatched' | 'missing_punch' | 'duplicates'>('all');
  const [search, setSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<RecordsResponse | null>(null);

  // Per-row inline dropdown drafts + busy tracker
  const [rowDrafts, setRowDrafts] = useState<Record<string, RowDraft>>({});
  const [savingRowKey, setSavingRowKey] = useState<string | null>(null);

  // Bulk selection state
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [bulkContractId, setBulkContractId] = useState(activeContractId || '');
  const [bulkLocationId, setBulkLocationId] = useState(activeContract ? String(activeContract.location_id) : '');
  const [bulkRemarks, setBulkRemarks] = useState('');
  const [savingBulk, setSavingBulk] = useState(false);

  // Monthly Assignment tab state
  const [monthlySelectedEmps, setMonthlySelectedEmps] = useState<Set<string>>(new Set());
  const [monthlyContractId, setMonthlyContractId] = useState(activeContractId || '');
  const [monthlyLocationId, setMonthlyLocationId] = useState(activeContract ? String(activeContract.location_id) : '');
  const [monthlyOverwrite, setMonthlyOverwrite] = useState(false);
  const [monthlyRemarks, setMonthlyRemarks] = useState('');
  const [savingMonthly, setSavingMonthly] = useState(false);

  // Reports tab state
  const [reportSubTab, setReportSubTab] = useState<'work_order' | 'location' | 'worker' | 'month' | 'detailed'>('work_order');
  const [reportMonth, setReportMonth] = useState(CURRENT_MONTH_ISO());
  const [reportFromDate, setReportFromDate] = useState('');
  const [reportToDate, setReportToDate] = useState('');
  const [reportContractId, setReportContractId] = useState(activeContractId || '');
  const [reportLocationId, setReportLocationId] = useState('');
  const [reportIncludeUnassigned, setReportIncludeUnassigned] = useState(false);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportData, setReportData] = useState<ReportResponse | null>(null);

  // Audit tab state
  const [auditMonth, setAuditMonth] = useState(CURRENT_MONTH_ISO());
  const [auditDate, setAuditDate] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  const contractsById = useMemo(() => {
    const map = new Map<number, ContractOpt>();
    for (const c of data?.contracts || []) {
      map.set(c.id, c);
    }
    return map;
  }, [data?.contracts]);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (specificDate) {
        qs.set('date', specificDate);
      } else {
        qs.set('month', month);
      }
      if (assignmentStatus !== 'all') qs.set('assignment_status', assignmentStatus);
      if (filterContractId) qs.set('contract_id', filterContractId);
      if (filterLocationId) qs.set('location_id', filterLocationId);
      if (flagFilter !== 'all') qs.set('flag', flagFilter);
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiFetch<RecordsResponse>(`/api/biometric-assignments/records?${qs.toString()}`);
      setData(res);

      // Initialize per-row dropdown drafts from saved assignments (or worker defaults if unassigned)
      const nextDrafts: Record<string, RowDraft> = {};
      for (const r of res.records) {
        nextDrafts[r.record_key] = {
          contract_id: r.assigned_contract_id
            ? String(r.assigned_contract_id)
            : r.default_contract_id
            ? String(r.default_contract_id)
            : '',
          location_id: r.assigned_location_id
            ? String(r.assigned_location_id)
            : r.default_location_id
            ? String(r.default_location_id)
            : '',
        };
      }
      setRowDrafts(nextDrafts);
      setSelectedKeys((prev) => {
        const valid = new Set(res.records.map((r) => r.record_key));
        const filtered = new Set<string>();
        prev.forEach((k) => {
          if (valid.has(k)) filtered.add(k);
        });
        return filtered;
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load imported Team Office attendance records.');
    } finally {
      setLoading(false);
    }
  }, [month, specificDate, assignmentStatus, filterContractId, filterLocationId, flagFilter, search]);

  const loadReports = useCallback(async () => {
    setReportLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (reportFromDate && reportToDate) {
        qs.set('from_date', reportFromDate);
        qs.set('to_date', reportToDate);
      } else {
        qs.set('month', reportMonth);
      }
      if (reportContractId) qs.set('contract_id', reportContractId);
      if (reportLocationId) qs.set('location_id', reportLocationId);
      if (reportIncludeUnassigned) qs.set('include_unassigned', 'true');

      const res = await apiFetch<ReportResponse>(`/api/biometric-assignments/reports?${qs.toString()}`);
      setReportData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Work Order attendance reports.');
    } finally {
      setReportLoading(false);
    }
  }, [reportMonth, reportFromDate, reportToDate, reportContractId, reportLocationId, reportIncludeUnassigned]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (auditDate) {
        qs.set('date', auditDate);
      } else if (auditMonth) {
        qs.set('month', auditMonth);
      }
      if (auditSearch.trim()) qs.set('search', auditSearch.trim());
      qs.set('limit', '200');
      const res = await apiFetch<{ logs: AuditLogRow[] }>(`/api/biometric-assignments/audit?${qs.toString()}`);
      setAuditLogs(res.logs || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load assignment audit history.');
    } finally {
      setAuditLoading(false);
    }
  }, [auditMonth, auditDate, auditSearch]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  useEffect(() => {
    if (activeTab === 'reports') {
      void loadReports();
    } else if (activeTab === 'audit') {
      void loadAudit();
    }
  }, [activeTab, loadReports, loadAudit]);

  function updateRowContract(recordKey: string, contractIdStr: string) {
    const cid = contractIdStr ? Number(contractIdStr) : null;
    const contract = cid ? contractsById.get(cid) : undefined;
    setRowDrafts((prev) => ({
      ...prev,
      [recordKey]: {
        contract_id: contractIdStr,
        location_id: contract ? String(contract.location_id) : prev[recordKey]?.location_id || '',
      },
    }));
  }

  function updateRowLocation(recordKey: string, locationIdStr: string) {
    setRowDrafts((prev) => ({
      ...prev,
      [recordKey]: {
        contract_id: prev[recordKey]?.contract_id || '',
        location_id: locationIdStr,
      },
    }));
  }

  function handleBulkContractChange(contractIdStr: string) {
    setBulkContractId(contractIdStr);
    const cid = contractIdStr ? Number(contractIdStr) : null;
    const contract = cid ? contractsById.get(cid) : undefined;
    if (contract) {
      setBulkLocationId(String(contract.location_id));
    }
  }

  function handleMonthlyContractChange(contractIdStr: string) {
    setMonthlyContractId(contractIdStr);
    const cid = contractIdStr ? Number(contractIdStr) : null;
    const contract = cid ? contractsById.get(cid) : undefined;
    if (contract) {
      setMonthlyLocationId(String(contract.location_id));
    }
  }

  async function handleSaveSingleRow(row: ImportedAttendanceRow) {
    const draft = rowDrafts[row.record_key];
    if (!draft || (!draft.location_id && !draft.contract_id)) {
      setError('Select a Work Order or Location before saving this attendance assignment.');
      return;
    }
    setSavingRowKey(row.record_key);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        location_name: string;
        work_order_number: string;
        reassigned_count: number;
      }>('/api/biometric-assignments/assign', {
        method: 'POST',
        body: {
          mode: 'individual',
          location_id: draft.location_id ? Number(draft.location_id) : null,
          contract_id: draft.contract_id ? Number(draft.contract_id) : null,
          items: [
            {
              device_emp_code: row.device_emp_code,
              worker_id: row.worker_id,
              attendance_date: row.attendance_date,
            },
          ],
        },
      });
      const label = res.work_order_number ? `${res.work_order_number} (${res.location_name})` : res.location_name;
      setSuccess(
        `${res.reassigned_count > 0 ? 'Reassigned' : 'Assigned'} ${row.worker_name} on ${row.attendance_date} to ${label}. Original punching timestamps preserved.`
      );
      await loadRecords();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save assignment.');
    } finally {
      setSavingRowKey(null);
    }
  }

  async function handleUnassignRow(row: ImportedAttendanceRow) {
    setSavingRowKey(row.record_key);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/biometric-assignments/unassign', {
        method: 'POST',
        body: {
          device_emp_code: row.device_emp_code,
          attendance_date: row.attendance_date,
          remarks: 'Cleared manual Work Order assignment',
        },
      });
      setSuccess(
        `Cleared manual Work Order assignment for ${row.worker_name} (${row.attendance_date}). Original biometric punches remain intact.`
      );
      await loadRecords();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear assignment.');
    } finally {
      setSavingRowKey(null);
    }
  }

  async function handleBulkAssign() {
    if (selectedKeys.size === 0) {
      setError('Select at least one attendance row for bulk assignment.');
      return;
    }
    if (!bulkLocationId && !bulkContractId) {
      setError('Choose a target Work Order or Location for bulk assignment.');
      return;
    }
    const items = (data?.records || [])
      .filter((r) => selectedKeys.has(r.record_key))
      .map((r) => ({
        device_emp_code: r.device_emp_code,
        worker_id: r.worker_id,
        attendance_date: r.attendance_date,
      }));
    if (items.length === 0) return;

    setSavingBulk(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        total_processed: number;
        assigned_count: number;
        reassigned_count: number;
        location_name: string;
        work_order_number: string;
      }>('/api/biometric-assignments/assign', {
        method: 'POST',
        body: {
          mode: 'bulk',
          location_id: bulkLocationId ? Number(bulkLocationId) : null,
          contract_id: bulkContractId ? Number(bulkContractId) : null,
          remarks: bulkRemarks.trim(),
          items,
        },
      });
      const label = res.work_order_number ? `${res.work_order_number} (${res.location_name})` : res.location_name;
      setSuccess(
        `Bulk saved ${res.total_processed} record(s) to ${label} (${res.assigned_count} newly assigned, ${res.reassigned_count} reassigned). Original punching timestamps unchanged.`
      );
      setSelectedKeys(new Set());
      setBulkRemarks('');
      await loadRecords();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk assignment failed.');
    } finally {
      setSavingBulk(false);
    }
  }

  async function handleMonthlyAssign(e: React.FormEvent) {
    e.preventDefault();
    if (monthlySelectedEmps.size === 0) {
      setError('Select at least one worker from the monthly list.');
      return;
    }
    if (!monthlyLocationId && !monthlyContractId) {
      setError('Choose a target Work Order or Location for monthly assignment.');
      return;
    }
    setSavingMonthly(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        month: string;
        assigned_count: number;
        reassigned_count: number;
        skipped_existing_count: number;
        location_name: string;
        work_order_number: string;
      }>('/api/biometric-assignments/assign-monthly', {
        method: 'POST',
        body: {
          month,
          device_emp_codes: Array.from(monthlySelectedEmps),
          location_id: monthlyLocationId ? Number(monthlyLocationId) : null,
          contract_id: monthlyContractId ? Number(monthlyContractId) : null,
          overwrite_existing: monthlyOverwrite,
          remarks: monthlyRemarks.trim(),
        },
      });
      const label = res.work_order_number ? `${res.work_order_number} (${res.location_name})` : res.location_name;
      setSuccess(
        `Monthly assignment (${res.month}) complete for ${label}: ${res.assigned_count} newly assigned, ${res.reassigned_count} reassigned, ${res.skipped_existing_count} existing date(s) preserved.`
      );
      setMonthlySelectedEmps(new Set());
      setMonthlyRemarks('');
      await loadRecords();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Monthly assignment failed.');
    } finally {
      setSavingMonthly(false);
    }
  }

  function toggleRowSelection(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    const visible = data?.records || [];
    if (visible.length === 0) return;
    if (selectedKeys.size === visible.length) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(visible.map((r) => r.record_key)));
    }
  }

  function selectOnlyUnassigned() {
    const unassigned = (data?.records || []).filter((r) => !r.is_assigned);
    setSelectedKeys(new Set(unassigned.map((r) => r.record_key)));
  }

  function toggleMonthlyWorker(empCode: string) {
    setMonthlySelectedEmps((prev) => {
      const next = new Set(prev);
      if (next.has(empCode)) next.delete(empCode);
      else next.add(empCode);
      return next;
    });
  }

  async function handleExportReport(format: ExportFormat) {
    if (!reportData) return;
    const scopeLabel =
      reportFromDate && reportToDate ? `${reportFromDate} to ${reportToDate}` : `Month ${reportData.month}`;

    if (reportSubTab === 'work_order') {
      await exportStructuredReport({
        format,
        filenameBase: `wo-attendance-by-work-order-${reportData.month}`,
        title: 'Team Office Attendance Report — By Work Order',
        subtitle: `Period: ${scopeLabel}`,
        sheetName: 'By Work Order',
        columns: [
          'Work Order',
          'Client',
          'Location',
          'Unique Workers',
          'Total Days',
          'Present',
          'Half-Day',
          'Absent',
          'Late Days',
          'Total Hours',
          'OT Hours',
        ],
        rows: reportData.by_work_order.map((r) => [
          r.work_order_number,
          r.client_name || '—',
          r.location_name,
          r.unique_workers,
          r.total_days,
          r.present_days,
          r.half_days,
          r.absent_days,
          r.late_days,
          r.total_hours,
          r.overtime_hours,
        ]),
      });
      return;
    }

    if (reportSubTab === 'location') {
      await exportStructuredReport({
        format,
        filenameBase: `wo-attendance-by-location-${reportData.month}`,
        title: 'Team Office Attendance Report — By Location',
        subtitle: `Period: ${scopeLabel}`,
        sheetName: 'By Location',
        columns: [
          'Location',
          'Work Orders',
          'Unique Workers',
          'Total Days',
          'Present',
          'Half-Day',
          'Absent',
          'Total Hours',
          'OT Hours',
        ],
        rows: reportData.by_location.map((r) => [
          r.location_name,
          r.work_orders_list || '—',
          r.unique_workers,
          r.total_days,
          r.present_days,
          r.half_days,
          r.absent_days,
          r.total_hours,
          r.overtime_hours,
        ]),
      });
      return;
    }

    if (reportSubTab === 'worker') {
      await exportStructuredReport({
        format,
        filenameBase: `wo-attendance-by-worker-${reportData.month}`,
        title: 'Team Office Attendance Report — By Worker',
        subtitle: `Period: ${scopeLabel}`,
        sheetName: 'By Worker',
        columns: [
          'Worker Name',
          'Staff ID',
          'Team Office ID',
          'Work Orders',
          'Locations',
          'Total Days',
          'Present',
          'Half-Day',
          'Absent',
          'Late Days',
          'Total Hours',
          'OT Hours',
        ],
        rows: reportData.by_worker.map((r) => [
          r.worker_name,
          r.staff_code || (r.is_unmatched ? 'Unmatched' : '—'),
          r.device_emp_code,
          r.work_orders_list,
          r.locations_list,
          r.total_days,
          r.present_days,
          r.half_days,
          r.absent_days,
          r.late_days,
          r.total_hours,
          r.overtime_hours,
        ]),
      });
      return;
    }

    if (reportSubTab === 'month') {
      await exportStructuredReport({
        format,
        filenameBase: `wo-attendance-by-month-${reportData.month}`,
        title: 'Team Office Attendance Report — Monthly Summary',
        subtitle: `Period: ${scopeLabel}`,
        sheetName: 'By Month',
        columns: [
          'Month',
          'Unique Workers',
          'Work Orders',
          'Total Days',
          'Assigned Days',
          'Unassigned Days',
          'Present',
          'Half-Day',
          'Absent',
          'Total Hours',
          'OT Hours',
        ],
        rows: reportData.by_month.map((r) => [
          r.month,
          r.unique_workers,
          r.work_orders_count,
          r.total_days,
          r.assigned_days,
          r.unassigned_days,
          r.present_days,
          r.half_days,
          r.absent_days,
          r.total_hours,
          r.overtime_hours,
        ]),
      });
      return;
    }

    await exportStructuredReport({
      format,
      filenameBase: `wo-attendance-detailed-${reportData.month}`,
      title: 'Team Office Attendance — Detailed Work Order Sheet',
      subtitle: `Period: ${scopeLabel}`,
      sheetName: 'Detailed Attendance',
      columns: [
        'Date',
        'Worker Name',
        'Staff ID',
        'Team Office ID',
        'Punch In',
        'Punch Out',
        'Punches',
        'Hours',
        'OT Hours',
        'Status',
        'Assigned Work Order',
        'Assigned Location',
        'Assigned By',
      ],
      rows: reportData.detailed_rows.map((r) => [
        r.attendance_date,
        r.worker_name,
        r.staff_code || (r.is_unmatched ? 'Unmatched' : '—'),
        r.device_emp_code,
        r.first_in || '—',
        r.last_out || '—',
        r.total_punches,
        r.working_hours,
        r.overtime_hours,
        r.status,
        r.assigned_work_order_number || 'Unassigned',
        r.assigned_location_name || 'Unassigned',
        r.assigned_by_name || '—',
      ]),
    });
  }

  const summary = data?.summary || {
    total_records: 0,
    assigned_count: 0,
    unassigned_count: 0,
    unmatched_count: 0,
    duplicate_flagged_count: 0,
  };
  const records = data?.records || [];
  const locations = data?.locations || [];
  const contracts = data?.contracts || [];
  const monthWorkers = data?.month_workers || [];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Team Office Attendance — Work Order & Location Assignment"
        subtitle="Manually assign imported Team Office server attendance to Work Orders and Locations (date-wise, bulk, or monthly) while keeping original punching timestamps unchanged."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setAdminPunchTarget(specificDate ? { attendance_date: specificDate } : null);
                setAdminPunchOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Clock className="w-4 h-4" />
              Admin Manual Punch
            </button>
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('biometric-attendance')}
                  className={secondaryBtnCls}
                >
                  <Fingerprint className="w-4 h-4 text-[#0B4EA2]" />
                  Team Office Server Sync
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('attendance')}
                  className={secondaryBtnCls}
                >
                  <Calendar className="w-4 h-4" />
                  Attendance Register
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'reports') void loadReports();
                else if (activeTab === 'audit') void loadAudit();
                else void loadRecords();
              }}
              className={secondaryBtnCls}
            >
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <StatCell
          label="Imported Records"
          value={summary.total_records}
          subtext={specificDate ? `Date: ${specificDate}` : `Month: ${month}`}
        />
        <StatCell
          label="Assigned to WO / Site"
          value={summary.assigned_count}
          tone="positive"
          subtext="Saved persistently"
        />
        <StatCell
          label="Unassigned"
          value={summary.unassigned_count}
          tone={summary.unassigned_count > 0 ? 'warning' : 'default'}
          subtext="Pending Admin assignment"
        />
        <StatCell
          label="Unmatched Workers"
          value={summary.unmatched_count}
          tone={summary.unmatched_count > 0 ? 'warning' : 'default'}
          subtext="Not mapped to CMS worker"
        />
        <StatCell
          label="Duplicate Flags"
          value={summary.duplicate_flagged_count}
          tone={summary.duplicate_flagged_count > 0 ? 'danger' : 'default'}
          subtext="Flagged for Admin review"
        />
      </div>

      {/* Mode Tabs */}
      <div className="border-b border-slate-200 flex flex-wrap gap-1">
        {[
          { id: 'assign' as const, label: 'Date-Wise & Bulk Assignment', icon: <Briefcase className="w-4 h-4" /> },
          { id: 'machine_workers' as const, label: 'Machine Workers → Manpower', icon: <UserPlus className="w-4 h-4" /> },
          { id: 'monthly' as const, label: 'Monthly Assignment', icon: <CalendarRange className="w-4 h-4" /> },
          { id: 'reports' as const, label: 'WO / Location / Worker Reports', icon: <BarChart3 className="w-4 h-4" /> },
          { id: 'audit' as const, label: 'Assignment Audit History', icon: <History className="w-4 h-4" /> },
        ].map((t) => {
          const isActive = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                isActive
                  ? 'border-[#0B4EA2] text-[#0B4EA2]'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* TAB 1B: PUNCHING MACHINE WORKERS -> SAVE TO MANPOWER + RENAME     */}
      {/* ================================================================= */}
      {activeTab === 'machine_workers' && (
        <PunchingMachineWorkersPanel onChanged={() => void loadRecords()} />
      )}

      {/* ================================================================= */}
      {/* TAB 1: DATE-WISE & BULK ASSIGNMENT                                */}
      {/* ================================================================= */}
      {activeTab === 'assign' && (
        <div className="space-y-4">
          {/* Filter Panel */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3">
              <div>
                <label className={labelCls}>Month</label>
                <input
                  type="month"
                  value={month}
                  onChange={(e) => {
                    setMonth(e.target.value);
                    setSpecificDate('');
                  }}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Specific Date (Optional)</label>
                <input
                  type="date"
                  value={specificDate}
                  onChange={(e) => setSpecificDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Assignment Status</label>
                <select
                  value={assignmentStatus}
                  onChange={(e) => setAssignmentStatus(e.target.value as 'all' | 'unassigned' | 'assigned')}
                  className={inputCls}
                >
                  <option value="all">All Records</option>
                  <option value="unassigned">Unassigned Only</option>
                  <option value="assigned">Assigned Only</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Filter Work Order</label>
                <select
                  value={filterContractId}
                  onChange={(e) => setFilterContractId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Work Orders</option>
                  {contracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number} ({c.location_name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Filter Location</label>
                <select
                  value={filterLocationId}
                  onChange={(e) => setFilterLocationId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Locations</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Admin Review Flag</label>
                <select
                  value={flagFilter}
                  onChange={(e) => setFlagFilter(e.target.value as 'all' | 'unmatched' | 'missing_punch' | 'duplicates')}
                  className={inputCls}
                >
                  <option value="all">All Flags</option>
                  <option value="missing_punch">Missing Punches ({summary.missing_punch_count || 0})</option>
                  <option value="unmatched">Unmatched Workers ({summary.unmatched_count})</option>
                  <option value="duplicates">Duplicate Flags ({summary.duplicate_flagged_count})</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Search Worker / ID</label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Name, ID, Empcode..."
                    className={`${inputCls} pl-9`}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <Clock className="w-3.5 h-3.5 text-[#0B4EA2]" />
                <span>
                  Original Team Office punch-in and punch-out timestamps are locked read-only and never modified or duplicated when assigning Work Orders.
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={toggleSelectAllVisible} className="text-[#0B4EA2] hover:underline font-medium">
                  {selectedKeys.size === records.length && records.length > 0 ? 'Unselect All' : 'Select All Visible'}
                </button>
                <span className="text-slate-300">|</span>
                <button type="button" onClick={selectOnlyUnassigned} className="text-amber-700 hover:underline font-medium">
                  Select Unassigned ({records.filter((r) => !r.is_assigned).length})
                </button>
                {(specificDate || assignmentStatus !== 'all' || filterContractId || filterLocationId || flagFilter !== 'all' || search) && (
                  <>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSpecificDate('');
                        setAssignmentStatus('all');
                        setFilterContractId('');
                        setFilterLocationId('');
                        setFlagFilter('all');
                        setSearch('');
                      }}
                      className="text-slate-600 hover:text-slate-900 hover:underline font-medium"
                    >
                      Reset Filters
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Bulk Assignment Action Bar */}
          {selectedKeys.size > 0 && (
            <div className="bg-[#0B4EA2]/5 border border-[#0B4EA2]/30 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0B4EA2]">
                  <CheckSquare className="w-4 h-4" />
                  Bulk Assignment — {selectedKeys.size} attendance record(s) selected
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedKeys(new Set())}
                  className="text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Clear Selection
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                <div>
                  <label className={labelCls}>Target Work Order</label>
                  <select
                    value={bulkContractId}
                    onChange={(e) => handleBulkContractChange(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">Location Only (No Work Order)</option>
                    {contracts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.work_order_number} — {c.location_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Target Location *</label>
                  <select
                    value={bulkLocationId}
                    onChange={(e) => setBulkLocationId(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">Select Location</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Remarks (Optional)</label>
                  <input
                    type="text"
                    value={bulkRemarks}
                    onChange={(e) => setBulkRemarks(e.target.value)}
                    placeholder="e.g. Shift deployed to Terminal B"
                    className={inputCls}
                  />
                </div>
                <button
                  type="button"
                  disabled={savingBulk}
                  onClick={handleBulkAssign}
                  className={primaryBtnCls}
                >
                  <Save className="w-4 h-4" />
                  {savingBulk ? 'Saving Bulk...' : `Assign Selected (${selectedKeys.size})`}
                </button>
              </div>
            </div>
          )}

          {/* Records Table */}
          {loading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading imported Team Office attendance records...
            </div>
          ) : records.length === 0 ? (
            <EmptyState
              title="No imported Team Office attendance records found"
              description="No Team Office biometric records match your selected month, date, or filters. Sync punches from the Team Office Server Integration page or adjust your filters."
              actionLabel={onNavigate ? 'Open Team Office Sync' : undefined}
              onAction={onNavigate ? () => onNavigate('biometric-attendance') : undefined}
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-3 w-10">
                        <input
                          type="checkbox"
                          aria-label="Select all visible rows"
                          checked={records.length > 0 && selectedKeys.size === records.length}
                          onChange={toggleSelectAllVisible}
                          className="rounded border-slate-300 text-[#0B4EA2] focus:ring-[#0B4EA2]"
                        />
                      </th>
                      <th className="px-3 py-3">Worker &amp; IDs</th>
                      <th className="px-3 py-3">Date</th>
                      <th className="px-3 py-3">Original Punches (Read-Only)</th>
                      <th className="px-3 py-3">Hours / Status</th>
                      <th className="px-3 py-3 min-w-[210px]">Work Order</th>
                      <th className="px-3 py-3 min-w-[180px]">Location</th>
                      <th className="px-3 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {records.map((row) => {
                      const draft = rowDrafts[row.record_key] || { contract_id: '', location_id: '' };
                      const isChecked = selectedKeys.has(row.record_key);
                      const isSaving = savingRowKey === row.record_key;
                      const hasChanges =
                        !row.is_assigned ||
                        String(row.assigned_contract_id || '') !== draft.contract_id ||
                        String(row.assigned_location_id || '') !== draft.location_id;

                      return (
                        <tr
                          key={row.record_key}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            isChecked ? 'bg-[#0B4EA2]/5' : ''
                          }`}
                        >
                          <td className="px-3 py-3 align-top">
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.worker_name} on ${row.attendance_date}`}
                              checked={isChecked}
                              onChange={() => toggleRowSelection(row.record_key)}
                              className="mt-1 rounded border-slate-300 text-[#0B4EA2] focus:ring-[#0B4EA2]"
                            />
                          </td>
                          <td className="px-3 py-3 align-top">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-medium text-slate-900">{row.worker_name}</span>
                              {row.worker_id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRenameTarget({
                                      worker_id: row.worker_id!,
                                      name: row.worker_name,
                                      staff_code: row.staff_code,
                                      contract_id: row.default_contract_id || row.assigned_contract_id,
                                      work_order_number: row.default_work_order_number || row.assigned_work_order_number,
                                      device_emp_code: row.device_emp_code,
                                      original_machine_name: row.device_emp_name,
                                    })
                                  }
                                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#0B4EA2] hover:underline"
                                  title="Rename worker or change their default Work Order"
                                >
                                  <Pencil className="w-3 h-3" />
                                  Rename
                                </button>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 font-mono mt-0.5">
                              {row.staff_code ? `ID: ${row.staff_code} · ` : ''}
                              EmpCode: {row.device_emp_code}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                              {row.is_unmatched && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                  <AlertTriangle className="w-3 h-3" />
                                  Not in Manpower
                                  <button
                                    type="button"
                                    onClick={() => setActiveTab('machine_workers')}
                                    className="underline ml-1 text-[#0B4EA2] font-semibold"
                                  >
                                    Save to Manpower
                                  </button>
                                </span>
                              )}
                              {row.has_duplicate_flag && (
                                <span
                                  title={row.duplicate_flag_reason}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-red-800 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded"
                                >
                                  <AlertTriangle className="w-3 h-3" />
                                  Duplicate Review
                                </span>
                              )}
                            </div>
                            {row.has_duplicate_flag && row.duplicate_flag_reason && (
                              <div className="text-[11px] text-red-700 mt-1 max-w-[230px]">
                                {row.duplicate_flag_reason}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            <div className="font-mono text-xs font-medium text-slate-900">{row.attendance_date}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{row.shift_name || 'Default Shift'}</div>
                          </td>
                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            <div className="font-mono text-xs text-slate-800">
                              In: <span className="font-semibold">{row.first_in || '—'}</span> · Out:{' '}
                              <span className="font-semibold">{row.last_out || '—'}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {row.total_punches} punch{row.total_punches === 1 ? '' : 'es'}
                              {row.late_minutes > 0 ? ` · Late ${row.late_minutes}m` : ''}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              {(row.missing_punch || row.total_punches < 2 || !row.last_out) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdminPunchTarget({
                                      worker_id: row.worker_id,
                                      device_emp_code: row.device_emp_code,
                                      worker_name: row.worker_name,
                                      staff_code: row.staff_code,
                                      attendance_date: row.attendance_date,
                                      first_in: row.first_in,
                                      last_out: row.last_out,
                                      total_punches: row.total_punches,
                                      contract_id: row.assigned_contract_id || row.default_contract_id,
                                      work_order_number: row.assigned_work_order_number || row.default_work_order_number,
                                      existing_approval_status: row.approval_status,
                                      manual_punches: row.manual_punches,
                                    });
                                    setAdminPunchOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-semibold rounded bg-amber-600 text-white hover:bg-amber-700"
                                >
                                  <Clock className="w-3 h-3" />
                                  Add Missing Punch
                                </button>
                              )}
                              {(row.manual_punch_count || 0) > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdminPunchTarget({
                                      worker_id: row.worker_id,
                                      device_emp_code: row.device_emp_code,
                                      worker_name: row.worker_name,
                                      staff_code: row.staff_code,
                                      attendance_date: row.attendance_date,
                                      first_in: row.first_in,
                                      last_out: row.last_out,
                                      total_punches: row.total_punches,
                                      contract_id: row.assigned_contract_id || row.default_contract_id,
                                      work_order_number: row.assigned_work_order_number || row.default_work_order_number,
                                      existing_approval_status: row.approval_status,
                                      manual_punches: row.manual_punches,
                                    });
                                    setAdminPunchOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded bg-blue-50 text-[#0B4EA2] border border-blue-200 hover:bg-blue-100"
                                >
                                  Admin Punch ({row.manual_punch_count})
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 align-top whitespace-nowrap">
                            <StatusText status={row.status} />
                            <div className="font-mono text-xs text-slate-600 mt-0.5">
                              {row.working_hours}h{row.overtime_hours > 0 ? ` (+${row.overtime_hours}h OT)` : ''}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {row.is_assigned ? (
                                <span className="text-emerald-700 font-medium">Assigned ({row.assignment_mode})</span>
                              ) : (
                                <span className="text-amber-700 font-medium">Unassigned</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 align-top">
                            <select
                              aria-label={`Work Order for ${row.worker_name} on ${row.attendance_date}`}
                              value={draft.contract_id}
                              onChange={(e) => updateRowContract(row.record_key, e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25 focus:border-[#0B4EA2]"
                            >
                              <option value="">Location Only / None</option>
                              {contracts.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.work_order_number} ({c.client_name})
                                </option>
                              ))}
                            </select>
                            {row.is_assigned && row.assigned_by_name && (
                              <div className="text-[11px] text-slate-500 mt-1 truncate">
                                Saved by {row.assigned_by_name}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 align-top">
                            <select
                              aria-label={`Location for ${row.worker_name} on ${row.attendance_date}`}
                              value={draft.location_id}
                              onChange={(e) => updateRowLocation(row.record_key, e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25 focus:border-[#0B4EA2]"
                            >
                              <option value="">Select Location</option>
                              {locations.map((l) => (
                                <option key={l.id} value={l.id}>
                                  {l.name}
                                </option>
                              ))}
                            </select>
                            {row.is_assigned && row.assigned_at && (
                              <div className="text-[11px] text-slate-400 mt-1">
                                {fmtTimestamp(row.assigned_at)}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 align-top text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isSaving || (!draft.location_id && !draft.contract_id)}
                                onClick={() => handleSaveSingleRow(row)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors disabled:opacity-50 ${
                                  hasChanges
                                    ? 'bg-[#0B4EA2] hover:bg-[#083B7D] text-white'
                                    : 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                                }`}
                              >
                                {isSaving ? (
                                  'Saving...'
                                ) : row.is_assigned && !hasChanges ? (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    Saved
                                  </>
                                ) : (
                                  <>
                                    <Save className="w-3.5 h-3.5" />
                                    {row.is_assigned ? 'Update' : 'Assign'}
                                  </>
                                )}
                              </button>
                              {row.is_assigned && (
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  onClick={() => handleUnassignRow(row)}
                                  title="Clear manual assignment"
                                  className={dangerBtnCls}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: MONTHLY ASSIGNMENT WORKFLOW                                */}
      {/* ================================================================= */}
      {activeTab === 'monthly' && (
        <form onSubmit={handleMonthlyAssign} className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Monthly Work Order &amp; Location Assignment
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Assign all imported Team Office attendance days in a month for one or multiple workers at once. Only existing imported dates are assigned — no fake attendance days are created.
                </p>
              </div>
              <div className="w-44">
                <label className={labelCls}>Target Month</label>
                <input
                  type="month"
                  value={month}
                  onChange={(e) => {
                    setMonth(e.target.value);
                    setSpecificDate('');
                    setMonthlySelectedEmps(new Set());
                  }}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className={labelCls}>Target Work Order</label>
                <select
                  value={monthlyContractId}
                  onChange={(e) => handleMonthlyContractChange(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Location Only (No Work Order)</option>
                  {contracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number} — {c.location_name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Target Location *</label>
                <select
                  value={monthlyLocationId}
                  onChange={(e) => setMonthlyLocationId(e.target.value)}
                  required={!monthlyContractId}
                  className={inputCls}
                >
                  <option value="">Select Location</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Remarks (Optional)</label>
                <input
                  type="text"
                  value={monthlyRemarks}
                  onChange={(e) => setMonthlyRemarks(e.target.value)}
                  placeholder={`Monthly deployment for ${month}`}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={monthlyOverwrite}
                  onChange={(e) => setMonthlyOverwrite(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2] focus:ring-[#0B4EA2]"
                />
                Overwrite dates that already have a date-wise Work Order assignment (leave unchecked to only fill unassigned dates)
              </label>

              <button
                type="submit"
                disabled={savingMonthly || monthlySelectedEmps.size === 0}
                className={primaryBtnCls}
              >
                <CalendarRange className="w-4 h-4" />
                {savingMonthly
                  ? 'Applying Monthly Assignment...'
                  : `Assign Entire Month (${monthlySelectedEmps.size} Worker${monthlySelectedEmps.size === 1 ? '' : 's'})`}
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700">
                Imported Workers in {month} ({monthWorkers.length})
              </div>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setMonthlySelectedEmps(
                      monthlySelectedEmps.size === monthWorkers.length
                        ? new Set()
                        : new Set(monthWorkers.map((w) => w.device_emp_code))
                    )
                  }
                  className="text-[#0B4EA2] hover:underline font-medium"
                >
                  {monthlySelectedEmps.size === monthWorkers.length && monthWorkers.length > 0
                    ? 'Unselect All'
                    : 'Select All Workers'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setMonthlySelectedEmps(
                      new Set(monthWorkers.filter((w) => w.unassigned_days > 0).map((w) => w.device_emp_code))
                    )
                  }
                  className="text-amber-700 hover:underline font-medium"
                >
                  Select Workers With Unassigned Days
                </button>
              </div>
            </div>

            {monthWorkers.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No Team Office attendance records were imported for {month}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50/60 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 w-10">Pick</th>
                      <th className="px-4 py-2.5">Worker Name</th>
                      <th className="px-4 py-2.5">Staff ID / Team Office ID</th>
                      <th className="px-4 py-2.5 text-right">Imported Days</th>
                      <th className="px-4 py-2.5 text-right">Assigned Days</th>
                      <th className="px-4 py-2.5 text-right">Unassigned Days</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthWorkers.map((w) => {
                      const checked = monthlySelectedEmps.has(w.device_emp_code);
                      return (
                        <tr
                          key={w.device_emp_code}
                          onClick={() => toggleMonthlyWorker(w.device_emp_code)}
                          className={`cursor-pointer hover:bg-slate-50 ${checked ? 'bg-[#0B4EA2]/5' : ''}`}
                        >
                          <td className="px-4 py-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="rounded border-slate-300 text-[#0B4EA2]"
                            />
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">
                            {w.worker_name}
                            {w.is_unmatched && (
                              <span className="ml-2 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                Unmatched
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
                            {w.staff_code ? `${w.staff_code} · ` : ''}
                            {w.device_emp_code}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono">{w.total_days}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-emerald-700">{w.assigned_days}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-amber-700 font-semibold">
                            {w.unassigned_days}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </form>
      )}

      {/* ================================================================= */}
      {/* TAB 3: SEPARATE ATTENDANCE REPORTS (WO / LOCATION / WORKER / MONTH) */}
      {/* ================================================================= */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <div>
                <label className={labelCls}>Month</label>
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => {
                    setReportMonth(e.target.value);
                    setReportFromDate('');
                    setReportToDate('');
                  }}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>From Date (Optional)</label>
                <input
                  type="date"
                  value={reportFromDate}
                  onChange={(e) => setReportFromDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>To Date (Optional)</label>
                <input
                  type="date"
                  value={reportToDate}
                  onChange={(e) => setReportToDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Work Order</label>
                <select
                  value={reportContractId}
                  onChange={(e) => setReportContractId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Work Orders</option>
                  {contracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Location</label>
                <select
                  value={reportLocationId}
                  onChange={(e) => setReportLocationId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">All Locations</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-end">
                <ReportExportMenu
                  onExport={handleExportReport}
                  disabled={!reportData || reportLoading}
                  reportLabel={`Attendance Report — ${reportSubTab.replace('_', ' ')}`}
                  variant="brand"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'work_order' as const, label: 'By Work Order', icon: <Briefcase className="w-3.5 h-3.5" /> },
                  { id: 'location' as const, label: 'By Location', icon: <MapPin className="w-3.5 h-3.5" /> },
                  { id: 'worker' as const, label: 'By Worker', icon: <Users className="w-3.5 h-3.5" /> },
                  { id: 'month' as const, label: 'By Month', icon: <Calendar className="w-3.5 h-3.5" /> },
                  { id: 'detailed' as const, label: 'Detailed Sheet', icon: <Link2 className="w-3.5 h-3.5" /> },
                ].map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setReportSubTab(sub.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                      reportSubTab === sub.id
                        ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {sub.icon}
                    {sub.label}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reportIncludeUnassigned}
                  onChange={(e) => setReportIncludeUnassigned(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                Include Unassigned Records
              </label>
            </div>
          </div>

          {reportData && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <StatCell label="Scoped Days" value={reportData.totals.total_records} />
              <StatCell label="Present / Half-Day" value={`${reportData.totals.present_days} / ${reportData.totals.half_days}`} tone="positive" />
              <StatCell label="Total Working Hours" value={`${reportData.totals.total_hours}h`} />
              <StatCell label="Total Overtime" value={`${reportData.totals.overtime_hours}h`} tone="warning" />
            </div>
          )}

          {reportLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Generating attendance breakdown reports...
            </div>
          ) : !reportData || reportData.totals.total_records === 0 ? (
            <EmptyState
              title="No assigned attendance records in this report scope"
              description="Assign Team Office attendance records to Work Orders first, or enable 'Include Unassigned Records' to preview unassigned punches."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                {reportSubTab === 'work_order' && (
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Work Order</th>
                        <th className="px-4 py-3">Client / Location</th>
                        <th className="px-4 py-3 text-right">Workers</th>
                        <th className="px-4 py-3 text-right">Total Days</th>
                        <th className="px-4 py-3 text-right">Present</th>
                        <th className="px-4 py-3 text-right">Half-Day</th>
                        <th className="px-4 py-3 text-right">Absent</th>
                        <th className="px-4 py-3 text-right">Hours</th>
                        <th className="px-4 py-3 text-right">OT Hours</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.by_work_order.map((row, idx) => (
                        <tr key={`${row.work_order_number}-${idx}`} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-semibold text-slate-900">{row.work_order_number}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            {row.location_name}
                            {row.client_name ? ` · ${row.client_name}` : ''}
                          </td>
                          <td className="px-4 py-3 text-right font-mono">{row.unique_workers}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">{row.total_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-700">{row.present_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-amber-700">{row.half_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-red-700">{row.absent_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.total_hours}h</td>
                          <td className="px-4 py-3 text-right font-mono">{row.overtime_hours}h</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportSubTab === 'location' && (
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Location</th>
                        <th className="px-4 py-3">Assigned Work Orders</th>
                        <th className="px-4 py-3 text-right">Workers</th>
                        <th className="px-4 py-3 text-right">Total Days</th>
                        <th className="px-4 py-3 text-right">Present</th>
                        <th className="px-4 py-3 text-right">Half-Day</th>
                        <th className="px-4 py-3 text-right">Absent</th>
                        <th className="px-4 py-3 text-right">Hours</th>
                        <th className="px-4 py-3 text-right">OT Hours</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.by_location.map((row, idx) => (
                        <tr key={`${row.location_name}-${idx}`} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-semibold text-slate-900">{row.location_name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{row.work_orders_list || 'Location Only'}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.unique_workers}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">{row.total_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-700">{row.present_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-amber-700">{row.half_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-red-700">{row.absent_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.total_hours}h</td>
                          <td className="px-4 py-3 text-right font-mono">{row.overtime_hours}h</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportSubTab === 'worker' && (
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Worker</th>
                        <th className="px-4 py-3">Work Orders</th>
                        <th className="px-4 py-3">Locations</th>
                        <th className="px-4 py-3 text-right">Total Days</th>
                        <th className="px-4 py-3 text-right">Present</th>
                        <th className="px-4 py-3 text-right">Half-Day</th>
                        <th className="px-4 py-3 text-right">Late</th>
                        <th className="px-4 py-3 text-right">Hours</th>
                        <th className="px-4 py-3 text-right">OT</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.by_worker.map((row) => (
                        <tr key={row.device_emp_code} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <div className="font-semibold text-slate-900">{row.worker_name}</div>
                            <div className="text-xs font-mono text-slate-500">
                              {row.staff_code ? `${row.staff_code} · ` : ''}
                              {row.device_emp_code}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">{row.work_orders_list}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{row.locations_list}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">{row.total_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-700">{row.present_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-amber-700">{row.half_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.late_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.total_hours}h</td>
                          <td className="px-4 py-3 text-right font-mono">{row.overtime_hours}h</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportSubTab === 'month' && (
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Month</th>
                        <th className="px-4 py-3 text-right">Workers</th>
                        <th className="px-4 py-3 text-right">Work Orders</th>
                        <th className="px-4 py-3 text-right">Total Days</th>
                        <th className="px-4 py-3 text-right">Assigned</th>
                        <th className="px-4 py-3 text-right">Present</th>
                        <th className="px-4 py-3 text-right">Half-Day</th>
                        <th className="px-4 py-3 text-right">Hours</th>
                        <th className="px-4 py-3 text-right">OT</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.by_month.map((row) => (
                        <tr key={row.month} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">{row.month}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.unique_workers}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.work_orders_count}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">{row.total_days}</td>
                          <td className="px-4 py-3 text-right font-mono text-emerald-700">{row.assigned_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.present_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.half_days}</td>
                          <td className="px-4 py-3 text-right font-mono">{row.total_hours}h</td>
                          <td className="px-4 py-3 text-right font-mono">{row.overtime_hours}h</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {reportSubTab === 'detailed' && (
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Date</th>
                        <th className="px-4 py-3">Worker</th>
                        <th className="px-4 py-3">Punch In / Out</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Work Order</th>
                        <th className="px-4 py-3">Location</th>
                        <th className="px-4 py-3 text-right">Hours</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportData.detailed_rows.map((row) => (
                        <tr key={row.record_key} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-mono text-xs">{row.attendance_date}</td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">{row.worker_name}</div>
                            <div className="text-[11px] font-mono text-slate-500">{row.device_emp_code}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">
                            {row.first_in || '—'} → {row.last_out || '—'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={row.status} />
                          </td>
                          <td className="px-4 py-3 font-medium text-slate-800">
                            {row.assigned_work_order_number || (row.is_assigned ? 'Location Only' : 'Unassigned')}
                          </td>
                          <td className="px-4 py-3 text-slate-600">{row.assigned_location_name || '—'}</td>
                          <td className="px-4 py-3 text-right font-mono">
                            {row.working_hours}h{row.overtime_hours > 0 ? ` (+${row.overtime_hours}h)` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: AUDIT HISTORY                                              */}
      {/* ================================================================= */}
      {activeTab === 'audit' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className={labelCls}>Attendance Month</label>
              <input
                type="month"
                value={auditMonth}
                onChange={(e) => {
                  setAuditMonth(e.target.value);
                  setAuditDate('');
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Specific Date (Optional)</label>
              <input
                type="date"
                value={auditDate}
                onChange={(e) => setAuditDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Search Worker, WO, or Admin</label>
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Worker, WO number, admin name..."
                className={inputCls}
              />
            </div>
            <div>
              <button type="button" onClick={() => void loadAudit()} className={secondaryBtnCls}>
                <RefreshCw className="w-4 h-4" />
                Reload Audit Log
              </button>
            </div>
          </div>

          {auditLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Loading assignment change history...
            </div>
          ) : auditLogs.length === 0 ? (
            <EmptyState
              title="No assignment changes recorded yet"
              description="Every manual Work Order and Location assignment, reassignment, or removal is logged here with Admin identity and timestamp."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Changed At</th>
                      <th className="px-4 py-3">Changed By</th>
                      <th className="px-4 py-3">Worker &amp; Date</th>
                      <th className="px-4 py-3">Action / Mode</th>
                      <th className="px-4 py-3">Previous Assignment</th>
                      <th className="px-4 py-3">New Assignment</th>
                      <th className="px-4 py-3">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 text-xs font-mono text-slate-600 whitespace-nowrap">
                          {fmtTimestamp(log.changed_at)}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium text-slate-900 whitespace-nowrap">
                          {log.changed_by_name || 'Admin'}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 text-xs">{log.worker_name}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {log.device_emp_code} · {log.attendance_date}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border ${
                              log.action === 'ASSIGN'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : log.action === 'REASSIGN'
                                ? 'bg-blue-50 text-blue-800 border-blue-200'
                                : 'bg-red-50 text-red-800 border-red-200'
                            }`}
                          >
                            {log.action === 'UNASSIGN' ? (
                              <XCircle className="w-3 h-3" />
                            ) : (
                              <CheckCircle2 className="w-3 h-3" />
                            )}
                            {log.action}
                          </span>
                          <div className="text-[11px] text-slate-500 mt-0.5 capitalize">{log.assignment_mode}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {log.old_work_order_number || log.old_location_name ? (
                            <>
                              <div className="font-medium">{log.old_work_order_number || 'Location Only'}</div>
                              <div className="text-[11px] text-slate-500">{log.old_location_name}</div>
                            </>
                          ) : (
                            <span className="text-slate-400">Unassigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-900">
                          {log.new_work_order_number || log.new_location_name ? (
                            <>
                              <div className="font-semibold text-[#0B4EA2]">
                                {log.new_work_order_number || 'Location Only'}
                              </div>
                              <div className="text-[11px] text-slate-600">{log.new_location_name}</div>
                            </>
                          ) : (
                            <span className="text-slate-400">Cleared</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 max-w-[200px] truncate" title={log.remarks}>
                          {log.remarks || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <QuickRenameWorkerModal
        target={renameTarget}
        contracts={contracts}
        onClose={() => setRenameTarget(null)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadRecords();
        }}
      />

      <AdminManualPunchModal
        open={adminPunchOpen}
        target={adminPunchTarget}
        onClose={() => setAdminPunchOpen(false)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadRecords();
        }}
      />
    </div>
  );
}
