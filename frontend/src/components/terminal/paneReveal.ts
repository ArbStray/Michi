import { PANE_EASE } from './paneMotion';

/**
 * Scroll the strip to `target` over `duration` on the pane curve, on a clock
 * of its own. `onScroll` gets each offset written (the top bar's captions
 * mirror it). A pointer, wheel or touch on the strip leaves the scroll where
 * it is. `onEnd` runs once, when it arrives or is stopped. Returns what
 * stops it.
 */
export function scrollStripTo(
  strip: HTMLElement, target: number, duration: number, onScroll: (left: number) => void, onEnd?: () => void,
): () => void {
  const start = strip.scrollLeft;
  if (typeof strip.animate !== 'function') {
    strip.scrollTo({ left: target, behavior: 'instant' });
    onScroll(strip.scrollLeft);
    onEnd?.();
    return () => {};
  }
  if (Math.abs(target - start) < 0.5) {
    onScroll(start);
    onEnd?.();
    return () => {};
  }
  // Nothing to draw: the animation is the clock its progress is read from.
  const clock = strip.animate([], { duration, easing: PANE_EASE });
  let frame = 0;
  let stopped = false;
  const write = (progress: number) => {
    strip.scrollLeft = start + (target - start) * progress;
    onScroll(strip.scrollLeft);
  };
  const listening = new AbortController();
  const release = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    listening.abort();
    onEnd?.();
  };
  const finish = () => {
    write(1);
    release();
  };
  const tick = () => {
    if (stopped) return;
    const progress = clock.effect?.getComputedTiming().progress;
    if (progress != null) write(progress);
    frame = requestAnimationFrame(tick);
  };
  const { signal } = listening;
  clock.addEventListener('finish', finish, { signal });
  clock.addEventListener('cancel', release, { signal });
  strip.addEventListener('pointerdown', release, { passive: true, signal });
  strip.addEventListener('wheel', release, { passive: true, signal });
  strip.addEventListener('touchstart', release, { passive: true, signal });
  frame = requestAnimationFrame(tick);
  return () => { release(); clock.cancel(); };
}
