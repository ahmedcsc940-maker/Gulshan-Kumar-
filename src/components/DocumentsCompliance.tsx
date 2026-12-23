import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  Download,
  Eye,
  CheckCircle2,
  FileSpreadsheet,
  Files,
  Trash2,
  Check,
  X,
  AlertTriangle,
  Search,
  ChevronDown,
  Plus,
  ScanText,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, softDeletePrivateFile, type AuthUser } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { WorkerDocumentAiModal } from './WorkerDocumentAiModal';
import { GatePassAutoDetectPanel } from './GatePassAutoDetectPanel';
import { exportStructuredReport, formatBytes, TODAY_ISO } from '../lib/exportUtils';
import {
  EmptyState,
  FileInputWithRemove,
  InlineAlert,
  inputCls,
  labelCls,
  Modal,
  primaryBtnCls,
  ReportExportMenu,
  secondaryBtnCls,
  SectionHeader,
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

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// Shared Soft-Delete Modal for Private Files (Admin / Authorized Uploader)
function SoftDeleteFileModal({
  target,
  onClose,
  onSuccess,
}: {
  target: { fileId: string; label: string } | null;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    if (reason.trim().length < 4) {
      setErr('Please provide a clear deletion reason (at least 4 characters).');
      return;
    }
    setSubmitting(true);
    setErr('');
    try {
      await softDeletePrivateFile(target.fileId, reason.trim());
      setReason('');
      onSuccess(`Archived file "${target.label}" (recoverable by Admin in Administration → Archived Files).`);
      onClose();
    } catch (error: unknown) {
      setErr(error instanceof Error ? error.message : 'Failed to archive file');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={Boolean(target)}
      title="Soft-Delete Private Document"
      onClose={() => {
        setReason('');
        setErr('');
        onClose();
      }}
      maxWidth="max-w-md"
    >
      <form onSubmit={handleConfirm} className="space-y-4">
        {err && <InlineAlert type="error" message={err} onDismiss={() => setErr('')} />}
        <p className="text-sm text-slate-700">
          Remove <span className="font-semibold text-slate-900">{target?.label}</span> from active listings? The file is
          soft-deleted with a full audit record and can be recovered by Boss Admin.
        </p>
        <div>
          <label className={labelCls}>Mandatory Deletion Reason</label>
          <input
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Uploaded wrong month challan / duplicate scan"
            className={inputCls}
          />
        </div>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button type="button" onClick={onClose} className={secondaryBtnCls}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md disabled:opacity-50"
          >
            <Trash2 className="w-4 h-4" />
            {submitting ? 'Archiving...' : 'Archive File'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ==================== HR DOCUMENT UPLOAD & BULK UPLOAD ====================

interface HrDocRow {
  id: number;
  location_name: string;
  work_order_number: string | null;
  doc_month: number;
  doc_year: number;
  document_type: string;
  file_id: string | null;
  batch_id?: string | null;
  original_name: string | null;
  size_bytes: number | null;
  status: 'Pending' | 'Uploaded' | 'Verified';
  uploaded_by?: number | null;
  uploaded_by_name: string | null;
  verified_by_name: string | null;
  uploaded_at: string;
  remarks: string;
}

interface BulkUploadResult {
  batch_id: string;
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    filename: string;
    ok: boolean;
    id?: number;
    file_id?: string;
    duplicateWarning?: boolean;
    error?: string;
  }>;
}

interface SearchableOption {
  id: string;
  label: string;
  sublabel?: string;
}

function SearchableManualCombobox({
  label,
  required = true,
  placeholder,
  options,
  selectedId,
  manualValue,
  onSelectOption,
  onManualChange,
  emptyHint,
}: {
  label: string;
  required?: boolean;
  placeholder: string;
  options: SearchableOption[];
  selectedId: string;
  manualValue: string;
  onSelectOption: (option: SearchableOption | null) => void;
  onManualChange: (text: string) => void;
  emptyHint: string;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => o.id === selectedId) || null;
  const displayValue = selectedOption ? selectedOption.label : manualValue;

  const query = displayValue.trim().toLowerCase();
  const filtered = query
    ? options.filter(
        (o) =>
          o.label.toLowerCase().includes(query) ||
          (o.sublabel ? o.sublabel.toLowerCase().includes(query) : false)
      )
    : options;

  const exactMatch = options.some((o) => o.label.trim().toLowerCase() === query);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center justify-between gap-2 mb-1">
        <label className="block text-xs font-medium text-slate-700">
          {label}
          {required && <span className="text-red-600 ml-0.5">*</span>}
        </label>
        {selectedOption ? (
          <span className="text-[11px] font-medium text-emerald-700">Saved</span>
        ) : manualValue.trim() ? (
          <span className="text-[11px] font-medium text-[#0B4EA2]">Manual Entry</span>
        ) : null}
      </div>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          required={required}
          value={displayValue}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            const val = e.target.value;
            onSelectOption(null);
            onManualChange(val);
            setOpen(true);
          }}
          placeholder={placeholder}
          autoComplete="off"
          className={`${inputCls} pl-8 pr-14`}
        />
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {displayValue && (
            <button
              type="button"
              onClick={() => {
                onSelectOption(null);
                onManualChange('');
                setOpen(true);
              }}
              className="p-1 text-slate-400 hover:text-slate-700 rounded"
              title="Clear selection"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="p-1 text-slate-500 hover:text-slate-800 rounded"
            title="Toggle dropdown"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div className="absolute z-50 mt-1 w-full bg-white border border-slate-200 rounded-md shadow-lg max-h-56 overflow-y-auto">
          {filtered.length > 0 ? (
            <ul className="py-1 divide-y divide-slate-100">
              {filtered.map((opt) => {
                const isSelected = opt.id === selectedId;
                return (
                  <li key={opt.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectOption(opt);
                        onManualChange('');
                        setOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 hover:bg-slate-50 ${
                        isSelected ? 'bg-sky-50 text-[#0B4EA2] font-semibold' : 'text-slate-800'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{opt.label}</div>
                        {opt.sublabel && <div className="text-[11px] text-slate-500 truncate">{opt.sublabel}</div>}
                      </div>
                      {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-[#0B4EA2]" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="px-3 py-2 text-xs text-slate-500">{emptyHint}</div>
          )}

          {displayValue.trim() && !exactMatch && (
            <div className="border-t border-slate-200 bg-slate-50 p-1.5">
              <button
                type="button"
                onClick={() => {
                  onSelectOption(null);
                  onManualChange(displayValue.trim());
                  setOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded text-xs font-medium text-[#0B4EA2] hover:bg-sky-100 inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Use manual entry: &ldquo;{displayValue.trim()}&rdquo;</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function HrDocumentsModule({ user }: { user: AuthUser }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const [docs, setDocs] = useState<HrDocRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [bulkFiles, setBulkFiles] = useState<File[]>([]);
  const [bulkUploading, setBulkUploading] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkUploadResult | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ fileId: string; label: string } | null>(null);

  const now = new Date();
  const [form, setForm] = useState({
    location_id: '',
    manual_location: '',
    contract_id: '',
    manual_work_order: '',
    doc_month: String(now.getMonth() + 1),
    doc_year: String(now.getFullYear()),
    document_type: 'PF Challan & ECR',
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [hRes, lRes, cRes] = await Promise.all([
        apiFetch<{ documents: HrDocRow[] }>('/api/hr-documents'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setDocs(hRes.documents || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load HR documents');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  const locationOptions: SearchableOption[] = locations.map((l) => ({
    id: String(l.id),
    label: l.name,
  }));

  const filteredContracts = form.location_id
    ? contracts.filter((c) => c.location_id === Number(form.location_id))
    : contracts;

  const workOrderOptions: SearchableOption[] = (filteredContracts.length > 0 ? filteredContracts : contracts).map((c) => {
    const locName = locations.find((l) => l.id === c.location_id)?.name;
    return {
      id: String(c.id),
      label: c.work_order_number,
      sublabel: [c.client_name, locName].filter(Boolean).join(' · '),
    };
  });

  function resetFormDefaults() {
    setForm({
      location_id: activeContract
        ? String(activeContract.location_id)
        : !isAdmin && contracts[0]
        ? String(contracts[0].location_id)
        : '',
      manual_location: '',
      contract_id: activeContractId || (!isAdmin && contracts[0] ? String(contracts[0].id) : ''),
      manual_work_order: '',
      doc_month: String(now.getMonth() + 1),
      doc_year: String(now.getFullYear()),
      document_type: 'PF Challan & ECR',
      remarks: '',
    });
  }

  function validateLocationAndWorkOrder(): string | null {
    if (!form.location_id && !form.manual_location.trim()) {
      return 'Location is required. Search and select a Location or type it manually.';
    }
    if (!form.contract_id && !form.manual_work_order.trim()) {
      return 'Work Order is required. Search and select a Work Order or type it manually.';
    }
    return null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const validationErr = validateLocationAndWorkOrder();
    if (validationErr) {
      setError(validationErr);
      return;
    }
    try {
      const fd = new FormData();
      if (form.location_id) {
        fd.append('location_id', form.location_id);
      } else {
        fd.append('manual_location', form.manual_location.trim());
      }
      if (form.contract_id) {
        fd.append('contract_id', form.contract_id);
      } else {
        fd.append('manual_work_order', form.manual_work_order.trim());
      }
      fd.append('doc_month', form.doc_month);
      fd.append('doc_year', form.doc_year);
      fd.append('document_type', form.document_type);
      fd.append('remarks', form.remarks);
      if (file) fd.append('file', file);

      await apiFetch('/api/hr-documents', { method: 'POST', body: fd, isFormData: true });
      setSuccess('HR document and Location / Work Order metadata saved securely');
      setModalOpen(false);
      setFile(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to upload HR document');
    }
  }

  async function handleBulkSubmit(e: React.FormEvent) {
    e.preventDefault();
    const validationErr = validateLocationAndWorkOrder();
    if (validationErr) {
      setError(validationErr);
      return;
    }
    if (bulkFiles.length === 0) {
      setError('Please select at least 1 file (up to 25 files per batch).');
      return;
    }
    if (bulkFiles.length > 25) {
      setError('Maximum 25 files are allowed per bulk upload batch.');
      return;
    }
    setError('');
    setBulkUploading(true);
    setBulkResult(null);
    try {
      const fd = new FormData();
      if (form.location_id) {
        fd.append('location_id', form.location_id);
      } else {
        fd.append('manual_location', form.manual_location.trim());
      }
      if (form.contract_id) {
        fd.append('contract_id', form.contract_id);
      } else {
        fd.append('manual_work_order', form.manual_work_order.trim());
      }
      fd.append('doc_month', form.doc_month);
      fd.append('doc_year', form.doc_year);
      fd.append('document_type', form.document_type);
      fd.append('remarks', form.remarks);
      for (const f of bulkFiles) {
        fd.append('files', f);
      }

      const res = await apiFetch<BulkUploadResult>('/api/hr-documents/bulk', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setBulkResult(res);
      setSuccess(`Bulk batch ${res.batch_id}: uploaded ${res.succeeded} of ${res.total} files with Location & Work Order metadata.`);
      setBulkFiles([]);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk upload failed');
    } finally {
      setBulkUploading(false);
    }
  }

  async function handleStatus(id: number, status: 'Pending' | 'Uploaded' | 'Verified') {
    try {
      await apiFetch(`/api/hr-documents/${id}/status`, { method: 'PATCH', body: { status } });
      setSuccess(`Updated HR document status to ${status}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Monthly HR Documents & Bulk Upload"
        subtitle="Upload single or bulk (up to 25 files) monthly compliance records (PF, ESIC, Wage Register, Attendance, Labour License) in PDF, JPG, PNG, XLS, or XLSX."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                resetFormDefaults();
                setBulkFiles([]);
                setBulkResult(null);
                setBulkModalOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Files className="w-4 h-4" />
              Bulk Upload (Up to 25)
            </button>
            <button
              type="button"
              onClick={() => {
                resetFormDefaults();
                setFile(null);
                setModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Upload className="w-4 h-4" />
              Upload HR Document
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading HR documents...</div>
      ) : docs.length === 0 ? (
        <EmptyState
          title="No monthly HR documents uploaded yet"
          description="Upload PF/ESIC challans, wage registers, and site compliance documents singly or in batches up to 25 files."
          actionLabel="Upload First HR Document"
          onAction={() => {
            resetFormDefaults();
            setModalOpen(true);
          }}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Period</th>
                <th className="py-3 px-4">Location &amp; Work Order</th>
                <th className="py-3 px-4">Document Type &amp; File</th>
                <th className="py-3 px-4">Uploaded By &amp; Date</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {docs.map((d) => {
                const canDeleteFile = Boolean(d.file_id) && isAdmin;
                return (
                  <tr key={d.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">
                      {MONTHS[d.doc_month - 1]} {d.doc_year}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{d.location_name}</div>
                      {d.work_order_number && (
                        <div className="text-xs text-slate-500 font-mono">{d.work_order_number}</div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{d.document_type}</div>
                      {d.original_name && (
                        <div className="text-xs text-slate-500">
                          {d.original_name} ({formatBytes(d.size_bytes || 0)})
                        </div>
                      )}
                      {d.batch_id && (
                        <div className="text-[11px] font-mono text-slate-400">Batch {d.batch_id}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <div>{d.uploaded_by_name || '—'}</div>
                      <div className="font-mono text-slate-500">{d.uploaded_at.slice(0, 10)}</div>
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={d.status} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      {d.file_id && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              downloadPrivateFile(d.file_id!, d.original_name || 'hr-doc', 'view').catch((err) =>
                                setError(err.message)
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadPrivateFile(d.file_id!, d.original_name || 'hr-doc', 'download').catch((err) =>
                                setError(err.message)
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </button>
                        </>
                      )}
                      {isAdmin && d.status !== 'Verified' && (
                        <button
                          type="button"
                          onClick={() => handleStatus(d.id, 'Verified')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verify
                        </button>
                      )}
                      {canDeleteFile && (
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteTarget({
                              fileId: d.file_id!,
                              label: d.original_name || d.document_type,
                            })
                          }
                          className="inline-flex items-center text-xs font-medium text-red-600 hover:underline"
                          title="Soft-Delete File"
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

      {/* Single Upload Modal */}
      <Modal open={modalOpen} title="Upload Monthly HR Document" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <SearchableManualCombobox
              label="Location"
              required
              placeholder="Search or enter Location..."
              options={locationOptions}
              selectedId={form.location_id}
              manualValue={form.manual_location}
              onSelectOption={(opt) =>
                setForm((prev) => ({
                  ...prev,
                  location_id: opt ? opt.id : '',
                  contract_id: opt && opt.id !== prev.location_id ? '' : prev.contract_id,
                }))
              }
              onManualChange={(text) =>
                setForm((prev) => ({
                  ...prev,
                  manual_location: text,
                  contract_id: '',
                }))
              }
              emptyHint="No saved locations match. Type to enter Location manually."
            />
            <SearchableManualCombobox
              label="Work Order"
              required
              placeholder="Search or enter Work Order..."
              options={workOrderOptions}
              selectedId={form.contract_id}
              manualValue={form.manual_work_order}
              onSelectOption={(opt) =>
                setForm((prev) => ({
                  ...prev,
                  contract_id: opt ? opt.id : '',
                }))
              }
              onManualChange={(text) =>
                setForm((prev) => ({
                  ...prev,
                  manual_work_order: text,
                }))
              }
              emptyHint="No saved work orders match. Type to enter Work Order manually."
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Month</label>
              <select
                value={form.doc_month}
                onChange={(e) => setForm({ ...form, doc_month: e.target.value })}
                className={inputCls}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Year</label>
              <input
                type="number"
                min="2020"
                max="2040"
                required
                value={form.doc_year}
                onChange={(e) => setForm({ ...form, doc_year: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>HR Document Type</label>
            <select
              value={form.document_type}
              onChange={(e) => setForm({ ...form, document_type: e.target.value })}
              className={inputCls}
            >
              <option value="PF Challan & ECR">PF Challan &amp; ECR</option>
              <option value="ESIC Challan">ESIC Challan</option>
              <option value="Monthly Wage Register">Monthly Wage Register</option>
              <option value="Attendance Muster Roll">Attendance Muster Roll</option>
              <option value="Bank Salary Transfer Proof">Bank Salary Transfer Proof</option>
              <option value="Labour License / BOCW">Labour License / BOCW</option>
              <option value="Safety Induction & Gate Pass">Safety Induction &amp; Gate Pass</option>
              <option value="Other HR Compliance">Other HR Compliance</option>
            </select>
          </div>

          <div>
            <label className={labelCls}>Select File (PDF, JPG, PNG, XLS, XLSX)</label>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.xls,.xlsx"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Remarks</label>
            <input
              type="text"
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
              Save HR Document
            </button>
          </div>
        </form>
      </Modal>

      {/* Bulk Upload Modal (Up to 25 Files) */}
      <Modal
        open={bulkModalOpen}
        title="Bulk Upload Monthly HR Documents (Up to 25 Files)"
        onClose={() => setBulkModalOpen(false)}
      >
        <form onSubmit={handleBulkSubmit} className="space-y-4">
          {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <SearchableManualCombobox
              label="Location"
              required
              placeholder="Search or enter Location..."
              options={locationOptions}
              selectedId={form.location_id}
              manualValue={form.manual_location}
              onSelectOption={(opt) =>
                setForm((prev) => ({
                  ...prev,
                  location_id: opt ? opt.id : '',
                  contract_id: opt && opt.id !== prev.location_id ? '' : prev.contract_id,
                }))
              }
              onManualChange={(text) =>
                setForm((prev) => ({
                  ...prev,
                  manual_location: text,
                  contract_id: '',
                }))
              }
              emptyHint="No saved locations match. Type to enter Location manually."
            />
            <SearchableManualCombobox
              label="Work Order"
              required
              placeholder="Search or enter Work Order..."
              options={workOrderOptions}
              selectedId={form.contract_id}
              manualValue={form.manual_work_order}
              onSelectOption={(opt) =>
                setForm((prev) => ({
                  ...prev,
                  contract_id: opt ? opt.id : '',
                }))
              }
              onManualChange={(text) =>
                setForm((prev) => ({
                  ...prev,
                  manual_work_order: text,
                }))
              }
              emptyHint="No saved work orders match. Type to enter Work Order manually."
            />
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Month</label>
              <select
                value={form.doc_month}
                onChange={(e) => setForm({ ...form, doc_month: e.target.value })}
                className={inputCls}
              >
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Year</label>
              <input
                type="number"
                min="2020"
                max="2040"
                required
                value={form.doc_year}
                onChange={(e) => setForm({ ...form, doc_year: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Document Type</label>
              <select
                value={form.document_type}
                onChange={(e) => setForm({ ...form, document_type: e.target.value })}
                className={inputCls}
              >
                <option value="PF Challan & ECR">PF Challan &amp; ECR</option>
                <option value="ESIC Challan">ESIC Challan</option>
                <option value="Monthly Wage Register">Monthly Wage Register</option>
                <option value="Attendance Muster Roll">Attendance Muster Roll</option>
                <option value="Bank Salary Transfer Proof">Bank Salary Transfer Proof</option>
                <option value="Labour License / BOCW">Labour License / BOCW</option>
                <option value="Safety Induction & Gate Pass">Safety Induction &amp; Gate Pass</option>
                <option value="Other HR Compliance">Other HR Compliance</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Select Files (Multiple — Up to 25 PDF / Image / Excel Files)</label>
            <input
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png,.xls,.xlsx"
              onChange={(e) => setBulkFiles(Array.from(e.target.files || []).slice(0, 25))}
              className={inputCls}
            />
            {bulkFiles.length > 0 && (
              <p className="mt-1 text-xs text-slate-600">
                {bulkFiles.length} {bulkFiles.length === 1 ? 'file' : 'files'} selected for batch upload.
              </p>
            )}
          </div>

          <div>
            <label className={labelCls}>Batch Remarks (Optional)</label>
            <input
              type="text"
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              placeholder="e.g. Monthly statutory compliance bundle"
              className={inputCls}
            />
          </div>

          {bulkResult && (
            <div className="border border-slate-200 rounded-md bg-slate-50 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                <span>Batch {bulkResult.batch_id} Results</span>
                <span>
                  {bulkResult.succeeded} Succeeded · {bulkResult.failed} Failed / {bulkResult.total} Total
                </span>
              </div>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 bg-white border border-slate-200 rounded">
                {bulkResult.results.map((r, i) => (
                  <div key={i} className="px-3 py-2 text-xs flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 truncate">{r.filename}</div>
                      {r.duplicateWarning && (
                        <div className="text-amber-700 inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" />
                          Duplicate filename warning for this month &amp; document type
                        </div>
                      )}
                      {r.error && <div className="text-red-700">{r.error}</div>}
                    </div>
                    <StatusText status={r.ok ? 'Uploaded' : 'Rejected'} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setBulkModalOpen(false)} className={secondaryBtnCls}>
              Close
            </button>
            <button type="submit" disabled={bulkUploading || bulkFiles.length === 0} className={primaryBtnCls}>
              <Files className="w-4 h-4" />
              {bulkUploading ? 'Uploading Batch...' : `Upload ${bulkFiles.length || ''} Files`}
            </button>
          </div>
        </form>
      </Modal>

      <SoftDeleteFileModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />
    </div>
  );
}

// ==================== WORKER DOCUMENT UPLOAD & VERIFICATION ====================

interface WorkerDocRow {
  id: number;
  worker_id: number;
  staff_code?: string;
  worker_name: string;
  location_name: string;
  document_type: string;
  document_number: string;
  file_id: string;
  original_name: string;
  size_bytes: number;
  upload_date: string;
  expiry_date: string;
  verification_status?: string;
  uploaded_by_name: string;
}

interface WorkerComplianceRow {
  worker_id: number;
  staff_code?: string;
  worker_name: string;
  location_name: string;
  uploaded_count: number;
  missing: string[];
  expired: string[];
  expiring_soon: string[];
}

interface WorkerSimple {
  id: number;
  name: string;
  location_name: string;
}

const WORKER_DOC_TYPES = [
  'Aadhaar',
  'PAN',
  'Bank Passbook',
  'Cancelled Cheque',
  'Photograph',
  'Gate Pass',
  'UAN Card',
  'ESIC Card',
  'PMJJBY Enrolment',
  'PMSBY Enrolment',
  'Police Verification',
  'Medical Certificate',
  'Other',
];

export function WorkerDocumentsModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [documents, setDocuments] = useState<WorkerDocRow[]>([]);
  const [compliance, setCompliance] = useState<WorkerComplianceRow[]>([]);
  const [workers, setWorkers] = useState<WorkerSimple[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [tab, setTab] = useState<'compliance' | 'files' | 'gatepass'>('compliance');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiTargetWorker, setAiTargetWorker] = useState<{ id: number; staff_code?: string; name: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ fileId: string; label: string } | null>(null);

  const [form, setForm] = useState({
    worker_id: '',
    document_type: 'Aadhaar',
    document_number: '',
    upload_date: TODAY_ISO(),
    expiry_date: '',
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [dRes, wRes, lRes, cRes] = await Promise.all([
        apiFetch<{ documents: WorkerDocRow[]; compliance: WorkerComplianceRow[] }>('/api/worker-documents'),
        apiFetch<{ workers: WorkerSimple[] }>('/api/workers'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations').catch(() => ({ locations: [] })),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts').catch(() => ({ contracts: [] })),
      ]);
      setDocuments(dRes.documents || []);
      setCompliance(dRes.compliance || []);
      setWorkers(wRes.workers || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load worker documents');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Please select a document file to upload.');
      return;
    }
    setError('');
    try {
      const fd = new FormData();
      fd.append('worker_id', form.worker_id);
      fd.append('document_type', form.document_type);
      fd.append('document_number', form.document_number);
      fd.append('upload_date', form.upload_date);
      fd.append('expiry_date', form.expiry_date);
      fd.append('remarks', form.remarks);
      fd.append('file', file);

      await apiFetch('/api/worker-documents', { method: 'POST', body: fd, isFormData: true });
      setSuccess('Worker document uploaded securely');
      setModalOpen(false);
      setFile(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    }
  }

  async function handleVerify(id: number, verification_status: 'Verified' | 'Rejected') {
    setError('');
    try {
      await apiFetch(`/api/worker-documents/${id}/verify`, {
        method: 'PATCH',
        body: { verification_status },
      });
      setSuccess(`Worker document #${id} marked ${verification_status}`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification update failed');
    }
  }

  const today = TODAY_ISO();

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Worker Documents & KYC Vault"
        subtitle="Store and verify Aadhaar, PAN, Gate Pass, Bank Passbook, Photograph, Police Verification, and Medical Certificates with missing & expiry tracking."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('gatepass')}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors"
            >
              <ScanText className="w-4 h-4" />
              Gate Pass Auto-Detect &amp; Renewals
            </button>
            <button
              type="button"
              onClick={() => {
                setAiTargetWorker(null);
                setAiModalOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
            >
              <ScanText className="w-4 h-4" />
              AI Scan &amp; Auto-Fill
            </button>
            <button
              type="button"
              onClick={() => {
                setForm({
                  worker_id: workers[0] ? String(workers[0].id) : '',
                  document_type: 'Aadhaar',
                  document_number: '',
                  upload_date: TODAY_ISO(),
                  expiry_date: '',
                  remarks: '',
                });
                setFile(null);
                setModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <Upload className="w-4 h-4" />
              Upload Worker Document
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        <button
          type="button"
          onClick={() => setTab('compliance')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'compliance' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Missing &amp; Expiry Status ({compliance.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('files')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'files' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          Uploaded Documents ({documents.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('gatepass')}
          className={`px-3 py-1.5 text-xs font-medium rounded ${
            tab === 'gatepass' ? 'bg-white text-[#0B4EA2] shadow-sm font-semibold' : 'text-slate-600'
          }`}
        >
          Gate Pass Auto-Detect &amp; Renewals
        </button>
      </div>

      {tab === 'gatepass' ? (
        <GatePassAutoDetectPanel onApplied={loadAll} />
      ) : loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading worker documents...</div>
      ) : tab === 'compliance' ? (
        compliance.length === 0 ? (
          <EmptyState
            title="No active workers registered"
            description="Register workers in Manpower first to monitor missing KYC documents and expiry dates."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Worker &amp; Location</th>
                  <th className="py-3 px-4 text-right">Uploaded</th>
                  <th className="py-3 px-4">Missing Mandatory Docs</th>
                  <th className="py-3 px-4">Expired / Expiring Soon</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {compliance.map((c) => (
                  <tr key={c.worker_id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">
                        {c.worker_name}{' '}
                        {c.staff_code && <span className="font-mono text-xs text-slate-500">({c.staff_code})</span>}
                      </div>
                      <div className="text-xs text-slate-500">{c.location_name}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{c.uploaded_count}</td>
                    <td className="py-3 px-4 text-xs">
                      {c.missing.length === 0 ? (
                        <StatusText status="Complete" />
                      ) : (
                        <span className="text-amber-800">{c.missing.join(' · ')}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {c.expired.length > 0 && (
                        <div className="text-red-700 font-medium">Expired: {c.expired.join(', ')}</div>
                      )}
                      {c.expiring_soon.length > 0 && (
                        <div className="text-amber-700">Expiring soon: {c.expiring_soon.join(', ')}</div>
                      )}
                      {c.expired.length === 0 && c.expiring_soon.length === 0 && (
                        <span className="text-slate-400">No expiry alerts</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-3">
                      <button
                        type="button"
                        onClick={() => {
                          setAiTargetWorker({
                            id: c.worker_id,
                            staff_code: c.staff_code,
                            name: c.worker_name,
                          });
                          setAiModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
                      >
                        <ScanText className="w-3.5 h-3.5" />
                        AI Scan
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setForm({
                            worker_id: String(c.worker_id),
                            document_type: c.missing[0] || 'Gate Pass',
                            document_number: '',
                            upload_date: TODAY_ISO(),
                            expiry_date: '',
                            remarks: '',
                          });
                          setFile(null);
                          setModalOpen(true);
                        }}
                        className="text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        Upload Doc
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : documents.length === 0 ? (
        <EmptyState
          title="No worker documents uploaded yet"
          description="Upload Aadhaar, PAN, Gate Pass, Passbook, Medical, and Police Verification files into private role-restricted storage."
          actionLabel="Upload Worker Document"
          onAction={() => setModalOpen(true)}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Worker &amp; Site</th>
                <th className="py-3 px-4">Document Type</th>
                <th className="py-3 px-4">File</th>
                <th className="py-3 px-4">Expiry Date</th>
                <th className="py-3 px-4">Verification</th>
                <th className="py-3 px-4 text-right">Access &amp; Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {documents.map((d) => {
                const isExpired = Boolean(d.expiry_date && d.expiry_date < today);
                const vStatus = d.verification_status || 'Pending';
                return (
                  <tr key={d.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">
                        {d.worker_name}{' '}
                        {d.staff_code && <span className="font-mono text-xs text-slate-500">({d.staff_code})</span>}
                      </div>
                      <div className="text-xs text-slate-500">{d.location_name}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{d.document_type}</div>
                      {d.document_number && <div className="text-xs font-mono text-slate-500">{d.document_number}</div>}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <div>
                        {d.original_name} ({formatBytes(d.size_bytes)})
                      </div>
                      <div className="font-mono text-slate-400">{d.upload_date}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs">
                      {d.expiry_date ? (
                        <span className={isExpired ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                          {d.expiry_date} {isExpired ? '(Expired)' : ''}
                        </span>
                      ) : (
                        'No expiry'
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={vStatus} />
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() =>
                          downloadPrivateFile(d.file_id, d.original_name, 'view').catch((err) => setError(err.message))
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadPrivateFile(d.file_id, d.original_name, 'download').catch((err) =>
                            setError(err.message)
                          )
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                      {vStatus !== 'Verified' && (
                        <button
                          type="button"
                          onClick={() => handleVerify(d.id, 'Verified')}
                          className="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-700 hover:underline"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Verify
                        </button>
                      )}
                      {vStatus !== 'Rejected' && (
                        <button
                          type="button"
                          onClick={() => handleVerify(d.id, 'Rejected')}
                          className="inline-flex items-center gap-0.5 text-xs font-medium text-red-700 hover:underline"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteTarget({
                              fileId: d.file_id,
                              label: `${d.worker_name} — ${d.document_type}`,
                            })
                          }
                          className="inline-flex items-center text-xs font-medium text-red-600 hover:underline"
                          title="Soft-Delete File"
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

      <Modal open={modalOpen} title="Upload Worker Document" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Worker</label>
              <select
                required
                value={form.worker_id}
                onChange={(e) => setForm({ ...form, worker_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- Select Worker --</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.location_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Document Type</label>
              <select
                value={form.document_type}
                onChange={(e) => setForm({ ...form, document_type: e.target.value })}
                className={inputCls}
              >
                {WORKER_DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Document Number (Optional)</label>
              <input
                type="text"
                value={form.document_number}
                onChange={(e) => setForm({ ...form, document_number: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Upload Date</label>
              <input
                type="date"
                required
                value={form.upload_date}
                onChange={(e) => setForm({ ...form, upload_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Expiry Date (if applicable)</label>
              <input
                type="date"
                value={form.expiry_date}
                onChange={(e) => setForm({ ...form, expiry_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Document File (PDF, JPG, PNG)</label>
            <input
              type="file"
              required
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              Upload Securely
            </button>
          </div>
        </form>
      </Modal>

      <SoftDeleteFileModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />

      <WorkerDocumentAiModal
        open={aiModalOpen}
        onClose={() => {
          setAiModalOpen(false);
          setAiTargetWorker(null);
        }}
        user={user}
        locations={locations}
        contracts={contracts}
        existingWorkers={workers.map((w) => ({
          id: w.id,
          name: w.name,
          location_name: w.location_name,
        }))}
        preselectedWorker={aiTargetWorker}
        onSaved={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />
    </div>
  );
}

// ==================== MEASUREMENT EXCEL UPLOAD ====================

interface MeasurementRow {
  id: number;
  location_name: string;
  work_order_number: string;
  client_name: string;
  measurement_date: string;
  work_type: string;
  sheet_title: string;
  version_number: number;
  file_id: string;
  original_name: string;
  size_bytes: number;
  uploaded_by_name: string;
  uploaded_at: string;
  notes: string;
}

interface MeasurementTotal {
  location_name: string;
  work_order_number: string;
  total_files: number;
  last_upload: string;
}

export function MeasurementsModule({ user }: { user: AuthUser }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const [files, setFiles] = useState<MeasurementRow[]>([]);
  const [totals, setTotals] = useState<MeasurementTotal[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ fileId: string; label: string } | null>(null);

  const [form, setForm] = useState({
    location_id: '',
    contract_id: '',
    measurement_date: TODAY_ISO(),
    work_type: 'Painting',
    sheet_title: '',
    notes: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [mRes, lRes, cRes] = await Promise.all([
        apiFetch<{ files: MeasurementRow[]; totalsByContract: MeasurementTotal[] }>('/api/measurements'),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setFiles(mRes.files || []);
      setTotals(mRes.totalsByContract || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load measurement files');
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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!excelFile) {
      setError('Please select an .xls or .xlsx Excel measurement sheet.');
      return;
    }
    setError('');
    try {
      const fd = new FormData();
      fd.append('location_id', form.location_id);
      fd.append('contract_id', form.contract_id);
      fd.append('measurement_date', form.measurement_date);
      fd.append('work_type', form.work_type);
      fd.append('sheet_title', form.sheet_title);
      fd.append('notes', form.notes);
      fd.append('file', excelFile);

      const res = await apiFetch<{ version_number: number }>('/api/measurements', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setSuccess(`Uploaded measurement sheet "${form.sheet_title}" (Version v${res.version_number})`);
      setModalOpen(false);
      setExcelFile(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Measurement Excel Sheets"
        subtitle="Upload XLS and XLSX measurement books with automatic version history. Re-uploading the same sheet title preserves all prior versions."
        actions={
          <button
            type="button"
            onClick={() => {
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
                measurement_date: TODAY_ISO(),
                work_type: 'Painting',
                sheet_title: '',
                notes: '',
              });
              setExcelFile(null);
              setModalOpen(true);
            }}
            className={primaryBtnCls}
          >
            <FileSpreadsheet className="w-4 h-4" />
            Upload Measurement Excel
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {totals.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs font-semibold text-slate-700 mb-3">Total Measurement Files by Location &amp; Contract</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {totals.map((t, idx) => (
              <div key={idx} className="border border-slate-200 rounded-md px-3.5 py-2.5 bg-slate-50/50">
                <div className="text-sm font-medium text-slate-900 truncate">{t.location_name}</div>
                <div className="text-xs font-mono text-slate-500">{t.work_order_number}</div>
                <div className="mt-1.5 text-xs font-mono text-[#0B4EA2] font-semibold">
                  {t.total_files} {t.total_files === 1 ? 'file' : 'files'} · Last {t.last_upload.slice(0, 10)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading measurement sheets...</div>
      ) : files.length === 0 ? (
        <EmptyState
          title="No measurement Excel sheets uploaded yet"
          description="Upload .xls or .xlsx measurement sheets linked to a location, contract, work order, and work type."
          actionLabel="Upload First Measurement Excel"
          onAction={() => setModalOpen(true)}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Sheet Title &amp; Version</th>
                <th className="py-3 px-4">Location &amp; Work Order</th>
                <th className="py-3 px-4">Work Type</th>
                <th className="py-3 px-4">Measurement Date</th>
                <th className="py-3 px-4">File &amp; Uploaded By</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {files.map((f) => (
                <tr key={f.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">
                      {f.sheet_title} <span className="font-mono text-xs text-[#0B4EA2]">v{f.version_number}</span>
                    </div>
                    {f.notes && <div className="text-xs text-slate-500">{f.notes}</div>}
                  </td>
                  <td className="py-3 px-4">
                    <div className="text-slate-800">{f.location_name}</div>
                    <div className="text-xs font-mono text-slate-500">{f.work_order_number}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-700">{f.work_type}</td>
                  <td className="py-3 px-4 font-mono text-xs">{f.measurement_date}</td>
                  <td className="py-3 px-4 text-xs text-slate-600">
                    <div>
                      {f.original_name} ({formatBytes(f.size_bytes)})
                    </div>
                    <div className="text-slate-500">
                      {f.uploaded_by_name} · {f.uploaded_at.slice(0, 10)}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-3">
                    <button
                      type="button"
                      onClick={() =>
                        downloadPrivateFile(f.file_id, f.original_name, 'download').catch((err) => setError(err.message))
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Excel
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({
                            fileId: f.file_id,
                            label: `${f.sheet_title} v${f.version_number} (${f.original_name})`,
                          })
                        }
                        className="inline-flex items-center text-xs font-medium text-red-600 hover:underline"
                        title="Soft-Delete Measurement File"
                      >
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

      <Modal open={modalOpen} title="Upload Measurement Excel (.xls / .xlsx)" onClose={() => setModalOpen(false)}>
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
                <option value="">-- Select Work Order --</option>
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
              <label className={labelCls}>Measurement Date</label>
              <input
                type="date"
                required
                value={form.measurement_date}
                onChange={(e) => setForm({ ...form, measurement_date: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Work Type</label>
              <select
                value={form.work_type}
                onChange={(e) => setForm({ ...form, work_type: e.target.value })}
                className={inputCls}
              >
                <option value="Painting">Painting</option>
                <option value="Scaffolding">Scaffolding</option>
                <option value="Manpower">Manpower</option>
                <option value="Multiple">Multiple</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Sheet Title (reuse exact title to create new version)</label>
            <input
              type="text"
              required
              value={form.sheet_title}
              onChange={(e) => setForm({ ...form, sheet_title: e.target.value })}
              placeholder="e.g. Tank Farm Area-A Measurement Book"
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Excel File (.xls or .xlsx)</label>
            <input
              type="file"
              required
              accept=".xls,.xlsx"
              onChange={(e) => setExcelFile(e.target.files?.[0] || null)}
              className={inputCls}
            />
          </div>

          <div>
            <label className={labelCls}>Revision / Engineer Notes</label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="e.g. Revised area after client joint measurement"
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              Upload Measurement File
            </button>
          </div>
        </form>
      </Modal>

      <SoftDeleteFileModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />
    </div>
  );
}

// ==================== RATION FILES UPLOAD & MANAGEMENT ====================

interface RationFileRow {
  id: number;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  file_month: number;
  file_year: number;
  file_category: string;
  file_id: string;
  original_name: string;
  size_bytes: number;
  remarks: string;
  status: 'Uploaded' | 'Verified';
  uploaded_by: number;
  uploaded_by_name: string | null;
  verified_by_name: string | null;
  uploaded_at: string;
}

const RATION_CATEGORIES = [
  'Ration Bill / Voucher',
  'Grocery Vendor Invoice',
  'Monthly Ration Distribution Sheet',
  'Mess / Kitchen Expense Sheet',
  'Room Rent / Utility Receipt',
  'Other Ration Document',
];

export function RationFilesModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const [files, setFiles] = useState<RationFileRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ fileId: string; label: string } | null>(null);

  const now = new Date();
  const [filterLoc, setFilterLoc] = useState('');
  const [filterYear, setFilterYear] = useState(String(now.getFullYear()));
  const [form, setForm] = useState({
    location_id: '',
    contract_id: '',
    file_month: String(now.getMonth() + 1),
    file_year: String(now.getFullYear()),
    file_category: RATION_CATEGORIES[0],
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filterLoc) qs.set('location_id', filterLoc);
      if (filterYear) qs.set('file_year', filterYear);
      const [rfRes, locRes, conRes] = await Promise.all([
        apiFetch<{ files: RationFileRow[] }>(`/api/ration-files${qs.toString() ? `?${qs.toString()}` : ''}`),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setFiles(rfRes.files || []);
      setLocations(locRes.locations || []);
      setContracts(conRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Ration files');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, [filterLoc, filterYear]);

  function openUpload() {
    const defaultLoc = filterLoc || (locations[0] ? String(locations[0].id) : '');
    setForm({
      location_id: defaultLoc,
      contract_id: '',
      file_month: String(now.getMonth() + 1),
      file_year: String(now.getFullYear()),
      file_category: RATION_CATEGORIES[0],
      remarks: '',
    });
    setUploadFile(null);
    setModalOpen(true);
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadFile) {
      setError('Please select a Ration file (PDF, Excel, CSV, or Image) to upload.');
      return;
    }
    setError('');
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('location_id', form.location_id);
      if (form.contract_id) fd.append('contract_id', form.contract_id);
      fd.append('file_month', form.file_month);
      fd.append('file_year', form.file_year);
      fd.append('file_category', form.file_category);
      fd.append('remarks', form.remarks);
      fd.append('file', uploadFile);

      await apiFetch('/api/ration-files', { method: 'POST', body: fd, isFormData: true });
      setSuccess(`Uploaded Ration file "${uploadFile.name}" successfully.`);
      setModalOpen(false);
      setUploadFile(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to upload Ration file');
    } finally {
      setUploading(false);
    }
  }

  async function handleVerify(id: number) {
    setError('');
    try {
      await apiFetch(`/api/ration-files/${id}/verify`, { method: 'PATCH' });
      setSuccess('Ration file marked as Verified.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  }

  const visibleContracts = contracts.filter((c) => !form.location_id || c.location_id === Number(form.location_id));

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Ration Files & Monthly Vouchers"
        subtitle="Upload, organize, and verify site-wise Ration bills, grocery invoices, and monthly ration distribution sheets."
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
            <select
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-md font-mono tabular-nums"
            >
              <option value="">All Years</option>
              {[now.getFullYear() + 1, now.getFullYear(), now.getFullYear() - 1, now.getFullYear() - 2].map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <ReportExportMenu
              label="Export Report"
              reportLabel="Ration Files Register"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `ration-files-${TODAY_ISO()}`,
                  sheetName: 'Ration Files',
                  title: 'Site-Wise Ration Files & Vouchers Register',
                  subtitle: filterYear ? `Year: ${filterYear}` : 'All Years',
                  columns: [
                    'Period',
                    'Location',
                    'Work Order',
                    'Category',
                    'Filename',
                    'Size',
                    'Uploaded By',
                    'Uploaded At',
                    'Status',
                    'Remarks',
                  ],
                  rows: files.map((f) => [
                    `${MONTHS[f.file_month - 1] || f.file_month} ${f.file_year}`,
                    f.location_name,
                    f.work_order_number || '',
                    f.file_category,
                    f.original_name,
                    formatBytes(f.size_bytes),
                    f.uploaded_by_name || '',
                    f.uploaded_at,
                    f.status,
                    f.remarks || '',
                  ]),
                  pdfColumns: ['Period', 'Location', 'Category', 'Filename', 'Uploaded By', 'Status'],
                  pdfRows: files.map((f) => [
                    `${MONTHS[f.file_month - 1] || f.file_month} ${f.file_year}`,
                    f.location_name,
                    f.file_category,
                    f.original_name,
                    f.uploaded_by_name || '—',
                    f.status,
                  ]),
                })
              }
            />
            <button type="button" onClick={openUpload} className={primaryBtnCls}>
              <Upload className="w-4 h-4" />
              Upload Ration File
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading Ration files...</div>
      ) : files.length === 0 ? (
        <EmptyState
          title="No Ration files uploaded yet"
          description="Upload site-wise ration bills, vendor invoices, or monthly ration sheets in PDF, Excel, CSV, or image format."
          actionLabel="Upload First Ration File"
          onAction={openUpload}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Period</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">File</th>
                <th className="py-3 px-4">Uploaded By</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {files.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                    {MONTHS[row.file_month - 1] || row.file_month} {row.file_year}
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">{row.location_name}</div>
                    {row.work_order_number && (
                      <div className="text-xs font-mono text-slate-500">{row.work_order_number}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-700">
                    <div>{row.file_category}</div>
                    {row.remarks && <div className="text-xs text-slate-500 max-w-xs truncate">{row.remarks}</div>}
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-800 max-w-xs truncate">{row.original_name}</div>
                    <div className="text-xs font-mono text-slate-500">{formatBytes(row.size_bytes)}</div>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600">
                    <div>{row.uploaded_by_name || '—'}</div>
                    <div className="font-mono text-slate-400">{row.uploaded_at.slice(0, 16)}</div>
                  </td>
                  <td className="py-3 px-4">
                    <StatusText status={row.status} />
                    {row.verified_by_name && (
                      <div className="text-[11px] text-slate-500 mt-0.5">by {row.verified_by_name}</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => downloadPrivateFile(row.file_id, row.original_name, 'view').catch((e) => setError(e.message))}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 hover:underline"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadPrivateFile(row.file_id, row.original_name, 'download').catch((e) => setError(e.message))}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                    {isAdmin && row.status !== 'Verified' && (
                      <button
                        type="button"
                        onClick={() => handleVerify(row.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Verify
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget({ fileId: row.file_id, label: row.original_name })}
                        className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Archive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={modalOpen} title="Upload Ration File" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleUpload} className="space-y-4">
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
              <label className={labelCls}>Work Order (Optional)</label>
              <select
                value={form.contract_id}
                onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">General Site Ration</option>
                {visibleContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} — {c.client_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Month</label>
              <select
                value={form.file_month}
                onChange={(e) => setForm({ ...form, file_month: e.target.value })}
                className={inputCls}
              >
                {MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Year</label>
              <input
                type="number"
                required
                min={2020}
                max={2100}
                value={form.file_year}
                onChange={(e) => setForm({ ...form, file_year: e.target.value })}
                className={`${inputCls} font-mono tabular-nums`}
              />
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <select
                value={form.file_category}
                onChange={(e) => setForm({ ...form, file_category: e.target.value })}
                className={inputCls}
              >
                {RATION_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Ration Document (PDF, Excel, CSV, or Image)</label>
            <FileInputWithRemove
              file={uploadFile}
              onChange={setUploadFile}
              accept=".pdf,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.webp"
              required
            />
          </div>

          <div>
            <label className={labelCls}>Remarks / Vendor Notes</label>
            <input
              type="text"
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              placeholder="e.g. Monthly grocery & mess bill for 24 workers"
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={uploading} className={primaryBtnCls}>
              <Upload className="w-4 h-4" />
              {uploading ? 'Uploading...' : 'Upload Ration File'}
            </button>
          </div>
        </form>
      </Modal>

      <SoftDeleteFileModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onSuccess={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />
    </div>
  );
}
