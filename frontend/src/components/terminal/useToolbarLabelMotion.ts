import { useLayoutEffect, useRef } from 'react';
import { lastInputWasKeyboard } from '../../lib/inputModality';
import { useWidthSettle } from '../../motion/useWidthSettle';

const RAPID_CHOICE_MS = 150;

/** Start a fresh, settled label for a keyboard choice or a second choice in quick succession. */
export function useToolbarLabelMotion(label: string, busy = false) {
  const ref = useRef<HTMLButtonElement>(null);
  const change = useRef({ label, at: -Infinity, settle: 0, settledLayer: 0 });
  if (change.current.label !== label) {
    const at = performance.now();
    const instant = lastInputWasKeyboard() || at - change.current.at < RAPID_CHOICE_MS;
    change.current = { label, at, settle: change.current.settle + Number(!instant),
      settledLayer: change.current.settledLayer + Number(instant) };
  }
  const { settle, settledLayer } = change.current;
  useWidthSettle(ref, `${settle}:${busy}`);
  useLayoutEffect(() => {
    const chip = ref.current;
    if (chip?.hasAttribute('data-width-settling')) {
      for (const animation of chip.getAnimations()) {
        if ((animation.effect as KeyframeEffect)?.getKeyframes().some(frame => 'width' in frame)) animation.cancel();
      }
    }
  }, [settledLayer]);
  return { ref, settledLayer };
}
