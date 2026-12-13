import { prefersReducedMotion } from '../../hooks/useReducedMotion';
import type { ProjectEdge } from '../../state/chatTypes';
import { PANE_EASE } from './paneMotion';
import { isBranchEdge } from '../../state/tree';
import { FRESH_MS } from '../../motion/useFresh';
import { DUR, EASE } from '../../motion/tokens';

/**
 * How a new branch arrives on a phone, which shows one pane at a time.
 *
 * Opening one pushes it in over its parent, so the parent is still there to
 * go back to. Starting one in the background leaves the screen as it was, so
 * a chip carries it from the tap to the pane switcher, where it now lives.
 * Reopening an existing pane stays instant: that is ordinary navigation.
 */

const PUSH_MS = 280;
const REDUCED_PUSH_MS = 150;
const PARENT_DRIFT = '24%';
const PARENT_DIM = 0.72;
const FLIGHT_MS = 360;
const FLIGHT_EASE = `cubic-bezier(${EASE.inOut.join(', ')})`;
const PULSE_MS = 420;
const RING_MS = 520;

export interface BranchFlightOrigin { x: number; y: number }

/** An edge made within FRESH_MS: long enough for the commit that adds it; hydrated edges are older. */
export function isFreshBranch(edges: readonly ProjectEdge[] | undefined, nodeId: string, now = Date.now()): boolean {
  return !!edges?.some(edge => edge.target === nodeId && isBranchEdge(edge)
    && edge.createdAt !== undefined && now - edge.createdAt < FRESH_MS);
}

export function branchMotionAllowed(): boolean {
  return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
}

export function branchMotionReduced(): boolean {
  return prefersReducedMotion();
}

/**
 * Runs after the strip has scrolled to `incoming`, so `outgoing` is off screen
 * and hidden. Its animation holds it visible and in view until it is covered;
 * finishing or cancelling hands visibility and position back to React.
 */
export function playBranchPush(incoming: HTMLElement, outgoing: HTMLElement, title: Element | null | undefined, previousTitle?: string): () => void {
  if (!branchMotionAllowed()) return () => {};
  const distance = incoming.offsetLeft - outgoing.offsetLeft;
  if (branchMotionReduced()) {
    const hold = { transform: `translateX(${distance}px)`, visibility: 'visible' };
    const parent = outgoing.animate([hold, hold], { duration: REDUCED_PUSH_MS });
    const fade = incoming.animate([{ opacity: 0, zIndex: 1 }, { opacity: 1, zIndex: 1 }], { duration: REDUCED_PUSH_MS, easing: 'ease' });
    return () => { fade.cancel(); parent.cancel(); };
  }
  const timing = { duration: PUSH_MS, easing: PANE_EASE };
  const shadow = 'var(--term-float-shadow)';
  const running = [
    incoming.animate([
      { transform: 'translateX(100%)', boxShadow: shadow, zIndex: 1 },
      { transform: 'translateX(0)', boxShadow: shadow, zIndex: 1 },
    ], timing),
    outgoing.animate([
      { transform: `translateX(${distance}px)`, opacity: 1, visibility: 'visible' },
      { transform: `translateX(calc(${distance}px - ${PARENT_DRIFT}))`, opacity: PARENT_DIM, visibility: 'visible' },
    ], timing),
  ];
  let ghost: HTMLElement | undefined;
  if (title instanceof HTMLElement && previousTitle) {
    const rect = title.getBoundingClientRect();
    ghost = title.cloneNode(false) as HTMLElement;
    ghost.textContent = previousTitle;
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, { position: 'fixed', top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, pointerEvents: 'none' });
    title.after(ghost);
    const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DUR.dismiss * 1000, easing: 'linear' });
    fade.onfinish = () => ghost?.remove();
    running.push(fade);
  }
  if (title) {
    running.push(title.animate([
      { transform: 'translateX(16px)', opacity: 1 },
      { transform: 'translateX(0)', opacity: 1 },
    ], timing));
  }
  return () => { ghost?.remove(); for (const animation of running) animation.cancel(); };
}

/** The switcher acknowledging what just landed in it. */
export function pulseBranchTarget(target: HTMLElement): void {
  if (!branchMotionAllowed()) return;
  const accent = 'var(--term-accent)';
  if (branchMotionReduced()) {
    target.animate([{ color: accent }, { color: accent }], { duration: PULSE_MS });
    return;
  }
  // Swells, overshoots back and settles; the accent holds until it has settled.
  target.animate([
    { transform: 'scale(1)', easing: 'ease-out' },
    { transform: 'scale(1.4)', color: accent, offset: 0.3, easing: 'ease-in-out' },
    { transform: 'scale(0.92)', color: accent, offset: 0.65, easing: 'ease-out' },
    { transform: 'scale(1)' },
  ], { duration: PULSE_MS });
  // The ring (mobile.css) carries the landing past the button's own bounds.
  target.animate([
    { transform: 'scale(0.7)', opacity: 0.8 },
    { transform: 'scale(1.7)', opacity: 0 },
  ], { duration: RING_MS, easing: 'ease-out', pseudoElement: '::after' });
}

export function playBranchFlight(chip: HTMLElement, target: HTMLElement, from: BranchFlightOrigin, onDone: () => void): () => void {
  const box = target.getBoundingClientRect();
  const to = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const place = ({ x, y }: BranchFlightOrigin, scale: number) => `translate(${x}px, ${y}px) scale(${scale})`;
  const flight = chip.animate([
    { transform: place(from, 0.8), opacity: 0, easing: 'ease-out' },
    { transform: place(from, 1), opacity: 1, offset: 0.2, easing: FLIGHT_EASE },
    { transform: place(to, 0.5), opacity: 0.85 },
  ], { duration: FLIGHT_MS, fill: 'both' });
  flight.onfinish = () => { pulseBranchTarget(target); onDone(); };
  return () => { flight.onfinish = null; flight.cancel(); };
}
