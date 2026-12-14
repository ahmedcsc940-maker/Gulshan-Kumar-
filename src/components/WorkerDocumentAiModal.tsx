import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  FileText,
  Landmark,
  Loader2,
  Lock,
  ScanText,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch, isSupervisorUser, type AuthUser } from '../lib/api';
import { formatBytes, TODAY_ISO } from '../lib/exportUtils';
import { isValidClientIfsc, lookupIfscClient } from '../lib/ifscLookup';
import { InlineAlert, Modal, inputCls, labelCls, primaryBtnCls, secondaryBtnCls } from './ui';

const VALID_DOC_TYPES = [
  'Aadhaar',
  'PAN',
  'Bank Passbook',
  'Cancelled Cheque',
  'Photograph',
  'Police Verification',
  'Medical Certificate',
  'Gate Pass',
  'UAN Card',
  'ESIC Card',
  'PMJJBY Enrolment',
  'PMSBY Enrolment',
  'Other',
];

interface LocOpt {
  id: number;
  name: string;
}

interface ConOpt {
  id: number;
  location_id: number;
  work_order_number: string;
}

interface SimpleWorker {
  id: number;
  staff_code?: string;
  name: string;
  location_name?: string;
  work_order_number?: string | null;
}

interface DuplicateMatch {
  worker_id: number;
  staff_code: string;
  name: string;
  location_name: string;
  work_order_number: string | null;
  is_active: number;
  match_reasons: string[];
  severity: 'exact' | 'strong' | 'possible';
  can_access_in_scope: boolean;
}

interface ExtractedDocItem {
  file_index: number;
  file_id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  document_type: string;
  document_number: string;
  issue_date: string;
  expiry_date: string;
  confidence: 'high' | 'medium' | 'low';
  summary: string;
}

interface ExtractApiResponse {
  ok: boolean;
  can_view_full_bank: boolean;
  can_save_bank: boolean;
  profile: {
    name: string;
    father_name: string;
    date_of_birth: string;
    mobile: string;
    address: string;
    aadhaar_masked: string;
    aadhaar_token: string;
    pan_number: string;
    uan_number: string;
    esic_ip_number: string;
    bank_account_holder_name: string;
    bank_name: string;
    bank_account_number: string;
    bank_account_masked: string;
    bank_token: string;
    bank_ifsc: string;
    branch_name: string;
    upi_id: string;
    gate_pass_number: string;
    gate_pass_company: string;
    gate_pass_expiry: string;
  };
  documents: ExtractedDocItem[];
  duplicates: DuplicateMatch[];
  warnings: string[];
}

export function WorkerDocumentAiModal({
  open,
  onClose,
  user,
  locations,
  contracts,
  existingWorkers,
  preselectedWorker = null,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  locations: LocOpt[];
  contracts: ConOpt[];
  existingWorkers: SimpleWorker[];
  preselectedWorker?: { id: number; staff_code?: string; name: string } | null;
  onSaved: (message: string) => void;
}) {
  const isAdmin = user.role === 'admin';
  const isSupervisor = isSupervisorUser(user);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<'upload' | 'review'>('upload');
  const [mode, setMode] = useState<'create_new' | 'update_existing'>(
    preselectedWorker ? 'update_existing' : 'create_new'
  );
  const [selectedWorkerId, setSelectedWorkerId] = useState<string>(
    preselectedWorker ? String(preselectedWorker.id) : ''
  );
  const [files, setFiles] = useState<File[]>([]);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingDups, setCheckingDups] = useState(false);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[]>([]);
  const [canViewFullBank, setCanViewFullBank] = useState<boolean>(isAdmin);
  const [canSaveBank, setCanSaveBank] = useState<boolean>(!isSupervisor);
  const [overwriteNonEmpty, setOverwriteNonEmpty] = useState(false);
  const [allowSameMobile, setAllowSameMobile] = useState(false);

  const [docs, setDocs] = useState<ExtractedDocItem[]>([]);
  const [form, setForm] = useState({
    name: '',
    father_name: '',
    date_of_birth: '',
    mobile: '',
    address: '',
    designation: '',
    skill_category: 'Unskilled',
    work_type: 'Painting',
    daily_wage: '',
    joining_date: TODAY_ISO(),
    location_id: '',
    contract_id: '',
    aadhaar_masked: '',
    aadhaar_token: '',
    aadhaar_number: '',
    pan_number: '',
    uan_number: '',
    esic_ip_number: '',
    bank_account_holder_name: '',
    bank_name: '',
    bank_account_number: '',
    bank_account_masked: '',
    bank_token: '',
    bank_ifsc: '',
    branch_name: '',
    upi_id: '',
    gate_pass_number: '',
    gate_pass_company: '',
    gate_pass_expiry: '',
  });

  // Reset modal cleanly whenever opened
  useEffect(() => {
    if (!open) return;
    setStep('upload');
    setMode(preselectedWorker ? 'update_existing' : 'create_new');
    setSelectedWorkerId(preselectedWorker ? String(preselectedWorker.id) : '');
    setFiles([]);
    setDocs([]);
    setWarnings([]);
    setDuplicates([]);
    setError('');
    setOverwriteNonEmpty(false);
    setAllowSameMobile(false);
    const defaultContract = contracts[0];
    setForm({
      name: '',
      father_name: '',
      date_of_birth: '',
      mobile: '',
      address: '',
      designation: '',
      skill_category: 'Unskilled',
      work_type: 'Painting',
      daily_wage: '',
      joining_date: TODAY_ISO(),
      location_id: defaultContract ? String(defaultContract.location_id) : locations[0] ? String(locations[0].id) : '',
      contract_id: defaultContract ? String(defaultContract.id) : '',
      aadhaar_masked: '',
      aadhaar_token: '',
      aadhaar_number: '',
      pan_number: '',
      uan_number: '',
      esic_ip_number: '',
      bank_account_holder_name: '',
      bank_name: '',
      bank_account_number: '',
      bank_account_masked: '',
      bank_token: '',
      bank_ifsc: '',
      branch_name: '',
      upi_id: '',
      gate_pass_number: '',
      gate_pass_company: '',
      gate_pass_expiry: '',
    });
  }, [open, preselectedWorker, contracts, locations]);

  // Debounced live duplicate re-check whenever key identity fields change in Review step
  useEffect(() => {
    if (!open || step !== 'review') return;
    const hasCriteria =
      form.aadhaar_number.trim() ||
      form.aadhaar_token ||
      form.pan_number.trim() ||
      form.uan_number.trim() ||
      form.bank_account_number.trim() ||
      form.bank_token ||
      form.mobile.trim() ||
      (form.name.trim() && form.date_of_birth.trim());
    if (!hasCriteria) {
      setDuplicates([]);
      return;
    }

    const timer = setTimeout(async () => {
      setCheckingDups(true);
      try {
        const res = await apiFetch<{ duplicates: DuplicateMatch[] }>('/api/workers/ai-check-duplicates', {
          method: 'POST',
          body: {
            name: form.name,
            date_of_birth: form.date_of_birth,
            mobile: form.mobile,
            pan_number: form.pan_number,
            uan_number: form.uan_number,
            aadhaar_number: form.aadhaar_number,
            aadhaar_token: form.aadhaar_token,
            bank_account_number: form.bank_account_number,
            bank_token: form.bank_token,
            exclude_worker_id: mode === 'update_existing' && selectedWorkerId ? Number(selectedWorkerId) : null,
          },
        });
        setDuplicates(res.duplicates || []);
      } catch {
        // Non-fatal background check
      } finally {
        setCheckingDups(false);
      }
    }, 450);

    return () => clearTimeout(timer);
  }, [
    open,
    step,
    mode,
    selectedWorkerId,
    form.name,
    form.date_of_birth,
    form.mobile,
    form.pan_number,
    form.uan_number,
    form.aadhaar_number,
    form.aadhaar_token,
    form.bank_account_number,
    form.bank_token,
  ]);

  function handleAddFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setError('');
    const next = [...files];
    for (const f of Array.from(fileList)) {
      if (next.length >= 8) {
        setError('Maximum 8 documents can be scanned in one batch.');
        break;
      }
      if (!next.some((x) => x.name === f.name && x.size === f.size)) {
        next.push(f);
      }
    }
    setFiles(next);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleScanDocuments() {
    if (files.length === 0) {
      setError('Please select at least one document (Aadhaar, PAN, Bank Passbook, Gate Pass, or Certificate).');
      return;
    }
    if (mode === 'update_existing' && !selectedWorkerId) {
      setError('Please select the existing worker to attach documents to.');
      return;
    }
    setScanning(true);
    setError('');
    try {
      const fd = new FormData();
      for (const f of files) {
        fd.append('files', f);
      }
      if (mode === 'update_existing' && selectedWorkerId) {
        fd.append('existing_worker_id', selectedWorkerId);
      }

      const res = await apiFetch<ExtractApiResponse>('/api/workers/ai-extract-documents', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });

      setCanViewFullBank(res.can_view_full_bank);
      setCanSaveBank(res.can_save_bank);
      setWarnings(res.warnings || []);
      setDuplicates(res.duplicates || []);
      setDocs(res.documents || []);

      const p = res.profile;
      setForm((prev) => ({
        ...prev,
        name: p.name || prev.name,
        father_name: p.father_name || prev.father_name,
        date_of_birth: p.date_of_birth || prev.date_of_birth,
        mobile: p.mobile || prev.mobile,
        address: p.address || prev.address,
        aadhaar_masked: p.aadhaar_masked || '',
        aadhaar_token: p.aadhaar_token || '',
        aadhaar_number: '',
        pan_number: p.pan_number || '',
        uan_number: p.uan_number || '',
        esic_ip_number: p.esic_ip_number || '',
        bank_account_holder_name: p.bank_account_holder_name || '',
        bank_name: p.bank_name || '',
        bank_account_number: p.bank_account_number || '',
        bank_account_masked: p.bank_account_masked || '',
        bank_token: p.bank_token || '',
        bank_ifsc: p.bank_ifsc || '',
        branch_name: p.branch_name || '',
        upi_id: p.upi_id || '',
        gate_pass_number: p.gate_pass_number || '',
        gate_pass_company: p.gate_pass_company || '',
        gate_pass_expiry: p.gate_pass_expiry || '',
      }));

      setStep('review');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to scan documents');
    } finally {
      setScanning(false);
    }
  }

  async function handleConfirmSave(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (mode === 'create_new') {
      if (!form.name.trim() || !form.mobile.trim()) {
        setError('Please enter Worker Full Name and Mobile Number before saving.');
        return;
      }
      if (!isAdmin && !form.contract_id) {
        setError('Please select one of your assigned Work Orders.');
        return;
      }
      if (isAdmin && !form.contract_id && !form.location_id) {
        setError('Please select a Work Order or Site Location.');
        return;
      }
    } else if (!selectedWorkerId) {
      setError('Please choose the existing worker to update.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        mode: 'create_new' | 'update_existing';
        worker_id: number;
        staff_code: string;
        worker_name: string;
        documents_saved: number;
        bank_saved: boolean;
        bank_skipped_existing: boolean;
      }>('/api/workers/ai-confirm-save', {
        method: 'POST',
        body: {
          mode,
          existing_worker_id: mode === 'update_existing' ? Number(selectedWorkerId) : null,
          overwrite_non_empty: overwriteNonEmpty,
          allow_same_mobile: allowSameMobile,
          profile: {
            ...form,
            location_id: form.location_id ? Number(form.location_id) : null,
            contract_id: form.contract_id ? Number(form.contract_id) : null,
            daily_wage: Number(form.daily_wage) || 0,
          },
          documents: docs.map((d) => ({
            file_id: d.file_id,
            document_type: d.document_type,
            document_number: d.document_number,
            expiry_date: d.expiry_date,
            remarks: d.summary || 'Uploaded via AI Document Auto-Fill',
          })),
        },
      });

      const parts: string[] = [];
      if (res.mode === 'create_new') {
        parts.push(`Worker ${res.worker_name} (${res.staff_code}) created & saved`);
      } else {
        parts.push(`Updated ${res.worker_name} (${res.staff_code || `#${res.worker_id}`})`);
      }
      if (res.documents_saved > 0) {
        parts.push(`${res.documents_saved} document(s) archived securely`);
      }
      if (res.bank_saved) {
        parts.push('encrypted bank account saved');
      } else if (res.bank_skipped_existing) {
        parts.push('existing bank account preserved safely');
      }

      onSaved(parts.join(' · '));
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save worker details');
    } finally {
      setSaving(false);
    }
  }

  const today = TODAY_ISO();
  const in30Days = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
  const exactDuplicates = duplicates.filter((d) => d.severity === 'exact');
  const strongDuplicates = duplicates.filter((d) => d.severity === 'strong');
  const blockedByExactDuplicate = mode === 'create_new' && exactDuplicates.length > 0;

  return (
    <Modal
      open={open}
      title={
        step === 'upload'
          ? 'AI Document Scan & Worker Auto-Fill'
          : 'Review, Correct & Confirm Worker Details'
      }
      onClose={() => {
        if (!scanning && !saving) onClose();
      }}
      maxWidth="max-w-4xl"
    >
      <div className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        {/* Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMode('create_new');
                setAllowSameMobile(false);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                mode === 'create_new'
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              New Worker Account
            </button>
            <button
              type="button"
              onClick={() => setMode('update_existing')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                mode === 'update_existing'
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Attach to Existing Worker
            </button>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs text-emerald-800">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>Existing IDs, attendance, wages &amp; old docs stay 100% protected</span>
          </div>
        </div>

        {/* Existing Worker selector when mode = update_existing */}
        {mode === 'update_existing' && (
          <div className="bg-blue-50/50 border border-blue-200 rounded-md p-3">
            <label className={labelCls}>Select Existing Worker (Within Your Assigned Work Orders)</label>
            <select
              value={selectedWorkerId}
              onChange={(e) => setSelectedWorkerId(e.target.value)}
              className={inputCls}
            >
              <option value="">— Choose existing worker —</option>
              {existingWorkers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} {w.staff_code ? `(${w.staff_code})` : ''}
                  {w.work_order_number ? ` — WO ${w.work_order_number}` : w.location_name ? ` — ${w.location_name}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* ==================== STEP 1: DOCUMENT UPLOAD ==================== */}
        {step === 'upload' && (
          <div className="space-y-4">
            <div className="border-2 border-dashed border-slate-300 rounded-lg p-6 text-center bg-slate-50/60 hover:border-[#0B4EA2] transition-colors">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp,application/pdf"
                onChange={(e) => handleAddFiles(e.target.files)}
                className="hidden"
                id="worker-doc-ai-file-input"
              />
              <Upload className="w-8 h-8 text-[#0B4EA2] mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900">
                Upload Aadhaar, PAN Card, Bank Passbook, Cancelled Cheque, Gate Pass, or Certificates
              </p>
              <p className="text-xs text-slate-500 mt-1">
                PDF, JPG, PNG, or WebP (up to 8 files, max 15 MB each). AI reads all uploaded documents together, detects expiry dates, and checks for duplicate workers before saving.
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`${secondaryBtnCls} mt-4`}
              >
                <Upload className="w-4 h-4" />
                Select Worker Documents
              </button>
            </div>

            {files.length > 0 && (
              <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                <div className="px-3.5 py-2 bg-slate-50 text-xs font-medium text-slate-600 flex items-center justify-between">
                  <span>Selected Documents ({files.length} / 8)</span>
                  <button
                    type="button"
                    onClick={() => setFiles([])}
                    className="text-red-600 hover:underline font-normal"
                  >
                    Clear All
                  </button>
                </div>
                {files.map((f, idx) => (
                  <div key={`${f.name}-${idx}`} className="px-3.5 py-2 flex items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                      <span className="truncate font-medium text-slate-800">{f.name}</span>
                      <span className="text-xs text-slate-400 shrink-0">{formatBytes(f.size)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-red-600 p-1"
                      title="Remove file"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={onClose} disabled={scanning} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                onClick={handleScanDocuments}
                disabled={scanning || files.length === 0}
                className={primaryBtnCls}
              >
                {scanning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Reading Documents with AI...
                  </>
                ) : (
                  <>
                    <ScanText className="w-4 h-4" />
                    Scan &amp; Auto-Fill Details
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 2: REVIEW & CONFIRM ==================== */}
        {step === 'review' && (
          <form onSubmit={handleConfirmSave} className="space-y-5">
            {/* AI Warnings */}
            {warnings.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  Please double-check these AI reading notes before saving:
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Duplicate Worker Protection Banner */}
            {duplicates.length > 0 && (
              <div
                className={`rounded-md border p-3.5 space-y-2.5 ${
                  exactDuplicates.length > 0
                    ? 'bg-red-50 border-red-300 text-red-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 ${
                        exactDuplicates.length > 0 ? 'text-red-600' : 'text-amber-700'
                      }`}
                    />
                    <span>
                      {exactDuplicates.length > 0
                        ? 'Duplicate Protection: Matching Worker Already Exists'
                        : 'Possible Duplicate Worker Detected'}
                    </span>
                  </div>
                  {checkingDups && <span className="text-xs opacity-75">Re-checking...</span>}
                </div>

                <div className="space-y-2">
                  {duplicates.map((d) => (
                    <div
                      key={d.worker_id}
                      className="bg-white/90 border border-slate-200 rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">
                          {d.name}{' '}
                          {d.staff_code && (
                            <span className="font-mono text-[#0B4EA2]">({d.staff_code})</span>
                          )}
                          <span className="ml-2 font-normal text-slate-500">
                            {d.location_name}
                            {d.work_order_number ? ` · WO ${d.work_order_number}` : ''}
                          </span>
                        </div>
                        <div className="text-red-700 mt-0.5">{d.match_reasons.join(' · ')}</div>
                      </div>
                      {d.can_access_in_scope ? (
                        <button
                          type="button"
                          onClick={() => {
                            setMode('update_existing');
                            setSelectedWorkerId(String(d.worker_id));
                            setError('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded bg-[#0B4EA2] text-white hover:bg-[#093e82]"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          Attach Docs to This Worker Instead
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-500">
                          Assigned to another Work Order (contact Admin)
                        </span>
                      )}
                    </div>
                  ))}
                </div>

                {mode === 'create_new' && exactDuplicates.length === 0 && strongDuplicates.length > 0 && (
                  <label className="flex items-center gap-2 text-xs pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowSameMobile}
                      onChange={(e) => setAllowSameMobile(e.target.checked)}
                      className="rounded border-slate-400"
                    />
                    <span>
                      I have verified this is a different person who shares the same mobile number.
                    </span>
                  </label>
                )}
              </div>
            )}

            {/* Section A: Work Order & Site Assignment (only for New Worker) */}
            {mode === 'create_new' && (
              <div className="border border-slate-200 rounded-md p-4 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  1. Work Order &amp; Job Assignment
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>
                      Work Order {!isAdmin ? '*' : '(Recommended)'}
                    </label>
                    <select
                      required={!isAdmin}
                      value={form.contract_id}
                      onChange={(e) => {
                        const cid = e.target.value;
                        const matched = contracts.find((c) => String(c.id) === cid);
                        setForm((prev) => ({
                          ...prev,
                          contract_id: cid,
                          location_id: matched ? String(matched.location_id) : prev.location_id,
                        }));
                      }}
                      className={inputCls}
                    >
                      <option value="">— Select Work Order —</option>
                      {contracts.map((c) => {
                        const loc = locations.find((l) => l.id === c.location_id);
                        return (
                          <option key={c.id} value={c.id}>
                            {c.work_order_number} {loc ? `(${loc.name})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  {isAdmin && (
                    <div>
                      <label className={labelCls}>Site Location *</label>
                      <select
                        required
                        value={form.location_id}
                        onChange={(e) => setForm((prev) => ({ ...prev, location_id: e.target.value }))}
                        className={inputCls}
                      >
                        <option value="">— Select Location —</option>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className={labelCls}>Daily Wage (₹)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.daily_wage}
                      onChange={(e) => setForm((prev) => ({ ...prev, daily_wage: e.target.value }))}
                      placeholder="e.g. 650"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Designation</label>
                    <input
                      type="text"
                      value={form.designation}
                      onChange={(e) => setForm((prev) => ({ ...prev, designation: e.target.value }))}
                      placeholder="e.g. Painter, Scaffolder, Helper"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Skill Category</label>
                    <select
                      value={form.skill_category}
                      onChange={(e) => setForm((prev) => ({ ...prev, skill_category: e.target.value }))}
                      className={inputCls}
                    >
                      <option value="Unskilled">Unskilled</option>
                      <option value="Semi-Skilled">Semi-Skilled</option>
                      <option value="Skilled">Skilled</option>
                      <option value="Highly Skilled">Highly Skilled</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Joining Date</label>
                    <input
                      type="date"
                      value={form.joining_date}
                      onChange={(e) => setForm((prev) => ({ ...prev, joining_date: e.target.value }))}
                      className={inputCls}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Section B: Personal & KYC Identity Details */}
            <div className="border border-slate-200 rounded-md p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {mode === 'create_new' ? '2.' : '1.'} Personal, KYC &amp; Gate Pass Details (Check &amp; Edit)
                </h4>
                <span className="text-[11px] text-slate-500">
                  All fields are editable before saving
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Full Name {mode === 'create_new' ? '*' : ''}</label>
                  <input
                    type="text"
                    required={mode === 'create_new'}
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="Worker full legal name"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Father / Guardian Name</label>
                  <input
                    type="text"
                    value={form.father_name}
                    onChange={(e) => setForm((prev) => ({ ...prev, father_name: e.target.value }))}
                    placeholder="S/o or D/o"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Date of Birth</label>
                  <input
                    type="date"
                    value={form.date_of_birth}
                    onChange={(e) => setForm((prev) => ({ ...prev, date_of_birth: e.target.value }))}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Mobile Number {mode === 'create_new' ? '*' : ''}</label>
                  <input
                    type="text"
                    required={mode === 'create_new'}
                    value={form.mobile}
                    onChange={(e) => setForm((prev) => ({ ...prev, mobile: e.target.value }))}
                    placeholder="10-digit mobile"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>
                    Aadhaar Number{' '}
                    <span className="font-normal text-emerald-700">(Stored Masked Only)</span>
                  </label>
                  <input
                    type="text"
                    value={form.aadhaar_number}
                    onChange={(e) => setForm((prev) => ({ ...prev, aadhaar_number: e.target.value }))}
                    placeholder={
                      form.aadhaar_masked
                        ? `Detected: ${form.aadhaar_masked} (type 12 digits only to correct)`
                        : 'Enter 12 digits (stored masked)'
                    }
                    className={inputCls}
                  />
                  {form.aadhaar_masked && !form.aadhaar_number && (
                    <div className="text-[11px] text-emerald-700 mt-0.5 flex items-center gap-1">
                      <Lock className="w-3 h-3" />
                      Detected &amp; masked: <span className="font-mono font-medium">{form.aadhaar_masked}</span>
                    </div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>PAN Number</label>
                  <input
                    type="text"
                    maxLength={10}
                    value={form.pan_number}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, pan_number: e.target.value.toUpperCase() }))
                    }
                    placeholder="ABCDE1234F"
                    className={`${inputCls} font-mono uppercase`}
                  />
                </div>
                <div>
                  <label className={labelCls}>UAN Number (PF)</label>
                  <input
                    type="text"
                    value={form.uan_number}
                    onChange={(e) => setForm((prev) => ({ ...prev, uan_number: e.target.value }))}
                    placeholder="12-digit UAN"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>ESIC IP Number</label>
                  <input
                    type="text"
                    value={form.esic_ip_number}
                    onChange={(e) => setForm((prev) => ({ ...prev, esic_ip_number: e.target.value }))}
                    placeholder="ESIC number"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Gate Pass Number</label>
                  <input
                    type="text"
                    value={form.gate_pass_number}
                    onChange={(e) => setForm((prev) => ({ ...prev, gate_pass_number: e.target.value }))}
                    placeholder="IOCL / Plant Gate Pass No."
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Gate Pass Company / Plant</label>
                  <input
                    type="text"
                    value={form.gate_pass_company}
                    onChange={(e) => setForm((prev) => ({ ...prev, gate_pass_company: e.target.value }))}
                    placeholder="e.g. IOCL Panipat"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Gate Pass Expiry Date</label>
                  <input
                    type="date"
                    value={form.gate_pass_expiry}
                    onChange={(e) => setForm((prev) => ({ ...prev, gate_pass_expiry: e.target.value }))}
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className={labelCls}>Address</label>
                  <input
                    type="text"
                    value={form.address}
                    onChange={(e) => setForm((prev) => ({ ...prev, address: e.target.value }))}
                    placeholder="Permanent / residential address"
                    className={inputCls}
                  />
                </div>
              </div>
            </div>

            {/* Section C: Protected Bank Account Details */}
            <div className="border border-slate-200 rounded-md p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <Landmark className="w-3.5 h-3.5 text-emerald-700" />
                  {mode === 'create_new' ? '3.' : '2.'} Bank Account Details (AES-256 Encrypted)
                </h4>
                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                  <Lock className="w-3 h-3" />
                  Authorized access only
                </span>
              </div>

              {!canSaveBank ? (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded px-3 py-2.5 flex items-center gap-2">
                  <Lock className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>
                    Bank account details are protected and hidden for Supervisors. Only Admin and bank-authorized Managers can view or save bank numbers.
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>Account Holder Name</label>
                    <input
                      type="text"
                      value={form.bank_account_holder_name}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, bank_account_holder_name: e.target.value }))
                      }
                      placeholder="As printed on passbook"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Bank Name</label>
                    <input
                      type="text"
                      value={form.bank_name}
                      onChange={(e) => setForm((prev) => ({ ...prev, bank_name: e.target.value }))}
                      placeholder="e.g. State Bank of India"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Bank Account Number</label>
                    {canViewFullBank ? (
                      <input
                        type="text"
                        value={form.bank_account_number}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            bank_account_number: e.target.value.replace(/\s+/g, ''),
                          }))
                        }
                        placeholder="9 to 18 digits"
                        className={`${inputCls} font-mono`}
                      />
                    ) : (
                      <div className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md font-mono text-slate-700">
                        {form.bank_account_masked
                          ? `${form.bank_account_masked} (Protected — saved encrypted)`
                          : 'No account detected (Admin can enter full number)'}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className={labelCls}>IFSC Code</label>
                    <input
                      type="text"
                      maxLength={11}
                      value={form.bank_ifsc}
                      onChange={(e) => {
                        const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
                        setForm((prev) => ({ ...prev, bank_ifsc: clean }));
                        if (isValidClientIfsc(clean)) {
                          void lookupIfscClient(clean).then((info) => {
                            if (!info || info.ifsc_code !== clean) return;
                            setForm((prev) =>
                              prev.bank_ifsc === clean
                                ? {
                                    ...prev,
                                    branch_name: info.branch_name || prev.branch_name,
                                    bank_name: prev.bank_name.trim() || info.bank_name,
                                  }
                                : prev
                            );
                          });
                        }
                      }}
                      placeholder="e.g. SBIN0001234"
                      className={`${inputCls} font-mono uppercase`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Branch Name</label>
                    <input
                      type="text"
                      value={form.branch_name}
                      onChange={(e) => setForm((prev) => ({ ...prev, branch_name: e.target.value }))}
                      placeholder="Auto-filled from IFSC or type manually"
                      className={inputCls}
                    />
                  </div>
                  {canViewFullBank && (
                    <div>
                      <label className={labelCls}>UPI ID (Optional)</label>
                      <input
                        type="text"
                        value={form.upi_id}
                        onChange={(e) => setForm((prev) => ({ ...prev, upi_id: e.target.value }))}
                        placeholder="worker@upi"
                        className={inputCls}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Section D: Uploaded Documents & Detected Expiry Dates */}
            <div className="border border-slate-200 rounded-md p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <CalendarClock className="w-3.5 h-3.5 text-[#0B4EA2]" />
                  Uploaded Documents &amp; Detected Expiry Dates ({docs.length})
                </h4>
              </div>
              <div className="space-y-2.5">
                {docs.map((doc, idx) => {
                  const isExpired = Boolean(doc.expiry_date && doc.expiry_date < today);
                  const isExpiringSoon = Boolean(
                    doc.expiry_date && doc.expiry_date >= today && doc.expiry_date <= in30Days
                  );
                  return (
                    <div
                      key={doc.file_id}
                      className="border border-slate-200 rounded-md p-3 bg-slate-50/50 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                          <span className="font-medium text-slate-900 truncate">{doc.original_name}</span>
                          <span className="text-slate-400">({formatBytes(doc.size_bytes)})</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {doc.expiry_date && (
                            <span
                              className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                                isExpired
                                  ? 'bg-red-100 text-red-800'
                                  : isExpiringSoon
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {isExpired
                                ? `Expired (${doc.expiry_date})`
                                : isExpiringSoon
                                ? `Expiring soon (${doc.expiry_date})`
                                : `Expiry detected: ${doc.expiry_date}`}
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500 capitalize">
                            AI confidence: {doc.confidence}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Document Type
                          </label>
                          <select
                            value={doc.document_type}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDocs((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, document_type: val } : d))
                              );
                            }}
                            className={inputCls}
                          >
                            {VALID_DOC_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Document / Pass Number
                          </label>
                          <input
                            type="text"
                            value={doc.document_number}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDocs((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, document_number: val } : d))
                              );
                            }}
                            placeholder="Optional number"
                            className={`${inputCls} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Expiry Date (Gate Pass / Certificate)
                          </label>
                          <input
                            type="date"
                            value={doc.expiry_date}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDocs((prev) =>
                                prev.map((d, i) => (i === idx ? { ...d, expiry_date: val } : d))
                              );
                            }}
                            className={inputCls}
                          />
                        </div>
                      </div>
                      {doc.summary && (
                        <div className="text-[11px] text-slate-500">AI note: {doc.summary}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Old Data Safety toggle for existing worker updates */}
            {mode === 'update_existing' && (
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-md p-3 text-xs text-emerald-950 space-y-1.5">
                <div className="font-medium flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  Old Data Protection Active
                </div>
                <p className="text-emerald-900">
                  By default, only blank profile fields will be filled and uploaded documents will be appended. Existing worker IDs, login accounts, attendance, wages, bank accounts, and previous documents are never deleted or overwritten.
                </p>
                <label className="inline-flex items-center gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={overwriteNonEmpty}
                    onChange={(e) => setOverwriteNonEmpty(e.target.checked)}
                    className="rounded border-emerald-400"
                  />
                  <span>Also overwrite non-empty profile fields (name/DOB/address/PAN) with the corrected values above</span>
                </label>
              </div>
            )}

            {/* Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setStep('upload')}
                disabled={saving}
                className={secondaryBtnCls}
              >
                Back to Upload
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={onClose} disabled={saving} className={secondaryBtnCls}>
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || blockedByExactDuplicate}
                  className={primaryBtnCls}
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving to Database...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      {mode === 'create_new'
                        ? 'Confirm & Save New Worker'
                        : 'Confirm & Attach to Existing Worker'}
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
