import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlertTriangle,
  ArrowLeft,
  Bold,
  CheckCircle2,
  Download,
  FileText,
  History,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Printer,
  Redo2,
  RefreshCw,
  Save,
  SaveAll,
  Search,
  SeparatorHorizontal,
  Settings2,
  Table,
  Underline,
  Undo2,
} from 'lucide-react';
import jsPDF from 'jspdf';
import { apiFetch, type AuthUser } from '../lib/api';
import {
  downloadOfficeVersion,
  formatFileSize,
  sanitizeWordHtmlClient,
  type OfficeDocumentMeta,
  type OfficeFolder,
  type OfficeVersionRecord,
  type SaveStatusState,
  type WordDocumentData,
} from '../lib/officeDocTypes';
import { InlineAlert, inputCls, Modal, primaryBtnCls, secondaryBtnCls } from './ui';

interface OnlineWordEditorProps {
  user: AuthUser;
  docMeta: OfficeDocumentMeta;
  initialWord: WordDocumentData;
  folders: OfficeFolder[];
  onClose: () => void;
  onDocumentUpdated: (updated: OfficeDocumentMeta) => void;
  onOpenOtherDocument?: (docId: number) => void;
}

interface ConflictPayload {
  current_version: number;
  last_edited_by_name: string;
  last_edited_at: string;
  error: string;
}

export function OnlineWordEditor({
  docMeta: initialMeta,
  initialWord,
  folders,
  onClose,
  onDocumentUpdated,
  onOpenOtherDocument,
}: OnlineWordEditorProps) {
  const [meta, setMeta] = useState<OfficeDocumentMeta>(initialMeta);
  const [wordData, setWordData] = useState<WordDocumentData>(() => ({
    ...initialWord,
    html: sanitizeWordHtmlClient(initialWord.html),
  }));
  const editorRef = useRef<HTMLDivElement | null>(null);
  const initializedDocIdRef = useRef<string>('');

  const [saveStatus, setSaveStatus] = useState<SaveStatusState>('saved');
  const [saveError, setSaveError] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState(initialMeta.last_edited_at || '');
  const [autosaveSec, setAutosaveSec] = useState(0);
  const [changeNote, setChangeNote] = useState('');
  const [conflict, setConflict] = useState<ConflictPayload | null>(null);

  // Undo / Redo snapshots of sanitized HTML
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);

  // Toolbars & popovers
  const [showFindBar, setShowFindBar] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [showPageSetup, setShowPageSetup] = useState(false);
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);

  // Save As & Versions
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState(`${initialMeta.display_name} (Copy)`);
  const [saveAsFolderId, setSaveAsFolderId] = useState(initialMeta.folder_id);
  const [saveAsSaving, setSaveAsSaving] = useState(false);

  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<OfficeVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [previewVersion, setPreviewVersion] = useState<{ version_number: number; word: WordDocumentData } | null>(null);

  const canEdit = meta.can_edit !== false;

  // Populate contentEditable DOM safely when document or reload version changes
  useEffect(() => {
    const key = `${meta.id}:${meta.current_version}`;
    if (editorRef.current && initializedDocIdRef.current !== key) {
      editorRef.current.innerHTML = sanitizeWordHtmlClient(wordData.html);
      initializedDocIdRef.current = key;
    }
  }, [meta.id, meta.current_version, wordData.html]);

  const syncFromEditor = useCallback(
    (pushUndo = false) => {
      if (!editorRef.current) return;
      const clean = sanitizeWordHtmlClient(editorRef.current.innerHTML);
      if (pushUndo) {
        setUndoStack((u) => [...u.slice(-29), wordData.html]);
        setRedoStack([]);
      }
      setWordData((prev) => ({ ...prev, html: clean }));
      setSaveStatus('unsaved');
      setSaveError('');
    },
    [wordData.html]
  );

  const execFmt = (command: string, value?: string) => {
    if (!canEdit || !editorRef.current) return;
    editorRef.current.focus();
    setUndoStack((u) => [...u.slice(-29), sanitizeWordHtmlClient(editorRef.current?.innerHTML || wordData.html)]);
    setRedoStack([]);
    try {
      document.execCommand(command, false, value);
    } catch {
      // ignore unsupported command
    }
    syncFromEditor(false);
  };

  const applyInlineStyleSpan = (cssText: string) => {
    if (!canEdit || !editorRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    setUndoStack((u) => [...u.slice(-29), sanitizeWordHtmlClient(editorRef.current?.innerHTML || wordData.html)]);
    const range = sel.getRangeAt(0);
    const span = document.createElement('span');
    span.setAttribute('style', cssText);
    try {
      range.surroundContents(span);
    } catch {
      const frag = range.extractContents();
      span.appendChild(frag);
      range.insertNode(span);
    }
    syncFromEditor(false);
  };

  const handleInsertTable = () => {
    if (!canEdit || !editorRef.current) return;
    const rows = Math.max(1, Math.min(30, tableRows));
    const cols = Math.max(1, Math.min(12, tableCols));
    let html = '<table style="width: 100%; border-collapse: collapse; border: 1px solid #cbd5e1"><tbody>';
    for (let r = 0; r < rows; r++) {
      html += '<tr>';
      for (let c = 0; c < cols; c++) {
        const tag = r === 0 ? 'th' : 'td';
        const bg = r === 0 ? 'background-color: #f1f5f9; ' : '';
        html += `<${tag} style="${bg}border: 1px solid #cbd5e1; padding: 6px 8px">${r === 0 ? `Header ${c + 1}` : '&nbsp;'}</${tag}>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table><p><br /></p>';
    editorRef.current.focus();
    execFmt('insertHTML', html);
    setTableModalOpen(false);
  };

  const handleInsertPageBreak = () => {
    if (!canEdit || !editorRef.current) return;
    editorRef.current.focus();
    execFmt('insertHTML', '<hr data-page-break="true" /><p><br /></p>');
  };

  const handleAddTableRow = () => {
    if (!canEdit || !editorRef.current) return;
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    const tr = el?.closest('tr');
    const tbl = tr?.closest('table');
    if (!tr || !tbl) return;
    const newRow = document.createElement('tr');
    const colCount = tr.children.length || 2;
    for (let i = 0; i < colCount; i++) {
      const td = document.createElement('td');
      td.setAttribute('style', 'border: 1px solid #cbd5e1; padding: 6px 8px');
      td.innerHTML = '&nbsp;';
      newRow.appendChild(td);
    }
    tr.insertAdjacentElement('afterend', newRow);
    syncFromEditor(true);
  };

  const handleFindReplaceAll = () => {
    if (!findText || !editorRef.current) return;
    setUndoStack((u) => [...u.slice(-29), sanitizeWordHtmlClient(editorRef.current?.innerHTML || '')]);
    const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE && node.nodeValue) {
        node.nodeValue = node.nodeValue.replace(re, replaceText);
      } else {
        node.childNodes.forEach(walk);
      }
    };
    walk(editorRef.current);
    syncFromEditor(false);
  };

  const handleUndo = () => {
    if (undoStack.length === 0 || !editorRef.current) return;
    const prevHtml = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, sanitizeWordHtmlClient(editorRef.current?.innerHTML || wordData.html)]);
    setUndoStack((u) => u.slice(0, -1));
    editorRef.current.innerHTML = sanitizeWordHtmlClient(prevHtml);
    setWordData((prev) => ({ ...prev, html: prevHtml }));
    setSaveStatus('unsaved');
  };

  const handleRedo = () => {
    if (redoStack.length === 0 || !editorRef.current) return;
    const nextHtml = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, sanitizeWordHtmlClient(editorRef.current?.innerHTML || wordData.html)]);
    setRedoStack((r) => r.slice(0, -1));
    editorRef.current.innerHTML = sanitizeWordHtmlClient(nextHtml);
    setWordData((prev) => ({ ...prev, html: nextHtml }));
    setSaveStatus('unsaved');
  };

  const performSave = useCallback(
    async (opts: { forceOverwrite?: boolean; note?: string } = {}): Promise<boolean> => {
      if (!canEdit) return false;
      const latestHtml = editorRef.current
        ? sanitizeWordHtmlClient(editorRef.current.innerHTML)
        : sanitizeWordHtmlClient(wordData.html);
      const payloadWord: WordDocumentData = { ...wordData, html: latestHtml };

      setSaveStatus('saving');
      setSaveError('');
      try {
        const res = await apiFetch<{
          ok: boolean;
          document: OfficeDocumentMeta;
          version_number: number;
          saved_at: string;
        }>(`/api/office-docs/${meta.id}/save`, {
          method: 'PUT',
          body: JSON.stringify({
            word: payloadWord,
            expected_version: meta.current_version,
            force_overwrite: Boolean(opts.forceOverwrite),
            change_note: opts.note ?? changeNote,
          }),
        });
        initializedDocIdRef.current = `${meta.id}:${res.version_number}`;
        setWordData(payloadWord);
        setMeta((prev) => ({
          ...prev,
          ...res.document,
          current_version: res.version_number,
          last_edited_at: res.saved_at,
        }));
        setLastSavedAt(res.saved_at);
        setSaveStatus('saved');
        setChangeNote('');
        setConflict(null);
        onDocumentUpdated({ ...meta, ...res.document, current_version: res.version_number });
        return true;
      } catch (err: unknown) {
        setSaveStatus('failed');
        const e = err as Error & { status?: number; payload?: ConflictPayload };
        if (e.status === 409 || String(e.message || '').includes('Version')) {
          setConflict({
            current_version: e.payload?.current_version || meta.current_version + 1,
            last_edited_by_name: e.payload?.last_edited_by_name || 'another user',
            last_edited_at: e.payload?.last_edited_at || '',
            error: e.message || 'Document was updated in another session.',
          });
        } else {
          setSaveError(e.message || 'Save failed. Your unsaved edits remain intact — please retry.');
        }
        return false;
      }
    },
    [canEdit, meta, wordData, changeNote, onDocumentUpdated]
  );

  // Optional Autosave
  const saveRef = useRef(performSave);
  saveRef.current = performSave;
  useEffect(() => {
    if (!autosaveSec || saveStatus !== 'unsaved' || conflict) return;
    const timer = window.setTimeout(() => {
      void saveRef.current({ note: 'Autosaved online' });
    }, autosaveSec * 1000);
    return () => window.clearTimeout(timer);
  }, [autosaveSec, saveStatus, conflict, wordData]);

  // Ctrl+S shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void performSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [performSave]);

  const handleReloadLatest = async () => {
    const opened = await apiFetch<{ document: OfficeDocumentMeta; word: WordDocumentData }>(
      `/api/office-docs/${meta.id}/open`
    );
    initializedDocIdRef.current = '';
    setMeta(opened.document);
    setWordData({ ...opened.word, html: sanitizeWordHtmlClient(opened.word.html) });
    setSaveStatus('saved');
    setConflict(null);
    setSaveError('');
    setUndoStack([]);
    setRedoStack([]);
  };

  const handleSaveAs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveAsSaving(true);
    try {
      const latestHtml = editorRef.current ? sanitizeWordHtmlClient(editorRef.current.innerHTML) : wordData.html;
      const res = await apiFetch<{ document: OfficeDocumentMeta }>(`/api/office-docs/${meta.id}/save-as`, {
        method: 'POST',
        body: JSON.stringify({
          display_name: saveAsName,
          folder_id: saveAsFolderId,
          word: { ...wordData, html: latestHtml },
        }),
      });
      setSaveAsOpen(false);
      if (onOpenOtherDocument && res.document?.id) {
        onOpenOtherDocument(res.document.id);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Save As failed');
    } finally {
      setSaveAsSaving(false);
    }
  };

  const loadVersions = async () => {
    setVersionsOpen(true);
    setLoadingVersions(true);
    try {
      const res = await apiFetch<{ versions: OfficeVersionRecord[] }>(`/api/office-docs/${meta.id}/versions`);
      setVersions(res.versions || []);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handlePreviewVersion = async (vNum: number) => {
    const res = await apiFetch<{ word: WordDocumentData }>(`/api/office-docs/${meta.id}/versions/${vNum}/preview`);
    setPreviewVersion({
      version_number: vNum,
      word: { ...res.word, html: sanitizeWordHtmlClient(res.word.html) },
    });
  };

  const handleRestoreVersion = async (vNum: number) => {
    await apiFetch(`/api/office-docs/${meta.id}/versions/${vNum}/restore`, { method: 'POST' });
    await handleReloadLatest();
    await loadVersions();
  };

  const handleExportPdf = () => {
    const doc = new jsPDF({
      orientation: wordData.pageSetup.orientation === 'landscape' ? 'landscape' : 'portrait',
      unit: 'mm',
      format: 'a4',
    });
    const mL = wordData.pageSetup.marginLeftMm || 20;
    const mR = wordData.pageSetup.marginRightMm || 20;
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const maxW = pageW - mL - mR;
    let y = wordData.pageSetup.marginTopMm || 20;

    if (wordData.headerText) {
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(wordData.headerText, pageW - mR, 10, { align: 'right' });
    }

    doc.setTextColor(15, 23, 42);
    const plainText = (editorRef.current?.innerText || '').split(/\r?\n/);
    doc.setFontSize(11);
    for (const line of plainText) {
      if (!line.trim()) {
        y += 4;
        continue;
      }
      const wrapped = doc.splitTextToSize(line, maxW);
      for (const wLine of wrapped) {
        if (y > pageH - (wordData.pageSetup.marginBottomMm || 20)) {
          doc.addPage();
          y = wordData.pageSetup.marginTopMm || 20;
        }
        doc.text(wLine, mL, y);
        y += 5.5;
      }
    }

    if (wordData.footerText) {
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(wordData.footerText, pageW / 2, pageH - 8, { align: 'center' });
    }
    doc.save(`${meta.display_name}_v${meta.current_version}.pdf`);
  };

  const pageWidthPx = wordData.pageSetup.orientation === 'landscape' ? 1056 : 816;

  return (
    <div className="flex flex-col h-[calc(100vh-110px)] min-h-[640px] bg-slate-100 border border-slate-200 rounded-xl shadow-sm overflow-hidden">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-slate-900 text-white border-b border-slate-800 print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (saveStatus === 'unsaved' && !window.confirm('You have unsaved changes. Leave without saving?')) return;
              onClose();
            }}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <FileText className="w-5 h-5 text-sky-400 shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm truncate">{meta.display_name}{meta.file_ext}</span>
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                v{meta.current_version}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {meta.folder_name || 'Document Library'} • {meta.category}
              {lastSavedAt ? ` • Last saved ${lastSavedAt}` : ''}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700">
            {saveStatus === 'saving' && (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                <span className="text-sky-300 font-medium">Saving...</span>
              </>
            )}
            {saveStatus === 'saved' && (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-300 font-medium">Saved (v{meta.current_version})</span>
              </>
            )}
            {saveStatus === 'unsaved' && (
              <>
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                <span className="text-amber-300 font-medium">Unsaved Changes</span>
              </>
            )}
            {saveStatus === 'failed' && (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                <span className="text-rose-300 font-medium">Save Failed</span>
                <button type="button" onClick={() => void performSave()} className="ml-1 underline text-white">
                  Retry
                </button>
              </>
            )}
          </div>

          <select
            value={autosaveSec}
            onChange={(e) => setAutosaveSec(Number(e.target.value))}
            className="text-xs bg-slate-800 text-slate-200 border border-slate-700 rounded-md px-2 py-1"
          >
            <option value={0}>Autosave: Off</option>
            <option value={30}>Autosave: 30s</option>
            <option value={60}>Autosave: 60s</option>
          </select>

          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => void performSave()}
                disabled={saveStatus === 'saving'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" /> Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setSaveAsName(`${meta.display_name} (Copy)`);
                  setSaveAsOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
              >
                <SaveAll className="w-3.5 h-3.5" /> Save As
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void loadVersions()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
          >
            <History className="w-3.5 h-3.5" /> History
          </button>

          <button
            type="button"
            onClick={() => void downloadOfficeVersion(meta.id, meta.current_version, `${meta.display_name}${meta.file_ext}`)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
          >
            <Download className="w-3.5 h-3.5" /> .docx
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
          >
            <Printer className="w-3.5 h-3.5" /> PDF
          </button>
        </div>
      </div>

      {/* Compatibility warnings & errors */}
      {(wordData.warnings.length > 0 || saveError) && (
        <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 space-y-1 print:hidden">
          {saveError && (
            <div className="flex items-center justify-between text-xs text-rose-700 font-medium">
              <span>{saveError}</span>
              <button type="button" onClick={() => void performSave()} className="px-2 py-0.5 rounded bg-rose-600 text-white">
                Retry Save
              </button>
            </div>
          )}
          {wordData.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 text-xs text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* Rich-Text Formatting Ribbon */}
      <div className="flex flex-wrap items-center gap-1 px-3 py-1.5 bg-white border-b border-slate-200 text-xs print:hidden">
        <button type="button" onClick={handleUndo} disabled={undoStack.length === 0} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-40" title="Undo">
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={handleRedo} disabled={redoStack.length === 0} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-40" title="Redo">
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <span className="h-4 w-px bg-slate-300 mx-1" />

        <select
          defaultValue="p"
          onChange={(e) => execFmt('formatBlock', `<${e.target.value}>`)}
          className="h-7 px-1.5 border border-slate-300 rounded bg-white text-xs"
          title="Paragraph / Heading Style"
        >
          <option value="p">Normal Text</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="h4">Heading 4</option>
        </select>

        <select
          defaultValue="Calibri"
          onChange={(e) => applyInlineStyleSpan(`font-family: ${e.target.value}`)}
          className="h-7 px-1.5 border border-slate-300 rounded bg-white text-xs"
        >
          <option value="Calibri">Calibri</option>
          <option value="Arial">Arial</option>
          <option value="Georgia">Georgia</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Courier New">Courier New</option>
        </select>

        <select
          defaultValue="11"
          onChange={(e) => applyInlineStyleSpan(`font-size: ${e.target.value}pt`)}
          className="h-7 px-1.5 border border-slate-300 rounded bg-white text-xs w-16"
        >
          {[9, 10, 11, 12, 14, 16, 18, 22, 26].map((pt) => (
            <option key={pt} value={pt}>{pt} pt</option>
          ))}
        </select>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        <button type="button" onClick={() => execFmt('bold')} className="p-1.5 rounded hover:bg-slate-100" title="Bold"><Bold className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('italic')} className="p-1.5 rounded hover:bg-slate-100" title="Italic"><Italic className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('underline')} className="p-1.5 rounded hover:bg-slate-100" title="Underline"><Underline className="w-3.5 h-3.5" /></button>

        <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer" title="Text Color">
          <span className="font-bold">A</span>
          <input type="color" defaultValue="#0F172A" onChange={(e) => applyInlineStyleSpan(`color: ${e.target.value}`)} className="w-4 h-4 p-0 border-0" />
        </label>
        <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100 cursor-pointer" title="Highlight Color">
          <span className="bg-yellow-200 px-1 rounded text-[10px]">HL</span>
          <input type="color" defaultValue="#FEF08A" onChange={(e) => applyInlineStyleSpan(`background-color: ${e.target.value}`)} className="w-4 h-4 p-0 border-0" />
        </label>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        <button type="button" onClick={() => execFmt('justifyLeft')} className="p-1.5 rounded hover:bg-slate-100" title="Align Left"><AlignLeft className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('justifyCenter')} className="p-1.5 rounded hover:bg-slate-100" title="Align Center"><AlignCenter className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('justifyRight')} className="p-1.5 rounded hover:bg-slate-100" title="Align Right"><AlignRight className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('justifyFull')} className="p-1.5 rounded hover:bg-slate-100" title="Justify"><AlignJustify className="w-3.5 h-3.5" /></button>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        <button type="button" onClick={() => execFmt('insertUnorderedList')} className="p-1.5 rounded hover:bg-slate-100" title="Bulleted List"><List className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => execFmt('insertOrderedList')} className="p-1.5 rounded hover:bg-slate-100" title="Numbered List"><ListOrdered className="w-3.5 h-3.5" /></button>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        <button type="button" onClick={() => setTableModalOpen(true)} className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100" title="Insert Table">
          <Table className="w-3.5 h-3.5" /> Table
        </button>
        <button type="button" onClick={handleAddTableRow} className="px-2 py-1 rounded hover:bg-slate-100 text-slate-700" title="Add Row to Current Table">
          +Table Row
        </button>
        <button type="button" onClick={handleInsertPageBreak} className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100" title="Insert Page Break">
          <SeparatorHorizontal className="w-3.5 h-3.5" /> Page Break
        </button>
        <button type="button" onClick={() => setShowPageSetup((v) => !v)} className={`inline-flex items-center gap-1 px-2 py-1 rounded ${showPageSetup ? 'bg-slate-800 text-white' : 'hover:bg-slate-100'}`}>
          <Settings2 className="w-3.5 h-3.5" /> Page Setup
        </button>
        <button type="button" onClick={() => setShowFindBar((v) => !v)} className={`inline-flex items-center gap-1 px-2 py-1 rounded ${showFindBar ? 'bg-slate-800 text-white' : 'hover:bg-slate-100'}`}>
          <Search className="w-3.5 h-3.5" /> Find &amp; Replace
        </button>
        <input
          type="text"
          value={changeNote}
          onChange={(e) => setChangeNote(e.target.value)}
          placeholder="Optional version note..."
          className="ml-auto hidden lg:block w-44 px-2 py-1 border border-slate-200 rounded text-xs"
        />
      </div>

      {/* Optional Find & Replace Bar */}
      {showFindBar && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-sky-50 border-b border-sky-200 text-xs print:hidden">
          <input value={findText} onChange={(e) => setFindText(e.target.value)} placeholder="Find text..." className="px-2 py-1 border border-slate-300 rounded bg-white w-44" />
          <input value={replaceText} onChange={(e) => setReplaceText(e.target.value)} placeholder="Replace with..." className="px-2 py-1 border border-slate-300 rounded bg-white w-44" />
          <button type="button" onClick={handleFindReplaceAll} className="px-2.5 py-1 rounded bg-slate-800 text-white font-medium">
            Replace All
          </button>
        </div>
      )}

      {/* Optional Page Setup Bar */}
      {showPageSetup && (
        <div className="flex flex-wrap items-center gap-3 px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs print:hidden">
          <label className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">Orientation:</span>
            <select
              value={wordData.pageSetup.orientation}
              onChange={(e) => {
                setWordData((prev) => ({
                  ...prev,
                  pageSetup: { ...prev.pageSetup, orientation: e.target.value === 'landscape' ? 'landscape' : 'portrait' },
                }));
                setSaveStatus('unsaved');
              }}
              className="px-2 py-1 border border-slate-300 rounded bg-white"
            >
              <option value="portrait">Portrait (A4)</option>
              <option value="landscape">Landscape (A4)</option>
            </select>
          </label>
          {(['marginTopMm', 'marginRightMm', 'marginBottomMm', 'marginLeftMm'] as const).map((key) => (
            <label key={key} className="flex items-center gap-1">
              <span className="text-slate-600 capitalize">{key.replace('margin', '').replace('Mm', '')} (mm):</span>
              <input
                type="number"
                min={5}
                max={60}
                value={wordData.pageSetup[key]}
                onChange={(e) => {
                  const v = Math.max(5, Math.min(60, Number(e.target.value) || 20));
                  setWordData((prev) => ({ ...prev, pageSetup: { ...prev.pageSetup, [key]: v } }));
                  setSaveStatus('unsaved');
                }}
                className="w-14 px-1.5 py-0.5 border border-slate-300 rounded bg-white"
              />
            </label>
          ))}
        </div>
      )}

      {/* Paper Canvas Viewport */}
      <div className="flex-1 overflow-auto p-4 md:p-8 flex justify-center">
        <div
          style={{
            width: pageWidthPx,
            maxWidth: '100%',
            paddingTop: `${Math.max(16, wordData.pageSetup.marginTopMm * 2)}px`,
            paddingRight: `${Math.max(16, wordData.pageSetup.marginRightMm * 2)}px`,
            paddingBottom: `${Math.max(16, wordData.pageSetup.marginBottomMm * 2)}px`,
            paddingLeft: `${Math.max(16, wordData.pageSetup.marginLeftMm * 2)}px`,
          }}
          className="bg-white shadow-md border border-slate-200 min-h-[960px] flex flex-col justify-between rounded-xs"
        >
          {/* Editable Header */}
          <div className="pb-3 mb-4 border-b border-dashed border-slate-200">
            <input
              type="text"
              disabled={!canEdit}
              value={wordData.headerText}
              onChange={(e) => {
                setWordData((prev) => ({ ...prev, headerText: e.target.value }));
                setSaveStatus('unsaved');
              }}
              placeholder="Document Header (e.g. M/s Gulshan Kumar — Work Order Ref)"
              className="w-full text-right text-xs text-slate-500 bg-transparent outline-none focus:text-slate-800"
            />
          </div>

          {/* Rich Text Editable Body */}
          <div
            ref={editorRef}
            contentEditable={canEdit}
            suppressContentEditableWarning
            onInput={() => syncFromEditor(false)}
            className="flex-1 outline-none prose prose-slate max-w-none text-slate-900 leading-relaxed [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mb-3 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:mb-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_table]:w-full [&_table]:border-collapse [&_hr]:my-6 [&_hr]:border-t-2 [&_hr]:border-dashed [&_hr]:border-sky-400"
          />

          {/* Editable Footer */}
          <div className="pt-3 mt-6 border-t border-dashed border-slate-200">
            <input
              type="text"
              disabled={!canEdit}
              value={wordData.footerText}
              onChange={(e) => {
                setWordData((prev) => ({ ...prev, footerText: e.target.value }));
                setSaveStatus('unsaved');
              }}
              placeholder="Document Footer (e.g. Confidential • GK CMS)"
              className="w-full text-center text-xs text-slate-500 bg-transparent outline-none focus:text-slate-800"
            />
          </div>
        </div>
      </div>

      {/* Insert Table Modal */}
      <Modal open={tableModalOpen} onClose={() => setTableModalOpen(false)} title="Insert Table">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Rows</label>
              <input type="number" min={1} max={30} value={tableRows} onChange={(e) => setTableRows(Number(e.target.value))} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Columns</label>
              <input type="number" min={1} max={12} value={tableCols} onChange={(e) => setTableCols(Number(e.target.value))} className={inputCls} />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setTableModalOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="button" onClick={handleInsertTable} className={primaryBtnCls}>Insert Table</button>
          </div>
        </div>
      </Modal>

      {/* Conflict Resolution Modal */}
      <Modal open={Boolean(conflict)} onClose={() => setConflict(null)} title="Version Conflict Detected">
        {conflict && (
          <div className="space-y-4">
            <InlineAlert type="error" message={conflict.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => void handleReloadLatest()} className={secondaryBtnCls}>
                <RefreshCw className="w-4 h-4" /> Reload Latest (v{conflict.current_version})
              </button>
              <button
                type="button"
                onClick={() => void performSave({ forceOverwrite: true, note: `Resolved conflict over v${conflict.current_version}` })}
                className={primaryBtnCls}
              >
                <Save className="w-4 h-4" /> Save My Edits as v{conflict.current_version + 1}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Save As Modal */}
      <Modal open={saveAsOpen} onClose={() => setSaveAsOpen(false)} title="Save As New Word Document">
        <form onSubmit={handleSaveAs} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">New Document Name</label>
            <input required value={saveAsName} onChange={(e) => setSaveAsName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Target Folder</label>
            <select value={saveAsFolderId} onChange={(e) => setSaveAsFolderId(Number(e.target.value))} className={inputCls}>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setSaveAsOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" disabled={saveAsSaving} className={primaryBtnCls}>
              {saveAsSaving ? 'Saving...' : 'Save Copy'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Version History Modal */}
      <Modal open={versionsOpen} onClose={() => { setVersionsOpen(false); setPreviewVersion(null); }} title={`Version History — ${meta.display_name}`} maxWidth="max-w-3xl">
        <div className="space-y-4">
          {loadingVersions ? (
            <div className="py-8 text-center text-sm text-slate-500">Loading version history...</div>
          ) : (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-72 overflow-y-auto">
              {versions.map((v) => (
                <div key={v.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="flex items-center gap-2 font-semibold text-slate-900">
                      <span>Version {v.version_number}</span>
                      {v.version_number === meta.current_version && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">Current</span>
                      )}
                      <span className="text-slate-400 font-normal">{formatFileSize(v.size_bytes)}</span>
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      {v.created_by_name || 'System'} • {v.created_at}
                      {v.change_note ? ` — ${v.change_note}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => void handlePreviewVersion(v.version_number)} className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100">
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadOfficeVersion(meta.id, v.version_number, `${meta.display_name}_v${v.version_number}${v.file_ext}`)}
                      className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100"
                    >
                      Download
                    </button>
                    {canEdit && v.version_number !== meta.current_version && (
                      <button
                        type="button"
                        onClick={() => void handleRestoreVersion(v.version_number)}
                        className="px-2 py-1 rounded bg-sky-600 text-white hover:bg-sky-500"
                      >
                        Restore as Latest
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {previewVersion && (
            <div className="border border-sky-200 bg-sky-50/50 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-sky-900">
                <span>Read-Only Preview: Version {previewVersion.version_number}</span>
                <button type="button" onClick={() => setPreviewVersion(null)} className="text-slate-500 hover:text-slate-800">Close Preview</button>
              </div>
              <div
                className="max-h-64 overflow-auto bg-white border border-slate-200 rounded p-4 prose prose-sm max-w-none"
                dangerouslySetInnerHTML={{ __html: sanitizeWordHtmlClient(previewVersion.word.html) }}
              />
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
