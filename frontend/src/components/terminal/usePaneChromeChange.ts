import { useLayoutEffect, useRef } from 'react';

// MO-02's dwell between two updates to the same piece of chrome.
const REPEAT_DWELL_MS = 150;

/** Remount a swap settled when its preceding transition has barely begun. */
export function usePaneChromeChange(phase: string) {
  const previous = useRef({ phase, at: -Infinity, key: 0, instant: false });
  let next = previous.current;
  if (phase !== next.phase) {
    const at = performance.now();
    const instant = at - next.at < REPEAT_DWELL_MS;
    next = { phase, at, key: next.key + Number(instant), instant };
  }
  useLayoutEffect(() => { previous.current = next; }, [next]);
  return next;
}
