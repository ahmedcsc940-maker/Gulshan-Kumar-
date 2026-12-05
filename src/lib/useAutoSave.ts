import { useCallback, useEffect, useRef, useState } from 'react';

export type FieldAutoSaveState = 'idle' | 'saving' | 'saved' | 'error';

export function useAutoSave<T>(
  saveFn: (payload: T) => Promise<void>,
  debounceMs = 400
) {
  const [state, setState] = useState<FieldAutoSaveState>('idle');
  const [error, setError] = useState<string>('');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPayloadRef = useRef<T | null>(null);
  const saveFnRef = useRef(saveFn);
  saveFnRef.current = saveFn;

  const execute = useCallback(async (payload: T) => {
    setState('saving');
    setError('');
    try {
      await saveFnRef.current(payload);
      setState('saved');
      setLastSavedAt(new Date().toISOString());
    } catch (err: unknown) {
      setState('error');
      setError(err instanceof Error ? err.message : 'Auto-save failed');
    }
  }, []);

  const schedule = useCallback(
    (payload: T, immediate = false) => {
      latestPayloadRef.current = payload;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (immediate) {
        void execute(payload);
        return;
      }
      setState('saving');
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (latestPayloadRef.current !== null) {
          const toSave = latestPayloadRef.current;
          latestPayloadRef.current = null;
          void execute(toSave);
        }
      }, debounceMs);
    },
    [debounceMs, execute]
  );

  const cancel = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    latestPayloadRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { state, error, lastSavedAt, schedule, cancel };
}
