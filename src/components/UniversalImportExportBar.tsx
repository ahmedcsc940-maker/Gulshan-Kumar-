import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Image as ImageIcon,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import { exportStructuredReport, type ExportFormat } from '../lib/exportUtils';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import { Modal, ReportExportMenu } from './ui';

interface UniversalFieldMeta {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date';
  required: boolean;
}

interface UniversalModuleMeta {
  ok: boolean;
  module_id: string;
  module_label: string;
  can_commit: boolean;
  commit_kind: 'table' | 'document' | 'preview_only';
  needs_location: boolean;
  needs_contract: boolean;
  fields: UniversalFieldMeta[];
  accepted_formats: string[];
}

interface ExtractedRow {
  _rowId: string;
  _selected: boolean;
  _note?: string;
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
  needs_location: boolean;
  needs_contract: boolean;
  fields: UniversalFieldMeta[];
  rows: ExtractedRow[];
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

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset error banner when switching sidebar modules
  useEffect(() => {
    setExportError(null);
    setImportOpen(false);
  }, [moduleId]);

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

  async function handleExtractFile() {
    if (!selectedFile) {
      setModalError('Please choose a PDF, JPG/PNG image, Excel (.xlsx/.xls), or CSV file first.');
      return;
    }
    setExtracting(true);
    setModalError(null);
    setModalSuccess(null);
    setWarnings([]);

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
      setRows(Array.isArray(res.rows) ? res.rows : []);
      setWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      setSourceInfo({ type: res.source_type, filename: res.filename });
      if (!res.rows || res.rows.length === 0) {
        setModalError('No tabular rows were detected in this file. You can add rows manually below or try another file.');
      }
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to read file.');
    } finally {
      setExtracting(false);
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
    const selected = rows.filter((r) => r._selected);
    if (selected.length === 0) {
      setModalError('Select at least one row before saving.');
      return;
    }
    if (meta?.needs_location && !selectedLocationId) {
      setModalError('Please select a Site Location before importing.');
      return;
    }

    setCommitting(true);
    setModalError(null);
    setModalSuccess(null);

    try {
      const cleanedRows = selected.map((r) => {
        const copy: Record<string, unknown> = {};
        for (const f of fields) {
          copy[f.key] = r[f.key] ?? '';
        }
        return copy;
      });

      const res = await apiFetch<{ ok: boolean; inserted: number; skipped: number; errors: string[] }>(
        '/api/universal-io/commit',
        {
          method: 'POST',
          body: {
            module_id: moduleId,
            location_id: selectedLocationId ? Number(selectedLocationId) : null,
            contract_id: selectedContractId ? Number(selectedContractId) : null,
            confirm_import: true,
            rows: cleanedRows,
          },
          skipActiveWorkOrder: true,
        }
      );

      if (res.errors && res.errors.length > 0) {
        setWarnings(res.errors);
      }
      setModalSuccess(
        `Saved ${res.inserted} record(s) into ${moduleLabel}${res.skipped > 0 ? ` (${res.skipped} duplicate/skipped)` : ''}.`
      );
      if (res.inserted > 0) {
        onImported();
      }
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save imported records.');
    } finally {
      setCommitting(false);
    }
  }

  async function handleExportExtracted(format: ExportFormat) {
    const activeRows = rows.filter((r) => r._selected);
    const targetRows = activeRows.length > 0 ? activeRows : rows;
    if (targetRows.length === 0 || fields.length === 0) return;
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
    setRows((prev) => prev.map((r) => (r._rowId === rowId ? { ...r, [key]: value } : r)));
  }

  function toggleRow(rowId: string) {
    setRows((prev) => prev.map((r) => (r._rowId === rowId ? { ...r, _selected: !r._selected } : r)));
  }

  function toggleAllRows(checked: boolean) {
    setRows((prev) => prev.map((r) => ({ ...r, _selected: checked })));
  }

  function addBlankRow() {
    const blank: ExtractedRow = {
      _rowId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      _selected: true,
    };
    for (const f of fields) {
      blank[f.key] = f.type === 'date' ? new Date().toISOString().slice(0, 10) : '';
    }
    setRows((prev) => [...prev, blank]);
  }

  function removeRow(rowId: string) {
    setRows((prev) => prev.filter((r) => r._rowId !== rowId));
  }

  const allSelected = rows.length > 0 && selectedRowCount === rows.length;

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
            {user.role !== 'staff' && (meta?.needs_location || meta?.needs_contract || meta?.commit_kind === 'document') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Site Location {meta?.needs_location ? <span className="text-red-600">*</span> : '(Optional)'}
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
                    Work Order / Contract {meta?.needs_contract ? <span className="text-red-600">*</span> : '(Optional)'}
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
              {meta?.commit_kind === 'document' && meta.can_commit && (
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
                    Preview &amp; Edit Rows ({selectedRowCount} of {rows.length} selected)
                    {sourceInfo && (
                      <span className="ml-2 font-normal text-slate-500">
                        Source: {sourceInfo.filename} ({sourceInfo.type.toUpperCase()})
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={addBlankRow}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Row
                    </button>
                    {rows.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleExportExtracted('excel')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          Export Excel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportExtracted('pdf')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0B4EA2] bg-[#0B4EA2]/8 border border-[#0B4EA2]/20 hover:bg-[#0B4EA2]/15 rounded-md"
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
                            aria-label="Select all rows"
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
                      {rows.map((row) => (
                        <tr key={row._rowId} className={row._selected ? 'bg-white' : 'bg-slate-50/60 opacity-60'}>
                          <td className="px-2.5 py-1.5 align-top">
                            <input
                              type="checkbox"
                              checked={Boolean(row._selected)}
                              onChange={() => toggleRow(row._rowId)}
                              aria-label="Select row"
                            />
                          </td>
                          {fields.map((f) => (
                            <td key={f.key} className="px-2 py-1.5 align-top min-w-[120px]">
                              <input
                                type={f.type === 'number' ? 'text' : f.type === 'date' ? 'date' : 'text'}
                                value={String(row[f.key] ?? '')}
                                onChange={(e) => updateCell(row._rowId, f.key, e.target.value)}
                                className="w-full px-2 py-1 text-xs border border-slate-200 rounded focus:outline-none focus:border-[#0B4EA2]"
                              />
                            </td>
                          ))}
                          <td className="px-2.5 py-1.5 align-top text-[11px] text-slate-500 min-w-[160px]">
                            {row._note || 'Ready'}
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
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                  <div className="text-[11px] text-slate-500">
                    {meta?.can_commit && meta.commit_kind === 'table'
                      ? 'Only checked rows will be saved. Existing records are never deleted or overwritten.'
                      : 'This module supports previewing & exporting extracted PDF/JPG/Excel data directly.'}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setImportOpen(false)}
                      className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      Close
                    </button>
                    {meta?.can_commit && meta.commit_kind === 'table' && (
                      <button
                        type="button"
                        disabled={selectedRowCount === 0 || committing}
                        onClick={handleCommitRows}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md disabled:opacity-50"
                      >
                        {committing ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Saving...
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            Import Selected ({selectedRowCount}) into {moduleLabel}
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
