import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    let readable = error?.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(readable);
      if (parsed && typeof parsed.error === 'string') {
        readable = `Cloud database notice (${parsed.operationType || 'sync'} on ${parsed.path || 'database'}): ${parsed.error}`;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error) {
    console.error('M/s Gulshan Kumar CMS ErrorBoundary caught error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-red-200 rounded-lg overflow-hidden shadow-sm">
            <div className="h-1 flex">
              <div className="w-2/3 bg-[#0B4EA2]" />
              <div className="w-1/3 bg-[#D32F2F]" />
            </div>
            <div className="p-6 space-y-4">
              <div className="text-xs font-semibold text-[#0B4EA2]">
                M/s Gulshan Kumar — Contractor Management System
              </div>
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-[#D32F2F] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-slate-900">Something went wrong</h2>
                  <p className="text-xs text-slate-600 break-words">{this.state.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const reloadNow = () => window.location.reload();
                  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
                    void navigator.serviceWorker
                      .getRegistrations()
                      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
                      .catch(() => {})
                      .finally(() => {
                        if (typeof caches !== 'undefined') {
                          void caches
                            .keys()
                            .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
                            .catch(() => {})
                            .finally(reloadNow);
                        } else {
                          reloadNow();
                        }
                      });
                  } else {
                    reloadNow();
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0B4EA2] hover:bg-[#083B7D] rounded-md"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
