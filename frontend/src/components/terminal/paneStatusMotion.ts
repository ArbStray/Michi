import { useLayoutEffect, useRef } from 'react';

/** Only the first appearance after a settled mount plays the pane notice fade. */
export function useFirstAppearance(visible: boolean): boolean {
  const committed = useRef({ seen: visible, visible, fade: false });
  const previous = committed.current;
  const fade = visible && (previous.visible ? previous.fade : !previous.seen);
  useLayoutEffect(() => {
    committed.current = { seen: previous.seen || visible, visible, fade };
  }, [previous.seen, visible, fade]);
  return fade;
}

const REPEAT_WINDOW_MS = 150;

/** A rapid reversal of drag feedback or a shortcut lands immediately (MO-02). */
export function usePaneVisibilityTransition(visible: boolean): boolean {
  const committed = useRef({ visible, at: -Infinity, animate: false });
  const previous = committed.current;
  const animate = previous.visible === visible ? previous.animate : performance.now() - previous.at >= REPEAT_WINDOW_MS;
  useLayoutEffect(() => {
    if (committed.current.visible !== visible) committed.current = { visible, at: performance.now(), animate };
  }, [visible, animate]);
  return animate;
}
