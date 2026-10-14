/** Data hooks. */
import { useCallback, useEffect, useRef, useState } from 'react';

/** Poll interval for live data (ms). */
export const POLL_MS = 5000;

/**
 * Run `fetcher` now and every `intervalMs`. Returns { data, error, reload }.
 * Pauses while the browser tab is hidden. `reload()` refreshes immediately
 * (call it after a write so the UI doesn't wait for the next poll).
 */
export function usePolling(fetcher, intervalMs = POLL_MS, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const reload = useCallback(async () => {
    try {
      setData(await fetcherRef.current());
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    reload();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, intervalMs);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  return { data, error, reload };
}

/** Wrap an async action with busy / error / result state for buttons and forms. */
export function useAction(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const run = useCallback(
    async (...args) => {
      setBusy(true);
      setError(null);
      try {
        const value = await fn(...args);
        setResult(value);
        return value;
      } catch (err) {
        setError(err);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );
  return { run, busy, error, result, reset: () => (setError(null), setResult(null)) };
}
