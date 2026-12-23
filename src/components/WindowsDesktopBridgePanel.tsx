import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  Image as ImageIcon,
  Laptop,
  PlugZap,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import { formatBytes } from '../lib/exportUtils';
import {
  clearBridgeConfig,
  consumeBridgeHashFromLocation,
  createBridgeFolder,
  DEFAULT_BRIDGE_PORT,
  downloadEasyBridgeCmdScript,
  downloadWindowsDesktopBridgeScript,
  generateClientPairingToken,
  listBridgeDirectory,
  loadBridgeConfig,
  moveBridgeFileToTrash,
  openBridgeFileInWindows,
  pingDesktopBridge,
  readBridgeFile,
  saveBridgeConfig,
  writeBridgeFile,
  type BridgeEntryItem,
  type BridgeHealthInfo,
  type BridgeReadFileResponse,
  type DesktopBridgeConfig,
} from '../lib/windowsDesktopBridge';
import {
  createBrowserFolder,
  isDirectBrowserPickerSupported,
  listBrowserDirectory,
  moveBrowserFileToTrash,
  pickBrowserDirectorySession,
  readBrowserFile,
  writeBrowserFile,
} from '../lib/browserDirectoryBridge';
import { InlineAlert, Modal, inputCls, labelCls, primaryBtnCls, secondaryBtnCls } from './ui';

export function WindowsDesktopBridgePanel() {
  const initialCfg = useMemo(() => loadBridgeConfig(), []);
  const [portInput, setPortInput] = useState(String(initialCfg.port || DEFAULT_BRIDGE_PORT));
  const [tokenInput, setTokenInput] = useState(initialCfg.token || '');
  const [showToken, setShowToken] = useState(false);

  const [health, setHealth] = useState<BridgeHealthInfo | null>(null);
  const [connectionMode, setConnectionMode] = useState<'bridge' | 'browser_dir'>('bridge');
  const [browserRootHandle, setBrowserRootHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [showSetupGuide, setShowSetupGuide] = useState(() => !initialCfg.token);

  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<BridgeEntryItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');

  const [openedFile, setOpenedFile] = useState<BridgeReadFileResponse | null>(null);
  const [editorText, setEditorText] = useState('');
  const [savedEditorText, setSavedEditorText] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [createBackupOnSave, setCreateBackupOnSave] = useState(true);

  const [newFileModalOpen, setNewFileModalOpen] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFolderModalOpen, setNewFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [trashTarget, setTrashTarget] = useState<BridgeEntryItem | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [autoWaitingForBridge, setAutoWaitingForBridge] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
  const directPickerSupported = useMemo(() => isDirectBrowserPickerSupported(), []);

  const fullTabUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/';
    const base = window.location.href.split('#')[0];
    const cleanTok = tokenInput.trim();
    if (!cleanTok) return base;
    const cleanPort = Number(portInput) || DEFAULT_BRIDGE_PORT;
    return `${base}#bridge_token=${encodeURIComponent(cleanTok)}&bridge_port=${cleanPort}`;
  }, [tokenInput, portInput]);

  const activeCfg: DesktopBridgeConfig = useMemo(
    () => ({
      port: Number(portInput) || DEFAULT_BRIDGE_PORT,
      token: tokenInput.trim(),
    }),
    [portInput, tokenInput]
  );

  const hasUnsavedChanges =
    Boolean(openedFile && openedFile.encoding === 'utf8') && editorText !== savedEditorText;

  const pdfBlobUrl = useMemo(() => {
    if (!openedFile || openedFile.extension !== '.pdf' || !openedFile.base64Content) return '';
    try {
      const binary = atob(openedFile.base64Content);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      return URL.createObjectURL(blob);
    } catch {
      return '';
    }
  }, [openedFile]);

  useEffect(() => {
    return () => {
      if (pdfBlobUrl) URL.revokeObjectURL(pdfBlobUrl);
    };
  }, [pdfBlobUrl]);

  const loadDir = useCallback(
    async (
      cfg: DesktopBridgeConfig,
      targetPath: string,
      modeOverride?: 'bridge' | 'browser_dir',
      handleOverride?: FileSystemDirectoryHandle | null
    ) => {
      setLoadingList(true);
      setError('');
      const effectiveMode = modeOverride || connectionMode;
      const effectiveHandle = handleOverride !== undefined ? handleOverride : browserRootHandle;
      try {
        const res =
          effectiveMode === 'browser_dir' && effectiveHandle
            ? await listBrowserDirectory(effectiveHandle, targetPath)
            : await listBridgeDirectory(cfg, targetPath);
        setCurrentPath(res.currentPath || '');
        setParentPath(res.parentPath ?? null);
        setEntries(res.entries || []);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to list PC hard disk directory');
      } finally {
        setLoadingList(false);
      }
    },
    [connectionMode, browserRootHandle]
  );

  const handleConnect = useCallback(
    async (cfgOverride?: DesktopBridgeConfig) => {
      const cfg = cfgOverride || activeCfg;
      setError('');
      setSuccess('');
      setConnecting(true);
      try {
        const info = await pingDesktopBridge(cfg);
        saveBridgeConfig(cfg);
        setConnectionMode('bridge');
        setBrowserRootHandle(null);
        setHealth(info);
        setShowSetupGuide(false);
        await loadDir(cfg, '', 'bridge', null);
        setSuccess(
          `Connected safely to Windows PC "${info.machineName}" (${info.rootFolderName} on 127.0.0.1:${info.port}).`
        );
      } catch (err: unknown) {
        setHealth(null);
        setError(err instanceof Error ? err.message : 'Unable to connect to Windows Desktop Bridge');
      } finally {
        setConnecting(false);
      }
    },
    [activeCfg, loadDir]
  );

  async function handleChooseBrowserDirectoryDirectly() {
    setError('');
    setSuccess('');
    setConnecting(true);
    try {
      const session = await pickBrowserDirectorySession();
      setBrowserRootHandle(session.rootHandle);
      setConnectionMode('browser_dir');
      setHealth(session.health);
      setShowSetupGuide(false);
      setAutoWaitingForBridge(false);
      setOpenedFile(null);
      await loadDir(activeCfg, '', 'browser_dir', session.rootHandle);
      setSuccess(
        `Linked PC folder "${session.health.rootFolderName}" directly in your browser (Instant · Zero Script required).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not open PC hard disk folder directly.');
    } finally {
      setConnecting(false);
    }
  }

  // Auto-reconnect within current session or from #bridge_token= URL hash
  useEffect(() => {
    const hashCfg = consumeBridgeHashFromLocation();
    const cfgToUse = hashCfg || initialCfg;
    if (hashCfg) {
      setPortInput(String(hashCfg.port));
      setTokenInput(hashCfg.token);
    }
    if (cfgToUse.token) {
      void handleConnect(cfgToUse);
    }
    const onHashChange = () => {
      const next = consumeBridgeHashFromLocation();
      if (next && next.token) {
        setPortInput(String(next.port));
        setTokenInput(next.token);
        void handleConnect(next);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-poll after 1-Click Easy Connect (.cmd) download until user double-clicks it on Windows
  useEffect(() => {
    if (!autoWaitingForBridge || health) return;
    let cancelled = false;
    let attempts = 0;
    const interval = setInterval(async () => {
      if (cancelled) return;
      attempts += 1;
      if (attempts > 60) {
        setAutoWaitingForBridge(false);
        return;
      }
      try {
        const cfgToTry: DesktopBridgeConfig = {
          port: Number(portInput) || DEFAULT_BRIDGE_PORT,
          token: tokenInput.trim(),
        };
        if (!cfgToTry.token) return;
        const info = await pingDesktopBridge(cfgToTry);
        if (cancelled) return;
        saveBridgeConfig(cfgToTry);
        setHealth(info);
        setConnectionMode('bridge');
        setBrowserRootHandle(null);
        setAutoWaitingForBridge(false);
        setShowSetupGuide(false);
        setError('');
        await loadDir(cfgToTry, '', 'bridge', null);
        setSuccess(
          `Auto-connected to Windows PC "${info.machineName}" (${info.rootFolderName} on 127.0.0.1:${info.port})!`
        );
      } catch {
        // Still waiting for user to run GK_CMS_Easy_Bridge_Start.cmd or pick folder
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [autoWaitingForBridge, health, portInput, tokenInput, loadDir]);

  function handleEasyOneClickConnect() {
    const cleanPort = Number(portInput) || DEFAULT_BRIDGE_PORT;
    const nextToken = tokenInput.trim() || generateClientPairingToken();
    setTokenInput(nextToken);
    saveBridgeConfig({ port: cleanPort, token: nextToken });
    downloadEasyBridgeCmdScript(window.location.origin, nextToken, cleanPort);
    setError('');
    setShowSetupGuide(true);
    setAutoWaitingForBridge(true);
    setSuccess(
      isInIframe
        ? 'Downloaded GK_CMS_Easy_Bridge_Start.cmd! Double-click it on your Windows PC — it will auto-open GK CMS in a full Chrome/Edge tab with your hard disk linked.'
        : 'Downloaded GK_CMS_Easy_Bridge_Start.cmd! Double-click it on your Windows PC and choose your folder — GK CMS will connect automatically (no token copy-paste needed).'
    );
  }

  function handleDisconnect() {
    if (connectionMode === 'bridge') {
      clearBridgeConfig();
    }
    setConnectionMode('bridge');
    setBrowserRootHandle(null);
    setHealth(null);
    setEntries([]);
    setOpenedFile(null);
    setEditorText('');
    setSavedEditorText('');
    setCurrentPath('');
    setParentPath(null);
    setSuccess('Disconnected from PC hard disk folder (files on your hard disk were untouched).');
  }

  async function handleOpenFile(entry: BridgeEntryItem) {
    if (entry.kind === 'directory') {
      await loadDir(activeCfg, entry.relativePath);
      return;
    }
    setError('');
    setSuccess('');
    setLoadingFile(true);
    try {
      const data =
        connectionMode === 'browser_dir' && browserRootHandle
          ? await readBrowserFile(browserRootHandle, entry.relativePath)
          : await readBridgeFile(activeCfg, entry.relativePath);
      setOpenedFile(data);
      if (data.encoding === 'utf8') {
        const txt = data.textContent || '';
        setEditorText(txt);
        setSavedEditorText(txt);
      } else {
        setEditorText('');
        setSavedEditorText('');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Unable to open "${entry.name}"`);
    } finally {
      setLoadingFile(false);
    }
  }

  const handleSaveOpenedFile = useCallback(async () => {
    if (!openedFile || openedFile.encoding !== 'utf8' || savingFile) return;
    setError('');
    setSuccess('');
    setSavingFile(true);
    try {
      const writeParams = {
        relativePath: openedFile.relativePath,
        encoding: 'utf8' as const,
        textContent: editorText,
        createBackup: createBackupOnSave,
      };
      const res =
        connectionMode === 'browser_dir' && browserRootHandle
          ? await writeBrowserFile(browserRootHandle, writeParams)
          : await writeBridgeFile(activeCfg, writeParams);
      setSavedEditorText(editorText);
      setOpenedFile((prev) =>
        prev
          ? {
              ...prev,
              sizeBytes: res.sizeBytes,
              sha256: res.sha256,
              lastModifiedIso: res.lastModifiedIso,
              textContent: editorText,
            }
          : null
      );
      await loadDir(activeCfg, currentPath);
      setSuccess(
        `Saved "${openedFile.name}" directly to your PC hard disk (${formatBytes(res.sizeBytes)}${res.backupCreated ? ' · .bak copy updated' : ''}).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to save "${openedFile.name}"`);
    } finally {
      setSavingFile(false);
    }
  }, [openedFile, savingFile, activeCfg, editorText, createBackupOnSave, loadDir, currentPath, connectionMode, browserRootHandle]);

  // Ctrl+S / Cmd+S shortcut while editing a file
  useEffect(() => {
    if (!openedFile || openedFile.encoding !== 'utf8') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveOpenedFile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openedFile, handleSaveOpenedFile]);

  async function handleCreateNewFile(e: React.FormEvent) {
    e.preventDefault();
    const clean = newFileName.trim().replace(/^[/\\]+/, '');
    if (!clean) return;
    const relPath = currentPath ? `${currentPath}/${clean}` : clean;
    setBusyAction(true);
    setError('');
    setSuccess('');
    try {
      const starter = clean.toLowerCase().endsWith('.json')
        ? '{\n  \n}\n'
        : clean.toLowerCase().endsWith('.csv')
        ? 'Column1,Column2\n'
        : '';
      if (connectionMode === 'browser_dir' && browserRootHandle) {
        await writeBrowserFile(browserRootHandle, {
          relativePath: relPath,
          encoding: 'utf8',
          textContent: starter,
          createBackup: false,
        });
      } else {
        await writeBridgeFile(activeCfg, {
          relativePath: relPath,
          encoding: 'utf8',
          textContent: starter,
          createBackup: false,
        });
      }
      setNewFileModalOpen(false);
      setNewFileName('');
      await loadDir(activeCfg, currentPath);
      const readRes =
        connectionMode === 'browser_dir' && browserRootHandle
          ? await readBrowserFile(browserRootHandle, relPath)
          : await readBridgeFile(activeCfg, relPath);
      setOpenedFile(readRes);
      setEditorText(readRes.textContent || '');
      setSavedEditorText(readRes.textContent || '');
      setSuccess(`Created "${clean}" on your PC hard disk and opened it for editing.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create file on hard disk');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCreateNewFolder(e: React.FormEvent) {
    e.preventDefault();
    const clean = newFolderName.trim().replace(/^[/\\]+/, '');
    if (!clean) return;
    const relPath = currentPath ? `${currentPath}/${clean}` : clean;
    setBusyAction(true);
    setError('');
    try {
      if (connectionMode === 'browser_dir' && browserRootHandle) {
        await createBrowserFolder(browserRootHandle, relPath);
      } else {
        await createBridgeFolder(activeCfg, relPath);
      }
      setNewFolderModalOpen(false);
      setNewFolderName('');
      await loadDir(activeCfg, currentPath);
      setSuccess(`Folder "${clean}" created on your PC hard disk.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create folder');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleUploadToPcDisk(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setError('Selected file exceeds the 25 MB browser-to-bridge write limit.');
      return;
    }
    setBusyAction(true);
    setError('');
    setSuccess('');
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const b64 = btoa(binary);
      const relPath = currentPath ? `${currentPath}/${file.name}` : file.name;
      if (connectionMode === 'browser_dir' && browserRootHandle) {
        await writeBrowserFile(browserRootHandle, {
          relativePath: relPath,
          encoding: 'base64',
          base64Content: b64,
          createBackup: true,
        });
      } else {
        await writeBridgeFile(activeCfg, {
          relativePath: relPath,
          encoding: 'base64',
          base64Content: b64,
          createBackup: true,
        });
      }
      await loadDir(activeCfg, currentPath);
      setSuccess(`Saved "${file.name}" directly into your PC hard disk folder.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save uploaded file to hard disk');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleMoveToTrash() {
    if (!trashTarget) return;
    setBusyAction(true);
    setError('');
    try {
      const res =
        connectionMode === 'browser_dir' && browserRootHandle
          ? await moveBrowserFileToTrash(browserRootHandle, trashTarget.relativePath)
          : await moveBridgeFileToTrash(activeCfg, trashTarget.relativePath);
      if (openedFile?.relativePath === trashTarget.relativePath) {
        setOpenedFile(null);
        setEditorText('');
        setSavedEditorText('');
      }
      setTrashTarget(null);
      await loadDir(activeCfg, currentPath);
      setSuccess(`Moved "${trashTarget.name}" safely to ${res.trashedTo}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to move file to _trash');
    } finally {
      setBusyAction(false);
    }
  }

  function handleDownloadOpenedFile() {
    if (!openedFile) return;
    let blob: Blob;
    if (openedFile.encoding === 'utf8') {
      blob = new Blob([editorText], { type: openedFile.mimeType || 'text/plain;charset=utf-8' });
    } else {
      const binary = atob(openedFile.base64Content || '');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      blob = new Blob([bytes], { type: openedFile.mimeType || 'application/octet-stream' });
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = openedFile.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async function handleOpenInWindowsApp(relPath: string) {
    setError('');
    try {
      await openBridgeFileInWindows(activeCfg, relPath);
      setSuccess(`Opened "${relPath}" in its default Windows desktop application.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to open file in Windows app');
    }
  }

  const filteredEntries = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, searchFilter]);

  const breadcrumbs = useMemo(() => {
    if (!currentPath) return [];
    const parts = currentPath.split('/').filter(Boolean);
    return parts.map((part, idx) => ({
      label: part,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentPath]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Laptop className="w-4 h-4 text-[#0B4EA2]" />
            Windows Desktop Bridge — Direct PC Hard Disk File Access
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Safely open, edit, and save files directly inside one approved folder on your Windows PC hard disk via a local loopback companion bridge (<span className="font-mono">127.0.0.1</span>). Works even inside preview frames and never exposes LAN access or executables.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {directPickerSupported && (
            <button
              type="button"
              onClick={() => void handleChooseBrowserDirectoryDirectly()}
              disabled={connecting}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md"
            >
              <Folder className="w-4 h-4" />
              Choose PC Folder Directly (Instant · Zero Script)
            </button>
          )}
          <button
            type="button"
            onClick={handleEasyOneClickConnect}
            className={primaryBtnCls}
          >
            <Download className="w-4 h-4" />
            1-Click Easy Connect (.cmd)
          </button>
          <button
            type="button"
            onClick={() => {
              downloadWindowsDesktopBridgeScript(window.location.origin);
              setShowSetupGuide(true);
              setSuccess(
                'Downloaded GK_CMS_Windows_Desktop_Bridge.ps1 — right-click -> "Run with PowerShell" on your Windows PC, pick your folder, and paste the Pairing Token below.'
              );
            }}
            className={secondaryBtnCls}
          >
            <Download className="w-4 h-4" />
            PowerShell (.ps1)
          </button>
          <button
            type="button"
            onClick={() => setShowSetupGuide((v) => !v)}
            className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-300 rounded-md"
          >
            {showSetupGuide ? 'Hide Guide' : 'Setup Guide'}
          </button>
        </div>
      </div>

      {isInIframe && !health && (
        <div className="bg-amber-50 border border-amber-200 rounded-md p-3.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong>Preview Frame Notice:</strong> Browser security inside AI Studio&apos;s preview iframe blocks both
            direct folder picking and <span className="font-mono">127.0.0.1</span> local bridge calls. Open GK CMS in
            its own full browser tab for instant linking:
          </div>
          <a
            href={fullTabUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Open App in Full Browser Tab
          </a>
        </div>
      )}

      {autoWaitingForBridge && !health && (
        <div className="bg-blue-50 border border-blue-200 rounded-md p-3 text-xs text-blue-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            Waiting for <strong>GK_CMS_Easy_Bridge_Start.cmd</strong> on your Windows PC — double-click the downloaded file and select your PC folder to auto-connect...
          </span>
          <button
            type="button"
            onClick={() => setAutoWaitingForBridge(false)}
            className="text-blue-700 font-semibold hover:underline"
          >
            Stop Waiting
          </button>
        </div>
      )}

      {showSetupGuide && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-md p-3.5 text-xs text-slate-800 space-y-1.5">
          <div className="font-semibold text-[#0B4EA2] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" />
            Easiest Way to Link Your PC Hard Disk (2 Steps)
          </div>
          <ol className="list-decimal pl-5 space-y-1">
            <li>
              Click <strong>1-Click Easy Connect (.cmd)</strong> above to download{' '}
              <span className="font-mono">GK_CMS_Easy_Bridge_Start.cmd</span> (pre-loaded with your pairing token).
            </li>
            <li>
              Double-click <strong className="font-mono">GK_CMS_Easy_Bridge_Start.cmd</strong> in your Downloads folder and pick the{' '}
              <strong>one PC Hard Disk folder</strong> — GK CMS links automatically in ~2 seconds! (Or if using{' '}
              <span className="font-mono">GK_CMS_Desktop.exe</span>, simply copy its Pairing Token and paste it below.)
            </li>
          </ol>
        </div>
      )}

      {error && <InlineAlert type="error" message={error} onDismiss={() => setError('')} />}
      {success && <InlineAlert type="success" message={success} onDismiss={() => setSuccess('')} />}

      {/* Connection Bar */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end bg-slate-50 border border-slate-200 rounded-md p-3.5">
        <div className="md:col-span-2">
          <label className={labelCls}>Local Port</label>
          <input
            type="number"
            min="1024"
            max="65535"
            value={portInput}
            onChange={(e) => setPortInput(e.target.value)}
            disabled={Boolean(health)}
            className={`${inputCls} font-mono`}
          />
        </div>
        <div className="md:col-span-6">
          <label className={labelCls}>Bridge Pairing Token (from PowerShell window)</label>
          <div className="relative">
            <input
              type={showToken ? 'text' : 'password'}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              disabled={Boolean(health)}
              placeholder="Paste Pairing Token displayed by GK_CMS_Windows_Desktop_Bridge.ps1"
              className={`${inputCls} pr-9 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700"
              aria-label={showToken ? 'Hide pairing token' : 'Show pairing token'}
            >
              {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div className="md:col-span-4 flex flex-wrap items-center gap-2">
          {health ? (
            <>
              <div className="flex-1 min-w-[140px] px-2.5 py-2 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium truncate">
                Connected: {health.rootFolderName}
              </div>
              <button
                type="button"
                onClick={handleDisconnect}
                className={secondaryBtnCls}
              >
                <Unplug className="w-4 h-4" />
                Disconnect
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting || !tokenInput.trim()}
              className={primaryBtnCls}
            >
              <PlugZap className="w-4 h-4" />
              {connecting ? 'Connecting...' : 'Connect Bridge'}
            </button>
          )}
        </div>
      </div>

      {/* Connected File Browser + Direct Editor */}
      {health && (
        <div className="space-y-3">
          {/* Toolbar & Breadcrumbs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border border-slate-200 rounded-md px-3 py-2 bg-slate-50/70">
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => void loadDir(activeCfg, '')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-200/70 font-semibold text-[#0B4EA2]"
              >
                <Home className="w-3.5 h-3.5" />
                {health.rootFolderName}
              </button>
              {breadcrumbs.map((b) => (
                <React.Fragment key={b.path}>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => void loadDir(activeCfg, b.path)}
                    className="px-1.5 py-0.5 rounded hover:bg-slate-200/70 font-medium text-slate-700"
                  >
                    {b.label}
                  </button>
                </React.Fragment>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="Filter files..."
                  className="pl-8 pr-2.5 py-1 text-xs border border-slate-300 rounded bg-white w-40"
                />
              </div>
              {parentPath !== null && (
                <button
                  type="button"
                  onClick={() => void loadDir(activeCfg, parentPath)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  Up
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadDir(activeCfg, currentPath)}
                disabled={loadingList}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewFileName('');
                  setNewFileModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 text-[#0B4EA2]"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                New File
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewFolderName('');
                  setNewFolderModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                New Folder
              </button>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                disabled={busyAction}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-[#0B4EA2] hover:bg-[#093E82] text-white rounded"
              >
                <Upload className="w-3.5 h-3.5" />
                Save File to PC
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                onChange={handleUploadToPcDisk}
                className="hidden"
              />
            </div>
          </div>

          {/* Two-Column File List + Direct Open/Edit/Save Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Directory Entries */}
            <div className="lg:col-span-5 border border-slate-200 rounded-md overflow-hidden flex flex-col max-h-[520px]">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700 flex items-center justify-between">
                <span>PC Hard Disk Files ({filteredEntries.length})</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {connectionMode === 'browser_dir' ? 'Direct Browser Folder' : `127.0.0.1:${activeCfg.port}`}
                </span>
              </div>
              <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
                {loadingList ? (
                  <div className="p-6 text-center text-xs text-slate-500">Loading folder contents...</div>
                ) : filteredEntries.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Folder is empty (or no files match filter).
                  </div>
                ) : (
                  filteredEntries.map((item) => {
                    const isSelected = openedFile?.relativePath === item.relativePath;
                    return (
                      <div
                        key={item.relativePath}
                        className={`px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                          isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleOpenFile(item)}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left"
                        >
                          {item.kind === 'directory' ? (
                            <Folder className="w-4 h-4 text-amber-600 shrink-0" />
                          ) : item.isPreviewableImage ? (
                            <ImageIcon className="w-4 h-4 text-emerald-600 shrink-0" />
                          ) : item.isTextEditable ? (
                            <FileCode2 className="w-4 h-4 text-[#0B4EA2] shrink-0" />
                          ) : (
                            <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 truncate">{item.name}</div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              {item.kind === 'directory'
                                ? 'Folder'
                                : `${formatBytes(item.sizeBytes)} · ${new Date(item.lastModifiedIso).toLocaleDateString('en-IN')}`}
                            </div>
                          </div>
                        </button>
                        {item.kind === 'file' && (
                          <div className="flex items-center gap-1 shrink-0">
                            {connectionMode === 'bridge' && (
                              <button
                                type="button"
                                onClick={() => void handleOpenInWindowsApp(item.relativePath)}
                                title="Open in default Windows app"
                                className="p-1 text-slate-500 hover:text-[#0B4EA2] rounded"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setTrashTarget(item)}
                              title="Move safely to _trash"
                              className="p-1 text-slate-400 hover:text-red-700 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right: Direct Open, Edit, and Save Panel */}
            <div className="lg:col-span-7 border border-slate-200 rounded-md overflow-hidden flex flex-col min-h-[380px] max-h-[520px]">
              {loadingFile ? (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                  Reading file from PC hard disk...
                </div>
              ) : !openedFile ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-xs text-slate-500 space-y-2">
                  <HardDrive className="w-7 h-7 text-slate-300" />
                  <div className="font-medium text-slate-700">Select any file on the left to open, edit, or save</div>
                  <p className="max-w-sm">
                    Text, CSV, JSON, XML, SQL, and logs open directly in the editor below with one-click Save to PC Hard Disk. PDFs, images, and Office files can also be previewed or opened in Windows apps.
                  </p>
                </div>
              ) : (
                <>
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-2">
                        <span className="font-mono">{openedFile.relativePath}</span>
                        {hasUnsavedChanges && (
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 rounded">
                            Unsaved edits
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {formatBytes(openedFile.sizeBytes)} · SHA-256: {openedFile.sha256.slice(0, 12)}...
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {openedFile.encoding === 'utf8' && (
                        <>
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createBackupOnSave}
                              onChange={(e) => setCreateBackupOnSave(e.target.checked)}
                              className="rounded border-slate-300 text-[#0B4EA2]"
                            />
                            Keep .bak copy
                          </label>
                          <button
                            type="button"
                            onClick={() => void handleSaveOpenedFile()}
                            disabled={savingFile || !hasUnsavedChanges}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded"
                          >
                            <Save className="w-3.5 h-3.5" />
                            {savingFile ? 'Saving...' : 'Save to PC Disk'}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={handleDownloadOpenedFile}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </button>
                      {connectionMode === 'bridge' && (
                        <button
                          type="button"
                          onClick={() => void handleOpenInWindowsApp(openedFile.relativePath)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded hover:bg-slate-50"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Open on Windows
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto bg-white">
                    {openedFile.encoding === 'utf8' ? (
                      <textarea
                        value={editorText}
                        onChange={(e) => setEditorText(e.target.value)}
                        spellCheck={false}
                        className="w-full h-full min-h-[340px] p-3.5 font-mono text-xs text-slate-900 focus:outline-none resize-none"
                      />
                    ) : openedFile.extension === '.pdf' && pdfBlobUrl ? (
                      <iframe
                        src={pdfBlobUrl}
                        title={openedFile.name}
                        className="w-full h-full min-h-[380px] border-0"
                      />
                    ) : ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(openedFile.extension) &&
                      openedFile.base64Content ? (
                      <div className="p-4 flex items-center justify-center bg-slate-50 min-h-[340px]">
                        <img
                          src={`data:${openedFile.mimeType};base64,${openedFile.base64Content}`}
                          alt={openedFile.name}
                          className="max-w-full max-h-[420px] rounded border border-slate-200 shadow-xs"
                        />
                      </div>
                    ) : (
                      <div className="p-6 text-center text-xs text-slate-600 space-y-2">
                        <div className="font-semibold text-slate-800">
                          Binary / Office file ({openedFile.extension || 'file'})
                        </div>
                        <p>
                          Click <strong>Open on Windows</strong> to edit this file in Microsoft Excel, Word, or its default desktop program, or <strong>Download</strong> a copy.
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* New Text/CSV/JSON File Modal */}
      <Modal
        open={newFileModalOpen}
        title="Create New File on PC Hard Disk"
        onClose={() => setNewFileModalOpen(false)}
      >
        <form onSubmit={handleCreateNewFile} className="space-y-4">
          <div>
            <label className={labelCls}>File Name (e.g. site-notes.txt, workers-list.csv, settings.json)</label>
            <input
              type="text"
              required
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder="notes.txt"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewFileModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busyAction || !newFileName.trim()} className={primaryBtnCls}>
              {busyAction ? 'Creating...' : 'Create & Open'}
            </button>
          </div>
        </form>
      </Modal>

      {/* New Subfolder Modal */}
      <Modal
        open={newFolderModalOpen}
        title="Create New Folder on PC Hard Disk"
        onClose={() => setNewFolderModalOpen(false)}
      >
        <form onSubmit={handleCreateNewFolder} className="space-y-4">
          <div>
            <label className={labelCls}>Folder Name</label>
            <input
              type="text"
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Site_Reports"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewFolderModalOpen(false)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button type="submit" disabled={busyAction || !newFolderName.trim()} className={primaryBtnCls}>
              {busyAction ? 'Creating...' : 'Create Folder'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Safe Move to _trash Modal */}
      <Modal
        open={Boolean(trashTarget)}
        title={`Move "${trashTarget?.name || ''}" to _trash?`}
        onClose={() => setTrashTarget(null)}
      >
        <div className="space-y-4 text-xs text-slate-700">
          <p>
            For safety, files are never permanently destroyed by the bridge —{' '}
            <strong className="font-mono">{trashTarget?.relativePath}</strong> will be moved into the{' '}
            <span className="font-mono">_trash/</span> folder inside your linked directory.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setTrashTarget(null)} className={secondaryBtnCls}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleMoveToTrash()}
              disabled={busyAction}
              className="px-3 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md"
            >
              {busyAction ? 'Moving...' : 'Move to _trash'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
