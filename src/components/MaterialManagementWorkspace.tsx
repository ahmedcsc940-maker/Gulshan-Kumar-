import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, isSupervisorUser, type AuthUser } from '../lib/api';
import { exportStructuredReport, formatINR, formatINRPlain, TODAY_ISO } from '../lib/exportUtils';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import {
  FileInputWithRemove,
  InlineAlert,
  Modal,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';
import { MaterialApplicationGenerator } from './MaterialApplicationGenerator';

export const STANDARD_MATERIAL_CATEGORIES = [
  'PAINTING MATERIAL',
  'SCAFFOLDING MATERIAL',
  'SAFETY ITEMS',
  'SURFACE PREPARATION ITEMS',
  'OTHER MATERIALS',
] as const;

const UNIT_OPTIONS = [
  'Litre',
  'KG',
  'Piece',
  'Nos',
  'Drum',
  'Bag',
  'Box',
  'Set',
  'Pair',
  'Metre',
  'Sqm',
  'MT',
  'Roll',
  'Bundle',
];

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

interface CategoryRecord {
  id: number;
  name: string;
  description: string;
  is_default: number;
}

interface ExistingMaterialOption {
  id: number;
  material_name: string;
  material_code: string;
  category: string;
  description?: string;
  default_rate?: number;
  is_returnable?: number;
  location_id: number;
  location_name: string;
  contract_id?: number | null;
  available_stock: number;
  unit: string;
}

interface EntryLine {
  row_id: string;
  material_item_id: number | null;
  category: string;
  material_name: string;
  material_code: string;
  description: string;
  quantity: string;
  unit: string;
  rate: string;
  remarks: string;
}

interface ReturnableItemRow {
  material_item_id: number;
  material_name: string;
  material_code: string;
  category: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  unit: string;
  issued_qty: number;
  returned_qty: number;
  outstanding_qty: number;
  last_issue_date: string;
  expected_return_date: string;
  issued_to_name: string;
  last_challan: string;
  last_vehicle: string;
  overdue_days: number;
  return_status: 'Overdue' | 'Pending Return' | 'Partially Returned' | 'Returned';
}

interface ReportRow {
  group_key: string;
  label: string;
  sublabel: string;
  opening_stock: number;
  received_qty: number;
  issued_qty: number;
  returned_qty: number;
  closing_stock: number;
  unit: string;
  rate: number;
  amount: number;
  item_count?: number;
  tx_count?: number;
}

interface TransactionHistoryRow {
  id: number;
  material_item_id: number;
  material_name: string;
  material_code: string;
  category: string;
  item_description: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  transaction_type: string;
  return_type: string;
  movement_direction: string;
  vehicle_number: string;
  expected_return_date: string;
  issued_to_name: string;
  batch_ref: string;
  quantity: number;
  unit: string;
  unit_rate: number;
  amount: number;
  supplier_name: string;
  invoice_number: string;
  transaction_date: string;
  proof_file_id: string | null;
  proof_file_name: string | null;
  remarks: string;
  approval_status: string;
  created_by_name: string | null;
  created_at: string;
}

function makeLineId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `ln-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeRequestNonce(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `matbatch-${crypto.randomUUID()}`
    : `matbatch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createBlankLine(defaultCategory = 'PAINTING MATERIAL'): EntryLine {
  return {
    row_id: makeLineId(),
    material_item_id: null,
    category: defaultCategory,
    material_name: '',
    material_code: '',
    description: '',
    quantity: '',
    unit: 'Nos',
    rate: '',
    remarks: '',
  };
}

export function MaterialManagementWorkspace({
  user,
  isAdmin,
  locations,
  contracts,
  refreshKey = 0,
  onSaved,
}: {
  user: AuthUser;
  isAdmin: boolean;
  locations: LocOpt[];
  contracts: ConOpt[];
  refreshKey?: number;
  onSaved?: () => void;
}) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const isSupervisor = isSupervisorUser(user);
  const canManageCategories = isAdmin || !isSupervisor;

  const [activeTab, setActiveTab] = useState<'application' | 'entry' | 'returnables' | 'reports' | 'history'>('application');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [warning, setWarning] = useState('');

  // Shared metadata (categories & existing materials for autocomplete)
  const [categories, setCategories] = useState<string[]>([...STANDARD_MATERIAL_CATEGORIES]);
  const [categoryDetails, setCategoryDetails] = useState<CategoryRecord[]>([]);
  const [existingItems, setExistingItems] = useState<ExistingMaterialOption[]>([]);

  // Add Category Modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [catError, setCatError] = useState('');

  // ---------------- TAB 1: MULTI-LINE ENTRY STATE ----------------
  const [returnType, setReturnType] = useState<'NON-RETURNABLE' | 'RETURNABLE'>('NON-RETURNABLE');
  const [movementDirection, setMovementDirection] = useState<'MATERIAL IN' | 'MATERIAL OUT' | 'RETURN' | 'ADJUSTMENT'>(
    isSupervisor ? 'MATERIAL OUT' : 'MATERIAL IN'
  );
  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [entryDate, setEntryDate] = useState(TODAY_ISO());
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [issuedToName, setIssuedToName] = useState('');
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [headerRemarks, setHeaderRemarks] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [lines, setLines] = useState<EntryLine[]>([createBlankLine('PAINTING MATERIAL')]);
  const [requestNonce, setRequestNonce] = useState(makeRequestNonce);
  const [requiresNegOverride, setRequiresNegOverride] = useState(false);
  const [allowNegOverride, setAllowNegOverride] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);

  // ---------------- TAB 2: RETURNABLES STATE ----------------
  const [retLoading, setRetLoading] = useState(false);
  const [retItems, setRetItems] = useState<ReturnableItemRow[]>([]);
  const [retSummary, setRetSummary] = useState({
    total_returnable_items: 0,
    outstanding_count: 0,
    overdue_count: 0,
    fully_returned_count: 0,
  });
  const [retLocFilter, setRetLocFilter] = useState('');
  const [retCatFilter, setRetCatFilter] = useState('All');
  const [retSearch, setRetSearch] = useState('');

  // ---------------- TAB 3: REPORTS STATE ----------------
  const [reportGroupBy, setReportGroupBy] = useState<'category' | 'site' | 'date' | 'material'>('category');
  const [reportRows, setReportRows] = useState<ReportRow[]>([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [repLocFilter, setRepLocFilter] = useState('');
  const [repCatFilter, setRepCatFilter] = useState('All');
  const [repReturnFilter, setRepReturnFilter] = useState('');
  const [repDateFrom, setRepDateFrom] = useState('');
  const [repDateTo, setRepDateTo] = useState('');
  const [repSearch, setRepSearch] = useState('');

  // ---------------- TAB 4: TRANSACTION HISTORY STATE ----------------
  const [txLoading, setTxLoading] = useState(false);
  const [txRows, setTxRows] = useState<TransactionHistoryRow[]>([]);
  const [txLocFilter, setTxLocFilter] = useState('');
  const [txCatFilter, setTxCatFilter] = useState('All');
  const [txReturnFilter, setTxReturnFilter] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState('All');
  const [txDateFrom, setTxDateFrom] = useState('');
  const [txDateTo, setTxDateTo] = useState('');
  const [txSearch, setTxSearch] = useState('');

  // Sync default location & contract
  useEffect(() => {
    if (!locationId) {
      if (activeContract) {
        setLocationId(String(activeContract.location_id));
        setContractId(String(activeContract.id));
      } else if (!isAdmin && contracts[0]) {
        setLocationId(String(contracts[0].location_id));
        setContractId(String(contracts[0].id));
      } else if (locations[0]) {
        setLocationId(String(locations[0].id));
      }
    }
  }, [activeContract, activeContractId, contracts, isAdmin, locationId, locations]);

  const loadMasterData = useCallback(async () => {
    try {
      const [catRes, ovRes] = await Promise.all([
        apiFetch<{ categories: CategoryRecord[]; all_category_names: string[] }>('/api/material-stock/categories'),
        apiFetch<{ items: ExistingMaterialOption[] }>('/api/material-stock/overview'),
      ]);
      if (catRes?.all_category_names?.length) {
        setCategories(Array.from(new Set([...STANDARD_MATERIAL_CATEGORIES, ...catRes.all_category_names])));
      }
      setCategoryDetails(catRes?.categories || []);
      setExistingItems(ovRes?.items || []);
    } catch {
      // keep defaults silently
    }
  }, []);

  const loadReturnables = useCallback(async () => {
    setRetLoading(true);
    try {
      const qs = new URLSearchParams();
      if (retLocFilter) qs.set('location_id', retLocFilter);
      if (retCatFilter && retCatFilter !== 'All') qs.set('category', retCatFilter);
      const res = await apiFetch<{
        items: ReturnableItemRow[];
        summary: {
          total_returnable_items: number;
          outstanding_count: number;
          overdue_count: number;
          fully_returned_count: number;
        };
      }>(`/api/material-stock/returnables?${qs.toString()}`);
      setRetItems(res.items || []);
      if (res.summary) setRetSummary(res.summary);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load returnable material tracking');
    } finally {
      setRetLoading(false);
    }
  }, [retLocFilter, retCatFilter]);

  const loadReports = useCallback(async () => {
    setReportLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set('group_by', reportGroupBy);
      if (repLocFilter) qs.set('location_id', repLocFilter);
      if (repCatFilter && repCatFilter !== 'All') qs.set('category', repCatFilter);
      if (repReturnFilter) qs.set('return_type', repReturnFilter);
      if (repDateFrom) qs.set('date_from', repDateFrom);
      if (repDateTo) qs.set('date_to', repDateTo);
      if (repSearch.trim()) qs.set('search', repSearch.trim());
      const res = await apiFetch<{ rows: ReportRow[] }>(`/api/material-stock/reports?${qs.toString()}`);
      setReportRows(res.rows || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load material report');
    } finally {
      setReportLoading(false);
    }
  }, [reportGroupBy, repLocFilter, repCatFilter, repReturnFilter, repDateFrom, repDateTo, repSearch]);

  const loadHistory = useCallback(async () => {
    setTxLoading(true);
    try {
      const qs = new URLSearchParams();
      if (txLocFilter) qs.set('location_id', txLocFilter);
      if (txCatFilter && txCatFilter !== 'All') qs.set('category', txCatFilter);
      if (txReturnFilter) qs.set('return_type', txReturnFilter);
      if (txTypeFilter && txTypeFilter !== 'All') qs.set('transaction_type', txTypeFilter);
      if (txDateFrom) qs.set('date_from', txDateFrom);
      if (txDateTo) qs.set('date_to', txDateTo);
      if (txSearch.trim()) qs.set('search', txSearch.trim());
      const res = await apiFetch<{ transactions: TransactionHistoryRow[] }>(
        `/api/material-stock/transactions?${qs.toString()}`
      );
      setTxRows(res.transactions || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load transaction history');
    } finally {
      setTxLoading(false);
    }
  }, [txLocFilter, txCatFilter, txReturnFilter, txTypeFilter, txDateFrom, txDateTo, txSearch]);

  useEffect(() => {
    void loadMasterData();
    void loadReturnables();
  }, [loadMasterData, loadReturnables, refreshKey]);

  useEffect(() => {
    if (activeTab === 'reports') void loadReports();
  }, [activeTab, loadReports, refreshKey]);

  useEffect(() => {
    if (activeTab === 'history') void loadHistory();
  }, [activeTab, loadHistory, refreshKey]);

  // Filtered work orders for selected site
  const filteredContracts = useMemo(
    () => contracts.filter((c) => !locationId || c.location_id === Number(locationId)),
    [contracts, locationId]
  );

  // Deduplicated autocomplete catalog prioritizing current site
  const autocompleteMaterials = useMemo(() => {
    const locNum = Number(locationId) || 0;
    const sorted = [...existingItems].sort((a, b) => {
      const aMatch = a.location_id === locNum ? 0 : 1;
      const bMatch = b.location_id === locNum ? 0 : 1;
      return aMatch - bMatch || a.material_name.localeCompare(b.material_name);
    });
    const seen = new Set<string>();
    const unique: ExistingMaterialOption[] = [];
    for (const item of sorted) {
      const key = `${item.material_name.toLowerCase()}|${item.location_id === locNum ? 'site' : 'other'}`;
      if (!seen.has(item.material_name.toLowerCase())) {
        seen.add(item.material_name.toLowerCase());
        unique.push(item);
      } else if (key.endsWith('|site')) {
        // prefer site-specific row
      }
    }
    return unique;
  }, [existingItems, locationId]);

  const entryTotals = useMemo(() => {
    let totalQty = 0;
    let totalAmount = 0;
    for (const ln of lines) {
      const q = Number(ln.quantity) || 0;
      const r = Number(ln.rate) || 0;
      totalQty += Math.abs(q);
      totalAmount += Math.abs(q) * Math.max(0, r);
    }
    return {
      lineCount: lines.length,
      totalQty: Math.round(totalQty * 1000) / 1000,
      totalAmount: Math.round(totalAmount * 100) / 100,
    };
  }, [lines]);

  function updateLine(rowId: string, patch: Partial<EntryLine>) {
    setLines((prev) => prev.map((ln) => (ln.row_id === rowId ? { ...ln, ...patch } : ln)));
  }

  function handleMaterialNameChange(rowId: string, value: string) {
    const locNum = Number(locationId) || 0;
    const exactMatch =
      existingItems.find(
        (m) => m.location_id === locNum && m.material_name.toLowerCase() === value.trim().toLowerCase()
      ) ||
      existingItems.find((m) => m.material_name.toLowerCase() === value.trim().toLowerCase());

    if (exactMatch) {
      updateLine(rowId, {
        material_name: value,
        material_item_id: exactMatch.location_id === locNum ? exactMatch.id : null,
        material_code: exactMatch.material_code || '',
        category: exactMatch.category || 'OTHER MATERIALS',
        description: exactMatch.description || '',
        unit: exactMatch.unit || 'Nos',
        rate: exactMatch.default_rate && exactMatch.default_rate > 0 ? String(exactMatch.default_rate) : '',
      });
    } else {
      updateLine(rowId, { material_name: value, material_item_id: null });
    }
  }

  function addLine() {
    const lastCat = lines[lines.length - 1]?.category || 'PAINTING MATERIAL';
    setLines((prev) => [...prev, createBlankLine(lastCat)]);
  }

  function removeLine(rowId: string) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.row_id !== rowId)));
  }

  async function handleSaveBatchEntry(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setWarning('');

    if (!locationId) {
      setError('Please select a Site / Location.');
      return;
    }
    if (!isAdmin && !contractId) {
      setError('Please select one of your assigned Work Orders.');
      return;
    }
    const validLines = lines.filter((l) => l.material_name.trim().length >= 2 && Number(l.quantity) !== 0);
    if (validLines.length === 0) {
      setError('Enter at least one material line with Material Name and valid Quantity.');
      return;
    }

    setSavingEntry(true);
    try {
      const fd = new FormData();
      fd.append('location_id', locationId);
      if (contractId) fd.append('contract_id', contractId);
      fd.append('return_type', returnType);
      fd.append('movement_direction', movementDirection);
      fd.append('entry_date', entryDate);
      fd.append('supplier_name', supplierName.trim());
      fd.append('invoice_number', invoiceNumber.trim());
      fd.append('vehicle_number', vehicleNumber.trim().toUpperCase());
      fd.append('issued_to_name', issuedToName.trim());
      if (returnType === 'RETURNABLE' && movementDirection === 'MATERIAL OUT' && expectedReturnDate) {
        fd.append('expected_return_date', expectedReturnDate);
      }
      fd.append('remarks', headerRemarks.trim());
      fd.append('request_id', requestNonce);
      if (allowNegOverride) fd.append('allow_negative_override', 'true');
      if (proofFile) fd.append('proof_file', proofFile);

      const serializedLines = validLines.map((ln) => {
        const qtyNum = Number(ln.quantity) || 0;
        const rateNum = Math.max(0, Number(ln.rate) || 0);
        return {
          material_item_id: ln.material_item_id,
          category: ln.category || 'OTHER MATERIALS',
          material_name: ln.material_name.trim(),
          material_code: ln.material_code.trim().toUpperCase(),
          description: ln.description.trim(),
          quantity: qtyNum,
          unit: ln.unit || 'Nos',
          rate: rateNum,
          amount: Math.round(Math.abs(qtyNum) * rateNum * 100) / 100,
          remarks: ln.remarks.trim(),
        };
      });
      fd.append('items', JSON.stringify(serializedLines));

      const res = await apiFetch<{
        ok: boolean;
        idempotent_replay?: boolean;
        batch_ref: string;
        lines_saved: number;
        total_amount: number;
        warnings?: string[];
      }>('/api/material-stock/batch-entry', {
        method: 'POST',
        body: fd,
      });

      setRequiresNegOverride(false);
      setAllowNegOverride(false);
      setRequestNonce(makeRequestNonce());
      setProofFile(null);
      setSupplierName('');
      setInvoiceNumber('');
      setVehicleNumber('');
      setIssuedToName('');
      setExpectedReturnDate('');
      setHeaderRemarks('');
      setLines([createBlankLine(lines[0]?.category || 'PAINTING MATERIAL')]);

      if (res.idempotent_replay) {
        setSuccess(`Entry already saved under voucher ${res.batch_ref} (duplicate prevented).`);
      } else {
        setSuccess(
          `Saved ${res.lines_saved} material line(s) [${movementDirection} · ${returnType}] under voucher ${res.batch_ref}${
            res.total_amount > 0 ? ` — Total ${formatINR(res.total_amount)}` : ''
          }.`
        );
      }
      if (res.warnings && res.warnings.length > 0) {
        setWarning(`Stock Alert: ${res.warnings.join(' · ')}`);
      }

      await Promise.all([loadMasterData(), loadReturnables()]);
      onSaved?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save material entry';
      setError(msg);
      if (msg.toLowerCase().includes('negative') && isAdmin) {
        setRequiresNegOverride(true);
      }
    } finally {
      setSavingEntry(false);
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    setCatError('');
    if (newCatName.trim().length < 2) {
      setCatError('Category name must be at least 2 characters.');
      return;
    }
    setCatBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; category: CategoryRecord }>('/api/material-stock/categories', {
        method: 'POST',
        body: { name: newCatName.trim(), description: newCatDesc.trim() },
      });
      setSuccess(`Category "${res.category?.name || newCatName.trim().toUpperCase()}" added and saved.`);
      setNewCatName('');
      setNewCatDesc('');
      setCatModalOpen(false);
      await loadMasterData();
    } catch (err: unknown) {
      setCatError(err instanceof Error ? err.message : 'Failed to add category');
    } finally {
      setCatBusy(false);
    }
  }

  function handleQuickRecordReturn(row: ReturnableItemRow) {
    setActiveTab('entry');
    setReturnType('RETURNABLE');
    setMovementDirection('RETURN');
    setLocationId(String(row.location_id));
    setContractId(row.contract_id ? String(row.contract_id) : '');
    setEntryDate(TODAY_ISO());
    setIssuedToName(row.issued_to_name || '');
    setInvoiceNumber(row.last_challan || '');
    setVehicleNumber(row.last_vehicle || '');
    setHeaderRemarks(`Return against issued returnable item (${row.material_code})`);
    setLines([
      {
        row_id: makeLineId(),
        material_item_id: row.material_item_id,
        category: row.category || 'OTHER MATERIALS',
        material_name: row.material_name,
        material_code: row.material_code,
        description: '',
        quantity: String(row.outstanding_qty),
        unit: row.unit || 'Nos',
        rate: '',
        remarks: `Outstanding returnable balance: ${row.outstanding_qty} ${row.unit}`,
      },
    ]);
    setRequestNonce(makeRequestNonce());
    setError('');
    setSuccess(`Pre-filled RETURN voucher for ${row.material_name} (${row.outstanding_qty} ${row.unit}). Verify and click Save Material Entry.`);
  }

  const filteredReturnables = useMemo(() => {
    const q = retSearch.trim().toLowerCase();
    if (!q) return retItems;
    return retItems.filter(
      (r) =>
        r.material_name.toLowerCase().includes(q) ||
        r.material_code.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        r.location_name.toLowerCase().includes(q) ||
        r.issued_to_name.toLowerCase().includes(q) ||
        r.last_challan.toLowerCase().includes(q)
    );
  }, [retItems, retSearch]);

  const overdueReturnables = useMemo(
    () => retItems.filter((r) => r.return_status === 'Overdue'),
    [retItems]
  );

  // ---------------- EXPORT HANDLERS ----------------

  async function handleExportReturnables(format: 'excel' | 'pdf') {
    await exportStructuredReport({
      format,
      filenameBase: `gk-cms-returnable-materials-${TODAY_ISO()}`,
      sheetName: 'Returnables',
      title: 'Returnable Material Tracking & Overdue Report',
      subtitle: `Generated ${TODAY_ISO()} · Total: ${filteredReturnables.length} · Overdue: ${retSummary.overdue_count}`,
      columns: [
        'Item Code',
        'Material Name',
        'Category',
        'Site / Location',
        'Work Order',
        'Issued To',
        'Challan No.',
        'Vehicle No.',
        'Issued Qty',
        'Returned Qty',
        'Outstanding Qty',
        'Unit',
        'Expected Return Date',
        'Status',
      ],
      rows: filteredReturnables.map((r) => [
        r.material_code,
        r.material_name,
        r.category,
        r.location_name,
        r.work_order_number || '-',
        r.issued_to_name || '-',
        r.last_challan || '-',
        r.last_vehicle || '-',
        r.issued_qty,
        r.returned_qty,
        r.outstanding_qty,
        r.unit,
        r.expected_return_date || '-',
        r.overdue_days > 0 ? `Overdue (${r.overdue_days}d)` : r.return_status,
      ]),
    });
  }

  async function handleExportReport(format: 'excel' | 'pdf') {
    const labelMap = {
      category: 'Category-Wise Material Stock Report',
      site: 'Site-Wise Material Stock Report',
      date: 'Date-Wise Material Movement Report',
      material: 'Material-Wise Stock Valuation Report',
    };
    await exportStructuredReport({
      format,
      filenameBase: `gk-cms-material-report-${reportGroupBy}-${TODAY_ISO()}`,
      sheetName: `${reportGroupBy.toUpperCase()} Report`,
      title: labelMap[reportGroupBy],
      subtitle: `Generated ${TODAY_ISO()}${repDateFrom || repDateTo ? ` · Period: ${repDateFrom || 'Start'} to ${repDateTo || 'Today'}` : ''}${repCatFilter !== 'All' ? ` · Category: ${repCatFilter}` : ''}`,
      columns: [
        reportGroupBy === 'date' ? 'Date' : reportGroupBy === 'site' ? 'Site / Location' : reportGroupBy === 'material' ? 'Material (Code)' : 'Material Category',
        'Details',
        'Opening Stock',
        'Received Qty',
        'Issued Qty',
        'Returned Qty',
        'Closing Stock',
        'Unit',
        'Rate (INR)',
        'Amount (INR)',
      ],
      rows: reportRows.map((r) => [
        r.label,
        r.sublabel,
        r.opening_stock,
        r.received_qty,
        r.issued_qty,
        r.returned_qty,
        r.closing_stock,
        r.unit,
        formatINRPlain(r.rate),
        formatINRPlain(r.amount),
      ]),
    });
  }

  async function handleExportHistory(format: 'excel' | 'pdf') {
    await exportStructuredReport({
      format,
      filenameBase: `gk-cms-material-history-${TODAY_ISO()}`,
      sheetName: 'Transaction History',
      title: 'Material Inward / Outward & Returnable Transaction History',
      subtitle: `Generated ${TODAY_ISO()} · Transactions: ${txRows.length}`,
      columns: [
        'Date',
        'Voucher Ref',
        'Direction',
        'Return Type',
        'Category',
        'Item Code',
        'Material Name',
        'Site / Location',
        'Work Order',
        'Qty',
        'Unit',
        'Rate (INR)',
        'Amount (INR)',
        'Supplier / Issued To',
        'Invoice / Challan',
        'Vehicle No.',
        'Entered By',
        'Remarks',
      ],
      rows: txRows.map((t) => [
        t.transaction_date,
        t.batch_ref || `TX-${t.id}`,
        t.movement_direction || t.transaction_type,
        t.return_type || 'NON-RETURNABLE',
        t.category,
        t.material_code,
        t.material_name,
        t.location_name,
        t.work_order_number || '-',
        t.quantity,
        t.unit,
        formatINRPlain(t.unit_rate),
        formatINRPlain(t.amount),
        t.issued_to_name || t.supplier_name || '-',
        t.invoice_number || '-',
        t.vehicle_number || '-',
        t.created_by_name || '-',
        t.remarks || '',
      ]),
    });
  }

  const reportTotalAmount = useMemo(
    () => Math.round(reportRows.reduce((acc, r) => acc + Number(r.amount || 0), 0) * 100) / 100,
    [reportRows]
  );

  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-xs overflow-hidden">
      {/* Workspace Header + Tabs */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#0B4EA2]" />
            <h3 className="text-sm font-bold text-slate-900 tracking-tight">
              Material Entry, Returnable Tracking &amp; Categorized Reports
            </h3>
            {retSummary.overdue_count > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('returnables')}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded bg-red-100 text-red-800 border border-red-300 hover:bg-red-200"
              >
                <AlertTriangle className="w-3 h-3" />
                {retSummary.overdue_count} Overdue Return{retSummary.overdue_count > 1 ? 's' : ''}
              </button>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Categories: Painting, Scaffolding, Safety Items, Surface Preparation &amp; Other Materials · Multi-line Inward/Outward &amp; Returnable vouchers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          {canManageCategories && (
            <button
              type="button"
              onClick={() => {
                setCatError('');
                setCatModalOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Category
            </button>
          )}
          <div className="inline-flex flex-wrap bg-slate-200/70 p-0.5 rounded-md border border-slate-300/70">
            {[
              { id: 'application' as const, label: 'A4 Application Generator', icon: FileText },
              { id: 'entry' as const, label: 'Material Entry', icon: ArrowDownToLine },
              {
                id: 'returnables' as const,
                label: `Returnables${retSummary.outstanding_count > 0 ? ` (${retSummary.outstanding_count})` : ''}`,
                icon: RotateCcw,
              },
              { id: 'reports' as const, label: 'Reports', icon: BarChart3 },
              { id: 'history' as const, label: 'Transaction History', icon: History },
            ].map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded transition-colors ${
                    active ? 'bg-[#0B4EA2] text-white shadow-xs' : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="whitespace-nowrap">{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="p-4 sm:p-5 space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
        {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}
        {warning && (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>{warning}</span>
            </div>
            <button type="button" onClick={() => setWarning('')} className="text-amber-800 hover:underline font-medium">
              Dismiss
            </button>
          </div>
        )}

        {/* ==================== TAB 0: COMPLETE A4 MATERIAL APPLICATION GENERATOR ==================== */}
        {activeTab === 'application' && (
          <MaterialApplicationGenerator
            user={user}
            isAdmin={isAdmin}
            locations={locations}
            contracts={contracts}
            categories={categories}
            existingMaterials={existingItems}
            onCategoriesOrMaterialsChanged={() => {
              void loadMasterData();
              onSaved?.();
            }}
          />
        )}

        {/* Overdue Return Alert Banner visible on Entry/Returnables tabs */}
        {overdueReturnables.length > 0 && (activeTab === 'entry' || activeTab === 'returnables') && (
          <div className="p-3 rounded-md bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-start gap-2 text-red-900">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Overdue Returnable Material Alert ({overdueReturnables.length}): </span>
                {overdueReturnables
                  .slice(0, 3)
                  .map(
                    (o) =>
                      `${o.material_name} (${o.location_name}: ${o.outstanding_qty} ${o.unit}, overdue ${o.overdue_days}d)`
                  )
                  .join(' · ')}
              </div>
            </div>
            {activeTab !== 'returnables' && (
              <button
                type="button"
                onClick={() => setActiveTab('returnables')}
                className="text-xs font-semibold text-red-700 hover:underline shrink-0"
              >
                View Returnables →
              </button>
            )}
          </div>
        )}

        {/* ==================== TAB 1: MULTI-LINE MATERIAL ENTRY ==================== */}
        {activeTab === 'entry' && (
          <form onSubmit={handleSaveBatchEntry} className="space-y-4">
            {/* Returnable / Non-Returnable + Material In / Out selector bar */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3.5 rounded-md bg-slate-50 border border-slate-200">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  1. Material Classification
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(['NON-RETURNABLE', 'RETURNABLE'] as const).map((rt) => {
                    const active = returnType === rt;
                    return (
                      <button
                        key={rt}
                        type="button"
                        onClick={() => setReturnType(rt)}
                        className={`px-3 py-2 rounded-md text-xs font-bold border transition-colors ${
                          active
                            ? rt === 'RETURNABLE'
                              ? 'bg-amber-600 text-white border-amber-700'
                              : 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {rt}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  2. Stock Movement Type
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {!isSupervisor && (
                    <button
                      type="button"
                      onClick={() => setMovementDirection('MATERIAL IN')}
                      className={`px-2.5 py-2 rounded-md text-xs font-bold border inline-flex items-center justify-center gap-1 transition-colors ${
                        movementDirection === 'MATERIAL IN'
                          ? 'bg-emerald-700 text-white border-emerald-800'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5" />
                      MATERIAL IN
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMovementDirection('MATERIAL OUT')}
                    className={`px-2.5 py-2 rounded-md text-xs font-bold border inline-flex items-center justify-center gap-1 transition-colors ${
                      movementDirection === 'MATERIAL OUT'
                        ? 'bg-red-700 text-white border-red-800'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <ArrowUpFromLine className="w-3.5 h-3.5" />
                    MATERIAL OUT
                  </button>
                  <button
                    type="button"
                    onClick={() => setMovementDirection('RETURN')}
                    className={`px-2.5 py-2 rounded-md text-xs font-bold border inline-flex items-center justify-center gap-1 transition-colors ${
                      movementDirection === 'RETURN'
                        ? 'bg-indigo-700 text-white border-indigo-800'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    RETURN
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setMovementDirection('ADJUSTMENT')}
                      className={`px-2.5 py-2 rounded-md text-xs font-bold border inline-flex items-center justify-center gap-1 transition-colors ${
                        movementDirection === 'ADJUSTMENT'
                          ? 'bg-slate-900 text-white border-slate-950'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      ADJUSTMENT
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Voucher Header Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className={labelCls}>Site / Location *</label>
                <select
                  required
                  value={locationId}
                  onChange={(e) => {
                    setLocationId(e.target.value);
                    setContractId('');
                  }}
                  className={inputCls}
                >
                  <option value="">Select Site / Location</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Work Order No. {!isAdmin ? '*' : '(Optional)'}</label>
                <select
                  required={!isAdmin}
                  value={contractId}
                  onChange={(e) => {
                    setContractId(e.target.value);
                    const matched = contracts.find((c) => String(c.id) === e.target.value);
                    if (matched) setLocationId(String(matched.location_id));
                  }}
                  className={inputCls}
                >
                  <option value="">{isAdmin ? 'All / Site General' : 'Select Work Order'}</option>
                  {filteredContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number} {c.client_name ? `— ${c.client_name}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Entry Date *</label>
                <input
                  type="date"
                  required
                  value={entryDate}
                  onChange={(e) => setEntryDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Invoice / Delivery Challan No.</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="e.g. CHL-2026-0412"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Supplier / Vendor</label>
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder="Supplier or Party Name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Vehicle Number</label>
                <input
                  type="text"
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder="e.g. WB-23-AB-4521"
                  className={inputCls}
                />
              </div>
              {(movementDirection === 'MATERIAL OUT' || movementDirection === 'RETURN') && (
                <div>
                  <label className={labelCls}>
                    {movementDirection === 'RETURN' ? 'Returned By / Party' : 'Issued To (Supervisor / Site / Worker)'}
                  </label>
                  <input
                    type="text"
                    value={issuedToName}
                    onChange={(e) => setIssuedToName(e.target.value)}
                    placeholder="Person / Team Name"
                    className={inputCls}
                  />
                </div>
              )}
              {returnType === 'RETURNABLE' && movementDirection === 'MATERIAL OUT' && (
                <div>
                  <label className={labelCls}>Expected Return Date *</label>
                  <input
                    type="date"
                    required
                    value={expectedReturnDate}
                    onChange={(e) => setExpectedReturnDate(e.target.value)}
                    className={inputCls}
                  />
                </div>
              )}
              <div className="sm:col-span-2">
                <label className={labelCls}>Remarks / Gate Pass Notes</label>
                <input
                  type="text"
                  value={headerRemarks}
                  onChange={(e) => setHeaderRemarks(e.target.value)}
                  placeholder="Optional voucher remarks"
                  className={inputCls}
                />
              </div>
              <div className="sm:col-span-2">
                <label className={labelCls}>Attach Invoice / Delivery Challan / Gate Pass (PDF, JPG, PNG, Excel)</label>
                <FileInputWithRemove
                  file={proofFile}
                  onChange={setProofFile}
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx,.csv"
                />
              </div>
            </div>

            {/* Multi-line Material Items Grid */}
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-800">
                  Material Line Items ({lines.length}) — Type material name for autocomplete
                </div>
                <button type="button" onClick={addLine} className={secondaryBtnCls}>
                  <Plus className="w-3.5 h-3.5" />
                  Add Material Line
                </button>
              </div>

              <datalist id="gk-material-autocomplete-list">
                {autocompleteMaterials.map((m) => (
                  <option key={m.id} value={m.material_name}>
                    {m.material_code} · {m.category} · Avail: {m.available_stock} {m.unit}
                  </option>
                ))}
              </datalist>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse min-w-[980px]">
                  <thead>
                    <tr className="bg-slate-100/80 text-slate-600 text-[11px] uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2 px-2 text-left w-8">#</th>
                      <th className="py-2 px-2 text-left w-48">Category *</th>
                      <th className="py-2 px-2 text-left w-52">Material Name *</th>
                      <th className="py-2 px-2 text-left w-28">Item Code</th>
                      <th className="py-2 px-2 text-left w-44">Description</th>
                      <th className="py-2 px-2 text-right w-24">Qty *</th>
                      <th className="py-2 px-2 text-left w-24">Unit *</th>
                      <th className="py-2 px-2 text-right w-28">Rate (INR)</th>
                      <th className="py-2 px-2 text-right w-28">Amount</th>
                      <th className="py-2 px-2 text-left w-36">Line Remarks</th>
                      <th className="py-2 px-2 text-center w-10">Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {lines.map((ln, idx) => {
                      const q = Number(ln.quantity) || 0;
                      const r = Math.max(0, Number(ln.rate) || 0);
                      const lineAmount = Math.round(Math.abs(q) * r * 100) / 100;
                      return (
                        <tr key={ln.row_id} className="hover:bg-slate-50/70 align-top">
                          <td className="py-2 px-2 text-slate-500 font-mono pt-3">{idx + 1}</td>
                          <td className="py-2 px-1.5">
                            <select
                              value={ln.category}
                              onChange={(e) => updateLine(ln.row_id, { category: e.target.value })}
                              className={inputCls}
                            >
                              {Array.from(new Set([...categories, ln.category])).map((cat) => (
                                <option key={cat} value={cat}>
                                  {cat}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="text"
                              list="gk-material-autocomplete-list"
                              required
                              value={ln.material_name}
                              onChange={(e) => handleMaterialNameChange(ln.row_id, e.target.value)}
                              placeholder="e.g. Epoxy Primer, Helmet..."
                              className={inputCls}
                            />
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="text"
                              value={ln.material_code}
                              onChange={(e) => updateLine(ln.row_id, { material_code: e.target.value.toUpperCase() })}
                              placeholder="Auto"
                              className={`${inputCls} font-mono`}
                            />
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="text"
                              value={ln.description}
                              onChange={(e) => updateLine(ln.row_id, { description: e.target.value })}
                              placeholder="Specs / shade / size"
                              className={inputCls}
                            />
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="number"
                              step="0.001"
                              min={movementDirection === 'ADJUSTMENT' ? undefined : '0.001'}
                              required
                              value={ln.quantity}
                              onChange={(e) => updateLine(ln.row_id, { quantity: e.target.value })}
                              placeholder="0"
                              className={`${inputCls} text-right font-mono`}
                            />
                          </td>
                          <td className="py-2 px-1.5">
                            <select
                              value={ln.unit}
                              onChange={(e) => updateLine(ln.row_id, { unit: e.target.value })}
                              className={inputCls}
                            >
                              {Array.from(new Set([...UNIT_OPTIONS, ln.unit])).map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={ln.rate}
                              onChange={(e) => updateLine(ln.row_id, { rate: e.target.value })}
                              placeholder="0.00"
                              className={`${inputCls} text-right font-mono`}
                            />
                          </td>
                          <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900 pt-3 whitespace-nowrap">
                            {formatINR(lineAmount)}
                          </td>
                          <td className="py-2 px-1.5">
                            <input
                              type="text"
                              value={ln.remarks}
                              onChange={(e) => updateLine(ln.row_id, { remarks: e.target.value })}
                              placeholder="Optional"
                              className={inputCls}
                            />
                          </td>
                          <td className="py-2 px-1.5 text-center pt-2.5">
                            <button
                              type="button"
                              onClick={() => removeLine(ln.row_id)}
                              disabled={lines.length <= 1}
                              title="Remove line"
                              className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Totals & Submit Bar */}
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <span className="text-slate-600">
                    Lines: <strong className="font-mono text-slate-900">{entryTotals.lineCount}</strong>
                  </span>
                  <span className="text-slate-600">
                    Total Qty: <strong className="font-mono text-slate-900">{entryTotals.totalQty}</strong>
                  </span>
                  <span className="text-slate-600">
                    Total Amount:{' '}
                    <strong className="font-mono text-sm text-[#0B4EA2]">{formatINR(entryTotals.totalAmount)}</strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isAdmin && requiresNegOverride && (
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-amber-50 border border-amber-300 text-xs text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowNegOverride}
                        onChange={(e) => setAllowNegOverride(e.target.checked)}
                      />
                      Admin Override Negative Stock
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setLines([createBlankLine('PAINTING MATERIAL')]);
                      setRequestNonce(makeRequestNonce());
                      setRequiresNegOverride(false);
                      setAllowNegOverride(false);
                    }}
                    className={secondaryBtnCls}
                  >
                    Reset Form
                  </button>
                  <button type="submit" disabled={savingEntry} className={primaryBtnCls}>
                    <Save className="w-4 h-4" />
                    {savingEntry ? 'Saving Entry...' : `Save ${movementDirection} (${lines.length})`}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* ==================== TAB 2: RETURNABLE TRACKING & OVERDUE ALERTS ==================== */}
        {activeTab === 'returnables' && (
          <div className="space-y-4">
            {/* Summary Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 rounded-md border border-slate-200 bg-slate-50/50">
                <div className="text-[11px] font-medium text-slate-500">Tracked Returnables</div>
                <div className="text-xl font-bold font-mono text-slate-900 mt-0.5">
                  {retSummary.total_returnable_items}
                </div>
              </div>
              <div className="p-3 rounded-md border border-amber-200 bg-amber-50/50">
                <div className="text-[11px] font-medium text-amber-800">Outstanding Items</div>
                <div className="text-xl font-bold font-mono text-amber-800 mt-0.5">
                  {retSummary.outstanding_count}
                </div>
              </div>
              <div className="p-3 rounded-md border border-red-200 bg-red-50/60">
                <div className="text-[11px] font-medium text-red-700">Overdue Return Alerts</div>
                <div className="text-xl font-bold font-mono text-red-700 mt-0.5">{retSummary.overdue_count}</div>
              </div>
              <div className="p-3 rounded-md border border-emerald-200 bg-emerald-50/50">
                <div className="text-[11px] font-medium text-emerald-700">Fully Returned</div>
                <div className="text-xl font-bold font-mono text-emerald-700 mt-0.5">
                  {retSummary.fully_returned_count}
                </div>
              </div>
            </div>

            {/* Filter + Export Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <div className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
                  <input
                    type="text"
                    value={retSearch}
                    onChange={(e) => setRetSearch(e.target.value)}
                    placeholder="Search returnable item, challan, person..."
                    className={`${inputCls} pl-8`}
                  />
                </div>
                <select value={retLocFilter} onChange={(e) => setRetLocFilter(e.target.value)} className={`${inputCls} w-auto`}>
                  <option value="">All Sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <select value={retCatFilter} onChange={(e) => setRetCatFilter(e.target.value)} className={`${inputCls} w-auto`}>
                  <option value="All">All Categories</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => void handleExportReturnables('pdf')} className={secondaryBtnCls}>
                  <FileText className="w-3.5 h-3.5 text-red-600" />
                  PDF
                </button>
                <button type="button" onClick={() => void handleExportReturnables('excel')} className={secondaryBtnCls}>
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel
                </button>
                <button type="button" onClick={() => window.print()} className={secondaryBtnCls}>
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <button type="button" onClick={() => void loadReturnables()} className={secondaryBtnCls}>
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {retLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading returnable material status...</div>
            ) : filteredReturnables.length === 0 ? (
              <div className="py-10 text-center border border-dashed border-slate-300 rounded-md text-xs text-slate-500">
                No returnable material transactions recorded yet. Select <strong>RETURNABLE</strong> +{' '}
                <strong>MATERIAL OUT</strong> in the Material Entry tab to track issued tools, scaffolding, and equipment.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-xs border-collapse min-w-[900px]">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-[11px] uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2.5 px-3 text-left">Material &amp; Code</th>
                      <th className="py-2.5 px-3 text-left">Category</th>
                      <th className="py-2.5 px-3 text-left">Site / WO</th>
                      <th className="py-2.5 px-3 text-left">Issued To / Challan</th>
                      <th className="py-2.5 px-3 text-right">Issued</th>
                      <th className="py-2.5 px-3 text-right">Returned</th>
                      <th className="py-2.5 px-3 text-right">Outstanding</th>
                      <th className="py-2.5 px-3 text-left">Due Date</th>
                      <th className="py-2.5 px-3 text-left">Status</th>
                      <th className="py-2.5 px-3 text-right print:hidden">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredReturnables.map((r) => (
                      <tr
                        key={r.material_item_id}
                        className={r.return_status === 'Overdue' ? 'bg-red-50/40' : 'hover:bg-slate-50'}
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{r.material_name}</div>
                          <div className="text-[11px] font-mono text-slate-500">{r.material_code}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">{r.category}</td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-800">{r.location_name}</div>
                          {r.work_order_number && (
                            <div className="text-[11px] font-mono text-slate-500">{r.work_order_number}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          <div>{r.issued_to_name || '-'}</div>
                          {(r.last_challan || r.last_vehicle) && (
                            <div className="text-[11px] text-slate-500 font-mono">
                              {r.last_challan}
                              {r.last_challan && r.last_vehicle ? ' · ' : ''}
                              {r.last_vehicle}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono">
                          {r.issued_qty} {r.unit}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700">
                          {r.returned_qty} {r.unit}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {r.outstanding_qty} {r.unit}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-700">{r.expected_return_date || '-'}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border whitespace-nowrap ${
                              r.return_status === 'Overdue'
                                ? 'bg-red-100 text-red-800 border-red-300'
                                : r.return_status === 'Returned'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {r.overdue_days > 0 ? `Overdue (${r.overdue_days}d)` : r.return_status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right print:hidden">
                          {r.outstanding_qty > 0 ? (
                            <button
                              type="button"
                              onClick={() => handleQuickRecordReturn(r)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded bg-[#0B4EA2] text-white hover:bg-[#083B7D]"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Record Return
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Closed
                            </span>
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

        {/* ==================== TAB 3: REPORTS (CATEGORY / SITE / DATE / MATERIAL WISE) ==================== */}
        {activeTab === 'reports' && (
          <div className="space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 print:hidden">
              <div className="inline-flex flex-wrap gap-1.5">
                {[
                  { id: 'category' as const, label: 'Category-Wise' },
                  { id: 'site' as const, label: 'Site-Wise' },
                  { id: 'date' as const, label: 'Date-Wise' },
                  { id: 'material' as const, label: 'Material-Wise' },
                ].map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setReportGroupBy(mode.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
                      reportGroupBy === mode.id
                        ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => void handleExportReport('pdf')} className={secondaryBtnCls}>
                  <FileText className="w-3.5 h-3.5 text-red-600" />
                  PDF Export
                </button>
                <button type="button" onClick={() => void handleExportReport('excel')} className={secondaryBtnCls}>
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel (.xlsx)
                </button>
                <button type="button" onClick={() => window.print()} className={secondaryBtnCls}>
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
              </div>
            </div>

            {/* Report Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 print:hidden">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={repSearch}
                  onChange={(e) => setRepSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadReports();
                  }}
                  placeholder="Search material/code..."
                  className={`${inputCls} pl-8`}
                />
              </div>
              <select value={repLocFilter} onChange={(e) => setRepLocFilter(e.target.value)} className={inputCls}>
                <option value="">All Sites</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <select value={repCatFilter} onChange={(e) => setRepCatFilter(e.target.value)} className={inputCls}>
                <option value="All">All Categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select value={repReturnFilter} onChange={(e) => setRepReturnFilter(e.target.value)} className={inputCls}>
                <option value="">Returnable &amp; Non-Returnable</option>
                <option value="RETURNABLE">RETURNABLE Only</option>
                <option value="NON-RETURNABLE">NON-RETURNABLE Only</option>
              </select>
              <input
                type="date"
                value={repDateFrom}
                onChange={(e) => setRepDateFrom(e.target.value)}
                title="From Date"
                className={inputCls}
              />
              <div className="flex gap-1.5">
                <input
                  type="date"
                  value={repDateTo}
                  onChange={(e) => setRepDateTo(e.target.value)}
                  title="To Date"
                  className={inputCls}
                />
                <button type="button" onClick={() => void loadReports()} className={primaryBtnCls}>
                  Go
                </button>
              </div>
            </div>

            {reportLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Generating report...</div>
            ) : reportRows.length === 0 ? (
              <div className="py-10 text-center border border-dashed border-slate-300 rounded-md text-xs text-slate-500">
                No material records found for the selected report filters.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-xs border-collapse min-w-[860px]">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-[11px] uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2.5 px-3 text-left">
                        {reportGroupBy === 'date'
                          ? 'Date'
                          : reportGroupBy === 'site'
                          ? 'Site / Location'
                          : reportGroupBy === 'material'
                          ? 'Material (Code)'
                          : 'Material Category'}
                      </th>
                      <th className="py-2.5 px-3 text-left">Details</th>
                      <th className="py-2.5 px-3 text-right">Opening</th>
                      <th className="py-2.5 px-3 text-right">Received</th>
                      <th className="py-2.5 px-3 text-right">Issued</th>
                      <th className="py-2.5 px-3 text-right">Returned</th>
                      <th className="py-2.5 px-3 text-right">Closing Stock</th>
                      <th className="py-2.5 px-3 text-left">Unit</th>
                      <th className="py-2.5 px-3 text-right">Rate (INR)</th>
                      <th className="py-2.5 px-3 text-right">Amount (INR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {reportRows.map((row) => (
                      <tr key={row.group_key} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-semibold text-slate-900">{row.label}</td>
                        <td className="py-2.5 px-3 text-slate-500">{row.sublabel}</td>
                        <td className="py-2.5 px-3 text-right font-mono">{row.opening_stock}</td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700">{row.received_qty}</td>
                        <td className="py-2.5 px-3 text-right font-mono text-amber-700">{row.issued_qty}</td>
                        <td className="py-2.5 px-3 text-right font-mono text-indigo-700">{row.returned_qty}</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {row.closing_stock}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">{row.unit}</td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-700">{formatINR(row.rate)}</td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900">
                          {formatINR(row.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 font-bold border-t border-slate-300">
                      <td colSpan={9} className="py-2.5 px-3 text-right text-slate-700">
                        Total Valuation ({reportRows.length} row{reportRows.length === 1 ? '' : 's'})
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#0B4EA2]">
                        {formatINR(reportTotalAmount)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 4: TRANSACTION HISTORY ==================== */}
        {activeTab === 'history' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div className="text-xs font-semibold text-slate-700">
                Complete Material Audit &amp; Movement History ({txRows.length} entries)
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => void handleExportHistory('pdf')} className={secondaryBtnCls}>
                  <FileText className="w-3.5 h-3.5 text-red-600" />
                  PDF Export
                </button>
                <button type="button" onClick={() => void handleExportHistory('excel')} className={secondaryBtnCls}>
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel (.xlsx)
                </button>
                <button type="button" onClick={() => window.print()} className={secondaryBtnCls}>
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <button type="button" onClick={() => void loadHistory()} className={secondaryBtnCls}>
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2 print:hidden">
              <div className="relative lg:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadHistory();
                  }}
                  placeholder="Search material, challan, vehicle, supplier..."
                  className={`${inputCls} pl-8`}
                />
              </div>
              <select value={txLocFilter} onChange={(e) => setTxLocFilter(e.target.value)} className={inputCls}>
                <option value="">All Sites</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <select value={txCatFilter} onChange={(e) => setTxCatFilter(e.target.value)} className={inputCls}>
                <option value="All">All Categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select value={txReturnFilter} onChange={(e) => setTxReturnFilter(e.target.value)} className={inputCls}>
                <option value="">All Types</option>
                <option value="RETURNABLE">RETURNABLE</option>
                <option value="NON-RETURNABLE">NON-RETURNABLE</option>
              </select>
              <select value={txTypeFilter} onChange={(e) => setTxTypeFilter(e.target.value)} className={inputCls}>
                <option value="All">All Movements</option>
                <option value="Received">Received (IN)</option>
                <option value="Issued">Issued (OUT)</option>
                <option value="Returned">Returned</option>
                <option value="Adjustment">Adjustment</option>
                <option value="Transfer In">Transfer In</option>
                <option value="Transfer Out">Transfer Out</option>
              </select>
              <div className="flex gap-1.5">
                <input
                  type="date"
                  value={txDateFrom}
                  onChange={(e) => setTxDateFrom(e.target.value)}
                  title="From Date"
                  className={inputCls}
                />
                <input
                  type="date"
                  value={txDateTo}
                  onChange={(e) => setTxDateTo(e.target.value)}
                  title="To Date"
                  className={inputCls}
                />
              </div>
            </div>

            {txLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading transaction history...</div>
            ) : txRows.length === 0 ? (
              <div className="py-10 text-center border border-dashed border-slate-300 rounded-md text-xs text-slate-500">
                No transactions match the current filter.
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-xs border-collapse min-w-[1040px]">
                  <thead>
                    <tr className="bg-slate-50 text-slate-600 text-[11px] uppercase tracking-wider border-b border-slate-200">
                      <th className="py-2.5 px-3 text-left">Date / Ref</th>
                      <th className="py-2.5 px-3 text-left">Movement &amp; Type</th>
                      <th className="py-2.5 px-3 text-left">Category &amp; Material</th>
                      <th className="py-2.5 px-3 text-left">Site / WO</th>
                      <th className="py-2.5 px-3 text-right">Qty</th>
                      <th className="py-2.5 px-3 text-right">Rate / Amount</th>
                      <th className="py-2.5 px-3 text-left">Supplier / Challan / Vehicle</th>
                      <th className="py-2.5 px-3 text-left">By / Doc</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {txRows.map((tx) => {
                      const isIn = ['Received', 'Returned', 'Transfer In'].includes(tx.transaction_type);
                      return (
                        <tr key={tx.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-900">{tx.transaction_date}</div>
                            <div className="text-[11px] font-mono text-slate-500">{tx.batch_ref || `TX-${tx.id}`}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex px-1.5 py-0.5 text-[10px] font-bold rounded border ${
                                isIn
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : tx.transaction_type === 'Adjustment'
                                  ? 'bg-slate-100 text-slate-800 border-slate-300'
                                  : 'bg-red-50 text-red-700 border-red-200'
                              }`}
                            >
                              {tx.movement_direction || tx.transaction_type}
                            </span>
                            <div className="mt-1">
                              <span
                                className={`inline-flex px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                                  tx.return_type === 'RETURNABLE'
                                    ? 'bg-amber-100 text-amber-900'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {tx.return_type || 'NON-RETURNABLE'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#0B4EA2]">
                              {tx.category}
                            </div>
                            <div className="font-semibold text-slate-900">
                              {tx.material_name}{' '}
                              <span className="font-mono text-[11px] font-normal text-slate-500">
                                ({tx.material_code})
                              </span>
                            </div>
                            {tx.item_description && (
                              <div className="text-[11px] text-slate-500 truncate max-w-[240px]">{tx.item_description}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="text-slate-800">{tx.location_name}</div>
                            {tx.work_order_number && (
                              <div className="text-[11px] font-mono text-slate-500">{tx.work_order_number}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold whitespace-nowrap">
                            {tx.quantity} {tx.unit}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">
                            <div className="text-slate-900 font-semibold">{formatINR(tx.amount)}</div>
                            {tx.unit_rate > 0 && (
                              <div className="text-[11px] text-slate-500">@ {formatINR(tx.unit_rate)}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">
                            <div>{tx.issued_to_name || tx.supplier_name || '-'}</div>
                            {(tx.invoice_number || tx.vehicle_number) && (
                              <div className="text-[11px] font-mono text-slate-500">
                                {tx.invoice_number}
                                {tx.invoice_number && tx.vehicle_number ? ' · ' : ''}
                                {tx.vehicle_number}
                              </div>
                            )}
                            {tx.remarks && <div className="text-[11px] text-slate-500 truncate max-w-[220px]">{tx.remarks}</div>}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="text-slate-700">{tx.created_by_name || '-'}</div>
                            {tx.proof_file_id && (
                              <button
                                type="button"
                                onClick={() =>
                                  void downloadPrivateFile(tx.proof_file_id!, tx.proof_file_name || 'challan-doc')
                                }
                                className="mt-1 inline-flex items-center gap-1 text-[11px] text-[#0B4EA2] hover:underline font-medium"
                              >
                                <Download className="w-3 h-3" />
                                Attachment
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
          </div>
        )}
      </div>

      {/* Add Custom Material Category Modal */}
      <Modal
        open={catModalOpen}
        title="Add New Material Category"
        subtitle="Create a custom material category alongside Painting, Scaffolding, Safety Items, Surface Preparation & Other Materials."
        onClose={() => setCatModalOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateCategory} className="space-y-3.5">
          {catError && <InlineAlert type="error" message={catError} onDismiss={() => setCatError('')} />}
          <div>
            <label className={labelCls}>Category Name *</label>
            <input
              type="text"
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="e.g. ELECTRICAL ITEMS or WELDING CONSUMABLES"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Description / Included Items</label>
            <input
              type="text"
              value={newCatDesc}
              onChange={(e) => setNewCatDesc(e.target.value)}
              placeholder="Optional list of materials in this category"
              className={inputCls}
            />
          </div>
          {categoryDetails.length > 0 && (
            <div className="pt-2 border-t border-slate-200">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Existing Saved Categories ({categoryDetails.length})
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                {categoryDetails.map((c) => (
                  <span
                    key={c.id}
                    className="px-2 py-0.5 text-[11px] font-medium rounded bg-slate-100 text-slate-700 border border-slate-200"
                  >
                    {c.name}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCatModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={catBusy} className={primaryBtnCls}>
              {catBusy ? 'Saving...' : 'Save Category'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
