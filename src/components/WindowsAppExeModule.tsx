import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  HardDrive,
  Laptop,
  Loader2,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, getAuthToken, type AuthUser } from '../lib/api';
import { formatBytes } from '../lib/exportUtils';
import { usePWAInstall } from '../lib/usePWAInstall';

interface PublicWinRelease {
  id: number;
  version_name: string;
  release_notes: string;
  original_name: string;
  size_bytes: number;
  sha256: string;
  uploaded_by?: string;
  download_count?: number;
  created_at: string;
  download_url: string;
  is_external?: boolean;
}

interface PublicWinInfoResponse {
  available: boolean;
  source?: 'uploaded_exe' | 'external_url' | 'none';
  kit_available?: boolean;
  release: PublicWinRelease | null;
  message?: string;
}

interface AdminWinReleaseItem {
  id: number;
  version_name: string;
  release_notes: string;
  original_name: string;
  size_bytes: number;
  sha256: string;
  uploaded_by: string;
  is_active: boolean;
  download_count: number;
  created_at: string;
  file_exists: boolean;
  download_url: string;
}

function formatDateTime(value?: string): string {
  if (!value) return '—';
  const normalized = value.includes('T') ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function suggestNextVersion(currentVersion?: string): string {
  if (!currentVersion) return '1.1.0';
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(currentVersion.trim());
  if (!match) return currentVersion;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export function WindowsAppExeModule({
  user,
  onOpenBackupBridge,
}: {
  user: AuthUser;
  onOpenBackupBridge?: () => void;
}) {
  const isAdmin = user.role === 'admin';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { isInstallable, isInstalled, install: triggerPwaInstall } = usePWAInstall();
  const [installingPwa, setInstallingPwa] = useState(false);
  const [pwaJustInstalled, setPwaJustInstalled] = useState(false);

  const [loading, setLoading] = useState(true);
  const [publicInfo, setPublicInfo] = useState<PublicWinInfoResponse | null>(null);
  const [releases, setReleases] = useState<AdminWinReleaseItem[]>([]);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [downloadingKit, setDownloadingKit] = useState(false);

  // Admin upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('1.1.0');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Row actions
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [downloadingArchivedId, setDownloadingArchivedId] = useState<number | null>(null);

  // External HTTPS .exe URL config
  const [extExeUrl, setExtExeUrl] = useState('');
  const [extVersionName, setExtVersionName] = useState('1.1.0');
  const [extReleaseNotes, setExtReleaseNotes] = useState('');
  const [savingExtUrl, setSavingExtUrl] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const infoRes = await fetch('/api/public/windows-app/info', { cache: 'no-store' });
      const infoJson = (await infoRes.json()) as PublicWinInfoResponse;
      setPublicInfo(infoJson);
      if (infoJson.release?.version_name) {
        setVersionName((prev) => (prev === '1.1.0' ? suggestNextVersion(infoJson.release?.version_name) : prev));
      }

      if (isAdmin) {
        const [relRes, extRes] = await Promise.all([
          apiFetch<{ ok: boolean; releases: AdminWinReleaseItem[] }>('/api/admin/windows-app/releases'),
          apiFetch<{
            ok: boolean;
            config: { external_exe_url: string; version_name: string; release_notes: string };
          }>('/api/admin/windows-app/external-url'),
        ]);
        setReleases(relRes.releases || []);
        if (extRes?.config) {
          setExtExeUrl(extRes.config.external_exe_url || '');
          setExtVersionName(extRes.config.version_name || '1.1.0');
          setExtReleaseNotes(extRes.config.release_notes || '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Windows App information.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleDownloadExeKit() {
    setError('');
    setSuccessMsg('');
    setDownloadingKit(true);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/windows-app/download-exe-kit', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || `Failed to download Windows .exe Builder Kit (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'GK-CMS-Windows-App-EXE-Kit.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setSuccessMsg(
        'Downloaded GK-CMS-Windows-App-EXE-Kit.zip! Extract it on Windows and double-click Build_GK_CMS_EXE.bat to generate & launch GK_CMS_Desktop.exe.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Windows .exe Builder Kit.');
    } finally {
      setDownloadingKit(false);
    }
  }

  async function handleInstallWindowsPwa() {
    setInstallingPwa(true);
    try {
      const ok = await triggerPwaInstall();
      if (ok) {
        setPwaJustInstalled(true);
        setSuccessMsg('GK CMS has been installed as a Windows Desktop App in your Start Menu / Desktop!');
      }
    } finally {
      setInstallingPwa(false);
    }
  }

  function handleSelectFile(file: File | null) {
    setError('');
    setSuccessMsg('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.exe') && !lower.endsWith('.msi') && !lower.endsWith('.zip')) {
      setError('Only valid Windows .exe, .msi, or .zip installer packages are supported.');
      setSelectedFile(null);
      return;
    }
    if (file.size > 200 * 1024 * 1024) {
      setError('Installer file exceeds 200 MB. For larger installers, configure an external HTTPS download link below.');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadInstaller(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    if (!selectedFile) {
      setError('Please select a compiled .exe, .msi, or .zip file first.');
      return;
    }

    const cleanVersion = versionName.trim() || '1.1.0';
    setUploading(true);
    setUploadProgress(0);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('version_name', cleanVersion);
      formData.append('release_notes', releaseNotes.trim());

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/admin/windows-app/upload', true);
        const token = getAuthToken();
        if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            setUploadProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as { error?: string };
            if (xhr.status >= 200 && xhr.status < 300) {
              setUploadProgress(100);
              resolve();
            } else {
              reject(new Error(parsed.error || `Upload failed with status ${xhr.status}`));
            }
          } catch {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error(`Upload failed with status ${xhr.status}`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error while uploading Windows installer.'));
        xhr.send(formData);
      });

      setSelectedFile(null);
      setReleaseNotes('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setVersionName(suggestNextVersion(cleanVersion));
      setSuccessMsg(`Windows App v${cleanVersion} published! All authorized users can now download the .exe directly.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload Windows installer.');
    } finally {
      setUploading(false);
    }
  }

  async function handleSaveExternalUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    setSavingExtUrl(true);
    try {
      await apiFetch('/api/admin/windows-app/external-url', {
        method: 'PUT',
        body: JSON.stringify({
          external_exe_url: extExeUrl.trim(),
          version_name: extVersionName.trim(),
          release_notes: extReleaseNotes.trim(),
        }),
      });
      setSuccessMsg(
        extExeUrl.trim()
          ? 'Saved external HTTPS Windows .exe download link.'
          : 'Cleared external Windows .exe download link.'
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save external Windows .exe link.');
    } finally {
      setSavingExtUrl(false);
    }
  }

  async function handleActivateRelease(id: number, ver: string) {
    setError('');
    setSuccessMsg('');
    setActivatingId(id);
    try {
      await apiFetch(`/api/admin/windows-app/releases/${id}/activate`, { method: 'PUT' });
      setSuccessMsg(`Switched active Windows .exe download to v${ver}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to activate release.');
    } finally {
      setActivatingId(null);
    }
  }

  async function handleDeleteRelease(id: number, ver: string) {
    setError('');
    setSuccessMsg('');
    setDeletingId(id);
    try {
      await apiFetch(`/api/admin/windows-app/releases/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setSuccessMsg(`Deleted Windows App release v${ver}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete release.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleDownloadArchived(item: AdminWinReleaseItem) {
    setError('');
    setDownloadingArchivedId(item.id);
    try {
      const token = getAuthToken();
      const res = await fetch(item.download_url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || 'Failed to download archived Windows release.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `GK-CMS-Windows-v${item.version_name}${item.original_name.toLowerCase().endsWith('.msi') ? '.msi' : item.original_name.toLowerCase().endsWith('.zip') ? '.zip' : '.exe'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingArchivedId(null);
    }
  }

  async function copyDownloadLink() {
    const targetUrl = publicInfo?.release?.is_external
      ? publicInfo.release.download_url
      : `${window.location.origin}/api/public/windows-app/download`;
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      setError('Unable to copy link automatically.');
    }
  }

  const activeRelease = publicInfo?.available ? publicInfo.release : null;
  const isExternal = Boolean(activeRelease?.is_external);

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Main Hero Card */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="bg-gradient-to-r from-[#0A2540] via-[#0B4EA2] to-[#1D4ED8] px-6 py-5 text-white">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                <Monitor className="w-6 h-6 text-white" />
              </div>
              <div>
                <h2 className="text-lg font-bold tracking-tight">
                  M/s Gulshan Kumar CMS — Windows Desktop App (.exe)
                </h2>
                <p className="text-xs text-blue-100 mt-0.5">
                  Run GK CMS as a dedicated Windows application with custom icon, Desktop shortcut &amp; built-in Safe PC Hard Disk Bridge
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 text-white rounded-lg border border-white/20 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="p-6 space-y-5">
          {error && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Published .exe Release Card */}
          {activeRelease ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Published Windows Installer ({isExternal ? 'External CDN' : 'Direct .exe'})
                </div>
                <div className="text-base font-bold text-slate-900">
                  GK CMS Windows App v{activeRelease.version_name}
                </div>
                <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                  <span>File: <strong>{activeRelease.original_name}</strong></span>
                  {activeRelease.size_bytes > 0 && <span>Size: <strong>{formatBytes(activeRelease.size_bytes)}</strong></span>}
                  {activeRelease.created_at && <span>Published: {formatDateTime(activeRelease.created_at)}</span>}
                </div>
                {activeRelease.release_notes && (
                  <p className="text-xs text-slate-700 pt-1">{activeRelease.release_notes}</p>
                )}
                {activeRelease.sha256 && (
                  <div className="text-[11px] font-mono text-slate-500 break-all">
                    SHA-256: {activeRelease.sha256}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <a
                  href={activeRelease.download_url}
                  target={isExternal ? '_blank' : undefined}
                  rel={isExternal ? 'noopener noreferrer' : undefined}
                  download={isExternal ? undefined : activeRelease.original_name}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-xs transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Download Windows App (.exe)
                </a>
                <button
                  type="button"
                  onClick={() => void copyDownloadLink()}
                  className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedLink ? 'Copied' : 'Copy Link'}
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-xs text-slate-700 flex items-start gap-3">
              <Laptop className="w-5 h-5 text-[#0B4EA2] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-slate-900">
                  Build &amp; Run Your Native Windows App (<span className="font-mono">GK_CMS_Desktop.exe</span>) in 1 Click
                </div>
                <p className="mt-1">
                  Download the <strong>Windows .exe Builder Kit</strong> below, extract the ZIP on your Windows 10/11 PC, and double-click{' '}
                  <strong className="font-mono">Build_GK_CMS_EXE.bat</strong>. Windows compiles{' '}
                  <strong className="font-mono">GK_CMS_Desktop.exe</strong> natively in 2 seconds (no extra software needed) and launches your desktop app with a custom icon and built-in PC Hard Disk Bridge!
                </p>
              </div>
            </div>
          )}

          {/* Action Cards Grid: 1) Native .exe Builder Kit, 2) Instant Edge/Chrome Windows App Install */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Native Windows .exe Kit */}
            <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/60 flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <FileArchive className="w-4 h-4 text-[#0B4EA2]" />
                  Option 1: Standalone Windows <span className="font-mono">.exe</span> Builder Kit
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Includes <strong>1-Click Native EXE Builder</strong> (<span className="font-mono">Build_GK_CMS_EXE.bat</span> → produces{' '}
                  <span className="font-mono">GK_CMS_Desktop.exe</span> with custom icon, Tray control &amp; built-in Safe Hard Disk Bridge) PLUS the full{' '}
                  <strong>Electron Setup.exe / Portable.exe</strong> project (<span className="font-mono">electron-app/</span>).
                </p>
                <ol className="list-decimal pl-4 text-xs text-slate-700 space-y-1 pt-1">
                  <li>Download &amp; extract <span className="font-mono">GK-CMS-Windows-App-EXE-Kit.zip</span> on your PC.</li>
                  <li>Double-click <strong className="font-mono">Build_GK_CMS_EXE.bat</strong> → <strong className="font-mono">GK_CMS_Desktop.exe</strong> builds &amp; launches automatically.</li>
                  <li>Click <strong>Create Desktop Shortcut (.lnk)</strong> inside the app for daily 1-click launch.</li>
                </ol>
              </div>
              <button
                type="button"
                onClick={() => void handleDownloadExeKit()}
                disabled={downloadingKit}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-lg transition-colors"
              >
                {downloadingKit ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                {downloadingKit ? 'Preparing Windows .exe Kit...' : 'Download Windows .exe App Kit (.zip)'}
              </button>
            </div>

            {/* Instant Browser / Edge App Install + Hard Disk Bridge Link */}
            <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/60 flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Monitor className="w-4 h-4 text-emerald-700" />
                  Option 2: Instant Windows App (Zero Setup)
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Install GK CMS directly as a standalone Windows Desktop App from Microsoft Edge or Google Chrome — adds a native Windows taskbar icon, Start Menu entry, and frameless window immediately.
                </p>
                <div className="rounded-lg bg-white border border-slate-200 p-3 text-xs text-slate-700 space-y-1">
                  <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <HardDrive className="w-3.5 h-3.5 text-[#0B4EA2]" />
                    Direct PC Hard Disk Editing Included
                  </div>
                  <p className="text-[11px] text-slate-600">
                    The compiled <span className="font-mono">GK_CMS_Desktop.exe</span> also runs the safe loopback Hard Disk Bridge on{' '}
                    <span className="font-mono">127.0.0.1:47890</span> so you can open, edit &amp; save files without keeping PowerShell open.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {isInstalled || pwaJustInstalled ? (
                  <div className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-emerald-800 bg-emerald-100 border border-emerald-200 rounded-lg">
                    <CheckCircle2 className="w-4 h-4" />
                    Running as Installed Desktop App
                  </div>
                ) : isInstallable ? (
                  <button
                    type="button"
                    onClick={() => void handleInstallWindowsPwa()}
                    disabled={installingPwa}
                    className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    {installingPwa ? 'Installing...' : 'Install Windows App Now'}
                  </button>
                ) : (
                  <div className="flex-1 px-3 py-2 text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg">
                    In Chrome/Edge: click the <strong>Install app</strong> icon in the address bar (or <strong>Menu ⋮ → Apps → Install this site as an app</strong>).
                  </div>
                )}

                {onOpenBackupBridge && (
                  <button
                    type="button"
                    onClick={onOpenBackupBridge}
                    className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg"
                  >
                    <FolderOpen className="w-4 h-4 text-[#0B4EA2]" />
                    Hard Disk Bridge
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Security Highlights */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 flex flex-wrap items-center gap-x-6 gap-y-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B4EA2]">
              <ShieldCheck className="w-4 h-4" />
              Verified Windows App Safeguards:
            </span>
            <span>Loopback-only bridge (<span className="font-mono">127.0.0.1</span>) + random Pairing Token</span>
            <span>Approved single-folder sandbox (blocks executables &amp; escapes)</span>
            <span>Electron sandbox + strict origin guard</span>
          </div>
        </div>
      </div>

      {/* Admin Release Center */}
      {isAdmin && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs p-6 space-y-6">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Admin Release Center — Publish Compiled <span className="font-mono">.exe</span> for All PCs
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              After building <span className="font-mono">GK_CMS_Desktop.exe</span> (or Electron <span className="font-mono">GK-CMS-Setup.exe</span>) on your Windows PC, upload it here so managers and staff can download the <span className="font-mono">.exe</span> in 1 click without compiling.
            </p>
          </div>

          {/* Upload Compiled .exe Form */}
          <form onSubmit={handleUploadInstaller} className="grid grid-cols-1 md:grid-cols-12 gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="md:col-span-5">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Windows Package (.exe, .msi, or .zip · max 200 MB)
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".exe,.msi,.zip"
                onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
                className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-[#0B4EA2] file:text-white hover:file:bg-[#093E82]"
              />
              {selectedFile && (
                <div className="text-[11px] text-slate-600 mt-1">
                  Selected: <strong>{selectedFile.name}</strong> ({formatBytes(selectedFile.size)})
                </div>
              )}
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Version</label>
              <input
                type="text"
                value={versionName}
                onChange={(e) => setVersionName(e.target.value)}
                placeholder="1.1.0"
                required
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white font-mono"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Release Notes (Optional)</label>
              <input
                type="text"
                value={releaseNotes}
                onChange={(e) => setReleaseNotes(e.target.value)}
                placeholder="e.g. Initial Windows EXE + Hard Disk Bridge"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              />
            </div>

            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={uploading || !selectedFile}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {uploading ? `${uploadProgress}%` : 'Publish .exe'}
              </button>
            </div>
          </form>

          {/* Optional External HTTPS URL */}
          <form onSubmit={handleSaveExternalUrl} className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-50/70 border border-slate-200 rounded-xl p-4">
            <div className="md:col-span-6">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Optional External HTTPS .exe Download URL (GitHub Releases / Drive CDN)
              </label>
              <input
                type="url"
                value={extExeUrl}
                onChange={(e) => setExtExeUrl(e.target.value)}
                placeholder="https://github.com/.../releases/download/v1.1.0/GK-CMS-Setup.exe"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Version</label>
              <input
                type="text"
                value={extVersionName}
                onChange={(e) => setExtVersionName(e.target.value)}
                placeholder="1.1.0"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white font-mono"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={extReleaseNotes}
                onChange={(e) => setExtReleaseNotes(e.target.value)}
                placeholder="Windows 10/11 64-bit"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              />
            </div>
            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={savingExtUrl}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-md"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {savingExtUrl ? 'Saving...' : 'Save URL'}
              </button>
            </div>
          </form>

          {/* Uploaded Release History */}
          {releases.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-3.5 py-2.5">Version</th>
                    <th className="px-3.5 py-2.5">Installer File</th>
                    <th className="px-3.5 py-2.5">Size</th>
                    <th className="px-3.5 py-2.5">Downloads</th>
                    <th className="px-3.5 py-2.5">Status</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {releases.map((rel) => (
                    <tr key={rel.id} className={rel.is_active ? 'bg-emerald-50/40' : ''}>
                      <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">v{rel.version_name}</td>
                      <td className="px-3.5 py-2.5">
                        <div className="font-medium text-slate-900">{rel.original_name}</div>
                        <div className="text-[11px] font-mono text-slate-500">SHA-256: {rel.sha256.slice(0, 14)}...</div>
                      </td>
                      <td className="px-3.5 py-2.5 font-mono">{formatBytes(rel.size_bytes)}</td>
                      <td className="px-3.5 py-2.5 font-mono">{rel.download_count}</td>
                      <td className="px-3.5 py-2.5">
                        {rel.is_active ? (
                          <span className="px-2 py-0.5 text-[11px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                            Active
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 text-[11px] font-medium bg-slate-100 text-slate-600 rounded">
                            Archived
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-right space-x-2">
                        {!rel.is_active && rel.file_exists && (
                          <button
                            type="button"
                            onClick={() => void handleActivateRelease(rel.id, rel.version_name)}
                            disabled={activatingId === rel.id}
                            className="text-[#0B4EA2] font-semibold hover:underline"
                          >
                            {activatingId === rel.id ? 'Activating...' : 'Set Active'}
                          </button>
                        )}
                        {rel.file_exists && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadArchived(rel)}
                            disabled={downloadingArchivedId === rel.id}
                            className="text-slate-700 hover:underline"
                          >
                            {downloadingArchivedId === rel.id ? 'Downloading...' : 'Download'}
                          </button>
                        )}
                        {confirmDeleteId === rel.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDeleteRelease(rel.id, rel.version_name)}
                              disabled={deletingId === rel.id}
                              className="text-red-700 font-bold hover:underline"
                            >
                              {deletingId === rel.id ? 'Deleting...' : 'Confirm Delete'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-slate-500 hover:underline"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(rel.id)}
                            className="text-red-600 hover:text-red-800 inline-flex items-center"
                            title="Delete release"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
