import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  Image as ImageIcon,
  Trash2,
  ArrowUp,
  ArrowDown,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RotateCcw,
  Lock,
  Unlock,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  deleteTempOutput,
  inspectPdfFile,
  postFormWithProgress,
  triggerFileDownload,
  type PdfInspectResult,
  type PdfProcessResult,
  type UploadProgressState,
} from './pdfApi';
import { formatFileSize, type PdfToolDefinition } from './toolsCatalog';

interface QueuedFile {
  id: string;
  file: File;
  previewUrl?: string;
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;

export function ToolWorkspace({ tool }: { tool: PdfToolDefinition }) {
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const [inspectInfo, setInspectInfo] = useState<PdfInspectResult | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [progress, setProgress] = useState<UploadProgressState>({ phase: 'idle', percent: 0 });
  const [result, setResult] = useState<PdfProcessResult | null>(null);
  const [deletedOnServer, setDeletedOnServer] = useState(false);
  const [error, setError] = useState('');

  // Tool-specific options
  // PDF to JPG
  const [dpi, setDpi] = useState<'100' | '150' | '200'>('150');
  const [jpgQuality, setJpgQuality] = useState('88');
  const [jpgPageRange, setJpgPageRange] = useState('');

  // JPG to PDF
  const [imgPageSize, setImgPageSize] = useState('A4');
  const [imgOrientation, setImgOrientation] = useState('auto');
  const [imgMargin, setImgMargin] = useState('small');

  // PDF Resize
  const [resizeSize, setResizeSize] = useState('A4');
  const [customWidthMm, setCustomWidthMm] = useState('210');
  const [customHeightMm, setCustomHeightMm] = useState('297');
  const [resizeOrientation, setResizeOrientation] = useState('keep');
  const [resizeFitMode, setResizeFitMode] = useState('fit');

  // PDF Compress
  const [compressLevel, setCompressLevel] = useState<'extreme' | 'recommended' | 'high'>('recommended');

  // Split PDF
  const [splitMode, setSplitMode] = useState<'extract' | 'every' | 'ranges'>('extract');
  const [splitRange, setSplitRange] = useState('1-2');
  const [splitEveryN, setSplitEveryN] = useState('1');

  // Rotate PDF
  const [rotateAngle, setRotateAngle] = useState<'90' | '180' | '270'>('90');
  const [rotateScope, setRotateScope] = useState<'all' | 'odd' | 'even' | 'custom'>('all');
  const [rotateCustomRange, setRotateCustomRange] = useState('');

  // Protect PDF
  const [userPassword, setUserPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(false);

  // Unlock PDF
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockAuthorized, setUnlockAuthorized] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset state cleanly whenever user switches tools
  useEffect(() => {
    setFiles((prev) => {
      prev.forEach((f) => {
        if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
      });
      return [];
    });
    setInspectInfo(null);
    setResult(null);
    setDeletedOnServer(false);
    setError('');
    setProgress({ phase: 'idle', percent: 0 });
    setUserPassword('');
    setOwnerPassword('');
    setUnlockPassword('');
    setUnlockAuthorized(false);
  }, [tool.slug]);

  async function addIncomingFiles(fileList: FileList | File[]) {
    setError('');
    setResult(null);
    setDeletedOnServer(false);
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const isImageTool = tool.slug === 'jpg-to-pdf';
    const valid: QueuedFile[] = [];

    for (const f of incoming) {
      if (f.size > MAX_FILE_BYTES) {
        setError(`"${f.name}" exceeds the 50 MB per-file limit.`);
        continue;
      }
      if (isImageTool) {
        if (!/\.(jpe?g|png|webp)$/i.test(f.name) && !/^image\/(jpeg|png|webp)$/.test(f.type)) {
          setError(`"${f.name}" is not a supported JPG, PNG, or WebP image.`);
          continue;
        }
        valid.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file: f,
          previewUrl: URL.createObjectURL(f),
        });
      } else {
        if (!f.name.toLowerCase().endsWith('.pdf') && f.type !== 'application/pdf') {
          setError(`"${f.name}" is not a valid PDF document.`);
          continue;
        }
        valid.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file: f,
        });
      }
    }

    if (valid.length === 0) return;

    if (tool.multiple) {
      setFiles((prev) => [...prev, ...valid].slice(0, tool.maxFiles));
    } else {
      setFiles((prev) => {
        prev.forEach((p) => {
          if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
        });
        return [valid[0]];
      });
      if (!isImageTool) {
        try {
          const info = await inspectPdfFile(valid[0].file);
          setInspectInfo(info);
          if (info.pageCount > 0) {
            setSplitRange(info.pageCount === 1 ? '1' : `1-${Math.min(2, info.pageCount)}`);
          }
        } catch {
          setInspectInfo(null);
        }
      }
    }
  }

  function removeFile(id: string) {
    setFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      const next = prev.filter((f) => f.id !== id);
      if (next.length === 0) setInspectInfo(null);
      return next;
    });
  }

  function moveFile(idx: number, delta: -1 | 1) {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= files.length) return;
    setFiles((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  }

  function resetAll() {
    files.forEach((f) => {
      if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
    });
    setFiles([]);
    setInspectInfo(null);
    setResult(null);
    setDeletedOnServer(false);
    setError('');
    setProgress({ phase: 'idle', percent: 0 });
  }

  async function handleProcess(e: React.FormEvent) {
    e.preventDefault();
    if (files.length === 0) {
      setError('Please add at least one file before starting.');
      return;
    }
    if (tool.slug === 'merge-pdf' && files.length < 2) {
      setError('Add at least 2 PDF files to merge them together.');
      return;
    }
    if (tool.slug === 'protect-pdf' && userPassword.length < 4) {
      setError('Please enter a password of at least 4 characters.');
      return;
    }
    if (tool.slug === 'unlock-pdf') {
      if (!unlockAuthorized) {
        setError('Please confirm that you own or are legally authorized to unlock this PDF.');
        return;
      }
      if (!unlockPassword) {
        setError('Enter the current password for this authorized PDF.');
        return;
      }
    }

    setError('');
    setResult(null);
    setDeletedOnServer(false);

    const fd = new FormData();
    let endpoint = '';

    switch (tool.slug) {
      case 'pdf-to-jpg':
        endpoint = '/api/pdf/pdf-to-jpg';
        fd.append('file', files[0].file);
        fd.append('dpi', dpi);
        fd.append('quality', jpgQuality);
        if (jpgPageRange.trim()) fd.append('pageRange', jpgPageRange.trim());
        break;
      case 'jpg-to-pdf':
        endpoint = '/api/pdf/jpg-to-pdf';
        files.forEach((q) => fd.append('files', q.file));
        fd.append('pageSize', imgPageSize);
        fd.append('orientation', imgOrientation);
        fd.append('margin', imgMargin);
        break;
      case 'pdf-resize':
        endpoint = '/api/pdf/resize';
        fd.append('file', files[0].file);
        fd.append('pageSize', resizeSize);
        fd.append('customWidthMm', customWidthMm);
        fd.append('customHeightMm', customHeightMm);
        fd.append('orientation', resizeOrientation);
        fd.append('fitMode', resizeFitMode);
        break;
      case 'pdf-compress':
        endpoint = '/api/pdf/compress';
        fd.append('file', files[0].file);
        fd.append('level', compressLevel);
        break;
      case 'merge-pdf':
        endpoint = '/api/pdf/merge';
        files.forEach((q) => fd.append('files', q.file));
        break;
      case 'split-pdf':
        endpoint = '/api/pdf/split';
        fd.append('file', files[0].file);
        fd.append('mode', splitMode);
        fd.append('pageRange', splitRange);
        fd.append('everyN', splitEveryN);
        break;
      case 'rotate-pdf':
        endpoint = '/api/pdf/rotate';
        fd.append('file', files[0].file);
        fd.append('angle', rotateAngle);
        fd.append('scope', rotateScope);
        if (rotateScope === 'custom') fd.append('pageRange', rotateCustomRange);
        break;
      case 'protect-pdf':
        endpoint = '/api/pdf/protect';
        fd.append('file', files[0].file);
        fd.append('userPassword', userPassword);
        if (ownerPassword) fd.append('ownerPassword', ownerPassword);
        fd.append('allowPrint', String(allowPrint));
        fd.append('allowCopy', String(allowCopy));
        break;
      case 'unlock-pdf':
        endpoint = '/api/pdf/unlock';
        fd.append('file', files[0].file);
        fd.append('password', unlockPassword);
        fd.append('authorized', String(unlockAuthorized));
        break;
      default:
        return;
    }

    try {
      const res = await postFormWithProgress<PdfProcessResult>(endpoint, fd, setProgress);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Processing failed.');
      setProgress({ phase: 'idle', percent: 0 });
    }
  }

  async function handleDeleteNow() {
    if (!result) return;
    await deleteTempOutput(result.token);
    setDeletedOnServer(true);
  }

  const isBusy = progress.phase === 'uploading' || progress.phase === 'processing';
  const totalQueuedBytes = files.reduce((sum, f) => sum + f.file.size, 0);

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError('')} className="text-red-700 hover:text-red-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Result State */}
      {result ? (
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Your file is ready</h2>
                <p className="text-sm text-slate-500 mt-0.5 font-mono truncate max-w-md">{result.fileName}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!deletedOnServer && (
                <button
                  type="button"
                  onClick={() => triggerFileDownload(result.downloadUrl, result.fileName)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Download File
                </button>
              )}
              <button
                type="button"
                onClick={resetAll}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Process Another
              </button>
            </div>
          </div>

          {/* Real Output Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
              <div className="text-xs text-slate-500">Original Size</div>
              <div className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                {formatFileSize(result.originalSize)}
              </div>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
              <div className="text-xs text-slate-500">Processed Size</div>
              <div className="mt-1 text-base font-semibold font-mono tabular-nums text-[#1D4ED8]">
                {formatFileSize(result.outputSize)}
              </div>
            </div>
            {typeof result.savedPercent === 'number' ? (
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
                <div className="text-xs text-slate-500">Space Saved</div>
                <div className="mt-1 text-base font-semibold font-mono tabular-nums text-emerald-700">
                  {result.savedPercent}% ({formatFileSize(result.savedBytes || 0)})
                </div>
              </div>
            ) : result.imageCount ? (
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
                <div className="text-xs text-slate-500">Images Exported</div>
                <div className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                  {result.imageCount} JPG ({result.dpi} DPI)
                </div>
              </div>
            ) : result.partCount ? (
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
                <div className="text-xs text-slate-500">Output Parts</div>
                <div className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                  {result.partCount} PDF file(s)
                </div>
              </div>
            ) : result.encryption ? (
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
                <div className="text-xs text-slate-500">Protection</div>
                <div className="mt-1 text-sm font-semibold text-slate-900">{result.encryption}</div>
              </div>
            ) : (
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
                <div className="text-xs text-slate-500">Total Pages</div>
                <div className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                  {result.pageCount ?? '—'}
                </div>
              </div>
            )}
            <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg">
              <div className="text-xs text-slate-500">Auto-Deletion</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {deletedOnServer ? 'Deleted now' : 'In 10 minutes'}
              </div>
            </div>
          </div>

          {/* PDF to JPG Generated Image Previews */}
          {result.previews && result.previews.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-700">
                Generated Page Previews ({result.previews.length} shown)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {result.previews.map((p) => (
                  <div key={p.url} className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                    <img src={p.url} alt={`Page ${p.pageNumber}`} className="w-full h-36 object-contain bg-white" />
                    <div className="px-2.5 py-1.5 text-[11px] font-mono text-slate-600 border-t border-slate-200">
                      Page {p.pageNumber}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Immediate Privacy Wipe Control */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-slate-100 text-xs text-slate-500">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <span>
                Your source upload was already erased immediately after processing. Output files auto-delete in 10 minutes.
              </span>
            </div>
            {!deletedOnServer ? (
              <button
                type="button"
                onClick={handleDeleteNow}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 hover:underline whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete file from server now
              </button>
            ) : (
              <span className="font-medium text-emerald-700 whitespace-nowrap">Output erased from server</span>
            )}
          </div>
        </div>
      ) : (
        <form onSubmit={handleProcess} className="space-y-6">
          {/* Drag-and-Drop Upload Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingOver(true);
            }}
            onDragLeave={() => setIsDraggingOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingOver(false);
              if (e.dataTransfer.files?.length) {
                void addIncomingFiles(e.dataTransfer.files);
              }
            }}
            onClick={() => !isBusy && fileInputRef.current?.click()}
            className={`cursor-pointer rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
              isDraggingOver
                ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                : 'border-slate-300 bg-white hover:border-[#2563EB] hover:bg-slate-50/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept={tool.accept}
              multiple={tool.multiple}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void addIncomingFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <div className="w-12 h-12 rounded-xl bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center mx-auto">
              <Upload className="w-6 h-6" />
            </div>
            <div className="mt-3 text-base font-semibold text-slate-900">
              {files.length > 0 && tool.multiple
                ? 'Drop more files here or click to append'
                : files.length > 0
                ? 'Drop a different file here to replace'
                : `Drag & drop your ${tool.slug === 'jpg-to-pdf' ? 'images' : 'PDF'} here`}
            </div>
            <p className="mt-1 text-sm text-slate-500">{tool.acceptLabel} · Automatic temp deletion</p>
            <div className="mt-4">
              <span className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors">
                {tool.multiple ? 'Choose Files' : 'Choose File'}
              </span>
            </div>
          </div>

          {/* Selected File Queue */}
          {files.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 tabular-nums">
                  Selected: {files.length} file{files.length > 1 ? 's' : ''} · {formatFileSize(totalQueuedBytes)}
                  {inspectInfo && inspectInfo.pageCount > 0 && ` · ${inspectInfo.pageCount} pages detected`}
                  {inspectInfo?.isEncrypted && ' · Password-protected PDF'}
                </span>
                <button
                  type="button"
                  onClick={resetAll}
                  className="text-red-700 font-medium hover:underline"
                >
                  Clear all
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {files.map((item, idx) => (
                  <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.file.name}
                          className="w-10 h-10 rounded object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center shrink-0">
                          {tool.slug === 'jpg-to-pdf' ? (
                            <ImageIcon className="w-5 h-5" />
                          ) : (
                            <FileText className="w-5 h-5" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 truncate">
                          {tool.multiple && <span className="font-mono text-slate-400 mr-1.5">#{idx + 1}</span>}
                          {item.file.name}
                        </div>
                        <div className="text-xs font-mono tabular-nums text-slate-500">
                          {formatFileSize(item.file.size)}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {tool.multiple && files.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveFile(idx, -1)}
                            title="Move up"
                            className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === files.length - 1}
                            onClick={() => moveFile(idx, 1)}
                            title="Move down"
                            className="p-1.5 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => removeFile(item.id)}
                        title="Remove file"
                        className="p-1.5 text-red-600 hover:text-red-800"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Tool-Specific Configuration Panel */}
          {files.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="text-sm font-semibold text-slate-900">Processing Settings</div>

              {tool.slug === 'pdf-to-jpg' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Resolution (DPI)</label>
                    <select
                      value={dpi}
                      onChange={(e) => setDpi(e.target.value as '100' | '150' | '200')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="100">100 DPI (Fast / Web)</option>
                      <option value="150">150 DPI (Standard Recommended)</option>
                      <option value="200">200 DPI (High Clarity)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">JPEG Quality (%)</label>
                    <input
                      type="number"
                      min="65"
                      max="95"
                      value={jpgQuality}
                      onChange={(e) => setJpgQuality(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Pages (Blank = All{inspectInfo?.pageCount ? ` 1-${inspectInfo.pageCount}` : ''})
                    </label>
                    <input
                      type="text"
                      value={jpgPageRange}
                      onChange={(e) => setJpgPageRange(e.target.value)}
                      placeholder="e.g. 1-3, 5"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              {tool.slug === 'jpg-to-pdf' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Page Size</label>
                    <select
                      value={imgPageSize}
                      onChange={(e) => setImgPageSize(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="A4">A4 (210 × 297 mm)</option>
                      <option value="Letter">US Letter (8.5 × 11 in)</option>
                      <option value="Fit">Fit to Image Dimensions</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Orientation</label>
                    <select
                      value={imgOrientation}
                      onChange={(e) => setImgOrientation(e.target.value)}
                      disabled={imgPageSize === 'Fit'}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
                    >
                      <option value="auto">Auto (Match Each Image)</option>
                      <option value="portrait">Portrait</option>
                      <option value="landscape">Landscape</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Page Margin</label>
                    <select
                      value={imgMargin}
                      onChange={(e) => setImgMargin(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="none">No Margin (0 pt)</option>
                      <option value="small">Small Margin (18 pt)</option>
                      <option value="normal">Standard Margin (36 pt)</option>
                    </select>
                  </div>
                </div>
              )}

              {tool.slug === 'pdf-resize' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">Target Page Size</label>
                      <select
                        value={resizeSize}
                        onChange={(e) => setResizeSize(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="A4">A4 (210 × 297 mm)</option>
                        <option value="A3">A3 (297 × 420 mm)</option>
                        <option value="A5">A5 (148 × 210 mm)</option>
                        <option value="Letter">Letter (216 × 279 mm)</option>
                        <option value="Legal">Legal (216 × 356 mm)</option>
                        <option value="Custom">Custom Size (mm)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">Orientation</label>
                      <select
                        value={resizeOrientation}
                        onChange={(e) => setResizeOrientation(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="keep">Keep Original Orientation</option>
                        <option value="portrait">Force Portrait</option>
                        <option value="landscape">Force Landscape</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">Scaling Mode</label>
                      <select
                        value={resizeFitMode}
                        onChange={(e) => setResizeFitMode(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="fit">Fit Proportionally (Recommended)</option>
                        <option value="fill">Fill Target Page</option>
                        <option value="center">Center Without Scaling</option>
                      </select>
                    </div>
                  </div>
                  {resizeSize === 'Custom' && (
                    <div className="grid grid-cols-2 gap-4 max-w-sm">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Width (mm)</label>
                        <input
                          type="number"
                          min="50"
                          max="1500"
                          value={customWidthMm}
                          onChange={(e) => setCustomWidthMm(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Height (mm)</label>
                        <input
                          type="number"
                          min="50"
                          max="1500"
                          value={customHeightMm}
                          onChange={(e) => setCustomHeightMm(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tool.slug === 'pdf-compress' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {[
                    {
                      id: 'extreme' as const,
                      title: 'Extreme Compression',
                      desc: 'Smallest size (72 DPI images) — best for email limits.',
                    },
                    {
                      id: 'recommended' as const,
                      title: 'Recommended',
                      desc: 'Balanced size and clarity (150 DPI) — ideal for sharing.',
                    },
                    {
                      id: 'high' as const,
                      title: 'High Quality',
                      desc: 'Print-grade preservation (300 DPI) with font/stream optimization.',
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCompressLevel(opt.id)}
                      className={`text-left p-3.5 rounded-lg border transition-colors ${
                        compressLevel === opt.id
                          ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-sm font-semibold text-slate-900">{opt.title}</div>
                      <p className="text-xs text-slate-600 mt-1">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              )}

              {tool.slug === 'merge-pdf' && (
                <p className="text-xs text-slate-600">
                  Files will be merged losslessly in the exact order shown above (#1 to #{files.length}). Use the up/down
                  arrows to rearrange before merging.
                </p>
              )}

              {tool.slug === 'split-pdf' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {[
                      { id: 'extract' as const, label: 'Extract Page Range', desc: 'Single PDF with chosen pages' },
                      { id: 'every' as const, label: 'Split Every N Pages', desc: 'Separate PDFs bundled as ZIP' },
                      { id: 'ranges' as const, label: 'Custom Parts (ZIP)', desc: 'Each comma range becomes 1 PDF' },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSplitMode(m.id)}
                        className={`text-left p-3 rounded-lg border transition-colors ${
                          splitMode === m.id
                            ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-sm font-semibold text-slate-900">{m.label}</div>
                        <div className="text-xs text-slate-600 mt-0.5">{m.desc}</div>
                      </button>
                    ))}
                  </div>
                  {splitMode === 'every' ? (
                    <div className="max-w-xs">
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">Pages Per Output File</label>
                      <input
                        type="number"
                        min="1"
                        max={inspectInfo?.pageCount || 500}
                        value={splitEveryN}
                        onChange={(e) => setSplitEveryN(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  ) : (
                    <div className="max-w-md">
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Page Ranges{inspectInfo?.pageCount ? ` (Document has ${inspectInfo.pageCount} pages)` : ''}
                      </label>
                      <input
                        type="text"
                        required
                        value={splitRange}
                        onChange={(e) => setSplitRange(e.target.value)}
                        placeholder="e.g. 1-3, 5, 7-9"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  )}
                </div>
              )}

              {tool.slug === 'rotate-pdf' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Rotation Angle</label>
                    <select
                      value={rotateAngle}
                      onChange={(e) => setRotateAngle(e.target.value as '90' | '180' | '270')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="90">90° Clockwise</option>
                      <option value="180">180° (Upside Down)</option>
                      <option value="270">90° Counter-Clockwise (270°)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">Apply To</label>
                    <select
                      value={rotateScope}
                      onChange={(e) => setRotateScope(e.target.value as 'all' | 'odd' | 'even' | 'custom')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="all">All Pages</option>
                      <option value="odd">Odd Pages Only (1, 3, 5...)</option>
                      <option value="even">Even Pages Only (2, 4, 6...)</option>
                      <option value="custom">Custom Page Range</option>
                    </select>
                  </div>
                  {rotateScope === 'custom' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">Custom Pages</label>
                      <input
                        type="text"
                        required
                        value={rotateCustomRange}
                        onChange={(e) => setRotateCustomRange(e.target.value)}
                        placeholder="e.g. 1, 3-5"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  )}
                </div>
              )}

              {tool.slug === 'protect-pdf' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Document Open Password (Required, min 4 chars)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={userPassword}
                        onChange={(e) => setUserPassword(e.target.value)}
                        placeholder="Enter password to open PDF"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Owner / Permissions Password (Optional)
                      </label>
                      <input
                        type="password"
                        value={ownerPassword}
                        onChange={(e) => setOwnerPassword(e.target.value)}
                        placeholder="Leave blank to match open password"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-6 text-sm text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPrint}
                        onChange={(e) => setAllowPrint(e.target.checked)}
                        className="rounded border-slate-300 text-[#1D4ED8]"
                      />
                      Allow Printing
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowCopy}
                        onChange={(e) => setAllowCopy(e.target.checked)}
                        className="rounded border-slate-300 text-[#1D4ED8]"
                      />
                      Allow Text Copying
                    </label>
                  </div>
                </div>
              )}

              {tool.slug === 'unlock-pdf' && (
                <div className="space-y-4">
                  <div className="max-w-md">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Current Document Password (Required)
                    </label>
                    <input
                      type="password"
                      required
                      value={unlockPassword}
                      onChange={(e) => setUnlockPassword(e.target.value)}
                      placeholder="Enter the valid password for this PDF"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <label className="flex items-start gap-2.5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      required
                      checked={unlockAuthorized}
                      onChange={(e) => setUnlockAuthorized(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#1D4ED8]"
                    />
                    <span>
                      I confirm that I am the owner of this PDF or hold explicit authorization to remove password
                      protection using the valid password provided above.
                    </span>
                  </label>
                </div>
              )}

              {/* Processing Progress Bar */}
              {isBusy && (
                <div className="space-y-1.5 pt-2">
                  <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                    <span>
                      {progress.phase === 'uploading'
                        ? 'Uploading securely to server...'
                        : 'Processing PDF on server...'}
                    </span>
                    <span className="font-mono tabular-nums">{progress.percent}%</span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#1D4ED8] transition-all duration-200"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Primary Action Button */}
              <div className="pt-2 flex items-center justify-end">
                <button
                  type="submit"
                  disabled={isBusy}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {isBusy ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Processing...
                    </>
                  ) : tool.slug === 'protect-pdf' ? (
                    <>
                      <Lock className="w-4 h-4" />
                      Encrypt &amp; Protect PDF
                    </>
                  ) : tool.slug === 'unlock-pdf' ? (
                    <>
                      <Unlock className="w-4 h-4" />
                      Unlock Authorized PDF
                    </>
                  ) : (
                    <>Process {tool.name}</>
                  )}
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
