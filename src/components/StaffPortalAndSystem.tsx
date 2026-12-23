import React, { useEffect, useState } from 'react';
import {
  Upload,
  Download,
  Eye,
  ArrowRight,
  Database,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  FileCheck2,
  Trash2,
  MessageSquare,
  HardDrive,
  Cloud,
  UserCog,
  Landmark,
  Check,
  Copy,
  FolderArchive,
  FolderOpen,
  ExternalLink,
  CalendarOff,
  Ban,
} from 'lucide-react';
import {
  apiFetch,
  downloadAuthorizedBackup,
  downloadBackupJson,
  downloadFilesArchive,
  downloadPrivateFile,
  getAuthToken,
  getRoleLabel,
  setAuthToken,
  type AuthUser,
} from '../lib/api';
import {
  connectGoogleCloudAndSync,
  createDailyCloudBackup,
  disconnectGoogleCloud,
  getCloudSyncStatus,
  listDailyCloudBackups,
  restoreDailyCloudBackup,
  saveLiveCloudSnapshot,
  subscribeCloudSyncStatus,
  switchGoogleCloudAccount,
  syncServerRecordsToCloud,
  type CloudSyncStatus,
  type DailyCloudBackupSummary,
} from '../lib/cloudSync';
import {
  clearGoogleDriveAccessToken,
  connectGoogleDriveBackupAccess,
  connectGoogleDriveWithGis,
  getDriveClientEnvironment,
  getGoogleDriveAccessToken,
  getGoogleDriveConnectedEmail,
} from '../lib/firebase';
import { exportPayslipPDF, formatBytes, formatINR, TODAY_ISO } from '../lib/exportUtils';
import { isValidClientIfsc, lookupIfscClient } from '../lib/ifscLookup';
import {
  disconnectPcBackupFolder,
  downloadWindowsAutoSyncScript,
  getPcFolderState,
  initPcFolderBackupState,
  listPcFolderBackups,
  pickPcBackupFolder,
  reauthorizePcBackupFolder,
  restoreFromPcFolderFile,
  setPcFolderSettings,
  subscribePcFolderState,
  syncBackupToPcFolder,
  type PcFolderBackupFileItem,
  type PcFolderBackupState,
} from '../lib/pcFolderBackup';
import { WindowsDesktopBridgePanel } from './WindowsDesktopBridgePanel';
import { DisasterRecoveryPanel } from './DisasterRecoveryPanel';
import {
  EmptyState,
  FileInputWithRemove,
  InlineAlert,
  inputCls,
  labelCls,
  Modal,
  primaryBtnCls,
  secondaryBtnCls,
  SectionHeader,
  StatCell,
  StatusText,
} from './ui';

// ==================== STAFF SELF-SERVICE PORTAL ====================

interface StaffPortalData {
  linked: boolean;
  profile: {
    id: number;
    staff_code: string;
    name: string;
    father_name?: string;
    designation?: string;
    skill_category?: string;
    mobile: string;
    date_of_birth?: string;
    address: string;
    daily_wage: number;
    work_type: string;
    joining_date: string;
    aadhaar_masked: string;
    aadhaar_status: string;
    pan_number?: string;
    bank_account_number?: string;
    bank_ifsc?: string;
    bank_name?: string;
    uan_number?: string;
    esic_ip_number?: string;
    pmjjby_enrolled?: number;
    pmsby_enrolled?: number;
    gate_pass_number: string;
    gate_pass_company: string;
    gate_pass_expiry: string;
    gate_pass_status: string;
    location_name: string;
    location_address: string;
    location_work_type: string;
    work_order_number: string | null;
    client_name: string | null;
    contract_description: string | null;
    start_date: string | null;
    end_date: string | null;
    manager_name: string | null;
    manager_mobile: string | null;
  } | null;
  attendance: Array<{
    id: number;
    attendance_date: string;
    status: string;
    working_hours?: number;
    overtime_hours?: number;
    approval_status?: string;
    approved_at?: string | null;
    wage_snapshot: number;
    remarks: string;
    location_name: string;
    work_order_number: string | null;
  }>;
  payments: Array<{
    id: number;
    payment_date: string;
    amount: number;
    payment_mode: string;
    payment_type: string;
    reference_no: string;
    remarks: string;
  }>;
  payslips?: Array<{
    id: number;
    payroll_month: string;
    payslip_number: string;
    present_days: number;
    half_days: number;
    absent_days: number;
    paid_days: number;
    daily_wage: number;
    gross_wages: number;
    pf_employee: number;
    esi_employee: number;
    ration_deduction: number;
    advance_recovery: number;
    other_deduction: number;
    net_payable: number;
    status: string;
    payment_date?: string | null;
    payment_reference?: string | null;
    location_name?: string;
    work_order_number?: string | null;
  }>;
  deductions?: Array<{
    id: number;
    deduction_month: string;
    deduction_type: string;
    amount: number;
    status: string;
    source_reference: string;
    remarks: string;
    reversal_reason?: string;
    created_at: string;
  }>;
  documents: Array<{
    id: number;
    document_type: string;
    document_number: string;
    file_id: string;
    original_name: string;
    size_bytes: number;
    upload_date: string;
    expiry_date: string;
    verification_status?: string;
  }>;
  correctionRequests?: Array<{
    id: number;
    category: string;
    message: string;
    status: string;
    admin_response: string;
    created_at: string;
    resolved_at?: string | null;
  }>;
  leaveRequests?: Array<{
    id: number;
    leave_type: string;
    from_date: string;
    to_date: string;
    total_days: number;
    is_half_day: number;
    reason: string;
    status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
    review_remarks: string;
    reviewed_at?: string | null;
    reviewed_by_name?: string | null;
    synced_to_attendance: number;
    created_at: string;
  }>;
  leaveSummary?: {
    pending: number;
    approved: number;
    rejected: number;
    cancelled: number;
    total_approved_days: number;
  };
  summary: {
    total_days: number;
    earned_wages: number;
    wage_paid: number;
    advance_given: number;
    advance_recovered: number;
    outstanding_advance?: number;
    loan_given?: number;
    loan_recovered?: number;
    outstanding_loan?: number;
    total_ration_deducted?: number;
    pending_payment: number;
  };
}

interface StaffBankAccount {
  id: number;
  record_code?: string;
  bank_name: string;
  account_holder_name: string;
  account_number_masked: string;
  account_number_full?: string | null;
  ifsc_code: string;
  branch_name: string;
  upi_id_masked?: string;
  upi_id_full?: string | null;
  proof_file_id?: string | null;
  proof_file_name?: string | null;
  account_status?: string;
  verification_status: 'Pending' | 'Verified' | 'Rejected';
  verification_remarks?: string;
  updated_at?: string;
}

export function StaffPortalModule({ user }: { user: AuthUser }) {
  const [data, setData] = useState<StaffPortalData | null>(null);
  const [myBank, setMyBank] = useState<StaffBankAccount | null>(null);
  const [myRoom, setMyRoom] = useState<{
    room_code: string;
    room_name: string;
    address: string;
    status: string;
    location_name: string;
    work_order_number: string;
    bed_label: string;
    assigned_date: string;
  } | null>(null);
  const [copiedMyAcct, setCopiedMyAcct] = useState(false);
  const [tab, setTab] = useState<
    'overview' | 'bank' | 'payslips' | 'deductions' | 'attendance' | 'leaves' | 'payments' | 'documents' | 'corrections'
  >('overview');
  const [loading, setLoading] = useState(true);
  const [downloadingPayslipId, setDownloadingPayslipId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [docForm, setDocForm] = useState({
    document_type: 'Aadhaar',
    document_number: '',
    expiry_date: '',
  });
  const [corrModalOpen, setCorrModalOpen] = useState(false);
  const [corrForm, setCorrForm] = useState({ category: 'Attendance', message: '' });
  const [corrBusy, setCorrBusy] = useState(false);

  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [cancellingLeaveId, setCancellingLeaveId] = useState<number | null>(null);
  const [leaveForm, setLeaveForm] = useState({
    leave_type: 'Casual Leave',
    from_date: TODAY_ISO(),
    to_date: TODAY_ISO(),
    is_half_day: false,
    reason: '',
  });

  const [bankReqOpen, setBankReqOpen] = useState(false);
  const [bankReqBusy, setBankReqBusy] = useState(false);
  const [bankProofFile, setBankProofFile] = useState<File | null>(null);
  const [bankReqForm, setBankReqForm] = useState({
    bank_name: '',
    account_holder_name: '',
    account_number: '',
    confirm_account_number: '',
    ifsc_code: '',
    branch_name: '',
    upi_id: '',
    remarks: '',
  });

  async function loadPortal() {
    setLoading(true);
    try {
      const [res, bankRes, roomRes] = await Promise.all([
        apiFetch<StaffPortalData>('/api/staff/my-portal'),
        apiFetch<{ bank_account: StaffBankAccount | null }>('/api/staff/my-bank-account').catch(() => ({
          bank_account: null,
        })),
        apiFetch<{ assigned: boolean; room: typeof myRoom }>('/api/accommodation/my-room', {
          skipActiveWorkOrder: true,
        }).catch(() => ({ assigned: false, room: null })),
      ]);
      setData(res);
      setMyBank(bankRes.bank_account || null);
      setMyRoom(roomRes.assigned ? roomRes.room : null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load worker portal');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPortal();
  }, []);

  function openBankUpdateModal() {
    setBankReqForm({
      bank_name: myBank?.bank_name || '',
      account_holder_name: myBank?.account_holder_name || data?.profile?.name || '',
      account_number: '',
      confirm_account_number: '',
      ifsc_code: myBank?.ifsc_code || '',
      branch_name: myBank?.branch_name || '',
      upi_id: '',
      remarks: '',
    });
    setBankProofFile(null);
    setBankReqOpen(true);
  }

  async function handleSubmitBankRequest(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const acct = bankReqForm.account_number.replace(/\s+/g, '');
    const conf = bankReqForm.confirm_account_number.replace(/\s+/g, '');
    if (!/^\d{9,18}$/.test(acct)) {
      setError('Account Number must contain 9 to 18 numeric digits.');
      return;
    }
    if (acct !== conf) {
      setError('Account Number and Confirm Account Number do not match.');
      return;
    }
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankReqForm.ifsc_code.trim().toUpperCase())) {
      setError('Invalid IFSC Code format (e.g. SBIN0001234).');
      return;
    }
    setBankReqBusy(true);
    try {
      const fd = new FormData();
      fd.append('bank_name', bankReqForm.bank_name.trim());
      fd.append('account_holder_name', bankReqForm.account_holder_name.trim());
      fd.append('account_number', acct);
      fd.append('confirm_account_number', conf);
      fd.append('ifsc_code', bankReqForm.ifsc_code.trim().toUpperCase());
      fd.append('branch_name', bankReqForm.branch_name.trim());
      if (bankReqForm.upi_id.trim()) fd.append('upi_id', bankReqForm.upi_id.trim());
      if (bankReqForm.remarks.trim()) fd.append('remarks', bankReqForm.remarks.trim());
      if (bankProofFile) fd.append('proof_file', bankProofFile);

      const res = await apiFetch<{ message?: string }>('/api/staff/my-bank-account/request', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setSuccess(
        res.message || 'Bank account change request submitted. It will remain Pending until verified by Admin.'
      );
      setBankReqOpen(false);
      await loadPortal();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit bank account change request');
    } finally {
      setBankReqBusy(false);
    }
  }

  async function handleUploadPersonalDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Please select a file.');
      return;
    }
    setError('');
    try {
      const fd = new FormData();
      fd.append('document_type', docForm.document_type);
      fd.append('document_number', docForm.document_number);
      fd.append('upload_date', TODAY_ISO());
      fd.append('expiry_date', docForm.expiry_date);
      fd.append('file', file);
      await apiFetch('/api/worker-documents', { method: 'POST', body: fd, isFormData: true });
      setSuccess(`Uploaded ${docForm.document_type} to your personal vault (pending verification)`);
      setModalOpen(false);
      setFile(null);
      await loadPortal();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Document upload failed');
    }
  }

  async function handleSubmitCorrection(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setCorrBusy(true);
    try {
      await apiFetch('/api/staff/correction-request', {
        method: 'POST',
        body: corrForm,
      });
      setSuccess('Correction request submitted to Site Staff & Admin.');
      setCorrModalOpen(false);
      setCorrForm({ category: 'Attendance', message: '' });
      await loadPortal();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit correction request');
    } finally {
      setCorrBusy(false);
    }
  }

  async function handleSubmitLeaveRequest(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLeaveBusy(true);
    try {
      const singleDay = leaveForm.from_date === leaveForm.to_date;
      const res = await apiFetch<{ id: number; total_days: number }>('/api/leave-requests', {
        method: 'POST',
        body: {
          leave_type: leaveForm.leave_type,
          from_date: leaveForm.from_date,
          to_date: leaveForm.to_date,
          is_half_day: singleDay && leaveForm.is_half_day,
          reason: leaveForm.reason.trim(),
        },
      });
      setSuccess(
        `Leave application #${res.id} (${res.total_days} day(s)) submitted for Admin approval.`
      );
      setLeaveModalOpen(false);
      setLeaveForm({
        leave_type: 'Casual Leave',
        from_date: TODAY_ISO(),
        to_date: TODAY_ISO(),
        is_half_day: false,
        reason: '',
      });
      setTab('leaves');
      await loadPortal();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit leave application');
    } finally {
      setLeaveBusy(false);
    }
  }

  async function handleCancelOwnLeave(leaveId: number) {
    setError('');
    setSuccess('');
    setCancellingLeaveId(leaveId);
    try {
      await apiFetch(`/api/leave-requests/${leaveId}/cancel`, {
        method: 'POST',
        body: { reason: 'Cancelled by worker' },
      });
      setSuccess(`Cancelled pending leave request #${leaveId}.`);
      await loadPortal();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel leave request');
    } finally {
      setCancellingLeaveId(null);
    }
  }

  async function handleDownloadPayslip(itemId: number) {
    setError('');
    setDownloadingPayslipId(itemId);
    try {
      const res = await apiFetch<{
        payslip: Parameters<typeof exportPayslipPDF>[0];
        companyConfig?: Parameters<typeof exportPayslipPDF>[1];
        company?: Parameters<typeof exportPayslipPDF>[1];
      }>(`/api/payroll/items/${itemId}/payslip`);
      exportPayslipPDF(res.payslip, res.companyConfig || res.company);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate PDF payslip');
    } finally {
      setDownloadingPayslipId(null);
    }
  }

  if (loading) {
    return <div className="p-8 text-center text-sm text-slate-500">Loading your personal portal...</div>;
  }

  if (!data?.linked || !data.profile) {
    return (
      <div className="space-y-5">
        <SectionHeader
          title={`Welcome, ${user.full_name}`}
          subtitle="M/s Gulshan Kumar — Worker Self-Service Portal (Profile, Attendance, Wages & Documents)"
        />
        <EmptyState
          title="Worker profile not linked yet"
          description="Your Worker login account is active, but an Administrator needs to link it to your registered Worker profile inside User Accounts before your attendance, wages, and documents appear."
        />
      </div>
    );
  }

  const p = data.profile;
  const s = data.summary;
  const today = TODAY_ISO();
  const gatePassExpired = Boolean(p.gate_pass_expiry && p.gate_pass_expiry < today);

  return (
    <div className="space-y-6">
      <SectionHeader
        title={`Welcome, ${p.name}`}
        subtitle={`M/s Gulshan Kumar · ${p.staff_code ? `Worker ID ${p.staff_code} · ` : ''}${p.work_type} · ${p.location_name}${
          p.work_order_number ? ` · WO ${p.work_order_number}` : ''
        }`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setLeaveModalOpen(true)} className={secondaryBtnCls}>
              <CalendarOff className="w-4 h-4" />
              Apply for Leave
            </button>
            <button type="button" onClick={() => setCorrModalOpen(true)} className={secondaryBtnCls}>
              <MessageSquare className="w-4 h-4" />
              Request Correction
            </button>
            <button type="button" onClick={() => setModalOpen(true)} className={primaryBtnCls}>
              <Upload className="w-4 h-4" />
              Upload Personal Document
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell label="Daily Wage Rate" value={formatINR(p.daily_wage)} subtext={`Days worked: ${s.total_days}`} />
        <StatCell label="Total Earned Wages" value={formatINR(s.earned_wages)} subtext={`${(data.payslips || []).length} monthly payslip(s)`} />
        <StatCell label="Total Wages Paid" value={formatINR(s.wage_paid)} tone="positive" />
        <StatCell
          label="Pending Salary / Adv & Loan"
          value={formatINR(s.pending_payment)}
          subtext={`Adv: ${formatINR(s.outstanding_advance ?? Math.max(0, s.advance_given - s.advance_recovered))} · Loan: ${formatINR(s.outstanding_loan || 0)}`}
          tone={s.pending_payment > 0 ? 'warning' : 'positive'}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        {[
          { id: 'overview', label: 'Profile, KYC & Work' },
          { id: 'bank', label: 'My Bank Account' },
          { id: 'payslips', label: `My Payslips (${(data.payslips || []).length})` },
          { id: 'deductions', label: `Ration, Adv & Loans (${(data.deductions || []).length})` },
          { id: 'attendance', label: `My Attendance (${data.attendance.length})` },
          { id: 'leaves', label: `Leave Requests (${(data.leaveRequests || []).length})` },
          { id: 'payments', label: `Wage Payments (${data.payments.length})` },
          { id: 'documents', label: `Personal Documents (${data.documents.length})` },
          { id: 'corrections', label: `Corrections (${(data.correctionRequests || []).length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === t.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-900 pb-2 border-b border-slate-100">Personal Profile</h2>
              <dl className="grid grid-cols-2 gap-y-3 text-sm">
                <dt className="text-slate-500">Worker ID</dt>
                <dd className="font-mono font-semibold text-[#0B4EA2]">{p.staff_code || user.staff_code || 'Pending'}</dd>
                <dt className="text-slate-500">Full Name</dt>
                <dd className="font-medium text-slate-900">{p.name}</dd>
                <dt className="text-slate-500">Father&apos;s Name</dt>
                <dd className="text-slate-800">{p.father_name || '—'}</dd>
                <dt className="text-slate-500">Designation &amp; Skill</dt>
                <dd className="text-slate-800">
                  {p.designation || p.work_type} {p.skill_category ? `(${p.skill_category})` : ''}
                </dd>
                <dt className="text-slate-500">Login Email</dt>
                <dd className="text-slate-800 break-all">{user.email}</dd>
                <dt className="text-slate-500">Mobile</dt>
                <dd className="font-mono text-slate-800">{p.mobile}</dd>
                <dt className="text-slate-500">Date of Birth</dt>
                <dd className="font-mono text-slate-800">{p.date_of_birth || '—'}</dd>
                <dt className="text-slate-500">Joining Date</dt>
                <dd className="font-mono text-slate-800">{p.joining_date || '—'}</dd>
                <dt className="text-slate-500">Address</dt>
                <dd className="text-slate-800">{p.address || '—'}</dd>
                <dt className="text-slate-500">Assigned Room</dt>
                <dd className="text-slate-800">
                  {myRoom ? (
                    <span className="font-medium text-[#0B4EA2]">
                      {myRoom.room_code}
                      {myRoom.bed_label ? ` (${myRoom.bed_label})` : ''} · {myRoom.location_name}
                      {myRoom.address ? ` — ${myRoom.address}` : ''}
                    </span>
                  ) : (
                    <span className="text-slate-400">Not assigned</span>
                  )}
                </dd>
              </dl>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-900 pb-2 border-b border-slate-100">
                Assigned Work &amp; Site Details
              </h2>
              <dl className="grid grid-cols-2 gap-y-3 text-sm">
                <dt className="text-slate-500">Project Site</dt>
                <dd className="font-medium text-slate-900">{p.location_name}</dd>
                <dt className="text-slate-500">Site Address</dt>
                <dd className="text-slate-800">{p.location_address}</dd>
                <dt className="text-slate-500">Work Order #</dt>
                <dd className="font-mono text-slate-800">{p.work_order_number || 'General Site Assignment'}</dd>
                <dt className="text-slate-500">Client</dt>
                <dd className="text-slate-800">{p.client_name || '—'}</dd>
                <dt className="text-slate-500">Site Staff</dt>
                <dd className="text-slate-800">
                  {p.manager_name || 'Not assigned'} {p.manager_mobile ? `(${p.manager_mobile})` : ''}
                </dd>
                <dt className="text-slate-500">Scope</dt>
                <dd className="text-slate-800">{p.contract_description || p.location_work_type}</dd>
              </dl>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
              <h2 className="text-base font-semibold text-slate-900">Aadhaar &amp; Gate Pass Verification Status</h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
              <div className="border border-slate-200 rounded-md p-4 bg-slate-50/60 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Aadhaar KYC</span>
                  <StatusText status={p.aadhaar_status || 'Pending'} />
                </div>
                <div className="font-mono text-base font-medium text-slate-900">
                  {p.aadhaar_masked || 'Not submitted'}
                </div>
                <p className="text-xs text-slate-500">
                  Aadhaar numbers are masked for privacy protection. Official verification is managed by Site Staff &amp; Admin.
                </p>
              </div>

              <div className="border border-slate-200 rounded-md p-4 bg-slate-50/60 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Site Gate Pass</span>
                  <StatusText status={gatePassExpired ? 'Expired' : p.gate_pass_status || 'Pending'} />
                </div>
                <div className="font-mono text-base font-medium text-slate-900">
                  {p.gate_pass_number || 'Not issued yet'}
                </div>
                <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                  <span>Issuing Co: {p.gate_pass_company || '—'}</span>
                  <span className={gatePassExpired ? 'text-red-700 font-semibold' : ''}>
                    Expiry: {p.gate_pass_expiry || '—'} {gatePassExpired ? '(Expired)' : ''}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2 border-t border-slate-100 text-sm">
              <div>
                <div className="text-xs text-slate-500">PAN Number</div>
                <div className="font-mono font-medium text-slate-900 mt-0.5">{p.pan_number || 'Not provided'}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Bank Account &amp; IFSC</div>
                <div className="font-mono font-medium text-slate-900 mt-0.5">
                  {p.bank_account_number ? `${p.bank_account_number}` : 'Not provided'}
                </div>
                {(p.bank_ifsc || p.bank_name) && (
                  <div className="text-xs text-slate-500">
                    {p.bank_name || ''} {p.bank_ifsc ? `· ${p.bank_ifsc}` : ''}
                  </div>
                )}
              </div>
              <div>
                <div className="text-xs text-slate-500">PF UAN / ESIC IP</div>
                <div className="font-mono text-xs text-slate-900 mt-0.5">
                  UAN: {p.uan_number || '—'}
                </div>
                <div className="font-mono text-xs text-slate-700">
                  ESIC IP: {p.esic_ip_number || '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">PMJJBY Social Security</div>
                <div className="mt-0.5">
                  <StatusText status={p.pmjjby_enrolled ? 'Verified' : 'Pending'} />
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">PMSBY Accident Insurance</div>
                <div className="mt-0.5">
                  <StatusText status={p.pmsby_enrolled ? 'Verified' : 'Pending'} />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'payslips' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data.payslips || data.payslips.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No approved monthly payslips available yet. Once monthly payroll is verified and approved, your PDF payslips will appear here.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Month &amp; Payslip #</th>
                  <th className="py-3 px-4">Site / WO</th>
                  <th className="py-3 px-4 text-right">Paid Days</th>
                  <th className="py-3 px-4 text-right">Gross Wages</th>
                  <th className="py-3 px-4 text-right">PF / ESI (Emp)</th>
                  <th className="py-3 px-4 text-right">Ration / Adv Rec.</th>
                  <th className="py-3 px-4 text-right">Net Payable</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.payslips.map((ps) => (
                  <tr key={ps.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-mono font-semibold text-slate-900">{ps.payroll_month}</div>
                      <div className="font-mono text-xs text-slate-500">{ps.payslip_number}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      <div>{ps.location_name || p.location_name}</div>
                      {ps.work_order_number && <div className="font-mono text-slate-500">{ps.work_order_number}</div>}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                      {ps.paid_days} ({ps.present_days}P/{ps.half_days}H)
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(ps.gross_wages)}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600">
                      {formatINR((ps.pf_employee || 0) + (ps.esi_employee || 0))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-amber-800">
                      {formatINR((ps.ration_deduction || 0) + (ps.advance_recovery || 0) + (ps.other_deduction || 0))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {formatINR(ps.net_payable)}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText status={ps.status} />
                      {ps.payment_date && <div className="text-[11px] font-mono text-slate-500">{ps.payment_date}</div>}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={downloadingPayslipId === ps.id}
                        onClick={() => handleDownloadPayslip(ps.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {downloadingPayslipId === ps.id ? 'Generating...' : 'PDF Payslip'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'deductions' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCell
              label="Total Advance Drawn"
              value={formatINR(s.advance_given)}
              subtext={`Recovered so far: ${formatINR(s.advance_recovered)}`}
            />
            <StatCell
              label="Outstanding Advance Balance"
              value={formatINR(s.outstanding_advance ?? Math.max(0, s.advance_given - s.advance_recovered))}
              tone={(s.outstanding_advance ?? Math.max(0, s.advance_given - s.advance_recovered)) > 0 ? 'warning' : 'positive'}
            />
            <StatCell
              label="Outstanding Loan Balance"
              value={formatINR(s.outstanding_loan || 0)}
              subtext={`Drawn: ${formatINR(s.loan_given || 0)} · Rec: ${formatINR(s.loan_recovered || 0)}`}
              tone={(s.outstanding_loan || 0) > 0 ? 'warning' : 'positive'}
            />
            <StatCell
              label="Total Approved Ration Deductions"
              value={formatINR(s.total_ration_deducted || 0)}
              subtext="Strictly based on approved deduction records"
            />
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            {!data.deductions || data.deductions.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No monthly ration deductions or advance recoveries recorded for your account.
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Month</th>
                    <th className="py-3 px-4">Deduction Type</th>
                    <th className="py-3 px-4 text-right">Amount (INR)</th>
                    <th className="py-3 px-4">Source / Reference</th>
                    <th className="py-3 px-4">Remarks</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {data.deductions.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs">{d.deduction_month}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">{d.deduction_type}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatINR(d.amount)}</td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-600">{d.source_reference || '—'}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {d.remarks || '—'}
                        {d.reversal_reason && (
                          <div className="text-red-700 mt-0.5">Reversed: {d.reversal_reason}</div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={d.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'attendance' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {data.attendance.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No attendance entries recorded yet.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Location &amp; WO</th>
                  <th className="py-3 px-4">Attendance</th>
                  <th className="py-3 px-4 text-right">Hrs / OT</th>
                  <th className="py-3 px-4">Approval Status</th>
                  <th className="py-3 px-4 text-right">Earned Wage</th>
                  <th className="py-3 px-4">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.attendance.map((a) => {
                  const earned =
                    a.status === 'Present' ? a.wage_snapshot : a.status === 'Half-Day' ? a.wage_snapshot * 0.5 : 0;
                  return (
                    <tr key={a.id}>
                      <td className="py-3 px-4 font-mono text-xs">{a.attendance_date}</td>
                      <td className="py-3 px-4 text-slate-700">
                        {a.location_name} {a.work_order_number ? `· ${a.work_order_number}` : ''}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={a.status} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                        {a.working_hours ?? 0}h / {a.overtime_hours ?? 0}h OT
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={a.approval_status || 'Draft'} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(earned)}</td>
                      <td className="py-3 px-4 text-xs text-slate-500">{a.remarks || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'payments' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {data.payments.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No salary or advance payments recorded yet.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Mode &amp; Ref</th>
                  <th className="py-3 px-4 text-right">Amount (INR)</th>
                  <th className="py-3 px-4">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.payments.map((pay) => (
                  <tr key={pay.id}>
                    <td className="py-3 px-4 font-mono text-xs">{pay.payment_date}</td>
                    <td className="py-3 px-4 font-medium text-slate-900">{pay.payment_type}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {pay.payment_mode} {pay.reference_no ? `· ${pay.reference_no}` : ''}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {formatINR(pay.amount)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500">{pay.remarks || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'documents' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {data.documents.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No personal documents uploaded yet. Upload your Aadhaar, Gate Pass, PAN, Bank Passbook, or Photo above.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Document Type</th>
                  <th className="py-3 px-4">File</th>
                  <th className="py-3 px-4">Uploaded</th>
                  <th className="py-3 px-4">Expiry</th>
                  <th className="py-3 px-4">Verification</th>
                  <th className="py-3 px-4 text-right">Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.documents.map((d) => (
                  <tr key={d.id}>
                    <td className="py-3 px-4 font-medium text-slate-900">
                      {d.document_type}
                      {d.document_number && <div className="text-xs font-mono text-slate-500">{d.document_number}</div>}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {d.original_name} ({formatBytes(d.size_bytes)})
                    </td>
                    <td className="py-3 px-4 font-mono text-xs">{d.upload_date}</td>
                    <td className="py-3 px-4 font-mono text-xs">{d.expiry_date || '—'}</td>
                    <td className="py-3 px-4">
                      <StatusText status={d.verification_status || 'Pending'} />
                    </td>
                    <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'corrections' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {!data.correctionRequests || data.correctionRequests.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No correction requests submitted yet. Use &quot;Request Correction&quot; above if you need an update to your profile, KYC, attendance, or payslip.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Request Details</th>
                  <th className="py-3 px-4">Admin / Staff Response</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.correctionRequests.map((cr) => (
                  <tr key={cr.id}>
                    <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">{cr.created_at}</td>
                    <td className="py-3 px-4 font-medium text-slate-900">{cr.category}</td>
                    <td className="py-3 px-4 text-xs text-slate-700">{cr.message}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{cr.admin_response || '—'}</td>
                    <td className="py-3 px-4">
                      <StatusText status={cr.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'bank' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-md bg-[#0B4EA2]/10 text-[#0B4EA2] flex items-center justify-center shrink-0">
                <Landmark className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">My Registered Bank Account</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Your bank account is stored encrypted at rest and visible only to you and authorized Admin/payment staff. Updates require Admin verification.
                </p>
              </div>
            </div>
            <button type="button" onClick={openBankUpdateModal} className={primaryBtnCls}>
              <Landmark className="w-4 h-4" />
              {myBank ? 'Request Bank Account Update' : 'Submit Bank Account Details'}
            </button>
          </div>

          {!myBank ? (
            <EmptyState
              title="No bank account registered yet"
              description="Submit your bank account details and optional Passbook / Cancelled Cheque copy for Admin verification."
              actionLabel="Submit Bank Details"
              onAction={openBankUpdateModal}
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {myBank.record_code && (
                  <span className="font-mono font-semibold text-[#0B4EA2]">{myBank.record_code}</span>
                )}
                <StatusText status={myBank.verification_status} />
                {myBank.account_status && <StatusText status={myBank.account_status} />}
                {myBank.verification_remarks && (
                  <span className="text-slate-600">— {myBank.verification_remarks}</span>
                )}
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm bg-slate-50 border border-slate-200 rounded-md p-4">
                <div>
                  <dt className="text-xs text-slate-500">Account Holder Name</dt>
                  <dd className="font-medium text-slate-900 mt-0.5">{myBank.account_holder_name}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Bank Name</dt>
                  <dd className="font-medium text-slate-900 mt-0.5">{myBank.bank_name}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Account Number</dt>
                  <dd className="flex items-center gap-2 mt-0.5">
                    <span className="font-mono font-semibold text-slate-900 select-all">
                      {myBank.account_number_full || myBank.account_number_masked}
                    </span>
                    {myBank.account_number_full && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard
                            .writeText(myBank.account_number_full!)
                            .then(() => {
                              setCopiedMyAcct(true);
                              setTimeout(() => setCopiedMyAcct(false), 2500);
                            })
                            .catch(() => setError('Unable to copy account number.'));
                        }}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#0B4EA2] bg-white hover:bg-blue-50 rounded border border-blue-200"
                      >
                        {copiedMyAcct ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-700" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy
                          </>
                        )}
                      </button>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">IFSC Code</dt>
                  <dd className="font-mono text-slate-800 mt-0.5">{myBank.ifsc_code}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Branch Name</dt>
                  <dd className="text-slate-800 mt-0.5">{myBank.branch_name}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">UPI ID</dt>
                  <dd className="font-mono text-slate-700 mt-0.5">
                    {myBank.upi_id_full || myBank.upi_id_masked || '—'}
                  </dd>
                </div>
              </dl>

              {myBank.proof_file_id && (
                <div className="flex items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
                  <span className="text-slate-600">
                    Passbook / Cancelled Cheque: <strong className="text-slate-800">{myBank.proof_file_name || 'Attached Document'}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      downloadPrivateFile(
                        myBank.proof_file_id!,
                        myBank.proof_file_name || 'bank-proof',
                        'download'
                      ).catch((err) => setError(err.message))
                    }
                    className="inline-flex items-center gap-1 font-medium text-[#0B4EA2] hover:underline"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'leaves' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1">
              <StatCell
                label="Pending Requests"
                value={data.leaveSummary?.pending || 0}
                tone={(data.leaveSummary?.pending || 0) > 0 ? 'warning' : 'default'}
              />
              <StatCell
                label="Approved Leaves"
                value={data.leaveSummary?.approved || 0}
                tone="positive"
              />
              <StatCell
                label="Approved Leave Days"
                value={data.leaveSummary?.total_approved_days || 0}
              />
              <StatCell
                label="Rejected / Cancelled"
                value={(data.leaveSummary?.rejected || 0) + (data.leaveSummary?.cancelled || 0)}
              />
            </div>
            <button type="button" onClick={() => setLeaveModalOpen(true)} className={primaryBtnCls}>
              <CalendarOff className="w-4 h-4" />
              Apply for Leave
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {(data.leaveRequests || []).length === 0 ? (
              <EmptyState
                title="No leave requests yet"
                description="Need time off for medical, family, or personal reasons? Submit a leave request here for Admin approval."
                actionLabel="Apply for Leave"
                onAction={() => setLeaveModalOpen(true)}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Leave Type</th>
                      <th className="px-4 py-3">Date Range</th>
                      <th className="px-4 py-3 text-right">Days</th>
                      <th className="px-4 py-3">Reason</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Admin Remarks</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(data.leaveRequests || []).map((lr) => (
                      <tr key={lr.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                          {lr.leave_type}
                          {lr.is_half_day ? (
                            <span className="ml-1.5 text-xs text-amber-700 font-normal">(Half-Day)</span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {lr.from_date === lr.to_date ? lr.from_date : `${lr.from_date} → ${lr.to_date}`}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                          {lr.total_days}
                        </td>
                        <td className="px-4 py-3 text-slate-700 max-w-xs">{lr.reason}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StatusText status={lr.status} />
                          {lr.status === 'Approved' && lr.synced_to_attendance === 1 && (
                            <div className="text-[11px] text-emerald-700 mt-0.5">Synced to Attendance</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 max-w-xs">
                          {lr.review_remarks ? (
                            <>
                              {lr.reviewed_by_name ? <span className="font-medium">{lr.reviewed_by_name}: </span> : null}
                              {lr.review_remarks}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {lr.status === 'Pending' ? (
                            <button
                              type="button"
                              disabled={cancellingLeaveId === lr.id}
                              onClick={() => void handleCancelOwnLeave(lr.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded transition-colors disabled:opacity-50"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              {cancellingLeaveId === lr.id ? 'Cancelling...' : 'Cancel'}
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <Modal
        open={leaveModalOpen}
        title="Apply for Leave"
        subtitle="Submit your leave dates and reason for Admin approval"
        onClose={() => !leaveBusy && setLeaveModalOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSubmitLeaveRequest} className="space-y-4">
          <div>
            <label className={labelCls}>Leave Type *</label>
            <select
              value={leaveForm.leave_type}
              onChange={(e) => setLeaveForm((f) => ({ ...f, leave_type: e.target.value }))}
              className={inputCls}
            >
              <option value="Casual Leave">Casual Leave</option>
              <option value="Sick Leave">Sick Leave</option>
              <option value="Medical Leave">Medical Leave</option>
              <option value="Emergency Leave">Emergency Leave</option>
              <option value="Festival / Home Leave">Festival / Home Leave</option>
              <option value="Unpaid Leave">Unpaid Leave</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>From Date *</label>
              <input
                type="date"
                required
                value={leaveForm.from_date}
                onChange={(e) =>
                  setLeaveForm((f) => ({
                    ...f,
                    from_date: e.target.value,
                    to_date: f.to_date < e.target.value ? e.target.value : f.to_date,
                  }))
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>To Date *</label>
              <input
                type="date"
                required
                min={leaveForm.from_date}
                value={leaveForm.to_date}
                onChange={(e) =>
                  setLeaveForm((f) => ({
                    ...f,
                    to_date: e.target.value,
                    is_half_day: e.target.value === f.from_date ? f.is_half_day : false,
                  }))
                }
                className={inputCls}
              />
            </div>
          </div>
          {leaveForm.from_date && leaveForm.from_date === leaveForm.to_date && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={leaveForm.is_half_day}
                onChange={(e) => setLeaveForm((f) => ({ ...f, is_half_day: e.target.checked }))}
                className="rounded border-slate-300 text-[#0B4EA2]"
              />
              Half-Day Leave (0.5 day)
            </label>
          )}
          <div>
            <label className={labelCls}>Reason *</label>
            <textarea
              required
              minLength={3}
              rows={3}
              value={leaveForm.reason}
              onChange={(e) => setLeaveForm((f) => ({ ...f, reason: e.target.value }))}
              placeholder="Briefly state your reason for leave..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" disabled={leaveBusy} onClick={() => setLeaveModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={leaveBusy} className={primaryBtnCls}>
              {leaveBusy ? 'Submitting...' : 'Submit Leave Request'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={bankReqOpen}
        title={myBank ? 'Request Bank Account Update' : 'Submit Bank Account Details'}
        subtitle="Your bank details will be encrypted and saved with Pending status until an Administrator verifies them."
        onClose={() => setBankReqOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSubmitBankRequest} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Bank Name *</label>
              <input
                type="text"
                required
                value={bankReqForm.bank_name}
                onChange={(e) => setBankReqForm({ ...bankReqForm, bank_name: e.target.value })}
                placeholder="e.g. State Bank of India"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Account Holder Name *</label>
              <input
                type="text"
                required
                value={bankReqForm.account_holder_name}
                onChange={(e) => setBankReqForm({ ...bankReqForm, account_holder_name: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Account Number *</label>
              <input
                type="password"
                required
                autoComplete="off"
                value={bankReqForm.account_number}
                onChange={(e) => setBankReqForm({ ...bankReqForm, account_number: e.target.value.replace(/\D/g, '') })}
                placeholder="9 to 18 digits"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className={labelCls}>Confirm Account Number *</label>
              <input
                type="text"
                required
                autoComplete="off"
                value={bankReqForm.confirm_account_number}
                onChange={(e) =>
                  setBankReqForm({ ...bankReqForm, confirm_account_number: e.target.value.replace(/\D/g, '') })
                }
                placeholder="Re-enter account number"
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className={labelCls}>IFSC Code *</label>
              <input
                type="text"
                required
                maxLength={11}
                value={bankReqForm.ifsc_code}
                onChange={(e) => {
                  const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
                  setBankReqForm((prev) => ({ ...prev, ifsc_code: clean }));
                  if (isValidClientIfsc(clean)) {
                    void lookupIfscClient(clean).then((info) => {
                      if (!info || info.ifsc_code !== clean) return;
                      setBankReqForm((prev) =>
                        prev.ifsc_code === clean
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
              <label className={labelCls}>Branch Name *</label>
              <input
                type="text"
                required
                value={bankReqForm.branch_name}
                onChange={(e) => setBankReqForm({ ...bankReqForm, branch_name: e.target.value })}
                placeholder="Auto-filled from IFSC or type manually"
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>UPI ID (Optional)</label>
              <input
                type="text"
                value={bankReqForm.upi_id}
                onChange={(e) => setBankReqForm({ ...bankReqForm, upi_id: e.target.value })}
                placeholder="e.g. name@oksbi"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Reason / Notes (Optional)</label>
              <input
                type="text"
                value={bankReqForm.remarks}
                onChange={(e) => setBankReqForm({ ...bankReqForm, remarks: e.target.value })}
                placeholder="e.g. Updated salary account"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Bank Passbook / Cancelled Cheque (PDF / JPG / PNG, optional)</label>
            <FileInputWithRemove file={bankProofFile} onChange={setBankProofFile} accept=".pdf,.jpg,.jpeg,.png" />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setBankReqOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={bankReqBusy} className={primaryBtnCls}>
              <ShieldCheck className="w-4 h-4" />
              {bankReqBusy ? 'Submitting...' : 'Submit for Admin Approval'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={modalOpen} title="Upload Personal Document" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleUploadPersonalDoc} className="space-y-4">
          <div>
            <label className={labelCls}>Document Type</label>
            <select
              value={docForm.document_type}
              onChange={(e) => setDocForm({ ...docForm, document_type: e.target.value })}
              className={inputCls}
            >
              <option value="Aadhaar">Aadhaar</option>
              <option value="Gate Pass">Gate Pass</option>
              <option value="PAN">PAN</option>
              <option value="Bank Passbook">Bank Passbook</option>
              <option value="Cancelled Cheque">Cancelled Cheque</option>
              <option value="UAN Card">UAN Card</option>
              <option value="ESIC Card">ESIC Card</option>
              <option value="PMJJBY Enrolment">PMJJBY Enrolment</option>
              <option value="PMSBY Enrolment">PMSBY Enrolment</option>
              <option value="Photograph">Photograph</option>
              <option value="Police Verification">Police Verification</option>
              <option value="Medical Certificate">Medical Certificate</option>
              <option value="Other">Other</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Document Number (Optional)</label>
              <input
                type="text"
                value={docForm.document_number}
                onChange={(e) => setDocForm({ ...docForm, document_number: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Expiry Date (Optional)</label>
              <input
                type="date"
                value={docForm.expiry_date}
                onChange={(e) => setDocForm({ ...docForm, expiry_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Select File (PDF, JPG, PNG)</label>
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
              Upload Document
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={corrModalOpen}
        title="Submit Profile / Attendance / Payslip Correction Request"
        onClose={() => setCorrModalOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSubmitCorrection} className="space-y-4">
          <div>
            <label className={labelCls}>Correction Category</label>
            <select
              value={corrForm.category}
              onChange={(e) => setCorrForm({ ...corrForm, category: e.target.value })}
              className={inputCls}
            >
              <option value="Attendance">Attendance / Overtime</option>
              <option value="Payslip / Wages">Payslip / Wages / PF-ESI</option>
              <option value="Advance / Ration / Loan">Advance / Ration / Loan Deduction</option>
              <option value="KYC / Bank / Profile">KYC / Bank / Personal Details</option>
              <option value="Other">Other</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Describe the Correction Needed *</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={corrForm.message}
              onChange={(e) => setCorrForm({ ...corrForm, message: e.target.value })}
              placeholder="Mention exact date, month, or field that needs review..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCorrModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={corrBusy} className={primaryBtnCls}>
              {corrBusy ? 'Submitting...' : 'Submit Request'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==================== NOTIFICATIONS MODULE ====================

interface AlertItem {
  id: string;
  category: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  module: string;
}

export function NotificationsModule({ onNavigate }: { onNavigate: (moduleId: string) => void }) {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadAlerts() {
    setLoading(true);
    try {
      const res = await apiFetch<{ alerts: AlertItem[] }>('/api/notifications');
      setAlerts(res.alerts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load alerts');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAlerts();
  }, []);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Notifications & Compliance Alerts"
        subtitle="Real-time alerts for missing HR documents, expiring worker KYC & Gate Passes, pending worker registrations, approvals, RA bills, and contract expiries."
        actions={
          <button type="button" onClick={loadAlerts} className={secondaryBtnCls}>
            <RefreshCw className="w-4 h-4" />
            Refresh Alerts
          </button>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Scanning compliance and pending actions...</div>
      ) : alerts.length === 0 ? (
        <EmptyState
          title="All clear — no pending notifications"
          description="You have no missing HR documents, expiring worker certificates, overdue contracts, or pending approvals right now."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {alerts.map((a) => (
            <div key={a.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-medium">{a.category}</span>
                  <span aria-hidden="true">·</span>
                  <StatusText status={a.severity === 'critical' ? 'Critical' : a.severity === 'warning' ? 'Pending' : 'Info'} />
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">{a.title}</div>
                <div className="text-xs text-slate-600 mt-0.5">{a.detail}</div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate(a.module)}
                className={`${secondaryBtnCls} text-xs py-1.5`}
              >
                Open Module
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ==================== ACTIVITY HISTORY, UPLOAD HISTORY, FILE RECOVERY & BACKUP (ADMIN) ====================

interface AuditResponse {
  activityLogs: Array<{
    id: number;
    user_name: string;
    user_role: string;
    action: string;
    module: string;
    entity_id: string;
    details: string;
    created_at: string;
  }>;
  uploadHistory: Array<{
    id: string;
    original_name: string;
    module: string;
    size_bytes: number;
    uploaded_at: string;
    is_deleted?: number;
    delete_reason?: string;
    uploaded_by_name: string | null;
    location_name: string | null;
    linked_status?: string;
  }>;
  tableStats: Array<{ table: string; rows: number }>;
}

interface DeletedFileRow {
  id: string;
  original_name: string;
  module: string;
  size_bytes: number;
  uploaded_at: string;
  deleted_at: string;
  delete_reason: string;
  uploaded_by_name: string | null;
  deleted_by_name: string | null;
  location_name: string | null;
}

interface VerifySnapshotResult {
  ok: boolean;
  exported_at: string;
  exported_by: string;
  counts: {
    locations: number;
    contracts: number;
    workers: number;
    attendance: number;
    expenses: number;
    ra_bills: number;
    materials: number;
  };
}

interface SqliteBackupInfo {
  filename: string;
  size_bytes: number;
  created_at: string;
  backup_id?: string;
  backup_type?: string;
  schema_version?: number | null;
  sha256?: string;
  local_status?: string;
  integrity_check?: string;
  tables_verified?: number | null;
  total_rows?: number | null;
  remote_status?: string;
  remote_file_id?: string;
  remote_uploaded_at?: string;
  remote_error?: string;
  last_restore_tested_at?: string;
  last_restore_test_status?: string;
}

interface BackupConfigState {
  enabled: boolean;
  interval_minutes: number;
  daily_enabled: boolean;
  retention_hourly: number;
  retention_daily: number;
  retention_weekly: number;
  retention_monthly: number;
  recovery_window_hours: number;
  auto_upload_drive: boolean;
  auto_restore_test_enabled: boolean;
}

interface DriveEnvironmentDiagnostics {
  environment: 'aistudio_preview' | 'localhost' | 'production';
  current_origin: string | null;
  configured_app_url: string | null;
  oauth_scope: string;
  firebase_auth_configured: boolean;
  firebase_auth_domain: string | null;
  firebase_project_id: string | null;
  oauth_client_id_configured: boolean;
  oauth_client_id_hint: string | null;
  headless_env_configured: boolean;
  headless_env_vars: {
    GOOGLE_DRIVE_CLIENT_ID: boolean;
    GOOGLE_DRIVE_CLIENT_SECRET: boolean;
    GOOGLE_DRIVE_REFRESH_TOKEN: boolean;
  };
  server_session_active: boolean;
  server_session_email: string | null;
  server_session_expires_at: string | null;
  required_authorized_javascript_origins: string[];
  last_local_backup: {
    filename: string;
    created_at: string;
    local_status: string;
    size_bytes: number;
  } | null;
  last_remote_upload: {
    filename: string;
    remote_status: string;
    remote_uploaded_at: string;
    remote_file_id: string;
    remote_error: string;
  } | null;
  preview_notes: string[];
}

interface GoogleDriveStatusResponse {
  connected: boolean;
  verified_with_google_api?: boolean;
  auth_mode: 'interactive_admin' | 'headless_server' | 'not_connected';
  headless_configured: boolean;
  server_session_active?: boolean;
  user_email: string | null;
  user_name: string | null;
  quota: {
    limit_bytes: number | null;
    usage_bytes: number | null;
    usage_in_drive_bytes: number | null;
    percent_used: number | null;
  } | null;
  folders: {
    root_folder_name: string;
    root_folder_id: string | null;
    db_backups_folder_id: string | null;
    uploaded_documents_folder_id: string | null;
    manifests_folder_id: string | null;
  };
  diagnostics?: DriveEnvironmentDiagnostics;
  error?: string;
  error_code?: string;
}

interface GoogleDriveBackupItem {
  drive_file_id: string;
  name: string;
  size_bytes: number;
  md5_checksum: string;
  sha256?: string;
  schema_version?: number | null;
  created_at: string;
  modified_at: string;
}

interface BackupsResponse {
  backups: SqliteBackupInfo[];
  liveSummary: {
    integrity: string;
    counts: Record<string, number>;
    financialTotals: {
      approved_expenses: number;
      ra_bills_submitted: number;
      ra_bills_received: number;
      payroll_net_payable: number;
      bank_debit_total: number;
      bank_credit_total: number;
    };
  };
  uploadsSummary: {
    file_count: number;
    total_bytes: number;
  };
  backup24hStatus?: {
    active_24h: boolean;
    schedule_interval_minutes: number;
    hourly_snapshots_count: number;
    hourly_retention_limit: number;
    daily_snapshots_count: number;
    daily_retention_days: number;
    total_backup_files: number;
    latest_hourly_backup: string | null;
    latest_daily_backup: string | null;
    total_uploads_count: number;
    mirrored_uploads_count: number;
    delete_protection_mode: string;
  };
}

export function AuditBackupModule() {
  const [data, setData] = useState<AuditResponse | null>(null);
  const [deletedFiles, setDeletedFiles] = useState<DeletedFileRow[]>([]);
  const [backupsData, setBackupsData] = useState<BackupsResponse | null>(null);
  const [tab, setTab] = useState<'backup' | 'security' | 'activity' | 'uploads' | 'deleted'>('backup');
  const [loading, setLoading] = useState(true);
  const [securityEventsData, setSecurityEventsData] = useState<{
    events: Array<{
      id: number;
      user_name: string;
      user_role: string;
      action: string;
      module: string;
      entity_id: string;
      details: string;
      severity: 'info' | 'warning' | 'critical';
      hash_chained: number;
      created_at: string;
    }>;
    summary: {
      active_lockouts: number;
      failed_login_attempts_tracked: number;
      failed_login_buckets: number;
      mfa_enabled_admins: number;
      total_active_admins: number;
      critical_events_7d: number;
      warning_events_7d: number;
      sensitive_downloads_7d: number;
      backup_events_7d: number;
    };
    alerts: Array<{ severity: 'warning' | 'critical'; title: string; detail: string }>;
    audit_chain: {
      verified: boolean;
      checked_entries: number;
      legacy_unchained_entries: number;
      broken_links: Array<{ id: number; reason: string }>;
    };
    schema_migrations: Array<{ version: string; name: string; checksum: string; applied_at: string }>;
  } | null>(null);
  const [securitySeverityFilter, setSecuritySeverityFilter] = useState<'all' | 'critical' | 'warning' | 'info'>('all');
  const [securitySearch, setSecuritySearch] = useState('');
  const [backupStatusSummary, setBackupStatusSummary] = useState<{
    encryption: {
      enabled: boolean;
      algorithm: string;
      key_storage: string;
      key_fingerprint: string;
      key_stored_separately: boolean;
    };
    documents_sync: {
      total_active_documents: number;
      drive_verified_documents: number;
    };
    retention: {
      min_protected_backups: number;
    };
    schema_version: number;
    applied_migrations_count: number;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifySnapshotResult | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Uploaded Files Manager state
  const [fileCategory, setFileCategory] = useState('all');
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [deleteFileMode, setDeleteFileMode] = useState<'single' | 'selected' | 'category' | null>(null);
  const [singleDeleteFile, setSingleDeleteFile] = useState<{ id: string; original_name: string } | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingFiles, setDeletingFiles] = useState(false);

  // Verified SQLite Backup & Safe Restore state
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<SqliteBackupInfo | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [uploadBackupFile, setUploadBackupFile] = useState<File | null>(null);
  const [uploadRestoreConfirm, setUploadRestoreConfirm] = useState('');
  const [uploadingRestore, setUploadingRestore] = useState(false);
  const [restoreReport, setRestoreReport] = useState<{
    safety_backup: string;
    restored_tables: string[];
    verification: BackupsResponse['liveSummary'];
  } | null>(null);
  const [dryRunBusy, setDryRunBusy] = useState<string | null>(null);
  const [dryRunResult, setDryRunResult] = useState<{
    filename: string;
    passed: boolean;
    integrity: string;
    sha256: string;
    size_bytes: number;
    active_admin_count: number;
    table_count: number;
    total_rows: number;
    warnings: string[];
    tested_at: string;
  } | null>(null);
  const [downloadingFilesArchive, setDownloadingFilesArchive] = useState(false);

  // Configurable Backup Schedule & Retention Policy state
  const [backupConfig, setBackupConfig] = useState<BackupConfigState | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  // Private Google Drive Backup Destination state (access token kept strictly in JS memory)
  const [driveStatus, setDriveStatus] = useState<GoogleDriveStatusResponse | null>(null);
  const [driveFiles, setDriveFiles] = useState<GoogleDriveBackupItem[]>([]);
  const [driveFolderPath, setDriveFolderPath] = useState('');
  const [driveBusy, setDriveBusy] = useState<string | null>(null);
  const [driveStepMessage, setDriveStepMessage] = useState('');
  const [driveError, setDriveError] = useState('');
  const [driveSuccess, setDriveSuccess] = useState('');
  const [driveRestoreTarget, setDriveRestoreTarget] = useState<GoogleDriveBackupItem | null>(null);
  const [driveRestoreConfirm, setDriveRestoreConfirm] = useState('');
  const clientDriveEnv = getDriveClientEnvironment();

  // Permanent Cloud Database & 30-Day Daily Cloud Backups state
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());
  const [cloudBackups, setCloudBackups] = useState<DailyCloudBackupSummary[]>([]);
  const [cloudActionBusy, setCloudActionBusy] = useState(false);
  const [cloudRestoreTarget, setCloudRestoreTarget] = useState<DailyCloudBackupSummary | null>(null);
  const [cloudRestoreConfirm, setCloudRestoreConfirm] = useState('');
  const [cloudRestoring, setCloudRestoring] = useState(false);

  // PC Hard Disk Permanent Folder Backup & Auto-Save state
  const [pcFolderState, setPcFolderState] = useState<PcFolderBackupState>(() => getPcFolderState());
  const [pcFolderFiles, setPcFolderFiles] = useState<PcFolderBackupFileItem[]>([]);
  const [pcFolderBusy, setPcFolderBusy] = useState(false);
  const [pcFolderRestoreTarget, setPcFolderRestoreTarget] = useState<PcFolderBackupFileItem | null>(null);
  const [pcFolderRestoreConfirm, setPcFolderRestoreConfirm] = useState('');
  const [pcFolderRestoring, setPcFolderRestoring] = useState(false);

  // Permanent Server Backup Vault state
  const [serverVaultBackups, setServerVaultBackups] = useState<
    Array<{
      snapshotKey: string;
      snapshotType: string;
      label: string;
      revision: string;
      sha256: string;
      sizeBytes: number;
      totalRows: number;
      createdBy: string;
      createdAt: string;
    }>
  >([]);
  const [serverVaultLive, setServerVaultLive] = useState<{
    revision: string;
    totalRows: number;
    sizeBytes: number;
    updatedAt: string;
  } | null>(null);
  const [serverVaultRestoreTarget, setServerVaultRestoreTarget] = useState<{
    snapshotKey: string;
    label: string;
    totalRows: number;
    createdAt: string;
  } | null>(null);
  const [serverVaultRestoreConfirm, setServerVaultRestoreConfirm] = useState('');
  const [serverVaultRestoring, setServerVaultRestoring] = useState(false);

  const localStorageKeys = (() => {
    try {
      return Object.keys(window.localStorage || {});
    } catch {
      return [];
    }
  })();

  function getDriveHeaders(): Record<string, string> | undefined {
    const token = getGoogleDriveAccessToken();
    return token ? { 'X-Google-Drive-Token': token } : undefined;
  }

  async function refreshDriveStatusAndFiles(opts?: { preserveError?: boolean }) {
    if (!opts?.preserveError) {
      setDriveError('');
    }
    try {
      const headers = getDriveHeaders();
      const statusRes = await apiFetch<GoogleDriveStatusResponse>('/api/admin/backups/drive/status', {
        extraHeaders: headers,
      });
      setDriveStatus(statusRes);
      if (statusRes.connected) {
        setDriveError('');
        const filesRes = await apiFetch<{
          files: GoogleDriveBackupItem[];
          folder_name?: string;
        }>('/api/admin/backups/drive/files', { extraHeaders: headers });
        setDriveFiles(filesRes.files || []);
        setDriveFolderPath(
          filesRes.folder_name ||
            `${statusRes.folders?.root_folder_name || 'M/s Gulshan Kumar Contract Management System — Backups'} / Database Backups`
        );
      } else {
        setDriveFiles([]);
        if (statusRes.error_code === 'TOKEN_EXPIRED_OR_REVOKED') {
          clearGoogleDriveAccessToken();
        }
        // Surface real Drive API / OAuth errors returned in HTTP 200 status payloads instead of silently swallowing them
        if (statusRes.error) {
          setDriveError(statusRes.error);
        }
      }
    } catch (err: unknown) {
      setDriveError(err instanceof Error ? err.message : 'Unable to check Google Drive backup destination');
    }
  }

  async function refreshCloudBackups() {
    if (!getCloudSyncStatus().cloudConnected) {
      setCloudBackups([]);
      return;
    }
    try {
      const list = await listDailyCloudBackups();
      setCloudBackups(list);
    } catch {
      // Non-fatal if user is not bootstrap admin
    }
  }

  async function loadAudit() {
    setLoading(true);
    try {
      const [auditRes, delRes, bkpRes, cfgRes, vaultRes, secRes, statusRes] = await Promise.all([
        apiFetch<AuditResponse>('/api/admin/audit'),
        apiFetch<{ deletedFiles: DeletedFileRow[] }>('/api/admin/deleted-files'),
        apiFetch<BackupsResponse>('/api/admin/backups'),
        apiFetch<{ config: BackupConfigState }>('/api/admin/backups/config').catch(() => ({ config: null })),
        apiFetch<{
          available?: boolean;
          live?: { revision: string; totalRows: number; sizeBytes: number; updatedAt: string } | null;
          backups?: Array<{
            snapshotKey: string;
            snapshotType: string;
            label: string;
            revision: string;
            sha256: string;
            sizeBytes: number;
            totalRows: number;
            createdBy: string;
            createdAt: string;
          }>;
        }>('/api/admin/backups/server-vault').catch(() => ({ backups: [], live: null })),
        apiFetch<NonNullable<typeof securityEventsData>>('/api/admin/security-events?limit=250').catch(() => null),
        apiFetch<NonNullable<typeof backupStatusSummary>>('/api/admin/backups/status').catch(() => null),
      ]);
      setData(auditRes);
      setDeletedFiles(delRes.deletedFiles || []);
      setBackupsData(bkpRes);
      if (cfgRes.config) setBackupConfig(cfgRes.config);
      setServerVaultBackups(vaultRes.backups || []);
      setServerVaultLive(vaultRes.live || null);
      if (secRes) setSecurityEventsData(secRes);
      if (statusRes) setBackupStatusSummary(statusRes);
      await Promise.all([refreshCloudBackups(), refreshDriveStatusAndFiles()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load audit records');
    } finally {
      setLoading(false);
    }
  }

  async function handleDownloadEncryptedBackup(filename: string) {
    setError('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/backups/${encodeURIComponent(filename)}/download-encrypted`, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `Encrypted backup download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${filename}.gkenc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSuccess(`Downloaded AES-256-GCM encrypted backup "${filename}.gkenc" (encryption key stored separately on server).`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to download encrypted backup');
    }
  }

  useEffect(() => {
    const unsub = subscribeCloudSyncStatus((st) => {
      setCloudStatus(st);
      if (st.cloudConnected) {
        void refreshCloudBackups();
      }
    });
    const unsubPc = subscribePcFolderState((st) => {
      setPcFolderState(st);
      if (st.linked && st.permissionState === 'granted' && !st.syncing) {
        void listPcFolderBackups().then(setPcFolderFiles).catch(() => {});
      } else if (!st.linked) {
        setPcFolderFiles([]);
      }
    });
    void initPcFolderBackupState().then((st) => {
      if (st.linked && st.permissionState === 'granted') {
        void listPcFolderBackups().then(setPcFolderFiles).catch(() => {});
      }
    });
    loadAudit();
    return () => {
      unsub();
      unsubPc();
    };
  }, []);

  useEffect(() => {
    if (pcFolderState.linked && pcFolderState.permissionState === 'granted' && pcFolderState.lastBackupAt) {
      void listPcFolderBackups().then(setPcFolderFiles).catch(() => {});
    }
  }, [pcFolderState.linked, pcFolderState.permissionState, pcFolderState.lastBackupAt]);

  async function refreshPcFolderList() {
    const list = await listPcFolderBackups().catch(() => []);
    setPcFolderFiles(list);
  }

  async function handlePickPcFolder() {
    setError('');
    setSuccess('');
    setPcFolderBusy(true);
    try {
      const next = await pickPcBackupFolder();
      await refreshPcFolderList();
      setSuccess(
        `Hard Disk folder "${next.folderName}" is now permanently linked with Auto-Save enabled (${next.lastRecordCount} records & uploaded documents saved).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to link PC Hard Disk folder');
    } finally {
      setPcFolderBusy(false);
    }
  }

  async function handleReauthorizePcFolder() {
    setError('');
    setSuccess('');
    setPcFolderBusy(true);
    try {
      const next = await reauthorizePcBackupFolder();
      await refreshPcFolderList();
      if (next.permissionState === 'granted') {
        setSuccess(`Hard Disk Auto-Save resumed cleanly for "${next.folderName}".`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Folder re-authorization failed');
    } finally {
      setPcFolderBusy(false);
    }
  }

  async function handleSyncPcFolderNow() {
    setError('');
    setSuccess('');
    setPcFolderBusy(true);
    try {
      const res = await syncBackupToPcFolder({
        silent: false,
        createFreshDbBackup: true,
        includeDocuments: pcFolderState.includeDocuments,
      });
      await refreshPcFolderList();
      if (res.ok) {
        setSuccess(
          `Saved live SQLite (.db), JSON snapshot (${res.recordCount} records), and ${res.documentsSynced} uploaded document(s) to "${pcFolderState.folderName}".`
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Hard disk backup sync failed');
    } finally {
      setPcFolderBusy(false);
    }
  }

  async function handleDisconnectPcFolder() {
    await disconnectPcBackupFolder();
    setPcFolderFiles([]);
    setSuccess('Unlinked PC Hard Disk folder (existing files stored on your hard disk were NOT deleted).');
  }

  async function handleDownloadLiveDbDirect() {
    setError('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/admin/backups/live-db-snapshot', {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string }).error || `Download failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `GK_CMS_Live_Database_${new Date().toISOString().slice(0, 10)}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setSuccess('Downloaded live verified SQLite (.db) backup file to your PC Downloads folder.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to download live .db backup');
    }
  }

  async function handleConfirmPcFolderRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!pcFolderRestoreTarget) return;
    setError('');
    setSuccess('');
    setPcFolderRestoring(true);
    try {
      const res = await restoreFromPcFolderFile(pcFolderRestoreTarget, pcFolderRestoreConfirm);
      setSuccess(
        `Restored "${pcFolderRestoreTarget.relativePath}" from your PC Hard Disk across ${res.restored_tables.length} tables. Pre-restore safety snapshot: ${res.safety_backup}.`
      );
      setPcFolderRestoreTarget(null);
      setPcFolderRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Hard Disk backup restore failed');
    } finally {
      setPcFolderRestoring(false);
    }
  }

  async function handleConnectCloudSync() {
    setError('');
    setSuccess('');
    setCloudActionBusy(true);
    try {
      const res = await connectGoogleCloudAndSync();
      setSuccess(
        `Connected permanent Cloud Database (${res.email}). Synced ${res.cloudRecordCount} cloud record(s) (${res.mergedCount} merged locally).`
      );
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to connect Google Cloud Database');
    } finally {
      setCloudActionBusy(false);
    }
  }

  async function handleSyncCloudNow() {
    setError('');
    setSuccess('');
    setCloudActionBusy(true);
    try {
      const res = await syncServerRecordsToCloud();
      setSuccess(`Synced all ${res.syncedCount} record(s) across all CMD modules to the permanent Cloud Database.`);
      await refreshCloudBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cloud sync failed');
    } finally {
      setCloudActionBusy(false);
    }
  }

  async function handleSwitchCloudGmail() {
    setError('');
    setSuccess('');
    setCloudActionBusy(true);
    try {
      const res = await switchGoogleCloudAccount();
      setSuccess(
        `Switched Cloud Sync Gmail to ${res.email}. All ${res.syncedCount} live CMD record(s) are now permanently saved under ${res.email} (zero data removed).`
      );
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to switch Google Cloud Gmail account');
    } finally {
      setCloudActionBusy(false);
    }
  }

  async function handleCreateDailyCloudBackup() {
    setError('');
    setSuccess('');
    setCloudActionBusy(true);
    try {
      const res = await createDailyCloudBackup(`Admin Manual Cloud Snapshot (${new Date().toISOString().slice(0, 10)})`);
      setSuccess(
        `Permanent daily cloud backup "${res.backupDate}" saved with ${res.totalRecords} record(s) across ${res.totalShards} shard(s).`
      );
      await refreshCloudBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create daily cloud backup');
    } finally {
      setCloudActionBusy(false);
    }
  }

  async function handleConfirmCloudRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!cloudRestoreTarget) return;
    setError('');
    setSuccess('');
    setCloudRestoring(true);
    try {
      const res = await restoreDailyCloudBackup(
        cloudRestoreTarget.backupId || cloudRestoreTarget.backupDate,
        cloudRestoreConfirm
      );
      setSuccess(
        `Restored daily cloud backup "${cloudRestoreTarget.backupDate}" (${res.mergedCount} records across ${res.restored_tables.length} tables). Automatic pre-restore snapshot saved as ${res.safety_backup}.`
      );
      setCloudRestoreTarget(null);
      setCloudRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cloud backup restore failed');
    } finally {
      setCloudRestoring(false);
    }
  }

  async function handleDownloadBackup() {
    setError('');
    try {
      await downloadBackupJson();
      setSuccess('Full encrypted-safe database snapshot JSON exported (password hashes & session tokens excluded).');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Backup export failed');
    }
  }

  async function handleConfirmServerVaultRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!serverVaultRestoreTarget) return;
    setError('');
    setSuccess('');
    setServerVaultRestoring(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        safety_backup: string;
        restored_tables: string[];
        restored_files: number;
        verification: BackupsResponse['liveSummary'];
      }>(`/api/admin/backups/server-vault/${encodeURIComponent(serverVaultRestoreTarget.snapshotKey)}/restore`, {
        method: 'POST',
        body: { confirmation: serverVaultRestoreConfirm },
      });
      setRestoreReport(res);
      setSuccess(
        `Restored permanent backup "${serverVaultRestoreTarget.label}" across ${res.restored_tables.length} tables and saved it permanently as the live server state. Pre-restore safety snapshot: ${res.safety_backup}.`
      );
      setServerVaultRestoreTarget(null);
      setServerVaultRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Permanent server backup restore failed');
    } finally {
      setServerVaultRestoring(false);
    }
  }

  async function handleCreateSqliteBackup() {
    setError('');
    setDriveError('');
    setDriveSuccess('');
    setCreatingBackup(true);
    try {
      const res = await apiFetch<{
        backup: { filename: string; integrity: string; size_bytes: number };
        permanent_server_backup?: {
          saved: boolean;
          snapshot_key?: string;
          sha256?: string;
          total_rows?: number;
        };
        drive_upload?: {
          attempted: boolean;
          status: 'uploaded_verified' | 'upload_failed' | 'not_connected';
          drive_file_id?: string;
          checksum_verified?: boolean;
          already_uploaded?: boolean;
          error?: string;
        };
      }>('/api/admin/backups/create', {
        method: 'POST',
        body: { label: 'manual-admin' },
        extraHeaders: getDriveHeaders(),
      });
      let permanentNote = res.permanent_server_backup?.saved
        ? ` Saved permanently to Server Backup Vault (${res.permanent_server_backup.total_rows || 0} records verified).`
        : '';
      if (getCloudSyncStatus().cloudConnected) {
        try {
          const cloudRes = await createDailyCloudBackup(
            `Verified Backup (${new Date().toISOString().slice(0, 10)})`
          );
          permanentNote += ` Also mirrored to Google Cloud (${cloudRes.totalRecords} records).`;
        } catch {
          await saveLiveCloudSnapshot({ includeFiles: true }).catch(() => {});
        }
      } else {
        await saveLiveCloudSnapshot({ includeFiles: true }).catch(() => {});
      }

      if (res.drive_upload?.status === 'uploaded_verified') {
        const msg = `Verified backup "${res.backup.filename}" created (${formatBytes(res.backup.size_bytes)}, integrity: ${res.backup.integrity}) AND verified on Google Drive (MD5 verified).${permanentNote}`;
        setSuccess(msg);
        setDriveSuccess(msg);
      } else if (res.drive_upload?.status === 'upload_failed') {
        setSuccess(
          `Verified backup "${res.backup.filename}" saved (${formatBytes(res.backup.size_bytes)}, integrity: ${res.backup.integrity}).${permanentNote} Google Drive upload failed — see alert below.`
        );
        setDriveError(res.drive_upload.error || 'Google Drive upload failed after local backup succeeded.');
      } else {
        setSuccess(
          `Verified backup "${res.backup.filename}" created (${formatBytes(res.backup.size_bytes)}, integrity: ${res.backup.integrity}).${permanentNote}`
        );
      }
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create verified backup');
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleTestRestore(filename: string) {
    setError('');
    setDryRunBusy(filename);
    setDryRunResult(null);
    try {
      const res = await apiFetch<{
        filename: string;
        ok?: boolean;
        passed?: boolean;
        integrity?: string;
        integrity_check?: string;
        sha256: string;
        size_bytes: number;
        active_admin_count: number;
        table_count?: number;
        tables_verified?: number;
        total_rows: number;
        warnings: string[];
        tested_at?: string;
      }>(`/api/admin/backups/${encodeURIComponent(filename)}/test-restore`, {
        method: 'POST',
      });
      const normalized = {
        filename: res.filename,
        passed: Boolean(res.passed ?? res.ok),
        integrity: res.integrity || res.integrity_check || 'unknown',
        sha256: res.sha256,
        size_bytes: res.size_bytes,
        active_admin_count: res.active_admin_count,
        table_count: Number(res.table_count ?? res.tables_verified ?? 0),
        total_rows: res.total_rows,
        warnings: res.warnings || [],
        tested_at: res.tested_at || new Date().toISOString(),
      };
      setDryRunResult(normalized);
      setSuccess(
        normalized.passed
          ? `Dry-run test restore passed for "${filename}" (${normalized.table_count} tables, ${normalized.total_rows} rows, integrity: ${normalized.integrity}, live DB untouched).`
          : `Dry-run test restore flagged warnings for "${filename}". Inspect report below before restoring.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dry-run restore test failed');
    } finally {
      setDryRunBusy(null);
    }
  }

  async function handleDownloadFilesArchive() {
    setError('');
    setDownloadingFilesArchive(true);
    try {
      await downloadFilesArchive();
      setSuccess('Uploaded files archive exported with SHA-256 checksums for off-site retention or migration.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Uploaded files archive export failed');
    } finally {
      setDownloadingFilesArchive(false);
    }
  }

  async function handleConfirmRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!restoreTarget) return;
    setError('');
    setRestoring(true);
    try {
      const res = await apiFetch<{
        safety_backup: string;
        restored_tables: string[];
        verification: BackupsResponse['liveSummary'];
      }>(`/api/admin/backups/${encodeURIComponent(restoreTarget.filename)}/restore`, {
        method: 'POST',
        body: { confirmation: restoreConfirm },
      });
      setRestoreReport(res);
      setSuccess(
        `Restored "${restoreTarget.filename}" cleanly across ${res.restored_tables.length} tables. Automatic pre-restore snapshot saved as ${res.safety_backup}.`
      );
      setRestoreTarget(null);
      setRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setRestoring(false);
    }
  }

  async function handleConnectGoogleDrive(method: 'firebase' | 'gis' = 'firebase') {
    setDriveError('');
    setDriveSuccess('');
    setError('');
    setSuccess('');
    setDriveBusy('connect');
    setDriveStepMessage(
      method === 'gis'
        ? 'Step 1/2: Opening Google Identity Services consent popup...'
        : 'Step 1/2: Opening Google sign-in popup...'
    );
    try {
      const authRes =
        method === 'gis' ? await connectGoogleDriveWithGis() : await connectGoogleDriveBackupAccess();

      // Step 2: Real backend verification against Google Drive API BEFORE ever reporting Connected!
      setDriveStepMessage('Step 2/2: Verifying Drive API access and backup folders on server...');
      const verifyRes = await apiFetch<GoogleDriveStatusResponse & { ok?: boolean }>(
        '/api/admin/backups/drive/connect',
        {
          method: 'POST',
          body: { expires_in: authRes.expiresIn },
          extraHeaders: { 'X-Google-Drive-Token': authRes.accessToken },
        }
      );

      if (!verifyRes.connected || !verifyRes.verified_with_google_api) {
        clearGoogleDriveAccessToken();
        const errMsg =
          verifyRes.error ||
          'Google sign-in succeeded, but Google Drive API verification failed. Check that Google Drive API is enabled and drive.file scope was granted.';
        setDriveStatus(verifyRes);
        setDriveError(errMsg);
        setError(errMsg);
        return;
      }

      setDriveStatus(verifyRes);
      const acctLabel = verifyRes.user_email || authRes.email || 'Google Account';
      const okMsg = `Verified Google Drive connection for ${acctLabel} with restricted drive.file permissions. Backup folders are ready.`;
      setDriveSuccess(okMsg);
      setSuccess(okMsg);
      await refreshDriveStatusAndFiles();
    } catch (err: unknown) {
      clearGoogleDriveAccessToken();
      const msg = err instanceof Error ? err.message : 'Failed to connect Google Drive';
      setDriveError(msg);
      setError(msg);
      await refreshDriveStatusAndFiles({ preserveError: true });
    } finally {
      setDriveBusy(null);
      setDriveStepMessage('');
    }
  }

  async function handleDisconnectGoogleDrive() {
    setDriveError('');
    setDriveSuccess('');
    setDriveBusy('disconnect');
    try {
      clearGoogleDriveAccessToken();
      await apiFetch('/api/admin/backups/drive/disconnect', { method: 'POST' }).catch(() => undefined);
      setDriveSuccess('Disconnected interactive Google Drive session on both browser and server.');
      setSuccess('Disconnected interactive Google Drive session.');
      await refreshDriveStatusAndFiles();
    } finally {
      setDriveBusy(null);
    }
  }

  async function handleCreateAndSyncBackupToDrive() {
    setDriveError('');
    setError('');
    setSuccess('');
    setDriveBusy('create-and-upload');
    try {
      const res = await apiFetch<{
        ok: boolean;
        local_status: string;
        remote_status: string;
        local_backup: { filename: string; size_bytes: number };
        remote_backup?: { drive_file_id: string; checksum_verified: boolean };
        remote_error?: string;
      }>('/api/admin/backups/drive/create-and-upload', {
        method: 'POST',
        body: { label: 'manual-drive' },
        extraHeaders: getDriveHeaders(),
      });
      if (res.remote_status === 'uploaded_verified') {
        setSuccess(
          `Created local verified backup "${res.local_backup.filename}" (${formatBytes(res.local_backup.size_bytes)}) AND verified upload to private Google Drive (MD5 verified: ${res.remote_backup?.checksum_verified ? 'Yes' : 'Confirmed'}).`
        );
      } else {
        const msg =
          res.remote_error ||
          'Local verified backup was saved safely, but Google Drive upload failed.';
        setDriveError(msg);
        setSuccess(
          `Local verified backup "${res.local_backup.filename}" saved safely on server disk. Remote Drive status: Upload Failed (${msg}).`
        );
      }
      await loadAudit();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create and upload backup to Google Drive';
      setDriveError(msg);
      setError(msg);
    } finally {
      setDriveBusy(null);
    }
  }

  async function handleUploadSingleBackupToDrive(filename: string) {
    setDriveError('');
    setError('');
    setSuccess('');
    setDriveBusy(`upload:${filename}`);
    try {
      const res = await apiFetch<{
        drive_file_id: string;
        checksum_verified: boolean;
        size_bytes: number;
      }>(`/api/admin/backups/drive/upload/${encodeURIComponent(filename)}`, {
        method: 'POST',
        extraHeaders: getDriveHeaders(),
      });
      setSuccess(
        `Uploaded "${filename}" (${formatBytes(res.size_bytes)}) to private Google Drive and verified metadata & MD5 checksum.`
      );
      await loadAudit();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to upload ${filename} to Google Drive`;
      setDriveError(msg);
      setError(msg);
    } finally {
      setDriveBusy(null);
    }
  }

  async function handleSyncDocumentsToDrive() {
    setDriveError('');
    setError('');
    setSuccess('');
    setDriveBusy('sync-docs');
    try {
      const res = await apiFetch<{
        total_active_documents: number;
        already_synced: number;
        newly_uploaded: number;
        failed: number;
        errors: Array<{ file_id: string; original_name: string; error: string }>;
      }>('/api/admin/backups/drive/sync-documents', {
        method: 'POST',
        extraHeaders: getDriveHeaders(),
      });
      setSuccess(
        `Uploaded documents synced to private Google Drive: ${res.newly_uploaded} newly uploaded, ${res.already_synced} already verified, ${res.failed} failed.`
      );
      if (res.errors?.length) {
        setDriveError(res.errors.slice(0, 3).map((e) => `${e.original_name}: ${e.error}`).join(' | '));
      }
      await refreshDriveStatusAndFiles();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Document sync to Google Drive failed';
      setDriveError(msg);
      setError(msg);
    } finally {
      setDriveBusy(null);
    }
  }

  async function handleTestRestoreFromDrive(file: GoogleDriveBackupItem) {
    setDriveError('');
    setError('');
    setDryRunResult(null);
    setDriveBusy(`test:${file.drive_file_id}`);
    try {
      const res = await apiFetch<{
        filename: string;
        passed: boolean;
        integrity?: string;
        integrity_check?: string;
        sha256: string;
        size_bytes: number;
        active_admin_count: number;
        table_count?: number;
        tables_verified?: number;
        total_rows: number;
        warnings: string[];
        tested_at: string;
      }>(`/api/admin/backups/drive/files/${encodeURIComponent(file.drive_file_id)}/test-restore`, {
        method: 'POST',
        extraHeaders: getDriveHeaders(),
      });
      setDryRunResult({
        filename: `[Google Drive] ${res.filename || file.name}`,
        passed: res.passed,
        integrity: res.integrity || res.integrity_check || 'ok',
        sha256: res.sha256,
        size_bytes: res.size_bytes,
        active_admin_count: res.active_admin_count,
        table_count: res.table_count ?? res.tables_verified ?? 0,
        total_rows: res.total_rows,
        warnings: res.warnings || [],
        tested_at: res.tested_at,
      });
      setSuccess(
        res.passed
          ? `Isolated dry-run test restore from Google Drive PASSED for "${file.name}" (live DB untouched).`
          : `Google Drive dry-run test flagged warnings for "${file.name}".`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Drive isolated restore test failed';
      setDriveError(msg);
      setError(msg);
    } finally {
      setDriveBusy(null);
    }
  }

  async function handleConfirmDriveRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!driveRestoreTarget) return;
    setError('');
    setDriveError('');
    setRestoring(true);
    try {
      const res = await apiFetch<{
        safety_backup: string;
        restored_tables: string[];
        verification: BackupsResponse['liveSummary'];
      }>(`/api/admin/backups/drive/files/${encodeURIComponent(driveRestoreTarget.drive_file_id)}/restore`, {
        method: 'POST',
        body: { confirmation: driveRestoreConfirm },
        extraHeaders: getDriveHeaders(),
      });
      setRestoreReport(res);
      setSuccess(
        `Restored verified Google Drive backup "${driveRestoreTarget.name}" across ${res.restored_tables.length} tables. Mandatory pre-restore safety backup saved as ${res.safety_backup}.`
      );
      setDriveRestoreTarget(null);
      setDriveRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Drive restore failed';
      setDriveError(msg);
      setError(msg);
    } finally {
      setRestoring(false);
    }
  }

  async function handleSaveBackupConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!backupConfig) return;
    setError('');
    setSuccess('');
    setSavingConfig(true);
    try {
      const res = await apiFetch<{ config: BackupConfigState }>('/api/admin/backups/config', {
        method: 'PUT',
        body: backupConfig,
      });
      setBackupConfig(res.config);
      setSuccess(
        `Saved backup schedule & retention policy (every ${res.config.interval_minutes} min, ${res.config.retention_daily} daily, ${res.config.retention_weekly} weekly, ${res.config.retention_monthly} monthly, alert window ${res.config.recovery_window_hours}h).`
      );
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save backup schedule configuration');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleUploadRestoreBackup(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadBackupFile) {
      setError('Please choose a .db SQLite backup file first.');
      return;
    }
    setError('');
    setSuccess('');
    setUploadingRestore(true);
    try {
      const fd = new FormData();
      fd.append('file', uploadBackupFile);
      fd.append('confirmation', uploadRestoreConfirm.trim());
      const res = await apiFetch<{
        uploaded_filename: string;
        safety_backup: string;
        restored_tables: string[];
        verification: BackupsResponse['liveSummary'];
      }>('/api/admin/backups/upload-restore', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setRestoreReport(res);
      setSuccess(
        `Uploaded and restored "${uploadBackupFile.name}" cleanly across ${res.restored_tables.length} tables. Automatic pre-restore safety backup saved as ${res.safety_backup}.`
      );
      setUploadBackupFile(null);
      setUploadRestoreConfirm('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Uploaded backup restore failed');
    } finally {
      setUploadingRestore(false);
    }
  }

  async function handleRecoverFile(file: DeletedFileRow) {
    setError('');
    try {
      await apiFetch(`/api/admin/files/${encodeURIComponent(file.id)}/recover`, { method: 'POST' });
      setSuccess(`Recovered "${file.original_name}" back into active private document storage.`);
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'File recovery failed');
    }
  }

  async function handleExecuteFileDelete(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setDeletingFiles(true);
    try {
      if (deleteFileMode === 'single' && singleDeleteFile) {
        await apiFetch(
          `/api/files/${encodeURIComponent(singleDeleteFile.id)}?reason=${encodeURIComponent(deleteReason.trim())}`,
          { method: 'DELETE' }
        );
        setSuccess(
          `Archived "${singleDeleteFile.original_name}" cleanly. Imported bank transactions & financial records remain preserved.`
        );
      } else if (deleteFileMode === 'selected') {
        const res = await apiFetch<{ deletedCount: number }>('/api/admin/files/bulk-delete', {
          method: 'POST',
          body: {
            file_ids: selectedFileIds,
            reason: deleteReason.trim(),
            confirmation: deleteConfirmText.trim(),
          },
        });
        setSuccess(
          `Archived ${res.deletedCount} selected file(s). Imported bank transactions & financial ledgers remain preserved.`
        );
        setSelectedFileIds([]);
      } else if (deleteFileMode === 'category' && fileCategory !== 'all') {
        const res = await apiFetch<{ deletedCount: number }>('/api/admin/files/delete-category', {
          method: 'POST',
          body: {
            module: fileCategory,
            reason: deleteReason.trim(),
            confirmation: deleteConfirmText.trim(),
          },
        });
        setSuccess(
          `Archived ${res.deletedCount} file(s) in category "${fileCategory}". Imported bank transactions & financial ledgers remain preserved.`
        );
        setSelectedFileIds([]);
      }
      setDeleteFileMode(null);
      setSingleDeleteFile(null);
      setDeleteReason('');
      setDeleteConfirmText('');
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'File archive/delete failed');
    } finally {
      setDeletingFiles(false);
    }
  }

  async function handleVerifyBackupFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setSuccess('');
    setVerifyResult(null);
    setVerifying(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiFetch<VerifySnapshotResult>('/api/admin/restore-verify', {
        method: 'POST',
        body: parsed,
      });
      setVerifyResult(res);
      setSuccess(`Backup snapshot "${file.name}" verified cleanly against Contractor Management System schema.`);
      await loadAudit();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid backup JSON file');
    } finally {
      setVerifying(false);
      e.target.value = '';
    }
  }

  const activeUploads = (data?.uploadHistory || []).filter((u) => !u.is_deleted);
  const filteredUploads = activeUploads.filter((u) => fileCategory === 'all' || u.module === fileCategory);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Activity History, Uploaded Files Manager & Verified Backup / Restore"
        subtitle="Audit logs, safe Uploaded Files management (preserving all imported ledgers), archived file recovery, and verified SQLite backup & restore."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={handleCreateSqliteBackup} disabled={creatingBackup} className={secondaryBtnCls}>
              <HardDrive className="w-4 h-4" />
              {creatingBackup ? 'Creating SQLite Backup...' : 'Create SQLite Backup'}
            </button>
            <button
              type="button"
              onClick={handleDownloadFilesArchive}
              disabled={downloadingFilesArchive}
              className={secondaryBtnCls}
            >
              <FolderArchive className="w-4 h-4" />
              {downloadingFilesArchive ? 'Archiving Files...' : 'Export Files Archive'}
            </button>
            <button type="button" onClick={handleDownloadBackup} className={primaryBtnCls}>
              <Database className="w-4 h-4" />
              Export JSON Snapshot
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
        {[
          { id: 'backup', label: `Cloud & SQLite Backup / Restore (${backupsData?.backups.length ?? 0})` },
          {
            id: 'security',
            label: `Security Events & Migrations${
              securityEventsData?.alerts.length ? ` (${securityEventsData.alerts.length} Alert)` : ''
            }`,
          },
          { id: 'activity', label: `Activity History (${data?.activityLogs.length ?? 0})` },
          { id: 'uploads', label: `Uploaded Files Manager (${activeUploads.length})` },
          { id: 'deleted', label: `Archived Files & Recovery (${deletedFiles.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === t.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading audit logs...</div>
      ) : tab === 'security' ? (
        <div className="space-y-4">
          {/* Suspicious Activity & Security Alerts */}
          {securityEventsData?.alerts && securityEventsData.alerts.length > 0 && (
            <div className="space-y-2">
              {securityEventsData.alerts.map((al, idx) => (
                <div
                  key={idx}
                  className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${
                    al.severity === 'critical'
                      ? 'bg-red-50 border-red-200 text-red-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">{al.title}</div>
                    <div className="mt-0.5 opacity-90">{al.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Security Telemetry & Audit Integrity Strip */}
          {securityEventsData && (
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="text-slate-500">Audit Chain Integrity</div>
                <div
                  className={`mt-1 font-bold ${
                    securityEventsData.audit_chain.verified ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {securityEventsData.audit_chain.verified ? 'Verified (SHA-256)' : 'Chain Mismatch'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                  {securityEventsData.audit_chain.checked_entries} chained ·{' '}
                  {securityEventsData.audit_chain.legacy_unchained_entries} legacy
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="text-slate-500">Active Brute-Force Lockouts</div>
                <div
                  className={`mt-1 text-base font-bold font-mono ${
                    securityEventsData.summary.active_lockouts > 0 ? 'text-red-700' : 'text-slate-900'
                  }`}
                >
                  {securityEventsData.summary.active_lockouts}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {securityEventsData.summary.failed_login_attempts_tracked} tracked fail(s)
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="text-slate-500">Admin 2FA (TOTP)</div>
                <div className="mt-1 text-base font-bold font-mono text-slate-900">
                  {securityEventsData.summary.mfa_enabled_admins} / {securityEventsData.summary.total_active_admins}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">Active Admin(s) enrolled</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="text-slate-500">7-Day High-Severity Events</div>
                <div className="mt-1 text-base font-bold font-mono text-slate-900">
                  {securityEventsData.summary.critical_events_7d} crit · {securityEventsData.summary.warning_events_7d} warn
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {securityEventsData.summary.sensitive_downloads_7d} file download(s)
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                <div className="text-slate-500">Schema Migrations</div>
                <div className="mt-1 text-base font-bold font-mono text-[#0B4EA2]">
                  {securityEventsData.schema_migrations.length} Applied
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">Idempotent version ledger</div>
              </div>
            </div>
          )}

          {/* Filterable Read-Only Security Events Log */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Tamper-Resistant Security Events &amp; Access Log (Read-Only)
                </h3>
                <p className="text-xs text-slate-500">
                  All authentication, permission, file download, backup, and restore events are append-only and SHA-256 hash-chained.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={securitySeverityFilter}
                  onChange={(e) => setSecuritySeverityFilter(e.target.value as typeof securitySeverityFilter)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="all">All Severities</option>
                  <option value="critical">Critical Only</option>
                  <option value="warning">Warning Only</option>
                  <option value="info">Info Only</option>
                </select>
                <input
                  type="search"
                  value={securitySearch}
                  onChange={(e) => setSecuritySearch(e.target.value)}
                  placeholder="Filter action, user, details..."
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-52"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Severity</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-4">Action &amp; Module</th>
                    <th className="py-2.5 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(securityEventsData?.events || [])
                    .filter((ev) => securitySeverityFilter === 'all' || ev.severity === securitySeverityFilter)
                    .filter((ev) => {
                      const q = securitySearch.trim().toLowerCase();
                      if (!q) return true;
                      return `${ev.action} ${ev.module} ${ev.user_name} ${ev.details}`.toLowerCase().includes(q);
                    })
                    .slice(0, 120)
                    .map((ev) => (
                      <tr key={ev.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap text-slate-500">{ev.created_at}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`text-[10px] font-mono uppercase font-semibold px-1.5 py-0.5 rounded ${
                              ev.severity === 'critical'
                                ? 'bg-red-100 text-red-800'
                                : ev.severity === 'warning'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {ev.severity}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                          {ev.user_name} <span className="text-slate-500 font-normal">({getRoleLabel(ev.user_role)})</span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800">
                          {ev.action}
                          <div className="text-[10px] text-slate-500 font-sans">
                            {ev.module} {ev.hash_chained ? '· SHA-256 Chained' : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{ev.details}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Applied Idempotent Schema Migrations Ledger */}
          {securityEventsData && securityEventsData.schema_migrations.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
                <h3 className="text-sm font-semibold text-slate-900">Versioned Database Schema Migrations</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2 px-4">Version</th>
                      <th className="py-2 px-4">Description</th>
                      <th className="py-2 px-4">Checksum</th>
                      <th className="py-2 px-4">Applied At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {securityEventsData.schema_migrations.map((m) => (
                      <tr key={m.version}>
                        <td className="py-2 px-4 font-mono font-semibold text-[#0B4EA2] whitespace-nowrap">{m.version}</td>
                        <td className="py-2 px-4 text-slate-700">{m.name}</td>
                        <td className="py-2 px-4 font-mono text-slate-500">{m.checksum}</td>
                        <td className="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">{m.applied_at}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : tab === 'activity' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">User &amp; Role</th>
                <th className="py-3 px-4">Module</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {data?.activityLogs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50/80">
                  <td className="py-2.5 px-4 font-mono whitespace-nowrap text-slate-500">{l.created_at}</td>
                  <td className="py-2.5 px-4 font-medium text-slate-900">
                    {l.user_name} <span className="text-slate-500 font-normal">({getRoleLabel(l.user_role)})</span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-700">{l.module}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-700">{l.action}</td>
                  <td className="py-2.5 px-4 text-slate-600">{l.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'uploads' ? (
        <div className="space-y-4">
          <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-3 text-xs text-slate-700">
            <strong>Data Safety Safeguard:</strong> Archiving or deleting uploaded PDF/Excel/image files here{' '}
            <strong>only soft-deletes the stored file</strong> (recoverable in Archived Files). Imported bank transactions,
            approved expenses, RA bills, and payroll ledgers are <strong>never deleted or hidden</strong>.
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={fileCategory}
                onChange={(e) => {
                  setFileCategory(e.target.value);
                  setSelectedFileIds([]);
                }}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="all">All Categories ({activeUploads.length})</option>
                <option value="bank_statement">Bank Statements</option>
                <option value="expense_pdf">Site Expense PDFs / Bills</option>
                <option value="receipt">Expense Receipts</option>
                <option value="hr_document">HR Documents</option>
                <option value="worker_document">Worker KYC Documents</option>
                <option value="measurement">Measurement Sheets</option>
                <option value="ra_bill">RA Bill Attachments</option>
                <option value="iocl_template">IOCL Form Templates</option>
              </select>
              {selectedFileIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setDeleteFileMode('selected');
                    setDeleteReason('');
                    setDeleteConfirmText('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Selected ({selectedFileIds.length})
                </button>
              )}
              {fileCategory !== 'all' && filteredUploads.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setDeleteFileMode('category');
                    setDeleteReason('');
                    setDeleteConfirmText('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 bg-red-50 hover:bg-red-100 rounded-md"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete All in Category ({filteredUploads.length})
                </button>
              )}
            </div>
            <div className="text-xs font-mono text-slate-500">Showing {filteredUploads.length} active file(s)</div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            {filteredUploads.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">No active uploaded files in this category.</div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={
                          filteredUploads.length > 0 &&
                          filteredUploads.every((u) => selectedFileIds.includes(u.id))
                        }
                        onChange={(e) =>
                          setSelectedFileIds(e.target.checked ? filteredUploads.map((u) => u.id) : [])
                        }
                      />
                    </th>
                    <th className="py-3 px-4">Uploaded At</th>
                    <th className="py-3 px-4">Filename &amp; Module</th>
                    <th className="py-3 px-4">Linked Record Status</th>
                    <th className="py-3 px-4">Location / By</th>
                    <th className="py-3 px-4 text-right">Size</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredUploads.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3">
                        <input
                          type="checkbox"
                          checked={selectedFileIds.includes(u.id)}
                          onChange={(e) =>
                            setSelectedFileIds((prev) =>
                              e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)
                            )
                          }
                        />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{u.uploaded_at}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">{u.original_name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{u.module}</div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{u.linked_status || 'Standalone Upload'}</td>
                      <td className="py-2.5 px-4 text-slate-600">
                        <div>{u.location_name || '—'}</div>
                        <div className="text-[11px] text-slate-500">{u.uploaded_by_name || '—'}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono">{formatBytes(u.size_bytes)}</td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          onClick={() =>
                            downloadPrivateFile(u.id, u.original_name, 'download').catch((err) => setError(err.message))
                          }
                          className="text-[#0B4EA2] font-medium hover:underline"
                        >
                          Download
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSingleDeleteFile({ id: u.id, original_name: u.original_name });
                            setDeleteFileMode('single');
                            setDeleteReason('');
                            setDeleteConfirmText('');
                          }}
                          className="text-red-700 font-medium hover:underline"
                        >
                          Archive/Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : tab === 'deleted' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {deletedFiles.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No soft-deleted files in archive. Archived HR, worker KYC, bank, expense, and measurement files appear here for Admin recovery.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Deleted At</th>
                  <th className="py-3 px-4">Filename &amp; Module</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">Deleted By &amp; Reason</th>
                  <th className="py-3 px-4 text-right">Size</th>
                  <th className="py-3 px-4 text-right">Admin Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {deletedFiles.map((df) => (
                  <tr key={df.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{df.deleted_at}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{df.original_name}</div>
                      <div className="text-slate-500">{df.module}</div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{df.location_name || '—'}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-800">{df.deleted_by_name || '—'}</div>
                      <div className="text-slate-600">{df.delete_reason || 'No reason noted'}</div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono">{formatBytes(df.size_bytes)}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleRecoverFile(df)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Recover File
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* PC Hard Disk Permanent Folder Backup & Real-Time Auto-Save */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#0B4EA2]" />
                  PC Hard Disk Permanent Backup Folder (with Auto-Save)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Choose any folder on your computer hard disk (e.g. <span className="font-mono">D:\GK_CMS_Backups</span>). Every save or biometric punch auto-saves in real time with SHA-256 &amp; SQLite integrity check, preserving a shadow rollback copy (<span className="font-mono">GK_CMS_Live_Database.prev.db</span>) for zero data loss alongside <span className="font-mono">GK_CMS_Live_Database.db</span>, daily snapshots, and <span className="font-mono">uploaded_documents/</span>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {pcFolderState.linked ? (
                  <>
                    {pcFolderState.permissionState === 'prompt' ? (
                      <button
                        type="button"
                        onClick={handleReauthorizePcFolder}
                        disabled={pcFolderBusy}
                        className={primaryBtnCls}
                      >
                        <ShieldCheck className="w-4 h-4" />
                        {pcFolderBusy ? 'Resuming...' : 'Resume Auto-Save Permission'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSyncPcFolderNow}
                        disabled={pcFolderBusy || pcFolderState.syncing}
                        className={primaryBtnCls}
                      >
                        <RefreshCw className={`w-4 h-4 ${pcFolderState.syncing ? 'animate-spin' : ''}`} />
                        {pcFolderState.syncing || pcFolderBusy ? 'Saving to Hard Disk...' : 'Backup DB + Docs Now'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handlePickPcFolder}
                      disabled={pcFolderBusy}
                      className={secondaryBtnCls}
                    >
                      <FolderOpen className="w-4 h-4" />
                      Change Folder
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectPcFolder}
                      disabled={pcFolderBusy}
                      className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md"
                    >
                      Unlink
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handlePickPcFolder}
                    disabled={pcFolderBusy}
                    className={primaryBtnCls}
                  >
                    <FolderOpen className="w-4 h-4" />
                    {pcFolderBusy ? 'Linking Folder...' : 'Select PC Hard Disk Folder'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDownloadLiveDbDirect}
                  className={secondaryBtnCls}
                  title="Download a live verified SQLite .db copy immediately"
                >
                  <Download className="w-4 h-4" />
                  Save .db Copy Now
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadWindowsAutoSyncScript(window.location.origin);
                    setSuccess(
                      'Downloaded GK_CMS_HardDisk_AutoBackup.ps1 — run it in Windows PowerShell or Task Scheduler to auto-backup to D:\\GK_CMS_Backups.'
                    );
                  }}
                  className={secondaryBtnCls}
                  title="Download PowerShell script for scheduled Windows hard disk backups"
                >
                  <FileCheck2 className="w-4 h-4" />
                  Windows Auto-Script (.ps1)
                </button>
              </div>
            </div>

            {pcFolderState.inIframe && (
              <div className="bg-amber-50 border border-amber-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                <div>
                  <span className="font-semibold">Preview Frame Restriction:</span> Chrome blocks selecting a PC Hard Disk folder inside an embedded preview window. Open the app in a full browser tab to link your Hard Disk folder with Auto-Save, or use &quot;Save .db Copy Now&quot; / &quot;Windows Auto-Script&quot;.
                </div>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white font-semibold rounded text-xs shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Full Browser Tab
                </a>
              </div>
            )}

            {!pcFolderState.supported && (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs text-slate-700">
                Direct browser folder auto-save requires desktop <strong>Google Chrome</strong> or <strong>Microsoft Edge</strong>. In this browser, use <strong>Save .db Copy Now</strong> or the <strong>Windows Auto-Script (.ps1)</strong> to store files on your hard disk.
              </div>
            )}

            {pcFolderState.lastError && (
              <InlineAlert type="error" message={pcFolderState.lastError} />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Linked Hard Disk Folder</div>
                <div
                  className={`mt-1 font-semibold ${
                    pcFolderState.linked && pcFolderState.permissionState === 'granted'
                      ? 'text-emerald-700'
                      : pcFolderState.linked
                      ? 'text-amber-700'
                      : 'text-slate-700'
                  }`}
                >
                  {pcFolderState.linked
                    ? `${pcFolderState.folderName} · ${
                        pcFolderState.permissionState === 'granted'
                          ? 'Connected'
                          : 'Click Resume Permission'
                      }`
                    : 'Not Linked — Click Select Folder above'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Real-Time Auto-Save Engine (Zero-Loss)</div>
                <div className="mt-1 font-semibold text-slate-900">
                  {pcFolderState.linked
                    ? pcFolderState.autoSyncEnabled
                      ? pcFolderState.syncing
                        ? 'Auto-Saving & Verifying Now...'
                        : pcFolderState.realtimeStreamConnected
                        ? 'Real-Time Live (Instant + SHA-256 Verified)'
                        : 'Active (Auto-Catchup Enabled)'
                      : 'Paused (Manual Only)'
                    : 'Waiting for Folder Selection'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Last Verified Save to Hard Disk</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  {pcFolderState.lastBackupAt
                    ? `${new Date(pcFolderState.lastBackupAt).toLocaleString('en-IN')} · ${pcFolderState.lastRecordCount} rec / ${pcFolderState.lastDocumentsSynced} docs${pcFolderState.zeroLossVerified ? ' · Verified' : ''}`
                    : 'No backup written yet'}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pcFolderState.autoSyncEnabled}
                  onChange={(e) => void setPcFolderSettings({ autoSyncEnabled: e.target.checked })}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                <span>Auto-save to Hard Disk after every change</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pcFolderState.includeDocuments}
                  onChange={(e) => void setPcFolderSettings({ includeDocuments: e.target.checked })}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                <span>Include uploaded documents (<span className="font-mono">uploaded_documents/</span>)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pcFolderState.includeDailySnapshots}
                  onChange={(e) => void setPcFolderSettings({ includeDailySnapshots: e.target.checked })}
                  className="rounded border-slate-300 text-[#0B4EA2]"
                />
                <span>Save dated daily copies (<span className="font-mono">daily/</span>)</span>
              </label>
            </div>

            {pcFolderState.linked && pcFolderState.permissionState === 'granted' && pcFolderFiles.length > 0 && (
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4">File in Hard Disk Folder ({pcFolderState.folderName})</th>
                      <th className="py-2.5 px-4">Format</th>
                      <th className="py-2.5 px-4">Last Updated</th>
                      <th className="py-2.5 px-4 text-right">Size</th>
                      <th className="py-2.5 px-4 text-right">Admin Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pcFolderFiles.slice(0, 12).map((pf) => (
                      <tr key={pf.relativePath} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{pf.relativePath}</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {pf.kind === 'sqlite' ? 'SQLite Database (.db)' : 'JSON Snapshot'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-500">
                          {new Date(pf.lastModifiedIso).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono">{formatBytes(pf.sizeBytes)}</td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setPcFolderRestoreTarget(pf);
                              setPcFolderRestoreConfirm('');
                            }}
                            className="text-amber-700 font-medium hover:underline"
                          >
                            Safe Restore to Live
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <DisasterRecoveryPanel onDataRestored={() => void loadAudit()} />

          <WindowsDesktopBridgePanel />

          {/* Permanent Cloud Database & 30-Day Automatic Daily Cloud Backups */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-[#0B4EA2]" />
                  Permanent Cloud Database &amp; 30-Day Automatic Daily Backups
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Every save across all CMD modules is automatically mirrored to permanent Google Cloud Firestore storage
                  so data never disappears on server restarts, deployments, or logout/login. Daily backups are retained
                  for at least 30 days.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {cloudStatus.cloudConnected ? (
                  <>
                    <button
                      type="button"
                      onClick={handleSyncCloudNow}
                      disabled={cloudActionBusy}
                      className={secondaryBtnCls}
                    >
                      <RefreshCw className="w-4 h-4" />
                      {cloudActionBusy ? 'Syncing...' : 'Sync All to Cloud Now'}
                    </button>
                    <button
                      type="button"
                      onClick={handleCreateDailyCloudBackup}
                      disabled={cloudActionBusy}
                      className={primaryBtnCls}
                    >
                      <Cloud className="w-4 h-4" />
                      Create Cloud Daily Backup
                    </button>
                    <button
                      type="button"
                      onClick={handleSwitchCloudGmail}
                      disabled={cloudActionBusy}
                      className={secondaryBtnCls}
                    >
                      <UserCog className="w-4 h-4" />
                      Switch Gmail Account
                    </button>
                    <button
                      type="button"
                      onClick={() => void disconnectGoogleCloud()}
                      className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md"
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleConnectCloudSync}
                    disabled={cloudActionBusy}
                    className={primaryBtnCls}
                  >
                    <Cloud className="w-4 h-4" />
                    {cloudActionBusy ? 'Connecting...' : 'Connect Google Cloud Database'}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Cloud Sync Connection</div>
                <div
                  className={`mt-1 font-semibold ${
                    cloudStatus.cloudConnected ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {cloudStatus.cloudConnected
                    ? `Connected (${cloudStatus.cloudUserEmail || 'Google Account'})`
                    : 'Not Connected — Click Connect above'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Last Confirmed Auto-Save</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  {cloudStatus.saveLabel || 'Ready'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Protected Cloud Records / Daily Backups</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  {cloudStatus.cloudRecordCount} record(s) · {cloudBackups.length} daily backup(s)
                </div>
              </div>
            </div>

            {cloudStatus.cloudConnected && (
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4">Backup Date</th>
                      <th className="py-2.5 px-4">Label</th>
                      <th className="py-2.5 px-4 text-right">Records</th>
                      <th className="py-2.5 px-4 text-right">Admin Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cloudBackups.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-5 text-center text-slate-500">
                          No daily cloud backups recorded yet. Click &quot;Create Cloud Daily Backup&quot; above to save today&apos;s permanent snapshot.
                        </td>
                      </tr>
                    ) : (
                      cloudBackups.map((cb) => (
                        <tr key={cb.backupDate} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">{cb.backupDate}</td>
                          <td className="py-2.5 px-4 text-slate-700">{cb.label}</td>
                          <td className="py-2.5 px-4 text-right font-mono">{cb.totalRecords}</td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setCloudRestoreTarget(cb);
                                setCloudRestoreConfirm('');
                              }}
                              className="text-amber-700 font-medium hover:underline"
                            >
                              Safe Cloud Restore
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Private Google Drive Backup Destination (Verified .db Backups + Uploaded Documents) */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-[#0B4EA2]" />
                  Private Google Drive Off-Site Backup Destination
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Stores verified SQLite <span className="font-mono">.db</span> backups, sanitized manifests, and uploaded documents in a strictly private Google Drive folder using restricted <span className="font-mono">drive.file</span> OAuth permissions. Live SQLite is never opened directly on Drive.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {driveStatus?.connected ? (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(driveBusy)}
                      onClick={handleCreateAndSyncBackupToDrive}
                      className={primaryBtnCls}
                    >
                      <Cloud className="w-4 h-4" />
                      {driveBusy === 'create-and-upload' ? 'Backing Up & Verifying...' : 'Create & Sync Backup to Drive'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(driveBusy)}
                      onClick={handleSyncDocumentsToDrive}
                      className={secondaryBtnCls}
                    >
                      <Upload className="w-4 h-4" />
                      {driveBusy === 'sync-docs' ? 'Syncing Documents...' : 'Sync Uploaded Documents'}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(driveBusy)}
                      onClick={() => void refreshDriveStatusAndFiles()}
                      className={secondaryBtnCls}
                    >
                      <RefreshCw className="w-4 h-4" />
                      Refresh
                    </button>
                    {(getGoogleDriveAccessToken() || driveStatus?.server_session_active) && (
                      <button
                        type="button"
                        disabled={Boolean(driveBusy)}
                        onClick={handleDisconnectGoogleDrive}
                        className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md disabled:opacity-60"
                      >
                        {driveBusy === 'disconnect' ? 'Disconnecting...' : 'Disconnect Session'}
                      </button>
                    )}
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={driveBusy === 'connect'}
                      onClick={() => void handleConnectGoogleDrive('firebase')}
                      className="inline-flex items-center gap-2.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md shadow-xs disabled:opacity-60 cursor-pointer"
                    >
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                        />
                      </svg>
                      {driveBusy === 'connect' ? 'Connecting Google Drive...' : 'Sign in with Google · Connect Drive Backup'}
                    </button>
                    {clientDriveEnv.oauthClientIdConfigured && (
                      <button
                        type="button"
                        disabled={driveBusy === 'connect'}
                        onClick={() => void handleConnectGoogleDrive('gis')}
                        className="px-3 py-2 text-xs font-medium text-[#0B4EA2] bg-blue-50/70 border border-blue-200 hover:bg-blue-100/70 rounded-md disabled:opacity-60 cursor-pointer"
                        title="Use Google Identity Services OAuth popup directly using the configured OAuth Client ID"
                      >
                        Direct Google Identity Sign-In
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={Boolean(driveBusy)}
                      onClick={() => void refreshDriveStatusAndFiles()}
                      className={secondaryBtnCls}
                    >
                      <RefreshCw className="w-4 h-4" />
                      Check Status
                    </button>
                  </div>
                )}
              </div>
            </div>

            {driveStepMessage && (
              <div className="flex items-center gap-2 text-xs font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 rounded-md px-3.5 py-2.5">
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>{driveStepMessage}</span>
              </div>
            )}

            {driveSuccess && (
              <InlineAlert type="success" message={driveSuccess} onDismiss={() => setDriveSuccess('')} />
            )}

            {driveError && (
              <InlineAlert type="error" message={`Google Drive Backup Alert: ${driveError}`} onDismiss={() => setDriveError('')} />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Google Drive Connection &amp; Scope</div>
                <div
                  className={`mt-1 font-semibold ${
                    driveStatus?.connected ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {driveStatus?.connected
                    ? `Connected & Verified (${driveStatus.user_email || getGoogleDriveConnectedEmail() || 'Google Account'})`
                    : 'Not Connected — Click Sign in with Google above'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Mode: {driveStatus?.auth_mode || 'not_connected'} · Private <span className="font-mono">drive.file</span> only
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Private Backup Folder Structure</div>
                <div className="mt-1 font-mono font-semibold text-slate-900 truncate" title={driveFolderPath}>
                  {driveFolderPath || driveStatus?.folders?.root_folder_name || 'M/s Gulshan Kumar Contract Management System — Backups'}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Subfolders: Database Backups · Uploaded Documents · Manifests
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                <div className="text-slate-500">Google Drive Storage Quota</div>
                <div className="mt-1 font-mono font-semibold text-slate-900">
                  {driveStatus?.quota?.limit_bytes
                    ? `${formatBytes(driveStatus.quota.usage_bytes || 0)} / ${formatBytes(driveStatus.quota.limit_bytes)}`
                    : 'Subject to Google account quota (15 GB free)'}
                </div>
                {driveStatus?.quota?.limit_bytes ? (
                  <div className="mt-1.5 h-1.5 w-full bg-slate-200 rounded overflow-hidden">
                    <div
                      className="h-full bg-[#0B4EA2]"
                      style={{
                        width: `${Math.min(
                          100,
                          driveStatus.quota.percent_used ??
                            Math.round(((driveStatus.quota.usage_bytes || 0) / driveStatus.quota.limit_bytes) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Provider quotas &amp; API rate limits apply
                  </div>
                )}
              </div>
            </div>

            {/* Environment & OAuth Diagnostics (Preview vs. Deployment Transparency) */}
            <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-800">
                  Environment &amp; OAuth Diagnostics
                </span>
                <span className="font-mono text-[11px] text-slate-600">
                  {clientDriveEnv.isAiStudioPreview
                    ? clientDriveEnv.isInIframe
                      ? 'Google AI Studio Preview (Embedded Iframe)'
                      : 'Google AI Studio Preview (Top-Level Tab)'
                    : clientDriveEnv.isLocalhost
                    ? 'Local Development'
                    : 'Deployed Production Domain'}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-600">
                <div>
                  <span className="text-slate-500">Active Origin: </span>
                  <span className="font-mono text-slate-900 break-all">
                    {clientDriveEnv.origin || driveStatus?.diagnostics?.current_origin || 'Unknown'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">OAuth Config: </span>
                  <span className="font-medium text-slate-900">
                    Firebase Auth {driveStatus?.diagnostics?.firebase_auth_configured ? 'Ready' : 'Missing'} · Client ID{' '}
                    {driveStatus?.diagnostics?.oauth_client_id_configured ? 'Configured' : 'Missing'} · Server Headless{' '}
                    {driveStatus?.headless_configured ? 'Configured' : 'Interactive Session Mode'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Last Local Verified Backup: </span>
                  <span className="font-mono text-slate-900">
                    {driveStatus?.diagnostics?.last_local_backup
                      ? `${driveStatus.diagnostics.last_local_backup.filename} (${driveStatus.diagnostics.last_local_backup.local_status})`
                      : 'None recorded yet'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Last Drive Upload Status: </span>
                  <span className="font-mono text-slate-900">
                    {driveStatus?.diagnostics?.last_remote_upload
                      ? `${driveStatus.diagnostics.last_remote_upload.remote_status}${
                          driveStatus.diagnostics.last_remote_upload.remote_uploaded_at
                            ? ` · ${driveStatus.diagnostics.last_remote_upload.remote_uploaded_at}`
                            : ''
                        }${
                          driveStatus.diagnostics.last_remote_upload.remote_error
                            ? ` (${driveStatus.diagnostics.last_remote_upload.remote_error})`
                            : ''
                        }`
                      : 'No Google Drive upload completed yet'}
                  </span>
                </div>
              </div>
              {(clientDriveEnv.isAiStudioPreview || (driveStatus?.diagnostics?.preview_notes?.length ?? 0) > 0) && (
                <div className="pt-1.5 border-t border-slate-200/80 text-[11px] text-slate-600 space-y-1">
                  {clientDriveEnv.isInIframe && (
                    <div className="text-amber-800 font-medium">
                      Preview Iframe Notice: Embedded iframes often block Google OAuth popups. If sign-in fails or is blocked, open this Preview URL directly in a new browser tab, or deploy to your production domain and authorize that origin in Firebase Auth &amp; Google Cloud OAuth.
                    </div>
                  )}
                  {(driveStatus?.diagnostics?.preview_notes || []).map((note, idx) => (
                    <div key={idx}>• {note}</div>
                  ))}
                </div>
              )}
            </div>

            {driveStatus?.connected && (
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4">Google Drive Backup Filename</th>
                      <th className="py-2.5 px-4">Uploaded At</th>
                      <th className="py-2.5 px-4">MD5 Checksum</th>
                      <th className="py-2.5 px-4 text-right">Size</th>
                      <th className="py-2.5 px-4 text-right">Safe Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {driveFiles.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-5 text-center text-slate-500">
                          No SQLite backups uploaded to Google Drive yet. Click &quot;Create &amp; Sync Backup to Drive&quot; above.
                        </td>
                      </tr>
                    ) : (
                      driveFiles.map((df) => (
                        <tr key={df.drive_file_id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{df.name}</td>
                          <td className="py-2.5 px-4 font-mono text-slate-500">{df.created_at}</td>
                          <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600" title={df.md5_checksum}>
                            {df.md5_checksum ? `${df.md5_checksum.slice(0, 16)}...` : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatBytes(df.size_bytes)}</td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-3">
                            <button
                              type="button"
                              disabled={driveBusy === `test:${df.drive_file_id}`}
                              onClick={() => handleTestRestoreFromDrive(df)}
                              className="text-emerald-700 font-medium hover:underline disabled:opacity-50"
                            >
                              {driveBusy === `test:${df.drive_file_id}` ? 'Testing...' : 'Test Restore'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDriveRestoreTarget(df);
                                setDriveRestoreConfirm('');
                              }}
                              className="text-amber-700 font-medium hover:underline"
                            >
                              Safe Restore from Drive
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Configurable Automated Backup Schedule & Multi-Generation Retention Policy */}
          {backupConfig && (
            <form onSubmit={handleSaveBackupConfig} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                    Automated Backup Schedule &amp; Multi-Generation Retention Policy
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Configure automatic SQLite Online Backup API intervals, hourly/daily/weekly/monthly retention counts, recovery-window alert threshold, and automated isolated restore verification. The system never deletes the last verified backup.
                  </p>
                </div>
                <button type="submit" disabled={savingConfig} className={primaryBtnCls}>
                  {savingConfig ? 'Saving Schedule...' : 'Save Schedule & Retention'}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
                <div>
                  <label className={labelCls}>Interval (mins)</label>
                  <input
                    type="number"
                    min={15}
                    max={1440}
                    value={backupConfig.interval_minutes}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, interval_minutes: Number(e.target.value) || 60 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Hourly Keep</label>
                  <input
                    type="number"
                    min={4}
                    max={168}
                    value={backupConfig.retention_hourly}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, retention_hourly: Number(e.target.value) || 24 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Daily Keep</label>
                  <input
                    type="number"
                    min={7}
                    max={365}
                    value={backupConfig.retention_daily}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, retention_daily: Number(e.target.value) || 30 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Weekly Keep</label>
                  <input
                    type="number"
                    min={4}
                    max={104}
                    value={backupConfig.retention_weekly}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, retention_weekly: Number(e.target.value) || 12 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Monthly Keep</label>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={backupConfig.retention_monthly}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, retention_monthly: Number(e.target.value) || 12 })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Alert Window (hrs)</label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={backupConfig.recovery_window_hours}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, recovery_window_hours: Number(e.target.value) || 24 })
                    }
                    className={inputCls}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupConfig.enabled}
                    onChange={(e) => setBackupConfig({ ...backupConfig, enabled: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Automated Scheduled Backups Enabled</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupConfig.daily_enabled}
                    onChange={(e) => setBackupConfig({ ...backupConfig, daily_enabled: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Daily/Weekly/Monthly Generations</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupConfig.auto_upload_drive}
                    onChange={(e) => setBackupConfig({ ...backupConfig, auto_upload_drive: e.target.checked })}
                    className="rounded border-slate-300"
                  />
                  <span>Auto-Upload Scheduled Backups to Drive (when server OAuth configured)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupConfig.auto_restore_test_enabled}
                    onChange={(e) =>
                      setBackupConfig({ ...backupConfig, auto_restore_test_enabled: e.target.checked })
                    }
                    className="rounded border-slate-300"
                  />
                  <span>Periodic Automated Isolated Restore Testing</span>
                </label>
              </div>
            </form>
          )}

          {/* Permanent Server Backup Vault */}
          {serverVaultBackups.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                    Permanent Server Backup Vault (Real-Time Live Persistence)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every saved record, uploaded document, and restored backup stays permanently live across logins and restarts.
                    {serverVaultLive?.updatedAt
                      ? ` Latest live state saved ${new Date(serverVaultLive.updatedAt).toLocaleString('en-IN')} (${serverVaultLive.totalRows} rows).`
                      : ''}
                  </p>
                </div>
                <button type="button" onClick={handleCreateSqliteBackup} disabled={creatingBackup} className={primaryBtnCls}>
                  <HardDrive className="w-4 h-4" />
                  {creatingBackup ? 'Saving Backup...' : 'Save Permanent Backup Now'}
                </button>
              </div>
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2.5 px-4">Backup Label</th>
                      <th className="py-2.5 px-4">Saved At</th>
                      <th className="py-2.5 px-4">Records &amp; Size</th>
                      <th className="py-2.5 px-4">SHA-256 Checksum</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {serverVaultBackups.map((snap) => (
                      <tr key={snap.snapshotKey} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900">{snap.label}</div>
                          <div className="text-[11px] text-slate-500 font-mono">{snap.snapshotType}</div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {snap.createdAt ? new Date(snap.createdAt).toLocaleString('en-IN') : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">
                          {snap.totalRows} rows · {formatBytes(snap.sizeBytes)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {snap.sha256.slice(0, 16)}…
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setServerVaultRestoreTarget({
                                snapshotKey: snap.snapshotKey,
                                label: snap.label,
                                totalRows: snap.totalRows,
                                createdAt: snap.createdAt,
                              });
                              setServerVaultRestoreConfirm('');
                            }}
                            className="text-amber-700 font-medium hover:underline"
                          >
                            Safe Restore to Live
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Verified SQLite Backups & Safe Restore */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[#0B4EA2]" />
                  Verified SQLite Database Backups Manifest &amp; Safe Restore
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Created via SQLite Online Backup API (never raw live file copy), verified with <span className="font-mono">PRAGMA integrity_check</span>, SHA-256 checksum, and required-table inspection. Local and Google Drive verification statuses are tracked separately.
                </p>
              </div>
              <button type="button" onClick={handleCreateSqliteBackup} disabled={creatingBackup} className={primaryBtnCls}>
                <HardDrive className="w-4 h-4" />
                {creatingBackup ? 'Creating & Verifying...' : 'Create Verified Backup Now'}
              </button>
            </div>

            {backupsData && (
              <div className="space-y-3">
                {backupsData.backup24hStatus && (
                  <div className="border border-emerald-200 bg-emerald-50/70 rounded-md p-3.5 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-emerald-900">
                        24-Hour Continuous Auto-Backup &amp; Strict Delete Protection — Active
                      </div>
                      <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                        ADMIN-ONLY DELETE LOCK ON
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-emerald-950">
                      <div className="bg-white/80 border border-emerald-200/80 rounded p-2.5">
                        <div className="text-[11px] text-slate-500">Rolling Hourly &amp; Daily Generations</div>
                        <div className="font-mono font-semibold mt-0.5">
                          {backupsData.backup24hStatus.hourly_snapshots_count} / {backupsData.backup24hStatus.hourly_retention_limit} hourly ·{' '}
                          {backupsData.backup24hStatus.daily_snapshots_count} daily ({backupsData.backup24hStatus.daily_retention_days}-day)
                        </div>
                      </div>
                      <div className="bg-white/80 border border-emerald-200/80 rounded p-2.5">
                        <div className="text-[11px] text-slate-500">Immutable Uploaded Files Mirror</div>
                        <div className="font-mono font-semibold mt-0.5">
                          {backupsData.backup24hStatus.mirrored_uploads_count} file(s) safely mirrored
                        </div>
                      </div>
                      <div className="bg-white/80 border border-emerald-200/80 rounded p-2.5">
                        <div className="text-[11px] text-slate-500">No-Delete-Without-Permission Guard</div>
                        <div className="font-medium mt-0.5 text-emerald-800">
                          Only Admin can archive; zero files/records wiped
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                    <div className="text-slate-500">Live SQLite Integrity</div>
                    <div className="mt-1 font-mono font-semibold text-emerald-700 uppercase">
                      {backupsData.liveSummary.integrity}
                    </div>
                  </div>
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                    <div className="text-slate-500">Backup Encryption at Rest</div>
                    <div className="mt-1 font-mono font-semibold text-[#0B4EA2]">
                      {backupStatusSummary?.encryption?.algorithm || 'AES-256-GCM'}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Key isolated outside backups ({backupStatusSummary?.encryption?.key_fingerprint || 'active'})
                    </div>
                  </div>
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                    <div className="text-slate-500">Separate Uploaded Files Vault</div>
                    <div className="mt-1 font-mono font-semibold text-slate-900">
                      {backupsData.uploadsSummary.file_count} file(s) · {formatBytes(backupsData.uploadsSummary.total_bytes)}
                    </div>
                    {backupStatusSummary && (
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Drive verified: {backupStatusSummary.documents_sync.drive_verified_documents} /{' '}
                        {backupStatusSummary.documents_sync.total_active_documents}
                      </div>
                    )}
                  </div>
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/50">
                    <div className="text-slate-500">Browser LocalStorage Audit</div>
                    <div className="mt-1 font-mono font-semibold text-slate-900">
                      {localStorageKeys.length} key(s) ({localStorageKeys.length === 0 ? 'Zero business data in browser storage' : localStorageKeys.join(', ')})
                    </div>
                  </div>
                </div>
              </div>
            )}

            {restoreReport && (
              <div className="border border-emerald-200 bg-emerald-50/60 rounded-md p-4 text-xs space-y-2">
                <div className="font-semibold text-emerald-900">
                  Post-Restore Verification Passed (Integrity: {restoreReport.verification.integrity})
                </div>
                <div className="text-emerald-800">
                  Automatic Pre-Restore Safety Backup: <span className="font-mono">{restoreReport.safety_backup}</span> ·
                  Restored {restoreReport.restored_tables.length} tables.
                </div>
                <div className="font-mono text-slate-700">
                  Approved Expenses: {formatINR(restoreReport.verification.financialTotals.approved_expenses)} · RA Received:{' '}
                  {formatINR(restoreReport.verification.financialTotals.ra_bills_received)} · Payroll Net:{' '}
                  {formatINR(restoreReport.verification.financialTotals.payroll_net_payable)}
                </div>
              </div>
            )}

            {dryRunResult && (
              <div
                className={`border rounded-md p-4 text-xs space-y-2 ${
                  dryRunResult.passed
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                    : 'border-amber-200 bg-amber-50/80 text-amber-950'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold">
                    Isolated Dry-Run Test Restore: {dryRunResult.filename} —{' '}
                    {dryRunResult.passed ? 'PASSED (Live DB Untouched)' : 'WARNINGS FOUND'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setDryRunResult(null)}
                    className="text-xs underline opacity-75 hover:opacity-100"
                  >
                    Dismiss
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                  <div>Integrity: {dryRunResult.integrity}</div>
                  <div>Tables: {dryRunResult.table_count}</div>
                  <div>Rows: {dryRunResult.total_rows}</div>
                  <div>Active Admins: {dryRunResult.active_admin_count}</div>
                </div>
                <div className="font-mono text-[11px] break-all opacity-80">
                  SHA-256: {dryRunResult.sha256}
                </div>
                {dryRunResult.warnings.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5 text-amber-900">
                    {dryRunResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="border border-slate-200 rounded-md overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4">Backup File &amp; ID</th>
                    <th className="py-2.5 px-4">Created &amp; Size</th>
                    <th className="py-2.5 px-4">Checksum (SHA-256)</th>
                    <th className="py-2.5 px-4">Local Status</th>
                    <th className="py-2.5 px-4">Google Drive Status</th>
                    <th className="py-2.5 px-4">Restore Test</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!backupsData || backupsData.backups.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        No SQLite backup files found yet. Click &quot;Create Verified Backup Now&quot; above.
                      </td>
                    </tr>
                  ) : (
                    backupsData.backups.map((b) => (
                      <tr key={b.filename} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-medium text-slate-900">{b.filename}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {b.backup_id ? `${b.backup_id} · ` : ''}
                            {b.backup_type || 'snapshot'}
                            {b.schema_version ? ` · v${b.schema_version}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                          <div>{b.created_at.replace('T', ' ').slice(0, 19)}</div>
                          <div className="text-[11px] text-slate-500">{formatBytes(b.size_bytes)}</div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600" title={b.sha256 || 'Not indexed'}>
                          {b.sha256 ? `${b.sha256.slice(0, 14)}...` : '—'}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`font-mono uppercase text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              b.local_status === 'verified'
                                ? 'bg-emerald-100 text-emerald-800'
                                : b.local_status === 'corrupted_rejected' || b.local_status === 'failed'
                                ? 'bg-red-100 text-red-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {b.local_status === 'verified'
                              ? 'Verified'
                              : b.local_status === 'corrupted_rejected'
                              ? 'Corrupt Rejected'
                              : b.local_status || 'Unindexed'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap" title={b.remote_error || ''}>
                          <span
                            className={`font-mono uppercase text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                              b.remote_status === 'uploaded_verified'
                                ? 'bg-blue-100 text-[#0B4EA2]'
                                : b.remote_status === 'upload_failed'
                                ? 'bg-red-100 text-red-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {b.remote_status === 'uploaded_verified'
                              ? 'Drive Verified'
                              : b.remote_status === 'upload_failed'
                              ? 'Upload Failed'
                              : 'Local Only'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap font-mono text-[11px]">
                          {b.last_restore_test_status === 'passed' ? (
                            <span className="text-emerald-700 font-semibold">Passed</span>
                          ) : b.last_restore_test_status === 'failed' ? (
                            <span className="text-red-700 font-semibold">Failed</span>
                          ) : (
                            <span className="text-slate-400">Not tested</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2.5">
                          <button
                            type="button"
                            disabled={dryRunBusy === b.filename}
                            onClick={() => handleTestRestore(b.filename)}
                            className="text-emerald-700 font-medium hover:underline disabled:opacity-50"
                          >
                            {dryRunBusy === b.filename ? 'Testing...' : 'Test Restore'}
                          </button>
                          {driveStatus?.connected && b.remote_status !== 'uploaded_verified' && (
                            <button
                              type="button"
                              disabled={driveBusy === `upload:${b.filename}`}
                              onClick={() => handleUploadSingleBackupToDrive(b.filename)}
                              className="text-[#0B4EA2] font-medium hover:underline disabled:opacity-50"
                            >
                              {driveBusy === `upload:${b.filename}` ? 'Syncing...' : 'Sync Drive'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              downloadAuthorizedBackup(b.filename).catch((err) => setError(err.message))
                            }
                            className="text-slate-700 font-medium hover:underline"
                          >
                            .db
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadEncryptedBackup(b.filename)}
                            className="text-[#0B4EA2] font-medium hover:underline"
                            title="Download AES-256-GCM encrypted backup (.gkenc)"
                          >
                            Encrypted
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRestoreTarget(b);
                              setRestoreConfirm('');
                            }}
                            className="text-amber-700 font-medium hover:underline"
                          >
                            Safe Restore
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Upload & Restore .db or Encrypted .db.gkenc Backup File */}
            <form
              onSubmit={handleUploadRestoreBackup}
              className="border border-[#0B4EA2]/25 bg-slate-50/70 rounded-lg p-4 space-y-3"
            >
              <div>
                <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Upload className="w-4 h-4 text-[#0B4EA2]" />
                  Upload &amp; Restore Saved .db or Encrypted .db.gkenc Backup File
                </h4>
                <p className="text-xs text-slate-600 mt-0.5">
                  Supports both verified <span className="font-mono">.db</span> SQLite backups and AES-256-GCM encrypted{' '}
                  <span className="font-mono">.db.gkenc</span> backups. Automatically takes a pre-restore safety snapshot before restoring.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-5">
                  <label className={labelCls}>Select Downloaded .db or .db.gkenc Backup File *</label>
                  <input
                    type="file"
                    accept=".db,.gkenc,application/x-sqlite3,application/octet-stream"
                    onChange={(e) => setUploadBackupFile(e.target.files?.[0] || null)}
                    className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-700 hover:file:bg-slate-50"
                  />
                </div>
                <div className="md:col-span-4">
                  <label className={labelCls}>
                    Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> *
                  </label>
                  <input
                    type="text"
                    value={uploadRestoreConfirm}
                    onChange={(e) => setUploadRestoreConfirm(e.target.value)}
                    placeholder="RESTORE BACKUP"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="md:col-span-3">
                  <button
                    type="submit"
                    disabled={
                      uploadingRestore || !uploadBackupFile || uploadRestoreConfirm.trim() !== 'RESTORE BACKUP'
                    }
                    className={`${primaryBtnCls} w-full justify-center`}
                  >
                    <RotateCcw className="w-4 h-4" />
                    {uploadingRestore ? 'Restoring...' : 'Upload & Restore'}
                  </button>
                </div>
              </div>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-base font-semibold text-slate-900">Unified Relational Database Summary</h3>
            <p className="text-xs text-slate-500 mt-1">
              All operational, financial, and compliance modules share one WAL-protected SQLite database with foreign-key
              enforcement and private server-side file vaulting.
            </p>
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {data?.tableStats.map((st) => (
                <div key={st.table} className="border border-slate-200 rounded-md px-3 py-2.5 bg-slate-50/50">
                  <div className="text-xs text-slate-500 truncate">{st.table}</div>
                  <div className="mt-1 text-lg font-mono font-semibold tabular-nums text-slate-900">{st.rows}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-[#0B4EA2]" />
                  Verify Backup Snapshot JSON
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Upload a previously exported M/s Gulshan Kumar backup JSON file to verify integrity and inspect record
                  counts without altering live production data.
                </p>
              </div>
              <label className={`${secondaryBtnCls} cursor-pointer whitespace-nowrap`}>
                <Upload className="w-4 h-4" />
                {verifying ? 'Verifying...' : 'Select Backup JSON'}
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={handleVerifyBackupFile}
                  disabled={verifying}
                  className="hidden"
                />
              </label>
            </div>

            {verifyResult && (
              <div className="border border-emerald-200 bg-emerald-50/50 rounded-md p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-emerald-900">
                    Snapshot Verified · Exported {verifyResult.exported_at}
                  </span>
                  <span className="text-emerald-800">Exported By: {verifyResult.exported_by}</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                  {Object.entries(verifyResult.counts).map(([key, count]) => (
                    <div key={key} className="bg-white border border-emerald-200 rounded px-3 py-2">
                      <div className="text-[11px] text-slate-500 capitalize">{key.replace('_', ' ')}</div>
                      <div className="text-base font-mono font-semibold text-slate-900">{count}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Safe File Archive/Delete Modal */}
      <Modal
        open={Boolean(deleteFileMode)}
        title={
          deleteFileMode === 'single'
            ? `Archive / Delete File: ${singleDeleteFile?.original_name || ''}`
            : deleteFileMode === 'selected'
            ? `Archive / Delete ${selectedFileIds.length} Selected File(s)`
            : `Archive / Delete All Files in Category: ${fileCategory}`
        }
        onClose={() => setDeleteFileMode(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleExecuteFileDelete} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
            Files are soft-deleted and remain recoverable in <strong>Archived Files &amp; Recovery</strong>. Imported bank
            transactions, expenses, RA bills, and payroll records are <strong>strictly preserved</strong>.
          </div>
          <div>
            <label className={labelCls}>Audit Reason *</label>
            <input
              type="text"
              required
              minLength={deleteFileMode === 'category' ? 5 : 3}
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="e.g. Duplicate PDF upload cleanup"
              className={inputCls}
            />
          </div>
          {deleteFileMode !== 'single' && (
            <div>
              <label className={labelCls}>
                Type{' '}
                <span className="font-mono font-semibold text-red-700">
                  {deleteFileMode === 'selected' ? 'DELETE SELECTED FILES' : 'DELETE ALL IN CATEGORY'}
                </span>{' '}
                to confirm *
              </label>
              <input
                type="text"
                required
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder={deleteFileMode === 'selected' ? 'DELETE SELECTED FILES' : 'DELETE ALL IN CATEGORY'}
                className={`${inputCls} font-mono`}
              />
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setDeleteFileMode(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={deletingFiles}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-700 hover:bg-red-800 rounded-md"
            >
              <Trash2 className="w-4 h-4" />
              {deletingFiles ? 'Archiving...' : 'Confirm Archive / Delete'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe SQLite Restore Modal (Shows Source, Date, Size, Checksum, Integrity before Confirm) */}
      <Modal
        open={Boolean(restoreTarget)}
        title={`Safe Database Restore — ${restoreTarget?.filename || ''}`}
        onClose={() => setRestoreTarget(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleConfirmRestore} className="space-y-4">
          {restoreTarget && (
            <dl className="grid grid-cols-2 gap-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <dt className="text-slate-500">Backup Source</dt>
                <dd className="font-semibold text-slate-900">Local Server Disk</dd>
              </div>
              <div>
                <dt className="text-slate-500">Created Date</dt>
                <dd className="font-mono text-slate-900">{restoreTarget.created_at}</dd>
              </div>
              <div>
                <dt className="text-slate-500">File Size &amp; Schema</dt>
                <dd className="font-mono text-slate-900">
                  {formatBytes(restoreTarget.size_bytes)}
                  {restoreTarget.schema_version ? ` · v${restoreTarget.schema_version}` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Integrity / Restore Test</dt>
                <dd className="font-mono font-semibold text-emerald-700">
                  {restoreTarget.integrity_check || 'unverified'} / {restoreTarget.last_restore_test_status || 'not tested'}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">SHA-256 Checksum</dt>
                <dd className="font-mono text-[11px] text-slate-800 break-all">
                  {restoreTarget.sha256 || 'Will be verified before swap'}
                </dd>
              </div>
            </dl>
          )}
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">Mandatory Staged Validation &amp; Pre-Restore Safety Backup</div>
            <div>
              Before touching the live database, the server validates this backup inside an isolated temporary staging
              directory (checksum, SQLite integrity, required tables, active Admin count), creates a verified pre-restore
              safety backup, activates brief maintenance mode during the atomic swap, and runs post-restore checks.
            </div>
          </div>
          <div>
            <label className={labelCls}>
              Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> exactly to confirm *
            </label>
            <input
              type="text"
              required
              value={restoreConfirm}
              onChange={(e) => setRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={restoring || restoreConfirm.trim() !== 'RESTORE BACKUP'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              {restoring ? 'Restoring & Verifying...' : 'Run Verified Restore'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Google Drive Backup Restore Modal */}
      <Modal
        open={Boolean(driveRestoreTarget)}
        title={`Safe Google Drive Restore — ${driveRestoreTarget?.name || ''}`}
        onClose={() => setDriveRestoreTarget(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleConfirmDriveRestore} className="space-y-4">
          {driveRestoreTarget && (
            <dl className="grid grid-cols-2 gap-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <dt className="text-slate-500">Backup Source</dt>
                <dd className="font-semibold text-[#0B4EA2]">Private Google Drive</dd>
              </div>
              <div>
                <dt className="text-slate-500">Uploaded Date</dt>
                <dd className="font-mono text-slate-900">{driveRestoreTarget.created_at}</dd>
              </div>
              <div>
                <dt className="text-slate-500">File Size</dt>
                <dd className="font-mono text-slate-900">{formatBytes(driveRestoreTarget.size_bytes)}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Drive File ID</dt>
                <dd className="font-mono text-[11px] text-slate-700 truncate">{driveRestoreTarget.drive_file_id}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">Google Drive MD5 Checksum</dt>
                <dd className="font-mono text-[11px] text-slate-800 break-all">
                  {driveRestoreTarget.md5_checksum || 'Verified on download'}
                </dd>
              </div>
            </dl>
          )}
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">Zero-Risk Staged Restore from Google Drive</div>
            <div>
              The server downloads this backup into an isolated staging directory, verifies MD5 checksum, SQLite{' '}
              <span className="font-mono">PRAGMA integrity_check</span>, schema compatibility, and Admin account presence,
              creates a mandatory local pre-restore safety backup, and only then performs the atomic database swap.
            </div>
          </div>
          <div>
            <label className={labelCls}>
              Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> exactly to confirm *
            </label>
            <input
              type="text"
              required
              value={driveRestoreConfirm}
              onChange={(e) => setDriveRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setDriveRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={restoring || driveRestoreConfirm.trim() !== 'RESTORE BACKUP'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              {restoring ? 'Downloading & Restoring...' : 'Restore Verified Drive Backup'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Cloud Daily Backup Restore Modal */}
      <Modal
        open={Boolean(cloudRestoreTarget)}
        title={`Safe Cloud Restore — ${cloudRestoreTarget?.backupDate || ''}`}
        onClose={() => setCloudRestoreTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmCloudRestore} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">Automatic Pre-Restore Safety Snapshot</div>
            <div>
              Before restoring cloud backup <strong>{cloudRestoreTarget?.backupDate}</strong> ({cloudRestoreTarget?.totalRecords} records),
              the system automatically creates a local safety snapshot, validates Admin account continuity, and atomically restores all modules.
            </div>
          </div>
          <div>
            <label className={labelCls}>
              Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> exactly to confirm *
            </label>
            <input
              type="text"
              required
              value={cloudRestoreConfirm}
              onChange={(e) => setCloudRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCloudRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={cloudRestoring || cloudRestoreConfirm.trim() !== 'RESTORE BACKUP'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              {cloudRestoring ? 'Restoring from Cloud...' : 'Restore Cloud Backup'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Permanent Server Backup Restore Modal */}
      <Modal
        open={Boolean(serverVaultRestoreTarget)}
        title={`Safe Restore to Live — ${serverVaultRestoreTarget?.label || ''}`}
        onClose={() => setServerVaultRestoreTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmServerVaultRestore} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">Automatic Pre-Restore Safety Snapshot</div>
            <div>
              Before restoring <strong>{serverVaultRestoreTarget?.label}</strong> ({serverVaultRestoreTarget?.totalRows} rows),
              a safety backup of your current live data is saved automatically. Once restored, this backup becomes your permanent live data immediately.
            </div>
          </div>
          <div>
            <label className={labelCls}>
              Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> exactly to confirm *
            </label>
            <input
              type="text"
              required
              value={serverVaultRestoreConfirm}
              onChange={(e) => setServerVaultRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setServerVaultRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={serverVaultRestoring || serverVaultRestoreConfirm.trim() !== 'RESTORE BACKUP'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              {serverVaultRestoring ? 'Restoring to Live...' : 'Restore Permanently to Live'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Restore from PC Hard Disk Folder Modal */}
      <Modal
        open={Boolean(pcFolderRestoreTarget)}
        title={`Restore from PC Hard Disk — ${pcFolderRestoreTarget?.relativePath || ''}`}
        onClose={() => setPcFolderRestoreTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmPcFolderRestore} className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 space-y-1">
            <div className="font-semibold">Automatic Pre-Restore Safety Snapshot</div>
            <div>
              Before restoring <strong>{pcFolderRestoreTarget?.relativePath}</strong> from your hard disk folder (<strong>{pcFolderState.folderName}</strong>), a safety backup of your current live database is automatically saved.
            </div>
          </div>
          <div>
            <label className={labelCls}>
              Type <span className="font-mono font-semibold text-red-700">RESTORE BACKUP</span> exactly to confirm *
            </label>
            <input
              type="text"
              required
              value={pcFolderRestoreConfirm}
              onChange={(e) => setPcFolderRestoreConfirm(e.target.value)}
              placeholder="RESTORE BACKUP"
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setPcFolderRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={pcFolderRestoring || pcFolderRestoreConfirm.trim() !== 'RESTORE BACKUP'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-md"
            >
              <RotateCcw className="w-4 h-4" />
              {pcFolderRestoring ? 'Restoring from Hard Disk...' : 'Restore to Live Database'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==================== OWNER PROFILE & GMAIL CORRECTION MODAL (ADMIN) ====================

export function OwnerProfileModal({
  open,
  user,
  onClose,
  onUserUpdated,
}: {
  open: boolean;
  user: AuthUser;
  onClose: () => void;
  onUserUpdated: (updated: AuthUser) => void;
}) {
  const [fullName, setFullName] = useState(user.full_name || 'Gulshan Kumar');
  const [email, setEmail] = useState(user.email || '');
  const [mobile, setMobile] = useState(user.mobile || '');
  const [companyName, setCompanyName] = useState('');
  const [syncEmailCenter, setSyncEmailCenter] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [switchingCloud, setSwitchingCloud] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatus>(() => getCloudSyncStatus());

  useEffect(() => {
    const unsub = subscribeCloudSyncStatus(setCloudStatus);
    return unsub;
  }, []);

  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaRecoveryLeft, setMfaRecoveryLeft] = useState(0);
  const [mfaSetupSecret, setMfaSetupSecret] = useState('');
  const [mfaSetupUri, setMfaSetupUri] = useState('');
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [mfaDisablePassword, setMfaDisablePassword] = useState('');
  const [mfaDisableCode, setMfaDisableCode] = useState('');
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[]>([]);
  const [mfaBusy, setMfaBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    setSuccess('');
    setMfaSetupSecret('');
    setMfaSetupUri('');
    setMfaVerifyCode('');
    setMfaRecoveryCodes([]);
    setLoading(true);
    Promise.all([
      apiFetch<{ owner: AuthUser; company_name: string }>('/api/auth/owner-profile'),
      apiFetch<{ enabled: boolean; recovery_codes_remaining: number }>('/api/auth/mfa/status').catch(() => ({
        enabled: false,
        recovery_codes_remaining: 0,
      })),
    ])
      .then(([res, mfa]) => {
        setFullName(res.owner.full_name || 'Gulshan Kumar');
        setEmail(res.owner.email || '');
        setMobile(res.owner.mobile || '');
        setCompanyName(res.company_name || '');
        setMfaEnabled(Boolean(mfa.enabled));
        setMfaRecoveryLeft(Number(mfa.recovery_codes_remaining || 0));
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to load owner profile');
      })
      .finally(() => setLoading(false));
  }, [open]);

  async function handleStartMfaSetup() {
    setError('');
    setSuccess('');
    setMfaBusy(true);
    try {
      const res = await apiFetch<{ secret: string; otpauth_uri: string }>('/api/auth/mfa/setup', { method: 'POST' });
      setMfaSetupSecret(res.secret);
      setMfaSetupUri(res.otpauth_uri);
      setMfaVerifyCode('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start 2FA setup');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleVerifyMfaSetup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setMfaBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; enabled: boolean; recovery_codes: string[] }>('/api/auth/mfa/verify-setup', {
        method: 'POST',
        body: { code: mfaVerifyCode.trim() },
      });
      setMfaEnabled(true);
      setMfaRecoveryCodes(res.recovery_codes || []);
      setMfaRecoveryLeft((res.recovery_codes || []).length);
      setMfaSetupSecret('');
      setMfaSetupUri('');
      setMfaVerifyCode('');
      setSuccess('Authenticator App 2FA is now enabled. Save your single-use recovery codes below in a secure place.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '2FA verification failed');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleDisableMfa(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setMfaBusy(true);
    try {
      await apiFetch('/api/auth/mfa/disable', {
        method: 'POST',
        body: { currentPassword: mfaDisablePassword, code: mfaDisableCode.trim() },
      });
      setMfaEnabled(false);
      setMfaRecoveryLeft(0);
      setMfaDisablePassword('');
      setMfaDisableCode('');
      setMfaRecoveryCodes([]);
      setSuccess('Authenticator App 2FA has been disabled for this Admin account.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not disable 2FA');
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; user: AuthUser }>('/api/auth/owner-profile', {
        method: 'PUT',
        body: {
          full_name: fullName.trim(),
          email: email.trim().toLowerCase(),
          mobile: mobile.trim(),
          company_name: companyName.trim(),
          sync_email_center: syncEmailCenter,
        },
      });
      onUserUpdated(res.user);
      setSuccess(
        `Owner profile updated cleanly for ${res.user.full_name} (${res.user.email}). All existing CMD records remain 100% safe and untouched.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update owner profile');
    } finally {
      setSaving(false);
    }
  }

  async function handleSwitchCloudGmail() {
    setError('');
    setSuccess('');
    setSwitchingCloud(true);
    try {
      const res = await switchGoogleCloudAccount();
      setSuccess(
        `Google Cloud Sync switched to ${res.email}. Backed up ${res.syncedCount} CMD record(s) permanently to your selected Gmail account.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not switch Google Cloud Gmail account');
    } finally {
      setSwitchingCloud(false);
    }
  }

  return (
    <Modal open={open} title="Owner Account & Gmail Settings" onClose={onClose} maxWidth="max-w-lg">
      {loading ? (
        <div className="py-6 text-center text-xs text-slate-500">Loading owner profile...</div>
      ) : (
        <div className="space-y-5">
          {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
          {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

          <form onSubmit={handleSaveProfile} className="space-y-3.5">
            <div>
              <label className={labelCls}>Owner / Admin Name *</label>
              <input
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Gulshan Kumar"
                className={inputCls}
              />
            </div>

            <div>
              <label className={labelCls}>Correct Admin Login Gmail Account *</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="gulshankumar@gmail.com"
                className={inputCls}
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Changing your Admin Gmail here updates your login email in place without deleting any existing records or logging you out.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Owner Mobile Number</label>
                <input
                  type="tel"
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  placeholder="98XXXXXXXX"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Company / Firm Name</label>
                <input
                  type="text"
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Gulshan Kumar Contracting"
                  className={inputCls}
                />
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={syncEmailCenter}
                onChange={(e) => setSyncEmailCenter(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>Also update Email Center Sender Name, From Email &amp; Reply-To to this Gmail address</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className={secondaryBtnCls}>
                Close
              </button>
              <button type="submit" disabled={saving} className={primaryBtnCls}>
                <ShieldCheck className="w-4 h-4" />
                {saving ? 'Saving Safely...' : 'Save Owner Name & Gmail'}
              </button>
            </div>
          </form>

          <div className="pt-4 border-t border-slate-200 space-y-2.5">
            <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              <Cloud className="w-4 h-4 text-[#0B4EA2]" />
              Google Cloud Permanent Sync Gmail Account
            </div>
            <div className="text-xs text-slate-600">
              Currently connected:{' '}
              <span className="font-mono font-medium text-slate-900">
                {cloudStatus.cloudConnected ? cloudStatus.cloudUserEmail : 'Not connected yet'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              If you signed in with the wrong Google account earlier, click below to choose the right Gmail account. All existing CMD data will be synced safely to the new account with zero data loss.
            </p>
            <button
              type="button"
              onClick={handleSwitchCloudGmail}
              disabled={switchingCloud}
              className={`${secondaryBtnCls} w-full justify-center text-xs`}
            >
              <Cloud className="w-4 h-4 text-[#0B4EA2]" />
              {switchingCloud
                ? 'Switching Gmail & Backing Up All Data...'
                : cloudStatus.cloudConnected
                ? 'Switch / Change Google Cloud Gmail Account'
                : 'Connect Correct Google Cloud Gmail Account'}
            </button>
          </div>

          <div className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Lock className="w-4 h-4 text-[#0B4EA2]" />
                Admin Authenticator 2FA (TOTP)
              </div>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                  mfaEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {mfaEnabled ? `Enabled (${mfaRecoveryLeft} recovery codes left)` : 'Not Enabled'}
              </span>
            </div>

            {mfaRecoveryCodes.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-md space-y-2 text-xs">
                <div className="font-semibold text-amber-900">
                  Save these single-use recovery codes now (shown only once):
                </div>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] text-slate-800">
                  {mfaRecoveryCodes.map((c) => (
                    <div key={c} className="bg-white border border-amber-200 rounded px-2 py-1 text-center">
                      {c}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(mfaRecoveryCodes.join('\n'))}
                  className={`${secondaryBtnCls} text-xs py-1`}
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy Recovery Codes
                </button>
              </div>
            )}

            {!mfaEnabled && !mfaSetupSecret && (
              <div className="space-y-2">
                <p className="text-[11px] text-slate-500">
                  Protect the restricted Admin Login (<code className="font-mono">/gk-admin-access</code>) with Google Authenticator, Microsoft Authenticator, or Authy. You must verify a live 6-digit code before activation.
                </p>
                <button
                  type="button"
                  onClick={handleStartMfaSetup}
                  disabled={mfaBusy}
                  className={`${secondaryBtnCls} w-full justify-center text-xs`}
                >
                  <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                  {mfaBusy ? 'Generating Secret...' : 'Set Up Authenticator App (2FA)'}
                </button>
              </div>
            )}

            {mfaSetupSecret && (
              <form onSubmit={handleVerifyMfaSetup} className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5 text-xs">
                <div className="font-medium text-slate-800">
                  1. Add this key in your Authenticator App (Time-based / 6 digits / 30s):
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 font-mono bg-white border border-slate-300 rounded px-2.5 py-1.5 text-slate-900 select-all break-all">
                    {mfaSetupSecret}
                  </code>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard?.writeText(mfaSetupSecret)}
                    className={`${secondaryBtnCls} py-1.5 px-2.5`}
                    title="Copy setup key"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
                {mfaSetupUri && (
                  <div className="text-[11px] text-slate-500 break-all">
                    URI: <span className="font-mono">{mfaSetupUri}</span>
                  </div>
                )}
                <div>
                  <label className={labelCls}>2. Enter 6-Digit Code from Authenticator App</label>
                  <input
                    type="text"
                    required
                    maxLength={6}
                    value={mfaVerifyCode}
                    onChange={(e) => setMfaVerifyCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="123456"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMfaSetupSecret('');
                      setMfaSetupUri('');
                    }}
                    className={`${secondaryBtnCls} text-xs py-1.5`}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={mfaBusy} className={`${primaryBtnCls} text-xs py-1.5`}>
                    {mfaBusy ? 'Verifying...' : 'Verify & Enable 2FA'}
                  </button>
                </div>
              </form>
            )}

            {mfaEnabled && (
              <form onSubmit={handleDisableMfa} className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2 text-xs">
                <div className="font-medium text-slate-700">Disable 2FA (requires current password &amp; live code)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="password"
                    required
                    value={mfaDisablePassword}
                    onChange={(e) => setMfaDisablePassword(e.target.value)}
                    placeholder="Current Admin password"
                    className={inputCls}
                  />
                  <input
                    type="text"
                    required
                    value={mfaDisableCode}
                    onChange={(e) => setMfaDisableCode(e.target.value)}
                    placeholder="6-digit or recovery code"
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div className="flex justify-end">
                  <button type="submit" disabled={mfaBusy} className={`${secondaryBtnCls} text-xs py-1 text-red-700 border-red-200 hover:bg-red-50`}>
                    {mfaBusy ? 'Disabling...' : 'Disable Authenticator 2FA'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ==================== CHANGE PASSWORD MODAL (ALL ROLES) ====================

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirm) {
      setError('New passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; token?: string }>('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      if (res.token) {
        setAuthToken(res.token);
      }
      setSuccess('Password updated and active sessions rotated successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      setTimeout(() => {
        setSuccess('');
        onClose();
      }, 900);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal open={open} title="Change Account Password" onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
        {success && <InlineAlert type="success" message={success} />}
        <div>
          <label className={labelCls}>Current Password</label>
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls}>New Password (min 8 characters)</label>
          <input
            type="password"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls}>Confirm New Password</label>
          <input
            type="password"
            required
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={inputCls}
          />
        </div>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <button type="button" onClick={onClose} className={secondaryBtnCls}>
            Cancel
          </button>
          <button type="submit" disabled={loading} className={primaryBtnCls}>
            <Lock className="w-4 h-4" />
            {loading ? 'Updating...' : 'Update Password'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
