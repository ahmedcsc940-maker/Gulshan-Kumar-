import type {
  BridgeDirectoryResponse,
  BridgeEntryItem,
  BridgeHealthInfo,
  BridgeReadFileResponse,
  BridgeWriteFileResponse,
} from './windowsDesktopBridge';

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.psm1',
  '.psd1',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.msi',
  '.msp',
  '.scr',
  '.com',
  '.sys',
  '.reg',
  '.hta',
  '.lnk',
  '.pif',
  '.cpl',
  '.inf',
  '.scf',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.csv',
  '.json',
  '.md',
  '.xml',
  '.log',
  '.ini',
  '.cfg',
  '.conf',
  '.yaml',
  '.yml',
  '.tsv',
  '.sql',
  '.html',
  '.htm',
  '.css',
  '.svg',
  '.env',
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const MAX_FILE_BYTES = 25 * 1024 * 1024;

export interface BrowserDirectorySession {
  rootHandle: FileSystemDirectoryHandle;
  health: BridgeHealthInfo;
}

type DirectoryPickerFn = (options?: {
  mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandle>;

function getExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

function getMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.pdf':
      return 'application/pdf';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json';
    case '.csv':
      return 'text/csv';
    case '.html':
    case '.htm':
      return 'text/html';
    case '.xml':
      return 'application/xml';
    case '.txt':
      return 'text/plain';
    case '.md':
      return 'text/markdown';
    default:
      return 'application/octet-stream';
  }
}

function assertSafeRelParts(relativePath: string, allowEmpty: boolean): string[] {
  const clean = (relativePath || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean) {
    if (!allowEmpty) throw new Error('Target file or folder path is required.');
    return [];
  }
  const parts = clean.split('/').filter(Boolean);
  for (const part of parts) {
    if (part === '.' || part === '..' || /^[A-Za-z]:/.test(part)) {
      throw new Error('Unsafe path rejected.');
    }
  }
  return parts;
}

function assertSafeExtension(name: string): string {
  const ext = getExtension(name);
  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw new Error(`Blocked file extension (${ext}): executable/script files are restricted for safety.`);
  }
  return ext;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const hashBuf = await window.crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(hashBuf);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return '';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function resolveDirHandle(
  root: FileSystemDirectoryHandle,
  parts: string[],
  createMissing: boolean
): Promise<FileSystemDirectoryHandle> {
  let cur = root;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: createMissing });
  }
  return cur;
}

export function isDirectBrowserPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function pickBrowserDirectorySession(): Promise<BrowserDirectorySession> {
  const picker = (window as unknown as { showDirectoryPicker?: DirectoryPickerFn }).showDirectoryPicker;
  if (typeof picker !== 'function') {
    throw new Error('Your current browser does not support direct folder picking. Use 1-Click Easy Connect (.cmd) instead.');
  }

  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker({ mode: 'readwrite' });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'SecurityError') {
      throw new Error(
        'Browser blocked direct folder access inside this embedded preview frame. Click "Open App in Full Browser Tab" above, then click Choose PC Folder Directly!'
      );
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Folder selection was cancelled.');
    }
    throw err instanceof Error ? err : new Error('Failed to open PC folder.');
  }

  return {
    rootHandle: handle,
    health: {
      ok: true,
      app: 'Direct Browser PC Folder Access (Chrome/Edge)',
      version: '1.0.0',
      machineName: 'This Windows PC',
      rootFolderName: handle.name,
      port: 0,
      blockedExtensions: Array.from(BLOCKED_EXTENSIONS),
    },
  };
}

export async function listBrowserDirectory(
  rootHandle: FileSystemDirectoryHandle,
  relativePath = ''
): Promise<BridgeDirectoryResponse> {
  const parts = assertSafeRelParts(relativePath, true);
  const dir = await resolveDirHandle(rootHandle, parts, false);
  const entries: BridgeEntryItem[] = [];

  const iterable = (dir as unknown as {
    values: () => AsyncIterable<FileSystemHandle>;
  }).values();

  for await (const handle of iterable) {
    if (handle.kind === 'directory') {
      if (handle.name === '_trash') continue;
      const rel = parts.length ? `${parts.join('/')}/${handle.name}` : handle.name;
      entries.push({
        name: handle.name,
        relativePath: rel,
        kind: 'directory',
        extension: '',
        sizeBytes: 0,
        lastModifiedIso: new Date().toISOString(),
        isTextEditable: false,
        isPreviewableImage: false,
        isPdf: false,
      });
    } else if (handle.kind === 'file') {
      const ext = getExtension(handle.name);
      if (BLOCKED_EXTENSIONS.has(ext)) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const rel = parts.length ? `${parts.join('/')}/${handle.name}` : handle.name;
      entries.push({
        name: handle.name,
        relativePath: rel,
        kind: 'file',
        extension: ext,
        sizeBytes: file.size,
        lastModifiedIso: new Date(file.lastModified).toISOString(),
        isTextEditable: TEXT_EXTENSIONS.has(ext),
        isPreviewableImage: IMAGE_EXTENSIONS.has(ext),
        isPdf: ext === '.pdf',
      });
    }
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  const currentPath = parts.join('/');
  const parentPath = parts.length === 0 ? null : parts.slice(0, -1).join('/');

  return {
    ok: true,
    currentPath,
    parentPath,
    rootFolderName: rootHandle.name,
    entries,
  };
}

export async function readBrowserFile(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string
): Promise<BridgeReadFileResponse> {
  const parts = assertSafeRelParts(relativePath, false);
  const fileName = parts[parts.length - 1];
  const ext = assertSafeExtension(fileName);
  const dir = await resolveDirHandle(rootHandle, parts.slice(0, -1), false);
  const fh = await dir.getFileHandle(fileName, { create: false });
  const file = await fh.getFile();

  if (file.size > MAX_FILE_BYTES) {
    throw new Error('File exceeds 25 MB browser editor limit.');
  }

  const buffer = await file.arrayBuffer();
  const sha256 = await computeSha256Hex(buffer);
  const bytes = new Uint8Array(buffer);
  const relOut = parts.join('/');
  const mimeType = getMimeType(ext);

  if (TEXT_EXTENSIONS.has(ext)) {
    return {
      ok: true,
      relativePath: relOut,
      name: file.name,
      extension: ext,
      mimeType,
      sizeBytes: bytes.byteLength,
      lastModifiedIso: new Date(file.lastModified).toISOString(),
      sha256,
      encoding: 'utf8',
      textContent: new TextDecoder('utf-8').decode(bytes),
    };
  }

  return {
    ok: true,
    relativePath: relOut,
    name: file.name,
    extension: ext,
    mimeType,
    sizeBytes: bytes.byteLength,
    lastModifiedIso: new Date(file.lastModified).toISOString(),
    sha256,
    encoding: 'base64',
    base64Content: uint8ToBase64(bytes),
  };
}

export async function writeBrowserFile(
  rootHandle: FileSystemDirectoryHandle,
  params: {
    relativePath: string;
    encoding: 'utf8' | 'base64';
    textContent?: string;
    base64Content?: string;
    createBackup?: boolean;
  }
): Promise<BridgeWriteFileResponse> {
  const parts = assertSafeRelParts(params.relativePath, false);
  const fileName = parts[parts.length - 1];
  assertSafeExtension(fileName);

  const dir = await resolveDirHandle(rootHandle, parts.slice(0, -1), true);
  const bytes =
    params.encoding === 'base64'
      ? base64ToUint8(params.base64Content || '')
      : new TextEncoder().encode(params.textContent || '');

  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error('Payload exceeds 25 MB write limit.');
  }

  let backupCreated = false;
  let backupPath: string | undefined;
  if (params.createBackup !== false) {
    try {
      const existingHandle = await dir.getFileHandle(fileName, { create: false });
      const existingFile = await existingHandle.getFile();
      const existingBytes = await existingFile.arrayBuffer();
      const bakHandle = await dir.getFileHandle(`${fileName}.bak`, { create: true });
      const bakWriter = await bakHandle.createWritable();
      await bakWriter.write(existingBytes);
      await bakWriter.close();
      backupCreated = true;
      backupPath = `${parts.join('/')}.bak`;
    } catch {
      // No prior file existed; no backup needed
    }
  }

  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  await writable.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  await writable.close();

  const updated = await fh.getFile();
  const sha256 = await computeSha256Hex(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

  return {
    ok: true,
    relativePath: parts.join('/'),
    sizeBytes: bytes.byteLength,
    sha256,
    backupCreated,
    backupPath,
    lastModifiedIso: new Date(updated.lastModified).toISOString(),
  };
}

export async function createBrowserFolder(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string
): Promise<{ ok: boolean; relativePath: string }> {
  const parts = assertSafeRelParts(relativePath, false);
  await resolveDirHandle(rootHandle, parts, true);
  return { ok: true, relativePath: parts.join('/') };
}

export async function moveBrowserFileToTrash(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string
): Promise<{ ok: boolean; trashedTo: string }> {
  const parts = assertSafeRelParts(relativePath, false);
  const fileName = parts[parts.length - 1];
  assertSafeExtension(fileName);
  const dir = await resolveDirHandle(rootHandle, parts.slice(0, -1), false);
  const fh = await dir.getFileHandle(fileName, { create: false });
  const file = await fh.getFile();
  const content = await file.arrayBuffer();

  const trashDir = await rootHandle.getDirectoryHandle('_trash', { create: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const destName = `${stamp}__${fileName}`;
  const destHandle = await trashDir.getFileHandle(destName, { create: true });
  const writer = await destHandle.createWritable();
  await writer.write(content);
  await writer.close();
  await dir.removeEntry(fileName);

  return { ok: true, trashedTo: `_trash/${destName}` };
}
