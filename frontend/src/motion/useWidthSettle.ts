import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { DUR, EASE, cssBezier } from './tokens';

/**
 * Settles an element's width when `key` (a chip's label) changes: from the
 * width it had to the width its new content takes, over DUR.move on
 * EASE.drawer (a layout settle, MO-05), so what sits beside it slides. While
 * it runs `data-width-settling` is set, for text to clip rather than ellipsize.
 *
 * The end is measured once with `data-settle-measure` set, under which CSS leaves
 * out parts on their way out (`[data-leaving]`) and opens slots on their way
 * in (`[data-glyph-slot]`). Widths keep their fraction: a whole-pixel end
 * leaves a label short of its text, and it ellipsizes. A change mid-settle
 * starts from the width on screen. Under reduced motion the width changes at
 * once.
 */
export function useWidthSettle(ref: RefObject<HTMLElement | null>, key: string): void {
  const shown = useRef<number | null>(null);
  const settle = useRef<Animation | null>(null);
  const lastKey = useRef(key);

  // The width on screen, kept without reading layout on every render.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { shown.current = entry.borderBoxSize?.[0]?.inlineSize ?? null; });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  useLayoutEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    const el = ref.current;
    const from = shown.current;
    // A chip that was hidden (0 wide) appears at its width, not grown from nothing.
    if (!el || !from || typeof el.animate !== 'function') return;
    // Its cancel event arrives a task later; only the settle in charge may end `data-width-settling`.
    settle.current?.cancel();
    if (prefersReducedMotion()) return;
    el.dataset.settleMeasure = '';
    const to = el.getBoundingClientRect().width;
    delete el.dataset.settleMeasure;
    if (Math.abs(to - from) < 0.5) return;
    el.dataset.widthSettling = '';
    const run = el.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: DUR.move * 1000, easing: cssBezier(EASE.drawer) });
    settle.current = run;
    const end = () => {
      if (settle.current !== run) return;
      settle.current = null;
      delete el.dataset.widthSettling;
    };
    run.onfinish = end;
    run.oncancel = end;
  }, [ref, key]);

  useEffect(() => () => settle.current?.cancel(), []);
}
