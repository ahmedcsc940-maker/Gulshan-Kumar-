import React, { useEffect, useState } from 'react';
import {
  Plus,
  Upload,
  Download,
  Check,
  X,
  FileSpreadsheet,
  FileText,
  AlertTriangle,
  Eye,
  Pencil,
  Trash2,
  Save,
  RotateCcw,
  Link2,
  Sparkles,
  ArrowUpRight,
  ArrowDownLeft,
  BarChart3,
  BookOpenCheck,
} from 'lucide-react';
import {
  apiFetch,
  computeClearFields,
  downloadPrivateFile,
  hasGranularPermission,
  type AuthUser,
} from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { DailyCreditsPanel, DailyFinanceSummaryPanel } from './DailyCreditsAndSummary';
import { CashbookPdfImportModal } from './CashbookPdfImportModal';
import { useFormDraft } from '../lib/useFormDraft';
import {
  CURRENT_MONTH_ISO,
  exportStructuredReport,
  formatINR,
  formatINRPlain,
  TODAY_ISO,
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
}
interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}

const EXPENSE_CATEGORIES = [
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

interface SavedOptionItem {
  id: number;
  label: string;
  usage_count: number;
}

interface ExpenseMetaResponse {
  default_categories: string[];
  custom_categories: string[];
  categories: string[];
  spent_by_names: string[];
  saved_spent_by: SavedOptionItem[];
  vendor_names: string[];
  saved_vendors: SavedOptionItem[];
  saved_custom_categories: SavedOptionItem[];
}

// ==================== DAILY EXPENSES & RATION / ROOM RENT ====================

interface ExpenseRow {
  id: number;
  voucher_number: string;
  location_id: number | null;
  location_name: string | null;
  contract_id: number | null;
  work_order_number: string | null;
  expense_date: string;
  category: string;
  vendor_name?: string;
  spent_by?: string;
  description: string;
  amount: number;
  payment_mode: string;
  reference_number?: string;
  deduct_from_salary: number;
  receipt_file_id: string | null;
  receipt_filename: string | null;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Reversed';
  rejection_reason?: string;
  reversal_reason?: string;
  source: string;
  created_by?: number | null;
  created_by_name: string | null;
  approved_by_name: string | null;
  row_version?: number;
}

interface ExtractedOcrRow {
  temp_id: string;
  expense_date: string;
  expense_month: string;
  category: string;
  vendor_name: string;
  description: string;
  amount: number;
  tx_type?: 'Debit' | 'Credit';
  reference_number?: string;
  payment_mode: string;
  voucher_number: string;
  confidence: 'high' | 'medium' | 'low';
  is_duplicate: boolean;
  duplicate_reason: string;
  selected?: boolean;
  post_to_materials?: boolean;
}

export function ExpensesModule({
  user,
  onlyRationRent = false,
  onOpenOfficeDocument,
}: {
  user: AuthUser;
  onlyRationRent?: boolean;
  onOpenOfficeDocument?: (docId: number) => void;
}) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const canViewExpenses = isAdmin || hasGranularPermission(user, 'expenses_view') || hasGranularPermission(user, 'expenses_add');
  const canAddExpenses = isAdmin || hasGranularPermission(user, 'expenses_add');
  const canEditExpenses = isAdmin || hasGranularPermission(user, 'expenses_edit');
  const canDeleteExpenses = isAdmin || hasGranularPermission(user, 'expenses_delete');
  const canApproveExpenses = isAdmin || hasGranularPermission(user, 'expenses_approve');
  const canSelfApprove = isAdmin || hasGranularPermission(user, 'can_self_approve');
  const canExportExpenses = isAdmin || hasGranularPermission(user, 'reports_export');
  const canViewCredits = isAdmin || hasGranularPermission(user, 'credits_view') || hasGranularPermission(user, 'credits_add');
  const canAddCredits = isAdmin || hasGranularPermission(user, 'credits_add');
  const canImportCashbook = !onlyRationRent && (canAddExpenses || canAddCredits);
  const canViewSummary = isAdmin || canViewExpenses || canViewCredits || hasGranularPermission(user, 'reports_view');

  const [cashbookOpen, setCashbookOpen] = useState(false);
  const [financeRefreshKey, setFinanceRefreshKey] = useState(0);

  const [financeTab, setFinanceTab] = useState<'debit' | 'credit' | 'summary'>(() => {
    if (onlyRationRent || canViewExpenses) return 'debit';
    if (canViewCredits) return 'credit';
    return 'summary';
  });

  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [filterLoc, setFilterLoc] = useState('');
  const [filterMonth, setFilterMonth] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterCat, setFilterCat] = useState('');
  const [filterPayMode, setFilterPayMode] = useState('');
  const [filterSpentBy, setFilterSpentBy] = useState('');
  const [filterVendor, setFilterVendor] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ExpenseRow | null>(null);
  const [reverseTarget, setReverseTarget] = useState<ExpenseRow | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [rejectTarget, setRejectTarget] = useState<ExpenseRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Expense PDF OCR state
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrExtracting, setOcrExtracting] = useState(false);
  const [ocrCommitting, setOcrCommitting] = useState(false);
  const [ocrLocationId, setOcrLocationId] = useState('');
  const [ocrContractId, setOcrContractId] = useState('');
  const [ocrResult, setOcrResult] = useState<{
    file_id: string;
    original_filename: string;
    engine: string;
    warnings: string[];
    month_summary: Array<{ month: string; count: number; total_amount: number }>;
    rows: ExtractedOcrRow[];
  } | null>(null);
  const [ocrSearch, setOcrSearch] = useState('');
  const [ocrCategoryFilter, setOcrCategoryFilter] = useState('');
  const [ocrHideCredits, setOcrHideCredits] = useState(true);

  const [expenseMeta, setExpenseMeta] = useState<ExpenseMetaResponse>({
    default_categories: EXPENSE_CATEGORIES,
    custom_categories: [],
    categories: EXPENSE_CATEGORIES,
    spent_by_names: [],
    saved_spent_by: [],
    vendor_names: [],
    saved_vendors: [],
    saved_custom_categories: [],
  });
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [savingOption, setSavingOption] = useState(false);

  const [form, setForm] = useState({
    location_id: '',
    contract_id: '',
    expense_date: TODAY_ISO(),
    category: onlyRationRent ? 'Ration' : 'Site Expenses',
    vendor_name: '',
    spent_by: user.full_name || '',
    description: '',
    amount: '',
    payment_mode: 'Cash',
    reference_number: '',
  });
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [savingExpense, setSavingExpense] = useState(false);
  const [formError, setFormError] = useState('');
  const [pendingSubmitKey, setPendingSubmitKey] = useState<string | null>(null);

  const { hasDraft, draftSavedAt, clearDraft } = useFormDraft(
    onlyRationRent ? 'ration_rent_new' : 'daily_expense_new',
    modalOpen && !editing,
    form,
    (restored) => {
      setForm((prev) => ({
        ...prev,
        ...restored,
        category: onlyRationRent
          ? restored.category === 'Room Rent'
            ? 'Room Rent'
            : 'Ration'
          : typeof restored.category === 'string' && restored.category
          ? restored.category
          : prev.category,
      }));
    }
  );

  async function loadAll() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (onlyRationRent) qs.set('only_ration_rent', '1');
      if (filterLoc) qs.set('location_id', filterLoc);
      if (filterFrom || filterTo) {
        if (filterFrom) qs.set('from', filterFrom);
        if (filterTo) qs.set('to', filterTo);
      } else if (filterMonth) {
        qs.set('month', filterMonth);
      }
      if (!onlyRationRent && filterCat) qs.set('category', filterCat);
      if (filterPayMode) qs.set('payment_mode', filterPayMode);

      const [eRes, lRes, cRes, metaRes] = await Promise.all([
        onlyRationRent || canViewExpenses
          ? apiFetch<{ expenses: ExpenseRow[] }>(`/api/expenses?${qs.toString()}`)
          : Promise.resolve({ expenses: [] as ExpenseRow[] }),
        apiFetch<{ locations: LocOpt[] }>('/api/locations').catch(() => ({ locations: [] as LocOpt[] })),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts').catch(() => ({ contracts: [] as ConOpt[] })),
        apiFetch<ExpenseMetaResponse>('/api/expenses/meta').catch(() => null),
      ]);
      setExpenses(eRes.expenses || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
      if (metaRes) setExpenseMeta(metaRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load expenses');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [onlyRationRent, filterLoc, filterMonth, filterFrom, filterTo, filterCat, filterPayMode]);

  const filteredContracts = contracts.filter(
    (c) => !form.location_id || c.location_id === Number(form.location_id)
  );

  async function handleSaveCustomOption(
    optionType: 'category' | 'spent_by' | 'vendor_name',
    rawLabel: string
  ) {
    const label = rawLabel.trim();
    if (!label || savingOption) return;
    setSavingOption(true);
    setFormError('');
    try {
      const res = await apiFetch<ExpenseMetaResponse & { ok: boolean; label: string }>('/api/expenses/meta', {
        method: 'POST',
        body: { option_type: optionType, label },
      });
      setExpenseMeta({
        default_categories: res.default_categories || EXPENSE_CATEGORIES,
        custom_categories: res.custom_categories || [],
        categories: res.categories || EXPENSE_CATEGORIES,
        spent_by_names: res.spent_by_names || [],
        saved_spent_by: res.saved_spent_by || [],
        vendor_names: res.vendor_names || [],
        saved_vendors: res.saved_vendors || [],
        saved_custom_categories: res.saved_custom_categories || [],
      });
      if (optionType === 'category') {
        setForm((prev) => ({ ...prev, category: res.label || label }));
        setNewCategoryName('');
        setShowAddCategory(false);
      } else if (optionType === 'vendor_name') {
        setForm((prev) => ({ ...prev, vendor_name: res.label || label }));
      } else {
        setForm((prev) => ({ ...prev, spent_by: res.label || label }));
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to save option');
    } finally {
      setSavingOption(false);
    }
  }

  async function handleDeleteSavedOption(id: number) {
    if (savingOption) return;
    setSavingOption(true);
    try {
      const res = await apiFetch<ExpenseMetaResponse & { ok: boolean }>(`/api/expenses/meta/${id}`, {
        method: 'DELETE',
      });
      setExpenseMeta({
        default_categories: res.default_categories || EXPENSE_CATEGORIES,
        custom_categories: res.custom_categories || [],
        categories: res.categories || EXPENSE_CATEGORIES,
        spent_by_names: res.spent_by_names || [],
        saved_spent_by: res.saved_spent_by || [],
        vendor_names: res.vendor_names || [],
        saved_vendors: res.saved_vendors || [],
        saved_custom_categories: res.saved_custom_categories || [],
      });
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to remove saved item');
    } finally {
      setSavingOption(false);
    }
  }

  function openCreate() {
    setEditing(null);
    setFormError('');
    setShowAddCategory(false);
    setNewCategoryName('');
    setPendingSubmitKey(`exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    setForm({
      location_id: activeContract
        ? String(activeContract.location_id)
        : locations[0]
        ? String(locations[0].id)
        : '',
      contract_id: activeContractId || '',
      expense_date: TODAY_ISO(),
      category: onlyRationRent ? 'Ration' : 'Site Expenses',
      vendor_name: '',
      spent_by: expenseMeta.saved_spent_by[0]?.label || user.full_name || '',
      description: '',
      amount: '',
      payment_mode: 'Cash',
      reference_number: '',
    });
    setReceiptFile(null);
    setModalOpen(true);
  }

  function openEdit(row: ExpenseRow) {
    setEditing(row);
    setFormError('');
    setPendingSubmitKey(`exp-edit-${row.id}-${Date.now().toString(36)}`);
    setForm({
      location_id: row.location_id ? String(row.location_id) : '',
      contract_id: row.contract_id ? String(row.contract_id) : '',
      expense_date: row.expense_date,
      category: row.category,
      vendor_name: row.vendor_name || '',
      spent_by: row.spent_by || row.created_by_name || '',
      description: row.description,
      amount: String(row.amount),
      payment_mode: row.payment_mode || 'Cash',
      reference_number: row.reference_number || '',
    });
    setReceiptFile(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingExpense) return;
    setError('');
    setFormError('');
    setSavingExpense(true);
    const submitKey =
      pendingSubmitKey || `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!pendingSubmitKey) setPendingSubmitKey(submitKey);

    try {
      if (editing) {
        const nextLocationId = form.location_id ? Number(form.location_id) : null;
        const nextContractId = form.contract_id ? Number(form.contract_id) : null;
        const clear_fields = computeClearFields(
          editing as unknown as Record<string, unknown>,
          {
            location_id: nextLocationId,
            contract_id: nextContractId,
            vendor_name: form.vendor_name,
            spent_by: form.spent_by,
            reference_number: form.reference_number,
          },
          ['location_id', 'contract_id', 'vendor_name', 'spent_by', 'reference_number']
        );
        await apiFetch(`/api/expenses/${editing.id}`, {
          method: 'PUT',
          idempotencyKey: submitKey,
          body: {
            location_id: nextLocationId,
            contract_id: nextContractId,
            expense_date: form.expense_date,
            category: form.category,
            vendor_name: form.vendor_name,
            spent_by: form.spent_by.trim(),
            description: form.description,
            amount: form.amount === '' ? editing.amount : Number(form.amount),
            payment_mode: form.payment_mode,
            reference_number: form.reference_number.trim(),
            expected_version: editing.row_version,
            clear_fields,
          },
        });
        setSuccess(`Updated expense ${editing.voucher_number || `#${editing.id}`}`);
      } else {
        const fd = new FormData();
        if (form.location_id) fd.append('location_id', form.location_id);
        if (form.contract_id) fd.append('contract_id', form.contract_id);
        fd.append('expense_date', form.expense_date);
        fd.append('category', form.category);
        if (form.vendor_name) fd.append('vendor_name', form.vendor_name);
        if (form.spent_by.trim()) fd.append('spent_by', form.spent_by.trim());
        fd.append('description', form.description);
        fd.append('amount', form.amount);
        fd.append('payment_mode', form.payment_mode);
        if (form.reference_number.trim()) fd.append('reference_number', form.reference_number.trim());
        fd.append('source', onlyRationRent ? 'RationRoomRent' : 'Manual');
        if (receiptFile) fd.append('receipt', receiptFile);

        const created = await apiFetch<{ voucher_number?: string }>('/api/expenses', {
          method: 'POST',
          body: fd,
          isFormData: true,
          idempotencyKey: submitKey,
        });
        clearDraft();
        setSuccess(
          isAdmin
            ? `Expense ${created.voucher_number || ''} recorded and approved as Company Expense`
            : `Expense ${created.voucher_number || ''} submitted for Admin approval`
        );
      }
      setModalOpen(false);
      setEditing(null);
      setReceiptFile(null);
      setPendingSubmitKey(null);
      await loadAll();
    } catch (err: unknown) {
      // Preserve unsaved form inputs and idempotency key so user can safely Retry without duplicates
      const msg = err instanceof Error ? err.message : 'Failed to save expense';
      setFormError(msg);
      setError(msg);
    } finally {
      setSavingExpense(false);
    }
  }

  async function handleApproval(id: number, status: 'Approved' | 'Rejected', rejection_reason?: string) {
    setError('');
    try {
      await apiFetch(`/api/expenses/${id}/approval`, {
        method: 'PATCH',
        body: { status, rejection_reason: rejection_reason || '' },
      });
      setSuccess(`Expense #${id} marked ${status}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Approval update failed');
    }
  }

  async function confirmRejectExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    await handleApproval(rejectTarget.id, 'Rejected', rejectReason.trim());
    setRejectTarget(null);
    setRejectReason('');
  }

  async function confirmDeleteExpense() {
    if (!deleteTarget) return;
    setError('');
    try {
      await apiFetch(`/api/expenses/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason: 'Archived via Site Expenses confirmation modal' },
      });
      setSuccess(`Archived expense ${deleteTarget.voucher_number || `#${deleteTarget.id}`} (recoverable by Admin)`);
      setDeleteTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function confirmReverseExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    setError('');
    try {
      await apiFetch(`/api/expenses/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: { reason: reverseReason.trim() },
      });
      setSuccess(`Controlled reversal recorded for ${reverseTarget.voucher_number || `#${reverseTarget.id}`}`);
      setReverseTarget(null);
      setReverseReason('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    }
  }

  async function handleOcrFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isAdmin && !ocrContractId) {
      setError('Please select an assigned Work Order before extracting expenses from a PDF.');
      e.target.value = '';
      return;
    }
    setError('');
    setOcrExtracting(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (ocrLocationId) fd.append('location_id', ocrLocationId);
      if (ocrContractId) fd.append('contract_id', ocrContractId);
      const res = await apiFetch<{
        file_id: string;
        original_filename: string;
        engine: string;
        warnings: string[];
        month_summary: Array<{ month: string; count: number; total_amount: number }>;
        rows: ExtractedOcrRow[];
      }>('/api/expenses/extract-pdf', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setOcrSearch('');
      setOcrCategoryFilter('');
      setOcrResult({
        ...res,
        rows: (res.rows || []).map((r) => ({
          ...r,
          selected: !r.is_duplicate && r.tx_type !== 'Credit',
        })),
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Expense PDF extraction failed');
    } finally {
      setOcrExtracting(false);
      e.target.value = '';
    }
  }

  async function handleCommitOcrRows() {
    if (!ocrResult) return;
    const selectedRows = ocrResult.rows.filter((r) => r.selected);
    if (selectedRows.length === 0) {
      setError('Select at least one validated expense row to post.');
      return;
    }
    setOcrCommitting(true);
    setError('');
    try {
      const res = await apiFetch<{ inserted: number; skippedDuplicates: number; status: string }>(
        '/api/expenses/commit-extracted',
        {
          method: 'POST',
          body: {
            file_id: ocrResult.file_id,
            location_id: ocrLocationId ? Number(ocrLocationId) : null,
            contract_id: ocrContractId ? Number(ocrContractId) : null,
            rows: selectedRows,
          },
        }
      );
      setSuccess(
        `Posted ${res.inserted} extracted expense(s) as ${res.status}` +
          (res.skippedDuplicates > 0 ? ` (${res.skippedDuplicates} duplicate(s) skipped idempotently).` : '.')
      );
      setOcrOpen(false);
      setOcrResult(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to post extracted expenses');
    } finally {
      setOcrCommitting(false);
    }
  }

  const availableCategories = Array.from(
    new Set(
      [
        ...EXPENSE_CATEGORIES,
        ...(expenseMeta.categories || []),
        ...expenses.map((e) => (e.category || '').trim()),
        form.category?.trim() || '',
      ].filter(Boolean)
    )
  );

  const spentBySuggestions = (() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const push = (val: string) => {
      const clean = val.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(clean);
    };
    for (const n of expenseMeta.spent_by_names || []) push(n);
    for (const e of expenses) push(e.spent_by || e.created_by_name || '');
    if (user.full_name) push(user.full_name);
    return list;
  })();

  const savedSpentByIdByLower = new Map(
    (expenseMeta.saved_spent_by || []).map((item) => [item.label.trim().toLowerCase(), item.id])
  );

  const vendorSuggestions = (() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const push = (val: string) => {
      const clean = val.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(clean);
    };
    for (const n of expenseMeta.vendor_names || []) push(n);
    for (const e of expenses) push(e.vendor_name || '');
    return list;
  })();

  const savedVendorIdByLower = new Map(
    (expenseMeta.saved_vendors || []).map((item) => [item.label.trim().toLowerCase(), item.id])
  );

  const visibleExpenses = expenses.filter((e) => {
    if (filterSpentBy.trim()) {
      const spender = (e.spent_by || e.created_by_name || '').toLowerCase();
      if (!spender.includes(filterSpentBy.trim().toLowerCase())) return false;
    }
    if (filterVendor.trim()) {
      const vendor = (e.vendor_name || '').toLowerCase();
      if (!vendor.includes(filterVendor.trim().toLowerCase())) return false;
    }
    return true;
  });

  const approvedTotal = visibleExpenses
    .filter((e) => e.status === 'Approved')
    .reduce((s, e) => s + e.amount, 0);
  const pendingTotal = visibleExpenses
    .filter((e) => e.status === 'Pending')
    .reduce((s, e) => s + e.amount, 0);
  const rationTotal = visibleExpenses
    .filter((e) => e.category === 'Ration' && e.status !== 'Rejected' && e.status !== 'Reversed')
    .reduce((s, e) => s + e.amount, 0);
  const roomRentTotal = visibleExpenses
    .filter((e) => e.category === 'Room Rent' && e.status !== 'Rejected' && e.status !== 'Reversed')
    .reduce((s, e) => s + e.amount, 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={onlyRationRent ? 'Ration & Room Rent (Company Expenses)' : 'Daily Finance Management'}
        subtitle={
          onlyRationRent
            ? 'Recorded strictly as Company Expenses. Database-enforced zero deduction from worker salaries.'
            : 'Manage Daily Expenses (Debit), Daily Credits (Money Received), and Daily Finance Summary with receipts, work-order tracking, and approval controls.'
        }
        actions={
          onlyRationRent || financeTab === 'debit' ? (
            <div className="flex flex-wrap items-center gap-2">
              {canExportExpenses && (
                <ReportExportMenu
                  label="Export Report"
                  reportLabel={onlyRationRent ? 'Ration & Room Rent Ledger' : 'Daily Expense Ledger'}
                  onExport={(format) =>
                    exportStructuredReport({
                      format,
                      filenameBase: `${onlyRationRent ? 'ration-room-rent' : 'daily-expenses'}-${TODAY_ISO()}`,
                      sheetName: onlyRationRent ? 'Ration & Room Rent' : 'Expenses',
                      title: onlyRationRent ? 'Ration & Room Rent Report (Company Expenses)' : 'Daily Expense Ledger',
                      subtitle: onlyRationRent
                        ? 'Company expenses with zero worker salary deduction'
                        : 'Site-wise and work-order-wise expenditure ledger',
                      columns: [
                        'Voucher #',
                        'Date',
                        'Spent By',
                        'Paid To / Vendor',
                        'Category',
                        'Location',
                        'Work Order',
                        'Description',
                        'Amount (INR)',
                        'Mode',
                        'Reference #',
                        'Deducted From Salary',
                        'Status',
                        'Source',
                      ],
                      rows: visibleExpenses.map((e) => [
                        e.voucher_number || `EXP-${e.id}`,
                        e.expense_date,
                        e.spent_by || e.created_by_name || '—',
                        e.vendor_name || '—',
                        e.category,
                        e.location_name || 'Company Wide',
                        e.work_order_number || '',
                        e.description,
                        e.amount,
                        e.payment_mode,
                        e.reference_number || '',
                        'NO (Company Expense)',
                        e.status,
                        e.source,
                      ]),
                      pdfColumns: ['Voucher #', 'Date', 'Spent By', 'Paid To', 'Category', 'Location', 'Description', 'Amount', 'Status'],
                      pdfRows: visibleExpenses.map((e) => [
                        e.voucher_number || `#${e.id}`,
                        e.expense_date,
                        e.spent_by || e.created_by_name || '—',
                        e.vendor_name || '—',
                        e.category,
                        e.location_name || 'General',
                        e.description,
                        formatINRPlain(e.amount),
                        e.status,
                      ]),
                    })
                  }
                />
              )}
              {canImportCashbook && (
                <button
                  type="button"
                  onClick={() => setCashbookOpen(true)}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                >
                  <BookOpenCheck className="w-4 h-4" />
                  Import Cashbook PDF
                </button>
              )}
              {!onlyRationRent && canAddExpenses && (
                <button
                  type="button"
                  onClick={() => {
                    if (!isAdmin && contracts[0]) {
                      setOcrLocationId(String(contracts[0].location_id));
                      setOcrContractId(String(contracts[0].id));
                    } else {
                      setOcrLocationId(locations[0] ? String(locations[0].id) : '');
                      setOcrContractId('');
                    }
                    setOcrResult(null);
                    setOcrOpen(true);
                  }}
                  className={secondaryBtnCls}
                >
                  <Sparkles className="w-4 h-4 text-[#0B4EA2]" />
                  Upload Expense PDF / Excel (OCR)
                </button>
              )}
              {canAddExpenses && (
                <button type="button" onClick={openCreate} className={primaryBtnCls}>
                  <Plus className="w-4 h-4" />
                  {onlyRationRent ? 'Add Ration / Room Rent' : 'Add Expense'}
                </button>
              )}
            </div>
          ) : canImportCashbook ? (
            <button
              type="button"
              onClick={() => setCashbookOpen(true)}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
            >
              <BookOpenCheck className="w-4 h-4" />
              Import Cashbook PDF
            </button>
          ) : undefined
        }
      />

      {!onlyRationRent && (
        <div className="flex flex-wrap gap-1.5 border-b border-slate-200">
          {canViewExpenses && (
            <button
              type="button"
              onClick={() => setFinanceTab('debit')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                financeTab === 'debit'
                  ? 'border-[#D32F2F] text-[#D32F2F] bg-red-50/40'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowUpRight className="w-4 h-4" />
              Daily Expenses — Debit
            </button>
          )}
          {canViewCredits && (
            <button
              type="button"
              onClick={() => setFinanceTab('credit')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                financeTab === 'credit'
                  ? 'border-emerald-700 text-emerald-700 bg-emerald-50/40'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <ArrowDownLeft className="w-4 h-4" />
              Daily Credit — Money Received
            </button>
          )}
          {canViewSummary && (
            <button
              type="button"
              onClick={() => setFinanceTab('summary')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
                financeTab === 'summary'
                  ? 'border-[#0B4EA2] text-[#0B4EA2] bg-blue-50/40'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              Daily Finance Summary
            </button>
          )}
        </div>
      )}

      {!onlyRationRent && financeTab !== 'debit' && success && (
        <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />
      )}

      {!onlyRationRent && financeTab === 'credit' ? (
        <DailyCreditsPanel key={`credits-${financeRefreshKey}`} user={user} locations={locations} contracts={contracts} />
      ) : !onlyRationRent && financeTab === 'summary' ? (
        <DailyFinanceSummaryPanel key={`summary-${financeRefreshKey}`} user={user} locations={locations} contracts={contracts} />
      ) : (
        <>
      {onlyRationRent && (
        <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs text-slate-700">
          Company Policy Safeguard: Every Ration and Room Rent entry is booked exclusively as a Company Expense
          (deduct_from_salary = 0) and is never subtracted from any worker&apos;s wage balance.
        </div>
      )}

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {onlyRationRent ? (
          <>
            <StatCell label="Total Ration (Company Expense)" value={formatINR(rationTotal)} />
            <StatCell label="Total Room Rent (Company Expense)" value={formatINR(roomRentTotal)} />
            <StatCell label="Combined Ration & Room Rent" value={formatINR(rationTotal + roomRentTotal)} />
          </>
        ) : (
          <>
            <StatCell label="Approved Expenses (Filtered)" value={formatINR(approvedTotal)} />
            <StatCell
              label="Pending Admin Approval"
              value={formatINR(pendingTotal)}
              tone={pendingTotal > 0 ? 'warning' : 'default'}
            />
            <StatCell label="Total Records" value={visibleExpenses.length} />
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={filterLoc}
          onChange={(e) => setFilterLoc(e.target.value)}
          className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
        >
          <option value="">All Locations</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <input
          type="month"
          value={filterMonth}
          onChange={(e) => {
            setFilterMonth(e.target.value);
            if (e.target.value) {
              setFilterFrom('');
              setFilterTo('');
            }
          }}
          className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          title="Filter by Month"
        />
        <input
          type="date"
          value={filterFrom}
          onChange={(e) => {
            setFilterFrom(e.target.value);
            if (e.target.value) setFilterMonth('');
          }}
          className="px-2.5 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          title="From Date"
        />
        <input
          type="date"
          value={filterTo}
          onChange={(e) => {
            setFilterTo(e.target.value);
            if (e.target.value) setFilterMonth('');
          }}
          className="px-2.5 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          title="To Date"
        />
        <select
          value={filterPayMode}
          onChange={(e) => setFilterPayMode(e.target.value)}
          className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
        >
          <option value="">All Payment Modes</option>
          <option value="Cash">Cash</option>
          <option value="Bank Transfer">Bank Transfer</option>
          <option value="UPI">UPI</option>
          <option value="Cheque">Cheque</option>
          <option value="Card">Card</option>
          <option value="Other">Other</option>
        </select>
        {!onlyRationRent && (
          <select
            value={filterCat}
            onChange={(e) => setFilterCat(e.target.value)}
            className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          >
            <option value="">All Categories</option>
            {availableCategories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
        <select
          value={filterSpentBy}
          onChange={(e) => setFilterSpentBy(e.target.value)}
          className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md min-w-[180px]"
        >
          <option value="">All Spenders (Spent By)</option>
          {spentBySuggestions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select
          value={filterVendor}
          onChange={(e) => setFilterVendor(e.target.value)}
          className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md min-w-[180px]"
        >
          <option value="">All Payees (Paid To)</option>
          {vendorSuggestions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        {(filterLoc || filterMonth || filterFrom || filterTo || filterPayMode || filterCat || filterSpentBy || filterVendor) && (
          <button
            type="button"
            onClick={() => {
              setFilterLoc('');
              setFilterMonth('');
              setFilterFrom('');
              setFilterTo('');
              setFilterPayMode('');
              setFilterCat('');
              setFilterSpentBy('');
              setFilterVendor('');
            }}
            className="text-xs font-medium text-[#0B4EA2] hover:underline px-2"
          >
            Reset filters
          </button>
        )}
      </div>

      <datalist id="expense-spent-by-list">
        {spentBySuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="expense-vendor-list">
        {vendorSuggestions.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading expense ledger...</div>
      ) : visibleExpenses.length === 0 ? (
        <EmptyState
          title={onlyRationRent ? 'No ration or room rent entries yet' : 'No expenses recorded yet'}
          description={
            onlyRationRent
              ? 'Log monthly site ration purchases and worker accommodation room rent here as pure company expenses.'
              : 'Add site expenses with optional receipt PDFs/images for Admin verification.'
          }
          actionLabel={onlyRationRent ? 'Log First Ration / Rent Entry' : 'Log First Expense'}
          onAction={openCreate}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Voucher &amp; Date</th>
                <th className="py-3 px-4">Spent By</th>
                <th className="py-3 px-4">Paid To</th>
                <th className="py-3 px-4">Category &amp; Source</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4">Description</th>
                <th className="py-3 px-4 text-right">Amount (INR)</th>
                <th className="py-3 px-4">Receipt</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {visibleExpenses.map((e) => {
                const canEdit = canEditExpenses && ((isAdmin && e.status !== 'Reversed') || e.status === 'Pending');
                const canApproveThisRow =
                  canApproveExpenses &&
                  e.status === 'Pending' &&
                  (canSelfApprove || e.created_by !== user.id);
                const spenderName = (e.spent_by || '').trim() || e.created_by_name || '—';
                const showLoggedBy =
                  Boolean((e.spent_by || '').trim()) &&
                  Boolean(e.created_by_name) &&
                  (e.spent_by || '').trim().toLowerCase() !== (e.created_by_name || '').trim().toLowerCase();
                return (
                  <tr key={e.id} className={`hover:bg-slate-50/80 ${e.status === 'Reversed' ? 'opacity-65 bg-slate-50/60' : ''}`}>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {e.voucher_number || `EXP-${e.id}`}
                      </div>
                      <div className="font-mono text-xs text-slate-500">{e.expense_date}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{spenderName}</div>
                      {showLoggedBy && (
                        <div className="text-[11px] text-slate-400">Entry: {e.created_by_name}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-medium text-slate-800">{e.vendor_name?.trim() || '—'}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{e.category}</div>
                      <div className="text-xs text-slate-500">
                        {e.payment_mode} · {e.source}
                      </div>
                      {e.reference_number && (
                        <div className="text-[11px] font-mono text-slate-500">Ref: {e.reference_number}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800">{e.location_name || 'Company General'}</div>
                      {e.work_order_number && (
                        <div className="text-xs text-slate-500 font-mono">{e.work_order_number}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-700 max-w-xs">
                      <div>{e.description}</div>
                      {e.rejection_reason && (
                        <div className="text-[11px] text-red-700 mt-0.5">Rejected: {e.rejection_reason}</div>
                      )}
                      {e.reversal_reason && (
                        <div className="text-[11px] text-red-700 mt-0.5">Reversed: {e.reversal_reason}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatINR(e.amount)}</td>
                    <td className="py-3 px-4">
                      {e.receipt_file_id ? (
                        <button
                          type="button"
                          onClick={() =>
                            downloadPrivateFile(e.receipt_file_id!, e.receipt_filename || 'receipt', 'download').catch(
                              (err) => setError(err.message)
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Receipt
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={e.status} />
                      {e.approved_by_name && (
                        <div className="text-[11px] text-slate-400 mt-0.5">{e.approved_by_name}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      {canApproveThisRow && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleApproval(e.id, 'Approved')}
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(e);
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                          >
                            <X className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        </>
                      )}
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openEdit(e)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}
                      {(isAdmin || canApproveExpenses) && e.status === 'Approved' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReverseTarget(e);
                            setReverseReason('');
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                          title="Controlled Financial Reversal"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reverse
                        </button>
                      )}
                      {canDeleteExpenses && e.status !== 'Approved' && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(e)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:underline"
                          title="Delete Expense"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={
          editing
            ? `Edit Expense ${editing.voucher_number || `#${editing.id}`}`
            : onlyRationRent
            ? 'Add Ration / Room Rent (Company Expense)'
            : 'Record Daily Expense'
        }
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {!editing && hasDraft && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-blue-50 border border-blue-200 text-xs text-[#0B4EA2]">
              <span>
                Local draft preserved{draftSavedAt ? ` (${draftSavedAt})` : ''} — not yet stored in database until you click Save.
              </span>
              <button
                type="button"
                onClick={() => {
                  clearDraft();
                  openCreate();
                }}
                className="font-medium underline shrink-0"
              >
                Clear Draft
              </button>
            </div>
          )}
          {formError && (
            <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
              <strong>Save Failed:</strong> {formError}. Your entered values are preserved — click Save again to safely retry without creating duplicates.
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Expense Date</label>
              <input
                type="date"
                required
                value={form.expense_date}
                onChange={(e) => setForm({ ...form, expense_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-xs font-medium text-slate-700">Category</label>
                {!onlyRationRent && (
                  <button
                    type="button"
                    onClick={() => setShowAddCategory((v) => !v)}
                    className="text-[11px] font-medium text-[#0B4EA2] hover:underline"
                  >
                    {showAddCategory ? 'Close' : '+ Add Category'}
                  </button>
                )}
              </div>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className={inputCls}
              >
                {(onlyRationRent ? ['Ration', 'Room Rent'] : availableCategories).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {!onlyRationRent && showAddCategory && (
                <div className="mt-2 p-2.5 bg-slate-50 border border-slate-200 rounded-md space-y-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveCustomOption('category', newCategoryName);
                        }
                      }}
                      placeholder="New category (e.g. Safety, Tools)..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25 focus:border-[#0B4EA2]"
                    />
                    <button
                      type="button"
                      disabled={savingOption || !newCategoryName.trim()}
                      onClick={() => handleSaveCustomOption('category', newCategoryName)}
                      className="px-2.5 py-1.5 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083D82] rounded-md disabled:opacity-50"
                    >
                      Save
                    </button>
                  </div>
                  {expenseMeta.saved_custom_categories.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200">
                      {expenseMeta.saved_custom_categories.map((cat) => (
                        <span
                          key={cat.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] bg-white border border-slate-200 rounded text-slate-700"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setForm({ ...form, category: cat.label });
                              setShowAddCategory(false);
                            }}
                            className="hover:text-[#0B4EA2]"
                          >
                            {cat.label}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedOption(cat.id)}
                            title="Remove custom category"
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Location {!isAdmin ? '(Auto-linked to WO)' : ''}</label>
              <select
                required={!isAdmin}
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value, contract_id: '' })}
                className={inputCls}
              >
                <option value="">{isAdmin ? '-- Company General --' : '-- Select Site --'}</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Work Order {!isAdmin ? '(Required)' : '(Optional)'}</label>
              <select
                required={!isAdmin}
                value={form.contract_id}
                onChange={(e) => {
                  const cid = e.target.value;
                  const matched = contracts.find((c) => String(c.id) === cid);
                  setForm({
                    ...form,
                    contract_id: cid,
                    location_id: matched ? String(matched.location_id) : form.location_id,
                  });
                }}
                className={inputCls}
              >
                <option value="">{isAdmin ? '-- Site-Level Expense --' : '-- Select Assigned Work Order --'}</option>
                {(form.location_id ? filteredContracts : contracts).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Spent By (Kisne Kharcha Kiya) *</label>
              <div className="relative">
                <input
                  type="text"
                  required
                  list="expense-spent-by-list"
                  value={form.spent_by}
                  onChange={(e) => setForm({ ...form, spent_by: e.target.value })}
                  placeholder="Select saved name below or type new..."
                  className={`${inputCls} pr-8`}
                />
                {form.spent_by && (
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, spent_by: '' })}
                    title="Clear name"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {spentBySuggestions.length > 0 && (
                <div className="mt-1.5">
                  <div className="text-[11px] text-slate-500 mb-1">
                    Saved Names (1-tap select — dubara likhne ki zaroorat nahi):
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {spentBySuggestions
                      .filter(
                        (name) =>
                          !form.spent_by.trim() ||
                          spentBySuggestions.some(
                            (s) => s.toLowerCase() === form.spent_by.trim().toLowerCase()
                          ) ||
                          name.toLowerCase().includes(form.spent_by.trim().toLowerCase())
                      )
                      .map((name) => {
                        const isSelected =
                          form.spent_by.trim().toLowerCase() === name.toLowerCase();
                        const savedId = savedSpentByIdByLower.get(name.toLowerCase());
                        return (
                          <span
                            key={name}
                            className={`inline-flex items-center gap-1 rounded border text-xs transition-colors ${
                              isSelected
                                ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                                : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setForm({ ...form, spent_by: name })}
                              className="px-2 py-0.5 font-medium"
                            >
                              {name}
                            </button>
                            {savedId && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleDeleteSavedOption(savedId);
                                }}
                                title="Remove from saved list"
                                className={`pr-1.5 ${
                                  isSelected
                                    ? 'text-blue-100 hover:text-white'
                                    : 'text-slate-400 hover:text-red-600'
                                }`}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </span>
                        );
                      })}
                  </div>
                </div>
              )}
              {form.spent_by.trim() &&
                !spentBySuggestions.some(
                  (s) => s.toLowerCase() === form.spent_by.trim().toLowerCase()
                ) && (
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-emerald-700">
                    <span>New name — save hote hi next time ke liye list mein add ho jayega.</span>
                    <button
                      type="button"
                      disabled={savingOption}
                      onClick={() => handleSaveCustomOption('spent_by', form.spent_by)}
                      className="font-semibold text-[#0B4EA2] hover:underline shrink-0"
                    >
                      + Save Name
                    </button>
                  </div>
                )}
            </div>
            <div>
              <label className={labelCls}>Paid To / Vendor (Jisko Pay Kiya)</label>
              <div className="relative">
                <input
                  type="text"
                  list="expense-vendor-list"
                  value={form.vendor_name}
                  onChange={(e) => setForm({ ...form, vendor_name: e.target.value })}
                  placeholder="Search saved payee or type new..."
                  className={`${inputCls} pr-8`}
                />
                {form.vendor_name && (
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, vendor_name: '' })}
                    title="Clear payee name"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {vendorSuggestions.length > 0 && (
                <div className="mt-1.5">
                  <div className="text-[11px] text-slate-500 mb-1">
                    Saved Payees (1-tap select — dubara likhne ki zaroorat nahi):
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {vendorSuggestions
                      .filter(
                        (name) =>
                          !form.vendor_name.trim() ||
                          vendorSuggestions.some(
                            (s) => s.toLowerCase() === form.vendor_name.trim().toLowerCase()
                          ) ||
                          name.toLowerCase().includes(form.vendor_name.trim().toLowerCase())
                      )
                      .map((name) => {
                        const isSelected =
                          form.vendor_name.trim().toLowerCase() === name.toLowerCase();
                        const savedId = savedVendorIdByLower.get(name.toLowerCase());
                        return (
                          <span
                            key={name}
                            className={`inline-flex items-center gap-1 rounded border text-xs transition-colors ${
                              isSelected
                                ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                                : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setForm({ ...form, vendor_name: name })}
                              className="px-2 py-0.5 font-medium"
                            >
                              {name}
                            </button>
                            {savedId && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleDeleteSavedOption(savedId);
                                }}
                                title="Remove from saved payees"
                                className={`pr-1.5 ${
                                  isSelected
                                    ? 'text-blue-100 hover:text-white'
                                    : 'text-slate-400 hover:text-red-600'
                                }`}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </span>
                        );
                      })}
                  </div>
                </div>
              )}
              {form.vendor_name.trim() &&
                !vendorSuggestions.some(
                  (s) => s.toLowerCase() === form.vendor_name.trim().toLowerCase()
                ) && (
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-emerald-700">
                    <span>New name — save hote hi next time ke liye list mein add ho jayega.</span>
                    <button
                      type="button"
                      disabled={savingOption}
                      onClick={() => handleSaveCustomOption('vendor_name', form.vendor_name)}
                      className="font-semibold text-[#0B4EA2] hover:underline shrink-0"
                    >
                      + Save Name
                    </button>
                  </div>
                )}
            </div>
          </div>

          <div>
            <label className={labelCls}>Description / Particulars</label>
            <input
              type="text"
              required
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder={
                onlyRationRent
                  ? 'e.g. Monthly site camp ration groceries / accommodation rent'
                  : 'e.g. Diesel for compressor / tempo transport charges'
              }
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Amount (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Mode</label>
              <select
                value={form.payment_mode}
                onChange={(e) => setForm({ ...form, payment_mode: e.target.value })}
                className={inputCls}
              >
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="UPI">UPI</option>
                <option value="Cheque">Cheque</option>
                <option value="Card">Card</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Reference / Tx # (Optional)</label>
              <input
                type="text"
                value={form.reference_number}
                onChange={(e) => setForm({ ...form, reference_number: e.target.value })}
                placeholder="UTR / UPI Ref / Bill #"
                className={inputCls}
              />
            </div>
          </div>

          {!editing && (
            <div>
              <label className={labelCls}>Upload Receipt (PDF, JPG, PNG — Optional)</label>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
                className={inputCls}
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setModalOpen(false);
                setEditing(null);
              }}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button type="submit" disabled={savingExpense} className={primaryBtnCls}>
              <Save className="w-4 h-4" />
              {savingExpense ? 'Saving...' : editing ? 'Update Expense' : 'Save Expense'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title="Delete Expense Record"
        onClose={() => setDeleteTarget(null)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Are you sure you want to permanently delete{' '}
            <span className="font-mono font-semibold">
              {deleteTarget?.voucher_number || `#${deleteTarget?.id}`}
            </span>{' '}
            ({deleteTarget?.category}, {deleteTarget ? formatINR(deleteTarget.amount) : ''})? This action is recorded in
            the Admin audit trail.
          </p>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setDeleteTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDeleteExpense}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md"
            >
              <Trash2 className="w-4 h-4" />
              Delete Expense
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(reverseTarget)}
        title={`Controlled Reversal — ${reverseTarget?.voucher_number || `#${reverseTarget?.id}`}`}
        onClose={() => setReverseTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmReverseExpense} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
            Approved expenses cannot be deleted. Reversing marks this record <strong>Reversed</strong>, excludes it from
            active totals, and preserves the full audit trail.
          </div>
          <div>
            <label className={labelCls}>Mandatory Reversal Reason *</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Explain why this approved expense is being reversed (e.g. duplicate bill entry, wrong site allocation)..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setReverseTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              Confirm Reversal
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={ocrOpen}
        title="Site Expense PDF / Bill OCR Extraction & Preview"
        onClose={() => {
          setOcrOpen(false);
          setOcrResult(null);
        }}
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end bg-slate-50 border border-slate-200 rounded-md p-3.5">
            <div>
              <label className={labelCls}>Site / Location {!isAdmin ? '(Required)' : ''}</label>
              <select
                value={ocrLocationId}
                onChange={(e) => {
                  setOcrLocationId(e.target.value);
                  setOcrContractId('');
                }}
                className={inputCls}
              >
                {isAdmin && <option value="">-- Company General --</option>}
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Work Order {!isAdmin ? '(Required)' : '(Optional)'}</label>
              <select
                value={ocrContractId}
                onChange={(e) => {
                  const cid = e.target.value;
                  setOcrContractId(cid);
                  const matched = contracts.find((c) => String(c.id) === cid);
                  if (matched) setOcrLocationId(String(matched.location_id));
                }}
                className={inputCls}
              >
                {isAdmin ? <option value="">-- Site-Level --</option> : <option value="">Select Assigned Work Order</option>}
                {contracts
                  .filter((c) => !ocrLocationId || c.location_id === Number(ocrLocationId))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={`${primaryBtnCls} cursor-pointer w-full`}>
                <Upload className="w-4 h-4" />
                {ocrExtracting ? 'Extracting Bill Data...' : 'Select Expense PDF / Image / Excel / CSV'}
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.csv,.xlsx,.xls"
                  onChange={handleOcrFileUpload}
                  disabled={ocrExtracting || (!isAdmin && !ocrContractId)}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {ocrResult && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    File: <span className="font-medium text-slate-900">{ocrResult.original_filename}</span> · Engine:{' '}
                    <span className="font-mono">{ocrResult.engine}</span>
                  </span>
                  {onOpenOfficeDocument && /\.(xlsx|xls)$/i.test(ocrResult.original_filename) && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const imported = await apiFetch<{ document: { id: number } }>('/api/office-docs/import-from-file', {
                            method: 'POST',
                            body: { file_id: ocrResult.file_id },
                          });
                          setOcrOpen(false);
                          onOpenOfficeDocument(imported.document.id);
                        } catch (err: unknown) {
                          setError(err instanceof Error ? err.message : 'Unable to open workbook in Online Excel Editor');
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-[11px]"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Edit in Online Excel Editor
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {ocrResult.month_summary.map((m) => (
                    <span
                      key={m.month}
                      className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono text-[11px]"
                    >
                      {m.month}: {m.count} item(s) · {formatINR(m.total_amount)}
                    </span>
                  ))}
                </div>
              </div>

              {ocrResult.warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-md p-2.5 text-xs text-amber-900 space-y-1">
                  {ocrResult.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              )}

              {(() => {
                const q = ocrSearch.trim().toLowerCase();
                const visibleOcrRows = ocrResult.rows.filter((r) => {
                  if (ocrHideCredits && r.tx_type === 'Credit') return false;
                  if (ocrCategoryFilter && r.category !== ocrCategoryFilter) return false;
                  if (q) {
                    const hay = `${r.description} ${r.vendor_name} ${r.category} ${r.reference_number || ''} ${r.expense_date} ${r.amount}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                  }
                  return true;
                });
                const updateOcrRow = (tempId: string, patch: Partial<ExtractedOcrRow>) => {
                  setOcrResult((prev) =>
                    prev
                      ? {
                          ...prev,
                          rows: prev.rows.map((item) => (item.temp_id === tempId ? { ...item, ...patch } : item)),
                        }
                      : prev
                  );
                };
                const selectedCount = ocrResult.rows.filter((r) => r.selected).length;
                const ignoredCount = ocrResult.rows.length - selectedCount;
                const hasCredits = ocrResult.rows.some((r) => r.tx_type === 'Credit');

                return (
                  <>
                    {/* Selective Picker Toolbar */}
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={ocrSearch}
                            onChange={(e) => setOcrSearch(e.target.value)}
                            placeholder="Filter rows (desc, vendor, amount)..."
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white w-52"
                          />
                          <select
                            value={ocrCategoryFilter}
                            onChange={(e) => setOcrCategoryFilter(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="">All Categories</option>
                            {availableCategories.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                          {hasCredits && (
                            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={ocrHideCredits}
                                onChange={(e) => setOcrHideCredits(e.target.checked)}
                              />
                              <span>Hide Credit / Receipt Rows</span>
                            </label>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() =>
                              setOcrResult((prev) =>
                                prev ? { ...prev, rows: prev.rows.map((r) => ({ ...r, selected: false })) } : prev
                              )
                            }
                            className="px-2 py-1 rounded border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 font-medium"
                          >
                            Select None (Pick Manually)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const visibleIds = new Set(
                                visibleOcrRows.filter((r) => !r.is_duplicate && r.tx_type !== 'Credit').map((r) => r.temp_id)
                              );
                              setOcrResult((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      rows: prev.rows.map((r) => (visibleIds.has(r.temp_id) ? { ...r, selected: true } : r)),
                                    }
                                  : prev
                              );
                            }}
                            className="px-2 py-1 rounded border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-900 font-medium"
                          >
                            Select Visible ({visibleOcrRows.filter((r) => !r.is_duplicate && r.tx_type !== 'Credit').length})
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOcrResult((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      rows: prev.rows.map((r) => ({
                                        ...r,
                                        selected: !r.is_duplicate && r.tx_type !== 'Credit',
                                      })),
                                    }
                                  : prev
                              )
                            }
                            className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium"
                          >
                            Select All New
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                          Taking {selectedCount} selected row(s)
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                          Ignoring {ignoredCount} unselected row(s)
                        </span>
                        <span className="text-slate-500">
                          Tick only the rows you want in Site Expenses — unchecked rows will not be imported.
                        </span>
                      </div>
                    </div>

                    <div className="border border-slate-200 rounded-md overflow-x-auto max-h-80 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                          <tr>
                            <th className="py-2 px-2.5 w-8">Take</th>
                            <th className="py-2 px-2.5">Date</th>
                            <th className="py-2 px-2.5">Category</th>
                            <th className="py-2 px-2.5">Vendor</th>
                            <th className="py-2 px-2.5">Description</th>
                            <th className="py-2 px-2.5 text-right">Amount (INR)</th>
                            <th className="py-2 px-2.5">Type / Ref / Stock</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {visibleOcrRows.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-6 text-center text-slate-500">
                                {ocrResult.rows.length === 0
                                  ? 'No rows detected automatically. Click "Add Manual Row" below to transcribe from the uploaded document.'
                                  : 'No rows match the current filter.'}
                              </td>
                            </tr>
                          ) : (
                            visibleOcrRows.map((row) => (
                              <tr
                                key={row.temp_id}
                                className={
                                  !row.selected
                                    ? 'bg-slate-50/60 opacity-65'
                                    : row.is_duplicate
                                    ? 'bg-amber-50/50'
                                    : ''
                                }
                              >
                                <td className="py-2 px-2.5">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(row.selected)}
                                    onChange={(e) => updateOcrRow(row.temp_id, { selected: e.target.checked })}
                                  />
                                </td>
                                <td className="py-2 px-2.5">
                                  <input
                                    type="date"
                                    value={row.expense_date}
                                    onChange={(e) =>
                                      updateOcrRow(row.temp_id, {
                                        expense_date: e.target.value,
                                        expense_month: e.target.value.slice(0, 7),
                                      })
                                    }
                                    className="px-1.5 py-1 border border-slate-300 rounded font-mono text-xs"
                                  />
                                </td>
                                <td className="py-2 px-2.5">
                                  <select
                                    value={row.category}
                                    onChange={(e) => updateOcrRow(row.temp_id, { category: e.target.value })}
                                    className="px-1.5 py-1 border border-slate-300 rounded text-xs bg-white"
                                  >
                                    {availableCategories.map((c) => (
                                      <option key={c} value={c}>
                                        {c}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="py-2 px-2.5">
                                  <input
                                    type="text"
                                    value={row.vendor_name}
                                    onChange={(e) => updateOcrRow(row.temp_id, { vendor_name: e.target.value })}
                                    placeholder="Vendor"
                                    className="px-1.5 py-1 border border-slate-300 rounded text-xs w-28"
                                  />
                                </td>
                                <td className="py-2 px-2.5">
                                  <input
                                    type="text"
                                    value={row.description}
                                    onChange={(e) => updateOcrRow(row.temp_id, { description: e.target.value })}
                                    className="px-1.5 py-1 border border-slate-300 rounded text-xs w-48"
                                  />
                                </td>
                                <td className="py-2 px-2.5 text-right">
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    value={row.amount}
                                    onChange={(e) => updateOcrRow(row.temp_id, { amount: Number(e.target.value) || 0 })}
                                    className="px-1.5 py-1 border border-slate-300 rounded font-mono text-xs text-right w-24"
                                  />
                                </td>
                                <td className="py-2 px-2.5 space-y-1">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${
                                        row.tx_type === 'Credit'
                                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                          : 'bg-slate-100 text-slate-700 border-slate-200'
                                      }`}
                                    >
                                      {row.tx_type || 'Debit'}
                                    </span>
                                    <span className="capitalize text-slate-500">{row.confidence}</span>
                                  </div>
                                  {row.reference_number && (
                                    <div className="text-[10px] font-mono text-slate-500">Ref: {row.reference_number}</div>
                                  )}
                                  {['Materials', 'Scaffolding', 'Painting'].includes(row.category) && (
                                    <label className="inline-flex items-center gap-1 text-[11px] text-[#0B4EA2] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={Boolean(row.post_to_materials)}
                                        onChange={(e) => updateOcrRow(row.temp_id, { post_to_materials: e.target.checked })}
                                      />
                                      Post to Material Stock
                                    </label>
                                  )}
                                  {row.is_duplicate && (
                                    <div className="text-[11px] text-red-700 font-medium">{row.duplicate_reason}</div>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                );
              })()}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() =>
                    setOcrResult({
                      ...ocrResult,
                      rows: [
                        ...ocrResult.rows,
                        {
                          temp_id: `manual-${Date.now()}`,
                          expense_date: TODAY_ISO(),
                          expense_month: CURRENT_MONTH_ISO(),
                          category: 'Other',
                          vendor_name: '',
                          description: '',
                          amount: 0,
                          tx_type: 'Debit',
                          reference_number: '',
                          payment_mode: 'Bank Transfer',
                          voucher_number: '',
                          confidence: 'high',
                          is_duplicate: false,
                          duplicate_reason: '',
                          selected: true,
                          post_to_materials: false,
                        },
                      ],
                    })
                  }
                  className={secondaryBtnCls}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Manual Row
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOcrOpen(false);
                      setOcrResult(null);
                    }}
                    className={secondaryBtnCls}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={ocrCommitting || ocrResult.rows.filter((r) => r.selected).length === 0}
                    onClick={handleCommitOcrRows}
                    className={primaryBtnCls}
                  >
                    <Check className="w-4 h-4" />
                    {ocrCommitting
                      ? 'Posting...'
                      : `Post ${ocrResult.rows.filter((r) => r.selected).length} Validated Row(s)`}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={Boolean(rejectTarget)}
        title={`Reject Expense — ${rejectTarget?.voucher_number || `#${rejectTarget?.id}`}`}
        onClose={() => setRejectTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmRejectExpense} className="space-y-4">
          <div>
            <label className={labelCls}>Rejection Remarks (Optional)</label>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why this expense entry is being rejected..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRejectTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md"
            >
              <X className="w-4 h-4" />
              Confirm Reject
            </button>
          </div>
        </form>
      </Modal>
        </>
      )}

      {canImportCashbook && (
        <CashbookPdfImportModal
          open={cashbookOpen}
          onClose={() => setCashbookOpen(false)}
          user={user}
          locations={locations}
          contracts={contracts}
          expenseCategories={expenseMeta.categories}
          onImported={(msg) => {
            setSuccess(msg);
            setFinanceRefreshKey((k) => k + 1);
            loadAll();
          }}
        />
      )}
    </div>
  );
}

// ==================== BANK STATEMENT UPLOAD & AUTOMATIC EXPENSE DETECTION ====================

interface PreviewBankRow {
  tx_date: string;
  description: string;
  tx_reference?: string;
  debit: number;
  credit: number;
  balance?: number | null;
  amount: number;
  tx_type: 'Debit' | 'Credit';
  suggested_category: string;
  classification_tag?: string;
  confidence: 'high' | 'medium' | 'low';
  is_duplicate: boolean;
  duplicate_reason: string;
  status: 'Pending Approval' | 'Review Required' | 'Excluded Credit';
  fingerprint: string;
  location_id?: string | number;
  contract_id?: string | number;
}

interface SavedBankTx {
  id: number;
  bank_account?: string;
  tx_date: string;
  description: string;
  tx_reference?: string;
  debit: number;
  credit: number;
  balance?: number | null;
  amount: number;
  tx_type: 'Debit' | 'Credit';
  suggested_category: string;
  classification_tag?: string;
  confidence: string;
  is_duplicate: number;
  duplicate_reason: string;
  status: string;
  location_id: number | null;
  location_name: string | null;
  contract_id: number | null;
  work_order_number: string | null;
  original_filename: string;
  expense_id: number | null;
  receipt_id?: number | null;
  matched_entity_type?: string | null;
  matched_entity_id?: number | null;
  reconciled_at?: string | null;
}

interface ReconciliationCandidates {
  expenses: Array<{
    id: number;
    voucher_number: string;
    expense_date: string;
    category: string;
    description: string;
    amount: number;
    location_name: string | null;
  }>;
  payrollRuns: Array<{
    id: number;
    payroll_month: string;
    total_net_payable: number;
    status: string;
    payment_date: string | null;
    payment_reference: string | null;
    location_name: string;
  }>;
  raBills: Array<{
    id: number;
    bill_number: string;
    submission_date: string;
    bill_amount: number;
    approved_amount: number;
    received_amount: number;
    status: string;
    location_name: string;
    work_order_number: string;
  }>;
}

export function BankStatementsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [transactions, setTransactions] = useState<SavedBankTx[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [savingPreview, setSavingPreview] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Reconciliation modal state (Admin)
  const [matchTx, setMatchTx] = useState<SavedBankTx | null>(null);
  const [candidates, setCandidates] = useState<ReconciliationCandidates | null>(null);
  const [matchEntityType, setMatchEntityType] = useState<'expense' | 'payroll_run' | 'ra_bill'>('expense');
  const [matchEntityId, setMatchEntityId] = useState('');
  const [matching, setMatching] = useState(false);

  // Upload options
  const [bankAccount, setBankAccount] = useState('');
  const [defaultLocationId, setDefaultLocationId] = useState('');
  const [defaultContractId, setDefaultContractId] = useState('');

  const [preview, setPreview] = useState<{
    file_id: string;
    original_filename: string;
    file_type: string;
    bank_account?: string;
    location_id?: number | null;
    contract_id?: number | null;
    rows: PreviewBankRow[];
    balance_validation?: {
      opening_balance: number | null;
      closing_balance: number | null;
      expected_closing: number | null;
      difference: number | null;
      balanced: boolean | null;
      note: string;
    };
    stats: {
      total_rows: number;
      debit_rows: number;
      credit_rows: number;
      duplicate_rows: number;
      review_required_rows: number;
      own_transfer_rows?: number;
      debit_total: number;
      credit_total_excluded: number;
    };
  } | null>(null);

  const [rowEdits, setRowEdits] = useState<
    Record<number, { category: string; location_id: string; contract_id: string }>
  >({});

  async function loadAll() {
    setLoading(true);
    try {
      const [bRes, lRes, cRes] = await Promise.all([
        apiFetch<{ transactions: SavedBankTx[] }>('/api/bank-statements'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setTransactions(bRes.transactions || []);
      const locs = lRes.locations || [];
      const cons = cRes.contracts || [];
      setLocations(locs);
      setContracts(cons);
      if (!isAdmin && !defaultContractId && cons.length > 0) {
        setDefaultContractId(String(cons[0].id));
        setDefaultLocationId(String(cons[0].location_id));
      } else if (!isAdmin && !defaultLocationId && locs.length > 0) {
        setDefaultLocationId(String(locs[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load bank statements');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isAdmin && !defaultContractId) {
      setError('Please select an assigned Work Order before uploading a bank statement.');
      e.target.value = '';
      return;
    }
    setError('');
    setSuccess('');
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('statement', file);
      if (bankAccount.trim()) fd.append('bank_account', bankAccount.trim());
      if (defaultLocationId) fd.append('location_id', defaultLocationId);
      if (defaultContractId) fd.append('contract_id', defaultContractId);

      const res = await apiFetch<NonNullable<typeof preview>>('/api/bank-statements/preview', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setPreview(res);
      if (res.rows.length === 0) {
        setError('No date/amount transaction rows could be detected in this file. Ensure standard bank statement columns.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to parse bank statement');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  async function handleCommitPreview() {
    if (!preview || preview.rows.length === 0) return;
    setSavingPreview(true);
    setError('');
    try {
      const res = await apiFetch<{ inserted_count?: number; skipped_duplicates?: number }>('/api/bank-statements/commit', {
        method: 'POST',
        body: {
          file_id: preview.file_id,
          original_filename: preview.original_filename,
          file_type: preview.file_type,
          bank_account: preview.bank_account || bankAccount.trim(),
          location_id: preview.location_id || (defaultLocationId ? Number(defaultLocationId) : null),
          contract_id: preview.contract_id || (defaultContractId ? Number(defaultContractId) : null),
          rows: preview.rows,
        },
      });
      const inserted = res.inserted_count ?? preview.rows.length;
      const skipped = res.skipped_duplicates ?? 0;
      setSuccess(
        `Idempotent import complete: saved ${inserted} new transaction(s)` +
          (skipped > 0 ? ` (${skipped} duplicate row(s) skipped automatically).` : '.') +
          ' Boss Admin can approve debits or reconcile transactions below.'
      );
      setPreview(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save previewed statement');
    } finally {
      setSavingPreview(false);
    }
  }

  async function openReconcileModal(tx: SavedBankTx) {
    setError('');
    setMatchTx(tx);
    setMatchEntityType(tx.tx_type === 'Credit' ? 'ra_bill' : 'expense');
    setMatchEntityId('');
    try {
      const cRes = await apiFetch<ReconciliationCandidates>('/api/bank-statements/reconciliation');
      setCandidates(cRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load reconciliation candidates');
    }
  }

  async function handleConfirmMatch(e: React.FormEvent) {
    e.preventDefault();
    if (!matchTx || !matchEntityId) return;
    setMatching(true);
    setError('');
    try {
      await apiFetch(`/api/bank-statements/transactions/${matchTx.id}/match`, {
        method: 'POST',
        body: { entity_type: matchEntityType, entity_id: Number(matchEntityId) },
      });
      setSuccess(`Reconciled bank transaction #${matchTx.id} to ${matchEntityType.replace('_', ' ')} #${matchEntityId}.`);
      setMatchTx(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed');
    } finally {
      setMatching(false);
    }
  }

  async function handleAllocate(tx: SavedBankTx) {
    setError('');
    const edit = rowEdits[tx.id] || {
      category: tx.suggested_category,
      location_id: tx.location_id ? String(tx.location_id) : '',
      contract_id: tx.contract_id ? String(tx.contract_id) : '',
    };
    try {
      await apiFetch(`/api/bank-statements/transactions/${tx.id}/allocate`, {
        method: 'PATCH',
        body: {
          suggested_category: edit.category || tx.suggested_category,
          location_id: edit.location_id ? Number(edit.location_id) : null,
          contract_id: edit.contract_id ? Number(edit.contract_id) : null,
        },
      });
      setSuccess(`Saved site/category allocation for transaction #${tx.id}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Allocation save failed');
    }
  }

  async function handleAdminAction(tx: SavedBankTx, action: 'approve' | 'reject') {
    setError('');
    const edit = rowEdits[tx.id];
    try {
      await apiFetch(`/api/bank-statements/transactions/${tx.id}`, {
        method: 'PATCH',
        body: {
          action,
          suggested_category: edit?.category || tx.suggested_category,
          location_id: edit?.location_id ? Number(edit.location_id) : tx.location_id,
          contract_id: edit?.contract_id ? Number(edit.contract_id) : tx.contract_id,
        },
      });
      setSuccess(
        action === 'approve'
          ? `Approved debit ${formatINR(tx.amount)} and created verified company expense.`
          : `Rejected bank transaction #${tx.id}.`
      );
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  const filteredTx = transactions.filter((t) => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'Unmatched') {
      return !t.matched_entity_type && !t.expense_id && !t.receipt_id && t.status !== 'Rejected';
    }
    return t.status === statusFilter;
  });

  const pendingDebitSum = transactions
    .filter((t) => t.tx_type === 'Debit' && (t.status === 'Pending Approval' || t.status === 'Review Required'))
    .reduce((s, t) => s + t.amount, 0);
  const reviewReqCount = transactions.filter((t) => t.status === 'Review Required').length;
  const creditExcludedSum = transactions
    .filter((t) => t.tx_type === 'Credit')
    .reduce((s, t) => s + t.amount, 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Bank Statement Upload & Expense Detection"
        subtitle={
          isAdmin
            ? 'Upload PDF, Excel (.xls/.xlsx), or CSV bank statements. Credits are excluded from expenses, duplicates go to Review Required, and Boss Admin approval posts verified expenses.'
            : 'Upload and tag bank statements for your assigned sites. Allocate site, Work Order, and category; Boss Admin performs final financial approval.'
        }
      />

      {/* Upload Context Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-end gap-3">
        <div className="flex-1">
          <label className={labelCls}>Bank Account Label (Optional)</label>
          <input
            type="text"
            value={bankAccount}
            onChange={(e) => setBankAccount(e.target.value)}
            placeholder="e.g. HDFC Current A/C 4412 / SBI Site Account"
            className={inputCls}
          />
        </div>
        <div className="flex-1">
          <label className={labelCls}>
            Default Site / Location {!isAdmin ? '(From Work Order)' : '(Optional)'}
          </label>
          <select
            value={defaultLocationId}
            onChange={(e) => {
              const nextLoc = e.target.value;
              setDefaultLocationId(nextLoc);
              const matched = contracts.find((c) => String(c.location_id) === nextLoc);
              if (!isAdmin) setDefaultContractId(matched ? String(matched.id) : '');
            }}
            className={inputCls}
          >
            {isAdmin && <option value="">-- Company General / Allocate per Row --</option>}
            {!isAdmin && locations.length === 0 && <option value="">No sites assigned</option>}
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex-1">
          <label className={labelCls}>
            Work Order {!isAdmin ? '(Required)' : '(Optional)'}
          </label>
          <select
            value={defaultContractId}
            onChange={(e) => {
              const cid = e.target.value;
              setDefaultContractId(cid);
              const matched = contracts.find((c) => String(c.id) === cid);
              if (matched) setDefaultLocationId(String(matched.location_id));
            }}
            className={inputCls}
          >
            {isAdmin && <option value="">-- Optional Work Order --</option>}
            {!isAdmin && contracts.length === 0 && <option value="">No Work Orders assigned</option>}
            {contracts
              .filter((c) => !defaultLocationId || String(c.location_id) === defaultLocationId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className={`${primaryBtnCls} cursor-pointer w-full lg:w-auto`}>
            <Upload className="w-4 h-4" />
            {uploading ? 'Parsing Statement...' : 'Upload Statement (PDF / Excel / CSV)'}
            <input
              type="file"
              accept=".pdf,.xls,.xlsx,.csv"
              onChange={handleFileSelect}
              disabled={uploading || (!isAdmin && !defaultContractId)}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <StatCell label="Debits Pending Boss Approval" value={formatINR(pendingDebitSum)} tone="warning" />
        <StatCell
          label="Review Required Items"
          value={reviewReqCount}
          subtext="Uncertain category or duplicate flag"
          tone={reviewReqCount > 0 ? 'danger' : 'default'}
        />
        <StatCell
          label="Credits Detected (Excluded)"
          value={formatINR(creditExcludedSum)}
          subtext="Never counted in expense totals"
        />
        <StatCell label="Total Imported Rows" value={transactions.length} />
      </div>

      {/* PREVIEW PANEL BEFORE SAVING */}
      {preview && (
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden">
          <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Statement Preview: {preview.original_filename} ({preview.file_type})
                {preview.bank_account ? ` · ${preview.bank_account}` : ''}
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                {preview.stats.debit_rows} Debits ({formatINR(preview.stats.debit_total)}) ·{' '}
                {preview.stats.credit_rows} Credits Excluded ({formatINR(preview.stats.credit_total_excluded)}) ·{' '}
                {preview.stats.duplicate_rows} Duplicates · {preview.stats.review_required_rows} Review Required
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPreview(null)} className={secondaryBtnCls}>
                Discard Preview
              </button>
              <button
                type="button"
                disabled={savingPreview || preview.rows.length === 0}
                onClick={handleCommitPreview}
                className={primaryBtnCls}
              >
                <Check className="w-4 h-4" />
                {savingPreview ? 'Saving Queue...' : 'Save to Approval Queue'}
              </button>
            </div>
          </div>

          {preview.balance_validation && (
            <div
              className={`px-5 py-2.5 border-b text-xs flex flex-wrap items-center justify-between gap-2 ${
                preview.balance_validation.balanced === true
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : preview.balance_validation.balanced === false
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              <div>
                <strong>Opening / Closing Balance Check:</strong> {preview.balance_validation.note}
              </div>
              {preview.balance_validation.opening_balance !== null &&
                preview.balance_validation.closing_balance !== null && (
                  <div className="font-mono">
                    Open {formatINR(preview.balance_validation.opening_balance)} &rarr; Close{' '}
                    {formatINR(preview.balance_validation.closing_balance)}
                    {preview.balance_validation.difference !== null && preview.balance_validation.difference !== 0
                      ? ` (Diff ${formatINR(preview.balance_validation.difference)})`
                      : ''}
                  </div>
                )}
            </div>
          )}

          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-slate-50 z-10">
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Description, Ref &amp; Tag</th>
                  <th className="py-2.5 px-4 text-right">Debit</th>
                  <th className="py-2.5 px-4 text-right">Credit (Excl.)</th>
                  <th className="py-2.5 px-4">Suggested Category</th>
                  <th className="py-2.5 px-4">Location</th>
                  <th className="py-2.5 px-4">Detection Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {preview.rows.map((row, idx) => (
                  <tr key={idx} className={row.is_duplicate ? 'bg-amber-50/50' : ''}>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">{row.tx_date}</td>
                    <td className="py-2.5 px-4 max-w-xs">
                      <div className="text-slate-900">{row.description}</div>
                      <div className="flex flex-wrap items-center gap-2 mt-0.5">
                        {row.classification_tag && <StatusText status={row.classification_tag} />}
                        {row.tx_reference && (
                          <span className="text-[11px] font-mono text-slate-500">Ref: {row.tx_reference}</span>
                        )}
                      </div>
                      {row.is_duplicate && (
                        <div className="text-red-700 inline-flex items-center gap-1 mt-0.5">
                          <AlertTriangle className="w-3 h-3" />
                          {row.duplicate_reason}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                      {row.debit > 0 ? formatINR(row.debit) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400">
                      {row.credit > 0 ? formatINR(row.credit) : '—'}
                    </td>
                    <td className="py-2.5 px-4">
                      {row.tx_type === 'Debit' ? (
                        <select
                          value={row.suggested_category}
                          onChange={(e) => {
                            const updated = [...preview.rows];
                            updated[idx] = { ...updated[idx], suggested_category: e.target.value };
                            setPreview({ ...preview, rows: updated });
                          }}
                          className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                        >
                          {EXPENSE_CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-slate-400">Excluded</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      <select
                        value={row.location_id ? String(row.location_id) : ''}
                        onChange={(e) => {
                          const updated = [...preview.rows];
                          updated[idx] = { ...updated[idx], location_id: e.target.value };
                          setPreview({ ...preview, rows: updated });
                        }}
                        className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                      >
                        {isAdmin && <option value="">Company General</option>}
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusText status={row.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SAVED APPROVAL QUEUE */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        {['all', 'Pending Approval', 'Review Required', 'Unmatched', 'Approved', 'Rejected', 'Excluded Credit', 'Linked Receipt'].map(
          (st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {st === 'all' ? 'All Transactions' : st}
            </button>
          )
        )}
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading bank transactions...</div>
      ) : filteredTx.length === 0 ? (
        <EmptyState
          title="No bank statement transactions in this view"
          description="Upload a real PDF, Excel, or CSV bank statement above to automatically detect expenses, check duplicates, and allocate transactions to sites."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Date &amp; Account</th>
                <th className="py-3 px-4">Description &amp; Reference</th>
                <th className="py-3 px-4 text-right">Debit (INR)</th>
                <th className="py-3 px-4 text-right">Credit (Excl.)</th>
                <th className="py-3 px-4">Category, Site &amp; WO</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">{isAdmin ? 'Admin Approval' : 'Site Allocation'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredTx.map((tx) => {
                const canAllocate =
                  tx.status !== 'Approved' && tx.status !== 'Linked Receipt' && tx.status !== 'Rejected';
                const canDecide =
                  isAdmin &&
                  tx.tx_type === 'Debit' &&
                  (tx.status === 'Pending Approval' || tx.status === 'Review Required');

                const edit = rowEdits[tx.id] || {
                  category: tx.suggested_category,
                  location_id: tx.location_id ? String(tx.location_id) : '',
                  contract_id: tx.contract_id ? String(tx.contract_id) : '',
                };

                const siteContracts = contracts.filter(
                  (c) => !edit.location_id || c.location_id === Number(edit.location_id)
                );

                return (
                  <tr key={tx.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono text-xs text-slate-900">{tx.tx_date}</div>
                      {tx.bank_account && (
                        <div className="text-[11px] text-slate-500 mt-0.5">{tx.bank_account}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      <div className="text-slate-900 text-xs font-medium">{tx.description}</div>
                      {tx.classification_tag && (
                        <div className="mt-0.5">
                          <StatusText status={tx.classification_tag} />
                        </div>
                      )}
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {tx.original_filename}
                        {tx.tx_reference ? ` · Ref ${tx.tx_reference}` : ''}
                        {tx.balance !== null && tx.balance !== undefined
                          ? ` · Bal ${formatINR(tx.balance)}`
                          : ''}
                      </div>
                      {tx.is_duplicate === 1 && (
                        <div className="text-xs text-red-700 mt-0.5">{tx.duplicate_reason}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {tx.debit > 0 ? formatINR(tx.debit) : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                      {tx.credit > 0 ? formatINR(tx.credit) : '—'}
                    </td>
                    <td className="py-3 px-4">
                      {canAllocate ? (
                        <div className="flex flex-col gap-1 min-w-[160px]">
                          {tx.tx_type === 'Debit' && (
                            <select
                              value={edit.category}
                              onChange={(e) =>
                                setRowEdits((p) => ({ ...p, [tx.id]: { ...edit, category: e.target.value } }))
                              }
                              className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                            >
                              {EXPENSE_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          )}
                          <select
                            value={edit.location_id}
                            onChange={(e) =>
                              setRowEdits((p) => ({
                                ...p,
                                [tx.id]: { ...edit, location_id: e.target.value, contract_id: '' },
                              }))
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                          >
                            {isAdmin && <option value="">Company General</option>}
                            {locations.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                          </select>
                          <select
                            value={edit.contract_id}
                            onChange={(e) =>
                              setRowEdits((p) => ({ ...p, [tx.id]: { ...edit, contract_id: e.target.value } }))
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                          >
                            <option value="">-- Site-Level (No WO) --</option>
                            {siteContracts.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.work_order_number}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <div className="text-xs">
                          <div className="text-slate-800">
                            {tx.tx_type === 'Credit' ? 'Credit' : tx.suggested_category}
                          </div>
                          {tx.location_name && <div className="text-slate-500">{tx.location_name}</div>}
                          {tx.work_order_number && (
                            <div className="font-mono text-slate-400">{tx.work_order_number}</div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={tx.status} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        {canDecide && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleAdminAction(tx, 'approve')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve Expense
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAdminAction(tx, 'reject')}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                        {canAllocate && (
                          <button
                            type="button"
                            onClick={() => handleAllocate(tx)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                          >
                            <Save className="w-3 h-3" />
                            Save Allocation
                          </button>
                        )}
                        {!isAdmin &&
                          tx.tx_type === 'Debit' &&
                          (tx.status === 'Pending Approval' || tx.status === 'Review Required') && (
                            <span className="text-[11px] text-amber-700">Awaiting Admin Approval</span>
                          )}
                        {isAdmin &&
                          !tx.matched_entity_type &&
                          !tx.expense_id &&
                          !tx.receipt_id &&
                          tx.status !== 'Rejected' && (
                            <button
                              type="button"
                              onClick={() => openReconcileModal(tx)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
                            >
                              <Link2 className="w-3 h-3" />
                              {tx.tx_type === 'Credit' ? 'Match RA Bill' : 'Reconcile / Match'}
                            </button>
                          )}
                        {tx.matched_entity_type && tx.matched_entity_id && (
                          <span className="text-xs font-mono text-indigo-700">
                            Reconciled: {tx.matched_entity_type.replace('_', ' ')} #{tx.matched_entity_id}
                          </span>
                        )}
                        {tx.expense_id && !tx.matched_entity_type && (
                          <span className="text-xs font-mono text-emerald-700">Exp #{tx.expense_id}</span>
                        )}
                        {!canAllocate && !canDecide && !tx.expense_id && !tx.matched_entity_type && (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={Boolean(matchTx)}
        title={`Bank Transaction Reconciliation — ${matchTx?.tx_type || ''} ${matchTx ? formatINR(matchTx.amount) : ''}`}
        onClose={() => setMatchTx(null)}
        maxWidth="max-w-lg"
      >
        {matchTx && (
          <form onSubmit={handleConfirmMatch} className="space-y-4">
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
              <div className="font-mono text-slate-500">
                {matchTx.tx_date} · {matchTx.tx_type} · {formatINR(matchTx.amount)}
              </div>
              <div className="font-medium text-slate-900">{matchTx.description}</div>
            </div>

            {matchTx.tx_type === 'Debit' && (
              <div>
                <label className={labelCls}>Match Debit Against</label>
                <select
                  value={matchEntityType}
                  onChange={(e) => {
                    setMatchEntityType(e.target.value as 'expense' | 'payroll_run');
                    setMatchEntityId('');
                  }}
                  className={inputCls}
                >
                  <option value="expense">Existing Approved Expense Voucher</option>
                  <option value="payroll_run">Approved / Paid Monthly Payroll Run</option>
                </select>
              </div>
            )}

            <div>
              <label className={labelCls}>
                {matchEntityType === 'ra_bill'
                  ? 'Select RA Bill to Reconcile Credit Receipt'
                  : matchEntityType === 'payroll_run'
                  ? 'Select Monthly Payroll Run'
                  : 'Select Approved Expense Voucher'}
              </label>
              <select
                required
                value={matchEntityId}
                onChange={(e) => setMatchEntityId(e.target.value)}
                className={inputCls}
              >
                <option value="">-- Select Target Record --</option>
                {matchEntityType === 'expense' &&
                  (candidates?.expenses || []).map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.voucher_number || `#${ex.id}`} · {ex.expense_date} · {formatINR(ex.amount)} · {ex.category} ({ex.location_name || 'General'})
                    </option>
                  ))}
                {matchEntityType === 'payroll_run' &&
                  (candidates?.payrollRuns || []).map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      Run #{pr.id} · {pr.payroll_month} · {pr.location_name} · Net {formatINR(pr.total_net_payable)} ({pr.status})
                    </option>
                  ))}
                {matchEntityType === 'ra_bill' &&
                  (candidates?.raBills || []).map((rb) => (
                    <option key={rb.id} value={rb.id}>
                      {rb.bill_number} · {rb.work_order_number} · {rb.location_name} · Bill {formatINR(rb.bill_amount)} / Recd {formatINR(rb.received_amount)}
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setMatchTx(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={matching || !matchEntityId} className={primaryBtnCls}>
                <Link2 className="w-4 h-4" />
                {matching ? 'Reconciling...' : 'Confirm Reconciliation'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

// ==================== RA BILL MANAGEMENT (ADMIN + ASSIGNED-SITE MANAGERS) ====================

interface RaBillRow {
  id: number;
  contract_id: number;
  work_order_number: string;
  client_name: string;
  location_name: string;
  bill_number: string;
  bill_period?: string;
  submission_date: string;
  payment_due_date?: string;
  actual_payment_date?: string;
  bill_amount: number;
  approved_amount: number;
  received_amount: number;
  outstanding_amount: number;
  measurement_status?: string;
  measurement_ref?: string;
  retention_amount?: number;
  tds_deducted?: number;
  gst_amount?: number;
  net_receivable?: number;
  reversal_reason?: string;
  status: string;
  remarks: string;
  file_id: string | null;
  attachment_name: string | null;
  receipt_count?: number;
}

export function RaBillsModule({ user }: { user: AuthUser }) {
  const { activeContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const [bills, setBills] = useState<RaBillRow[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<RaBillRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RaBillRow | null>(null);
  const [reverseTarget, setReverseTarget] = useState<RaBillRow | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [attachment, setAttachment] = useState<File | null>(null);

  const [form, setForm] = useState({
    contract_id: '',
    bill_number: '',
    bill_period: CURRENT_MONTH_ISO(),
    submission_date: TODAY_ISO(),
    payment_due_date: '',
    actual_payment_date: '',
    bill_amount: '',
    approved_amount: '0',
    received_amount: '0',
    measurement_status: 'In Progress',
    measurement_ref: '',
    retention_amount: '0',
    tds_deducted: '0',
    gst_amount: '0',
    status: 'Submitted',
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [bRes, cRes] = await Promise.all([
        apiFetch<{ bills: RaBillRow[] }>('/api/ra-bills'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setBills(bRes.bills || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load RA bills');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function openCreate() {
    setEditing(null);
    setAttachment(null);
    setForm({
      contract_id: activeContractId || (contracts[0] ? String(contracts[0].id) : ''),
      bill_number: '',
      bill_period: CURRENT_MONTH_ISO(),
      submission_date: TODAY_ISO(),
      payment_due_date: '',
      actual_payment_date: '',
      bill_amount: '',
      approved_amount: '0',
      received_amount: '0',
      measurement_status: 'In Progress',
      measurement_ref: '',
      retention_amount: '0',
      tds_deducted: '0',
      gst_amount: '0',
      status: 'Submitted',
      remarks: '',
    });
    setModalOpen(true);
  }

  function openEdit(b: RaBillRow) {
    setEditing(b);
    setForm({
      contract_id: String(b.contract_id),
      bill_number: b.bill_number,
      bill_period: b.bill_period || '',
      submission_date: b.submission_date,
      payment_due_date: b.payment_due_date || '',
      actual_payment_date: b.actual_payment_date || '',
      bill_amount: String(b.bill_amount),
      approved_amount: String(b.approved_amount),
      received_amount: String(b.received_amount),
      measurement_status: b.measurement_status || 'In Progress',
      measurement_ref: b.measurement_ref || '',
      retention_amount: String(b.retention_amount ?? 0),
      tds_deducted: String(b.tds_deducted ?? 0),
      gst_amount: String(b.gst_amount ?? 0),
      status: b.status,
      remarks: b.remarks || '',
    });
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      if (editing) {
        const clear_fields = computeClearFields(
          editing as unknown as Record<string, unknown>,
          form,
          ['bill_period', 'payment_due_date', 'actual_payment_date', 'measurement_ref', 'remarks']
        );
        const payload = isAdmin
          ? {
              bill_number: form.bill_number,
              bill_period: form.bill_period,
              submission_date: form.submission_date,
              payment_due_date: form.payment_due_date,
              actual_payment_date: form.actual_payment_date,
              bill_amount: form.bill_amount === '' ? editing.bill_amount : Number(form.bill_amount),
              approved_amount: form.approved_amount === '' ? editing.approved_amount : Number(form.approved_amount) || 0,
              received_amount: form.received_amount === '' ? editing.received_amount : Number(form.received_amount) || 0,
              measurement_status: form.measurement_status,
              measurement_ref: form.measurement_ref,
              retention_amount: form.retention_amount === '' ? editing.retention_amount : Number(form.retention_amount) || 0,
              tds_deducted: form.tds_deducted === '' ? editing.tds_deducted : Number(form.tds_deducted) || 0,
              gst_amount: form.gst_amount === '' ? editing.gst_amount : Number(form.gst_amount) || 0,
              status: form.status,
              remarks: form.remarks,
              clear_fields,
            }
          : {
              bill_number: form.bill_number,
              bill_period: form.bill_period,
              submission_date: form.submission_date,
              payment_due_date: form.payment_due_date,
              bill_amount: form.bill_amount === '' ? editing.bill_amount : Number(form.bill_amount),
              measurement_status: form.measurement_status,
              measurement_ref: form.measurement_ref,
              remarks: form.remarks,
              clear_fields,
            };

        await apiFetch(`/api/ra-bills/${editing.id}`, {
          method: 'PUT',
          body: payload,
        });
        setSuccess(`Updated RA Bill ${form.bill_number || editing.bill_number}`);
      } else {
        const fd = new FormData();
        fd.append('contract_id', form.contract_id);
        fd.append('bill_number', form.bill_number);
        fd.append('bill_period', form.bill_period);
        fd.append('submission_date', form.submission_date);
        if (form.payment_due_date) fd.append('payment_due_date', form.payment_due_date);
        if (form.actual_payment_date) fd.append('actual_payment_date', form.actual_payment_date);
        fd.append('bill_amount', form.bill_amount);
        fd.append('measurement_status', form.measurement_status);
        fd.append('measurement_ref', form.measurement_ref);
        fd.append('retention_amount', form.retention_amount || '0');
        fd.append('tds_deducted', form.tds_deducted || '0');
        fd.append('gst_amount', form.gst_amount || '0');
        if (isAdmin) {
          fd.append('approved_amount', form.approved_amount);
          fd.append('received_amount', form.received_amount);
          fd.append('status', form.status);
        } else {
          fd.append('status', 'Submitted');
        }
        fd.append('remarks', form.remarks);
        if (attachment) fd.append('attachment', attachment);
        await apiFetch('/api/ra-bills', { method: 'POST', body: fd, isFormData: true });
        setSuccess(`Submitted RA Bill ${form.bill_number}`);
      }
      setModalOpen(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save RA Bill');
    }
  }

  async function confirmDeleteBill() {
    if (!deleteTarget) return;
    setError('');
    try {
      await apiFetch(`/api/ra-bills/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason: 'Archived via RA Bills confirmation modal' },
      });
      setSuccess(`Archived RA Bill ${deleteTarget.bill_number} (recoverable by Admin)`);
      setDeleteTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete RA Bill');
    }
  }

  async function confirmReverseBill(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    setError('');
    try {
      await apiFetch(`/api/ra-bills/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: { reason: reverseReason.trim() },
      });
      setSuccess(`Controlled reversal recorded for RA Bill ${reverseTarget.bill_number}`);
      setReverseTarget(null);
      setReverseReason('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'RA Bill reversal failed');
    }
  }

  const activeBills = bills.filter((b) => b.status !== 'Reversed');
  const totalBilled = activeBills.reduce((s, b) => s + b.bill_amount, 0);
  const totalApproved = activeBills.reduce((s, b) => s + b.approved_amount, 0);
  const totalReceived = activeBills.reduce((s, b) => s + b.received_amount, 0);
  const totalOutstanding = activeBills.reduce((s, b) => s + b.outstanding_amount, 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="RA Bill Management"
        subtitle={
          isAdmin
            ? 'Track Running Account (RA) bill submissions, client approvals, receipts, and outstanding INR receivables across all sites.'
            : 'Create, edit, submit, and track Running Account (RA) bills for your assigned sites. Admin handles final approvals and payment receipt updates.'
        }
        actions={
          <div className="flex items-center gap-2">
            <ReportExportMenu
              label="Export Report"
              reportLabel="RA Bills & Receivables Register"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `ra-bills-${CURRENT_MONTH_ISO()}`,
                  sheetName: 'RA Bills',
                  title: 'Running Account (RA) Bills & Receivables Report',
                  subtitle: 'Submitted, approved, received, and outstanding INR receivables across work orders',
                  columns: [
                    'RA Bill #',
                    'Work Order',
                    'Client',
                    'Location',
                    'Submission Date',
                    'Measurement Status',
                    'MB Ref',
                    'Bill Amount (INR)',
                    'GST (INR)',
                    'Retention (INR)',
                    'TDS (INR)',
                    'Approved (INR)',
                    'Received (INR)',
                    'Outstanding (INR)',
                    'Status',
                  ],
                  rows: bills.map((b) => [
                    b.bill_number,
                    b.work_order_number,
                    b.client_name,
                    b.location_name,
                    b.submission_date,
                    b.measurement_status || 'In Progress',
                    b.measurement_ref || '',
                    b.bill_amount,
                    b.gst_amount || 0,
                    b.retention_amount || 0,
                    b.tds_deducted || 0,
                    b.approved_amount,
                    b.received_amount,
                    b.outstanding_amount,
                    b.status,
                  ]),
                  pdfColumns: ['RA Bill #', 'Work Order', 'Location', 'Date', 'Billed', 'Approved', 'Received', 'Outstanding', 'Status'],
                  pdfRows: bills.map((b) => [
                    b.bill_number,
                    b.work_order_number,
                    b.location_name,
                    b.submission_date,
                    formatINRPlain(b.bill_amount),
                    formatINRPlain(b.approved_amount),
                    formatINRPlain(b.received_amount),
                    formatINRPlain(b.outstanding_amount),
                    b.status,
                  ]),
                })
              }
            />
            <button type="button" onClick={openCreate} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Submit RA Bill
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell label="Total Submitted" value={formatINR(totalBilled)} />
        <StatCell label="Client Approved" value={formatINR(totalApproved)} />
        <StatCell label="Total Received" value={formatINR(totalReceived)} tone="positive" />
        <StatCell
          label="Outstanding Receivables"
          value={formatINR(totalOutstanding)}
          tone={totalOutstanding > 0 ? 'warning' : 'positive'}
        />
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading RA bills...</div>
      ) : bills.length === 0 ? (
        <EmptyState
          title="No RA bills submitted yet"
          description="Submit Running Account bills against active contracts to monitor approvals, client payments, and outstanding amounts."
          actionLabel="Submit First RA Bill"
          onAction={openCreate}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">RA Bill &amp; Date</th>
                <th className="py-3 px-4">Contract &amp; Client</th>
                <th className="py-3 px-4">Measurement</th>
                <th className="py-3 px-4 text-right">Bill / GST</th>
                <th className="py-3 px-4 text-right">Approved / Ret-TDS</th>
                <th className="py-3 px-4 text-right">Received</th>
                <th className="py-3 px-4 text-right">Outstanding</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {bills.map((b) => {
                const canManagerEdit = !isAdmin && ['Draft', 'Submitted', 'Pending', 'Correction Required'].includes(b.status);
                const isProtected = ['Approved', 'Payment Pending', 'Partially Paid', 'Paid', 'Partially Received', 'Received'].includes(b.status);
                return (
                  <tr key={b.id} className={`hover:bg-slate-50/80 ${b.status === 'Reversed' ? 'opacity-65 bg-slate-50/60' : ''}`}>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-medium text-slate-900">{b.bill_number}</div>
                      <div className="font-mono text-xs text-slate-500">
                        {b.submission_date}
                        {b.bill_period ? ` · ${b.bill_period}` : ''}
                      </div>
                      {b.payment_due_date && (
                        <div className="text-[11px] font-mono text-slate-500">Due {b.payment_due_date}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{b.client_name}</div>
                      <div className="text-xs text-slate-500 font-mono">
                        {b.work_order_number} · {b.location_name}
                      </div>
                      {b.reversal_reason && (
                        <div className="text-[11px] text-red-700 mt-0.5">Reversed: {b.reversal_reason}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={b.measurement_status || 'In Progress'} />
                      {b.measurement_ref && (
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">{b.measurement_ref}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <div>{formatINR(b.bill_amount)}</div>
                      {(b.gst_amount || 0) > 0 && (
                        <div className="text-[11px] text-slate-500">+GST {formatINR(b.gst_amount || 0)}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">
                      <div>{formatINR(b.approved_amount)}</div>
                      {((b.retention_amount || 0) > 0 || (b.tds_deducted || 0) > 0) && (
                        <div className="text-[11px] text-slate-500">
                          Ret {formatINR(b.retention_amount || 0)} · TDS {formatINR(b.tds_deducted || 0)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                      <div>{formatINR(b.received_amount)}</div>
                      {(b.receipt_count || 0) > 0 && (
                        <div className="text-[11px] text-slate-500 font-normal">
                          {b.receipt_count} receipt{b.receipt_count === 1 ? '' : 's'}
                        </div>
                      )}
                      {b.actual_payment_date && (
                        <div className="text-[11px] text-slate-400 font-normal">{b.actual_payment_date}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700 font-medium">
                      {formatINR(b.outstanding_amount)}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={b.status} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      {b.file_id && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadPrivateFile(b.file_id!, b.attachment_name || 'ra-bill', 'view').catch((err) =>
                              setError(err.message)
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                          title="View RA Bill Attachment"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {isAdmin ? (
                        <>
                          {b.status !== 'Reversed' && (
                            <button
                              type="button"
                              onClick={() => openEdit(b)}
                              className="text-xs font-medium text-[#0B4EA2] hover:underline"
                            >
                              Update / Approve
                            </button>
                          )}
                          {isProtected && (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseTarget(b);
                                setReverseReason('');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline"
                              title="Controlled Financial Reversal"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reverse
                            </button>
                          )}
                          {!isProtected && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(b)}
                              className="inline-flex items-center text-xs font-medium text-red-600 hover:underline"
                              title="Delete RA Bill"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      ) : canManagerEdit ? (
                        <button
                          type="button"
                          onClick={() => openEdit(b)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit Bill
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Locked</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={
          editing
            ? isAdmin
              ? `Update / Approve RA Bill ${editing.bill_number}`
              : `Edit Submitted RA Bill ${editing.bill_number}`
            : 'Submit New RA Bill'
        }
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {!editing && (
            <div>
              <label className={labelCls}>Contract / Work Order</label>
              <select
                required
                value={form.contract_id}
                onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Contract --</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>RA Bill Number</label>
              <input
                type="text"
                required
                value={form.bill_number}
                onChange={(e) => setForm({ ...form, bill_number: e.target.value })}
                placeholder="e.g. RA-01/2026"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Submission Date</label>
              <input
                type="date"
                required
                value={form.submission_date}
                onChange={(e) => setForm({ ...form, submission_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Bill Amount (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={form.bill_amount}
                onChange={(e) => setForm({ ...form, bill_amount: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Billing Period (Month/Range)</label>
              <input
                type="text"
                value={form.bill_period}
                onChange={(e) => setForm({ ...form, bill_period: e.target.value })}
                placeholder="e.g. 2026-11"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Payment Due Date</label>
              <input
                type="date"
                value={form.payment_due_date}
                onChange={(e) => setForm({ ...form, payment_due_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Actual Payment Date</label>
              <input
                type="date"
                value={form.actual_payment_date}
                onChange={(e) => setForm({ ...form, actual_payment_date: e.target.value })}
                disabled={!isAdmin}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Measurement Book (MB) Status</label>
              <select
                value={form.measurement_status}
                onChange={(e) => setForm({ ...form, measurement_status: e.target.value })}
                className={inputCls}
              >
                <option value="Not Started">Not Started</option>
                <option value="In Progress">In Progress</option>
                <option value="Verified">Verified</option>
                <option value="Approved">Approved</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Measurement Sheet / MB Reference</label>
              <input
                type="text"
                value={form.measurement_ref}
                onChange={(e) => setForm({ ...form, measurement_ref: e.target.value })}
                placeholder="e.g. MB-IOCL-2026-04 / Sheet #12"
                className={inputCls}
              />
            </div>
          </div>

          {isAdmin ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className={labelCls}>Approved Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.approved_amount}
                    onChange={(e) => setForm({ ...form, approved_amount: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Received Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.received_amount}
                    onChange={(e) => setForm({ ...form, received_amount: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Bill Lifecycle Status</label>
                  <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className={inputCls}>
                    <option value="Draft">Draft</option>
                    <option value="Submitted">Submitted</option>
                    <option value="Under Review">Under Review</option>
                    <option value="Correction Required">Correction Required</option>
                    <option value="Approved">Approved</option>
                    <option value="Payment Pending">Payment Pending</option>
                    <option value="Partially Paid">Partially Paid</option>
                    <option value="Paid">Paid</option>
                    <option value="Pending">Pending</option>
                    <option value="Partially Received">Partially Received</option>
                    <option value="Received">Received</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className={labelCls}>GST Amount (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.gst_amount}
                    onChange={(e) => setForm({ ...form, gst_amount: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Retention / SD Held (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.retention_amount}
                    onChange={(e) => setForm({ ...form, retention_amount: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>TDS Deducted (INR)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.tds_deducted}
                    onChange={(e) => setForm({ ...form, tds_deducted: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-xs text-slate-600">
              Staff submission policy: RA Bills are created in <span className="font-semibold">Submitted</span> status.
              Only Boss Admin can approve billed amounts, record retention/TDS/received payments, or reverse RA bills.
            </div>
          )}

          {!editing && (
            <div>
              <label className={labelCls}>RA Bill Copy (PDF / Excel / Image — Optional)</label>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.xls,.xlsx"
                onChange={(e) => setAttachment(e.target.files?.[0] || null)}
                className={inputCls}
              />
            </div>
          )}

          <div>
            <label className={labelCls}>Remarks</label>
            <textarea
              rows={2}
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Save Changes' : 'Submit RA Bill'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title="Delete RA Bill"
        onClose={() => setDeleteTarget(null)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Delete RA Bill <span className="font-mono font-semibold">{deleteTarget?.bill_number}</span> (
            {deleteTarget ? formatINR(deleteTarget.bill_amount) : ''})? This action cannot be undone and is recorded in
            the Admin audit log.
          </p>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setDeleteTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDeleteBill}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md"
            >
              <Trash2 className="w-4 h-4" />
              Delete RA Bill
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(reverseTarget)}
        title={`Controlled Reversal — RA Bill ${reverseTarget?.bill_number || ''}`}
        onClose={() => setReverseTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmReverseBill} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
            Approved or received RA Bills cannot be deleted. Reversing marks this bill <strong>Reversed</strong>, excludes
            it from active billing totals, and preserves the complete audit trail.
          </div>
          <div>
            <label className={labelCls}>Mandatory Reversal Reason *</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Explain why this RA Bill is being reversed (e.g. client revision requested, superseded by revised RA bill)..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setReverseTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              Confirm Reversal
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
