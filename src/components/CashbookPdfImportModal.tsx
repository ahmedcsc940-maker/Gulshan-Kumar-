import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpenCheck,
  CheckCircle2,
  FileText,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, hasGranularPermission, type AuthUser } from '../lib/api';
import { formatBytes, formatINR, TODAY_ISO } from '../lib/exportUtils';
import { InlineAlert, Modal, inputCls, labelCls, primaryBtnCls, secondaryBtnCls } from './ui';

const DEFAULT_EXPENSE_CATEGORIES = [
  'Site Expenses',
  'Fuel',
  'Transport',
  'Food',
  'Ration',
  'Room Rent',
  'Materials',
  'Labour',
  'Scaffolding',
  'Painting',
  'Other',
];

const DEFAULT_CREDIT_CATEGORIES = [
  'Client Payment',
  'RA Bill Payment',
  'Advance Received',
  'Refund',
  'Transfer',
  'Other',
];

const PAYMENT_MODES = ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'Other'];

interface LocOpt {
  id: number;
  name: string;
}

interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name?: string;
}

interface CashbookRow {
  temp_id: string;
  page_number: number;
  entry_date: string;
  entry_type: 'Credit' | 'Debit';
  amount: number;
  party_name: string;
  description: string;
  category: string;
  payment_mode: string;
  reference_number: string;
  confidence: 'high' | 'medium' | 'low';
  is_duplicate: boolean;
  duplicate_reason: string;
  has_error: boolean;
  error_reason: string;
  selected: boolean;
  allow_duplicate?: boolean;
}

interface ExtractResponse {
  ok: boolean;
  engine: string;
  file_id: string;
  original_filename: string;
  page_count: number;
  contract_id: number;
  work_order_number: string;
  client_name: string;
  location_id: number;
  location_name: string;
  rows: CashbookRow[];
  warnings: string[];
}

interface CommitResponse {
  ok: boolean;
  contract_id: number;
  work_order_number: string;
  location_name: string;
  expense_status: string;
  credit_status: string;
  report: {
    total_submitted: number;
    imported_total: number;
    imported_credits: number;
    imported_debits: number;
    imported_credit_amount: number;
    imported_debit_amount: number;
    imported_net_balance: number;
    duplicate_skipped: number;
    error_count: number;
    errors: Array<{ row_index: number; date: string; description: string; reason: string }>;
    duplicates: Array<{
      row_index: number;
      date: string;
      entry_type: 'Credit' | 'Debit';
      amount: number;
      description: string;
      reason: string;
    }>;
  };
  work_order_totals: {
    total_credit: number;
    total_debit: number;
    net_balance: number;
  };
}

function validateRow(r: CashbookRow): { has_error: boolean; error_reason: string } {
  const errs: string[] = [];
  if (!r.entry_date || !/^\d{4}-\d{2}-\d{2}$/.test(r.entry_date)) errs.push('Valid date required');
  if (!Number.isFinite(Number(r.amount)) || Number(r.amount) <= 0) errs.push('Amount must be > 0');
  if (!r.description.trim() && !r.party_name.trim()) errs.push('Party or Description required');
  return { has_error: errs.length > 0, error_reason: errs.join('; ') };
}

export function CashbookPdfImportModal({
  open,
  onClose,
  user,
  locations,
  contracts,
  expenseCategories = DEFAULT_EXPENSE_CATEGORIES,
  creditCategories = DEFAULT_CREDIT_CATEGORIES,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  locations: LocOpt[];
  contracts: ConOpt[];
  expenseCategories?: string[];
  creditCategories?: string[];
  onImported: (message: string) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isAdmin = user.role === 'admin';
  const canAddExpenses = isAdmin || hasGranularPermission(user, 'expenses_add');
  const canAddCredits = isAdmin || hasGranularPermission(user, 'credits_add');

  const [step, setStep] = useState<'upload' | 'review' | 'report'>('upload');
  const [selectedContractId, setSelectedContractId] = useState('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  const [meta, setMeta] = useState<{
    file_id: string;
    original_filename: string;
    page_count: number;
    contract_id: number;
    work_order_number: string;
    location_name: string;
    engine: string;
  } | null>(null);
  const [rows, setRows] = useState<CashbookRow[]>([]);
  const [rowFilter, setRowFilter] = useState<'all' | 'credit' | 'debit' | 'duplicate' | 'error'>('all');
  const [commitReport, setCommitReport] = useState<CommitResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('upload');
    setSelectedContractId(contracts[0] ? String(contracts[0].id) : '');
    setPdfFile(null);
    setError('');
    setWarnings([]);
    setMeta(null);
    setRows([]);
    setRowFilter('all');
    setCommitReport(null);
  }, [open, contracts]);

  const selectedContract = useMemo(
    () => contracts.find((c) => String(c.id) === selectedContractId) || null,
    [contracts, selectedContractId]
  );
  const selectedContractLocName = useMemo(() => {
    if (!selectedContract) return '';
    return locations.find((l) => l.id === selectedContract.location_id)?.name || '';
  }, [selectedContract, locations]);

  const liveStats = useMemo(() => {
    let selectedCredits = 0;
    let selectedDebits = 0;
    let selectedCreditAmt = 0;
    let selectedDebitAmt = 0;
    let duplicateCount = 0;
    let errorCount = 0;
    let totalCreditCount = 0;
    let totalDebitCount = 0;

    for (const r of rows) {
      if (r.is_duplicate) duplicateCount++;
      if (r.has_error) errorCount++;
      if (r.entry_type === 'Credit') totalCreditCount++;
      else totalDebitCount++;

      if (r.selected && !r.has_error) {
        const amt = Number(r.amount) || 0;
        if (r.entry_type === 'Credit') {
          selectedCredits++;
          selectedCreditAmt += amt;
        } else {
          selectedDebits++;
          selectedDebitAmt += amt;
        }
      }
    }

    return {
      selectedTotal: selectedCredits + selectedDebits,
      selectedCredits,
      selectedDebits,
      selectedCreditAmt: Math.round(selectedCreditAmt * 100) / 100,
      selectedDebitAmt: Math.round(selectedDebitAmt * 100) / 100,
      selectedNet: Math.round((selectedCreditAmt - selectedDebitAmt) * 100) / 100,
      duplicateCount,
      errorCount,
      totalCreditCount,
      totalDebitCount,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    if (rowFilter === 'credit') return rows.filter((r) => r.entry_type === 'Credit');
    if (rowFilter === 'debit') return rows.filter((r) => r.entry_type === 'Debit');
    if (rowFilter === 'duplicate') return rows.filter((r) => r.is_duplicate);
    if (rowFilter === 'error') return rows.filter((r) => r.has_error);
    return rows;
  }, [rows, rowFilter]);

  function updateRow(tempId: string, patch: Partial<CashbookRow>) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.temp_id !== tempId) return r;
        const next: CashbookRow = { ...r, ...patch };
        if (patch.entry_type && patch.entry_type !== r.entry_type) {
          next.category =
            patch.entry_type === 'Credit'
              ? creditCategories[0] || 'Client Payment'
              : expenseCategories[0] || 'Site Expenses';
        }
        const v = validateRow(next);
        next.has_error = v.has_error;
        next.error_reason = v.error_reason;
        if (v.has_error) next.selected = false;
        return next;
      })
    );
  }

  function addManualRow(type: 'Credit' | 'Debit') {
    const newRow: CashbookRow = {
      temp_id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      page_number: 1,
      entry_date: TODAY_ISO(),
      entry_type: type,
      amount: 0,
      party_name: '',
      description: '',
      category: type === 'Credit' ? 'Client Payment' : 'Site Expenses',
      payment_mode: 'Cash',
      reference_number: '',
      confidence: 'high',
      is_duplicate: false,
      duplicate_reason: '',
      has_error: true,
      error_reason: 'Amount must be > 0; Party or Description required',
      selected: false,
    };
    setRows((prev) => [newRow, ...prev]);
    setRowFilter('all');
  }

  async function handleExtractPdf() {
    if (!selectedContractId) {
      setError('Please select the target Work Order first.');
      return;
    }
    if (!pdfFile) {
      setError('Please select a Cashbook PDF file to upload.');
      return;
    }
    setExtracting(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('contract_id', selectedContractId);
      fd.append('file', pdfFile);

      const res = await apiFetch<ExtractResponse>('/api/daily-finance/cashbook-extract', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });

      setMeta({
        file_id: res.file_id,
        original_filename: res.original_filename,
        page_count: res.page_count,
        contract_id: res.contract_id,
        work_order_number: res.work_order_number,
        location_name: res.location_name,
        engine: res.engine,
      });
      setRows(res.rows || []);
      setWarnings(res.warnings || []);
      setStep('review');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to read Cashbook PDF');
    } finally {
      setExtracting(false);
    }
  }

  async function handleCommitImport() {
    if (!meta) return;
    const toSubmit = rows.filter((r) => r.selected);
    if (toSubmit.length === 0) {
      setError('Please select at least one valid entry to import.');
      return;
    }

    setCommitting(true);
    setError('');
    try {
      const res = await apiFetch<CommitResponse>('/api/daily-finance/cashbook-commit', {
        method: 'POST',
        body: {
          contract_id: meta.contract_id,
          file_id: meta.file_id,
          rows: toSubmit.map((r) => ({
            entry_date: r.entry_date,
            entry_type: r.entry_type,
            amount: Number(r.amount),
            party_name: r.party_name,
            description: r.description,
            category: r.category,
            payment_mode: r.payment_mode,
            reference_number: r.reference_number,
            allow_duplicate: Boolean(r.allow_duplicate),
          })),
        },
      });

      setCommitReport(res);
      setStep('report');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save imported entries');
    } finally {
      setCommitting(false);
    }
  }

  const expCatsMerged = useMemo(
    () => Array.from(new Set([...DEFAULT_EXPENSE_CATEGORIES, ...expenseCategories])),
    [expenseCategories]
  );
  const credCatsMerged = useMemo(
    () => Array.from(new Set([...DEFAULT_CREDIT_CATEGORIES, ...creditCategories])),
    [creditCategories]
  );

  return (
    <Modal
      open={open}
      title={
        step === 'upload'
          ? 'Import Cashbook PDF (Credit & Debit Auto-Import)'
          : step === 'review'
          ? `Check & Edit Cashbook Entries — WO ${meta?.work_order_number || ''}`
          : `Cashbook Import Report — WO ${commitReport?.work_order_number || ''}`
      }
      onClose={() => {
        if (extracting || committing) return;
        if (step === 'report' && commitReport) {
          onImported(
            `Cashbook imported to WO ${commitReport.work_order_number}: ${commitReport.report.imported_credits} Credit (${formatINR(commitReport.report.imported_credit_amount)}) & ${commitReport.report.imported_debits} Debit (${formatINR(commitReport.report.imported_debit_amount)}) saved.`
          );
        }
        onClose();
      }}
      maxWidth={step === 'review' ? 'max-w-7xl' : 'max-w-3xl'}
    >
      <div className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        {/* ==================== STEP 1: SELECT WORK ORDER & UPLOAD PDF ==================== */}
        {step === 'upload' && (
          <div className="space-y-4">
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-md px-3.5 py-2.5 flex items-center gap-2 text-xs text-emerald-900">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>
                Safe Import: Existing users, expenses, daily credits, workers &amp; all saved data remain 100% untouched. Duplicate entries are automatically detected and prevented.
              </span>
            </div>

            {/* Required Work Order Selector */}
            <div className="bg-blue-50/60 border border-blue-200 rounded-md p-4 space-y-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-[#0B4EA2]">
                Step 1: Select Target Work Order * (Entries will be added ONLY to this Work Order)
              </label>
              <select
                required
                value={selectedContractId}
                onChange={(e) => setSelectedContractId(e.target.value)}
                className={inputCls}
              >
                <option value="">— Select Work Order —</option>
                {contracts.map((c) => {
                  const locName = locations.find((l) => l.id === c.location_id)?.name || '';
                  return (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                      {c.client_name ? ` — ${c.client_name}` : ''}
                      {locName ? ` (${locName})` : ''}
                    </option>
                  );
                })}
              </select>
              {selectedContract && (
                <div className="text-xs text-slate-700 flex items-center gap-1.5 pt-0.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>
                    All extracted Cash In (Credit) and Cash Out (Debit) entries will be posted to{' '}
                    <strong className="font-mono text-[#0B4EA2]">{selectedContract.work_order_number}</strong>
                    {selectedContractLocName ? ` · ${selectedContractLocName}` : ''}.
                  </span>
                </div>
              )}
              {contracts.length === 0 && (
                <p className="text-xs text-red-700">
                  No Work Orders found in your assigned scope. Please ask Admin to assign a Work Order first.
                </p>
              )}
            </div>

            {/* PDF Dropzone */}
            <div className="border-2 border-dashed border-slate-300 rounded-lg p-6 text-center bg-slate-50/60 hover:border-[#0B4EA2] transition-colors">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={(e) => {
                  setError('');
                  setPdfFile(e.target.files?.[0] || null);
                }}
                className="hidden"
              />
              <BookOpenCheck className="w-8 h-8 text-[#0B4EA2] mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-900">
                Step 2: Upload Cashbook PDF (All Pages Read Automatically)
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-xl mx-auto">
                Supports multi-page Cashbook / Khata / Site Cashbook PDFs up to 25 MB. Automatically separates{' '}
                <strong className="text-emerald-700">Cash In (Credit)</strong> and{' '}
                <strong className="text-red-700">Cash Out (Debit)</strong>, fills Date, Amount, Party, Description, Category &amp; Payment Mode, and lets you check everything before saving.
              </p>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`${secondaryBtnCls} mt-4`}
              >
                <Upload className="w-4 h-4" />
                {pdfFile ? 'Change Cashbook PDF' : 'Choose Cashbook PDF'}
              </button>

              {pdfFile && (
                <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-800">
                  <FileText className="w-4 h-4 text-[#0B4EA2]" />
                  <span className="font-medium">{pdfFile.name}</span>
                  <span className="text-slate-400">({formatBytes(pdfFile.size)})</span>
                </div>
              )}
            </div>

            {(!canAddCredits || !canAddExpenses) && (
              <div className="bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2 text-xs text-amber-900">
                Note: Your role permissions allow importing{' '}
                {canAddExpenses && !canAddCredits
                  ? 'Debit (Expenses) only — Credit rows require credits_add permission from Admin.'
                  : !canAddExpenses && canAddCredits
                  ? 'Credit (Money Received) only — Debit rows require expenses_add permission from Admin.'
                  : 'selected entries.'}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={onClose} disabled={extracting} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExtractPdf}
                disabled={extracting || !selectedContractId || !pdfFile}
                className={primaryBtnCls}
              >
                {extracting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Reading All Pages of Cashbook PDF...
                  </>
                ) : (
                  <>
                    <BookOpenCheck className="w-4 h-4" />
                    Read PDF &amp; Preview Entries
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 2: REVIEW & EDIT TABLE ==================== */}
        {step === 'review' && meta && (
          <div className="space-y-4">
            {/* Locked Target Work Order Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-blue-50 border border-blue-200 rounded-md px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-800">
                <span className="font-semibold text-[#0B4EA2]">Target Work Order:</span>
                <span className="font-mono font-bold text-[#0B4EA2] bg-white px-2 py-0.5 rounded border border-blue-200">
                  {meta.work_order_number}
                </span>
                <span className="text-slate-600">{meta.location_name}</span>
                <span className="text-slate-400">|</span>
                <span className="text-slate-700">
                  {meta.original_filename} · <strong>{meta.page_count} page(s) read</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStep('upload')}
                disabled={committing}
                className="text-[#0B4EA2] hover:underline font-medium"
              >
                Change Work Order / PDF
              </button>
            </div>

            {warnings.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  Cashbook Reading Notes:
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Live Automatic Totals Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-md p-3">
                <div className="text-[11px] font-medium text-emerald-800 flex items-center gap-1">
                  <ArrowDownLeft className="w-3.5 h-3.5" />
                  Cash In / Credit ({liveStats.selectedCredits})
                </div>
                <div className="text-base font-bold font-mono tabular-nums text-emerald-800 mt-0.5">
                  {formatINR(liveStats.selectedCreditAmt)}
                </div>
              </div>
              <div className="bg-red-50/70 border border-red-200 rounded-md p-3">
                <div className="text-[11px] font-medium text-red-800 flex items-center gap-1">
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  Cash Out / Debit ({liveStats.selectedDebits})
                </div>
                <div className="text-base font-bold font-mono tabular-nums text-red-700 mt-0.5">
                  {formatINR(liveStats.selectedDebitAmt)}
                </div>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3">
                <div className="text-[11px] font-medium text-slate-600">Selected Net Balance</div>
                <div
                  className={`text-base font-bold font-mono tabular-nums mt-0.5 ${
                    liveStats.selectedNet >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {liveStats.selectedNet >= 0 ? '+' : ''}
                  {formatINR(liveStats.selectedNet)}
                </div>
              </div>
              <div className="bg-amber-50/60 border border-amber-200 rounded-md p-3">
                <div className="text-[11px] font-medium text-amber-900">Duplicates &amp; Errors</div>
                <div className="text-xs font-medium text-amber-900 mt-1">
                  {liveStats.duplicateCount} duplicate(s) · {liveStats.errorCount} error(s)
                </div>
              </div>
            </div>

            {/* Filter & Quick Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-md text-xs">
                {(
                  [
                    ['all', `All (${rows.length})`],
                    ['credit', `Cash In / Credit (${liveStats.totalCreditCount})`],
                    ['debit', `Cash Out / Debit (${liveStats.totalDebitCount})`],
                    ['duplicate', `Duplicates (${liveStats.duplicateCount})`],
                    ['error', `Errors (${liveStats.errorCount})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRowFilter(key)}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      rowFilter === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((r) => ({ ...r, selected: !r.is_duplicate && !r.has_error }))
                    )
                  }
                  className="px-2.5 py-1.5 border border-slate-300 rounded bg-white hover:bg-slate-50 font-medium text-slate-700"
                >
                  Select All Valid
                </button>
                <button
                  type="button"
                  onClick={() => addManualRow('Credit')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-emerald-300 rounded bg-emerald-50 hover:bg-emerald-100 font-medium text-emerald-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Credit
                </button>
                <button
                  type="button"
                  onClick={() => addManualRow('Debit')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-300 rounded bg-red-50 hover:bg-red-100 font-medium text-red-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Debit
                </button>
              </div>
            </div>

            {/* Editable Cashbook Entries Table */}
            <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                  <tr>
                    <th className="py-2.5 px-2 w-8 text-center">Import</th>
                    <th className="py-2.5 px-2 w-10">Pg</th>
                    <th className="py-2.5 px-2 min-w-[130px]">Cash In / Out</th>
                    <th className="py-2.5 px-2 min-w-[125px]">Date</th>
                    <th className="py-2.5 px-2 min-w-[105px]">Amount (₹)</th>
                    <th className="py-2.5 px-2 min-w-[140px]">Party Name</th>
                    <th className="py-2.5 px-2 min-w-[180px]">Description</th>
                    <th className="py-2.5 px-2 min-w-[135px]">Category</th>
                    <th className="py-2.5 px-2 min-w-[115px]">Payment Mode</th>
                    <th className="py-2.5 px-2 min-w-[100px]">Ref No.</th>
                    <th className="py-2.5 px-2 min-w-[140px]">Check Status</th>
                    <th className="py-2.5 px-2 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={12} className="py-8 text-center text-slate-500">
                        No entries in this filter view.
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((r) => {
                      const isCredit = r.entry_type === 'Credit';
                      const cats = isCredit ? credCatsMerged : expCatsMerged;
                      return (
                        <tr
                          key={r.temp_id}
                          className={
                            r.has_error
                              ? 'bg-red-50/60'
                              : r.is_duplicate
                              ? 'bg-amber-50/50'
                              : isCredit
                              ? 'bg-emerald-50/20 hover:bg-emerald-50/40'
                              : 'hover:bg-slate-50'
                          }
                        >
                          <td className="py-2 px-2 text-center">
                            <input
                              type="checkbox"
                              checked={r.selected}
                              disabled={r.has_error}
                              onChange={(e) =>
                                updateRow(r.temp_id, {
                                  selected: e.target.checked,
                                  allow_duplicate: r.is_duplicate && e.target.checked ? true : r.allow_duplicate,
                                })
                              }
                              className="rounded border-slate-400"
                            />
                          </td>
                          <td className="py-2 px-2 font-mono text-slate-500">P{r.page_number}</td>
                          <td className="py-2 px-2">
                            <select
                              value={r.entry_type}
                              onChange={(e) =>
                                updateRow(r.temp_id, {
                                  entry_type: e.target.value === 'Credit' ? 'Credit' : 'Debit',
                                })
                              }
                              className={`w-full px-2 py-1 rounded border text-xs font-semibold ${
                                isCredit
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                  : 'bg-red-50 border-red-300 text-red-800'
                              }`}
                            >
                              <option value="Credit">Cash In (Credit)</option>
                              <option value="Debit">Cash Out (Debit)</option>
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="date"
                              value={r.entry_date}
                              onChange={(e) => updateRow(r.temp_id, { entry_date: e.target.value })}
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={r.amount || ''}
                              onChange={(e) => updateRow(r.temp_id, { amount: Number(e.target.value) || 0 })}
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono text-right text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={r.party_name}
                              onChange={(e) => updateRow(r.temp_id, { party_name: e.target.value })}
                              placeholder={isCredit ? 'Received from' : 'Paid to / Vendor'}
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={r.description}
                              onChange={(e) => updateRow(r.temp_id, { description: e.target.value })}
                              placeholder="Purpose / remark"
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={cats.includes(r.category) ? r.category : 'Other'}
                              onChange={(e) => updateRow(r.temp_id, { category: e.target.value })}
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                            >
                              {cats.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={PAYMENT_MODES.includes(r.payment_mode) ? r.payment_mode : 'Other'}
                              onChange={(e) => updateRow(r.temp_id, { payment_mode: e.target.value })}
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                            >
                              {PAYMENT_MODES.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              type="text"
                              value={r.reference_number}
                              onChange={(e) => updateRow(r.temp_id, { reference_number: e.target.value })}
                              placeholder="Ref / Bill"
                              className="w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono text-xs"
                            />
                          </td>
                          <td className="py-2 px-2">
                            {r.has_error ? (
                              <span className="text-red-700 font-medium">{r.error_reason}</span>
                            ) : r.is_duplicate ? (
                              <span className="text-amber-800 font-medium" title={r.duplicate_reason}>
                                Duplicate ({r.duplicate_reason})
                              </span>
                            ) : (
                              <span className="text-emerald-700 font-medium">Ready</span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => setRows((prev) => prev.filter((x) => x.temp_id !== r.temp_id))}
                              className="text-slate-400 hover:text-red-600 p-1"
                              title="Remove row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
              <div className="text-xs text-slate-600">
                Selected to import into{' '}
                <strong className="font-mono text-[#0B4EA2]">{meta.work_order_number}</strong>:{' '}
                <strong>{liveStats.selectedTotal}</strong> row(s) ({liveStats.selectedCredits} Credit,{' '}
                {liveStats.selectedDebits} Debit)
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={onClose} disabled={committing} className={secondaryBtnCls}>
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCommitImport}
                  disabled={committing || liveStats.selectedTotal === 0}
                  className={primaryBtnCls}
                >
                  {committing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving Permanently to Database...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      Confirm &amp; Import {liveStats.selectedTotal} Entries to WO {meta.work_order_number}
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== STEP 3: DETAILED IMPORT REPORT ==================== */}
        {step === 'report' && commitReport && (
          <div className="space-y-4">
            <div className="bg-emerald-50 border border-emerald-200 rounded-md p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="text-sm text-emerald-950">
                <div className="font-semibold">
                  Cashbook Import Saved Permanently to Work Order{' '}
                  <span className="font-mono text-[#0B4EA2]">{commitReport.work_order_number}</span> (
                  {commitReport.location_name})
                </div>
                <p className="text-xs text-emerald-900 mt-1">
                  All imported entries are stored in the database and will stay available after page refresh.
                </p>
              </div>
            </div>

            {/* Import Report Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="border border-emerald-200 bg-emerald-50/50 rounded-md p-3.5">
                <div className="text-xs font-medium text-emerald-800">Imported Successfully</div>
                <div className="text-2xl font-bold font-mono text-emerald-800 mt-0.5">
                  {commitReport.report.imported_total}
                </div>
                <div className="text-xs text-emerald-900 mt-1 space-y-0.5">
                  <div>
                    Cash In (Credit): <strong>{commitReport.report.imported_credits}</strong> (
                    {formatINR(commitReport.report.imported_credit_amount)})
                  </div>
                  <div>
                    Cash Out (Debit): <strong>{commitReport.report.imported_debits}</strong> (
                    {formatINR(commitReport.report.imported_debit_amount)})
                  </div>
                </div>
              </div>

              <div className="border border-amber-200 bg-amber-50/50 rounded-md p-3.5">
                <div className="text-xs font-medium text-amber-900">Duplicates Skipped</div>
                <div className="text-2xl font-bold font-mono text-amber-800 mt-0.5">
                  {commitReport.report.duplicate_skipped}
                </div>
                <div className="text-xs text-amber-900 mt-1">
                  Already-saved entries were prevented from duplicating.
                </div>
              </div>

              <div className="border border-red-200 bg-red-50/40 rounded-md p-3.5">
                <div className="text-xs font-medium text-red-800">Rows With Errors</div>
                <div className="text-2xl font-bold font-mono text-red-700 mt-0.5">
                  {commitReport.report.error_count}
                </div>
                <div className="text-xs text-red-900 mt-1">
                  Invalid or unauthorized rows were skipped safely.
                </div>
              </div>
            </div>

            {/* Updated Work Order Running Totals */}
            <div className="border border-slate-200 rounded-md p-4 bg-slate-50/70 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Updated Totals for Work Order {commitReport.work_order_number}
              </div>
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Total Credit (Cash In)</div>
                  <div className="font-bold font-mono text-emerald-700">
                    {formatINR(commitReport.work_order_totals.total_credit)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Total Debit (Cash Out)</div>
                  <div className="font-bold font-mono text-red-700">
                    {formatINR(commitReport.work_order_totals.total_debit)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Net Balance</div>
                  <div
                    className={`font-bold font-mono ${
                      commitReport.work_order_totals.net_balance >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatINR(commitReport.work_order_totals.net_balance)}
                  </div>
                </div>
              </div>
            </div>

            {/* Duplicate Details List */}
            {commitReport.report.duplicates.length > 0 && (
              <div className="border border-amber-200 rounded-md p-3 text-xs space-y-1.5 max-h-40 overflow-y-auto">
                <div className="font-semibold text-amber-900">Skipped Duplicate Entries:</div>
                {commitReport.report.duplicates.map((d, i) => (
                  <div key={i} className="text-amber-900 flex justify-between gap-2 border-t border-amber-100 pt-1">
                    <span>
                      Row #{d.row_index} ({d.date} · {d.entry_type} · {formatINR(d.amount)}) — {d.description}
                    </span>
                    <span className="text-amber-700 shrink-0">{d.reason}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Error Details List */}
            {commitReport.report.errors.length > 0 && (
              <div className="border border-red-200 rounded-md p-3 text-xs space-y-1.5 max-h-40 overflow-y-auto">
                <div className="font-semibold text-red-800">Rows With Errors:</div>
                {commitReport.report.errors.map((err, i) => (
                  <div key={i} className="text-red-900 flex justify-between gap-2 border-t border-red-100 pt-1">
                    <span>
                      Row #{err.row_index} ({err.date || 'No date'}) — {err.description || 'No description'}
                    </span>
                    <span className="text-red-700 shrink-0">{err.reason}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => {
                  onImported(
                    `Cashbook imported to WO ${commitReport.work_order_number}: ${commitReport.report.imported_credits} Credit (${formatINR(commitReport.report.imported_credit_amount)}) & ${commitReport.report.imported_debits} Debit (${formatINR(commitReport.report.imported_debit_amount)}) saved.`
                  );
                  onClose();
                }}
                className={primaryBtnCls}
              >
                <CheckCircle2 className="w-4 h-4" />
                Done &amp; Refresh Dashboard
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
