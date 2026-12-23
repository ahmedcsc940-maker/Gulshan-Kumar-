import React, { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { lazyWithRetry } from './lib/lazyWithRetry';
import './index.css';

if (import.meta.env.DEV) {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  }
} else {
  registerSW({ immediate: true });
}

const StandalonePdfToolsApp = lazyWithRetry(() =>
  import('./pdf/PdfToolsApp.tsx').then((m) => ({ default: m.PdfToolsApp }))
);

function RootEntry() {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const isStandalonePdfRoute = pathname.startsWith('/bluepdf') || pathname.startsWith('/tools/');

  if (isStandalonePdfRoute) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
            Loading PDF Tools...
          </div>
        }
      >
        <StandalonePdfToolsApp />
      </Suspense>
    );
  }

  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <RootEntry />
  </ErrorBoundary>
);
