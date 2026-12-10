import React, { useEffect, useState } from 'react';
import {
  Download,
  Smartphone,
  X,
  CheckCircle2,
  Wifi,
  WifiOff,
  Copy,
  Check,
  Upload,
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
  RefreshCw,
  Clock,
  Trash2,
} from 'lucide-react';
import { usePWAInstall } from '../lib/usePWAInstall';
import { apiFetch, getAuthToken } from '../lib/api';
import { subscribeCloudSyncStatus, type CloudSyncStatus } from '../lib/cloudSync';
import {
  discardOfflineMutation,
  flushOfflineQueue,
  getOfflineQueueSummary,
  retryFailedOfflineMutations,
  type OfflineQueueSummary,
} from '../lib/offlineQueue';
import { removePendingOfflineRecords } from '../lib/offlineAccommodationStore';

interface ApkReleaseInfo {
  id: number;
  version_name: string;
  release_notes: string;
  original_name: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
  download_url: string;
  is_external?: boolean;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const PWAInstallButton: React.FC<{
  variant?: 'header' | 'login';
  isAdmin?: boolean;
  onOpenApkPage?: () => void;
}> = ({
  variant = 'header',
  isAdmin = false,
  onOpenApkPage,
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [justInstalled, setJustInstalled] = useState(false);

  const [apkInfo, setApkInfo] = useState<{
    available: boolean;
    source?: 'uploaded_apk' | 'external_url' | 'none';
    release: ApkReleaseInfo | null;
    assetlinks_configured: boolean;
    package_name: string;
    message?: string;
  } | null>(null);

  const [copiedUrl, setCopiedUrl] = useState(false);

  // Admin APK upload & Asset Links state
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [versionName, setVersionName] = useState('1.0.0');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [uploadingApk, setUploadingApk] = useState(false);
  const [apkMessage, setApkMessage] = useState('');
  const [apkError, setApkError] = useState('');

  const [pkgName, setPkgName] = useState('');
  const [fingerprints, setFingerprints] = useState('');
  const [savingAssetLinks, setSavingAssetLinks] = useState(false);

  async function refreshApkInfo() {
    try {
      const res = await fetch('/api/public/android-apk/info', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setApkInfo(data);
      if (data.package_name && !pkgName) setPkgName(data.package_name);
    } catch {
      // ignore network error
    }
  }

  useEffect(() => {
    void refreshApkInfo();
    const onUpdated = () => {
      void refreshApkInfo();
    };
    window.addEventListener('gk-apk-updated', onUpdated);
    return () => window.removeEventListener('gk-apk-updated', onUpdated);
  }, []);

  useEffect(() => {
    if (!showGuide || !isAdmin) return;
    apiFetch<{ package_name: string; sha256_fingerprints: string }>('/api/admin/android-apk/assetlinks')
      .then((res) => {
        setPkgName(res.package_name || '');
        setFingerprints(res.sha256_fingerprints || '');
      })
      .catch(() => {});
  }, [showGuide, isAdmin]);

  // Hide completely when already running inside installed Android app (except Admin managing APK or login screen)
  if ((isInstalled || justInstalled) && !isAdmin && variant !== 'login') {
    return null;
  }

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  async function handleNativeInstall() {
    if (!isInstallable) return;
    setInstalling(true);
    try {
      const accepted = await install();
      if (accepted) {
        setJustInstalled(true);
        setShowGuide(false);
      }
    } finally {
      setInstalling(false);
    }
  }

  function handleCopyOrigin() {
    if (!currentOrigin) return;
    navigator.clipboard?.writeText(currentOrigin).then(() => {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    }).catch(() => {});
  }

  async function handleUploadApk(e: React.FormEvent) {
    e.preventDefault();
    if (!apkFile) {
      setApkError('Please choose a signed .apk file first.');
      return;
    }
    setApkError('');
    setApkMessage('');
    setUploadingApk(true);
    try {
      const formData = new FormData();
      formData.append('file', apkFile);
      formData.append('version_name', versionName.trim() || '1.0.0');
      formData.append('release_notes', releaseNotes.trim());

      const token = getAuthToken();
      const resp = await fetch('/api/admin/android-apk/upload', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: formData,
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(json.error || 'Failed to upload Android APK.');
      }
      setApkFile(null);
      setReleaseNotes('');
      setApkMessage(`Android APK v${versionName.trim() || '1.0.0'} published and saved permanently for all users.`);
      window.dispatchEvent(new Event('gk-apk-updated'));
      await refreshApkInfo();
    } catch (err: unknown) {
      setApkError(err instanceof Error ? err.message : 'APK upload failed.');
    } finally {
      setUploadingApk(false);
    }
  }

  async function handleSaveAssetLinks(e: React.FormEvent) {
    e.preventDefault();
    setApkError('');
    setApkMessage('');
    setSavingAssetLinks(true);
    try {
      await apiFetch('/api/admin/android-apk/assetlinks', {
        method: 'PUT',
        body: {
          package_name: pkgName.trim(),
          sha256_fingerprints: fingerprints.trim(),
        },
      });
      setApkMessage('Fullscreen Android Asset Links (/.well-known/assetlinks.json) saved permanently.');
      await refreshApkInfo();
    } catch (err: unknown) {
      setApkError(err instanceof Error ? err.message : 'Failed to save Asset Links.');
    } finally {
      setSavingAssetLinks(false);
    }
  }

  const hasApk = Boolean(apkInfo?.available && apkInfo.release);
  const resolvedAppId = apkInfo?.package_name || 'com.gulshankumar.cms';

  return (
    <>
      {variant === 'login' ? (
        <div className="inline-flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGuide(true)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap ${
              hasApk
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                : 'text-[#0B4EA2] bg-[#0B4EA2]/8 hover:bg-[#0B4EA2]/15 border-[#0B4EA2]/30'
            }`}
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>
              {hasApk && apkInfo?.release
                ? `Download App (v${apkInfo.release.version_name})`
                : 'Download App'}
            </span>
          </button>

          {isInstallable && !isInstalled && !justInstalled && (
            <button
              type="button"
              onClick={() => void handleNativeInstall()}
              disabled={installing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap"
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" />
              <span>{installing ? 'Installing...' : 'Install App'}</span>
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => (onOpenApkPage ? onOpenApkPage() : setShowGuide(true))}
          title={hasApk ? 'Download Official GK CMS Android APK' : 'Open Download App / Android APK page'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white rounded-md transition-colors whitespace-nowrap shrink-0 ${
            hasApk ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-[#0B4EA2] hover:bg-[#093E82]'
          }`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">
            {hasApk && apkInfo?.release
              ? `Download App (v${apkInfo.release.version_name})`
              : isAdmin
              ? 'Download / Publish App'
              : 'Download App'}
          </span>
        </button>
      )}

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#0B4EA2] text-white px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img
                  src="/pwa-192x192.png"
                  alt="GK CMS App Icon"
                  className="w-10 h-10 rounded-lg bg-white p-0.5 shrink-0"
                />
                <div>
                  <h3 className="text-sm font-bold leading-tight">Download GK CMS Mobile App</h3>
                  <p className="text-[11px] text-blue-100 mt-0.5">
                    M/s Gulshan Kumar · Same Accounts &amp; Live Server Data
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 text-blue-100 hover:text-white rounded"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700 max-h-[80vh] overflow-y-auto">
              {/* Section 1: Real Android APK Download (or honest not-published status) */}
              {hasApk && apkInfo?.release ? (
                <div className="border border-emerald-200 bg-emerald-50/80 rounded-lg p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-emerald-950 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-700" />
                        Android APK Available (v{apkInfo.release.version_name})
                      </div>
                      <div className="text-[11px] text-emerald-800 mt-1 space-y-0.5">
                        <div>
                          Application ID: <span className="font-mono font-semibold">{resolvedAppId}</span>
                        </div>
                        {apkInfo.release.size_bytes > 0 && (
                          <div>
                            Size: {formatFileSize(apkInfo.release.size_bytes)}
                            {apkInfo.release.sha256 ? (
                              <>
                                {' · '}SHA-256:{' '}
                                <span className="font-mono">{apkInfo.release.sha256.slice(0, 14)}…</span>
                              </>
                            ) : null}
                          </div>
                        )}
                        {apkInfo.release.is_external && (
                          <div className="text-emerald-700">Hosted on Admin-verified HTTPS link</div>
                        )}
                      </div>
                      {apkInfo.release.release_notes && (
                        <p className="text-xs text-emerald-900 mt-1.5">{apkInfo.release.release_notes}</p>
                      )}
                    </div>
                  </div>
                  <a
                    href={apkInfo.release.download_url}
                    download={apkInfo.release.is_external ? undefined : true}
                    target={apkInfo.release.is_external ? '_blank' : undefined}
                    rel={apkInfo.release.is_external ? 'noopener noreferrer' : undefined}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download GK-CMS-v{apkInfo.release.version_name}.apk
                  </a>
                  <p className="text-[11px] text-emerald-800">
                    After downloading on Android, tap the `.apk` file and allow &ldquo;Install from this source&rdquo; if prompted.
                  </p>
                </div>
              ) : (
                <div className="border border-amber-200 bg-amber-50/70 rounded-lg p-4 space-y-1.5">
                  <div className="text-sm font-bold text-amber-950 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    Android APK File Not Yet Published
                  </div>
                  <p className="text-xs text-amber-900 leading-relaxed">
                    {apkInfo?.message ||
                      'No signed Android .apk file is currently uploaded or linked on this server. You can install the app right now using the Install App (PWA) option below, or ask Admin to publish an APK build.'}
                  </p>
                  <div className="text-[11px] text-amber-800 pt-0.5">
                    Configured Application ID: <span className="font-mono font-semibold">{resolvedAppId}</span>
                  </div>
                </div>
              )}

              {/* Section 2: Install App (PWA) */}
              <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="font-semibold text-slate-900 text-sm">
                  {isIOS ? 'Install App on iPhone / iPad (Safari)' : 'Install App Directly (PWA — Works Offline)'}
                </div>
                {isInstallable ? (
                  <button
                    type="button"
                    onClick={handleNativeInstall}
                    disabled={installing}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-md"
                  >
                    <Smartphone className="w-4 h-4" />
                    {installing ? 'Installing App...' : 'Install App Now (1 Tap)'}
                  </button>
                ) : isInstalled || justInstalled ? (
                  <div className="flex items-center gap-2 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    App is already installed on this device.
                  </div>
                ) : isIOS ? (
                  <ol className="list-decimal pl-5 space-y-1 leading-relaxed text-slate-600">
                    <li>Open this URL in <strong>Safari</strong>.</li>
                    <li>Tap the <strong>Share</strong> button, then tap <strong>Add to Home Screen</strong>.</li>
                  </ol>
                ) : (
                  <ol className="list-decimal pl-5 space-y-1 leading-relaxed text-slate-600">
                    <li>
                      Open this app URL in <strong>Google Chrome</strong> on Android
                      {!isAndroid ? ' (outside an embedded preview frame).' : '.'}
                    </li>
                    <li>
                      Tap Chrome&apos;s top-right <strong>⋮ menu → Install app</strong> (or <strong>Add to Home screen</strong>).
                    </li>
                  </ol>
                )}
              </div>

              {/* Section 3: Admin-only quick guide & URL copy */}
              {isAdmin && (
                <div className="border border-[#0B4EA2]/25 bg-blue-50/40 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-slate-900 text-sm">
                    Admin: Build &amp; Publish Signed `.apk`
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    Sign in as Admin and open <strong>Download Android App</strong> in the sidebar to download the standalone Android Studio project, upload your signed `.apk`, or configure an external HTTPS APK URL.
                  </p>
                  {currentOrigin && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        readOnly
                        value={currentOrigin}
                        className="flex-1 bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
                      />
                      <button
                        type="button"
                        onClick={handleCopyOrigin}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded text-slate-700 shrink-0"
                      >
                        {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedUrl ? 'Copied' : 'Copy URL'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Section 4: Admin-Only APK Publisher & Digital Asset Links */}
              {isAdmin && (
                <div className="border-t border-slate-200 pt-4 space-y-4">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Admin APK Distribution &amp; Fullscreen Setup
                  </div>

                  {apkError && (
                    <div className="p-2.5 rounded bg-red-50 border border-red-200 text-red-800">{apkError}</div>
                  )}
                  {apkMessage && (
                    <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
                      <span>{apkMessage}</span>
                    </div>
                  )}

                  <form onSubmit={handleUploadApk} className="space-y-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5 text-[#0B4EA2]" />
                      Upload Signed `.apk` for One-Click Team Download
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">Select .apk File *</label>
                        <input
                          type="file"
                          accept=".apk,application/vnd.android.package-archive"
                          onChange={(e) => setApkFile(e.target.files?.[0] || null)}
                          className="w-full text-[11px] bg-white border border-slate-300 rounded px-2 py-1.5"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">Version *</label>
                        <input
                          type="text"
                          value={versionName}
                          onChange={(e) => setVersionName(e.target.value)}
                          placeholder="1.0.0"
                          className="w-full text-xs bg-white border border-slate-300 rounded px-2.5 py-1.5"
                        />
                      </div>
                    </div>
                    <input
                      type="text"
                      value={releaseNotes}
                      onChange={(e) => setReleaseNotes(e.target.value)}
                      placeholder="Release notes (optional, e.g., Initial Android release)"
                      className="w-full text-xs bg-white border border-slate-300 rounded px-2.5 py-1.5"
                    />
                    <button
                      type="submit"
                      disabled={uploadingApk || !apkFile}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-50 rounded-md"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {uploadingApk ? 'Publishing APK...' : 'Publish APK for Download'}
                    </button>
                  </form>

                  <form onSubmit={handleSaveAssetLinks} className="space-y-2 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                    <div className="font-semibold text-slate-900">
                      Fullscreen TWA Asset Links (<span className="font-mono text-[11px]">/.well-known/assetlinks.json</span>)
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Paste your Android Package ID and SHA-256 certificate fingerprint to hide the Chrome address bar inside a TWA APK.
                    </p>
                    <input
                      type="text"
                      value={pkgName}
                      onChange={(e) => setPkgName(e.target.value)}
                      placeholder="Package ID (e.g. com.gulshankumar.cms)"
                      className="w-full text-xs font-mono bg-white border border-slate-300 rounded px-2.5 py-1.5"
                    />
                    <textarea
                      rows={2}
                      value={fingerprints}
                      onChange={(e) => setFingerprints(e.target.value)}
                      placeholder="SHA-256 fingerprint (AA:BB:CC:...)"
                      className="w-full text-[11px] font-mono bg-white border border-slate-300 rounded px-2.5 py-1.5"
                    />
                    <button
                      type="submit"
                      disabled={savingAssetLinks}
                      className="px-3.5 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 rounded-md"
                    >
                      {savingAssetLinks ? 'Saving...' : 'Save Asset Links'}
                    </button>
                  </form>
                </div>
              )}

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus | null>(null);
  const [queueSummary, setQueueSummary] = useState<OfflineQueueSummary>({
    pendingCount: 0,
    failedCount: 0,
    totalCount: 0,
    items: [],
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);

  async function refreshSummary() {
    const s = await getOfflineQueueSummary();
    setQueueSummary(s);
  }

  useEffect(() => {
    const unsub = subscribeCloudSyncStatus((st) => {
      setSyncStatus(st);
    });
    void refreshSummary();

    const onQueueUpdate = () => {
      void refreshSummary();
    };
    const onSynced = (e: Event) => {
      const detail = (e as CustomEvent<{ syncedClientIds?: string[] }>).detail;
      if (detail?.syncedClientIds?.length) {
        void removePendingOfflineRecords(detail.syncedClientIds);
      }
      void refreshSummary();
    };

    window.addEventListener('gk-offline-queue-updated', onQueueUpdate);
    window.addEventListener('gk-offline-synced', onSynced);
    window.addEventListener('online', onQueueUpdate);
    window.addEventListener('offline', onQueueUpdate);
    return () => {
      unsub();
      window.removeEventListener('gk-offline-queue-updated', onQueueUpdate);
      window.removeEventListener('gk-offline-synced', onSynced);
      window.removeEventListener('online', onQueueUpdate);
      window.removeEventListener('offline', onQueueUpdate);
    };
  }, []);

  const isOnline = syncStatus ? syncStatus.isOnline : typeof navigator === 'undefined' ? true : navigator.onLine;
  const pendingCount = queueSummary.pendingCount;
  const failedCount = queueSummary.failedCount;

  // Determine badge state: Offline | Sync Failed | Pending Sync | Online
  const mode: 'offline' | 'failed' | 'pending' | 'online' = !isOnline
    ? 'offline'
    : failedCount > 0
    ? 'failed'
    : pendingCount > 0
    ? 'pending'
    : 'online';

  async function handleManualSync() {
    setSyncingNow(true);
    try {
      if (failedCount > 0) {
        await retryFailedOfflineMutations(getAuthToken);
      } else {
        await flushOfflineQueue(getAuthToken);
      }
      await refreshSummary();
    } finally {
      setSyncingNow(false);
    }
  }

  async function handleDiscard(id: string, clientRecordId?: string) {
    await discardOfflineMutation(id);
    if (clientRecordId) {
      await removePendingOfflineRecords([clientRecordId]);
    }
    await refreshSummary();
  }

  return (
    <div className="fixed bottom-16 lg:bottom-4 left-4 z-50 flex flex-col items-start gap-2">
      {drawerOpen && queueSummary.items.length > 0 && (
        <div className="w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white shadow-xl overflow-hidden text-xs">
          <div className="px-3.5 py-2.5 bg-slate-900 text-white flex items-center justify-between">
            <span className="font-semibold">
              Offline Sync Queue ({queueSummary.totalCount})
            </span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="p-0.5 text-slate-300 hover:text-white"
              aria-label="Close queue"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
            {queueSummary.items.map((item) => (
              <div key={item.id} className="p-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 truncate">
                    {item.entityLabel || `${item.method} ${item.path.replace('/api/', '')}`}
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      item.status === 'failed'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {item.status === 'failed' ? 'Sync Failed' : 'Pending Sync'}
                  </span>
                </div>
                {item.lastError && (
                  <div className="text-[11px] text-red-700 leading-snug">{item.lastError}</div>
                )}
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span>{new Date(item.createdAt).toLocaleTimeString('en-IN')}</span>
                  {item.status === 'failed' && (
                    <button
                      type="button"
                      onClick={() => void handleDiscard(item.id, item.clientRecordId)}
                      className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 font-medium"
                    >
                      <Trash2 className="w-3 h-3" /> Discard
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
            <span className="text-[11px] text-slate-500">
              {isOnline ? 'Ready to sync with server' : 'Waiting for internet connection'}
            </span>
            <button
              type="button"
              disabled={!isOnline || syncingNow}
              onClick={() => void handleManualSync()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-50 rounded"
            >
              <RefreshCw className={`w-3 h-3 ${syncingNow ? 'animate-spin' : ''}`} />
              {syncingNow ? 'Syncing...' : failedCount > 0 ? 'Retry Failed' : 'Sync Now'}
            </button>
          </div>
        </div>
      )}

      {mode !== 'online' ? (
        <div
          className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-white shadow-lg ${
            mode === 'offline'
              ? 'bg-amber-600'
              : mode === 'failed'
              ? 'bg-red-600'
              : 'bg-[#0B4EA2]'
          }`}
        >
          {mode === 'offline' ? (
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
          ) : mode === 'failed' ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Clock className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>
            {mode === 'offline'
              ? pendingCount > 0
                ? `Offline · ${pendingCount} Pending Sync`
                : 'Offline — Local Saving Active'
              : mode === 'failed'
              ? `Sync Failed (${failedCount})`
              : `Pending Sync (${pendingCount})`}
          </span>
          {queueSummary.totalCount > 0 && (
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              className="ml-1 underline text-white/95 hover:text-white font-semibold"
            >
              {drawerOpen ? 'Hide' : 'Details'}
            </button>
          )}
          {isOnline && (pendingCount > 0 || failedCount > 0) && (
            <button
              type="button"
              disabled={syncingNow}
              onClick={() => void handleManualSync()}
              className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 text-[11px] font-semibold"
            >
              <RefreshCw className={`w-3 h-3 ${syncingNow ? 'animate-spin' : ''}`} />
              {failedCount > 0 ? 'Retry' : 'Sync'}
            </button>
          )}
        </div>
      ) : (
        <div
          title="Connected to GK CMS server"
          className="hidden sm:flex items-center gap-1.5 rounded-md border border-emerald-200 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-emerald-700 shadow-xs"
        >
          <Wifi className="w-3 h-3 shrink-0" />
          <span>Online</span>
        </div>
      )}
    </div>
  );
};
