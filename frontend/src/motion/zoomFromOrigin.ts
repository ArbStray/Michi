import { MotionGlobalConfig } from 'motion/react';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { cssBezier, DUR, EASE } from './tokens';

/**
 * A viewer that shows an in-flow thing larger (a transcript image, a diagram,
 * a table) grows out of that thing and shrinks back into it, instead of
 * fading in at the centre (motion.md MO-10, transitions.md TR-01). The thing
 * itself is hidden while the viewer shows it, so there is only ever one.
 *
 * Everything here runs on the compositor: `transform` and `clip-path` only.
 */

/** Milliseconds, from the motion tokens. */
export const ZOOM = {
  /** The image or panel travelling out. */
  open: DUR.expand * 1000,
  /** And back, shorter (MO-06). */
  close: DUR.move * 1000,
  backdropIn: DUR.enter * 1000,
  /** The backdrop clears before the travel back ends. */
  backdropOut: DUR.scrimExit * 1000,
  /** Title bar, toolbar and info exist only in the viewer: they fade in once the travel is half done. */
  chromeIn: DUR.brief * 1000,
  chromeDelay: DUR.expand * 500,
  chromeOut: DUR.dismiss * 1000,
  ease: cssBezier(EASE.drawer),
  fade: cssBezier(EASE.out),
} as const;

export interface Box { left: number; top: number; width: number; height: number }

/** Whether this browser and these settings play a zoom at all. */
export function canZoom(): boolean {
  return typeof Element !== 'undefined'
    && typeof Element.prototype.animate === 'function'
    && !MotionGlobalConfig.skipAnimations
    && !prefersReducedMotion();
}

/**
 * The box a zoom starts from or returns to: the element is in the document,
 * has a size, and shows at least part of itself in the window. Anything else
 * (deleted, scrolled away, a hidden pane) gets the plain fade.
 */
export function originBox(el: Element | null | undefined): DOMRect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) return null;
  return r;
}

/** The transform-origin moveFrom and coverFrom assume; an <svg> needs it said. */
export const CENTRE = '50% 50%';

const px = (n: number) => `${Math.round(n * 100) / 100}px`;

/**
 * Draws an element resting at `to` over `from`, cropped the way
 * `object-fit: cover` crops a thumbnail (an exact fit when the shapes match).
 * For an element whose transform-origin is its centre.
 */
export function coverFrom(from: Box, to: Box, radius: number): { transform: string; clipPath: string } {
  const s = Math.max(from.width / to.width, from.height / to.height);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  // clip-path is drawn before the transform: in the element's own pixels.
  const ix = Math.max(0, (to.width - from.width / s) / 2);
  const iy = Math.max(0, (to.height - from.height / s) / 2);
  return {
    transform: `translate(${px(dx)}, ${px(dy)}) scale(${Math.round(s * 10000) / 10000})`,
    clipPath: `inset(${px(iy)} ${px(ix)} ${px(iy)} ${px(ix)} round ${px(radius / s)})`,
  };
}

/**
 * Moves an element resting at `to` onto `from`: by its top-left corner, and
 * scaled by width when `scale` (the same drawing at another size). For an
 * element whose transform-origin is its centre: keyframes carry CENTRE.
 */
export function moveFrom(from: Box, to: Box, scale: boolean): string {
  const s = scale ? from.width / to.width : 1;
  // With the origin at the centre, scaling about it shifts the corner by (1 - s) / 2 of the size.
  const dx = from.left - to.left - (to.width * (1 - s)) / 2;
  const dy = from.top - to.top - (to.height * (1 - s)) / 2;
  return `translate(${px(dx)}, ${px(dy)}) scale(${Math.round(s * 10000) / 10000})`;
}

/**
 * Draws a panel resting at `panel` as the box `frame`: moved so its corner is
 * the frame's and clipped to the frame's size (to its own, where the frame is
 * larger). `shift` is the move, for what travels inside the panel.
 */
export function panelFrom(panel: Box, frame: Box, radius: number): { transform: string; clipPath: string; shift: { x: number; y: number } } {
  const x = frame.left - panel.left;
  const y = frame.top - panel.top;
  const right = Math.max(0, panel.width - frame.width);
  const bottom = Math.max(0, panel.height - frame.height);
  return {
    transform: `translate(${px(x)}, ${px(y)})`,
    clipPath: `inset(0px ${px(right)} ${px(bottom)} 0px round ${px(radius)})`,
    shift: { x, y },
  };
}

/** A box moved by `shift`. */
export const shifted = (box: Box, shift: { x: number; y: number }): Box => ({ left: box.left + shift.x, top: box.top + shift.y, width: box.width, height: box.height });

/** A clip at rest, written so it interpolates with the ones above. */
export const openClip = (radius: number) => `inset(0px 0px 0px 0px round ${px(radius)})`;

/** The element's top-left corner radius in px (0 when it has none). */
export function radiusOf(el: Element): number {
  return parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
}

/** Anything with inline style: an HTML element or an <svg>. */
type Styled = HTMLElement | SVGElement;

const holds = new WeakMap<Styled, number>();

/**
 * Hides the thing a viewer is showing until `release` runs. Counted, so a
 * reopen during the way back keeps it hidden until the last viewer lets go.
 */
export function holdOrigin(el: Styled): () => void {
  const count = holds.get(el) ?? 0;
  if (count === 0) el.style.visibility = 'hidden';
  holds.set(el, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(el) ?? 1) - 1;
    if (left > 0) { holds.set(el, left); return; }
    holds.delete(el);
    el.style.visibility = '';
  };
}

/** Runs `done` once, when the animation ends or is cancelled, or after `ms` if a hidden window never ends it. */
export function whenDone(animation: Animation, ms: number, done: () => void) {
  let ran = false;
  const once = () => { if (!ran) { ran = true; done(); } };
  animation.finished.then(once, once);
  window.setTimeout(once, ms + 250);
}
