import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, getAuthToken, type AuthUser } from '../lib/api';
import { usePWAInstall } from '../lib/usePWAInstall';

interface PublicApkRelease {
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

interface PublicApkInfoResponse {
  available: boolean;
  source?: 'uploaded_apk' | 'external_url' | 'none';
  release: PublicApkRelease | null;
  assetlinks_configured?: boolean;
  package_name?: string;
  message?: string;
}

interface AdminApkReleaseItem {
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

interface FullscreenVerifyResponse {
  ok: boolean;
  origin: string;
  assetlinks_url: string;
  assetlinks_configured: boolean;
  config_source: 'database' | 'environment' | 'unconfigured';
  package_name: string;
  configured_fingerprints: string[];
  assetlinks_payload: Array<{
    relation: string[];
    target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
  }>;
  active_apk_version: string | null;
  active_apk_cert_fingerprints: string[];
  apk_cert_matches_assetlinks: boolean;
  webview_project_available: boolean;
  twa_manifest: Record<string, unknown>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
  if (!currentVersion) return '1.0.0';
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(currentVersion.trim());
  if (!match) return currentVersion;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

export function AndroidAppApkModule({ user }: { user: AuthUser }) {
  const isAdmin = user.role === 'admin';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { isInstallable, isInstalled, isIOS, isAndroid, install: triggerPwaInstall } = usePWAInstall();
  const [installingPwa, setInstallingPwa] = useState(false);
  const [pwaJustInstalled, setPwaJustInstalled] = useState(false);
  const [copiedAdminUrl, setCopiedAdminUrl] = useState(false);

  const [loading, setLoading] = useState(true);
  const [publicInfo, setPublicInfo] = useState<PublicApkInfoResponse | null>(null);
  const [releases, setReleases] = useState<AdminApkReleaseItem[]>([]);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  // Admin upload form state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('1.0.0');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Row action states
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [downloadingArchivedId, setDownloadingArchivedId] = useState<number | null>(null);

  // Full-Screen Android Setup & Digital Asset Links (Admin only)
  const [packageName, setPackageName] = useState('');
  const [fingerprints, setFingerprints] = useState('');
  const [savingAssetLinks, setSavingAssetLinks] = useState(false);
  const [fullscreenDiag, setFullscreenDiag] = useState<FullscreenVerifyResponse | null>(null);
  const [downloadingWebviewZip, setDownloadingWebviewZip] = useState(false);

  // External HTTPS APK URL config (Admin only)
  const [extApkUrl, setExtApkUrl] = useState('');
  const [extVersionName, setExtVersionName] = useState('1.0.0');
  const [extPackageName, setExtPackageName] = useState('com.gulshankumar.cms');
  const [extReleaseNotes, setExtReleaseNotes] = useState('');
  const [savingExtUrl, setSavingExtUrl] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const infoRes = await fetch('/api/public/android-apk/info', { cache: 'no-store' });
      const infoJson = (await infoRes.json()) as PublicApkInfoResponse;
      setPublicInfo(infoJson);
      if (infoJson.release?.version_name) {
        setVersionName((prev) => (prev === '1.0.0' ? suggestNextVersion(infoJson.release?.version_name) : prev));
      }

      if (isAdmin) {
        const [relRes, assetRes, verifyRes, extRes] = await Promise.all([
          apiFetch<{ ok: boolean; releases: AdminApkReleaseItem[] }>('/api/admin/android-apk/releases'),
          apiFetch<{ ok: boolean; package_name: string; sha256_fingerprints: string }>('/api/admin/android-apk/assetlinks'),
          apiFetch<FullscreenVerifyResponse>('/api/admin/android-apk/verify-fullscreen'),
          apiFetch<{
            ok: boolean;
            config: {
              external_apk_url: string;
              version_name: string;
              package_name: string;
              release_notes: string;
            };
          }>('/api/admin/android-apk/external-url'),
        ]);
        setReleases(relRes.releases || []);
        setPackageName(assetRes.package_name || '');
        setFingerprints(assetRes.sha256_fingerprints || '');
        setFullscreenDiag(verifyRes);
        if (extRes?.config) {
          setExtApkUrl(extRes.config.external_apk_url || '');
          setExtVersionName(extRes.config.version_name || '1.0.0');
          setExtPackageName(extRes.config.package_name || 'com.gulshankumar.cms');
          setExtReleaseNotes(extRes.config.release_notes || '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Android APK information.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function notifyGlobalApkChanged() {
    window.dispatchEvent(new Event('gk-apk-updated'));
  }

  function handleSelectFile(file: File | null) {
    setError('');
    setSuccessMsg('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith('.apk')) {
      setError('Only valid Android .apk files are supported.');
      setSelectedFile(null);
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setError('APK file is larger than 100 MB. Please upload an APK up to 100 MB.');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadApk(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');

    if (!selectedFile) {
      setError('Please select an .apk file first.');
      return;
    }
    const cleanVersion = versionName.trim() || '1.0.0';
    setUploading(true);
    setUploadProgress(0);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('version_name', cleanVersion);
      formData.append('release_notes', releaseNotes.trim());

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/admin/android-apk/upload', true);
        const token = getAuthToken();
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }
        xhr.upload.onprogress = (evt) => {
          if (evt.lengthComputable && evt.total > 0) {
            setUploadProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          }
        };
        xhr.onload = () => {
          setUploadProgress(100);
          let parsed: { error?: string; ok?: boolean } = {};
          try {
            parsed = JSON.parse(xhr.responseText || '{}');
          } catch {
            // non-JSON fallback
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            reject(new Error(parsed.error || `APK upload failed (HTTP ${xhr.status}).`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error while uploading APK. Please retry.'));
        xhr.send(formData);
      });

      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setReleaseNotes('');
      setVersionName(suggestNextVersion(cleanVersion));
      setSuccessMsg(`Android APK v${cleanVersion} uploaded and published for all Staff, HR, Supervisors & Workers.`);
      notifyGlobalApkChanged();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload APK.');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  }

  async function handleActivateRelease(id: number, ver: string) {
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    setActivatingId(id);
    try {
      await apiFetch(`/api/admin/android-apk/releases/${id}/activate`, { method: 'PUT' });
      setSuccessMsg(`Version v${ver} is now the active Android APK download for all staff.`);
      notifyGlobalApkChanged();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to switch active APK version.');
    } finally {
      setActivatingId(null);
    }
  }

  async function handleDeleteRelease(id: number, ver: string) {
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    setDeletingId(id);
    try {
      await apiFetch(`/api/admin/android-apk/releases/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setSuccessMsg(`Deleted APK release v${ver}.`);
      notifyGlobalApkChanged();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete APK release.');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSaveExternalUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    setSavingExtUrl(true);
    try {
      await apiFetch('/api/admin/android-apk/external-url', {
        method: 'PUT',
        body: {
          external_apk_url: extApkUrl.trim(),
          version_name: extVersionName.trim(),
          package_name: extPackageName.trim() || 'com.gulshankumar.cms',
          release_notes: extReleaseNotes.trim(),
        },
      });
      setSuccessMsg(
        extApkUrl.trim()
          ? 'External HTTPS APK download link saved. Users can download directly from the Login page.'
          : 'External APK download link cleared.'
      );
      notifyGlobalApkChanged();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save external APK URL.');
    } finally {
      setSavingExtUrl(false);
    }
  }

  async function handleDownloadArchived(item: AdminApkReleaseItem) {
    if (item.is_active) {
      window.location.href = '/api/public/android-apk/download';
      return;
    }
    setDownloadingArchivedId(item.id);
    setError('');
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/admin/android-apk/releases/${item.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `GK-CMS-v${item.version_name.replace(/[^a-zA-Z0-9._-]/g, '_')}.apk`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download APK.');
    } finally {
      setDownloadingArchivedId(null);
    }
  }

  async function handleCopyShareLink() {
    const shareUrl = `${window.location.origin}/api/public/android-apk/download`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      setError(`Direct link: ${shareUrl}`);
    }
  }

  async function handleSaveAssetLinks(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setError('');
    setSuccessMsg('');
    setSavingAssetLinks(true);
    try {
      await apiFetch('/api/admin/android-apk/assetlinks', {
        method: 'PUT',
        body: {
          package_name: packageName.trim(),
          sha256_fingerprints: fingerprints.trim(),
        },
      });
      setSuccessMsg('Digital Asset Links (/.well-known/assetlinks.json) saved permanently.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Digital Asset Links.');
    } finally {
      setSavingAssetLinks(false);
    }
  }

  async function handleDownloadWebviewProject() {
    if (!isAdmin) return;
    setDownloadingWebviewZip(true);
    setError('');
    try {
      const token = getAuthToken();
      const res = await fetch('/api/admin/android-apk/download-webview-project', {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'GK-CMS-Android-Standalone-Project.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setSuccessMsg('Downloaded ready-to-build Android Studio Standalone Project (.zip) with your live GK CMS URL pre-configured.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Android Studio project.');
    } finally {
      setDownloadingWebviewZip(false);
    }
  }

  function handleDownloadTwaManifest() {
    if (!fullscreenDiag?.twa_manifest) return;
    const blob = new Blob([JSON.stringify(fullscreenDiag.twa_manifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'twa-manifest.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const activeRelease = publicInfo?.available ? publicInfo.release : null;
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const directDownloadUrl = `${currentOrigin}/api/public/android-apk/download`;
  const adminAccessUrl = `${currentOrigin}/gk-admin-access`;

  async function handleAdminPwaInstall() {
    if (!isInstallable) return;
    setInstallingPwa(true);
    setError('');
    try {
      const accepted = await triggerPwaInstall();
      if (accepted) {
        setPwaJustInstalled(true);
        setSuccessMsg('GK CMS App installed on this device. Open it from your Home Screen or Apps menu.');
      }
    } finally {
      setInstallingPwa(false);
    }
  }

  async function handleCopyAdminPortalUrl() {
    try {
      await navigator.clipboard.writeText(adminAccessUrl);
      setCopiedAdminUrl(true);
      setTimeout(() => setCopiedAdminUrl(false), 2500);
    } catch {
      setError(`Admin URL: ${adminAccessUrl}`);
    }
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-[#0B4EA2]" />
            {isAdmin ? 'Admin App Installer & Android APK Distribution' : 'Android Mobile App (APK)'}
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            {isAdmin
              ? 'Install the GK CMS App directly on Admin desktop/mobile devices (PWA), manage private Admin access, and publish signed Android APKs for all staff.'
              : 'Download and install the official M/s Gulshan Kumar CMS Android app uploaded by Admin.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Feedback Alerts */}
      {error && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* 0. ADMIN APP INSTALLER (Direct PWA Install + Private Admin Launcher) */}
      {isAdmin && (
        <section className="bg-white border border-[#0B4EA2]/30 rounded-xl shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-bold">Admin App Installer (Desktop, Android &amp; iOS)</h2>
            </div>
            <span className="text-[11px] font-mono text-slate-300">
              App ID: {publicInfo?.package_name || 'com.gulshankumar.cms'}
            </span>
          </div>
          <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div className="text-xs font-bold text-slate-900">
                1. Install GK CMS Admin App Directly on This Device (PWA Standalone App)
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Install GK CMS as a standalone application on Windows, macOS, Android, or iPhone without waiting for an APK build. Uses the exact same live server database, session security, TOTP 2FA, and offline queue.
              </p>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                {isInstallable && !isInstalled && !pwaJustInstalled ? (
                  <button
                    type="button"
                    disabled={installingPwa}
                    onClick={() => void handleAdminPwaInstall()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-lg shadow-xs"
                  >
                    <Download className="w-4 h-4" />
                    {installingPwa ? 'Opening Install Prompt...' : 'Install GK CMS App Now (1 Click)'}
                  </button>
                ) : isInstalled || pwaJustInstalled ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Installed &amp; Running in Standalone App Mode
                  </span>
                ) : isIOS ? (
                  <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 w-full">
                    <strong>iPhone / iPad (Safari):</strong> Tap the <strong>Share</strong> icon →{' '}
                    <strong>Add to Home Screen</strong> → <strong>Add</strong>.
                  </div>
                ) : (
                  <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-3 w-full">
                    <strong>{isAndroid ? 'Android Chrome:' : 'Chrome / Edge Desktop:'}</strong> Open this app in a full browser tab (outside preview frames), then click Chrome&apos;s{' '}
                    <strong>⋮ menu → Install GK CMS</strong> (or the Install icon in the address bar).
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2.5">
              <div className="text-xs font-bold text-slate-900">
                2. Private Admin Login Entry URL (Bookmark on Admin Device)
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Admin login is hidden from the normal staff login page and protected with server-side RBAC, brute-force lockout, and optional Authenticator 2FA.
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={adminAccessUrl}
                  className="flex-1 bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono text-[11px] text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyAdminPortalUrl()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded shrink-0"
                >
                  {copiedAdminUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedAdminUrl ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 1. ALL-STAFF DOWNLOAD CARD */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        <div className="px-5 py-4 bg-gradient-to-r from-[#0F2A4A] to-[#0B4EA2] text-white flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-base font-bold leading-tight">
                M/s Gulshan Kumar CMS — Official Android App
              </h2>
              <p className="text-xs text-blue-100 mt-0.5">
                Available for all Staff, HR, Supervisors, Workers &amp; Admin
              </p>
            </div>
          </div>
          {activeRelease ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold bg-emerald-500/20 border border-emerald-300/40 text-emerald-100 rounded-md">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Latest Version: v{activeRelease.version_name}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-white/15 text-blue-100 rounded-md">
              Not Uploaded Yet
            </span>
          )}
        </div>

        <div className="p-5 sm:p-6">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-slate-500 py-6">
              <Loader2 className="w-4 h-4 animate-spin text-[#0B4EA2]" />
              <span>Checking latest Android APK release...</span>
            </div>
          ) : activeRelease ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Release Info & Download Actions */}
              <div className="lg:col-span-7 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    <div className="text-[11px] font-medium text-slate-500">App Version</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">v{activeRelease.version_name}</div>
                  </div>
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    <div className="text-[11px] font-medium text-slate-500">File Size</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">{formatBytes(activeRelease.size_bytes)}</div>
                  </div>
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg col-span-2 sm:col-span-1">
                    <div className="text-[11px] font-medium text-slate-500">Published On</div>
                    <div className="text-xs font-semibold text-slate-800 mt-1">
                      {formatDateTime(activeRelease.created_at)}
                    </div>
                  </div>
                </div>

                {activeRelease.release_notes && (
                  <div className="p-3.5 bg-blue-50/60 border border-blue-100 rounded-lg text-xs text-slate-700">
                    <div className="font-semibold text-[#0B4EA2] mb-1">What&apos;s New / Release Notes</div>
                    <p className="whitespace-pre-wrap leading-relaxed">{activeRelease.release_notes}</p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <a
                    href={activeRelease.download_url}
                    download
                    onClick={() => {
                      // Refresh count softly after download starts
                      setTimeout(() => void loadData(), 1500);
                    }}
                    className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-xs transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download Android App (.apk)
                  </a>

                  <button
                    type="button"
                    onClick={() => void handleCopyShareLink()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-3 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Link Copied for WhatsApp!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Direct Download Link
                      </>
                    )}
                  </button>
                </div>

                <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
                  <span>
                    File: <strong className="text-slate-700">{activeRelease.original_name}</strong>
                  </span>
                  {isAdmin && (
                    <span>
                      Total Staff Downloads:{' '}
                      <strong className="text-slate-800">{activeRelease.download_count ?? 0}</strong>
                    </span>
                  )}
                  <span className="font-mono text-[10px]">
                    SHA-256: {activeRelease.sha256.slice(0, 16)}...
                  </span>
                </div>
              </div>

              {/* Right: Simple 3-Step Install Instructions */}
              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                  How to Install on Android Phone
                </div>
                <ol className="text-xs text-slate-700 space-y-2 list-decimal list-inside leading-relaxed">
                  <li>
                    Tap the green <strong>Download Android App (.apk)</strong> button above.
                  </li>
                  <li>
                    Open the downloaded <strong>GK-CMS-v{activeRelease.version_name}.apk</strong> file from your
                    notification bar or <strong>Downloads</strong> folder.
                  </li>
                  <li>
                    If Android asks for permission, tap <strong>Settings</strong> → turn ON{' '}
                    <strong>Allow from this source</strong> → tap <strong>Install</strong>.
                  </li>
                  <li>
                    Open the installed app and sign in with your existing Login ID &amp; Password.
                  </li>
                </ol>
                {isAdmin && (
                  <div className="pt-2 border-t border-slate-200 text-[11px] text-slate-500 break-all">
                    Direct Share URL: <span className="font-mono text-slate-700">{directDownloadUrl}</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="py-6 text-center max-w-lg mx-auto space-y-2">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <FileArchive className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900">No Android APK Uploaded Yet</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                {isAdmin
                  ? 'Use the Admin APK Upload section below to upload your .apk file. Once uploaded, every Staff, HR, Supervisor, and Worker will immediately see the 1-click Download button here and on the login screen.'
                  : 'Admin has not uploaded the Android APK app yet. Please check back once Admin publishes the app.'}
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 2. ADMIN-ONLY UPLOAD & RELEASE MANAGEMENT */}
      {isAdmin && (
        <>
          <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-[#0B4EA2]" />
                <h2 className="text-sm font-bold text-slate-900">Admin: Upload &amp; Publish New Android APK</h2>
              </div>
              <span className="text-[11px] font-medium text-slate-500">Admin Only · Max 100 MB (.apk)</span>
            </div>

            <form onSubmit={handleUploadApk} className="p-5 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                {/* APK File Picker */}
                <div className="md:col-span-6">
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Select Android APK File <span className="text-red-600">*</span>
                  </label>
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const dropped = e.dataTransfer.files?.[0] || null;
                      handleSelectFile(dropped);
                    }}
                    className={`border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors ${
                      selectedFile
                        ? 'border-emerald-400 bg-emerald-50/40'
                        : 'border-slate-300 hover:border-[#0B4EA2] hover:bg-blue-50/30'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".apk,application/vnd.android.package-archive"
                      className="hidden"
                      onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
                    />
                    {selectedFile ? (
                      <div className="space-y-1">
                        <FileArchive className="w-6 h-6 text-emerald-600 mx-auto" />
                        <div className="text-xs font-semibold text-slate-900 break-all">{selectedFile.name}</div>
                        <div className="text-[11px] text-emerald-700 font-medium">
                          {formatBytes(selectedFile.size)} · Ready to publish
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Upload className="w-6 h-6 text-slate-400 mx-auto" />
                        <div className="text-xs font-semibold text-slate-700">
                          Click to choose .apk file or drag &amp; drop here
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Supports signed Android .apk packages up to 100 MB
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Version & Notes */}
                <div className="md:col-span-6 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Version Number <span className="text-red-600">*</span>
                    </label>
                    <input
                      type="text"
                      value={versionName}
                      onChange={(e) => setVersionName(e.target.value)}
                      placeholder="e.g. 1.0.0 or 2.1.0"
                      maxLength={40}
                      required
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Release Notes (Optional — shown to all staff)
                    </label>
                    <textarea
                      value={releaseNotes}
                      onChange={(e) => setReleaseNotes(e.target.value)}
                      rows={3}
                      maxLength={500}
                      placeholder="Example: New work-order assignment view, attendance update, and daily expense credit entry."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                    />
                  </div>
                </div>
              </div>

              {uploading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium text-[#0B4EA2]">
                    <span>Uploading APK to server &amp; publishing for all staff...</span>
                    <span className="font-mono tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#0B4EA2] transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-xs text-slate-500">
                  Uploading a new APK automatically makes it the active download for all Staff, HR, Supervisors, and Workers.
                </p>
                <button
                  type="submit"
                  disabled={uploading || !selectedFile}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-50 rounded-lg shadow-xs transition-colors"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Uploading ({uploadProgress}%)...
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      Upload &amp; Publish APK for All Staff
                    </>
                  )}
                </button>
              </div>
            </form>
          </section>

          {/* 2B. ADMIN EXTERNAL HTTPS APK URL OPTION */}
          <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ExternalLink className="w-4 h-4 text-[#0B4EA2]" />
                <h2 className="text-sm font-bold text-slate-900">
                  Alternative: Configure External Hosted APK URL (HTTPS)
                </h2>
              </div>
              <span className="text-[11px] font-medium text-slate-500">Used if no APK is uploaded above</span>
            </div>
            <form onSubmit={handleSaveExternalUrl} className="p-5 sm:p-6 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-6">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Direct HTTPS APK URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={extApkUrl}
                    onChange={(e) => setExtApkUrl(e.target.value)}
                    placeholder="https://example.com/releases/GK-CMS-v1.0.0.apk"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">APK Version</label>
                  <input
                    type="text"
                    value={extVersionName}
                    onChange={(e) => setExtVersionName(e.target.value)}
                    placeholder="1.0.0"
                    maxLength={40}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Application ID</label>
                  <input
                    type="text"
                    value={extPackageName}
                    onChange={(e) => setExtPackageName(e.target.value)}
                    placeholder="com.gulshankumar.cms"
                    maxLength={120}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="text"
                  value={extReleaseNotes}
                  onChange={(e) => setExtReleaseNotes(e.target.value)}
                  placeholder="Release notes shown on Login Download App modal (optional)"
                  maxLength={500}
                  className="flex-1 min-w-[240px] px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                />
                <button
                  type="submit"
                  disabled={savingExtUrl}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 disabled:opacity-50 rounded-md"
                >
                  {savingExtUrl ? 'Saving...' : 'Save External APK Link'}
                </button>
              </div>
            </form>
          </section>

          {/* 3. ADMIN RELEASE HISTORY TABLE */}
          <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#0B4EA2]" />
                <h2 className="text-sm font-bold text-slate-900">
                  Uploaded APK Release History ({releases.length})
                </h2>
              </div>
              <span className="text-[11px] text-slate-500">Switch active version or remove old APKs</span>
            </div>

            {releases.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No APK versions uploaded yet. Upload your first .apk file above.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-semibold">
                      <th className="px-4 py-2.5">Version</th>
                      <th className="px-4 py-2.5">File &amp; Notes</th>
                      <th className="px-4 py-2.5">Size</th>
                      <th className="px-4 py-2.5">Downloads</th>
                      <th className="px-4 py-2.5">Uploaded</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {releases.map((item) => (
                      <tr key={item.id} className={item.is_active ? 'bg-emerald-50/30' : 'hover:bg-slate-50/70'}>
                        <td className="px-4 py-3 align-top whitespace-nowrap">
                          <div className="font-bold text-slate-900">v{item.version_name}</div>
                          {item.is_active && item.file_exists ? (
                            <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                              <CheckCircle2 className="w-3 h-3" />
                              Active for Staff
                            </span>
                          ) : !item.file_exists ? (
                            <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 text-[10px] font-semibold bg-red-100 text-red-700 rounded">
                              File Missing
                            </span>
                          ) : (
                            <span className="inline-block mt-1 px-2 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 rounded">
                              Archived
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top max-w-xs">
                          <div className="font-medium text-slate-800 break-all">{item.original_name}</div>
                          {item.release_notes && (
                            <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{item.release_notes}</div>
                          )}
                          <div className="font-mono text-[10px] text-slate-400 mt-0.5">
                            SHA-256: {item.sha256.slice(0, 16)}...
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top whitespace-nowrap font-mono text-slate-700">
                          {formatBytes(item.size_bytes)}
                        </td>
                        <td className="px-4 py-3 align-top whitespace-nowrap font-mono font-semibold text-slate-800">
                          {item.download_count}
                        </td>
                        <td className="px-4 py-3 align-top whitespace-nowrap text-slate-600">
                          <div>{formatDateTime(item.created_at)}</div>
                          <div className="text-[10px] text-slate-400">{item.uploaded_by}</div>
                        </td>
                        <td className="px-4 py-3 align-top whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {!item.is_active && item.file_exists && (
                              <button
                                type="button"
                                disabled={activatingId === item.id}
                                onClick={() => void handleActivateRelease(item.id, item.version_name)}
                                className="px-2.5 py-1 text-[11px] font-semibold text-[#0B4EA2] bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded"
                              >
                                {activatingId === item.id ? 'Switching...' : 'Set Active'}
                              </button>
                            )}
                            {item.file_exists && (
                              <button
                                type="button"
                                disabled={downloadingArchivedId === item.id}
                                onClick={() => void handleDownloadArchived(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded"
                              >
                                <Download className="w-3 h-3" />
                                {downloadingArchivedId === item.id ? '...' : 'APK'}
                              </button>
                            )}
                            {confirmDeleteId === item.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={deletingId === item.id}
                                  onClick={() => void handleDeleteRelease(item.id, item.version_name)}
                                  className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded"
                                >
                                  {deletingId === item.id ? 'Deleting...' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 border border-red-200 rounded"
                                title="Delete APK release"
                              >
                                <Trash2 className="w-3 h-3" />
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
          </section>

          {/* 4. FULL-SCREEN ANDROID APP SETUP — HIDE TOP URL / ADDRESS BAR */}
          <section className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0B4EA2]" />
                <h2 className="text-sm font-bold text-slate-900">
                  Full-Screen Android App Setup (Hide Top URL / Address Bar)
                </h2>
              </div>
              {fullscreenDiag?.assetlinks_configured ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  TWA Digital Asset Links Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-900 rounded">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Asset Links Not Configured Yet
                </span>
              )}
            </div>

            <div className="p-5 sm:p-6 space-y-6">
              {/* Option A: Native Standalone WebView APK (Guaranteed Zero URL Bar) */}
              <div className="p-4 rounded-lg bg-blue-50/60 border border-blue-200 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 max-w-2xl">
                    <div className="text-xs font-bold text-[#0B4EA2] flex items-center gap-1.5">
                      <Code2 className="w-4 h-4" />
                      Option 1 (Recommended — Guaranteed Zero URL Bar): Native Android WebView APK
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      Download the pre-configured Android Studio project with your live GK CMS URL already filled in. It uses a dedicated full-screen WebView (<code className="font-mono text-[11px] bg-white px-1 py-0.5 rounded border border-blue-200">NoActionBar</code>) with `#0B4EA2` status bar, Android safe-area handling, camera/GPS Selfie Punch, file upload, and report downloads — so the browser URL bar can never appear.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingWebviewZip || !fullscreenDiag?.webview_project_available}
                    onClick={() => void handleDownloadWebviewProject()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-50 rounded-lg shadow-xs shrink-0"
                  >
                    {downloadingWebviewZip ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Preparing ZIP...
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        Download Android Studio Project (.zip)
                      </>
                    )}
                  </button>
                </div>
                <ol className="text-[11px] text-slate-700 space-y-1 list-decimal list-inside">
                  <li>Extract the ZIP and open the folder in <strong>Android Studio</strong>.</li>
                  <li>Click <strong>Build → Generate Signed App Bundle / APK → APK</strong> (release build).</li>
                  <li>Upload the newly built <code className="font-mono">app-release.apk</code> in the Admin APK Upload form above.</li>
                </ol>
              </div>

              {/* Option B: TWA Digital Asset Links (/.well-known/assetlinks.json) */}
              <form onSubmit={handleSaveAssetLinks} className="space-y-4 pt-1 border-t border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900">
                      Option 2 (For TWA / Bubblewrap / PWABuilder APKs): Digital Asset Links Verification
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Chrome shows a URL bar at the top of a TWA APK whenever <code className="font-mono text-[11px]">/.well-known/assetlinks.json</code> is empty or its SHA-256 fingerprint does not match the APK&apos;s signing certificate.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href="/.well-known/assetlinks.json"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                    >
                      <ExternalLink className="w-3 h-3" />
                      View assetlinks.json
                    </a>
                    {fullscreenDiag?.twa_manifest && (
                      <button
                        type="button"
                        onClick={handleDownloadTwaManifest}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-[#0B4EA2] bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md"
                      >
                        <Download className="w-3 h-3" />
                        twa-manifest.json
                      </button>
                    )}
                  </div>
                </div>

                {fullscreenDiag && fullscreenDiag.active_apk_cert_fingerprints.length > 0 && (
                  <div
                    className={`p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                      fullscreenDiag.apk_cert_matches_assetlinks
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {fullscreenDiag.apk_cert_matches_assetlinks
                          ? `Active APK v${fullscreenDiag.active_apk_version} signing certificate matches /.well-known/assetlinks.json`
                          : `Detected signing SHA-256 from active APK v${fullscreenDiag.active_apk_version} (not yet saved in Asset Links)`}
                      </div>
                      <div className="font-mono text-[10px] break-all">
                        {fullscreenDiag.active_apk_cert_fingerprints.join(', ')}
                      </div>
                    </div>
                    {!fullscreenDiag.apk_cert_matches_assetlinks && (
                      <button
                        type="button"
                        onClick={() => {
                          const existing = fingerprints
                            .split(/[\n,]+/)
                            .map((s) => s.trim())
                            .filter(Boolean);
                          const merged = Array.from(new Set([...existing, ...fullscreenDiag.active_apk_cert_fingerprints]));
                          setFingerprints(merged.join('\n'));
                        }}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-amber-700 text-white hover:bg-amber-800 rounded shrink-0"
                      >
                        Fill Detected SHA-256
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Android Package Name (applicationId)
                    </label>
                    <input
                      type="text"
                      value={packageName}
                      onChange={(e) => setPackageName(e.target.value)}
                      placeholder="com.gulshankumar.cms"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      SHA-256 Certificate Fingerprints (one per line)
                    </label>
                    <textarea
                      value={fingerprints}
                      onChange={(e) => setFingerprints(e.target.value)}
                      rows={2}
                      placeholder="AA:BB:CC:DD:EE:FF:..."
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/20 focus:border-[#0B4EA2]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Saved permanently in database &amp; Cloud SQL backup so redeploys never clear Digital Asset Links.
                  </span>
                  <button
                    type="submit"
                    disabled={savingAssetLinks}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 disabled:opacity-50 rounded-md"
                  >
                    {savingAssetLinks ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                    Save Digital Asset Links
                  </button>
                </div>
              </form>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
