import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileSpreadsheet,
  FileText,
  FileUp,
  Image as ImageIcon,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { isValidClientIfsc, lookupIfscClient } from '../lib/ifscLookup';
import type { ExportFormat } from '../lib/reportHeader';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { Modal, ReportExportMenu } from './ui';

interface UniversalFieldMeta {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date';
  required: boolean;
}

interface UniversalModuleMeta {
  ok?: boolean;
  module_id?: string;
  id?: string;
  module_label?: string;
  label?: string;
  can_commit?: boolean;
  canCommit?: boolean;
  commit_kind?: 'table' | 'document' | 'preview_only';
  commitKind?: 'table' | 'document' | 'preview_only';
  needs_location?: boolean;
  needsLocation?: boolean;
  needs_contract?: boolean;
  needsContract?: boolean;
  fields: UniversalFieldMeta[];
  accepted_formats?: string[];
}

interface SavedImportedRecord {
  id: number;
  module_id: string;
  module_label: string;
  location_name?: string | null;
  work_order_number?: string | null;
  source_filename: string;
  source_type: string;
  record_date: string;
  title: string;
  reference_no: string;
  description: string;
  amount_or_qty: number;
  status: string;
  imported_by_name: string;
  created_at: string;
}

type BankImportRowStatus = 'NEW_VALID' | 'EXISTING_DUPLICATE' | 'MANUAL_REVIEW' | 'INVALID';

interface ImportPreviewSummary {
  total_rows: number;
  new_valid: number;
  existing_duplicates: number;
  invalid_rows: number;
  manual_review: number;
}

interface BankImportOutcomeRow {
  row_no: number;
  worker_id: number | null;
  staff_code: string;
  worker_name: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  account_number_masked: string;
  record_code?: string;
  status: BankImportRowStatus | 'FAILED' | 'ADDED';
  reason: string;
}

interface BankImportCommitResult {
  total_submitted: number;
  added_count: number;
  skipped_existing_count: number;
  manual_review_count: number;
  invalid_count: number;
  failed_count: number;
  added_rows: BankImportOutcomeRow[];
  skipped_rows: BankImportOutcomeRow[];
  manual_review_rows: BankImportOutcomeRow[];
  invalid_rows: BankImportOutcomeRow[];
  failed_rows: BankImportOutcomeRow[];
}

interface ExtractedRow {
  _rowId: string;
  _row_no?: number;
  _selected: boolean;
  _note?: string;
  _status?: BankImportRowStatus;
  _status_label?: string;
  _reason?: string;
  _branch_auto_detected?: boolean;
  _bank_auto_detected?: boolean;
  [key: string]: unknown;
}

interface ExtractResponse {
  ok: boolean;
  module_id: string;
  module_label: string;
  source_type: 'excel' | 'csv' | 'pdf' | 'image';
  filename: string;
  can_commit: boolean;
  commit_kind: 'table' | 'document' | 'preview_only';
  strict_insert_only?: boolean;
  needs_location: boolean;
  needs_contract: boolean;
  fields: UniversalFieldMeta[];
  rows: ExtractedRow[];
  import_summary?: ImportPreviewSummary;
  warnings: string[];
}

interface ExportDatasetResponse {
  ok: boolean;
  title: string;
  subtitle: string;
  filenameBase: string;
  sheetName: string;
  columns: string[];
  rows: Array<Array<string | number>>;
}

interface LocationOption {
  id: number;
  name: string;
}

interface ContractOption {
  id: number;
  location_id: number;
  work_order_number: string;
  client_name: string;
  location_name?: string;
}

export function UniversalImportExportBar({
  user,
  moduleId,
  moduleLabel,
  onImported,
}: {
  user: AuthUser;
  moduleId: string;
  moduleLabel: string;
  onImported: () => void;
}) {
  const { activeContractId, activeContract } = useActiveWorkOrder();

  const [importOpen, setImportOpen] = useState(false);
  const [meta, setMeta] = useState<UniversalModuleMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<string>('');
  const [selectedContractId, setSelectedContractId] = useState<string>('');

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [docRemarks, setDocRemarks] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [modalError, setModalError] = useState<string | null>(null);
  const [modalSuccess, setModalSuccess] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [sourceInfo, setSourceInfo] = useState<{ type: string; filename: string } | null>(null);
  const [fields, setFields] = useState<UniversalFieldMeta[]>([]);
  const [rows, setRows] = useState<ExtractedRow[]>([]);
  const [previewSummary, setPreviewSummary] = useState<ImportPreviewSummary | null>(null);
  const [strictInsertOnly, setStrictInsertOnly] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [importResult, setImportResult] = useState<BankImportCommitResult | null>(null);
  const [savedImports, setSavedImports] = useState<SavedImportedRecord[]>([]);
  const [showSavedImports, setShowSavedImports] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function refreshSavedImports() {
    if (user.role === 'staff') {
      setSavedImports([]);
      return;
    }
    try {
      const qs = activeContractId ? `?contract_id=${encodeURIComponent(activeContractId)}` : '';
      const res = await apiFetch<{ ok: boolean; records: SavedImportedRecord[] }>(
        `/api/universal-io/saved/${encodeURIComponent(moduleId)}${qs}`,
        { skipActiveWorkOrder: true }
      );
      setSavedImports(Array.isArray(res.records) ? res.records : []);
    } catch {
      setSavedImports([]);
    }
  }

  // Reset error banner & load any saved imports for this module when switching sidebar modules
  useEffect(() => {
    setExportError(null);
    setImportOpen(false);
    setShowSavedImports(false);
    void refreshSavedImports();
  }, [moduleId, activeContractId]);

  // Load module meta + sites/contracts when Import modal opens
  useEffect(() => {
    if (!importOpen) return;
    let cancelled = false;
    setMetaLoading(true);
    setModalError(null);
    setModalSuccess(null);
    setWarnings([]);
    setSourceInfo(null);
    setRows([]);
    setPreviewSummary(null);
    setStrictInsertOnly(moduleId === 'bank-accounts');
    setImportResult(null);
    setSelectedFile(null);
    setDocTitle('');
    setDocRemarks('');

    const loadAll = async () => {
      try {
        const [metaRes, locRes, conRes] = await Promise.all([
          apiFetch<UniversalModuleMeta>(`/api/universal-io/meta/${encodeURIComponent(moduleId)}`, {
            skipActiveWorkOrder: true,
          }),
          user.role === 'staff'
            ? Promise.resolve({ locations: [] as LocationOption[] })
            : apiFetch<{ locations: LocationOption[] }>('/api/locations', { skipActiveWorkOrder: true }).catch(() => ({
                locations: [] as LocationOption[],
              })),
          user.role === 'staff'
            ? Promise.resolve({ contracts: [] as ContractOption[] })
            : apiFetch<{ contracts: ContractOption[] }>('/api/contracts', { skipActiveWorkOrder: true }).catch(() => ({
                contracts: [] as ContractOption[],
              })),
        ]);
        if (cancelled) return;
        setMeta(metaRes);
        setFields(metaRes.fields || []);
        const locList = Array.isArray(locRes.locations) ? locRes.locations : [];
        const conList = Array.isArray(conRes.contracts) ? conRes.contracts : [];
        setLocations(locList);
        setContracts(conList);

        if (activeContract) {
          setSelectedContractId(String(activeContract.id));
          setSelectedLocationId(String(activeContract.location_id));
        } else {
          setSelectedContractId('');
          setSelectedLocationId(locList[0] ? String(locList[0].id) : '');
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setModalError(err instanceof Error ? err.message : 'Unable to load import settings for this module.');
        }
      } finally {
        if (!cancelled) setMetaLoading(false);
      }
    };

    void loadAll();
    return () => {
      cancelled = true;
    };
  }, [importOpen, moduleId, user.role, activeContract]);

  const filteredContracts = useMemo(() => {
    if (!selectedLocationId) return contracts;
    return contracts.filter((c) => String(c.location_id) === selectedLocationId);
  }, [contracts, selectedLocationId]);

  const selectedRowCount = useMemo(() => rows.filter((r) => r._selected).length, [rows]);

  async function handleModuleExport(format: ExportFormat) {
    setExportError(null);
    try {
      const qs = activeContractId ? `?contract_id=${encodeURIComponent(activeContractId)}` : '';
      const data = await apiFetch<ExportDatasetResponse>(
        `/api/universal-io/export/${encodeURIComponent(moduleId)}${qs}`,
        { skipActiveWorkOrder: true }
      );
      const { exportStructuredReport } = await import('../lib/exportUtils');
      await exportStructuredReport({
        format,
        filenameBase: data.filenameBase || `gk-cms-${moduleId}`,
        title: data.title || `M/s Gulshan Kumar — ${moduleLabel}`,
        subtitle: data.subtitle,
        sheetName: data.sheetName || moduleLabel.slice(0, 30),
        columns: data.columns,
        rows: data.rows,
      });
    } catch (err: unknown) {
      setExportError(err instanceof Error ? err.message : 'Export failed for this module.');
    }
  }

  async function handleDownloadTemplate() {
    const activeFields = fields.length > 0 ? fields : meta?.fields || [];
    if (activeFields.length === 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const sampleRow = activeFields.map((f) => {
      if (f.type === 'date') return today;
      if (f.type === 'number') return 0;
      return `Sample ${f.label}`;
    });
    const { exportStructuredReport } = await import('../lib/exportUtils');
    await exportStructuredReport({
      format: 'excel',
      filenameBase: `gk-import-template-${moduleId}`,
      title: `${moduleLabel} — Import Template`,
      subtitle: 'Fill rows below the header and upload via Import (Excel / CSV / PDF / JPG)',
      sheetName: `${moduleLabel.slice(0, 22)} Template`,
      columns: activeFields.map((f) => f.label),
      rows: [sampleRow],
    });
  }

  function handleFileSelected(file: File | null) {
    setSelectedFile(file);
    setModalError(null);
    setModalSuccess(null);
    if (file && !docTitle) {
      setDocTitle(file.name.replace(/\.[^.]+$/, ''));
    }
  }

  function normalizeRowsWithIds(rawList: ExtractedRow[]): ExtractedRow[] {
    return rawList.map((r, i) => ({
      ...r,
      _rowId: r._rowId || `row-${r._row_no || i + 1}-${i}`,
      _row_no: r._row_no || i + 1,
    }));
  }

  async function handleExtractFile() {
    if (!selectedFile) {
      setModalError('Please choose a PDF, JPG/PNG image, Excel (.xlsx/.xls), or CSV file first.');
      return;
    }
    setExtracting(true);
    setModalError(null);
    setModalSuccess(null);
    setWarnings([]);
    setPreviewSummary(null);
    setImportResult(null);

    try {
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('module_id', moduleId);
      const res = await apiFetch<ExtractResponse>('/api/universal-io/extract', {
        method: 'POST',
        body: form,
        isFormData: true,
        skipActiveWorkOrder: true,
      });
      setFields(res.fields || []);
      setRows(Array.isArray(res.rows) ? normalizeRowsWithIds(res.rows) : []);
      setPreviewSummary(res.import_summary || null);
      setStrictInsertOnly(Boolean(res.strict_insert_only || moduleId === 'bank-accounts'));
      setWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      setSourceInfo({ type: res.source_type, filename: res.filename });
      setMeta((prev) => ({
        ...(prev || { fields: res.fields || [] }),
        ok: true,
        module_id: res.module_id,
        module_label: res.module_label,
        can_commit: res.can_commit,
        canCommit: res.can_commit,
        commit_kind: res.commit_kind,
        commitKind: res.commit_kind,
        needs_location: res.needs_location,
        needsLocation: res.needs_location,
        needs_contract: res.needs_contract,
        needsContract: res.needs_contract,
        fields: res.fields || [],
      }));
      if (!res.rows || res.rows.length === 0) {
        setModalError('No tabular rows were detected in this file. You can add rows manually below or try another file.');
      }
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to read file.');
    } finally {
      setExtracting(false);
    }
  }

  async function handleRevalidateBankPreview(customRows?: ExtractedRow[]) {
    const targetRows = customRows || rows;
    if (moduleId !== 'bank-accounts' || targetRows.length === 0) return;
    setRevalidating(true);
    setModalError(null);
    try {
      const payloadRows = targetRows.map((r, idx) => {
        const copy: Record<string, unknown> = { _row_no: r._row_no || idx + 1 };
        for (const f of fields) {
          copy[f.key] = r[f.key] ?? '';
        }
        return copy;
      });
      const res = await apiFetch<{
        ok: boolean;
        rows: ExtractedRow[];
        import_summary: ImportPreviewSummary;
        warnings: string[];
      }>('/api/universal-io/bank-accounts/preview-rows', {
        method: 'POST',
        body: { rows: payloadRows },
        skipActiveWorkOrder: true,
      });
      setRows(normalizeRowsWithIds(res.rows || []));
      setPreviewSummary(res.import_summary || null);
      setWarnings(Array.isArray(res.warnings) ? res.warnings : []);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to re-validate preview rows.');
    } finally {
      setRevalidating(false);
    }
  }

  async function handleDirectDocumentUpload() {
    if (!selectedFile) {
      setModalError('Please select a PDF, JPG/PNG, or Excel file to upload.');
      return;
    }
    setUploadingDoc(true);
    setModalError(null);
    setModalSuccess(null);

    try {
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('module_id', moduleId);
      if (selectedLocationId) form.append('location_id', selectedLocationId);
      if (selectedContractId) form.append('contract_id', selectedContractId);
      if (docTitle.trim()) form.append('title', docTitle.trim());
      if (docRemarks.trim()) form.append('remarks', docRemarks.trim());

      const res = await apiFetch<{ ok: boolean; filename: string }>('/api/universal-io/upload-document', {
        method: 'POST',
        body: form,
        isFormData: true,
        skipActiveWorkOrder: true,
      });
      setModalSuccess(`Uploaded "${res.filename}" directly into ${moduleLabel}.`);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      onImported();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Document upload failed.');
    } finally {
      setUploadingDoc(false);
    }
  }

  async function handleCommitRows() {
    const isBankImport = moduleId === 'bank-accounts';
    const selected = rows.filter((r) => r._selected);
    if (!isBankImport && selected.length === 0) {
      setModalError('Select at least one row before saving.');
      return;
    }
    if (isBankImport && rows.length === 0) {
      setModalError('No rows available to process.');
      return;
    }
    const needsLoc = Boolean(meta?.needs_location ?? meta?.needsLocation);
    if (needsLoc && !selectedLocationId) {
      setModalError('Please select a Site Location before saving.');
      return;
    }

    setCommitting(true);
    setModalError(null);
    setModalSuccess(null);
    setImportResult(null);

    try {
      // For bank-accounts: submit all rows EXCEPT valid rows the user explicitly unchecked.
      // Server strictly enforces INSERT-only and classifies/skips duplicates, manual-review, and invalid rows safely.
      const rowsToSubmit = isBankImport
        ? rows.filter((r) => (r._status === 'NEW_VALID' ? r._selected : true))
        : selected;

      if (rowsToSubmit.length === 0) {
        setModalError('Select at least one valid new account row before saving.');
        setCommitting(false);
        return;
      }

      const cleanedRows = rowsToSubmit.map((r, idx) => {
        const copy: Record<string, unknown> = { _row_no: r._row_no || idx + 1 };
        for (const f of fields) {
          copy[f.key] = r[f.key] ?? '';
        }
        return copy;
      });

      const res = await apiFetch<{
        ok: boolean;
        inserted: number;
        skipped: number;
        errors: string[];
        import_result?: BankImportCommitResult;
      }>('/api/universal-io/commit', {
        method: 'POST',
        body: {
          module_id: moduleId,
          location_id: selectedLocationId ? Number(selectedLocationId) : null,
          contract_id: selectedContractId ? Number(selectedContractId) : null,
          source_filename: sourceInfo?.filename || selectedFile?.name || '',
          source_type: sourceInfo?.type || '',
          confirm_import: true,
          rows: cleanedRows,
        },
        skipActiveWorkOrder: true,
      });

      if (res.import_result) {
        setImportResult(res.import_result);
        setWarnings([]);
        const ir = res.import_result;
        setModalSuccess(
          `Bank Account Import complete (INSERT-only): ${ir.added_count} new record(s) added, ${ir.skipped_existing_count} existing record(s) skipped, ${ir.manual_review_count} flagged for manual review, ${ir.invalid_count} invalid, ${ir.failed_count} failed. Existing database records were not modified.`
        );
        if (ir.added_count > 0) {
          await refreshSavedImports();
          onImported();
        }
        // Re-validate preview against live DB so newly inserted records immediately show as Existing Duplicate
        await handleRevalidateBankPreview(rows);
      } else {
        if (res.errors && res.errors.length > 0) {
          setWarnings(res.errors);
        }
        setModalSuccess(
          `Saved ${res.inserted} record(s) into ${moduleLabel}${res.skipped > 0 ? ` (${res.skipped} duplicate/skipped)` : ''}.`
        );
        if (res.inserted > 0) {
          await refreshSavedImports();
          onImported();
        }
      }
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save imported records.');
    } finally {
      setCommitting(false);
    }
  }

  async function handleDeleteSavedImport(id: number) {
    try {
      await apiFetch(`/api/universal-io/saved/${id}`, { method: 'DELETE', skipActiveWorkOrder: true });
      await refreshSavedImports();
    } catch (err: unknown) {
      setExportError(err instanceof Error ? err.message : 'Could not delete imported record.');
    }
  }

  async function handleExportSavedImports(format: ExportFormat) {
    if (savedImports.length === 0) return;
    const { exportStructuredReport } = await import('../lib/exportUtils');
    await exportStructuredReport({
      format,
      filenameBase: `saved-imports-${moduleId}-${new Date().toISOString().slice(0, 10)}`,
      title: `${moduleLabel} — Saved Imported Records`,
      subtitle: `${savedImports.length} record(s) saved from PDF / JPG / Excel imports`,
      sheetName: 'Saved Imports',
      columns: ['Date', 'Title / Name', 'Reference', 'Description', 'Amount / Qty', 'Status', 'Source File', 'Site', 'Saved By'],
      rows: savedImports.map((rec) => [
        rec.record_date || '',
        rec.title || '',
        rec.reference_no || '',
        rec.description || '',
        rec.amount_or_qty || 0,
        rec.status || '',
        rec.source_filename || '',
        rec.location_name || '',
        rec.imported_by_name || '',
      ]),
    });
  }

  async function handleExportExtracted(format: ExportFormat) {
    const activeRows = rows.filter((r) => r._selected);
    const targetRows = activeRows.length > 0 ? activeRows : rows;
    if (targetRows.length === 0 || fields.length === 0) return;
    const { exportStructuredReport } = await import('../lib/exportUtils');
    await exportStructuredReport({
      format,
      filenameBase: `extracted-${moduleId}-${new Date().toISOString().slice(0, 10)}`,
      title: `${moduleLabel} — Extracted Data`,
      subtitle: sourceInfo ? `Extracted from ${sourceInfo.filename} (${sourceInfo.type.toUpperCase()})` : undefined,
      sheetName: moduleLabel.slice(0, 30),
      columns: fields.map((f) => f.label),
      rows: targetRows.map((r) => fields.map((f) => String(r[f.key] ?? ''))),
    });
  }

  function updateCell(rowId: string, key: string, value: string) {
    const nextVal = moduleId === 'bank-accounts' && key === 'ifsc_code'
      ? value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11)
      : value;

    setRows((prev) => prev.map((r) => (r._rowId === rowId ? { ...r, [key]: nextVal } : r)));

    // Auto-detect branch (and bank name if blank) immediately when a valid 11-char IFSC is entered
    if (moduleId === 'bank-accounts' && key === 'ifsc_code' && isValidClientIfsc(nextVal)) {
      void lookupIfscClient(nextVal).then((info) => {
        if (!info) return;
        setRows((prev) =>
          prev.map((r) => {
            if (r._rowId !== rowId) return r;
            if (String(r.ifsc_code || '').toUpperCase() !== info.ifsc_code) return r;
            const currentBranch = String(r.branch_name || '').trim();
            const currentBank = String(r.bank_name || '').trim();
            return {
              ...r,
              branch_name: info.branch_name || currentBranch,
              bank_name: currentBank || info.bank_name,
              _branch_auto_detected: Boolean(info.branch_name),
            };
          })
        );
      });
    }
  }

  function toggleRow(rowId: string) {
    setRows((prev) =>
      prev.map((r) => {
        if (r._rowId !== rowId) return r;
        if (moduleId === 'bank-accounts' && r._status && r._status !== 'NEW_VALID') {
          return r; // Protected: non-insertable rows stay unchecked
        }
        return { ...r, _selected: !r._selected };
      })
    );
  }

  function toggleAllRows(checked: boolean) {
    setRows((prev) =>
      prev.map((r) => {
        if (moduleId === 'bank-accounts' && r._status && r._status !== 'NEW_VALID') {
          return { ...r, _selected: false };
        }
        return { ...r, _selected: checked };
      })
    );
  }

  function addBlankRow() {
    const blank: ExtractedRow = {
      _rowId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      _row_no: rows.length + 1,
      _selected: moduleId !== 'bank-accounts',
      ...(moduleId === 'bank-accounts' ? { _status: 'INVALID' as BankImportRowStatus, _status_label: 'Enter Details & Re-Check' } : {}),
    };
    for (const f of fields) {
      blank[f.key] = f.type === 'date' ? new Date().toISOString().slice(0, 10) : '';
    }
    setRows((prev) => [...prev, blank]);
  }

  function removeRow(rowId: string) {
    setRows((prev) => prev.filter((r) => r._rowId !== rowId));
  }

  const selectableRowCount = useMemo(
    () =>
      moduleId === 'bank-accounts'
        ? rows.filter((r) => !r._status || r._status === 'NEW_VALID').length
        : rows.length,
    [rows, moduleId]
  );
  const allSelected = selectableRowCount > 0 && selectedRowCount === selectableRowCount;
  const canCommitData = Boolean(meta?.can_commit ?? meta?.canCommit);
  const commitKind = meta?.commit_kind ?? meta?.commitKind ?? 'table';
  const needsLocation = Boolean(meta?.needs_location ?? meta?.needsLocation);
  const needsContract = Boolean(meta?.needs_contract ?? meta?.needsContract);

  return (
    <>
      <div className="mb-4 bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
        <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-xs font-semibold text-slate-900 truncate">{moduleLabel}</span>
          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
            |
          </span>
          <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-red-600 shrink-0" />
            PDF
            <span className="text-slate-300">·</span>
            <ImageIcon className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            JPG/PNG
            <span className="text-slate-300">·</span>
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            Excel / CSV
          </span>
          {activeContract && (
            <span className="text-[11px] font-medium text-[#0B4EA2] bg-[#0B4EA2]/8 border border-[#0B4EA2]/20 px-2 py-0.5 rounded truncate max-w-[220px]">
              WO: {activeContract.work_order_number}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {savedImports.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSavedImports((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap"
            >
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>Saved Imports ({savedImports.length})</span>
              {showSavedImports ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs sm:text-sm font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md transition-colors whitespace-nowrap"
          >
            <FileUp className="w-4 h-4 shrink-0" />
            <span>Import (PDF / JPG / Excel)</span>
          </button>

          <ReportExportMenu
            label="Export"
            reportLabel={`${moduleLabel} Export`}
            onExport={handleModuleExport}
            variant="outline"
            align="right"
          />
        </div>
      </div>

      {showSavedImports && savedImports.length > 0 && (
        <div className="mb-4 bg-white border border-emerald-200 rounded-lg overflow-hidden shadow-xs">
          <div className="px-4 py-2.5 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-950">
              <Database className="w-4 h-4 text-emerald-700" />
              <span>Saved Imported Data — {moduleLabel} ({savedImports.length})</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportSavedImports('excel')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-white border border-emerald-300 hover:bg-emerald-50 rounded"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Excel
              </button>
              <button
                type="button"
                onClick={() => void handleExportSavedImports('pdf')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0B4EA2] bg-white border border-slate-300 hover:bg-slate-50 rounded"
              >
                <FileText className="w-3.5 h-3.5" />
                PDF
              </button>
            </div>
          </div>
          <div className="overflow-x-auto max-h-64">
            <table className="min-w-full text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Date</th>
                  <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Title / Name</th>
                  <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Ref / ID</th>
                  <th className="px-3 py-2 text-left font-semibold">Details</th>
                  <th className="px-3 py-2 text-right font-semibold whitespace-nowrap">Amount / Qty</th>
                  <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Source</th>
                  {user.role === 'admin' && <th className="px-2 py-2 w-8" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {savedImports.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/80">
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px] text-slate-600">{rec.record_date}</td>
                    <td className="px-3 py-2 font-medium text-slate-900">{rec.title}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">{rec.reference_no || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 max-w-xs truncate" title={rec.description}>
                      {rec.description || '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                      {rec.amount_or_qty ? rec.amount_or_qty.toLocaleString('en-IN') : '—'}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-500 whitespace-nowrap">
                      {rec.source_filename || rec.source_type || 'Import'}
                    </td>
                    {user.role === 'admin' && (
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          onClick={() => void handleDeleteSavedImport(rec.id)}
                          className="p-1 text-slate-400 hover:text-red-600 rounded"
                          title="Delete saved imported record"
                          aria-label="Delete saved imported record"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {exportError && (
        <div className="mb-4 px-3.5 py-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {exportError}
          </span>
          <button
            type="button"
            onClick={() => setExportError(null)}
            className="text-red-700 hover:text-red-900 font-semibold"
          >
            Dismiss
          </button>
        </div>
      )}

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={`Import into ${moduleLabel}`}
        subtitle="Upload PDF, JPG/PNG image, Excel (.xlsx/.xls), or CSV — review every detected row before saving or exporting."
        maxWidth="max-w-5xl"
      >
        {metaLoading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
            Loading import configuration...
          </div>
        ) : (
          <div className="space-y-5">
            {/* Site & Work Order target selectors */}
            {user.role !== 'staff' && (needsLocation || needsContract || commitKind === 'document') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Site Location {needsLocation ? <span className="text-red-600">*</span> : '(Optional)'}
                  </label>
                  <select
                    value={selectedLocationId}
                    onChange={(e) => {
                      setSelectedLocationId(e.target.value);
                      setSelectedContractId('');
                    }}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25"
                  >
                    <option value="">Select Site Location</option>
                    {locations.map((loc) => (
                      <option key={loc.id} value={String(loc.id)}>
                        {loc.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Work Order / Contract {needsContract ? <span className="text-red-600">*</span> : '(Optional)'}
                  </label>
                  <select
                    value={selectedContractId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedContractId(val);
                      const found = contracts.find((c) => String(c.id) === val);
                      if (found) setSelectedLocationId(String(found.location_id));
                    }}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25"
                  >
                    <option value="">All / No Specific Work Order</option>
                    {filteredContracts.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.work_order_number} — {c.client_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* File selection box */}
            <div className="border-2 border-dashed border-slate-300 rounded-lg p-5 bg-slate-50/70">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-slate-900">
                    Choose PDF, JPG/PNG Photo, Excel (.xlsx / .xls), or CSV File
                  </div>
                  <p className="text-xs text-slate-500">
                    Excel &amp; CSV files are parsed directly; PDF &amp; JPG/PNG documents are auto-scanned into structured rows. Max 15 MB.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.csv"
                    onChange={(e) => handleFileSelected(e.target.files?.[0] || null)}
                    className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-800 hover:file:bg-slate-100"
                  />
                  {selectedFile && (
                    <div className="pt-1 text-xs text-emerald-700 font-medium">
                      Selected: {selectedFile.name} ({Math.max(1, Math.round(selectedFile.size / 1024))} KB)
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap sm:flex-col gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!selectedFile || extracting}
                    onClick={handleExtractFile}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {extracting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Scanning File...
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4" />
                        Scan &amp; Preview Data
                      </>
                    )}
                  </button>

                  {fields.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadTemplate}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      Download Sample Excel
                    </button>
                  )}
                </div>
              </div>

              {/* Direct Document Upload option for document modules */}
              {commitKind === 'document' && canCommitData && (
                <div className="mt-4 pt-4 border-t border-slate-200 space-y-3">
                  <div className="text-xs font-semibold text-slate-800">
                    Or Upload File Directly into {moduleLabel} Archive
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      placeholder="Document title / category"
                      className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      value={docRemarks}
                      onChange={(e) => setDocRemarks(e.target.value)}
                      placeholder="Optional remarks"
                      className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!selectedFile || uploadingDoc}
                    onClick={handleDirectDocumentUpload}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50"
                  >
                    {uploadingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileUp className="w-3.5 h-3.5" />}
                    Upload &amp; Save File to {moduleLabel}
                  </button>
                </div>
              )}
            </div>

            {modalError && (
              <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            {modalSuccess && (
              <div className="p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{modalSuccess}</span>
              </div>
            )}

            {strictInsertOnly && (
              <div className="p-3 rounded-md bg-blue-50/80 border border-blue-200 text-xs text-slate-800 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0B4EA2] shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-slate-900">Strict Existing Data Protection (INSERT-Only):</span>{' '}
                  Existing worker bank accounts, worker IDs, IFSC codes, verification statuses, uploaded documents, timestamps, and audit history are never modified, overwritten, or deleted during import. Branch names are auto-detected from valid 11-character IFSC codes.
                </div>
              </div>
            )}

            {previewSummary && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500 font-medium">Total Rows Detected</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">{previewSummary.total_rows}</div>
                </div>
                <div className="p-2.5 rounded-md bg-emerald-50 border border-emerald-200">
                  <div className="text-[11px] text-emerald-800 font-medium">New Valid Accounts</div>
                  <div className="text-lg font-bold text-emerald-900 tabular-nums mt-0.5">{previewSummary.new_valid}</div>
                </div>
                <div className="p-2.5 rounded-md bg-blue-50 border border-blue-200">
                  <div className="text-[11px] text-blue-800 font-medium">Existing Duplicates</div>
                  <div className="text-lg font-bold text-blue-900 tabular-nums mt-0.5">{previewSummary.existing_duplicates}</div>
                </div>
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200">
                  <div className="text-[11px] text-red-800 font-medium">Invalid / Incomplete</div>
                  <div className="text-lg font-bold text-red-900 tabular-nums mt-0.5">{previewSummary.invalid_rows}</div>
                </div>
                <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200">
                  <div className="text-[11px] text-amber-800 font-medium">Manual Review</div>
                  <div className="text-lg font-bold text-amber-900 tabular-nums mt-0.5">{previewSummary.manual_review}</div>
                </div>
              </div>
            )}

            {importResult && (
              <div className="p-3.5 rounded-lg bg-white border border-slate-300 space-y-3 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    Import Results Summary (INSERT-Only)
                  </div>
                  <span className="text-[11px] text-slate-500">
                    Processed {importResult.total_submitted} row(s) · Existing records preserved untouched
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div className="px-2.5 py-2 rounded bg-emerald-50 border border-emerald-200">
                    <div className="text-[11px] text-emerald-800">New Records Added</div>
                    <div className="text-base font-bold text-emerald-900 tabular-nums">{importResult.added_count}</div>
                  </div>
                  <div className="px-2.5 py-2 rounded bg-blue-50 border border-blue-200">
                    <div className="text-[11px] text-blue-800">Existing Skipped</div>
                    <div className="text-base font-bold text-blue-900 tabular-nums">{importResult.skipped_existing_count}</div>
                  </div>
                  <div className="px-2.5 py-2 rounded bg-amber-50 border border-amber-200">
                    <div className="text-[11px] text-amber-800">Manual Review</div>
                    <div className="text-base font-bold text-amber-900 tabular-nums">{importResult.manual_review_count}</div>
                  </div>
                  <div className="px-2.5 py-2 rounded bg-red-50 border border-red-200">
                    <div className="text-[11px] text-red-800">Invalid Rows</div>
                    <div className="text-base font-bold text-red-900 tabular-nums">{importResult.invalid_count}</div>
                  </div>
                  <div className="px-2.5 py-2 rounded bg-slate-100 border border-slate-300">
                    <div className="text-[11px] text-slate-700">Failed Rows</div>
                    <div className="text-base font-bold text-slate-900 tabular-nums">{importResult.failed_count}</div>
                  </div>
                </div>

                {(importResult.failed_rows.length > 0 ||
                  importResult.manual_review_rows.length > 0 ||
                  importResult.invalid_rows.length > 0 ||
                  importResult.skipped_rows.length > 0) && (
                  <div className="max-h-40 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100 text-[11px]">
                    {[
                      ...importResult.failed_rows,
                      ...importResult.manual_review_rows,
                      ...importResult.invalid_rows,
                      ...importResult.skipped_rows,
                    ].map((item, idx) => (
                      <div key={`${item.row_no}-${idx}`} className="px-2.5 py-1.5 flex items-start justify-between gap-2 bg-slate-50/50">
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-800">
                            Row #{item.row_no} ({item.worker_name || item.staff_code || 'Unknown'}):
                          </span>{' '}
                          <span className="text-slate-600">{item.reason}</span>
                        </div>
                        <span
                          className={`shrink-0 px-1.5 py-0.5 rounded font-semibold uppercase text-[10px] ${
                            item.status === 'FAILED'
                              ? 'bg-red-100 text-red-800'
                              : item.status === 'INVALID'
                              ? 'bg-red-50 text-red-700'
                              : item.status === 'MANUAL_REVIEW'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {item.status.replace('_', ' ')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {warnings.length > 0 && (
              <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                <div className="font-semibold">Review Notes:</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Preview & Edit Table */}
            {fields.length > 0 && (rows.length > 0 || sourceInfo) && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800">
                    Preview &amp; Edit Rows ({selectedRowCount} of {rows.length} ready to insert)
                    {sourceInfo && (
                      <span className="ml-2 font-normal text-slate-500">
                        Source: {sourceInfo.filename} ({sourceInfo.type.toUpperCase()})
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {moduleId === 'bank-accounts' && rows.length > 0 && (
                      <button
                        type="button"
                        disabled={revalidating}
                        onClick={() => void handleRevalidateBankPreview()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md disabled:opacity-50"
                      >
                        {revalidating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Re-Check &amp; Detect Branches
                      </button>
                    )}
                    {canCommitData && (
                      <button
                        type="button"
                        disabled={(moduleId !== 'bank-accounts' ? selectedRowCount === 0 : rows.length === 0) || committing}
                        onClick={handleCommitRows}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50 shadow-xs"
                      >
                        {committing ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            Saving...
                          </>
                        ) : (
                          <>
                            <Save className="w-3.5 h-3.5" />
                            {moduleId === 'bank-accounts'
                              ? `Save Valid New Accounts (${selectedRowCount})`
                              : `Save Imported Data (${selectedRowCount})`}
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={addBlankRow}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Row
                    </button>
                    {rows.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleExportExtracted('excel')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          Export Excel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportExtracted('pdf')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0B4EA2] bg-[#0B4EA2]/8 border border-[#0B4EA2]/20 hover:bg-[#0B4EA2]/15 rounded-md"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Export PDF
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[340px]">
                  <table className="min-w-full text-xs border-collapse">
                    <thead className="bg-slate-100 sticky top-0 z-10 border-b border-slate-200">
                      <tr>
                        <th className="px-2.5 py-2 text-left w-8">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={(e) => toggleAllRows(e.target.checked)}
                            aria-label="Select all eligible rows"
                          />
                        </th>
                        {fields.map((f) => (
                          <th key={f.key} className="px-2.5 py-2 text-left font-semibold text-slate-700 whitespace-nowrap">
                            {f.label}
                            {f.required && <span className="text-red-600 ml-0.5">*</span>}
                          </th>
                        ))}
                        <th className="px-2.5 py-2 text-left font-semibold text-slate-700 whitespace-nowrap">Match / Status</th>
                        <th className="px-2 py-2 w-8" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {rows.map((row) => {
                        const rowStatus = row._status;
                        const isProtectedNonInsertable =
                          moduleId === 'bank-accounts' && Boolean(rowStatus) && rowStatus !== 'NEW_VALID';
                        const rowBgClass =
                          rowStatus === 'MANUAL_REVIEW'
                            ? 'bg-amber-50/50'
                            : rowStatus === 'INVALID'
                            ? 'bg-red-50/40'
                            : rowStatus === 'EXISTING_DUPLICATE'
                            ? 'bg-blue-50/40'
                            : row._selected
                            ? 'bg-white'
                            : 'bg-slate-50/60 opacity-65';

                        return (
                          <tr key={row._rowId} className={rowBgClass}>
                            <td className="px-2.5 py-1.5 align-top">
                              <input
                                type="checkbox"
                                checked={Boolean(row._selected)}
                                disabled={isProtectedNonInsertable}
                                onChange={() => toggleRow(row._rowId)}
                                title={
                                  isProtectedNonInsertable
                                    ? 'Protected: only New Valid rows can be inserted. Fix row details and click Re-Check if needed.'
                                    : 'Include row in import'
                                }
                                aria-label="Select row"
                              />
                            </td>
                            {fields.map((f) => (
                              <td key={f.key} className="px-2 py-1.5 align-top min-w-[120px]">
                                <input
                                  type={f.type === 'number' ? 'text' : f.type === 'date' ? 'date' : 'text'}
                                  value={String(row[f.key] ?? '')}
                                  onChange={(e) => updateCell(row._rowId, f.key, e.target.value)}
                                  className={`w-full px-2 py-1 text-xs border border-slate-200 rounded focus:outline-none focus:border-[#0B4EA2] ${
                                    f.key === 'ifsc_code' || f.key === 'account_number' ? 'font-mono' : ''
                                  }`}
                                />
                                {moduleId === 'bank-accounts' && f.key === 'branch_name' && row._branch_auto_detected && (
                                  <div className="text-[10px] text-emerald-700 mt-0.5">Auto-detected from IFSC</div>
                                )}
                              </td>
                            ))}
                            <td className="px-2.5 py-1.5 align-top text-[11px] min-w-[210px]">
                              {rowStatus ? (
                                <div className="space-y-1">
                                  <span
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                      rowStatus === 'NEW_VALID'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : rowStatus === 'EXISTING_DUPLICATE'
                                        ? 'bg-blue-100 text-blue-800'
                                        : rowStatus === 'MANUAL_REVIEW'
                                        ? 'bg-amber-100 text-amber-900'
                                        : 'bg-red-100 text-red-800'
                                    }`}
                                  >
                                    {rowStatus === 'MANUAL_REVIEW' && <AlertTriangle className="w-3 h-3" />}
                                    {row._status_label || rowStatus}
                                  </span>
                                  <div className="text-slate-600 leading-snug">{row._reason || row._note || ''}</div>
                                </div>
                              ) : (
                                <span className="text-slate-500">{row._note || 'Ready'}</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 align-top">
                              <button
                                type="button"
                                onClick={() => removeRow(row._rowId)}
                                className="p-1 text-slate-400 hover:text-red-600 rounded"
                                aria-label="Remove row"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Sticky Action Footer */}
                <div className="sticky bottom-0 bg-white flex flex-wrap items-center justify-between gap-3 pt-3 pb-1 border-t border-slate-200">
                  <div className="text-[11px] text-slate-500">
                    {canCommitData
                      ? moduleId === 'bank-accounts'
                        ? 'Strict INSERT-only mode: only New Valid accounts are added. Existing duplicates, manual review conflicts, and invalid rows are safely skipped.'
                        : 'Only checked rows will be saved to the database. Existing records are never deleted or overwritten.'
                      : 'Sign in as Admin or authorized Manager to save imported rows.'}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setImportOpen(false)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      Close
                    </button>
                    {canCommitData && (
                      <button
                        type="button"
                        disabled={(moduleId !== 'bank-accounts' ? selectedRowCount === 0 : rows.length === 0) || committing}
                        onClick={handleCommitRows}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50 shadow-xs"
                      >
                        {committing ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Saving Imported Data...
                          </>
                        ) : (
                          <>
                            <Save className="w-4 h-4" />
                            {moduleId === 'bank-accounts'
                              ? `Save Valid New Accounts (${selectedRowCount})`
                              : `Save Imported Data (${selectedRowCount})`}
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
