import React, { useEffect, useState } from 'react';
import {
  Download,
  Smartphone,
  X,
  CheckCircle2,
  WifiOff,
  Copy,
  Check,
  Upload,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../lib/usePWAInstall';
import { apiFetch, getAuthToken } from '../lib/api';

interface ApkReleaseInfo {
  id: number;
  version_name: string;
  release_notes: string;
  original_name: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
  download_url: string;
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
    release: ApkReleaseInfo | null;
    assetlinks_configured: boolean;
    package_name: string;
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

  // Hide completely when already running inside installed Android app (except Admin managing APK)
  if ((isInstalled || justInstalled) && !isAdmin) {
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

  return (
    <>
      {variant === 'login' ? (
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B4EA2] bg-[#0B4EA2]/8 hover:bg-[#0B4EA2]/15 border border-[#0B4EA2]/25 rounded-md transition-colors whitespace-nowrap"
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span>{hasApk && apkInfo?.release ? `Download APK (v${apkInfo.release.version_name})` : 'Android App / APK'}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => (onOpenApkPage ? onOpenApkPage() : setShowGuide(true))}
          title={hasApk ? 'Download Official GK CMS Android APK' : 'Open Android App / APK page'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white rounded-md transition-colors whitespace-nowrap shrink-0 ${
            hasApk ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-[#0B4EA2] hover:bg-[#093E82]'
          }`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">
            {hasApk && apkInfo?.release
              ? `Download APK (v${apkInfo.release.version_name})`
              : isAdmin
              ? 'Upload APK App'
              : 'Android App'}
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
                  <h3 className="text-sm font-bold leading-tight">GK CMS — Android App &amp; APK Download</h3>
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
              {/* Section 1: Official APK Download (if Admin has uploaded one) */}
              {hasApk && apkInfo?.release && (
                <div className="border border-emerald-200 bg-emerald-50/80 rounded-lg p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-emerald-950 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-700" />
                        Official Android APK Ready (v{apkInfo.release.version_name})
                      </div>
                      <div className="text-[11px] text-emerald-800 mt-0.5">
                        {formatFileSize(apkInfo.release.size_bytes)} · SHA-256:{' '}
                        <span className="font-mono">{apkInfo.release.sha256.slice(0, 14)}…</span>
                      </div>
                      {apkInfo.release.release_notes && (
                        <p className="text-xs text-emerald-900 mt-1.5">{apkInfo.release.release_notes}</p>
                      )}
                    </div>
                  </div>
                  <a
                    href={apkInfo.release.download_url}
                    download
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download GK-CMS-v{apkInfo.release.version_name}.apk
                  </a>
                  <p className="text-[11px] text-emerald-800">
                    After downloading on Android, tap the `.apk` file and allow &ldquo;Install from this source&rdquo; if prompted.
                  </p>
                </div>
              )}

              {/* Section 2: Instant 1-Tap Android Install (No APK download required) */}
              <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="font-semibold text-slate-900 text-sm">
                  {isIOS ? 'Install on iPhone / iPad (Safari)' : 'Option 1: Instant Android App Install (Chrome)'}
                </div>
                {isInstallable ? (
                  <button
                    type="button"
                    onClick={handleNativeInstall}
                    disabled={installing}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-md"
                  >
                    <Smartphone className="w-4 h-4" />
                    {installing ? 'Installing App...' : 'Install Android App Now (1 Tap)'}
                  </button>
                ) : isIOS ? (
                  <ol className="list-decimal pl-5 space-y-1 leading-relaxed text-slate-600">
                    <li>Open this URL in <strong>Safari</strong>.</li>
                    <li>Tap the <strong>Share</strong> button, then tap <strong>Add to Home Screen</strong>.</li>
                  </ol>
                ) : (
                  <ol className="list-decimal pl-5 space-y-1 leading-relaxed text-slate-600">
                    <li>
                      Open your live app URL in <strong>Google Chrome</strong> on Android
                      {!isAndroid ? ' (outside the preview frame).' : '.'}
                    </li>
                    <li>
                      Tap Chrome&apos;s top-right <strong>⋮ menu → Install app</strong> (or <strong>Add to Home screen</strong>).
                    </li>
                  </ol>
                )}
              </div>

              {/* Section 3: How to Generate Signed .apk File via PWABuilder */}
              {(!hasApk || isAdmin) && (
                <div className="border border-[#0B4EA2]/25 bg-blue-50/40 rounded-lg p-4 space-y-2.5">
                  <div className="font-semibold text-slate-900 text-sm">
                    Option 2: Generate Signed `.apk` File (1 Minute via PWABuilder)
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    Your app already has a verified Android Web App Manifest, Service Worker, and adaptive icons.
                    To download a standalone signed <strong>.apk</strong> file:
                  </p>
                  <ol className="list-decimal pl-5 space-y-1 leading-relaxed text-slate-700">
                    <li>Copy your live deployed HTTPS URL below.</li>
                    <li>
                      Open{' '}
                      <a
                        href="https://www.pwabuilder.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#0B4EA2] font-semibold underline inline-flex items-center gap-0.5"
                      >
                        pwabuilder.com <ExternalLink className="w-3 h-3" />
                      </a>{' '}
                      and paste the URL → click <strong>Start → Package for Stores → Android</strong>.
                    </li>
                    <li>
                      Download the ZIP containing your signed <strong>.apk</strong> file (and optionally upload it below so all staff can download it right here).
                    </li>
                  </ol>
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
                      Paste your Android Package ID and SHA-256 certificate fingerprint from PWABuilder to hide the Chrome address bar inside the APK.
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
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-16 lg:bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-xs font-medium text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Changes will sync automatically when online.</span>
    </div>
  );
};
