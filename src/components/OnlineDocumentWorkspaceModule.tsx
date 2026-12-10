import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Edit3,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  History,
  Loader2,
  Pencil,
  Search,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, type AuthUser } from '../lib/api';
import {
  downloadOfficeVersion,
  formatFileSize,
  type OfficeDocumentMeta,
  type OfficeFolder,
  type OfficeVersionRecord,
  type SpreadsheetWorkbookData,
  type WordDocumentData,
} from '../lib/officeDocTypes';
import { OnlineExcelEditor } from './OnlineExcelEditor';
import { OnlineWordEditor } from './OnlineWordEditor';
import { EmptyState, InlineAlert, inputCls, labelCls, Modal, primaryBtnCls, secondaryBtnCls, SectionHeader } from './ui';

interface LibraryResponse {
  folders: OfficeFolder[];
  documents: OfficeDocumentMeta[];
  locations: Array<{ id: number; name: string }>;
  contracts: Array<{ id: number; location_id: number; work_order_number: string; client_name: string }>;
  categories: string[];
}

export function OnlineDocumentWorkspaceModule({
  user,
  initialDocumentId = null,
  onClearInitialDocument,
}: {
  user: AuthUser;
  initialDocumentId?: number | null;
  onClearInitialDocument?: () => void;
}) {
  const isAdmin = user.role === 'admin';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [folders, setFolders] = useState<OfficeFolder[]>([]);
  const [documents, setDocuments] = useState<OfficeDocumentMeta[]>([]);
  const [locations, setLocations] = useState<Array<{ id: number; name: string }>>([]);
  const [contracts, setContracts] = useState<Array<{ id: number; location_id: number; work_order_number: string; client_name: string }>>([]);
  const [categories, setCategories] = useState<string[]>([]);

  // Filters
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null);
  const [docTypeFilter, setDocTypeFilter] = useState<'' | 'excel' | 'word'>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('updated_desc');

  // Active open editor session
  const [openingDocId, setOpeningDocId] = useState<number | null>(null);
  const [activeEditor, setActiveEditor] = useState<
    | { type: 'excel'; meta: OfficeDocumentMeta; workbook: SpreadsheetWorkbookData }
    | { type: 'word'; meta: OfficeDocumentMeta; word: WordDocumentData }
    | null
  >(null);

  // Modals
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadFolderId, setUploadFolderId] = useState<number | ''>('');
  const [uploadCategory, setUploadCategory] = useState('Site Expenses');
  const [uploadLocationId, setUploadLocationId] = useState('');
  const [uploadContractId, setUploadContractId] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploading, setUploading] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState<'excel' | 'word'>('excel');
  const [createTemplate, setCreateTemplate] = useState('site_expense_register');
  const [createName, setCreateName] = useState('');
  const [createFolderId, setCreateFolderId] = useState<number | ''>('');
  const [createCategory, setCreateCategory] = useState('Site Expenses');
  const [createLocationId, setCreateLocationId] = useState('');
  const [createDesc, setCreateDesc] = useState('');
  const [creating, setCreating] = useState(false);

  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderDesc, setNewFolderDesc] = useState('');
  const [newFolderRoles, setNewFolderRoles] = useState('admin,hr,accounts,manager');

  const [editMetaDoc, setEditMetaDoc] = useState<OfficeDocumentMeta | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameFolderId, setRenameFolderId] = useState<number>(0);
  const [renameCategory, setRenameCategory] = useState('');
  const [renameDesc, setRenameDesc] = useState('');

  const [deleteDoc, setDeleteDoc] = useState<OfficeDocumentMeta | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const [quickVersionsDoc, setQuickVersionsDoc] = useState<OfficeDocumentMeta | null>(null);
  const [quickVersions, setQuickVersions] = useState<OfficeVersionRecord[]>([]);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (selectedFolderId) qs.set('folder_id', String(selectedFolderId));
      if (docTypeFilter) qs.set('doc_type', docTypeFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      if (locationFilter) qs.set('location_id', locationFilter);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('sort', sort);

      const res = await apiFetch<LibraryResponse>(`/api/office-docs/library?${qs.toString()}`);
      setFolders(res.folders || []);
      setDocuments(res.documents || []);
      setLocations(res.locations || []);
      setContracts(res.contracts || []);
      setCategories(res.categories || []);
      if (res.folders.length > 0 && !uploadFolderId) {
        setUploadFolderId(res.folders[0].id);
        setCreateFolderId(res.folders[0].id);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Document Library');
    } finally {
      setLoading(false);
    }
  }, [selectedFolderId, docTypeFilter, categoryFilter, locationFilter, search, sort, uploadFolderId]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const openDocumentInEditor = useCallback(async (docId: number) => {
    setOpeningDocId(docId);
    setError('');
    try {
      const res = await apiFetch<{
        document: OfficeDocumentMeta;
        workbook?: SpreadsheetWorkbookData;
        word?: WordDocumentData;
      }>(`/api/office-docs/${docId}/open`);
      if (res.document.doc_type === 'excel' && res.workbook) {
        setActiveEditor({ type: 'excel', meta: res.document, workbook: res.workbook });
      } else if (res.document.doc_type === 'word' && res.word) {
        setActiveEditor({ type: 'word', meta: res.document, word: res.word });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to open document in online editor');
    } finally {
      setOpeningDocId(null);
    }
  }, []);

  // Jump straight into editor when opened from Smart Site Expenses
  useEffect(() => {
    if (initialDocumentId) {
      void openDocumentInEditor(initialDocumentId);
      onClearInitialDocument?.();
    }
  }, [initialDocumentId, openDocumentInEditor, onClearInitialDocument]);

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) return;
    setUploading(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      if (uploadFolderId) fd.append('folder_id', String(uploadFolderId));
      if (uploadName.trim()) fd.append('display_name', uploadName.trim());
      fd.append('category', uploadCategory);
      if (uploadLocationId) fd.append('location_id', uploadLocationId);
      if (uploadContractId) fd.append('contract_id', uploadContractId);
      fd.append('description', uploadDesc);

      const res = await apiFetch<{ document: OfficeDocumentMeta }>('/api/office-docs/upload', {
        method: 'POST',
        body: fd,
      });
      setUploadOpen(false);
      setUploadFile(null);
      setUploadName('');
      setUploadDesc('');
      setNotice(`Uploaded "${res.document.display_name}${res.document.file_ext}" successfully.`);
      await loadLibrary();
      void openDocumentInEditor(res.document.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createName.trim()) return;
    setCreating(true);
    setError('');
    try {
      const res = await apiFetch<{ document: OfficeDocumentMeta }>('/api/office-docs/create', {
        method: 'POST',
        body: JSON.stringify({
          doc_type: createType,
          template: createTemplate,
          display_name: createName.trim(),
          folder_id: createFolderId || folders[0]?.id,
          category: createCategory,
          location_id: createLocationId ? Number(createLocationId) : null,
          description: createDesc,
        }),
      });
      setCreateOpen(false);
      setCreateName('');
      setCreateDesc('');
      await loadLibrary();
      void openDocumentInEditor(res.document.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create document');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/office-docs/folders', {
        method: 'POST',
        body: JSON.stringify({
          name: newFolderName,
          description: newFolderDesc,
          allowed_roles: newFolderRoles,
        }),
      });
      setFolderModalOpen(false);
      setNewFolderName('');
      setNewFolderDesc('');
      await loadLibrary();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create folder');
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMetaDoc) return;
    try {
      await apiFetch(`/api/office-docs/${editMetaDoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: renameName,
          folder_id: renameFolderId,
          category: renameCategory,
          description: renameDesc,
        }),
      });
      setEditMetaDoc(null);
      setNotice('Document details updated.');
      await loadLibrary();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Rename failed');
    }
  };

  const handleDeleteDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteDoc) return;
    try {
      await apiFetch(`/api/office-docs/${deleteDoc.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: deleteReason }),
      });
      setDeleteDoc(null);
      setDeleteReason('');
      setNotice('Document archived safely.');
      await loadLibrary();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const openQuickVersions = async (doc: OfficeDocumentMeta) => {
    setQuickVersionsDoc(doc);
    const res = await apiFetch<{ versions: OfficeVersionRecord[] }>(`/api/office-docs/${doc.id}/versions`);
    setQuickVersions(res.versions || []);
  };

  // Render Active Online Editor full-width
  if (activeEditor?.type === 'excel') {
    return (
      <OnlineExcelEditor
        user={user}
        docMeta={activeEditor.meta}
        initialWorkbook={activeEditor.workbook}
        folders={folders}
        locations={locations}
        contracts={contracts}
        onClose={() => {
          setActiveEditor(null);
          void loadLibrary();
        }}
        onDocumentUpdated={(updated) => {
          setDocuments((prev) => prev.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)));
        }}
        onOpenOtherDocument={(id) => void openDocumentInEditor(id)}
      />
    );
  }

  if (activeEditor?.type === 'word') {
    return (
      <OnlineWordEditor
        user={user}
        docMeta={activeEditor.meta}
        initialWord={activeEditor.word}
        folders={folders}
        onClose={() => {
          setActiveEditor(null);
          void loadLibrary();
        }}
        onDocumentUpdated={(updated) => {
          setDocuments((prev) => prev.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)));
        }}
        onOpenOtherDocument={(id) => void openDocumentInEditor(id)}
      />
    );
  }

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Online Excel & Word Document Workspace"
        subtitle="Upload, organize, edit Excel (.xlsx/.xls) and Word (.docx/.doc) directly in your browser with persistent version history and Smart Site Expense import"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setFolderModalOpen(true)} className={secondaryBtnCls}>
              <FolderPlus className="w-4 h-4" /> New Folder
            </button>
            <button type="button" onClick={() => setCreateOpen(true)} className={secondaryBtnCls}>
              <FilePlus2 className="w-4 h-4" /> Create New
            </button>
            <button type="button" onClick={() => setUploadOpen(true)} className={primaryBtnCls}>
              <Upload className="w-4 h-4" /> Upload Excel / Word
            </button>
          </div>
        }
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {notice && <InlineAlert type="success" message={notice} onDismiss={() => setNotice('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Folder Sidebar */}
        <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-3 space-y-1.5 h-fit">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 px-2 pb-1">
            Authorized Folders
          </div>
          <button
            type="button"
            onClick={() => setSelectedFolderId(null)}
            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition ${
              selectedFolderId === null ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span className="flex items-center gap-2">
              <Folder className="w-4 h-4" /> All Documents
            </span>
            <span className="font-mono text-[11px] opacity-80">
              {folders.reduce((s, f) => s + (f.doc_count || 0), 0)}
            </span>
          </button>

          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSelectedFolderId(f.id)}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition text-left ${
                selectedFolderId === f.id ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {f.allowed_roles === 'admin' ? (
                  <Shield className="w-4 h-4 text-amber-500 shrink-0" />
                ) : (
                  <Folder className="w-4 h-4 text-sky-600 shrink-0" />
                )}
                <span className="truncate">{f.name}</span>
              </span>
              <span className="font-mono text-[11px] opacity-80 shrink-0 ml-2">{f.doc_count || 0}</span>
            </button>
          ))}
        </div>

        {/* Document Library Panel */}
        <div className="lg:col-span-9 space-y-3">
          {/* Search & Filters Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search document name, uploader, editor, site..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-sky-500"
              />
            </div>

            <select value={docTypeFilter} onChange={(e) => setDocTypeFilter(e.target.value as '' | 'excel' | 'word')} className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="">All Types</option>
              <option value="excel">Excel (.xlsx/.xls)</option>
              <option value="word">Word (.docx/.doc)</option>
            </select>

            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="">All Categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            <select value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)} className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="">All Sites</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>

            <select value={sort} onChange={(e) => setSort(e.target.value)} className="text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="updated_desc">Last Modified (Newest)</option>
              <option value="updated_asc">Last Modified (Oldest)</option>
              <option value="name_asc">Name (A-Z)</option>
              <option value="name_desc">Name (Z-A)</option>
              <option value="created_desc">Upload Date (Newest)</option>
            </select>
          </div>

          {/* Documents Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {loading ? (
              <div className="py-12 text-center text-sm text-slate-500">Loading Document Library...</div>
            ) : documents.length === 0 ? (
              <EmptyState
                title="No Excel or Word documents found"
                description="Upload an existing .xlsx, .xls, .docx, or .doc file—or create a new Site Expense workbook or official Word letter online."
                actionLabel="Upload Excel / Word"
                onAction={() => setUploadOpen(true)}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-3 py-2.5 font-semibold">Document</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Folder &amp; Site</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Version &amp; Activity</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {documents.map((doc) => (
                      <tr key={doc.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5">
                          <div className="flex items-start gap-2.5">
                            {doc.doc_type === 'excel' ? (
                              <FileSpreadsheet className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                            ) : (
                              <FileText className="w-5 h-5 text-sky-600 shrink-0 mt-0.5" />
                            )}
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => void openDocumentInEditor(doc.id)}
                                className="font-semibold text-slate-900 hover:text-sky-700 text-left break-all"
                              >
                                {doc.display_name}
                                <span className="text-slate-400 font-normal">{doc.file_ext}</span>
                              </button>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {doc.category} • {formatFileSize(doc.size_bytes)}
                                {doc.last_expense_import_at && (
                                  <span className="ml-2 text-emerald-700 font-medium">
                                    • Imported {doc.last_expense_import_count} exp. (v{doc.last_expense_import_version})
                                  </span>
                                )}
                              </div>
                              {doc.description && (
                                <div className="text-[11px] text-slate-400 truncate max-w-md">{doc.description}</div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          <div className="font-medium text-slate-800">{doc.folder_name}</div>
                          <div className="text-[11px] text-slate-500">
                            {doc.location_name || 'All Sites'}
                            {doc.work_order_number ? ` • WO ${doc.work_order_number}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          <div className="font-medium text-slate-800">
                            v{doc.current_version} • Edited by {doc.last_edited_by_name || doc.uploaded_by_name || 'System'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Modified: {doc.last_edited_at}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={openingDocId === doc.id}
                              onClick={() => void openDocumentInEditor(doc.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs disabled:opacity-50"
                            >
                              {openingDocId === doc.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Edit3 className="w-3.5 h-3.5" />
                              )}
                              Edit Online
                            </button>
                            <button
                              type="button"
                              onClick={() => void openQuickVersions(doc)}
                              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                              title="Version History"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void downloadOfficeVersion(doc.id, doc.current_version, `${doc.display_name}${doc.file_ext}`)}
                              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                              title="Download Latest Version"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            {doc.can_edit !== false && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditMetaDoc(doc);
                                  setRenameName(doc.display_name);
                                  setRenameFolderId(doc.folder_id);
                                  setRenameCategory(doc.category);
                                  setRenameDesc(doc.description || '');
                                }}
                                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                                title="Rename / Move"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteDoc(doc);
                                  setDeleteReason('');
                                }}
                                className="p-1.5 rounded-lg border border-rose-200 hover:bg-rose-50 text-rose-600"
                                title="Archive Document (Admin)"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Upload Excel/Word Modal */}
      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Upload Excel or Word Document">
        <form onSubmit={handleUploadSubmit} className="space-y-3.5">
          <div>
            <label className={labelCls}>Select File (.xlsx, .xls, .docx, .doc)</label>
            <input
              type="file"
              required
              accept=".xlsx,.xls,.docx,.doc"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setUploadFile(f);
                if (f && !uploadName) {
                  setUploadName(f.name.replace(/\.(xlsx|xls|docx|doc)$/i, ''));
                }
              }}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Display Name</label>
            <input required value={uploadName} onChange={(e) => setUploadName(e.target.value)} placeholder="e.g. Panipat Site Expenses Oct 2026" className={inputCls} />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Folder</label>
              <select value={uploadFolderId} onChange={(e) => setUploadFolderId(Number(e.target.value))} className={inputCls}>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <select value={uploadCategory} onChange={(e) => setUploadCategory(e.target.value)} className={inputCls}>
                {categories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Site / Location (Optional)</label>
              <select value={uploadLocationId} onChange={(e) => setUploadLocationId(e.target.value)} className={inputCls}>
                <option value="">All Sites / Company-Wide</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Work Order (Optional)</label>
              <select value={uploadContractId} onChange={(e) => setUploadContractId(e.target.value)} className={inputCls}>
                <option value="">-- None --</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>{c.work_order_number}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Description (Optional)</label>
            <input value={uploadDesc} onChange={(e) => setUploadDesc(e.target.value)} placeholder="Notes about this workbook or letter..." className={inputCls} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setUploadOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" disabled={uploading || !uploadFile} className={primaryBtnCls}>
              {uploading ? 'Uploading...' : 'Upload & Open Editor'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Create New Blank / Template Document Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create New Online Excel or Word Document">
        <form onSubmit={handleCreateSubmit} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => { setCreateType('excel'); setCreateTemplate('site_expense_register'); setCreateCategory('Site Expenses'); }}
              className={`p-3 rounded-lg border text-left text-xs font-semibold flex items-center gap-2 ${
                createType === 'excel' ? 'border-emerald-500 bg-emerald-50 text-emerald-900' : 'border-slate-200 text-slate-600'
              }`}
            >
              <FileSpreadsheet className="w-5 h-5 text-emerald-600" /> Excel Spreadsheet (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => { setCreateType('word'); setCreateTemplate('official_letter'); setCreateCategory('Official Letter'); }}
              className={`p-3 rounded-lg border text-left text-xs font-semibold flex items-center gap-2 ${
                createType === 'word' ? 'border-sky-500 bg-sky-50 text-sky-900' : 'border-slate-200 text-slate-600'
              }`}
            >
              <FileText className="w-5 h-5 text-sky-600" /> Word Document (.docx)
            </button>
          </div>

          <div>
            <label className={labelCls}>Template</label>
            <select value={createTemplate} onChange={(e) => setCreateTemplate(e.target.value)} className={inputCls}>
              {createType === 'excel' ? (
                <>
                  <option value="site_expense_register">Site Expense Register (Ready for Smart Expense Import)</option>
                  <option value="blank">Blank Spreadsheet</option>
                </>
              ) : (
                <>
                  <option value="official_letter">M/s Gulshan Kumar Official Letterhead</option>
                  <option value="blank">Blank Word Document</option>
                </>
              )}
            </select>
          </div>

          <div>
            <label className={labelCls}>Document Name</label>
            <input required value={createName} onChange={(e) => setCreateName(e.target.value)} placeholder="Enter document title..." className={inputCls} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Folder</label>
              <select value={createFolderId} onChange={(e) => setCreateFolderId(Number(e.target.value))} className={inputCls}>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Site / Location</label>
              <select value={createLocationId} onChange={(e) => setCreateLocationId(e.target.value)} className={inputCls}>
                <option value="">All Sites</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" disabled={creating} className={primaryBtnCls}>
              {creating ? 'Creating...' : 'Create & Open Editor'}
            </button>
          </div>
        </form>
      </Modal>

      {/* New Folder Modal */}
      <Modal open={folderModalOpen} onClose={() => setFolderModalOpen(false)} title="Create Document Folder">
        <form onSubmit={handleCreateFolder} className="space-y-3.5">
          <div>
            <label className={labelCls}>Folder Name</label>
            <input required value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="e.g. Mathura Site Expense Registers" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Description</label>
            <input value={newFolderDesc} onChange={(e) => setNewFolderDesc(e.target.value)} className={inputCls} />
          </div>
          {isAdmin && (
            <div>
              <label className={labelCls}>Allowed Roles (comma-separated)</label>
              <select value={newFolderRoles} onChange={(e) => setNewFolderRoles(e.target.value)} className={inputCls}>
                <option value="admin,hr,accounts,manager">Admin, HR, Accounts &amp; Site Managers</option>
                <option value="admin,hr,accounts">Admin, HR &amp; Accounts Only</option>
                <option value="admin,hr">Admin &amp; HR Only</option>
                <option value="admin">Admin Confidential Only</option>
              </select>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setFolderModalOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className={primaryBtnCls}>Create Folder</button>
          </div>
        </form>
      </Modal>

      {/* Rename / Move Document Modal */}
      <Modal open={Boolean(editMetaDoc)} onClose={() => setEditMetaDoc(null)} title="Rename or Move Document">
        <form onSubmit={handleSaveMetadata} className="space-y-3.5">
          <div>
            <label className={labelCls}>Document Name</label>
            <input required value={renameName} onChange={(e) => setRenameName(e.target.value)} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Folder</label>
              <select value={renameFolderId} onChange={(e) => setRenameFolderId(Number(e.target.value))} className={inputCls}>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <select value={renameCategory} onChange={(e) => setRenameCategory(e.target.value)} className={inputCls}>
                {categories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Description</label>
            <input value={renameDesc} onChange={(e) => setRenameDesc(e.target.value)} className={inputCls} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditMetaDoc(null)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className={primaryBtnCls}>Save Changes</button>
          </div>
        </form>
      </Modal>

      {/* Admin Soft-Delete Document Modal */}
      <Modal open={Boolean(deleteDoc)} onClose={() => setDeleteDoc(null)} title="Archive Document (Admin)">
        <form onSubmit={handleDeleteDoc} className="space-y-3.5">
          <p className="text-xs text-slate-600">
            Archiving <strong>{deleteDoc?.display_name}{deleteDoc?.file_ext}</strong> removes it from the active library while keeping all version files safely preserved in private storage for audit recovery.
          </p>
          <div>
            <label className={labelCls}>Audit Reason (Required)</label>
            <input required minLength={3} value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} placeholder="e.g. Superseded by revised site workbook" className={inputCls} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDeleteDoc(null)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold">
              Archive Document
            </button>
          </div>
        </form>
      </Modal>

      {/* Quick Version History Modal */}
      <Modal open={Boolean(quickVersionsDoc)} onClose={() => setQuickVersionsDoc(null)} title={`Version History — ${quickVersionsDoc?.display_name || ''}`} maxWidth="max-w-2xl">
        <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-80 overflow-y-auto">
          {quickVersions.map((v) => (
            <div key={v.id} className="p-3 flex items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-semibold text-slate-900">
                  Version {v.version_number} {v.version_number === quickVersionsDoc?.current_version ? '(Current)' : ''}
                </div>
                <div className="text-slate-500">
                  {v.created_by_name || 'System'} • {v.created_at} • {formatFileSize(v.size_bytes)}
                  {v.change_note ? ` — ${v.change_note}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  quickVersionsDoc &&
                  void downloadOfficeVersion(
                    quickVersionsDoc.id,
                    v.version_number,
                    `${quickVersionsDoc.display_name}_v${v.version_number}${v.file_ext}`
                  )
                }
                className="px-2.5 py-1 rounded border border-slate-300 hover:bg-slate-100"
              >
                Download
              </button>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
