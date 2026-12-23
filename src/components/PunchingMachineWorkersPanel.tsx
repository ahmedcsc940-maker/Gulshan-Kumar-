import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Fingerprint,
  GitMerge,
  Pencil,
  RefreshCw,
  Search,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import {
  EmptyState,
  InlineAlert,
  Modal,
  StatCell,
  StatusText,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

export interface ExistingManpowerMatch {
  worker_id: number;
  staff_code: string;
  name: string;
  mobile: string;
  designation: string;
  work_type: string;
  daily_wage: number;
  location_id: number | null;
  contract_id: number | null;
  location_name: string;
  work_order_number: string;
  client_name: string;
  existing_device_codes?: string;
}

export interface MachineWorkerRow {
  device_emp_code: string;
  original_machine_name: string;
  total_punches: number;
  first_punch_date: string;
  last_punch_date: string;
  mapped_worker_id: number | null;
  staff_code: string;
  worker_name: string;
  mobile: string;
  designation: string;
  work_type: string;
  daily_wage: number;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  client_name: string;
  is_saved_in_manpower: boolean;
  same_name_matches?: ExistingManpowerMatch[];
}

export interface MachineContractOpt {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  status: string;
  location_name: string;
}

interface MachineWorkersResponse {
  summary: {
    total_machine_workers: number;
    saved_in_manpower: number;
    not_saved_unmatched: number;
    same_name_match_count?: number;
  };
  workers: MachineWorkerRow[];
  contracts: MachineContractOpt[];
  existing_workers?: ExistingManpowerMatch[];
}

interface BulkMergeDraftRow {
  device_emp_code: string;
  original_machine_name: string;
  total_punches: number;
  selected: boolean;
  target_worker_id: number;
  matches: ExistingManpowerMatch[];
}

function normalizeNameKey(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const WORK_TYPES = ['Painting', 'Scaffolding', 'Helper', 'General', 'Rigger', 'Welder', 'Supervisor', 'Driver', 'Security'];

export interface QuickRenameTarget {
  worker_id: number;
  name: string;
  staff_code?: string;
  contract_id?: number | null;
  work_order_number?: string | null;
  device_emp_code?: string;
  original_machine_name?: string;
}

export function QuickRenameWorkerModal({
  target,
  contracts,
  onClose,
  onSaved,
}: {
  target: QuickRenameTarget | null;
  contracts: Array<{ id: number; work_order_number: string; location_name?: string; client_name?: string }>;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState('');
  const [contractId, setContractId] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (target) {
      setName(target.name || '');
      setContractId(target.contract_id ? String(target.contract_id) : '');
      setRemarks('');
      setError('');
    }
  }, [target]);

  if (!target) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    const clean = name.trim();
    if (clean.length < 2) {
      setError('Worker name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        unchanged?: boolean;
        worker: { name: string; work_order_number: string };
      }>(`/api/workers/${target.worker_id}/rename`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: clean,
          contract_id: contractId ? Number(contractId) : undefined,
          remarks: remarks.trim() || undefined,
        }),
      });
      const msg = res.unchanged
        ? 'No changes detected.'
        : `Updated worker to "${res.worker.name}"${res.worker.work_order_number ? ` (WO: ${res.worker.work_order_number})` : ''}. Original machine name, Worker ID, attendance & wage records preserved.`;
      onSaved(msg);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to rename worker.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={Boolean(target)}
      title={`Rename Worker / Change Work Order — ${target.staff_code || `W-${target.worker_id}`}`}
      onClose={onClose}
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}

        <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-500">Current Manpower Name:</span>
            <span className="font-semibold text-slate-900">{target.name}</span>
          </div>
          {target.device_emp_code && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">Punching Machine ID:</span>
              <span className="font-mono font-semibold text-[#0B4EA2]">{target.device_emp_code}</span>
            </div>
          )}
          {target.original_machine_name && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">Original Machine Name (Preserved):</span>
              <span className="font-mono text-slate-700">{target.original_machine_name}</span>
            </div>
          )}
        </div>

        <div>
          <label className={labelCls}>New Manpower Worker Name *</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Enter corrected worker name"
            className={inputCls}
            autoFocus
          />
        </div>

        {contracts.length > 0 && (
          <div>
            <label className={labelCls}>Assigned Work Order</label>
            <select value={contractId} onChange={(e) => setContractId(e.target.value)} className={inputCls}>
              <option value="">Keep current Work Order</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.work_order_number}
                  {c.location_name ? ` — ${c.location_name}` : ''}
                  {c.client_name ? ` (${c.client_name})` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className={labelCls}>Audit Remarks (Optional)</label>
          <input
            type="text"
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            placeholder="e.g. Corrected spelling as per Aadhaar / shifted to new WO"
            className={inputCls}
          />
        </div>

        <p className="text-[11px] text-slate-500">
          Safe update: Worker ID, Staff Code, login account, bank details, wage records, attendance history, and the original Team Office machine name remain unchanged and logged in audit history.
        </p>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onClose} className={secondaryBtnCls} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className={primaryBtnCls} disabled={saving}>
            <CheckCircle2 className="w-4 h-4" />
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function PunchingMachineWorkersPanel({
  onChanged,
  compact = false,
}: {
  onChanged?: () => void;
  compact?: boolean;
}) {
  const { activeContractId, activeContract } = useActiveWorkOrder();

  const [statusFilter, setStatusFilter] = useState<'all' | 'unsaved' | 'same_name' | 'saved'>('all');
  const [woFilter, setWoFilter] = useState('');
  const [search, setSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<MachineWorkersResponse | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Bulk selection for unsaved workers
  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(new Set());
  const [bulkContractId, setBulkContractId] = useState(activeContractId || '');
  const [bulkWorkType, setBulkWorkType] = useState('General');
  const [bulkDesignation, setBulkDesignation] = useState('Worker');
  const [bulkDailyWage, setBulkDailyWage] = useState('0');
  const [bulkSaving, setBulkSaving] = useState(false);

  // Single save-to-manpower modal state
  const [saveTarget, setSaveTarget] = useState<MachineWorkerRow | null>(null);
  const [saveForm, setSaveForm] = useState({
    name: '',
    contract_id: '',
    designation: 'Worker',
    work_type: 'General',
    daily_wage: '',
    mobile: '',
    remarks: '',
  });
  const [savingSingle, setSavingSingle] = useState(false);
  const [singleMergeWorkerId, setSingleMergeWorkerId] = useState<string>('');
  const [singleMergeUpdateWo, setSingleMergeUpdateWo] = useState(false);
  const [mergingSingle, setMergingSingle] = useState(false);

  // Bulk merge modal state
  const [bulkMergeOpen, setBulkMergeOpen] = useState(false);
  const [bulkMergeRows, setBulkMergeRows] = useState<BulkMergeDraftRow[]>([]);
  const [bulkMergeUpdateWo, setBulkMergeUpdateWo] = useState(false);
  const [bulkMergeContractId, setBulkMergeContractId] = useState('');
  const [bulkMergeRemarks, setBulkMergeRemarks] = useState('');
  const [bulkMerging, setBulkMerging] = useState(false);
  const [bulkMergeError, setBulkMergeError] = useState('');

  // Rename / change WO modal state
  const [renameTarget, setRenameTarget] = useState<QuickRenameTarget | null>(null);

  useEffect(() => {
    if (activeContractId && !bulkContractId) {
      setBulkContractId(activeContractId);
    }
  }, [activeContractId, bulkContractId]);

  const loadMachineWorkers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (woFilter) qs.set('contract_id', woFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<MachineWorkersResponse>(`/api/biometric/machine-workers?${qs.toString()}`, {
        skipActiveWorkOrder: true,
      });
      setData(res);
      setSelectedCodes((prev) => {
        const unsavedSet = new Set(
          (res.workers || []).filter((w) => !w.is_saved_in_manpower).map((w) => w.device_emp_code)
        );
        const next = new Set<string>();
        prev.forEach((c) => {
          if (unsavedSet.has(c)) next.add(c);
        });
        return next;
      });
      if (!bulkContractId && (activeContractId || res.contracts[0])) {
        setBulkContractId(activeContractId || String(res.contracts[0].id));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load punching machine workers.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, woFilter, search, activeContractId, bulkContractId]);

  useEffect(() => {
    void loadMachineWorkers();
  }, [loadMachineWorkers]);

  const workers = data?.workers || [];
  const contracts = data?.contracts || [];
  const existingWorkers = data?.existing_workers || [];
  const summary = data?.summary || {
    total_machine_workers: 0,
    saved_in_manpower: 0,
    not_saved_unmatched: 0,
    same_name_match_count: 0,
  };
  const sameNameMatchCount = Number(summary.same_name_match_count || 0);

  const unsavedWorkers = useMemo(
    () => workers.filter((w) => !w.is_saved_in_manpower),
    [workers]
  );

  const mergeReadyWorkers = useMemo(
    () => unsavedWorkers.filter((w) => (w.same_name_matches?.length || 0) > 0),
    [unsavedWorkers]
  );

  const selectedMergeReadyWorkers = useMemo(
    () => mergeReadyWorkers.filter((w) => selectedCodes.has(w.device_emp_code)),
    [mergeReadyWorkers, selectedCodes]
  );

  // Live same-name matches inside Single Save Modal (updates as Admin edits/renames the name!)
  const liveSingleNameMatches = useMemo(() => {
    if (!saveTarget) return [] as ExistingManpowerMatch[];
    const key = normalizeNameKey(saveForm.name);
    if (!key) return [];
    if (existingWorkers.length > 0) {
      return existingWorkers.filter((ew) => normalizeNameKey(ew.name) === key);
    }
    return (saveTarget.same_name_matches || []).filter((ew) => normalizeNameKey(ew.name) === key);
  }, [saveTarget, saveForm.name, existingWorkers]);

  useEffect(() => {
    if (liveSingleNameMatches.length > 0) {
      const stillValid = liveSingleNameMatches.some((m) => String(m.worker_id) === singleMergeWorkerId);
      if (!stillValid) {
        setSingleMergeWorkerId(String(liveSingleNameMatches[0].worker_id));
      }
    } else {
      setSingleMergeWorkerId('');
    }
  }, [liveSingleNameMatches, singleMergeWorkerId]);

  const allUnsavedSelected =
    unsavedWorkers.length > 0 && unsavedWorkers.every((w) => selectedCodes.has(w.device_emp_code));

  function toggleAllUnsaved() {
    if (allUnsavedSelected) {
      setSelectedCodes(new Set());
    } else {
      setSelectedCodes(new Set(unsavedWorkers.map((w) => w.device_emp_code)));
    }
  }

  function toggleOne(code: string) {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  function openSaveModal(w: MachineWorkerRow) {
    setSaveTarget(w);
    setSaveForm({
      name: w.original_machine_name || w.device_emp_code,
      contract_id: activeContractId || (contracts[0] ? String(contracts[0].id) : ''),
      designation: 'Worker',
      work_type: 'General',
      daily_wage: '',
      mobile: '',
      remarks: '',
    });
    setSingleMergeWorkerId(w.same_name_matches?.[0] ? String(w.same_name_matches[0].worker_id) : '');
    setSingleMergeUpdateWo(false);
    setError('');
  }

  function openBulkMergeModal(rowsToReview: MachineWorkerRow[]) {
    const drafts: BulkMergeDraftRow[] = rowsToReview
      .filter((w) => !w.is_saved_in_manpower && (w.same_name_matches?.length || 0) > 0)
      .map((w) => {
        const matches = w.same_name_matches || [];
        return {
          device_emp_code: w.device_emp_code,
          original_machine_name: w.original_machine_name || w.device_emp_code,
          total_punches: w.total_punches,
          selected: true,
          target_worker_id: matches[0].worker_id,
          matches,
        };
      });
    if (drafts.length === 0) return;
    setBulkMergeRows(drafts);
    setBulkMergeUpdateWo(false);
    setBulkMergeContractId(bulkContractId || activeContractId || (contracts[0] ? String(contracts[0].id) : ''));
    setBulkMergeRemarks('');
    setBulkMergeError('');
    setBulkMergeOpen(true);
  }

  async function handleSingleMerge() {
    if (!saveTarget) return;
    const targetId = Number(singleMergeWorkerId);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      setError('Select an existing Manpower worker to merge into.');
      return;
    }
    setMergingSingle(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        merged: {
          device_emp_code: string;
          worker_name: string;
          staff_code: string;
          work_order_number: string;
          linked_punches: number;
        };
      }>('/api/biometric/merge-to-manpower', {
        method: 'POST',
        body: JSON.stringify({
          device_emp_code: saveTarget.device_emp_code,
          original_machine_name: saveTarget.original_machine_name,
          target_worker_id: targetId,
          contract_id: saveForm.contract_id ? Number(saveForm.contract_id) : null,
          update_work_order: singleMergeUpdateWo,
          remarks: saveForm.remarks.trim(),
        }),
      });
      setSaveTarget(null);
      setSuccess(
        `Merged Machine ID ${res.merged.device_emp_code} into existing Manpower "${res.merged.worker_name}" (${res.merged.staff_code || `#${targetId}`})${
          res.merged.work_order_number ? ` · WO ${res.merged.work_order_number}` : ''
        } (${res.merged.linked_punches} raw punch(es) linked & synced).`
      );
      await loadMachineWorkers();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to merge machine worker into existing Manpower.');
    } finally {
      setMergingSingle(false);
    }
  }

  async function handleConfirmBulkMerge() {
    const chosen = bulkMergeRows.filter((r) => r.selected && r.target_worker_id > 0);
    if (chosen.length === 0) {
      setBulkMergeError('Select at least one machine worker to merge.');
      return;
    }
    setBulkMerging(true);
    setBulkMergeError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        merged_count: number;
        skipped_count: number;
        skipped: Array<{ device_emp_code: string; reason: string }>;
      }>('/api/biometric/merge-to-manpower/bulk', {
        method: 'POST',
        body: JSON.stringify({
          contract_id: bulkMergeContractId ? Number(bulkMergeContractId) : null,
          update_work_order: bulkMergeUpdateWo,
          remarks: bulkMergeRemarks.trim(),
          items: chosen.map((r) => ({
            device_emp_code: r.device_emp_code,
            original_machine_name: r.original_machine_name,
            target_worker_id: r.target_worker_id,
          })),
        }),
      });
      setBulkMergeOpen(false);
      setSelectedCodes(new Set());
      setSuccess(
        `Merged ${res.merged_count} machine worker(s) into existing Manpower records without creating duplicates${
          res.skipped_count > 0 ? ` (${res.skipped_count} skipped)` : ''
        }.`
      );
      if (res.skipped_count > 0 && res.skipped?.length) {
        setError(res.skipped.map((s) => `${s.device_emp_code}: ${s.reason}`).join(' | '));
      }
      await loadMachineWorkers();
      onChanged?.();
    } catch (err: unknown) {
      setBulkMergeError(err instanceof Error ? err.message : 'Bulk merge failed.');
    } finally {
      setBulkMerging(false);
    }
  }

  async function handleSingleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!saveTarget) return;
    if (!saveForm.contract_id) {
      setError('Please select a Work Order to save this worker under.');
      return;
    }
    if (saveForm.name.trim().length < 2) {
      setError('Worker name must be at least 2 characters.');
      return;
    }
    setSavingSingle(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        worker: {
          staff_code: string;
          name: string;
          work_order_number: string;
        };
      }>('/api/biometric/save-to-manpower', {
        method: 'POST',
        body: JSON.stringify({
          device_emp_code: saveTarget.device_emp_code,
          original_machine_name: saveTarget.original_machine_name,
          name: saveForm.name.trim(),
          contract_id: Number(saveForm.contract_id),
          designation: saveForm.designation.trim() || 'Worker',
          work_type: saveForm.work_type || 'General',
          daily_wage: Number(saveForm.daily_wage) || 0,
          mobile: saveForm.mobile.trim(),
          remarks: saveForm.remarks.trim(),
        }),
      });
      setSaveTarget(null);
      setSuccess(
        `Saved "${res.worker.name}" (${res.worker.staff_code}) to Manpower under Work Order ${res.worker.work_order_number} and synced recent punches.`
      );
      await loadMachineWorkers();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save punching machine worker to Manpower.');
    } finally {
      setSavingSingle(false);
    }
  }

  async function handleBulkSave() {
    if (selectedCodes.size === 0) return;
    if (!bulkContractId) {
      setError('Select a Work Order before bulk saving machine workers to Manpower.');
      return;
    }
    setBulkSaving(true);
    setError('');
    try {
      const selectedRows = unsavedWorkers.filter((w) => selectedCodes.has(w.device_emp_code));
      const res = await apiFetch<{
        ok: boolean;
        saved_count: number;
        skipped_count: number;
        duplicate_conflict_count?: number;
        duplicate_conflicts?: Array<{
          device_emp_code: string;
          original_machine_name: string;
          attempted_name: string;
          reason: string;
          matches: Array<{
            worker_id: number;
            staff_code: string;
            name: string;
            mobile: string;
            designation: string;
            location_id: number;
            location_name: string;
            contract_id: number | null;
            work_order_number: string | null;
          }>;
        }>;
      }>('/api/biometric/save-to-manpower/bulk', {
        method: 'POST',
        body: JSON.stringify({
          contract_id: Number(bulkContractId),
          designation: bulkDesignation.trim() || 'Worker',
          work_type: bulkWorkType || 'General',
          daily_wage: Number(bulkDailyWage) || 0,
          workers: selectedRows.map((w) => ({
            device_emp_code: w.device_emp_code,
            name: w.original_machine_name || w.device_emp_code,
            original_machine_name: w.original_machine_name,
          })),
        }),
      });
      setSelectedCodes(new Set());
      const woObj = contracts.find((c) => String(c.id) === bulkContractId);
      const conflictCount = Number(res.duplicate_conflict_count || res.duplicate_conflicts?.length || 0);
      if (res.saved_count > 0 || conflictCount === 0) {
        setSuccess(
          `Saved ${res.saved_count} machine worker(s) into Manpower${
            woObj ? ` under WO ${woObj.work_order_number}` : ''
          }${res.skipped_count > 0 ? ` (${res.skipped_count} skipped${conflictCount > 0 ? `, ${conflictCount} same-name match ready to merge` : ''})` : ''}.`
        );
      }

      // If any selected workers matched existing Manpower names, immediately open Bulk Merge Review Modal
      if (res.duplicate_conflicts && res.duplicate_conflicts.length > 0) {
        const drafts: BulkMergeDraftRow[] = res.duplicate_conflicts
          .filter((c) => c.matches && c.matches.length > 0)
          .map((c) => {
            const origRow = selectedRows.find((r) => r.device_emp_code === c.device_emp_code);
            const normalizedMatches: ExistingManpowerMatch[] =
              origRow?.same_name_matches && origRow.same_name_matches.length > 0
                ? origRow.same_name_matches
                : c.matches.map((m) => ({
                    worker_id: m.worker_id,
                    staff_code: m.staff_code || '',
                    name: m.name,
                    mobile: m.mobile || '',
                    designation: m.designation || '',
                    work_type: 'General',
                    daily_wage: 0,
                    location_id: m.location_id ?? null,
                    contract_id: m.contract_id ?? null,
                    location_name: m.location_name || '',
                    work_order_number: m.work_order_number || '',
                    client_name: '',
                  }));
            return {
              device_emp_code: c.device_emp_code,
              original_machine_name: c.original_machine_name || c.attempted_name,
              total_punches: origRow?.total_punches || 0,
              selected: true,
              target_worker_id: normalizedMatches[0].worker_id,
              matches: normalizedMatches,
            };
          });
        if (drafts.length > 0) {
          setBulkMergeRows(drafts);
          setBulkMergeUpdateWo(false);
          setBulkMergeContractId(bulkContractId);
          setBulkMergeRemarks('');
          setBulkMergeError('');
          setBulkMergeOpen(true);
        }
      }

      await loadMachineWorkers();
      onChanged?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk save failed.');
    } finally {
      setBulkSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {!compact && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Fingerprint className="w-5 h-5 text-[#0B4EA2] shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 space-y-0.5">
              <div className="font-semibold text-slate-900 text-sm">
                Team Office Punching Machine Workers → Work Order Manpower List
              </div>
              <div>
                Save workers coming from the punching machine directly into your Manpower list under any Work Order, and rename them anytime without losing their machine ID, attendance, or audit history.
                {activeContract && (
                  <span className="ml-1 font-medium text-[#0B4EA2]">
                    Active WO pre-selected: {activeContract.work_order_number}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadMachineWorkers()}
            className={secondaryBtnCls}
            disabled={loading}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      )}

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCell
          label="Total Machine Workers"
          value={summary.total_machine_workers}
          subtext="Detected from Team Office punches"
        />
        <StatCell
          label="Saved in Manpower"
          value={summary.saved_in_manpower}
          tone="positive"
          subtext="Linked to Work Orders"
        />
        <StatCell
          label="Pending (Not Saved Yet)"
          value={summary.not_saved_unmatched}
          tone={summary.not_saved_unmatched > 0 ? 'warning' : 'default'}
          subtext="Ready to save Work Order-wise"
        />
        <StatCell
          label="Same-Name Matches"
          value={sameNameMatchCount}
          tone={sameNameMatchCount > 0 ? 'warning' : 'default'}
          subtext="Ready to merge with existing Manpower"
        />
      </div>

      {/* Same-Name Bulk Merge Callout */}
      {sameNameMatchCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <GitMerge className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 space-y-0.5">
              <div className="font-semibold text-sm">
                {sameNameMatchCount} machine worker(s) already match existing Manpower names
              </div>
              <div className="text-amber-800">
                Merge them directly into the existing Manpower records to avoid duplicates while preserving existing Worker IDs, bank details, wages &amp; history.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setStatusFilter('same_name')}
              className={secondaryBtnCls}
            >
              View Only ({sameNameMatchCount})
            </button>
            <button
              type="button"
              onClick={() => {
                if (mergeReadyWorkers.length > 0) {
                  openBulkMergeModal(mergeReadyWorkers);
                } else {
                  setStatusFilter('same_name');
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
            >
              <GitMerge className="w-4 h-4" />
              Bulk Merge ({mergeReadyWorkers.length > 0 ? mergeReadyWorkers.length : sameNameMatchCount})
            </button>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        <div>
          <label className={labelCls}>Status</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'unsaved' | 'same_name' | 'saved')}
            className={inputCls}
          >
            <option value="all">All Machine Workers ({summary.total_machine_workers})</option>
            <option value="unsaved">Not Saved in Manpower ({summary.not_saved_unmatched})</option>
            <option value="same_name">Same-Name Match — Merge Ready ({sameNameMatchCount})</option>
            <option value="saved">Saved in Manpower ({summary.saved_in_manpower})</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Filter Saved Work Order</label>
          <select value={woFilter} onChange={(e) => setWoFilter(e.target.value)} className={inputCls}>
            <option value="">All Work Orders</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.work_order_number} ({c.location_name})
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls}>Search Machine ID, Machine Name, Manpower Name or WO</label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search emp code, worker name, staff code..."
              className={`${inputCls} pl-9`}
            />
          </div>
        </div>
      </div>

      {/* Bulk Save / Bulk Merge Bar */}
      {selectedCodes.size > 0 && (
        <div className="bg-slate-900 text-white rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold flex-wrap">
              <Users className="w-4 h-4 text-sky-400" />
              <span>{selectedCodes.size} unsaved punching machine worker(s) selected</span>
              {selectedMergeReadyWorkers.length > 0 && (
                <span className="text-xs font-medium text-amber-300">
                  ({selectedMergeReadyWorkers.length} match existing Manpower names)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSelectedCodes(new Set())}
              className="text-xs text-slate-300 hover:text-white underline"
            >
              Clear selection
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
            <div className="lg:col-span-2">
              <label className="block text-[11px] font-medium text-slate-300 mb-1">
                Target Work Order *
              </label>
              <select
                value={bulkContractId}
                onChange={(e) => setBulkContractId(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                <option value="">Select Work Order...</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} — {c.location_name} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Work Type</label>
              <select
                value={bulkWorkType}
                onChange={(e) => setBulkWorkType(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                {WORK_TYPES.map((wt) => (
                  <option key={wt} value={wt}>
                    {wt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Daily Wage (INR)</label>
              <input
                type="number"
                min="0"
                value={bulkDailyWage}
                onChange={(e) => setBulkDailyWage(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
            <div className="lg:col-span-2 flex flex-wrap sm:flex-nowrap items-center gap-2">
              {selectedMergeReadyWorkers.length > 0 && (
                <button
                  type="button"
                  onClick={() => openBulkMergeModal(selectedMergeReadyWorkers)}
                  disabled={bulkSaving || bulkMerging}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <GitMerge className="w-4 h-4" />
                  Bulk Merge ({selectedMergeReadyWorkers.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleBulkSave()}
                disabled={bulkSaving || !bulkContractId}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                {bulkSaving ? 'Saving...' : `Save ${selectedCodes.size} to Manpower`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading punching machine workers...</div>
      ) : workers.length === 0 ? (
        <EmptyState
          title="No punching machine workers found"
          description="Sync punch data from the Team Office punching machine first, or clear your search/status filters to view detected machine workers."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-3 w-9">
                  <input
                    type="checkbox"
                    checked={allUnsavedSelected}
                    disabled={unsavedWorkers.length === 0}
                    onChange={toggleAllUnsaved}
                    title="Select all unsaved machine workers"
                    className="rounded border-slate-300"
                  />
                </th>
                <th className="py-3 px-3">Machine ID</th>
                <th className="py-3 px-3">Original Machine Name</th>
                <th className="py-3 px-3">GK CMS Manpower Name &amp; ID</th>
                <th className="py-3 px-3">Work Order &amp; Site</th>
                <th className="py-3 px-3">Punch Activity</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {workers.map((w) => {
                const isSelected = selectedCodes.has(w.device_emp_code);
                const wasRenamed =
                  w.is_saved_in_manpower &&
                  w.original_machine_name &&
                  w.worker_name &&
                  w.original_machine_name.trim().toLowerCase() !== w.worker_name.trim().toLowerCase();

                return (
                  <tr
                    key={w.device_emp_code}
                    className={`hover:bg-slate-50/80 ${isSelected ? 'bg-blue-50/50' : ''}`}
                  >
                    <td className="py-3 px-3">
                      {!w.is_saved_in_manpower ? (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleOne(w.device_emp_code)}
                          className="rounded border-slate-300"
                        />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs font-semibold text-[#0B4EA2] whitespace-nowrap">
                      {w.device_emp_code}
                    </td>
                    <td className="py-3 px-3 text-xs">
                      <div className="font-medium text-slate-800">
                        {w.original_machine_name || <span className="text-slate-400 italic">No name in punch</span>}
                      </div>
                      <div className="text-[11px] text-slate-400">Raw machine audit name</div>
                    </td>
                    <td className="py-3 px-3 text-xs">
                      {w.is_saved_in_manpower ? (
                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {w.staff_code && (
                              <span className="font-mono font-semibold text-[#0B4EA2]">{w.staff_code}</span>
                            )}
                            <span className="font-semibold text-slate-900">{w.worker_name}</span>
                            {wasRenamed && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                                Renamed
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {w.designation || w.work_type}
                            {w.mobile ? ` · ${w.mobile}` : ''}
                          </div>
                        </div>
                      ) : (w.same_name_matches?.length || 0) > 0 ? (
                        <div className="space-y-0.5">
                          <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                            <GitMerge className="w-3 h-3 text-amber-700" />
                            Same Name in Manpower
                            {w.same_name_matches!.length > 1 ? ` (${w.same_name_matches!.length})` : ''}
                          </div>
                          <div className="text-[11px] text-slate-700">
                            <span className="font-mono font-semibold text-[#0B4EA2]">
                              {w.same_name_matches![0].staff_code || `#${w.same_name_matches![0].worker_id}`}
                            </span>{' '}
                            {w.same_name_matches![0].name}
                            {w.same_name_matches![0].work_order_number
                              ? ` · ${w.same_name_matches![0].work_order_number}`
                              : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="text-amber-700 font-medium">Not saved in Manpower yet</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs">
                      {w.is_saved_in_manpower ? (
                        <div>
                          <div className="font-mono font-medium text-slate-900 flex items-center gap-1">
                            <Briefcase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            {w.work_order_number || 'Unassigned WO'}
                          </div>
                          <div className="text-[11px] text-slate-500">{w.location_name || '—'}</div>
                        </div>
                      ) : (w.same_name_matches?.length || 0) > 0 ? (
                        <div className="text-slate-600">
                          <div className="font-mono text-[11px]">
                            {w.same_name_matches![0].work_order_number || 'Unassigned WO'}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {w.same_name_matches![0].location_name || '—'}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono text-slate-700 whitespace-nowrap">
                      <div>{w.total_punches} punches</div>
                      {w.first_punch_date && (
                        <div className="text-[11px] text-slate-500">
                          {w.first_punch_date} → {w.last_punch_date}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <StatusText status={w.is_saved_in_manpower ? 'Active' : 'Pending'} />
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      {!w.is_saved_in_manpower ? (
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {(w.same_name_matches?.length || 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => openBulkMergeModal([w])}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                              title="Merge with existing same-name Manpower worker"
                            >
                              <GitMerge className="w-3.5 h-3.5" />
                              Merge
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openSaveModal(w)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#0B4EA2] text-white hover:bg-[#093d80] transition-colors"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            Save to Manpower
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            setRenameTarget({
                              worker_id: w.mapped_worker_id!,
                              name: w.worker_name,
                              staff_code: w.staff_code,
                              contract_id: w.contract_id,
                              work_order_number: w.work_order_number,
                              device_emp_code: w.device_emp_code,
                              original_machine_name: w.original_machine_name,
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5 text-[#0B4EA2]" />
                          Rename / Change WO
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

      {/* Single Save-to-Manpower Modal */}
      <Modal
        open={Boolean(saveTarget)}
        title={`Save Machine Worker to Manpower — ID ${saveTarget?.device_emp_code || ''}`}
        onClose={() => setSaveTarget(null)}
        maxWidth="max-w-lg"
      >
        {saveTarget && (
          <form onSubmit={handleSingleSave} className="space-y-4">
            <div className="bg-blue-50/70 border border-blue-200 rounded-md p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Punching Machine Emp ID:</span>
                <span className="font-mono font-semibold text-[#0B4EA2]">{saveTarget.device_emp_code}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Original Machine Name (Preserved for Audit):</span>
                <span className="font-mono font-medium text-slate-900">
                  {saveTarget.original_machine_name || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Detected Punches:</span>
                <span className="font-mono text-slate-800">
                  {saveTarget.total_punches} ({saveTarget.first_punch_date || '—'} → {saveTarget.last_punch_date || '—'})
                </span>
              </div>
            </div>

            <div>
              <label className={labelCls}>Worker Name in Manpower List (Renameable) *</label>
              <input
                type="text"
                required
                value={saveForm.name}
                onChange={(e) => setSaveForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Enter final worker name"
                className={inputCls}
                autoFocus
              />
              <p className="mt-1 text-[11px] text-slate-500">
                You can edit/rename the machine name here before saving. The original machine name stays stored for audit.
              </p>
            </div>

            {/* Same-Name Merge Card inside Single Save Modal */}
            {liveSingleNameMatches.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-900">
                    <div className="font-semibold">
                      Same-Name Manpower Worker Already Exists ({liveSingleNameMatches.length})
                    </div>
                    <div className="text-amber-800 mt-0.5">
                      Instead of creating a duplicate worker, you can merge this punching machine ID directly into the existing Manpower record.
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-amber-900 mb-1">
                    Select Existing Manpower Worker to Merge Into
                  </label>
                  <select
                    value={singleMergeWorkerId}
                    onChange={(e) => setSingleMergeWorkerId(e.target.value)}
                    className={inputCls}
                  >
                    {liveSingleNameMatches.map((m) => (
                      <option key={m.worker_id} value={m.worker_id}>
                        {m.name} ({m.staff_code || `ID #${m.worker_id}`})
                        {m.work_order_number ? ` — WO ${m.work_order_number}` : ''}
                        {m.location_name ? ` · ${m.location_name}` : ''}
                        {m.mobile ? ` · ${m.mobile}` : ''}
                        {m.existing_device_codes ? ` [Machine ID: ${m.existing_device_codes}]` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs text-amber-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={singleMergeUpdateWo}
                    onChange={(e) => setSingleMergeUpdateWo(e.target.checked)}
                    className="rounded border-amber-400"
                  />
                  <span>Also update existing worker&apos;s Work Order to the selected WO below</span>
                </label>

                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => void handleSingleMerge()}
                    disabled={mergingSingle || savingSingle || !singleMergeWorkerId}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    {mergingSingle ? 'Merging...' : 'Merge with Existing Manpower'}
                  </button>
                </div>
              </div>
            )}

            <div>
              <label className={labelCls}>Work Order *</label>
              <select
                required
                value={saveForm.contract_id}
                onChange={(e) => setSaveForm((f) => ({ ...f, contract_id: e.target.value }))}
                className={inputCls}
              >
                <option value="">Select Work Order...</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} — {c.location_name} ({c.client_name})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Designation</label>
                <input
                  type="text"
                  value={saveForm.designation}
                  onChange={(e) => setSaveForm((f) => ({ ...f, designation: e.target.value }))}
                  placeholder="e.g. Painter, Scaffolder, Helper"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Work Type</label>
                <select
                  value={saveForm.work_type}
                  onChange={(e) => setSaveForm((f) => ({ ...f, work_type: e.target.value }))}
                  className={inputCls}
                >
                  {WORK_TYPES.map((wt) => (
                    <option key={wt} value={wt}>
                      {wt}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Daily Wage (INR)</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={saveForm.daily_wage}
                  onChange={(e) => setSaveForm((f) => ({ ...f, daily_wage: e.target.value }))}
                  placeholder="0"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Mobile Number (Optional)</label>
                <input
                  type="text"
                  value={saveForm.mobile}
                  onChange={(e) => setSaveForm((f) => ({ ...f, mobile: e.target.value }))}
                  placeholder="10-digit mobile"
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>

            <div>
              <label className={labelCls}>Remarks (Optional)</label>
              <input
                type="text"
                value={saveForm.remarks}
                onChange={(e) => setSaveForm((f) => ({ ...f, remarks: e.target.value }))}
                placeholder="Notes for audit log"
                className={inputCls}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setSaveTarget(null)}
                className={secondaryBtnCls}
                disabled={savingSingle || mergingSingle}
              >
                Cancel
              </button>
              <button type="submit" className={primaryBtnCls} disabled={savingSingle || mergingSingle}>
                <UserPlus className="w-4 h-4" />
                {savingSingle ? 'Saving to Manpower...' : 'Save as Separate Worker'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Bulk / Single Merge Confirmation Modal */}
      <Modal
        open={bulkMergeOpen}
        title={
          bulkMergeRows.length === 1
            ? `Merge Machine Worker into Existing Manpower — ID ${bulkMergeRows[0].device_emp_code}`
            : `Bulk Merge Machine Workers into Existing Manpower (${bulkMergeRows.filter((r) => r.selected).length} selected)`
        }
        onClose={() => !bulkMerging && setBulkMergeOpen(false)}
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          {bulkMergeError && (
            <InlineAlert type="error" message={bulkMergeError} onDismiss={() => setBulkMergeError('')} />
          )}

          <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 text-xs text-emerald-900">
            <strong>Safe Merge:</strong> Links each punching machine ID and syncs all raw punches &amp; attendance directly into the selected existing Manpower worker. Existing Worker ID, Staff Code, mobile, bank details, wages, documents, and audit history remain 100% preserved.
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-600">
              Selected: <strong>{bulkMergeRows.filter((r) => r.selected).length}</strong> / {bulkMergeRows.length}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setBulkMergeRows((prev) => prev.map((r) => ({ ...r, selected: true })))}
                className="text-[#0B4EA2] hover:underline font-medium"
              >
                Select All
              </button>
              <button
                type="button"
                onClick={() => setBulkMergeRows((prev) => prev.map((r) => ({ ...r, selected: false })))}
                className="text-slate-600 hover:underline font-medium"
              >
                Deselect All
              </button>
            </div>
          </div>

          <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 w-8">
                    <input
                      type="checkbox"
                      checked={bulkMergeRows.length > 0 && bulkMergeRows.every((r) => r.selected)}
                      onChange={(e) =>
                        setBulkMergeRows((prev) => prev.map((r) => ({ ...r, selected: e.target.checked })))
                      }
                      className="rounded border-slate-300"
                    />
                  </th>
                  <th className="py-2.5 px-3">Machine Worker</th>
                  <th className="py-2.5 px-3">Merge Into Existing Manpower Worker</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bulkMergeRows.map((row, idx) => {
                  const chosenTarget =
                    row.matches.find((m) => m.worker_id === row.target_worker_id) || row.matches[0];
                  return (
                    <tr key={row.device_emp_code} className={row.selected ? 'bg-emerald-50/30' : 'opacity-60'}>
                      <td className="py-2.5 px-3 align-top">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          onChange={(e) =>
                            setBulkMergeRows((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, selected: e.target.checked } : item
                              )
                            )
                          }
                          className="rounded border-slate-300 mt-0.5"
                        />
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-mono font-semibold text-[#0B4EA2]">{row.device_emp_code}</div>
                        <div className="font-medium text-slate-900">{row.original_machine_name}</div>
                        {row.total_punches > 0 && (
                          <div className="text-[11px] text-slate-500 font-mono">{row.total_punches} punches</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        {row.matches.length > 1 ? (
                          <select
                            value={row.target_worker_id}
                            onChange={(e) => {
                              const nextId = Number(e.target.value);
                              setBulkMergeRows((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, target_worker_id: nextId } : item
                                )
                              );
                            }}
                            className={inputCls}
                          >
                            {row.matches.map((m) => (
                              <option key={m.worker_id} value={m.worker_id}>
                                {m.name} ({m.staff_code || `ID #${m.worker_id}`})
                                {m.work_order_number ? ` — WO ${m.work_order_number}` : ''}
                                {m.location_name ? ` · ${m.location_name}` : ''}
                                {m.mobile ? ` · ${m.mobile}` : ''}
                                {m.existing_device_codes ? ` [Machine ID: ${m.existing_device_codes}]` : ''}
                              </option>
                            ))}
                          </select>
                        ) : chosenTarget ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-semibold text-[#0B4EA2]">
                                {chosenTarget.staff_code || `ID #${chosenTarget.worker_id}`}
                              </span>
                              <span className="font-semibold text-slate-900">{chosenTarget.name}</span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {chosenTarget.work_order_number ? `WO ${chosenTarget.work_order_number}` : 'No WO'}
                              {chosenTarget.location_name ? ` · ${chosenTarget.location_name}` : ''}
                              {chosenTarget.mobile ? ` · ${chosenTarget.mobile}` : ''}
                            </div>
                            {chosenTarget.existing_device_codes && (
                              <div className="text-[11px] text-amber-700 font-medium">
                                Already linked to Machine ID: {chosenTarget.existing_device_codes}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2.5">
            <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={bulkMergeUpdateWo}
                onChange={(e) => setBulkMergeUpdateWo(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>
                Also update merged workers&apos; Work Order (unchecked = keep each existing worker&apos;s current Work Order)
              </span>
            </label>
            {bulkMergeUpdateWo && (
              <select
                value={bulkMergeContractId}
                onChange={(e) => setBulkMergeContractId(e.target.value)}
                className={inputCls}
              >
                <option value="">Select Work Order...</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.work_order_number} — {c.location_name} ({c.client_name})
                  </option>
                ))}
              </select>
            )}
            <div>
              <label className={labelCls}>Audit Remarks (Optional)</label>
              <input
                type="text"
                value={bulkMergeRemarks}
                onChange={(e) => setBulkMergeRemarks(e.target.value)}
                placeholder="e.g. Linked punching machine IDs to existing Manpower workers"
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setBulkMergeOpen(false)}
              className={secondaryBtnCls}
              disabled={bulkMerging}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmBulkMerge()}
              disabled={
                bulkMerging ||
                bulkMergeRows.filter((r) => r.selected).length === 0 ||
                (bulkMergeUpdateWo && !bulkMergeContractId)
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
            >
              <GitMerge className="w-4 h-4" />
              {bulkMerging
                ? 'Merging...'
                : `Confirm Merge (${bulkMergeRows.filter((r) => r.selected).length})`}
            </button>
          </div>
        </div>
      </Modal>

      {/* Rename / Change Work Order Modal */}
      <QuickRenameWorkerModal
        target={renameTarget}
        contracts={contracts}
        onClose={() => setRenameTarget(null)}
        onSaved={(msg) => {
          setSuccess(msg);
          void loadMachineWorkers();
          onChanged?.();
        }}
      />
    </div>
  );
}
