import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';
import { requireAuth, type AuthedRequest } from '../auth.ts';

const execFileAsync = promisify(execFile);

export const pdfToolsRouter = Router();
pdfToolsRouter.use('/pdf', requireAuth);

const MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB per file
const MAX_MULTI_FILES = 25;
const TEMP_TTL_MS = 10 * 60 * 1000; // 10 minutes auto-deletion window
const GS_BINARY = '/usr/bin/gs';

const TMP_BASE = path.resolve(process.cwd(), 'data', 'pdf-tmp');
const UPLOADS_DIR = path.join(TMP_BASE, 'uploads');
const DOWNLOADS_DIR = path.join(TMP_BASE, 'downloads');
const PREVIEWS_DIR = path.join(TMP_BASE, 'previews');

interface DownloadEntry {
  token: string;
  ownerUserId: number;
  filePath: string;
  downloadName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
  expiresAt: number;
}

interface PreviewSession {
  token: string;
  ownerUserId: number;
  dirPath: string;
  pageCount: number;
  createdAt: number;
  expiresAt: number;
}

const downloadRegistry = new Map<string, DownloadEntry>();
const previewRegistry = new Map<string, PreviewSession>();
let cleanupInterval: ReturnType<typeof setInterval> | null = null;

function ensureDirs() {
  for (const dir of [TMP_BASE, UPLOADS_DIR, DOWNLOADS_DIR, PREVIEWS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function safeRmSync(targetPath: string) {
  try {
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(TMP_BASE + path.sep) && resolved !== TMP_BASE) return;
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
}

function sweepExpiredTempFiles() {
  const now = Date.now();
  for (const [token, entry] of downloadRegistry.entries()) {
    if (now >= entry.expiresAt) {
      safeRmSync(path.dirname(entry.filePath));
      downloadRegistry.delete(token);
    }
  }
  for (const [token, session] of previewRegistry.entries()) {
    if (now >= session.expiresAt) {
      safeRmSync(session.dirPath);
      previewRegistry.delete(token);
    }
  }
  // Sweep orphan folders older than TTL
  for (const dir of [UPLOADS_DIR, DOWNLOADS_DIR, PREVIEWS_DIR]) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const item of fs.readdirSync(dir)) {
        const full = path.join(dir, item);
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > TEMP_TTL_MS * 1.5) {
          safeRmSync(full);
        }
      }
    } catch {
      // ignore sweep error
    }
  }
}

export function initPdfTempCleanup() {
  ensureDirs();
  // Clean stale leftovers from prior runs on boot
  for (const dir of [UPLOADS_DIR, DOWNLOADS_DIR, PREVIEWS_DIR]) {
    if (fs.existsSync(dir)) {
      for (const item of fs.readdirSync(dir)) {
        safeRmSync(path.join(dir, item));
      }
    }
  }
  if (!cleanupInterval) {
    cleanupInterval = setInterval(sweepExpiredTempFiles, 60_000);
    cleanupInterval.unref();
  }
}

export function cleanupAllPdfTemp() {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
  downloadRegistry.clear();
  previewRegistry.clear();
  for (const dir of [UPLOADS_DIR, DOWNLOADS_DIR, PREVIEWS_DIR]) {
    if (fs.existsSync(dir)) {
      for (const item of fs.readdirSync(dir)) {
        safeRmSync(path.join(dir, item));
      }
    }
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureDirs();
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 10);
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_MULTI_FILES,
  },
});

function sanitizeBaseName(originalName: string, fallback = 'document'): string {
  const base = path.basename(originalName || fallback, path.extname(originalName || ''));
  const clean = base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return clean || fallback;
}

function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function assertPdfMagic(filePath: string) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, 1024, 0);
    const header = buf.subarray(0, bytesRead).toString('latin1');
    if (!header.includes('%PDF-')) {
      throw new Error('Uploaded file is not a valid PDF document.');
    }
  } finally {
    fs.closeSync(fd);
  }
}

function assertImageMagic(filePath: string): 'jpeg' | 'png' | 'webp' {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      return 'webp';
    }
    throw new Error('Only valid JPG, PNG, or WebP image files are supported.');
  } finally {
    fs.closeSync(fd);
  }
}

function cleanupUploadedFiles(req: Request) {
  const files: Express.Multer.File[] = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) {
    files.push(...req.files);
  } else if (req.files && typeof req.files === 'object') {
    for (const arr of Object.values(req.files)) {
      if (Array.isArray(arr)) files.push(...arr);
    }
  }
  for (const f of files) {
    safeRmSync(f.path);
  }
}

function registerDownload(
  bufferOrPath: Buffer | string,
  downloadName: string,
  mimeType: string,
  ownerUserId: number
): DownloadEntry {
  ensureDirs();
  const token = crypto.randomUUID();
  const jobDir = path.join(DOWNLOADS_DIR, token);
  fs.mkdirSync(jobDir, { recursive: true });
  const ext = path.extname(downloadName) || (mimeType === 'application/zip' ? '.zip' : '.pdf');
  const outPath = path.join(jobDir, `output${ext.replace(/[^a-z0-9.]/gi, '')}`);

  if (typeof bufferOrPath === 'string') {
    fs.copyFileSync(bufferOrPath, outPath);
  } else {
    fs.writeFileSync(outPath, bufferOrPath);
  }

  const stat = fs.statSync(outPath);
  const now = Date.now();
  const entry: DownloadEntry = {
    token,
    ownerUserId,
    filePath: outPath,
    downloadName: downloadName.replace(/["\r\n\\/]/g, '_'),
    mimeType,
    sizeBytes: stat.size,
    createdAt: now,
    expiresAt: now + TEMP_TTL_MS,
  };
  downloadRegistry.set(token, entry);
  return entry;
}

async function runGhostscript(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const safeArgs = ['-dSAFER', '-dBATCH', '-dNOPAUSE', '-dQUIET', ...args];
  return execFileAsync(GS_BINARY, safeArgs, {
    timeout: 90_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function parsePageRange(rangeStr: string, totalPages: number): number[] {
  const trimmed = (rangeStr || '').trim();
  if (!trimmed) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set<number>();
  const parts = trimmed.split(',');
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;
    const dashMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (dashMatch) {
      const start = Number(dashMatch[1]);
      const end = Number(dashMatch[2]);
      if (start < 1 || end < 1 || start > totalPages || end > totalPages || start > end) {
        throw new Error(`Invalid page range "${part}". Document has ${totalPages} page(s).`);
      }
      for (let p = start; p <= end; p++) pages.add(p);
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p < 1 || p > totalPages) {
        throw new Error(`Page ${p} is out of bounds. Document has ${totalPages} page(s).`);
      }
      pages.add(p);
    } else {
      throw new Error(`Invalid page range syntax "${part}". Use formats like "1-3, 5".`);
    }
  }
  const sorted = Array.from(pages).sort((a, b) => a - b);
  if (sorted.length === 0) {
    throw new Error('No valid pages selected.');
  }
  return sorted;
}

function parseHexColor(hex: string): { r: number; g: number; b: number } {
  const cleaned = String(hex || '#1e3a8a').replace(/^#/, '');
  const full = cleaned.length === 3 ? cleaned.split('').map((c) => c + c).join('') : cleaned;
  if (!/^[0-9a-f]{6}$/i.test(full)) {
    return { r: 0.12, g: 0.23, b: 0.54 };
  }
  return {
    r: parseInt(full.slice(0, 2), 16) / 255,
    g: parseInt(full.slice(2, 4), 16) / 255,
    b: parseInt(full.slice(4, 6), 16) / 255,
  };
}

async function createZipFromFiles(files: Array<{ filePath: string; name: string }>, outZipPath: string): Promise<void> {
  const zip = new JSZip();
  for (const f of files) {
    zip.file(f.name, fs.readFileSync(f.filePath));
  }
  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  fs.writeFileSync(outZipPath, zipBuffer);
}

function handleUpload(middleware: ReturnType<typeof upload.single> | ReturnType<typeof upload.array>) {
  return (req: Request, res: Response, next: NextFunction) => {
    middleware(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            res.status(413).json({ error: 'File exceeds the 50 MB maximum upload limit.' });
            return;
          }
          if (err.code === 'LIMIT_FILE_COUNT') {
            res.status(400).json({ error: `Maximum ${MAX_MULTI_FILES} files can be uploaded at once.` });
            return;
          }
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed.' });
        return;
      }
      next();
    });
  };
}

// ==================== 0. METADATA & LIMITS ====================

pdfToolsRouter.get('/pdf/limits', (_req, res) => {
  res.json({
    maxFileSizeBytes: MAX_FILE_BYTES,
    maxMultiFiles: MAX_MULTI_FILES,
    autoDeleteMinutes: Math.round(TEMP_TTL_MS / 60000),
    engine: '@cantoo/pdf-lib + Ghostscript + JSZip',
  });
});

// ==================== 1. INSPECT PDF ====================

pdfToolsRouter.post('/pdf/inspect', handleUpload(upload.single('file')), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file.' });
      return;
    }
    assertPdfMagic(req.file.path);
    const rawBytes = fs.readFileSync(req.file.path);
    try {
      const pdfDoc = await PDFDocument.load(rawBytes);
      const pages = pdfDoc.getPages().map((page, idx) => {
        const { width, height } = page.getSize();
        return {
          pageNumber: idx + 1,
          widthPt: Math.round(width),
          heightPt: Math.round(height),
        };
      });
      res.json({
        fileName: req.file.originalname,
        fileSize: req.file.size,
        pageCount: pages.length,
        isEncrypted: false,
        pages,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (/encrypt/i.test(msg)) {
        res.json({
          fileName: req.file.originalname,
          fileSize: req.file.size,
          pageCount: 0,
          isEncrypted: true,
          pages: [],
        });
        return;
      }
      throw new Error('Could not parse PDF structure. The file may be corrupted.');
    }
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect PDF' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 2. PDF EDITOR: RENDER PREVIEWS & APPLY EDITS ====================

pdfToolsRouter.post('/pdf/editor/render', handleUpload(upload.single('file')), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to edit.' });
      return;
    }
    assertPdfMagic(req.file.path);
    const rawBytes = fs.readFileSync(req.file.path);
    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(rawBytes);
    } catch (err: unknown) {
      if (err instanceof Error && /encrypt/i.test(err.message)) {
        res.status(400).json({ error: 'This PDF is password-protected. Unlock it first before editing.' });
        return;
      }
      throw new Error('Invalid or corrupted PDF file.');
    }

    const pagesMeta = pdfDoc.getPages().map((p, idx) => {
      const { width, height } = p.getSize();
      return { pageNumber: idx + 1, widthPt: Math.round(width), heightPt: Math.round(height) };
    });

    const maxPreviewPages = Math.min(pagesMeta.length, 30);
    const token = crypto.randomUUID();
    const previewDir = path.join(PREVIEWS_DIR, token);
    fs.mkdirSync(previewDir, { recursive: true });

    await runGhostscript([
      '-sDEVICE=jpeg',
      '-dJPEGQ=82',
      '-r108',
      '-dFirstPage=1',
      `-dLastPage=${maxPreviewPages}`,
      `-sOutputFile=${path.join(previewDir, 'page-%d.jpg')}`,
      req.file.path,
    ]);

    const now = Date.now();
    previewRegistry.set(token, {
      token,
      ownerUserId: (req as AuthedRequest).user!.id,
      dirPath: previewDir,
      pageCount: maxPreviewPages,
      createdAt: now,
      expiresAt: now + TEMP_TTL_MS,
    });

    res.json({
      sessionToken: token,
      fileName: req.file.originalname,
      fileSize: req.file.size,
      pageCount: pagesMeta.length,
      previewedPages: maxPreviewPages,
      pages: pagesMeta.map((p) => ({
        ...p,
        previewUrl: p.pageNumber <= maxPreviewPages ? `/api/pdf/preview/${token}/${p.pageNumber}` : null,
      })),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to render PDF previews' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

pdfToolsRouter.post('/pdf/editor/apply', handleUpload(upload.single('file')), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Original PDF file is required.' });
      return;
    }
    assertPdfMagic(req.file.path);

    let ops: {
      texts?: Array<{
        page: number;
        text: string;
        xNorm: number;
        yNorm: number;
        fontSize?: number;
        color?: string;
        bold?: boolean;
      }>;
      highlights?: Array<{
        page: number;
        xNorm: number;
        yNorm: number;
        wNorm: number;
        hNorm: number;
        color?: string;
        opacity?: number;
      }>;
      signatures?: Array<{
        page: number;
        dataUrl: string;
        xNorm: number;
        yNorm: number;
        wNorm: number;
        hNorm: number;
      }>;
      drawings?: Array<{
        page: number;
        dataUrl: string;
      }>;
      watermark?: {
        text: string;
        opacity?: number;
        fontSize?: number;
      } | null;
      pageNumbers?: {
        enabled: boolean;
        position?: 'bottom-center' | 'bottom-right' | 'top-right';
        startFrom?: number;
      } | null;
      pageOrder?: number[];
    } = {};

    try {
      ops = JSON.parse(String(req.body?.operations || '{}'));
    } catch {
      res.status(400).json({ error: 'Invalid editor operations payload.' });
      return;
    }

    const srcBytes = fs.readFileSync(req.file.path);
    const srcDoc = await PDFDocument.load(srcBytes);
    const totalSrcPages = srcDoc.getPageCount();

    // Build output document respecting pageOrder if provided
    const targetOrder =
      Array.isArray(ops.pageOrder) && ops.pageOrder.length > 0
        ? ops.pageOrder.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalSrcPages)
        : Array.from({ length: totalSrcPages }, (_, i) => i + 1);

    if (targetOrder.length === 0) {
      res.status(400).json({ error: 'At least one page must remain in the edited PDF.' });
      return;
    }

    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(
      srcDoc,
      targetOrder.map((p) => p - 1)
    );
    copied.forEach((p) => outDoc.addPage(p));

    const fontRegular = await outDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await outDoc.embedFont(StandardFonts.HelveticaBold);

    // Map original page number -> array of output page indices
    const origToOutIndices = new Map<number, number[]>();
    targetOrder.forEach((origPage, outIdx) => {
      const list = origToOutIndices.get(origPage) || [];
      list.push(outIdx);
      origToOutIndices.set(origPage, list);
    });

    const outPages = outDoc.getPages();

    // Draw highlights
    if (Array.isArray(ops.highlights)) {
      for (const h of ops.highlights) {
        const indices = origToOutIndices.get(Number(h.page)) || [];
        const c = parseHexColor(h.color || '#facc15');
        const opacity = Math.min(0.85, Math.max(0.1, Number(h.opacity) || 0.35));
        for (const idx of indices) {
          const page = outPages[idx];
          const { width, height } = page.getSize();
          const rectW = Math.max(4, Math.min(1, Number(h.wNorm) || 0.2) * width);
          const rectH = Math.max(4, Math.min(1, Number(h.hNorm) || 0.05) * height);
          const x = Math.max(0, Math.min(1, Number(h.xNorm) || 0) * width);
          const yTop = Math.max(0, Math.min(1, Number(h.yNorm) || 0) * height);
          const y = Math.max(0, height - yTop - rectH);
          page.drawRectangle({
            x,
            y,
            width: rectW,
            height: rectH,
            color: rgb(c.r, c.g, c.b),
            opacity,
          });
        }
      }
    }

    // Draw text annotations
    if (Array.isArray(ops.texts)) {
      for (const t of ops.texts) {
        const text = String(t.text || '').trim();
        if (!text) continue;
        const indices = origToOutIndices.get(Number(t.page)) || [];
        const fontSize = Math.min(72, Math.max(8, Number(t.fontSize) || 14));
        const c = parseHexColor(t.color || '#0f172a');
        const font = t.bold ? fontBold : fontRegular;
        for (const idx of indices) {
          const page = outPages[idx];
          const { width, height } = page.getSize();
          const x = Math.max(4, Math.min(width - 20, Number(t.xNorm) * width));
          const yTop = Math.max(fontSize, Math.min(height - 4, Number(t.yNorm) * height));
          const y = Math.max(4, height - yTop - fontSize * 0.8);
          page.drawText(text, {
            x,
            y,
            size: fontSize,
            font,
            color: rgb(c.r, c.g, c.b),
          });
        }
      }
    }

    // Draw PNG signatures
    if (Array.isArray(ops.signatures)) {
      for (const s of ops.signatures) {
        if (typeof s.dataUrl !== 'string' || !s.dataUrl.startsWith('data:image/png;base64,')) continue;
        const b64 = s.dataUrl.slice('data:image/png;base64,'.length);
        const pngBytes = Buffer.from(b64, 'base64');
        if (pngBytes.length > 4 * 1024 * 1024) continue;
        const embeddedImg = await outDoc.embedPng(pngBytes);
        const indices = origToOutIndices.get(Number(s.page)) || [];
        for (const idx of indices) {
          const page = outPages[idx];
          const { width, height } = page.getSize();
          const imgW = Math.max(24, Math.min(1, Number(s.wNorm) || 0.25) * width);
          const imgH = Math.max(16, Math.min(1, Number(s.hNorm) || 0.1) * height);
          const x = Math.max(0, Math.min(width - imgW, Number(s.xNorm) * width));
          const yTop = Math.max(0, Math.min(height, Number(s.yNorm) * height));
          const y = Math.max(0, height - yTop - imgH);
          page.drawImage(embeddedImg, { x, y, width: imgW, height: imgH });
        }
      }
    }

    // Draw freehand PNG drawing overlays
    if (Array.isArray(ops.drawings)) {
      for (const d of ops.drawings) {
        if (typeof d.dataUrl !== 'string' || !d.dataUrl.startsWith('data:image/png;base64,')) continue;
        const b64 = d.dataUrl.slice('data:image/png;base64,'.length);
        const pngBytes = Buffer.from(b64, 'base64');
        if (pngBytes.length > 6 * 1024 * 1024) continue;
        const embeddedImg = await outDoc.embedPng(pngBytes);
        const indices = origToOutIndices.get(Number(d.page)) || [];
        for (const idx of indices) {
          const page = outPages[idx];
          const { width, height } = page.getSize();
          page.drawImage(embeddedImg, { x: 0, y: 0, width, height });
        }
      }
    }

    // Optional diagonal watermark across all pages
    if (ops.watermark && String(ops.watermark.text || '').trim()) {
      const wmText = String(ops.watermark.text).trim().slice(0, 80);
      const wmSize = Math.min(84, Math.max(18, Number(ops.watermark.fontSize) || 44));
      const wmOpacity = Math.min(0.6, Math.max(0.06, Number(ops.watermark.opacity) || 0.16));
      for (const page of outPages) {
        const { width, height } = page.getSize();
        const textWidth = fontBold.widthOfTextAtSize(wmText, wmSize);
        page.drawText(wmText, {
          x: Math.max(20, (width - textWidth * 0.7) / 2),
          y: height * 0.42,
          size: wmSize,
          font: fontBold,
          color: rgb(0.15, 0.39, 0.92),
          opacity: wmOpacity,
          rotate: degrees(35),
        });
      }
    }

    // Optional page numbers
    if (ops.pageNumbers?.enabled) {
      const startFrom = Number(ops.pageNumbers.startFrom) || 1;
      const position = ops.pageNumbers.position || 'bottom-center';
      outPages.forEach((page, i) => {
        const { width, height } = page.getSize();
        const label = `${startFrom + i} / ${startFrom + outPages.length - 1}`;
        const labelW = fontRegular.widthOfTextAtSize(label, 10);
        let x = (width - labelW) / 2;
        let y = 20;
        if (position === 'bottom-right') {
          x = width - labelW - 28;
          y = 20;
        } else if (position === 'top-right') {
          x = width - labelW - 28;
          y = height - 28;
        }
        page.drawText(label, {
          x,
          y,
          size: 10,
          font: fontRegular,
          color: rgb(0.32, 0.38, 0.48),
        });
      });
    }

    const outBytes = await outDoc.save();
    const baseName = sanitizeBaseName(req.file.originalname, 'edited');
    const entry = registerDownload(
      Buffer.from(outBytes),
      `${baseName}-edited.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      pageCount: outPages.length,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to apply PDF edits' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 3. PDF TO JPG ====================

pdfToolsRouter.post('/pdf/pdf-to-jpg', handleUpload(upload.single('file')), async (req, res) => {
  const workDir = path.join(UPLOADS_DIR, `job-${crypto.randomUUID()}`);
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to convert.' });
      return;
    }
    assertPdfMagic(req.file.path);
    fs.mkdirSync(workDir, { recursive: true });

    const rawBytes = fs.readFileSync(req.file.path);
    const pdfDoc = await PDFDocument.load(rawBytes);
    const totalPages = pdfDoc.getPageCount();
    const dpi = [100, 150, 200].includes(Number(req.body?.dpi)) ? Number(req.body.dpi) : 150;
    const quality = Math.min(95, Math.max(65, Number(req.body?.quality) || 88));
    const selectedPages = parsePageRange(String(req.body?.pageRange || ''), totalPages);

    if (selectedPages.length > 60) {
      res.status(400).json({ error: 'Please convert at most 60 pages per batch to ensure fast server processing.' });
      return;
    }

    // Extract selected pages into a temporary subset PDF if user chose a custom range
    let inputPdfForGs = req.file.path;
    if (selectedPages.length !== totalPages) {
      const subsetDoc = await PDFDocument.create();
      const copied = await subsetDoc.copyPages(
        pdfDoc,
        selectedPages.map((p) => p - 1)
      );
      copied.forEach((p) => subsetDoc.addPage(p));
      inputPdfForGs = path.join(workDir, 'subset.pdf');
      fs.writeFileSync(inputPdfForGs, await subsetDoc.save());
    }

    const outPattern = path.join(workDir, 'page-%03d.jpg');
    await runGhostscript([
      '-sDEVICE=jpeg',
      `-dJPEGQ=${quality}`,
      `-r${dpi}`,
      `-sOutputFile=${outPattern}`,
      inputPdfForGs,
    ]);

    const jpgFiles = fs
      .readdirSync(workDir)
      .filter((f) => f.endsWith('.jpg'))
      .sort();

    if (jpgFiles.length === 0) {
      throw new Error('Could not render any JPG images from this PDF.');
    }

    // Create preview thumbnails (up to 12 pages)
    const previewToken = crypto.randomUUID();
    const previewDir = path.join(PREVIEWS_DIR, previewToken);
    fs.mkdirSync(previewDir, { recursive: true });
    const previewUrls: Array<{ pageNumber: number; url: string }> = [];
    const maxThumbs = Math.min(jpgFiles.length, 12);
    for (let i = 0; i < maxThumbs; i++) {
      const srcImg = path.join(workDir, jpgFiles[i]);
      const destThumb = path.join(previewDir, `page-${i + 1}.jpg`);
      fs.copyFileSync(srcImg, destThumb);
      previewUrls.push({
        pageNumber: selectedPages[i] || i + 1,
        url: `/api/pdf/preview/${previewToken}/${i + 1}`,
      });
    }
    const ownerId = (req as AuthedRequest).user!.id;
    const now = Date.now();
    previewRegistry.set(previewToken, {
      token: previewToken,
      ownerUserId: ownerId,
      dirPath: previewDir,
      pageCount: maxThumbs,
      createdAt: now,
      expiresAt: now + TEMP_TTL_MS,
    });

    const baseName = sanitizeBaseName(req.file.originalname, 'pages');
    let entry: DownloadEntry;
    if (jpgFiles.length === 1) {
      entry = registerDownload(
        path.join(workDir, jpgFiles[0]),
        `${baseName}-page-${selectedPages[0] || 1}.jpg`,
        'image/jpeg',
        ownerId
      );
    } else {
      const zipPath = path.join(workDir, `${baseName}-images.zip`);
      await createZipFromFiles(
        jpgFiles.map((f, idx) => ({
          filePath: path.join(workDir, f),
          name: `${baseName}-page-${String(selectedPages[idx] || idx + 1).padStart(3, '0')}.jpg`,
        })),
        zipPath
      );
      entry = registerDownload(zipPath, `${baseName}-jpg-pages.zip`, 'application/zip', ownerId);
    }

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      imageCount: jpgFiles.length,
      dpi,
      previews: previewUrls,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF to JPG conversion failed' });
  } finally {
    cleanupUploadedFiles(req);
    safeRmSync(workDir);
  }
});

// ==================== 4. JPG TO PDF ====================

const PAGE_DIMENSIONS_PT: Record<string, { w: number; h: number }> = {
  A4: { w: 595.28, h: 841.89 },
  A3: { w: 841.89, h: 1190.55 },
  A5: { w: 419.53, h: 595.28 },
  Letter: { w: 612, h: 792 },
  Legal: { w: 612, h: 1008 },
};

pdfToolsRouter.post('/pdf/jpg-to-pdf', handleUpload(upload.array('files', MAX_MULTI_FILES)), async (req, res) => {
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Please upload at least one JPG, PNG, or WebP image.' });
      return;
    }

    const pageSize = String(req.body?.pageSize || 'A4');
    const orientation = String(req.body?.orientation || 'auto');
    const marginOpt = String(req.body?.margin || 'small');
    const marginPt = marginOpt === 'none' ? 0 : marginOpt === 'normal' ? 36 : 18;

    const pdfDoc = await PDFDocument.create();

    for (const file of files) {
      const kind = assertImageMagic(file.path);
      if (kind === 'webp') {
        throw new Error('Server-side JPG to PDF supports JPG and PNG files. Please upload JPG or PNG images.');
      }
      const imgBuffer = fs.readFileSync(file.path);
      const embedAsPng = kind === 'png';

      const embedded = embedAsPng ? await pdfDoc.embedPng(imgBuffer) : await pdfDoc.embedJpg(imgBuffer);
      const imgW = embedded.width;
      const imgH = embedded.height;

      if (pageSize === 'Fit') {
        const pageW = imgW + marginPt * 2;
        const pageH = imgH + marginPt * 2;
        const page = pdfDoc.addPage([pageW, pageH]);
        page.drawImage(embedded, { x: marginPt, y: marginPt, width: imgW, height: imgH });
      } else {
        const base = PAGE_DIMENSIONS_PT[pageSize] || PAGE_DIMENSIONS_PT.A4;
        const isLandscape =
          orientation === 'landscape' || (orientation === 'auto' && imgW > imgH);
        const pageW = isLandscape ? base.h : base.w;
        const pageH = isLandscape ? base.w : base.h;
        const page = pdfDoc.addPage([pageW, pageH]);

        const availW = Math.max(10, pageW - marginPt * 2);
        const availH = Math.max(10, pageH - marginPt * 2);
        const scale = Math.min(availW / imgW, availH / imgH);
        const drawW = imgW * scale;
        const drawH = imgH * scale;
        const x = (pageW - drawW) / 2;
        const y = (pageH - drawH) / 2;
        page.drawImage(embedded, { x, y, width: drawW, height: drawH });
      }
    }

    const outBytes = await pdfDoc.save();
    const totalInputSize = files.reduce((sum, f) => sum + f.size, 0);
    const baseName = files.length === 1 ? sanitizeBaseName(files[0].originalname, 'image') : 'images-combined';
    const entry = registerDownload(
      Buffer.from(outBytes),
      `${baseName}.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: totalInputSize,
      outputSize: entry.sizeBytes,
      pageCount: files.length,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'JPG to PDF conversion failed' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 5. PDF RESIZE ====================

pdfToolsRouter.post('/pdf/resize', handleUpload(upload.single('file')), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to resize.' });
      return;
    }
    assertPdfMagic(req.file.path);

    const pageSize = String(req.body?.pageSize || 'A4');
    const orientation = String(req.body?.orientation || 'keep');
    const fitMode = String(req.body?.fitMode || 'fit');

    let targetBase = PAGE_DIMENSIONS_PT[pageSize] || PAGE_DIMENSIONS_PT.A4;
    if (pageSize === 'Custom') {
      const wMm = Math.min(1500, Math.max(50, Number(req.body?.customWidthMm) || 210));
      const hMm = Math.min(1500, Math.max(50, Number(req.body?.customHeightMm) || 297));
      targetBase = { w: (wMm / 25.4) * 72, h: (hMm / 25.4) * 72 };
    }

    const srcBytes = fs.readFileSync(req.file.path);
    const srcDoc = await PDFDocument.load(srcBytes);
    const outDoc = await PDFDocument.create();
    const srcPages = srcDoc.getPages();

    for (let i = 0; i < srcPages.length; i++) {
      const srcPage = srcPages[i];
      const { width: srcW, height: srcH } = srcPage.getSize();
      const srcIsLandscape = srcW > srcH;
      const useLandscape =
        orientation === 'landscape' || (orientation === 'keep' && srcIsLandscape);

      const pageW = useLandscape ? Math.max(targetBase.w, targetBase.h) : Math.min(targetBase.w, targetBase.h);
      const pageH = useLandscape ? Math.min(targetBase.w, targetBase.h) : Math.max(targetBase.w, targetBase.h);

      const embedded = await outDoc.embedPage(srcPage);
      const newPage = outDoc.addPage([pageW, pageH]);

      let scale = 1;
      if (fitMode === 'fit') {
        scale = Math.min(pageW / srcW, pageH / srcH);
      } else if (fitMode === 'fill') {
        scale = Math.max(pageW / srcW, pageH / srcH);
      } else {
        scale = 1;
      }

      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const x = (pageW - drawW) / 2;
      const y = (pageH - drawH) / 2;

      newPage.drawPage(embedded, { x, y, xScale: scale, yScale: scale });
    }

    const outBytes = await outDoc.save();
    const baseName = sanitizeBaseName(req.file.originalname, 'resized');
    const entry = registerDownload(
      Buffer.from(outBytes),
      `${baseName}-${pageSize.toLowerCase()}.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      pageCount: srcPages.length,
      targetSize: pageSize,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF resize failed' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 6. PDF COMPRESS ====================

pdfToolsRouter.post('/pdf/compress', handleUpload(upload.single('file')), async (req, res) => {
  const workDir = path.join(UPLOADS_DIR, `compress-${crypto.randomUUID()}`);
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to compress.' });
      return;
    }
    assertPdfMagic(req.file.path);
    fs.mkdirSync(workDir, { recursive: true });

    const level = String(req.body?.level || 'recommended');
    const pdfSetting =
      level === 'extreme' ? '/screen' : level === 'high' ? '/printer' : '/ebook';

    const outPath = path.join(workDir, 'compressed.pdf');
    await runGhostscript([
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.4',
      `-dPDFSETTINGS=${pdfSetting}`,
      '-dDetectDuplicateImages=true',
      '-dCompressFonts=true',
      '-dSubsetFonts=true',
      `-sOutputFile=${outPath}`,
      req.file.path,
    ]);

    const gsSize = fs.statSync(outPath).size;
    // Also try pdf-lib object stream optimization if Ghostscript output is larger on tiny vector PDFs
    let finalPath = outPath;
    if (gsSize >= req.file.size) {
      try {
        const doc = await PDFDocument.load(fs.readFileSync(req.file.path));
        const optBytes = await doc.save({ useObjectStreams: true });
        if (optBytes.length < gsSize) {
          const optPath = path.join(workDir, 'opt.pdf');
          fs.writeFileSync(optPath, optBytes);
          finalPath = optPath;
        }
      } catch {
        // Keep Ghostscript output
      }
    }

    const baseName = sanitizeBaseName(req.file.originalname, 'document');
    const entry = registerDownload(
      finalPath,
      `${baseName}-compressed.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );
    const savedBytes = Math.max(0, req.file.size - entry.sizeBytes);
    const savedPercent = req.file.size > 0 ? Math.round((savedBytes / req.file.size) * 1000) / 10 : 0;

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      savedBytes,
      savedPercent,
      level,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF compression failed' });
  } finally {
    cleanupUploadedFiles(req);
    safeRmSync(workDir);
  }
});

// ==================== 7. MERGE PDF ====================

pdfToolsRouter.post('/pdf/merge', handleUpload(upload.array('files', MAX_MULTI_FILES)), async (req, res) => {
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length < 2) {
      res.status(400).json({ error: 'Please upload at least 2 PDF files to merge.' });
      return;
    }

    const mergedDoc = await PDFDocument.create();
    let totalInputSize = 0;

    for (const file of files) {
      assertPdfMagic(file.path);
      totalInputSize += file.size;
      const srcBytes = fs.readFileSync(file.path);
      let srcDoc: PDFDocument;
      try {
        srcDoc = await PDFDocument.load(srcBytes);
      } catch (err: unknown) {
        if (err instanceof Error && /encrypt/i.test(err.message)) {
          throw new Error(`"${file.originalname}" is password-protected. Unlock it before merging.`);
        }
        throw new Error(`Could not read "${file.originalname}". Ensure it is a valid PDF.`);
      }
      const indices = srcDoc.getPageIndices();
      const copied = await mergedDoc.copyPages(srcDoc, indices);
      copied.forEach((p) => mergedDoc.addPage(p));
    }

    const outBytes = await mergedDoc.save();
    const entry = registerDownload(
      Buffer.from(outBytes),
      'merged-document.pdf',
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: totalInputSize,
      outputSize: entry.sizeBytes,
      mergedFileCount: files.length,
      pageCount: mergedDoc.getPageCount(),
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF merge failed' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 8. SPLIT PDF ====================

pdfToolsRouter.post('/pdf/split', handleUpload(upload.single('file')), async (req, res) => {
  const workDir = path.join(UPLOADS_DIR, `split-${crypto.randomUUID()}`);
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to split.' });
      return;
    }
    assertPdfMagic(req.file.path);
    fs.mkdirSync(workDir, { recursive: true });

    const srcBytes = fs.readFileSync(req.file.path);
    const srcDoc = await PDFDocument.load(srcBytes);
    const totalPages = srcDoc.getPageCount();
    const mode = String(req.body?.mode || 'extract');
    const baseName = sanitizeBaseName(req.file.originalname, 'document');

    if (mode === 'extract') {
      const selected = parsePageRange(String(req.body?.pageRange || `1-${totalPages}`), totalPages);
      const outDoc = await PDFDocument.create();
      const copied = await outDoc.copyPages(
        srcDoc,
        selected.map((p) => p - 1)
      );
      copied.forEach((p) => outDoc.addPage(p));
      const outBytes = await outDoc.save();
      const entry = registerDownload(
        Buffer.from(outBytes),
        `${baseName}-extracted.pdf`,
        'application/pdf',
        (req as AuthedRequest).user!.id
      );

      res.json({
        token: entry.token,
        downloadUrl: `/api/pdf/download/${entry.token}`,
        fileName: entry.downloadName,
        originalSize: req.file.size,
        outputSize: entry.sizeBytes,
        pageCount: selected.length,
        partCount: 1,
        expiresAt: new Date(entry.expiresAt).toISOString(),
      });
      return;
    }

    const groups: Array<{ label: string; pages: number[] }> = [];
    if (mode === 'every') {
      const n = Math.max(1, Math.min(totalPages, Number(req.body?.everyN) || 1));
      for (let start = 1; start <= totalPages; start += n) {
        const end = Math.min(totalPages, start + n - 1);
        const pages: number[] = [];
        for (let p = start; p <= end; p++) pages.push(p);
        groups.push({ label: `pages-${start}-to-${end}`, pages });
      }
    } else if (mode === 'ranges') {
      const rawGroups = String(req.body?.pageRange || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (rawGroups.length === 0) {
        throw new Error('Specify at least one page range (e.g. "1-2, 3-5").');
      }
      rawGroups.forEach((rg, i) => {
        const pages = parsePageRange(rg, totalPages);
        groups.push({ label: `part-${String(i + 1).padStart(2, '0')}-${rg.replace(/\s+/g, '')}`, pages });
      });
    } else {
      throw new Error('Unsupported split mode.');
    }

    if (groups.length > 100) {
      throw new Error('Split would create more than 100 separate PDF files. Choose a larger page interval or fewer ranges.');
    }

    const generatedFiles: Array<{ filePath: string; name: string }> = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const partDoc = await PDFDocument.create();
      const copied = await partDoc.copyPages(
        srcDoc,
        g.pages.map((p) => p - 1)
      );
      copied.forEach((p) => partDoc.addPage(p));
      const partFileName = `${baseName}-${g.label}.pdf`;
      const partPath = path.join(workDir, `part-${i}.pdf`);
      fs.writeFileSync(partPath, await partDoc.save());
      generatedFiles.push({ filePath: partPath, name: partFileName });
    }

    let entry: DownloadEntry;
    const ownerId = (req as AuthedRequest).user!.id;
    if (generatedFiles.length === 1) {
      entry = registerDownload(generatedFiles[0].filePath, generatedFiles[0].name, 'application/pdf', ownerId);
    } else {
      const zipPath = path.join(workDir, `${baseName}-split.zip`);
      await createZipFromFiles(generatedFiles, zipPath);
      entry = registerDownload(zipPath, `${baseName}-split-parts.zip`, 'application/zip', ownerId);
    }

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      pageCount: totalPages,
      partCount: generatedFiles.length,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF split failed' });
  } finally {
    cleanupUploadedFiles(req);
    safeRmSync(workDir);
  }
});

// ==================== 9. ROTATE PDF ====================

pdfToolsRouter.post('/pdf/rotate', handleUpload(upload.single('file')), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to rotate.' });
      return;
    }
    assertPdfMagic(req.file.path);

    const angle = [90, 180, 270].includes(Number(req.body?.angle)) ? Number(req.body.angle) : 90;
    const scope = String(req.body?.scope || 'all');

    const srcBytes = fs.readFileSync(req.file.path);
    const pdfDoc = await PDFDocument.load(srcBytes);
    const pages = pdfDoc.getPages();
    const totalPages = pages.length;

    let targetPages: number[] = [];
    if (scope === 'all') {
      targetPages = Array.from({ length: totalPages }, (_, i) => i + 1);
    } else if (scope === 'even') {
      targetPages = Array.from({ length: totalPages }, (_, i) => i + 1).filter((p) => p % 2 === 0);
    } else if (scope === 'odd') {
      targetPages = Array.from({ length: totalPages }, (_, i) => i + 1).filter((p) => p % 2 === 1);
    } else if (scope === 'custom') {
      targetPages = parsePageRange(String(req.body?.pageRange || ''), totalPages);
    } else {
      throw new Error('Invalid page scope selected.');
    }

    for (const pNum of targetPages) {
      const page = pages[pNum - 1];
      const currentAngle = page.getRotation().angle;
      page.setRotation(degrees((currentAngle + angle) % 360));
    }

    const outBytes = await pdfDoc.save();
    const baseName = sanitizeBaseName(req.file.originalname, 'document');
    const entry = registerDownload(
      Buffer.from(outBytes),
      `${baseName}-rotated.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      pageCount: totalPages,
      rotatedPageCount: targetPages.length,
      angle,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'PDF rotation failed' });
  } finally {
    cleanupUploadedFiles(req);
  }
});

// ==================== 10. PROTECT PDF ====================

pdfToolsRouter.post('/pdf/protect', handleUpload(upload.single('file')), async (req, res) => {
  const workDir = path.join(UPLOADS_DIR, `protect-${crypto.randomUUID()}`);
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a PDF file to protect.' });
      return;
    }
    assertPdfMagic(req.file.path);

    const userPassword = String(req.body?.userPassword || '');
    const ownerPassword = String(req.body?.ownerPassword || '') || userPassword;
    const allowPrint = String(req.body?.allowPrint ?? 'true') === 'true';
    const allowCopy = String(req.body?.allowCopy ?? 'false') === 'true';

    if (!userPassword || userPassword.length < 4 || userPassword.length > 128) {
      res.status(400).json({ error: 'Password must be between 4 and 128 characters.' });
      return;
    }
    if (userPassword.includes('\0') || ownerPassword.includes('\0')) {
      res.status(400).json({ error: 'Password contains invalid characters.' });
      return;
    }

    // PDF permission bitmask (signed 32-bit int per PDF spec)
    // Base -3904 restricts everything; bit 3 (+4) allows print, bit 5 (+16) allows copy, bit 12 (+2048) high-res print
    let permissions = -3904;
    if (allowPrint) permissions += 4 + 2048;
    if (allowCopy) permissions += 16;

    fs.mkdirSync(workDir, { recursive: true });
    const outPath = path.join(workDir, 'protected.pdf');

    await runGhostscript([
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.4',
      '-dEncryptionR=3',
      '-dKeyLength=128',
      `-dPermissions=${permissions}`,
      `-sOwnerPassword=${ownerPassword}`,
      `-sUserPassword=${userPassword}`,
      `-sOutputFile=${outPath}`,
      req.file.path,
    ]);

    const baseName = sanitizeBaseName(req.file.originalname, 'document');
    const entry = registerDownload(
      outPath,
      `${baseName}-protected.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      encryption: '128-bit PDF Encryption',
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to protect PDF' });
  } finally {
    cleanupUploadedFiles(req);
    safeRmSync(workDir);
  }
});

// ==================== 11. UNLOCK PDF (AUTHORIZED FILES ONLY) ====================

pdfToolsRouter.post('/pdf/unlock', handleUpload(upload.single('file')), async (req, res) => {
  const workDir = path.join(UPLOADS_DIR, `unlock-${crypto.randomUUID()}`);
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a password-protected PDF file.' });
      return;
    }
    assertPdfMagic(req.file.path);

    const authorized = String(req.body?.authorized || '') === 'true';
    const password = String(req.body?.password || '');

    if (!authorized) {
      res.status(400).json({
        error: 'You must confirm that you own or are legally authorized to unlock this PDF file.',
      });
      return;
    }
    if (!password || password.length > 128 || password.includes('\0')) {
      res.status(400).json({
        error: 'Please enter the valid document password to unlock this authorized PDF.',
      });
      return;
    }

    fs.mkdirSync(workDir, { recursive: true });
    const outPath = path.join(workDir, 'unlocked.pdf');

    try {
      await runGhostscript([
        '-sDEVICE=pdfwrite',
        `-sPDFPassword=${password}`,
        `-sOutputFile=${outPath}`,
        req.file.path,
      ]);
    } catch {
      res.status(400).json({
        error: 'Incorrect password or unsupported encryption. Only authorized unlocking with the valid password is supported.',
      });
      return;
    }

    // Verify unlocked output is readable without password
    const outBytes = fs.readFileSync(outPath);
    const verifiedDoc = await PDFDocument.load(outBytes);
    const baseName = sanitizeBaseName(req.file.originalname, 'document');
    const entry = registerDownload(
      outPath,
      `${baseName}-unlocked.pdf`,
      'application/pdf',
      (req as AuthedRequest).user!.id
    );

    res.json({
      token: entry.token,
      downloadUrl: `/api/pdf/download/${entry.token}`,
      fileName: entry.downloadName,
      originalSize: req.file.size,
      outputSize: entry.sizeBytes,
      pageCount: verifiedDoc.getPageCount(),
      expiresAt: new Date(entry.expiresAt).toISOString(),
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to unlock PDF' });
  } finally {
    cleanupUploadedFiles(req);
    safeRmSync(workDir);
  }
});

// ==================== 12. SECURE DOWNLOAD, PREVIEW & IMMEDIATE DELETE ====================

pdfToolsRouter.get('/pdf/download/:token', (req: AuthedRequest, res) => {
  const token = String(req.params.token || '');
  if (!isValidUuid(token)) {
    res.status(400).json({ error: 'Invalid download token.' });
    return;
  }
  const entry = downloadRegistry.get(token);
  if (!entry || Date.now() >= entry.expiresAt) {
    if (entry) {
      safeRmSync(path.dirname(entry.filePath));
      downloadRegistry.delete(token);
    }
    res.status(404).json({ error: 'This temporary file has expired and was automatically deleted.' });
    return;
  }
  if (entry.ownerUserId !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Access denied to this temporary PDF output.' });
    return;
  }
  const resolved = path.resolve(entry.filePath);
  if (!resolved.startsWith(DOWNLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
    downloadRegistry.delete(token);
    res.status(404).json({ error: 'Processed file is no longer available.' });
    return;
  }

  res.setHeader('Content-Type', entry.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${entry.downloadName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(resolved);
});

pdfToolsRouter.delete('/pdf/download/:token', (req: AuthedRequest, res) => {
  const token = String(req.params.token || '');
  if (!isValidUuid(token)) {
    res.status(400).json({ error: 'Invalid download token.' });
    return;
  }
  const entry = downloadRegistry.get(token);
  if (entry) {
    if (entry.ownerUserId !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Access denied to delete this temporary PDF output.' });
      return;
    }
    safeRmSync(path.dirname(entry.filePath));
    downloadRegistry.delete(token);
  }
  res.json({ deleted: true });
});

pdfToolsRouter.get('/pdf/preview/:token/:page', (req: AuthedRequest, res) => {
  const token = String(req.params.token || '');
  const pageNum = Number(req.params.page);
  if (!isValidUuid(token) || !Number.isInteger(pageNum) || pageNum < 1 || pageNum > 60) {
    res.status(400).json({ error: 'Invalid preview request.' });
    return;
  }
  const session = previewRegistry.get(token);
  if (!session || Date.now() >= session.expiresAt) {
    res.status(404).json({ error: 'Preview session expired.' });
    return;
  }
  if (session.ownerUserId !== req.user!.id && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Access denied to this PDF preview session.' });
    return;
  }
  const filePath = path.resolve(session.dirPath, `page-${pageNum}.jpg`);
  if (!filePath.startsWith(PREVIEWS_DIR + path.sep) || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Preview page not found.' });
    return;
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(filePath);
});
