import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileText,
  History,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Pencil,
  RefreshCw,
  ScanText,
  ShieldAlert,
  ShieldCheck,
  Square,
  Upload,
  UserX,
  XCircle,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { isValidClientIfsc, lookupIfscClient } from '../lib/ifscLookup';
import { InlineAlert, inputCls, labelCls, Modal, primaryBtnCls, secondaryBtnCls, StatCell } from './ui';

export type SmartBankMatchStatus =
  | 'NEW_MATCHED'
  | 'EXISTING_DIFFERENT'
  | 'ALREADY_SAVED_IDENTICAL'
  | 'ACCOUNT_CONFLICT'
  | 'AMBIGUOUS_NAME'
  | 'INVALID_DATA';

export interface SmartBankExistingSnapshot {
  bank_account_id: number;
  record_code: string;
  bank_name: string;
  account_holder_name: string;
  account_number_masked: string;
  account_number_full?: string;
  ifsc_code: string;
  branch_name: string;
  verification_status: string;
}

export interface SmartBankCandidateWorker {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  location_name: string;
  mobile: string;
  has_bank_account: boolean;
}

export interface SmartBankMatchedRow {
  row_id: string;
  source_row_no: number;
  worker_id: number | null;
  staff_code: string;
  website_worker_name: string;
  location_name: string;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  branch_auto_detected: boolean;
  bank_auto_detected: boolean;
  match_status: SmartBankMatchStatus;
  match_status_label: string;
  match_note: string;
  can_select: boolean;
  requires_update_approval: boolean;
  approve_update: boolean;
  selected: boolean;
  issues: string[];
  missing_fields: string[];
  invalid_ifsc: boolean;
  invalid_account: boolean;
  name_mismatch_warning: string;
  existing_bank: SmartBankExistingSnapshot | null;
  conflict_info: {
    worker_id: number | null;
    worker_name: string;
    staff_code: string;
    record_code?: string;
    source: 'database' | 'uploaded_file';
    detail: string;
  } | null;
  candidate_workers?: SmartBankCandidateWorker[];
  edited_by_admin?: boolean;
}

export interface SmartBankUnmatchedRow {
  row_id: string;
  source_row_no: number;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  reason: string;
}

interface DetectSummary {
  total_detected: number;
  matched_count: number;
  eligible_new_count: number;
  existing_update_candidates: number;
  already_saved_identical: number;
  conflict_count: number;
  invalid_or_incomplete_count: number;
  ambiguous_count: number;
  unmatched_count: number;
}

interface DetectResponse {
  ok: true;
  source_filename: string;
  source_format: string;
  detection_method: string;
  summary: DetectSummary;
  matched_records: SmartBankMatchedRow[];
  unmatched_records: SmartBankUnmatchedRow[];
  warnings: string[];
}

interface CommitOutcomeItem {
  row_id: string;
  source_row_no: number;
  worker_id: number | null;
  staff_code: string;
  website_worker_name: string;
  account_holder_name: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  record_code?: string;
  outcome: 'SAVED_NEW' | 'UPDATED_EXISTING' | 'SKIPPED' | 'FAILED';
  reason: string;
}

interface CommitResponse {
  ok: true;
  batch_id: number;
  summary: {
    total_selected: number;
    saved_new: number;
    updated_existing: number;
    skipped: number;
    unmatched: number;
    failed: number;
  };
  items: CommitOutcomeItem[];
}

interface ImportHistoryBatch {
  id: number;
  source_filename: string;
  source_format: string;
  detection_method: string;
  total_detected: number;
  matched_count: number;
  unmatched_count: number;
  selected_count: number;
  saved_new_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  actor_name: string;
  actor_role: string;
  created_at: string;
  items: CommitOutcomeItem[];
  unmatched_names: string[];
}

interface SmartBankImportPanelProps {
  user: AuthUser;
  onImported: () => void | Promise<void>;
}

type SmartPanelTab = 'preview' | 'unmatched' | 'history';

function statusBadgeStyle(status: SmartBankMatchStatus): string {
  switch (status) {
    case 'NEW_MATCHED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'EXISTING_DIFFERENT':
      return 'bg-amber-50 text-amber-900 border-amber-300';
    case 'ALREADY_SAVED_IDENTICAL':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'ACCOUNT_CONFLICT':
      return 'bg-red-50 text-red-800 border-red-200';
    case 'AMBIGUOUS_NAME':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    case 'INVALID_DATA':
      return 'bg-orange-50 text-orange-800 border-orange-200';
  }
}

export function SmartBankImportPanel({ user, onImported }: SmartBankImportPanelProps) {
  const isAdmin = user.role === 'admin';
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<SmartPanelTab>('preview');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Detection state
  const [sourceMeta, setSourceMeta] = useState<{
    source_filename: string;
    source_format: string;
    detection_method: string;
  } | null>(null);
  const [summary, setSummary] = useState<DetectSummary | null>(null);
  const [matchedRows, setMatchedRows] = useState<SmartBankMatchedRow[]>([]);
  const [unmatchedRows, setUnmatchedRows] = useState<SmartBankUnmatchedRow[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [editedRowIds, setEditedRowIds] = useState<Record<string, boolean>>({});
  const [expandedCompareIds, setExpandedCompareIds] = useState<Record<string, boolean>>({});

  // Edit modal state
  const [editingRow, setEditingRow] = useState<SmartBankMatchedRow | null>(null);
  const [editForm, setEditForm] = useState({
    worker_id: '',
    detected_account_holder_name: '',
    account_number: '',
    bank_name: '',
    ifsc_code: '',
    branch_name: '',
  });
  const [editIfscBusy, setEditIfscBusy] = useState(false);
  const [editIfscHint, setEditIfscHint] = useState('');

  // Final Confirmation & Commit Result state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [commitResult, setCommitResult] = useState<CommitResponse | null>(null);

  // Import History state
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyBatches, setHistoryBatches] = useState<ImportHistoryBatch[]>([]);
  const [expandedBatchId, setExpandedBatchId] = useState<number | null>(null);

  async function loadHistory() {
    setHistoryLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; batches: ImportHistoryBatch[] }>(
        '/api/worker-bank-accounts/smart-import/history?limit=40'
      );
      setHistoryBatches(res.batches || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load import history');
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    if (activeTab === 'history') {
      void loadHistory();
    }
  }, [activeTab]);

  function handleFileChosen(file: File | null) {
    setError('');
    setNotice('');
    setCommitResult(null);
    setSelectedFile(file);
  }

  async function handleDetectBankDetails() {
    if (!selectedFile) {
      setError('Please choose an Excel (.xlsx, .xls), PDF (.pdf), or Image (.jpg, .jpeg, .png) file first.');
      return;
    }
    setDetecting(true);
    setError('');
    setNotice('');
    setCommitResult(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      const res = await apiFetch<DetectResponse>('/api/worker-bank-accounts/smart-import/detect', {
        method: 'POST',
        body: fd,
        isFormData: true,
        allowOfflineQueue: false,
        timeoutMs: 90000,
      });

      setSourceMeta({
        source_filename: res.source_filename,
        source_format: res.source_format,
        detection_method: res.detection_method,
      });
      setSummary(res.summary);
      setMatchedRows(res.matched_records || []);
      setUnmatchedRows(res.unmatched_records || []);
      setWarnings(res.warnings || []);
      setEditedRowIds({});
      // Auto-expand side-by-side comparison for existing different bank records
      const autoExpand: Record<string, boolean> = {};
      for (const r of res.matched_records || []) {
        if (r.match_status === 'EXISTING_DIFFERENT') autoExpand[r.row_id] = true;
      }
      setExpandedCompareIds(autoExpand);

      if ((res.matched_records || []).length === 0 && (res.unmatched_records || []).length > 0) {
        setActiveTab('unmatched');
        setNotice(
          `Detected ${res.summary.total_detected} record(s), but none matched existing GK CMS website workers. Review them under "Unmatched Records".`
        );
      } else {
        setActiveTab('preview');
        setNotice(
          `Detected ${res.summary.total_detected} record(s) via ${res.detection_method}: ${res.summary.matched_count} matched existing website worker(s) and ${res.summary.unmatched_count} unmatched.`
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to detect bank account details from uploaded file.');
    } finally {
      setDetecting(false);
    }
  }

  function isRowSelectable(r: SmartBankMatchedRow): boolean {
    if (!r.can_select) return false;
    if (r.match_status === 'NEW_MATCHED') return true;
    if (r.match_status === 'EXISTING_DIFFERENT') return isAdmin && r.approve_update;
    return false;
  }

  const eligibleRows = matchedRows.filter(isRowSelectable);
  const selectedRows = matchedRows.filter((r) => r.selected && isRowSelectable(r));
  const selectedNewCount = selectedRows.filter((r) => r.match_status === 'NEW_MATCHED').length;
  const selectedUpdateCount = selectedRows.filter((r) => r.match_status === 'EXISTING_DIFFERENT' && r.approve_update).length;

  function toggleRowSelection(rowId: string) {
    setMatchedRows((prev) =>
      prev.map((r) => {
        if (r.row_id !== rowId) return r;
        if (!isRowSelectable(r)) return r;
        return { ...r, selected: !r.selected };
      })
    );
  }

  function handleSelectAllEligible() {
    setMatchedRows((prev) =>
      prev.map((r) => (isRowSelectable(r) ? { ...r, selected: true } : r))
    );
  }

  function handleDeselectAll() {
    setMatchedRows((prev) => prev.map((r) => ({ ...r, selected: false })));
  }

  function handleExistingDecision(rowId: string, decision: 'skip' | 'approve_update') {
    if (!isAdmin) return;
    setMatchedRows((prev) =>
      prev.map((r) => {
        if (r.row_id !== rowId || r.match_status !== 'EXISTING_DIFFERENT') return r;
        if (decision === 'approve_update') {
          return { ...r, approve_update: true, selected: true };
        }
        return { ...r, approve_update: false, selected: false };
      })
    );
  }

  function openEditModal(row: SmartBankMatchedRow) {
    setEditingRow(row);
    setEditIfscHint('');
    setEditForm({
      worker_id: row.worker_id ? String(row.worker_id) : '',
      detected_account_holder_name: row.detected_account_holder_name || row.website_worker_name || '',
      account_number: row.account_number || '',
      bank_name: row.bank_name || '',
      ifsc_code: row.ifsc_code || '',
      branch_name: row.branch_name || '',
    });
  }

  async function handleEditIfscChange(rawVal: string) {
    const clean = rawVal.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
    setEditForm((prev) => ({ ...prev, ifsc_code: clean }));
    setEditIfscHint('');
    if (!isValidClientIfsc(clean)) return;
    setEditIfscBusy(true);
    try {
      const info = await lookupIfscClient(clean);
      if (info && info.ifsc_code === clean) {
        setEditForm((prev) => ({
          ...prev,
          branch_name: info.branch_name || prev.branch_name,
          bank_name: prev.bank_name.trim() || info.bank_name,
        }));
        if (info.branch_name) {
          setEditIfscHint(`Branch auto-detected: ${info.branch_name}`);
        }
      }
    } finally {
      setEditIfscBusy(false);
    }
  }

  async function handleSaveEditedRow(e: React.FormEvent) {
    e.preventDefault();
    if (!editingRow) return;
    setRechecking(true);
    setError('');
    try {
      const updatedPayload = matchedRows.map((r) => {
        if (r.row_id !== editingRow.row_id) {
          return {
            row_id: r.row_id,
            source_row_no: r.source_row_no,
            worker_id: r.worker_id,
            detected_worker_name: r.detected_worker_name,
            detected_account_holder_name: r.detected_account_holder_name,
            account_number: r.account_number,
            bank_name: r.bank_name,
            ifsc_code: r.ifsc_code,
            branch_name: r.branch_name,
            approve_update: r.approve_update,
            selected: r.selected,
          };
        }
        return {
          row_id: r.row_id,
          source_row_no: r.source_row_no,
          worker_id: editForm.worker_id ? Number(editForm.worker_id) : r.worker_id,
          detected_worker_name: r.detected_worker_name,
          detected_account_holder_name: editForm.detected_account_holder_name.trim(),
          account_number: editForm.account_number.replace(/\s+/g, ''),
          bank_name: editForm.bank_name.trim(),
          ifsc_code: editForm.ifsc_code.trim().toUpperCase(),
          branch_name: editForm.branch_name.trim(),
          approve_update: r.approve_update,
          selected: r.selected,
        };
      });

      const res = await apiFetch<{
        ok: boolean;
        matched_records: SmartBankMatchedRow[];
        summary: DetectSummary;
        warnings: string[];
      }>('/api/worker-bank-accounts/smart-import/recheck', {
        method: 'POST',
        body: { rows: updatedPayload },
        allowOfflineQueue: false,
      });

      setMatchedRows(res.matched_records || []);
      setSummary((prev) =>
        prev
          ? {
              ...res.summary,
              total_detected: prev.total_detected,
              unmatched_count: unmatchedRows.length,
            }
          : res.summary
      );
      setWarnings(res.warnings || []);
      setEditedRowIds((prev) => ({ ...prev, [editingRow.row_id]: true }));
      setEditingRow(null);
      setNotice('Row updated and re-validated against live GK CMS bank records.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to re-validate edited record.');
    } finally {
      setRechecking(false);
    }
  }

  async function handleConfirmCommit() {
    if (selectedRows.length === 0) {
      setError('Select at least one eligible matched worker before importing.');
      setConfirmOpen(false);
      return;
    }
    setCommitting(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<CommitResponse>('/api/worker-bank-accounts/smart-import/commit', {
        method: 'POST',
        body: {
          source_filename: sourceMeta?.source_filename || selectedFile?.name || 'Uploaded File',
          source_format: sourceMeta?.source_format || 'FILE',
          detection_method: sourceMeta?.detection_method || 'Smart Bank Auto-Fill',
          total_detected: summary?.total_detected || matchedRows.length + unmatchedRows.length,
          matched_count: matchedRows.length,
          unmatched_count: unmatchedRows.length,
          unmatched_names: unmatchedRows.map((u) => u.detected_worker_name).filter(Boolean),
          selected_rows: selectedRows.map((r) => ({
            row_id: r.row_id,
            source_row_no: r.source_row_no,
            worker_id: r.worker_id,
            detected_worker_name: r.detected_worker_name,
            detected_account_holder_name: r.detected_account_holder_name,
            account_number: r.account_number,
            bank_name: r.bank_name,
            ifsc_code: r.ifsc_code,
            branch_name: r.branch_name,
            approve_update: r.match_status === 'EXISTING_DIFFERENT' ? Boolean(r.approve_update) : false,
            edited_by_admin: Boolean(editedRowIds[r.row_id]),
          })),
        },
        allowOfflineQueue: false,
      });

      setConfirmOpen(false);
      setCommitResult(res);
      setNotice(
        `Import Batch #${res.batch_id} completed: ${res.summary.saved_new} new saved, ${res.summary.updated_existing} updated, ${res.summary.skipped} skipped, ${res.summary.unmatched} unmatched, ${res.summary.failed} failed.`
      );

      // Re-check remaining matched rows against fresh DB state so saved rows immediately reflect as saved
      if (matchedRows.length > 0) {
        try {
          const refreshed = await apiFetch<{
            ok: boolean;
            matched_records: SmartBankMatchedRow[];
            summary: DetectSummary;
          }>('/api/worker-bank-accounts/smart-import/recheck', {
            method: 'POST',
            body: {
              rows: matchedRows.map((r) => ({
                row_id: r.row_id,
                source_row_no: r.source_row_no,
                worker_id: r.worker_id,
                detected_worker_name: r.detected_worker_name,
                detected_account_holder_name: r.detected_account_holder_name,
                account_number: r.account_number,
                bank_name: r.bank_name,
                ifsc_code: r.ifsc_code,
                branch_name: r.branch_name,
                approve_update: false,
                selected: false,
              })),
            },
            allowOfflineQueue: false,
          });
          setMatchedRows(refreshed.matched_records || []);
          setSummary((prev) =>
            prev
              ? {
                  ...refreshed.summary,
                  total_detected: prev.total_detected,
                  unmatched_count: unmatchedRows.length,
                }
              : refreshed.summary
          );
        } catch {
          // Non-fatal
        }
      }

      await onImported();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save selected bank records.');
      setConfirmOpen(false);
    } finally {
      setCommitting(false);
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
      {/* Header Bar */}
      <div className="px-4 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ScanText className="w-4 h-4 text-[#0B4EA2]" />
            <h2 className="text-sm font-bold text-slate-900">
              Smart Bank Account Auto-Fill &amp; Admin-Controlled Import
            </h2>
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            Upload Excel (.xlsx / .xls), PDF (text or scanned), or Images (JPG / PNG). Matches{' '}
            <strong>existing GK CMS website workers only</strong> — never creates new workers or overwrites existing records without Admin confirmation.
          </p>
        </div>

        {/* Navigation / Action Tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
              activeTab === 'preview'
                ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <Landmark className="w-3.5 h-3.5" />
            Preview &amp; Match Workers ({matchedRows.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('unmatched')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
              activeTab === 'unmatched'
                ? 'bg-amber-700 text-white border-amber-700'
                : unmatchedRows.length > 0
                ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <UserX className="w-3.5 h-3.5" />
            Unmatched Records ({unmatchedRows.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
              activeTab === 'history'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Import History
          </button>
        </div>
      </div>

      {/* Upload & Detect Bar */}
      <div className="p-4 border-b border-slate-200 bg-white space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.pdf,.jpg,.jpeg,.png"
              onChange={(e) => handleFileChosen(e.target.files?.[0] || null)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={secondaryBtnCls}
            >
              <Upload className="w-4 h-4 text-[#0B4EA2]" />
              Upload Excel / PDF / JPG
            </button>

            <button
              type="button"
              disabled={!selectedFile || detecting}
              onClick={() => void handleDetectBankDetails()}
              className={primaryBtnCls}
            >
              {detecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanText className="w-4 h-4" />}
              {detecting ? 'Detecting & Matching Workers...' : 'Detect Bank Details'}
            </button>

            {selectedFile && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700">
                {selectedFile.name.toLowerCase().endsWith('.pdf') ? (
                  <FileText className="w-3.5 h-3.5 text-red-600" />
                ) : /\.(jpg|jpeg|png)$/i.test(selectedFile.name) ? (
                  <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                )}
                <span className="font-medium max-w-[240px] truncate">{selectedFile.name}</span>
                <span className="text-slate-400">({(selectedFile.size / 1024).toFixed(0)} KB)</span>
              </div>
            )}
          </div>

          {matchedRows.length > 0 && activeTab === 'preview' && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-600">
                Select Workers: <strong className="text-slate-900">{selectedRows.length}</strong> / {eligibleRows.length} eligible
              </span>
              <button
                type="button"
                disabled={eligibleRows.length === 0}
                onClick={handleSelectAllEligible}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40"
              >
                <CheckSquare className="w-3.5 h-3.5 text-[#0B4EA2]" />
                Select All
              </button>
              <button
                type="button"
                disabled={selectedRows.length === 0}
                onClick={handleDeselectAll}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40"
              >
                <Square className="w-3.5 h-3.5 text-slate-500" />
                Deselect All
              </button>
              <button
                type="button"
                disabled={selectedRows.length === 0 || committing}
                onClick={() => setConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors disabled:opacity-40"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Import Selected ({selectedRows.length})
              </button>
            </div>
          )}
        </div>

        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
        {notice && <InlineAlert type="success" message={notice} onDismiss={() => setNotice('')} />}

        {warnings.length > 0 && activeTab !== 'history' && (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
            {warnings.map((w, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Final Import Result Summary */}
        {commitResult && (
          <div className="p-3.5 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                Final Import Summary — Batch #{commitResult.batch_id}
              </div>
              <button
                type="button"
                onClick={() => setCommitResult(null)}
                className="text-xs text-emerald-800 hover:underline"
              >
                Dismiss
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <StatCell label="Saved New" value={commitResult.summary.saved_new} tone="positive" />
              <StatCell label="Updated (Approved)" value={commitResult.summary.updated_existing} />
              <StatCell label="Skipped" value={commitResult.summary.skipped} />
              <StatCell label="Unmatched" value={commitResult.summary.unmatched} tone={commitResult.summary.unmatched > 0 ? 'warning' : 'default'} />
              <StatCell label="Failed" value={commitResult.summary.failed} tone={commitResult.summary.failed > 0 ? 'danger' : 'default'} />
            </div>
            {commitResult.items.some((i) => i.outcome === 'FAILED' || i.outcome === 'SKIPPED') && (
              <div className="text-xs space-y-1 pt-1">
                {commitResult.items
                  .filter((i) => i.outcome === 'FAILED' || i.outcome === 'SKIPPED')
                  .map((item) => (
                    <div
                      key={`${item.row_id}_${item.outcome}`}
                      className={`px-2.5 py-1.5 rounded border ${
                        item.outcome === 'FAILED'
                          ? 'bg-red-50 border-red-200 text-red-800'
                          : 'bg-white border-slate-200 text-slate-700'
                      }`}
                    >
                      <strong>{item.website_worker_name || `Row #${item.source_row_no}`}</strong> ({item.outcome}): {item.reason}
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

        {/* Detection Summary Strip */}
        {summary && activeTab !== 'history' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <StatCell label="Detected Rows" value={summary.total_detected} />
            <StatCell label="Matched Website Workers" value={summary.matched_count} tone="positive" />
            <StatCell label="Eligible New" value={summary.eligible_new_count} tone="positive" />
            <StatCell
              label="Existing (Review)"
              value={summary.existing_update_candidates}
              tone={summary.existing_update_candidates > 0 ? 'warning' : 'default'}
            />
            <StatCell
              label="Conflicts / Invalid"
              value={summary.conflict_count + summary.invalid_or_incomplete_count + summary.ambiguous_count}
              tone={
                summary.conflict_count + summary.invalid_or_incomplete_count + summary.ambiguous_count > 0
                  ? 'danger'
                  : 'default'
              }
            />
            <StatCell
              label="Unmatched (Excluded)"
              value={summary.unmatched_count}
              tone={summary.unmatched_count > 0 ? 'warning' : 'default'}
            />
          </div>
        )}
      </div>

      {/* TAB 1: PREVIEW & MATCH WORKERS */}
      {activeTab === 'preview' && (
        <div>
          {matchedRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              {sourceMeta ? (
                <span>
                  No matched existing website workers found in <strong>{sourceMeta.source_filename}</strong>. Check the{' '}
                  <button
                    type="button"
                    onClick={() => setActiveTab('unmatched')}
                    className="text-[#0B4EA2] font-semibold hover:underline"
                  >
                    Unmatched Records ({unmatchedRows.length})
                  </button>{' '}
                  tab to review excluded names.
                </span>
              ) : (
                <span>
                  Choose an Excel (.xlsx / .xls), PDF (text or scanned), or Passbook/List Image (JPG / PNG) above and click{' '}
                  <strong>Detect Bank Details</strong> to match existing website workers.
                </span>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5 text-left font-semibold w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all eligible matched workers"
                        checked={eligibleRows.length > 0 && selectedRows.length === eligibleRows.length}
                        disabled={eligibleRows.length === 0}
                        onChange={(e) => (e.target.checked ? handleSelectAllEligible() : handleDeselectAll())}
                        className="rounded border-slate-300 text-[#0B4EA2] focus:ring-[#0B4EA2]"
                      />
                    </th>
                    <th className="px-3 py-2.5 text-left font-semibold">Website Worker Name</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Detected Account Holder Name</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Account Number</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Bank Name</th>
                    <th className="px-3 py-2.5 text-left font-semibold">IFSC Code</th>
                    <th className="px-3 py-2.5 text-left font-semibold">Match Status</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matchedRows.map((row) => {
                    const selectable = isRowSelectable(row);
                    const hasHighlightIssue =
                      row.invalid_ifsc ||
                      row.invalid_account ||
                      row.missing_fields.length > 0 ||
                      row.match_status === 'ACCOUNT_CONFLICT';
                    const compareOpen = Boolean(expandedCompareIds[row.row_id]);

                    return (
                      <React.Fragment key={row.row_id}>
                        <tr
                          className={`${
                            row.selected
                              ? 'bg-blue-50/40'
                              : row.match_status === 'ACCOUNT_CONFLICT'
                              ? 'bg-red-50/30'
                              : row.match_status === 'INVALID_DATA'
                              ? 'bg-orange-50/30'
                              : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="px-3 py-2.5 align-top">
                            <input
                              type="checkbox"
                              checked={row.selected && selectable}
                              disabled={!selectable}
                              onChange={() => toggleRowSelection(row.row_id)}
                              title={
                                !selectable
                                  ? row.match_status === 'EXISTING_DIFFERENT'
                                    ? isAdmin
                                      ? 'Click "Approve Update" first to enable selection'
                                      : 'Only Admin can approve updating existing bank details'
                                    : row.match_note
                                  : 'Select worker to import'
                              }
                              className="mt-0.5 rounded border-slate-300 text-[#0B4EA2] focus:ring-[#0B4EA2] disabled:opacity-40"
                            />
                          </td>

                          <td className="px-3 py-2.5 align-top">
                            <div className="font-semibold text-slate-900">{row.website_worker_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {row.staff_code ? <span className="font-mono text-[#0B4EA2]">{row.staff_code}</span> : 'Multiple Matches'}
                              {row.location_name ? ` · ${row.location_name}` : ''}
                            </div>
                          </td>

                          <td className="px-3 py-2.5 align-top">
                            <div className="font-medium text-slate-800">
                              {row.detected_account_holder_name || <span className="text-orange-700 italic">Missing</span>}
                            </div>
                            {row.name_mismatch_warning && (
                              <div className="mt-1 inline-flex items-start gap-1 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>Possible name mismatch</span>
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-2.5 align-top font-mono whitespace-nowrap">
                            <div
                              className={`font-semibold ${
                                !row.account_number || row.invalid_account ? 'text-red-700' : 'text-slate-900'
                              }`}
                            >
                              {row.account_number || 'Missing'}
                            </div>
                            {row.invalid_account && (
                              <div className="font-sans text-[11px] text-red-700">Must be 9–18 digits</div>
                            )}
                          </td>

                          <td className="px-3 py-2.5 align-top">
                            <div className={!row.bank_name ? 'text-orange-700 font-medium' : 'font-medium text-slate-900'}>
                              {row.bank_name || 'Missing Bank Name'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {row.branch_name || 'Branch not detected'}
                              {row.branch_auto_detected && (
                                <span className="ml-1 text-emerald-700 font-medium">(IFSC Auto-Filled)</span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-2.5 align-top font-mono whitespace-nowrap">
                            <div
                              className={`font-semibold ${
                                !row.ifsc_code || row.invalid_ifsc ? 'text-red-700' : 'text-slate-900'
                              }`}
                            >
                              {row.ifsc_code || 'Missing'}
                            </div>
                            {row.invalid_ifsc && (
                              <div className="font-sans text-[11px] text-red-700">Invalid RBI IFSC</div>
                            )}
                          </td>

                          <td className="px-3 py-2.5 align-top max-w-[260px]">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${statusBadgeStyle(
                                row.match_status
                              )}`}
                            >
                              {row.match_status === 'NEW_MATCHED' && <CheckCircle2 className="w-3 h-3" />}
                              {row.match_status === 'ACCOUNT_CONFLICT' && <ShieldAlert className="w-3 h-3" />}
                              {(row.match_status === 'EXISTING_DIFFERENT' || row.match_status === 'INVALID_DATA') && (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {row.match_status_label}
                            </span>
                            <div
                              className={`mt-1 text-[11px] leading-snug ${
                                hasHighlightIssue ? 'text-red-700' : 'text-slate-600'
                              }`}
                            >
                              {row.match_note}
                            </div>
                          </td>

                          <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                            <div className="inline-flex flex-col items-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(row)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                              >
                                <Pencil className="w-3 h-3" />
                                Edit
                              </button>

                              {row.match_status === 'EXISTING_DIFFERENT' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCompareIds((prev) => ({ ...prev, [row.row_id]: !prev[row.row_id] }))
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 hover:underline"
                                >
                                  {compareOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                  {compareOpen ? 'Hide Compare' : 'Compare Existing'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Side-by-Side Existing vs Detected Comparison Row */}
                        {row.match_status === 'EXISTING_DIFFERENT' && row.existing_bank && compareOpen && (
                          <tr className="bg-amber-50/60">
                            <td colSpan={8} className="px-4 py-3 border-t border-amber-200">
                              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-2.5">
                                <div className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                                  <ShieldAlert className="w-4 h-4 text-amber-700" />
                                  Existing Saved Bank Details vs Newly Detected Details — Side-by-Side Review
                                </div>
                                {isAdmin ? (
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleExistingDecision(row.row_id, 'skip')}
                                      className={`px-2.5 py-1 text-xs font-medium rounded border ${
                                        !row.approve_update
                                          ? 'bg-slate-800 text-white border-slate-800'
                                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                      }`}
                                    >
                                      Skip (Keep Existing)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleExistingDecision(row.row_id, 'approve_update')}
                                      className={`px-2.5 py-1 text-xs font-medium rounded border ${
                                        row.approve_update
                                          ? 'bg-emerald-700 text-white border-emerald-700'
                                          : 'bg-white text-emerald-800 border-emerald-300 hover:bg-emerald-50'
                                      }`}
                                    >
                                      Approve Update (Admin)
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-amber-900 font-medium">
                                    Protected: Only Admin can approve updating existing bank details.
                                  </span>
                                )}
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                <div className="p-3 rounded-md bg-white border border-slate-200 space-y-1">
                                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                                    Existing Saved Record ({row.existing_bank.record_code} · {row.existing_bank.verification_status})
                                  </div>
                                  <div>
                                    <span className="text-slate-500">Holder:</span>{' '}
                                    <strong className="text-slate-900">{row.existing_bank.account_holder_name || '—'}</strong>
                                  </div>
                                  <div className="font-mono">
                                    <span className="font-sans text-slate-500">Account No:</span>{' '}
                                    <strong className="text-slate-900">
                                      {row.existing_bank.account_number_full || row.existing_bank.account_number_masked}
                                    </strong>
                                  </div>
                                  <div>
                                    <span className="text-slate-500">Bank / Branch:</span>{' '}
                                    <strong className="text-slate-900">{row.existing_bank.bank_name || '—'}</strong>
                                    {row.existing_bank.branch_name ? ` · ${row.existing_bank.branch_name}` : ''}
                                  </div>
                                  <div className="font-mono">
                                    <span className="font-sans text-slate-500">IFSC:</span>{' '}
                                    <strong className="text-slate-900">{row.existing_bank.ifsc_code || '—'}</strong>
                                  </div>
                                </div>

                                <div className="p-3 rounded-md bg-blue-50/50 border border-blue-200 space-y-1">
                                  <div className="text-[11px] font-bold uppercase tracking-wide text-[#0B4EA2]">
                                    Newly Detected From File (Row #{row.source_row_no})
                                  </div>
                                  <div>
                                    <span className="text-slate-500">Holder:</span>{' '}
                                    <strong className="text-slate-900">{row.detected_account_holder_name || '—'}</strong>
                                  </div>
                                  <div className="font-mono">
                                    <span className="font-sans text-slate-500">Account No:</span>{' '}
                                    <strong className="text-slate-900">{row.account_number || '—'}</strong>
                                  </div>
                                  <div>
                                    <span className="text-slate-500">Bank / Branch:</span>{' '}
                                    <strong className="text-slate-900">{row.bank_name || '—'}</strong>
                                    {row.branch_name ? ` · ${row.branch_name}` : ''}
                                  </div>
                                  <div className="font-mono">
                                    <span className="font-sans text-slate-500">IFSC:</span>{' '}
                                    <strong className="text-slate-900">{row.ifsc_code || '—'}</strong>
                                  </div>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: UNMATCHED RECORDS */}
      {activeTab === 'unmatched' && (
        <div className="p-4 space-y-3">
          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-start gap-2">
            <UserX className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              <strong>Strict Website Worker Protection:</strong> The records below were detected in the uploaded file,
              but their worker names do <strong>not</strong> exist in GK CMS Manpower records. They are excluded from
              import and will <strong>never</strong> be created automatically.
            </span>
          </div>

          {unmatchedRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No unmatched records in the current detection batch.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Row #</th>
                    <th className="px-3 py-2 text-left font-semibold">Detected Worker Name</th>
                    <th className="px-3 py-2 text-left font-semibold">Account Holder Name</th>
                    <th className="px-3 py-2 text-left font-semibold">Account (Masked)</th>
                    <th className="px-3 py-2 text-left font-semibold">Bank &amp; Branch</th>
                    <th className="px-3 py-2 text-left font-semibold">IFSC</th>
                    <th className="px-3 py-2 text-left font-semibold">Reason Excluded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {unmatchedRows.map((u) => (
                    <tr key={u.row_id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2 font-mono text-slate-500">#{u.source_row_no}</td>
                      <td className="px-3 py-2 font-semibold text-slate-900">{u.detected_worker_name}</td>
                      <td className="px-3 py-2 text-slate-700">{u.detected_account_holder_name}</td>
                      <td className="px-3 py-2 font-mono text-slate-700">{u.account_number_masked}</td>
                      <td className="px-3 py-2 text-slate-700">
                        <div>{u.bank_name}</div>
                        {u.branch_name && u.branch_name !== '—' && (
                          <div className="text-[11px] text-slate-400">{u.branch_name}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-700">{u.ifsc_code}</td>
                      <td className="px-3 py-2 text-amber-800">{u.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: IMPORT HISTORY */}
      {activeTab === 'history' && (
        <div className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs text-slate-600">
              Complete audit log of Smart Bank Account imports, Admin approvals, updates, and excluded unmatched names.
            </div>
            <button
              type="button"
              onClick={() => void loadHistory()}
              disabled={historyLoading}
              className={secondaryBtnCls}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
              Refresh History
            </button>
          </div>

          {historyLoading ? (
            <div className="p-6 text-center text-xs text-slate-500">Loading import history...</div>
          ) : historyBatches.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No Smart Bank Account imports recorded yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {historyBatches.map((b) => {
                const expanded = expandedBatchId === b.id;
                return (
                  <div key={b.id} className="border border-slate-200 rounded-lg overflow-hidden">
                    <div className="px-3.5 py-2.5 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-slate-900">
                          Batch #{b.id} · {b.source_filename}{' '}
                          <span className="font-normal text-slate-500">({b.source_format} · {b.detection_method})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          By <strong>{b.actor_name}</strong> ({b.actor_role}) · {b.created_at}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                          New: {b.saved_new_count}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-[#0B4EA2] border border-blue-200 font-semibold">
                          Updated: {b.updated_count}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                          Skipped: {b.skipped_count}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                          Unmatched: {b.unmatched_count}
                        </span>
                        {b.failed_count > 0 && (
                          <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                            Failed: {b.failed_count}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setExpandedBatchId(expanded ? null : b.id)}
                          className="text-[#0B4EA2] font-semibold hover:underline ml-1"
                        >
                          {expanded ? 'Hide Details' : 'View Details'}
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="p-3 bg-white border-t border-slate-200 space-y-2.5 text-xs">
                        {b.items.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                                <tr>
                                  <th className="px-2.5 py-1.5 text-left">Worker</th>
                                  <th className="px-2.5 py-1.5 text-left">Account (Masked)</th>
                                  <th className="px-2.5 py-1.5 text-left">Bank / IFSC</th>
                                  <th className="px-2.5 py-1.5 text-left">Outcome</th>
                                  <th className="px-2.5 py-1.5 text-left">Audit Remarks</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {b.items.map((item, idx) => (
                                  <tr key={idx}>
                                    <td className="px-2.5 py-1.5 font-medium text-slate-900">
                                      {item.website_worker_name}{' '}
                                      {item.staff_code && <span className="font-mono text-[11px] text-slate-500">({item.staff_code})</span>}
                                    </td>
                                    <td className="px-2.5 py-1.5 font-mono">{item.account_number_masked || '—'}</td>
                                    <td className="px-2.5 py-1.5">
                                      {item.bank_name || '—'} · <span className="font-mono">{item.ifsc_code || '—'}</span>
                                    </td>
                                    <td className="px-2.5 py-1.5 font-semibold">{item.outcome}</td>
                                    <td className="px-2.5 py-1.5 text-slate-600">{item.reason}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {b.unmatched_names.length > 0 && (
                          <div className="p-2.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                            <strong>Excluded Unmatched Names ({b.unmatched_names.length}):</strong>{' '}
                            {b.unmatched_names.join(', ')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Inline Edit & Re-Validate Modal */}
      <Modal
        open={Boolean(editingRow)}
        title={`Edit Detected Bank Details — ${editingRow?.website_worker_name || ''}`}
        subtitle="Correct incomplete or misread fields before saving. Changes are re-validated live against GK CMS records."
        onClose={() => setEditingRow(null)}
        maxWidth="max-w-lg"
      >
        {editingRow && (
          <form onSubmit={(e) => void handleSaveEditedRow(e)} className="space-y-3.5">
            {editingRow.candidate_workers && editingRow.candidate_workers.length > 0 && (
              <div>
                <label className={labelCls}>Select Exact Website Worker (Same-Name Disambiguation) *</label>
                <select
                  required
                  value={editForm.worker_id}
                  onChange={(e) => setEditForm((p) => ({ ...p, worker_id: e.target.value }))}
                  className={inputCls}
                >
                  <option value="">— Select Exact Website Worker ID —</option>
                  {editingRow.candidate_workers.map((c) => (
                    <option key={c.worker_id} value={c.worker_id}>
                      {c.staff_code} · {c.worker_name} ({c.location_name}
                      {c.mobile ? ` · ${c.mobile}` : ''}
                      {c.has_bank_account ? ' · Has Bank' : ' · No Bank Yet'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className={labelCls}>Account Holder Name *</label>
              <input
                type="text"
                required
                value={editForm.detected_account_holder_name}
                onChange={(e) => setEditForm((p) => ({ ...p, detected_account_holder_name: e.target.value }))}
                className={inputCls}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Bank Account Number (9–18 digits) *</label>
                <input
                  type="text"
                  required
                  value={editForm.account_number}
                  onChange={(e) =>
                    setEditForm((p) => ({ ...p, account_number: e.target.value.replace(/[^0-9]/g, '').slice(0, 18) }))
                  }
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>IFSC Code (11 chars) *</label>
                <div className="relative">
                  <input
                    type="text"
                    required
                    maxLength={11}
                    value={editForm.ifsc_code}
                    onChange={(e) => void handleEditIfscChange(e.target.value)}
                    placeholder="e.g. SBIN0001234"
                    className={`${inputCls} font-mono uppercase`}
                  />
                  {editIfscBusy && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0B4EA2] absolute right-2.5 top-2.5" />
                  )}
                </div>
                {editIfscHint && <div className="text-[11px] text-emerald-700 mt-1">{editIfscHint}</div>}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Bank Name *</label>
                <input
                  type="text"
                  required
                  value={editForm.bank_name}
                  onChange={(e) => setEditForm((p) => ({ ...p, bank_name: e.target.value }))}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Branch Name</label>
                <input
                  type="text"
                  value={editForm.branch_name}
                  onChange={(e) => setEditForm((p) => ({ ...p, branch_name: e.target.value }))}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setEditingRow(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button type="submit" disabled={rechecking} className={primaryBtnCls}>
                {rechecking ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {rechecking ? 'Re-Validating...' : 'Save & Re-Validate'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Admin Final Confirmation Modal Before Commit */}
      <Modal
        open={confirmOpen}
        title="Confirm Smart Bank Account Import"
        subtitle="Review your explicit Admin selection before writing encrypted bank details to the GK CMS database."
        onClose={() => setConfirmOpen(false)}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <StatCell label="New Bank Accounts to Add" value={selectedNewCount} tone="positive" />
            <StatCell
              label="Existing Records to Update (Admin Approved)"
              value={selectedUpdateCount}
              tone={selectedUpdateCount > 0 ? 'warning' : 'default'}
            />
          </div>

          <div className="p-3 rounded-md bg-slate-50 border border-slate-200 space-y-1 text-slate-700">
            <div>
              • Only the <strong>{selectedRows.length}</strong> explicitly selected existing website worker(s) will be processed.
            </div>
            <div>
              • <strong>{unmatchedRows.length}</strong> unmatched record(s) are strictly excluded and will NOT create any new workers.
            </div>
            <div>
              • All account numbers are stored with AES-256 encryption, unique hash protection, and immutable audit history.
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
            {selectedRows.map((r) => (
              <div key={r.row_id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{r.website_worker_name}</span>{' '}
                  <span className="font-mono text-[11px] text-slate-500">({r.staff_code})</span>
                  <div className="text-[11px] text-slate-500">
                    {r.bank_name} · <span className="font-mono">{r.account_number_masked}</span> ·{' '}
                    <span className="font-mono">{r.ifsc_code}</span>
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                    r.match_status === 'EXISTING_DIFFERENT'
                      ? 'bg-amber-50 text-amber-900 border-amber-300'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  }`}
                >
                  {r.match_status === 'EXISTING_DIFFERENT' ? 'ADMIN UPDATE' : 'NEW INSERT'}
                </span>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setConfirmOpen(false)} className={secondaryBtnCls}>
              <XCircle className="w-4 h-4" />
              Cancel
            </button>
            <button
              type="button"
              disabled={committing || selectedRows.length === 0}
              onClick={() => void handleConfirmCommit()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50"
            >
              {committing ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              {committing ? 'Saving Encrypted Records...' : `Confirm & Save ${selectedRows.length} Record(s)`}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
