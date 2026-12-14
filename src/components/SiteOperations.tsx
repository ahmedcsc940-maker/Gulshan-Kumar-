import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { apiFetch, computeClearFields, isSupervisorUser, type AuthUser } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { MaterialStockOverview } from './MaterialStockOverview';
import { MaterialInvoiceAutoImportModal } from './MaterialInvoiceAutoImportModal';
import { MaterialManagementWorkspace } from './MaterialManagementWorkspace';
import { exportStructuredReport, formatINR, formatINRPlain, TODAY_ISO, type ExportFormat } from '../lib/exportUtils';
import {
  ConfirmDeleteModal,
  dangerBtnCls,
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

// ==================== PAINTING WORK MANAGEMENT ====================

interface PaintingRow {
  id: number;
  location_id: number;
  location_name: string;
  contract_id: number;
  work_order_number: string;
  work_date: string;
  work_description: string;
  measurement_details: string;
  area: number;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
  progress_percent: number;
  daily_progress_notes: string;
}

export function PaintingModule({ isAdmin = false }: { isAdmin?: boolean }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const [records, setRecords] = useState<PaintingRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [filterLoc, setFilterLoc] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PaintingRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PaintingRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [form, setForm] = useState({
    location_id: '',
    contract_id: '',
    work_date: TODAY_ISO(),
    work_description: '',
    measurement_details: '',
    area: '',
    unit: 'sq.ft',
    quantity: '1',
    rate: '',
    progress_percent: '0',
    daily_progress_notes: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [pRes, lRes, cRes] = await Promise.all([
        apiFetch<{ records: PaintingRow[] }>(`/api/painting${filterLoc ? `?location_id=${filterLoc}` : ''}`),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setRecords(pRes.records || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load painting work records');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [filterLoc]);

  const filteredContracts = contracts.filter(
    (c) => !form.location_id || c.location_id === Number(form.location_id)
  );
  const calcArea = Number(form.area) || 0;
  const calcQty = Number(form.quantity) || 1;
  const calcRate = Number(form.rate) || 0;
  const previewAmount = (calcArea > 0 ? calcArea * calcQty * calcRate : calcQty * calcRate);

  function openEdit(r: PaintingRow) {
    setEditing(r);
    setForm({
      location_id: String(r.location_id),
      contract_id: String(r.contract_id),
      work_date: r.work_date,
      work_description: r.work_description,
      measurement_details: r.measurement_details || '',
      area: String(r.area),
      unit: r.unit || 'sq.ft',
      quantity: String(r.quantity),
      rate: String(r.rate),
      progress_percent: String(r.progress_percent),
      daily_progress_notes: r.daily_progress_notes || '',
    });
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const clear_fields = editing
        ? computeClearFields(editing as unknown as Record<string, unknown>, form, [
            'measurement_details',
            'daily_progress_notes',
          ])
        : [];
      const payload = {
        ...form,
        location_id: Number(form.location_id),
        contract_id: Number(form.contract_id),
        area: form.area === '' && editing ? editing.area : Number(form.area) || 0,
        quantity: form.quantity === '' && editing ? editing.quantity : Number(form.quantity) || 1,
        rate: form.rate === '' && editing ? editing.rate : Number(form.rate) || 0,
        progress_percent:
          form.progress_percent === '' && editing ? editing.progress_percent : Number(form.progress_percent) || 0,
        clear_fields,
      };
      if (editing) {
        await apiFetch(`/api/painting/${editing.id}`, { method: 'PUT', body: payload });
        setSuccess('Painting work entry updated');
      } else {
        await apiFetch('/api/painting', { method: 'POST', body: payload });
        setSuccess('Painting work entry saved');
      }
      setModalOpen(false);
      setEditing(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save entry');
    }
  }

  async function confirmDelete(reason: string) {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/painting/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason },
      });
      setSuccess('Painting work entry archived (recoverable by Admin)');
      setDeleteTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    } finally {
      setDeleting(false);
    }
  }

  const totalArea = records.reduce((s, r) => s + r.area * r.quantity, 0);
  const totalAmount = records.reduce((s, r) => s + r.amount, 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Painting Work Management"
        subtitle="Record painting measurements, area, quantity, rate, INR valuation, and daily site progress."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterLoc}
              onChange={(e) => setFilterLoc(e.target.value)}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
            >
              <option value="">All Locations</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <ReportExportMenu
              label="Export Report"
              reportLabel="Painting Work & Measurements"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `painting-report-${TODAY_ISO()}`,
                  sheetName: 'Painting Work',
                  title: 'Painting Work Measurements & Progress Report',
                  subtitle: filterLoc
                    ? `Location: ${locations.find((l) => String(l.id) === filterLoc)?.name || 'Filtered Site'}`
                    : 'All Authorized Locations',
                  columns: [
                    'Date',
                    'Location',
                    'Work Order',
                    'Description',
                    'Measurements',
                    'Area',
                    'Unit',
                    'Qty',
                    'Rate (INR)',
                    'Amount (INR)',
                    'Progress (%)',
                    'Notes',
                  ],
                  rows: records.map((r) => [
                    r.work_date,
                    r.location_name,
                    r.work_order_number,
                    r.work_description,
                    r.measurement_details,
                    r.area,
                    r.unit,
                    r.quantity,
                    r.rate,
                    r.amount,
                    r.progress_percent,
                    r.daily_progress_notes,
                  ]),
                  pdfColumns: ['Date', 'Location', 'Work Order', 'Description', 'Area', 'Rate', 'Amount', 'Progress'],
                  pdfRows: records.map((r) => [
                    r.work_date,
                    r.location_name,
                    r.work_order_number,
                    r.work_description,
                    `${r.area} ${r.unit}`,
                    formatINRPlain(r.rate),
                    formatINRPlain(r.amount),
                    `${r.progress_percent}%`,
                  ]),
                })
              }
            />
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                const defaultLoc = activeContract
                  ? String(activeContract.location_id)
                  : locations[0]
                  ? String(locations[0].id)
                  : '';
                const defaultCon = activeContractId
                  ? contracts.find((c) => String(c.id) === activeContractId)
                  : contracts.find((c) => !defaultLoc || c.location_id === Number(defaultLoc));
                setForm({
                  location_id: defaultLoc,
                  contract_id: activeContractId || (defaultCon ? String(defaultCon.id) : ''),
                  work_date: TODAY_ISO(),
                  work_description: '',
                  measurement_details: '',
                  area: '',
                  unit: 'sq.ft',
                  quantity: '1',
                  rate: '',
                  progress_percent: '0',
                  daily_progress_notes: '',
                });
                setModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Log Painting Work
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCell label="Total Entries" value={records.length} />
        <StatCell label="Total Measured Area" value={totalArea.toLocaleString('en-IN')} subtext="Combined area × qty" />
        <StatCell label="Total Painting Valuation" value={formatINR(totalAmount)} tone="positive" />
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading painting records...</div>
      ) : records.length === 0 ? (
        <EmptyState
          title="No painting work logged yet"
          description="Record daily surface preparation, primer, epoxy coating measurements, area, rates, and progress notes."
          actionLabel="Log First Painting Entry"
          onAction={() => setModalOpen(true)}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4">Work &amp; Measurement</th>
                <th className="py-3 px-4 text-right">Area / Qty</th>
                <th className="py-3 px-4 text-right">Rate</th>
                <th className="py-3 px-4 text-right">Amount (INR)</th>
                <th className="py-3 px-4 text-right">Progress</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {records.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">{r.work_date}</td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.location_name}</div>
                    <div className="text-xs text-slate-500 font-mono">{r.work_order_number}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.work_description}</div>
                    {r.measurement_details && <div className="text-xs text-slate-500">{r.measurement_details}</div>}
                    {r.daily_progress_notes && (
                      <div className="text-xs text-slate-600 mt-0.5">Note: {r.daily_progress_notes}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                    {r.area} {r.unit} × {r.quantity}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(r.rate)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatINR(r.amount)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{r.progress_percent}%</td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => openEdit(r)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    {isAdmin && (
                      <button type="button" onClick={() => setDeleteTarget(r)} className={dangerBtnCls}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={editing ? 'Edit Painting Work Entry' : 'Log Painting Work & Daily Progress'}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Location</label>
              <select
                required
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value, contract_id: '' })}
                className={inputCls}
              >
                <option value="">-- Select Location --</option>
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
                value={form.contract_id}
                onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Contract --</option>
                {filteredContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Work Date</label>
              <input
                type="date"
                required
                value={form.work_date}
                onChange={(e) => setForm({ ...form, work_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Daily Progress (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                value={form.progress_percent}
                onChange={(e) => setForm({ ...form, progress_percent: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Painting Work Description</label>
            <input
              type="text"
              required
              value={form.work_description}
              onChange={(e) => setForm({ ...form, work_description: e.target.value })}
              placeholder="e.g. Storage Tank #3 Exterior Epoxy Primer Coat"
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Measurement Details (L × W / Elevation / Structure)</label>
            <input
              type="text"
              value={form.measurement_details}
              onChange={(e) => setForm({ ...form, measurement_details: e.target.value })}
              placeholder="e.g. 40ft × 25ft wall bays"
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Area</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.area}
                onChange={(e) => setForm({ ...form, area: e.target.value })}
                placeholder="1000"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Unit</label>
              <select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} className={inputCls}>
                <option value="sq.ft">sq.ft</option>
                <option value="sq.m">sq.m</option>
                <option value="r.ft">r.ft</option>
                <option value="r.m">r.m</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Quantity</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Rate (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={form.rate}
                onChange={(e) => setForm({ ...form, rate: e.target.value })}
                placeholder="45"
                className={inputCls}
              />
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-2.5 flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">Calculated Amount</span>
            <span className="text-base font-semibold font-mono tabular-nums text-slate-900">
              {formatINR(previewAmount)}
            </span>
          </div>

          <div>
            <label className={labelCls}>Daily Progress Report Notes</label>
            <textarea
              rows={2}
              value={form.daily_progress_notes}
              onChange={(e) => setForm({ ...form, daily_progress_notes: e.target.value })}
              placeholder="Completed blasting and first coat, inspected by client QA..."
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Update Entry' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        title="Archive Painting Work Entry"
        itemLabel={deleteTarget ? `${deleteTarget.work_description} (${deleteTarget.work_date})` : ''}
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

// ==================== SCAFFOLDING WORK MANAGEMENT ====================

interface ScaffoldingRow {
  id: number;
  location_id: number;
  contract_id: number;
  location_name: string;
  work_order_number: string;
  record_date: string;
  record_type: 'Issue' | 'Return' | 'Progress';
  material_name: string;
  measurement: string;
  quantity: number;
  unit: string;
  challan_number: string;
  expense_amount: number;
  progress_notes: string;
}

interface ScaffoldingInv {
  location_id: number;
  location_name: string;
  material_name: string;
  unit: string;
  total_issued: number;
  total_returned: number;
  net_on_site: number;
  total_expense: number;
}

export function ScaffoldingModule({ isAdmin = false }: { isAdmin?: boolean }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const [records, setRecords] = useState<ScaffoldingRow[]>([]);
  const [inventory, setInventory] = useState<ScaffoldingInv[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [tab, setTab] = useState<'records' | 'inventory'>('records');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScaffoldingRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScaffoldingRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [form, setForm] = useState({
    location_id: '',
    contract_id: '',
    record_date: TODAY_ISO(),
    record_type: 'Issue' as 'Issue' | 'Return' | 'Progress',
    material_name: '',
    measurement: '',
    quantity: '',
    unit: 'Nos',
    challan_number: '',
    expense_amount: '0',
    progress_notes: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [sRes, lRes, cRes] = await Promise.all([
        apiFetch<{ records: ScaffoldingRow[]; inventorySummary: ScaffoldingInv[] }>('/api/scaffolding'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setRecords(sRes.records || []);
      setInventory(sRes.inventorySummary || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load scaffolding records');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  const filteredContracts = contracts.filter(
    (c) => !form.location_id || c.location_id === Number(form.location_id)
  );

  function openEdit(r: ScaffoldingRow) {
    setEditing(r);
    setForm({
      location_id: String(r.location_id),
      contract_id: String(r.contract_id),
      record_date: r.record_date,
      record_type: r.record_type,
      material_name: r.material_name,
      measurement: r.measurement || '',
      quantity: String(r.quantity),
      unit: r.unit || 'Nos',
      challan_number: r.challan_number || '',
      expense_amount: String(r.expense_amount),
      progress_notes: r.progress_notes || '',
    });
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const clear_fields = editing
        ? computeClearFields(editing as unknown as Record<string, unknown>, form, [
            'measurement',
            'challan_number',
            'progress_notes',
          ])
        : [];
      const payload = {
        ...form,
        location_id: Number(form.location_id),
        contract_id: Number(form.contract_id),
        quantity: form.quantity === '' && editing ? editing.quantity : Number(form.quantity) || 0,
        expense_amount:
          form.expense_amount === '' && editing ? editing.expense_amount : Number(form.expense_amount) || 0,
        clear_fields,
      };
      if (editing) {
        await apiFetch(`/api/scaffolding/${editing.id}`, { method: 'PUT', body: payload });
        setSuccess('Scaffolding entry updated');
      } else {
        await apiFetch('/api/scaffolding', { method: 'POST', body: payload });
        setSuccess('Scaffolding entry recorded');
      }
      setModalOpen(false);
      setEditing(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save record');
    }
  }

  async function confirmDelete(reason: string) {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/scaffolding/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason },
      });
      setSuccess('Scaffolding entry archived (recoverable by Admin)');
      setDeleteTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    } finally {
      setDeleting(false);
    }
  }

  const totalExpense = records.reduce((s, r) => s + r.expense_amount, 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Scaffolding Work Management"
        subtitle="Manage scaffolding material issue/return records, structural measurements, work progress, and site expenses."
        actions={
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              const locId = activeContract
                ? String(activeContract.location_id)
                : locations[0]
                ? String(locations[0].id)
                : '';
              const con = activeContractId
                ? contracts.find((c) => String(c.id) === activeContractId)
                : contracts.find((c) => !locId || c.location_id === Number(locId));
              setForm({
                location_id: locId,
                contract_id: activeContractId || (con ? String(con.id) : ''),
                record_date: TODAY_ISO(),
                record_type: 'Issue',
                material_name: '',
                measurement: '',
                quantity: '',
                unit: 'Nos',
                challan_number: '',
                expense_amount: '0',
                progress_notes: '',
              });
              setModalOpen(true);
            }}
            className={primaryBtnCls}
          >
            <Plus className="w-4 h-4" />
            Add Scaffolding Entry
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCell label="Total Scaffolding Entries" value={records.length} />
        <StatCell label="Tracked Material Types" value={inventory.length} />
        <StatCell label="Scaffolding Expenses" value={formatINR(totalExpense)} />
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        <button
          type="button"
          onClick={() => setTab('records')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'records' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Issue / Return / Progress Log
        </button>
        <button
          type="button"
          onClick={() => setTab('inventory')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'inventory' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Site Balance Summary
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading scaffolding records...</div>
      ) : records.length === 0 ? (
        <EmptyState
          title="No scaffolding records yet"
          description="Log scaffolding pipe/clamp issues, site returns, cubic meter erection progress, and associated costs."
          actionLabel="Add First Scaffolding Record"
          onAction={() => setModalOpen(true)}
        />
      ) : tab === 'records' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Type</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4">Material &amp; Measurement</th>
                <th className="py-3 px-4 text-right">Quantity</th>
                <th className="py-3 px-4">Challan #</th>
                <th className="py-3 px-4 text-right">Expense (INR)</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {records.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">{r.record_date}</td>
                  <td className="py-3 px-4">
                    <StatusText status={r.record_type} />
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.location_name}</div>
                    <div className="text-xs text-slate-500 font-mono">{r.work_order_number}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.material_name}</div>
                    {r.measurement && <div className="text-xs text-slate-500">{r.measurement}</div>}
                    {r.progress_notes && <div className="text-xs text-slate-600">{r.progress_notes}</div>}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                    {r.quantity} {r.unit}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600">{r.challan_number || '—'}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(r.expense_amount)}</td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => openEdit(r)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    {isAdmin && (
                      <button type="button" onClick={() => setDeleteTarget(r)} className={dangerBtnCls}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Location</th>
                <th className="py-3 px-4">Scaffolding Material</th>
                <th className="py-3 px-4 text-right">Total Issued</th>
                <th className="py-3 px-4 text-right">Total Returned</th>
                <th className="py-3 px-4 text-right">Net On Site</th>
                <th className="py-3 px-4 text-right">Expense (INR)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {inventory.map((inv, idx) => (
                <tr key={idx} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-medium text-slate-900">{inv.location_name}</td>
                  <td className="py-3 px-4 text-slate-700">{inv.material_name}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {inv.total_issued} {inv.unit}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {inv.total_returned} {inv.unit}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                    {inv.net_on_site} {inv.unit}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(inv.total_expense)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={editing ? 'Edit Scaffolding Record' : 'Add Scaffolding Record'}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Location</label>
              <select
                required
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value, contract_id: '' })}
                className={inputCls}
              >
                <option value="">-- Select Location --</option>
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
                value={form.contract_id}
                onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Contract --</option>
                {filteredContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Record Type</label>
              <select
                value={form.record_type}
                onChange={(e) => setForm({ ...form, record_type: e.target.value as 'Issue' | 'Return' | 'Progress' })}
                className={inputCls}
              >
                <option value="Issue">Material Issue</option>
                <option value="Return">Material Return</option>
                <option value="Progress">Erection / Dismantling Progress</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Date</label>
              <input
                type="date"
                required
                value={form.record_date}
                onChange={(e) => setForm({ ...form, record_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Material / Structure Name</label>
              <input
                type="text"
                required
                value={form.material_name}
                onChange={(e) => setForm({ ...form, material_name: e.target.value })}
                placeholder="e.g. MS Scaffolding Pipe 6m / Swivel Coupler"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Measurement / Size</label>
              <input
                type="text"
                value={form.measurement}
                onChange={(e) => setForm({ ...form, measurement: e.target.value })}
                placeholder="e.g. 40mm NB × 6m or 120 cu.m"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Quantity</label>
              <input
                type="number"
                step="0.01"
                required
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Unit</label>
              <input
                type="text"
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                placeholder="Nos / cu.m / kg"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Challan #</label>
              <input
                type="text"
                value={form.challan_number}
                onChange={(e) => setForm({ ...form, challan_number: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Expense (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.expense_amount}
                onChange={(e) => setForm({ ...form, expense_amount: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Work Progress / Inspection Notes</label>
            <textarea
              rows={2}
              value={form.progress_notes}
              onChange={(e) => setForm({ ...form, progress_notes: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Update Entry' : 'Save Entry'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        title="Archive Scaffolding Record"
        itemLabel={deleteTarget ? `${deleteTarget.record_type}: ${deleteTarget.material_name} (${deleteTarget.record_date})` : ''}
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

// ==================== MATERIAL MANAGEMENT ====================

interface MaterialRow {
  id: number;
  location_id: number;
  contract_id: number | null;
  transfer_group_id?: string;
  location_name: string;
  counterpart_location_name: string | null;
  work_order_number: string | null;
  entry_type: 'Inward' | 'Outward' | 'Consumption' | 'Return' | 'Transfer In' | 'Transfer Out';
  description: string;
  quantity: number;
  unit: string;
  unit_rate: number;
  entry_date: string;
  supplier: string;
  challan_number: string;
  amount: number;
  payment_status: string;
  remarks: string;
}

interface StockRow {
  location_id?: number;
  location_name: string;
  description: string;
  unit: string;
  total_inward: number;
  total_return: number;
  total_transfer_in: number;
  total_outward: number;
  total_consumption?: number;
  total_transfer_out: number;
  total_receipts?: number;
  total_issues?: number;
  net_stock: number;
  purchase_cost: number;
  consumption_value?: number;
  reconciliation_status?: 'Balanced' | 'Fully Consumed' | 'Negative Discrepancy';
}

interface MaterialFinancials {
  purchase_cost: number;
  consumption_cost?: number;
  available_stock_value: number;
  pending_supplier_payments: number;
  discrepancy_count?: number;
}

export function MaterialsModule({ isAdmin = false, user }: { isAdmin?: boolean; user?: AuthUser }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const [records, setRecords] = useState<MaterialRow[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [financials, setFinancials] = useState<MaterialFinancials>({
    purchase_cost: 0,
    consumption_cost: 0,
    available_stock_value: 0,
    pending_supplier_payments: 0,
    discrepancy_count: 0,
  });
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [tab, setTab] = useState<'ledger' | 'stock'>('ledger');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [editing, setEditing] = useState<MaterialRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MaterialRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [form, setForm] = useState({
    location_id: '',
    destination_location_id: '',
    contract_id: '',
    entry_type: 'Inward' as 'Inward' | 'Outward' | 'Consumption' | 'Return' | 'Transfer',
    description: '',
    quantity: '',
    unit: 'Nos',
    unit_rate: '0',
    entry_date: TODAY_ISO(),
    supplier: '',
    challan_number: '',
    amount: '0',
    payment_status: 'Paid' as 'Paid' | 'Pending',
    remarks: '',
  });

  const [stockRefreshKey, setStockRefreshKey] = useState(0);

  async function loadAll() {
    setLoading(true);
    try {
      const [mRes, lRes, cRes] = await Promise.all([
        apiFetch<{ records: MaterialRow[]; stockSummary: StockRow[]; financials?: MaterialFinancials }>('/api/materials'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setRecords(mRes.records || []);
      setStock(mRes.stockSummary || []);
      if (mRes.financials) setFinancials(mRes.financials);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load material records');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  const filteredContracts = contracts.filter(
    (c) => !form.location_id || c.location_id === Number(form.location_id)
  );

  const calcQty = Number(form.quantity) || 0;
  const calcRate = Number(form.unit_rate) || 0;
  const computedValue = calcRate > 0 ? Math.round(calcQty * calcRate * 100) / 100 : Number(form.amount) || 0;

  function openEdit(r: MaterialRow) {
    setEditing(r);
    const editableType =
      r.entry_type === 'Transfer In' || r.entry_type === 'Transfer Out' ? 'Inward' : r.entry_type;
    setForm({
      location_id: String(r.location_id),
      destination_location_id: '',
      contract_id: r.contract_id ? String(r.contract_id) : '',
      entry_type: editableType,
      description: r.description,
      quantity: String(r.quantity),
      unit: r.unit || 'Nos',
      unit_rate: String(r.unit_rate || 0),
      entry_date: r.entry_date,
      supplier: r.supplier || '',
      challan_number: r.challan_number || '',
      amount: String(r.amount || 0),
      payment_status: (r.payment_status === 'Pending' ? 'Pending' : 'Paid') as 'Paid' | 'Pending',
      remarks: r.remarks || '',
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
          {
            contract_id: form.contract_id ? Number(form.contract_id) : null,
            supplier: form.supplier,
            challan_number: form.challan_number,
            remarks: form.remarks,
          },
          ['contract_id', 'supplier', 'challan_number', 'remarks']
        );
        await apiFetch(`/api/materials/${editing.id}`, {
          method: 'PUT',
          body: {
            location_id: Number(form.location_id),
            contract_id: form.contract_id ? Number(form.contract_id) : null,
            entry_type:
              editing.entry_type === 'Transfer In' || editing.entry_type === 'Transfer Out'
                ? editing.entry_type
                : form.entry_type,
            description: form.description,
            quantity: form.quantity === '' ? editing.quantity : Number(form.quantity) || 0,
            unit: form.unit,
            unit_rate: form.unit_rate === '' ? editing.unit_rate : Number(form.unit_rate) || 0,
            entry_date: form.entry_date,
            supplier: form.supplier,
            challan_number: form.challan_number,
            amount: computedValue,
            payment_status: form.payment_status,
            remarks: form.remarks,
            clear_fields,
          },
        });
        setSuccess('Material entry updated safely');
      } else {
        await apiFetch('/api/materials', {
          method: 'POST',
          body: {
            ...form,
            location_id: Number(form.location_id),
            destination_location_id:
              form.entry_type === 'Transfer' && form.destination_location_id
                ? Number(form.destination_location_id)
                : null,
            contract_id: form.contract_id ? Number(form.contract_id) : null,
            quantity: Number(form.quantity) || 0,
            unit_rate: Number(form.unit_rate) || 0,
            amount: computedValue,
          },
        });
        setSuccess(
          form.entry_type === 'Transfer'
            ? 'Inter-site material transfer logged across both source and destination sites'
            : `Recorded material ${form.entry_type.toLowerCase()} entry`
        );
      }
      setModalOpen(false);
      setEditing(null);
      await loadAll();
      setStockRefreshKey((k) => k + 1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save material entry');
    }
  }

  async function confirmDelete(reason: string) {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/materials/${deleteTarget.id}`, {
        method: 'DELETE',
        body: { reason },
      });
      setSuccess('Material entry archived (recoverable by Admin)');
      setDeleteTarget(null);
      await loadAll();
      setStockRefreshKey((k) => k + 1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Archive failed');
    } finally {
      setDeleting(false);
    }
  }

  const canUploadInvoice = isAdmin || (user ? !isSupervisorUser(user) : false);

  async function handleExportMaterials(format: ExportFormat) {
    if (tab === 'stock') {
      await exportStructuredReport({
        format,
        filenameBase: `gulshan-kumar-material-reconciliation-${TODAY_ISO()}`,
        sheetName: 'Stock Reconciliation',
        title: 'Material Stock & Reconciliation Summary',
        subtitle: `Generated on ${TODAY_ISO()} · Total Items: ${stock.length}`,
        columns: [
          'Location',
          'Material Description',
          'Total Receipts',
          'Outward / Trf-Out',
          'Consumption',
          'Closing Stock',
          'Unit',
          'Purchase Cost (INR)',
          'Consumption Value (INR)',
          'Reconciliation Status',
        ],
        rows: stock.map((s) => {
          const receipts =
            s.total_receipts ?? (s.total_inward || 0) + (s.total_return || 0) + (s.total_transfer_in || 0);
          const outward = (s.total_outward || 0) + (s.total_transfer_out || 0);
          const consumption = s.total_consumption || 0;
          const status =
            s.reconciliation_status ||
            (s.net_stock < 0 ? 'Negative Discrepancy' : s.net_stock === 0 ? 'Fully Consumed' : 'Balanced');
          return [
            s.location_name,
            s.description,
            receipts,
            outward,
            consumption,
            s.net_stock,
            s.unit,
            formatINRPlain(s.purchase_cost || 0),
            formatINRPlain(s.consumption_value || 0),
            status,
          ];
        }),
      });
      return;
    }

    await exportStructuredReport({
      format,
      filenameBase: `gulshan-kumar-material-ledger-${TODAY_ISO()}`,
      sheetName: 'Material Ledger',
      title: 'Material Movement & Invoice Ledger',
      subtitle: `Generated on ${TODAY_ISO()} · Total Movements: ${records.length} · Purchase Value: ${formatINR(financials.purchase_cost)}`,
      columns: [
        'Date',
        'Movement Type',
        'Material Description',
        'Location',
        'Work Order',
        'Quantity',
        'Unit',
        'Unit Rate (INR)',
        'Value (INR)',
        'Supplier',
        'Invoice / Challan No.',
        'Payment Status',
        'Remarks',
      ],
      rows: records.map((r) => [
        r.entry_date,
        r.entry_type,
        r.description,
        r.location_name,
        r.work_order_number || '-',
        r.quantity,
        r.unit || 'Nos',
        formatINRPlain(r.unit_rate || 0),
        formatINRPlain(r.amount || 0),
        r.supplier || '-',
        r.challan_number || '-',
        r.payment_status || 'Paid',
        r.remarks || '',
      ]),
    });
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Material Management & Reconciliation"
        subtitle="Track material Inward, Outward, Consumption, Return, and Inter-Site Transfers — or upload any supplier invoice to auto-detect items and update stock."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canUploadInvoice && (
              <button
                type="button"
                onClick={() => setInvoiceModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-amber-400 hover:bg-amber-500 text-slate-950 shadow-xs transition-colors whitespace-nowrap"
              >
                <Upload className="w-4 h-4" />
                Upload Invoice (Auto-Stock)
              </button>
            )}
            <ReportExportMenu
              onExport={handleExportMaterials}
              label={tab === 'stock' ? 'Export Reconciliation' : 'Export Ledger'}
              reportLabel={tab === 'stock' ? 'Material Stock Reconciliation' : 'Material Movement Ledger'}
            />
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setForm({
                  location_id: activeContract
                    ? String(activeContract.location_id)
                    : !isAdmin && contracts[0]
                      ? String(contracts[0].location_id)
                      : locations[0]
                        ? String(locations[0].id)
                        : '',
                  destination_location_id: locations[1] ? String(locations[1].id) : '',
                  contract_id: activeContractId || (!isAdmin && contracts[0] ? String(contracts[0].id) : ''),
                  entry_type: 'Inward',
                  description: '',
                  quantity: '',
                  unit: 'Nos',
                  unit_rate: '0',
                  entry_date: TODAY_ISO(),
                  supplier: '',
                  challan_number: '',
                  amount: '0',
                  payment_status: 'Paid',
                  remarks: '',
                });
                setModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Add Material Movement
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {user && (
        <MaterialManagementWorkspace
          user={user}
          isAdmin={isAdmin}
          locations={locations}
          contracts={contracts}
          refreshKey={stockRefreshKey}
          onSaved={() => {
            void loadAll();
            setStockRefreshKey((k) => k + 1);
          }}
        />
      )}

      {user && (
        <MaterialStockOverview
          user={user}
          refreshKey={stockRefreshKey}
          onOpenInvoiceImport={canUploadInvoice ? () => setInvoiceModalOpen(true) : undefined}
          onChanged={() => {
            void loadAll();
          }}
        />
      )}

      <MaterialInvoiceAutoImportModal
        open={invoiceModalOpen}
        onClose={() => setInvoiceModalOpen(false)}
        isAdmin={isAdmin}
        locations={locations}
        contracts={contracts}
        onCommitted={() => {
          setSuccess('Invoice items auto-detected and added to Material Stock & Ledger.');
          void loadAll();
          setStockRefreshKey((k) => k + 1);
        }}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Material Purchase Cost (Inward)"
          value={formatINR(financials.purchase_cost)}
          subtext="Total historical material procurement cost"
        />
        <StatCell
          label="Recorded Consumption Value"
          value={formatINR(financials.consumption_cost || 0)}
          subtext="Materials consumed in work execution"
        />
        <StatCell
          label="Available Stock Value"
          value={formatINR(financials.available_stock_value)}
          subtext="Weighted average valuation of closing stock"
          tone="positive"
        />
        <StatCell
          label="Pending Bills / Stock Discrepancies"
          value={formatINR(financials.pending_supplier_payments)}
          subtext={
            (financials.discrepancy_count || 0) > 0
              ? `${financials.discrepancy_count} negative stock discrepancy item(s)`
              : 'All stock items reconciled'
          }
          tone={
            (financials.discrepancy_count || 0) > 0
              ? 'danger'
              : financials.pending_supplier_payments > 0
              ? 'warning'
              : 'default'
          }
        />
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        <button
          type="button"
          onClick={() => setTab('ledger')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'ledger' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Movement Ledger ({records.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('stock')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'stock' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Stock &amp; Material Reconciliation ({stock.length})
        </button>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading material ledger...</div>
      ) : records.length === 0 ? (
        <EmptyState
          title="No material entries yet"
          description="Log incoming paint drums, thinners, hardware, returns, or site-to-site transfers with supplier challans and unit rates."
          actionLabel="Add First Material Entry"
          onAction={() => setModalOpen(true)}
        />
      ) : tab === 'ledger' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Movement</th>
                <th className="py-3 px-4">Description</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4 text-right">Qty / Rate</th>
                <th className="py-3 px-4">Supplier / Challan</th>
                <th className="py-3 px-4 text-right">Value (INR)</th>
                <th className="py-3 px-4">Payment</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {records.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">{r.entry_date}</td>
                  <td className="py-3 px-4">
                    <StatusText status={r.entry_type} />
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{r.description}</div>
                    {r.counterpart_location_name && (
                      <div className="text-xs text-slate-500">
                        {r.entry_type === 'Transfer Out' ? 'To: ' : 'From: '}
                        {r.counterpart_location_name}
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <div className="text-slate-800">{r.location_name}</div>
                    {r.work_order_number && (
                      <div className="text-xs text-slate-500 font-mono">{r.work_order_number}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                    <div>
                      {r.quantity} {r.unit}
                    </div>
                    {r.unit_rate > 0 && <div className="text-slate-500">@ {formatINR(r.unit_rate)}</div>}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="text-slate-800">{r.supplier || '—'}</div>
                    {r.challan_number && <div className="text-slate-500 font-mono">Ch: {r.challan_number}</div>}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(r.amount)}</td>
                  <td className="py-3 px-4">
                    {r.entry_type === 'Inward' ? (
                      <StatusText status={r.payment_status || 'Paid'} />
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => openEdit(r)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    {isAdmin && (
                      <button type="button" onClick={() => setDeleteTarget(r)} className={dangerBtnCls}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Location</th>
                <th className="py-3 px-4">Material Description</th>
                <th className="py-3 px-4 text-right">Total Receipts</th>
                <th className="py-3 px-4 text-right">Outward / Trf-Out</th>
                <th className="py-3 px-4 text-right">Consumption</th>
                <th className="py-3 px-4 text-right">Closing Stock</th>
                <th className="py-3 px-4 text-right">Purchase / Cons. Value</th>
                <th className="py-3 px-4">Reconciliation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {stock.map((s, idx) => {
                const receipts =
                  s.total_receipts ?? (s.total_inward || 0) + (s.total_return || 0) + (s.total_transfer_in || 0);
                const outward = (s.total_outward || 0) + (s.total_transfer_out || 0);
                const consumption = s.total_consumption || 0;
                const status =
                  s.reconciliation_status ||
                  (s.net_stock < 0 ? 'Negative Discrepancy' : s.net_stock === 0 ? 'Fully Consumed' : 'Balanced');
                return (
                  <tr key={idx} className={`hover:bg-slate-50/80 ${s.net_stock < 0 ? 'bg-red-50/40' : ''}`}>
                    <td className="py-3 px-4 font-medium text-slate-900">{s.location_name}</td>
                    <td className="py-3 px-4 text-slate-700">{s.description}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {receipts} {s.unit}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {outward} {s.unit}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-amber-800">
                      {consumption} {s.unit}
                    </td>
                    <td
                      className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                        s.net_stock < 0 ? 'text-red-700' : 'text-slate-900'
                      }`}
                    >
                      {s.net_stock} {s.unit}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      <div>In: {formatINR(s.purchase_cost || 0)}</div>
                      {(s.consumption_value || 0) > 0 && (
                        <div className="text-slate-500">Cons: {formatINR(s.consumption_value || 0)}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={status} />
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
        title={editing ? 'Edit Material Movement Entry' : 'Add Material Movement Entry'}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Movement Type</label>
              <select
                value={form.entry_type}
                disabled={Boolean(editing && (editing.entry_type === 'Transfer In' || editing.entry_type === 'Transfer Out'))}
                onChange={(e) =>
                  setForm({
                    ...form,
                    entry_type: e.target.value as 'Inward' | 'Outward' | 'Consumption' | 'Return' | 'Transfer',
                  })
                }
                className={inputCls}
              >
                <option value="Inward">Inward (Purchased / Received at Site)</option>
                <option value="Outward">Outward (Issued from Site Store)</option>
                <option value="Consumption">Consumption (Used in Work Execution)</option>
                <option value="Return">Return (Returned back to Site Store)</option>
                {!editing && <option value="Transfer">Site-to-Site Transfer</option>}
              </select>
            </div>
            <div>
              <label className={labelCls}>Date</label>
              <input
                type="date"
                required
                value={form.entry_date}
                onChange={(e) => setForm({ ...form, entry_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>{form.entry_type === 'Transfer' ? 'Source Location' : 'Location'}</label>
              <select
                required
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value, contract_id: '' })}
                className={inputCls}
              >
                <option value="">-- Select Location --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            {form.entry_type === 'Transfer' ? (
              <div>
                <label className={labelCls}>Destination Location</label>
                <select
                  required
                  value={form.destination_location_id}
                  onChange={(e) => setForm({ ...form, destination_location_id: e.target.value })}
                  className={inputCls}
                >
                  <option value="">-- Select Destination Site --</option>
                  {locations
                    .filter((l) => String(l.id) !== form.location_id)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <div>
                <label className={labelCls}>Contract (Optional)</label>
                <select
                  value={form.contract_id}
                  onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                  className={inputCls}
                >
                  <option value="">-- General Site Stock --</option>
                  {filteredContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.work_order_number}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className={labelCls}>Material Description</label>
            <input
              type="text"
              required
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="e.g. Asian Paints Epoxy Primer 20L Drum"
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Quantity</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Unit</label>
              <input
                type="text"
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                placeholder="Drums / Litres / Kg"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Unit Rate (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={form.unit_rate}
                onChange={(e) => setForm({ ...form, unit_rate: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Total Value (INR)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={calcRate > 0 ? String(computedValue) : form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value, unit_rate: '0' })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Supplier Name</label>
              <input
                type="text"
                value={form.supplier}
                onChange={(e) => setForm({ ...form, supplier: e.target.value })}
                placeholder="Vendor / Dealer"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Challan Number</label>
              <input
                type="text"
                value={form.challan_number}
                onChange={(e) => setForm({ ...form, challan_number: e.target.value })}
                placeholder="e.g. DC-2026-441"
                className={inputCls}
              />
            </div>
            {form.entry_type === 'Inward' && (
              <div>
                <label className={labelCls}>Supplier Payment</label>
                <select
                  value={form.payment_status}
                  onChange={(e) => setForm({ ...form, payment_status: e.target.value as 'Paid' | 'Pending' })}
                  className={inputCls}
                >
                  <option value="Paid">Paid</option>
                  <option value="Pending">Pending Payment</option>
                </select>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              {editing ? 'Update Movement' : 'Save Movement'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDeleteModal
        open={Boolean(deleteTarget)}
        title="Archive Material Movement"
        itemLabel={deleteTarget ? `${deleteTarget.entry_type}: ${deleteTarget.description} (${deleteTarget.entry_date})` : ''}
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
