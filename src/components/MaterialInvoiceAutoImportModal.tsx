import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  PackagePlus,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { exportStructuredReport, formatINR, formatINRPlain, TODAY_ISO, type ExportFormat } from '../lib/exportUtils';
import { useActiveWorkOrder } from '../lib/workOrderContext';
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

interface DetectedInvoiceItem {
  row_id: string;
  material_name: string;
  category: string;
  hsn_code: string;
  quantity: number;
  unit: string;
  unit_rate: number;
  gst_percent: number;
  amount: number;
  remarks: string;
  min_stock_level: number;
  existing_item_id: number | null;
  existing_item_code: string | null;
  existing_available_stock: number | null;
  is_duplicate: boolean;
  selected: boolean;
}

interface ParseResponse {
  proof_file_id: string;
  proof_file_name: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  invoice: {
    supplier_name: string;
    supplier_gstin: string;
    invoice_number: string;
    invoice_date: string;
    grand_total: number;
    notes: string;
  };
  items: Array<Omit<DetectedInvoiceItem, 'min_stock_level'>>;
}

interface CommitResponse {
  ok: boolean;
  items_created: number;
  items_updated: number;
  transactions_added: number;
  skipped_duplicates: Array<{ material_name: string; quantity: number; unit: string }>;
  total_amount: number;
  proof_file_id: string | null;
  saved_items: Array<{
    material_item_id: number;
    material_code: string;
    material_name: string;
    category: string;
    quantity: number;
    unit: string;
    unit_rate: number;
    amount: number;
    action: 'created' | 'stocked';
  }>;
}

const UNIT_OPTIONS = ['Litre', 'KG', 'Piece', 'Nos', 'Drum', 'Bag', 'Box', 'Set', 'Metre', 'Sqm', 'MT', 'Roll'];
const CATEGORY_OPTIONS = [
  'Paints & Primers',
  'Thinner & Solvents',
  'Abrasives & Grit',
  'Scaffolding',
  'PPE & Safety',
  'Tools & Consumables',
  'Hardware',
  'General',
];

export function MaterialInvoiceAutoImportModal({
  open,
  onClose,
  isAdmin,
  locations,
  contracts,
  onCommitted,
}: {
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
  locations: LocOpt[];
  contracts: ConOpt[];
  onCommitted: () => void;
}) {
  const { activeContract, activeContractId } = useActiveWorkOrder();

  const [step, setStep] = useState<'upload' | 'review' | 'done'>('upload');
  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState('');

  // Extracted editable fields
  const [proofFileId, setProofFileId] = useState('');
  const [proofFileName, setProofFileName] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierGstin, setSupplierGstin] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(TODAY_ISO());
  const [paymentStatus, setPaymentStatus] = useState<'Paid' | 'Pending'>('Paid');
  const [headerRemarks, setHeaderRemarks] = useState('');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [items, setItems] = useState<DetectedInvoiceItem[]>([]);
  const [commitResult, setCommitResult] = useState<CommitResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (step === 'upload') {
      const defContract = activeContractId || (!isAdmin && contracts[0] ? String(contracts[0].id) : '');
      const matchedContract = contracts.find((c) => String(c.id) === defContract);
      const defLoc = activeContract
        ? String(activeContract.location_id)
        : matchedContract
        ? String(matchedContract.location_id)
        : locations[0]
        ? String(locations[0].id)
        : '';
      setContractId(defContract);
      setLocationId(defLoc);
    }
  }, [open, activeContract, activeContractId, contracts, locations, isAdmin, step]);

  function resetAll() {
    setStep('upload');
    setInvoiceFile(null);
    setError('');
    setProofFileId('');
    setProofFileName('');
    setSupplierName('');
    setSupplierGstin('');
    setInvoiceNumber('');
    setInvoiceDate(TODAY_ISO());
    setPaymentStatus('Paid');
    setHeaderRemarks('');
    setSkipDuplicates(true);
    setItems([]);
    setCommitResult(null);
  }

  function handleClose() {
    resetAll();
    onClose();
  }

  const filteredContracts = contracts.filter((c) => !locationId || String(c.location_id) === locationId);
  const selectedLocationName = locations.find((l) => String(l.id) === locationId)?.name || 'Selected Site';
  const selectedContractNo = contracts.find((c) => String(c.id) === contractId)?.work_order_number || '';

  async function handleParseInvoice(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!invoiceFile) {
      setError('Please select a material invoice file (PDF, JPG, PNG, or WebP).');
      return;
    }
    if (!locationId) {
      setError('Please select a Site/Location (or Work Order) before detecting items.');
      return;
    }
    if (!isAdmin && !contractId) {
      setError('Please select one of your assigned Work Orders.');
      return;
    }

    setParsing(true);
    try {
      const fd = new FormData();
      fd.append('invoice_file', invoiceFile);
      fd.append('location_id', locationId);
      if (contractId) fd.append('contract_id', contractId);

      const res = await apiFetch<ParseResponse>('/api/material-stock/invoice-parse', {
        method: 'POST',
        body: fd,
      });

      setProofFileId(res.proof_file_id);
      setProofFileName(res.proof_file_name);
      setLocationId(String(res.location_id));
      if (res.contract_id) setContractId(String(res.contract_id));
      setSupplierName(res.invoice.supplier_name || '');
      setSupplierGstin(res.invoice.supplier_gstin || '');
      setInvoiceNumber(res.invoice.invoice_number || '');
      setInvoiceDate(res.invoice.invoice_date || TODAY_ISO());
      setHeaderRemarks(res.invoice.notes || '');
      setItems(
        (res.items || []).map((row) => ({
          ...row,
          min_stock_level: 5,
        }))
      );
      setStep('review');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to auto-detect invoice data');
    } finally {
      setParsing(false);
    }
  }

  function updateRow(rowId: string, patch: Partial<DetectedInvoiceItem>) {
    setItems((prev) =>
      prev.map((row) => {
        if (row.row_id !== rowId) return row;
        const next = { ...row, ...patch };
        if ('quantity' in patch || 'unit_rate' in patch) {
          const q = Number(next.quantity) || 0;
          const r = Number(next.unit_rate) || 0;
          if (q > 0 && r > 0) {
            next.amount = Math.round(q * r * 100) / 100;
          }
        }
        return next;
      })
    );
  }

  function addManualRow() {
    setItems((prev) => [
      ...prev,
      {
        row_id: `manual-${Date.now()}-${prev.length + 1}`,
        material_name: '',
        category: 'Paints & Primers',
        hsn_code: '',
        quantity: 1,
        unit: 'Litre',
        unit_rate: 0,
        gst_percent: 0,
        amount: 0,
        remarks: '',
        min_stock_level: 5,
        existing_item_id: null,
        existing_item_code: null,
        existing_available_stock: null,
        is_duplicate: false,
        selected: true,
      },
    ]);
  }

  function removeRow(rowId: string) {
    setItems((prev) => prev.filter((r) => r.row_id !== rowId));
  }

  const selectedItems = items.filter((r) => r.selected && r.material_name.trim().length >= 2 && Number(r.quantity) > 0);
  const selectedTotal = Math.round(selectedItems.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;

  async function handleCommitStock() {
    setError('');
    if (selectedItems.length === 0) {
      setError('Select at least one valid material item (with name and quantity > 0) to stock.');
      return;
    }

    setCommitting(true);
    try {
      const res = await apiFetch<CommitResponse>('/api/material-stock/invoice-commit', {
        method: 'POST',
        body: {
          location_id: Number(locationId),
          contract_id: contractId ? Number(contractId) : null,
          supplier_name: supplierName.trim(),
          invoice_number: invoiceNumber.trim(),
          invoice_date: invoiceDate,
          payment_status: paymentStatus,
          proof_file_id: proofFileId || null,
          remarks: [headerRemarks.trim(), supplierGstin.trim() ? `GSTIN: ${supplierGstin.trim()}` : '']
            .filter(Boolean)
            .join(' · '),
          skip_duplicates: skipDuplicates,
          items: selectedItems.map((r) => ({
            material_name: r.material_name.trim(),
            category: r.category,
            quantity: Number(r.quantity),
            unit: r.unit,
            unit_rate: Number(r.unit_rate) || 0,
            amount: Number(r.amount) || 0,
            min_stock_level: Number(r.min_stock_level) || 0,
            existing_item_id: r.existing_item_id,
            remarks: r.remarks.trim(),
          })),
        },
      });
      setCommitResult(res);
      setStep('done');
      onCommitted();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save invoice items into stock');
    } finally {
      setCommitting(false);
    }
  }

  async function handleExportPreview(format: ExportFormat) {
    const rows = (step === 'done' && commitResult ? commitResult.saved_items : selectedItems).map((r) => [
      invoiceDate,
      invoiceNumber || '-',
      supplierName || '-',
      selectedLocationName,
      selectedContractNo || 'General',
      'material_code' in r ? r.material_code : r.existing_item_code || 'NEW',
      r.material_name,
      r.category,
      r.quantity,
      r.unit,
      formatINRPlain(r.unit_rate),
      formatINRPlain(r.amount),
      paymentStatus,
    ]);

    await exportStructuredReport({
      format,
      filenameBase: `material-invoice-${(invoiceNumber || TODAY_ISO()).replace(/[^a-zA-Z0-9_-]+/g, '_')}`,
      sheetName: 'Invoice Stock Items',
      title: `Material Invoice Stock Entry${invoiceNumber ? ` — ${invoiceNumber}` : ''}`,
      subtitle: `Supplier: ${supplierName || 'N/A'} · Site: ${selectedLocationName}${selectedContractNo ? ` · WO: ${selectedContractNo}` : ''} · Date: ${invoiceDate}`,
      columns: [
        'Invoice Date',
        'Invoice No.',
        'Supplier',
        'Site / Location',
        'Work Order',
        'Item Code',
        'Material Name',
        'Category',
        'Qty',
        'Unit',
        'Rate (INR)',
        'Amount (INR)',
        'Payment Status',
      ],
      rows,
    });
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Upload Material Invoice — Auto-Detect & Stock"
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        {/* Step Indicator */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 pb-2 border-b border-slate-200">
          <span className={step === 'upload' ? 'font-bold text-[#0B4EA2]' : 'text-slate-500'}>
            1. Upload Invoice (PDF / Photo)
          </span>
          <span aria-hidden="true">→</span>
          <span className={step === 'review' ? 'font-bold text-[#0B4EA2]' : 'text-slate-500'}>
            2. Review Auto-Detected Items
          </span>
          <span aria-hidden="true">→</span>
          <span className={step === 'done' ? 'font-bold text-emerald-700' : 'text-slate-500'}>
            3. Stock Updated &amp; Export
          </span>
        </div>

        {/* ==================== STEP 1: UPLOAD ==================== */}
        {step === 'upload' && (
          <form onSubmit={handleParseInvoice} className="space-y-4">
            <div className="rounded-lg bg-blue-50/70 border border-blue-200 p-3.5 text-xs text-slate-700 space-y-1">
              <div className="font-semibold text-[#0B4EA2] flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 shrink-0" />
                <span>Automatic Invoice-to-Stock Detection</span>
              </div>
              <p>
                Upload any supplier Tax Invoice, Bill, or Delivery Challan (PDF, JPG, PNG, or WebP). The system
                automatically reads Supplier Name, Invoice Number, Date, Material Names, Quantities, Units, Rates,
                and Amounts, matches existing stock items, and adds them directly to your Site &amp; Work Order stock.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Site / Location *</label>
                <select
                  required
                  value={locationId}
                  onChange={(e) => {
                    const nextLoc = e.target.value;
                    setLocationId(nextLoc);
                    const matching = contracts.filter((c) => String(c.location_id) === nextLoc);
                    if (contractId && !matching.some((c) => String(c.id) === contractId)) {
                      setContractId(matching[0] ? String(matching[0].id) : '');
                    }
                  }}
                  className={inputCls}
                >
                  <option value="">Select Site / Location</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Work Order {isAdmin ? '(Recommended)' : '*'}</label>
                <select
                  required={!isAdmin}
                  value={contractId}
                  onChange={(e) => {
                    const nextCid = e.target.value;
                    setContractId(nextCid);
                    const found = contracts.find((c) => String(c.id) === nextCid);
                    if (found) setLocationId(String(found.location_id));
                  }}
                  className={inputCls}
                >
                  {isAdmin && <option value="">Site-wide / General Stock</option>}
                  {filteredContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                      {c.client_name ? ` — ${c.client_name}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Upload Supplier Invoice (PDF / Image) *</label>
                <FileInputWithRemove
                  file={invoiceFile}
                  onChange={setInvoiceFile}
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                />
                <p className="text-[11px] text-slate-500 mt-1">Max 15 MB · PDF, JPG, PNG, or WebP</p>
              </div>
              <div>
                <label className={labelCls}>Default Payment Status</label>
                <select
                  value={paymentStatus}
                  onChange={(e) => setPaymentStatus(e.target.value === 'Pending' ? 'Pending' : 'Paid')}
                  className={inputCls}
                >
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending Supplier Payment</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  You can adjust this again after reviewing the detected invoice items.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={handleClose} className={secondaryBtnCls} disabled={parsing}>
                Cancel
              </button>
              <button type="submit" className={primaryBtnCls} disabled={parsing || !invoiceFile}>
                {parsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Detecting Invoice Items...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4" />
                    <span>Auto-Detect Invoice Data</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}

        {/* ==================== STEP 2: REVIEW & EDIT ==================== */}
        {step === 'review' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900">
                  Attached Invoice: <span className="text-[#0B4EA2]">{proofFileName}</span>
                </div>
                <div className="text-slate-600">
                  Target Site: <strong>{selectedLocationName}</strong>
                  {selectedContractNo ? (
                    <>
                      {' '}
                      · Work Order: <strong>{selectedContractNo}</strong>
                    </>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <ReportExportMenu
                  onExport={handleExportPreview}
                  label="Export Detected"
                  reportLabel="Detected Invoice Items"
                />
                <button
                  type="button"
                  onClick={() => setStep('upload')}
                  className={secondaryBtnCls}
                >
                  Upload Different File
                </button>
              </div>
            </div>

            {/* Editable Invoice Header Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="lg:col-span-2">
                <label className={labelCls}>Supplier / Vendor Name</label>
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder="Detected supplier name"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Invoice / Bill No.</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="INV-001"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Invoice Date</label>
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Payment Status</label>
                <select
                  value={paymentStatus}
                  onChange={(e) => setPaymentStatus(e.target.value === 'Pending' ? 'Pending' : 'Paid')}
                  className={inputCls}
                >
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending</option>
                </select>
              </div>
            </div>

            {/* Detected Items Editable Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800">
                  Detected Material Line Items ({selectedItems.length} of {items.length} selected · Total:{' '}
                  <span className="font-mono text-[#0B4EA2]">{formatINR(selectedTotal)}</span>)
                </div>
                <button type="button" onClick={addManualRow} className={secondaryBtnCls}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Row</span>
                </button>
              </div>

              {items.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500">
                  No line items were automatically found in this invoice. Click <strong>Add Row</strong> to enter
                  items manually or upload a clearer invoice scan.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500 z-10">
                      <tr>
                        <th className="py-2 px-2.5 w-8">
                          <input
                            type="checkbox"
                            checked={items.length > 0 && items.every((r) => r.selected)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setItems((prev) => prev.map((r) => ({ ...r, selected: checked })));
                            }}
                            aria-label="Select all items"
                          />
                        </th>
                        <th className="py-2 px-2.5 min-w-[200px]">Material Name &amp; Stock Match</th>
                        <th className="py-2 px-2.5 min-w-[140px]">Category</th>
                        <th className="py-2 px-2.5 w-24">Qty</th>
                        <th className="py-2 px-2.5 w-28">Unit</th>
                        <th className="py-2 px-2.5 w-28">Rate (INR)</th>
                        <th className="py-2 px-2.5 w-28">Amount (INR)</th>
                        <th className="py-2 px-2.5 w-20">Min Alert</th>
                        <th className="py-2 px-2.5 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {items.map((row) => (
                        <tr key={row.row_id} className={row.is_duplicate ? 'bg-amber-50/50' : 'hover:bg-slate-50/70'}>
                          <td className="py-2 px-2.5 align-top pt-3">
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={(e) => updateRow(row.row_id, { selected: e.target.checked })}
                              aria-label={`Select ${row.material_name}`}
                            />
                          </td>
                          <td className="py-2 px-2.5 align-top space-y-1">
                            <input
                              type="text"
                              value={row.material_name}
                              onChange={(e) => updateRow(row.row_id, { material_name: e.target.value })}
                              placeholder="Material description"
                              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-[#0B4EA2]"
                            />
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              {row.is_duplicate ? (
                                <span className="inline-flex items-center gap-1 text-amber-800 font-medium">
                                  <AlertTriangle className="w-3 h-3" />
                                  Already recorded for this invoice &amp; qty
                                </span>
                              ) : row.existing_item_id ? (
                                <span className="text-emerald-700 font-medium">
                                  Matches existing stock ({row.existing_item_code} · Avail:{' '}
                                  {row.existing_available_stock} {row.unit})
                                </span>
                              ) : (
                                <span className="text-[#0B4EA2] font-medium">
                                  New stock item (auto-creates master)
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <select
                              value={row.category}
                              onChange={(e) => updateRow(row.row_id, { category: e.target.value })}
                              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded"
                            >
                              {CATEGORY_OPTIONS.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <input
                              type="number"
                              step="any"
                              min="0.001"
                              value={row.quantity}
                              onChange={(e) => updateRow(row.row_id, { quantity: Number(e.target.value) })}
                              className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-right"
                            />
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <select
                              value={UNIT_OPTIONS.includes(row.unit) ? row.unit : 'Nos'}
                              onChange={(e) => updateRow(row.row_id, { unit: e.target.value })}
                              className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded"
                            >
                              {UNIT_OPTIONS.map((u) => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={row.unit_rate}
                              onChange={(e) => updateRow(row.row_id, { unit_rate: Number(e.target.value) })}
                              className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-right"
                            />
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={row.amount}
                              onChange={(e) => updateRow(row.row_id, { amount: Number(e.target.value) })}
                              className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-right"
                            />
                          </td>
                          <td className="py-2 px-2.5 align-top">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={row.min_stock_level}
                              disabled={Boolean(row.existing_item_id)}
                              onChange={(e) => updateRow(row.row_id, { min_stock_level: Number(e.target.value) })}
                              className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded text-right disabled:bg-slate-100 disabled:text-slate-400"
                              title="Minimum stock threshold (for newly created items)"
                            />
                          </td>
                          <td className="py-2 px-2.5 align-top pt-2.5">
                            <button
                              type="button"
                              onClick={() => removeRow(row.row_id)}
                              className="text-slate-400 hover:text-red-600 p-1"
                              title="Remove row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={(e) => setSkipDuplicates(e.target.checked)}
                />
                <span>Skip duplicate items if same Invoice No. + Material + Qty is already stocked</span>
              </label>

              <div className="flex items-center gap-2">
                <button type="button" onClick={handleClose} className={secondaryBtnCls} disabled={committing}>
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCommitStock}
                  className={primaryBtnCls}
                  disabled={committing || selectedItems.length === 0}
                >
                  {committing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving to Stock...</span>
                    </>
                  ) : (
                    <>
                      <PackagePlus className="w-4 h-4" />
                      <span>Save {selectedItems.length} Item(s) to Stock</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== STEP 3: STOCK SAVED + EXPORT ==================== */}
        {step === 'done' && commitResult && (
          <div className="space-y-4">
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="space-y-1 text-sm">
                <div className="font-bold text-emerald-900">
                  Invoice Auto-Stocked Successfully ({commitResult.transactions_added} item(s) added)
                </div>
                <p className="text-xs text-emerald-800">
                  New stock items created: <strong>{commitResult.items_created}</strong> · Existing items updated:{' '}
                  <strong>{commitResult.items_updated}</strong> · Total Value:{' '}
                  <strong className="font-mono">{formatINR(commitResult.total_amount)}</strong>
                  {commitResult.skipped_duplicates.length > 0 && (
                    <> · Duplicates skipped: <strong>{commitResult.skipped_duplicates.length}</strong></>
                  )}
                </p>
              </div>
            </div>

            {commitResult.saved_items.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[300px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Code</th>
                      <th className="py-2 px-3">Material Name</th>
                      <th className="py-2 px-3">Category</th>
                      <th className="py-2 px-3 text-right">Stocked Qty</th>
                      <th className="py-2 px-3 text-right">Rate (INR)</th>
                      <th className="py-2 px-3 text-right">Amount (INR)</th>
                      <th className="py-2 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {commitResult.saved_items.map((item) => (
                      <tr key={`${item.material_item_id}-${item.quantity}`}>
                        <td className="py-2 px-3 font-mono text-slate-600">{item.material_code}</td>
                        <td className="py-2 px-3 font-medium text-slate-900">{item.material_name}</td>
                        <td className="py-2 px-3 text-slate-600">{item.category}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700">
                          +{item.quantity} {item.unit}
                        </td>
                        <td className="py-2 px-3 text-right font-mono">{formatINR(item.unit_rate)}</td>
                        <td className="py-2 px-3 text-right font-mono font-medium">{formatINR(item.amount)}</td>
                        <td className="py-2 px-3 text-slate-600">
                          {item.action === 'created' ? 'New Stock Item Created' : 'Added to Existing Stock'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
              <div className="flex items-center gap-2">
                <ReportExportMenu
                  onExport={handleExportPreview}
                  label="Export Stocked Invoice"
                  reportLabel="Material Invoice Stock Receipt"
                />
                <button type="button" onClick={resetAll} className={secondaryBtnCls}>
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Upload Another Invoice</span>
                </button>
              </div>
              <button type="button" onClick={handleClose} className={primaryBtnCls}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
