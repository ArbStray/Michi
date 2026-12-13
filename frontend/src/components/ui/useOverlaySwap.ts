import { useLayoutEffect, useRef } from 'react';
import { lastInputWasKeyboard } from '../../lib/inputModality';

/** Two changes this close together land in one frame (MO-02). */
const RAPID_UPDATE_MS = 150;

export function useOverlaySwap(key: string | number) {
  const last = useRef({ key, at: -Infinity, animate: false, generation: 0, move: 0 });
  let swap = last.current;
  if (swap.key !== key) {
    const at = performance.now();
    const animate = !lastInputWasKeyboard() && at - swap.at >= RAPID_UPDATE_MS;
    swap = { key, at, animate, generation: swap.generation + Number(!animate), move: swap.move + Number(animate) };
  }
  useLayoutEffect(() => { last.current = swap; }, [swap]);
  return swap;
}
