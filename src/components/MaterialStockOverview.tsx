import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Download,
  History,
  MapPin,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import { exportStructuredReport, formatINRPlain, TODAY_ISO, type ExportFormat } from '../lib/exportUtils';
import {
  FileInputWithRemove,
  InlineAlert,
  Modal,
  ReportExportMenu,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';
import { useActiveWorkOrder } from '../lib/workOrderContext';

export interface MaterialStockRow {
  id: number;
  material_name: string;
  material_code: string;
  category: string;
  location_id: number;
  location_name: string;
  contract_id?: number | null;
  work_order_number?: string;
  opening_stock: number;
  received_qty: number;
  issued_qty: number;
  returned_qty: number;
  adjustments_qty: number;
  available_stock: number;
  min_stock_level: number;
  unit: string;
  last_updated: string;
  stock_status: 'In Stock' | 'Low Stock' | 'Out of Stock' | 'Negative Stock';
  remarks: string;
  period_received_qty: number;
  period_issued_qty: number;
}

interface StockOverviewResponse {
  is_empty: boolean;
  summary: {
    total_items: number;
    available_by_unit: Record<string, number>;
    received_by_unit: Record<string, number>;
    issued_by_unit: Record<string, number>;
    low_stock_count: number;
    out_of_stock_count: number;
    negative_stock_count: number;
    outstanding_returnable_count?: number;
    overdue_return_count?: number;
  };
  site_breakdown: Array<{
    location_id: number;
    location_name: string;
    item_count: number;
    low_stock_count: number;
    out_of_stock_count: number;
    negative_stock_count: number;
    available_by_unit: Record<string, number>;
  }>;
  alerts: MaterialStockRow[];
  items: MaterialStockRow[];
  categories: string[];
  permissions: {
    can_manage_items: boolean;
    can_record_transactions: boolean;
  };
}

interface LedgerEntry {
  id: number;
  transaction_type: string;
  quantity: number;
  signed_quantity: number;
  running_balance: number;
  unit: string;
  unit_rate: number;
  amount: number;
  supplier_name: string;
  invoice_number: string;
  transaction_date: string;
  target_location_name?: string | null;
  linked_transfer_id?: string;
  proof_file_id?: string | null;
  proof_file_name?: string | null;
  remarks: string;
  created_by_name?: string;
}

const UNIT_OPTIONS = ['Litre', 'KG', 'Piece', 'Nos', 'Drum', 'Bag', 'Box', 'Set', 'Metre', 'Sqm', 'MT', 'Roll'];
const CATEGORY_OPTIONS = [
  'PAINTING MATERIAL',
  'SCAFFOLDING MATERIAL',
  'SAFETY ITEMS',
  'SURFACE PREPARATION ITEMS',
  'OTHER MATERIALS',
];

function formatUnitBreakdown(map: Record<string, number> | undefined): string {
  if (!map) return '0';
  const entries = Object.entries(map).filter(([, v]) => Number.isFinite(v) && v !== 0);
  if (entries.length === 0) return '0';
  return entries
    .slice(0, 3)
    .map(([unit, qty]) => `${qty.toLocaleString('en-IN')} ${unit}`)
    .join(' · ') + (entries.length > 3 ? ` (+${entries.length - 3} more)` : '');
}

function StockStatusBadge({ status }: { status: MaterialStockRow['stock_status'] }) {
  const styles =
    status === 'In Stock'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : status === 'Low Stock'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : status === 'Out of Stock'
      ? 'bg-red-50 text-red-700 border-red-200'
      : 'bg-red-100 text-red-900 border-red-300 font-bold';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap ${styles}`}>
      {status}
    </span>
  );
}

export function MaterialStockOverview({
  user,
  compact = false,
  onNavigateMaterials,
  onOpenInvoiceImport,
  refreshKey = 0,
  onChanged,
}: {
  user: AuthUser;
  compact?: boolean;
  onNavigateMaterials?: () => void;
  onOpenInvoiceImport?: () => void;
  refreshKey?: number;
  onChanged?: () => void;
}) {
  const { contracts: sharedContracts } = useActiveWorkOrder();
  const [data, setData] = useState<StockOverviewResponse | null>(null);
  const [locations, setLocations] = useState<Array<{ id: number; name: string }>>([]);
  const contracts = sharedContracts;
  const [locationFilter, setLocationFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [warning, setWarning] = useState('');
  const [modalError, setModalError] = useState('');

  // Add Material Master Modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newCategory, setNewCategory] = useState('PAINTING MATERIAL');
  const [newLocationId, setNewLocationId] = useState('');
  const [newContractId, setNewContractId] = useState('');
  const [newOpeningStock, setNewOpeningStock] = useState('0');
  const [newMinLevel, setNewMinLevel] = useState('5');
  const [newUnit, setNewUnit] = useState('Litre');
  const [newRemarks, setNewRemarks] = useState('');

  // Edit Material Master Modal
  const [editItem, setEditItem] = useState<MaterialStockRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('OTHER MATERIALS');
  const [editMinLevel, setEditMinLevel] = useState('0');
  const [editUnit, setEditUnit] = useState('Nos');
  const [editRemarks, setEditRemarks] = useState('');

  // Record Transaction Modal
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txItemId, setTxItemId] = useState('');
  const [txType, setTxType] = useState<'Received' | 'Issued' | 'Returned' | 'Adjustment' | 'Transfer'>('Received');
  const [txQty, setTxQty] = useState('');
  const [txRate, setTxRate] = useState('0');
  const [txSupplier, setTxSupplier] = useState('');
  const [txInvoice, setTxInvoice] = useState('');
  const [txDate, setTxDate] = useState(TODAY_ISO());
  const [txTargetLocId, setTxTargetLocId] = useState('');
  const [txRemarks, setTxRemarks] = useState('');
  const [txProofFile, setTxProofFile] = useState<File | null>(null);
  const [txRequestId, setTxRequestId] = useState('');
  const [txRequiresNegOverride, setTxRequiresNegOverride] = useState(false);
  const [txAllowNegOverride, setTxAllowNegOverride] = useState(false);
  const [busy, setBusy] = useState(false);

  // Stock Ledger Modal
  const [ledgerItem, setLedgerItem] = useState<MaterialStockRow | null>(null);
  const [ledgerData, setLedgerData] = useState<{
    opening_stock: number;
    current_balance: number;
    stock_status: string;
    ledger: LedgerEntry[];
  } | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  function newIdempotencyId(): string {
    return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `mat-${crypto.randomUUID()}`
      : `mat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  async function loadOverview() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (locationFilter) qs.set('location_id', locationFilter);
      if (categoryFilter && categoryFilter !== 'All') qs.set('category', categoryFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (dateFrom) qs.set('date_from', dateFrom);
      if (dateTo) qs.set('date_to', dateTo);

      const [ov, locRes] = await Promise.all([
        apiFetch<StockOverviewResponse>(`/api/material-stock/overview?${qs.toString()}`),
        locations.length > 0
          ? Promise.resolve({ locations })
          : apiFetch<{ locations: Array<{ id: number; name: string }> }>('/api/locations'),
      ]);
      setData(ov);
      if (locRes.locations) setLocations(locRes.locations);
      if (!newContractId && user.role !== 'admin' && contracts[0]) {
        setNewContractId(String(contracts[0].id));
        setNewLocationId(String(contracts[0].location_id));
      } else if (!newLocationId && locRes.locations?.[0]) {
        setNewLocationId(String(locRes.locations[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Material Stock Overview');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadOverview();
  }, [locationFilter, categoryFilter, statusFilter, dateFrom, dateTo, refreshKey]);

  function openTxModal(itemId?: string) {
    const defaultType: typeof txType = canManage ? 'Received' : 'Issued';
    setTxItemId(itemId || txItemId || (data?.items[0] ? String(data.items[0].id) : ''));
    setTxType(defaultType);
    setTxQty('');
    setTxRate('0');
    setTxSupplier('');
    setTxInvoice('');
    setTxTargetLocId('');
    setTxRemarks('');
    setTxProofFile(null);
    setTxRequestId(newIdempotencyId());
    setTxRequiresNegOverride(false);
    setTxAllowNegOverride(false);
    setModalError('');
    setTxModalOpen(true);
  }

  function openEditItemModal(row: MaterialStockRow) {
    setEditItem(row);
    setEditName(row.material_name);
    setEditCategory(row.category || 'General');
    setEditMinLevel(String(row.min_stock_level ?? 0));
    setEditUnit(row.unit || 'Nos');
    setEditRemarks(row.remarks || '');
    setModalError('');
  }

  async function handleAddItem(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setModalError('');
    try {
      await apiFetch('/api/material-stock/items', {
        method: 'POST',
        body: {
          name: newName.trim(),
          material_code: newCode.trim().toUpperCase(),
          category: newCategory,
          location_id: Number(newLocationId),
          contract_id: newContractId ? Number(newContractId) : null,
          opening_stock: Number(newOpeningStock || 0),
          min_stock_level: Number(newMinLevel || 0),
          unit: newUnit,
          remarks: newRemarks.trim(),
        },
      });
      setItemModalOpen(false);
      setNewName('');
      setNewCode('');
      setNewOpeningStock('0');
      setNewRemarks('');
      setSuccess('Material item added to site stock master.');
      await loadOverview();
      onChanged?.();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to create material item');
    } finally {
      setBusy(false);
    }
  }

  async function handleEditItem(e: React.FormEvent) {
    e.preventDefault();
    if (!editItem) return;
    setBusy(true);
    setModalError('');
    try {
      await apiFetch(`/api/material-stock/items/${editItem.id}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          category: editCategory,
          min_stock_level: Number(editMinLevel || 0),
          unit: editUnit,
          remarks: editRemarks.trim(),
        },
      });
      setEditItem(null);
      setSuccess(`Updated material "${editName.trim()}" successfully.`);
      await loadOverview();
      onChanged?.();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to update material item');
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordTransaction(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setModalError('');
    setWarning('');
    try {
      const reqId = txRequestId || newIdempotencyId();
      if (!txRequestId) setTxRequestId(reqId);
      const fd = new FormData();
      fd.append('material_item_id', txItemId);
      fd.append('transaction_type', txType);
      fd.append('quantity', txQty);
      fd.append('unit_rate', txRate || '0');
      fd.append('supplier_name', txSupplier.trim());
      fd.append('invoice_number', txInvoice.trim());
      fd.append('transaction_date', txDate);
      fd.append('request_id', reqId);
      if (txType === 'Transfer' && txTargetLocId) fd.append('target_location_id', txTargetLocId);
      if (txRemarks.trim()) fd.append('remarks', txRemarks.trim());
      if (txAllowNegOverride) fd.append('allow_negative_override', 'true');
      if (txProofFile) fd.append('proof_file', txProofFile);

      const res = await apiFetch<{ warning?: string | null; idempotent_replay?: boolean }>(
        '/api/material-stock/transactions',
        {
          method: 'POST',
          body: fd,
        }
      );
      setTxModalOpen(false);
      setTxQty('');
      setTxSupplier('');
      setTxInvoice('');
      setTxRemarks('');
      setTxProofFile(null);
      setTxRequiresNegOverride(false);
      setTxAllowNegOverride(false);
      setSuccess(
        res.idempotent_replay
          ? `Stock ${txType} was already confirmed on the server (duplicate prevented).`
          : `Stock ${txType} recorded successfully.`
      );
      if (res.warning) setWarning(res.warning);
      await loadOverview();
      onChanged?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to record material transaction';
      if (user.role === 'admin' && /negative stock|override/i.test(msg)) {
        setTxRequiresNegOverride(true);
      }
      setModalError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function openLedger(item: MaterialStockRow) {
    setLedgerItem(item);
    setLedgerLoading(true);
    setLedgerData(null);
    try {
      const res = await apiFetch<typeof ledgerData>(`/api/material-stock/items/${item.id}/ledger`);
      setLedgerData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock movement history');
    } finally {
      setLedgerLoading(false);
    }
  }

  async function handleExport(format: ExportFormat) {
    if (!data) return;
    const cols = [
      'Material Name',
      'Material Code',
      'Category',
      'Site / Location',
      'Opening Stock',
      'Received Qty',
      'Issued Qty',
      'Returned Qty',
      'Approved Adjustments',
      'Available Stock',
      'Min Stock Level',
      'Unit',
      'Last Updated',
      'Stock Status',
    ];
    await exportStructuredReport({
      format,
      filenameBase: `gulshan-kumar-material-stock-${TODAY_ISO()}`,
      sheetName: 'Material Stock',
      title: 'Material Stock Overview & Balance Sheet',
      subtitle: `Generated on ${TODAY_ISO()} · Formula: Opening + Received - Issued + Returns ± Adjustments`,
      columns: cols,
      rows: data.items.map((r) => [
        r.material_name,
        r.material_code,
        r.category,
        r.location_name,
        r.opening_stock,
        r.received_qty,
        r.issued_qty,
        r.returned_qty,
        r.adjustments_qty,
        r.available_stock,
        r.min_stock_level,
        r.unit,
        String(r.last_updated || '').slice(0, 16),
        r.stock_status,
      ]),
    });
  }

  const summary = data?.summary;
  const canManage = Boolean(data?.permissions?.can_manage_items);
  const canRecord = Boolean(data?.permissions?.can_record_transactions);

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-md bg-[#0B4EA2]/10 text-[#0B4EA2] flex items-center justify-center shrink-0">
            <Package className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Material Stock Overview</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Live database stock ledger across sites · Available = Opening + Received − Issued + Returns ± Approved Adjustments
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManage && onOpenInvoiceImport && (
            <button
              type="button"
              onClick={onOpenInvoiceImport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-amber-400 hover:bg-amber-500 text-slate-950 transition-colors whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload Invoice
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setModalError('');
                setItemModalOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Add Material Item
            </button>
          )}
          {canRecord && (data?.items.length || 0) > 0 && (
            <button type="button" onClick={() => openTxModal()} className={primaryBtnCls}>
              <ArrowLeftRight className="w-4 h-4" />
              Record Stock Entry
            </button>
          )}
          <ReportExportMenu onExport={handleExport} label="Export Stock" reportLabel="Material Stock Overview" />
          {compact && onNavigateMaterials && (
            <button type="button" onClick={onNavigateMaterials} className={secondaryBtnCls}>
              Full Materials Module
            </button>
          )}
          <button type="button" onClick={() => void loadOverview()} className={secondaryBtnCls} title="Refresh stock">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {warning && <InlineAlert type="info" message={warning} onDismiss={() => setWarning('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* 6 Clickable Summary Cards (Never sums mixed units together) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('')}
          className={`text-left border rounded-lg p-3.5 transition-colors ${
            statusFilter === '' ? 'border-[#0B4EA2] bg-blue-50/40' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <div className="text-[11px] font-medium text-slate-500">Total Material Items</div>
          <div className="mt-1 text-2xl font-bold font-mono text-slate-900">{summary?.total_items ?? 0}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Unique site material items</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('In Stock')}
          className={`text-left border rounded-lg p-3.5 transition-colors ${
            statusFilter === 'In Stock' ? 'border-emerald-600 bg-emerald-50/40' : 'border-slate-200 bg-white hover:bg-slate-50'
          }`}
        >
          <div className="text-[11px] font-medium text-slate-500">Available Stock</div>
          <div className="mt-1 text-sm font-bold font-mono text-emerald-700 leading-snug">
            {formatUnitBreakdown(summary?.available_by_unit)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Grouped strictly by unit</div>
        </button>

        <div className="border border-slate-200 rounded-lg p-3.5 bg-white">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <ArrowDownToLine className="w-3 h-3 text-emerald-600" />
            Material Received
          </div>
          <div className="mt-1 text-sm font-bold font-mono text-slate-900 leading-snug">
            {formatUnitBreakdown(summary?.received_by_unit)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">{dateFrom || dateTo ? 'Selected period' : 'All recorded receipts'}</div>
        </div>

        <div className="border border-slate-200 rounded-lg p-3.5 bg-white">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <ArrowUpFromLine className="w-3 h-3 text-amber-600" />
            Material Issued
          </div>
          <div className="mt-1 text-sm font-bold font-mono text-slate-900 leading-snug">
            {formatUnitBreakdown(summary?.issued_by_unit)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">{dateFrom || dateTo ? 'Selected period' : 'All recorded issues'}</div>
        </div>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'Low Stock' ? '' : 'Low Stock')}
          className={`text-left border rounded-lg p-3.5 transition-colors ${
            statusFilter === 'Low Stock' ? 'border-amber-600 bg-amber-50' : 'border-slate-200 bg-white hover:bg-amber-50/40'
          }`}
        >
          <div className="text-[11px] font-medium text-slate-500">Low Stock Alert</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono ${
              (summary?.low_stock_count || 0) > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary?.low_stock_count ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">At or below min threshold</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'Out of Stock' ? '' : 'Out of Stock')}
          className={`text-left border rounded-lg p-3.5 transition-colors ${
            statusFilter === 'Out of Stock' ? 'border-red-600 bg-red-50' : 'border-slate-200 bg-white hover:bg-red-50/40'
          }`}
        >
          <div className="text-[11px] font-medium text-slate-500">Out of Stock</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono ${
              (summary?.out_of_stock_count || 0) + (summary?.negative_stock_count || 0) > 0
                ? 'text-red-700'
                : 'text-slate-900'
            }`}
          >
            {summary?.out_of_stock_count ?? 0}
            {(summary?.negative_stock_count || 0) > 0 && (
              <span className="text-xs ml-1 text-red-900">(+{summary?.negative_stock_count} neg)</span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Zero available balance</div>
        </button>
      </div>

      {/* Low / Out / Negative Stock Banner */}
      {data && data.alerts.length > 0 && (
        <div className="p-3.5 rounded-md bg-amber-50/80 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-start gap-2 text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">Stock Replenishment Alerts ({data.alerts.length}): </span>
              {data.alerts
                .slice(0, 4)
                .map((a) => `${a.material_name} (${a.location_name}: ${a.available_stock} ${a.unit} — ${a.stock_status})`)
                .join(' · ')}
            </div>
          </div>
        </div>
      )}

      {/* Site-Wise Stock Breakdown */}
      {data && data.site_breakdown.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-[#0B4EA2]" />
              Site-Wise Material Stock Breakdown
            </span>
            {locationFilter && (
              <button
                type="button"
                onClick={() => setLocationFilter('')}
                className="text-xs text-[#0B4EA2] hover:underline font-medium"
              >
                Show All Sites
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {data.site_breakdown.map((site) => {
              const active = locationFilter === String(site.location_id);
              const alertsCount = site.low_stock_count + site.out_of_stock_count + site.negative_stock_count;
              return (
                <button
                  key={site.location_id}
                  type="button"
                  onClick={() => setLocationFilter(active ? '' : String(site.location_id))}
                  className={`text-left border rounded-md p-3 transition-colors ${
                    active
                      ? 'border-[#0B4EA2] bg-blue-50/50'
                      : 'border-slate-200 bg-slate-50/40 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 truncate">{site.location_name}</span>
                    <span className="text-[11px] font-mono text-slate-500 shrink-0">{site.item_count} items</span>
                  </div>
                  <div className="mt-1 text-xs font-mono font-semibold text-slate-800 truncate">
                    {formatUnitBreakdown(site.available_by_unit)}
                  </div>
                  {alertsCount > 0 && (
                    <div className="mt-1 text-[11px] text-amber-800 font-medium">
                      {site.low_stock_count > 0 ? `${site.low_stock_count} low` : ''}
                      {site.low_stock_count > 0 && site.out_of_stock_count + site.negative_stock_count > 0 ? ' · ' : ''}
                      {site.out_of_stock_count + site.negative_stock_count > 0
                        ? `${site.out_of_stock_count + site.negative_stock_count} out/neg`
                        : ''}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Quick Category Filter Bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mr-1">Categories:</span>
        {[
          { label: 'All Materials', cat: 'All' },
          { label: 'Painting Material', cat: 'PAINTING MATERIAL' },
          { label: 'Scaffolding Material', cat: 'SCAFFOLDING MATERIAL' },
          { label: 'Safety Items', cat: 'SAFETY ITEMS' },
          { label: 'Surface Preparation Items', cat: 'SURFACE PREPARATION ITEMS' },
          { label: 'Other Materials', cat: 'OTHER MATERIALS' },
        ].map((chip) => {
          const active = categoryFilter === chip.cat;
          return (
            <button
              key={chip.cat}
              type="button"
              onClick={() => setCategoryFilter(chip.cat)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                active
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadOverview();
            }}
            placeholder="Search material name, code, category, site..."
            className={`${inputCls} pl-9`}
          />
        </div>
        <select value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)} className={inputCls}>
          <option value="">All Sites / Locations</option>
          {locations.map((loc) => (
            <option key={loc.id} value={loc.id}>
              {loc.name}
            </option>
          ))}
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className={inputCls}>
          <option value="All">All Categories</option>
          {Array.from(new Set([...CATEGORY_OPTIONS, ...(data?.categories || [])])).map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          title="Period start date"
          className={inputCls}
        />
        <div className="flex gap-2">
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            title="Period end date"
            className={inputCls}
          />
          <button type="button" onClick={() => void loadOverview()} className={primaryBtnCls}>
            Go
          </button>
        </div>
      </div>

      {/* 14-Column Material Stock Table or True Empty State */}
      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">Loading material stock ledger...</div>
      ) : !data || data.is_empty ? (
        <div className="border border-dashed border-slate-300 rounded-lg py-10 px-6 text-center bg-slate-50/50">
          <Package className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="mt-2 text-sm font-semibold text-slate-800">No material stock recorded yet</div>
          <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
            Add your first site material item and record receipts, issues, returns, or transfers. All stock figures are calculated strictly from live database transactions.
          </p>
          {canManage && (
            <button type="button" onClick={() => setItemModalOpen(true)} className={`${primaryBtnCls} mt-4`}>
              <Plus className="w-4 h-4" />
              Add First Material Item
            </button>
          )}
        </div>
      ) : data.items.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500 border border-slate-200 rounded-lg">
          No material items match your active filters.{' '}
          <button
            type="button"
            onClick={() => {
              setLocationFilter('');
              setCategoryFilter('All');
              setStatusFilter('');
              setSearch('');
              setDateFrom('');
              setDateTo('');
            }}
            className="text-[#0B4EA2] font-medium hover:underline"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Material Name</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Code</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Category</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Site / Location</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Opening</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Received</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Issued</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Returned</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Adjustments</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Available</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Min Level</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Unit</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Last Updated</th>
                <th className="text-left px-3 py-2.5 font-semibold whitespace-nowrap">Status</th>
                <th className="text-right px-3 py-2.5 font-semibold whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="px-3 py-2.5 font-medium text-slate-900 whitespace-nowrap">{r.material_name}</td>
                  <td className="px-3 py-2.5 font-mono text-slate-600 whitespace-nowrap">{r.material_code}</td>
                  <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">{r.category}</td>
                  <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                    <div>{r.location_name}</div>
                    {r.work_order_number && (
                      <div className="text-[11px] font-mono text-[#0B4EA2]">{r.work_order_number}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{r.opening_stock}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700">{r.received_qty}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-800">{r.issued_qty}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-700">{r.returned_qty}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {r.adjustments_qty > 0 ? `+${r.adjustments_qty}` : r.adjustments_qty}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-slate-900">
                    {r.available_stock}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500">{r.min_stock_level}</td>
                  <td className="px-3 py-2.5 font-medium text-slate-700 whitespace-nowrap">{r.unit}</td>
                  <td className="px-3 py-2.5 font-mono text-slate-500 whitespace-nowrap">
                    {String(r.last_updated || '').slice(0, 16)}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <StockStatusBadge status={r.stock_status} />
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => void openLedger(r)}
                        className="text-[#0B4EA2] hover:underline font-medium inline-flex items-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" />
                        Ledger
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => openEditItemModal(r)}
                          className="text-slate-600 hover:text-[#0B4EA2] font-medium inline-flex items-center gap-1"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                      )}
                      {canRecord && (
                        <button
                          type="button"
                          onClick={() => openTxModal(String(r.id))}
                          className="text-emerald-700 hover:underline font-medium"
                        >
                          + Entry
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

      {/* Add Material Item Modal */}
      <Modal
        open={itemModalOpen}
        title="Add Site Material Item Master"
        subtitle="Define a tracked material item with unit, opening stock, and low-stock threshold."
        onClose={() => setItemModalOpen(false)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleAddItem} className="space-y-3.5">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Material Name *</label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Epoxy Zinc Primer"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Material Code (Auto if blank)</label>
              <input
                type="text"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                placeholder="e.g. PNT-EZP-01"
                className={`${inputCls} font-mono uppercase`}
              />
            </div>
            <div>
              <label className={labelCls}>Category *</label>
              <select value={newCategory} onChange={(e) => setNewCategory(e.target.value)} className={inputCls}>
                {Array.from(new Set([...CATEGORY_OPTIONS, ...(data?.categories || [])])).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Site / Location *</label>
              <select
                required
                value={newLocationId}
                onChange={(e) => {
                  const nextLoc = e.target.value;
                  setNewLocationId(nextLoc);
                  const matchingCon = contracts.find((c) => String(c.location_id) === nextLoc);
                  if (user.role !== 'admin') {
                    setNewContractId(matchingCon ? String(matchingCon.id) : '');
                  } else if (newContractId) {
                    const cur = contracts.find((c) => String(c.id) === newContractId);
                    if (cur && String(cur.location_id) !== nextLoc) setNewContractId('');
                  }
                }}
                className={inputCls}
              >
                <option value="">Select Site</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>
                Work Order {user.role !== 'admin' ? '*' : '(Optional)'}
              </label>
              <select
                required={user.role !== 'admin'}
                value={newContractId}
                onChange={(e) => {
                  const cid = e.target.value;
                  setNewContractId(cid);
                  const matched = contracts.find((c) => String(c.id) === cid);
                  if (matched) setNewLocationId(String(matched.location_id));
                }}
                className={inputCls}
              >
                {user.role === 'admin' && <option value="">-- Site-Level / General --</option>}
                {user.role !== 'admin' && <option value="">Select Assigned Work Order</option>}
                {contracts
                  .filter((c) => !newLocationId || String(c.location_id) === newLocationId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Opening Stock</label>
              <input
                type="number"
                step="0.001"
                value={newOpeningStock}
                onChange={(e) => setNewOpeningStock(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Minimum Stock Level (Alert Threshold)</label>
              <input
                type="number"
                step="0.001"
                min="0"
                value={newMinLevel}
                onChange={(e) => setNewMinLevel(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Unit *</label>
              <select value={newUnit} onChange={(e) => setNewUnit(e.target.value)} className={inputCls}>
                {UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input type="text" value={newRemarks} onChange={(e) => setNewRemarks(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setItemModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Material Item'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Material Item Modal */}
      <Modal
        open={Boolean(editItem)}
        title={editItem ? `Edit Material Master — ${editItem.material_code}` : 'Edit Material'}
        subtitle={editItem ? `${editItem.location_name} · Changes update thresholds and metadata immediately.` : undefined}
        onClose={() => setEditItem(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleEditItem} className="space-y-3.5">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className={labelCls}>Material Name *</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Category *</label>
              <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className={inputCls}>
                {Array.from(new Set([...CATEGORY_OPTIONS, ...(data?.categories || []), editCategory])).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Unit *</label>
              <select value={editUnit} onChange={(e) => setEditUnit(e.target.value)} className={inputCls}>
                {Array.from(new Set([...UNIT_OPTIONS, editUnit])).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Minimum Stock Level</label>
              <input
                type="number"
                step="0.001"
                min="0"
                value={editMinLevel}
                onChange={(e) => setEditMinLevel(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input type="text" value={editRemarks} onChange={(e) => setEditRemarks(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setEditItem(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Record Stock Transaction Modal */}
      <Modal
        open={txModalOpen}
        title="Record Material Stock Movement"
        subtitle="Receipts, Issues, Returns, Approved Adjustments, and linked inter-site Transfers (no double counting)."
        onClose={() => setTxModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleRecordTransaction} className="space-y-3.5">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className={labelCls}>Material Item *</label>
              <select required value={txItemId} onChange={(e) => setTxItemId(e.target.value)} className={inputCls}>
                <option value="">Select Material Item</option>
                {(data?.items || []).map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.material_name} ({it.material_code}) — {it.location_name} [Avail: {it.available_stock} {it.unit}]
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Transaction Type *</label>
              <select
                value={txType}
                onChange={(e) => setTxType(e.target.value as typeof txType)}
                className={inputCls}
              >
                {canManage && <option value="Received">Material Received (+)</option>}
                <option value="Issued">Material Issued / Consumed (−)</option>
                <option value="Returned">Material Returned (+)</option>
                {canManage && <option value="Transfer">Inter-Site Transfer (Linked Out + In)</option>}
                {user.role === 'admin' && <option value="Adjustment">Admin Stock Adjustment (±)</option>}
              </select>
            </div>
            <div>
              <label className={labelCls}>
                Quantity * {txType === 'Adjustment' ? '(Use + or - signed value)' : ''}
              </label>
              <input
                type="number"
                step="0.001"
                required
                value={txQty}
                onChange={(e) => setTxQty(e.target.value)}
                placeholder={txType === 'Adjustment' ? 'e.g. -5 or +10' : 'Quantity'}
                className={inputCls}
              />
            </div>
            {txType === 'Transfer' && (
              <div className="sm:col-span-2">
                <label className={labelCls}>Destination Site / Location *</label>
                <select
                  required
                  value={txTargetLocId}
                  onChange={(e) => setTxTargetLocId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">Select Destination Site</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className={labelCls}>Transaction Date *</label>
              <input type="date" required value={txDate} onChange={(e) => setTxDate(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Unit Rate (INR, optional)</label>
              <input type="number" step="0.01" min="0" value={txRate} onChange={(e) => setTxRate(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Supplier / Vendor</label>
              <input type="text" value={txSupplier} onChange={(e) => setTxSupplier(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Invoice / Delivery Challan No.</label>
              <input type="text" value={txInvoice} onChange={(e) => setTxInvoice(e.target.value)} className={inputCls} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>Remarks</label>
              <input type="text" value={txRemarks} onChange={(e) => setTxRemarks(e.target.value)} className={inputCls} />
            </div>
          </div>

          <div>
            <label className={labelCls}>Attach Invoice / Delivery Challan (PDF / Image / Excel, optional)</label>
            <FileInputWithRemove file={txProofFile} onChange={setTxProofFile} accept=".pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx,.csv" />
          </div>

          {user.role === 'admin' && txRequiresNegOverride && (
            <label className="flex items-start gap-2.5 p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 cursor-pointer">
              <input
                type="checkbox"
                checked={txAllowNegOverride}
                onChange={(e) => setTxAllowNegOverride(e.target.checked)}
                className="mt-0.5 rounded border-amber-400"
              />
              <span>
                <strong>Admin Negative Stock Override:</strong> Confirm recording this issue/transfer even though site stock will drop below zero (this override is logged in the audit trail).
              </span>
            </label>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setTxModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Recording...' : 'Save Stock Entry'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Stock Movement Ledger Modal */}
      <Modal
        open={Boolean(ledgerItem)}
        title={ledgerItem ? `Stock Movement Ledger — ${ledgerItem.material_name} (${ledgerItem.material_code})` : 'Ledger'}
        subtitle={ledgerItem ? `${ledgerItem.location_name} · Unit: ${ledgerItem.unit}` : undefined}
        onClose={() => setLedgerItem(null)}
        maxWidth="max-w-4xl"
      >
        {ledgerLoading ? (
          <div className="py-8 text-center text-sm text-slate-500">Loading movement history...</div>
        ) : ledgerData ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div className="grid grid-cols-3 gap-6 text-xs">
                <div>
                  <div className="text-slate-500">Opening Stock</div>
                  <div className="font-mono font-bold text-slate-900 mt-0.5">
                    {ledgerData.opening_stock} {ledgerItem?.unit}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Current Balance</div>
                  <div className="font-mono font-bold text-[#0B4EA2] mt-0.5">
                    {ledgerData.current_balance} {ledgerItem?.unit}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Current Status</div>
                  <div className="mt-0.5">
                    <StockStatusBadge status={ledgerData.stock_status as MaterialStockRow['stock_status']} />
                  </div>
                </div>
              </div>
              {ledgerItem && ledgerData.ledger.length > 0 && (
                <ReportExportMenu
                  label="Export Ledger"
                  reportLabel={`Stock Ledger — ${ledgerItem.material_name}`}
                  onExport={async (format: ExportFormat) => {
                    await exportStructuredReport({
                      format,
                      filenameBase: `material-ledger-${ledgerItem.material_code}-${TODAY_ISO()}`,
                      sheetName: 'Item Ledger',
                      title: `Stock Movement Ledger — ${ledgerItem.material_name} (${ledgerItem.material_code})`,
                      subtitle: `Site: ${ledgerItem.location_name} · Opening: ${ledgerData.opening_stock} ${ledgerItem.unit} · Current Balance: ${ledgerData.current_balance} ${ledgerItem.unit}`,
                      columns: [
                        'Date',
                        'Transaction Type',
                        'Qty Change',
                        'Running Balance',
                        'Unit',
                        'Unit Rate (INR)',
                        'Amount (INR)',
                        'Supplier',
                        'Invoice / Challan No.',
                        'Remarks',
                        'Recorded By',
                      ],
                      rows: ledgerData.ledger.map((tx) => [
                        tx.transaction_date,
                        tx.transaction_type,
                        tx.signed_quantity,
                        tx.running_balance,
                        tx.unit,
                        formatINRPlain(tx.unit_rate || 0),
                        formatINRPlain(tx.amount || 0),
                        tx.supplier_name || '-',
                        tx.invoice_number || '-',
                        tx.remarks || '',
                        tx.created_by_name || 'System',
                      ]),
                    });
                  }}
                />
              )}
            </div>

            {ledgerData.ledger.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">No transactions recorded yet for this material.</div>
            ) : (
              <div className="border border-slate-200 rounded-md overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Date</th>
                      <th className="text-left px-3 py-2 font-semibold">Type</th>
                      <th className="text-right px-3 py-2 font-semibold">Change</th>
                      <th className="text-right px-3 py-2 font-semibold">Balance</th>
                      <th className="text-left px-3 py-2 font-semibold">Supplier / Invoice / Transfer</th>
                      <th className="text-left px-3 py-2 font-semibold">By &amp; Attachment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ledgerData.ledger.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">{tx.transaction_date}</td>
                        <td className="px-3 py-2 font-medium whitespace-nowrap">{tx.transaction_type}</td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-semibold whitespace-nowrap ${
                            tx.signed_quantity >= 0 ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {tx.signed_quantity >= 0 ? `+${tx.signed_quantity}` : tx.signed_quantity} {tx.unit}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                          {tx.running_balance} {tx.unit}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          <div>
                            {[tx.supplier_name, tx.invoice_number && `Inv: ${tx.invoice_number}`, tx.linked_transfer_id]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </div>
                          {tx.remarks && <div className="text-[11px] text-slate-400">{tx.remarks}</div>}
                        </td>
                        <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                          <div>{tx.created_by_name || 'System'}</div>
                          {tx.proof_file_id && (
                            <button
                              type="button"
                              onClick={() =>
                                void downloadPrivateFile(
                                  tx.proof_file_id!,
                                  tx.proof_file_name || 'material-challan',
                                  'download'
                                ).catch((err: unknown) =>
                                  setError(err instanceof Error ? err.message : 'Failed to download challan/bill')
                                )
                              }
                              className="text-[#0B4EA2] hover:underline inline-flex items-center gap-1 mt-0.5"
                            >
                              <Download className="w-3 h-3" />
                              Challan/Bill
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
        ) : null}
      </Modal>
    </section>
  );
}
