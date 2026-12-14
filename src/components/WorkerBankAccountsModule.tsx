import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  History,
  Landmark,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  ScanText,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, type AuthUser } from '../lib/api';
import { exportStructuredReport, TODAY_ISO } from '../lib/exportUtils';
import { isValidClientIfsc, lookupIfscClient } from '../lib/ifscLookup';
import { WorkerDocumentAiModal } from './WorkerDocumentAiModal';
import { SmartBankImportPanel } from './SmartBankImportPanel';
import {
  EmptyState,
  FileInputWithRemove,
  InlineAlert,
  Modal,
  SectionHeader,
  StatCell,
  StatusText,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

interface PassbookExtractResponse {
  ok: boolean;
  extracted: {
    document_type: string;
    bank_name: string;
    account_holder_name: string;
    account_number: string;
    account_number_masked: string;
    ifsc_code: string;
    branch_name: string;
    upi_id: string;
    micr_code: string;
    cif_number: string;
    confidence: 'high' | 'medium' | 'low';
  };
  duplicate_account: {
    worker_id: number;
    worker_name: string;
    staff_code: string;
  } | null;
  suggested_workers: Array<{
    worker_id: number;
    staff_code: string;
    worker_name: string;
    location_name: string;
    has_bank_account: boolean;
    match_reason: string;
    score: number;
  }>;
  warnings: string[];
}

export interface WorkerBankSummaryRow {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  worker_mobile: string;
  designation: string;
  bank_designation?: string;
  work_type: string;
  worker_is_active: number;
  location_id: number;
  location_name: string;
  work_order_number: string | null;
  bank_account_id: number | null;
  record_code?: string;
  bank_name: string | null;
  account_holder_name: string | null;
  account_number_full?: string | null;
  account_number_masked: string | null;
  account_last4: string | null;
  ifsc_code: string | null;
  branch_name: string | null;
  upi_id_full?: string | null;
  upi_id_masked: string | null;
  proof_file_id: string | null;
  proof_file_name: string | null;
  account_status?: 'Active' | 'Inactive';
  verification_status: 'Pending' | 'Verified' | 'Rejected' | null;
  verification_remarks: string | null;
  verified_by_name: string | null;
  verified_at: string | null;
  bank_created_at?: string | null;
  bank_updated_at: string | null;
  updated_by_name: string | null;
  audit_count: number;
}

interface AuditEntry {
  id: number;
  action: string;
  changed_fields: string;
  remarks: string;
  actor_name: string;
  actor_role: string;
  created_at: string;
  new_snapshot_json: string;
}

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/**
 * Reusable Bank Details panel — embedded inside every Worker's Profile modal ("Bank Details" tab)
 * AND opened from the dedicated Bank Account Details module.
 */
export function WorkerBankDetailsPanel({
  workerId,
  user,
  onSaved,
}: {
  workerId: number;
  user: AuthUser;
  onSaved?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [workerInfo, setWorkerInfo] = useState<{
    id: number;
    staff_code: string;
    name: string;
    designation: string;
    location_name: string;
    work_order_number: string | null;
  } | null>(null);
  const [bankAccount, setBankAccount] = useState<Record<string, unknown> | null>(null);
  const [canViewFullAccount, setCanViewFullAccount] = useState(false);
  const [maskDisplay, setMaskDisplay] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [auditHistory, setAuditHistory] = useState<AuditEntry[]>([]);

  const [bankName, setBankName] = useState('');
  const [accountHolderName, setAccountHolderName] = useState('');
  const [designation, setDesignation] = useState('Worker');
  const [accountStatus, setAccountStatus] = useState<'Active' | 'Inactive'>('Active');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [ifscLookingUp, setIfscLookingUp] = useState(false);
  const [ifscHint, setIfscHint] = useState('');
  const [upiId, setUpiId] = useState('');
  const [clearUpi, setClearUpi] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [scanningPassbook, setScanningPassbook] = useState(false);
  const [scanSummary, setScanSummary] = useState<{
    documentType: string;
    confidence: string;
    warnings: string[];
    duplicateAccount: PassbookExtractResponse['duplicate_account'];
  } | null>(null);
  const passbookInputRef = useRef<HTMLInputElement>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyRemarks, setVerifyRemarks] = useState('');

  async function handleIfscCodeChange(rawVal: string) {
    const clean = rawVal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
    setIfscCode(clean);
    setIfscHint('');
    if (!isValidClientIfsc(clean)) return;
    setIfscLookingUp(true);
    try {
      const info = await lookupIfscClient(clean);
      if (info && info.ifsc_code === clean) {
        if (info.branch_name) {
          setBranchName(info.branch_name);
          const loc = [info.city, info.state].filter(Boolean).join(', ');
          setIfscHint(`Auto-detected branch: ${info.branch_name}${loc ? ` (${loc})` : ''}`);
        } else if (info.bank_name) {
          setIfscHint(`Detected bank: ${info.bank_name} — please enter branch name manually.`);
        }
        if (info.bank_name && !bankName.trim()) {
          setBankName(info.bank_name);
        }
      }
    } finally {
      setIfscLookingUp(false);
    }
  }

  async function loadDetails() {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        worker: {
          id: number;
          staff_code: string;
          name: string;
          designation: string;
          location_name: string;
          work_order_number: string | null;
        };
        bank_account: Record<string, unknown> | null;
        audit_history: AuditEntry[];
        permissions?: { can_verify?: boolean; can_view_full_account?: boolean };
      }>(`/api/worker-bank-accounts/worker/${workerId}`);
      setWorkerInfo(res.worker);
      setBankAccount(res.bank_account);
      setCanViewFullAccount(Boolean(res.permissions?.can_view_full_account || res.bank_account?.account_number_full));
      setAuditHistory(res.audit_history || []);
      if (res.bank_account) {
        setBankName(String(res.bank_account.bank_name || ''));
        setAccountHolderName(String(res.bank_account.account_holder_name || res.worker.name || ''));
        setDesignation(String(res.bank_account.designation || res.worker.designation || 'Worker'));
        setAccountStatus(String(res.bank_account.account_status || 'Active') === 'Inactive' ? 'Inactive' : 'Active');
        setIfscCode(String(res.bank_account.ifsc_code || ''));
        setBranchName(String(res.bank_account.branch_name || ''));
      } else {
        setBankName('');
        setAccountHolderName(res.worker?.name || '');
        setDesignation(res.worker?.designation || 'Worker');
        setAccountStatus('Active');
        setIfscCode('');
        setBranchName('');
      }
      setAccountNumber('');
      setConfirmAccountNumber('');
      setUpiId('');
      setClearUpi(false);
      setRemarks('');
      setProofFile(null);
      setScanSummary(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load worker bank account details');
    } finally {
      setLoading(false);
    }
  }

  async function handlePassbookAutoDetect(file: File | null) {
    if (!file) return;
    setError('');
    setSuccess('');
    setScanSummary(null);
    setProofFile(file);
    setScanningPassbook(true);
    try {
      const fd = new FormData();
      fd.append('passbook_file', file);
      fd.append('worker_id', String(workerId));
      const res = await apiFetch<PassbookExtractResponse>('/api/worker-bank-accounts/ai-extract-passbook', {
        method: 'POST',
        body: fd,
        isFormData: true,
        allowOfflineQueue: false,
      });
      const ex = res.extracted;
      if (ex.bank_name) setBankName(ex.bank_name);
      if (ex.account_holder_name) setAccountHolderName(ex.account_holder_name);
      if (ex.account_number) {
        setAccountNumber(ex.account_number);
        setConfirmAccountNumber(ex.account_number);
      }
      if (ex.ifsc_code) setIfscCode(ex.ifsc_code);
      if (ex.branch_name) setBranchName(ex.branch_name);
      if (ex.upi_id) setUpiId(ex.upi_id);
      if (!remarks.trim()) {
        setRemarks(`Auto-detected from ${ex.document_type || 'Bank Passbook'}`);
      }
      setScanSummary({
        documentType: ex.document_type || 'Bank Passbook',
        confidence: ex.confidence || 'medium',
        warnings: res.warnings || [],
        duplicateAccount: res.duplicate_account || null,
      });
      setSuccess(
        `Auto-detected bank details from ${ex.document_type || 'Passbook'}. Please review the filled fields below and click Save.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not auto-detect passbook details. You can enter them manually.');
    } finally {
      setScanningPassbook(false);
      if (passbookInputRef.current) passbookInputRef.current.value = '';
    }
  }

  useEffect(() => {
    void loadDetails();
  }, [workerId]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');

    const cleanIfsc = ifscCode.trim().toUpperCase();
    if (!IFSC_REGEX.test(cleanIfsc)) {
      setError('Invalid IFSC Code. Must follow RBI 11-character format (e.g. SBIN0001234).');
      return;
    }

    const cleanAcct = accountNumber.replace(/\s+/g, '');
    const cleanConfirm = confirmAccountNumber.replace(/\s+/g, '');
    if (!bankAccount || cleanAcct.length > 0) {
      if (!/^[0-9]{9,18}$/.test(cleanAcct)) {
        setError('Account Number must contain 9 to 18 numeric digits.');
        return;
      }
      if (cleanAcct !== cleanConfirm) {
        setError('Account Number and Confirm Account Number must match exactly.');
        return;
      }
    }

    setSaving(true);
    try {
      const fd = new FormData();
      fd.append('bank_name', bankName.trim());
      fd.append('account_holder_name', accountHolderName.trim());
      fd.append('designation', designation.trim() || 'Worker');
      if (user.role === 'admin') {
        fd.append('account_status', accountStatus);
      }
      if (cleanAcct) {
        fd.append('account_number', cleanAcct);
        fd.append('confirm_account_number', cleanConfirm);
      }
      fd.append('ifsc_code', cleanIfsc);
      fd.append('branch_name', branchName.trim());
      if (upiId.trim()) fd.append('upi_id', upiId.trim());
      if (clearUpi) fd.append('clear_upi', 'true');
      if (remarks.trim()) fd.append('remarks', remarks.trim());
      if (proofFile) fd.append('proof_file', proofFile);

      await apiFetch(`/api/worker-bank-accounts/worker/${workerId}`, {
        method: 'POST',
        body: fd,
      });
      setSuccess('Bank account details encrypted and saved securely.');
      await loadDetails();
      onSaved?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save bank account details');
    } finally {
      setSaving(false);
    }
  }

  async function handleVerify(status: 'Verified' | 'Rejected') {
    if (!bankAccount?.id) return;
    if (status === 'Rejected' && verifyRemarks.trim().length < 3) {
      setError('Please enter a rejection reason (at least 3 characters).');
      return;
    }
    setVerifying(true);
    setError('');
    try {
      await apiFetch(`/api/worker-bank-accounts/${bankAccount.id}/verify`, {
        method: 'PATCH',
        body: { status, remarks: verifyRemarks.trim() },
      });
      setSuccess(`Bank account marked as ${status}.`);
      setVerifyRemarks('');
      await loadDetails();
      onSaved?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification action failed');
    } finally {
      setVerifying(false);
    }
  }

  async function handleCopyAccount(value: string, fieldKey: string) {
    if (!value || !bankAccount?.id) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(fieldKey);
      setTimeout(() => setCopiedField((prev) => (prev === fieldKey ? null : prev)), 2200);
      if (fieldKey === 'account') {
        await apiFetch(`/api/worker-bank-accounts/${bankAccount.id}/audit-copy`, {
          method: 'POST',
          body: { context: 'Worker Bank Account Details Panel' },
          allowOfflineQueue: false,
        }).catch(() => {});
      }
    } catch {
      setError('Could not access clipboard. Please copy the number manually.');
    }
  }

  if (loading) {
    return <div className="py-8 text-center text-sm text-slate-500">Loading encrypted bank details...</div>;
  }

  return (
    <div className="space-y-5">
      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {workerInfo && (
        <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <div className="text-slate-500">Worker ID (Auto-linked)</div>
            <div className="font-mono font-semibold text-slate-900 mt-0.5">{workerInfo.staff_code}</div>
          </div>
          <div>
            <div className="text-slate-500">Worker Name</div>
            <div className="font-semibold text-slate-900 mt-0.5">{workerInfo.name}</div>
          </div>
          <div>
            <div className="text-slate-500">Site &amp; Designation</div>
            <div className="font-medium text-slate-800 mt-0.5">
              {workerInfo.location_name} · {workerInfo.designation || 'Worker'}
            </div>
          </div>
        </div>
      )}

      {bankAccount && (
        <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#0B4EA2]" />
              <span className="text-sm font-semibold text-slate-900">
                Saved Encrypted Account ({String(bankAccount.record_code || `BNK-${bankAccount.id}`)})
              </span>
            </div>
            <div className="flex items-center gap-2">
              <StatusText status={String(bankAccount.account_status || 'Active')} />
              <StatusText status={String(bankAccount.verification_status || 'Pending')} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <span className="text-slate-500">Account Number: </span>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-sm text-slate-900 select-all">
                  {canViewFullAccount && !maskDisplay && bankAccount.account_number_full
                    ? String(bankAccount.account_number_full)
                    : String(bankAccount.account_number_masked || '—')}
                </span>
                {canViewFullAccount && Boolean(bankAccount.account_number_full) && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleCopyAccount(String(bankAccount.account_number_full || ''), 'account')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 rounded hover:bg-blue-100"
                    >
                      {copiedField === 'account' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                      {copiedField === 'account' ? 'Copied' : 'Copy A/C'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMaskDisplay((m) => !m)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 bg-slate-100 rounded hover:bg-slate-200"
                    >
                      {maskDisplay ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      {maskDisplay ? 'Show Full' : 'Mask'}
                    </button>
                  </>
                )}
              </div>
            </div>
            <div>
              <span className="text-slate-500">IFSC Code: </span>
              <div className="mt-0.5 flex items-center gap-2">
                <span className="font-mono font-semibold text-sm text-slate-900 select-all">
                  {String(bankAccount.ifsc_code || '—')}
                </span>
                {Boolean(bankAccount.ifsc_code) && (
                  <button
                    type="button"
                    onClick={() => void handleCopyAccount(String(bankAccount.ifsc_code || ''), 'ifsc')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-700 bg-slate-100 rounded hover:bg-slate-200"
                  >
                    {copiedField === 'ifsc' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                    {copiedField === 'ifsc' ? 'Copied' : 'Copy'}
                  </button>
                )}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Account Holder &amp; Bank: </span>
              <span className="font-medium text-slate-900">
                {String(bankAccount.account_holder_name || '—')} · {String(bankAccount.bank_name || '—')}
                {bankAccount.branch_name ? ` (${String(bankAccount.branch_name)})` : ''}
              </span>
            </div>
            <div>
              <span className="text-slate-500">UPI ID: </span>
              <span className="font-mono text-slate-800">
                {canViewFullAccount && !maskDisplay && bankAccount.upi_id_full
                  ? String(bankAccount.upi_id_full)
                  : String(bankAccount.upi_id_masked || 'Not provided')}
              </span>
            </div>
            <div className="sm:col-span-2">
              <span className="text-slate-500">Passbook / Cheque Proof: </span>
              {bankAccount.proof_file_id ? (
                <button
                  type="button"
                  onClick={() =>
                    void downloadPrivateFile(
                      String(bankAccount.proof_file_id),
                      String(bankAccount.proof_file_name || 'bank-proof'),
                      'download'
                    )
                  }
                  className="text-[#0B4EA2] hover:underline font-medium inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  {String(bankAccount.proof_file_name || 'Download Proof')}
                </button>
              ) : (
                <span className="text-slate-400">Not uploaded</span>
              )}
            </div>
          </div>

          {user.role === 'admin' && (
            <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">
                Encrypted at rest (AES-256) · Full account shown for authorized payment &amp; verification access
              </span>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={verifyRemarks}
                  onChange={(e) => setVerifyRemarks(e.target.value)}
                  placeholder="Verification / rejection remarks..."
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-52"
                />
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handleVerify('Verified')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Verify
                </button>
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handleVerify('Rejected')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Reject
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Passbook / Cancelled Cheque Auto-Detect Banner */}
      <div className="bg-blue-50/70 border border-blue-200 rounded-md p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <ScanText className="w-4 h-4 text-[#0B4EA2] shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-slate-900">
                Upload Passbook / Cancelled Cheque — Auto-Detect Bank Details
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">
                Upload front page of passbook or cheque (PDF / JPG / PNG / WebP) to automatically fill Bank Name, Account Holder, Account No, IFSC &amp; Branch.
              </div>
            </div>
          </div>
          <div>
            <input
              ref={passbookInputRef}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => void handlePassbookAutoDetect(e.target.files?.[0] || null)}
              className="hidden"
            />
            <button
              type="button"
              disabled={scanningPassbook}
              onClick={() => passbookInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093d80] rounded-md disabled:opacity-60"
            >
              {scanningPassbook ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Reading Passbook...
                </>
              ) : (
                <>
                  <Upload className="w-3.5 h-3.5" />
                  Upload &amp; Auto-Detect
                </>
              )}
            </button>
          </div>
        </div>

        {scanSummary && (
          <div className="bg-white border border-blue-200 rounded p-2.5 text-xs space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-emerald-800 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Detected: {scanSummary.documentType}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700 capitalize">
                Confidence: {scanSummary.confidence}
              </span>
            </div>
            {scanSummary.duplicateAccount && (
              <div className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Warning: Account number already linked to <strong>{scanSummary.duplicateAccount.worker_name}</strong> ({scanSummary.duplicateAccount.staff_code}).
                </span>
              </div>
            )}
            {scanSummary.warnings.length > 0 && (
              <ul className="list-disc pl-4 text-[11px] text-amber-800 space-y-0.5">
                {scanSummary.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Bank Account Entry / Update Form */}
      <form onSubmit={handleSave} className="space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Bank Name *</label>
            <input
              type="text"
              required
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. State Bank of India"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Account Holder Name *</label>
            <input
              type="text"
              required
              value={accountHolderName}
              onChange={(e) => setAccountHolderName(e.target.value)}
              placeholder="Exact name as per bank passbook"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>
              Account Number {bankAccount ? '(Leave blank to keep existing)' : '*'}
            </label>
            <input
              type="text"
              inputMode="numeric"
              required={!bankAccount}
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder={
                bankAccount
                  ? canViewFullAccount && bankAccount.account_number_full
                    ? String(bankAccount.account_number_full)
                    : String(bankAccount.account_number_masked || '')
                  : '9–18 numeric digits'
              }
              autoComplete="off"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div>
            <label className={labelCls}>
              Confirm Account Number {bankAccount ? '(Required if changing)' : '*'}
            </label>
            <input
              type="text"
              required={!bankAccount || accountNumber.length > 0}
              value={confirmAccountNumber}
              onChange={(e) => setConfirmAccountNumber(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Re-enter account number"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>IFSC Code *</label>
            <input
              type="text"
              required
              maxLength={11}
              value={ifscCode}
              onChange={(e) => void handleIfscCodeChange(e.target.value)}
              placeholder="e.g. SBIN0001234"
              className={`${inputCls} font-mono uppercase`}
            />
            {ifscLookingUp && (
              <div className="text-[11px] text-[#0B4EA2] mt-1 flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin" />
                Auto-detecting branch from IFSC...
              </div>
            )}
            {!ifscLookingUp && ifscHint && (
              <div className="text-[11px] text-emerald-700 mt-1">{ifscHint}</div>
            )}
          </div>
          <div>
            <label className={labelCls}>Branch Name *</label>
            <input
              type="text"
              required
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="Auto-filled from IFSC or type manually"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>UPI ID (Optional)</label>
            <input
              type="text"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder={bankAccount?.upi_id_masked ? String(bankAccount.upi_id_masked) : 'e.g. worker@oksbi'}
              className={inputCls}
            />
            {Boolean(bankAccount?.upi_id_masked) && (
              <label className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-600">
                <input type="checkbox" checked={clearUpi} onChange={(e) => setClearUpi(e.target.checked)} />
                Clear saved UPI ID
              </label>
            )}
          </div>
          <div>
            <label className={labelCls}>Designation</label>
            <input
              type="text"
              value={designation}
              onChange={(e) => setDesignation(e.target.value)}
              placeholder="e.g. Painter, Scaffolder, Helper"
              className={inputCls}
            />
          </div>
          {user.role === 'admin' && (
            <div>
              <label className={labelCls}>Account Status</label>
              <select
                value={accountStatus}
                onChange={(e) => setAccountStatus(e.target.value === 'Inactive' ? 'Inactive' : 'Active')}
                className={inputCls}
              >
                <option value="Active">Active</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
          )}
          <div>
            <label className={labelCls}>Change Remarks (Audit Trail)</label>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="e.g. Verified from cancelled cheque"
              className={inputCls}
            />
          </div>
        </div>

        <div>
          <label className={labelCls}>Upload Bank Passbook / Cancelled Cheque (PDF / JPG / PNG / WebP, optional)</label>
          <FileInputWithRemove file={proofFile} onChange={setProofFile} accept=".pdf,.jpg,.jpeg,.png,.webp" />
        </div>

        <div className="flex justify-end pt-2 border-t border-slate-200">
          <button type="submit" disabled={saving} className={primaryBtnCls}>
            <ShieldCheck className="w-4 h-4" />
            {saving ? 'Encrypting & Saving...' : bankAccount ? 'Update Encrypted Bank Details' : 'Save Bank Details'}
          </button>
        </div>
      </form>

      {/* Audit History */}
      {auditHistory.length > 0 && (
        <div className="pt-3 border-t border-slate-200 space-y-2">
          <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-[#0B4EA2]" />
            Audit History ({auditHistory.length})
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-md">
            {auditHistory.map((a) => (
              <div key={a.id} className="px-3 py-2 text-xs bg-white">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{a.action}</span>
                  <span className="font-mono text-[11px] text-slate-400">{String(a.created_at || '').slice(0, 16)}</span>
                </div>
                <div className="text-slate-600 mt-0.5">{a.remarks}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  By {a.actor_name} ({a.actor_role}) · Fields: {a.changed_fields}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}

/**
 * Full Sidebar Module: Bank Account Details Management (Admin full control, Location Manager assigned-site scope)
 */
export function WorkerBankAccountsModule({ user }: { user: AuthUser }) {
  const [records, setRecords] = useState<WorkerBankSummaryRow[]>([]);
  const [locations, setLocations] = useState<Array<{ id: number; name: string }>>([]);
  const [contracts, setContracts] = useState<Array<{ id: number; location_id: number; work_order_number: string }>>([]);
  const [stats, setStats] = useState({
    total_workers: 0,
    with_bank_details: 0,
    verified: 0,
    pending: 0,
    rejected: 0,
    missing: 0,
  });
  const [locationFilter, setLocationFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [selectedWorkerId, setSelectedWorkerId] = useState<number | null>(null);
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const [addWorkerChoice, setAddWorkerChoice] = useState('');
  const [canViewFullAccount, setCanViewFullAccount] = useState(user.role === 'admin');
  const [maskTable, setMaskTable] = useState(false);
  const [copiedRowId, setCopiedRowId] = useState<number | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WorkerBankSummaryRow | null>(null);
  const [removeReason, setRemoveReason] = useState('');
  const [exporting, setExporting] = useState(false);

  // Quick Passbook Auto-Detect Modal (right inside Bank Account Details folder)
  const [passbookModalOpen, setPassbookModalOpen] = useState(false);
  const [pbFile, setPbFile] = useState<File | null>(null);
  const [pbScanning, setPbScanning] = useState(false);
  const [pbSaving, setPbSaving] = useState(false);
  const [pbError, setPbError] = useState('');
  const [pbResult, setPbResult] = useState<PassbookExtractResponse | null>(null);
  const [pbWorkerId, setPbWorkerId] = useState('');
  const [pbForm, setPbForm] = useState({
    bank_name: '',
    account_holder_name: '',
    account_number: '',
    confirm_account_number: '',
    ifsc_code: '',
    branch_name: '',
    upi_id: '',
    remarks: '',
  });
  const pbFileInputRef = useRef<HTMLInputElement>(null);

  // Also allow Aadhaar / PAN / Passbook multi-document AI scan right from Bank Account Details
  const [kycAiModalOpen, setKycAiModalOpen] = useState(false);

  const isAdmin = user.role === 'admin';

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (locationFilter) qs.set('location_id', locationFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const [bankRes, locRes, conRes] = await Promise.all([
        apiFetch<{
          records: WorkerBankSummaryRow[];
          stats: typeof stats;
          permissions?: { can_verify?: boolean; can_view_full_account?: boolean; can_export_unmasked?: boolean };
        }>(`/api/worker-bank-accounts?${qs.toString()}`),
        apiFetch<{ locations: Array<{ id: number; name: string }> }>('/api/locations'),
        apiFetch<{ contracts: Array<{ id: number; location_id: number; work_order_number: string }> }>('/api/contracts').catch(
          () => ({ contracts: [] })
        ),
      ]);
      setRecords(bankRes.records || []);
      setStats(bankRes.stats || stats);
      setCanViewFullAccount(Boolean(bankRes.permissions?.can_view_full_account));
      setLocations(locRes.locations || []);
      setContracts(conRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load bank account details');
    } finally {
      setLoading(false);
    }
  }

  function resetPassbookModal() {
    setPbFile(null);
    setPbResult(null);
    setPbError('');
    setPbIfscHint('');
    setPbWorkerId('');
    setPbForm({
      bank_name: '',
      account_holder_name: '',
      account_number: '',
      confirm_account_number: '',
      ifsc_code: '',
      branch_name: '',
      upi_id: '',
      remarks: '',
    });
  }

  const [pbIfscLookingUp, setPbIfscLookingUp] = useState(false);
  const [pbIfscHint, setPbIfscHint] = useState('');

  async function handlePbIfscChange(rawVal: string) {
    const clean = rawVal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
    setPbForm((prev) => ({ ...prev, ifsc_code: clean }));
    setPbIfscHint('');
    if (!isValidClientIfsc(clean)) return;
    setPbIfscLookingUp(true);
    try {
      const info = await lookupIfscClient(clean);
      if (info && info.ifsc_code === clean) {
        setPbForm((prev) => ({
          ...prev,
          branch_name: info.branch_name || prev.branch_name,
          bank_name: prev.bank_name.trim() || info.bank_name,
        }));
        if (info.branch_name) {
          const loc = [info.city, info.state].filter(Boolean).join(', ');
          setPbIfscHint(`Auto-detected branch: ${info.branch_name}${loc ? ` (${loc})` : ''}`);
        }
      }
    } finally {
      setPbIfscLookingUp(false);
    }
  }

  async function handleQuickPassbookScan(file: File | null) {
    if (!file) return;
    setPbFile(file);
    setPbError('');
    setPbScanning(true);
    try {
      const fd = new FormData();
      fd.append('passbook_file', file);
      if (pbWorkerId) fd.append('worker_id', pbWorkerId);
      const res = await apiFetch<PassbookExtractResponse>('/api/worker-bank-accounts/ai-extract-passbook', {
        method: 'POST',
        body: fd,
        isFormData: true,
        allowOfflineQueue: false,
      });
      setPbResult(res);
      const ex = res.extracted;
      setPbForm({
        bank_name: ex.bank_name || '',
        account_holder_name: ex.account_holder_name || '',
        account_number: ex.account_number || '',
        confirm_account_number: ex.account_number || '',
        ifsc_code: ex.ifsc_code || '',
        branch_name: ex.branch_name || '',
        upi_id: ex.upi_id || '',
        remarks: `Auto-detected from ${ex.document_type || 'Bank Passbook'}`,
      });
      if (!pbWorkerId && res.suggested_workers && res.suggested_workers.length > 0) {
        setPbWorkerId(String(res.suggested_workers[0].worker_id));
      }
    } catch (err: unknown) {
      setPbError(err instanceof Error ? err.message : 'Failed to scan passbook');
    } finally {
      setPbScanning(false);
      if (pbFileInputRef.current) pbFileInputRef.current.value = '';
    }
  }

  async function handleQuickPassbookSave(e: React.FormEvent) {
    e.preventDefault();
    setPbError('');
    const wid = Number(pbWorkerId);
    if (!wid) {
      setPbError('Please select the Worker / Employee to link this bank passbook to.');
      return;
    }
    const cleanIfsc = pbForm.ifsc_code.trim().toUpperCase();
    if (!IFSC_REGEX.test(cleanIfsc)) {
      setPbError('Invalid IFSC Code. Must follow RBI 11-character format (e.g. SBIN0001234).');
      return;
    }
    const cleanAcct = pbForm.account_number.replace(/\s+/g, '');
    const cleanConfirm = pbForm.confirm_account_number.replace(/\s+/g, '');
    if (!/^[0-9]{9,18}$/.test(cleanAcct)) {
      setPbError('Account Number must contain 9 to 18 numeric digits.');
      return;
    }
    if (cleanAcct !== cleanConfirm) {
      setPbError('Account Number and Confirm Account Number must match exactly.');
      return;
    }

    setPbSaving(true);
    try {
      const targetWorker = records.find((r) => r.worker_id === wid);
      if (targetWorker?.bank_account_id) {
        setPbError(
          `Existing record protected: ${targetWorker.worker_name} (${targetWorker.staff_code}) already has a saved bank account (${targetWorker.record_code || targetWorker.account_number_masked}). Passbook Import is strictly INSERT-only and will NOT overwrite existing records.`
        );
        setPbSaving(false);
        return;
      }
      const fd = new FormData();
      fd.append('insert_only', '1');
      fd.append('bank_name', pbForm.bank_name.trim());
      fd.append('account_holder_name', pbForm.account_holder_name.trim());
      fd.append('designation', targetWorker?.bank_designation || targetWorker?.designation || 'Worker');
      fd.append('account_number', cleanAcct);
      fd.append('confirm_account_number', cleanConfirm);
      fd.append('ifsc_code', cleanIfsc);
      fd.append('branch_name', pbForm.branch_name.trim());
      if (pbForm.upi_id.trim()) fd.append('upi_id', pbForm.upi_id.trim());
      if (pbForm.remarks.trim()) fd.append('remarks', pbForm.remarks.trim());
      if (pbFile) fd.append('proof_file', pbFile);

      await apiFetch(`/api/worker-bank-accounts/worker/${wid}`, {
        method: 'POST',
        body: fd,
      });
      setSuccess(
        `Passbook auto-detected & new bank details added securely for ${targetWorker ? `${targetWorker.worker_name} (${targetWorker.staff_code})` : `Worker #${wid}`}.`
      );
      setPassbookModalOpen(false);
      resetPassbookModal();
      await loadData();
    } catch (err: unknown) {
      setPbError(err instanceof Error ? err.message : 'Failed to save bank account details');
    } finally {
      setPbSaving(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [locationFilter, statusFilter]);

  async function handleCopyRowAccount(row: WorkerBankSummaryRow) {
    if (!row.bank_account_id || !row.account_number_full) return;
    try {
      await navigator.clipboard.writeText(row.account_number_full);
      setCopiedRowId(row.bank_account_id);
      setTimeout(() => setCopiedRowId((prev) => (prev === row.bank_account_id ? null : prev)), 2000);
      await apiFetch(`/api/worker-bank-accounts/${row.bank_account_id}/audit-copy`, {
        method: 'POST',
        body: { context: 'Bank Account Registry Table' },
        allowOfflineQueue: false,
      }).catch(() => {});
    } catch {
      setError('Could not copy to clipboard. Please select and copy manually.');
    }
  }

  async function handleToggleAccountStatus(row: WorkerBankSummaryRow) {
    if (!row.bank_account_id) return;
    const nextStatus = row.account_status === 'Inactive' ? 'Active' : 'Inactive';
    setError('');
    try {
      await apiFetch(`/api/worker-bank-accounts/${row.bank_account_id}/status`, {
        method: 'PATCH',
        body: { account_status: nextStatus },
      });
      setSuccess(`Bank account ${row.record_code || ''} marked as ${nextStatus}.`);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update account status');
    }
  }

  async function handleRemoveBankAccount() {
    if (!removeTarget?.bank_account_id) return;
    setError('');
    try {
      await apiFetch(`/api/worker-bank-accounts/${removeTarget.bank_account_id}`, {
        method: 'DELETE',
        body: { reason: removeReason.trim() },
      });
      setRemoveTarget(null);
      setRemoveReason('');
      setSuccess('Bank account record removed and logged in audit trail.');
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove bank account');
    }
  }

  async function handleExportExcel(unmasked: boolean) {
    setExporting(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (locationFilter) qs.set('location_id', locationFilter);
      if (statusFilter && statusFilter !== 'Missing') qs.set('status', statusFilter);
      if (unmasked && canViewFullAccount) qs.set('include_unmasked', '1');

      const res = await apiFetch<{ rows: Array<Record<string, string>>; masked: boolean }>(
        `/api/worker-bank-accounts/export-data?${qs.toString()}`
      );
      await exportStructuredReport({
        format: 'excel',
        filenameBase: `gulshan-kumar-bank-accounts-${unmasked ? 'neft-unmasked' : 'masked'}-${TODAY_ISO()}`,
        sheetName: 'Bank Accounts',
        title: `Worker & Employee Bank Account Details (${res.masked ? 'Masked' : 'Admin NEFT Disbursement'})`,
        subtitle: `Exported on ${TODAY_ISO()} · Total Records: ${res.rows.length}`,
        columns: [
          'Worker ID',
          'Worker Name',
          'Designation',
          'Site / Location',
          'Work Order',
          'Bank Name',
          'Account Holder Name',
          'Account Number',
          'IFSC Code',
          'Branch Name',
          'UPI ID',
          'Verification Status',
          'Verified By',
        ],
        rows: res.rows.map((r) => [
          r.staff_code,
          r.worker_name,
          r.designation,
          r.location_name,
          r.work_order_number,
          r.bank_name,
          r.account_holder_name,
          r.account_number,
          r.ifsc_code,
          r.branch_name,
          r.upi_id,
          r.verification_status,
          r.verified_by_name,
        ]),
      });
      setSuccess(`Exported ${res.rows.length} bank record(s) to Excel.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Excel export failed');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Bank Account Details"
        subtitle={
          canViewFullAccount
            ? 'AES-256 encrypted bank account registry — full account numbers visible for authorized payment processing with audited one-click copy and verification workflow.'
            : 'AES-256 encrypted worker bank account registry (masked view — contact Admin to authorize full payment-processing access).'
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                resetPassbookModal();
                setPassbookModalOpen(true);
              }}
              className={primaryBtnCls}
            >
              <ScanText className="w-4 h-4" />
              Upload Passbook (Auto-Detect)
            </button>
            <button
              type="button"
              onClick={() => setKycAiModalOpen(true)}
              className={secondaryBtnCls}
              title="Upload Aadhaar, PAN, and Bank Passbook together to auto-detect worker profile & bank details"
            >
              <Sparkles className="w-4 h-4 text-[#0B4EA2]" />
              Scan Aadhaar / PAN / Passbook
            </button>
            <button
              type="button"
              onClick={() => {
                setAddWorkerChoice('');
                setAddPickerOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Plus className="w-4 h-4" />
              Add Manual
            </button>
            {canViewFullAccount && (
              <button
                type="button"
                onClick={() => setMaskTable((m) => !m)}
                className={secondaryBtnCls}
              >
                {maskTable ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                {maskTable ? 'Show Full A/C' : 'Mask Display'}
              </button>
            )}
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportExcel(false)}
              className={secondaryBtnCls}
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
              Export Masked Excel
            </button>
            {canViewFullAccount && (
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportExcel(true)}
                className={secondaryBtnCls}
              >
                <Download className="w-4 h-4 text-[#0B4EA2]" />
                NEFT Payment Excel
              </button>
            )}
            <button type="button" onClick={() => void loadData()} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <StatCell label="Total Workers" value={stats.total_workers} />
        <StatCell label="Bank Linked" value={stats.with_bank_details} />
        <StatCell label="Verified" value={stats.verified} tone="positive" />
        <StatCell label="Pending" value={stats.pending} tone={stats.pending > 0 ? 'warning' : 'default'} />
        <StatCell label="Rejected" value={stats.rejected} tone={stats.rejected > 0 ? 'danger' : 'default'} />
        <StatCell label="Missing Bank" value={stats.missing} tone={stats.missing > 0 ? 'warning' : 'default'} />
      </div>

      {/* Smart Bank Account Details Auto-Fill & Admin-Controlled Import */}
      <SmartBankImportPanel user={user} onImported={loadData} />

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="relative sm:col-span-2">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadData();
            }}
            placeholder="Search by Worker ID, name, bank, IFSC, branch, or last 4 digits..."
            className={`${inputCls} pl-9`}
          />
        </div>
        <select value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)} className={inputCls}>
          <option value="">All Accessible Locations</option>
          {locations.map((loc) => (
            <option key={loc.id} value={loc.id}>
              {loc.name}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={inputCls}>
            <option value="">All Statuses</option>
            <option value="Verified">Verified</option>
            <option value="Pending">Pending</option>
            <option value="Rejected">Rejected</option>
            <option value="Missing">Missing Bank Details</option>
          </select>
          <button type="button" onClick={() => void loadData()} className={primaryBtnCls}>
            Filter
          </button>
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
          Loading bank account registry...
        </div>
      ) : records.length === 0 ? (
        <EmptyState
          title="No worker bank records found"
          description="Try clearing filters or add bank account details for workers in your assigned locations."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="text-left px-3.5 py-2.5 font-semibold">Record / Worker ID</th>
                <th className="text-left px-3.5 py-2.5 font-semibold">Employee &amp; Designation</th>
                <th className="text-left px-3.5 py-2.5 font-semibold">Site / WO</th>
                <th className="text-left px-3.5 py-2.5 font-semibold">Bank &amp; Branch</th>
                <th className="text-left px-3.5 py-2.5 font-semibold">
                  {canViewFullAccount && !maskTable ? 'Account Number & IFSC' : 'Masked A/C & IFSC'}
                </th>
                <th className="text-left px-3.5 py-2.5 font-semibold">Status</th>
                <th className="text-right px-3.5 py-2.5 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((r) => (
                <tr key={r.worker_id} className="hover:bg-slate-50/70">
                  <td className="px-3.5 py-2.5 font-mono text-xs whitespace-nowrap">
                    <div className="font-semibold text-slate-900">{r.staff_code}</div>
                    {r.record_code && <div className="text-[11px] text-slate-400">{r.record_code}</div>}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <div className="font-medium text-slate-900">{r.worker_name}</div>
                    <div className="text-xs text-slate-500">
                      {r.bank_designation || r.designation || r.work_type || 'Worker'}
                    </div>
                  </td>
                  <td className="px-3.5 py-2.5 text-xs">
                    <div className="text-slate-800">{r.location_name}</div>
                    {r.work_order_number && <div className="text-slate-400 font-mono">WO {r.work_order_number}</div>}
                  </td>
                  <td className="px-3.5 py-2.5 text-xs">
                    {r.bank_account_id ? (
                      <>
                        <div className="font-medium text-slate-900">{r.bank_name}</div>
                        <div className="text-slate-500">{r.account_holder_name || '—'}</div>
                        <div className="text-slate-400">{r.branch_name || '—'}</div>
                      </>
                    ) : (
                      <span className="text-slate-400">Not entered</span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-xs whitespace-nowrap">
                    {r.bank_account_id ? (
                      <>
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-slate-900 select-all">
                            {canViewFullAccount && !maskTable && r.account_number_full
                              ? r.account_number_full
                              : r.account_number_masked}
                          </span>
                          {canViewFullAccount && r.account_number_full && (
                            <button
                              type="button"
                              onClick={() => void handleCopyRowAccount(r)}
                              title="Copy complete account number (audited)"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-sans font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 rounded hover:bg-blue-100"
                            >
                              {copiedRowId === r.bank_account_id ? (
                                <Check className="w-3 h-3 text-emerald-700" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              {copiedRowId === r.bank_account_id ? 'Copied' : 'Copy'}
                            </button>
                          )}
                        </div>
                        <div className="text-slate-500">{r.ifsc_code}</div>
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    {r.bank_account_id ? (
                      <div className="flex flex-col gap-1">
                        <StatusText status={r.verification_status || 'Pending'} />
                        <span
                          className={`text-[11px] font-medium ${
                            r.account_status === 'Inactive' ? 'text-slate-400' : 'text-emerald-700'
                          }`}
                        >
                          {r.account_status || 'Active'}
                        </span>
                      </div>
                    ) : (
                      <span className="text-xs text-amber-700 font-medium">Missing</span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setSelectedWorkerId(r.worker_id)}
                        className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                      >
                        {r.bank_account_id ? <Pencil className="w-3.5 h-3.5" /> : <Landmark className="w-3.5 h-3.5" />}
                        {r.bank_account_id ? 'Manage / Verify' : 'Add Bank'}
                      </button>
                      {isAdmin && r.bank_account_id && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleToggleAccountStatus(r)}
                            title={r.account_status === 'Inactive' ? 'Activate Account' : 'Deactivate Account'}
                            className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                          >
                            <Power className="w-3.5 h-3.5" />
                            {r.account_status === 'Inactive' ? 'Activate' : 'Deactivate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRemoveTarget(r);
                              setRemoveReason('');
                            }}
                            className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Manage / Verify Bank Details Modal */}
      <Modal
        open={selectedWorkerId !== null}
        title="Worker Bank Account Details"
        subtitle={
          canViewFullAccount
            ? 'AES-256 encrypted storage · Full account access for authorized payment processing · Audit trail'
            : 'AES-256 encrypted storage · Masked display · Full audit history'
        }
        onClose={() => setSelectedWorkerId(null)}
        maxWidth="max-w-2xl"
      >
        {selectedWorkerId !== null && (
          <WorkerBankDetailsPanel
            workerId={selectedWorkerId}
            user={user}
            onSaved={() => {
              void loadData();
            }}
          />
        )}
      </Modal>

      {/* Add Bank Account Worker Picker Modal */}
      <Modal
        open={addPickerOpen}
        title="Add / Update Worker Bank Account"
        subtitle="Select a worker to enter or update their encrypted bank account details."
        onClose={() => setAddPickerOpen(false)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div>
            <label className={labelCls}>Select Worker / Employee *</label>
            <select
              value={addWorkerChoice}
              onChange={(e) => setAddWorkerChoice(e.target.value)}
              className={inputCls}
            >
              <option value="">— Choose a worker —</option>
              {records.map((r) => (
                <option key={r.worker_id} value={r.worker_id}>
                  {r.staff_code} · {r.worker_name} ({r.location_name})
                  {r.bank_account_id ? ' [Has Bank]' : ' [Missing Bank]'}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setAddPickerOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!addWorkerChoice}
              onClick={() => {
                const wid = Number(addWorkerChoice);
                if (wid > 0) {
                  setAddPickerOpen(false);
                  setSelectedWorkerId(wid);
                }
              }}
              className={primaryBtnCls}
            >
              Continue to Bank Form
            </button>
          </div>
        </div>
      </Modal>

      {/* Admin Soft-Remove Confirmation Modal */}
      <Modal
        open={Boolean(removeTarget)}
        title="Remove Bank Account Record"
        onClose={() => setRemoveTarget(null)}
        maxWidth="max-w-md"
      >
        {removeTarget && (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              Remove bank record <span className="font-mono font-semibold">{removeTarget.account_number_masked}</span>{' '}
              for <span className="font-semibold">{removeTarget.worker_name}</span>? The worker record and full audit history will remain intact.
            </p>
            <div>
              <label className={labelCls}>Audit Reason *</label>
              <input
                type="text"
                required
                minLength={3}
                value={removeReason}
                onChange={(e) => setRemoveReason(e.target.value)}
                placeholder="e.g. Worker closed account and provided new passbook"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setRemoveTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                disabled={removeReason.trim().length < 3}
                onClick={() => void handleRemoveBankAccount()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                Confirm Remove
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Upload Passbook — Auto-Detect Bank Details Modal */}
      <Modal
        open={passbookModalOpen}
        title="Upload Bank Passbook / Cancelled Cheque — Auto-Detect"
        subtitle="Upload a passbook photo or PDF to automatically extract Bank Name, Account Number, IFSC, Branch & match the worker."
        onClose={() => {
          setPassbookModalOpen(false);
          resetPassbookModal();
        }}
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          {pbError && <InlineAlert type="error" message={pbError} onDismiss={() => setPbError('')} />}

          {/* Upload / Scan Dropzone */}
          <div className="border-2 border-dashed border-blue-200 bg-blue-50/50 rounded-lg p-5 text-center space-y-2.5">
            <input
              ref={pbFileInputRef}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => void handleQuickPassbookScan(e.target.files?.[0] || null)}
              className="hidden"
            />
            <div className="w-10 h-10 rounded-full bg-white border border-blue-200 mx-auto flex items-center justify-center text-[#0B4EA2]">
              {pbScanning ? <Loader2 className="w-5 h-5 animate-spin" /> : <ScanText className="w-5 h-5" />}
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900">
                {pbScanning
                  ? 'Scanning Passbook / Cheque...'
                  : pbFile
                  ? `Uploaded: ${pbFile.name}`
                  : 'Upload Bank Passbook Front Page or Cancelled Cheque'}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Supports PDF, JPG, PNG, WebP (max 15 MB) · Auto-detects Bank Name, Account Holder, Account No, IFSC &amp; Branch
              </p>
            </div>
            <div>
              <button
                type="button"
                disabled={pbScanning}
                onClick={() => pbFileInputRef.current?.click()}
                className={primaryBtnCls}
              >
                <Upload className="w-4 h-4" />
                {pbScanning ? 'Reading Passbook...' : pbFile ? 'Upload Different Passbook' : 'Choose Passbook / Cheque File'}
              </button>
            </div>
          </div>

          {pbResult && (
            <form onSubmit={handleQuickPassbookSave} className="space-y-4">
              {/* Confidence, Warnings & Duplicate Alert */}
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-800 inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Auto-Detected: {pbResult.extracted.document_type}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 capitalize">
                    Confidence: {pbResult.extracted.confidence}
                  </span>
                </div>
                {pbResult.duplicate_account && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded p-2 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                    <span>
                      This account number is already linked to{' '}
                      <strong>
                        {pbResult.duplicate_account.worker_name} ({pbResult.duplicate_account.staff_code})
                      </strong>
                      .
                    </span>
                  </div>
                )}
                {pbResult.warnings.length > 0 && (
                  <ul className="list-disc pl-4 text-amber-800 space-y-0.5">
                    {pbResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Worker Selection (Auto-Matched by Passbook Name) */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className={labelCls}>Link to Worker / Employee *</label>
                  {pbResult.suggested_workers.length > 0 && (
                    <span className="text-[11px] font-medium text-emerald-700 inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5" />
                      Suggested: {pbResult.suggested_workers[0].worker_name} ({pbResult.suggested_workers[0].match_reason})
                    </span>
                  )}
                </div>
                <select
                  required
                  value={pbWorkerId}
                  onChange={(e) => setPbWorkerId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">— Select Worker / Employee —</option>
                  {pbResult.suggested_workers.length > 0 && (
                    <optgroup label="Auto-Matched Workers">
                      {pbResult.suggested_workers.map((sw) => (
                        <option key={`sug-${sw.worker_id}`} value={sw.worker_id}>
                          ★ {sw.staff_code} · {sw.worker_name} ({sw.location_name}) — {sw.match_reason}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="All Accessible Workers">
                    {records.map((r) => (
                      <option key={r.worker_id} value={r.worker_id}>
                        {r.staff_code} · {r.worker_name} ({r.location_name})
                        {r.bank_account_id ? ' [Has Bank]' : ' [Missing Bank]'}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>

              {/* Review & Edit Auto-Detected Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Bank Name *</label>
                  <input
                    type="text"
                    required
                    value={pbForm.bank_name}
                    onChange={(e) => setPbForm({ ...pbForm, bank_name: e.target.value })}
                    placeholder="e.g. State Bank of India"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Account Holder Name *</label>
                  <input
                    type="text"
                    required
                    value={pbForm.account_holder_name}
                    onChange={(e) => setPbForm({ ...pbForm, account_holder_name: e.target.value })}
                    placeholder="Exact name on passbook"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Account Number *</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={pbForm.account_number}
                    onChange={(e) => setPbForm({ ...pbForm, account_number: e.target.value.replace(/[^0-9]/g, '') })}
                    placeholder="9–18 numeric digits"
                    autoComplete="off"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>Confirm Account Number *</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={pbForm.confirm_account_number}
                    onChange={(e) =>
                      setPbForm({ ...pbForm, confirm_account_number: e.target.value.replace(/[^0-9]/g, '') })
                    }
                    placeholder="Re-enter account number"
                    autoComplete="off"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>IFSC Code *</label>
                  <input
                    type="text"
                    required
                    maxLength={11}
                    value={pbForm.ifsc_code}
                    onChange={(e) => void handlePbIfscChange(e.target.value)}
                    placeholder="e.g. SBIN0001234"
                    className={`${inputCls} font-mono uppercase`}
                  />
                  {pbIfscLookingUp && (
                    <div className="text-[11px] text-[#0B4EA2] mt-1 flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Auto-detecting branch from IFSC...
                    </div>
                  )}
                  {!pbIfscLookingUp && pbIfscHint && (
                    <div className="text-[11px] text-emerald-700 mt-1">{pbIfscHint}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>Branch Name *</label>
                  <input
                    type="text"
                    required
                    value={pbForm.branch_name}
                    onChange={(e) => setPbForm({ ...pbForm, branch_name: e.target.value })}
                    placeholder="Auto-filled from IFSC or type manually"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>UPI ID (Optional)</label>
                  <input
                    type="text"
                    value={pbForm.upi_id}
                    onChange={(e) => setPbForm({ ...pbForm, upi_id: e.target.value })}
                    placeholder="e.g. worker@oksbi"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Remarks</label>
                  <input
                    type="text"
                    value={pbForm.remarks}
                    onChange={(e) => setPbForm({ ...pbForm, remarks: e.target.value })}
                    placeholder="Auto-detected from Bank Passbook"
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setPassbookModalOpen(false);
                    resetPassbookModal();
                  }}
                  className={secondaryBtnCls}
                >
                  Cancel
                </button>
                <button type="submit" disabled={pbSaving} className={primaryBtnCls}>
                  <ShieldCheck className="w-4 h-4" />
                  {pbSaving ? 'Encrypting & Saving...' : 'Save Bank Account & Proof'}
                </button>
              </div>
            </form>
          )}
        </div>
      </Modal>

      {/* Multi-Document AI Scan Modal (Aadhaar, PAN, Passbook together — same as Manpower / Worker Documents) */}
      <WorkerDocumentAiModal
        open={kycAiModalOpen}
        onClose={() => setKycAiModalOpen(false)}
        user={user}
        locations={locations}
        contracts={contracts}
        existingWorkers={records.map((r) => ({
          id: r.worker_id,
          staff_code: r.staff_code,
          name: r.worker_name,
          location_name: r.location_name,
          work_order_number: r.work_order_number,
        }))}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadData();
        }}
      />
    </div>
  );
}
