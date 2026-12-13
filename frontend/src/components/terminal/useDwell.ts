import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export const LABEL_DWELL_MS = 400;

/** Holds a value whose key changed until the previous one has shown for `ms`. */
export function useDwell<T>(value: T, key: string, ms: number, enabled: boolean): T {
  const [shown, setShown] = useState(() => ({ key, at: Date.now() }));
  const lastValue = useRef(value);
  const now = Date.now();
  const switchNow = shown.key !== key && (!enabled || now - shown.at >= ms);
  if (switchNow) setShown({ key, at: now });
  useEffect(() => {
    if (shown.key === key || !enabled) return undefined;
    const id = window.setTimeout(() => setShown({ key, at: Date.now() }), Math.max(0, shown.at + ms - Date.now()));
    return () => window.clearTimeout(id);
  }, [key, enabled, ms, shown.key, shown.at]);
  const displayed = shown.key === key || switchNow ? value : lastValue.current;
  useLayoutEffect(() => { lastValue.current = displayed; }, [displayed]);
  return displayed;
}
