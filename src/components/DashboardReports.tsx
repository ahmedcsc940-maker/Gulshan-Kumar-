import React, { useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { ArrowRight, CalendarCheck, CheckCircle2, Clock, Database, History, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import {
  exportStructuredReport,
  formatINR,
  formatINRPlain,
  TODAY_ISO,
  CURRENT_MONTH_ISO,
  type ExportFormat,
} from '../lib/exportUtils';
import { EmptyState, InlineAlert, ReportExportMenu, secondaryBtnCls, SectionHeader, StatCell } from './ui';
import { MaterialStockOverview } from './MaterialStockOverview';
import { TodayPunchingDashboard } from './TodayPunchingDashboard';
import { useActiveWorkOrder } from '../lib/workOrderContext';

interface DashboardSummary {
  role: string;
  currentMonth: string;
  selectedMonth?: string;
  financialYear?: string;
  fyStartYear?: number;
  kpis: {
    totalLocations: number;
    totalContracts: number;
    activeContracts: number;
    totalManagers: number;
    totalStaff: number;
    totalWorkers: number;
    todayPresent: number;
    todayHalfDay: number;
    todayAbsent: number;
    totalLabourPaid: number;
    totalApprovedExpenses: number;
    pendingExpenseCount: number;
    rationRentTotal: number;
    totalIncomeReceived: number;
    totalRaBilled: number;
    totalRaOutstanding: number;
    pendingBankReviewCount: number;
    pendingAttendanceApprovalBatches?: number;
    rejectedAttendanceBatches?: number;
  };
  periodSummary?: {
    month_expenses: number;
    month_payroll_gross: number;
    month_payroll_net: number;
    month_statutory: number;
    ytd_expenses: number;
    ytd_payroll_gross: number;
    ytd_payroll_net: number;
    ytd_pf_total: number;
    ytd_esi_total: number;
    ytd_ra_billed: number;
    ytd_ra_received: number;
  };
  siteMonthlyYtdReport?: Array<{
    id: number;
    name: string;
    work_type: string;
    month_expenses: number;
    ytd_expenses: number;
    month_payroll: number;
    ytd_payroll: number;
    ytd_statutory: number;
    ytd_ra_billed: number;
    ytd_ra_received: number;
  }>;
  monthlySeries: Array<{ month: string; income: number; expenses: number }>;
  workOrderReport?: Array<{
    id: number;
    work_order_number: string;
    client_name: string;
    status: string;
    start_date: string;
    end_date: string;
    contract_value: number;
    location_id: number;
    location_name: string;
    work_type: string;
    workers: number;
    today_present: number;
    approved_expenses: number;
    ration_rent: number;
    labour_paid: number;
    payroll_paid: number;
    ra_billed: number;
    ra_received: number;
  }>;
  locationReport: Array<{
    id: number;
    name: string;
    work_type: string;
    contracts: number;
    workers: number;
    approved_expenses: number;
    ration_rent: number;
    labour_paid: number;
    ra_received: number;
  }>;
  categoryBreakdown: Array<{ category: string; total: number }>;
}

interface NotificationItem {
  id: string;
  category: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  module: string;
}

interface RecentWorkItem {
  id: number;
  action: string;
  entity: string;
  entity_id: string;
  details: string;
  user_email: string;
  user_role: string;
  created_at: string;
  module_id: string;
  module_label: string;
}

interface RecentWorkResponse {
  last_module: string | null;
  last_visited_at: string | null;
  recent_work: RecentWorkItem[];
  storage_status?: {
    wal_checkpointed_at?: string | null;
    db_size_bytes?: number;
    wal_size_bytes?: number;
    total_verified_backups?: number;
    latest_backup_at?: string | null;
    local_status?: string;
    latest_backup?: {
      filename?: string;
      created_at?: string;
      local_status?: string;
      remote_status?: string;
    } | null;
  };
}

const MODULE_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  reports: 'Reports & Export',
  locations: 'Locations',
  contracts: 'Contracts & WO',
  painting: 'Painting Work',
  scaffolding: 'Scaffolding Work',
  materials: 'Materials',
  manpower: 'Manpower',
  supervisors: 'Supervisor Management',
  'bank-accounts': 'Bank Account Details',
  'staff-registrations': 'Worker Registrations',
  attendance: 'Attendance Register',
  'attendance-approval': 'Attendance Approval',
  'leave-management': 'Staff & Worker Leave',
  'labour-payments': 'Labour Payments',
  payroll: 'Payroll & Payslips',
  'site-financials': 'Site Financials',
  'ration-rent': 'Ration & Room Rent',
  expenses: 'Daily Finance (Debit & Credit)',
  'bank-statements': 'Bank Statements',
  'ra-bills': 'RA Bills',
  'document-folders': 'Document & Folder Manager',
  'iocl-forms': 'IOCL Forms & Annexure IV',
  'hr-documents': 'HR Documents',
  'worker-documents': 'Worker Documents',
  measurements: 'Measurement Excel',
  'pdf-tools': 'PDF Tools',
  'email-center': 'Email Center',
  users: 'User Accounts',
  'permissions-assignments': 'Permissions & Assignments',
  'audit-backup': 'Backup & Audit',
  'system-health': 'System Health',
  'archived-files': 'Archived & Recovery',
};

function formatWorkTimestamp(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
    const dt = new Date(normalized);
    if (Number.isNaN(dt.getTime())) return raw;
    return dt.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return raw;
  }
}

function getDefaultFyStartYear(): number {
  const now = new Date();
  return now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
}

export function DashboardReports({
  user,
  mode,
  onNavigate,
  initialAlerts,
  initialRecentWork,
}: {
  user: AuthUser;
  mode: 'dashboard' | 'reports';
  onNavigate: (moduleId: string) => void;
  initialAlerts?: NotificationItem[] | null;
  initialRecentWork?: {
    last_module: string | null;
    last_visited_at?: string | null;
    recent_work: Array<{
      id: number;
      action: string;
      entity: string;
      entity_id?: string;
      details: string;
      user_email?: string;
      user_role?: string;
      created_at: string;
      module_id: string;
      module_label: string;
    }>;
    storage_status?: RecentWorkResponse['storage_status'];
  } | null;
}) {
  const { activeContract, activeContractId, setActiveContractId } = useActiveWorkOrder();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [alerts, setAlerts] = useState<NotificationItem[]>(initialAlerts || []);
  const [recentWork, setRecentWork] = useState<RecentWorkResponse | null>(
    initialRecentWork
      ? {
          last_module: initialRecentWork.last_module,
          last_visited_at: initialRecentWork.last_visited_at || null,
          recent_work: initialRecentWork.recent_work.map((w) => ({
            ...w,
            entity_id: w.entity_id || '',
            user_email: w.user_email || '',
            user_role: w.user_role || '',
          })),
          storage_status: initialRecentWork.storage_status,
        }
      : null
  );
  const [showAllRecentWork, setShowAllRecentWork] = useState(false);
  const [reportTab, setReportTab] = useState<'work-order' | 'location' | 'site-ytd' | 'monthly' | 'category'>('work-order');
  const [selectedMonth, setSelectedMonth] = useState<string>(CURRENT_MONTH_ISO());
  const [fyStartYear, setFyStartYear] = useState<number>(getDefaultFyStartYear());
  const [loading, setLoading] = useState(true);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [secondaryReady, setSecondaryReady] = useState(false);
  const [woPage, setWoPage] = useState(1);
  const [locPage, setLocPage] = useState(1);
  const [error, setError] = useState('');
  const loadSeqRef = React.useRef(0);
  const hasHydratedBootstrapRef = React.useRef(false);

  // Sync alerts & recent work smoothly when App.tsx's single /api/auth/bootstrap resolves
  useEffect(() => {
    if (Array.isArray(initialAlerts)) {
      setAlerts(initialAlerts);
      hasHydratedBootstrapRef.current = true;
    }
  }, [initialAlerts]);

  useEffect(() => {
    if (initialRecentWork) {
      setRecentWork({
        last_module: initialRecentWork.last_module,
        last_visited_at: initialRecentWork.last_visited_at || null,
        recent_work: initialRecentWork.recent_work.map((w) => ({
          ...w,
          entity_id: w.entity_id || '',
          user_email: w.user_email || '',
          user_role: w.user_role || '',
        })),
        storage_status: initialRecentWork.storage_status,
      });
    }
  }, [initialRecentWork]);

  async function loadData(monthParam = selectedMonth, fyParam = fyStartYear, forceRefreshAux = false) {
    const seq = ++loadSeqRef.current;
    setLoading((prev) => (data ? prev : true));
    setDetailsLoading(true);
    setError('');
    setWoPage(1);
    setLocPage(1);
    try {
      const params = new URLSearchParams({ month: monthParam, fy: String(fyParam) });
      if (activeContractId) params.set('contract_id', activeContractId);
      const qs = params.toString();

      // Phase 1: Fast core KPIs + period summary + chart (never blocks on heavy multi-subquery report tables)
      if (mode === 'dashboard') {
        const liteRes = await apiFetch<DashboardSummary>(`/api/dashboard/summary?lite=1&${qs}`);
        if (loadSeqRef.current !== seq) return;
        setData((prev) =>
          prev
            ? {
                ...liteRes,
                workOrderReport: prev.workOrderReport,
                locationReport: prev.locationReport,
                siteMonthlyYtdReport: prev.siteMonthlyYtdReport,
                categoryBreakdown: prev.categoryBreakdown,
              }
            : liteRes
        );
        setLoading(false);
        setSecondaryReady(true);
      }

      // Phase 2: Async background fetch of detailed report tables (and alerts/recentWork only on explicit refresh or when bootstrap absent)
      const needAlerts = forceRefreshAux || (initialAlerts === undefined && !hasHydratedBootstrapRef.current);
      const needRecentWork =
        mode === 'dashboard' && (forceRefreshAux || (initialRecentWork === undefined && !hasHydratedBootstrapRef.current));

      const [fullRes, notifRes, workRes] = await Promise.all([
        apiFetch<DashboardSummary>(`/api/dashboard/summary?${qs}`),
        needAlerts ? apiFetch<{ alerts: NotificationItem[] }>('/api/notifications').catch(() => null) : Promise.resolve(null),
        needRecentWork ? apiFetch<RecentWorkResponse>('/api/work/recent').catch(() => null) : Promise.resolve(null),
      ]);
      if (loadSeqRef.current !== seq) return;
      setData(fullRes);
      if (notifRes) setAlerts(notifRes.alerts || []);
      if (workRes) setRecentWork(workRes);
    } catch (err: unknown) {
      if (loadSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Failed to load dashboard summary');
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
        setDetailsLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadData(selectedMonth, fyStartYear, false);
  }, [selectedMonth, fyStartYear, mode, activeContractId]);

  const isAdmin = user.role === 'admin';
  const currentFyBase = getDefaultFyStartYear();
  const fyOptions = [currentFyBase + 1, currentFyBase, currentFyBase - 1, currentFyBase - 2];

  const activeReportLabel =
    reportTab === 'work-order'
      ? 'Work Order-Wise Operations & Financial Report'
      : reportTab === 'location'
      ? 'Location-Wise Operations Report'
      : reportTab === 'site-ytd'
      ? `Site Monthly (${selectedMonth}) & YTD`
      : reportTab === 'monthly'
      ? 'Monthly Financial Summary'
      : 'Expense Categories Report';

  async function handleExportReport(format: ExportFormat) {
    if (!data) return;
    const woTag = activeContract ? ` · WO ${activeContract.work_order_number}` : '';
    if (reportTab === 'work-order') {
      const rows = data.workOrderReport || [];
      const cols = isAdmin
        ? ['Work Order No', 'Client', 'Location', 'Status', 'Active Workers', 'Today Present', 'Labour Paid (INR)', 'Payroll Paid (INR)', 'Approved Expenses (INR)', 'RA Billed (INR)', 'RA Received (INR)']
        : ['Work Order No', 'Client', 'Location', 'Status', 'Active Workers', 'Today Present', 'Labour Paid (INR)', 'Payroll Paid (INR)', 'Approved Expenses (INR)'];
      const pdfCols = isAdmin
        ? ['Work Order', 'Location', 'Status', 'Workers', 'Labour Paid', 'Expenses', 'RA Billed', 'RA Recd']
        : ['Work Order', 'Location', 'Status', 'Workers', 'Labour Paid', 'Payroll', 'Expenses'];
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-work-order-report-${TODAY_ISO()}`,
        sheetName: 'Work Order Report',
        title: `Work Order-Wise Operations & Financial Report${woTag}`,
        subtitle: `Period: ${selectedMonth} · ${data.financialYear || `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`}`,
        columns: cols,
        rows: rows.map((r) =>
          isAdmin
            ? [r.work_order_number, r.client_name, r.location_name, r.status, r.workers, r.today_present, r.labour_paid, r.payroll_paid, r.approved_expenses, r.ra_billed, r.ra_received]
            : [r.work_order_number, r.client_name, r.location_name, r.status, r.workers, r.today_present, r.labour_paid, r.payroll_paid, r.approved_expenses]
        ),
        pdfColumns: pdfCols,
        pdfRows: rows.map((r) =>
          isAdmin
            ? [r.work_order_number, r.location_name, r.status, r.workers, formatINRPlain(r.labour_paid), formatINRPlain(r.approved_expenses), formatINRPlain(r.ra_billed), formatINRPlain(r.ra_received)]
            : [r.work_order_number, r.location_name, r.status, r.workers, formatINRPlain(r.labour_paid), formatINRPlain(r.payroll_paid), formatINRPlain(r.approved_expenses)]
        ),
      });
      return;
    }
    if (reportTab === 'location') {
      const cols = isAdmin
        ? ['Location', 'Work Type', 'Contracts', 'Active Workers', 'Labour Paid (INR)', 'Ration & Room Rent (INR)', 'Approved Expenses (INR)', 'RA Bills Received (INR)']
        : ['Location', 'Work Type', 'Contracts', 'Active Workers', 'Labour Paid (INR)', 'Ration & Room Rent (INR)', 'Approved Expenses (INR)'];
      const pdfCols = isAdmin
        ? ['Location', 'Work Type', 'Contracts', 'Workers', 'Labour Paid', 'Ration & Rent', 'Expenses', 'RA Received']
        : ['Location', 'Work Type', 'Contracts', 'Workers', 'Labour Paid', 'Ration & Rent', 'Expenses'];
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-location-report-${TODAY_ISO()}`,
        sheetName: 'Location Report',
        title: 'Location-Wise Operations & Cost Report',
        subtitle: `Period: ${selectedMonth} · ${data.financialYear || `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`}`,
        columns: cols,
        rows: data.locationReport.map((r) =>
          isAdmin
            ? [r.name, r.work_type, r.contracts, r.workers, r.labour_paid, r.ration_rent, r.approved_expenses, r.ra_received]
            : [r.name, r.work_type, r.contracts, r.workers, r.labour_paid, r.ration_rent, r.approved_expenses]
        ),
        pdfColumns: pdfCols,
        pdfRows: data.locationReport.map((r) =>
          isAdmin
            ? [r.name, r.work_type, r.contracts, r.workers, formatINRPlain(r.labour_paid), formatINRPlain(r.ration_rent), formatINRPlain(r.approved_expenses), formatINRPlain(r.ra_received)]
            : [r.name, r.work_type, r.contracts, r.workers, formatINRPlain(r.labour_paid), formatINRPlain(r.ration_rent), formatINRPlain(r.approved_expenses)]
        ),
      });
    } else if (reportTab === 'site-ytd') {
      const fyLabel = data.financialYear || `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`;
      const cols = isAdmin
        ? ['Site', 'Work Type', `${selectedMonth} Expenses (INR)`, `${selectedMonth} Payroll (INR)`, `${fyLabel} YTD Expenses (INR)`, `${fyLabel} YTD Payroll (INR)`, `${fyLabel} YTD Statutory PF+ESI (INR)`, `${fyLabel} YTD RA Billed (INR)`, `${fyLabel} YTD RA Received (INR)`]
        : ['Site', 'Work Type', `${selectedMonth} Expenses (INR)`, `${selectedMonth} Payroll (INR)`, `${fyLabel} YTD Expenses (INR)`, `${fyLabel} YTD Payroll (INR)`, `${fyLabel} YTD Statutory PF+ESI (INR)`];
      const pdfCols = isAdmin
        ? ['Site', `${selectedMonth} Exp`, `${selectedMonth} Payroll`, `${fyLabel} Exp`, `${fyLabel} Payroll`, `${fyLabel} PF+ESI`, `${fyLabel} RA Billed`, `${fyLabel} RA Recd`]
        : ['Site', `${selectedMonth} Exp`, `${selectedMonth} Payroll`, `${fyLabel} Exp`, `${fyLabel} Payroll`, `${fyLabel} PF+ESI`];
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-site-monthly-ytd-${selectedMonth}-${fyLabel.replace(/\s+/g, '')}`,
        sheetName: 'Site Monthly & YTD',
        title: `Site-Wise Monthly (${selectedMonth}) & ${fyLabel} YTD Report`,
        subtitle: `Consolidated site spend, payroll, statutory PF/ESI, and billing (${fyLabel})`,
        columns: cols,
        rows: (data.siteMonthlyYtdReport || []).map((r) =>
          isAdmin
            ? [r.name, r.work_type, r.month_expenses, r.month_payroll, r.ytd_expenses, r.ytd_payroll, r.ytd_statutory, r.ytd_ra_billed, r.ytd_ra_received]
            : [r.name, r.work_type, r.month_expenses, r.month_payroll, r.ytd_expenses, r.ytd_payroll, r.ytd_statutory]
        ),
        pdfColumns: pdfCols,
        pdfRows: (data.siteMonthlyYtdReport || []).map((r) =>
          isAdmin
            ? [r.name, formatINRPlain(r.month_expenses), formatINRPlain(r.month_payroll), formatINRPlain(r.ytd_expenses), formatINRPlain(r.ytd_payroll), formatINRPlain(r.ytd_statutory), formatINRPlain(r.ytd_ra_billed), formatINRPlain(r.ytd_ra_received)]
            : [r.name, formatINRPlain(r.month_expenses), formatINRPlain(r.month_payroll), formatINRPlain(r.ytd_expenses), formatINRPlain(r.ytd_payroll), formatINRPlain(r.ytd_statutory)]
        ),
      });
    } else if (reportTab === 'monthly') {
      const cols = isAdmin
        ? ['Month', 'Income Received (INR)', 'Approved Expenses (INR)', 'Net Surplus (INR)']
        : ['Month', 'Approved Expenses (INR)'];
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-monthly-report-${TODAY_ISO()}`,
        sheetName: 'Monthly Report',
        title: 'Monthly Financial Summary',
        subtitle: `Verified RA income vs approved site expenses (${data.financialYear || `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`})`,
        columns: cols,
        rows: data.monthlySeries.map((m) =>
          isAdmin ? [m.month, m.income, m.expenses, m.income - m.expenses] : [m.month, m.expenses]
        ),
        pdfColumns: isAdmin ? ['Month', 'Income Received', 'Approved Expenses', 'Net Surplus'] : ['Month', 'Approved Expenses'],
        pdfRows: data.monthlySeries.map((m) =>
          isAdmin
            ? [m.month, formatINRPlain(m.income), formatINRPlain(m.expenses), formatINRPlain(m.income - m.expenses)]
            : [m.month, formatINRPlain(m.expenses)]
        ),
      });
    } else {
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-expense-categories-${TODAY_ISO()}`,
        sheetName: 'Expense Categories',
        title: 'Expense Breakdown by Category',
        subtitle: `Approved expenditure grouped by category (${selectedMonth})`,
        columns: ['Category', 'Approved Total (INR)'],
        rows: data.categoryBreakdown.map((c) => [c.category, c.total]),
        pdfRows: data.categoryBreakdown.map((c) => [c.category, formatINRPlain(c.total)]),
      });
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-12 bg-slate-200/70 rounded animate-pulse w-1/3" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const k = data?.kpis;

  return (
    <div className="space-y-6">
      <SectionHeader
        title={mode === 'dashboard' ? 'M/s Gulshan Kumar — Operations Overview' : 'M/s Gulshan Kumar — Financial & Operations Reports'}
        subtitle={
          isAdmin
            ? 'Company-wide real-time metrics across all IOCL sites, work orders, workforce, payroll, expenses, and RA bills.'
            : 'Live operational metrics restricted strictly to your Admin-assigned project locations.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              title="Select Report Month"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            />
            <select
              value={fyStartYear}
              onChange={(e) => setFyStartYear(Number(e.target.value))}
              title="Select Indian Financial Year (Apr-Mar)"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              {fyOptions.map((y) => (
                <option key={y} value={y}>
                  FY {y}-{String((y + 1) % 100).padStart(2, '0')}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void loadData(selectedMonth, fyStartYear, true)} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
            <ReportExportMenu
              variant="brand"
              label="Export Report"
              reportLabel={activeReportLabel}
              disabled={!data}
              onExport={handleExportReport}
            />
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

      {/* Post-Login Last Saved Work & Verified Storage Protection Panel */}
      {mode === 'dashboard' && recentWork && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-md bg-[#0B4EA2]/10 text-[#0B4EA2] flex items-center justify-center shrink-0">
                <History className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {isAdmin ? 'Last Saved Work Across Company' : 'Your Last Saved Work'}
                  </h3>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                    <CheckCircle2 className="w-3 h-3" />
                    Auto-Saved to Disk · {recentWork.storage_status?.total_verified_backups ?? 0} Verified Backups
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  Every saved record is immediately flushed to SQLite and protected by automated verified backups.
                  {(recentWork.storage_status?.latest_backup?.created_at || recentWork.storage_status?.latest_backup_at) && (
                    <span className="ml-1 text-slate-500">
                      Latest verified backup:{' '}
                      {formatWorkTimestamp(
                        recentWork.storage_status?.latest_backup?.created_at ||
                          recentWork.storage_status?.latest_backup_at
                      )}
                      {isAdmin && recentWork.storage_status?.latest_backup?.remote_status === 'uploaded'
                        ? ' · Google Drive Synced'
                        : ''}
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {recentWork.last_module && recentWork.last_module !== 'dashboard' && (
                <button
                  type="button"
                  onClick={() => onNavigate(recentWork.last_module!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded-md transition-colors"
                >
                  Resume: {MODULE_LABELS[recentWork.last_module] || recentWork.last_module}
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('audit-backup')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  <Database className="w-3.5 h-3.5 text-[#0B4EA2]" />
                  Backup &amp; Restore
                </button>
              )}
            </div>
          </div>

          {recentWork.recent_work.length === 0 ? (
            <div className="px-5 py-4 text-xs text-slate-500">
              No saved activity recorded yet. All future entries, attendance, bills, and uploads you save will appear here automatically right after login.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {(showAllRecentWork ? recentWork.recent_work : recentWork.recent_work.slice(0, 6)).map((item) => (
                <div
                  key={item.id}
                  className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-block text-[11px] font-semibold text-[#0B4EA2] bg-[#0B4EA2]/8 px-2 py-0.5 rounded shrink-0">
                        {item.module_label}
                      </span>
                      <span className="text-xs font-medium text-slate-800 truncate">
                        {item.details || `${item.action} · ${item.entity}`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatWorkTimestamp(item.created_at)}
                      </span>
                      {isAdmin && item.user_email && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Saved by {item.user_email}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate(item.module_id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:text-[#093E82] shrink-0 self-start sm:self-center"
                  >
                    Open
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {recentWork.recent_work.length > 6 && (
                <div className="px-5 py-2 bg-slate-50/50 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowAllRecentWork((v) => !v)}
                    className="text-xs font-medium text-[#0B4EA2] hover:text-[#093E82]"
                  >
                    {showAllRecentWork
                      ? 'Show fewer items'
                      : `Show all ${recentWork.recent_work.length} recent saved items`}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {k && (
        <>
          {/* Primary KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell
              label={isAdmin ? 'Total Locations & Contracts' : 'Assigned Locations & Contracts'}
              value={`${k.totalLocations} / ${k.totalContracts}`}
              subtext={`${k.activeContracts} active work orders`}
            />
            <StatCell
              label={isAdmin ? 'Workforce (Workers · Staff · Logins)' : 'Active Site Workers'}
              value={isAdmin ? `${k.totalWorkers}` : k.totalWorkers}
              subtext={
                isAdmin
                  ? `${k.totalManagers} Staff · ${k.totalStaff} Worker accounts`
                  : `Today: ${k.todayPresent} Present · ${k.todayHalfDay} Half · ${k.todayAbsent} Absent`
              }
            />
            <StatCell
              label="Today's Attendance"
              value={`${k.todayPresent} P / ${k.todayHalfDay} H`}
              subtext={`${k.todayAbsent} Absent · Labour Paid ${formatINR(k.totalLabourPaid)}`}
            />
            <StatCell
              label="Approved Site Expenses"
              value={formatINR(k.totalApprovedExpenses)}
              subtext={`${k.pendingExpenseCount} pending approval · Ration/Rent ${formatINR(k.rationRentTotal)}`}
              tone={k.pendingExpenseCount > 0 ? 'warning' : 'default'}
            />
          </div>

          {/* Visible Attendance Approval & Register Action Bar */}
          {mode === 'dashboard' && isAdmin && (
            <div
              className={`rounded-lg border px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                (k.pendingAttendanceApprovalBatches || 0) > 0
                  ? 'bg-amber-50/80 border-amber-200'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-9 h-9 rounded-md flex items-center justify-center shrink-0 ${
                    (k.pendingAttendanceApprovalBatches || 0) > 0
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-[#0B4EA2]/10 text-[#0B4EA2]'
                  }`}
                >
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    Attendance Approval{' '}
                    {(k.pendingAttendanceApprovalBatches || 0) > 0 ? (
                      <span className="ml-1.5 text-xs font-mono text-[#D32F2F]">
                        ({k.pendingAttendanceApprovalBatches} Pending Batch
                        {(k.pendingAttendanceApprovalBatches || 0) > 1 ? 'es' : ''})
                      </span>
                    ) : (
                      <span className="ml-1.5 text-xs font-normal text-slate-500">(All caught up)</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {(k.pendingAttendanceApprovalBatches || 0) > 0
                      ? 'Site Managers have submitted attendance awaiting your approval before Monthly Payroll can be generated.'
                      : 'Review submitted site attendance by work order and month, approve worked days, and unlock Monthly Payroll generation.'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate('attendance-approval')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md"
                >
                  <ShieldCheck className="w-4 h-4" />
                  Attendance Approval
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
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
                  className={secondaryBtnCls}
                >
                  Monthly Payroll
                </button>
              </div>
            </div>
          )}

          {mode === 'dashboard' && !isAdmin && (
            <div
              className={`rounded-lg border px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                (k.rejectedAttendanceBatches || 0) > 0
                  ? 'bg-red-50/80 border-red-200'
                  : 'bg-white border-slate-200'
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-md bg-[#0B4EA2]/10 text-[#0B4EA2] flex items-center justify-center shrink-0">
                  <CalendarCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    Site Attendance Register
                    {(k.rejectedAttendanceBatches || 0) > 0 && (
                      <span className="ml-1.5 text-xs font-mono text-red-700">
                        ({k.rejectedAttendanceBatches} Rejected — Correction Needed)
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {(k.rejectedAttendanceBatches || 0) > 0
                      ? 'Admin rejected a submitted attendance batch. Review the rejection reason, correct daily entries, and resubmit for approval.'
                      : 'Mark daily worker attendance for your assigned locations and submit monthly attendance for Admin approval.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md shrink-0"
              >
                <CalendarCheck className="w-4 h-4" />
                Open Attendance Register
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Admin-only Company Financial KPIs */}
          {isAdmin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <StatCell
                label="Total Income (RA Bills Received)"
                value={formatINR(k.totalIncomeReceived)}
                subtext={`Total RA Billed: ${formatINR(k.totalRaBilled)}`}
                tone="positive"
              />
              <StatCell
                label="RA Bills Outstanding"
                value={formatINR(k.totalRaOutstanding)}
                subtext="Approved / submitted receivables due"
                tone={k.totalRaOutstanding > 0 ? 'warning' : 'default'}
              />
              <StatCell
                label="Net Cash Position (Income - Exp - Labour)"
                value={formatINR(k.totalIncomeReceived - k.totalApprovedExpenses - k.totalLabourPaid)}
                subtext="Realized receipts minus approved spend"
                tone={
                  k.totalIncomeReceived - k.totalApprovedExpenses - k.totalLabourPaid >= 0 ? 'positive' : 'danger'
                }
              />
              <StatCell
                label="Bank Debits Awaiting Admin Action"
                value={k.pendingBankReviewCount}
                subtext="Pending approval or Review Required"
                tone={k.pendingBankReviewCount > 0 ? 'warning' : 'default'}
              />
            </div>
          )}

          {/* Today's Punching Dashboard (loads asynchronously after core KPIs paint) */}
          {mode === 'dashboard' && secondaryReady && (
            <TodayPunchingDashboard user={user} onNavigate={onNavigate} />
          )}

          {/* Material Stock Overview on Main Dashboard (loads asynchronously after core KPIs paint) */}
          {mode === 'dashboard' && secondaryReady && (
            <MaterialStockOverview
              user={user}
              compact
              onNavigateMaterials={() => onNavigate('materials')}
            />
          )}

          {/* Monthly & Financial Year (Apr-Mar) Consolidated Summary */}
          {data?.periodSummary && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Consolidated Monthly ({data.selectedMonth || selectedMonth}) &amp;{' '}
                    {data.financialYear || `FY ${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`} YTD Summary
                  </h2>
                  <p className="text-xs text-slate-500">
                    Site-scoped approved expenses, validated Wage Register payroll, statutory PF/ESI liability, and Indian Financial Year RA billing.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCell
                  label={`Month (${data.selectedMonth || selectedMonth}) Spend`}
                  value={formatINR(data.periodSummary.month_expenses + data.periodSummary.month_payroll_net)}
                  subtext={`Exp ${formatINR(data.periodSummary.month_expenses)} · Net Pay ${formatINR(data.periodSummary.month_payroll_net)}`}
                />
                <StatCell
                  label={`${data.financialYear || 'FY'} YTD Approved Expenses`}
                  value={formatINR(data.periodSummary.ytd_expenses)}
                  subtext="Apr–Mar verified site expenses"
                />
                <StatCell
                  label={`${data.financialYear || 'FY'} YTD Payroll & Statutory`}
                  value={formatINR(data.periodSummary.ytd_payroll_net)}
                  subtext={`Gross ${formatINR(data.periodSummary.ytd_payroll_gross)} · PF ${formatINR(data.periodSummary.ytd_pf_total)} · ESI ${formatINR(data.periodSummary.ytd_esi_total)}`}
                />
                {isAdmin ? (
                  <StatCell
                    label={`${data.financialYear || 'FY'} YTD RA Billed vs Recd`}
                    value={formatINR(data.periodSummary.ytd_ra_received)}
                    subtext={`Billed ${formatINR(data.periodSummary.ytd_ra_billed)} in FY`}
                    tone="positive"
                  />
                ) : (
                  <StatCell
                    label={`Month (${data.selectedMonth || selectedMonth}) PF + ESI`}
                    value={formatINR(data.periodSummary.month_statutory)}
                    subtext="Combined employee + employer statutory"
                  />
                )}
              </div>
            </div>
          )}

          {/* Charts + Priority Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {isAdmin ? 'Monthly Income vs Approved Expenses (INR)' : 'Monthly Site Expenses (INR)'}
                  </h2>
                  <p className="text-xs text-slate-500">Aggregated from verified RA bills and approved expense entries</p>
                </div>
              </div>
              {data && data.monthlySeries.length > 0 ? (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.monthlySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="month" tick={{ fontSize: 12, fill: '#64748B' }} />
                      <YAxis tick={{ fontSize: 12, fill: '#64748B' }} />
                      <Tooltip
                        formatter={(val) => formatINR(Number(val))}
                        contentStyle={{
                          borderRadius: '6px',
                          borderColor: '#E2E8F0',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      {isAdmin && <Bar dataKey="income" name="RA Income (INR)" fill="#0B4EA2" radius={[3, 3, 0, 0]} />}
                      <Bar dataKey="expenses" name="Approved Expenses (INR)" fill="#64748B" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="h-56 flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-md px-4">
                  <p className="text-sm font-medium text-slate-700">No financial transactions recorded yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Add approved expenses or RA bills to visualize monthly INR trends here.
                  </p>
                </div>
              )}
            </div>

            <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
                <h2 className="text-base font-semibold text-slate-900">Active Alerts ({alerts.length})</h2>
                <div className="flex items-center gap-2">
                  {alerts.length > 0 && (
                    <ReportExportMenu
                      label="Export"
                      reportLabel="Operational Alerts Digest"
                      onExport={async (fmt) => {
                        await exportStructuredReport({
                          format: fmt,
                          filenameBase: `gk-cms-alerts-${TODAY_ISO()}`,
                          sheetName: 'Active Alerts',
                          title: 'M/s Gulshan Kumar — Operational Alerts Digest',
                          subtitle: `Pending Approvals, Bills, Documents & Low-Stock Alerts (${TODAY_ISO()})`,
                          columns: ['Severity', 'Category', 'Alert Title', 'Details', 'Module'],
                          rows: alerts.map((a) => [a.severity.toUpperCase(), a.category, a.title, a.detail, a.module]),
                          pdfColumns: ['Severity', 'Category', 'Alert', 'Details'],
                          pdfRows: alerts.map((a) => [a.severity.toUpperCase(), a.category, a.title, a.detail]),
                        });
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('notifications')}
                    className="text-xs font-medium text-[#0B4EA2] hover:underline whitespace-nowrap"
                  >
                    View all
                  </button>
                </div>
              </div>
              {alerts.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                  <p className="text-sm font-medium text-slate-700">No pending alerts</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Missing HR docs, expiring worker KYC, pending approvals, and contract expiries appear here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 mt-2 max-h-64 overflow-y-auto">
                  {alerts.slice(0, 6).map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => onNavigate(a.module)}
                      className="w-full text-left py-2.5 hover:bg-slate-50 transition-colors flex items-start justify-between gap-2 px-1 rounded"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-500">{a.category}</div>
                        <div
                          className={`text-sm font-medium truncate ${
                            a.severity === 'critical'
                              ? 'text-red-700'
                              : a.severity === 'warning'
                              ? 'text-amber-800'
                              : 'text-slate-900'
                          }`}
                        >
                          {a.title}
                        </div>
                        <div className="text-xs text-slate-500 line-clamp-1">{a.detail}</div>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-1" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Interactive Reports Section */}
          <div className="bg-white border border-slate-200 rounded-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
                {[
                  { id: 'work-order', label: 'Work Order-Wise' },
                  { id: 'location', label: 'Location-Wise' },
                  { id: 'site-ytd', label: `Site Monthly & ${data?.financialYear || 'FY'} YTD` },
                  { id: 'monthly', label: 'Monthly Report' },
                  { id: 'category', label: 'Expense Categories' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setReportTab(t.id as 'work-order' | 'location' | 'site-ytd' | 'monthly' | 'category')}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      reportTab === t.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="text-xs text-slate-500">All currency figures formatted in INR</div>
            </div>

            {reportTab === 'work-order' && (
              <div className="overflow-x-auto">
                {detailsLoading && (!data?.workOrderReport || data.workOrderReport.length === 0) ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Loading Work Order report details...
                  </div>
                ) : !data?.workOrderReport || data.workOrderReport.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No Work Orders found"
                      description="Create a Work Order under Contracts & WO to track workers, attendance, expenses, materials, and RA bills Work Order-wise."
                      actionLabel={isAdmin ? 'Go to Contracts & WO' : undefined}
                      onAction={isAdmin ? () => onNavigate('contracts') : undefined}
                    />
                  </div>
                ) : (
                  <>
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                          <th className="py-3 px-4">Work Order</th>
                          <th className="py-3 px-4">Location</th>
                          <th className="py-3 px-4 text-right">Workers / Present</th>
                          <th className="py-3 px-4 text-right">Labour Paid</th>
                          <th className="py-3 px-4 text-right">Approved Exp</th>
                          {isAdmin && (
                            <>
                              <th className="py-3 px-4 text-right">RA Billed</th>
                              <th className="py-3 px-4 text-right">RA Received</th>
                            </>
                          )}
                          <th className="py-3 px-4 text-right">Workspace</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {data.workOrderReport.slice((woPage - 1) * 15, woPage * 15).map((wo) => {
                          const isSelected = activeContractId === String(wo.id);
                          return (
                            <tr
                              key={wo.id}
                              className={`hover:bg-slate-50/80 ${isSelected ? 'bg-[#0B4EA2]/[0.04]' : ''}`}
                            >
                              <td className="py-3 px-4">
                                <div className="font-semibold text-slate-900 font-mono text-xs">{wo.work_order_number}</div>
                                <div className="text-xs text-slate-500 truncate max-w-[200px]">{wo.client_name}</div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="text-slate-800 font-medium">{wo.location_name}</div>
                                <div className="text-[11px] text-slate-500">{wo.status}</div>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums">
                                <span className="font-semibold text-slate-900">{wo.workers}</span>
                                <span className="text-xs text-emerald-700 ml-1">({wo.today_present} P)</span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(wo.labour_paid)}</td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(wo.approved_expenses)}</td>
                              {isAdmin && (
                                <>
                                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(wo.ra_billed)}</td>
                                  <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                                    {formatINR(wo.ra_received)}
                                  </td>
                                </>
                              )}
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                {isSelected ? (
                                  <button
                                    type="button"
                                    onClick={() => setActiveContractId('')}
                                    className="px-2.5 py-1 text-xs font-semibold text-[#0B4EA2] bg-[#0B4EA2]/10 border border-[#0B4EA2]/30 rounded hover:bg-[#0B4EA2]/15"
                                  >
                                    Active · Show All
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setActiveContractId(String(wo.id))}
                                    className="px-2.5 py-1 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded"
                                  >
                                    Open WO
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {data.workOrderReport.length > 15 && (
                      <div className="px-4 py-2.5 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                        <span>
                          Showing {(woPage - 1) * 15 + 1}–{Math.min(woPage * 15, data.workOrderReport.length)} of{' '}
                          {data.workOrderReport.length} work orders
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={woPage <= 1}
                            onClick={() => setWoPage((p) => Math.max(1, p - 1))}
                            className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                          >
                            Previous
                          </button>
                          <span className="font-mono">
                            Page {woPage} / {Math.ceil(data.workOrderReport.length / 15)}
                          </span>
                          <button
                            type="button"
                            disabled={woPage * 15 >= data.workOrderReport.length}
                            onClick={() => setWoPage((p) => p + 1)}
                            className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {reportTab === 'location' && (
              <div className="overflow-x-auto">
                {detailsLoading && (!data?.locationReport || data.locationReport.length === 0) ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Loading location report details...
                  </div>
                ) : data && data.locationReport.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No locations added yet"
                      description="Create your first project location to start tracking contracts, attendance, labour payments, and expenses."
                      actionLabel={isAdmin ? 'Go to Locations' : undefined}
                      onAction={isAdmin ? () => onNavigate('locations') : undefined}
                    />
                  </div>
                ) : (
                  <>
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                          <th className="py-3 px-4">Location</th>
                          <th className="py-3 px-4">Work Type</th>
                          <th className="py-3 px-4 text-right">Contracts</th>
                          <th className="py-3 px-4 text-right">Workers</th>
                          <th className="py-3 px-4 text-right">Labour Paid</th>
                          <th className="py-3 px-4 text-right">Ration &amp; Rent</th>
                          <th className="py-3 px-4 text-right">Approved Expenses</th>
                          {isAdmin && <th className="py-3 px-4 text-right">RA Received</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {data?.locationReport.slice((locPage - 1) * 15, locPage * 15).map((row) => (
                          <tr key={row.id} className="hover:bg-slate-50/80">
                            <td className="py-3 px-4 font-medium text-slate-900">{row.name}</td>
                            <td className="py-3 px-4 text-slate-600">{row.work_type}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">{row.contracts}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">{row.workers}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.labour_paid)}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.ration_rent)}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums">
                              {formatINR(row.approved_expenses)}
                            </td>
                            {isAdmin && (
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                                {formatINR(row.ra_received)}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {data && data.locationReport.length > 15 && (
                      <div className="px-4 py-2.5 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                        <span>
                          Showing {(locPage - 1) * 15 + 1}–{Math.min(locPage * 15, data.locationReport.length)} of{' '}
                          {data.locationReport.length} locations
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={locPage <= 1}
                            onClick={() => setLocPage((p) => Math.max(1, p - 1))}
                            className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                          >
                            Previous
                          </button>
                          <span className="font-mono">
                            Page {locPage} / {Math.ceil(data.locationReport.length / 15)}
                          </span>
                          <button
                            type="button"
                            disabled={locPage * 15 >= data.locationReport.length}
                            onClick={() => setLocPage((p) => p + 1)}
                            className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {reportTab === 'site-ytd' && (
              <div className="overflow-x-auto">
                {!data?.siteMonthlyYtdReport || data.siteMonthlyYtdReport.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No sites available for monthly / YTD breakdown.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                        <th className="py-3 px-4">Site &amp; Work Type</th>
                        <th className="py-3 px-4 text-right">{selectedMonth} Exp</th>
                        <th className="py-3 px-4 text-right">{selectedMonth} Payroll</th>
                        <th className="py-3 px-4 text-right">{data.financialYear || 'FY'} YTD Exp</th>
                        <th className="py-3 px-4 text-right">{data.financialYear || 'FY'} YTD Payroll</th>
                        <th className="py-3 px-4 text-right">{data.financialYear || 'FY'} PF+ESI</th>
                        {isAdmin && (
                          <>
                            <th className="py-3 px-4 text-right">{data.financialYear || 'FY'} RA Billed</th>
                            <th className="py-3 px-4 text-right">{data.financialYear || 'FY'} RA Recd</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {data.siteMonthlyYtdReport.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50/80">
                          <td className="py-3 px-4">
                            <div className="font-medium text-slate-900">{row.name}</div>
                            <div className="text-xs text-slate-500">{row.work_type}</div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.month_expenses)}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.month_payroll)}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                            {formatINR(row.ytd_expenses)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                            {formatINR(row.ytd_payroll)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                            {formatINR(row.ytd_statutory)}
                          </td>
                          {isAdmin && (
                            <>
                              <td className="py-3 px-4 text-right font-mono tabular-nums">
                                {formatINR(row.ytd_ra_billed)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                                {formatINR(row.ytd_ra_received)}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {reportTab === 'monthly' && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Month</th>
                      {isAdmin && <th className="py-3 px-4 text-right">Income Received (INR)</th>}
                      <th className="py-3 px-4 text-right">Approved Expenses (INR)</th>
                      {isAdmin && <th className="py-3 px-4 text-right">Net Difference (INR)</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {data?.monthlySeries.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 text-center text-slate-500">
                          No monthly records yet.
                        </td>
                      </tr>
                    ) : (
                      data?.monthlySeries.map((m) => (
                        <tr key={m.month} className="hover:bg-slate-50/80">
                          <td className="py-3 px-4 font-mono tabular-nums font-medium text-slate-900">{m.month}</td>
                          {isAdmin && (
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                              {formatINR(m.income)}
                            </td>
                          )}
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.expenses)}</td>
                          {isAdmin && (
                            <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                              {formatINR(m.income - m.expenses)}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {reportTab === 'category' && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Expense Category</th>
                      <th className="py-3 px-4 text-right">Total Approved (INR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {data?.categoryBreakdown.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="py-8 text-center text-slate-500">
                          No approved expenses logged yet.
                        </td>
                      </tr>
                    ) : (
                      data?.categoryBreakdown.map((c) => (
                        <tr key={c.category} className="hover:bg-slate-50/80">
                          <td className="py-3 px-4 font-medium text-slate-900">{c.category}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(c.total)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
