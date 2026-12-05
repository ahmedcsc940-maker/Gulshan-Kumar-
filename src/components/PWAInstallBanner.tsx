import React, { useState } from 'react';
import { Download, Smartphone, X, CheckCircle2, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../lib/usePWAInstall';

export const PWAInstallButton: React.FC<{ variant?: 'header' | 'login' }> = ({
  variant = 'header',
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [justInstalled, setJustInstalled] = useState(false);

  // Suppress button completely once running as an installed Android/iOS app
  if (isInstalled || justInstalled) {
    return null;
  }

  async function handleClick() {
    if (isInstallable) {
      setInstalling(true);
      try {
        const accepted = await install();
        if (accepted) {
          setJustInstalled(true);
        }
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuide(true);
  }

  return (
    <>
      {variant === 'login' ? (
        <button
          type="button"
          onClick={handleClick}
          disabled={installing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B4EA2] bg-[#0B4EA2]/8 hover:bg-[#0B4EA2]/15 border border-[#0B4EA2]/25 rounded-md transition-colors whitespace-nowrap"
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span>{installing ? 'Installing...' : isInstallable ? 'Install Android App' : 'Get Android App'}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          disabled={installing}
          title="Install GK CMS as an Android / Mobile App"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">
            {installing ? 'Installing...' : 'Install App'}
          </span>
        </button>
      )}

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#0B4EA2] text-white px-5 py-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img
                  src="/pwa-192x192.png"
                  alt="GK CMS App Icon"
                  className="w-9 h-9 rounded-lg bg-white p-0.5 shrink-0"
                />
                <div>
                  <h3 className="text-sm font-bold leading-tight">Install GK CMS Mobile App</h3>
                  <p className="text-[11px] text-blue-100 mt-0.5">
                    M/s Gulshan Kumar — Full-screen Android &amp; iPhone App
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 text-blue-100 hover:text-white rounded"
                aria-label="Close install instructions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-700">
              {isIOS ? (
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-900 text-sm">Install on iPhone / iPad (Safari)</div>
                  <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed">
                    <li>Open this app URL in <strong>Safari</strong>.</li>
                    <li>Tap the <strong>Share</strong> button at the bottom of the screen.</li>
                    <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                    <li>Tap <strong>Add</strong> — the GK CMS icon will appear on your home screen.</li>
                  </ol>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-900 text-sm">
                    Install on Android Phone (Google Chrome)
                  </div>
                  <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed">
                    <li>
                      Open your live app link in <strong>Google Chrome</strong> on your Android phone
                      {!isAndroid ? ' (not inside a preview frame).' : '.'}
                    </li>
                    <li>
                      Tap the <strong>three dots (⋮)</strong> menu in the top-right corner of Chrome.
                    </li>
                    <li>
                      Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                    </li>
                    <li>
                      Tap <strong>Install</strong> — <strong>GK CMS</strong> will install onto your Android Home
                      Screen &amp; App Drawer and open full-screen like a native app.
                    </li>
                  </ol>
                </div>
              )}

              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-emerald-900 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  All logins, workers, attendance, payroll, expenses, and documents stay synced in real time on your
                  permanent server across Android and desktop.
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0B4EA2] hover:bg-[#093E82] rounded-md"
                >
                  Got It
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
