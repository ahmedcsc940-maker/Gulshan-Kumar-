import {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  PageSizes,
  type PDFImage,
} from '@cantoo/pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import JSZip from 'jszip';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export interface PdfPageInfo {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfFileInfo {
  pageCount: number;
  pages: PdfPageInfo[];
  sizeBytes: number;
}

export interface RenderedPageImage {
  pageNumber: number;
  dataUrl: string;
  blob: Blob;
  width: number;
  height: number;
  sizeBytes: number;
}

export type EditorAnnotation =
  | {
      id: string;
      type: 'text';
      pageNumber: number;
      xRatio: number; // 0..1 from left
      yRatio: number; // 0..1 from top
      text: string;
      fontSize: number;
      color: string;
      bold?: boolean;
    }
  | {
      id: string;
      type: 'stamp';
      pageNumber: number;
      xRatio: number;
      yRatio: number;
      text: string;
      color: string;
      opacity: number;
    }
  | {
      id: string;
      type: 'box';
      pageNumber: number;
      xRatio: number;
      yRatio: number;
      widthRatio: number;
      heightRatio: number;
      fillColor: string;
      borderColor: string;
      opacity: number;
    }
  | {
      id: string;
      type: 'signature';
      pageNumber: number;
      xRatio: number;
      yRatio: number;
      widthRatio: number;
      heightRatio: number;
      dataUrl: string;
    }
  | {
      id: string;
      type: 'drawing';
      pageNumber: number;
      dataUrl: string;
      color: string;
      strokeWidth: number;
    };

export function sanitizeBaseName(filename: string): string {
  return filename
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'document';
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 15000);
}

export function bytesToPdfBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/pdf' });
}

export async function readFileAsUint8Array(file: File): Promise<Uint8Array> {
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

function hexToRgbColor(hex: string) {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  return rgb(Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0);
}

/**
 * Parses page range expressions like "1-3, 5, 7-9" into an array of 0-based page index groups.
 */
export function parsePageRangeGroups(input: string, totalPages: number): number[][] {
  const trimmed = input.trim();
  if (!trimmed) {
    return [Array.from({ length: totalPages }, (_, i) => i)];
  }
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const groups: number[][] = [];

  for (const part of parts) {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const start = Number(startStr);
      const end = Number(endStr);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end > totalPages ||
        start > end
      ) {
        throw new Error(`Invalid page range "${part}". Document has ${totalPages} page(s).`);
      }
      const indices: number[] = [];
      for (let p = start; p <= end; p++) indices.push(p - 1);
      groups.push(indices);
    } else {
      const pageNum = Number(part);
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > totalPages) {
        throw new Error(`Invalid page number "${part}". Document has ${totalPages} page(s).`);
      }
      groups.push([pageNum - 1]);
    }
  }

  if (groups.length === 0) {
    throw new Error('Specify at least one valid page number or range.');
  }
  return groups;
}

export function flattenUniqueIndices(groups: number[][]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const g of groups) {
    for (const idx of g) {
      if (!seen.has(idx)) {
        seen.add(idx);
        out.push(idx);
      }
    }
  }
  return out;
}

export async function inspectPdf(bytes: Uint8Array, password?: string): Promise<PdfFileInfo> {
  const doc = await PDFDocument.load(bytes, {
    password: password || undefined,
    ignoreEncryption: false,
  });
  const pages = doc.getPages().map((page, idx) => {
    const { width, height } = page.getSize();
    return {
      pageNumber: idx + 1,
      width: Math.round(width),
      height: Math.round(height),
      rotation: page.getRotation().angle,
    };
  });
  return {
    pageCount: doc.getPageCount(),
    pages,
    sizeBytes: bytes.byteLength,
  };
}

export async function renderPdfPageToImage(
  bytes: Uint8Array,
  pageNumber: number,
  options: {
    scale?: number;
    mimeType?: 'image/jpeg' | 'image/png';
    quality?: number;
    password?: string;
  } = {}
): Promise<RenderedPageImage> {
  const { scale = 1.5, mimeType = 'image/jpeg', quality = 0.9, password } = options;
  // Pass a copy because pdf.js may transfer the underlying ArrayBuffer to its worker
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    password: password || undefined,
  });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is not available in this browser');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('Failed to encode page canvas to image'));
        },
        mimeType,
        quality
      );
    });
    const dataUrl = canvas.toDataURL(mimeType, quality);
    return {
      pageNumber,
      dataUrl,
      blob,
      width: canvas.width,
      height: canvas.height,
      sizeBytes: blob.size,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export async function renderAllPdfThumbnails(
  bytes: Uint8Array,
  scale = 0.45,
  maxPages = 60
): Promise<RenderedPageImage[]> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  const results: RenderedPageImage[] = [];
  try {
    const count = Math.min(pdf.numPages, maxPages);
    for (let pageNum = 1; pageNum <= count; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      const blob = await (await fetch(dataUrl)).blob();
      results.push({
        pageNumber: pageNum,
        dataUrl,
        blob,
        width: canvas.width,
        height: canvas.height,
        sizeBytes: blob.size,
      });
    }
    return results;
  } finally {
    await loadingTask.destroy();
  }
}

// ==================== 1. PDF EDITOR ====================

export async function applyEditorAnnotations(
  bytes: Uint8Array,
  annotations: EditorAnnotation[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();

  for (const ann of annotations) {
    const page = pages[ann.pageNumber - 1];
    if (!page) continue;
    const { width, height } = page.getSize();

    if (ann.type === 'text') {
      const font = ann.bold ? fontBold : fontRegular;
      const size = Math.max(6, Math.min(72, ann.fontSize || 14));
      const x = Math.max(4, Math.min(width - 10, ann.xRatio * width));
      const y = Math.max(size, Math.min(height - size, height - ann.yRatio * height));
      page.drawText(ann.text, {
        x,
        y,
        size,
        font,
        color: hexToRgbColor(ann.color || '#0F172A'),
      });
    } else if (ann.type === 'stamp') {
      const text = (ann.text || 'APPROVED').toUpperCase();
      const size = 16;
      const textWidth = fontBold.widthOfTextAtSize(text, size);
      const padX = 12;
      const padY = 7;
      const boxW = textWidth + padX * 2;
      const boxH = size + padY * 2;
      const x = Math.max(8, Math.min(width - boxW - 8, ann.xRatio * width));
      const y = Math.max(8, Math.min(height - boxH - 8, height - ann.yRatio * height - boxH / 2));
      const c = hexToRgbColor(ann.color || '#B91C1C');
      const opacity = Math.max(0.15, Math.min(1, ann.opacity ?? 0.85));

      page.drawRectangle({
        x,
        y,
        width: boxW,
        height: boxH,
        borderColor: c,
        borderWidth: 2,
        borderOpacity: opacity,
        color: rgb(1, 1, 1),
        opacity: 0.12,
      });
      page.drawText(text, {
        x: x + padX,
        y: y + padY + 2,
        size,
        font: fontBold,
        color: c,
        opacity,
      });
    } else if (ann.type === 'box') {
      const boxW = Math.max(10, ann.widthRatio * width);
      const boxH = Math.max(8, ann.heightRatio * height);
      const x = Math.max(0, Math.min(width - boxW, ann.xRatio * width));
      const y = Math.max(0, Math.min(height - boxH, height - ann.yRatio * height - boxH));
      page.drawRectangle({
        x,
        y,
        width: boxW,
        height: boxH,
        color: hexToRgbColor(ann.fillColor || '#FEF08A'),
        opacity: Math.max(0.05, Math.min(1, ann.opacity ?? 0.45)),
        borderColor: hexToRgbColor(ann.borderColor || '#CA8A04'),
        borderWidth: ann.borderColor ? 1 : 0,
      });
    } else if (ann.type === 'signature') {
      const pngBytes = await fetch(ann.dataUrl).then((r) => r.arrayBuffer());
      const sigImg = await doc.embedPng(pngBytes);
      const sigW = Math.max(30, ann.widthRatio * width);
      const sigH = Math.max(15, ann.heightRatio * height);
      const x = Math.max(4, Math.min(width - sigW - 4, ann.xRatio * width));
      const y = Math.max(4, Math.min(height - sigH - 4, height - ann.yRatio * height - sigH / 2));
      page.drawImage(sigImg, { x, y, width: sigW, height: sigH });
    } else if (ann.type === 'drawing') {
      const pngBytes = await fetch(ann.dataUrl).then((r) => r.arrayBuffer());
      const drawImg = await doc.embedPng(pngBytes);
      page.drawImage(drawImg, { x: 0, y: 0, width, height });
    }
  }

  return doc.save({ useObjectStreams: true });
}

// ==================== 2. PDF TO JPG ====================

export async function convertPdfToJpgImages(
  bytes: Uint8Array,
  options: {
    scale: number;
    quality: number;
    pageRange?: string;
    onProgress?: (current: number, total: number) => void;
  }
): Promise<RenderedPageImage[]> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  try {
    const groups = parsePageRangeGroups(options.pageRange || '', pdf.numPages);
    const indices = flattenUniqueIndices(groups);
    const results: RenderedPageImage[] = [];

    for (let i = 0; i < indices.length; i++) {
      const pageNum = indices[i] + 1;
      options.onProgress?.(i + 1, indices.length);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: options.scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport, canvas }).promise;

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error(`Failed to render page ${pageNum} as JPG`))),
          'image/jpeg',
          options.quality
        );
      });
      const dataUrl = canvas.toDataURL('image/jpeg', options.quality);
      results.push({
        pageNumber: pageNum,
        dataUrl,
        blob,
        width: canvas.width,
        height: canvas.height,
        sizeBytes: blob.size,
      });
    }
    return results;
  } finally {
    await loadingTask.destroy();
  }
}

export async function buildJpgZip(images: RenderedPageImage[], baseName: string): Promise<Blob> {
  const zip = new JSZip();
  const safeBase = sanitizeBaseName(baseName);
  for (const img of images) {
    zip.file(`${safeBase}-page-${String(img.pageNumber).padStart(3, '0')}.jpg`, img.blob);
  }
  return zip.generateAsync({ type: 'blob' });
}

// ==================== 3. JPG / IMAGE TO PDF ====================

async function normalizeImageToEmbeddable(
  doc: PDFDocument,
  file: File
): Promise<PDFImage> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const lower = file.name.toLowerCase();
  const mime = (file.type || '').toLowerCase();

  try {
    if (mime === 'image/jpeg' || mime === 'image/jpg' || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      return await doc.embedJpg(raw);
    }
    if (mime === 'image/png' || lower.endsWith('.png')) {
      return await doc.embedPng(raw);
    }
  } catch {
    // Fall through to canvas re-encoding if file extension does not match actual bytes
  }

  // Fallback: decode any browser-supported image (WebP, BMP, mislabeled JPG) via HTMLImageElement -> JPEG
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Could not decode image "${file.name}"`));
      el.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    const jpegBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image conversion failed'))), 'image/jpeg', 0.92);
    });
    return await doc.embedJpg(new Uint8Array(await jpegBlob.arrayBuffer()));
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function convertImagesToPdf(
  files: File[],
  options: {
    pageSize: 'fit' | 'A4' | 'Letter' | 'Legal';
    orientation: 'auto' | 'portrait' | 'landscape';
    marginPt: number;
  }
): Promise<Uint8Array> {
  if (files.length === 0) throw new Error('Select at least one image file.');
  const doc = await PDFDocument.create();

  for (const file of files) {
    const embedded = await normalizeImageToEmbeddable(doc, file);
    const imgW = embedded.width;
    const imgH = embedded.height;

    if (options.pageSize === 'fit') {
      const m = options.marginPt;
      const page = doc.addPage([imgW + m * 2, imgH + m * 2]);
      page.drawImage(embedded, { x: m, y: m, width: imgW, height: imgH });
      continue;
    }

    const baseDims =
      options.pageSize === 'Letter'
        ? PageSizes.Letter
        : options.pageSize === 'Legal'
        ? PageSizes.Legal
        : PageSizes.A4;

    const isLandscape =
      options.orientation === 'landscape' ||
      (options.orientation === 'auto' && imgW > imgH);
    const pageW = isLandscape ? baseDims[1] : baseDims[0];
    const pageH = isLandscape ? baseDims[0] : baseDims[1];
    const page = doc.addPage([pageW, pageH]);

    const availW = Math.max(20, pageW - options.marginPt * 2);
    const availH = Math.max(20, pageH - options.marginPt * 2);
    const scale = Math.min(availW / imgW, availH / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    page.drawImage(embedded, { x, y, width: drawW, height: drawH });
  }

  return doc.save({ useObjectStreams: true });
}

// ==================== 4. PDF RESIZE ====================

export type ResizePreset = 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal' | 'Custom';

const MM_TO_PT = 72 / 25.4;

export async function resizePdfPages(
  bytes: Uint8Array,
  options: {
    preset: ResizePreset;
    customWidthMm?: number;
    customHeightMm?: number;
    orientation: 'keep' | 'portrait' | 'landscape';
    fitMode: 'fit' | 'stretch';
    pageRange?: string;
  }
): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const totalPages = src.getPageCount();
  const targetIndices = new Set(
    options.pageRange?.trim()
      ? flattenUniqueIndices(parsePageRangeGroups(options.pageRange, totalPages))
      : Array.from({ length: totalPages }, (_, i) => i)
  );

  const getBaseDims = (): [number, number] => {
    switch (options.preset) {
      case 'A3':
        return [...PageSizes.A3];
      case 'A5':
        return [...PageSizes.A5];
      case 'Letter':
        return [...PageSizes.Letter];
      case 'Legal':
        return [...PageSizes.Legal];
      case 'Custom': {
        const wMm = Math.max(20, Math.min(2000, options.customWidthMm || 210));
        const hMm = Math.max(20, Math.min(2000, options.customHeightMm || 297));
        return [wMm * MM_TO_PT, hMm * MM_TO_PT];
      }
      case 'A4':
      default:
        return [...PageSizes.A4];
    }
  };

  const [baseW, baseH] = getBaseDims();

  for (let i = 0; i < totalPages; i++) {
    const srcPage = src.getPage(i);
    if (!targetIndices.has(i)) {
      const [copied] = await out.copyPages(src, [i]);
      out.addPage(copied);
      continue;
    }

    const { width: origW, height: origH } = srcPage.getSize();
    const isOrigLandscape = origW > origH;
    let targetW = baseW;
    let targetH = baseH;

    if (options.orientation === 'landscape') {
      targetW = Math.max(baseW, baseH);
      targetH = Math.min(baseW, baseH);
    } else if (options.orientation === 'portrait') {
      targetW = Math.min(baseW, baseH);
      targetH = Math.max(baseW, baseH);
    } else if (options.orientation === 'keep' && isOrigLandscape !== (baseW > baseH)) {
      targetW = baseH;
      targetH = baseW;
    }

    const embedded = await out.embedPage(srcPage);
    const newPage = out.addPage([targetW, targetH]);

    if (options.fitMode === 'stretch') {
      newPage.drawPage(embedded, {
        x: 0,
        y: 0,
        width: targetW,
        height: targetH,
      });
    } else {
      const scale = Math.min(targetW / origW, targetH / origH);
      const drawW = origW * scale;
      const drawH = origH * scale;
      newPage.drawPage(embedded, {
        x: (targetW - drawW) / 2,
        y: (targetH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  }

  return out.save({ useObjectStreams: true });
}

// ==================== 5. PDF COMPRESS ====================

export type CompressionPreset = 'lossless' | 'balanced' | 'maximum';

export interface CompressResult {
  bytes: Uint8Array;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
  savedPercent: number;
  methodUsed: string;
}

export async function compressPdf(
  bytes: Uint8Array,
  preset: CompressionPreset,
  onProgress?: (current: number, total: number) => void
): Promise<CompressResult> {
  const originalBytes = bytes.byteLength;

  // Step 1: Always produce a cleanly rebuilt lossless PDF using object streams
  const srcDoc = await PDFDocument.load(bytes);
  const rebuilt = await PDFDocument.create();
  const copied = await rebuilt.copyPages(srcDoc, srcDoc.getPageIndices());
  copied.forEach((p) => rebuilt.addPage(p));
  const losslessBytes = await rebuilt.save({ useObjectStreams: true });

  if (preset === 'lossless') {
    const finalBytes = losslessBytes.byteLength < originalBytes ? losslessBytes : bytes;
    const saved = Math.max(0, originalBytes - finalBytes.byteLength);
    return {
      bytes: finalBytes,
      originalBytes,
      compressedBytes: finalBytes.byteLength,
      savedBytes: saved,
      savedPercent: originalBytes > 0 ? Math.round((saved / originalBytes) * 1000) / 10 : 0,
      methodUsed:
        losslessBytes.byteLength < originalBytes
          ? 'Lossless object-stream optimization'
          : 'Document already structurally optimal',
    };
  }

  // Step 2: Rasterize & JPEG-recompress pages via pdf.js + canvas for balanced / maximum reduction
  const scale = preset === 'maximum' ? 1.25 : 1.55;
  const quality = preset === 'maximum' ? 0.52 : 0.72;

  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  const rasterDoc = await PDFDocument.create();

  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      onProgress?.(p, pdf.numPages);
      const page = await pdf.getPage(p);
      const origViewport = page.getViewport({ scale: 1 });
      const renderViewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: renderViewport, canvas }).promise;

      const jpgBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Compression encode failed'))),
          'image/jpeg',
          quality
        );
      });
      const jpgImg = await rasterDoc.embedJpg(new Uint8Array(await jpgBlob.arrayBuffer()));
      const outPage = rasterDoc.addPage([origViewport.width, origViewport.height]);
      outPage.drawImage(jpgImg, {
        x: 0,
        y: 0,
        width: origViewport.width,
        height: origViewport.height,
      });
    }
  } finally {
    await loadingTask.destroy();
  }

  const rasterBytes = await rasterDoc.save({ useObjectStreams: true });

  // Pick the smallest valid output so we never inflate a tiny text-only PDF unnecessarily
  const candidates: Array<{ label: string; data: Uint8Array }> = [
    {
      label: preset === 'maximum' ? 'Maximum JPEG recompression (90 DPI)' : 'Balanced JPEG recompression (112 DPI)',
      data: rasterBytes,
    },
    { label: 'Lossless object-stream optimization (smaller than raster)', data: losslessBytes },
  ];
  candidates.sort((a, b) => a.data.byteLength - b.data.byteLength);
  const best = candidates[0];
  const saved = Math.max(0, originalBytes - best.data.byteLength);

  return {
    bytes: best.data,
    originalBytes,
    compressedBytes: best.data.byteLength,
    savedBytes: saved,
    savedPercent: originalBytes > 0 ? Math.round((saved / originalBytes) * 1000) / 10 : 0,
    methodUsed: best.label,
  };
}

// ==================== 6. MERGE PDF ====================

export async function mergePdfFiles(
  items: Array<{ file: File; pageRange?: string }>
): Promise<{ bytes: Uint8Array; totalPages: number }> {
  if (items.length < 2) {
    throw new Error('Add at least 2 PDF files to merge.');
  }
  const merged = await PDFDocument.create();

  for (const item of items) {
    const raw = await readFileAsUint8Array(item.file);
    const src = await PDFDocument.load(raw);
    const indices = item.pageRange?.trim()
      ? flattenUniqueIndices(parsePageRangeGroups(item.pageRange, src.getPageCount()))
      : src.getPageIndices();
    const pages = await merged.copyPages(src, indices);
    pages.forEach((p) => merged.addPage(p));
  }

  const bytes = await merged.save({ useObjectStreams: true });
  return { bytes, totalPages: merged.getPageCount() };
}

// ==================== 7. SPLIT PDF ====================

export interface SplitPdfOutput {
  filename: string;
  pageLabel: string;
  pageCount: number;
  bytes: Uint8Array;
}

export async function splitPdfFile(
  bytes: Uint8Array,
  baseFilename: string,
  mode: 'ranges' | 'extract' | 'every-page',
  rangeExpression: string
): Promise<SplitPdfOutput[]> {
  const src = await PDFDocument.load(bytes);
  const totalPages = src.getPageCount();
  const safeBase = sanitizeBaseName(baseFilename);
  const outputs: SplitPdfOutput[] = [];

  if (mode === 'every-page') {
    for (let i = 0; i < totalPages; i++) {
      const part = await PDFDocument.create();
      const [copied] = await part.copyPages(src, [i]);
      part.addPage(copied);
      const outBytes = await part.save({ useObjectStreams: true });
      outputs.push({
        filename: `${safeBase}-page-${String(i + 1).padStart(3, '0')}.pdf`,
        pageLabel: `Page ${i + 1}`,
        pageCount: 1,
        bytes: outBytes,
      });
    }
    return outputs;
  }

  const groups = parsePageRangeGroups(rangeExpression, totalPages);

  if (mode === 'extract') {
    const indices = flattenUniqueIndices(groups);
    const part = await PDFDocument.create();
    const copied = await part.copyPages(src, indices);
    copied.forEach((p) => part.addPage(p));
    const outBytes = await part.save({ useObjectStreams: true });
    outputs.push({
      filename: `${safeBase}-extracted.pdf`,
      pageLabel: `Pages ${indices.map((idx) => idx + 1).join(', ')}`,
      pageCount: indices.length,
      bytes: outBytes,
    });
    return outputs;
  }

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    const part = await PDFDocument.create();
    const copied = await part.copyPages(src, group);
    copied.forEach((p) => part.addPage(p));
    const outBytes = await part.save({ useObjectStreams: true });
    const first = group[0] + 1;
    const last = group[group.length - 1] + 1;
    const label = first === last ? `Page ${first}` : `Pages ${first}-${last}`;
    outputs.push({
      filename: `${safeBase}-part-${gIdx + 1}-p${first}${first === last ? '' : `-${last}`}.pdf`,
      pageLabel: label,
      pageCount: group.length,
      bytes: outBytes,
    });
  }

  return outputs;
}

export async function buildSplitZip(outputs: SplitPdfOutput[]): Promise<Blob> {
  const zip = new JSZip();
  for (const out of outputs) {
    zip.file(out.filename, out.bytes);
  }
  return zip.generateAsync({ type: 'blob' });
}

// ==================== 8. ROTATE PDF ====================

export async function rotatePdfPages(
  bytes: Uint8Array,
  pageDeltaDegrees: Record<number, number>
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const delta = pageDeltaDegrees[i + 1] || 0;
    if (delta !== 0) {
      const current = pages[i].getRotation().angle;
      const next = (((current + delta) % 360) + 360) % 360;
      pages[i].setRotation(degrees(next));
    }
  }
  return doc.save({ useObjectStreams: true });
}

// ==================== 9. PROTECT PDF ====================

export async function protectPdfWithPassword(
  bytes: Uint8Array,
  options: {
    userPassword: string;
    ownerPassword?: string;
    allowPrinting: boolean;
    allowCopying: boolean;
    allowModifying: boolean;
  }
): Promise<Uint8Array> {
  const userPassword = options.userPassword;
  if (!userPassword || userPassword.length < 4) {
    throw new Error('Enter a protection password of at least 4 characters.');
  }
  const doc = await PDFDocument.load(bytes);
  await doc.encrypt({
    userPassword,
    ownerPassword: options.ownerPassword?.trim() || `${userPassword}-owner`,
    permissions: {
      printing: options.allowPrinting ? 'highResolution' : false,
      copying: options.allowCopying,
      modifying: options.allowModifying,
      annotating: options.allowModifying,
      fillingForms: options.allowModifying,
      contentAccessibility: true,
      documentAssembly: options.allowModifying,
    },
  });
  return doc.save();
}

// ==================== 10. UNLOCK PDF (AUTHORIZED FILES ONLY) ====================

export async function unlockAuthorizedPdf(
  bytes: Uint8Array,
  password: string
): Promise<{ bytes: Uint8Array; pageCount: number }> {
  if (!password) {
    throw new Error('Enter the authorized document password to unlock this PDF.');
  }
  let encryptedDoc: PDFDocument;
  try {
    encryptedDoc = await PDFDocument.load(bytes, {
      password,
      ignoreEncryption: false,
    });
  } catch {
    throw new Error('Incorrect password or unsupported encryption algorithm. Verify the authorized password and try again.');
  }

  const unlocked = await PDFDocument.create();
  const copied = await unlocked.copyPages(encryptedDoc, encryptedDoc.getPageIndices());
  copied.forEach((p) => unlocked.addPage(p));
  const outBytes = await unlocked.save({ useObjectStreams: true });
  return {
    bytes: outBytes,
    pageCount: unlocked.getPageCount(),
  };
}
