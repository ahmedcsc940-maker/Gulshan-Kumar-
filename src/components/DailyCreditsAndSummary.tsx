import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Edit2,
  Eye,
  Landmark,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  apiFetch,
  downloadPrivateFile,
  hasGranularPermission,
  type AuthUser,
} from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { exportStructuredReport, formatINR, formatINRPlain, TODAY_ISO } from '../lib/exportUtils';
import { EmptyState, InlineAlert, Modal, ReportExportMenu, StatusText } from './ui';

interface LocationItem {
  id: number;
  name: string;
}

interface ContractItem {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
}

interface CreditRecord {
  id: number;
  receipt_number: string;
  credit_date: string;
  location_id: number | null;
  location_name: string | null;
  contract_id: number | null;
  work_order_number: string | null;
  received_from: string;
  category: string;
  description: string;
  amount: number;
  payment_mode: string;
  account_name: string;
  reference_number: string;
  receipt_file_id: string | null;
  receipt_filename: string | null;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Reversed';
  approval_remarks: string;
  reversal_reason: string;
  entered_by: number | null;
  entered_by_name: string | null;
  verified_by_name: string | null;
  verified_at: string | null;
}

interface CreditMeta {
  credit_categories: string[];
  received_from_names: string[];
  account_names: string[];
}

const DEFAULT_CREDIT_CATS = [
  'Client Payment',
  'RA Bill Payment',
  'Advance Received',
  'Refund',
  'Transfer',
  'Other',
];

const PAYMENT_METHODS = ['Bank Transfer', 'UPI', 'Cash', 'Cheque', 'Other'];

export function DailyCreditsPanel({
  user,
  locations,
  contracts,
}: {
  user: AuthUser;
  locations: LocationItem[];
  contracts: ContractItem[];
}) {
  const [credits, setCredits] = useState<CreditRecord[]>([]);
  const [meta, setMeta] = useState<CreditMeta>({
    credit_categories: DEFAULT_CREDIT_CATS,
    received_from_names: [],
    account_names: ['Cash in Hand', 'Main Bank Account'],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Filters
  const [filterMonth, setFilterMonth] = useState(new Date().toISOString().slice(0, 7));
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const [filterLoc, setFilterLoc] = useState('');
  const [filterContract, setFilterContract] = useState(activeContractId || '');
  const [filterCategory, setFilterCategory] = useState('');
  const [filterPayMode, setFilterPayMode] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterReceivedFrom, setFilterReceivedFrom] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CreditRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [newCatInput, setNewCatInput] = useState('');
  const [showAddCat, setShowAddCat] = useState(false);

  const [form, setForm] = useState({
    credit_date: TODAY_ISO(),
    location_id: '',
    contract_id: '',
    received_from: '',
    category: 'Client Payment',
    description: '',
    amount: '',
    payment_mode: 'Bank Transfer',
    account_name: 'Main Bank Account',
    reference_number: '',
  });

  // Reverse / Reject modals
  const [rejectTarget, setRejectTarget] = useState<CreditRecord | null>(null);
  const [rejectRemarks, setRejectRemarks] = useState('');
  const [reverseTarget, setReverseTarget] = useState<CreditRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const canAdd = hasGranularPermission(user, 'credits_add');
  const canEdit = hasGranularPermission(user, 'credits_edit');
  const canDelete = hasGranularPermission(user, 'credits_delete');
  const canApprove = hasGranularPermission(user, 'credits_approve');
  const canExport = hasGranularPermission(user, 'reports_export');
  const canSelfApprove = user.role === 'admin' || hasGranularPermission(user, 'can_self_approve');

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (filterFrom && filterTo) {
        qs.set('from_date', filterFrom);
        qs.set('to_date', filterTo);
      } else if (filterMonth) {
        qs.set('month', filterMonth);
      }
      if (filterLoc) qs.set('location_id', filterLoc);
      if (filterContract) qs.set('contract_id', filterContract);
      if (filterCategory) qs.set('category', filterCategory);
      if (filterPayMode) qs.set('payment_mode', filterPayMode);
      if (filterStatus) qs.set('status', filterStatus);
      if (filterReceivedFrom.trim()) qs.set('received_from', filterReceivedFrom.trim());

      const [cRes, mRes] = await Promise.all([
        apiFetch<{ credits: CreditRecord[] }>(`/api/daily-credits?${qs.toString()}`),
        apiFetch<CreditMeta>('/api/expenses/meta').catch(() => null),
      ]);
      setCredits(cRes.credits || []);
      if (mRes) {
        setMeta({
          credit_categories: mRes.credit_categories?.length ? mRes.credit_categories : DEFAULT_CREDIT_CATS,
          received_from_names: mRes.received_from_names || [],
          account_names: mRes.account_names?.length ? mRes.account_names : ['Cash in Hand', 'Main Bank Account'],
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load daily credit receipts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [filterMonth, filterFrom, filterTo, filterLoc, filterContract, filterCategory, filterPayMode, filterStatus, filterReceivedFrom]);

  const totals = useMemo(() => {
    const approved = credits.filter((c) => c.status === 'Approved').reduce((s, c) => s + Number(c.amount || 0), 0);
    const pending = credits.filter((c) => c.status === 'Pending').reduce((s, c) => s + Number(c.amount || 0), 0);
    const pendingCount = credits.filter((c) => c.status === 'Pending').length;
    return { approved, pending, pendingCount };
  }, [credits]);

  const formContracts = useMemo(() => {
    if (!form.location_id) return contracts;
    return contracts.filter((c) => String(c.location_id) === form.location_id);
  }, [contracts, form.location_id]);

  const openAddModal = () => {
    setEditing(null);
    setReceiptFile(null);
    setForm({
      credit_date: TODAY_ISO(),
      location_id: activeContract
        ? String(activeContract.location_id)
        : locations[0]
        ? String(locations[0].id)
        : '',
      contract_id: activeContractId || '',
      received_from: '',
      category: meta.credit_categories[0] || 'Client Payment',
      description: '',
      amount: '',
      payment_mode: 'Bank Transfer',
      account_name: 'Main Bank Account',
      reference_number: '',
    });
    setModalOpen(true);
  };

  const openEditModal = (row: CreditRecord) => {
    setEditing(row);
    setReceiptFile(null);
    setForm({
      credit_date: row.credit_date,
      location_id: row.location_id ? String(row.location_id) : '',
      contract_id: row.contract_id ? String(row.contract_id) : '',
      received_from: row.received_from,
      category: row.category,
      description: row.description,
      amount: String(row.amount),
      payment_mode: row.payment_mode,
      account_name: row.account_name || 'Main Bank Account',
      reference_number: row.reference_number || '',
    });
    setModalOpen(true);
  };

  const handleAddCustomCategory = async () => {
    const clean = newCatInput.trim();
    if (!clean) return;
    try {
      const updated = await apiFetch<CreditMeta & { label: string }>('/api/expenses/meta', {
        method: 'POST',
        body: { option_type: 'credit_category', label: clean },
      });
      setMeta((prev) => ({
        ...prev,
        credit_categories: updated.credit_categories || prev.credit_categories,
      }));
      setForm((prev) => ({ ...prev, category: updated.label || clean }));
      setNewCatInput('');
      setShowAddCat(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not add category');
    }
  };

  const handleSubmit = async (e: React.FormEvent, allowDuplicate = false) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      if (editing) {
        await apiFetch(`/api/daily-credits/${editing.id}`, {
          method: 'PUT',
          body: {
            ...form,
            location_id: form.location_id ? Number(form.location_id) : null,
            contract_id: form.contract_id ? Number(form.contract_id) : null,
            amount: Number(form.amount),
          },
        });
        setSuccess(`Updated credit receipt ${editing.receipt_number}.`);
      } else {
        const fd = new FormData();
        fd.append('credit_date', form.credit_date);
        if (form.location_id) fd.append('location_id', form.location_id);
        if (form.contract_id) fd.append('contract_id', form.contract_id);
        fd.append('received_from', form.received_from);
        fd.append('category', form.category);
        fd.append('description', form.description);
        fd.append('amount', form.amount);
        fd.append('payment_mode', form.payment_mode);
        fd.append('account_name', form.account_name);
        fd.append('reference_number', form.reference_number);
        if (allowDuplicate) fd.append('allow_duplicate', '1');
        if (receiptFile) fd.append('receipt', receiptFile);

        const res = await apiFetch<{ receipt_number: string; status: string }>('/api/daily-credits', {
          method: 'POST',
          body: fd,
          isFormData: true,
        });
        setSuccess(
          `Saved Credit Receipt ${res.receipt_number} (${res.status === 'Pending' ? 'Pending Admin Verification' : 'Verified & Approved'}).`
        );
      }
      setModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save credit entry');
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async (row: CreditRecord) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/daily-credits/${row.id}/approval`, {
        method: 'PATCH',
        body: { status: 'Approved' },
      });
      setSuccess(`Verified and approved receipt ${row.receipt_number}.`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Approval failed');
    }
  };

  const handleRejectConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setError('');
    try {
      await apiFetch(`/api/daily-credits/${rejectTarget.id}/approval`, {
        method: 'PATCH',
        body: { status: 'Rejected', remarks: rejectRemarks.trim() },
      });
      setRejectTarget(null);
      setRejectRemarks('');
      setSuccess(`Rejected receipt ${rejectTarget.receipt_number}.`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Rejection failed');
    }
  };

  const handleReverseConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setError('');
    try {
      await apiFetch(`/api/daily-credits/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: { reason: reverseReason.trim() },
      });
      setReverseTarget(null);
      setReverseReason('');
      setSuccess(`Reversed receipt ${reverseTarget.receipt_number}.`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    }
  };

  const handleDelete = async (row: CreditRecord) => {
    setError('');
    try {
      await apiFetch(`/api/daily-credits/${row.id}`, { method: 'DELETE' });
      setSuccess(`Archived credit receipt ${row.receipt_number}.`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not delete credit entry');
    }
  };

  return (
    <div className="space-y-4">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Summary & Action Strip */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-emerald-50/70 border border-emerald-200 rounded-lg p-4">
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-800">Verified Credits (Money Received)</p>
            <p className="text-xl font-bold text-emerald-900 font-mono mt-0.5">{formatINR(totals.approved)}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-800">Pending Verification</p>
            <p className="text-sm font-bold text-amber-900 font-mono mt-0.5">
              {formatINR(totals.pending)} ({totals.pendingCount})
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canExport && credits.length > 0 && (
            <ReportExportMenu
              label="Export Credits"
              reportLabel="Daily Credits Ledger"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `daily-credits-${filterMonth || TODAY_ISO()}`,
                  sheetName: 'Daily Credits',
                  title: 'Daily Credits Ledger (Money Received)',
                  subtitle: `Period: ${filterFrom && filterTo ? `${filterFrom} to ${filterTo}` : filterMonth || 'All Dates'} · Verified Total: ${formatINRPlain(totals.approved)}`,
                  columns: [
                    'Receipt ID',
                    'Date',
                    'Location',
                    'Work Order',
                    'Received From',
                    'Category',
                    'Description',
                    'Payment Mode',
                    'Bank / Cash Account',
                    'Reference #',
                    'Amount (INR)',
                    'Status',
                    'Entered By',
                    'Verified By',
                  ],
                  rows: credits.map((c) => [
                    c.receipt_number,
                    c.credit_date,
                    c.location_name || '—',
                    c.work_order_number || '—',
                    c.received_from,
                    c.category,
                    c.description,
                    c.payment_mode,
                    c.account_name,
                    c.reference_number || '—',
                    Number(c.amount || 0),
                    c.status,
                    c.entered_by_name || '—',
                    c.verified_by_name || '—',
                  ]),
                  pdfColumns: ['Receipt ID', 'Date', 'Location / WO', 'Received From', 'Category', 'Mode', 'Amount', 'Status'],
                  pdfRows: credits.map((c) => [
                    c.receipt_number,
                    c.credit_date,
                    `${c.location_name || '—'}${c.work_order_number ? ` (${c.work_order_number})` : ''}`,
                    c.received_from,
                    c.category,
                    c.payment_mode,
                    formatINRPlain(c.amount),
                    c.status,
                  ]),
                })
              }
            />
          )}
          {canAdd && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-md"
            >
              <Plus className="w-4 h-4" /> Record Daily Credit
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Month</label>
          <input
            type="month"
            value={filterMonth}
            onChange={(e) => {
              setFilterMonth(e.target.value);
              setFilterFrom('');
              setFilterTo('');
            }}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Location</label>
          <select
            value={filterLoc}
            onChange={(e) => setFilterLoc(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Work Order</label>
          <select
            value={filterContract}
            onChange={(e) => setFilterContract(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Work Orders</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>{c.work_order_number}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Credit Category</label>
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Categories</option>
            {meta.credit_categories.map((cat) => (
              <option key={cat} value={cat}>{cat}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">From Date</label>
          <input
            type="date"
            value={filterFrom}
            onChange={(e) => setFilterFrom(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">To Date</label>
          <input
            type="date"
            value={filterTo}
            onChange={(e) => setFilterTo(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Payment Method / Status</label>
          <div className="flex gap-1.5">
            <select
              value={filterPayMode}
              onChange={(e) => setFilterPayMode(e.target.value)}
              className="w-1/2 px-2 py-1.5 border border-slate-300 rounded-md"
            >
              <option value="">All Modes</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="w-1/2 px-2 py-1.5 border border-slate-300 rounded-md"
            >
              <option value="">All Status</option>
              <option value="Pending">Pending</option>
              <option value="Approved">Approved</option>
              <option value="Rejected">Rejected</option>
              <option value="Reversed">Reversed</option>
            </select>
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-500 mb-1">Search Received From</label>
          <input
            type="text"
            value={filterReceivedFrom}
            onChange={(e) => setFilterReceivedFrom(e.target.value)}
            placeholder="Client / payer name..."
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
          />
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading daily credits...</div>
      ) : credits.length === 0 ? (
        <EmptyState
          title="No daily credit entries found"
          description="Record money received (Client Payments, RA Bill Payments, Advances, Refunds) using the Record Daily Credit button."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                <th className="py-3 px-3">Receipt ID &amp; Date</th>
                <th className="py-3 px-3">Location / WO</th>
                <th className="py-3 px-3">Received From</th>
                <th className="py-3 px-3">Category &amp; Description</th>
                <th className="py-3 px-3">Payment &amp; Account</th>
                <th className="py-3 px-3 text-right">Amount</th>
                <th className="py-3 px-3">Status &amp; Audit</th>
                <th className="py-3 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {credits.map((row) => {
                const isOwn = row.entered_by === user.id;
                const canReviewThis = canApprove && (user.role === 'admin' || !isOwn || canSelfApprove);
                return (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="font-mono font-semibold text-emerald-800">{row.receipt_number}</span>
                      <span className="block text-[11px] text-slate-500">{row.credit_date}</span>
                    </td>
                    <td className="py-3 px-3">
                      <span className="font-medium text-slate-800">{row.location_name || '—'}</span>
                      {row.work_order_number && (
                        <span className="block text-[11px] text-slate-500 font-mono">{row.work_order_number}</span>
                      )}
                    </td>
                    <td className="py-3 px-3 font-medium text-slate-900">{row.received_from}</td>
                    <td className="py-3 px-3">
                      <span className="inline-block px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-semibold text-[11px]">
                        {row.category}
                      </span>
                      {row.description && <p className="text-[11px] text-slate-600 mt-0.5 max-w-xs">{row.description}</p>}
                    </td>
                    <td className="py-3 px-3">
                      <span className="font-medium text-slate-800">{row.payment_mode}</span>
                      <span className="block text-[11px] text-slate-500">{row.account_name}</span>
                      {row.reference_number && (
                        <span className="block text-[10px] font-mono text-slate-500">Ref: {row.reference_number}</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                      + {formatINR(row.amount)}
                    </td>
                    <td className="py-3 px-3">
                      <StatusText status={row.status} />
                      <span className="block text-[10px] text-slate-500 mt-0.5">
                        By: {row.entered_by_name || '—'}
                      </span>
                      {row.verified_by_name && (
                        <span className="block text-[10px] text-emerald-700">
                          Verified: {row.verified_by_name}
                        </span>
                      )}
                      {row.approval_remarks && (
                        <span className="block text-[10px] text-rose-600">Note: {row.approval_remarks}</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap space-x-1.5">
                      {row.receipt_file_id && (
                        <button
                          type="button"
                          onClick={() => void downloadPrivateFile(row.receipt_file_id!, row.receipt_filename || `${row.receipt_number}.pdf`, 'download')}
                          title="Download Receipt"
                          className="p-1.5 text-slate-600 hover:text-[#0F2A4A] rounded"
                        >
                          <Eye className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                      {row.status === 'Pending' && canReviewThis && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleApprove(row)}
                            title="Verify & Approve"
                            className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded"
                          >
                            <CheckCircle2 className="w-4 h-4 inline" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectTarget(row);
                              setRejectRemarks('');
                            }}
                            title="Reject"
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded"
                          >
                            <XCircle className="w-4 h-4 inline" />
                          </button>
                        </>
                      )}
                      {canEdit && (user.role === 'admin' || row.status === 'Pending') && row.status !== 'Reversed' && (
                        <button
                          type="button"
                          onClick={() => openEditModal(row)}
                          title="Edit"
                          className="p-1.5 text-slate-600 hover:text-[#0F2A4A] rounded"
                        >
                          <Edit2 className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                      {user.role === 'admin' && row.status === 'Approved' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReverseTarget(row);
                            setReverseReason('');
                          }}
                          title="Controlled Reversal"
                          className="p-1.5 text-amber-700 hover:bg-amber-50 rounded"
                        >
                          <RotateCcw className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                      {canDelete && row.status !== 'Approved' && (user.role === 'admin' || row.status === 'Pending') && (
                        <button
                          type="button"
                          onClick={() => handleDelete(row)}
                          title="Archive"
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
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

      {/* Add / Edit Credit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit Credit Receipt ${editing.receipt_number}` : 'Record Daily Credit — Money Received'}
      >
        <form onSubmit={(e) => void handleSubmit(e, false)} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Date *</label>
              <input
                type="date"
                required
                value={form.credit_date}
                onChange={(e) => setForm({ ...form, credit_date: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Amount Received (INR) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                placeholder="e.g., 125000"
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Location {user.role !== 'admin' ? '(Auto-linked to WO)' : ''}
              </label>
              <select
                required={user.role !== 'admin'}
                value={form.location_id}
                onChange={(e) => setForm({ ...form, location_id: e.target.value, contract_id: '' })}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              >
                <option value="">Select Location</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Work Order Number {user.role !== 'admin' ? '*' : ''}
              </label>
              <select
                required={user.role !== 'admin'}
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
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              >
                <option value="">{user.role !== 'admin' ? 'Select Assigned Work Order' : 'General / Optional WO'}</option>
                {(form.location_id ? formContracts : contracts).map((c) => (
                  <option key={c.id} value={c.id}>{c.work_order_number} — {c.client_name}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Received From (Client / Payer) *</label>
            <input
              type="text"
              required
              list="saved-received-from-list"
              value={form.received_from}
              onChange={(e) => setForm({ ...form, received_from: e.target.value })}
              placeholder="Type payer/client name (saved for 1-tap reuse)"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
            <datalist id="saved-received-from-list">
              {meta.received_from_names.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            {meta.received_from_names.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {meta.received_from_names.slice(0, 6).map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setForm({ ...form, received_from: name })}
                    className="px-2 py-0.5 text-[11px] bg-slate-100 hover:bg-emerald-50 hover:text-emerald-800 border border-slate-200 rounded"
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-slate-700">Credit Category *</label>
                <button
                  type="button"
                  onClick={() => setShowAddCat((v) => !v)}
                  className="text-[11px] text-[#0F2A4A] font-semibold hover:underline"
                >
                  + Add Category
                </button>
              </div>
              <select
                required
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              >
                {meta.credit_categories.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
              {showAddCat && (
                <div className="flex gap-1.5 mt-1.5">
                  <input
                    type="text"
                    value={newCatInput}
                    onChange={(e) => setNewCatInput(e.target.value)}
                    placeholder="New credit category..."
                    className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomCategory}
                    className="px-2.5 py-1.5 bg-[#0F2A4A] text-white rounded-md font-semibold"
                  >
                    Save
                  </button>
                </div>
              )}
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Payment Method *</label>
              <select
                value={form.payment_mode}
                onChange={(e) => {
                  const mode = e.target.value;
                  setForm({
                    ...form,
                    payment_mode: mode,
                    account_name: mode === 'Cash' ? 'Cash in Hand' : form.account_name === 'Cash in Hand' ? 'Main Bank Account' : form.account_name,
                  });
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Bank / Cash Account *</label>
              <input
                type="text"
                required
                list="saved-finance-accounts-list"
                value={form.account_name}
                onChange={(e) => setForm({ ...form, account_name: e.target.value })}
                placeholder="e.g., Main Bank Account / Cash in Hand"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
              <datalist id="saved-finance-accounts-list">
                {meta.account_names.map((acc) => (
                  <option key={acc} value={acc} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Transaction Reference / UTR #</label>
              <input
                type="text"
                value={form.reference_number}
                onChange={(e) => setForm({ ...form, reference_number: e.target.value })}
                placeholder="UTR / Cheque / UPI Ref"
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Description / Purpose</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="e.g., RA Bill #04 settlement or site advance received"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </div>

          {!editing && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Receipt / Credit Proof (PDF, JPG, PNG)</label>
              <label className="flex items-center gap-2 px-3 py-2 border border-dashed border-slate-300 rounded-md cursor-pointer hover:bg-slate-50">
                <Upload className="w-4 h-4 text-slate-500" />
                <span className="text-slate-600 truncate">
                  {receiptFile ? receiptFile.name : 'Choose receipt file (optional)'}
                </span>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png"
                  className="hidden"
                  onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-3.5 py-2 border border-slate-300 rounded-md text-slate-700 font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded-md disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : editing ? 'Update Credit' : 'Save Daily Credit'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Reject Modal */}
      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title={`Reject Credit Receipt ${rejectTarget?.receipt_number || ''}`}
      >
        <form onSubmit={handleRejectConfirm} className="space-y-3 text-xs">
          <p className="text-slate-600">Optionally provide a reason for rejecting this credit entry:</p>
          <textarea
            rows={3}
            value={rejectRemarks}
            onChange={(e) => setRejectRemarks(e.target.value)}
            placeholder="e.g., UTR reference mismatch or duplicate receipt"
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRejectTarget(null)} className="px-3 py-1.5 border border-slate-300 rounded-md">
              Cancel
            </button>
            <button type="submit" className="px-3.5 py-1.5 bg-rose-600 text-white font-semibold rounded-md">
              Confirm Reject
            </button>
          </div>
        </form>
      </Modal>

      {/* Reverse Modal */}
      <Modal
        open={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title={`Controlled Reversal — ${reverseTarget?.receipt_number || ''}`}
      >
        <form onSubmit={handleReverseConfirm} className="space-y-3 text-xs">
          <p className="text-slate-600">
            Approved financial receipts are never hard-deleted. Enter a mandatory audit reason (min 5 chars) to reverse this entry:
          </p>
          <textarea
            rows={3}
            required
            minLength={5}
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder="Mandatory reversal reason for audit log..."
            className="w-full px-3 py-2 border border-slate-300 rounded-md"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReverseTarget(null)} className="px-3 py-1.5 border border-slate-300 rounded-md">
              Cancel
            </button>
            <button type="submit" className="px-3.5 py-1.5 bg-amber-700 text-white font-semibold rounded-md">
              Reverse Receipt
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

interface SummaryPayload {
  period: { from_date: string; to_date: string; mode: string };
  kpis: {
    today_expenses: number;
    today_credits: number;
    net_daily_cash_flow: number;
    monthly_expenses: number;
    monthly_credits: number;
    monthly_net_cash_flow: number;
    period_expenses: number;
    period_credits: number;
    period_net_cash_flow: number;
    period_client_receipts: number;
    period_refunds_transfers: number;
    pending_expense_count: number;
    pending_expense_amount: number;
    pending_credit_count: number;
    pending_credit_amount: number;
    pending_total_count: number;
    cash_opening: number;
    bank_opening: number;
    cash_balance: number;
    bank_balance: number;
  };
  location_totals: Array<{
    location_id: number;
    location_name: string;
    total_credits: number;
    total_expenses: number;
    net_flow: number;
    credit_count: number;
    expense_count: number;
  }>;
  work_order_totals: Array<{
    contract_id: number;
    work_order_number: string;
    client_name: string;
    location_name: string;
    total_credits: number;
    total_expenses: number;
    net_flow: number;
    credit_count: number;
    expense_count: number;
  }>;
  accounting_note: string;
}

export function DailyFinanceSummaryPanel({
  user,
  locations,
  contracts,
}: {
  user: AuthUser;
  locations: LocationItem[];
  contracts: ContractItem[];
}) {
  const [period, setPeriod] = useState<'daily' | 'weekly' | 'monthly' | 'custom'>('monthly');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [locationId, setLocationId] = useState('');
  const [contractId, setContractId] = useState('');
  const [paymentMode, setPaymentMode] = useState('');

  const [data, setData] = useState<SummaryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [openingModal, setOpeningModal] = useState(false);
  const [openingForm, setOpeningForm] = useState({ cash_opening: '0', bank_opening: '0' });
  const [savingOpening, setSavingOpening] = useState(false);

  const canExport = hasGranularPermission(user, 'reports_export');

  const loadSummary = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      qs.set('period', period);
      if (period === 'custom' && fromDate && toDate) {
        qs.set('from_date', fromDate);
        qs.set('to_date', toDate);
      }
      if (locationId) qs.set('location_id', locationId);
      if (contractId) qs.set('contract_id', contractId);
      if (paymentMode) qs.set('payment_mode', paymentMode);

      const res = await apiFetch<SummaryPayload>(`/api/daily-finance/summary?${qs.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load daily finance summary');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (period === 'custom' && (!fromDate || !toDate)) return;
    void loadSummary();
  }, [period, fromDate, toDate, locationId, contractId, paymentMode]);

  const handleSaveOpening = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOpening(true);
    setError('');
    try {
      await apiFetch('/api/daily-finance/opening-balances', {
        method: 'PUT',
        body: {
          cash_opening: Number(openingForm.cash_opening || 0),
          bank_opening: Number(openingForm.bank_opening || 0),
        },
      });
      setOpeningModal(false);
      setSuccess('Updated Cash & Bank opening balances.');
      await loadSummary();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save opening balances');
    } finally {
      setSavingOpening(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(['daily', 'weekly', 'monthly', 'custom'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md capitalize ${
                  period === p
                    ? 'bg-[#0F2A4A] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {p === 'custom' ? 'Custom Range' : p}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {user.role === 'admin' && data && (
              <button
                type="button"
                onClick={() => {
                  setOpeningForm({
                    cash_opening: String(data.kpis.cash_opening || 0),
                    bank_opening: String(data.kpis.bank_opening || 0),
                  });
                  setOpeningModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-md"
              >
                <Wallet className="w-3.5 h-3.5" /> Opening Balances
              </button>
            )}
            {canExport && data && (
              <ReportExportMenu
                label="Export Summary"
                reportLabel="Daily Finance Summary"
                onExport={(format) =>
                  exportStructuredReport({
                    format,
                    filenameBase: `daily-finance-summary-${data.period.from_date}-to-${data.period.to_date}`,
                    sheetName: 'Finance Summary',
                    title: 'Daily Finance Summary (Debit & Credit)',
                    subtitle: `Period: ${data.period.from_date} to ${data.period.to_date} · Credits: ${formatINRPlain(data.kpis.period_credits)} · Expenses: ${formatINRPlain(data.kpis.period_expenses)} · Net Flow: ${formatINRPlain(data.kpis.period_net_cash_flow)}`,
                    columns: ['Scope', 'Name / Work Order', 'Details', 'Credits (INR)', 'Expenses (INR)', 'Net Cash Flow (INR)'],
                    rows: [
                      ...data.location_totals.map((l) => [
                        'Location',
                        l.location_name,
                        `${l.credit_count} credit(s) / ${l.expense_count} expense(s)`,
                        l.total_credits,
                        l.total_expenses,
                        l.net_flow,
                      ]),
                      ...data.work_order_totals.map((w) => [
                        'Work Order',
                        w.work_order_number,
                        w.client_name || w.location_name,
                        w.total_credits,
                        w.total_expenses,
                        w.net_flow,
                      ]),
                    ],
                    pdfColumns: ['Scope', 'Name / Work Order', 'Credits (In)', 'Expenses (Out)', 'Net Flow'],
                    pdfRows: [
                      ...data.location_totals.map((l) => [
                        'Location',
                        l.location_name,
                        formatINRPlain(l.total_credits),
                        formatINRPlain(l.total_expenses),
                        formatINRPlain(l.net_flow),
                      ]),
                      ...data.work_order_totals.map((w) => [
                        'Work Order',
                        `${w.work_order_number} (${w.location_name})`,
                        formatINRPlain(w.total_credits),
                        formatINRPlain(w.total_expenses),
                        formatINRPlain(w.net_flow),
                      ]),
                    ],
                  })
                }
              />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
          {period === 'custom' && (
            <>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-md"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-md"
              />
            </>
          )}
          <select
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
          <select
            value={contractId}
            onChange={(e) => setContractId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Work Orders</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>{c.work_order_number}</option>
            ))}
          </select>
          <select
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-md"
          >
            <option value="">All Payment Methods</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
      </div>

      {loading || !data ? (
        <div className="p-8 text-center text-sm text-slate-500">Calculating financial summary...</div>
      ) : (
        <>
          {/* Top KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Today&apos;s Credits (In)</span>
                <ArrowDownLeft className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="text-xl font-bold font-mono text-emerald-700 mt-1.5">{formatINR(data.kpis.today_credits)}</p>
              <p className="text-[11px] text-slate-500 mt-1">Monthly: {formatINR(data.kpis.monthly_credits)}</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Today&apos;s Expenses (Out)</span>
                <ArrowUpRight className="w-4 h-4 text-rose-600" />
              </div>
              <p className="text-xl font-bold font-mono text-rose-700 mt-1.5">{formatINR(data.kpis.today_expenses)}</p>
              <p className="text-[11px] text-slate-500 mt-1">Monthly: {formatINR(data.kpis.monthly_expenses)}</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Net Daily Cash Flow</span>
                <Landmark className="w-4 h-4 text-[#0F2A4A]" />
              </div>
              <p
                className={`text-xl font-bold font-mono mt-1.5 ${
                  data.kpis.net_daily_cash_flow >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatINR(data.kpis.net_daily_cash_flow)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Selected Period Net: {formatINR(data.kpis.period_net_cash_flow)}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Pending Approvals</span>
                <Wallet className="w-4 h-4 text-amber-600" />
              </div>
              <p className="text-xl font-bold font-mono text-amber-700 mt-1.5">{data.kpis.pending_total_count} Entry(ies)</p>
              <p className="text-[11px] text-slate-500 mt-1">
                Exp: {formatINR(data.kpis.pending_expense_amount)} · Cr: {formatINR(data.kpis.pending_credit_amount)}
              </p>
            </div>
          </div>

          {/* Cash & Bank Balance + Selected Period Split */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="bg-slate-900 text-white rounded-lg p-4">
              <p className="text-[11px] uppercase tracking-wider text-slate-300 font-semibold">Cash in Hand Balance</p>
              <p className="text-2xl font-bold font-mono mt-1">{formatINR(data.kpis.cash_balance)}</p>
              <p className="text-[11px] text-slate-400 mt-1">Opening: {formatINR(data.kpis.cash_opening)}</p>
            </div>
            <div className="bg-[#0F2A4A] text-white rounded-lg p-4">
              <p className="text-[11px] uppercase tracking-wider text-blue-200 font-semibold">Bank Accounts Balance</p>
              <p className="text-2xl font-bold font-mono mt-1">{formatINR(data.kpis.bank_balance)}</p>
              <p className="text-[11px] text-blue-200/80 mt-1">Opening: {formatINR(data.kpis.bank_opening)}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs space-y-1.5">
              <p className="font-bold text-slate-800">Period Breakdown ({data.period.from_date} to {data.period.to_date})</p>
              <div className="flex justify-between">
                <span className="text-slate-600">Client / RA / Advance Receipts:</span>
                <span className="font-mono font-semibold text-emerald-700">{formatINR(data.kpis.period_client_receipts)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Refunds &amp; Transfers:</span>
                <span className="font-mono font-semibold text-slate-700">{formatINR(data.kpis.period_refunds_transfers)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-100 pt-1">
                <span className="text-slate-600">Approved Expenses (Debit):</span>
                <span className="font-mono font-semibold text-rose-700">{formatINR(data.kpis.period_expenses)}</span>
              </div>
            </div>
          </div>

          <div className="bg-blue-50/70 border border-blue-200 rounded-md px-3.5 py-2.5 text-[11px] text-blue-900">
            {data.accounting_note}
          </div>

          {/* Location-wise & Work-order-wise Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Location-Wise Totals</h4>
              </div>
              {data.location_totals.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No approved entries in this period.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                        <th className="py-2.5 px-3">Location</th>
                        <th className="py-2.5 px-3 text-right">Credits</th>
                        <th className="py-2.5 px-3 text-right">Expenses</th>
                        <th className="py-2.5 px-3 text-right">Net Flow</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.location_totals.map((l) => (
                        <tr key={l.location_id}>
                          <td className="py-2.5 px-3 font-medium text-slate-800">{l.location_name}</td>
                          <td className="py-2.5 px-3 text-right font-mono text-emerald-700">{formatINR(l.total_credits)}</td>
                          <td className="py-2.5 px-3 text-right font-mono text-rose-700">{formatINR(l.total_expenses)}</td>
                          <td className={`py-2.5 px-3 text-right font-mono font-semibold ${l.net_flow >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {formatINR(l.net_flow)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
                <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Work Order-Wise Totals</h4>
              </div>
              {data.work_order_totals.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No approved entries in this period.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                        <th className="py-2.5 px-3">Work Order</th>
                        <th className="py-2.5 px-3 text-right">Credits</th>
                        <th className="py-2.5 px-3 text-right">Expenses</th>
                        <th className="py-2.5 px-3 text-right">Net Flow</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.work_order_totals.map((w) => (
                        <tr key={w.contract_id}>
                          <td className="py-2.5 px-3">
                            <span className="font-mono font-semibold text-slate-800">{w.work_order_number}</span>
                            <span className="block text-[10px] text-slate-500">{w.location_name}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-emerald-700">{formatINR(w.total_credits)}</td>
                          <td className="py-2.5 px-3 text-right font-mono text-rose-700">{formatINR(w.total_expenses)}</td>
                          <td className={`py-2.5 px-3 text-right font-mono font-semibold ${w.net_flow >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {formatINR(w.net_flow)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Opening Balances Modal (Admin only) */}
      <Modal
        open={openingModal}
        onClose={() => setOpeningModal(false)}
        title="Configure Cash & Bank Opening Balances"
      >
        <form onSubmit={handleSaveOpening} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Cash in Hand Opening Balance (INR)</label>
            <input
              type="number"
              step="0.01"
              value={openingForm.cash_opening}
              onChange={(e) => setOpeningForm({ ...openingForm, cash_opening: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Bank Accounts Opening Balance (INR)</label>
            <input
              type="number"
              step="0.01"
              value={openingForm.bank_opening}
              onChange={(e) => setOpeningForm({ ...openingForm, bank_opening: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setOpeningModal(false)} className="px-3.5 py-2 border border-slate-300 rounded-md">
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingOpening}
              className="px-4 py-2 bg-[#0F2A4A] text-white font-semibold rounded-md disabled:opacity-60"
            >
              {savingOpening ? 'Saving...' : 'Save Balances'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
