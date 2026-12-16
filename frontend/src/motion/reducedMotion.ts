import { useInsertionEffect, type CSSProperties } from 'react';
import { MotionGlobalConfig, useReducedMotionConfig } from 'motion/react';
import { prefersReducedMotion } from '../hooks/useReducedMotion';

/**
 * Reduced motion, by the OS setting or Settings › Reduce motion, means no
 * motion at all: every animation and transition lands in 0ms, fades included.
 * Three catch-alls carry it, one per way of animating:
 *
 *   CSS animations and transitions   index.css, "Reduce motion"
 *   motion (motion.dev)              useSkipAnimations, from MotionRoot
 *   element.animate (WAAPI)          stillWebAnimations
 *
 * `reducedMotion: 'always'` alone is not enough for motion: it drops
 * transforms and layout moves and still fades opacity and colour.
 */

/**
 * While `reduced`, motion skips every animation: components, `animate()` and
 * `useAnimate` put their last keyframe down at once. The switch is motion's
 * own global, so it also reaches `animate()` calls made outside React.
 */
export function useSkipAnimations(reduced: boolean): void {
  // An insertion effect: it runs before any child's layout effect or effect starts an animation.
  useInsertionEffect(() => {
    if (!reduced) return undefined;
    const before = MotionGlobalConfig.skipAnimations;
    MotionGlobalConfig.skipAnimations = true;
    return () => { MotionGlobalConfig.skipAnimations = before; };
  }, [reduced]);
}

const STILL_EXIT = { opacity: 0, transition: { duration: 0 } } as const;
const GONE: CSSProperties = { display: 'none' };

/** How a layer that swaps in place renders under reduced motion (useStillLayer). */
interface StillLayer { initial: false; exit: typeof STILL_EXIT; style: CSSProperties | undefined }

/**
 * For a layer that swaps in place inside AnimatePresence: the old one and the
 * new one share a spot. Skipped animations land a frame or two after the
 * commit, an exit before an entrance, so left alone the spot is empty for
 * those frames. Under reduced motion this gives the layer what makes the swap
 * one frame: it mounts as it will rest (`initial: false`) and, leaving, is out
 * of the layout in the commit that mounts its successor (`display: none`;
 * `visibility` would wait out the catch-all's 0.01ms transition). null with
 * motion on.
 *
 *   const still = useStillLayer(present);
 *   <motion.span initial={still ? false : FROM} animate={IN} exit={still ? still.exit : OUT} style={{ ...LAYER, ...still?.style }} />
 */
export function useStillLayer(present: boolean): StillLayer | null {
  const reduced = useReducedMotionConfig() === true;
  return reduced ? { initial: false, exit: STILL_EXIT, style: present ? undefined : GONE } : null;
}

/** A scripted animation's options with its time taken out: it ends on its last keyframe at once, once. */
export function stillAnimationOptions(options?: number | KeyframeAnimationOptions): KeyframeAnimationOptions {
  const timing = typeof options === 'object' ? options : {};
  return { ...timing, duration: 0, delay: 0, endDelay: 0, iterations: 1 };
}

/** An animation driven by a scroll or view timeline follows the scroll position, not the clock. */
function scrollDriven(options?: number | KeyframeAnimationOptions): boolean {
  if (typeof options !== 'object' || !options.timeline) return false;
  return typeof DocumentTimeline === 'undefined' || !(options.timeline instanceof DocumentTimeline);
}

let installed = false;

/**
 * Makes `element.animate` obey reduced motion everywhere: while it is on, a
 * call runs with stillAnimationOptions whatever it asked for, so a call site
 * with no reduced branch of its own cannot move or fade anything. `finished`
 * and `onfinish` still fire, and a `fill` still holds. Installed once, by the
 * module that mounts the app's motion (MotionRoot).
 */
export function stillWebAnimations(): void {
  if (installed || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return;
  installed = true;
  const animate = Element.prototype.animate;
  Element.prototype.animate = function animateUnlessReduced(this: Element, keyframes, options) {
    if (!prefersReducedMotion() || scrollDriven(options)) return animate.call(this, keyframes, options);
    return animate.call(this, keyframes, stillAnimationOptions(options));
  };
}
