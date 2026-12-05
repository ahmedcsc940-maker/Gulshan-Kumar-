import React, { useEffect, useState } from 'react';
import {
  Archive,
  RotateCcw,
  Eye,
  Download,
  RefreshCw,
  Search,
  History,
  DatabaseBackup,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, getRoleLabel } from '../lib/api';
import { exportStructuredReport, formatBytes, TODAY_ISO } from '../lib/exportUtils';
import {
  EmptyState,
  InlineAlert,
  inputCls,
  Modal,
  primaryBtnCls,
  ReportExportMenu,
  secondaryBtnCls,
  SectionHeader,
  StatCell,
  StatusText,
} from './ui';

interface ArchivedFileRow {
  id: string;
  original_name: string;
  mime_type?: string;
  module: string;
  size_bytes: number;
  uploaded_at: string;
  deleted_at: string;
  delete_reason: string;
  uploaded_by_name: string | null;
  uploaded_by_role?: string | null;
  deleted_by_name: string | null;
  deleted_by_role?: string | null;
  deleted_by_email?: string | null;
  location_name: string | null;
  worker_name?: string | null;
  worker_staff_code?: string | null;
}

interface DeletionLogRow {
  id: number;
  user_id: number | null;
  user_name: string;
  user_role: string;
  action: 'FILE_SOFT_DELETED' | 'FILE_RECOVERED';
  module: string;
  entity_id: string;
  details: string;
  created_at: string;
}

interface DeletedRecordRow {
  entity: string;
  entity_label: string;
  id: number;
  title: string;
  subtitle: string;
  location_name: string | null;
  deleted_by_name: string | null;
  deleted_by_role: string | null;
  deleted_at: string | null;
  delete_reason: string;
}

const MODULE_LABELS: Record<string, string> = {
  hr_document: 'HR Document',
  worker_document: 'Worker KYC Document',
  measurement: 'Measurement Excel',
  receipt: 'Expense Receipt',
  bank_statement: 'Bank Statement',
  ra_bill: 'RA Bill Attachment',
  registration_doc: 'Worker Registration Doc',
  ration_file: 'Ration File',
};

function formatModuleLabel(mod: string): string {
  return MODULE_LABELS[mod] || mod.replace(/_/g, ' ');
}

export function ArchivedFilesModule() {
  const [deletedFiles, setDeletedFiles] = useState<ArchivedFileRow[]>([]);
  const [deletedRecords, setDeletedRecords] = useState<DeletedRecordRow[]>([]);
  const [deletionLogs, setDeletionLogs] = useState<DeletionLogRow[]>([]);
  const [tab, setTab] = useState<'records' | 'archived' | 'logs'>('records');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [entityFilter, setEntityFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<ArchivedFileRow | null>(null);
  const [restoreRecordTarget, setRestoreRecordTarget] = useState<DeletedRecordRow | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadArchived() {
    setLoading(true);
    try {
      const [fileRes, recRes] = await Promise.all([
        apiFetch<{
          deletedFiles: ArchivedFileRow[];
          deletionLogs: DeletionLogRow[];
        }>('/api/admin/deleted-files'),
        apiFetch<{
          deletedRecords: DeletedRecordRow[];
        }>('/api/admin/deleted-records'),
      ]);
      setDeletedFiles(fileRes.deletedFiles || []);
      setDeletionLogs(fileRes.deletionLogs || []);
      setDeletedRecords(recRes.deletedRecords || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load archived records and files');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadArchived();
  }, []);

  async function confirmRestoreFile() {
    if (!restoreTarget) return;
    setRestoring(true);
    setError('');
    try {
      await apiFetch(`/api/admin/files/${encodeURIComponent(restoreTarget.id)}/recover`, {
        method: 'POST',
      });
      setSuccess(
        `Restored "${restoreTarget.original_name}" back to active ${formatModuleLabel(restoreTarget.module)} records.`
      );
      setRestoreTarget(null);
      await loadArchived();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to restore archived file');
    } finally {
      setRestoring(false);
    }
  }

  async function confirmRestoreRecord() {
    if (!restoreRecordTarget) return;
    setRestoring(true);
    setError('');
    try {
      await apiFetch(
        `/api/admin/deleted-records/${encodeURIComponent(restoreRecordTarget.entity)}/${restoreRecordTarget.id}/restore`,
        { method: 'POST' }
      );
      setSuccess(
        `Restored ${restoreRecordTarget.entity_label} "${restoreRecordTarget.title}" back to active business records.`
      );
      setRestoreRecordTarget(null);
      await loadArchived();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to restore business record');
    } finally {
      setRestoring(false);
    }
  }

  const normalizedQuery = search.trim().toLowerCase();

  const filteredRecords = deletedRecords.filter((r) => {
    if (entityFilter !== 'all' && r.entity !== entityFilter) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      r.entity_label,
      r.title,
      r.subtitle,
      r.location_name || '',
      r.deleted_by_name || '',
      r.delete_reason || '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const filteredFiles = deletedFiles.filter((f) => {
    if (moduleFilter !== 'all' && f.module !== moduleFilter) return false;
    if (!normalizedQuery) return true;
    const haystack = [
      f.original_name,
      f.module,
      formatModuleLabel(f.module),
      f.location_name || '',
      f.worker_name || '',
      f.deleted_by_name || '',
      f.deleted_by_email || '',
      f.delete_reason || '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const filteredLogs = deletionLogs.filter((l) => {
    if (!normalizedQuery) return true;
    const haystack = [l.user_name, l.user_role, l.action, l.details, l.entity_id, l.created_at]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });

  const totalArchivedBytes = deletedFiles.reduce((s, f) => s + (f.size_bytes || 0), 0);
  const restoreEventCount = deletionLogs.filter((l) => l.action === 'FILE_RECOVERED').length;
  const availableModules = Array.from(new Set(deletedFiles.map((f) => f.module)));
  const availableEntities = Array.from(
    new Map(deletedRecords.map((r) => [r.entity, r.entity_label])).entries()
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Archived Files & Deleted Records Recovery"
        subtitle="Admin-only recovery vault for restoring soft-deleted business records (Locations, Contracts, Workers, Painting, Scaffolding, Materials, Expenses, RA Bills) and archived documents without permanent data loss."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ReportExportMenu
              label="Export Report"
              reportLabel={
                tab === 'records'
                  ? 'Deleted Business Records Vault'
                  : tab === 'archived'
                  ? 'Archived Files Vault'
                  : 'Deletion & Restore Audit Log'
              }
              onExport={(format) => {
                if (tab === 'records') {
                  return exportStructuredReport({
                    format,
                    filenameBase: `deleted-records-${TODAY_ISO()}`,
                    sheetName: 'Deleted Records',
                    title: 'Soft-Deleted Business Records Recovery Report',
                    subtitle: 'Recoverable archived business records with deletion attribution and reasons',
                    columns: [
                      'Record Type',
                      'ID',
                      'Title',
                      'Summary',
                      'Location',
                      'Deleted By',
                      'Role',
                      'Deleted At',
                      'Reason',
                    ],
                    rows: filteredRecords.map((r) => [
                      r.entity_label,
                      r.id,
                      r.title,
                      r.subtitle,
                      r.location_name || '',
                      r.deleted_by_name || '',
                      r.deleted_by_role ? getRoleLabel(r.deleted_by_role) : '',
                      r.deleted_at || '',
                      r.delete_reason || '',
                    ]),
                  });
                }
                if (tab === 'archived') {
                  return exportStructuredReport({
                    format,
                    filenameBase: `archived-files-${TODAY_ISO()}`,
                    sheetName: 'Archived Files',
                    title: 'Archived Files & Soft-Deleted Documents Report',
                    subtitle: 'Admin vault records with deletion attribution and reasons',
                    columns: [
                      'Filename',
                      'Module',
                      'Location',
                      'Worker',
                      'Size (Bytes)',
                      'Uploaded By',
                      'Uploaded At',
                      'Deleted By',
                      'Deleter Role',
                      'Deleted At',
                      'Deletion Reason',
                    ],
                    rows: filteredFiles.map((f) => [
                      f.original_name,
                      formatModuleLabel(f.module),
                      f.location_name || '',
                      f.worker_name ? `${f.worker_name} (${f.worker_staff_code || ''})` : '',
                      f.size_bytes,
                      f.uploaded_by_name || '',
                      f.uploaded_at,
                      f.deleted_by_name || '',
                      f.deleted_by_role ? getRoleLabel(f.deleted_by_role) : '',
                      f.deleted_at,
                      f.delete_reason,
                    ]),
                    pdfColumns: ['Filename', 'Module', 'Location', 'Size', 'Deleted By', 'Deleted At', 'Reason'],
                    pdfRows: filteredFiles.map((f) => [
                      f.original_name,
                      formatModuleLabel(f.module),
                      f.location_name || '—',
                      formatBytes(f.size_bytes),
                      f.deleted_by_name || '—',
                      f.deleted_at,
                      f.delete_reason,
                    ]),
                  });
                }
                return exportStructuredReport({
                  format,
                  filenameBase: `file-deletion-logs-${TODAY_ISO()}`,
                  sheetName: 'Deletion & Restore Logs',
                  title: 'Document Deletion & Recovery Audit Log',
                  subtitle: 'Chronological audit trail of soft-deletions and restorations',
                  columns: ['Timestamp', 'Action', 'Performed By', 'Role', 'File ID', 'Details'],
                  rows: filteredLogs.map((l) => [
                    l.created_at,
                    l.action === 'FILE_RECOVERED' ? 'Restored' : 'Soft-Deleted',
                    l.user_name,
                    getRoleLabel(l.user_role),
                    l.entity_id,
                    l.details,
                  ]),
                });
              }}
            />
            <button type="button" onClick={loadArchived} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCell
          label="Recoverable Business Records"
          value={deletedRecords.length}
          tone={deletedRecords.length > 0 ? 'warning' : 'default'}
        />
        <StatCell
          label="Archived Documents"
          value={deletedFiles.length}
          tone={deletedFiles.length > 0 ? 'warning' : 'default'}
        />
        <StatCell label="Archived Storage Size" value={formatBytes(totalArchivedBytes)} />
        <StatCell label="File Restorations Logged" value={restoreEventCount} tone="positive" />
      </div>

      {/* Tabs + Search/Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md w-fit">
          <button
            type="button"
            onClick={() => setTab('records')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'records' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <DatabaseBackup className="w-3.5 h-3.5" />
            Deleted Business Records ({deletedRecords.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('archived')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'archived' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            Archived Documents ({deletedFiles.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('logs')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              tab === 'logs' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            File Logs ({deletionLogs.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tab === 'records' && (
            <select
              value={entityFilter}
              onChange={(e) => setEntityFilter(e.target.value)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
            >
              <option value="all">All Record Types</option>
              {availableEntities.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {tab === 'archived' && (
            <select
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value)}
              className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md"
            >
              <option value="all">All Document Modules</option>
              {availableModules.map((m) => (
                <option key={m} value={m}>
                  {formatModuleLabel(m)}
                </option>
              ))}
            </select>
          )}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, user, site, or reason..."
              className={`${inputCls} pl-8 py-1.5 w-64`}
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading recovery vault...</div>
      ) : tab === 'records' ? (
        filteredRecords.length === 0 ? (
          <EmptyState
            title={
              deletedRecords.length === 0
                ? 'No soft-deleted business records right now'
                : 'No deleted records match your filter'
            }
            description={
              deletedRecords.length === 0
                ? 'All deletes across Locations, Contracts, Workers, Painting, Scaffolding, Materials, Expenses, and RA Bills use safe soft-deletion. Any archived record appears here for instant Admin restoration.'
                : 'Clear your search query or record type filter to see all recoverable records.'
            }
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Record Type &amp; ID</th>
                  <th className="py-3 px-4">Record Details</th>
                  <th className="py-3 px-4">Site Location</th>
                  <th className="py-3 px-4">Deleted By &amp; Timestamp</th>
                  <th className="py-3 px-4">Reason</th>
                  <th className="py-3 px-4 text-right">Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredRecords.map((r) => (
                  <tr key={`${r.entity}-${r.id}`} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-medium text-[#0B4EA2]">{r.entity_label}</div>
                      <div className="text-xs font-mono text-slate-500">ID #{r.id}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{r.title}</div>
                      {r.subtitle && <div className="text-xs text-slate-500 mt-0.5">{r.subtitle}</div>}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">{r.location_name || 'Company General'}</td>
                    <td className="py-3 px-4 text-xs">
                      <div className="font-medium text-slate-900">
                        {r.deleted_by_name || 'Unknown'}{' '}
                        {r.deleted_by_role && (
                          <span className="text-slate-500 font-normal">({getRoleLabel(r.deleted_by_role)})</span>
                        )}
                      </div>
                      <div className="font-mono text-slate-500 mt-0.5">{r.deleted_at || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 max-w-xs">
                      {r.delete_reason || <span className="text-slate-400">No reason recorded</span>}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setRestoreRecordTarget(r)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restore
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'archived' ? (
        filteredFiles.length === 0 ? (
          <EmptyState
            title={deletedFiles.length === 0 ? 'No archived documents right now' : 'No archived documents match your filter'}
            description={
              deletedFiles.length === 0
                ? 'When an Admin or authorized uploader soft-deletes an HR document, worker KYC file, or measurement sheet, it will appear here for inspection and one-click restoration.'
                : 'Clear your search query or document module filter to see all archived files.'
            }
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Document &amp; Module</th>
                  <th className="py-3 px-4">Site / Worker Context</th>
                  <th className="py-3 px-4">Uploaded By</th>
                  <th className="py-3 px-4">Deleted By &amp; Timestamp</th>
                  <th className="py-3 px-4">Deletion Reason</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredFiles.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{f.original_name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {formatModuleLabel(f.module)} · <span className="font-mono">{formatBytes(f.size_bytes)}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      <div>{f.location_name || 'Company General'}</div>
                      {f.worker_name && (
                        <div className="text-slate-500">
                          {f.worker_name}{' '}
                          {f.worker_staff_code && <span className="font-mono">({f.worker_staff_code})</span>}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <div>{f.uploaded_by_name || '—'}</div>
                      <div className="font-mono text-slate-400">{f.uploaded_at?.slice(0, 16) || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <div className="font-medium text-slate-900">
                        {f.deleted_by_name || 'Unknown'}{' '}
                        {f.deleted_by_role && (
                          <span className="text-slate-500 font-normal">({getRoleLabel(f.deleted_by_role)})</span>
                        )}
                      </div>
                      <div className="font-mono text-slate-500 mt-0.5">{f.deleted_at || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700 max-w-xs">
                      {f.delete_reason || <span className="text-slate-400">No reason recorded</span>}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() =>
                          downloadPrivateFile(f.id, f.original_name, 'view', true).catch((err) => setError(err.message))
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                        title="Preview Archived Document"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadPrivateFile(f.id, f.original_name, 'download', true).catch((err) =>
                            setError(err.message)
                          )
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B4EA2] hover:underline"
                        title="Download Archived Document"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                      <button
                        type="button"
                        onClick={() => setRestoreTarget(f)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Restore
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : filteredLogs.length === 0 ? (
        <EmptyState
          title="No file deletion or restoration logs yet"
          description="Every soft-delete and Admin restoration event is permanently logged here with the actor's name, role, timestamp, and reason."
        />
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Event</th>
                <th className="py-3 px-4">Performed By</th>
                <th className="py-3 px-4">File ID</th>
                <th className="py-3 px-4">Details &amp; Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredLogs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50/80">
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{l.created_at}</td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <StatusText status={l.action === 'FILE_RECOVERED' ? 'Verified' : 'Rejected'} />
                    <span className="ml-1.5 font-medium text-slate-700">
                      {l.action === 'FILE_RECOVERED' ? 'Restored' : 'Soft-Deleted'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                    {l.user_name}{' '}
                    <span className="text-slate-500 font-normal">({getRoleLabel(l.user_role)})</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                    {l.entity_id ? `${l.entity_id.slice(0, 8)}...` : '—'}
                  </td>
                  <td className="py-2.5 px-4 text-slate-700">{l.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Restore Archived File Confirmation Modal */}
      <Modal
        open={Boolean(restoreTarget)}
        title="Restore Archived Document"
        onClose={() => setRestoreTarget(null)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Restore <span className="font-semibold text-slate-900">{restoreTarget?.original_name}</span> back into active{' '}
            <span className="font-medium">{restoreTarget ? formatModuleLabel(restoreTarget.module) : ''}</span> records?
          </p>
          {restoreTarget && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1 text-slate-600">
              <div>
                <span className="font-medium text-slate-700">Deleted by:</span>{' '}
                {restoreTarget.deleted_by_name || 'Unknown'} on{' '}
                <span className="font-mono">{restoreTarget.deleted_at}</span>
              </div>
              <div>
                <span className="font-medium text-slate-700">Original reason:</span>{' '}
                {restoreTarget.delete_reason || 'None'}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRestoreTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={restoring}
              onClick={confirmRestoreFile}
              className={primaryBtnCls}
            >
              <RotateCcw className="w-4 h-4" />
              {restoring ? 'Restoring...' : 'Confirm Restore'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Restore Soft-Deleted Business Record Confirmation Modal */}
      <Modal
        open={Boolean(restoreRecordTarget)}
        title="Restore Deleted Business Record"
        onClose={() => setRestoreRecordTarget(null)}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Restore <span className="font-semibold text-slate-900">{restoreRecordTarget?.entity_label}</span>{' '}
            <span className="font-semibold text-slate-900">&ldquo;{restoreRecordTarget?.title}&rdquo;</span> (ID #
            {restoreRecordTarget?.id}) back to active business records?
          </p>
          {restoreRecordTarget && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1 text-slate-600">
              <div>
                <span className="font-medium text-slate-700">Summary:</span> {restoreRecordTarget.subtitle || '—'}
              </div>
              <div>
                <span className="font-medium text-slate-700">Archived by:</span>{' '}
                {restoreRecordTarget.deleted_by_name || 'Unknown'} on{' '}
                <span className="font-mono">{restoreRecordTarget.deleted_at || '—'}</span>
              </div>
              <div>
                <span className="font-medium text-slate-700">Reason:</span>{' '}
                {restoreRecordTarget.delete_reason || 'None recorded'}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRestoreRecordTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={restoring}
              onClick={confirmRestoreRecord}
              className={primaryBtnCls}
            >
              <RotateCcw className="w-4 h-4" />
              {restoring ? 'Restoring...' : 'Confirm Restore'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

