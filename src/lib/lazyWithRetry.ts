import { lazy, type ComponentType } from 'react';

const RELOAD_GUARD_KEY = 'gk_cms_chunk_reload_at';

function isModuleFetchError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror') ||
    msg.includes('networkerror')
  );
}

/**
 * Resilient React.lazy wrapper: retries transient dev-server restart or network
 * blips up to 3 times, then performs a single guarded page reload if a stale
 * module/chunk hash persists after an app update.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    const delays = [350, 900, 1500];
    let lastErr: unknown;

    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const mod = await loader();
        try {
          if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.removeItem(RELOAD_GUARD_KEY);
          }
        } catch {
          // ignore storage access issues
        }
        return mod;
      } catch (err) {
        lastErr = err;
        if (!isModuleFetchError(err) || attempt === delays.length) {
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, delays[attempt]));
      }
    }

    if (typeof window !== 'undefined' && isModuleFetchError(lastErr)) {
      try {
        const lastReload = Number(window.sessionStorage?.getItem(RELOAD_GUARD_KEY) || '0');
        if (!lastReload || Date.now() - lastReload > 20_000) {
          window.sessionStorage?.setItem(RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
          // Keep Suspense active briefly while browser navigates
          return await new Promise<{ default: T }>(() => {});
        }
      } catch {
        // ignore storage access issues
      }
    }

    throw lastErr;
  });
}
