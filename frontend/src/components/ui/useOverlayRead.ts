import { useLayoutEffect, useRef } from 'react';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import { useElapsed } from './Loading';

/** Fade a result only if this read actually committed its waiting line. */
export function useOverlayRead(waiting: boolean, key?: unknown) {
  const showLabel = useElapsed(waiting ? SPINNER_DELAY_MS : null, key);
  const visibleWait = useRef<{ key: unknown } | null>(null);
  useLayoutEffect(() => {
    if (waiting) visibleWait.current = showLabel ? { key } : null;
    else if (visibleWait.current && !Object.is(visibleWait.current.key, key)) visibleWait.current = null;
  }, [waiting, key, showLabel]);
  return { showLabel, arrived: !waiting && visibleWait.current !== null && Object.is(visibleWait.current.key, key) };
}
