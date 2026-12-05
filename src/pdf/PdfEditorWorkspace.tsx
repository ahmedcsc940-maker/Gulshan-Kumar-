import React, { useEffect, useRef, useState } from 'react';
import {
  Type,
  Highlighter,
  PenTool,
  Pencil,
  Upload,
  Download,
  Trash2,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  FileText,
  Droplets,
  Hash,
  X,
} from 'lucide-react';
import {
  deleteTempOutput,
  postFormWithProgress,
  triggerFileDownload,
  type EditorRenderResult,
  type PdfProcessResult,
  type UploadProgressState,
} from './pdfApi';
import { formatFileSize } from './toolsCatalog';

type EditorMode = 'text' | 'draw' | 'signature' | 'highlight';

interface DrawingAnnotation {
  id: string;
  page: number;
  dataUrl: string;
  color: string;
  strokeWidth: number;
}

interface TextAnnotation {
  id: string;
  page: number;
  text: string;
  xNorm: number;
  yNorm: number;
  fontSize: number;
  color: string;
  bold: boolean;
}

interface HighlightAnnotation {
  id: string;
  page: number;
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  color: string;
  opacity: number;
}

interface SignatureAnnotation {
  id: string;
  page: number;
  dataUrl: string;
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
}

const TEXT_COLORS = [
  { label: 'Ink Slate', hex: '#0f172a' },
  { label: 'Royal Blue', hex: '#1d4ed8' },
  { label: 'Crimson', hex: '#dc2626' },
  { label: 'Forest Green', hex: '#15803d' },
];

const HIGHLIGHT_COLORS = [
  { label: 'Yellow', hex: '#facc15' },
  { label: 'Sky Blue', hex: '#60a5fa' },
  { label: 'Mint', hex: '#4ade80' },
  { label: 'Coral', hex: '#fb7185' },
];

export function PdfEditorWorkspace() {
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [renderInfo, setRenderInfo] = useState<EditorRenderResult | null>(null);
  const [pageOrder, setPageOrder] = useState<number[]>([]);
  const [activeOrigPage, setActiveOrigPage] = useState<number>(1);
  const [mode, setMode] = useState<EditorMode>('text');
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Text settings
  const [draftText, setDraftText] = useState('Approved');
  const [draftFontSize, setDraftFontSize] = useState(16);
  const [draftColor, setDraftColor] = useState('#1d4ed8');
  const [draftBold, setDraftBold] = useState(false);

  // Highlight settings
  const [highlightColor, setHighlightColor] = useState('#facc15');
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);

  // Signature pad state
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawingSig, setIsDrawingSig] = useState(false);
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);
  const [sigModalOpen, setSigModalOpen] = useState(false);

  // Freehand draw settings
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawColor, setDrawColor] = useState('#1d4ed8');
  const [drawWidth, setDrawWidth] = useState(4);
  const isDrawingPageRef = useRef(false);
  const hasPageStrokeRef = useRef(false);

  // Watermark & page numbers
  const [watermarkText, setWatermarkText] = useState('');
  const [pageNumbersEnabled, setPageNumbersEnabled] = useState(false);
  const [pageNumberPos, setPageNumberPos] = useState<'bottom-center' | 'bottom-right' | 'top-right'>('bottom-center');

  // Annotations
  const [texts, setTexts] = useState<TextAnnotation[]>([]);
  const [highlights, setHighlights] = useState<HighlightAnnotation[]>([]);
  const [signatures, setSignatures] = useState<SignatureAnnotation[]>([]);
  const [drawings, setDrawings] = useState<DrawingAnnotation[]>([]);

  // Processing state
  const [loadingRender, setLoadingRender] = useState(false);
  const [progress, setProgress] = useState<UploadProgressState>({ phase: 'idle', percent: 0 });
  const [result, setResult] = useState<PdfProcessResult | null>(null);
  const [deletedOnServer, setDeletedOnServer] = useState(false);
  const [error, setError] = useState('');

  const pageStageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function handleLoadPdf(file: File) {
    setError('');
    setResult(null);
    setDeletedOnServer(false);
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setError('Please select a valid PDF document (.pdf).');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('PDF file exceeds the 50 MB size limit.');
      return;
    }

    setSourceFile(file);
    setLoadingRender(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const rendered = await postFormWithProgress<EditorRenderResult>('/api/pdf/editor/render', fd);
      setRenderInfo(rendered);
      const initialOrder = rendered.pages.map((p) => p.pageNumber);
      setPageOrder(initialOrder);
      setActiveOrigPage(initialOrder[0] || 1);
      setTexts([]);
      setHighlights([]);
      setSignatures([]);
      setDrawings([]);
    } catch (err: unknown) {
      setSourceFile(null);
      setRenderInfo(null);
      setError(err instanceof Error ? err.message : 'Failed to load PDF for editing.');
    } finally {
      setLoadingRender(false);
    }
  }

  function handleReset() {
    setSourceFile(null);
    setRenderInfo(null);
    setPageOrder([]);
    setTexts([]);
    setHighlights([]);
    setSignatures([]);
    setDrawings([]);
    setWatermarkText('');
    setPageNumbersEnabled(false);
    setResult(null);
    setDeletedOnServer(false);
    setError('');
    setProgress({ phase: 'idle', percent: 0 });
  }

  function movePage(index: number, delta: -1 | 1) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= pageOrder.length) return;
    setPageOrder((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }

  function removePageAt(index: number) {
    if (pageOrder.length <= 1) {
      setError('A PDF must retain at least one page.');
      return;
    }
    setPageOrder((prev) => {
      const copy = prev.filter((_, i) => i !== index);
      if (!copy.includes(activeOrigPage)) {
        setActiveOrigPage(copy[0]);
      }
      return copy;
    });
  }

  function getNormCoords(e: React.MouseEvent<HTMLDivElement>): { x: number; y: number } | null {
    const rect = pageStageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }

  function handleStageMouseDown(e: React.MouseEvent<HTMLDivElement>) {
    const pos = getNormCoords(e);
    if (!pos) return;
    if (mode === 'highlight') {
      setDragStart(pos);
      setDragCurrent(pos);
    }
  }

  function handleStageMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    if (mode !== 'highlight' || !dragStart) return;
    const pos = getNormCoords(e);
    if (pos) setDragCurrent(pos);
  }

  function handleStageMouseUp(e: React.MouseEvent<HTMLDivElement>) {
    const pos = getNormCoords(e);
    if (!pos) return;

    if (mode === 'highlight' && dragStart) {
      const xNorm = Math.min(dragStart.x, pos.x);
      const yNorm = Math.min(dragStart.y, pos.y);
      const wNorm = Math.abs(pos.x - dragStart.x);
      const hNorm = Math.abs(pos.y - dragStart.y);
      setDragStart(null);
      setDragCurrent(null);

      if (wNorm > 0.015 && hNorm > 0.008) {
        setHighlights((prev) => [
          ...prev,
          {
            id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            page: activeOrigPage,
            xNorm,
            yNorm,
            wNorm,
            hNorm,
            color: highlightColor,
            opacity: 0.38,
          },
        ]);
      }
      return;
    }

    if (mode === 'text') {
      const text = draftText.trim();
      if (!text) {
        setError('Enter text in the toolbar before clicking on the page.');
        return;
      }
      setError('');
      setTexts((prev) => [
        ...prev,
        {
          id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          page: activeOrigPage,
          text,
          xNorm: Math.min(0.92, pos.x),
          yNorm: Math.min(0.95, pos.y),
          fontSize: draftFontSize,
          color: draftColor,
          bold: draftBold,
        },
      ]);
      return;
    }

    if (mode === 'signature') {
      if (!signatureDataUrl) {
        setSigModalOpen(true);
        return;
      }
      setSignatures((prev) => [
        ...prev,
        {
          id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          page: activeOrigPage,
          dataUrl: signatureDataUrl,
          xNorm: Math.max(0, Math.min(0.72, pos.x - 0.13)),
          yNorm: Math.max(0, Math.min(0.88, pos.y - 0.05)),
          wNorm: 0.26,
          hNorm: 0.095,
        },
      ]);
    }
  }

  // Direct-on-PDF freehand Draw handlers
  function getDrawPos(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = drawCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function handleDrawPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (mode !== 'draw') return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    e.stopPropagation();
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getDrawPos(e);
    ctx.strokeStyle = drawColor;
    ctx.lineWidth = drawWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.1, y + 0.1);
    ctx.stroke();
    isDrawingPageRef.current = true;
    hasPageStrokeRef.current = true;
  }

  function handleDrawPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingPageRef.current || mode !== 'draw') return;
    const canvas = drawCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    e.stopPropagation();
    const { x, y } = getDrawPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    hasPageStrokeRef.current = true;
  }

  function handleDrawPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingPageRef.current) return;
    e.stopPropagation();
    isDrawingPageRef.current = false;
    const canvas = drawCanvasRef.current;
    if (!canvas || !hasPageStrokeRef.current) return;
    hasPageStrokeRef.current = false;
    const dataUrl = canvas.toDataURL('image/png');
    setDrawings((prev) => [
      ...prev,
      {
        id: `drw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        page: activeOrigPage,
        dataUrl,
        color: drawColor,
        strokeWidth: drawWidth,
      },
    ]);
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  // Signature canvas handlers
  function getCanvasPos(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = sigCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function handleSigPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCanvasPos(e);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawingSig(true);
  }

  function handleSigPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingSig) return;
    const canvas = sigCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { x, y } = getCanvasPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  }

  function handleSigPointerUp() {
    setIsDrawingSig(false);
  }

  function clearSigCanvas() {
    const canvas = sigCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function saveDrawnSignature() {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    setSignatureDataUrl(canvas.toDataURL('image/png'));
    setSigModalOpen(false);
    setMode('signature');
  }

  useEffect(() => {
    if (sigModalOpen) {
      setTimeout(() => clearSigCanvas(), 30);
    }
  }, [sigModalOpen]);

  async function handleExportEditedPdf() {
    if (!sourceFile) return;
    setError('');
    setResult(null);
    setDeletedOnServer(false);
    setProgress({ phase: 'uploading', percent: 5 });

    try {
      const fd = new FormData();
      fd.append('file', sourceFile);
      fd.append(
        'operations',
        JSON.stringify({
          texts,
          highlights,
          signatures,
          drawings: drawings.map((d) => ({ page: d.page, dataUrl: d.dataUrl })),
          watermark: watermarkText.trim() ? { text: watermarkText.trim(), opacity: 0.16, fontSize: 44 } : null,
          pageNumbers: pageNumbersEnabled
            ? { enabled: true, position: pageNumberPos, startFrom: 1 }
            : null,
          pageOrder,
        })
      );

      const res = await postFormWithProgress<PdfProcessResult>('/api/pdf/editor/apply', fd, setProgress);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save edited PDF.');
      setProgress({ phase: 'idle', percent: 0 });
    }
  }

  async function handleDeleteNow() {
    if (!result) return;
    await deleteTempOutput(result.token);
    setDeletedOnServer(true);
  }

  const activePageMeta = renderInfo?.pages.find((p) => p.pageNumber === activeOrigPage) || null;
  const pageTexts = texts.filter((t) => t.page === activeOrigPage);
  const pageHighlights = highlights.filter((h) => h.page === activeOrigPage);
  const pageSignatures = signatures.filter((s) => s.page === activeOrigPage);
  const pageDrawings = drawings.filter((d) => d.page === activeOrigPage);
  const totalEdits =
    texts.length +
    highlights.length +
    signatures.length +
    drawings.length +
    (watermarkText.trim() ? 1 : 0) +
    (pageNumbersEnabled ? 1 : 0);

  // Upload screen before a PDF is loaded (keeps BluePDF top toolbar + Document Pages sidebar visible)
  if (!renderInfo) {
    return (
      <div className="pdf-editor-workspace space-y-4">
        {/* Top BluePDF Editor Toolbar */}
        <div
          role="toolbar"
          aria-label="PDF Editor Toolbar"
          className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'text' as const, label: 'Text', icon: <Type className="w-3.5 h-3.5" /> },
                { id: 'draw' as const, label: 'Draw', icon: <Pencil className="w-3.5 h-3.5" /> },
                { id: 'signature' as const, label: 'Signature', icon: <PenTool className="w-3.5 h-3.5" /> },
                { id: 'highlight' as const, label: 'Highlight', icon: <Highlighter className="w-3.5 h-3.5" /> },
              ]
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                aria-pressed={mode === btn.id}
                onClick={() => setMode(btn.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  mode === btn.id
                    ? 'bg-[#1D4ED8] text-white shadow-sm'
                    : 'bg-slate-50 text-slate-700 border border-slate-200 hover:border-[#1D4ED8]/40 hover:text-[#1D4ED8]'
                }`}
              >
                {btn.icon}
                {btn.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loadingRender}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Select PDF File
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2.5 px-4 py-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Document Pages Sidebar */}
          <aside
            aria-label="Document Pages"
            className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-[#1D4ED8]" />
                Document Pages
              </span>
              <span className="text-[11px] font-mono text-slate-400">0</span>
            </div>
            <div className="py-10 px-3 text-center text-xs text-slate-500">
              Document page thumbnails will appear here once you upload a PDF.
            </div>
          </aside>

          {/* Dropzone Stage */}
          <div className="lg:col-span-9">

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingOver(true);
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingOver(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void handleLoadPdf(dropped);
          }}
          onClick={() => !loadingRender && fileInputRef.current?.click()}
          className={`cursor-pointer rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors ${
            isDraggingOver
              ? 'border-[#1D4ED8] bg-[#EFF6FF]'
              : 'border-slate-300 bg-white hover:border-[#2563EB] hover:bg-slate-50/70'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadPdf(f);
              e.target.value = '';
            }}
          />
          {loadingRender ? (
            <div className="space-y-3">
              <Loader2 className="w-10 h-10 text-[#1D4ED8] animate-spin mx-auto" />
              <div className="text-base font-semibold text-slate-900">Rendering PDF pages on server...</div>
              <p className="text-sm text-slate-500">Generating crisp page previews for interactive editing.</p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="w-12 h-12 rounded-xl bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center mx-auto">
                <Upload className="w-6 h-6" />
              </div>
              <div className="text-lg font-semibold text-slate-900">Drop a PDF here to open the Editor</div>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Add custom text, translucent highlights, hand-drawn signatures, watermarks, page numbers, or reorder
                pages. Max 50 MB.
              </p>
              <div className="pt-2">
                <span className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors">
                  Select PDF File
                </span>
              </div>
            </div>
          )}
        </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pdf-editor-workspace space-y-5">
      {error && (
        <div className="flex items-center justify-between gap-2.5 px-4 py-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError('')} className="text-red-700 hover:text-red-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Result Banner if Saved */}
      {result && (
        <div className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-slate-900">Edited PDF ready for download</div>
              <div className="text-xs text-slate-600 mt-0.5 font-mono tabular-nums">
                {result.fileName} · {result.pageCount} page(s) · {formatFileSize(result.outputSize)}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!deletedOnServer ? (
              <>
                <button
                  type="button"
                  onClick={() => triggerFileDownload(result.downloadUrl, result.fileName)}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Download Edited PDF
                </button>
                <button
                  type="button"
                  onClick={handleDeleteNow}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Now
                </button>
              </>
            ) : (
              <span className="text-xs font-medium text-emerald-700">Temporary file deleted from server.</span>
            )}
          </div>
        </div>
      )}

      {/* Editor Toolbar */}
      <div
        role="toolbar"
        aria-label="PDF Editor Toolbar"
        className="bg-white border border-slate-200 rounded-xl p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'text' as const, label: 'Text', icon: <Type className="w-3.5 h-3.5" /> },
                { id: 'draw' as const, label: 'Draw', icon: <Pencil className="w-3.5 h-3.5" /> },
                { id: 'signature' as const, label: 'Signature', icon: <PenTool className="w-3.5 h-3.5" /> },
                { id: 'highlight' as const, label: 'Highlight', icon: <Highlighter className="w-3.5 h-3.5" /> },
              ]
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                aria-pressed={mode === btn.id}
                onClick={() => setMode(btn.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  mode === btn.id
                    ? 'bg-[#1D4ED8] text-white shadow-sm'
                    : 'bg-slate-50 text-slate-700 border border-slate-200 hover:border-[#1D4ED8]/40 hover:text-[#1D4ED8]'
                }`}
              >
                {btn.icon}
                {btn.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Change File
            </button>
            <button
              type="button"
              disabled={progress.phase === 'uploading' || progress.phase === 'processing'}
              onClick={handleExportEditedPdf}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {progress.phase === 'uploading' || progress.phase === 'processing' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving ({progress.percent}%)
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  Apply Edits &amp; Export ({totalEdits})
                </>
              )}
            </button>
          </div>
        </div>

        {/* Active Tool Controls */}
        {mode === 'text' && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <input
              type="text"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder="Type text to stamp, then click anywhere on the page..."
              className="flex-1 min-w-[220px] px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#1D4ED8]"
            />
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-500">Size</label>
              <select
                value={draftFontSize}
                onChange={(e) => setDraftFontSize(Number(e.target.value))}
                className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                {[10, 12, 14, 16, 20, 24, 30, 36].map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} pt
                  </option>
                ))}
              </select>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={draftBold}
                onChange={(e) => setDraftBold(e.target.checked)}
                className="rounded border-slate-300 text-[#1D4ED8]"
              />
              Bold
            </label>
            <div className="flex items-center gap-1.5">
              {TEXT_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  title={c.label}
                  onClick={() => setDraftColor(c.hex)}
                  style={{ backgroundColor: c.hex }}
                  className={`w-6 h-6 rounded-full border-2 transition-transform ${
                    draftColor === c.hex ? 'border-slate-900 scale-110' : 'border-white ring-1 ring-slate-300'
                  }`}
                />
              ))}
            </div>
            <span className="text-xs text-slate-500">Click anywhere on the page preview below to place text.</span>
          </div>
        )}

        {mode === 'draw' && (
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-700 mr-1">Ink Color:</span>
              {TEXT_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  title={c.label}
                  onClick={() => setDrawColor(c.hex)}
                  style={{ backgroundColor: c.hex }}
                  className={`w-6 h-6 rounded-full border-2 transition-transform ${
                    drawColor === c.hex ? 'border-slate-900 scale-110' : 'border-white ring-1 ring-slate-300'
                  }`}
                />
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-700">Stroke:</span>
              {[2, 4, 6, 9].map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setDrawWidth(w)}
                  className={`px-2 py-1 text-xs font-mono rounded-md border ${
                    drawWidth === w
                      ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {w}px
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500">Drag directly on the PDF page below to draw freehand strokes.</span>
          </div>
        )}

        {mode === 'highlight' && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-xs font-medium text-slate-700">Highlight Color:</span>
            <div className="flex items-center gap-2">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  onClick={() => setHighlightColor(c.hex)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border ${
                    highlightColor === c.hex
                      ? 'border-[#1D4ED8] bg-[#EFF6FF] text-slate-900'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  <span className="w-3 h-3 rounded-sm" style={{ backgroundColor: c.hex }} />
                  {c.label}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500">Click and drag across the PDF page below to draw a highlight.</span>
          </div>
        )}

        {mode === 'signature' && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setSigModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] hover:bg-[#DBEAFE] rounded-lg"
            >
              <PenTool className="w-3.5 h-3.5" />
              {signatureDataUrl ? 'Redraw Signature' : 'Draw Signature'}
            </button>
            {signatureDataUrl ? (
              <div className="flex items-center gap-3">
                <img
                  src={signatureDataUrl}
                  alt="Prepared signature"
                  className="h-9 px-2 bg-slate-50 border border-slate-200 rounded object-contain"
                />
                <span className="text-xs text-slate-600">Click anywhere on the PDF page below to stamp your signature.</span>
              </div>
            ) : (
              <span className="text-xs text-slate-500">Draw your signature first, then click on the page to place it.</span>
            )}
          </div>
        )}

        {/* Document-Wide Extras: Watermark & Page Numbers */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
          <div className="flex items-center gap-2">
            <Droplets className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="text"
              value={watermarkText}
              onChange={(e) => setWatermarkText(e.target.value)}
              placeholder="Optional diagonal watermark (e.g. CONFIDENTIAL)"
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={pageNumbersEnabled}
                onChange={(e) => setPageNumbersEnabled(e.target.checked)}
                className="rounded border-slate-300 text-[#1D4ED8]"
              />
              <Hash className="w-3.5 h-3.5 text-slate-400" />
              Add Page Numbers
            </label>
            {pageNumbersEnabled && (
              <select
                value={pageNumberPos}
                onChange={(e) =>
                  setPageNumberPos(e.target.value as 'bottom-center' | 'bottom-right' | 'top-right')
                }
                className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="bottom-center">Bottom Center</option>
                <option value="bottom-right">Bottom Right</option>
                <option value="top-right">Top Right</option>
              </select>
            )}
          </div>
        </div>
      </div>

      {/* Main Workspace: Left Page List + Center Interactive Stage + Right Page Annotations */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Document Pages Sidebar */}
        <aside
          aria-label="Document Pages"
          className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-3 space-y-2 max-h-[680px] overflow-y-auto"
        >
          <div className="flex items-center justify-between px-1 pb-2 border-b border-slate-100">
            <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#1D4ED8]" />
              Document Pages ({pageOrder.length})
            </span>
            <span className="text-[11px] text-slate-500">Reorder</span>
          </div>
          {pageOrder.map((origPage, idx) => {
            const pMeta = renderInfo.pages.find((p) => p.pageNumber === origPage);
            const active = origPage === activeOrigPage;
            return (
              <div
                key={`${origPage}-${idx}`}
                className={`p-2 rounded-lg border transition-colors ${
                  active ? 'border-[#1D4ED8] bg-[#EFF6FF]/60' : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveOrigPage(origPage)}
                  className="w-full text-left flex items-center gap-2.5"
                >
                  {pMeta?.previewUrl ? (
                    <img
                      src={pMeta.previewUrl}
                      alt={`Page ${origPage}`}
                      className="w-11 h-14 object-cover rounded border border-slate-200 bg-white shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-14 rounded border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0">
                      <FileText className="w-4 h-4 text-slate-400" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 tabular-nums">
                      Page {idx + 1} {origPage !== idx + 1 ? `(Orig #${origPage})` : ''}
                    </div>
                    {pMeta && (
                      <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {pMeta.widthPt} × {pMeta.heightPt} pt
                      </div>
                    )}
                  </div>
                </button>
                <div className="flex items-center justify-end gap-1 mt-1.5 pt-1.5 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => movePage(idx, -1)}
                    title="Move page up"
                    className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === pageOrder.length - 1}
                    onClick={() => movePage(idx, 1)}
                    title="Move page down"
                    className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={pageOrder.length <= 1}
                    onClick={() => removePageAt(idx)}
                    title="Remove page"
                    className="p-1 text-red-600 hover:text-red-800 disabled:opacity-30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </aside>

        {/* Center: Live Interactive PDF Canvas */}
        <div className="lg:col-span-6 bg-slate-100/90 border border-slate-200 rounded-xl p-4 flex flex-col items-center">
          <div className="w-full flex items-center justify-between text-xs text-slate-600 mb-3">
            <span className="font-medium text-slate-800 truncate">{renderInfo.fileName}</span>
            <span className="font-mono tabular-nums shrink-0">
              Viewing Original Page {activeOrigPage} / {renderInfo.pageCount}
            </span>
          </div>

          <div
            ref={pageStageRef}
            onMouseDown={handleStageMouseDown}
            onMouseMove={handleStageMouseMove}
            onMouseUp={handleStageMouseUp}
            className="relative w-full max-w-[580px] bg-white shadow-sm border border-slate-300 select-none overflow-hidden cursor-crosshair"
            style={{
              aspectRatio: activePageMeta ? `${activePageMeta.widthPt} / ${activePageMeta.heightPt}` : '595 / 842',
            }}
          >
            {activePageMeta?.previewUrl ? (
              <img
                src={activePageMeta.previewUrl}
                alt={`PDF page ${activeOrigPage}`}
                draggable={false}
                className="w-full h-full object-contain pointer-events-none block"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-slate-400">
                <FileText className="w-10 h-10 mb-2" />
                <p className="text-xs">Preview available for first 30 pages. Edits still apply accurately to this page.</p>
              </div>
            )}

            {/* Placed Highlights */}
            {pageHighlights.map((h) => (
              <div
                key={h.id}
                style={{
                  left: `${h.xNorm * 100}%`,
                  top: `${h.yNorm * 100}%`,
                  width: `${h.wNorm * 100}%`,
                  height: `${h.hNorm * 100}%`,
                  backgroundColor: h.color,
                  opacity: h.opacity,
                }}
                className="absolute pointer-events-none"
              />
            ))}

            {/* Active Drag Highlight Preview */}
            {dragStart && dragCurrent && (
              <div
                style={{
                  left: `${Math.min(dragStart.x, dragCurrent.x) * 100}%`,
                  top: `${Math.min(dragStart.y, dragCurrent.y) * 100}%`,
                  width: `${Math.abs(dragCurrent.x - dragStart.x) * 100}%`,
                  height: `${Math.abs(dragCurrent.y - dragStart.y) * 100}%`,
                  backgroundColor: highlightColor,
                  opacity: 0.35,
                }}
                className="absolute border border-[#1D4ED8] pointer-events-none"
              />
            )}

            {/* Placed Text Overlays */}
            {pageTexts.map((t) => (
              <div
                key={t.id}
                style={{
                  left: `${t.xNorm * 100}%`,
                  top: `${t.yNorm * 100}%`,
                  color: t.color,
                  fontSize: `${Math.max(10, t.fontSize * 0.85)}px`,
                  fontWeight: t.bold ? 700 : 500,
                }}
                className="absolute pointer-events-none leading-none whitespace-nowrap"
              >
                {t.text}
              </div>
            ))}

            {/* Placed Signatures */}
            {pageSignatures.map((s) => (
              <img
                key={s.id}
                src={s.dataUrl}
                alt="Placed signature"
                draggable={false}
                style={{
                  left: `${s.xNorm * 100}%`,
                  top: `${s.yNorm * 100}%`,
                  width: `${s.wNorm * 100}%`,
                  height: `${s.hNorm * 100}%`,
                }}
                className="absolute object-contain pointer-events-none"
              />
            ))}

            {/* Placed Freehand Drawings */}
            {pageDrawings.map((d) => (
              <img
                key={d.id}
                src={d.dataUrl}
                alt="Freehand drawing"
                draggable={false}
                className="absolute inset-0 w-full h-full pointer-events-none"
              />
            ))}

            {/* Interactive Freehand Draw Canvas Overlay */}
            {mode === 'draw' && (
              <canvas
                ref={drawCanvasRef}
                width={900}
                height={Math.max(
                  400,
                  Math.round(
                    activePageMeta ? (900 * activePageMeta.heightPt) / Math.max(1, activePageMeta.widthPt) : 1272
                  )
                )}
                onPointerDown={handleDrawPointerDown}
                onPointerMove={handleDrawPointerMove}
                onPointerUp={handleDrawPointerUp}
                onPointerCancel={handleDrawPointerUp}
                className="absolute inset-0 w-full h-full touch-none cursor-crosshair"
              />
            )}

            {/* Live Watermark Preview */}
            {watermarkText.trim() && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden">
                <span className="text-3xl font-bold text-[#1D4ED8]/20 -rotate-[35deg] whitespace-nowrap">
                  {watermarkText}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Current Page Annotations Inspector */}
        <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <span className="text-xs font-semibold text-slate-900">Edits on Page {activeOrigPage}</span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {pageTexts.length + pageHighlights.length + pageSignatures.length + pageDrawings.length}
            </span>
          </div>

          {pageTexts.length === 0 &&
          pageHighlights.length === 0 &&
          pageSignatures.length === 0 &&
          pageDrawings.length === 0 ? (
            <p className="text-xs text-slate-500 leading-relaxed">
              No annotations placed on this page yet. Choose Text, Draw, Signature, or Highlight in the toolbar above.
            </p>
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto">
              {pageTexts.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-2 p-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{t.text}</div>
                    <div className="text-[11px] text-slate-500">Text · {t.fontSize}pt</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTexts((prev) => prev.filter((x) => x.id !== t.id))}
                    className="p-1 text-red-600 hover:text-red-800 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {pageHighlights.map((h, i) => (
                <div
                  key={h.id}
                  className="flex items-center justify-between gap-2 p-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-3.5 h-3.5 rounded-sm shrink-0" style={{ backgroundColor: h.color }} />
                    <span className="font-medium text-slate-800">Highlight #{i + 1}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHighlights((prev) => prev.filter((x) => x.id !== h.id))}
                    className="p-1 text-red-600 hover:text-red-800 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {pageSignatures.map((s, i) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-2 p-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <span className="font-medium text-slate-800">Signature #{i + 1}</span>
                  <button
                    type="button"
                    onClick={() => setSignatures((prev) => prev.filter((x) => x.id !== s.id))}
                    className="p-1 text-red-600 hover:text-red-800 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {pageDrawings.map((d, i) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 p-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: d.color }} />
                    <span className="font-medium text-slate-800">Drawing #{i + 1}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrawings((prev) => prev.filter((x) => x.id !== d.id))}
                    className="p-1 text-red-600 hover:text-red-800 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Signature Drawing Modal */}
      {sigModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">Draw Your Signature</h3>
              <button
                type="button"
                onClick={() => setSigModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-500">Sign below using your mouse, trackpad, or finger.</p>
              <canvas
                ref={sigCanvasRef}
                width={420}
                height={160}
                onPointerDown={handleSigPointerDown}
                onPointerMove={handleSigPointerMove}
                onPointerUp={handleSigPointerUp}
                onPointerLeave={handleSigPointerUp}
                className="w-full h-40 bg-slate-50 border border-slate-300 rounded-lg touch-none cursor-crosshair"
              />
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={clearSigCanvas}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Clear Pad
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSigModalOpen(false)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={saveDrawnSignature}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                  >
                    Use Signature
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
