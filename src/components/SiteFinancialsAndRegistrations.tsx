import React, { useEffect, useState } from 'react';
import {
  Plus,
  RefreshCw,
  Check,
  X,
  Eye,
  Download,
  UserCheck,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import {
  exportStructuredReport,
  formatINR,
  formatINRPlain,
  TODAY_ISO,
  type ExportFormat,
} from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  inputCls,
  labelCls,
  Modal,
  primaryBtnCls,
  ReportExportMenu,
  secondaryBtnCls,
  SectionHeader,
  StatCell,
  StatusText,
} from './ui';

interface LocOpt {
  id: number;
  name: string;
  work_type?: string;
}
interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}
interface RaBillOpt {
  id: number;
  location_id: number;
  contract_id: number;
  bill_number: string;
  bill_amount: number;
  approved_amount: number;
  received_amount: number;
}

// ==================== SECTION 19: SITE-WISE & COMPANY-WIDE FINANCIAL CONTROL ====================

interface SiteFinancialsResponse {
  mode: 'site' | 'company';
  summary: {
    contract_value: number;
    ra_bills_submitted: number;
    ra_amount_approved: number;
    total_money_received: number;
    total_expenses: number;
    material_purchase_cost: number;
    available_stock_value: number;
    labour_payments: number;
    payroll_disbursed?: number;
    advances_outstanding?: number;
    pending_customer_payments: number;
    pending_supplier_payments: number;
    pending_labour_payments: number;
    unallocated_bank_transactions: number;
    net_cash_movement: number;
  };
  expenses: Array<{
    id: number;
    voucher_number: string;
    expense_date: string;
    category: string;
    description: string;
    amount: number;
    status: string;
    location_name: string | null;
    work_order_number: string | null;
  }>;
  materials: Array<{
    id: number;
    entry_date: string;
    entry_type: string;
    description: string;
    quantity: number;
    unit: string;
    unit_rate: number;
    amount: number;
    payment_status: string;
    location_name: string;
    work_order_number: string | null;
  }>;
  bankTransactions: Array<{
    id: number;
    tx_date: string;
    bank_account: string;
    reference_number: string;
    description: string;
    debit: number;
    credit: number;
    tx_type: string;
    suggested_category: string;
    status: string;
    location_name: string | null;
    work_order_number: string | null;
  }>;
  receipts: Array<{
    id: number;
    receipt_number: string;
    receipt_date: string;
    location_name: string;
    work_order_number: string;
    client_name: string;
    ra_bill_number: string | null;
    amount: number;
    payment_mode: string;
    bank_reference: string;
    remarks: string;
  }>;
  siteComparison: Array<{
    id: number;
    name: string;
    work_type: string;
    contract_value: number;
    ra_submitted: number;
    ra_approved: number;
    money_received: number;
    approved_expenses: number;
    labour_paid: number;
    payroll_paid?: number;
    material_cost: number;
  }>;
  monthlyPnL?: Array<{
    month: string;
    ra_received: number;
    direct_receipts: number;
    total_income: number;
    approved_expenses: number;
    labour_paid: number;
    payroll_paid: number;
    material_cost: number;
    total_outflow: number;
    net_profit_loss: number;
    margin_pct: number;
  }>;
  projectPnL?: Array<{
    contract_id: number;
    work_order_number: string;
    client_name: string;
    status: string;
    location_id: number;
    location_name: string;
    work_type: string;
    contract_value: number;
    ra_billed: number;
    ra_received: number;
    direct_receipts: number;
    total_income: number;
    approved_expenses: number;
    labour_paid: number;
    payroll_paid: number;
    material_cost: number;
    total_outflow: number;
    pending_receivables: number;
    net_profit_loss: number;
    margin_pct: number;
  }>;
  bankAccounts: string[];
}

export function SiteFinancialsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [mode, setMode] = useState<'site' | 'company'>(isAdmin ? 'company' : 'site');
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [raBills, setRaBills] = useState<RaBillOpt[]>([]);

  const [siteId, setSiteId] = useState('');
  const [contractId, setContractId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [category, setCategory] = useState('');
  const [bankAccount, setBankAccount] = useState('');
  const [approvalStatus, setApprovalStatus] = useState('');

  const [tab, setTab] = useState<'pnl' | 'comparison' | 'receipts' | 'expenses' | 'materials' | 'bank'>(
    isAdmin ? 'pnl' : 'pnl'
  );
  const [data, setData] = useState<SiteFinancialsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Record Customer Receipt Modal (Admin only)
  const [receiptModal, setReceiptModal] = useState(false);
  const [receiptForm, setReceiptForm] = useState({
    receipt_number: '',
    receipt_date: TODAY_ISO(),
    location_id: '',
    contract_id: '',
    ra_bill_id: '',
    bank_tx_id: '',
    amount: '',
    payment_mode: 'Bank Transfer',
    bank_reference: '',
    remarks: '',
  });

  async function loadBase() {
    try {
      const [lRes, cRes, rRes] = await Promise.all([
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
        apiFetch<{ bills: RaBillOpt[] }>('/api/ra-bills'),
      ]);
      const locs = lRes.locations || [];
      setLocations(locs);
      setContracts(cRes.contracts || []);
      setRaBills(rRes.bills || []);
      if (!isAdmin && locs[0] && !siteId) {
        setSiteId(String(locs[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load sites');
    }
  }

  async function loadFinancials() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      qs.set('mode', isAdmin ? mode : 'site');
      if (mode === 'site' && siteId) qs.set('location_id', siteId);
      if (contractId) qs.set('contract_id', contractId);
      if (fromDate) qs.set('from_date', fromDate);
      if (toDate) qs.set('to_date', toDate);
      if (category) qs.set('category', category);
      if (bankAccount) qs.set('bank_account', bankAccount);
      if (approvalStatus) qs.set('status', approvalStatus);

      const res = await apiFetch<SiteFinancialsResponse>(`/api/site-financials?${qs.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load financial report');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBase();
  }, []);

  useEffect(() => {
    loadFinancials();
  }, [mode, siteId, contractId, fromDate, toDate, category, bankAccount, approvalStatus]);

  async function handleSaveReceipt(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/customer-receipts', {
        method: 'POST',
        body: {
          ...receiptForm,
          location_id: Number(receiptForm.location_id),
          contract_id: Number(receiptForm.contract_id),
          ra_bill_id: receiptForm.ra_bill_id ? Number(receiptForm.ra_bill_id) : null,
          bank_tx_id: receiptForm.bank_tx_id ? Number(receiptForm.bank_tx_id) : null,
          amount: Number(receiptForm.amount),
        },
      });
      setSuccess(`Recorded customer receipt ${receiptForm.receipt_number} without duplicate income counting.`);
      setReceiptModal(false);
      await loadFinancials();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not record receipt');
    }
  }

  async function handleExportReport(format: ExportFormat) {
    if (!data) return;
    if (tab === 'pnl') {
      const projRows = data.projectPnL || [];
      const monthRows = data.monthlyPnL || [];
      if (projRows.length > 0) {
        await exportStructuredReport({
          format,
          filenameBase: `gk-cms-project-profit-loss-${TODAY_ISO()}`,
          sheetName: 'Project Profit & Loss',
          title: 'Project / Work-Order Profit & Loss Summary',
          subtitle: 'Deduplicated Income (RA Received + Unlinked Receipts) vs Outflows (Approved Expenses + Labour + Payroll)',
          columns: [
            'Work Order',
            'Site',
            'Client',
            'Total Income (INR)',
            'Approved Expenses (INR)',
            'Labour Paid (INR)',
            'Payroll Paid (INR)',
            'Total Outflow (INR)',
            'Pending Receivables (INR)',
            'Net Profit / Loss (INR)',
            'Margin (%)',
          ],
          rows: projRows.map((p) => [
            p.work_order_number,
            p.location_name,
            p.client_name,
            p.total_income,
            p.approved_expenses,
            p.labour_paid,
            p.payroll_paid,
            p.total_outflow,
            p.pending_receivables,
            p.net_profit_loss,
            p.margin_pct,
          ]),
          pdfColumns: ['Work Order', 'Site', 'Income', 'Expenses', 'Labour+Pay', 'Pending RA', 'Net P&L', 'Margin'],
          pdfRows: projRows.map((p) => [
            p.work_order_number,
            p.location_name,
            formatINRPlain(p.total_income),
            formatINRPlain(p.approved_expenses),
            formatINRPlain(p.labour_paid + p.payroll_paid),
            formatINRPlain(p.pending_receivables),
            formatINRPlain(p.net_profit_loss),
            `${p.margin_pct}%`,
          ]),
        });
        return;
      }
      if (monthRows.length > 0) {
        await exportStructuredReport({
          format,
          filenameBase: `gk-cms-monthly-profit-loss-${TODAY_ISO()}`,
          sheetName: 'Monthly Profit & Loss',
          title: 'Monthly Profit & Loss Summary',
          subtitle: 'Deduplicated monthly income vs approved expenses, labour payments, and payroll',
          columns: [
            'Month',
            'RA Received (INR)',
            'Direct Receipts (INR)',
            'Total Income (INR)',
            'Approved Expenses (INR)',
            'Labour Paid (INR)',
            'Payroll Paid (INR)',
            'Net Profit / Loss (INR)',
            'Margin (%)',
          ],
          rows: monthRows.map((m) => [
            m.month,
            m.ra_received,
            m.direct_receipts,
            m.total_income,
            m.approved_expenses,
            m.labour_paid,
            m.payroll_paid,
            m.net_profit_loss,
            m.margin_pct,
          ]),
          pdfColumns: ['Month', 'Income', 'Expenses', 'Labour', 'Payroll', 'Net P&L', 'Margin'],
          pdfRows: monthRows.map((m) => [
            m.month,
            formatINRPlain(m.total_income),
            formatINRPlain(m.approved_expenses),
            formatINRPlain(m.labour_paid),
            formatINRPlain(m.payroll_paid),
            formatINRPlain(m.net_profit_loss),
            `${m.margin_pct}%`,
          ]),
        });
        return;
      }
    }
    if (isAdmin && mode === 'company' && data.siteComparison.length > 0) {
      await exportStructuredReport({
        format,
        filenameBase: `site-financial-comparison-${TODAY_ISO()}`,
        sheetName: 'Site Financials',
        title: 'Company-Wide Site Financial Comparison',
        subtitle: 'Strict separation of Contract Value, Money Received, Approved Expenses, Labour & Material Cost',
        columns: [
          'Site',
          'Work Type',
          'Contract Value (INR)',
          'RA Submitted (INR)',
          'RA Approved (INR)',
          'Money Received (INR)',
          'Approved Expenses (INR)',
          'Labour Paid (INR)',
          'Material Purchase Cost (INR)',
          'Net Cash Movement (INR)',
        ],
        rows: data.siteComparison.map((sc) => [
          sc.name,
          sc.work_type,
          sc.contract_value,
          sc.ra_submitted,
          sc.ra_approved,
          sc.money_received,
          sc.approved_expenses,
          sc.labour_paid,
          sc.material_cost,
          sc.money_received - sc.approved_expenses - sc.labour_paid,
        ]),
        pdfColumns: [
          'Site',
          'Contract Val',
          'RA Appr.',
          'Received',
          'Expenses',
          'Labour Paid',
          'Materials',
          'Net Cash',
        ],
        pdfRows: data.siteComparison.map((sc) => [
          sc.name,
          formatINRPlain(sc.contract_value),
          formatINRPlain(sc.ra_approved),
          formatINRPlain(sc.money_received),
          formatINRPlain(sc.approved_expenses),
          formatINRPlain(sc.labour_paid),
          formatINRPlain(sc.material_cost),
          formatINRPlain(sc.money_received - sc.approved_expenses - sc.labour_paid),
        ]),
      });
    } else {
      const s = data.summary;
      const summaryRows: Array<[string, number]> = [
        ...(isAdmin ? ([['Contract Value (Not Income)', s.contract_value]] as Array<[string, number]>) : []),
        ['RA Bills Submitted', s.ra_bills_submitted],
        ['RA Amount Approved', s.ra_amount_approved],
        ['Total Money Received (Deduplicated)', s.total_money_received],
        ['Approved Site Expenses', s.total_expenses],
        ['Labour Payments Disbursed', s.labour_payments],
        ['Material Purchase Cost', s.material_purchase_cost],
        ['Available Stock Value (Distinct)', s.available_stock_value],
        ['Pending Customer Payments', s.pending_customer_payments],
        ['Pending Supplier Payments', s.pending_supplier_payments],
        ['Pending Labour Wages', s.pending_labour_payments],
        ['Net Cash Movement', s.net_cash_movement],
      ];
      const activeSiteName = locations.find((l) => String(l.id) === siteId)?.name;
      await exportStructuredReport({
        format,
        filenameBase: `site-financial-summary-${TODAY_ISO()}`,
        sheetName: 'Financial Summary',
        title:
          mode === 'company'
            ? 'Company-Wide Financial Control Summary'
            : `Single-Site Financial Control Summary${activeSiteName ? ` — ${activeSiteName}` : ''}`,
        subtitle: 'Verified INR ledger metrics across billing, expenses, labour, and stock',
        columns: ['Financial Metric', 'Amount (INR)'],
        rows: summaryRows,
        pdfRows: summaryRows.map(([metric, val]) => [metric, formatINRPlain(val)]),
      });
    }
  }

  const s = data?.summary;
  const visibleContracts = contracts.filter((c) => !siteId || mode === 'company' || c.location_id === Number(siteId));
  const receiptContracts = contracts.filter(
    (c) => !receiptForm.location_id || c.location_id === Number(receiptForm.location_id)
  );
  const receiptRaBills = raBills.filter(
    (b) => !receiptForm.contract_id || b.contract_id === Number(receiptForm.contract_id)
  );
  const unlinkedCredits = (data?.bankTransactions || []).filter(
    (tx) => tx.tx_type === 'Credit' && tx.status !== 'Linked Receipt'
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Site-Wise & Company-Wide Financial Control"
        subtitle={
          isAdmin
            ? 'Inspect each project site separately (Mode A) or compare all sites company-wide (Mode B) with strict separation of Contract Value, Money Received, Material Cost, and Stock Value.'
            : 'Site-scoped financial control restricted to your Admin-assigned locations.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  const defaultLoc = siteId || (locations[0] ? String(locations[0].id) : '');
                  const defaultCon = contracts.find((c) => !defaultLoc || c.location_id === Number(defaultLoc));
                  setReceiptForm({
                    receipt_number: `RCPT-${new Date().getFullYear()}-${String((data?.receipts.length || 0) + 1).padStart(3, '0')}`,
                    receipt_date: TODAY_ISO(),
                    location_id: defaultLoc,
                    contract_id: defaultCon ? String(defaultCon.id) : '',
                    ra_bill_id: '',
                    bank_tx_id: '',
                    amount: '',
                    payment_mode: 'Bank Transfer',
                    bank_reference: '',
                    remarks: '',
                  });
                  setReceiptModal(true);
                }}
                className={primaryBtnCls}
              >
                <Plus className="w-4 h-4" />
                Record Customer Receipt
              </button>
            )}
            <ReportExportMenu
              label="Export Report"
              reportLabel={mode === 'company' ? 'Company Financial Control' : 'Site Financial Control'}
              disabled={!data}
              onExport={handleExportReport}
            />
            <button type="button" onClick={loadFinancials} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Mode Switch + Multi-Axis Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {isAdmin && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => {
                  setMode('site');
                  if (!siteId && locations[0]) setSiteId(String(locations[0].id));
                  if (tab === 'comparison') setTab('expenses');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                  mode === 'site' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Mode A: Single Site View
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('company');
                  setTab('comparison');
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                  mode === 'company' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Mode B: Company-Wide View
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {mode === 'site' && (
              <select
                value={siteId}
                onChange={(e) => {
                  setSiteId(e.target.value);
                  setContractId('');
                }}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="">All Assigned Sites</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
            <select
              value={contractId}
              onChange={(e) => setContractId(e.target.value)}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="">All Work Orders</option>
              {visibleContracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              title="From Date"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              title="To Date"
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            />
            {data && data.bankAccounts.length > 0 && (
              <select
                value={bankAccount}
                onChange={(e) => setBankAccount(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="">All Bank Accounts</option>
                {data.bankAccounts.map((acc) => (
                  <option key={acc} value={acc}>
                    {acc}
                  </option>
                ))}
              </select>
            )}
            <select
              value={approvalStatus}
              onChange={(e) => setApprovalStatus(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              <option value="">All Approval Statuses</option>
              <option value="Approved">Approved</option>
              <option value="Pending">Pending</option>
              <option value="Review Required">Review Required</option>
              <option value="Rejected">Rejected</option>
            </select>
            {(contractId || fromDate || toDate || category || bankAccount || approvalStatus) && (
              <button
                type="button"
                onClick={() => {
                  setContractId('');
                  setFromDate('');
                  setToDate('');
                  setCategory('');
                  setBankAccount('');
                  setApprovalStatus('');
                }}
                className="text-xs font-medium text-[#0B4EA2] hover:underline px-1"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Distinct Financial Metrics Strip */}
      {s && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {isAdmin && (
              <StatCell
                label="Contract Value (Not Income)"
                value={formatINR(s.contract_value)}
                subtext={`RA Submitted: ${formatINR(s.ra_bills_submitted)} · Approved: ${formatINR(s.ra_amount_approved)}`}
              />
            )}
            <StatCell
              label="Total Money Received"
              value={formatINR(s.total_money_received)}
              subtext={`Pending Customer Receivables: ${formatINR(s.pending_customer_payments)}`}
              tone="positive"
            />
            <StatCell
              label="Expenses & Labour Paid"
              value={formatINR(s.total_expenses + s.labour_payments)}
              subtext={`Expenses ${formatINR(s.total_expenses)} · Labour ${formatINR(s.labour_payments)}`}
            />
            <StatCell
              label="Net Cash Movement"
              value={formatINR(s.net_cash_movement)}
              subtext="Received minus Approved Expenses & Labour"
              tone={s.net_cash_movement >= 0 ? 'positive' : 'danger'}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCell
              label="Expenses, Labour & Payroll"
              value={formatINR(s.total_expenses + s.labour_payments + (s.payroll_disbursed || 0))}
              subtext={`Expenses ${formatINR(s.total_expenses)} · Labour ${formatINR(s.labour_payments)} · Payroll ${formatINR(s.payroll_disbursed || 0)}`}
            />
            <StatCell
              label="Material Purchase Cost"
              value={formatINR(s.material_purchase_cost)}
              subtext={`Stock Value: ${formatINR(s.available_stock_value)} · Pending Supplier: ${formatINR(s.pending_supplier_payments)}`}
            />
            <StatCell
              label="Advances & Pending Wages"
              value={formatINR(s.pending_labour_payments)}
              subtext={`Outstanding Worker Advances: ${formatINR(s.advances_outstanding || 0)}`}
              tone={s.pending_labour_payments > 0 ? 'warning' : 'default'}
            />
            {isAdmin && (
              <StatCell
                label="Unallocated Bank Queue"
                value={s.unallocated_bank_transactions}
                subtext="Bank rows not yet tagged to a site"
                tone={s.unallocated_bank_transactions > 0 ? 'warning' : 'default'}
              />
            )}
          </div>
        </div>
      )}

      {/* Detail Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        <button
          type="button"
          onClick={() => setTab('pnl')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
            tab === 'pnl' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Profit &amp; Loss ({(data?.projectPnL?.length ?? 0)})
        </button>
        {isAdmin && mode === 'company' && (
          <button
            type="button"
            onClick={() => setTab('comparison')}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'comparison' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Site Comparison ({data?.siteComparison.length ?? 0})
          </button>
        )}
        <button
          type="button"
          onClick={() => setTab('receipts')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
            tab === 'receipts' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Customer Receipts ({data?.receipts.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('expenses')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
            tab === 'expenses' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Expenses ({data?.expenses.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('materials')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
            tab === 'materials' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Materials ({data?.materials.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('bank')}
          className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
            tab === 'bank' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Bank Transactions ({data?.bankTransactions.length ?? 0})
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Calculating site financial ledger...</div>
      ) : tab === 'pnl' ? (
        <div className="space-y-5">
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg px-4 py-2.5 text-xs text-slate-700">
            <span className="font-semibold text-[#0B4EA2]">Verified Accounting Formula (No Double-Counting):</span>{' '}
            Income = Received RA Bills + Unlinked Customer Receipts. Outflow = Approved Site Expenses + Labour Payments/Advances + Approved/Paid Payroll. Material inward cost is shown separately for reference so expenses booked under Materials are never counted twice.
          </div>

          {/* Project / Work-Order Profit & Loss */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Project / Work-Order Profit &amp; Loss Summary</h3>
                <p className="text-xs text-slate-500">Deduplicated income, operating costs, pending receivables, and net margin per work order.</p>
              </div>
              <ReportExportMenu
                label="Export Project P&L"
                reportLabel="Project Profit & Loss"
                disabled={!data?.projectPnL?.length}
                onExport={handleExportReport}
              />
            </div>
            <div className="overflow-x-auto">
              {!data?.projectPnL || data.projectPnL.length === 0 ? (
                <EmptyState title="No project financial records" description="Active contracts and site transactions will appear here." />
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Work Order &amp; Site</th>
                      <th className="py-3 px-4 text-right">Total Income</th>
                      <th className="py-3 px-4 text-right">Approved Expenses</th>
                      <th className="py-3 px-4 text-right">Labour &amp; Payroll</th>
                      <th className="py-3 px-4 text-right">Material Cost (Ref)</th>
                      <th className="py-3 px-4 text-right">Pending RA</th>
                      <th className="py-3 px-4 text-right">Net Profit / Loss</th>
                      <th className="py-3 px-4 text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {data.projectPnL.map((row) => (
                      <tr key={row.contract_id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900">{row.work_order_number}</div>
                          <div className="text-xs text-slate-500">{row.location_name} · {row.client_name}</div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          {formatINR(row.total_income)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.approved_expenses)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {formatINR(row.labour_paid + row.payroll_paid)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">
                          {formatINR(row.material_cost)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                          {formatINR(row.pending_receivables)}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                            row.net_profit_loss >= 0 ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {formatINR(row.net_profit_loss)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                          {row.total_income > 0 ? `${row.margin_pct}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Monthly Profit & Loss */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Monthly Profit &amp; Loss Summary</h3>
                <p className="text-xs text-slate-500">Month-by-month cash inflows versus approved expenses, labour disbursements, and payroll.</p>
              </div>
              <ReportExportMenu
                label="Export Monthly P&L"
                reportLabel="Monthly Profit & Loss"
                disabled={!data?.monthlyPnL?.length}
                onExport={async (fmt) => {
                  const rows = data?.monthlyPnL || [];
                  await exportStructuredReport({
                    format: fmt,
                    filenameBase: `gk-cms-monthly-profit-loss-${TODAY_ISO()}`,
                    sheetName: 'Monthly Profit & Loss',
                    title: 'Monthly Profit & Loss Summary',
                    subtitle: 'Deduplicated monthly income vs approved expenses, labour, and payroll',
                    columns: ['Month', 'RA Received (INR)', 'Direct Receipts (INR)', 'Total Income (INR)', 'Approved Expenses (INR)', 'Labour Paid (INR)', 'Payroll Paid (INR)', 'Net Profit / Loss (INR)', 'Margin (%)'],
                    rows: rows.map((m) => [m.month, m.ra_received, m.direct_receipts, m.total_income, m.approved_expenses, m.labour_paid, m.payroll_paid, m.net_profit_loss, m.margin_pct]),
                    pdfColumns: ['Month', 'Income', 'Expenses', 'Labour', 'Payroll', 'Net P&L', 'Margin'],
                    pdfRows: rows.map((m) => [m.month, formatINRPlain(m.total_income), formatINRPlain(m.approved_expenses), formatINRPlain(m.labour_paid), formatINRPlain(m.payroll_paid), formatINRPlain(m.net_profit_loss), `${m.margin_pct}%`]),
                  });
                }}
              />
            </div>
            <div className="overflow-x-auto">
              {!data?.monthlyPnL || data.monthlyPnL.length === 0 ? (
                <EmptyState title="No monthly ledger entries in selected filter" description="Record RA bills, receipts, expenses, or payroll to see monthly P&L." />
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Month</th>
                      <th className="py-3 px-4 text-right">RA Received</th>
                      <th className="py-3 px-4 text-right">Direct Receipts</th>
                      <th className="py-3 px-4 text-right">Total Income</th>
                      <th className="py-3 px-4 text-right">Approved Expenses</th>
                      <th className="py-3 px-4 text-right">Labour Paid</th>
                      <th className="py-3 px-4 text-right">Payroll Paid</th>
                      <th className="py-3 px-4 text-right">Net Profit / Loss</th>
                      <th className="py-3 px-4 text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {data.monthlyPnL.map((m) => (
                      <tr key={m.month} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4 font-mono font-medium text-slate-900">{m.month}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.ra_received)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.direct_receipts)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          {formatINR(m.total_income)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.approved_expenses)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.labour_paid)}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.payroll_paid)}</td>
                        <td
                          className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                            m.net_profit_loss >= 0 ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {formatINR(m.net_profit_loss)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                          {m.total_income > 0 ? `${m.margin_pct}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      ) : tab === 'comparison' && isAdmin && mode === 'company' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data || data.siteComparison.length === 0 ? (
            <EmptyState title="No locations configured" description="Add sites to compare site-by-site financials." />
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Site / Location</th>
                  <th className="py-3 px-4 text-right">Contract Value</th>
                  <th className="py-3 px-4 text-right">RA Approved</th>
                  <th className="py-3 px-4 text-right">Money Received</th>
                  <th className="py-3 px-4 text-right">Approved Expenses</th>
                  <th className="py-3 px-4 text-right">Labour Paid</th>
                  <th className="py-3 px-4 text-right">Material Cost</th>
                  <th className="py-3 px-4 text-right">Net Cash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.siteComparison.map((row) => {
                  const net = row.money_received - row.approved_expenses - row.labour_paid;
                  return (
                    <tr key={row.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => {
                            setSiteId(String(row.id));
                            setMode('site');
                            setTab('expenses');
                          }}
                          className="font-medium text-[#0B4EA2] hover:underline text-left"
                        >
                          {row.name}
                        </button>
                        <div className="text-xs text-slate-500">{row.work_type}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.contract_value)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.ra_approved)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                        {formatINR(row.money_received)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.approved_expenses)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.labour_paid)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(row.material_cost)}</td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                          net >= 0 ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {formatINR(net)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'receipts' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data || data.receipts.length === 0 ? (
            <EmptyState
              title="No customer receipts recorded yet"
              description="Record client receipts linked to RA Bills or Bank Credit transactions without double-counting income."
            />
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Receipt # &amp; Date</th>
                  <th className="py-3 px-4">Site &amp; Work Order</th>
                  <th className="py-3 px-4">Linked RA Bill</th>
                  <th className="py-3 px-4">Mode &amp; Bank Ref</th>
                  <th className="py-3 px-4 text-right">Amount (INR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.receipts.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs">
                      <div className="font-semibold text-slate-900">{r.receipt_number}</div>
                      <div className="text-slate-500">{r.receipt_date}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{r.location_name}</div>
                      <div className="text-xs text-slate-500">
                        {r.work_order_number} · {r.client_name}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700">
                      {r.ra_bill_number || 'Direct Receipt'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {r.payment_mode} {r.bank_reference ? `· ${r.bank_reference}` : ''}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {formatINR(r.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'expenses' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data || data.expenses.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No matching expenses in this view.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Voucher &amp; Date</th>
                  <th className="py-3 px-4">Site &amp; WO</th>
                  <th className="py-3 px-4">Category &amp; Description</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.expenses.map((e) => (
                  <tr key={e.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs">
                      <div className="font-semibold text-slate-900">{e.voucher_number || `#${e.id}`}</div>
                      <div className="text-slate-500">{e.expense_date}</div>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <div className="text-slate-800">{e.location_name || 'Company General'}</div>
                      {e.work_order_number && <div className="font-mono text-slate-500">{e.work_order_number}</div>}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{e.category}</div>
                      <div className="text-xs text-slate-500">{e.description}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatINR(e.amount)}</td>
                    <td className="py-3 px-4">
                      <StatusText status={e.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'materials' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data || data.materials.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No material movements in this view.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Movement</th>
                  <th className="py-3 px-4">Material &amp; Site</th>
                  <th className="py-3 px-4 text-right">Qty × Rate</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Supplier Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.materials.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs">{m.entry_date}</td>
                    <td className="py-3 px-4">
                      <StatusText status={m.entry_type} />
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{m.description}</div>
                      <div className="text-xs text-slate-500">{m.location_name}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {m.quantity} {m.unit} {m.unit_rate > 0 ? `@ ${formatINR(m.unit_rate)}` : ''}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(m.amount)}</td>
                    <td className="py-3 px-4">
                      <StatusText status={m.payment_status || 'Paid'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data || data.bankTransactions.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No bank transactions in this view.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date &amp; Account</th>
                  <th className="py-3 px-4">Description &amp; Ref</th>
                  <th className="py-3 px-4">Site &amp; Category</th>
                  <th className="py-3 px-4 text-right">Debit</th>
                  <th className="py-3 px-4 text-right">Credit</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.bankTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono">
                      <div>{tx.tx_date}</div>
                      {tx.bank_account && <div className="text-slate-500">{tx.bank_account}</div>}
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      <div className="text-slate-900 font-medium">{tx.description}</div>
                      {tx.reference_number && <div className="font-mono text-slate-500">Ref: {tx.reference_number}</div>}
                    </td>
                    <td className="py-3 px-4">
                      <div>{tx.location_name || 'Unallocated'}</div>
                      <div className="text-slate-500">{tx.suggested_category}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {tx.debit > 0 ? formatINR(tx.debit) : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {tx.credit > 0 ? formatINR(tx.credit) : '—'}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={tx.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Record Customer Receipt Modal */}
      <Modal
        open={receiptModal}
        title="Record Customer Receipt (Deduplicated Income)"
        subtitle="Linking a receipt to an RA Bill updates its received amount automatically without double-counting."
        onClose={() => setReceiptModal(false)}
      >
        <form onSubmit={handleSaveReceipt} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Receipt Number</label>
              <input
                type="text"
                required
                value={receiptForm.receipt_number}
                onChange={(e) => setReceiptForm({ ...receiptForm, receipt_number: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Receipt Date</label>
              <input
                type="date"
                required
                value={receiptForm.receipt_date}
                onChange={(e) => setReceiptForm({ ...receiptForm, receipt_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Site / Location</label>
              <select
                required
                value={receiptForm.location_id}
                onChange={(e) =>
                  setReceiptForm({ ...receiptForm, location_id: e.target.value, contract_id: '', ra_bill_id: '' })
                }
                className={inputCls}
              >
                <option value="">-- Select Site --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Contract / Work Order</label>
              <select
                required
                value={receiptForm.contract_id}
                onChange={(e) => setReceiptForm({ ...receiptForm, contract_id: e.target.value, ra_bill_id: '' })}
                className={inputCls}
              >
                <option value="">-- Select Contract --</option>
                {receiptContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Link to RA Bill (Optional)</label>
              <select
                value={receiptForm.ra_bill_id}
                onChange={(e) => setReceiptForm({ ...receiptForm, ra_bill_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Direct Client Receipt --</option>
                {receiptRaBills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bill_number} (Bal: {formatINR(Math.max(0, (b.approved_amount || b.bill_amount) - b.received_amount))})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Link Bank Credit Tx (Optional)</label>
              <select
                value={receiptForm.bank_tx_id}
                onChange={(e) => {
                  const chosen = unlinkedCredits.find((c) => String(c.id) === e.target.value);
                  setReceiptForm({
                    ...receiptForm,
                    bank_tx_id: e.target.value,
                    amount: chosen ? String(chosen.credit) : receiptForm.amount,
                    bank_reference: chosen?.reference_number || receiptForm.bank_reference,
                  });
                }}
                className={inputCls}
              >
                <option value="">-- Manual / Unlinked --</option>
                {unlinkedCredits.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.tx_date} · {formatINR(c.credit)} — {c.description.slice(0, 32)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Amount Received (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={receiptForm.amount}
                onChange={(e) => setReceiptForm({ ...receiptForm, amount: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Mode</label>
              <select
                value={receiptForm.payment_mode}
                onChange={(e) => setReceiptForm({ ...receiptForm, payment_mode: e.target.value })}
                className={inputCls}
              >
                <option value="Bank Transfer">Bank Transfer / NEFT / RTGS</option>
                <option value="Cheque">Cheque</option>
                <option value="UPI">UPI</option>
                <option value="Cash">Cash</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>UTR / Bank Reference</label>
              <input
                type="text"
                value={receiptForm.bank_reference}
                onChange={(e) => setReceiptForm({ ...receiptForm, bank_reference: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
              value={receiptForm.remarks}
              onChange={(e) => setReceiptForm({ ...receiptForm, remarks: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setReceiptModal(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              Save Receipt
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==================== SECTION 2: STAFF REGISTRATION APPROVALS (MANAGER + ADMIN) ====================

interface StaffRegistrationRow {
  id: number;
  full_name: string;
  mobile: string;
  mobile_verified: number;
  date_of_birth?: string;
  email: string;
  address: string;
  work_type: string;
  requested_location_id: number;
  location_name: string;
  requested_work_order: string;
  aadhaar_masked: string;
  aadhaar_verification_status: string;
  aadhaar_file_id: string | null;
  pan_number?: string;
  pan_file_id?: string | null;
  bank_account_number?: string;
  bank_ifsc?: string;
  bank_name?: string;
  bank_proof_file_id?: string | null;
  uan_number?: string;
  esic_ip_number?: string;
  pmjjby_enrolled?: number;
  pmjjby_file_id?: string | null;
  pmsby_enrolled?: number;
  pmsby_file_id?: string | null;
  photo_file_id: string | null;
  gate_pass_number: string;
  gate_pass_company: string;
  gate_pass_expiry: string;
  gate_pass_status: string;
  gate_pass_file_id: string | null;
  status: string;
  correction_notes?: string;
  manager_remarks: string;
  manager_reviewer_name: string | null;
  admin_remarks: string;
  admin_reviewer_name: string | null;
  approved_staff_code: string | null;
  created_at: string;
  duplicate_check?: {
    status: 'NONE' | 'POSSIBLE_DUPLICATE' | 'VERIFY_WORKER_DETAILS';
    warning_label: 'POSSIBLE DUPLICATE' | 'VERIFY WORKER DETAILS' | null;
    matches: Array<{
      worker_id: number;
      staff_code: string;
      name: string;
      date_of_birth: string;
      mobile: string;
      location_name: string;
      work_order_number: string | null;
      reason: string;
      warning_label: string;
    }>;
  };
}

export function StaffRegistrationsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [registrations, setRegistrations] = useState<StaffRegistrationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [reviewing, setReviewing] = useState<StaffRegistrationRow | null>(null);
  const [confirmDuplicateApproval, setConfirmDuplicateApproval] = useState(false);
  const [reviewForm, setReviewForm] = useState({
    aadhaar_verification_status: 'Verified (Manual Review)',
    gate_pass_status: 'Verified',
    daily_wage: '650',
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const res = await apiFetch<{ registrations: StaffRegistrationRow[] }>('/api/staff-registrations');
      setRegistrations(res.registrations || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load worker registrations');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function openReview(r: StaffRegistrationRow) {
    setReviewing(r);
    setConfirmDuplicateApproval(false);
    setReviewForm({
      aadhaar_verification_status:
        r.aadhaar_verification_status && r.aadhaar_verification_status !== 'Pending Manual Review'
          ? r.aadhaar_verification_status
          : 'Verified (Manual Review)',
      gate_pass_status: r.gate_pass_status === 'Expired' ? 'Expired' : 'Verified',
      daily_wage: '650',
      remarks: '',
    });
  }

  async function submitManagerReview(decision: 'recommend' | 'reject' | 'request_correction') {
    if (!reviewing) return;
    if (decision === 'request_correction' && reviewForm.remarks.trim().length < 4) {
      setError('Please enter specific correction instructions in Review Remarks before requesting corrections.');
      return;
    }
    setError('');
    try {
      await apiFetch(`/api/staff-registrations/${reviewing.id}/manager-review`, {
        method: 'PATCH',
        body: {
          decision,
          aadhaar_verification_status: reviewForm.aadhaar_verification_status,
          gate_pass_status: reviewForm.gate_pass_status,
          remarks: reviewForm.remarks,
        },
      });
      setSuccess(
        decision === 'recommend'
          ? `Verified ${reviewing.full_name} and forwarded to Admin for final Worker ID activation.`
          : decision === 'request_correction'
          ? `Sent correction request to ${reviewing.full_name}. Worker can now update & resubmit KYC details.`
          : `Rejected registration for ${reviewing.full_name}.`
      );
      setReviewing(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Review submission failed');
    }
  }

  async function submitAdminDecision(decision: 'approve' | 'reject' | 'request_correction') {
    if (!reviewing) return;
    if (decision === 'request_correction' && reviewForm.remarks.trim().length < 4) {
      setError('Please enter specific correction instructions in Review Remarks before requesting corrections.');
      return;
    }
    const hasDupWarning =
      decision === 'approve' &&
      reviewing.duplicate_check &&
      reviewing.duplicate_check.status !== 'NONE';
    if (hasDupWarning && !confirmDuplicateApproval) {
      setError(
        `Please verify the ${reviewing.duplicate_check?.warning_label} warning and tick the confirmation box before approving.`
      );
      return;
    }
    setError('');
    try {
      const res = await apiFetch<{ staffCode?: string }>(
        `/api/staff-registrations/${reviewing.id}/admin-decision`,
        {
          method: 'PATCH',
          body: {
            decision,
            daily_wage: Number(reviewForm.daily_wage) || 0,
            aadhaar_verification_status: reviewForm.aadhaar_verification_status,
            gate_pass_status: reviewForm.gate_pass_status,
            remarks: reviewForm.remarks,
            confirm_duplicate_review: confirmDuplicateApproval,
          },
        }
      );
      setSuccess(
        decision === 'approve'
          ? `Approved ${reviewing.full_name} — Generated Worker ID ${res.staffCode} and activated Worker Login.`
          : decision === 'request_correction'
          ? `Sent correction request to ${reviewing.full_name}. Worker can now resubmit updated KYC details.`
          : `Rejected registration for ${reviewing.full_name}.`
      );
      setReviewing(null);
      setConfirmDuplicateApproval(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Approval action failed');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Worker Self-Registration & KYC Approvals"
        subtitle={
          isAdmin
            ? 'Verify worker KYC (Aadhaar, PAN, Bank, UAN, ESIC, PMJJBY/PMSBY, Gate Pass), request corrections, reject, or approve & activate Worker IDs.'
            : 'Verify worker KYC and Gate Pass details for your assigned sites, request corrections if incomplete, or forward to Admin.'
        }
        actions={
          <button type="button" onClick={loadAll} className={secondaryBtnCls}>
            <RefreshCw className="w-4 h-4" />
            Refresh
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading applications...</div>
      ) : registrations.length === 0 ? (
        <EmptyState
          title="No worker self-registration applications yet"
          description="When workers self-register from the login page with Mobile, DOB, KYC, and Gate Pass details, their applications appear here for Staff review and Admin approval."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Applicant &amp; DOB</th>
                <th className="py-3 px-4">Site &amp; Trade</th>
                <th className="py-3 px-4">Aadhaar / PAN / UAN</th>
                <th className="py-3 px-4">Gate Pass &amp; Bank</th>
                <th className="py-3 px-4">KYC Docs</th>
                <th className="py-3 px-4">Workflow Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {registrations.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.full_name}</div>
                    <div className="text-xs text-slate-500">
                      <span className="font-mono">{r.mobile}</span>
                      {r.mobile_verified ? ' (OTP ✓)' : ''} {r.date_of_birth ? `· DOB ${r.date_of_birth}` : ''}
                    </div>
                    {r.duplicate_check && r.duplicate_check.status !== 'NONE' && (
                      <div
                        className={`mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                          r.duplicate_check.status === 'POSSIBLE_DUPLICATE'
                            ? 'bg-red-100 text-red-900 border border-red-300'
                            : 'bg-amber-100 text-amber-900 border border-amber-300'
                        }`}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        {r.duplicate_check.warning_label}
                      </div>
                    )}
                    {r.approved_staff_code && (
                      <div className="text-xs font-mono font-semibold text-[#0B4EA2] mt-0.5">
                        Worker ID: {r.approved_staff_code}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-medium text-slate-800">{r.location_name}</div>
                    <div className="text-slate-500">
                      {r.work_type} {r.requested_work_order ? `· ${r.requested_work_order}` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono text-slate-800">{r.aadhaar_masked || 'No Aadhaar'}</div>
                    <div className="text-slate-500 font-mono">
                      PAN: {r.pan_number || '—'} · UAN: {r.uan_number || '—'}
                    </div>
                    <div className="text-slate-500 font-mono">
                      ESIC: {r.esic_ip_number || '—'} · {r.pmjjby_enrolled ? 'PMJJBY ✓' : 'PMJJBY —'} ·{' '}
                      {r.pmsby_enrolled ? 'PMSBY ✓' : 'PMSBY —'}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono text-slate-800">{r.gate_pass_number || 'No GP'}</div>
                    <div className="text-slate-500">
                      Bank: {r.bank_account_number ? `${r.bank_account_number} (${r.bank_ifsc || '—'})` : '—'}
                    </div>
                    <StatusText status={r.gate_pass_status} />
                  </td>
                  <td className="py-3 px-4 text-xs space-y-1">
                    {r.photo_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.photo_file_id!, `${r.full_name}-photo`, 'view')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Eye className="w-3 h-3" /> Photo
                      </button>
                    )}
                    {r.aadhaar_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.aadhaar_file_id!, `${r.full_name}-aadhaar`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> Aadhaar
                      </button>
                    )}
                    {r.gate_pass_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.gate_pass_file_id!, `${r.full_name}-gatepass`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> Gate Pass
                      </button>
                    )}
                    {r.pan_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.pan_file_id!, `${r.full_name}-pan`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> PAN
                      </button>
                    )}
                    {r.bank_proof_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.bank_proof_file_id!, `${r.full_name}-bank`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> Bank Proof
                      </button>
                    )}
                    {r.pmjjby_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.pmjjby_file_id!, `${r.full_name}-pmjjby`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> PMJJBY
                      </button>
                    )}
                    {r.pmsby_file_id && (
                      <button
                        type="button"
                        onClick={() => downloadPrivateFile(r.pmsby_file_id!, `${r.full_name}-pmsby`, 'download')}
                        className="flex items-center gap-1 text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3 h-3" /> PMSBY
                      </button>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <StatusText status={r.status} />
                    {r.correction_notes && (
                      <div className="text-[11px] text-amber-800 mt-0.5 max-w-[180px] truncate" title={r.correction_notes}>
                        Note: {r.correction_notes}
                      </div>
                    )}
                    {r.manager_reviewer_name && (
                      <div className="text-[11px] text-slate-500 mt-0.5">Staff: {r.manager_reviewer_name}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {r.status !== 'Approved' && r.status !== 'Rejected' ? (
                      <button
                        type="button"
                        onClick={() => openReview(r)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        {isAdmin ? 'Approve / Review' : 'Verify & Forward'}
                      </button>
                    ) : (
                      <span className="text-xs text-slate-400">Closed</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(reviewing)}
        title={isAdmin ? 'Admin Final Approval & Worker ID Issuance' : 'Staff Site Verification Review'}
        subtitle={reviewing ? `${reviewing.full_name} · ${reviewing.location_name}` : ''}
        onClose={() => setReviewing(null)}
      >
        {reviewing && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs">
              <div>
                <div className="text-slate-500">Mobile / DOB</div>
                <div className="font-mono font-medium text-slate-900">
                  {reviewing.mobile} · {reviewing.date_of_birth || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Aadhaar (Masked)</div>
                <div className="font-mono font-medium text-slate-900">{reviewing.aadhaar_masked || '—'}</div>
              </div>
              <div>
                <div className="text-slate-500">PAN Number</div>
                <div className="font-mono font-medium text-slate-900">{reviewing.pan_number || '—'}</div>
              </div>
              <div>
                <div className="text-slate-500">Bank A/C &amp; IFSC</div>
                <div className="font-mono font-medium text-slate-900">
                  {reviewing.bank_account_number || '—'} {reviewing.bank_ifsc ? `(${reviewing.bank_ifsc})` : ''}
                </div>
              </div>
              <div>
                <div className="text-slate-500">UAN / ESIC IP</div>
                <div className="font-mono font-medium text-slate-900">
                  {reviewing.uan_number || '—'} / {reviewing.esic_ip_number || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Gate Pass &amp; Expiry</div>
                <div className="font-medium text-slate-900">
                  {reviewing.gate_pass_number || '—'} ({reviewing.gate_pass_expiry || '—'})
                </div>
              </div>
            </div>

            {reviewing.duplicate_check && reviewing.duplicate_check.status !== 'NONE' && (
              <div
                className={`p-3.5 rounded-md border space-y-2 text-xs ${
                  reviewing.duplicate_check.status === 'POSSIBLE_DUPLICATE'
                    ? 'bg-red-50 border-red-300 text-red-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold text-sm">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{reviewing.duplicate_check.warning_label}</span>
                </div>
                <div className="space-y-1">
                  {reviewing.duplicate_check.matches.map((m) => (
                    <div key={m.worker_id} className="bg-white/90 border border-slate-200 rounded p-2 text-slate-800">
                      <span className="font-semibold text-slate-900">{m.name}</span>{' '}
                      <span className="font-mono text-[#0B4EA2]">{m.staff_code || `W-${m.worker_id}`}</span> · DOB:{' '}
                      <span className="font-mono">{m.date_of_birth || '—'}</span> · Mobile:{' '}
                      <span className="font-mono">{m.mobile || '—'}</span> · {m.location_name}
                      <div className="text-[11px] text-slate-600 mt-0.5">{m.reason}</div>
                    </div>
                  ))}
                </div>
                {isAdmin && (
                  <label className="flex items-start gap-2 pt-1 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmDuplicateApproval}
                      onChange={(e) => setConfirmDuplicateApproval(e.target.checked)}
                      className="mt-0.5 rounded border-slate-400"
                    />
                    <span>
                      I have verified this applicant&apos;s details and confirm approving as a separate worker record
                      (existing manpower records will remain untouched).
                    </span>
                  </label>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Aadhaar Verification Status</label>
                <select
                  value={reviewForm.aadhaar_verification_status}
                  onChange={(e) => setReviewForm({ ...reviewForm, aadhaar_verification_status: e.target.value })}
                  className={inputCls}
                >
                  <option value="Verified (Manual Review)">Verified (Manual Review)</option>
                  <option value="Verified (Authorised KYC)">Verified (Authorised KYC)</option>
                  <option value="Pending Manual Review">Pending Manual Review</option>
                  <option value="Rejected">Rejected</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Gate Pass Validity Status</label>
                <select
                  value={reviewForm.gate_pass_status}
                  onChange={(e) => setReviewForm({ ...reviewForm, gate_pass_status: e.target.value })}
                  className={inputCls}
                >
                  <option value="Verified">Verified (Valid)</option>
                  <option value="Pending">Pending Check</option>
                  <option value="Expired">Expired</option>
                  <option value="Rejected">Invalid / Rejected</option>
                </select>
              </div>
            </div>

            {isAdmin && (
              <div>
                <label className={labelCls}>Approved Daily Wage (INR)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={reviewForm.daily_wage}
                  onChange={(e) => setReviewForm({ ...reviewForm, daily_wage: e.target.value })}
                  className={inputCls}
                />
              </div>
            )}

            <div>
              <label className={labelCls}>Review Remarks / Correction Instructions</label>
              <textarea
                rows={2}
                value={reviewForm.remarks}
                onChange={(e) => setReviewForm({ ...reviewForm, remarks: e.target.value })}
                placeholder="Note verification checks performed or specify exact corrections needed from the worker..."
                className={inputCls}
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setReviewing(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              {isAdmin ? (
                <>
                  <button
                    type="button"
                    onClick={() => submitAdminDecision('request_correction')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-amber-800 border border-amber-300 hover:bg-amber-50 rounded-md"
                  >
                    Request Correction
                  </button>
                  <button
                    type="button"
                    onClick={() => submitAdminDecision('reject')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md"
                  >
                    <X className="w-4 h-4" />
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => submitAdminDecision('approve')}
                    className={primaryBtnCls}
                  >
                    <Check className="w-4 h-4" />
                    Approve &amp; Issue Worker ID
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => submitManagerReview('request_correction')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-amber-800 border border-amber-300 hover:bg-amber-50 rounded-md"
                  >
                    Request Correction
                  </button>
                  <button
                    type="button"
                    onClick={() => submitManagerReview('reject')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md"
                  >
                    <X className="w-4 h-4" />
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => submitManagerReview('recommend')}
                    className={primaryBtnCls}
                  >
                    <Check className="w-4 h-4" />
                    Verify &amp; Forward to Admin
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
