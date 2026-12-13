import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { DUR, EASE, cssBezier } from './tokens';

/**
 * useWidthSettle's twin for height: settles an element's height when `key`
 * (the card's head) changes, from the height it had to the height its new
 * content takes, over DUR.move on EASE.drawer (a layout settle, MO-05).
 * While it runs `data-height-settling` is set, under which the element clips
 * (index.css), so content already at its new place is revealed by the edge.
 *
 * The end is measured once with `data-settle-measure` set, under which CSS
 * leaves out parts on their way out (`[data-leaving]`). Heights keep their
 * fraction. A change mid-settle starts from the height on screen. Only the
 * settle in charge ends its own clip: a cancelled one's event arrives a task
 * later. Under reduced motion the height changes at once.
 */
export function useHeightSettle(ref: RefObject<HTMLElement | null>, key: string): void {
  const shown = useRef<number | null>(null);
  const settle = useRef<Animation | null>(null);
  const lastKey = useRef(key);

  // The height on screen, kept without reading layout on every render.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { shown.current = entry.borderBoxSize?.[0]?.blockSize ?? null; });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  useLayoutEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    const el = ref.current;
    const from = shown.current;
    // An element that was not shown yet (0 tall) appears at its height, not grown from nothing.
    if (!el || !from || typeof el.animate !== 'function') return;
    settle.current?.cancel();
    if (prefersReducedMotion()) return;
    el.dataset.settleMeasure = '';
    const to = el.getBoundingClientRect().height;
    delete el.dataset.settleMeasure;
    if (Math.abs(to - from) < 0.5) return;
    el.dataset.heightSettling = '';
    const run = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: DUR.move * 1000, easing: cssBezier(EASE.drawer) });
    settle.current = run;
    const end = () => {
      if (settle.current !== run) return;
      settle.current = null;
      delete el.dataset.heightSettling;
    };
    run.onfinish = end;
    run.oncancel = end;
  }, [ref, key]);

  useEffect(() => () => settle.current?.cancel(), []);
}
