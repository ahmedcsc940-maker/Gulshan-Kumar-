import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CalendarCheck,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Plus,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import {
  CURRENT_MONTH_ISO,
  TODAY_ISO,
  exportAnnexureIVExcel,
  exportAnnexureIVPDF,
  exportIoclFormPDF,
  exportPayslipPDF,
  exportRowsToCSV,
  exportRowsToExcel,
  exportStructuredReport,
  formatBytes,
  formatINR,
  formatINRPlain,
  setReportCompanyHeader,
  type AnnexureIVMetaPayload,
} from '../lib/exportUtils';
import {
  EmptyState,
  FileInputWithRemove,
  InlineAlert,
  Modal,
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

interface LocationOpt {
  id: number;
  name: string;
}

interface ContractOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}

interface WorkerOpt {
  id: number;
  name: string;
  staff_code: string;
  location_id: number;
  daily_wage: number;
}

interface PayrollRunRow {
  id: number;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  payroll_month: string;
  status: string;
  total_workers: number;
  total_gross: number;
  total_overtime_wages?: number;
  total_allowances?: number;
  total_pf_employee: number;
  total_pf_employer: number;
  total_esi_employee: number;
  total_esi_employer: number;
  total_ration_deduction: number;
  total_advance_recovery: number;
  total_loan_recovery?: number;
  total_net_payable: number;
  payment_date: string;
  payment_reference: string;
  reversal_reason: string;
  created_by_name: string | null;
  approved_by_name: string | null;
}

interface PayrollItemRow {
  id: number;
  payroll_run_id: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  mobile: string;
  work_type: string;
  location_name: string;
  work_order_number: string | null;
  payroll_month: string;
  uan_number: string;
  esic_ip_number: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_name: string;
  bank_account_id?: number | null;
  resolved_bank_account_id?: number | null;
  bank_account_holder_name?: string;
  bank_branch_name?: string;
  bank_verification_status?: string;
  account_number_masked?: string;
  account_number_full?: string | null;
  bank_name_snapshot?: string;
  ifsc_snapshot?: string;
  account_last4_snapshot?: string;
  present_days: number;
  half_days: number;
  absent_days: number;
  paid_days: number;
  overtime_hours?: number;
  overtime_wages?: number;
  allowances?: number;
  daily_wage: number;
  gross_wages: number;
  pf_wages: number;
  pf_employee: number;
  pf_employer: number;
  esi_wages: number;
  esi_employee: number;
  esi_employer: number;
  ration_deduction: number;
  advance_recovery: number;
  loan_recovery?: number;
  other_deduction: number;
  net_payable: number;
  payslip_number: string;
  status: string;
}

interface DeductionRow {
  id: number;
  worker_id: number;
  worker_name: string;
  staff_code: string;
  location_name: string;
  deduction_month: string;
  deduction_type: string;
  amount: number;
  status: string;
  source_reference: string;
  remarks: string;
  reversal_reason: string;
  payroll_item_id: number | null;
  approved_by_name: string | null;
}

interface AdvanceBalanceRow {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  location_name: string;
  total_advance_given: number;
  manual_recovery: number;
  payroll_advance_recovered: number;
  total_ration_deducted: number;
  outstanding_advance: number;
  total_loan_given?: number;
  outstanding_loan?: number;
}

interface StatutoryConfig {
  location_id: number | null;
  location_name?: string;
  pf_enabled: number;
  pf_employee_rate: number;
  pf_employer_rate: number;
  pf_wage_ceiling: number;
  esi_enabled: number;
  esi_employee_rate: number;
  esi_employer_rate: number;
  esi_wage_ceiling: number;
  overtime_multiplier?: number;
  company_name: string;
  company_address: string;
  contractor_pf_code: string;
  contractor_esic_code: string;
  labour_license_no: string;
  iocl_vendor_code: string;
}

interface AttendanceReadiness {
  location_id: number;
  contract_id: number | null;
  month: string;
  status: 'missing' | 'draft' | 'awaiting_approval' | 'rejected' | 'approved' | 'partial_approved' | 'no_worked_days';
  can_generate: boolean;
  total_entries: number;
  draft_count: number;
  submitted_count: number;
  approved_count: number;
  rejected_count: number;
  approved_workers: number;
  approved_worked_days: number;
  approved_overtime_hours: number;
  unapproved_worked_days: number;
  submitted_by_name: string | null;
  submitted_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejection_reason: string;
  existing_draft_run_id: number | null;
  locked_run_id: number | null;
  locked_run_status: string | null;
}

export function PayrollModule({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate?: (moduleId: string) => void;
}) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<'payroll' | 'deductions' | 'config'>('payroll');
  const [locations, setLocations] = useState<LocationOpt[]>([]);
  const [contracts, setContracts] = useState<ContractOpt[]>([]);
  const [workers, setWorkers] = useState<WorkerOpt[]>([]);

  const [runs, setRuns] = useState<PayrollRunRow[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [items, setItems] = useState<PayrollItemRow[]>([]);
  const [deductions, setDeductions] = useState<DeductionRow[]>([]);
  const [advanceBalances, setAdvanceBalances] = useState<AdvanceBalanceRow[]>([]);

  const [filterMonth, setFilterMonth] = useState(CURRENT_MONTH_ISO());
  const [filterLocation, setFilterLocation] = useState('');
  const [genLocation, setGenLocation] = useState('');
  const [genContract, setGenContract] = useState('');
  const [genMonth, setGenMonth] = useState(CURRENT_MONTH_ISO());
  const [readiness, setReadiness] = useState<AttendanceReadiness | null>(null);
  const [readinessLoading, setReadinessLoading] = useState(false);

  // Modals
  const [dedModal, setDedModal] = useState(false);
  const [dedForm, setDedForm] = useState({
    worker_id: '',
    deduction_month: CURRENT_MONTH_ISO(),
    deduction_type: 'Ration',
    amount: '',
    source_reference: '',
    remarks: '',
  });

  const [payModalRun, setPayModalRun] = useState<PayrollRunRow | null>(null);
  const [payDate, setPayDate] = useState(TODAY_ISO());
  const [payRef, setPayRef] = useState('');

  const [reverseTarget, setReverseTarget] = useState<{ type: 'payroll' | 'deduction'; id: number; label: string } | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Statutory config state
  const [cfgLocId, setCfgLocId] = useState('');
  const [cfgForm, setCfgForm] = useState({
    pf_enabled: true,
    pf_employee_rate: '12',
    pf_employer_rate: '12',
    pf_wage_ceiling: '15000',
    esi_enabled: true,
    esi_employee_rate: '0.75',
    esi_employer_rate: '3.25',
    esi_wage_ceiling: '21000',
    overtime_multiplier: '2',
    company_name: '',
    company_address: '',
    contractor_pf_code: '',
    contractor_esic_code: '',
    labour_license_no: '',
    iocl_vendor_code: '',
  });

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [canViewFullBank, setCanViewFullBank] = useState(false);
  const [copiedPayrollKey, setCopiedPayrollKey] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadBase() {
    try {
      const [locRes, conRes, wRes] = await Promise.all([
        apiFetch<{ locations: LocationOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ContractOpt[] }>('/api/contracts'),
        apiFetch<{ workers: WorkerOpt[] }>('/api/workers'),
      ]);
      setLocations(locRes.locations || []);
      const cons = conRes.contracts || [];
      setContracts(cons);
      setWorkers(wRes.workers || []);
      if (!isAdmin && !genContract && cons.length > 0) {
        setGenContract(String(cons[0].id));
        setGenLocation(String(cons[0].location_id));
      } else if (locRes.locations?.length && !genLocation) {
        setGenLocation(String(locRes.locations[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load site data');
    }
  }

  async function loadPayroll(runIdOverride?: number | null) {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterLocation) qs.set('location_id', filterLocation);
      if (filterMonth) qs.set('month', filterMonth);
      const activeId = runIdOverride !== undefined ? runIdOverride : selectedRunId;
      if (activeId) qs.set('run_id', String(activeId));

      const res = await apiFetch<{
        runs: PayrollRunRow[];
        items: PayrollItemRow[];
        permissions?: { can_view_full_bank_details?: boolean };
      }>(`/api/payroll?${qs.toString()}`);
      setRuns(res.runs || []);
      setCanViewFullBank(Boolean(res.permissions?.can_view_full_bank_details));
      if (activeId && res.runs.some((r) => r.id === activeId)) {
        setItems(res.items || []);
      } else if (res.runs.length > 0) {
        const firstId = res.runs[0].id;
        setSelectedRunId(firstId);
        const detail = await apiFetch<{
          items: PayrollItemRow[];
          permissions?: { can_view_full_bank_details?: boolean };
        }>(`/api/payroll?run_id=${firstId}`);
        setItems(detail.items || []);
        if (detail.permissions) {
          setCanViewFullBank(Boolean(detail.permissions.can_view_full_bank_details));
        }
      } else {
        setSelectedRunId(null);
        setItems([]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load payroll runs');
    } finally {
      setLoading(false);
    }
  }

  async function loadDeductions() {
    try {
      const qs = new URLSearchParams();
      if (filterLocation) qs.set('location_id', filterLocation);
      if (filterMonth) qs.set('month', filterMonth);
      const res = await apiFetch<{ deductions: DeductionRow[]; advanceBalances: AdvanceBalanceRow[] }>(
        `/api/deductions?${qs.toString()}`
      );
      setDeductions(res.deductions || []);
      setAdvanceBalances(res.advanceBalances || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load deductions');
    }
  }

  async function loadStatutoryConfig(locId: string) {
    try {
      const qs = locId ? `?location_id=${locId}` : '';
      const res = await apiFetch<{ effective: StatutoryConfig }>(`/api/statutory-config${qs}`);
      const c = res.effective;
      setCfgForm({
        pf_enabled: c.pf_enabled === 1,
        pf_employee_rate: String(c.pf_employee_rate ?? 12),
        pf_employer_rate: String(c.pf_employer_rate ?? 12),
        pf_wage_ceiling: String(c.pf_wage_ceiling ?? 15000),
        esi_enabled: c.esi_enabled === 1,
        esi_employee_rate: String(c.esi_employee_rate ?? 0.75),
        esi_employer_rate: String(c.esi_employer_rate ?? 3.25),
        esi_wage_ceiling: String(c.esi_wage_ceiling ?? 21000),
        overtime_multiplier: String(c.overtime_multiplier ?? 2),
        company_name: c.company_name || '',
        company_address: c.company_address || '',
        contractor_pf_code: c.contractor_pf_code || '',
        contractor_esic_code: c.contractor_esic_code || '',
        labour_license_no: c.labour_license_no || '',
        iocl_vendor_code: c.iocl_vendor_code || '',
      });
    } catch {
      // ignore
    }
  }

  async function loadReadiness(locId = genLocation, conId = genContract, month = genMonth) {
    if (!locId || !month) {
      setReadiness(null);
      return;
    }
    setReadinessLoading(true);
    try {
      const qs = new URLSearchParams({ location_id: locId, month });
      if (conId) qs.set('contract_id', conId);
      const res = await apiFetch<AttendanceReadiness>(`/api/payroll/attendance-readiness?${qs.toString()}`);
      setReadiness(res);
    } catch {
      setReadiness(null);
    } finally {
      setReadinessLoading(false);
    }
  }

  useEffect(() => {
    loadBase();
    loadStatutoryConfig('');
  }, []);

  useEffect(() => {
    loadPayroll();
    loadDeductions();
  }, [filterLocation, filterMonth]);

  useEffect(() => {
    loadReadiness(genLocation, genContract, genMonth);
  }, [genLocation, genContract, genMonth]);

  async function selectRun(runId: number) {
    setSelectedRunId(runId);
    try {
      const res = await apiFetch<{
        items: PayrollItemRow[];
        permissions?: { can_view_full_bank_details?: boolean };
      }>(`/api/payroll?run_id=${runId}`);
      setItems(res.items || []);
      if (res.permissions) {
        setCanViewFullBank(Boolean(res.permissions.can_view_full_bank_details));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load wage register');
    }
  }

  async function handleCopyPayrollAccount(
    bankAccountId: number | null | undefined,
    fullAccountNumber: string | null | undefined,
    key: string
  ) {
    if (!fullAccountNumber || !canViewFullBank) return;
    try {
      await navigator.clipboard.writeText(fullAccountNumber);
      setCopiedPayrollKey(key);
      setTimeout(() => setCopiedPayrollKey((prev) => (prev === key ? null : prev)), 2500);
      if (bankAccountId) {
        await apiFetch(`/api/worker-bank-accounts/${bankAccountId}/audit-copy`, {
          method: 'POST',
          body: { context: 'payroll_wage_register' },
        }).catch(() => {});
      }
    } catch {
      setError('Unable to copy account number to clipboard.');
    }
  }

  async function handleGeneratePayroll(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      const res = await apiFetch<{ id: number; total_workers: number; refreshed?: boolean }>('/api/payroll/generate', {
        method: 'POST',
        body: {
          location_id: Number(genLocation),
          contract_id: genContract ? Number(genContract) : null,
          payroll_month: genMonth,
        },
      });
      setFilterMonth(genMonth);
      setSuccess(
        res.refreshed
          ? `Refreshed Monthly Payroll Draft #${res.id} for ${res.total_workers} worker(s) from approved attendance (no duplicate entries created).`
          : `Generated Wage Register & Payroll Draft #${res.id} for ${res.total_workers} worker(s) from approved attendance. Review and approve.`
      );
      await Promise.all([loadPayroll(res.id), loadReadiness(genLocation, genContract, genMonth)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate payroll');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveRun(runId: number) {
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await apiFetch(`/api/payroll/${runId}/approve`, { method: 'PATCH' });
      setSuccess(`Payroll Run #${runId} approved. Individual PDF payslips are now unlocked for workers.`);
      await loadPayroll(runId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to approve payroll');
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkPaid(e: React.FormEvent) {
    e.preventDefault();
    if (!payModalRun) return;
    setError('');
    setBusy(true);
    try {
      await apiFetch(`/api/payroll/${payModalRun.id}/mark-paid`, {
        method: 'PATCH',
        body: { payment_date: payDate, payment_reference: payRef },
      });
      setSuccess(`Payroll Run #${payModalRun.id} marked Paid (Ref: ${payRef}).`);
      setPayModalRun(null);
      setPayRef('');
      await loadPayroll(payModalRun.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to mark payroll paid');
    } finally {
      setBusy(false);
    }
  }

  async function handleControlledReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    setError('');
    setBusy(true);
    try {
      const endpoint =
        reverseTarget.type === 'payroll'
          ? `/api/payroll/${reverseTarget.id}/reverse`
          : `/api/deductions/${reverseTarget.id}/reverse`;
      await apiFetch(endpoint, {
        method: 'POST',
        body: { reason: reverseReason },
      });
      setSuccess(`Controlled reversal logged for ${reverseTarget.label}.`);
      setReverseTarget(null);
      setReverseReason('');
      await Promise.all([loadPayroll(), loadDeductions()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadPayslip(itemId: number) {
    setError('');
    try {
      const res = await apiFetch<{ payslip: Parameters<typeof exportPayslipPDF>[0]; companyConfig: Parameters<typeof exportPayslipPDF>[1] }>(
        `/api/payroll/items/${itemId}/payslip`
      );
      exportPayslipPDF(res.payslip, res.companyConfig);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to generate PDF payslip');
    }
  }

  async function handleCreateDeduction(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/deductions', {
        method: 'POST',
        body: {
          worker_id: Number(dedForm.worker_id),
          deduction_month: dedForm.deduction_month,
          deduction_type: dedForm.deduction_type,
          amount: Number(dedForm.amount),
          source_reference: dedForm.source_reference,
          remarks: dedForm.remarks,
        },
      });
      setDedModal(false);
      setDedForm({ ...dedForm, amount: '', source_reference: '', remarks: '' });
      setSuccess('Monthly deduction recorded with duplicate protection.');
      await loadDeductions();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save deduction');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveDeduction(id: number) {
    setError('');
    try {
      await apiFetch(`/api/deductions/${id}/approve`, { method: 'PATCH' });
      setSuccess(`Deduction #${id} approved for inclusion in monthly payroll.`);
      await loadDeductions();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to approve deduction');
    }
  }

  async function handleSaveStatutoryConfig(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/statutory-config', {
        method: 'PUT',
        body: {
          location_id: cfgLocId ? Number(cfgLocId) : null,
          pf_enabled: cfgForm.pf_enabled,
          pf_employee_rate: Number(cfgForm.pf_employee_rate),
          pf_employer_rate: Number(cfgForm.pf_employer_rate),
          pf_wage_ceiling: Number(cfgForm.pf_wage_ceiling),
          esi_enabled: cfgForm.esi_enabled,
          esi_employee_rate: Number(cfgForm.esi_employee_rate),
          esi_employer_rate: Number(cfgForm.esi_employer_rate),
          esi_wage_ceiling: Number(cfgForm.esi_wage_ceiling),
          overtime_multiplier: Number(cfgForm.overtime_multiplier || 2),
          company_name: cfgForm.company_name,
          company_address: cfgForm.company_address,
          contractor_pf_code: cfgForm.contractor_pf_code,
          contractor_esic_code: cfgForm.contractor_esic_code,
          labour_license_no: cfgForm.labour_license_no,
          iocl_vendor_code: cfgForm.iocl_vendor_code,
        },
      });
      if (!cfgLocId) {
        setReportCompanyHeader(cfgForm);
      }
      setSuccess('Statutory PF/ESI rates, overtime multiplier, and contractor IOCL compliance codes saved.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save statutory config');
    } finally {
      setBusy(false);
    }
  }

  const activeRun = runs.find((r) => r.id === selectedRunId) || null;
  const siteContracts = contracts.filter((c) => !genLocation || c.location_id === Number(genLocation));

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Monthly Payroll, Wage Register & Statutory PF/ESI"
        subtitle="Generate monthly site payroll from approved attendance, configured PF/ESI rules, and approved ration/advance deductions with individual PDF payslips."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('payroll')}
              className={tab === 'payroll' ? primaryBtnCls : secondaryBtnCls}
            >
              <Calculator className="w-4 h-4" />
              Payroll & Wage Register
            </button>
            <button
              type="button"
              onClick={() => setTab('deductions')}
              className={tab === 'deductions' ? primaryBtnCls : secondaryBtnCls}
            >
              <FileText className="w-4 h-4" />
              Ration & Advance Deductions
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setTab('config')}
                className={tab === 'config' ? primaryBtnCls : secondaryBtnCls}
              >
                <Settings className="w-4 h-4" />
                PF/ESI & IOCL Config
              </button>
            )}
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {tab === 'payroll' && (
        <div className="space-y-6">
          {/* Generate Payroll Bar */}
          <form onSubmit={handleGeneratePayroll} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900">Generate / Refresh Monthly Payroll Draft</div>
              <div className="flex flex-wrap items-center gap-2">
                {onNavigate && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigate('attendance')}
                      className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                    >
                      <CalendarCheck className="w-3.5 h-3.5" />
                      Attendance Register
                    </button>
                    {isAdmin && (
                      <>
                        <span className="text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('attendance-approval')}
                          className="text-xs font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Attendance Approval
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div>
                <label className={labelCls}>Site / Location *</label>
                <select
                  value={genLocation}
                  onChange={(e) => {
                    setGenLocation(e.target.value);
                    setGenContract('');
                  }}
                  required
                  className={inputCls}
                >
                  <option value="">Select site...</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Work Order (Optional)</label>
                <select value={genContract} onChange={(e) => setGenContract(e.target.value)} className={inputCls}>
                  <option value="">All Site Work Orders</option>
                  {siteContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Payroll Month *</label>
                <input
                  type="month"
                  value={genMonth}
                  onChange={(e) => setGenMonth(e.target.value)}
                  required
                  className={inputCls}
                />
              </div>
              <div className="lg:col-span-2 flex items-center gap-2">
                <button
                  type="submit"
                  disabled={busy || !genLocation || (readiness !== null && !readiness.can_generate)}
                  className={primaryBtnCls}
                >
                  <Calculator className="w-4 h-4" />
                  {busy
                    ? 'Calculating...'
                    : readiness?.existing_draft_run_id
                    ? 'Refresh Payroll Draft'
                    : 'Generate Wage Register'}
                </button>
              </div>
            </div>

            {/* Live Attendance Approval Readiness Status */}
            {genLocation && (
              <div className="pt-1">
                {readinessLoading ? (
                  <div className="text-xs text-slate-500">Checking approved attendance for {genMonth}...</div>
                ) : readiness ? (
                  readiness.locked_run_id ? (
                    <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Payroll Run <strong>#{readiness.locked_run_id}</strong> for <strong className="font-mono">{genMonth}</strong> is already <strong>{readiness.locked_run_status}</strong>. Use Controlled Reversal if recalculation is needed.
                      </span>
                    </div>
                  ) : readiness.status === 'approved' || readiness.status === 'partial_approved' ? (
                    <div className="rounded-md border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-900">
                      <div className="flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                        <div>
                          <strong>Approved Attendance Ready ({genMonth}):</strong>{' '}
                          <span className="font-mono font-semibold">{readiness.approved_workers}</span> worker(s) ·{' '}
                          <span className="font-mono font-semibold">{readiness.approved_worked_days}</span> worked days
                          {readiness.approved_overtime_hours > 0 ? (
                            <>
                              {' '}
                              · <span className="font-mono font-semibold">{readiness.approved_overtime_hours}h</span> OT
                            </>
                          ) : null}
                          {readiness.approved_by_name ? ` (Approved by ${readiness.approved_by_name})` : ''}.
                          {readiness.existing_draft_run_id ? (
                            <span className="ml-1 text-emerald-800">
                              Clicking <strong>Refresh Payroll Draft</strong> updates Draft #{readiness.existing_draft_run_id} cleanly without creating duplicates.
                            </span>
                          ) : null}
                          {readiness.status === 'partial_approved' && (
                            <div className="text-amber-800 mt-0.5">
                              Note: {readiness.submitted_count + readiness.draft_count + readiness.rejected_count} additional unapproved record(s) are excluded until approved.
                            </div>
                          )}
                        </div>
                      </div>
                      {readiness.status === 'partial_approved' && isAdmin && onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('attendance-approval')}
                          className="px-2.5 py-1 text-xs font-medium text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded shrink-0"
                        >
                          Review Pending Attendance
                        </button>
                      )}
                    </div>
                  ) : readiness.status === 'awaiting_approval' ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
                      <div className="flex items-start gap-2">
                        <Clock className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                        <div>
                          <strong>Awaiting Approval:</strong>{' '}
                          <span className="font-mono font-semibold">{readiness.submitted_count}</span> submitted attendance record(s) for{' '}
                          <strong className="font-mono">{genMonth}</strong> are waiting for Admin approval. Payroll cannot be generated from unapproved attendance.
                        </div>
                      </div>
                      {isAdmin && onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('attendance-approval')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded shrink-0"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Open Attendance Approval
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ) : readiness.status === 'rejected' ? (
                    <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-red-900">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
                        <div>
                          <strong>Attendance Rejected ({genMonth}):</strong>{' '}
                          {readiness.rejection_reason ? `"${readiness.rejection_reason}" — ` : ''}
                          Manager must correct and resubmit attendance, and Admin must approve it before payroll can be generated.
                        </div>
                      </div>
                      {onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('attendance')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded shrink-0"
                        >
                          Open Attendance Register
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ) : readiness.status === 'draft' ? (
                    <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
                      <div className="flex items-start gap-2">
                        <Clock className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                        <div>
                          <strong>Unsubmitted Draft Attendance ({genMonth}):</strong>{' '}
                          <span className="font-mono font-semibold">{readiness.draft_count}</span> draft attendance record(s) exist for this site but have not been submitted and approved yet.
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {onNavigate && (
                          <button
                            type="button"
                            onClick={() => onNavigate('attendance')}
                            className="px-3 py-1.5 text-xs font-medium text-[#0B4EA2] bg-white border border-slate-300 hover:bg-slate-50 rounded"
                          >
                            Submit in Attendance Register
                          </button>
                        )}
                        {isAdmin && onNavigate && (
                          <button
                            type="button"
                            onClick={() => onNavigate('attendance-approval')}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                          >
                            Open Attendance Approval
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-700">
                      <div className="flex items-start gap-2">
                        <CalendarCheck className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                        <div>
                          <strong>No Attendance Recorded ({genMonth}):</strong>{' '}
                          Mark and submit worker attendance in the Attendance Register, then approve it in Attendance Approval to generate payroll.
                        </div>
                      </div>
                      {onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate('attendance')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded shrink-0"
                        >
                          Open Attendance Register
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )
                ) : null}
              </div>
            )}
          </form>

          {/* Filter & Runs Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm font-semibold text-slate-900">Monthly Payroll Runs</div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={filterLocation}
                  onChange={(e) => setFilterLocation(e.target.value)}
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">All Authorized Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <input
                  type="month"
                  value={filterMonth}
                  onChange={(e) => setFilterMonth(e.target.value)}
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
                <button
                  type="button"
                  onClick={() => setFilterMonth('')}
                  className="px-2.5 py-1.5 text-xs text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  All Months
                </button>
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">Loading payroll runs...</div>
            ) : runs.length === 0 ? (
              <EmptyState
                title="No Payroll Runs Found"
                description="Mark site attendance first, then click Generate Wage Register above to calculate monthly wages, PF/ESI, and net pay."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Month</th>
                      <th className="px-4 py-3">Site / WO</th>
                      <th className="px-4 py-3 text-right">Workers</th>
                      <th className="px-4 py-3 text-right">Gross (INR)</th>
                      <th className="px-4 py-3 text-right">PF (Emp+Empr)</th>
                      <th className="px-4 py-3 text-right">ESI (Emp+Empr)</th>
                      <th className="px-4 py-3 text-right">Ration / Adv</th>
                      <th className="px-4 py-3 text-right">Net Payable</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {runs.map((r) => (
                      <tr
                        key={r.id}
                        onClick={() => selectRun(r.id)}
                        className={`cursor-pointer transition-colors ${
                          selectedRunId === r.id ? 'bg-[#0B4EA2]/5' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                          {r.payroll_month}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{r.location_name}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            {r.work_order_number || 'All Site WOs'} · Run #{r.id}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{r.total_workers}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(r.total_gross)}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(r.total_pf_employee + r.total_pf_employer)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(r.total_esi_employee + r.total_esi_employer)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatINR(r.total_ration_deduction + r.total_advance_recovery + (r.total_loan_recovery || 0))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {formatINR(r.total_net_payable)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={r.status} />
                          {r.payment_reference && (
                            <div className="text-[11px] font-mono text-slate-500 mt-0.5">Ref: {r.payment_reference}</div>
                          )}
                          {r.reversal_reason && (
                            <div className="text-[11px] text-red-700 mt-0.5 max-w-[180px] truncate" title={r.reversal_reason}>
                              {r.reversal_reason}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-2">
                            {isAdmin && r.status === 'Draft' && (
                              <button
                                type="button"
                                onClick={() => handleApproveRun(r.id)}
                                className="px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                              >
                                Approve
                              </button>
                            )}
                            {isAdmin && r.status === 'Approved' && (
                              <button
                                type="button"
                                onClick={() => setPayModalRun(r)}
                                className="px-2.5 py-1 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded"
                              >
                                Mark Paid
                              </button>
                            )}
                            {isAdmin && r.status !== 'Reversed' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setReverseTarget({
                                    type: 'payroll',
                                    id: r.id,
                                    label: `Payroll Run #${r.id} (${r.location_name} — ${r.payroll_month})`,
                                  })
                                }
                                className={dangerBtnCls}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Reverse
                              </button>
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

          {/* Selected Wage Register Breakdown */}
          {activeRun && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Monthly Wage Register — {activeRun.location_name} ({activeRun.payroll_month})
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Status: {activeRun.status} · Click any worker&apos;s Payslip PDF button to download an individual confidential payslip.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <ReportExportMenu
                    label="Export Wage Register"
                    reportLabel={`Wage Register — ${activeRun.location_name} (${activeRun.payroll_month})`}
                    onExport={(format) =>
                      exportStructuredReport({
                        format,
                        filenameBase: `wage-register-${activeRun.payroll_month}-run-${activeRun.id}`,
                        sheetName: 'Wage Register',
                        title: `Monthly Wage Register — ${activeRun.location_name} (${activeRun.payroll_month})`,
                        subtitle: `Payroll Run #${activeRun.id} · Status: ${activeRun.status}`,
                        columns: [
                          'Payslip #',
                          'Worker ID',
                          'Worker Name',
                          'UAN',
                          'ESIC IP',
                          'Paid Days',
                          'OT Hours',
                          'OT Wages',
                          'Allowances',
                          'Daily Wage',
                          'Gross Wages',
                          'PF Employee',
                          'PF Employer',
                          'ESI Employee',
                          'ESI Employer',
                          'Ration Deduction',
                          'Advance Recovery',
                          'Loan Recovery',
                          'Net Payable',
                          'Bank A/C',
                          'Account Holder',
                          'Bank Name',
                          'IFSC',
                          'Branch',
                        ],
                        rows: items.map((it) => [
                          it.payslip_number,
                          it.staff_code,
                          it.worker_name,
                          it.uan_number,
                          it.esic_ip_number,
                          it.paid_days,
                          it.overtime_hours || 0,
                          it.overtime_wages || 0,
                          it.allowances || 0,
                          it.daily_wage,
                          it.gross_wages,
                          it.pf_employee,
                          it.pf_employer,
                          it.esi_employee,
                          it.esi_employer,
                          it.ration_deduction,
                          it.advance_recovery,
                          it.loan_recovery || 0,
                          it.net_payable,
                          canViewFullBank && it.account_number_full
                            ? it.account_number_full
                            : it.account_number_masked || it.bank_account_number || '',
                          it.bank_account_holder_name || it.worker_name,
                          it.bank_name || it.bank_name_snapshot || '',
                          it.bank_ifsc || it.ifsc_snapshot || '',
                          it.bank_branch_name || '',
                        ]),
                        pdfColumns: [
                          'Worker ID',
                          'Name',
                          'UAN',
                          'Days',
                          'OT/Allow',
                          'Gross',
                          'PF Emp',
                          'ESI Emp',
                          'Rat/Adv/Loan',
                          'Net Pay',
                        ],
                        pdfRows: items.map((it) => [
                          it.staff_code || `W-${it.worker_id}`,
                          it.worker_name,
                          it.uan_number || '—',
                          it.paid_days,
                          formatINRPlain((it.overtime_wages || 0) + (it.allowances || 0)),
                          formatINRPlain(it.gross_wages),
                          formatINRPlain(it.pf_employee),
                          formatINRPlain(it.esi_employee),
                          formatINRPlain(it.ration_deduction + it.advance_recovery + (it.loan_recovery || 0)),
                          formatINRPlain(it.net_payable),
                        ]),
                      })
                    }
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Worker</th>
                      <th className="px-4 py-3">Bank Account (Salary)</th>
                      <th className="px-4 py-3">UAN / ESIC</th>
                      <th className="px-3 py-3 text-right">Days / OT</th>
                      <th className="px-3 py-3 text-right">OT &amp; Allow.</th>
                      <th className="px-3 py-3 text-right">Gross</th>
                      <th className="px-3 py-3 text-right">PF / ESI (Emp)</th>
                      <th className="px-3 py-3 text-right">Ration</th>
                      <th className="px-3 py-3 text-right">Adv / Loan Rec</th>
                      <th className="px-3 py-3 text-right">Net Payable</th>
                      <th className="px-4 py-3 text-right">Payslip</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {items.map((it) => {
                      const displayAcct = canViewFullBank && it.account_number_full
                        ? it.account_number_full
                        : it.account_number_masked || it.bank_account_number || (it.account_last4_snapshot ? `XXXX${it.account_last4_snapshot}` : '');
                      const copyKey = `payroll-item-${it.id}`;
                      const bankDetailsLine = [
                        it.bank_name || it.bank_name_snapshot,
                        it.bank_ifsc || it.ifsc_snapshot,
                        it.bank_branch_name,
                      ].filter(Boolean).join(' · ');
                      return (
                        <tr key={it.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">{it.worker_name}</div>
                            <div className="text-xs text-slate-500 font-mono">
                              {it.staff_code || `W-${it.worker_id}`} · {formatINR(it.daily_wage)}/d
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {displayAcct ? (
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-xs font-semibold text-slate-900 select-all">
                                    {displayAcct}
                                  </span>
                                  {canViewFullBank && it.account_number_full && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleCopyPayrollAccount(
                                          it.resolved_bank_account_id ?? it.bank_account_id,
                                          it.account_number_full,
                                          copyKey
                                        )
                                      }
                                      title="Copy full bank account number"
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 rounded border border-blue-200"
                                    >
                                      {copiedPayrollKey === copyKey ? (
                                        <>
                                          <Check className="w-3 h-3 text-emerald-700" />
                                          Copied
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="w-3 h-3" />
                                          Copy
                                        </>
                                      )}
                                    </button>
                                  )}
                                </div>
                                {it.bank_account_holder_name && it.bank_account_holder_name !== it.worker_name && (
                                  <div className="text-[11px] text-slate-600">Holder: {it.bank_account_holder_name}</div>
                                )}
                                <div className="text-[11px] text-slate-500">{bankDetailsLine || '—'}</div>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">No bank linked</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-600">
                            <div>UAN: {it.uan_number || '—'}</div>
                            <div>ESIC: {it.esic_ip_number || '—'}</div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-xs">
                            <div>{it.paid_days} d</div>
                            {(it.overtime_hours || 0) > 0 && (
                              <div className="text-[#0B4EA2]">{it.overtime_hours}h OT</div>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-xs text-slate-700">
                            {formatINR((it.overtime_wages || 0) + (it.allowances || 0))}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">{formatINR(it.gross_wages)}</td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-xs text-slate-700">
                            <div>PF {formatINR(it.pf_employee)}</div>
                            <div>ESI {formatINR(it.esi_employee)}</div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                            {formatINR(it.ration_deduction)}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-xs text-slate-700">
                            <div>Adv {formatINR(it.advance_recovery)}</div>
                            {(it.loan_recovery || 0) > 0 && <div>Loan {formatINR(it.loan_recovery || 0)}</div>}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                            {formatINR(it.net_payable)}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleDownloadPayslip(it.id)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                            >
                              <Download className="w-3.5 h-3.5" />
                              PDF
                            </button>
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

      {tab === 'deductions' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCell
              label="Total Outstanding Worker Advances"
              value={formatINR(advanceBalances.reduce((s, b) => s + b.outstanding_advance, 0))}
              subtext="Across active workers in view"
              tone="warning"
            />
            <StatCell
              label="Approved Monthly Deductions"
              value={formatINR(
                deductions.filter((d) => d.status === 'Approved').reduce((s, d) => s + d.amount, 0)
              )}
              subtext="Eligible for automatic payroll recovery"
            />
            <StatCell
              label="Pending Admin Approval"
              value={deductions.filter((d) => d.status === 'Pending').length}
              subtext="Must be approved before payroll run"
            />
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Monthly Ration Deductions & Advance Recovery Ledger
                </h2>
                <p className="text-xs text-slate-500">
                  Duplicate prevention enforced per worker, month, type, amount & reference. Only Admin-approved records are deducted in payroll.
                </p>
              </div>
              <button type="button" onClick={() => setDedModal(true)} className={primaryBtnCls}>
                <Plus className="w-4 h-4" />
                Record Monthly Deduction
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Month</th>
                    <th className="px-4 py-3">Worker</th>
                    <th className="px-4 py-3">Site</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Source Ref / Remarks</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {deductions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No monthly ration or advance recovery deductions recorded for the selected filters.
                      </td>
                    </tr>
                  ) : (
                    deductions.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-mono">{d.deduction_month}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{d.worker_name}</div>
                          <div className="text-xs text-slate-500 font-mono">{d.staff_code}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-700">{d.location_name}</td>
                        <td className="px-4 py-3 font-medium text-slate-900">{d.deduction_type}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {d.source_reference && <div className="font-mono text-slate-800">{d.source_reference}</div>}
                          <div>{d.remarks || '—'}</div>
                          {d.reversal_reason && <div className="text-red-700 mt-0.5">Reversed: {d.reversal_reason}</div>}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-medium">{formatINR(d.amount)}</td>
                        <td className="px-4 py-3">
                          <StatusText status={d.status} />
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {isAdmin && d.status === 'Pending' && (
                              <button
                                type="button"
                                onClick={() => handleApproveDeduction(d.id)}
                                className="px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                              >
                                Approve
                              </button>
                            )}
                            {isAdmin && d.status !== 'Reversed' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setReverseTarget({
                                    type: 'deduction',
                                    id: d.id,
                                    label: `${d.deduction_type} deduction #${d.id} (${d.worker_name})`,
                                  })
                                }
                                className={dangerBtnCls}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                Reverse
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Worker Advance Outstanding Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">Worker Advance & Deduction Balance Tracker</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Worker</th>
                    <th className="px-4 py-3">Site</th>
                    <th className="px-4 py-3 text-right">Advance Given</th>
                    <th className="px-4 py-3 text-right">Recovered (Manual + Payroll)</th>
                    <th className="px-4 py-3 text-right">Outstanding Advance</th>
                    <th className="px-4 py-3 text-right">Outstanding Loan</th>
                    <th className="px-4 py-3 text-right">Total Ration Deducted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {advanceBalances.map((b) => (
                    <tr key={b.worker_id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <span className="font-medium text-slate-900">{b.worker_name}</span>{' '}
                        <span className="text-xs font-mono text-slate-500">{b.staff_code}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">{b.location_name}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(b.total_advance_given)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatINR(b.manual_recovery + b.payroll_advance_recovered)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                        {formatINR(b.outstanding_advance)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-800">
                        {formatINR(b.outstanding_loan || 0)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(b.total_ration_deducted)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'config' && isAdmin && (
        <form onSubmit={handleSaveStatutoryConfig} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Configurable PF / ESIC Rules & IOCL Contractor Registration Details
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure company-wide defaults or site-specific overrides. Used for automatic monthly payroll and IOCL Annexure IV / statutory forms.
              </p>
            </div>
            <select
              value={cfgLocId}
              onChange={(e) => {
                setCfgLocId(e.target.value);
                loadStatutoryConfig(e.target.value);
              }}
              className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">Company-Wide Default</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  Site Override: {l.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3 p-4 border border-slate-200 rounded-md bg-slate-50/50">
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <input
                  type="checkbox"
                  checked={cfgForm.pf_enabled}
                  onChange={(e) => setCfgForm({ ...cfgForm, pf_enabled: e.target.checked })}
                />
                Enable EPF (Provident Fund) Calculation
              </label>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Employee %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cfgForm.pf_employee_rate}
                    onChange={(e) => setCfgForm({ ...cfgForm, pf_employee_rate: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Employer %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cfgForm.pf_employer_rate}
                    onChange={(e) => setCfgForm({ ...cfgForm, pf_employer_rate: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Wage Cap (INR)</label>
                  <input
                    type="number"
                    value={cfgForm.pf_wage_ceiling}
                    onChange={(e) => setCfgForm({ ...cfgForm, pf_wage_ceiling: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3 p-4 border border-slate-200 rounded-md bg-slate-50/50">
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <input
                  type="checkbox"
                  checked={cfgForm.esi_enabled}
                  onChange={(e) => setCfgForm({ ...cfgForm, esi_enabled: e.target.checked })}
                />
                Enable ESIC Calculation
              </label>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Employee %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cfgForm.esi_employee_rate}
                    onChange={(e) => setCfgForm({ ...cfgForm, esi_employee_rate: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Employer %</label>
                  <input
                    type="number"
                    step="0.01"
                    value={cfgForm.esi_employer_rate}
                    onChange={(e) => setCfgForm({ ...cfgForm, esi_employer_rate: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Gross Cap (INR)</label>
                  <input
                    type="number"
                    value={cfgForm.esi_wage_ceiling}
                    onChange={(e) => setCfgForm({ ...cfgForm, esi_wage_ceiling: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Contractor Company Name</label>
              <input
                type="text"
                value={cfgForm.company_name}
                onChange={(e) => setCfgForm({ ...cfgForm, company_name: e.target.value })}
                placeholder="e.g. M/s Gulshan Kumar"
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Registered Office Address</label>
              <input
                type="text"
                value={cfgForm.company_address}
                onChange={(e) => setCfgForm({ ...cfgForm, company_address: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Contractor PF Code</label>
              <input
                type="text"
                value={cfgForm.contractor_pf_code}
                onChange={(e) => setCfgForm({ ...cfgForm, contractor_pf_code: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Contractor ESIC Code</label>
              <input
                type="text"
                value={cfgForm.contractor_esic_code}
                onChange={(e) => setCfgForm({ ...cfgForm, contractor_esic_code: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Labour License Number (CLRA)</label>
              <input
                type="text"
                value={cfgForm.labour_license_no}
                onChange={(e) => setCfgForm({ ...cfgForm, labour_license_no: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>IOCL Vendor Code</label>
              <input
                type="text"
                value={cfgForm.iocl_vendor_code}
                onChange={(e) => setCfgForm({ ...cfgForm, iocl_vendor_code: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Overtime Wage Multiplier (e.g. 2.0x)</label>
              <input
                type="number"
                step="0.25"
                min="1"
                max="4"
                value={cfgForm.overtime_multiplier}
                onChange={(e) => setCfgForm({ ...cfgForm, overtime_multiplier: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Statutory & IOCL Config'}
            </button>
          </div>
        </form>
      )}

      {/* Record Deduction Modal */}
      <Modal
        open={dedModal}
        title="Record Monthly Ration / Advance Recovery Deduction"
        subtitle="Automatically checked against outstanding advance balances and duplicate fingerprints."
        onClose={() => setDedModal(false)}
      >
        <form onSubmit={handleCreateDeduction} className="space-y-4">
          <div>
            <label className={labelCls}>Worker *</label>
            <select
              value={dedForm.worker_id}
              onChange={(e) => setDedForm({ ...dedForm, worker_id: e.target.value })}
              required
              className={inputCls}
            >
              <option value="">Select worker...</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.staff_code || `W-${w.id}`})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Deduction Month *</label>
              <input
                type="month"
                value={dedForm.deduction_month}
                onChange={(e) => setDedForm({ ...dedForm, deduction_month: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Deduction Type *</label>
              <select
                value={dedForm.deduction_type}
                onChange={(e) => setDedForm({ ...dedForm, deduction_type: e.target.value })}
                className={inputCls}
              >
                <option value="Ration">Ration</option>
                <option value="Advance Recovery">Advance Recovery</option>
                <option value="Loan Recovery">Loan Recovery</option>
                <option value="Other">Other</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Amount (INR) *</label>
              <input
                type="number"
                step="0.01"
                min="1"
                value={dedForm.amount}
                onChange={(e) => setDedForm({ ...dedForm, amount: e.target.value })}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Source Voucher / Slip Ref</label>
              <input
                type="text"
                value={dedForm.source_reference}
                onChange={(e) => setDedForm({ ...dedForm, source_reference: e.target.value })}
                placeholder="e.g. RAT-2025-04"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
              value={dedForm.remarks}
              onChange={(e) => setDedForm({ ...dedForm, remarks: e.target.value })}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setDedModal(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Deduction'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Mark Payroll Paid Modal */}
      <Modal
        open={Boolean(payModalRun)}
        title="Confirm Payroll Disbursement"
        subtitle={payModalRun ? `Payroll Run #${payModalRun.id} — ${payModalRun.location_name} (${payModalRun.payroll_month})` : ''}
        onClose={() => setPayModalRun(null)}
      >
        <form onSubmit={handleMarkPaid} className="space-y-4">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700">
            Total Net Payable:{' '}
            <span className="font-mono font-semibold text-slate-900">
              {formatINR(payModalRun?.total_net_payable || 0)}
            </span>
          </div>
          <div>
            <label className={labelCls}>Disbursement Date *</label>
            <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Bank UTR / NEFT Batch Reference *</label>
            <input
              type="text"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              placeholder="e.g. UTR-HDFC2504019912"
              required
              className={inputCls}
            />
          </div>
          <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
            This records a manually verified bank UTR / NEFT disbursement reference in SiteLedger. Confirm only after the transfer has been executed and verified through your bank portal.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setPayModalRun(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              Record Verified Disbursement
            </button>
          </div>
        </form>
      </Modal>

      {/* Controlled Reversal Modal */}
      <Modal
        open={Boolean(reverseTarget)}
        title="Controlled Financial Reversal"
        subtitle={reverseTarget?.label}
        onClose={() => {
          setReverseTarget(null);
          setReverseReason('');
        }}
      >
        <form onSubmit={handleControlledReversal} className="space-y-4">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
            Approved financial records are never silently deleted. Reversing marks this record as <strong>Reversed</strong>{' '}
            and writes a permanent audit log entry.
          </div>
          <div>
            <label className={labelCls}>Mandatory Reversal Reason *</label>
            <textarea
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="State exact correction reason (min 5 characters)..."
              required
              minLength={5}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setReverseTarget(null);
                setReverseReason('');
              }}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button type="submit" disabled={busy} className="px-4 py-2 text-sm font-medium text-white bg-red-700 hover:bg-red-800 rounded-md">
              Confirm Reversal
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ================= IOCL FORMS & ANNEXURE IV MODULE =================

interface IoclPreviewResponse {
  formType: string;
  periodMonth: string;
  location: { id: number; name: string; address: string } | null;
  contract: { id: number; work_order_number: string; client_name: string } | null;
  companyConfig: StatutoryConfig;
  checks: Array<{ code: string; label: string; passed: boolean; detail: string; blocking: boolean }>;
  validationPassed: boolean;
  columns: string[];
  rows: (string | number)[][];
  annexure4Meta?: AnnexureIVMetaPayload;
}

interface IoclSubmissionRow {
  id: number;
  form_type: string;
  location_name: string;
  work_order_number: string | null;
  period_month: string;
  status: string;
  validation_summary: string;
  template_filename: string | null;
  created_by_name?: string | null;
  created_at?: string | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  remarks: string;
}

interface IoclTemplateRow {
  id: string;
  original_name: string;
  size_bytes: number;
  uploaded_at: string;
  location_name: string | null;
  uploaded_by_name: string | null;
}

export function IoclFormsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [locations, setLocations] = useState<LocationOpt[]>([]);
  const [contracts, setContracts] = useState<ContractOpt[]>([]);
  const [workers, setWorkers] = useState<WorkerOpt[]>([]);
  const [formType, setFormType] = useState('Annexure IV');
  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [workerId, setWorkerId] = useState('');
  const [month, setMonth] = useState(CURRENT_MONTH_ISO());

  // Annexure IV customizable sheet parameters (IOCL Guwahati Refinery format)
  const [statPct, setStatPct] = useState('13.13');
  const [nonStatPct, setNonStatPct] = useState('24');
  const [pfAdminPct, setPfAdminPct] = useState('13.61');
  const [natureOfJob, setNatureOfJob] = useState('Civil job');
  const [capPfWages, setCapPfWages] = useState(false);
  const [contractorOverride, setContractorOverride] = useState('');
  const [principalOverride, setPrincipalOverride] = useState('');
  const [workOrderNoOverride, setWorkOrderNoOverride] = useState('');
  const [workOrderDateOverride, setWorkOrderDateOverride] = useState('');
  const [natureLocationOverride, setNatureLocationOverride] = useState('');

  const [preview, setPreview] = useState<IoclPreviewResponse | null>(null);
  const [submissions, setSubmissions] = useState<IoclSubmissionRow[]>([]);
  const [templates, setTemplates] = useState<IoclTemplateRow[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [confirmRemarks, setConfirmRemarks] = useState('');

  const [templateFile, setTemplateFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadInitial() {
    try {
      const [locRes, conRes, wRes, histRes] = await Promise.all([
        apiFetch<{ locations: LocationOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ContractOpt[] }>('/api/contracts'),
        apiFetch<{ workers: WorkerOpt[] }>('/api/workers'),
        apiFetch<{ submissions: IoclSubmissionRow[]; templates: IoclTemplateRow[] }>('/api/iocl-forms/history'),
      ]);
      setLocations(locRes.locations || []);
      const cons = conRes.contracts || [];
      setContracts(cons);
      setWorkers(wRes.workers || []);
      setSubmissions(histRes.submissions || []);
      setTemplates(histRes.templates || []);
      if (!isAdmin && cons.length > 0) {
        setContractId(String(cons[0].id));
        setLocationId(String(cons[0].location_id));
      } else if (locRes.locations?.length) {
        setLocationId(String(locRes.locations[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load IOCL forms workspace');
    }
  }

  async function loadPreview(locIdVal: string, conIdVal: string, ftVal: string, monthVal: string, wIdVal: string) {
    if (!locIdVal) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        form_type: ftVal,
        location_id: locIdVal,
        month: monthVal,
      });
      if (conIdVal) qs.set('contract_id', conIdVal);
      if (wIdVal) qs.set('worker_id', wIdVal);
      if (ftVal === 'Annexure IV') {
        if (statPct !== '') qs.set('statutory_pct', statPct);
        if (nonStatPct !== '') qs.set('non_statutory_pct', nonStatPct);
        if (pfAdminPct !== '') qs.set('pf_admin_pct', pfAdminPct);
        if (natureOfJob.trim()) qs.set('nature_of_job', natureOfJob.trim());
        if (capPfWages) qs.set('cap_pf_wages', '1');
      }
      const data = await apiFetch<IoclPreviewResponse>(`/api/iocl-forms/preview?${qs.toString()}`);
      setPreview(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate form preview');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadInitial();
  }, []);

  useEffect(() => {
    if (locationId) {
      loadPreview(locationId, contractId, formType, month, workerId);
    }
  }, [locationId, contractId, formType, month, workerId, statPct, nonStatPct, pfAdminPct, natureOfJob, capPfWages]);

  const resolvedAnnexure4Meta: AnnexureIVMetaPayload | null = preview?.annexure4Meta
    ? {
        ...preview.annexure4Meta,
        contractorName: contractorOverride.trim() || preview.annexure4Meta.contractorName,
        principalEmployer: principalOverride.trim() || preview.annexure4Meta.principalEmployer,
        workOrderNo: workOrderNoOverride.trim() || preview.annexure4Meta.workOrderNo,
        workOrderDate: workOrderDateOverride.trim() || preview.annexure4Meta.workOrderDate,
        natureAndLocationOfWork:
          natureLocationOverride.trim() || preview.annexure4Meta.natureAndLocationOfWork,
        natureOfJob: natureOfJob.trim() || preview.annexure4Meta.natureOfJob,
      }
    : null;

  async function handleTemplateUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!templateFile) return;
    setError('');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', templateFile);
      if (locationId) fd.append('location_id', locationId);
      await apiFetch('/api/iocl-forms/templates', { method: 'POST', body: fd, isFormData: true });
      setTemplateFile(null);
      setSuccess('Approved IOCL template uploaded to private compliance repository.');
      const histRes = await apiFetch<{ submissions: IoclSubmissionRow[]; templates: IoclTemplateRow[] }>('/api/iocl-forms/history');
      setTemplates(histRes.templates || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Template upload failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmForm() {
    if (!preview || !preview.validationPassed) return;
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/iocl-forms/confirm', {
        method: 'POST',
        body: {
          form_type: formType,
          location_id: Number(locationId),
          contract_id: contractId ? Number(contractId) : null,
          period_month: month,
          template_file_id: selectedTemplateId || null,
          remarks: confirmRemarks,
        },
      });
      setSuccess(`${formType} for ${month} confirmed and archived with full source validation trail.`);
      setConfirmRemarks('');
      const histRes = await apiFetch<{ submissions: IoclSubmissionRow[]; templates: IoclTemplateRow[] }>('/api/iocl-forms/history');
      setSubmissions(histRes.submissions || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not confirm form');
    } finally {
      setBusy(false);
    }
  }

  const siteContracts = contracts.filter((c) => !locationId || c.location_id === Number(locationId));
  const siteWorkers = workers.filter((w) => !locationId || w.location_id === Number(locationId));

  return (
    <div className="space-y-6">
      <SectionHeader
        title="IOCL Statutory Forms — Annexure IV, Form A, Form C & Form D"
        subtitle="Compile IOCL Annexure IV, Form A (Employee Register), Form C (Advances/Loans/Recoveries), Form D (Attendance & OT Muster Roll), Form XIII, Form XVI-XVII, and PF/ESIC Certificates from validated source data."
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Form Selector */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className={labelCls}>Statutory Form Type</label>
            <select value={formType} onChange={(e) => setFormType(e.target.value)} className={inputCls}>
              <option value="Annexure IV">IOCL Annexure IV (Wage & PF/ESI Statement)</option>
              <option value="Form A">Form A (Employee Master Register)</option>
              <option value="Form C">Form C (Register of Advances, Loans & Recoveries)</option>
              <option value="Form D">Form D (Monthly Attendance & Overtime Muster Roll)</option>
              <option value="Form XIII">Form XIII (Register of Workmen)</option>
              <option value="Form XVI-XVII">Form XVI / XVII (Muster Roll & Wage Register)</option>
              <option value="PF-ESIC Certificate">PF & ESIC Monthly Remittance Certificate</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Site / Location</label>
            <select
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                setContractId('');
                setWorkerId('');
              }}
              className={inputCls}
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Work Order (Optional)</label>
            <select value={contractId} onChange={(e) => setContractId(e.target.value)} className={inputCls}>
              <option value="">All Site Work Orders</option>
              {siteContracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Individual Worker (Optional)</label>
            <select value={workerId} onChange={(e) => setWorkerId(e.target.value)} className={inputCls}>
              <option value="">All Site Workers</option>
              {siteWorkers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} {w.staff_code ? `(${w.staff_code})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Compliance Month</label>
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls} />
          </div>
        </div>
      </div>

      {/* Live Source Validation Checklist */}
      {preview && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Source Data Readiness & Verification Checklist ({preview.formType})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Forms cannot be marked Confirmed unless all blocking source records are approved and verified.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {preview.formType === 'Annexure IV' && resolvedAnnexure4Meta && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      void exportAnnexureIVExcel({
                        periodMonth: preview.periodMonth,
                        columns: preview.columns,
                        rows: preview.rows,
                        meta: resolvedAnnexure4Meta,
                        validationPassed: preview.validationPassed,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-emerald-700 hover:bg-emerald-800 text-white transition-colors"
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    Download Annexure IV (Excel)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportAnnexureIVPDF({
                        periodMonth: preview.periodMonth,
                        columns: preview.columns,
                        rows: preview.rows,
                        meta: resolvedAnnexure4Meta,
                        validationPassed: preview.validationPassed,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-slate-900 hover:bg-slate-800 text-white transition-colors"
                  >
                    <FileText className="w-4 h-4" />
                    Download Annexure IV (PDF)
                  </button>
                </>
              )}
              <ReportExportMenu
                variant="brand"
                label="Export IOCL Form"
                reportLabel={`IOCL ${preview.formType} (${preview.periodMonth})`}
                onExport={(format) => {
                  const slug = preview.formType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                  const subtitle = `Site: ${preview.location?.name || '—'} · WO: ${preview.contract?.work_order_number || 'All Site WOs'} · Month: ${preview.periodMonth} · ${preview.validationPassed ? 'Validated' : 'Draft'}`;
                  if (preview.formType === 'Annexure IV' && resolvedAnnexure4Meta) {
                    if (format === 'pdf') {
                      exportAnnexureIVPDF({
                        periodMonth: preview.periodMonth,
                        columns: preview.columns,
                        rows: preview.rows,
                        meta: resolvedAnnexure4Meta,
                        validationPassed: preview.validationPassed,
                      });
                      return;
                    }
                    if (format === 'excel') {
                      return exportAnnexureIVExcel({
                        periodMonth: preview.periodMonth,
                        columns: preview.columns,
                        rows: preview.rows,
                        meta: resolvedAnnexure4Meta,
                        validationPassed: preview.validationPassed,
                      });
                    }
                  }
                  if (format === 'pdf') {
                    exportIoclFormPDF({
                      formType: preview.formType,
                      periodMonth: preview.periodMonth,
                      locationName: preview.location?.name || '',
                      workOrderNumber: preview.contract?.work_order_number,
                      clientName: preview.contract?.client_name,
                      companyConfig: preview.companyConfig,
                      validationPassed: preview.validationPassed,
                      columns: preview.columns,
                      rows: preview.rows,
                    });
                  } else if (format === 'csv') {
                    exportRowsToCSV(
                      `iocl-${slug}-${preview.periodMonth}.csv`,
                      preview.columns,
                      preview.rows,
                      {
                        title: `IOCL Statutory Compliance — ${preview.formType}`,
                        subtitle,
                        company: preview.companyConfig,
                      }
                    );
                  } else {
                    return exportRowsToExcel(
                      `iocl-${slug}-${preview.periodMonth}.xlsx`,
                      preview.formType,
                      preview.rows.map((r) => {
                        const obj: Record<string, string | number> = {};
                        preview.columns.forEach((col, i) => {
                          obj[col] = r[i] ?? '';
                        });
                        return obj;
                      }),
                      {
                        title: `IOCL Statutory Compliance — ${preview.formType}`,
                        subtitle,
                        company: preview.companyConfig,
                      }
                    );
                  }
                }}
              />
            </div>
          </div>

          {preview.formType === 'Annexure IV' && resolvedAnnexure4Meta && (
            <div className="p-3.5 rounded-md border border-slate-200 bg-slate-50/70 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  Annexure IV Wage Sheet Header & Allowance Settings (IOCL Guwahati Refinery Format)
                </span>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-200 text-slate-700">
                  Source:{' '}
                  {resolvedAnnexure4Meta.dataSourceMode === 'approved_payroll'
                    ? 'Approved Payroll'
                    : resolvedAnnexure4Meta.dataSourceMode === 'draft_payroll'
                    ? 'Draft Payroll'
                    : 'Site Attendance (Draft)'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div>
                  <label className={labelCls}>Contractor Name</label>
                  <input
                    type="text"
                    value={contractorOverride}
                    onChange={(e) => setContractorOverride(e.target.value)}
                    placeholder={preview.annexure4Meta?.contractorName || 'M/s Gulshan Kumar'}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Principal Employer</label>
                  <input
                    type="text"
                    value={principalOverride}
                    onChange={(e) => setPrincipalOverride(e.target.value)}
                    placeholder={preview.annexure4Meta?.principalEmployer || 'IOCL ,Guwahati Refinery'}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Work Order No.</label>
                  <input
                    type="text"
                    value={workOrderNoOverride}
                    onChange={(e) => setWorkOrderNoOverride(e.target.value)}
                    placeholder={preview.annexure4Meta?.workOrderNo || 'e.g. 29993303'}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Work Order Dt.</label>
                  <input
                    type="text"
                    value={workOrderDateOverride}
                    onChange={(e) => setWorkOrderDateOverride(e.target.value)}
                    placeholder={preview.annexure4Meta?.workOrderDate || 'DD.MM.YYYY'}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Nature of Job</label>
                  <input
                    type="text"
                    value={natureOfJob}
                    onChange={(e) => setNatureOfJob(e.target.value)}
                    placeholder="Civil job"
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelCls}>Nature & Location of Work</label>
                  <input
                    type="text"
                    value={natureLocationOverride}
                    onChange={(e) => setNatureLocationOverride(e.target.value)}
                    placeholder={preview.annexure4Meta?.natureAndLocationOfWork || 'Site / Work Description'}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Statutory Allowance % (Col 10)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={statPct}
                    onChange={(e) => setStatPct(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Non-Statutory Allow. % (Col 11)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={nonStatPct}
                    onChange={(e) => setNonStatPct(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>PF/EDLI & Admin % (Col 21)</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={pfAdminPct}
                      onChange={(e) => setPfAdminPct(e.target.value)}
                      className={inputCls}
                    />
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-700 whitespace-nowrap cursor-pointer">
                      <input
                        type="checkbox"
                        checked={capPfWages}
                        onChange={(e) => setCapPfWages(e.target.checked)}
                      />
                      Cap PF
                    </label>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {preview.checks.map((chk) => (
              <div
                key={chk.code}
                className={`p-3 rounded-md border text-xs flex items-start gap-2.5 ${
                  chk.passed
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : chk.blocking
                    ? 'bg-red-50/70 border-red-200 text-red-900'
                    : 'bg-amber-50/70 border-amber-200 text-amber-900'
                }`}
              >
                {chk.passed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-semibold">
                    {chk.label} {chk.blocking ? '(Required)' : '(Advisory)'}
                  </div>
                  <div className="mt-0.5 opacity-90">{chk.detail}</div>
                </div>
              </div>
            ))}
          </div>

          {isAdmin && (
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-end gap-3">
              <div className="min-w-[200px] flex-1">
                <label className={labelCls}>Link Approved IOCL Template (Optional)</label>
                <select
                  value={selectedTemplateId}
                  onChange={(e) => setSelectedTemplateId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Standard Built-in Format</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.original_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-[220px] flex-1">
                <label className={labelCls}>Confirmation Remarks</label>
                <input
                  type="text"
                  value={confirmRemarks}
                  onChange={(e) => setConfirmRemarks(e.target.value)}
                  placeholder="e.g. Verified against EPFO ECR & IOCL EIC format"
                  className={inputCls}
                />
              </div>
              <button
                type="button"
                disabled={busy || !preview.validationPassed}
                onClick={handleConfirmForm}
                className={primaryBtnCls}
                title={
                  preview.validationPassed
                    ? 'Confirm & Archive IOCL Form'
                    : 'Complete all required source validation checks first'
                }
              >
                <FileCheck2 className="w-4 h-4" />
                {busy ? 'Confirming...' : 'Confirm & Archive Submission'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Compiled Form Data Preview */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Live Compiled Preview — {formType} ({month})
          </h3>
          <span className="text-xs font-mono text-slate-500">{preview?.rows.length || 0} row(s)</span>
        </div>
        {preview?.formType === 'Annexure IV' && resolvedAnnexure4Meta && (
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 text-xs text-slate-800 space-y-1">
            <div className="font-bold text-center text-sm tracking-wide">
              MONTHLY WAGE SHEET FOR CONTRACT WORKERS (Annexure iv)
            </div>
            <div>
              <span className="font-semibold">Name &amp; address of the Contractor:</span> {resolvedAnnexure4Meta.contractorName}
            </div>
            <div>
              <span className="font-semibold">Name of the principal employer:</span> {resolvedAnnexure4Meta.principalEmployer}
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                <span className="font-semibold">Work Order No.:</span> {resolvedAnnexure4Meta.workOrderNo || '—'}
              </span>
              <span>
                <span className="font-semibold">Work Order Dt.:</span> {resolvedAnnexure4Meta.workOrderDate || '—'}
              </span>
            </div>
            <div>
              <span className="font-semibold">Nature and location of work :-</span> {resolvedAnnexure4Meta.natureAndLocationOfWork || '—'}
            </div>
            <div className="flex flex-wrap gap-x-8 gap-y-1">
              <span>
                <span className="font-semibold">Nature of job :</span> {resolvedAnnexure4Meta.natureOfJob}
              </span>
              <span>
                <span className="font-semibold">Wage Period:</span> {resolvedAnnexure4Meta.wagePeriodText}
              </span>
              <span className="font-bold">For the month of : {resolvedAnnexure4Meta.forMonthText}</span>
            </div>
          </div>
        )}
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Compiling statutory records...</div>
        ) : !preview || preview.rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No validated source rows available for this site/month. Approve monthly payroll (or mark site attendance for this month) first.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-300 font-semibold text-slate-700">
                <tr>
                  {preview.columns.map((col, idx) => (
                    <th key={idx} className="px-2.5 py-2 border-r border-slate-200 align-bottom min-w-[78px]">
                      {col}
                    </th>
                  ))}
                </tr>
                {preview.formType === 'Annexure IV' && (
                  <tr className="bg-slate-100 border-b border-slate-300 text-center font-bold text-slate-700">
                    {preview.columns.map((_, idx) => (
                      <th key={idx} className="px-2 py-1 border-r border-slate-200">
                        {idx < 23 ? idx + 1 : ''}
                      </th>
                    ))}
                  </tr>
                )}
              </thead>
              <tbody className="divide-y divide-slate-200">
                {preview.rows.map((r, idx) => (
                  <tr key={idx} className="hover:bg-slate-50">
                    {r.map((cell, ci) => (
                      <td
                        key={ci}
                        className={`px-2.5 py-2 border-r border-slate-100 whitespace-nowrap font-mono tabular-nums text-slate-800 ${
                          typeof cell === 'number' ? 'text-right' : 'text-left'
                        }`}
                      >
                        {typeof cell === 'number' && preview.columns[ci]?.includes('(INR)')
                          ? formatINR(cell)
                          : cell === ''
                          ? ''
                          : String(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
                {preview.formType === 'Annexure IV' && resolvedAnnexure4Meta?.totals && (
                  <tr className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-400">
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200">TOTAL</td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.basicWages?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.overtimeHours?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.overtimeWages?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.statutoryAllowance?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.nonStatutoryAllowance?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">
                      {resolvedAnnexure4Meta.totals.shiftAllowance ? resolvedAnnexure4Meta.totals.shiftAllowance.toFixed(2) : ''}
                    </td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.grossWages?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.wagesForPf?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.pfDeduction?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">
                      {resolvedAnnexure4Meta.totals.esicDeduction ? resolvedAnnexure4Meta.totals.esicDeduction.toFixed(2) : ''}
                    </td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">
                      {resolvedAnnexure4Meta.totals.finalDeduction ? resolvedAnnexure4Meta.totals.finalDeduction.toFixed(2) : ''}
                    </td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.totalDeductions?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono bg-emerald-50">{resolvedAnnexure4Meta.totals.netWagesPayable}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">{resolvedAnnexure4Meta.totals.pfAdminCharge?.toFixed(2)}</td>
                    <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono">
                      {resolvedAnnexure4Meta.totals.esicContribution ? resolvedAnnexure4Meta.totals.esicContribution.toFixed(2) : ''}
                    </td>
                    <td className="px-2.5 py-2 border-r border-slate-200"></td>
                    <td className="px-2.5 py-2"></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {preview?.formType === 'Annexure IV' && (
          <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 text-[11px] text-slate-700 space-y-1">
            <div className="flex justify-end font-semibold text-slate-900">Signature of the Contractor</div>
            <div>1. Certified that the amount shown in Columns have been paid to the workmen concern in my presence on ...................</div>
            <div>2. Certified that the amount shown in col. 21 have been deposited in the respective bank account of the worker and the copy the bank statement duly endorsed by the bank has been enclosed.</div>
            <div className="italic">* Strike out whichever is not applicable.</div>
          </div>
        )}
      </div>

      {/* Approved IOCL Templates & Submission History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Approved IOCL Form Templates</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload your refinery/location-specific approved IOCL Annexure IV / statutory template files for reference & calibration.
            </p>
          </div>
          {isAdmin && (
            <form onSubmit={handleTemplateUpload} className="space-y-3">
              <FileInputWithRemove
                file={templateFile}
                onChange={setTemplateFile}
                accept=".pdf,.xls,.xlsx,.doc,.docx,.csv"
              />
              <button type="submit" disabled={!templateFile || busy} className={secondaryBtnCls}>
                <Upload className="w-4 h-4" />
                Upload Approved Template
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-200 border-t border-slate-200">
            {templates.length === 0 ? (
              <div className="py-4 text-xs text-slate-500">No custom IOCL templates uploaded yet.</div>
            ) : (
              templates.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{t.original_name}</div>
                    <div className="text-slate-500 font-mono">
                      {formatBytes(t.size_bytes)} · {t.uploaded_at.slice(0, 10)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => downloadPrivateFile(t.id, t.original_name, 'download').catch((err) => setError(err.message))}
                    className="text-[#0B4EA2] font-medium hover:underline shrink-0"
                  >
                    Download
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Statutory Submission History</h3>
          {submissions.length === 0 ? (
            <div className="py-6 text-xs text-slate-500">No IOCL statutory submissions recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {submissions.map((s) => (
                <div key={s.id} className="py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {s.form_type} · {s.period_month}
                    </span>
                    <StatusText status={s.status} />
                  </div>
                  <div className="text-slate-600">
                    {s.location_name} {s.work_order_number ? `(${s.work_order_number})` : ''}
                  </div>
                  <div className="text-slate-500">
                    {s.confirmed_by_name || s.confirmed_at
                      ? `Confirmed by ${s.confirmed_by_name || 'Admin'} on ${s.confirmed_at?.slice(0, 10) || '—'}`
                      : `Recorded by ${s.created_by_name || 'System'} on ${s.created_at?.slice(0, 10) || '—'}`}
                    {s.template_filename ? ` · Template: ${s.template_filename}` : ''}
                  </div>
                  {s.remarks && <div className="text-slate-600 italic">{s.remarks}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
