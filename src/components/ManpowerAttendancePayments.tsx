import React, { useEffect, useRef, useState } from 'react';
import { Plus, Pencil, Check, Upload, MessageSquare, Send, ShieldCheck, ArrowRight, ArrowLeftRight, AlertTriangle, Clock, CheckCircle2, Landmark, Copy, Trash2, ScanText, Fingerprint, GitMerge, History, Loader2, IdCard, IndianRupee, X } from 'lucide-react';
import { apiFetch, computeClearFields, isSupervisorUser, type AuthUser } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { WorkerBankDetailsPanel } from './WorkerBankAccountsModule';
import { WorkerDocumentAiModal } from './WorkerDocumentAiModal';
import {
  PunchingMachineWorkersPanel,
  QuickRenameWorkerModal,
  type QuickRenameTarget,
} from './PunchingMachineWorkersPanel';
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
}

// ==================== MANPOWER MANAGEMENT ====================

interface WorkerRow {
  id: number;
  staff_code?: string;
  name: string;
  father_name?: string;
  designation?: string;
  skill_category?: string;
  mobile: string;
  date_of_birth?: string;
  address: string;
  daily_wage: number;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string | null;
  work_type: string;
  joining_date: string;
  is_active: number;
  aadhaar_masked?: string;
  aadhaar_status?: string;
  pan_number?: string;
  bank_account_number?: string;
  bank_ifsc?: string;
  bank_name?: string;
  uan_number?: string;
  esic_ip_number?: string;
  pmjjby_enrolled?: number;
  pmsby_enrolled?: number;
  pf_applicable?: number;
  esi_applicable?: number;
  gate_pass_number?: string;
  gate_pass_company?: string;
  gate_pass_expiry?: string;
  gate_pass_status?: string;
  staff_email: string | null;
  doc_count: number;
}

interface DuplicateMatchInfo {
  worker_id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation?: string;
  location_name: string;
  work_order_number: string | null;
  match_type: 'POSSIBLE_DUPLICATE' | 'VERIFY_WORKER_DETAILS';
  warning_label: string;
  reason: string;
}

interface DuplicateWorkerBriefUI {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  designation?: string;
  location_name: string;
  work_order_number: string | null;
  is_active: number;
  attendance_count?: number;
  payment_count?: number;
  document_count?: number;
  has_bank_account?: boolean;
}

interface DuplicateScanPair {
  pair_key: string;
  worker_a: DuplicateWorkerBriefUI;
  worker_b: DuplicateWorkerBriefUI;
  match_type: 'POSSIBLE_DUPLICATE' | 'VERIFY_WORKER_DETAILS';
  warning_label: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Ignored';
  review_status: 'Pending' | 'Approved' | 'Ignored' | 'Confirmed Same Person' | 'Confirmed Different People';
  review_notes: string;
  reviewed_by_name: string;
  reviewed_at: string | null;
}

interface DuplicateNameGroupUI {
  normalized_name: string;
  display_name: string;
  workers: DuplicateWorkerBriefUI[];
  pairs: DuplicateScanPair[];
  pending_pair_count: number;
  approved_pair_count: number;
  ignored_pair_count: number;
  recommended_master_id: number;
}

interface BulkPreviewRow {
  row_number: number;
  name: string;
  father_name: string;
  mobile: string;
  date_of_birth: string;
  address: string;
  designation: string;
  skill_category: string;
  work_type: string;
  daily_wage: number;
  joining_date: string;
  pan_number: string;
  uan_number: string;
  esic_ip_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_name: string;
  gate_pass_number: string;
  gate_pass_company: string;
  gate_pass_expiry: string;
  is_duplicate: boolean;
  duplicate_status?: 'NONE' | 'POSSIBLE_DUPLICATE' | 'VERIFY_WORKER_DETAILS';
  warning_label?: string | null;
  duplicate_reason: string;
  matched_workers?: Array<{
    worker_id: number;
    staff_code: string;
    name: string;
    date_of_birth: string;
    mobile: string;
    location_name: string;
  }>;
  existing_worker_id: number | null;
  existing_dob?: string;
  existing_mobile?: string;
  confirm_save_new?: boolean;
}

interface WorkerCorrectionRow {
  id: number;
  worker_id: number;
  worker_name: string;
  staff_code?: string;
  location_name: string;
  category: string;
  message: string;
  status: string;
  admin_response: string;
  created_at: string;
  resolved_at: string | null;
}

export function ManpowerModule({ user }: { user: AuthUser }) {
  const { activeContract, activeContractId } = useActiveWorkOrder();
  const isAdmin = user.role === 'admin';
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [filterLoc, setFilterLoc] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<WorkerRow | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WorkerRow | null>(null);
  const [removeReason, setRemoveReason] = useState('');
  const [removingWorker, setRemovingWorker] = useState(false);
  const [profileTab, setProfileTab] = useState<'profile' | 'bank'>('profile');
  const [aiDocOpen, setAiDocOpen] = useState(false);
  const [aiPreselectedWorker, setAiPreselectedWorker] = useState<{ id: number; staff_code?: string; name: string } | null>(null);
  const [machineWorkersOpen, setMachineWorkersOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<QuickRenameTarget | null>(null);
  const canAccessBankDetails = !isSupervisorUser(user) && (user.role === 'admin' || user.role === 'manager');
  const canEditWorkers =
    user.role === 'admin' ||
    (user.role === 'manager' && !isSupervisorUser(user) && (user.granular_permissions?.workers_edit ?? true));

  const canReviewDuplicates =
    user.role === 'admin' || (user.role === 'manager' && /\bhr\b/i.test(user.sub_role || ''));
  const canManageDuplicates = user.role === 'admin';
  const [dupWarning, setDupWarning] = useState<{
    status: string;
    warning_label: string;
    message: string;
    matches: DuplicateMatchInfo[];
  } | null>(null);
  const [liveDupMatches, setLiveDupMatches] = useState<DuplicateMatchInfo[]>([]);
  const [liveDupChecking, setLiveDupChecking] = useState(false);
  const [savingWorker, setSavingWorker] = useState(false);

  // Duplicate Management modal state (Pending / Ignored / Merged)
  const [dupReviewOpen, setDupReviewOpen] = useState(false);
  const [dupScanLoading, setDupScanLoading] = useState(false);
  const [dupScanPairs, setDupScanPairs] = useState<DuplicateScanPair[]>([]);
  const [dupScanGroups, setDupScanGroups] = useState<DuplicateNameGroupUI[]>([]);
  const [groupMasterChoice, setGroupMasterChoice] = useState<Record<string, number>>({});
  const [groupMergeSelected, setGroupMergeSelected] = useState<Record<string, number[]>>({});
  const [dupSummary, setDupSummary] = useState({
    total_pairs: 0,
    total_groups: 0,
    possible_duplicates: 0,
    verify_details: 0,
    pending_review: 0,
    approved_pairs: 0,
    ignored_pairs: 0,
    merged_records: 0,
  });
  const [dupNotes, setDupNotes] = useState<Record<string, string>>({});
  const [dupActionBusy, setDupActionBusy] = useState<string | null>(null);
  const [dupModalTab, setDupModalTab] = useState<'pending' | 'approved' | 'ignored' | 'merged'>('pending');
  const [recoveringMergeId, setRecoveringMergeId] = useState<number | null>(null);
  const [mergeHistory, setMergeHistory] = useState<
    Array<{
      id: number;
      primary_worker_id: number;
      primary_staff_code: string;
      primary_name: string;
      duplicate_worker_id: number;
      duplicate_staff_code: string;
      duplicate_name: string;
      match_type: string;
      verification_notes: string;
      filled_fields_json: string;
      transfer_summary_json: string;
      pre_merge_backup_filename?: string;
      merge_batch_id?: string;
      merged_by_name: string;
      merged_at: string;
      recovered_at?: string | null;
      recovered_by_name?: string;
    }>
  >([]);
  const [mergeHistoryLoading, setMergeHistoryLoading] = useState(false);

  // Two-Step Verify & Merge Modal State (supports 1 or multiple duplicate records into chosen Master Worker ID)
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeLoading, setMergeLoading] = useState(false);
  const [mergeExecuting, setMergeExecuting] = useState(false);
  const [mergeError, setMergeError] = useState('');
  const [mergeVerifiedChecked, setMergeVerifiedChecked] = useState(false);
  const [mergeNotes, setMergeNotes] = useState('');
  const [mergePreview, setMergePreview] = useState<{
    primary_worker: {
      id: number;
      staff_code: string;
      name: string;
      father_name: string;
      date_of_birth: string;
      mobile: string;
      designation: string;
      daily_wage: number;
      location_name: string;
      work_order_number: string | null;
      aadhaar_masked: string;
      pan_number: string;
      uan_number: string;
      esic_ip_number: string;
      is_active: number;
      bank_account: {
        id: number;
        record_code: string;
        bank_name: string;
        ifsc_code: string;
        branch_name: string;
        account_number_masked: string;
        verification_status: string;
      } | null;
      counts: {
        attendance: number;
        labour_payments: number;
        labour_payments_total: number;
        advances?: number;
        advances_total?: number;
        documents: number;
        leaves: number;
        gate_passes: number;
        payroll_items: number;
        deductions: number;
        biometric_mappings: number;
        selfie_punches: number;
        files: number;
        total_linked: number;
      };
    };
    duplicate_worker: {
      id: number;
      staff_code: string;
      name: string;
      father_name: string;
      date_of_birth: string;
      mobile: string;
      designation: string;
      daily_wage: number;
      location_name: string;
      work_order_number: string | null;
      aadhaar_masked: string;
      pan_number: string;
      uan_number: string;
      esic_ip_number: string;
      is_active: number;
      bank_account: {
        id: number;
        record_code: string;
        bank_name: string;
        ifsc_code: string;
        branch_name: string;
        account_number_masked: string;
        verification_status: string;
      } | null;
      counts: {
        attendance: number;
        labour_payments: number;
        labour_payments_total: number;
        advances?: number;
        advances_total?: number;
        documents: number;
        leaves: number;
        gate_passes: number;
        payroll_items: number;
        deductions: number;
        biometric_mappings: number;
        selfie_punches: number;
        files: number;
        total_linked: number;
      };
    };
    duplicate_workers?: Array<{
      id: number;
      staff_code: string;
      name: string;
      father_name: string;
      date_of_birth: string;
      mobile: string;
      designation: string;
      daily_wage: number;
      location_name: string;
      work_order_number: string | null;
      aadhaar_masked: string;
      pan_number: string;
      uan_number: string;
      esic_ip_number: string;
      is_active: number;
      bank_account: {
        id: number;
        record_code: string;
        bank_name: string;
        ifsc_code: string;
        branch_name: string;
        account_number_masked: string;
        verification_status: string;
      } | null;
      counts: {
        attendance: number;
        labour_payments: number;
        labour_payments_total: number;
        advances?: number;
        advances_total?: number;
        documents: number;
        leaves: number;
        gate_passes: number;
        payroll_items: number;
        deductions: number;
        biometric_mappings: number;
        selfie_punches: number;
        files: number;
        total_linked: number;
      };
    }>;
    recommended_primary_id: number;
    match_type: string;
    warning_label: string;
    match_reason: string;
    matched_fields: string[];
    differing_fields: string[];
    fields_to_backfill: Array<{ field: string; label: string; value: string; source_staff_code?: string }>;
    transfer_plan: {
      attendance_to_move: number;
      attendance_date_conflicts: number;
      labour_payments_to_move: number;
      labour_payments_duplicate_excluded?: number;
      advances_to_move?: number;
      documents_to_move: number;
      leaves_to_move: number;
      gate_passes_to_move: number;
      payroll_items_to_move: number;
      payroll_run_conflicts: number;
      deductions_to_move: number;
      biometric_mappings_to_move: number;
      selfie_punches_to_move: number;
      files_to_move: number;
      bank_account_action: string;
      bank_account_note: string;
    };
    warnings: string[];
  } | null>(null);

  // Bulk Excel/CSV worker master import state
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkLocId, setBulkLocId] = useState('');
  const [bulkConId, setBulkConId] = useState('');
  const [bulkParsing, setBulkParsing] = useState(false);
  const [bulkCommitting, setBulkCommitting] = useState(false);
  const [allowUpdateExisting, setAllowUpdateExisting] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<{
    filename: string;
    validRows: BulkPreviewRow[];
    errorRows: Array<{ row_number: number; name: string; mobile: string; errors: string[] }>;
    stats: {
      total_parsed: number;
      new_workers: number;
      duplicate_workers: number;
      possible_duplicates?: number;
      verify_details?: number;
      invalid_rows: number;
    };
  } | null>(null);

  // Worker Correction Requests modal state
  const [corrOpen, setCorrOpen] = useState(false);
  const [corrections, setCorrections] = useState<WorkerCorrectionRow[]>([]);
  const [corrReply, setCorrReply] = useState<Record<number, string>>({});

  // Single-worker quick Gate Pass modal + All-Workers Bulk Gate Pass modal state
  const [gpQuickTarget, setGpQuickTarget] = useState<WorkerRow | null>(null);
  const [gpQuickForm, setGpQuickForm] = useState({
    gate_pass_number: '',
    gate_pass_expiry: '',
    gate_pass_company: '',
    gate_pass_status: 'Pending',
  });
  const [gpQuickSaving, setGpQuickSaving] = useState(false);

  const [gpBulkOpen, setGpBulkOpen] = useState(false);
  const [gpBulkSearch, setGpBulkSearch] = useState('');
  const [gpBulkOnlyMissing, setGpBulkOnlyMissing] = useState(false);
  const [gpBulkEdits, setGpBulkEdits] = useState<
    Record<number, { gate_pass_number: string; gate_pass_expiry: string; gate_pass_company: string }>
  >({});
  const [gpBulkSaving, setGpBulkSaving] = useState(false);

  // Inline single-worker Daily Wage edit + Bulk Daily Wages Entry modal state
  const [inlineWageWorkerId, setInlineWageWorkerId] = useState<number | null>(null);
  const [inlineWageDraft, setInlineWageDraft] = useState('');
  const [inlineWageSaving, setInlineWageSaving] = useState(false);

  const [wageBulkOpen, setWageBulkOpen] = useState(false);
  const [wageBulkSearch, setWageBulkSearch] = useState('');
  const [wageBulkSkill, setWageBulkSkill] = useState('ALL');
  const [wageBulkApplyValue, setWageBulkApplyValue] = useState('');
  const [wageBulkEdits, setWageBulkEdits] = useState<Record<number, string>>({});
  const [wageBulkSaving, setWageBulkSaving] = useState(false);

  const [form, setForm] = useState({
    name: '',
    father_name: '',
    designation: '',
    skill_category: 'Unskilled',
    mobile: '',
    date_of_birth: '',
    address: '',
    daily_wage: '',
    location_id: '',
    contract_id: '',
    work_type: 'Painting',
    joining_date: TODAY_ISO(),
    aadhaar_number: '',
    aadhaar_status: 'Pending Manual Review',
    pan_number: '',
    bank_account_number: '',
    bank_ifsc: '',
    bank_name: '',
    uan_number: '',
    esic_ip_number: '',
    gate_pass_number: '',
    gate_pass_company: '',
    gate_pass_expiry: '',
    gate_pass_status: 'Pending',
    pmjjby_enrolled: false,
    pmsby_enrolled: false,
    pf_applicable: true,
    esi_applicable: true,
    is_active: true,
  });

  async function loadAll() {
    setLoading(true);
    try {
      const [wRes, lRes, cRes] = await Promise.all([
        apiFetch<{ workers: WorkerRow[] }>(`/api/workers${filterLoc ? `?location_id=${filterLoc}` : ''}`),
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
      ]);
      setWorkers(wRes.workers || []);
      setLocations(lRes.locations || []);
      setContracts(cRes.contracts || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load workers');
    } finally {
      setLoading(false);
    }
  }

  async function loadCorrections() {
    try {
      const res = await apiFetch<{ requests: WorkerCorrectionRow[] }>('/api/worker-corrections');
      setCorrections(res.requests || []);
    } catch {
      // ignore if restricted
    }
  }

  async function loadDuplicateScan() {
    setDupScanLoading(true);
    try {
      const res = await apiFetch<{
        pairs: DuplicateScanPair[];
        groups: DuplicateNameGroupUI[];
        summary: {
          total_pairs: number;
          total_groups: number;
          possible_duplicates: number;
          verify_details: number;
          pending_review: number;
          approved_pairs?: number;
          ignored_pairs: number;
          merged_records: number;
        };
      }>('/api/workers/duplicate-scan');
      const pairs = res.pairs || [];
      const groups = res.groups || [];
      setDupScanPairs(pairs);
      setDupScanGroups(groups);
      setGroupMasterChoice((prev) => {
        const next = { ...prev };
        for (const g of groups) {
          const validIds = new Set(g.workers.map((w) => w.id));
          if (!next[g.normalized_name] || !validIds.has(next[g.normalized_name])) {
            next[g.normalized_name] = g.recommended_master_id;
          }
        }
        return next;
      });
      setGroupMergeSelected((prev) => {
        const next = { ...prev };
        for (const g of groups) {
          const masterId = groupMasterChoice[g.normalized_name] && g.workers.some((w) => w.id === groupMasterChoice[g.normalized_name])
            ? groupMasterChoice[g.normalized_name]
            : g.recommended_master_id;
          const validIds = new Set(g.workers.map((w) => w.id).filter((id) => id !== masterId));
          const existing = (prev[g.normalized_name] || []).filter((id) => validIds.has(id));
          next[g.normalized_name] = existing.length > 0 ? existing : Array.from(validIds);
        }
        return next;
      });
      setDupSummary(
        res.summary
          ? { ...res.summary, approved_pairs: res.summary.approved_pairs ?? 0 }
          : {
              total_pairs: 0,
              total_groups: 0,
              possible_duplicates: 0,
              verify_details: 0,
              pending_review: 0,
              approved_pairs: 0,
              ignored_pairs: 0,
              merged_records: 0,
            }
      );
    } catch {
      // Ignore if restricted
    } finally {
      setDupScanLoading(false);
    }
  }

  async function handleSaveDuplicateDecision(
    pair: DuplicateScanPair,
    reviewStatus: 'Approved' | 'Ignored' | 'Pending'
  ) {
    if (!canManageDuplicates) {
      setError('Only an authorized Admin can Approve, Ignore, or reverse duplicate manpower decisions.');
      return;
    }
    setDupActionBusy(pair.pair_key);
    setError('');
    try {
      await apiFetch('/api/workers/duplicate-reviews', {
        method: 'POST',
        body: {
          worker_a_id: pair.worker_a.id,
          worker_b_id: pair.worker_b.id,
          review_status: reviewStatus,
          review_notes: dupNotes[pair.pair_key] ?? pair.review_notes ?? '',
        },
      });
      setSuccess(
        reviewStatus === 'Approved'
          ? `Approved duplicate-name pair ${pair.worker_a.staff_code} & ${pair.worker_b.staff_code} as separate valid workers. Both unique Worker IDs remain active and unchanged.`
          : reviewStatus === 'Ignored'
          ? `Ignored duplicate warning for pair ${pair.worker_a.staff_code} & ${pair.worker_b.staff_code}. Both records remain completely separate and unchanged.`
          : `Reversed decision for pair ${pair.worker_a.staff_code} & ${pair.worker_b.staff_code} — pair returned to Pending Admin review.`
      );
      await loadDuplicateScan();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save duplicate decision');
    } finally {
      setDupActionBusy(null);
    }
  }

  async function loadMergeHistory() {
    if (!canReviewDuplicates) return;
    setMergeHistoryLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        history: typeof mergeHistory;
      }>('/api/workers/merge-history');
      setMergeHistory(Array.isArray(res.history) ? res.history : []);
    } catch {
      setMergeHistory([]);
    } finally {
      setMergeHistoryLoading(false);
    }
  }

  async function openVerifyMergeModal(
    masterId: number,
    duplicateIds: number | number[],
    initialNotes = ''
  ) {
    if (!canManageDuplicates) {
      setError('Only an authorized Admin can merge duplicate manpower records.');
      return;
    }
    const dupIdList = Array.isArray(duplicateIds) ? duplicateIds : [duplicateIds];
    if (dupIdList.length === 0) {
      setError('Select at least one duplicate worker record to merge into the Master Worker ID.');
      return;
    }
    setMergeOpen(true);
    setMergeError('');
    setMergeVerifiedChecked(false);
    setMergeNotes(initialNotes);
    setMergeLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; preview: NonNullable<typeof mergePreview> }>(
        '/api/workers/merge-preview',
        {
          method: 'POST',
          body: { primary_worker_id: masterId, duplicate_worker_ids: dupIdList },
        }
      );
      setMergePreview(res.preview);
    } catch (err: unknown) {
      setMergeError(err instanceof Error ? err.message : 'Unable to load merge summary preview');
      setMergePreview(null);
    } finally {
      setMergeLoading(false);
    }
  }

  async function handleSelectMasterInPreview(newMasterId: number) {
    if (!mergePreview) return;
    const allIds = [
      mergePreview.primary_worker.id,
      ...(mergePreview.duplicate_workers || [mergePreview.duplicate_worker]).map((d) => d.id),
    ];
    const nextDupIds = allIds.filter((id) => id !== newMasterId);
    if (nextDupIds.length === 0) return;
    setMergeLoading(true);
    setMergeError('');
    setMergeVerifiedChecked(false);
    try {
      const res = await apiFetch<{ ok: boolean; preview: NonNullable<typeof mergePreview> }>(
        '/api/workers/merge-preview',
        {
          method: 'POST',
          body: {
            primary_worker_id: newMasterId,
            duplicate_worker_ids: nextDupIds,
          },
        }
      );
      setMergePreview(res.preview);
    } catch (err: unknown) {
      setMergeError(err instanceof Error ? err.message : 'Unable to change Master Worker ID');
    } finally {
      setMergeLoading(false);
    }
  }

  async function handleExecuteVerifiedMerge() {
    if (!mergePreview) return;
    if (!mergeVerifiedChecked) {
      setMergeError('Please check the final confirmation box before executing the merge.');
      return;
    }
    const dupList = mergePreview.duplicate_workers || [mergePreview.duplicate_worker];
    setMergeExecuting(true);
    setMergeError('');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/workers/merge', {
        method: 'POST',
        body: {
          primary_worker_id: mergePreview.primary_worker.id,
          duplicate_worker_ids: dupList.map((d) => d.id),
          verified_same_person: true,
          verification_notes: mergeNotes.trim(),
        },
      });
      setSuccess(res.message || 'Merged selected duplicate record(s) into Master Worker ID safely.');
      setMergeOpen(false);
      setMergePreview(null);
      setMergeVerifiedChecked(false);
      await Promise.all([loadAll(), loadDuplicateScan(), loadMergeHistory()]);
    } catch (err: unknown) {
      setMergeError(err instanceof Error ? err.message : 'Merge failed safely — no records were modified.');
    } finally {
      setMergeExecuting(false);
    }
  }

  async function handleRecoverMergedRecord(mergeId: number, dupLabel: string) {
    if (!canManageDuplicates) return;
    setRecoveringMergeId(mergeId);
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        `/api/workers/merge-history/${mergeId}/recover`,
        { method: 'POST', body: {} }
      );
      setSuccess(res.message || `Recovered ${dupLabel} back to active manpower.`);
      await Promise.all([loadAll(), loadDuplicateScan(), loadMergeHistory()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to recover merged worker record');
    } finally {
      setRecoveringMergeId(null);
    }
  }

  // Live Name-Only Duplicate Check while entering/editing a worker name in manual entry form
  useEffect(() => {
    if (!modalOpen || profileTab !== 'profile') {
      setLiveDupMatches([]);
      return;
    }
    const trimmed = form.name.trim();
    if (trimmed.length < 2) {
      setLiveDupMatches([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLiveDupChecking(true);
      try {
        const res = await apiFetch<{ status: string; matches: DuplicateMatchInfo[] }>('/api/workers/check-duplicate', {
          method: 'POST',
          body: {
            name: trimmed,
            exclude_worker_id: editing ? editing.id : null,
          },
        });
        if (!cancelled) {
          setLiveDupMatches(Array.isArray(res.matches) ? res.matches : []);
        }
      } catch {
        if (!cancelled) setLiveDupMatches([]);
      } finally {
        if (!cancelled) setLiveDupChecking(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [modalOpen, profileTab, form.name, editing]);

  useEffect(() => {
    loadAll();
    loadCorrections();
    loadDuplicateScan();
  }, [filterLoc]);

  function openCreate() {
    setEditing(null);
    setDupWarning(null);
    setLiveDupMatches([]);
    setProfileTab('profile');
    setForm({
      name: '',
      father_name: '',
      designation: '',
      skill_category: 'Unskilled',
      mobile: '',
      date_of_birth: '',
      address: '',
      daily_wage: '',
      location_id: activeContract
        ? String(activeContract.location_id)
        : !isAdmin && contracts[0]
        ? String(contracts[0].location_id)
        : locations[0]
        ? String(locations[0].id)
        : '',
      contract_id: activeContractId || (!isAdmin && contracts[0] ? String(contracts[0].id) : ''),
      work_type: 'Painting',
      joining_date: TODAY_ISO(),
      aadhaar_number: '',
      aadhaar_status: 'Pending Manual Review',
      pan_number: '',
      bank_account_number: '',
      bank_ifsc: '',
      bank_name: '',
      uan_number: '',
      esic_ip_number: '',
      gate_pass_number: '',
      gate_pass_company: '',
      gate_pass_expiry: '',
      gate_pass_status: 'Pending',
      pmjjby_enrolled: false,
      pmsby_enrolled: false,
      pf_applicable: true,
      esi_applicable: true,
      is_active: true,
    });
    setModalOpen(true);
  }

  function openEdit(w: WorkerRow, initialTab: 'profile' | 'bank' = 'profile') {
    setEditing(w);
    setDupWarning(null);
    setLiveDupMatches([]);
    setProfileTab(canAccessBankDetails ? initialTab : 'profile');
    setForm({
      name: w.name,
      father_name: w.father_name || '',
      designation: w.designation || '',
      skill_category: w.skill_category || 'Unskilled',
      mobile: w.mobile,
      date_of_birth: w.date_of_birth || '',
      address: w.address || '',
      daily_wage: String(w.daily_wage),
      location_id: String(w.location_id),
      contract_id: w.contract_id ? String(w.contract_id) : '',
      work_type: w.work_type,
      joining_date: w.joining_date || TODAY_ISO(),
      aadhaar_number: '',
      aadhaar_status: w.aadhaar_status || 'Pending Manual Review',
      pan_number: w.pan_number || '',
      bank_account_number: w.bank_account_number || '',
      bank_ifsc: w.bank_ifsc || '',
      bank_name: w.bank_name || '',
      uan_number: w.uan_number || '',
      esic_ip_number: w.esic_ip_number || '',
      gate_pass_number: w.gate_pass_number || '',
      gate_pass_company: w.gate_pass_company || '',
      gate_pass_expiry: w.gate_pass_expiry || '',
      gate_pass_status: w.gate_pass_status || 'Pending',
      pmjjby_enrolled: Boolean(w.pmjjby_enrolled),
      pmsby_enrolled: Boolean(w.pmsby_enrolled),
      pf_applicable: w.pf_applicable !== 0,
      esi_applicable: w.esi_applicable !== 0,
      is_active: Boolean(w.is_active),
    });
    setModalOpen(true);
  }

  function openGatePassQuick(w: WorkerRow) {
    setGpQuickTarget(w);
    setGpQuickForm({
      gate_pass_number: w.gate_pass_number || '',
      gate_pass_expiry: w.gate_pass_expiry || '',
      gate_pass_company: w.gate_pass_company || '',
      gate_pass_status: w.gate_pass_status || 'Pending',
    });
  }

  async function handleSaveGatePassQuick(e: React.FormEvent) {
    e.preventDefault();
    if (!gpQuickTarget) return;
    setError('');
    setGpQuickSaving(true);
    try {
      await apiFetch(`/api/workers/${gpQuickTarget.id}/gate-pass`, {
        method: 'PATCH',
        body: gpQuickForm,
      });
      setSuccess(
        `Saved Gate Pass details for ${gpQuickTarget.name} (${gpQuickTarget.staff_code || `W-${gpQuickTarget.id}`}).`
      );
      setGpQuickTarget(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update Gate Pass details');
    } finally {
      setGpQuickSaving(false);
    }
  }

  function openBulkGatePassModal() {
    const initial: Record<number, { gate_pass_number: string; gate_pass_expiry: string; gate_pass_company: string }> = {};
    for (const w of workers) {
      initial[w.id] = {
        gate_pass_number: w.gate_pass_number || '',
        gate_pass_expiry: w.gate_pass_expiry || '',
        gate_pass_company: w.gate_pass_company || '',
      };
    }
    setGpBulkEdits(initial);
    setGpBulkSearch('');
    setGpBulkOnlyMissing(false);
    setGpBulkOpen(true);
  }

  async function handleSaveBulkGatePass() {
    setError('');
    const changedEntries: Array<{
      worker_id: number;
      gate_pass_number: string;
      gate_pass_expiry: string;
      gate_pass_company: string;
    }> = [];
    for (const w of workers) {
      const edited = gpBulkEdits[w.id];
      if (!edited) continue;
      if (
        edited.gate_pass_number.trim() !== (w.gate_pass_number || '').trim() ||
        edited.gate_pass_expiry.trim() !== (w.gate_pass_expiry || '').trim() ||
        edited.gate_pass_company.trim() !== (w.gate_pass_company || '').trim()
      ) {
        changedEntries.push({
          worker_id: w.id,
          gate_pass_number: edited.gate_pass_number.trim(),
          gate_pass_expiry: edited.gate_pass_expiry.trim(),
          gate_pass_company: edited.gate_pass_company.trim(),
        });
      }
    }
    if (changedEntries.length === 0) {
      setGpBulkOpen(false);
      return;
    }
    setGpBulkSaving(true);
    try {
      const res = await apiFetch<{ updated: number }>('/api/workers/bulk-gate-pass', {
        method: 'POST',
        body: { entries: changedEntries },
      });
      setSuccess(`Updated Gate Pass No & Expiry Date for ${res.updated} worker(s).`);
      setGpBulkOpen(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save bulk Gate Pass entries');
    } finally {
      setGpBulkSaving(false);
    }
  }

  function startInlineWageEdit(w: WorkerRow) {
    setInlineWageWorkerId(w.id);
    setInlineWageDraft(String(w.daily_wage ?? 0));
    setError('');
  }

  async function saveInlineWage(w: WorkerRow) {
    const trimmed = inlineWageDraft.trim();
    const num = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(num) || num < 0) {
      setError('Please enter a valid daily wage amount (0 or greater).');
      return;
    }
    const rounded = Math.round(num * 100) / 100;
    if (rounded === Number(w.daily_wage || 0)) {
      setInlineWageWorkerId(null);
      return;
    }
    setError('');
    setInlineWageSaving(true);
    try {
      await apiFetch(`/api/workers/${w.id}/daily-wage`, {
        method: 'PATCH',
        body: { daily_wage: rounded },
      });
      setSuccess(`Updated Daily Wage for ${w.name}: ${formatINR(w.daily_wage)} → ${formatINR(rounded)}.`);
      setInlineWageWorkerId(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update daily wage');
    } finally {
      setInlineWageSaving(false);
    }
  }

  function openBulkWageModal() {
    const initial: Record<number, string> = {};
    for (const w of workers) {
      initial[w.id] = String(w.daily_wage ?? 0);
    }
    setWageBulkEdits(initial);
    setWageBulkSearch('');
    setWageBulkSkill('ALL');
    setWageBulkApplyValue('');
    setWageBulkOpen(true);
  }

  function getFilteredBulkWageWorkers(): WorkerRow[] {
    const q = wageBulkSearch.trim().toLowerCase();
    return workers.filter((w) => {
      if (wageBulkSkill !== 'ALL') {
        const sk = (w.skill_category || 'Unskilled').toLowerCase();
        if (sk !== wageBulkSkill.toLowerCase()) return false;
      }
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        (w.staff_code || '').toLowerCase().includes(q) ||
        (w.designation || '').toLowerCase().includes(q) ||
        (w.work_order_number || '').toLowerCase().includes(q)
      );
    });
  }

  function applyWageToFilteredWorkers() {
    const trimmed = wageBulkApplyValue.trim();
    const num = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(num) || num < 0) {
      setError('Enter a valid daily wage amount to apply.');
      return;
    }
    const targetIds = getFilteredBulkWageWorkers().map((w) => w.id);
    if (targetIds.length === 0) return;
    const roundedStr = String(Math.round(num * 100) / 100);
    setWageBulkEdits((prev) => {
      const next = { ...prev };
      for (const id of targetIds) next[id] = roundedStr;
      return next;
    });
    setError('');
  }

  async function handleSaveBulkDailyWages() {
    setError('');
    const changedEntries: Array<{ worker_id: number; daily_wage: number }> = [];
    for (const w of workers) {
      const raw = wageBulkEdits[w.id];
      if (raw === undefined) continue;
      const trimmed = raw.trim();
      const num = Number(trimmed);
      if (trimmed === '' || !Number.isFinite(num) || num < 0) {
        setError(`Invalid daily wage for ${w.name}. Please enter 0 or greater.`);
        return;
      }
      const rounded = Math.round(num * 100) / 100;
      if (rounded !== Number(w.daily_wage || 0)) {
        changedEntries.push({ worker_id: w.id, daily_wage: rounded });
      }
    }
    if (changedEntries.length === 0) {
      setWageBulkOpen(false);
      return;
    }
    setWageBulkSaving(true);
    try {
      const res = await apiFetch<{ updated: number }>('/api/workers/bulk-daily-wage', {
        method: 'POST',
        body: { entries: changedEntries },
      });
      setSuccess(`Updated Daily Wages for ${res.updated} worker(s).`);
      setWageBulkOpen(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save daily wage updates');
    } finally {
      setWageBulkSaving(false);
    }
  }

  async function handleBulkPreviewFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!bulkLocId) {
      setError('Select a Site / Location before uploading a Worker Master Excel/CSV sheet.');
      e.target.value = '';
      return;
    }
    setError('');
    setBulkParsing(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('location_id', bulkLocId);
      if (bulkConId) fd.append('contract_id', bulkConId);
      const res = await apiFetch<NonNullable<typeof bulkPreview>>('/api/workers/bulk-preview', {
        method: 'POST',
        body: fd,
        isFormData: true,
      });
      setBulkPreview(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to parse worker Excel/CSV sheet');
    } finally {
      setBulkParsing(false);
      e.target.value = '';
    }
  }

  async function handleBulkCommit() {
    if (!bulkPreview || bulkPreview.validRows.length === 0) return;
    setBulkCommitting(true);
    setError('');
    try {
      const res = await apiFetch<{
        inserted: number;
        updated: number;
        skippedDuplicates: number;
        flaggedDuplicateNames?: number;
      }>('/api/workers/bulk-commit', {
        method: 'POST',
        body: {
          location_id: Number(bulkLocId),
          contract_id: bulkConId ? Number(bulkConId) : null,
          rows: bulkPreview.validRows,
          allow_update_existing: false,
        },
      });
      const flagged = res.flaggedDuplicateNames || 0;
      setSuccess(
        flagged > 0
          ? `Excel import complete: ${res.inserted} worker(s) added (${flagged} flagged with ⚠ Duplicate Name Found in Duplicate Management for Admin Merge/Ignore review). Existing records untouched.`
          : `Excel import complete: ${res.inserted} new worker(s) inserted. Existing records preserved untouched.`
      );
      setBulkOpen(false);
      setBulkPreview(null);
      setAllowUpdateExisting(false);
      await Promise.all([loadAll(), loadDuplicateScan()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to commit bulk workers');
    } finally {
      setBulkCommitting(false);
    }
  }

  async function handleResolveCorrection(id: number, status: 'Resolved' | 'Rejected') {
    setError('');
    try {
      await apiFetch(`/api/worker-corrections/${id}`, {
        method: 'PATCH',
        body: { status, admin_response: corrReply[id] || '' },
      });
      setSuccess(`Correction request #${id} marked ${status}.`);
      await loadCorrections();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update correction request');
    }
  }

  async function submitWorkerRecord(
    confirmDuplicateReview = false,
    ignoreMatchWorkerIds: number[] = [],
    approveMatchWorkerIds: number[] = []
  ) {
    setError('');
    setSavingWorker(true);
    try {
      const nextContractId = form.contract_id ? Number(form.contract_id) : null;
      const clear_fields = editing
        ? computeClearFields(
            editing as unknown as Record<string, unknown>,
            { ...form, contract_id: nextContractId },
            [
              'contract_id',
              'aadhaar_number',
              'pan_number',
              'bank_account',
              'bank_ifsc',
              'uan_number',
              'esic_number',
              'emergency_contact',
              'address',
              'dob',
              'gate_pass_number',
              'gate_pass_company',
              'gate_pass_expiry',
            ]
          )
        : [];
      const payload = {
        ...form,
        is_active: isAdmin ? form.is_active : editing ? Boolean(editing.is_active) : true,
        daily_wage: form.daily_wage === '' && editing ? editing.daily_wage : Number(form.daily_wage) || 0,
        location_id: Number(form.location_id),
        contract_id: nextContractId,
        clear_fields,
        confirm_duplicate_review: confirmDuplicateReview,
        ignore_duplicate_worker_ids: ignoreMatchWorkerIds,
        approve_duplicate_worker_ids: approveMatchWorkerIds,
      };
      if (editing) {
        await apiFetch(`/api/workers/${editing.id}`, { method: 'PUT', body: payload });
        setSuccess(`Updated worker profile for ${form.name}`);
      } else {
        await apiFetch('/api/workers', { method: 'POST', body: payload });
        setSuccess(
          approveMatchWorkerIds.length > 0
            ? `Admin approved & saved ${form.name} as a separate valid worker with its own unique Worker ID.`
            : ignoreMatchWorkerIds.length > 0
            ? `Saved ${form.name} as a separate Worker ID and marked the selected duplicate warning as Ignored.`
            : confirmDuplicateReview
            ? `Saved ${form.name} as a separate Worker ID. Flagged as Pending in Duplicate Management for Admin Approve / Merge / Ignore review.`
            : `Registered worker ${form.name} with unique Worker ID`
        );
      }
      setDupWarning(null);
      setLiveDupMatches([]);
      setModalOpen(false);
      await Promise.all([loadAll(), loadDuplicateScan()]);
    } catch (err: unknown) {
      const errWithPayload = err as Error & {
        payload?: {
          requires_confirmation?: boolean;
          duplicate_status?: string;
          warning_label?: string;
          duplicate_matches?: DuplicateMatchInfo[];
        };
      };
      if (errWithPayload?.payload?.requires_confirmation && Array.isArray(errWithPayload.payload.duplicate_matches)) {
        setDupWarning({
          status: errWithPayload.payload.duplicate_status || 'DUPLICATE_NAME_FOUND',
          warning_label: errWithPayload.payload.warning_label || '⚠ Duplicate Name Found',
          message:
            errWithPayload.message ||
            '⚠ Duplicate Name Found — an existing worker already has this exact name. Admin must choose Merge or Ignore.',
          matches: errWithPayload.payload.duplicate_matches,
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save worker');
      }
    } finally {
      setSavingWorker(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submitWorkerRecord(false);
  }

  async function confirmRemoveWorker(e: React.FormEvent) {
    e.preventDefault();
    if (!removeTarget || !isAdmin || removingWorker) return;
    setRemovingWorker(true);
    setError('');
    try {
      await apiFetch(`/api/workers/${removeTarget.id}`, {
        method: 'DELETE',
        body: { reason: removeReason.trim() || 'Removed by Admin from Manpower Registry' },
      });
      setSuccess(
        `Removed worker ${removeTarget.name} (${removeTarget.staff_code || `W-${removeTarget.id}`}) from active manpower (archived safely & recoverable by Admin).`
      );
      setRemoveTarget(null);
      setRemoveReason('');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove worker');
    } finally {
      setRemovingWorker(false);
    }
  }

  const filteredContracts = contracts.filter(
    (c) => !form.location_id || c.location_id === Number(form.location_id)
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Manpower & Worker Registry"
        subtitle="Manage workers with auto-generated Worker IDs, daily wages (INR), masked Aadhaar status, KYC compliance, and assigned site/contract."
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
              reportLabel="Worker Master Register"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `worker-master-${TODAY_ISO()}`,
                  sheetName: 'Worker Master',
                  title: 'Worker Master & Statutory KYC Register',
                  subtitle: filterLoc
                    ? `Location: ${locations.find((l) => String(l.id) === filterLoc)?.name || 'Filtered Site'}`
                    : 'All Authorized Sites',
                  columns: [
                    'Worker ID',
                    'Name',
                    "Father's Name",
                    'Designation',
                    'Skill Category',
                    'Mobile',
                    'DOB',
                    'Location',
                    'Work Order',
                    'Daily Wage (INR)',
                    'UAN',
                    'ESIC IP',
                    'PAN',
                    'Gate Pass No',
                    'Gate Pass Expiry',
                    'Gate Pass Status',
                    'Status',
                  ],
                  rows: workers.map((w) => [
                    w.staff_code || '',
                    w.name,
                    w.father_name || '',
                    w.designation || w.work_type,
                    w.skill_category || 'Unskilled',
                    w.mobile,
                    w.date_of_birth || '',
                    w.location_name,
                    w.work_order_number || '',
                    w.daily_wage,
                    w.uan_number || '',
                    w.esic_ip_number || '',
                    w.pan_number || '',
                    w.gate_pass_number || '',
                    w.gate_pass_expiry || '',
                    w.gate_pass_status || '',
                    w.is_active ? 'Active' : 'Inactive',
                  ]),
                  pdfColumns: ['Worker ID', 'Name', 'Designation', 'Mobile', 'Location', 'Gate Pass No', 'GP Expiry', 'Daily Wage', 'Status'],
                  pdfRows: workers.map((w) => [
                    w.staff_code || `W-${w.id}`,
                    w.name,
                    w.designation || w.work_type,
                    w.mobile,
                    w.location_name,
                    w.gate_pass_number || '—',
                    w.gate_pass_expiry || '—',
                    formatINRPlain(w.daily_wage),
                    w.is_active ? 'Active' : 'Inactive',
                  ]),
                })
              }
            />
            <button
              type="button"
              onClick={() => {
                setBulkLocId(filterLoc || (locations[0] ? String(locations[0].id) : ''));
                setBulkConId('');
                setBulkPreview(null);
                setAllowUpdateExisting(false);
                setBulkOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <Upload className="w-4 h-4" />
              Bulk Excel Import
            </button>
            <button
              type="button"
              onClick={() => {
                setDupModalTab('pending');
                void loadDuplicateScan();
                void loadMergeHistory();
                setDupReviewOpen(true);
              }}
              className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium rounded-md border transition-colors ${
                dupSummary.pending_review > 0
                  ? 'text-amber-900 bg-amber-50 hover:bg-amber-100 border-amber-300'
                  : 'text-slate-700 bg-white hover:bg-slate-50 border-slate-300'
              }`}
              title="Duplicate Management — Review Pending, Ignored, and Merged same-name manpower records"
            >
              <AlertTriangle className="w-4 h-4" />
              Duplicate Management ({dupSummary.pending_review})
            </button>
            <button
              type="button"
              onClick={() => {
                loadCorrections();
                setCorrOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <MessageSquare className="w-4 h-4" />
              Corrections ({corrections.filter((c) => c.status === 'Pending').length})
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setMachineWorkersOpen(true)}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors"
                title="Save Team Office punching machine workers into Manpower Work Order-wise & rename"
              >
                <Fingerprint className="w-4 h-4" />
                Punching Machine Workers
              </button>
            )}
            <button
              type="button"
              onClick={openBulkGatePassModal}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors"
              title="Enter or update Gate Pass No & Expiry Date for any/all workers in one place"
            >
              <IdCard className="w-4 h-4 text-[#0B4EA2]" />
              Gate Pass Entry
            </button>
            {canEditWorkers && (
              <button
                type="button"
                onClick={openBulkWageModal}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors"
                title="Edit daily wage rates for individual workers or apply rates by skill category in bulk"
              >
                <IndianRupee className="w-4 h-4 text-emerald-700" />
                Edit Daily Wages
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAiPreselectedWorker(null);
                setAiDocOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
            >
              <ScanText className="w-4 h-4" />
              AI Doc Auto-Fill
            </button>
            <button type="button" onClick={openCreate} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Register Worker
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading workers...</div>
      ) : workers.length === 0 ? (
        <EmptyState
          title="No workers registered yet"
          description="Register painters, scaffolders, helpers, and manpower personnel to track Worker IDs, attendance, wages, and KYC documents."
          actionLabel="Register First Worker"
          onAction={openCreate}
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Worker ID &amp; Worker</th>
                <th className="py-3 px-4">Mobile</th>
                <th className="py-3 px-4">Location &amp; WO</th>
                <th className="py-3 px-4">Gate Pass &amp; Expiry</th>
                <th className="py-3 px-4">Aadhaar Verification</th>
                <th className="py-3 px-4">KYC &amp; Statutory (UAN/ESIC)</th>
                <th className="py-3 px-4 text-right">Daily Wage</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {workers.map((w) => {
                const todayIso = TODAY_ISO();
                const gpExpired = Boolean(w.gate_pass_expiry && w.gate_pass_expiry < todayIso);
                const gpSoon = Boolean(
                  w.gate_pass_expiry &&
                    !gpExpired &&
                    new Date(w.gate_pass_expiry).getTime() - new Date(todayIso).getTime() <= 30 * 86400000
                );
                return (
                <tr key={w.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      {w.staff_code && (
                        <span className="font-mono text-xs font-semibold text-[#0B4EA2]">{w.staff_code}</span>
                      )}
                      <span className="font-medium text-slate-900">{w.name}</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {w.designation || w.work_type}
                      {w.skill_category ? ` (${w.skill_category})` : ''}
                      {w.father_name ? ` · S/o ${w.father_name}` : ''}
                      {w.date_of_birth ? ` · DOB ${w.date_of_birth}` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-700">{w.mobile}</td>
                  <td className="py-3 px-4 text-xs">
                    <div className="text-slate-800 font-medium">{w.location_name}</div>
                    {w.work_order_number && <div className="text-slate-500 font-mono">{w.work_order_number}</div>}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono font-medium text-slate-900">
                      {w.gate_pass_number || <span className="text-slate-400 font-sans">Not set</span>}
                    </div>
                    <div
                      className={`font-mono text-[11px] mt-0.5 ${
                        gpExpired
                          ? 'text-red-700 font-semibold'
                          : gpSoon
                          ? 'text-amber-700 font-semibold'
                          : w.gate_pass_expiry
                          ? 'text-emerald-700'
                          : 'text-slate-400'
                      }`}
                    >
                      {w.gate_pass_expiry
                        ? `Exp: ${w.gate_pass_expiry}${gpExpired ? ' (Expired)' : gpSoon ? ' (Expiring)' : ''}`
                        : 'Expiry not set'}
                    </div>
                    <button
                      type="button"
                      onClick={() => openGatePassQuick(w)}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#0B4EA2] hover:underline"
                    >
                      <IdCard className="w-3 h-3" />
                      {w.gate_pass_number || w.gate_pass_expiry ? 'Update GP' : 'Add Gate Pass'}
                    </button>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono text-slate-700">
                      {w.aadhaar_masked || 'Aadhaar not set'} ({w.aadhaar_status || 'Pending'})
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs">
                    <div className="font-mono text-slate-700">
                      UAN: {w.uan_number || '—'} · ESIC: {w.esic_ip_number || '—'}
                    </div>
                    <div className="text-slate-500">
                      PAN: {w.pan_number || '—'} · Bank: {w.bank_account_number ? `***${w.bank_account_number.slice(-4)}` : '—'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {w.pmjjby_enrolled ? 'PMJJBY ✓' : 'PMJJBY —'} · {w.pmsby_enrolled ? 'PMSBY ✓' : 'PMSBY —'}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium whitespace-nowrap">
                    {inlineWageWorkerId === w.id ? (
                      <div className="inline-flex items-center justify-end gap-1">
                        <span className="text-xs text-slate-500">₹</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={inlineWageDraft}
                          onChange={(e) => setInlineWageDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void saveInlineWage(w);
                            } else if (e.key === 'Escape') {
                              setInlineWageWorkerId(null);
                            }
                          }}
                          autoFocus
                          disabled={inlineWageSaving}
                          className="w-24 px-2 py-1 text-right text-xs font-mono border border-[#0B4EA2] rounded focus:outline-none focus:ring-1 focus:ring-[#0B4EA2]"
                          aria-label={`Daily wage for ${w.name}`}
                        />
                        <button
                          type="button"
                          onClick={() => void saveInlineWage(w)}
                          disabled={inlineWageSaving}
                          className="p-1 text-white bg-emerald-600 hover:bg-emerald-700 rounded disabled:opacity-50"
                          title="Save Daily Wage (Enter)"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setInlineWageWorkerId(null)}
                          disabled={inlineWageSaving}
                          className="p-1 text-slate-600 hover:bg-slate-200 rounded"
                          title="Cancel (Esc)"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : canEditWorkers ? (
                      <button
                        type="button"
                        onClick={() => startInlineWageEdit(w)}
                        className="inline-flex items-center justify-end gap-1.5 text-slate-900 hover:text-[#0B4EA2] group"
                        title="Click to edit daily wage directly"
                      >
                        <span>{formatINR(w.daily_wage)}</span>
                        <Pencil className="w-3 h-3 text-slate-400 group-hover:text-[#0B4EA2]" />
                      </button>
                    ) : (
                      formatINR(w.daily_wage)
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <StatusText status={w.is_active ? 'Active' : 'Inactive'} />
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-3">
                      {canAccessBankDetails && (
                        <button
                          type="button"
                          onClick={() => openEdit(w, 'bank')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                          title="Manage encrypted Bank Account Details"
                        >
                          <Landmark className="w-3.5 h-3.5" />
                          Bank
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAiPreselectedWorker({ id: w.id, staff_code: w.staff_code, name: w.name });
                          setAiDocOpen(true);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
                        title="Scan & attach KYC / Passbook documents with AI"
                      >
                        <ScanText className="w-3.5 h-3.5" />
                        Scan Docs
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() =>
                            setRenameTarget({
                              worker_id: w.id,
                              name: w.name,
                              staff_code: w.staff_code,
                              contract_id: w.contract_id,
                              work_order_number: w.work_order_number,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-[#0B4EA2] hover:underline"
                          title="Quick rename worker or change Work Order (preserves ID, attendance & raw machine name)"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Rename
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEdit(w, 'profile')}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            setRemoveTarget(w);
                            setRemoveReason('');
                          }}
                          className="inline-flex items-center gap-1 text-xs font-medium text-red-600 hover:underline"
                          title="Remove worker (Admin only)"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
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
        open={modalOpen}
        title={editing ? `Worker Profile — ${editing.name} (${editing.staff_code || `W-${editing.id}`})` : 'Register New Worker'}
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-3xl"
      >
        {editing && canAccessBankDetails && (
          <div className="flex flex-wrap items-center gap-1 p-1 mb-4 bg-slate-100 rounded-md w-fit">
            <button
              type="button"
              onClick={() => setProfileTab('profile')}
              className={`px-3 py-1.5 text-xs font-medium rounded ${
                profileTab === 'profile' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Profile &amp; Statutory KYC
            </button>
            <button
              type="button"
              onClick={() => setProfileTab('bank')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded ${
                profileTab === 'bank' ? 'bg-white text-[#0B4EA2] shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Landmark className="w-3.5 h-3.5" />
              Bank Details
            </button>
          </div>
        )}

        {editing && canAccessBankDetails && profileTab === 'bank' ? (
          <WorkerBankDetailsPanel workerId={editing.id} user={user} onSaved={loadAll} />
        ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {(dupWarning || liveDupMatches.length > 0) && (
            <div className="p-4 rounded-md border bg-amber-50 border-amber-300 text-amber-950 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-sm text-amber-950">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                  <span>⚠ Duplicate Name Found</span>
                  {liveDupChecking && <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700" />}
                </div>
                {dupWarning && (
                  <button
                    type="button"
                    onClick={() => setDupWarning(null)}
                    className="text-xs underline opacity-80 hover:opacity-100"
                  >
                    Dismiss
                  </button>
                )}
              </div>
              <p className="leading-relaxed">
                {dupWarning?.message ||
                  `⚠ Duplicate Name Found: ${(dupWarning?.matches || liveDupMatches).length} existing manpower record(s) already have this name (name-only check — shown even if DOB or mobile differs).`}
              </p>
              <div className="border border-amber-200 rounded bg-white overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead className="bg-amber-100/60 text-amber-950 border-b border-amber-200">
                    <tr>
                      <th className="py-1.5 px-2.5">Worker ID</th>
                      <th className="py-1.5 px-2.5">Name</th>
                      <th className="py-1.5 px-2.5">DOB</th>
                      <th className="py-1.5 px-2.5">Mobile Number</th>
                      <th className="py-1.5 px-2.5">Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-800">
                    {(dupWarning?.matches || liveDupMatches).map((m) => (
                      <tr key={m.worker_id}>
                        <td className="py-1.5 px-2.5 font-mono font-semibold text-[#0B4EA2]">
                          {m.staff_code || `W-${m.worker_id}`}
                        </td>
                        <td className="py-1.5 px-2.5 font-semibold text-slate-900">{m.name}</td>
                        <td className="py-1.5 px-2.5 font-mono">{m.date_of_birth || 'Not set'}</td>
                        <td className="py-1.5 px-2.5 font-mono">{m.mobile || 'Not set'}</td>
                        <td className="py-1.5 px-2.5">
                          {m.location_name}
                          {m.work_order_number ? ` (${m.work_order_number})` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {dupWarning && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-200">
                  <span className="text-[11px] text-amber-900">
                    No automatic merging or deletion. Different mobile numbers or DOBs are not treated as proof of same person — Admin decides Approve Duplicate, Merge, or Ignore.
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {canManageDuplicates && !editing && dupWarning.matches.length >= 1 && (
                      <button
                        type="button"
                        disabled={savingWorker}
                        onClick={() =>
                          submitWorkerRecord(
                            true,
                            [],
                            dupWarning.matches.map((m) => m.worker_id)
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Approve Duplicate &amp; Save Separate
                      </button>
                    )}
                    {canManageDuplicates && !editing && dupWarning.matches.length === 1 && (
                      <button
                        type="button"
                        disabled={savingWorker}
                        onClick={() => submitWorkerRecord(true, [dupWarning.matches[0].worker_id], [])}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md disabled:opacity-50"
                      >
                        Ignore Warning &amp; Save Separate
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingWorker}
                      onClick={() => submitWorkerRecord(true, [], [])}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-md disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {savingWorker ? 'Saving...' : 'Save Separate (Flag for Admin Review)'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Worker Full Name</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => {
                  setForm({ ...form, name: e.target.value });
                  if (dupWarning) setDupWarning(null);
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Mobile Number</label>
              <input
                type="tel"
                required
                value={form.mobile}
                onChange={(e) => {
                  setForm({ ...form, mobile: e.target.value });
                  if (dupWarning) setDupWarning(null);
                }}
                placeholder="+91 98XXXXXXXX"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Date of Birth</label>
              <input
                type="date"
                value={form.date_of_birth}
                onChange={(e) => {
                  setForm({ ...form, date_of_birth: e.target.value });
                  if (dupWarning) setDupWarning(null);
                }}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Father&apos;s / Husband&apos;s Name</label>
              <input
                type="text"
                value={form.father_name}
                onChange={(e) => setForm({ ...form, father_name: e.target.value })}
                placeholder="For IOCL Form A / Annexure IV"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Designation</label>
              <input
                type="text"
                list="worker-designation-options"
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
                placeholder="e.g. Supervisor / Industrial Painter / Scaffolder"
                className={inputCls}
              />
              <datalist id="worker-designation-options">
                <option value="Supervisor" />
                <option value="Site Supervisor" />
                <option value="Industrial Painter" />
                <option value="Sandblaster" />
                <option value="Scaffolder" />
                <option value="Rigger" />
                <option value="Helper" />
                <option value="Fitter" />
                <option value="Foreman" />
                <option value="Safety Officer" />
              </datalist>
            </div>
            <div>
              <label className={labelCls}>Skill Category (CLRA / IOCL)</label>
              <select
                value={form.skill_category}
                onChange={(e) => setForm({ ...form, skill_category: e.target.value })}
                className={inputCls}
              >
                <option value="Unskilled">Unskilled</option>
                <option value="Semi-Skilled">Semi-Skilled</option>
                <option value="Skilled">Skilled</option>
                <option value="Highly Skilled">Highly Skilled</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Permanent / Local Address</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Assigned Location</label>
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
              <label className={labelCls}>Assigned Contract (Optional)</label>
              <select
                value={form.contract_id}
                onChange={(e) => setForm({ ...form, contract_id: e.target.value })}
                className={inputCls}
              >
                <option value="">-- None --</option>
                {filteredContracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Daily Wage (INR)</label>
              <input
                type="number"
                min="0"
                step="1"
                required
                value={form.daily_wage}
                onChange={(e) => setForm({ ...form, daily_wage: e.target.value })}
                placeholder="650"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Work Type / Trade</label>
              <select
                value={form.work_type}
                onChange={(e) => setForm({ ...form, work_type: e.target.value })}
                className={inputCls}
              >
                <option value="Painting">Painting</option>
                <option value="Scaffolding">Scaffolding</option>
                <option value="Manpower">Manpower</option>
                <option value="Helper">Helper</option>
                <option value="Supervisor">Supervisor</option>
                <option value="Rigger">Rigger</option>
                <option value="Sandblaster">Sandblaster</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Joining Date</label>
              <input
                type="date"
                value={form.joining_date}
                onChange={(e) => setForm({ ...form, joining_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          {/* Aadhaar (Masked) Verification Section */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-3">
            <div className="text-xs font-semibold text-slate-800">Aadhaar (Masked) Verification</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>
                  Aadhaar Number {editing?.aadhaar_masked ? `(Current: ${editing.aadhaar_masked})` : ''}
                </label>
                <input
                  type="text"
                  value={form.aadhaar_number}
                  onChange={(e) => setForm({ ...form, aadhaar_number: e.target.value })}
                  placeholder="Stored strictly masked (XXXX-XXXX-last4)"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Aadhaar Verification Status</label>
                <select
                  value={form.aadhaar_status}
                  onChange={(e) => setForm({ ...form, aadhaar_status: e.target.value })}
                  className={inputCls}
                >
                  <option value="Pending Manual Review">Pending Manual Review</option>
                  <option value="Verified (Manual Review)">Verified (Manual Review)</option>
                  <option value="Verified (Authorised KYC)">Verified (Authorised KYC)</option>
                  <option value="Rejected">Rejected</option>
                </select>
              </div>
            </div>
          </div>

          {/* IOCL KYC, Bank & Statutory (PF/ESI/PMJJBY/PMSBY) */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-3">
            <div className="text-xs font-semibold text-slate-800">KYC, Bank Account &amp; Statutory Compliance</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>PAN Number</label>
                <input
                  type="text"
                  value={form.pan_number}
                  onChange={(e) => setForm({ ...form, pan_number: e.target.value.toUpperCase() })}
                  placeholder="ABCDE1234F"
                  className={`${inputCls} font-mono uppercase`}
                />
              </div>
              <div>
                <label className={labelCls}>PF UAN Number</label>
                <input
                  type="text"
                  value={form.uan_number}
                  onChange={(e) => setForm({ ...form, uan_number: e.target.value })}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>ESIC IP Number</label>
                <input
                  type="text"
                  value={form.esic_ip_number}
                  onChange={(e) => setForm({ ...form, esic_ip_number: e.target.value })}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Bank Account #</label>
                <input
                  type="text"
                  value={form.bank_account_number}
                  onChange={(e) => setForm({ ...form, bank_account_number: e.target.value })}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>IFSC Code</label>
                <input
                  type="text"
                  value={form.bank_ifsc}
                  onChange={(e) => setForm({ ...form, bank_ifsc: e.target.value.toUpperCase() })}
                  className={`${inputCls} font-mono uppercase`}
                />
              </div>
              <div>
                <label className={labelCls}>Bank Name</label>
                <input
                  type="text"
                  value={form.bank_name}
                  onChange={(e) => setForm({ ...form, bank_name: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.pf_applicable}
                  onChange={(e) => setForm({ ...form, pf_applicable: e.target.checked })}
                  className="rounded border-slate-300"
                />
                PF Applicable
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.esi_applicable}
                  onChange={(e) => setForm({ ...form, esi_applicable: e.target.checked })}
                  className="rounded border-slate-300"
                />
                ESI Applicable
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.pmjjby_enrolled}
                  onChange={(e) => setForm({ ...form, pmjjby_enrolled: e.target.checked })}
                  className="rounded border-slate-300"
                />
                PMJJBY Enrolled
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.pmsby_enrolled}
                  onChange={(e) => setForm({ ...form, pmsby_enrolled: e.target.checked })}
                  className="rounded border-slate-300"
                />
                PMSBY Enrolled
              </label>
            </div>
          </div>

          {/* Gate Pass Number & Expiry Date Section */}
          <div className="p-3.5 bg-blue-50/40 border border-blue-200/80 rounded-md space-y-3">
            <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <IdCard className="w-3.5 h-3.5 text-[#0B4EA2]" />
              Gate Pass Number &amp; Expiry Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className={labelCls}>Gate Pass No.</label>
                <input
                  type="text"
                  value={form.gate_pass_number}
                  onChange={(e) => setForm({ ...form, gate_pass_number: e.target.value })}
                  placeholder="e.g. IOCL-GP-2026-104"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Gate Pass Expiry Date</label>
                <input
                  type="date"
                  value={form.gate_pass_expiry}
                  onChange={(e) => {
                    const nextExp = e.target.value;
                    const autoStat = nextExp
                      ? nextExp < TODAY_ISO()
                        ? 'Expired'
                        : 'Valid'
                      : form.gate_pass_number
                      ? 'Valid'
                      : 'Pending';
                    setForm({
                      ...form,
                      gate_pass_expiry: nextExp,
                      gate_pass_status: form.gate_pass_status === 'Rejected' ? 'Rejected' : autoStat,
                    });
                  }}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Issuing Company / Plant</label>
                <input
                  type="text"
                  value={form.gate_pass_company}
                  onChange={(e) => setForm({ ...form, gate_pass_company: e.target.value })}
                  placeholder="e.g. IOCL / Refinery"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Gate Pass Status</label>
                <select
                  value={form.gate_pass_status}
                  onChange={(e) => setForm({ ...form, gate_pass_status: e.target.value })}
                  className={inputCls}
                >
                  <option value="Pending">Pending</option>
                  <option value="Valid">Valid</option>
                  <option value="Expired">Expired</option>
                  <option value="Rejected">Rejected</option>
                </select>
              </div>
            </div>
          </div>

          {editing && (
            isAdmin ? (
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Worker is currently active (Admin only)
              </label>
            ) : (
              <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                Worker Status: <strong className="text-slate-700">{editing.is_active ? 'Active' : 'Inactive'}</strong> — Only Admin has authority to remove or deactivate manpower.
              </div>
            )
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={savingWorker} className={primaryBtnCls}>
              {savingWorker ? 'Checking & Saving...' : editing ? 'Update Worker' : 'Register Worker'}
            </button>
          </div>
        </form>
        )}
      </Modal>

      <WorkerDocumentAiModal
        open={aiDocOpen}
        onClose={() => {
          setAiDocOpen(false);
          setAiPreselectedWorker(null);
        }}
        user={user}
        locations={locations}
        contracts={contracts}
        existingWorkers={workers.map((w) => ({
          id: w.id,
          staff_code: w.staff_code,
          name: w.name,
          location_name: w.location_name,
          work_order_number: w.work_order_number,
        }))}
        preselectedWorker={aiPreselectedWorker}
        onSaved={(msg) => {
          setSuccess(msg);
          loadAll();
        }}
      />

      {/* Team Office Punching Machine Workers -> Save to Manpower (WO-Wise) Modal */}
      {isAdmin && (
        <Modal
          open={machineWorkersOpen}
          title="Punching Machine Workers — Save to Manpower (Work Order-Wise) & Rename"
          onClose={() => setMachineWorkersOpen(false)}
          maxWidth="max-w-6xl"
        >
          <PunchingMachineWorkersPanel onChanged={loadAll} />
        </Modal>
      )}

      {/* Quick Admin Rename / Change Work Order Modal */}
      {isAdmin && (
        <QuickRenameWorkerModal
          target={renameTarget}
          contracts={contracts.map((c) => ({
            id: c.id,
            work_order_number: c.work_order_number,
            location_name: locations.find((l) => l.id === c.location_id)?.name,
          }))}
          onClose={() => setRenameTarget(null)}
          onSaved={(msg) => {
            setSuccess(msg);
            loadAll();
          }}
        />
      )}

      {/* Admin-Only Remove Manpower Modal */}
      <Modal
        open={Boolean(removeTarget) && isAdmin}
        title="Remove Manpower Record (Admin Only)"
        onClose={() => {
          setRemoveTarget(null);
          setRemoveReason('');
        }}
        maxWidth="max-w-md"
      >
        <form onSubmit={confirmRemoveWorker} className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-md p-3 text-xs text-red-900">
            Are you sure you want to remove{' '}
            <strong>{removeTarget?.name}</strong> ({removeTarget?.staff_code || `W-${removeTarget?.id}`}) from active
            manpower? All historical attendance, payroll, bank, and document records are safely archived and recoverable
            by Admin.
          </div>
          <div>
            <label className={labelCls}>Removal Reason (Optional)</label>
            <input
              type="text"
              value={removeReason}
              onChange={(e) => setRemoveReason(e.target.value)}
              placeholder="e.g. Left site / contract completed / duplicate entry"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => {
                setRemoveTarget(null);
                setRemoveReason('');
              }}
              className={secondaryBtnCls}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={removingWorker}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
              {removingWorker ? 'Removing...' : 'Remove Worker'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Quick Single-Worker Gate Pass & Expiry Modal */}
      <Modal
        open={Boolean(gpQuickTarget)}
        title={`Gate Pass Details — ${gpQuickTarget?.name || ''} (${gpQuickTarget?.staff_code || `W-${gpQuickTarget?.id}`})`}
        onClose={() => setGpQuickTarget(null)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveGatePassQuick} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Gate Pass Number</label>
              <input
                type="text"
                value={gpQuickForm.gate_pass_number}
                onChange={(e) => setGpQuickForm({ ...gpQuickForm, gate_pass_number: e.target.value })}
                placeholder="e.g. GP-2026-104"
                className={`${inputCls} font-mono`}
                autoFocus
              />
            </div>
            <div>
              <label className={labelCls}>Gate Pass Expiry Date</label>
              <input
                type="date"
                value={gpQuickForm.gate_pass_expiry}
                onChange={(e) => {
                  const nextExp = e.target.value;
                  const autoStat = nextExp
                    ? nextExp < TODAY_ISO()
                      ? 'Expired'
                      : 'Valid'
                    : gpQuickForm.gate_pass_number
                    ? 'Valid'
                    : 'Pending';
                  setGpQuickForm({
                    ...gpQuickForm,
                    gate_pass_expiry: nextExp,
                    gate_pass_status: gpQuickForm.gate_pass_status === 'Rejected' ? 'Rejected' : autoStat,
                  });
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Issuing Company / Plant</label>
              <input
                type="text"
                value={gpQuickForm.gate_pass_company}
                onChange={(e) => setGpQuickForm({ ...gpQuickForm, gate_pass_company: e.target.value })}
                placeholder="e.g. IOCL"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Gate Pass Status</label>
              <select
                value={gpQuickForm.gate_pass_status}
                onChange={(e) => setGpQuickForm({ ...gpQuickForm, gate_pass_status: e.target.value })}
                className={inputCls}
              >
                <option value="Pending">Pending</option>
                <option value="Valid">Valid</option>
                <option value="Expired">Expired</option>
                <option value="Rejected">Rejected</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setGpQuickTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={gpQuickSaving} className={primaryBtnCls}>
              <Check className="w-4 h-4" />
              {gpQuickSaving ? 'Saving...' : 'Save Gate Pass'}
            </button>
          </div>
        </form>
      </Modal>

      {/* All Workers Bulk Gate Pass No & Expiry Date Entry Modal */}
      <Modal
        open={gpBulkOpen}
        title="Gate Pass No. & Expiry Date Entry (All Workers)"
        subtitle="Enter or update Gate Pass Number, Expiry Date, and Issuing Company for any worker in one table and save all changes together."
        onClose={() => setGpBulkOpen(false)}
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="text"
              value={gpBulkSearch}
              onChange={(e) => setGpBulkSearch(e.target.value)}
              placeholder="Search worker name, ID, location, or gate pass no..."
              className={`${inputCls} max-w-sm`}
            />
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={gpBulkOnlyMissing}
                onChange={(e) => setGpBulkOnlyMissing(e.target.checked)}
                className="rounded border-slate-300"
              />
              Show only missing / expired gate passes
            </label>
          </div>

          <div className="border border-slate-200 rounded-md overflow-x-auto max-h-[55vh] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 z-10">
                <tr>
                  <th className="py-2.5 px-3">Worker ID &amp; Name</th>
                  <th className="py-2.5 px-3">Site / Work Order</th>
                  <th className="py-2.5 px-3">Gate Pass No.</th>
                  <th className="py-2.5 px-3">Expiry Date</th>
                  <th className="py-2.5 px-3">Issuing Company</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {workers
                  .filter((w) => {
                    const q = gpBulkSearch.trim().toLowerCase();
                    if (q) {
                      const hay = `${w.staff_code || ''} ${w.name} ${w.location_name} ${w.work_order_number || ''} ${w.gate_pass_number || ''}`.toLowerCase();
                      if (!hay.includes(q)) return false;
                    }
                    if (gpBulkOnlyMissing) {
                      const cur = gpBulkEdits[w.id];
                      const hasNo = Boolean((cur?.gate_pass_number || '').trim());
                      const exp = (cur?.gate_pass_expiry || '').trim();
                      const isExpired = Boolean(exp && exp < TODAY_ISO());
                      if (hasNo && exp && !isExpired) return false;
                    }
                    return true;
                  })
                  .map((w) => {
                    const rowVal = gpBulkEdits[w.id] || {
                      gate_pass_number: w.gate_pass_number || '',
                      gate_pass_expiry: w.gate_pass_expiry || '',
                      gate_pass_company: w.gate_pass_company || '',
                    };
                    return (
                      <tr key={w.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-900">
                            {w.staff_code ? <span className="font-mono text-[#0B4EA2] mr-1.5">{w.staff_code}</span> : null}
                            {w.name}
                          </div>
                          <div className="text-[11px] text-slate-500">{w.mobile}</div>
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          <div>{w.location_name}</div>
                          {w.work_order_number && <div className="font-mono text-[11px] text-slate-500">{w.work_order_number}</div>}
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={rowVal.gate_pass_number}
                            onChange={(e) =>
                              setGpBulkEdits((prev) => ({
                                ...prev,
                                [w.id]: { ...rowVal, gate_pass_number: e.target.value },
                              }))
                            }
                            placeholder="Enter Gate Pass No."
                            className="w-full min-w-[140px] px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-[#0B4EA2]"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="date"
                            value={rowVal.gate_pass_expiry}
                            onChange={(e) =>
                              setGpBulkEdits((prev) => ({
                                ...prev,
                                [w.id]: { ...rowVal, gate_pass_expiry: e.target.value },
                              }))
                            }
                            className="w-full min-w-[135px] px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-[#0B4EA2]"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={rowVal.gate_pass_company}
                            onChange={(e) =>
                              setGpBulkEdits((prev) => ({
                                ...prev,
                                [w.id]: { ...rowVal, gate_pass_company: e.target.value },
                              }))
                            }
                            placeholder="Company / Plant"
                            className="w-full min-w-[125px] px-2.5 py-1.5 text-xs border border-slate-300 rounded focus:outline-none focus:border-[#0B4EA2]"
                          />
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setGpBulkOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveBulkGatePass}
              disabled={gpBulkSaving}
              className={primaryBtnCls}
            >
              <Check className="w-4 h-4" />
              {gpBulkSaving ? 'Saving All...' : 'Save Gate Pass Changes'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Bulk Daily Wages Edit Modal */}
      <Modal
        open={wageBulkOpen}
        title="Edit Worker Daily Wages"
        subtitle="Update individual daily wage rates or filter by skill category (Skilled, Semi-Skilled, Unskilled) to apply a new rate across multiple workers at once."
        onClose={() => setWageBulkOpen(false)}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3 bg-slate-50 border border-slate-200 rounded-md p-3.5">
            <div className="flex-1 min-w-[180px]">
              <label className={labelCls}>Search Worker / ID / WO</label>
              <input
                type="text"
                value={wageBulkSearch}
                onChange={(e) => setWageBulkSearch(e.target.value)}
                placeholder="Type name, ID, designation..."
                className={inputCls}
              />
            </div>
            <div className="w-40">
              <label className={labelCls}>Skill Category</label>
              <select
                value={wageBulkSkill}
                onChange={(e) => setWageBulkSkill(e.target.value)}
                className={inputCls}
              >
                <option value="ALL">All Categories</option>
                <option value="Highly Skilled">Highly Skilled</option>
                <option value="Skilled">Skilled</option>
                <option value="Semi-Skilled">Semi-Skilled</option>
                <option value="Unskilled">Unskilled</option>
              </select>
            </div>
            <div className="flex items-end gap-2">
              <div className="w-36">
                <label className={labelCls}>Apply Rate (₹/day)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={wageBulkApplyValue}
                  onChange={(e) => setWageBulkApplyValue(e.target.value)}
                  placeholder="e.g. 794"
                  className={inputCls}
                />
              </div>
              <button
                type="button"
                onClick={applyWageToFilteredWorkers}
                className={secondaryBtnCls}
                title="Set this daily wage for all currently filtered workers"
              >
                Apply to Listed
              </button>
            </div>
          </div>

          <div className="border border-slate-200 rounded-md overflow-hidden max-h-[55vh] overflow-y-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 text-slate-600 font-semibold">
                <tr>
                  <th className="py-2.5 px-3">Worker ID &amp; Name</th>
                  <th className="py-2.5 px-3">Skill / Trade</th>
                  <th className="py-2.5 px-3">Work Order</th>
                  <th className="py-2.5 px-3 text-right">Current Wage</th>
                  <th className="py-2.5 px-3 text-right">New Daily Wage (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {getFilteredBulkWageWorkers().map((w) => {
                  const val = wageBulkEdits[w.id] ?? String(w.daily_wage ?? 0);
                  const parsed = Number(val);
                  const isChanged = val.trim() !== '' && Number.isFinite(parsed) && Math.round(parsed * 100) / 100 !== Number(w.daily_wage || 0);
                  return (
                    <tr key={w.id} className={isChanged ? 'bg-emerald-50/60' : 'hover:bg-slate-50'}>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900">
                          {w.staff_code ? <span className="font-mono text-[#0B4EA2] mr-1.5">{w.staff_code}</span> : null}
                          {w.name}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-slate-600">
                        {w.skill_category || 'Unskilled'}
                        {w.designation ? ` · ${w.designation}` : ''}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600">{w.work_order_number || '—'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500">
                        {formatINR(w.daily_wage)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={val}
                          onChange={(e) =>
                            setWageBulkEdits((prev) => ({
                              ...prev,
                              [w.id]: e.target.value,
                            }))
                          }
                          className={`w-28 px-2.5 py-1.5 text-right font-mono text-xs border rounded focus:outline-none focus:border-[#0B4EA2] ${
                            isChanged ? 'border-emerald-500 bg-white font-semibold text-emerald-900' : 'border-slate-300'
                          }`}
                        />
                      </td>
                    </tr>
                  );
                })}
                {getFilteredBulkWageWorkers().length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      No workers match the selected filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
            <span className="text-xs text-slate-600">
              {workers.filter((w) => {
                const raw = wageBulkEdits[w.id];
                if (raw === undefined || raw.trim() === '') return false;
                const num = Number(raw);
                return Number.isFinite(num) && Math.round(num * 100) / 100 !== Number(w.daily_wage || 0);
              }).length}{' '}
              worker wage(s) modified
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={() => setWageBulkOpen(false)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSaveBulkDailyWages()}
                disabled={wageBulkSaving}
                className={primaryBtnCls}
              >
                <Check className="w-4 h-4" />
                {wageBulkSaving ? 'Saving Wages...' : 'Save Daily Wages'}
              </button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Bulk Worker Master Excel/CSV Import Modal */}
      <Modal
        open={bulkOpen}
        title="Bulk Worker Master Excel / CSV Import"
        subtitle="Preview rows, inspect duplicate Worker/Mobile/UAN matches & invalid entries before committing. Existing worker records are preserved by default."
        onClose={() => {
          setBulkOpen(false);
          setBulkPreview(null);
        }}
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end bg-slate-50 border border-slate-200 rounded-md p-3.5">
            <div>
              <label className={labelCls}>Target Site / Location *</label>
              <select
                value={bulkLocId}
                onChange={(e) => {
                  setBulkLocId(e.target.value);
                  setBulkConId('');
                }}
                className={inputCls}
              >
                <option value="">-- Select Site --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Target Work Order (Optional)</label>
              <select value={bulkConId} onChange={(e) => setBulkConId(e.target.value)} className={inputCls}>
                <option value="">-- Site-Level --</option>
                {contracts
                  .filter((c) => !bulkLocId || c.location_id === Number(bulkLocId))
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
                {bulkParsing ? 'Parsing Sheet...' : 'Select Excel / CSV File'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleBulkPreviewFile}
                  disabled={bulkParsing || !bulkLocId}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {bulkPreview && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="border border-slate-200 rounded p-2.5 bg-white">
                  <div className="text-slate-500">Total Parsed Rows</div>
                  <div className="text-base font-mono font-semibold text-slate-900">{bulkPreview.stats.total_parsed}</div>
                </div>
                <div className="border border-emerald-200 rounded p-2.5 bg-emerald-50/50">
                  <div className="text-emerald-700">New Workers Ready</div>
                  <div className="text-base font-mono font-semibold text-emerald-900">{bulkPreview.stats.new_workers}</div>
                </div>
                <div className="border border-amber-300 rounded p-2.5 bg-amber-50/60">
                  <div className="text-amber-900 font-medium">⚠ Duplicate Name Found</div>
                  <div className="text-base font-mono font-semibold text-amber-950">
                    {bulkPreview.stats.duplicate_workers}
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-2.5 bg-slate-50">
                  <div className="text-slate-600">Invalid Rows (Skipped)</div>
                  <div className="text-base font-mono font-semibold text-slate-900">{bulkPreview.stats.invalid_rows}</div>
                </div>
              </div>

              {bulkPreview.errorRows.length > 0 && (
                <div className="bg-red-50 border border-red-200 rounded-md p-3 text-xs space-y-1 max-h-36 overflow-y-auto">
                  <div className="font-semibold text-red-900">Invalid Rows Error Report (will not be imported):</div>
                  {bulkPreview.errorRows.map((er, i) => (
                    <div key={i} className="text-red-800 font-mono">
                      Row #{er.row_number} ({er.name || 'Unnamed'} / {er.mobile || 'No mobile'}): {(er.errors || []).join('; ')}
                    </div>
                  ))}
                </div>
              )}

              <div className="border border-slate-200 rounded-md overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Row</th>
                      <th className="py-2 px-3">Worker &amp; Father</th>
                      <th className="py-2 px-3">DOB &amp; Mobile</th>
                      <th className="py-2 px-3">Designation &amp; Skill</th>
                      <th className="py-2 px-3 text-right">Daily Wage</th>
                      <th className="py-2 px-3">Duplicate Check (Name Only)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bulkPreview.validRows.map((r, idx) => (
                      <tr key={r.row_number} className={r.is_duplicate ? 'bg-amber-50/60' : ''}>
                        <td className="py-2 px-3 font-mono text-slate-500">#{r.row_number}</td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-900">{r.name}</div>
                          {r.father_name && <div className="text-slate-500">S/o {r.father_name}</div>}
                        </td>
                        <td className="py-2 px-3 font-mono">
                          <div>{r.date_of_birth || 'DOB —'}</div>
                          <div className="text-slate-600">{r.mobile || 'Mobile —'}</div>
                          {r.uan_number && <div className="text-slate-400">UAN {r.uan_number}</div>}
                        </td>
                        <td className="py-2 px-3">
                          {r.designation || r.work_type} · {r.skill_category}
                        </td>
                        <td className="py-2 px-3 text-right font-mono">{formatINR(r.daily_wage)}</td>
                        <td className="py-2 px-3 space-y-1.5">
                          {r.is_duplicate ? (
                            <>
                              <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-semibold text-[11px] bg-amber-100 text-amber-950 border border-amber-300">
                                <AlertTriangle className="w-3 h-3" />
                                ⚠ Duplicate Name Found
                              </div>
                              {Array.isArray(r.matched_workers) && r.matched_workers.length > 0 ? (
                                <div className="space-y-1">
                                  {r.matched_workers.map((mw) => (
                                    <div
                                      key={mw.worker_id}
                                      className="text-[11px] bg-white border border-amber-200 rounded px-2 py-1 font-mono text-slate-700"
                                    >
                                      <strong className="text-[#0B4EA2]">{mw.staff_code}</strong> · {mw.name} · DOB:{' '}
                                      {mw.date_of_birth || '—'} · Mob: {mw.mobile || '—'} · {mw.location_name}
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-700">{r.duplicate_reason}</div>
                              )}
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-800 cursor-pointer pt-0.5">
                                <input
                                  type="checkbox"
                                  checked={Boolean(r.confirm_save_new)}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setBulkPreview((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            validRows: prev.validRows.map((rowItem, i) =>
                                              i === idx ? { ...rowItem, confirm_save_new: checked } : rowItem
                                            ),
                                          }
                                        : prev
                                    );
                                  }}
                                  className="rounded border-slate-400"
                                />
                                Save as separate worker (Pending Admin Merge/Ignore)
                              </label>
                            </>
                          ) : (
                            <span className="text-emerald-700 font-medium">New Worker (Unique Name)</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {bulkPreview.stats.duplicate_workers > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
                  <strong>Strict Data Protection:</strong> Existing worker records are never overwritten or auto-merged during Excel import. Duplicate-name rows remain skipped unless checked above to import as separate Worker IDs for Admin Merge or Ignore review.
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setBulkOpen(false);
                    setBulkPreview(null);
                  }}
                  className={secondaryBtnCls}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={bulkCommitting || bulkPreview.validRows.length === 0}
                  onClick={handleBulkCommit}
                  className={primaryBtnCls}
                >
                  <Check className="w-4 h-4" />
                  {bulkCommitting ? 'Importing...' : `Import ${bulkPreview.validRows.length} Valid Row(s)`}
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Worker Correction Requests Modal */}
      <Modal
        open={corrOpen}
        title="Worker Profile / Attendance / Payslip Correction Requests"
        subtitle="Review correction requests submitted by workers from the self-service portal."
        onClose={() => setCorrOpen(false)}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-3 max-h-[70vh] overflow-y-auto">
          {corrections.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">No worker correction requests submitted yet.</div>
          ) : (
            corrections.map((c) => (
              <div key={c.id} className="border border-slate-200 rounded-md p-4 bg-white space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-900 text-sm">{c.worker_name}</span>{' '}
                    {c.staff_code && <span className="font-mono text-[#0B4EA2]">{c.staff_code}</span>} ·{' '}
                    <span className="text-slate-600">{c.location_name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-700">{c.category}</span>
                    <StatusText status={c.status} />
                  </div>
                </div>
                <div className="text-slate-800 bg-slate-50 border border-slate-100 rounded p-2.5">{c.message}</div>
                <div className="text-slate-500 font-mono">Submitted: {c.created_at}</div>
                {c.status === 'Pending' ? (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={corrReply[c.id] || ''}
                      onChange={(e) => setCorrReply((p) => ({ ...p, [c.id]: e.target.value }))}
                      placeholder="Resolution note for worker..."
                      className={`${inputCls} flex-1 py-1.5 text-xs`}
                    />
                    <button
                      type="button"
                      onClick={() => handleResolveCorrection(c.id, 'Resolved')}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                    >
                      Mark Resolved
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolveCorrection(c.id, 'Rejected')}
                      className="px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded"
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  c.admin_response && (
                    <div className="text-slate-700">
                      <strong>Response:</strong> {c.admin_response}
                    </div>
                  )
                )}
              </div>
            ))
          )}
        </div>
      </Modal>

      {/* Duplicate Management Modal — Pending / Ignored / Merged (Name-Only Detection) */}
      <Modal
        open={dupReviewOpen}
        title="Duplicate Manpower Management (Name-Only Detection)"
        subtitle="SAME NAME = SHOW DUPLICATE. Admin manually chooses Merge (with Master Worker ID selection & automatic pre-merge backup) or Ignore (saved per specific pair). No automatic merging ever occurs."
        onClose={() => setDupReviewOpen(false)}
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4">
          {/* Summary KPI Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="border border-amber-200 rounded p-2.5 bg-amber-50/70">
              <div className="text-amber-900 font-medium">Pending Duplicate Pairs</div>
              <div className="text-base font-mono font-semibold text-amber-950">{dupSummary.pending_review}</div>
            </div>
            <div className="border border-emerald-200 rounded p-2.5 bg-emerald-50/60">
              <div className="text-emerald-800 font-medium">Admin Approved Separate</div>
              <div className="text-base font-mono font-semibold text-emerald-950">{dupSummary.approved_pairs}</div>
            </div>
            <div className="border border-slate-200 rounded p-2.5 bg-slate-50">
              <div className="text-slate-700 font-medium">Ignored Warnings</div>
              <div className="text-base font-mono font-semibold text-slate-900">{dupSummary.ignored_pairs}</div>
            </div>
            <div className="border border-blue-200 rounded p-2.5 bg-blue-50/50">
              <div className="text-[#0B4EA2] font-medium">Merged Records</div>
              <div className="text-base font-mono font-semibold text-[#0B4EA2]">{dupSummary.merged_records}</div>
            </div>
          </div>

          {/* Tabs: Pending / Approved / Ignored / Merged */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setDupModalTab('pending')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  dupModalTab === 'pending'
                    ? 'bg-[#0B4EA2] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Pending ({dupSummary.pending_review})
              </button>
              <button
                type="button"
                onClick={() => setDupModalTab('approved')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  dupModalTab === 'approved'
                    ? 'bg-emerald-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Approved ({dupSummary.approved_pairs})
              </button>
              <button
                type="button"
                onClick={() => setDupModalTab('ignored')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  dupModalTab === 'ignored'
                    ? 'bg-[#0B4EA2] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                Ignored ({dupSummary.ignored_pairs})
              </button>
              <button
                type="button"
                onClick={() => {
                  setDupModalTab('merged');
                  void loadMergeHistory();
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  dupModalTab === 'merged'
                    ? 'bg-[#0B4EA2] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                Merged ({dupSummary.merged_records})
              </button>
            </div>
            {!canManageDuplicates && (
              <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded">
                View-Only: Approve Duplicate, Merge &amp; Ignore actions are restricted to authorized Admin
              </span>
            )}
          </div>

          {dupModalTab === 'merged' ? (
            <div className="max-h-[60vh] overflow-y-auto space-y-2.5">
              {mergeHistoryLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">Loading merge audit history...</div>
              ) : mergeHistory.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-md">
                  No manpower records have been merged yet.
                </div>
              ) : (
                mergeHistory.map((h) => {
                  let filled: string[] = [];
                  let movedTotal = 0;
                  try {
                    filled = JSON.parse(h.filled_fields_json || '[]');
                  } catch {
                    filled = [];
                  }
                  try {
                    const ts = JSON.parse(h.transfer_summary_json || '{}');
                    const obj = (ts.transferred || {}) as Record<string, number>;
                    movedTotal = Object.values(obj).reduce((a, b) => a + Number(b || 0), 0);
                  } catch {
                    movedTotal = 0;
                  }
                  const isRecovered = Boolean(h.recovered_at);
                  return (
                    <div
                      key={h.id}
                      className={`border rounded-md p-3.5 text-xs space-y-1.5 ${
                        isRecovered ? 'border-slate-200 bg-slate-50/70' : 'border-emerald-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-amber-800 line-through">
                            {h.duplicate_name} ({h.duplicate_staff_code})
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                          <span className="font-mono text-emerald-800">
                            Master: {h.primary_name} ({h.primary_staff_code})
                          </span>
                          {isRecovered ? (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-bold">
                              RECOVERED
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                              MERGED (ORIGINAL ID ARCHIVED)
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-500 font-mono">{h.merged_at}</span>
                      </div>
                      <div className="text-slate-600">
                        Merged by <strong>{h.merged_by_name}</strong> · {movedTotal} linked record(s) transferred
                        {filled.length > 0 ? ` · Backfilled: ${filled.join(', ')}` : ''}
                      </div>
                      {h.pre_merge_backup_filename && (
                        <div className="text-[11px] font-mono text-slate-500">
                          Pre-Merge DB Backup: {h.pre_merge_backup_filename}
                        </div>
                      )}
                      {h.verification_notes && (
                        <div className="text-[11px] text-slate-600">Admin Notes: {h.verification_notes}</div>
                      )}
                      {isRecovered ? (
                        <div className="text-[11px] text-blue-800">
                          Recovered by <strong>{h.recovered_by_name}</strong> on {h.recovered_at}
                        </div>
                      ) : canManageDuplicates ? (
                        <div className="pt-1.5 flex justify-end">
                          <button
                            type="button"
                            disabled={recoveringMergeId === h.id}
                            onClick={() =>
                              void handleRecoverMergedRecord(h.id, `${h.duplicate_name} (${h.duplicate_staff_code})`)
                            }
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded disabled:opacity-50"
                          >
                            {recoveringMergeId === h.id ? 'Recovering...' : 'Recover Original Worker Record'}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : dupModalTab === 'approved' ? (
            <div className="max-h-[60vh] overflow-y-auto space-y-3">
              {dupScanLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">Loading approved duplicate pairs...</div>
              ) : dupScanPairs.filter((p) => p.status === 'Approved').length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-md">
                  No duplicate-name pairs have been explicitly approved as separate valid workers yet.
                </div>
              ) : (
                dupScanPairs
                  .filter((p) => p.status === 'Approved')
                  .map((pair) => {
                    const busy = dupActionBusy === pair.pair_key;
                    return (
                      <div key={pair.pair_key} className="border border-emerald-200 rounded-md p-4 bg-white space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold text-[11px]">
                              ADMIN APPROVED SEPARATE
                            </span>
                            <span className="font-semibold text-slate-900">
                              {pair.worker_a.name} ({pair.worker_a.staff_code} &amp; {pair.worker_b.staff_code})
                            </span>
                          </div>
                          {canManageDuplicates && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void openVerifyMergeModal(
                                    pair.worker_a.id,
                                    [pair.worker_b.id],
                                    pair.review_notes || ''
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded disabled:opacity-50"
                              >
                                <GitMerge className="w-3 h-3" />
                                Merge Instead
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleSaveDuplicateDecision(pair, 'Pending')}
                                className="px-2.5 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded disabled:opacity-50"
                              >
                                {busy ? 'Reversing...' : 'Return to Pending'}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {[pair.worker_a, pair.worker_b].map((w) => (
                            <div key={w.id} className="bg-emerald-50/40 border border-emerald-200 rounded p-2.5 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900">{w.name}</span>
                                <span className="font-mono font-bold text-[#0B4EA2]">{w.staff_code}</span>
                              </div>
                              <div className="font-mono text-[11px] text-slate-700">
                                DOB: <strong>{w.date_of_birth || 'Not set'}</strong> · Mobile:{' '}
                                <strong>{w.mobile || 'Not set'}</strong>
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Location: {w.location_name}
                                {w.work_order_number ? ` · WO ${w.work_order_number}` : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Approved as separate valid workers by <strong>{pair.reviewed_by_name || 'Admin'}</strong>
                          {pair.reviewed_at ? ` on ${pair.reviewed_at}` : ''}
                          {pair.review_notes ? ` — "${pair.review_notes}"` : ''} · Both unique Worker IDs remain active and independent.
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          ) : dupModalTab === 'ignored' ? (
            <div className="max-h-[60vh] overflow-y-auto space-y-3">
              {dupScanLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">Loading ignored pairs...</div>
              ) : dupScanPairs.filter((p) => p.status === 'Ignored').length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-md">
                  No duplicate name pairs have been ignored.
                </div>
              ) : (
                dupScanPairs
                  .filter((p) => p.status === 'Ignored')
                  .map((pair) => {
                    const busy = dupActionBusy === pair.pair_key;
                    return (
                      <div key={pair.pair_key} className="border border-slate-200 rounded-md p-4 bg-white space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold text-[11px]">
                              IGNORED PAIR
                            </span>
                            <span className="font-semibold text-slate-900">
                              {pair.worker_a.name} ({pair.worker_a.staff_code} &amp; {pair.worker_b.staff_code})
                            </span>
                          </div>
                          {canManageDuplicates && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void openVerifyMergeModal(
                                    pair.worker_a.id,
                                    [pair.worker_b.id],
                                    pair.review_notes || ''
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded disabled:opacity-50"
                              >
                                <GitMerge className="w-3 h-3" />
                                Merge Instead
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleSaveDuplicateDecision(pair, 'Pending')}
                                className="px-2.5 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded disabled:opacity-50"
                              >
                                {busy ? 'Reversing...' : 'Reverse Ignore'}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {[pair.worker_a, pair.worker_b].map((w) => (
                            <div key={w.id} className="bg-slate-50 border border-slate-200 rounded p-2.5 space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900">{w.name}</span>
                                <span className="font-mono font-bold text-[#0B4EA2]">{w.staff_code}</span>
                              </div>
                              <div className="font-mono text-[11px] text-slate-700">
                                DOB: <strong>{w.date_of_birth || 'Not set'}</strong> · Mobile:{' '}
                                <strong>{w.mobile || 'Not set'}</strong>
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Location: {w.location_name}
                                {w.work_order_number ? ` · WO ${w.work_order_number}` : ''}
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Ignored by <strong>{pair.reviewed_by_name || 'Admin'}</strong>
                          {pair.reviewed_at ? ` on ${pair.reviewed_at}` : ''}
                          {pair.review_notes ? ` — "${pair.review_notes}"` : ''} · Only this specific pair is ignored.
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          ) : (
            /* PENDING TAB — Grouped by Same Worker Name so Admin can Merge 2 or more records or Ignore specific pairs */
            <div className="max-h-[60vh] overflow-y-auto space-y-4">
              {dupScanLoading ? (
                <div className="p-8 text-center text-sm text-slate-500">Scanning all existing manpower records by name...</div>
              ) : dupScanGroups.filter((g) => g.pending_pair_count > 0).length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-600 bg-emerald-50/50 border border-emerald-200 rounded-md">
                  <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
                  No pending duplicate worker names detected in active manpower records.
                </div>
              ) : (
                dupScanGroups
                  .filter((g) => g.pending_pair_count > 0)
                  .map((group) => {
                    const selectedMasterId =
                      groupMasterChoice[group.normalized_name] || group.recommended_master_id;
                    const selectedMergeIds = (groupMergeSelected[group.normalized_name] || []).filter(
                      (id) => id !== selectedMasterId
                    );
                    const pendingPairs = group.pairs.filter((p) => p.status === 'Pending');

                    return (
                      <div
                        key={group.normalized_name}
                        className="border border-amber-300 rounded-lg p-4 bg-amber-50/30 space-y-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-bold text-[11px] bg-amber-100 text-amber-950 border border-amber-300">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              ⚠ Duplicate Name Found
                            </span>
                            <span className="text-sm font-bold text-slate-900">{group.display_name}</span>
                            <span className="text-[11px] text-slate-600">
                              ({group.workers.length} matching records · {group.pending_pair_count} pending pair
                              {group.pending_pair_count === 1 ? '' : 's'})
                            </span>
                          </div>
                          {canManageDuplicates && (
                            <button
                              type="button"
                              disabled={selectedMergeIds.length === 0}
                              onClick={() => void openVerifyMergeModal(selectedMasterId, selectedMergeIds)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md disabled:opacity-50"
                            >
                              <GitMerge className="w-3.5 h-3.5" />
                              Merge {selectedMergeIds.length > 1 ? `${selectedMergeIds.length} Selected` : 'Selected'} into Master
                            </button>
                          )}
                        </div>

                        {/* All matching records table — Admin selects Master Worker ID and which records to merge */}
                        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[11px]">
                              <tr>
                                {canManageDuplicates && <th className="py-2 px-2.5">Master ID</th>}
                                {canManageDuplicates && <th className="py-2 px-2.5">Merge</th>}
                                <th className="py-2 px-2.5">Worker ID</th>
                                <th className="py-2 px-2.5">Name</th>
                                <th className="py-2 px-2.5">DOB</th>
                                <th className="py-2 px-2.5">Mobile Number</th>
                                <th className="py-2 px-2.5">Location</th>
                                <th className="py-2 px-2.5">Linked Data</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {group.workers.map((w) => {
                                const isMaster = w.id === selectedMasterId;
                                const isCheckedForMerge = !isMaster && selectedMergeIds.includes(w.id);
                                return (
                                  <tr
                                    key={w.id}
                                    className={
                                      isMaster
                                        ? 'bg-emerald-50/50'
                                        : isCheckedForMerge
                                        ? 'bg-blue-50/30'
                                        : ''
                                    }
                                  >
                                    {canManageDuplicates && (
                                      <td className="py-2 px-2.5">
                                        <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-emerald-800">
                                          <input
                                            type="radio"
                                            name={`master-${group.normalized_name}`}
                                            checked={isMaster}
                                            onChange={() => {
                                              setGroupMasterChoice((prev) => ({
                                                ...prev,
                                                [group.normalized_name]: w.id,
                                              }));
                                              setGroupMergeSelected((prev) => {
                                                const cur = prev[group.normalized_name] || [];
                                                const withoutNewMaster = cur.filter((id) => id !== w.id);
                                                return {
                                                  ...prev,
                                                  [group.normalized_name]:
                                                    withoutNewMaster.length > 0
                                                      ? withoutNewMaster
                                                      : group.workers.map((x) => x.id).filter((id) => id !== w.id),
                                                };
                                              });
                                            }}
                                          />
                                          {isMaster ? 'Master' : ''}
                                        </label>
                                      </td>
                                    )}
                                    {canManageDuplicates && (
                                      <td className="py-2 px-2.5">
                                        {isMaster ? (
                                          <span className="text-[11px] font-semibold text-emerald-700">Active Master</span>
                                        ) : (
                                          <input
                                            type="checkbox"
                                            checked={isCheckedForMerge}
                                            onChange={(e) => {
                                              const checked = e.target.checked;
                                              setGroupMergeSelected((prev) => {
                                                const cur = prev[group.normalized_name] || [];
                                                const next = checked
                                                  ? Array.from(new Set([...cur, w.id]))
                                                  : cur.filter((id) => id !== w.id);
                                                return { ...prev, [group.normalized_name]: next };
                                              });
                                            }}
                                            aria-label={`Select ${w.staff_code} to merge`}
                                          />
                                        )}
                                      </td>
                                    )}
                                    <td className="py-2 px-2.5 font-mono font-bold text-[#0B4EA2]">{w.staff_code}</td>
                                    <td className="py-2 px-2.5">
                                      <div className="font-semibold text-slate-900">{w.name}</div>
                                      {w.father_name && (
                                        <div className="text-[11px] text-slate-500">S/o {w.father_name}</div>
                                      )}
                                    </td>
                                    <td className="py-2 px-2.5 font-mono">{w.date_of_birth || 'Not set'}</td>
                                    <td className="py-2 px-2.5 font-mono">{w.mobile || 'Not set'}</td>
                                    <td className="py-2 px-2.5">
                                      <div>{w.location_name}</div>
                                      {w.work_order_number && (
                                        <div className="text-[11px] text-slate-500 font-mono">
                                          WO {w.work_order_number}
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2 px-2.5 text-[11px] text-slate-600 font-mono">
                                      Att: {w.attendance_count ?? 0} · Pay: {w.payment_count ?? 0} · Docs:{' '}
                                      {w.document_count ?? 0}
                                      {w.has_bank_account ? ' · Bank ✓' : ''}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Pairwise Admin Controls: Approve Duplicate, Merge Records, or Ignore Warning */}
                        {canManageDuplicates && (
                          <div className="space-y-2 pt-1">
                            <div className="text-[11px] font-semibold text-slate-700">
                              Pairwise Admin Decision (Approve Duplicate keeps both unique Worker IDs; Merge combines into Master; Ignore keeps unchanged):
                            </div>
                            {pendingPairs.map((pair) => {
                              const busy = dupActionBusy === pair.pair_key;
                              return (
                                <div
                                  key={pair.pair_key}
                                  className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded bg-white border border-slate-200"
                                >
                                  <div className="text-[11px] font-mono font-semibold text-slate-800 whitespace-nowrap">
                                    {pair.worker_a.staff_code} ↔ {pair.worker_b.staff_code}
                                  </div>
                                  <input
                                    type="text"
                                    value={dupNotes[pair.pair_key] ?? pair.review_notes ?? ''}
                                    onChange={(e) =>
                                      setDupNotes((prev) => ({ ...prev, [pair.pair_key]: e.target.value }))
                                    }
                                    placeholder="Optional Admin note (e.g. verified two separate workers / same person confirmed)..."
                                    className={`${inputCls} flex-1 py-1 text-xs`}
                                  />
                                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleSaveDuplicateDecision(pair, 'Approved')}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded disabled:opacity-50"
                                    >
                                      <ShieldCheck className="w-3.5 h-3.5" />
                                      {busy ? 'Saving...' : 'Approve Duplicate'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void openVerifyMergeModal(
                                          pair.worker_a.id,
                                          [pair.worker_b.id],
                                          dupNotes[pair.pair_key] ?? pair.review_notes ?? ''
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded disabled:opacity-50"
                                    >
                                      <GitMerge className="w-3.5 h-3.5" />
                                      Merge Records
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleSaveDuplicateDecision(pair, 'Ignored')}
                                      className="px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded disabled:opacity-50"
                                    >
                                      {busy ? 'Saving...' : 'Ignore Warning'}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Merge Summary & Final Admin Confirmation Modal (Supports 1 or Multiple Duplicates into Master Worker ID) */}
      <Modal
        open={mergeOpen}
        onClose={() => {
          if (!mergeExecuting) {
            setMergeOpen(false);
            setMergePreview(null);
            setMergeError('');
          }
        }}
        title="Merge Summary & Final Admin Confirmation"
        subtitle="Zero-Overwrite Guarantee: Master worker's populated details are never overwritten (only blank fields are backfilled). Review both records and all linked attendance, payments, bank details, and documents before confirming."
        maxWidth="max-w-5xl"
      >
        {mergeLoading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
            Preparing merge summary and verifying linked records...
          </div>
        ) : !mergePreview ? (
          <div className="space-y-3">
            {mergeError && <InlineAlert type="error" message={mergeError} />}
            <div className="flex justify-end">
              <button type="button" onClick={() => setMergeOpen(false)} className={secondaryBtnCls}>
                Close
              </button>
            </div>
          </div>
        ) : (() => {
          const dupList = mergePreview.duplicate_workers || [mergePreview.duplicate_worker];
          const allWorkersInMerge = [mergePreview.primary_worker, ...dupList];
          return (
            <div className="space-y-4 text-xs">
              {mergeError && <InlineAlert type="error" message={mergeError} onDismiss={() => setMergeError('')} />}

              {/* Master Worker ID Selector Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-md bg-slate-50 border border-slate-200">
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-300 text-[11px] font-bold">
                      ⚠ Duplicate Name Found
                    </span>
                    <span>{mergePreview.match_reason}</span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Original Worker IDs are archived safely (never permanently deleted) with a pre-merge SQLite backup &amp; full audit log.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    Master Worker ID:
                  </label>
                  <select
                    value={mergePreview.primary_worker.id}
                    disabled={mergeLoading || mergeExecuting}
                    onChange={(e) => void handleSelectMasterInPreview(Number(e.target.value))}
                    className={`${inputCls} py-1 text-xs font-mono w-auto`}
                  >
                    {allWorkersInMerge.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.staff_code} — {w.name} ({w.location_name})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Master & Selected Duplicate Worker Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  {
                    role: 'MASTER',
                    label: 'KEEP ACTIVE AS MASTER WORKER ID',
                    w: mergePreview.primary_worker,
                    border: 'border-emerald-300 bg-emerald-50/25',
                    badge: 'bg-emerald-700 text-white',
                  },
                  ...dupList.map((dw, idx) => ({
                    role: `DUP-${dw.id}`,
                    label: dupList.length > 1 ? `MERGE & ARCHIVE #${idx + 1} (ORIGINAL ID KEPT)` : 'MERGE & ARCHIVE (ORIGINAL ID KEPT)',
                    w: dw,
                    border: 'border-amber-300 bg-amber-50/25',
                    badge: 'bg-amber-700 text-white',
                  })),
                ].map(({ role, label, w, border, badge }) => (
                  <div key={role} className={`border-2 rounded-lg p-3.5 space-y-2.5 ${border}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide ${badge}`}>
                        {label}
                      </span>
                      <span className="font-mono font-bold text-[#0B4EA2] text-sm">{w.staff_code}</span>
                    </div>

                    <div>
                      <div className="text-sm font-bold text-slate-900">{w.name}</div>
                      <div className="text-[11px] text-slate-600">
                        {w.designation || 'Worker'} · {w.location_name}
                        {w.work_order_number ? ` · WO ${w.work_order_number}` : ''} · Daily Wage: ₹{w.daily_wage}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 bg-white border border-slate-200 rounded p-2.5 text-[11px]">
                      <div>
                        <span className="text-slate-500">DOB:</span>{' '}
                        <strong className="font-mono text-slate-900">{w.date_of_birth || '—'}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Mobile:</span>{' '}
                        <strong className="font-mono text-slate-900">{w.mobile || '—'}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Father/Husband:</span>{' '}
                        <strong className="text-slate-900">{w.father_name || '—'}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Aadhaar:</span>{' '}
                        <strong className="font-mono text-slate-900">{w.aadhaar_masked || '—'}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">PAN / UAN:</span>{' '}
                        <strong className="font-mono text-slate-900">
                          {[w.pan_number, w.uan_number].filter(Boolean).join(' / ') || '—'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">ESIC:</span>{' '}
                        <strong className="font-mono text-slate-900">{w.esic_ip_number || '—'}</strong>
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded p-2.5 text-[11px] space-y-1">
                      <div className="font-semibold text-slate-800">Bank Account:</div>
                      {w.bank_account ? (
                        <div className="font-mono text-slate-700">
                          {w.bank_account.record_code} · {w.bank_account.bank_name} · {w.bank_account.account_number_masked} ·{' '}
                          {w.bank_account.ifsc_code} ({w.bank_account.verification_status})
                        </div>
                      ) : (
                        <div className="text-slate-400">No saved bank account</div>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-[11px]">
                      <div className="bg-white border border-slate-200 rounded px-2 py-1">
                        <div className="text-slate-500">Attendance</div>
                        <div className="font-mono font-bold text-slate-900">{w.counts.attendance}</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded px-2 py-1">
                        <div className="text-slate-500">Payments</div>
                        <div className="font-mono font-bold text-slate-900">
                          {w.counts.labour_payments} ({formatINR(w.counts.labour_payments_total)})
                        </div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded px-2 py-1">
                        <div className="text-slate-500">Salary Runs</div>
                        <div className="font-mono font-bold text-slate-900">{w.counts.payroll_items}</div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded px-2 py-1">
                        <div className="text-slate-500">Docs / Leaves</div>
                        <div className="font-mono font-bold text-slate-900">
                          {w.counts.documents} / {w.counts.leaves}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Merge Summary & Anti-Double-Counting Plan */}
              <div className="border border-slate-200 rounded-lg p-3.5 bg-white space-y-2.5">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                  Summary of Data to Be Merged (Zero Data Loss · Zero Double-Counting)
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="p-2 rounded bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">Attendance Merging</div>
                    <div className="font-mono font-bold text-slate-900">
                      {mergePreview.transfer_plan.attendance_to_move}
                      {mergePreview.transfer_plan.attendance_date_conflicts > 0
                        ? ` (${mergePreview.transfer_plan.attendance_date_conflicts} overlap skipped)`
                        : ''}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">Payments &amp; Advances</div>
                    <div className="font-mono font-bold text-slate-900">
                      {mergePreview.transfer_plan.labour_payments_to_move}
                      {(mergePreview.transfer_plan.advances_to_move || 0) > 0
                        ? ` (${mergePreview.transfer_plan.advances_to_move} adv.)`
                        : ''}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">Salary / Payroll Items</div>
                    <div className="font-mono font-bold text-slate-900">
                      {mergePreview.transfer_plan.payroll_items_to_move}
                      {mergePreview.transfer_plan.payroll_run_conflicts > 0
                        ? ` (${mergePreview.transfer_plan.payroll_run_conflicts} overlap kept archived)`
                        : ''}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-slate-50 border border-slate-200">
                    <div className="text-slate-500">Docs / Leaves</div>
                    <div className="font-mono font-bold text-slate-900">
                      {mergePreview.transfer_plan.documents_to_move} / {mergePreview.transfer_plan.leaves_to_move}
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-700 bg-blue-50/70 border border-blue-200 rounded px-2.5 py-2">
                  <strong>Bank Account Handling:</strong> {mergePreview.transfer_plan.bank_account_note}
                </div>

                {mergePreview.fields_to_backfill.length > 0 && (
                  <div className="text-[11px] text-emerald-900 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-2">
                    <strong>Blank Profile Fields Auto-Filled on Master:</strong>{' '}
                    {mergePreview.fields_to_backfill.map((f) => `${f.label} (${f.value})`).join(' · ')}
                  </div>
                )}

                {mergePreview.warnings.length > 0 && (
                  <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2.5 py-2 space-y-1">
                    <div className="font-semibold">Admin Review Notes:</div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {mergePreview.warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* Final Admin Confirmation */}
              <div className="border border-blue-200 rounded-lg p-3.5 bg-blue-50/40 space-y-3">
                <div>
                  <label className={labelCls}>Admin Audit Notes (Saved in Merge History)</label>
                  <input
                    type="text"
                    value={mergeNotes}
                    onChange={(e) => setMergeNotes(e.target.value)}
                    placeholder="e.g., Confirmed same worker across sites — merging into Master Worker ID"
                    className={inputCls}
                  />
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={mergeVerifiedChecked}
                    onChange={(e) => setMergeVerifiedChecked(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span className="text-xs font-semibold text-slate-900">
                    Final Admin Confirmation: Back up the database and merge{' '}
                    <span className="text-[#0B4EA2]">
                      {dupList.map((d) => `${d.name} (${d.staff_code})`).join(', ')}
                    </span>{' '}
                    into Master Worker ID{' '}
                    <span className="text-emerald-800">
                      {mergePreview.primary_worker.name} ({mergePreview.primary_worker.staff_code})
                    </span>
                    . Original Worker IDs will be archived (never permanently deleted) with full audit history.
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={mergeExecuting}
                  onClick={() => {
                    setMergeOpen(false);
                    setMergePreview(null);
                  }}
                  className={secondaryBtnCls}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!mergeVerifiedChecked || mergeExecuting}
                  onClick={() => void handleExecuteVerifiedMerge()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50 shadow-xs"
                >
                  {mergeExecuting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Backing Up &amp; Merging...
                    </>
                  ) : (
                    <>
                      <GitMerge className="w-4 h-4" />
                      Confirm &amp; Execute Merge
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}

// ==================== DAILY LABOUR ATTENDANCE (DAILY, WEEKLY, MONTHLY, WO-WISE & AUDITED CORRECTIONS) ====================

type AttendanceStatus = 'Present' | 'Absent' | 'Half-Day' | 'Leave' | 'Weekly Off' | 'Holiday';

const ATTENDANCE_STATUSES: AttendanceStatus[] = [
  'Present',
  'Half-Day',
  'Absent',
  'Leave',
  'Weekly Off',
  'Holiday',
];

type AttendanceApprovalStatus = 'Draft' | 'Submitted' | 'Approved' | 'Rejected';

interface AttendanceRecord {
  id: number;
  worker_id: number;
  staff_code?: string;
  worker_name: string;
  work_type: string;
  location_name: string;
  work_order_number: string | null;
  attendance_date: string;
  status: AttendanceStatus;
  working_hours?: number;
  overtime_hours?: number;
  punch_reference?: string;
  first_in?: string;
  last_out?: string;
  total_punches?: number;
  late_minutes?: number;
  attendance_source?: string;
  wage_snapshot: number;
  remarks: string;
  approval_status?: AttendanceApprovalStatus;
  is_approved?: number;
  submitted_by_name?: string | null;
  submitted_at?: string | null;
  approved_by_name?: string | null;
  approved_at?: string | null;
  rejected_by_name?: string | null;
  rejected_at?: string | null;
  rejection_reason?: string;
  updated_by_name?: string | null;
}

interface MonthlyAttendanceRow {
  worker_id: number;
  staff_code?: string;
  worker_name: string;
  work_type: string;
  location_name: string;
  work_order_number: string;
  present_days: number;
  half_days: number;
  absent_days: number;
  leave_days?: number;
  off_holiday_days?: number;
  total_overtime_hours?: number;
  total_man_days: number;
  earned_wages: number;
  approval_status?: string;
  rejection_reason?: string;
}

interface WorkOrderAttendanceRow {
  location_id?: number;
  contract_id: number | null;
  work_order_number: string;
  client_name: string;
  location_name: string;
  worker_count: number;
  present_days: number;
  half_days: number;
  absent_days: number;
  total_overtime_hours?: number;
  total_man_days: number;
  earned_wages: number;
  approval_status?: string;
  rejection_reason?: string;
}

interface PeriodApprovalSummary {
  month: string;
  location_id: number | null;
  contract_id: number | null;
  total_entries: number;
  worker_count: number;
  draft_count: number;
  submitted_count: number;
  approved_count: number;
  rejected_count: number;
  total_worked_days: number;
  total_overtime_hours: number;
  status: 'None' | 'Draft' | 'Submitted' | 'Approved' | 'Rejected';
  submitted_by_name: string | null;
  submitted_at: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  rejected_by_name: string | null;
  rejected_at: string | null;
  rejection_reason: string;
}

interface AttendanceAuditRow {
  id: number;
  worker_name: string;
  staff_code?: string;
  attendance_date: string;
  location_name: string;
  work_order_number: string;
  old_status: string;
  new_status: string;
  reason: string;
  changed_by_name: string;
  changed_at: string;
}

function getMondayOfWeek(isoDate: string): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  const day = dt.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

export function AttendanceModule({
  user,
  onNavigate,
}: {
  user?: AuthUser;
  onNavigate?: (moduleId: string) => void;
}) {
  const isAdmin = user?.role === 'admin';
  const [locations, setLocations] = useState<LocOpt[]>([]);
  const [contracts, setContracts] = useState<ConOpt[]>([]);
  const [workers, setWorkers] = useState<WorkerRow[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [monthlySummary, setMonthlySummary] = useState<MonthlyAttendanceRow[]>([]);
  const [workOrderSummary, setWorkOrderSummary] = useState<WorkOrderAttendanceRow[]>([]);
  const [periodSummary, setPeriodSummary] = useState<PeriodApprovalSummary | null>(null);
  const [auditHistory, setAuditHistory] = useState<AttendanceAuditRow[]>([]);

  const [tab, setTab] = useState<'mark' | 'daily' | 'weekly' | 'monthly' | 'wo-register' | 'audit'>('mark');
  const [selectedDate, setSelectedDate] = useState(TODAY_ISO());
  const [weekStart, setWeekStart] = useState(getMondayOfWeek(TODAY_ISO()));
  const [selectedMonth, setSelectedMonth] = useState(CURRENT_MONTH_ISO());
  const [selectedLocation, setSelectedLocation] = useState('');
  const [selectedContract, setSelectedContract] = useState('');
  const [draftStatus, setDraftStatus] = useState<Record<number, AttendanceStatus>>({});
  const [draftHours, setDraftHours] = useState<Record<number, string>>({});
  const [draftOt, setDraftOt] = useState<Record<number, string>>({});
  const [draftPunch, setDraftPunch] = useState<Record<number, string>>({});
  const [draftRemarks, setDraftRemarks] = useState<Record<number, string>>({});
  const [submittingMonth, setSubmittingMonth] = useState(false);

  // Correction modal state
  const [correcting, setCorrecting] = useState<AttendanceRecord | null>(null);
  const [corrStatus, setCorrStatus] = useState<AttendanceStatus>('Present');
  const [corrHours, setCorrHours] = useState('8');
  const [corrOt, setCorrOt] = useState('0');
  const [corrReason, setCorrReason] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rowSaveState, setRowSaveState] = useState<Record<number, 'saving' | 'saved' | 'error'>>({});
  const rowTimersRef = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    return () => {
      for (const t of Object.values(rowTimersRef.current)) {
        clearTimeout(t);
      }
    };
  }, []);

  async function loadBase() {
    try {
      const [lRes, cRes, wRes] = await Promise.all([
        apiFetch<{ locations: LocOpt[] }>('/api/locations'),
        apiFetch<{ contracts: ConOpt[] }>('/api/contracts'),
        apiFetch<{ workers: WorkerRow[] }>('/api/workers'),
      ]);
      const locs = lRes.locations || [];
      setLocations(locs);
      setContracts(cRes.contracts || []);
      setWorkers(wRes.workers || []);
      if (!selectedLocation && locs.length > 0) {
        setSelectedLocation(String(locs[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load site data');
    }
  }

  async function loadAttendance() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (tab === 'weekly') {
        params.set('week_start', weekStart);
      } else if (tab === 'monthly' || tab === 'wo-register') {
        params.set('month', selectedMonth);
      } else {
        params.set('date', selectedDate);
      }
      if (selectedLocation) params.set('location_id', selectedLocation);
      if (selectedContract) params.set('contract_id', selectedContract);

      const res = await apiFetch<{
        records: AttendanceRecord[];
        monthlySummary: MonthlyAttendanceRow[];
        workOrderSummary: WorkOrderAttendanceRow[];
        auditHistory: AttendanceAuditRow[];
        periodApprovalSummary?: PeriodApprovalSummary;
      }>(`/api/attendance?${params.toString()}`);

      setRecords(res.records || []);
      setMonthlySummary(res.monthlySummary || []);
      setWorkOrderSummary(res.workOrderSummary || []);
      setAuditHistory(res.auditHistory || []);
      setPeriodSummary(res.periodApprovalSummary || null);

      const nextStatus: Record<number, AttendanceStatus> = {};
      const nextHours: Record<number, string> = {};
      const nextOt: Record<number, string> = {};
      const nextPunch: Record<number, string> = {};
      const nextRemarks: Record<number, string> = {};
      for (const r of res.records || []) {
        nextStatus[r.worker_id] = r.status;
        nextHours[r.worker_id] = String(r.working_hours ?? (r.status === 'Present' ? 8 : r.status === 'Half-Day' ? 4 : 0));
        nextOt[r.worker_id] = String(r.overtime_hours ?? 0);
        nextPunch[r.worker_id] = r.punch_reference || '';
        nextRemarks[r.worker_id] = r.remarks || '';
      }
      setDraftStatus(nextStatus);
      setDraftHours(nextHours);
      setDraftOt(nextOt);
      setDraftPunch(nextPunch);
      setDraftRemarks(nextRemarks);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBase();
  }, []);

  useEffect(() => {
    loadAttendance();
  }, [tab, selectedDate, weekStart, selectedMonth, selectedLocation, selectedContract]);

  const locationWorkers = workers.filter(
    (w) => w.is_active && (!selectedLocation || w.location_id === Number(selectedLocation))
  );
  const locationContracts = contracts.filter(
    (c) => !selectedLocation || c.location_id === Number(selectedLocation)
  );

  const recordByWorker = new Map<number, AttendanceRecord>();
  for (const r of records) {
    if (r.attendance_date === selectedDate) {
      recordByWorker.set(r.worker_id, r);
    }
  }
  const activePeriodMonth =
    tab === 'monthly' || tab === 'wo-register'
      ? selectedMonth
      : tab === 'weekly'
      ? weekStart.slice(0, 7)
      : selectedDate.slice(0, 7);

  function scheduleRowAutoSave(
    workerId: number,
    overrides: Partial<{
      status: AttendanceStatus;
      working_hours: string;
      overtime_hours: string;
      punch_reference: string;
      remarks: string;
    }>,
    immediate = false
  ) {
    if (!selectedLocation) return;
    if (rowTimersRef.current[workerId]) {
      clearTimeout(rowTimersRef.current[workerId]);
    }

    const st = overrides.status ?? draftStatus[workerId] ?? 'Present';
    const defHrs = st === 'Present' ? 8 : st === 'Half-Day' ? 4 : 0;
    const hrsRaw = overrides.working_hours !== undefined ? overrides.working_hours : draftHours[workerId];
    const otRaw = overrides.overtime_hours !== undefined ? overrides.overtime_hours : draftOt[workerId];
    const punchRaw = overrides.punch_reference !== undefined ? overrides.punch_reference : draftPunch[workerId] || '';
    const remarksRaw = overrides.remarks !== undefined ? overrides.remarks : draftRemarks[workerId] || '';

    const runSave = async () => {
      setRowSaveState((prev) => ({ ...prev, [workerId]: 'saving' }));
      try {
        await apiFetch('/api/attendance/bulk', {
          method: 'POST',
          body: {
            attendance_date: selectedDate,
            location_id: Number(selectedLocation),
            contract_id: selectedContract ? Number(selectedContract) : null,
            entries: [
              {
                worker_id: workerId,
                status: st,
                working_hours: hrsRaw !== undefined && hrsRaw !== '' ? Number(hrsRaw) : defHrs,
                overtime_hours: Number(otRaw || 0),
                punch_reference: punchRaw,
                remarks: remarksRaw,
              },
            ],
            submit_for_approval: false,
          },
        });
        setRowSaveState((prev) => ({ ...prev, [workerId]: 'saved' }));
      } catch (err: unknown) {
        setRowSaveState((prev) => ({ ...prev, [workerId]: 'error' }));
        setError(err instanceof Error ? err.message : 'Auto-save failed for attendance row');
      }
    };

    if (immediate) {
      void runSave();
    } else {
      rowTimersRef.current[workerId] = setTimeout(() => {
        void runSave();
      }, 400);
    }
  }

  async function handleSaveBulk(submitForApproval = false) {
    if (!selectedLocation) {
      setError('Please select a location before marking attendance.');
      return;
    }
    const entries = locationWorkers.map((w) => {
      const st = draftStatus[w.id] || 'Present';
      const defHrs = st === 'Present' ? 8 : st === 'Half-Day' ? 4 : 0;
      return {
        worker_id: w.id,
        status: st,
        working_hours: draftHours[w.id] !== undefined && draftHours[w.id] !== '' ? Number(draftHours[w.id]) : defHrs,
        overtime_hours: Number(draftOt[w.id] || 0),
        punch_reference: draftPunch[w.id] || '',
        remarks: draftRemarks[w.id] || '',
      };
    });
    if (entries.length === 0) {
      setError('No active workers registered at this location.');
      return;
    }

    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/attendance/bulk', {
        method: 'POST',
        body: {
          attendance_date: selectedDate,
          location_id: Number(selectedLocation),
          contract_id: selectedContract ? Number(selectedContract) : null,
          entries,
          submit_for_approval: submitForApproval,
        },
      });
      setSuccess(
        submitForApproval
          ? `Saved & submitted attendance for ${entries.length} workers on ${selectedDate} for Admin approval.`
          : `Saved draft attendance for ${entries.length} workers on ${selectedDate}. Submit monthly attendance when ready for Admin approval.`
      );
      await loadAttendance();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save attendance');
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmitMonthForApproval() {
    if (!selectedLocation) {
      setError('Select a specific site/location before submitting monthly attendance for approval.');
      return;
    }
    setSubmittingMonth(true);
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ submittedCount: number; month: string }>('/api/attendance/submit', {
        method: 'POST',
        body: {
          location_id: Number(selectedLocation),
          contract_id: selectedContract ? Number(selectedContract) : null,
          month: activePeriodMonth,
        },
      });
      setSuccess(
        `Submitted ${res.submittedCount} attendance record(s) for ${res.month} for Admin approval. Payroll can be generated once Admin approves.`
      );
      await loadAttendance();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to submit attendance for approval');
    } finally {
      setSubmittingMonth(false);
    }
  }

  async function handleSubmitCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!correcting) return;
    setError('');
    try {
      await apiFetch(`/api/attendance/${correcting.id}/correct`, {
        method: 'PATCH',
        body: {
          status: corrStatus,
          working_hours: Number(corrHours || 0),
          overtime_hours: Number(corrOt || 0),
          reason: corrReason,
        },
      });
      setSuccess(`Recorded audited attendance correction for ${correcting.worker_name} (${correcting.attendance_date}).`);
      setCorrecting(null);
      setCorrReason('');
      await loadAttendance();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Correction failed');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Attendance Register (Daily, Weekly, Monthly & WO-Wise)"
        subtitle="Mark daily worker attendance, submit monthly attendance for Admin approval, and track worked days for Monthly Payroll."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('biometric-attendance')}
                  className={secondaryBtnCls}
                >
                  <Fingerprint className="w-4 h-4" />
                  Biometric (eTimeOffice)
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('attendance-approval')}
                  className={primaryBtnCls}
                >
                  <ShieldCheck className="w-4 h-4" />
                  Attendance Approval
                </button>
              </>
            )}
            <ReportExportMenu
              variant="brand"
              label="Export Register"
              reportLabel={`Attendance Register (${tab === 'weekly' ? `Week of ${weekStart}` : selectedMonth})`}
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `attendance-${tab === 'weekly' ? weekStart : selectedMonth}`,
                  sheetName: 'Attendance Register',
                  title: `Labour Attendance Register — ${tab === 'weekly' ? `Week of ${weekStart}` : selectedMonth}`,
                  subtitle: 'Verified site-wise and work-order-wise attendance, overtime hours, approval status, and earned wages',
                  columns: [
                    'Worker ID',
                    'Worker',
                    'Location',
                    'Work Order',
                    'Trade',
                    'Present',
                    'Half-Days',
                    'Absent',
                    'Leave',
                    'Weekly Off / Holiday',
                    'OT Hours',
                    'Worked Days',
                    'Approval Status',
                    'Earned Wages (INR)',
                  ],
                  rows: monthlySummary.map((m) => [
                    m.staff_code || '',
                    m.worker_name,
                    m.location_name,
                    m.work_order_number,
                    m.work_type,
                    m.present_days,
                    m.half_days,
                    m.absent_days,
                    m.leave_days || 0,
                    m.off_holiday_days || 0,
                    m.total_overtime_hours || 0,
                    m.total_man_days,
                    m.approval_status || 'Draft',
                    m.earned_wages,
                  ]),
                  pdfColumns: ['Worker', 'Work Order', 'Present', 'Half', 'OT Hrs', 'Worked Days', 'Approval', 'Earned Wages'],
                  pdfRows: monthlySummary.map((m) => [
                    m.worker_name,
                    m.work_order_number,
                    m.present_days,
                    m.half_days,
                    m.total_overtime_hours || 0,
                    m.total_man_days,
                    m.approval_status || 'Draft',
                    formatINRPlain(m.earned_wages),
                  ]),
                })
              }
            />
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Monthly Attendance Approval & Submission Banner */}
      {selectedLocation && periodSummary && (
        <div
          className={`rounded-lg border px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
            periodSummary.status === 'Approved'
              ? 'bg-emerald-50/70 border-emerald-200'
              : periodSummary.status === 'Rejected'
              ? 'bg-red-50/70 border-red-200'
              : periodSummary.status === 'Submitted'
              ? 'bg-amber-50/70 border-amber-200'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
              {periodSummary.status === 'Approved' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : periodSummary.status === 'Rejected' ? (
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
              ) : (
                <Clock className="w-4 h-4 text-amber-700 shrink-0" />
              )}
              <span>
                Monthly Attendance Status ({periodSummary.month}):
              </span>
              <StatusText status={periodSummary.status === 'None' ? 'Draft' : periodSummary.status} />
            </div>
            <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
              {periodSummary.total_entries === 0 ? (
                <span>No attendance marked yet for {periodSummary.month}. Mark daily attendance below, then submit for Admin approval.</span>
              ) : (
                <>
                  <span>
                    Workers: <strong className="font-mono text-slate-900">{periodSummary.worker_count}</strong>
                  </span>
                  <span>
                    Total Worked Days: <strong className="font-mono text-slate-900">{periodSummary.total_worked_days}</strong>
                  </span>
                  <span>
                    OT Hours: <strong className="font-mono text-[#0B4EA2]">{periodSummary.total_overtime_hours}h</strong>
                  </span>
                  <span>
                    Entries: {periodSummary.approved_count} Approved · {periodSummary.submitted_count} Submitted · {periodSummary.draft_count} Draft · {periodSummary.rejected_count} Rejected
                  </span>
                </>
              )}
            </div>
            {periodSummary.status === 'Rejected' && periodSummary.rejection_reason && (
              <div className="text-xs text-red-800 pt-0.5">
                <strong>Admin Rejection Reason:</strong> {periodSummary.rejection_reason} — Correct daily records below and click Resubmit for Approval.
              </div>
            )}
            {periodSummary.status === 'Approved' && periodSummary.approved_by_name && (
              <div className="text-xs text-emerald-800">
                Approved by <strong>{periodSummary.approved_by_name}</strong> ({periodSummary.approved_at}) — Ready for Monthly Payroll.
              </div>
            )}
            {periodSummary.status === 'Submitted' && periodSummary.submitted_by_name && (
              <div className="text-xs text-amber-800">
                Submitted by <strong>{periodSummary.submitted_by_name}</strong> ({periodSummary.submitted_at}) — Awaiting Admin Approval before payroll can be generated.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {(periodSummary.draft_count > 0 || periodSummary.rejected_count > 0) && (
              <button
                type="button"
                disabled={submittingMonth}
                onClick={handleSubmitMonthForApproval}
                className={primaryBtnCls}
              >
                <Send className="w-4 h-4" />
                {submittingMonth
                  ? 'Submitting...'
                  : periodSummary.rejected_count > 0
                  ? `Resubmit ${periodSummary.month} for Approval`
                  : `Submit ${periodSummary.month} for Approval`}
              </button>
            )}
            {isAdmin && (periodSummary.submitted_count > 0 || periodSummary.draft_count > 0) && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('attendance-approval')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
              >
                <ShieldCheck className="w-4 h-4" />
                Review &amp; Approve
              </button>
            )}
            {periodSummary.status === 'Approved' && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('payroll')}
                className={secondaryBtnCls}
              >
                Open Monthly Payroll
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
          {[
            { id: 'mark', label: 'Mark Daily' },
            { id: 'daily', label: 'Daily Register' },
            { id: 'weekly', label: 'Weekly Register' },
            { id: 'monthly', label: 'Monthly Register' },
            { id: 'wo-register', label: 'Work Order Summary' },
            { id: 'audit', label: `Corrections (${auditHistory.length})` },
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

        <div className="flex flex-wrap items-center gap-2">
          {tab === 'weekly' ? (
            <input
              type="date"
              value={weekStart}
              onChange={(e) => setWeekStart(getMondayOfWeek(e.target.value))}
              title="Week Start (Monday)"
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
            />
          ) : tab === 'monthly' || tab === 'wo-register' ? (
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
            />
          ) : (
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
            />
          )}
          <select
            value={selectedLocation}
            onChange={(e) => {
              setSelectedLocation(e.target.value);
              setSelectedContract('');
            }}
            className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          >
            <option value="">All Locations</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <select
            value={selectedContract}
            onChange={(e) => setSelectedContract(e.target.value)}
            className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
          >
            <option value="">All Work Orders</option>
            {locationContracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.work_order_number}
              </option>
            ))}
          </select>
        </div>
      </div>

      {tab === 'mark' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {locationWorkers.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No active workers found for the selected location. Register workers in Manpower first.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Worker</th>
                      <th className="py-3 px-4 text-right">Daily Wage</th>
                      <th className="py-3 px-4">Status ({selectedDate})</th>
                      <th className="py-3 px-3">Work Hrs</th>
                      <th className="py-3 px-3">OT Hrs</th>
                      <th className="py-3 px-3">Approval</th>
                      <th className="py-3 px-3">Punch Ref</th>
                      <th className="py-3 px-4">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {locationWorkers.map((w) => {
                      const existingRec = recordByWorker.get(w.id);
                      const rowLockedForManager = !isAdmin && existingRec?.approval_status === 'Approved';
                      const st = draftStatus[w.id] || 'Present';
                      const defHrs = st === 'Present' ? '8' : st === 'Half-Day' ? '4' : '0';
                      return (
                        <tr key={w.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-medium text-slate-900">{w.name}</div>
                            <div className="text-xs font-mono text-slate-500">
                              {w.staff_code ? `${w.staff_code} · ` : ''}{w.work_type}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(w.daily_wage)}</td>
                          <td className="py-3 px-4">
                            <select
                              value={st}
                              disabled={rowLockedForManager}
                              onChange={(e) => {
                                const nextSt = e.target.value as AttendanceStatus;
                                const nextHrs = nextSt === 'Present' ? '8' : nextSt === 'Half-Day' ? '4' : '0';
                                setDraftStatus((prev) => ({ ...prev, [w.id]: nextSt }));
                                setDraftHours((prev) => ({ ...prev, [w.id]: nextHrs }));
                                scheduleRowAutoSave(w.id, { status: nextSt, working_hours: nextHrs }, true);
                              }}
                              className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded disabled:bg-slate-100"
                            >
                              {ATTENDANCE_STATUSES.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-3">
                            <input
                              type="number"
                              min="0"
                              max="24"
                              step="0.5"
                              disabled={rowLockedForManager}
                              value={draftHours[w.id] ?? defHrs}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftHours((prev) => ({ ...prev, [w.id]: val }));
                                scheduleRowAutoSave(w.id, { working_hours: val }, false);
                              }}
                              className="w-16 px-2 py-1 text-xs font-mono border border-slate-200 rounded disabled:bg-slate-100"
                            />
                          </td>
                          <td className="py-3 px-3">
                            <input
                              type="number"
                              min="0"
                              max="16"
                              step="0.5"
                              disabled={rowLockedForManager}
                              value={draftOt[w.id] ?? '0'}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftOt((prev) => ({ ...prev, [w.id]: val }));
                                scheduleRowAutoSave(w.id, { overtime_hours: val }, false);
                              }}
                              className="w-16 px-2 py-1 text-xs font-mono border border-slate-200 rounded disabled:bg-slate-100"
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex flex-col gap-0.5">
                              {existingRec ? (
                                <StatusText status={existingRec.approval_status || 'Draft'} />
                              ) : rowSaveState[w.id] === 'saved' ? (
                                <StatusText status="Draft" />
                              ) : (
                                <span className="text-xs text-slate-400">Not saved</span>
                              )}
                              {rowSaveState[w.id] === 'saving' && (
                                <span className="text-[10px] text-amber-600 font-medium">Saving...</span>
                              )}
                              {rowSaveState[w.id] === 'saved' && (
                                <span className="text-[10px] text-emerald-700 font-medium">Auto-saved</span>
                              )}
                              {rowSaveState[w.id] === 'error' && (
                                <span className="text-[10px] text-red-600 font-medium">Save failed</span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <input
                              type="text"
                              disabled={rowLockedForManager}
                              value={draftPunch[w.id] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftPunch((prev) => ({ ...prev, [w.id]: val }));
                                scheduleRowAutoSave(w.id, { punch_reference: val }, false);
                              }}
                              placeholder="Gate/Bio #"
                              className="w-24 px-2 py-1 text-xs font-mono border border-slate-200 rounded disabled:bg-slate-100"
                            />
                          </td>
                          <td className="py-3 px-4">
                            <input
                              type="text"
                              disabled={rowLockedForManager}
                              value={draftRemarks[w.id] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftRemarks((prev) => ({ ...prev, [w.id]: val }));
                                scheduleRowAutoSave(w.id, { remarks: val }, false);
                              }}
                              placeholder="Optional note"
                              className="w-full min-w-[110px] px-2.5 py-1 text-xs border border-slate-200 rounded disabled:bg-slate-100"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span className="text-xs text-slate-600">
                  {locationWorkers.length} workers listed for {selectedDate} · Row edits auto-save immediately to server; submit when ready for Admin approval.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => handleSaveBulk(false)} disabled={saving} className={secondaryBtnCls}>
                    <Check className="w-4 h-4" />
                    {saving ? 'Saving...' : 'Save Draft'}
                  </button>
                  <button type="button" onClick={() => handleSaveBulk(true)} disabled={saving} className={primaryBtnCls}>
                    <Send className="w-4 h-4" />
                    {saving ? 'Submitting...' : 'Save & Submit for Approval'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'daily' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading daily register...</div>
          ) : records.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No attendance marked on {selectedDate}.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Worker</th>
                  <th className="py-3 px-4">Location &amp; WO</th>
                  <th className="py-3 px-4">Attendance</th>
                  <th className="py-3 px-4">Approval Status</th>
                  <th className="py-3 px-4">In / Out &amp; Punches</th>
                  <th className="py-3 px-4 text-right">Hrs / OT</th>
                  <th className="py-3 px-4 text-right">Earned Wage (INR)</th>
                  <th className="py-3 px-4">Punch / Remarks</th>
                  <th className="py-3 px-4 text-right">Correction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {records.map((r) => {
                  const earned =
                    r.status === 'Present' ? r.wage_snapshot : r.status === 'Half-Day' ? r.wage_snapshot * 0.5 : 0;
                  const canCorrect = isAdmin || r.approval_status !== 'Approved';
                  const isBiometric = r.attendance_source === 'Biometric' || Boolean(r.first_in || (r.total_punches ?? 0) > 0);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs">{r.attendance_date}</td>
                      <td className="py-3 px-4 font-medium text-slate-900">
                        {r.worker_name}
                        {r.staff_code && <div className="text-xs font-mono text-slate-500">{r.staff_code}</div>}
                      </td>
                      <td className="py-3 px-4 text-slate-600 text-xs">
                        {r.location_name} {r.work_order_number ? `· ${r.work_order_number}` : ''}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={r.status} />
                        {isBiometric && (
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium text-[#0B4EA2]">
                            <Fingerprint className="w-3 h-3" /> Biometric
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={r.approval_status || 'Draft'} />
                        {r.approval_status === 'Rejected' && r.rejection_reason && (
                          <div className="text-[11px] text-red-700 mt-0.5 max-w-[160px] truncate" title={r.rejection_reason}>
                            {r.rejection_reason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-700 whitespace-nowrap">
                        {r.first_in || r.last_out || (r.total_punches ?? 0) > 0 ? (
                          <div className="space-y-0.5">
                            <div>
                              {r.first_in || '—'} → {r.last_out || '—'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {r.total_punches ?? 0} punch{(r.total_punches ?? 0) === 1 ? '' : 'es'}
                              {(r.late_minutes ?? 0) > 0 ? (
                                <span className="ml-1.5 text-amber-700 font-semibold">Late {r.late_minutes}m</span>
                              ) : null}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Manual</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                        {r.working_hours ?? 0}h / {r.overtime_hours ?? 0}h OT
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(earned)}</td>
                      <td className="py-3 px-4 text-xs text-slate-500">
                        {r.punch_reference ? <span className="font-mono text-slate-700">[{r.punch_reference}] </span> : null}
                        {r.remarks || '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {canCorrect ? (
                          <button
                            type="button"
                            onClick={() => {
                              setCorrecting(r);
                              setCorrStatus(r.status);
                              setCorrHours(String(r.working_hours ?? 8));
                              setCorrOt(String(r.overtime_hours ?? 0));
                              setCorrReason('');
                            }}
                            className="text-xs font-medium text-[#0B4EA2] hover:underline"
                          >
                            Correct (Audited)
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
          )}
        </div>
      )}

      {(tab === 'weekly' || tab === 'monthly') && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {monthlySummary.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No attendance records found for {tab === 'weekly' ? `week starting ${weekStart}` : selectedMonth}.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Worker &amp; Worker ID</th>
                  <th className="py-3 px-4">Site &amp; Work Order</th>
                  <th className="py-3 px-3 text-right">Present</th>
                  <th className="py-3 px-3 text-right">Half</th>
                  <th className="py-3 px-3 text-right">Absent</th>
                  <th className="py-3 px-3 text-right">Leave / Off</th>
                  <th className="py-3 px-3 text-right">OT Hrs</th>
                  <th className="py-3 px-4 text-right">Worked Days</th>
                  <th className="py-3 px-4">Approval Status</th>
                  <th className="py-3 px-4 text-right">Earned Wages (INR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {monthlySummary.map((m, idx) => (
                  <tr key={`${m.worker_id}-${idx}`} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{m.worker_name}</div>
                      <div className="text-xs text-slate-500">
                        {m.staff_code ? `${m.staff_code} · ` : ''}
                        {m.work_type}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <div className="text-slate-800">{m.location_name}</div>
                      <div className="font-mono text-slate-500">{m.work_order_number}</div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700">{m.present_days}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-700">{m.half_days}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-red-700">{m.absent_days}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                      {m.leave_days || 0} / {m.off_holiday_days || 0}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#0B4EA2]">
                      {m.total_overtime_hours || 0}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">{m.total_man_days}</td>
                    <td className="py-3 px-4">
                      <StatusText status={m.approval_status || 'Draft'} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {formatINR(m.earned_wages)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'wo-register' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {workOrderSummary.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No Work Order attendance registers found for {selectedMonth}.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Work Order &amp; Client</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4 text-right">Workers</th>
                  <th className="py-3 px-4 text-right">Present / Half / Absent</th>
                  <th className="py-3 px-4 text-right">Total Worked Days</th>
                  <th className="py-3 px-4">Approval Status</th>
                  <th className="py-3 px-4 text-right">Total Wage Cost (INR)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {workOrderSummary.map((wo, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-mono font-semibold text-slate-900">{wo.work_order_number}</div>
                      {wo.client_name && <div className="text-xs text-slate-500">{wo.client_name}</div>}
                    </td>
                    <td className="py-3 px-4 text-slate-700">{wo.location_name}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{wo.worker_count}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      <span className="text-emerald-700">{wo.present_days}P</span> /{' '}
                      <span className="text-amber-700">{wo.half_days}H</span> /{' '}
                      <span className="text-red-700">{wo.absent_days}A</span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">{wo.total_man_days}</td>
                    <td className="py-3 px-4">
                      <StatusText status={wo.approval_status || 'Draft'} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                      {formatINR(wo.earned_wages)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {auditHistory.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No attendance corrections logged yet.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Changed At</th>
                  <th className="py-3 px-4">Worker &amp; Date</th>
                  <th className="py-3 px-4">Change</th>
                  <th className="py-3 px-4">Reason</th>
                  <th className="py-3 px-4">Edited By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {auditHistory.map((a) => (
                  <tr key={a.id}>
                    <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">{a.changed_at}</td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{a.worker_name}</div>
                      <div className="font-mono text-slate-500">
                        {a.attendance_date} · {a.location_name}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono">
                      {a.old_status} &rarr; <strong>{a.new_status}</strong>
                    </td>
                    <td className="py-3 px-4 text-slate-700">{a.reason}</td>
                    <td className="py-3 px-4 text-slate-600">{a.changed_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      <Modal
        open={Boolean(correcting)}
        title="Audited Attendance Correction"
        subtitle={correcting ? `${correcting.worker_name} · ${correcting.attendance_date}` : ''}
        onClose={() => setCorrecting(null)}
      >
        <form onSubmit={handleSubmitCorrection} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Corrected Status</label>
              <select
                value={corrStatus}
                onChange={(e) => setCorrStatus(e.target.value as AttendanceStatus)}
                className={inputCls}
              >
                {ATTENDANCE_STATUSES.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Working Hours</label>
              <input
                type="number"
                min="0"
                max="24"
                step="0.5"
                value={corrHours}
                onChange={(e) => setCorrHours(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Overtime Hours</label>
              <input
                type="number"
                min="0"
                max="16"
                step="0.5"
                value={corrOt}
                onChange={(e) => setCorrOt(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Mandatory Reason for Correction (Audit Trail)</label>
            <textarea
              rows={2}
              required
              value={corrReason}
              onChange={(e) => setCorrReason(e.target.value)}
              placeholder="Explain why attendance status or hours are being corrected..."
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCorrecting(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              Save Audited Correction
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==================== DAILY LABOUR PAYMENT ====================

interface WorkerBalanceRow {
  worker_id: number;
  worker_name: string;
  mobile: string;
  daily_wage: number;
  work_type: string;
  location_name: string;
  total_days_worked: number;
  total_earned: number;
  total_wage_paid: number;
  total_advance_given: number;
  total_advance_recovered: number;
  outstanding_advance: number;
  total_loan_given?: number;
  total_loan_recovered?: number;
  outstanding_loan?: number;
  pending_payment: number;
  bank_account_id?: number | null;
  bank_account_holder_name?: string;
  bank_name?: string;
  bank_branch_name?: string;
  bank_ifsc_code?: string;
  account_number_masked?: string;
  account_number_full?: string | null;
  bank_verification_status?: string;
}

type LabourPaymentType = 'Wage' | 'Advance' | 'Recovery' | 'Loan' | 'Loan Recovery';

interface PaymentRow {
  id: number;
  worker_id: number;
  worker_name: string;
  location_name: string;
  payment_date: string;
  amount: number;
  payment_mode: string;
  payment_type: LabourPaymentType;
  reference_no: string;
  remarks: string;
  recorded_by_name: string;
  bank_account_id?: number | null;
  resolved_bank_account_id?: number | null;
  bank_account_holder_name?: string;
  bank_name?: string;
  bank_branch_name?: string;
  bank_ifsc_code?: string;
  bank_name_snapshot?: string;
  ifsc_snapshot?: string;
  account_last4_snapshot?: string;
  account_number_masked?: string;
  account_number_full?: string | null;
}

export function LabourPaymentsModule() {
  const [balances, setBalances] = useState<WorkerBalanceRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [canViewFullBank, setCanViewFullBank] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [tab, setTab] = useState<'balances' | 'history'>('balances');
  const [selectedWorkerId, setSelectedWorkerId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [form, setForm] = useState({
    worker_id: '',
    payment_date: TODAY_ISO(),
    amount: '',
    payment_mode: 'Bank Transfer',
    payment_type: 'Wage' as LabourPaymentType,
    reference_no: '',
    remarks: '',
  });

  async function loadAll() {
    setLoading(true);
    try {
      const res = await apiFetch<{
        workerBalances: WorkerBalanceRow[];
        payments: PaymentRow[];
        permissions?: { can_view_full_bank_details?: boolean };
      }>('/api/labour-payments');
      setBalances(res.workerBalances || []);
      setPayments(res.payments || []);
      setCanViewFullBank(Boolean(res.permissions?.can_view_full_bank_details));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load labour payments');
    } finally {
      setLoading(false);
    }
  }

  async function handleCopyPaymentAccount(
    bankAccountId: number | null | undefined,
    fullAccountNumber: string | null | undefined,
    key: string
  ) {
    if (!fullAccountNumber || !canViewFullBank) return;
    try {
      await navigator.clipboard.writeText(fullAccountNumber);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2500);
      if (bankAccountId) {
        await apiFetch(`/api/worker-bank-accounts/${bankAccountId}/audit-copy`, {
          method: 'POST',
          body: { context: 'labour_payments_screen' },
        }).catch(() => {});
      }
    } catch {
      setError('Unable to copy account number to clipboard in this browser.');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  function openPaymentModal(workerId?: number, suggestedAmount?: number) {
    setForm({
      worker_id: workerId ? String(workerId) : balances[0] ? String(balances[0].worker_id) : '',
      payment_date: TODAY_ISO(),
      amount: suggestedAmount && suggestedAmount > 0 ? String(suggestedAmount) : '',
      payment_mode: 'Cash',
      payment_type: 'Wage',
      reference_no: '',
      remarks: '',
    });
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/labour-payments', {
        method: 'POST',
        body: {
          ...form,
          worker_id: Number(form.worker_id),
          amount: Number(form.amount),
        },
      });
      setSuccess('Labour payment recorded');
      setModalOpen(false);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save payment');
    }
  }

  const totalEarned = balances.reduce((s, b) => s + b.total_earned, 0);
  const totalPaid = balances.reduce((s, b) => s + b.total_wage_paid + b.total_advance_given + (b.total_loan_given || 0), 0);
  const totalPending = balances.reduce((s, b) => s + Math.max(0, b.pending_payment), 0);
  const totalAdvanceOut = balances.reduce((s, b) => s + b.outstanding_advance, 0);
  const totalLoanOut = balances.reduce((s, b) => s + (b.outstanding_loan || 0), 0);

  const visibleHistory = selectedWorkerId
    ? payments.filter((p) => p.worker_id === selectedWorkerId)
    : payments;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Daily Labour Payments, Advances & Loans"
        subtitle="Automatic daily wage calculation from attendance, with separate Advance and Loan balance tracking."
        actions={
          <div className="flex items-center gap-2">
            <ReportExportMenu
              label="Export Report"
              reportLabel="Labour Payments, Advances & Loans"
              onExport={(format) =>
                exportStructuredReport({
                  format,
                  filenameBase: `labour-payments-${TODAY_ISO()}`,
                  sheetName: 'Labour Balances',
                  title: 'Labour Payments, Advances & Loan Balances Report',
                  subtitle: 'Earned wages, disbursements, outstanding advances, and loan balances',
                  columns: [
                    'Worker',
                    'Location',
                    'Days Worked',
                    'Earned Wages (INR)',
                    'Wage Paid (INR)',
                    'Advance Given (INR)',
                    'Advance Balance (INR)',
                    'Loan Given (INR)',
                    'Loan Balance (INR)',
                    'Pending Payment (INR)',
                  ],
                  rows: balances.map((b) => [
                    b.worker_name,
                    b.location_name,
                    b.total_days_worked,
                    b.total_earned,
                    b.total_wage_paid,
                    b.total_advance_given,
                    b.outstanding_advance,
                    b.total_loan_given || 0,
                    b.outstanding_loan || 0,
                    b.pending_payment,
                  ]),
                  pdfColumns: ['Worker', 'Location', 'Days', 'Earned', 'Wage Paid', 'Adv Bal', 'Loan Bal', 'Pending'],
                  pdfRows: balances.map((b) => [
                    b.worker_name,
                    b.location_name,
                    b.total_days_worked,
                    formatINRPlain(b.total_earned),
                    formatINRPlain(b.total_wage_paid),
                    formatINRPlain(b.outstanding_advance),
                    formatINRPlain(b.outstanding_loan || 0),
                    formatINRPlain(b.pending_payment),
                  ]),
                })
              }
            />
            <button type="button" onClick={() => openPaymentModal()} className={primaryBtnCls}>
              <Plus className="w-4 h-4" />
              Record Payment / Advance / Loan
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell label="Total Earned Wages" value={formatINR(totalEarned)} />
        <StatCell label="Total Disbursed (Wage/Adv/Loan)" value={formatINR(totalPaid)} />
        <StatCell
          label="Pending Worker Payments"
          value={formatINR(totalPending)}
          tone={totalPending > 0 ? 'warning' : 'positive'}
        />
        <StatCell
          label="Outstanding Adv. / Loan"
          value={formatINR(totalAdvanceOut)}
          subtext={`Loan Bal: ${formatINR(totalLoanOut)}`}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          <button
            type="button"
            onClick={() => {
              setTab('balances');
              setSelectedWorkerId(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded ${
              tab === 'balances' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Worker Wage Balances ({balances.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`px-3 py-1.5 text-xs font-medium rounded ${
              tab === 'history' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Payment History ({visibleHistory.length})
          </button>
        </div>
        {selectedWorkerId && tab === 'history' && (
          <button
            type="button"
            onClick={() => setSelectedWorkerId(null)}
            className="text-xs font-medium text-[#0B4EA2] hover:underline"
          >
            Showing single worker history · Clear filter
          </button>
        )}
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading labour ledger...</div>
      ) : tab === 'balances' ? (
        balances.length === 0 ? (
          <EmptyState
            title="No worker wage balances yet"
            description="Register workers and mark their daily attendance to automatically calculate wages, advances, and pending balances."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Worker &amp; Location</th>
                  <th className="py-3 px-4">Bank Account (Payment)</th>
                  <th className="py-3 px-4 text-right">Days</th>
                  <th className="py-3 px-4 text-right">Earned</th>
                  <th className="py-3 px-4 text-right">Wage Paid</th>
                  <th className="py-3 px-4 text-right">Adv. Balance</th>
                  <th className="py-3 px-4 text-right">Loan Balance</th>
                  <th className="py-3 px-4 text-right">Pending Due</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {balances.map((b) => {
                  const displayAcct = canViewFullBank && b.account_number_full
                    ? b.account_number_full
                    : b.account_number_masked || '';
                  const copyKey = `bal-${b.worker_id}`;
                  return (
                    <tr key={b.worker_id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{b.worker_name}</div>
                        <div className="text-xs text-slate-500">
                          {b.location_name} · {formatINR(b.daily_wage)}/day
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {displayAcct ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-semibold text-slate-900 select-all">
                                {displayAcct}
                              </span>
                              {canViewFullBank && b.account_number_full && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyPaymentAccount(b.bank_account_id, b.account_number_full, copyKey)
                                  }
                                  title="Copy full bank account number"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 rounded border border-blue-200"
                                >
                                  {copiedKey === copyKey ? (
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
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {[b.bank_name, b.bank_ifsc_code, b.bank_branch_name].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">No bank linked</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{b.total_days_worked}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(b.total_earned)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(b.total_wage_paid)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(b.outstanding_advance)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatINR(b.outstanding_loan || 0)}</td>
                      <td
                        className={`py-3 px-4 text-right font-mono tabular-nums font-semibold ${
                          b.pending_payment > 0 ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatINR(b.pending_payment)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          onClick={() => openPaymentModal(b.worker_id, Math.max(0, b.pending_payment))}
                          className="text-xs font-medium text-[#0B4EA2] hover:underline"
                        >
                          Pay
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedWorkerId(b.worker_id);
                            setTab('history');
                          }}
                          className="text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline"
                        >
                          History
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          {visibleHistory.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No payment entries recorded yet.</div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Worker &amp; Location</th>
                  <th className="py-3 px-4">Linked Bank Account</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Mode &amp; Ref</th>
                  <th className="py-3 px-4 text-right">Amount (INR)</th>
                  <th className="py-3 px-4">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {visibleHistory.map((p) => {
                  const displayAcct = canViewFullBank && p.account_number_full
                    ? p.account_number_full
                    : p.account_number_masked || (p.account_last4_snapshot ? `XXXX${p.account_last4_snapshot}` : '');
                  const copyKey = `pay-${p.id}`;
                  const bankMeta = [
                    p.bank_name || p.bank_name_snapshot,
                    p.bank_ifsc_code || p.ifsc_snapshot,
                  ].filter(Boolean).join(' · ');
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">{p.payment_date}</td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{p.worker_name}</div>
                        <div className="text-xs text-slate-500">{p.location_name}</div>
                      </td>
                      <td className="py-3 px-4">
                        {displayAcct ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-semibold text-slate-900 select-all">
                                {displayAcct}
                              </span>
                              {canViewFullBank && p.account_number_full && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyPaymentAccount(
                                      p.resolved_bank_account_id ?? p.bank_account_id,
                                      p.account_number_full,
                                      copyKey
                                    )
                                  }
                                  title="Copy full bank account number"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 rounded border border-blue-200"
                                >
                                  {copiedKey === copyKey ? (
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
                            </div>
                            {bankMeta && <div className="text-[11px] text-slate-500">{bankMeta}</div>}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-700">{p.payment_type}</td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {p.payment_mode} {p.reference_no ? `· ${p.reference_no}` : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                        {formatINR(p.amount)}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500">{p.remarks || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      <Modal open={modalOpen} title="Record Labour Payment / Advance" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelCls}>Worker</label>
            <select
              required
              value={form.worker_id}
              onChange={(e) => setForm({ ...form, worker_id: e.target.value })}
              className={inputCls}
            >
              <option value="">-- Select Worker --</option>
              {balances.map((b) => (
                <option key={b.worker_id} value={b.worker_id}>
                  {b.worker_name} ({b.location_name}) — Pending: {formatINR(b.pending_payment)}
                </option>
              ))}
            </select>
          </div>

          {(() => {
            const selectedBal = balances.find((b) => String(b.worker_id) === String(form.worker_id));
            if (!selectedBal) return null;
            const modalAcct = canViewFullBank && selectedBal.account_number_full
              ? selectedBal.account_number_full
              : selectedBal.account_number_masked || '';
            return (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <Landmark className="w-3.5 h-3.5 text-[#0B4EA2]" />
                    <span>Worker Saved Bank Account Details</span>
                  </div>
                  {selectedBal.bank_verification_status && (
                    <StatusText status={selectedBal.bank_verification_status} />
                  )}
                </div>
                {modalAcct ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500">Account Holder:</span>{' '}
                      <span className="font-medium text-slate-900">
                        {selectedBal.bank_account_holder_name || selectedBal.worker_name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-slate-500">Account No:</span>{' '}
                      <span className="font-mono font-semibold text-slate-900 select-all">
                        {modalAcct}
                      </span>
                      {canViewFullBank && selectedBal.account_number_full && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyPaymentAccount(
                              selectedBal.bank_account_id,
                              selectedBal.account_number_full,
                              `modal-${selectedBal.worker_id}`
                            )
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#0B4EA2] bg-white hover:bg-blue-50 rounded border border-blue-200"
                        >
                          {copiedKey === `modal-${selectedBal.worker_id}` ? (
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
                    </div>
                    <div>
                      <span className="text-slate-500">Bank Name:</span>{' '}
                      <span className="font-medium text-slate-900">{selectedBal.bank_name || '—'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">IFSC Code:</span>{' '}
                      <span className="font-mono font-medium text-slate-900">{selectedBal.bank_ifsc_code || '—'}</span>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-slate-500">Branch:</span>{' '}
                      <span className="font-medium text-slate-900">{selectedBal.bank_branch_name || '—'}</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-amber-700">
                    No active bank account is saved for this worker yet. Add it under Bank Account Details to link future payments.
                  </p>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Payment Type</label>
              <select
                value={form.payment_type}
                onChange={(e) => setForm({ ...form, payment_type: e.target.value as LabourPaymentType })}
                className={inputCls}
              >
                <option value="Wage">Wage Payment</option>
                <option value="Advance">Labour Advance Given</option>
                <option value="Recovery">Advance Recovery (from Wage)</option>
                <option value="Loan">Worker Loan Given</option>
                <option value="Loan Recovery">Loan Recovery (Installment)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Payment Date</label>
              <input
                type="date"
                required
                value={form.payment_date}
                onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Amount (INR)</label>
              <input
                type="number"
                step="0.01"
                min="1"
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
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="UPI">UPI</option>
                <option value="Cash">Cash</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Reference / UTR Number</label>
              <input
                type="text"
                value={form.reference_no}
                onChange={(e) => setForm({ ...form, reference_no: e.target.value })}
                placeholder="Enter bank UTR / receipt ref"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Remarks</label>
              <input
                type="text"
                value={form.remarks}
                onChange={(e) => setForm({ ...form, remarks: e.target.value })}
                placeholder="Weekly wage settlement"
                className={inputCls}
              />
            </div>
          </div>

          <p className="text-[11px] text-slate-500 bg-amber-50/70 border border-amber-200 rounded-md px-3 py-2">
            Recording a payment updates your SiteLedger accounting ledger only. Actual bank or UPI transfer settlement must be initiated and verified through your bank portal.
          </p>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" className={primaryBtnCls}>
              Record Ledger Entry
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
