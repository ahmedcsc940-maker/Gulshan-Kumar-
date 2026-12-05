import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Grid2x2,
  Home,
  Image as ImageIcon,
  List,
  MoveRight,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, downloadPrivateFile, getAuthToken } from '../lib/api';
import { notifyMutationConfirmed } from '../lib/cloudSync';
import {
  EmptyState,
  InlineAlert,
  Modal,
  SectionHeader,
  StatCell,
  dangerBtnCls,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

interface FolderRecord {
  id: number;
  name: string;
  parent_id: number | null;
  description: string;
  is_default: number;
  created_at: string;
  updated_at: string;
  created_by_name?: string;
  direct_file_count: number;
  subfolder_count: number;
}

interface FolderFileRecord {
  id: number;
  folder_id: number;
  folder_name?: string;
  file_id: string;
  display_name: string;
  file_ext: string;
  mime_type: string;
  size_bytes: number;
  tags: string;
  notes: string;
  created_at: string;
  updated_at: string;
  uploaded_by_name?: string;
  uploaded_by_role?: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileIcon(ext: string) {
  const e = (ext || '').toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(e)) return <ImageIcon className="w-4 h-4 text-emerald-700" />;
  if (['.xls', '.xlsx', '.csv'].includes(e)) return <FileSpreadsheet className="w-4 h-4 text-emerald-800" />;
  if (e === '.pdf') return <FileText className="w-4 h-4 text-[#D32F2F]" />;
  return <FileText className="w-4 h-4 text-[#0B4EA2]" />;
}

function isPreviewable(ext: string): boolean {
  return ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.txt'].includes((ext || '').toLowerCase());
}

export function DocumentFolderManagerModule() {
  const [allFolders, setAllFolders] = useState<FolderRecord[]>([]);
  const [recentFiles, setRecentFiles] = useState<FolderFileRecord[]>([]);
  const [stats, setStats] = useState({ total_folders: 0, total_files: 0, total_bytes: 0 });
  const [currentFolderId, setCurrentFolderId] = useState<number | null>(null);
  const [currentFolder, setCurrentFolder] = useState<FolderRecord | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: number; name: string }>>([]);
  const [subfolders, setSubfolders] = useState<FolderRecord[]>([]);
  const [files, setFiles] = useState<FolderFileRecord[]>([]);

  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [activeTab, setActiveTab] = useState<'browser' | 'recent'>('browser');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Search filters
  const [searchText, setSearchText] = useState('');
  const [fileTypeFilter, setFileTypeFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchResults, setSearchResults] = useState<{ folders: FolderRecord[]; files: FolderFileRecord[] } | null>(null);
  const [searching, setSearching] = useState(false);

  // Drag & drop + multi-file upload with progress & retry
  const [dragOver, setDragOver] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [failedUpload, setFailedUpload] = useState<{ folderId: number; files: File[]; error: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Quick Upload Modal (usable from root folder view)
  const [quickUploadOpen, setQuickUploadOpen] = useState(false);
  const [quickUploadFolderId, setQuickUploadFolderId] = useState<number>(0);
  const [quickUploadFiles, setQuickUploadFiles] = useState<File[]>([]);

  // In-app Preview Modal (works inside iframes without window.open)
  const [previewDoc, setPreviewDoc] = useState<{
    file: FolderFileRecord;
    blobUrl: string | null;
    textContent: string | null;
    loading: boolean;
    error: string;
  } | null>(null);

  // Modals + modal-scoped error banner
  const [modalError, setModalError] = useState('');
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderDesc, setNewFolderDesc] = useState('');

  const [renameFolderTarget, setRenameFolderTarget] = useState<FolderRecord | null>(null);
  const [renameFolderName, setRenameFolderName] = useState('');
  const [renameFolderDesc, setRenameFolderDesc] = useState('');

  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{
    folder: FolderRecord;
    requiresConfirmation?: boolean;
    fileCount?: number;
    subfolderCount?: number;
  } | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const [editFileTarget, setEditFileTarget] = useState<FolderFileRecord | null>(null);
  const [editFileName, setEditFileName] = useState('');
  const [editFileFolderId, setEditFileFolderId] = useState<number>(0);
  const [editFileTags, setEditFileTags] = useState('');
  const [editFileNotes, setEditFileNotes] = useState('');

  const [deleteFileTarget, setDeleteFileTarget] = useState<FolderFileRecord | null>(null);
  const [deleteFileReason, setDeleteFileReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadOverview() {
    const res = await apiFetch<{
      folders: FolderRecord[];
      recent_files: FolderFileRecord[];
      stats: { total_folders: number; total_files: number; total_bytes: number };
    }>('/api/document-folders/overview');
    setAllFolders(res.folders || []);
    setRecentFiles(res.recent_files || []);
    setStats(res.stats || { total_folders: 0, total_files: 0, total_bytes: 0 });
  }

  async function loadFolder(folderId: number | null) {
    setLoading(true);
    setError('');
    try {
      const qs = folderId === null ? '' : `?parent_id=${folderId}`;
      const [browse] = await Promise.all([
        apiFetch<{
          current_folder: FolderRecord | null;
          breadcrumbs: Array<{ id: number; name: string }>;
          subfolders: FolderRecord[];
          files: FolderFileRecord[];
        }>(`/api/document-folders${qs}`),
        loadOverview(),
      ]);
      setCurrentFolder(browse.current_folder);
      setBreadcrumbs(browse.breadcrumbs || []);
      setSubfolders(browse.subfolders || []);
      setFiles(browse.files || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Document & Folder Manager');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadFolder(currentFolderId);
  }, [currentFolderId]);

  const isSearchActive = Boolean(searchText.trim() || fileTypeFilter !== 'all' || dateFrom || dateTo);

  async function runSearch(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!isSearchActive) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (searchText.trim()) params.set('q', searchText.trim());
      if (fileTypeFilter !== 'all') params.set('file_type', fileTypeFilter);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      const res = await apiFetch<{ folders: FolderRecord[]; files: FolderFileRecord[] }>(
        `/api/document-folders/search?${params.toString()}`
      );
      setSearchResults(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  }

  function clearSearch() {
    setSearchText('');
    setFileTypeFilter('all');
    setDateFrom('');
    setDateTo('');
    setSearchResults(null);
  }

  function closePreview() {
    setPreviewDoc((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
  }

  async function openInAppPreview(f: FolderFileRecord) {
    closePreview();
    setPreviewDoc({ file: f, blobUrl: null, textContent: null, loading: true, error: '' });
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/files/${encodeURIComponent(f.file_id)}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: 'Preview failed' }));
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const ext = (f.file_ext || '').toLowerCase();
      if (ext === '.txt' || ext === '.csv') {
        const text = await blob.text();
        setPreviewDoc({ file: f, blobUrl: null, textContent: text.slice(0, 120_000), loading: false, error: '' });
      } else {
        const url = URL.createObjectURL(blob);
        setPreviewDoc({ file: f, blobUrl: url, textContent: null, loading: false, error: '' });
      }
    } catch (err: unknown) {
      setPreviewDoc({
        file: f,
        blobUrl: null,
        textContent: null,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to preview document',
      });
    }
  }

  async function safeDownload(f: FolderFileRecord) {
    try {
      await downloadPrivateFile(f.file_id, f.display_name, 'download');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to download document');
    }
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setModalError('');
    try {
      await apiFetch('/api/document-folders', {
        method: 'POST',
        body: {
          name: newFolderName.trim(),
          description: newFolderDesc.trim(),
          parent_id: currentFolderId,
        },
      });
      setCreateFolderOpen(false);
      setNewFolderName('');
      setNewFolderDesc('');
      setSuccess('Folder created successfully.');
      await loadFolder(currentFolderId);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to create folder');
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!renameFolderTarget) return;
    setBusy(true);
    setModalError('');
    try {
      await apiFetch(`/api/document-folders/${renameFolderTarget.id}`, {
        method: 'PATCH',
        body: {
          name: renameFolderName.trim(),
          description: renameFolderDesc.trim(),
        },
      });
      setRenameFolderTarget(null);
      setSuccess('Folder renamed successfully.');
      await loadFolder(currentFolderId);
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to rename folder');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteFolder(confirmNonEmpty: boolean) {
    if (!deleteFolderTarget) return;
    setBusy(true);
    setModalError('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/document-folders/${deleteFolderTarget.folder.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          confirm_non_empty: confirmNonEmpty,
          reason: deleteReason.trim(),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.requires_confirmation) {
        setDeleteFolderTarget({
          folder: deleteFolderTarget.folder,
          requiresConfirmation: true,
          fileCount: Number(data.file_count || 0),
          subfolderCount: Number(data.subfolder_count || 0),
        });
        setBusy(false);
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete folder');
      }
      notifyMutationConfirmed('/api/document-folders');
      const deletedId = deleteFolderTarget.folder.id;
      setDeleteFolderTarget(null);
      setDeleteReason('');
      setSuccess('Folder removed and archived safely.');
      if (currentFolderId === deletedId) {
        setCurrentFolderId(null);
      } else {
        await loadFolder(currentFolderId);
      }
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to delete folder');
    } finally {
      setBusy(false);
    }
  }

  function uploadMultipleFiles(fileList: FileList | File[], targetFolderOverride?: number) {
    const destFolderId = targetFolderOverride || currentFolderId;
    if (!destFolderId) {
      setError('Select or open a folder first to upload documents.');
      return;
    }
    const items = Array.from(fileList);
    if (items.length === 0) return;

    const formData = new FormData();
    items.forEach((f) => formData.append('files', f));
    if (uploadTags.trim()) formData.append('tags', uploadTags.trim());
    if (uploadNotes.trim()) formData.append('notes', uploadNotes.trim());

    setError('');
    setModalError('');
    setSuccess('');
    setFailedUpload(null);
    setUploadProgress(5);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/document-folders/${destFolderId}/files`, true);
    const token = getAuthToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        const pct = Math.min(99, Math.round((evt.loaded / evt.total) * 100));
        setUploadProgress(pct);
      }
    };

    xhr.onload = async () => {
      setUploadProgress(null);
      try {
        const data = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          notifyMutationConfirmed('/api/document-folders/files');
          const count = Array.isArray(data.uploaded) ? data.uploaded.length : items.length;
          const partialErrors =
            Array.isArray(data.errors) && data.errors.length > 0
              ? ` (${data.errors.length} skipped: ${data.errors[0].error})`
              : '';
          setSuccess(`Uploaded ${count} document(s) and confirmed server persistence${partialErrors}.`);
          setUploadTags('');
          setUploadNotes('');
          setQuickUploadOpen(false);
          setQuickUploadFiles([]);
          if (fileInputRef.current) fileInputRef.current.value = '';
          if (currentFolderId !== destFolderId) {
            setCurrentFolderId(destFolderId);
          } else {
            await loadFolder(currentFolderId);
          }
        } else {
          const msg = data.error || 'File upload failed';
          setFailedUpload({ folderId: destFolderId, files: items, error: msg });
          setError(msg);
          setModalError(msg);
        }
      } catch {
        const msg = 'Unexpected server response while uploading files';
        setFailedUpload({ folderId: destFolderId, files: items, error: msg });
        setError(msg);
        setModalError(msg);
      }
    };

    xhr.onerror = () => {
      setUploadProgress(null);
      const msg = 'Network interrupted during upload. Click Retry Upload when connected.';
      setFailedUpload({ folderId: destFolderId, files: items, error: msg });
      setError(msg);
      setModalError(msg);
    };

    xhr.send(formData);
  }

  async function handleUpdateFile(e: React.FormEvent) {
    e.preventDefault();
    if (!editFileTarget) return;
    setBusy(true);
    setModalError('');
    try {
      await apiFetch(`/api/document-folders/files/${editFileTarget.id}`, {
        method: 'PATCH',
        body: {
          display_name: editFileName.trim(),
          folder_id: editFileFolderId,
          tags: editFileTags.trim(),
          notes: editFileNotes.trim(),
        },
      });
      setEditFileTarget(null);
      setSuccess('File updated/moved successfully.');
      await loadFolder(currentFolderId);
      if (searchResults) await runSearch();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to update file');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteFile() {
    if (!deleteFileTarget) return;
    setBusy(true);
    setModalError('');
    try {
      await apiFetch(`/api/document-folders/files/${deleteFileTarget.id}`, {
        method: 'DELETE',
        body: { reason: deleteFileReason.trim() || 'Removed from Document & Folder Manager' },
      });
      setDeleteFileTarget(null);
      setDeleteFileReason('');
      setSuccess('File removed and archived safely.');
      await loadFolder(currentFolderId);
      if (searchResults) await runSearch();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to remove file');
    } finally {
      setBusy(false);
    }
  }

  // Build readable full path labels for Move File folder dropdown
  const folderPathOptions = useMemo(() => {
    const byId = new Map<number, FolderRecord>(allFolders.map((f) => [f.id, f]));
    const getPath = (f: FolderRecord): string => {
      const parts = [f.name];
      let parentId = f.parent_id;
      const seen = new Set<number>([f.id]);
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = byId.get(parentId);
        if (!parent) break;
        parts.unshift(parent.name);
        parentId = parent.parent_id;
      }
      return parts.join(' / ');
    };
    return allFolders
      .map((f) => ({ id: f.id, label: getPath(f) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allFolders]);

  const displayedFolders = searchResults ? searchResults.folders : subfolders;
  const displayedFiles = activeTab === 'recent' ? recentFiles : searchResults ? searchResults.files : files;

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Document & Folder Manager"
        subtitle="Admin-only centralized document vault with unlimited nested folders, drag-and-drop multi-file uploads, preview, move, rename, and search."
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setModalError('');
                if (currentFolder) {
                  fileInputRef.current?.click();
                } else {
                  setQuickUploadFolderId(folderPathOptions[0]?.id || 0);
                  setQuickUploadFiles([]);
                  setQuickUploadOpen(true);
                }
              }}
              className={primaryBtnCls}
            >
              <Upload className="w-4 h-4" />
              Upload Files
            </button>
            <button
              type="button"
              onClick={() => {
                setModalError('');
                setNewFolderName('');
                setNewFolderDesc('');
                setCreateFolderOpen(true);
              }}
              className={secondaryBtnCls}
            >
              <FolderPlus className="w-4 h-4" />
              {currentFolder ? 'New Subfolder' : 'New Folder'}
            </button>
            <button type="button" onClick={() => void loadFolder(currentFolderId)} className={secondaryBtnCls}>
              <RefreshCw className="w-4 h-4" />
              Refresh
            </button>
          </>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {failedUpload && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <span>
            <strong>Upload interrupted:</strong> {failedUpload.files.length} file(s) pending retry ({failedUpload.error}).
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => uploadMultipleFiles(failedUpload.files, failedUpload.folderId)}
              className={primaryBtnCls}
            >
              Retry Upload
            </button>
            <button type="button" onClick={() => setFailedUpload(null)} className={secondaryBtnCls}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCell label="Total Folders & Subfolders" value={stats.total_folders} subtext="Unlimited custom nesting supported" />
        <StatCell label="Stored Documents" value={stats.total_files} subtext="Private encrypted-at-rest storage" />
        <StatCell label="Vault Storage Used" value={formatBytes(stats.total_bytes)} subtext="Auto-backed up in private uploads vault" />
      </div>

      {/* Mode Switch + Search Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab('browser');
                clearSearch();
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
                activeTab === 'browser' && !searchResults
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <FolderOpen className="w-3.5 h-3.5" />
                Folder Explorer
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('recent');
                setSearchResults(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
                activeTab === 'recent'
                  ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                Recently Uploaded ({recentFiles.length})
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`p-1.5 rounded border ${
                viewMode === 'list' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-300'
              }`}
              title="List View"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`p-1.5 rounded border ${
                viewMode === 'grid' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-300'
              }`}
              title="Grid View"
            >
              <Grid2x2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form onSubmit={runSearch} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search by file name, folder name, or tag..."
              className={`${inputCls} pl-9`}
            />
          </div>
          <select value={fileTypeFilter} onChange={(e) => setFileTypeFilter(e.target.value)} className={inputCls}>
            <option value="all">All File Types</option>
            <option value="pdf">PDF Documents</option>
            <option value="image">Images (JPG / PNG / WebP)</option>
            <option value="excel">Excel &amp; CSV</option>
            <option value="word">Word / RTF</option>
            <option value="text">Text / Other</option>
          </select>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            title="Uploaded from date"
            className={inputCls}
          />
          <div className="flex gap-2">
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              title="Uploaded to date"
              className={inputCls}
            />
            <button type="submit" disabled={searching} className={primaryBtnCls}>
              {searching ? '...' : 'Search'}
            </button>
            {searchResults && (
              <button type="button" onClick={clearSearch} className={secondaryBtnCls}>
                Clear
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Breadcrumbs */}
      {activeTab === 'browser' && !searchResults && (
        <div className="flex flex-wrap items-center gap-1.5 text-sm bg-white border border-slate-200 rounded-lg px-4 py-2.5">
          <button
            type="button"
            onClick={() => setCurrentFolderId(null)}
            className={`inline-flex items-center gap-1.5 font-medium ${
              currentFolderId === null ? 'text-[#0B4EA2]' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Home className="w-4 h-4" />
            All Folders
          </button>
          {breadcrumbs.map((b, idx) => (
            <React.Fragment key={b.id}>
              <ChevronRight className="w-4 h-4 text-slate-400" />
              <button
                type="button"
                onClick={() => setCurrentFolderId(b.id)}
                className={`font-medium ${
                  idx === breadcrumbs.length - 1 ? 'text-[#0B4EA2]' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {b.name}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Drag & Drop Multi-File Upload Zone (inside an opened folder) */}
      {activeTab === 'browser' && !searchResults && currentFolder && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              uploadMultipleFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-lg border-2 border-dashed p-5 transition-colors ${
            dragOver ? 'border-[#0B4EA2] bg-blue-50/70' : 'border-slate-300 bg-white'
          }`}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-md bg-[#0B4EA2]/10 text-[#0B4EA2] flex items-center justify-center shrink-0">
                <Upload className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Upload Documents into “{currentFolder.name}”
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Drag and drop multiple files here or click Select Files. Supported: PDF, JPG, JPEG, PNG, XLS, XLSX, CSV, DOC, DOCX, TXT (up to 25 MB each).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx,.csv,.doc,.docx,.txt,.ppt,.pptx,.rtf"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    uploadMultipleFiles(e.target.files);
                  }
                }}
              />
              <button
                type="button"
                disabled={uploadProgress !== null}
                onClick={() => fileInputRef.current?.click()}
                className={primaryBtnCls}
              >
                <Upload className="w-4 h-4" />
                {uploadProgress !== null ? `Uploading (${uploadProgress}%)...` : 'Select Files'}
              </button>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={uploadTags}
              onChange={(e) => setUploadTags(e.target.value)}
              placeholder="Optional tags (e.g. IOCL, WO-72475007, 2026)"
              className={inputCls}
            />
            <input
              type="text"
              value={uploadNotes}
              onChange={(e) => setUploadNotes(e.target.value)}
              placeholder="Optional document notes"
              className={inputCls}
            />
          </div>

          {uploadProgress !== null && (
            <div className="mt-3">
              <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#0B4EA2] transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Folders Section */}
      {activeTab === 'browser' && (
        <div className="space-y-3">
          {displayedFolders.length > 0 && (
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {searchResults ? `Matching Folders (${displayedFolders.length})` : currentFolder ? `Subfolders (${displayedFolders.length})` : `Folders (${displayedFolders.length})`}
            </div>
          )}

          {loading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
              Loading folders...
            </div>
          ) : displayedFolders.length > 0 ? (
            viewMode === 'grid' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {displayedFolders.map((folder) => (
                  <div
                    key={folder.id}
                    className="bg-white border border-slate-200 hover:border-[#0B4EA2]/50 rounded-lg p-4 flex flex-col justify-between gap-3 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        clearSearch();
                        setCurrentFolderId(folder.id);
                      }}
                      className="text-left space-y-1.5"
                    >
                      <div className="flex items-center gap-2.5">
                        <Folder className="w-5 h-5 text-[#0B4EA2] shrink-0" />
                        <span className="font-semibold text-sm text-slate-900 truncate">{folder.name}</span>
                      </div>
                      <div className="text-xs text-slate-500">
                        {folder.direct_file_count} file(s) · {folder.subfolder_count} subfolder(s)
                      </div>
                    </button>
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setRenameFolderTarget(folder);
                          setRenameFolderName(folder.name);
                          setRenameFolderDesc(folder.description || '');
                        }}
                        className="text-xs text-slate-600 hover:text-[#0B4EA2] inline-flex items-center gap-1"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteFolderTarget({ folder })}
                        className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-semibold">Folder Name</th>
                      <th className="text-left px-4 py-2.5 font-semibold">Contents</th>
                      <th className="text-left px-4 py-2.5 font-semibold">Updated</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayedFolders.map((folder) => (
                      <tr key={folder.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              clearSearch();
                              setCurrentFolderId(folder.id);
                            }}
                            className="inline-flex items-center gap-2 font-medium text-slate-900 hover:text-[#0B4EA2]"
                          >
                            <Folder className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                            <span>{folder.name}</span>
                          </button>
                          {folder.description && (
                            <div className="text-xs text-slate-500 mt-0.5 pl-6">{folder.description}</div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                          {folder.direct_file_count} file(s) · {folder.subfolder_count} subfolder(s)
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap font-mono">
                          {String(folder.updated_at || folder.created_at || '').slice(0, 16)}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                clearSearch();
                                setCurrentFolderId(folder.id);
                              }}
                              className="text-xs font-medium text-[#0B4EA2] hover:underline"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenameFolderTarget(folder);
                                setRenameFolderName(folder.name);
                                setRenameFolderDesc(folder.description || '');
                              }}
                              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteFolderTarget({ folder })}
                              className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </div>
      )}

      {/* Files Section */}
      {(activeTab === 'recent' || searchResults || currentFolder) && (
        <div className="space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            {activeTab === 'recent'
              ? `Recently Uploaded Documents (${displayedFiles.length})`
              : searchResults
              ? `Matching Documents (${displayedFiles.length})`
              : `Files in “${currentFolder?.name}” (${displayedFiles.length})`}
          </div>

          {displayedFiles.length === 0 ? (
            <EmptyState
              title="No documents found"
              description={
                currentFolder
                  ? 'Upload files using the drag-and-drop area above or create a subfolder inside this folder.'
                  : 'No documents match your current search or recent uploads list yet.'
              }
            />
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {displayedFiles.map((f) => (
                <div key={f.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <div className="mt-0.5 shrink-0">{getFileIcon(f.file_ext)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-slate-900 truncate" title={f.display_name}>
                        {f.display_name}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {(f.file_ext || '').replace('.', '').toUpperCase() || 'FILE'} · {formatBytes(f.size_bytes)}
                        {f.folder_name ? ` · ${f.folder_name}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        Uploaded {String(f.created_at || '').slice(0, 16)} by {f.uploaded_by_name || 'Admin'}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    {isPreviewable(f.file_ext) && (
                      <button
                        type="button"
                        onClick={() => void openInAppPreview(f)}
                        className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" /> Preview
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void safeDownload(f)}
                      className="text-xs font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" /> Download
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalError('');
                        setEditFileTarget(f);
                        setEditFileName(f.display_name);
                        setEditFileFolderId(f.folder_id);
                        setEditFileTags(f.tags || '');
                        setEditFileNotes(f.notes || '');
                      }}
                      className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                    >
                      <MoveRight className="w-3.5 h-3.5" /> Rename/Move
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteFileTarget(f);
                        setDeleteFileReason('');
                      }}
                      className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-semibold">Document Name</th>
                    {(activeTab === 'recent' || searchResults) && (
                      <th className="text-left px-4 py-2.5 font-semibold">Folder</th>
                    )}
                    <th className="text-left px-4 py-2.5 font-semibold">Format / Size</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Uploaded By &amp; Date</th>
                    <th className="text-right px-4 py-2.5 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedFiles.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          {getFileIcon(f.file_ext)}
                          <span className="font-medium text-slate-900">{f.display_name}</span>
                        </div>
                        {(f.tags || f.notes) && (
                          <div className="text-xs text-slate-500 pl-6 mt-0.5">
                            {f.tags ? `Tags: ${f.tags}` : ''}
                            {f.tags && f.notes ? ' · ' : ''}
                            {f.notes}
                          </div>
                        )}
                      </td>
                      {(activeTab === 'recent' || searchResults) && (
                        <td className="px-4 py-2.5 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab('browser');
                              clearSearch();
                              setCurrentFolderId(f.folder_id);
                            }}
                            className="text-[#0B4EA2] hover:underline font-medium"
                          >
                            {f.folder_name || `Folder #${f.folder_id}`}
                          </button>
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-xs text-slate-600 font-mono whitespace-nowrap">
                        {(f.file_ext || '').replace('.', '').toUpperCase() || 'FILE'} · {formatBytes(f.size_bytes)}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                        <div>{f.uploaded_by_name || 'Admin'}</div>
                        <div className="text-slate-400 font-mono">{String(f.created_at || '').slice(0, 16)}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          {isPreviewable(f.file_ext) && (
                            <button
                              type="button"
                              onClick={() => void openInAppPreview(f)}
                              className="text-xs font-medium text-[#0B4EA2] hover:underline inline-flex items-center gap-1"
                            >
                              <Eye className="w-3.5 h-3.5" /> Preview
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void safeDownload(f)}
                            className="text-xs font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" /> Download
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setModalError('');
                              setEditFileTarget(f);
                              setEditFileName(f.display_name);
                              setEditFileFolderId(f.folder_id);
                              setEditFileTags(f.tags || '');
                              setEditFileNotes(f.notes || '');
                            }}
                            className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
                          >
                            <MoveRight className="w-3.5 h-3.5" /> Rename/Move
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteFileTarget(f);
                              setDeleteFileReason('');
                            }}
                            className="text-xs text-red-700 hover:text-red-900 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Create Folder Modal */}
      <Modal
        open={createFolderOpen}
        title={currentFolder ? `Create Subfolder in "${currentFolder.name}"` : 'Create New Folder'}
        onClose={() => setCreateFolderOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateFolder} className="space-y-4">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div>
            <label className={labelCls}>Folder Name *</label>
            <input
              type="text"
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="e.g. Guwahati Refinery 2026 Bills"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Description (Optional)</label>
            <input
              type="text"
              value={newFolderDesc}
              onChange={(e) => setNewFolderDesc(e.target.value)}
              placeholder="Short note about documents stored here"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setCreateFolderOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Creating...' : 'Create Folder'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Rename Folder Modal */}
      <Modal
        open={Boolean(renameFolderTarget)}
        title="Rename Folder"
        onClose={() => setRenameFolderTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleRenameFolder} className="space-y-4">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div>
            <label className={labelCls}>Folder Name *</label>
            <input
              type="text"
              required
              value={renameFolderName}
              onChange={(e) => setRenameFolderName(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Description</label>
            <input
              type="text"
              value={renameFolderDesc}
              onChange={(e) => setRenameFolderDesc(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setRenameFolderTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Folder Confirmation Modal */}
      <Modal
        open={Boolean(deleteFolderTarget)}
        title={deleteFolderTarget?.requiresConfirmation ? 'Confirm Non-Empty Folder Deletion' : 'Delete Folder'}
        onClose={() => setDeleteFolderTarget(null)}
        maxWidth="max-w-md"
      >
        {deleteFolderTarget && (
          <div className="space-y-4">
            {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
            {deleteFolderTarget.requiresConfirmation ? (
              <div className="p-3.5 bg-red-50 border border-red-200 rounded-md text-sm text-red-800 space-y-1">
                <div className="font-semibold">
                  Folder “{deleteFolderTarget.folder.name}” is NOT empty!
                </div>
                <p className="text-xs">
                  It contains {deleteFolderTarget.fileCount || 0} document(s) and{' '}
                  {deleteFolderTarget.subfolderCount || 0} subfolder(s). Confirming will archive the folder and all nested contents safely.
                </p>
              </div>
            ) : (
              <p className="text-sm text-slate-700">
                Delete folder <span className="font-semibold">{deleteFolderTarget.folder.name}</span>? Empty folders delete immediately; non-empty folders will ask for explicit confirmation.
              </p>
            )}
            <div>
              <label className={labelCls}>Audit Reason (Optional)</label>
              <input
                type="text"
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="Reason for deleting folder"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setDeleteFolderTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeleteFolder(Boolean(deleteFolderTarget.requiresConfirmation))}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-md disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                {busy
                  ? 'Deleting...'
                  : deleteFolderTarget.requiresConfirmation
                  ? 'Confirm Delete Folder & Files'
                  : 'Delete Folder'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Rename / Move File Modal */}
      <Modal
        open={Boolean(editFileTarget)}
        title="Rename or Move Document"
        onClose={() => setEditFileTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleUpdateFile} className="space-y-4">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div>
            <label className={labelCls}>Document Display Name *</label>
            <input
              type="text"
              required
              value={editFileName}
              onChange={(e) => setEditFileName(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Destination Folder *</label>
            <select
              value={editFileFolderId}
              onChange={(e) => setEditFileFolderId(Number(e.target.value))}
              className={inputCls}
            >
              {folderPathOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Tags</label>
            <input type="text" value={editFileTags} onChange={(e) => setEditFileTags(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Notes</label>
            <input type="text" value={editFileNotes} onChange={(e) => setEditFileNotes(e.target.value)} className={inputCls} />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setEditFileTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryBtnCls}>
              {busy ? 'Saving...' : 'Save Document'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete File Modal */}
      <Modal
        open={Boolean(deleteFileTarget)}
        title="Remove Document"
        onClose={() => setDeleteFileTarget(null)}
        maxWidth="max-w-md"
      >
        {deleteFileTarget && (
          <div className="space-y-4">
            {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
            <p className="text-sm text-slate-700">
              Remove <span className="font-semibold">{deleteFileTarget.display_name}</span>? The file will be archived in Admin Recovery and never permanently destroyed.
            </p>
            <div>
              <label className={labelCls}>Reason *</label>
              <input
                type="text"
                required
                value={deleteFileReason}
                onChange={(e) => setDeleteFileReason(e.target.value)}
                placeholder="e.g. Superseded by updated document"
                className={inputCls}
              />
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setDeleteFileTarget(null)} className={secondaryBtnCls}>
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeleteFile()}
                className={dangerBtnCls}
              >
                <Trash2 className="w-3.5 h-3.5" />
                {busy ? 'Removing...' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Quick Upload Modal (from Root view) */}
      <Modal
        open={quickUploadOpen}
        title="Upload Documents to Folder"
        subtitle="Choose a destination folder and select one or more files (PDF, images, Excel, Word, CSV, up to 25 MB each)."
        onClose={() => setQuickUploadOpen(false)}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          {modalError && <InlineAlert type="error" message={modalError} onDismiss={() => setModalError('')} />}
          <div>
            <label className={labelCls}>Destination Folder *</label>
            <select
              value={quickUploadFolderId}
              onChange={(e) => setQuickUploadFolderId(Number(e.target.value))}
              className={inputCls}
            >
              <option value={0}>Select Folder</option>
              {folderPathOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Select Files *</label>
            <input
              type="file"
              multiple
              accept=".pdf,.jpg,.jpeg,.png,.webp,.xls,.xlsx,.csv,.doc,.docx,.txt,.ppt,.pptx,.rtf"
              onChange={(e) => setQuickUploadFiles(Array.from(e.target.files || []))}
              className={inputCls}
            />
            {quickUploadFiles.length > 0 && (
              <div className="mt-1.5 text-xs text-slate-600">
                Selected {quickUploadFiles.length} file(s): {quickUploadFiles.map((f) => f.name).join(', ')}
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={uploadTags}
              onChange={(e) => setUploadTags(e.target.value)}
              placeholder="Optional tags"
              className={inputCls}
            />
            <input
              type="text"
              value={uploadNotes}
              onChange={(e) => setUploadNotes(e.target.value)}
              placeholder="Optional notes"
              className={inputCls}
            />
          </div>
          {uploadProgress !== null && (
            <div className="space-y-1">
              <div className="text-xs font-medium text-[#0B4EA2]">Uploading... {uploadProgress}%</div>
              <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                <div className="h-full bg-[#0B4EA2] transition-all duration-150" style={{ width: `${uploadProgress}%` }} />
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setQuickUploadOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!quickUploadFolderId || quickUploadFiles.length === 0 || uploadProgress !== null}
              onClick={() => uploadMultipleFiles(quickUploadFiles, quickUploadFolderId)}
              className={primaryBtnCls}
            >
              <Upload className="w-4 h-4" />
              {uploadProgress !== null ? `Uploading (${uploadProgress}%)...` : 'Upload Now'}
            </button>
          </div>
        </div>
      </Modal>

      {/* In-App Document Preview Modal */}
      <Modal
        open={Boolean(previewDoc)}
        title={previewDoc ? `Preview — ${previewDoc.file.display_name}` : 'Preview'}
        subtitle={
          previewDoc
            ? `${(previewDoc.file.file_ext || '').replace('.', '').toUpperCase()} · ${formatBytes(previewDoc.file.size_bytes)}`
            : undefined
        }
        onClose={closePreview}
        maxWidth="max-w-4xl"
      >
        {previewDoc && (
          <div className="space-y-3">
            {previewDoc.loading ? (
              <div className="py-12 text-center text-sm text-slate-500">Loading secure document preview...</div>
            ) : previewDoc.error ? (
              <InlineAlert type="error" message={previewDoc.error} />
            ) : previewDoc.textContent !== null ? (
              <pre className="p-4 bg-slate-50 border border-slate-200 rounded-md text-xs font-mono text-slate-800 overflow-auto max-h-[65vh] whitespace-pre-wrap">
                {previewDoc.textContent}
              </pre>
            ) : previewDoc.blobUrl ? (
              ['.jpg', '.jpeg', '.png', '.webp'].includes((previewDoc.file.file_ext || '').toLowerCase()) ? (
                <div className="bg-slate-50 border border-slate-200 rounded-md p-3 flex items-center justify-center max-h-[68vh] overflow-auto">
                  <img
                    src={previewDoc.blobUrl}
                    alt={previewDoc.file.display_name}
                    className="max-h-[62vh] w-auto object-contain rounded"
                  />
                </div>
              ) : (
                <iframe
                  src={previewDoc.blobUrl}
                  title={previewDoc.file.display_name}
                  className="w-full h-[68vh] border border-slate-200 rounded-md bg-white"
                />
              )
            ) : null}
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => void safeDownload(previewDoc.file)} className={primaryBtnCls}>
                <Download className="w-4 h-4" />
                Download Original
              </button>
              <button type="button" onClick={closePreview} className={secondaryBtnCls}>
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
