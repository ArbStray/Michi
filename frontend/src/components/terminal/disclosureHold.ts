import { EASE, LINE_MOTION, cssBezier } from '../../motion/tokens';

const DISCLOSURE_RELEASE = { duration: LINE_MOTION.drawerClose * 1000, easing: cssBezier(EASE.drawer) };

/**
 * The box's content height with the hold still on: the bottom of its last
 * child in flow, from layout offsets, so the followers a drawer slides
 * (transforms) count where they will land.
 */
function naturalHeight(box: HTMLElement): number {
  const base = box.offsetTop;
  for (let child = box.lastElementChild; child; child = child.previousElementSibling) {
    if (!(child instanceof HTMLElement) || child.offsetParent === null) continue;
    const style = getComputedStyle(child);
    if (style.position === 'absolute' || style.position === 'fixed') continue;
    const top = child.offsetParent === box ? child.offsetTop : child.offsetTop - base;
    return top + child.offsetHeight + (parseFloat(style.marginBottom) || 0) + (parseFloat(getComputedStyle(box).paddingBottom) || 0);
  }
  return 0;
}

/** Capture the old height before the click and resolve its destination after React commits. */
export function holdForDisclosure(box: HTMLElement, unshownRoom: number, onClose: () => void): () => void {
  const held = box.offsetHeight;
  const from = { minHeight: `${held}px` };
  // Start on the same document timeline as the drawer's slide and its followers.
  const hold = box.animate([from, from], DISCLOSURE_RELEASE);
  const frame = requestAnimationFrame(() => {
    const natural = naturalHeight(box);
    const room = Math.max(0, held - natural - unshownRoom);
    if (!room) {
      hold.cancel();
      return;
    }
    // Release only the space the click removed. A body tweening its own height,
    // or a reply growing during the close, keeps contributing its live height.
    (hold.effect as KeyframeEffect).setKeyframes([
      { paddingBottom: `${room}px`, composite: 'add' },
      { paddingBottom: '0px', composite: 'add' },
    ]);
    hold.onfinish = onClose;
  });
  return () => {
    cancelAnimationFrame(frame);
    hold.onfinish = null;
    hold.cancel();
  };
}
