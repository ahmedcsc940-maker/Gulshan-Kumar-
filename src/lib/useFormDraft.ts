import { useCallback, useEffect, useRef, useState } from 'react';

const FORBIDDEN_SENSITIVE_KEY_PATTERN =
  /password|secret|token|bank_account|account_number|aadhaar|upi_id|pan_number/i;

function sanitizeDraftObject<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_SENSITIVE_KEY_PATTERN.test(key)) continue;
    clean[key] = value;
  }
  return clean as Partial<T>;
}

/**
 * Preserves unsaved non-sensitive form inputs in sessionStorage (tab-scoped,
 * never replacing confirmed database records). Automatically strips any sensitive
 * field names and clears once the database confirms HTTP 2xx save.
 */
export function useFormDraft<T extends Record<string, unknown>>(
  draftKey: string,
  enabled: boolean,
  currentValue: T,
  onRestore?: (restored: Partial<T>) => void
) {
  const storageKey = `siteledger_draft:${draftKey}`;
  const [hasDraft, setHasDraft] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const restoredOnceRef = useRef(false);

  // Check if a draft exists on mount / when modal opens
  const checkAndRestoreDraft = useCallback((): Partial<T> | null => {
    if (typeof window === 'undefined' || FORBIDDEN_SENSITIVE_KEY_PATTERN.test(draftKey)) {
      return null;
    }
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (!raw) {
        setHasDraft(false);
        setDraftSavedAt(null);
        return null;
      }
      const parsed = JSON.parse(raw) as { savedAt?: string; data?: Partial<T> };
      if (!parsed || typeof parsed.data !== 'object' || !parsed.data) {
        return null;
      }
      setHasDraft(true);
      setDraftSavedAt(parsed.savedAt || null);
      if (onRestore) onRestore(parsed.data);
      return parsed.data;
    } catch {
      return null;
    }
  }, [draftKey, storageKey, onRestore]);

  useEffect(() => {
    if (!enabled) {
      restoredOnceRef.current = false;
      return;
    }
    if (!restoredOnceRef.current) {
      restoredOnceRef.current = true;
      checkAndRestoreDraft();
    }
  }, [enabled, checkAndRestoreDraft]);

  // Debounced draft save (only while form is open and active)
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || FORBIDDEN_SENSITIVE_KEY_PATTERN.test(draftKey)) {
      return;
    }
    const timer = setTimeout(() => {
      try {
        const sanitized = sanitizeDraftObject(currentValue);
        const hasAnyValue = Object.values(sanitized).some(
          (v) => typeof v === 'string' && v.trim().length > 0
        );
        if (!hasAnyValue) return;
        const savedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        window.sessionStorage.setItem(
          storageKey,
          JSON.stringify({ savedAt, data: sanitized })
        );
        setHasDraft(true);
        setDraftSavedAt(savedAt);
      } catch {
        // Ignore storage quota errors cleanly
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [enabled, draftKey, storageKey, currentValue]);

  const clearDraft = useCallback(() => {
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(storageKey);
      } catch {
        // ignore
      }
    }
    setHasDraft(false);
    setDraftSavedAt(null);
  }, [storageKey]);

  return {
    hasDraft,
    draftSavedAt,
    clearDraft,
    checkAndRestoreDraft,
  };
}
