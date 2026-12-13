import { useCallback, useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import { DUR, EASE, cssBezier } from '../../motion/tokens';

/** A mount-time fade keeps running to completion even when the resting composer hides it. */
export function fadeNewRow(el: HTMLElement | null) {
  if (el && !el.closest('[inert], .terminal-composer[data-collapsed]')) {
    el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: DUR.enter * 1000, easing: cssBezier(EASE.out) });
  }
}

export function fadePreBlock(el: HTMLElement | null) {
  if (!prefersReducedMotion()) fadeNewRow(el);
}

/** Items without timestamps arrive only after their owning row has mounted. */
export function usePreBlockArrival() {
  const mounted = useRef(false);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return useCallback((el: HTMLElement | null) => { if (mounted.current) fadeNewRow(el); }, []);
}
