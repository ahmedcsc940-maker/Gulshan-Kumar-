import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileImage,
  FilePenLine,
  FilePlus2,
  FileStack,
  FileText,
  Highlighter,
  ImagePlus,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  PenTool,
  Pencil,
  RotateCcw,
  RotateCw,
  Scissors,
  Sparkles,
  Stamp,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { AiPdfEditorPanel } from './AiPdfEditorPanel';
import { formatBytes } from '../lib/exportUtils';
import {
  applyEditorAnnotations,
  buildJpgZip,
  buildSplitZip,
  bytesToPdfBlob,
  compressPdf,
  convertImagesToPdf,
  convertPdfToJpgImages,
  inspectPdf,
  mergePdfFiles,
  protectPdfWithPassword,
  readFileAsUint8Array,
  renderAllPdfThumbnails,
  renderPdfPageToImage,
  resizePdfPages,
  rotatePdfPages,
  sanitizeBaseName,
  splitPdfFile,
  triggerBlobDownload,
  unlockAuthorizedPdf,
  type CompressionPreset,
  type CompressResult,
  type EditorAnnotation,
  type PdfFileInfo,
  type RenderedPageImage,
  type ResizePreset,
  type SplitPdfOutput,
} from '../lib/pdfToolsEngine';
import {
  FileInputWithRemove,
  InlineAlert,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
  SectionHeader,
  StatCell,
} from './ui';

type PdfToolId =
  | 'ai-editor'
  | 'editor'
  | 'pdf-to-jpg'
  | 'jpg-to-pdf'
  | 'resize'
  | 'compress'
  | 'merge'
  | 'split'
  | 'rotate'
  | 'protect'
  | 'unlock';

const TOOL_CATALOG: Array<{
  id: PdfToolId;
  label: string;
  shortDesc: string;
  icon: React.ReactNode;
}> = [
  { id: 'ai-editor', label: 'AI PDF Editor', shortDesc: 'AI analyze, rewrite, translate & overlays', icon: <Sparkles className="w-4 h-4" /> },
  { id: 'editor', label: 'Visual PDF Editor', shortDesc: 'Add text, stamps, boxes & signatures', icon: <FilePenLine className="w-4 h-4" /> },
  { id: 'pdf-to-jpg', label: 'PDF to JPG', shortDesc: 'Export pages as high-res JPG / ZIP', icon: <FileImage className="w-4 h-4" /> },
  { id: 'jpg-to-pdf', label: 'JPG to PDF', shortDesc: 'Convert JPG / PNG images into PDF', icon: <ImagePlus className="w-4 h-4" /> },
  { id: 'resize', label: 'PDF Resize', shortDesc: 'Scale pages to A4, Letter, or custom mm', icon: <Maximize2 className="w-4 h-4" /> },
  { id: 'compress', label: 'PDF Compress', shortDesc: 'Reduce PDF file size for uploads', icon: <Minimize2 className="w-4 h-4" /> },
  { id: 'merge', label: 'Merge PDF', shortDesc: 'Combine multiple PDFs in chosen order', icon: <FileStack className="w-4 h-4" /> },
  { id: 'split', label: 'Split PDF', shortDesc: 'Extract pages or split by page ranges', icon: <Scissors className="w-4 h-4" /> },
  { id: 'rotate', label: 'Rotate PDF', shortDesc: 'Rotate all or individual pages visually', icon: <RotateCw className="w-4 h-4" /> },
  { id: 'protect', label: 'Protect PDF', shortDesc: 'Encrypt PDF with password & permissions', icon: <Lock className="w-4 h-4" /> },
  { id: 'unlock', label: 'Unlock PDF', shortDesc: 'Remove password on authorized PDFs', icon: <LockOpen className="w-4 h-4" /> },
];

export function PdfToolsModule() {
  const [activeTool, setActiveTool] = useState<PdfToolId>('ai-editor');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [aiCanvasTransfer, setAiCanvasTransfer] = useState<{
    file: File;
    annotations: EditorAnnotation[];
    nonce: number;
  } | null>(null);

  function switchTool(tool: PdfToolId) {
    setActiveTool(tool);
    setError('');
    setSuccess('');
  }

  function handleApplyAiAnnotationsToCanvas(file: File, annotations: EditorAnnotation[]) {
    setAiCanvasTransfer({ file, annotations, nonce: Date.now() });
    setActiveTool('editor');
    setError('');
    setSuccess(
      `Loaded ${annotations.length} AI-generated annotation(s) onto "${file.name}" in the Visual PDF Editor. Review and click Export Edited PDF.`
    );
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title="AI PDF Editor & PDF Tools Workbench"
        subtitle="AI-powered PDF editing, translation, extraction, and visual annotation tools for contractor bills, work orders, KYC scans, and official documents."
      />

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Clean segmented tool selector grid */}
      <div className="bg-white border border-slate-200 rounded-lg p-2">
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-1.5">
          {TOOL_CATALOG.map((tool) => {
            const active = activeTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => switchTool(tool.id)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-md text-left transition-colors ${
                  active
                    ? 'bg-[#0B4EA2] text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className={`shrink-0 ${active ? 'text-white' : 'text-[#0B4EA2]'}`}>{tool.icon}</span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold truncate whitespace-nowrap">{tool.label}</span>
                  <span
                    className={`block text-[11px] truncate ${
                      active ? 'text-white/80' : 'text-slate-500'
                    }`}
                  >
                    {tool.shortDesc}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Tool Panel */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6">
        {activeTool === 'ai-editor' && (
          <AiPdfEditorPanel
            onError={setError}
            onSuccess={setSuccess}
            onApplyAnnotationsToCanvas={handleApplyAiAnnotationsToCanvas}
          />
        )}
        {activeTool === 'editor' && (
          <PdfEditorTool
            onError={setError}
            onSuccess={setSuccess}
            initialTransfer={aiCanvasTransfer}
          />
        )}
        {activeTool === 'pdf-to-jpg' && <PdfToJpgTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'jpg-to-pdf' && <JpgToPdfTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'resize' && <PdfResizeTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'compress' && <PdfCompressTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'merge' && <MergePdfTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'split' && <SplitPdfTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'rotate' && <RotatePdfTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'protect' && <ProtectPdfTool onError={setError} onSuccess={setSuccess} />}
        {activeTool === 'unlock' && <UnlockPdfTool onError={setError} onSuccess={setSuccess} />}
      </div>
    </div>
  );
}

interface ToolFeedbackProps {
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

// ==================== 1. PDF EDITOR ====================

type EditorMode = 'text' | 'draw' | 'signature' | 'box' | 'stamp';

const DRAW_SWATCHES = ['#0B4EA2', '#0F172A', '#B91C1C', '#15803D', '#D97706'];

function PdfEditorTool({
  onError,
  onSuccess,
  initialTransfer,
}: ToolFeedbackProps & {
  initialTransfer?: { file: File; annotations: EditorAnnotation[]; nonce: number } | null;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [info, setInfo] = useState<PdfFileInfo | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pagePreview, setPagePreview] = useState<RenderedPageImage | null>(null);
  const [pageThumbnails, setPageThumbnails] = useState<RenderedPageImage[]>([]);
  const [loadingThumbs, setLoadingThumbs] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [mode, setMode] = useState<EditorMode>('text');
  const [annotations, setAnnotations] = useState<EditorAnnotation[]>([]);
  const [cursorRatio, setCursorRatio] = useState<{ x: number; y: number }>({ x: 0.12, y: 0.15 });

  // Text controls
  const [textValue, setTextValue] = useState('Verified for Billing');
  const [fontSize, setFontSize] = useState('14');
  const [textColor, setTextColor] = useState('#0B4EA2');
  const [textBold, setTextBold] = useState(true);

  // Freehand Draw controls
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawColor, setDrawColor] = useState('#0B4EA2');
  const [drawWidth, setDrawWidth] = useState('4');
  const isDrawingPageRef = useRef(false);
  const hasPageStrokeRef = useRef(false);

  // Stamp controls
  const [stampText, setStampText] = useState('APPROVED');
  const [stampColor, setStampColor] = useState('#B91C1C');
  const [stampOpacity, setStampOpacity] = useState('0.85');

  // Highlight / Mask controls
  const [boxStyle, setBoxStyle] = useState<'highlight' | 'redact' | 'callout'>('highlight');
  const [boxWidthPct, setBoxWidthPct] = useState('28');
  const [boxHeightPct, setBoxHeightPct] = useState('5');

  // Signature pad
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawingSig, setIsDrawingSig] = useState(false);
  const [hasSigStroke, setHasSigStroke] = useState(false);
  const [sigWidthPct, setSigWidthPct] = useState('24');

  const thumbLoadIdRef = useRef(0);
  const lastTransferNonceRef = useRef(0);

  async function handleFileSelect(selected: File | null, preloadedAnnotations: EditorAnnotation[] = []) {
    onError('');
    if (preloadedAnnotations.length === 0) onSuccess('');
    setFile(selected);
    setAnnotations(preloadedAnnotations);
    setPagePreview(null);
    setPageThumbnails([]);
    setInfo(null);
    setPdfBytes(null);
    const loadToken = ++thumbLoadIdRef.current;
    if (!selected) return;

    try {
      const bytes = await readFileAsUint8Array(selected);
      const meta = await inspectPdf(bytes);
      if (thumbLoadIdRef.current !== loadToken) return;
      setPdfBytes(bytes);
      setInfo(meta);
      setCurrentPage(1);

      setLoadingThumbs(true);
      renderAllPdfThumbnails(bytes, 0.3, 60)
        .then((thumbs) => {
          if (thumbLoadIdRef.current === loadToken) {
            setPageThumbnails(thumbs);
          }
        })
        .catch(() => {
          // Sidebar falls back to numbered page buttons if thumbnail generation fails
        })
        .finally(() => {
          if (thumbLoadIdRef.current === loadToken) {
            setLoadingThumbs(false);
          }
        });
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Unable to open PDF. If password-protected, unlock it first.');
      setFile(null);
    }
  }

  useEffect(() => {
    if (initialTransfer && initialTransfer.nonce !== lastTransferNonceRef.current) {
      lastTransferNonceRef.current = initialTransfer.nonce;
      void handleFileSelect(initialTransfer.file, initialTransfer.annotations);
    }
  }, [initialTransfer]);

  useEffect(() => {
    if (!pdfBytes || !info) return;
    let cancelled = false;
    setRendering(true);
    renderPdfPageToImage(pdfBytes, currentPage, { scale: 1.35, mimeType: 'image/png', quality: 0.95 })
      .then((img) => {
        if (!cancelled) setPagePreview(img);
      })
      .catch((err: unknown) => {
        if (!cancelled) onError(err instanceof Error ? err.message : 'Failed to render PDF page preview');
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfBytes, info, currentPage]);

  function placeAnnotationAt(xRatio: number, yRatio: number) {
    if (mode === 'draw') return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (mode === 'text') {
      if (!textValue.trim()) {
        onError('Enter text before placing it on the page.');
        return;
      }
      setAnnotations((prev) => [
        ...prev,
        {
          id,
          type: 'text',
          pageNumber: currentPage,
          xRatio,
          yRatio,
          text: textValue.trim(),
          fontSize: Number(fontSize) || 14,
          color: textColor,
          bold: textBold,
        },
      ]);
    } else if (mode === 'stamp') {
      if (!stampText.trim()) {
        onError('Enter stamp text before placing.');
        return;
      }
      setAnnotations((prev) => [
        ...prev,
        {
          id,
          type: 'stamp',
          pageNumber: currentPage,
          xRatio,
          yRatio,
          text: stampText.trim(),
          color: stampColor,
          opacity: Number(stampOpacity) || 0.85,
        },
      ]);
    } else if (mode === 'box') {
      const widthRatio = Math.max(0.04, Math.min(0.95, (Number(boxWidthPct) || 25) / 100));
      const heightRatio = Math.max(0.02, Math.min(0.6, (Number(boxHeightPct) || 5) / 100));
      const fillColor = boxStyle === 'highlight' ? '#FEF08A' : boxStyle === 'redact' ? '#FFFFFF' : '#E0F2FE';
      const borderColor = boxStyle === 'highlight' ? '#EAB308' : boxStyle === 'redact' ? '#FFFFFF' : '#0B4EA2';
      const opacity = boxStyle === 'redact' ? 1 : 0.42;
      setAnnotations((prev) => [
        ...prev,
        {
          id,
          type: 'box',
          pageNumber: currentPage,
          xRatio,
          yRatio,
          widthRatio,
          heightRatio,
          fillColor,
          borderColor,
          opacity,
        },
      ]);
    } else if (mode === 'signature') {
      const canvas = sigCanvasRef.current;
      if (!canvas || !hasSigStroke) {
        onError('Draw a signature in the pad first, then click the page to place it.');
        return;
      }
      const dataUrl = canvas.toDataURL('image/png');
      const widthRatio = Math.max(0.08, Math.min(0.6, (Number(sigWidthPct) || 24) / 100));
      const heightRatio = widthRatio * 0.36;
      setAnnotations((prev) => [
        ...prev,
        {
          id,
          type: 'signature',
          pageNumber: currentPage,
          xRatio,
          yRatio,
          widthRatio,
          heightRatio,
          dataUrl,
        },
      ]);
    }
    onError('');
  }

  function handlePreviewClick(e: React.MouseEvent<HTMLDivElement>) {
    if (mode === 'draw') return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xRatio = Math.max(0.01, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    const yRatio = Math.max(0.02, Math.min(0.97, (e.clientY - rect.top) / rect.height));
    setCursorRatio({ x: xRatio, y: yRatio });
    placeAnnotationAt(xRatio, yRatio);
  }

  // Direct-on-PDF freehand Draw pointer handlers
  function getDrawCoords(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = drawCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function startPageDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (mode !== 'draw') return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    e.stopPropagation();
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getDrawCoords(e);
    const widthPx = Math.max(1.5, Number(drawWidth) || 4);
    ctx.strokeStyle = drawColor;
    ctx.lineWidth = widthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.1, y + 0.1);
    ctx.stroke();
    isDrawingPageRef.current = true;
    hasPageStrokeRef.current = true;
  }

  function movePageDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingPageRef.current || mode !== 'draw') return;
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    e.stopPropagation();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getDrawCoords(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    hasPageStrokeRef.current = true;
  }

  function endPageDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingPageRef.current) return;
    e.stopPropagation();
    isDrawingPageRef.current = false;
    const canvas = drawCanvasRef.current;
    if (!canvas || !hasPageStrokeRef.current) return;
    hasPageStrokeRef.current = false;

    const dataUrl = canvas.toDataURL('image/png');
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setAnnotations((prev) => [
      ...prev,
      {
        id,
        type: 'drawing',
        pageNumber: currentPage,
        dataUrl,
        color: drawColor,
        strokeWidth: Number(drawWidth) || 4,
      },
    ]);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    onError('');
  }

  // Signature pad pointer handlers
  function getSigCoords(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = sigCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function startSigDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getSigCoords(e);
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    setIsDrawingSig(true);
  }

  function moveSigDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!isDrawingSig) return;
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getSigCoords(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasSigStroke(true);
  }

  function endSigDraw() {
    setIsDrawingSig(false);
  }

  function clearSigPad() {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSigStroke(false);
  }

  async function handleExportEdited() {
    if (!pdfBytes || !file) return;
    if (annotations.length === 0) {
      onError('Add at least one text, drawing, signature, highlight, or stamp annotation before downloading.');
      return;
    }
    setExporting(true);
    onError('');
    try {
      const editedBytes = await applyEditorAnnotations(pdfBytes, annotations);
      const outName = `${sanitizeBaseName(file.name)}-edited.pdf`;
      triggerBlobDownload(bytesToPdfBlob(editedBytes), outName);
      onSuccess(`Exported "${outName}" with ${annotations.length} annotation(s) applied.`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Failed to export edited PDF');
    } finally {
      setExporting(false);
    }
  }

  const pageAnnotations = annotations.filter((a) => a.pageNumber === currentPage);
  const pageCountList = info ? Array.from({ length: info.pageCount }, (_, i) => i + 1) : [];

  const TOOLBAR_TOOLS: Array<{ id: EditorMode; label: string; icon: React.ReactNode }> = [
    { id: 'text', label: 'Text', icon: <Type className="w-4 h-4" /> },
    { id: 'draw', label: 'Draw', icon: <Pencil className="w-4 h-4" /> },
    { id: 'signature', label: 'Signature', icon: <PenTool className="w-4 h-4" /> },
    { id: 'box', label: 'Highlight', icon: <Highlighter className="w-4 h-4" /> },
    { id: 'stamp', label: 'Stamp', icon: <Stamp className="w-4 h-4" /> },
  ];

  return (
    <div className="pdf-editor-workspace space-y-4">
      {/* Header Row + File Picker */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">PDF Editor</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Annotate contracts, bills, and KYC PDFs with Text, freehand Draw, Signature, Highlight, or Stamps — then export locally.
          </p>
        </div>
        <div className="w-full lg:w-80 shrink-0">
          <FileInputWithRemove file={file} onChange={handleFileSelect} accept="application/pdf,.pdf" />
        </div>
      </div>

      {/* Top BluePDF Editor Toolbar */}
      <div
        role="toolbar"
        aria-label="PDF Editor Toolbar"
        className="flex flex-wrap items-center justify-between gap-2.5 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {TOOLBAR_TOOLS.map((tool) => {
            const active = mode === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(tool.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#0B4EA2] text-white shadow-sm'
                    : 'bg-white text-slate-700 border border-slate-200 hover:border-[#0B4EA2]/40 hover:text-[#0B4EA2]'
                }`}
              >
                {tool.icon}
                {tool.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={annotations.length === 0}
            onClick={() => setAnnotations((prev) => prev.slice(0, -1))}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 rounded-md whitespace-nowrap"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          {annotations.length > 0 && (
            <button
              type="button"
              onClick={() => setAnnotations([])}
              className="px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md whitespace-nowrap"
            >
              Clear All
            </button>
          )}
          <button
            type="button"
            disabled={!file || exporting || annotations.length === 0}
            onClick={handleExportEdited}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#0B3B65] disabled:opacity-45 rounded-md whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Exporting...' : `Download PDF (${annotations.length})`}
          </button>
        </div>
      </div>

      {/* Compact Active Tool Options Strip */}
      <div className="bg-white border border-slate-200 rounded-lg px-3.5 py-3">
        {mode === 'text' && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px]">
              <label className={labelCls}>Text to Add</label>
              <input
                type="text"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
                placeholder="Enter note, work order #, or date..."
                className={inputCls}
              />
            </div>
            <div className="w-20">
              <label className={labelCls}>Size (pt)</label>
              <input
                type="number"
                min="6"
                max="72"
                value={fontSize}
                onChange={(e) => setFontSize(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="w-16">
              <label className={labelCls}>Color</label>
              <input
                type="color"
                value={textColor}
                onChange={(e) => setTextColor(e.target.value)}
                className="w-full h-9 p-1 bg-white border border-slate-300 rounded-md cursor-pointer"
              />
            </div>
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 h-9 px-2 cursor-pointer">
              <input
                type="checkbox"
                checked={textBold}
                onChange={(e) => setTextBold(e.target.checked)}
                className="rounded border-slate-300"
              />
              Bold
            </label>
            {info && (
              <button
                type="button"
                onClick={() => placeAnnotationAt(cursorRatio.x, cursorRatio.y)}
                className={`${secondaryBtnCls} h-9`}
              >
                <FilePlus2 className="w-4 h-4" />
                Place on Page {currentPage}
              </button>
            )}
          </div>
        )}

        {mode === 'draw' && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-600 mr-1">Ink:</span>
                {DRAW_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setDrawColor(swatch)}
                    aria-label={`Select color ${swatch}`}
                    style={{ backgroundColor: swatch }}
                    className={`w-6 h-6 rounded-full border-2 transition-transform ${
                      drawColor === swatch ? 'border-slate-900 scale-110' : 'border-white ring-1 ring-slate-300'
                    }`}
                  />
                ))}
                <input
                  type="color"
                  value={drawColor}
                  onChange={(e) => setDrawColor(e.target.value)}
                  className="w-7 h-7 p-0.5 bg-white border border-slate-300 rounded cursor-pointer"
                  title="Custom ink color"
                />
              </div>
              <div className="flex items-center gap-1.5 border-l border-slate-200 pl-3">
                <span className="text-xs font-medium text-slate-600">Stroke:</span>
                {(['2', '4', '6', '9'] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setDrawWidth(w)}
                    className={`px-2 py-1 text-xs font-mono rounded border ${
                      drawWidth === w
                        ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {w}px
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Draw directly on the PDF page below. Every stroke saves automatically for Undo.
            </p>
          </div>
        )}

        {mode === 'signature' && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
            <div className="md:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Draw Signature Below</label>
                <button
                  type="button"
                  onClick={clearSigPad}
                  className="text-xs font-medium text-red-700 hover:underline"
                >
                  Clear Pad
                </button>
              </div>
              <canvas
                ref={sigCanvasRef}
                width={420}
                height={110}
                onPointerDown={startSigDraw}
                onPointerMove={moveSigDraw}
                onPointerUp={endSigDraw}
                onPointerLeave={endSigDraw}
                className="w-full h-24 bg-slate-50 border border-slate-300 rounded-md touch-none cursor-crosshair"
              />
            </div>
            <div className="md:col-span-5 space-y-2.5">
              <div>
                <label className={labelCls}>Signature Width (% of page)</label>
                <input
                  type="number"
                  min="10"
                  max="60"
                  value={sigWidthPct}
                  onChange={(e) => setSigWidthPct(e.target.value)}
                  className={inputCls}
                />
              </div>
              <p className="text-xs text-slate-500">
                Draw your signature, then click anywhere on the PDF page below to stamp it.
              </p>
            </div>
          </div>
        )}

        {mode === 'box' && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-52">
              <label className={labelCls}>Highlight / Mask Style</label>
              <select
                value={boxStyle}
                onChange={(e) => setBoxStyle(e.target.value as 'highlight' | 'redact' | 'callout')}
                className={inputCls}
              >
                <option value="highlight">Yellow Highlight Bar</option>
                <option value="callout">BluePDF Callout Frame</option>
                <option value="redact">White-Out Cover Mask</option>
              </select>
            </div>
            <div className="w-28">
              <label className={labelCls}>Width (%)</label>
              <input
                type="number"
                min="4"
                max="95"
                value={boxWidthPct}
                onChange={(e) => setBoxWidthPct(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="w-28">
              <label className={labelCls}>Height (%)</label>
              <input
                type="number"
                min="2"
                max="50"
                value={boxHeightPct}
                onChange={(e) => setBoxHeightPct(e.target.value)}
                className={inputCls}
              />
            </div>
            <p className="text-xs text-slate-500 pb-2">
              Click on the PDF page where the highlight should start.
            </p>
          </div>
        )}

        {mode === 'stamp' && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[180px]">
              <label className={labelCls}>Stamp Text</label>
              <input
                type="text"
                value={stampText}
                onChange={(e) => setStampText(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1 pb-0.5">
              {['APPROVED', 'VERIFIED', 'PAID', 'SITE COPY'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setStampText(preset)}
                  className="px-2 py-1.5 text-[11px] font-medium bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded text-slate-700"
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="w-16">
              <label className={labelCls}>Color</label>
              <input
                type="color"
                value={stampColor}
                onChange={(e) => setStampColor(e.target.value)}
                className="w-full h-9 p-1 bg-white border border-slate-300 rounded-md cursor-pointer"
              />
            </div>
            <div className="w-28">
              <label className={labelCls}>Opacity ({Math.round(Number(stampOpacity) * 100)}%)</label>
              <input
                type="range"
                min="0.2"
                max="1"
                step="0.05"
                value={stampOpacity}
                onChange={(e) => setStampOpacity(e.target.value)}
                className="w-full mt-2"
              />
            </div>
          </div>
        )}
      </div>

      {/* Main Responsive Editor Workspace: Left Document Pages Sidebar + Right Page Canvas */}
      <div className="flex flex-col lg:flex-row gap-4 items-start">
        {/* Document Pages Sidebar */}
        <aside
          aria-label="Document Pages"
          className="w-full lg:w-52 shrink-0 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-2">
            <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#0B4EA2]" />
              Document Pages
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              {info ? `${currentPage}/${info.pageCount}` : '0'}
            </span>
          </div>

          {!info ? (
            <div className="py-8 px-2 text-center text-xs text-slate-500">
              Upload a PDF to browse page thumbnails here.
            </div>
          ) : (
            <div className="flex lg:flex-col gap-2.5 overflow-x-auto lg:overflow-y-auto lg:max-h-[600px] pb-1 lg:pb-0">
              {pageCountList.map((pageNum) => {
                const thumb = pageThumbnails.find((t) => t.pageNumber === pageNum);
                const active = currentPage === pageNum;
                const annCount = annotations.filter((a) => a.pageNumber === pageNum).length;
                return (
                  <button
                    key={pageNum}
                    type="button"
                    onClick={() => setCurrentPage(pageNum)}
                    className={`group shrink-0 w-28 lg:w-full rounded-md border p-2 text-left transition-colors ${
                      active
                        ? 'border-[#0B4EA2] bg-[#0B4EA2]/5 ring-1 ring-[#0B4EA2]'
                        : 'border-slate-200 bg-white hover:border-[#0B4EA2]/40'
                    }`}
                  >
                    <div className="aspect-[3/4] w-full bg-slate-100 border border-slate-200 rounded overflow-hidden flex items-center justify-center mb-1.5">
                      {thumb ? (
                        <img
                          src={thumb.dataUrl}
                          alt={`Thumbnail Page ${pageNum}`}
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-[11px] font-mono text-slate-400">
                          {loadingThumbs ? '...' : `P.${pageNum}`}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className={`font-semibold ${active ? 'text-[#0B4EA2]' : 'text-slate-700'}`}>
                        Page {pageNum}
                      </span>
                      {annCount > 0 && (
                        <span className="font-mono text-[10px] font-semibold text-[#0B4EA2]">
                          {annCount} edit{annCount === 1 ? '' : 's'}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right Live Page Canvas Stage */}
        <div className="flex-1 min-w-0 w-full space-y-3">
          {!info ? (
            <div className="bg-slate-50 border border-dashed border-slate-300 rounded-lg p-12 text-center space-y-2 min-h-[420px] flex flex-col items-center justify-center">
              <FilePenLine className="w-8 h-8 text-[#0B4EA2]/70" />
              <div className="text-sm font-semibold text-slate-800">Select a PDF document to start editing</div>
              <p className="text-xs text-slate-500 max-w-md">
                Use the file selector above to open any contractor PDF. Your pages will appear in the Document Pages
                sidebar, and you can annotate with Text, Draw, Signature, Highlight, or Stamp.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
                <div className="text-xs text-slate-600 font-mono tabular-nums">
                  Page {currentPage} of {info.pageCount} · {formatBytes(info.sizeBytes)}
                </div>
                <div className="text-xs text-[#0B4EA2] font-medium hidden sm:block">
                  {mode === 'draw'
                    ? 'Draw mode active — drag on page to sketch'
                    : `Click anywhere on Page ${currentPage} to place ${mode === 'box' ? 'highlight' : mode}`}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={currentPage >= info.pageCount}
                    onClick={() => setCurrentPage((p) => Math.min(info.pageCount, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="bg-slate-100 border border-slate-200 rounded-lg p-4 flex justify-center overflow-auto min-h-[460px]">
                {rendering || !pagePreview ? (
                  <div className="self-center text-sm text-slate-500">Rendering page {currentPage}...</div>
                ) : (
                  <div
                    onClick={handlePreviewClick}
                    className="relative inline-block shadow-md bg-white cursor-crosshair select-none max-w-full"
                    title={
                      mode === 'draw'
                        ? 'Drag to draw directly on the PDF page'
                        : 'Click anywhere to place selected annotation'
                    }
                  >
                    <img
                      src={pagePreview.dataUrl}
                      alt={`PDF Page ${currentPage}`}
                      className="block max-w-full h-auto pointer-events-none"
                    />
                    {/* Live overlay of annotations on current page */}
                    {pageAnnotations.map((ann) => {
                      if (ann.type === 'text') {
                        return (
                          <div
                            key={ann.id}
                            style={{
                              left: `${ann.xRatio * 100}%`,
                              top: `${ann.yRatio * 100}%`,
                              color: ann.color,
                              fontSize: `${Math.max(10, ann.fontSize * 0.9)}px`,
                              fontWeight: ann.bold ? 700 : 400,
                            }}
                            className="absolute -translate-y-full pointer-events-none whitespace-nowrap leading-none"
                          >
                            {ann.text}
                          </div>
                        );
                      }
                      if (ann.type === 'stamp') {
                        return (
                          <div
                            key={ann.id}
                            style={{
                              left: `${ann.xRatio * 100}%`,
                              top: `${ann.yRatio * 100}%`,
                              color: ann.color,
                              borderColor: ann.color,
                              opacity: ann.opacity,
                            }}
                            className="absolute -translate-y-1/2 px-2.5 py-1 border-2 font-bold text-xs tracking-wider uppercase bg-white/20 pointer-events-none whitespace-nowrap"
                          >
                            {ann.text}
                          </div>
                        );
                      }
                      if (ann.type === 'box') {
                        return (
                          <div
                            key={ann.id}
                            style={{
                              left: `${ann.xRatio * 100}%`,
                              top: `${ann.yRatio * 100}%`,
                              width: `${ann.widthRatio * 100}%`,
                              height: `${ann.heightRatio * 100}%`,
                              backgroundColor: ann.fillColor,
                              borderColor: ann.borderColor,
                              opacity: ann.opacity,
                            }}
                            className="absolute border pointer-events-none"
                          />
                        );
                      }
                      if (ann.type === 'drawing') {
                        return (
                          <img
                            key={ann.id}
                            src={ann.dataUrl}
                            alt="Freehand drawing stroke"
                            className="absolute inset-0 w-full h-full pointer-events-none"
                          />
                        );
                      }
                      return (
                        <img
                          key={ann.id}
                          src={ann.dataUrl}
                          alt="Placed signature"
                          style={{
                            left: `${ann.xRatio * 100}%`,
                            top: `${ann.yRatio * 100}%`,
                            width: `${ann.widthRatio * 100}%`,
                          }}
                          className="absolute -translate-y-1/2 pointer-events-none"
                        />
                      );
                    })}

                    {/* Interactive freehand drawing canvas overlay when Draw tool is active */}
                    {mode === 'draw' && (
                      <canvas
                        ref={drawCanvasRef}
                        width={pagePreview.width}
                        height={pagePreview.height}
                        onPointerDown={startPageDraw}
                        onPointerMove={movePageDraw}
                        onPointerUp={endPageDraw}
                        onPointerCancel={endPageDraw}
                        className="absolute inset-0 w-full h-full touch-none cursor-crosshair"
                      />
                    )}
                  </div>
                )}
              </div>

              {/* Compact Placed Annotations Strip */}
              {annotations.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span>Placed Annotations ({annotations.length})</span>
                    <button
                      type="button"
                      onClick={() => setAnnotations([])}
                      className="text-red-700 font-medium hover:underline"
                    >
                      Clear All
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {annotations.map((ann, idx) => (
                      <div
                        key={ann.id}
                        className="inline-flex items-center gap-2 px-2.5 py-1 bg-slate-50 border border-slate-200 rounded text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => setCurrentPage(ann.pageNumber)}
                          className="text-slate-800 hover:text-[#0B4EA2] font-medium truncate max-w-[180px]"
                          title="Jump to page"
                        >
                          #{idx + 1} · P.{ann.pageNumber} ·{' '}
                          {ann.type === 'text'
                            ? ann.text
                            : ann.type === 'stamp'
                            ? `Stamp: ${ann.text}`
                            : ann.type === 'signature'
                            ? 'Signature'
                            : ann.type === 'drawing'
                            ? 'Freehand Draw'
                            : 'Highlight'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAnnotations((prev) => prev.filter((a) => a.id !== ann.id))}
                          className="text-slate-400 hover:text-red-700"
                          aria-label="Remove annotation"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== 2. PDF TO JPG ====================

function PdfToJpgTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<PdfFileInfo | null>(null);
  const [scale, setScale] = useState('2.0');
  const [quality, setQuality] = useState('90');
  const [pageRange, setPageRange] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [outputs, setOutputs] = useState<RenderedPageImage[]>([]);

  async function handleSelect(f: File | null) {
    setFile(f);
    setInfo(null);
    setOutputs([]);
    onError('');
    onSuccess('');
    if (!f) return;
    try {
      const bytes = await readFileAsUint8Array(f);
      setInfo(await inspectPdf(bytes));
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Unable to read PDF file');
      setFile(null);
    }
  }

  async function handleConvert() {
    if (!file) return;
    setBusy(true);
    setOutputs([]);
    onError('');
    try {
      const bytes = await readFileAsUint8Array(file);
      const images = await convertPdfToJpgImages(bytes, {
        scale: Number(scale) || 2.0,
        quality: Math.max(0.4, Math.min(1, (Number(quality) || 90) / 100)),
        pageRange,
        onProgress: (cur, total) => setProgress(`Rendering page ${cur} of ${total}...`),
      });
      setOutputs(images);
      onSuccess(`Converted ${images.length} PDF page(s) to JPG images.`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'PDF to JPG conversion failed');
    } finally {
      setBusy(false);
      setProgress('');
    }
  }

  async function handleDownloadZip() {
    if (!file || outputs.length === 0) return;
    const zipBlob = await buildJpgZip(outputs, file.name);
    triggerBlobDownload(zipBlob, `${sanitizeBaseName(file.name)}-jpg-pages.zip`);
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">PDF to JPG Converter</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Render PDF pages into crisp JPEG images with configurable resolution (DPI) and download individually or as a ZIP archive.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
        <div>
          <label className={labelCls}>Upload PDF File</label>
          <FileInputWithRemove file={file} onChange={handleSelect} accept="application/pdf,.pdf" />
        </div>
        {info && (
          <div className="text-xs text-slate-600 font-mono tabular-nums pb-2">
            {info.pageCount} page(s) · {formatBytes(info.sizeBytes)}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl">
        <div>
          <label className={labelCls}>Resolution / DPI</label>
          <select value={scale} onChange={(e) => setScale(e.target.value)} className={inputCls}>
            <option value="1.0">Standard (72 DPI)</option>
            <option value="1.5">Medium (108 DPI)</option>
            <option value="2.0">High Quality (144 DPI)</option>
            <option value="3.0">Print Quality (216 DPI)</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>JPG Quality ({quality}%)</label>
          <input
            type="range"
            min="60"
            max="100"
            step="5"
            value={quality}
            onChange={(e) => setQuality(e.target.value)}
            className="w-full mt-2.5"
          />
        </div>
        <div>
          <label className={labelCls}>Pages (blank = all)</label>
          <input
            type="text"
            value={pageRange}
            onChange={(e) => setPageRange(e.target.value)}
            placeholder="e.g. 1-3, 5"
            className={inputCls}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!file || busy} onClick={handleConvert} className={primaryBtnCls}>
          <FileImage className="w-4 h-4" />
          {busy ? progress || 'Converting...' : 'Convert PDF to JPG'}
        </button>
        {outputs.length > 1 && (
          <button type="button" onClick={handleDownloadZip} className={secondaryBtnCls}>
            <Download className="w-4 h-4" />
            Download All {outputs.length} JPGs (ZIP)
          </button>
        )}
      </div>

      {outputs.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-4 border-t border-slate-200">
          {outputs.map((img) => (
            <div key={img.pageNumber} className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
              <div className="aspect-[3/4] bg-white flex items-center justify-center p-2 overflow-hidden">
                <img
                  src={img.dataUrl}
                  alt={`Converted Page ${img.pageNumber}`}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
              <div className="px-3 py-2.5 flex items-center justify-between gap-2 border-t border-slate-200 bg-white">
                <div className="text-xs font-mono tabular-nums text-slate-600">
                  Page {img.pageNumber} · {img.width}×{img.height} · {formatBytes(img.sizeBytes)}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    triggerBlobDownload(
                      img.blob,
                      `${sanitizeBaseName(file?.name || 'document')}-page-${img.pageNumber}.jpg`
                    )
                  }
                  className="text-xs font-medium text-[#0B4EA2] hover:underline whitespace-nowrap"
                >
                  Download JPG
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ==================== 3. JPG TO PDF ====================

interface QueuedImage {
  id: string;
  file: File;
  previewUrl: string;
}

function JpgToPdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [images, setImages] = useState<QueuedImage[]>([]);
  const [pageSize, setPageSize] = useState<'fit' | 'A4' | 'Letter' | 'Legal'>('A4');
  const [orientation, setOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [marginPt, setMarginPt] = useState('24');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return () => {
      images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    };
  }, []);

  function addImages(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const added: QueuedImage[] = Array.from(fileList).map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setImages((prev) => [...prev, ...added]);
    onError('');
  }

  function removeImage(id: string) {
    setImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  }

  function moveImage(index: number, dir: -1 | 1) {
    setImages((prev) => {
      const nextIdx = index + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  }

  async function handleBuildPdf() {
    if (images.length === 0) {
      onError('Select at least one JPG or PNG image.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      const bytes = await convertImagesToPdf(
        images.map((i) => i.file),
        { pageSize, orientation, marginPt: Number(marginPt) || 0 }
      );
      const outName = `${sanitizeBaseName(images[0].file.name)}-converted.pdf`;
      triggerBlobDownload(bytesToPdfBlob(bytes), outName);
      onSuccess(`Created "${outName}" from ${images.length} image(s) (${formatBytes(bytes.byteLength)}).`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'JPG to PDF conversion failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">JPG / Image to PDF</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Combine one or multiple JPG, PNG, or WebP scans (bills, Aadhaar/PAN photos, site receipts) into a single ordered PDF.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className={`${secondaryBtnCls} cursor-pointer`}>
          <Upload className="w-4 h-4" />
          Add Images (JPG / PNG / WebP)
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            onChange={(e) => {
              addImages(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>
        {images.length > 0 && (
          <button
            type="button"
            onClick={() => {
              images.forEach((i) => URL.revokeObjectURL(i.previewUrl));
              setImages([]);
            }}
            className="text-xs font-medium text-red-700 hover:underline"
          >
            Clear All ({images.length})
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl">
        <div>
          <label className={labelCls}>Page Size</label>
          <select
            value={pageSize}
            onChange={(e) => setPageSize(e.target.value as 'fit' | 'A4' | 'Letter' | 'Legal')}
            className={inputCls}
          >
            <option value="A4">A4 (210 × 297 mm)</option>
            <option value="Letter">US Letter</option>
            <option value="Legal">Legal</option>
            <option value="fit">Fit Page to Original Image</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Orientation</label>
          <select
            value={orientation}
            disabled={pageSize === 'fit'}
            onChange={(e) => setOrientation(e.target.value as 'auto' | 'portrait' | 'landscape')}
            className={inputCls}
          >
            <option value="auto">Auto (Match Image)</option>
            <option value="portrait">Portrait</option>
            <option value="landscape">Landscape</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Page Margin</label>
          <select value={marginPt} onChange={(e) => setMarginPt(e.target.value)} className={inputCls}>
            <option value="0">None (Full Bleed)</option>
            <option value="18">Small (6 mm)</option>
            <option value="24">Standard (8.5 mm)</option>
            <option value="36">Wide (12.7 mm)</option>
          </select>
        </div>
      </div>

      {images.length > 0 && (
        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
          {images.map((item, idx) => (
            <div key={item.id} className="flex items-center justify-between gap-3 p-3">
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-xs font-mono text-slate-400 w-6">#{idx + 1}</span>
                <img
                  src={item.previewUrl}
                  alt={item.file.name}
                  className="w-12 h-12 object-cover rounded border border-slate-200 shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 truncate">{item.file.name}</div>
                  <div className="text-xs font-mono text-slate-500">{formatBytes(item.file.size)}</div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveImage(idx, -1)}
                  className="p-1.5 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                  title="Move up"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={idx === images.length - 1}
                  onClick={() => moveImage(idx, 1)}
                  className="p-1.5 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                  title="Move down"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => removeImage(item.id)}
                  className="p-1.5 text-red-700 hover:bg-red-50 rounded"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <button type="button" disabled={images.length === 0 || busy} onClick={handleBuildPdf} className={primaryBtnCls}>
        <Download className="w-4 h-4" />
        {busy ? 'Generating PDF...' : `Create PDF (${images.length} Image${images.length === 1 ? '' : 's'})`}
      </button>
    </div>
  );
}

// ==================== 4. PDF RESIZE ====================

function PdfResizeTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<PdfFileInfo | null>(null);
  const [preset, setPreset] = useState<ResizePreset>('A4');
  const [customW, setCustomW] = useState('210');
  const [customH, setCustomH] = useState('297');
  const [orientation, setOrientation] = useState<'keep' | 'portrait' | 'landscape'>('keep');
  const [fitMode, setFitMode] = useState<'fit' | 'stretch'>('fit');
  const [pageRange, setPageRange] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSelect(f: File | null) {
    setFile(f);
    setInfo(null);
    onError('');
    onSuccess('');
    if (!f) return;
    try {
      setInfo(await inspectPdf(await readFileAsUint8Array(f)));
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Unable to inspect PDF');
      setFile(null);
    }
  }

  async function handleResize() {
    if (!file) return;
    setBusy(true);
    onError('');
    try {
      const bytes = await readFileAsUint8Array(file);
      const out = await resizePdfPages(bytes, {
        preset,
        customWidthMm: Number(customW) || 210,
        customHeightMm: Number(customH) || 297,
        orientation,
        fitMode,
        pageRange,
      });
      const outName = `${sanitizeBaseName(file.name)}-resized-${preset.toLowerCase()}.pdf`;
      triggerBlobDownload(bytesToPdfBlob(out), outName);
      onSuccess(`Resized PDF downloaded as "${outName}" (${formatBytes(out.byteLength)}).`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Failed to resize PDF');
    } finally {
      setBusy(false);
    }
  }

  const firstPage = info?.pages[0];

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">PDF Resize</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Standardize mixed or oversized pages into A4, A3, A5, Letter, Legal, or custom millimeter dimensions while keeping vector text sharp.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
        <div>
          <label className={labelCls}>Upload PDF File</label>
          <FileInputWithRemove file={file} onChange={handleSelect} accept="application/pdf,.pdf" />
        </div>
        {info && firstPage && (
          <div className="text-xs text-slate-600 font-mono tabular-nums pb-2">
            {info.pageCount} page(s) · Page 1: {Math.round((firstPage.width * 25.4) / 72)} ×{' '}
            {Math.round((firstPage.height * 25.4) / 72)} mm ({firstPage.width}×{firstPage.height} pt)
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div>
          <label className={labelCls}>Target Page Size</label>
          <select value={preset} onChange={(e) => setPreset(e.target.value as ResizePreset)} className={inputCls}>
            <option value="A4">A4 (210 × 297 mm)</option>
            <option value="A3">A3 (297 × 420 mm)</option>
            <option value="A5">A5 (148 × 210 mm)</option>
            <option value="Letter">Letter (216 × 279 mm)</option>
            <option value="Legal">Legal (216 × 356 mm)</option>
            <option value="Custom">Custom (mm)</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Orientation</label>
          <select
            value={orientation}
            onChange={(e) => setOrientation(e.target.value as 'keep' | 'portrait' | 'landscape')}
            className={inputCls}
          >
            <option value="keep">Keep Original Per Page</option>
            <option value="portrait">Force Portrait</option>
            <option value="landscape">Force Landscape</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Scaling Mode</label>
          <select
            value={fitMode}
            onChange={(e) => setFitMode(e.target.value as 'fit' | 'stretch')}
            className={inputCls}
          >
            <option value="fit">Fit (Preserve Aspect Ratio)</option>
            <option value="stretch">Fill / Stretch to Page</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Pages to Resize (blank = all)</label>
          <input
            type="text"
            value={pageRange}
            onChange={(e) => setPageRange(e.target.value)}
            placeholder="e.g. 1-4"
            className={inputCls}
          />
        </div>
      </div>

      {preset === 'Custom' && (
        <div className="grid grid-cols-2 gap-4 max-w-sm">
          <div>
            <label className={labelCls}>Custom Width (mm)</label>
            <input
              type="number"
              min="20"
              max="2000"
              value={customW}
              onChange={(e) => setCustomW(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Custom Height (mm)</label>
            <input
              type="number"
              min="20"
              max="2000"
              value={customH}
              onChange={(e) => setCustomH(e.target.value)}
              className={inputCls}
            />
          </div>
        </div>
      )}

      <button type="button" disabled={!file || busy} onClick={handleResize} className={primaryBtnCls}>
        <Maximize2 className="w-4 h-4" />
        {busy ? 'Resizing PDF...' : 'Resize & Download PDF'}
      </button>
    </div>
  );
}

// ==================== 5. PDF COMPRESS ====================

function PdfCompressTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [preset, setPreset] = useState<CompressionPreset>('balanced');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState<CompressResult | null>(null);

  async function handleCompress() {
    if (!file) return;
    setBusy(true);
    setResult(null);
    onError('');
    try {
      const bytes = await readFileAsUint8Array(file);
      const res = await compressPdf(bytes, preset, (cur, total) =>
        setProgress(`Compressing page ${cur} of ${total}...`)
      );
      setResult(res);
      const outName = `${sanitizeBaseName(file.name)}-compressed.pdf`;
      triggerBlobDownload(bytesToPdfBlob(res.bytes), outName);
      onSuccess(
        res.savedBytes > 0
          ? `Compressed "${outName}": reduced from ${formatBytes(res.originalBytes)} to ${formatBytes(res.compressedBytes)} (${res.savedPercent}% smaller).`
          : `Processed "${outName}" (${formatBytes(res.compressedBytes)}). ${res.methodUsed}.`
      );
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'PDF compression failed');
    } finally {
      setBusy(false);
      setProgress('');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">PDF Compress</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Shrink heavy scanned PDFs (KYC packets, RA bill attachments, bank statements) for faster email and portal uploads.
        </p>
      </div>

      <div className="max-w-lg">
        <label className={labelCls}>Upload PDF File</label>
        <FileInputWithRemove
          file={file}
          onChange={(f) => {
            setFile(f);
            setResult(null);
            onError('');
            onSuccess('');
          }}
          accept="application/pdf,.pdf"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-3xl">
        {(
          [
            {
              id: 'lossless',
              title: 'Lossless Structural',
              desc: 'Rebuilds object streams & removes unused data while keeping 100% original text/vector quality.',
            },
            {
              id: 'balanced',
              title: 'Balanced Compression',
              desc: 'Recompresses heavy scanned pages at 112 DPI / 72% JPEG quality for strong size savings.',
            },
            {
              id: 'maximum',
              title: 'Maximum Reduction',
              desc: 'Smallest upload size (90 DPI / 52% JPEG) ideal for mobile sharing and portal upload limits.',
            },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setPreset(opt.id)}
            className={`p-3.5 rounded-md border text-left transition-colors ${
              preset === opt.id
                ? 'border-[#0B4EA2] bg-[#0B4EA2]/5'
                : 'border-slate-200 hover:border-slate-300 bg-white'
            }`}
          >
            <div className="text-sm font-semibold text-slate-900">{opt.title}</div>
            <div className="text-xs text-slate-500 mt-1">{opt.desc}</div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!file || busy} onClick={handleCompress} className={primaryBtnCls}>
          <Minimize2 className="w-4 h-4" />
          {busy ? progress || 'Compressing...' : 'Compress & Download PDF'}
        </button>
        {result && file && (
          <button
            type="button"
            onClick={() => triggerBlobDownload(bytesToPdfBlob(result.bytes), `${sanitizeBaseName(file.name)}-compressed.pdf`)}
            className={secondaryBtnCls}
          >
            <Download className="w-4 h-4" />
            Download Again
          </button>
        )}
      </div>

      {result && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-slate-200">
          <StatCell label="Original Size" value={formatBytes(result.originalBytes)} />
          <StatCell label="Compressed Size" value={formatBytes(result.compressedBytes)} tone="positive" />
          <StatCell
            label="Reduction Achieved"
            value={`${result.savedPercent}%`}
            subtext={result.methodUsed}
            tone={result.savedBytes > 0 ? 'positive' : 'default'}
          />
        </div>
      )}
    </div>
  );
}

// ==================== 6. MERGE PDF ====================

interface QueuedPdf {
  id: string;
  file: File;
  pageCount: number;
  pageRange: string;
}

function MergePdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [items, setItems] = useState<QueuedPdf[]>([]);
  const [outputName, setOutputName] = useState('merged-document');
  const [busy, setBusy] = useState(false);

  async function handleAddPdfs(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    onError('');
    const next: QueuedPdf[] = [];
    for (const file of Array.from(fileList)) {
      try {
        const meta = await inspectPdf(await readFileAsUint8Array(file));
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          pageCount: meta.pageCount,
          pageRange: '',
        });
      } catch {
        onError(`Could not read "${file.name}". Ensure it is a valid unlocked PDF.`);
      }
    }
    if (next.length > 0) setItems((prev) => [...prev, ...next]);
  }

  function moveItem(index: number, dir: -1 | 1) {
    setItems((prev) => {
      const target = index + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  }

  async function handleMerge() {
    if (items.length < 2) {
      onError('Add at least 2 PDF files to merge.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      const { bytes, totalPages } = await mergePdfFiles(
        items.map((i) => ({ file: i.file, pageRange: i.pageRange }))
      );
      const filename = `${sanitizeBaseName(outputName || 'merged-document')}.pdf`;
      triggerBlobDownload(bytesToPdfBlob(bytes), filename);
      onSuccess(`Merged ${items.length} PDFs into "${filename}" (${totalPages} total pages, ${formatBytes(bytes.byteLength)}).`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'PDF merge failed');
    } finally {
      setBusy(false);
    }
  }

  const totalSourcePages = items.reduce((s, i) => s + i.pageCount, 0);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Merge PDF</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Combine multiple PDFs (e.g., RA Bill + Measurement Sheet + Compliance Certificates) into one ordered PDF.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className={`${secondaryBtnCls} cursor-pointer`}>
          <Upload className="w-4 h-4" />
          Add PDF Files
          <input
            type="file"
            multiple
            accept="application/pdf,.pdf"
            onChange={(e) => {
              void handleAddPdfs(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>
        <div className="w-60">
          <input
            type="text"
            value={outputName}
            onChange={(e) => setOutputName(e.target.value)}
            placeholder="Output filename"
            className={inputCls}
          />
        </div>
        {items.length > 0 && (
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {items.length} file(s) · {totalSourcePages} total pages
          </span>
        )}
      </div>

      {items.length > 0 && (
        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
          {items.map((item, idx) => (
            <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900 truncate">
                  <span className="font-mono text-slate-400 mr-2">#{idx + 1}</span>
                  {item.file.name}
                </div>
                <div className="text-xs font-mono text-slate-500 tabular-nums">
                  {item.pageCount} page(s) · {formatBytes(item.file.size)}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="text"
                  value={item.pageRange}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((row) => (row.id === item.id ? { ...row, pageRange: e.target.value } : row))
                    )
                  }
                  placeholder={`All (1-${item.pageCount})`}
                  className="w-32 px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                  title="Optional page range (e.g. 1-3, 5)"
                />
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveItem(idx, -1)}
                  className="p-1.5 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={idx === items.length - 1}
                  onClick={() => moveItem(idx, 1)}
                  className="p-1.5 text-slate-600 hover:bg-slate-100 rounded disabled:opacity-30"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.filter((row) => row.id !== item.id))}
                  className="p-1.5 text-red-700 hover:bg-red-50 rounded"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <button type="button" disabled={items.length < 2 || busy} onClick={handleMerge} className={primaryBtnCls}>
        <FileStack className="w-4 h-4" />
        {busy ? 'Merging PDFs...' : `Merge ${items.length} PDF Files`}
      </button>
    </div>
  );
}

// ==================== 7. SPLIT PDF ====================

function SplitPdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<PdfFileInfo | null>(null);
  const [mode, setMode] = useState<'ranges' | 'extract' | 'every-page'>('ranges');
  const [rangeText, setRangeText] = useState('1-1');
  const [busy, setBusy] = useState(false);
  const [outputs, setOutputs] = useState<SplitPdfOutput[]>([]);

  async function handleSelect(f: File | null) {
    setFile(f);
    setInfo(null);
    setOutputs([]);
    onError('');
    onSuccess('');
    if (!f) return;
    try {
      const meta = await inspectPdf(await readFileAsUint8Array(f));
      setInfo(meta);
      setRangeText(meta.pageCount > 1 ? `1-${Math.ceil(meta.pageCount / 2)}, ${Math.ceil(meta.pageCount / 2) + 1}-${meta.pageCount}` : '1');
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Unable to read PDF');
      setFile(null);
    }
  }

  async function handleSplit() {
    if (!file) return;
    setBusy(true);
    setOutputs([]);
    onError('');
    try {
      const res = await splitPdfFile(await readFileAsUint8Array(file), file.name, mode, rangeText);
      setOutputs(res);
      if (res.length === 1) {
        triggerBlobDownload(bytesToPdfBlob(res[0].bytes), res[0].filename);
      }
      onSuccess(`Split PDF into ${res.length} file(s). Download individually or all together as a ZIP.`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Split PDF failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadZip() {
    if (!file || outputs.length === 0) return;
    const blob = await buildSplitZip(outputs);
    triggerBlobDownload(blob, `${sanitizeBaseName(file.name)}-split-pdfs.zip`);
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Split PDF</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Split a large PDF into separate files by page range, extract specific pages into one PDF, or burst every page into individual PDFs.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
        <div>
          <label className={labelCls}>Upload PDF File</label>
          <FileInputWithRemove file={file} onChange={handleSelect} accept="application/pdf,.pdf" />
        </div>
        {info && (
          <div className="text-xs font-mono text-slate-600 tabular-nums pb-2">
            Total pages: {info.pageCount} · {formatBytes(info.sizeBytes)}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
        <div>
          <label className={labelCls}>Split Mode</label>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as 'ranges' | 'extract' | 'every-page')}
            className={inputCls}
          >
            <option value="ranges">Split into Separate PDFs by Ranges</option>
            <option value="extract">Extract Selected Pages into 1 PDF</option>
            <option value="every-page">Split Every Page into Individual PDFs</option>
          </select>
        </div>
        {mode !== 'every-page' && (
          <div>
            <label className={labelCls}>Page Ranges (comma separated)</label>
            <input
              type="text"
              value={rangeText}
              onChange={(e) => setRangeText(e.target.value)}
              placeholder="e.g. 1-3, 4-6, 8"
              className={inputCls}
            />
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!file || busy} onClick={handleSplit} className={primaryBtnCls}>
          <Scissors className="w-4 h-4" />
          {busy ? 'Splitting PDF...' : 'Split PDF'}
        </button>
        {outputs.length > 1 && (
          <button type="button" onClick={handleDownloadZip} className={secondaryBtnCls}>
            <Download className="w-4 h-4" />
            Download All {outputs.length} Files (ZIP)
          </button>
        )}
      </div>

      {outputs.length > 0 && (
        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
          {outputs.map((out, idx) => (
            <div key={idx} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0">
                <div className="font-medium text-slate-900 truncate">{out.filename}</div>
                <div className="text-xs font-mono text-slate-500 tabular-nums">
                  {out.pageLabel} ({out.pageCount} page{out.pageCount === 1 ? '' : 's'}) · {formatBytes(out.bytes.byteLength)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => triggerBlobDownload(bytesToPdfBlob(out.bytes), out.filename)}
                className="text-xs font-medium text-[#0B4EA2] hover:underline whitespace-nowrap shrink-0"
              >
                Download PDF
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ==================== 8. ROTATE PDF ====================

function RotatePdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [thumbs, setThumbs] = useState<RenderedPageImage[]>([]);
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [loadingThumbs, setLoadingThumbs] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleSelect(f: File | null) {
    setFile(f);
    setPdfBytes(null);
    setThumbs([]);
    setRotations({});
    onError('');
    onSuccess('');
    if (!f) return;
    setLoadingThumbs(true);
    try {
      const bytes = await readFileAsUint8Array(f);
      setPdfBytes(bytes);
      const rendered = await renderAllPdfThumbnails(bytes, 0.45, 60);
      setThumbs(rendered);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Unable to load PDF pages for rotation');
      setFile(null);
    } finally {
      setLoadingThumbs(false);
    }
  }

  function rotateSingle(pageNumber: number, delta: number) {
    setRotations((prev) => ({
      ...prev,
      [pageNumber]: ((((prev[pageNumber] || 0) + delta) % 360) + 360) % 360,
    }));
  }

  function rotateAll(delta: number) {
    setRotations((prev) => {
      const next: Record<number, number> = {};
      for (const t of thumbs) {
        next[t.pageNumber] = ((((prev[t.pageNumber] || 0) + delta) % 360) + 360) % 360;
      }
      return next;
    });
  }

  async function handleSaveRotated() {
    if (!pdfBytes || !file) return;
    setBusy(true);
    onError('');
    try {
      const out = await rotatePdfPages(pdfBytes, rotations);
      const outName = `${sanitizeBaseName(file.name)}-rotated.pdf`;
      triggerBlobDownload(bytesToPdfBlob(out), outName);
      onSuccess(`Saved rotated PDF as "${outName}".`);
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Failed to rotate PDF');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Rotate PDF</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Fix sideways or upside-down scans by rotating all pages together or adjusting individual pages visually.
        </p>
      </div>

      <div className="max-w-lg">
        <label className={labelCls}>Upload PDF File</label>
        <FileInputWithRemove file={file} onChange={handleSelect} accept="application/pdf,.pdf" />
      </div>

      {loadingThumbs && <div className="text-sm text-slate-500">Rendering page previews...</div>}

      {thumbs.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => rotateAll(90)} className={secondaryBtnCls}>
              <RotateCw className="w-4 h-4" />
              All 90° Right
            </button>
            <button type="button" onClick={() => rotateAll(-90)} className={secondaryBtnCls}>
              <RotateCcw className="w-4 h-4" />
              All 90° Left
            </button>
            <button type="button" onClick={() => rotateAll(180)} className={secondaryBtnCls}>
              All 180°
            </button>
            <button type="button" onClick={() => setRotations({})} className={secondaryBtnCls}>
              Reset
            </button>
            <button type="button" disabled={busy} onClick={handleSaveRotated} className={primaryBtnCls}>
              <Download className="w-4 h-4" />
              {busy ? 'Saving...' : 'Download Rotated PDF'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 pt-2">
            {thumbs.map((t) => {
              const deg = rotations[t.pageNumber] || 0;
              return (
                <div key={t.pageNumber} className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                  <div className="h-44 bg-slate-50 flex items-center justify-center p-3 overflow-hidden">
                    <img
                      src={t.dataUrl}
                      alt={`Page ${t.pageNumber}`}
                      style={{ transform: `rotate(${deg}deg)` }}
                      className="max-h-36 max-w-full object-contain transition-transform duration-150"
                    />
                  </div>
                  <div className="px-2.5 py-2 border-t border-slate-200 flex items-center justify-between gap-1">
                    <span className="text-xs font-mono tabular-nums text-slate-600">
                      P.{t.pageNumber} {deg > 0 ? `(${deg}°)` : ''}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => rotateSingle(t.pageNumber, -90)}
                        className="p-1 text-slate-600 hover:bg-slate-100 rounded"
                        title="Rotate 90° left"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => rotateSingle(t.pageNumber, 90)}
                        className="p-1 text-slate-600 hover:bg-slate-100 rounded"
                        title="Rotate 90° right"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

// ==================== 9. PROTECT PDF ====================

function ProtectPdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [userPassword, setUserPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [allowPrinting, setAllowPrinting] = useState(true);
  const [allowCopying, setAllowCopying] = useState(false);
  const [allowModifying, setAllowModifying] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleProtect(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    if (userPassword.length < 4) {
      onError('Password must be at least 4 characters long.');
      return;
    }
    if (userPassword !== confirmPassword) {
      onError('Passwords do not match.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      const bytes = await readFileAsUint8Array(file);
      const encrypted = await protectPdfWithPassword(bytes, {
        userPassword,
        ownerPassword: ownerPassword || undefined,
        allowPrinting,
        allowCopying,
        allowModifying,
      });
      const outName = `${sanitizeBaseName(file.name)}-protected.pdf`;
      triggerBlobDownload(bytesToPdfBlob(encrypted), outName);
      onSuccess(`Encrypted "${outName}" with password protection. Keep your password stored safely.`);
      setUserPassword('');
      setConfirmPassword('');
      setOwnerPassword('');
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'PDF encryption failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleProtect} className="space-y-5 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Protect PDF with Password</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Apply standard PDF password encryption and document permissions to confidential payroll sheets, KYC packets, or financial reports.
        </p>
      </div>

      <div>
        <label className={labelCls}>Upload PDF File</label>
        <FileInputWithRemove file={file} onChange={setFile} accept="application/pdf,.pdf" required />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>Open Password (Required)</label>
          <div className="relative">
            <input
              type={showPwd ? 'text' : 'password'}
              required
              minLength={4}
              value={userPassword}
              onChange={(e) => setUserPassword(e.target.value)}
              placeholder="Min 4 characters"
              className={`${inputCls} pr-9`}
            />
            <button
              type="button"
              onClick={() => setShowPwd((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              aria-label="Toggle password visibility"
            >
              {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <label className={labelCls}>Confirm Open Password</label>
          <input
            type={showPwd ? 'text' : 'password'}
            required
            minLength={4}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter password"
            className={inputCls}
          />
        </div>
      </div>

      <div>
        <label className={labelCls}>Owner / Permissions Password (Optional)</label>
        <input
          type={showPwd ? 'text' : 'password'}
          value={ownerPassword}
          onChange={(e) => setOwnerPassword(e.target.value)}
          placeholder="Leave blank to auto-derive separate owner password"
          className={inputCls}
        />
      </div>

      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-2">
        <div className="text-xs font-semibold text-slate-700">Document Permissions</div>
        <div className="flex flex-wrap gap-5 text-sm text-slate-700">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowPrinting}
              onChange={(e) => setAllowPrinting(e.target.checked)}
              className="rounded border-slate-300"
            />
            Allow High-Res Printing
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowCopying}
              onChange={(e) => setAllowCopying(e.target.checked)}
              className="rounded border-slate-300"
            />
            Allow Text Copying
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowModifying}
              onChange={(e) => setAllowModifying(e.target.checked)}
              className="rounded border-slate-300"
            />
            Allow Editing
          </label>
        </div>
      </div>

      <button type="submit" disabled={!file || busy} className={primaryBtnCls}>
        <Lock className="w-4 h-4" />
        {busy ? 'Encrypting PDF...' : 'Protect & Download PDF'}
      </button>
    </form>
  );
}

// ==================== 10. UNLOCK PDF (AUTHORIZED FILES ONLY) ====================

function UnlockPdfTool({ onError, onSuccess }: ToolFeedbackProps) {
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [authorizedConfirmed, setAuthorizedConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    if (!authorizedConfirmed) {
      onError('Confirm authorization before unlocking this PDF.');
      return;
    }
    if (!password) {
      onError('Enter the valid current password for this PDF.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      const bytes = await readFileAsUint8Array(file);
      const { bytes: unlockedBytes, pageCount } = await unlockAuthorizedPdf(bytes, password);
      const outName = `${sanitizeBaseName(file.name)}-unlocked.pdf`;
      triggerBlobDownload(bytesToPdfBlob(unlockedBytes), outName);
      onSuccess(`Unlocked authorized PDF "${outName}" (${pageCount} page(s), ${formatBytes(unlockedBytes.byteLength)}).`);
      setPassword('');
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Failed to unlock PDF');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleUnlock} className="space-y-5 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Unlock PDF (Authorized Files Only)</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Remove password protection from bank statements, e-Aadhaar, or official contractor PDFs when you hold the valid authorized password.
        </p>
      </div>

      <div>
        <label className={labelCls}>Upload Password-Protected PDF</label>
        <FileInputWithRemove file={file} onChange={setFile} accept="application/pdf,.pdf" required />
      </div>

      <div>
        <label className={labelCls}>Current Authorized PDF Password</label>
        <div className="relative max-w-md">
          <input
            type={showPwd ? 'text' : 'password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter the document's valid password"
            className={`${inputCls} pr-9`}
          />
          <button
            type="button"
            onClick={() => setShowPwd((v) => !v)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            aria-label="Toggle password visibility"
          >
            {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-md cursor-pointer text-xs text-slate-700">
        <input
          type="checkbox"
          required
          checked={authorizedConfirmed}
          onChange={(e) => setAuthorizedConfirmed(e.target.checked)}
          className="mt-0.5 rounded border-slate-300"
        />
        <span>
          I confirm that I am the authorized owner of this file (or have explicit permission from the owner) and am unlocking it using its valid password for legitimate business use.
        </span>
      </label>

      <button type="submit" disabled={!file || !authorizedConfirmed || busy} className={primaryBtnCls}>
        <LockOpen className="w-4 h-4" />
        {busy ? 'Unlocking PDF...' : 'Unlock & Download PDF'}
      </button>
    </form>
  );
}
