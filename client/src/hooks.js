import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { useToast } from './components/feedback.jsx';

/** Loads `path` on mount (and whenever it changes). Call `reload()` after making changes. Pass null to skip. */
export function useApi(path) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(path) });

  const reload = useCallback(async () => {
    if (!path) return;
    setState((s) => ({ ...s, loading: true }));
    try {
      setState({ data: await api(path), error: null, loading: false });
    } catch (err) {
      setState({ data: null, error: err.message, loading: false });
    }
  }, [path]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { ...state, reload };
}

/** Wraps an async action: tracks `busy` and reports success or failure with a toast. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (action, successText) => {
      setBusy(true);
      try {
        const result = await action();
        if (successText) toast.success(successText);
        return result ?? true;
      } catch (err) {
        toast.error(err.message);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );

  return { busy, run };
}

/** Client-side sorting for tables. Use with <SortHeader>. */
export function useSort(rows, initialKey, initialDirection = 'asc') {
  const [sort, setSort] = useState({ key: initialKey, direction: initialDirection });

  const sorted = useMemo(() => {
    if (!rows || !sort.key) return rows ?? [];
    const factor = sort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })) * factor;
    });
  }, [rows, sort]);

  const toggle = (key) =>
    setSort((s) => ({ key, direction: s.key === key && s.direction === 'asc' ? 'desc' : 'asc' }));

  return { sorted, sort, toggle };
}

/** Asks the browser to warn before leaving the page while there are unsaved changes. */
export function useUnsavedWarning(dirty) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}
