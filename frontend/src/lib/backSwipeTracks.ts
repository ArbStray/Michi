import type { BackSwipePanel } from './backStack';
import { SWIPE_COMMIT_FRACTION, type SwipeTrack } from '../hooks/useEdgeSwipe';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { BACK_SWIPE_CHEVRON_MARKUP } from '../components/terminal/icons';
import { DUR, EASE } from '../motion/tokens';
import './backSwipe.css';

/**
 * What a back swipe shows while the finger is down: the layer itself
 * following the finger (a drawer, the page), or an arrow at the edge for
 * layers that do not slide sideways (a modal, a sheet, a menu, a step back
 * inside a drawer). Both settle back if the swipe is released short.
 */

export const SETTLE_MS = 200;
export const SLIDE_MS = DUR.enter * 1000;
export const EASE_OUT_CSS = `cubic-bezier(${EASE.out.join(', ')})`;
/** The arrow's whole swipe: it arms at SWIPE_COMMIT_FRACTION of this (49px). */
const ARROW_DISTANCE = 140;
const ARROW_SIZE = 40;

/** Keep the released viewport in its shell so theme and layout selectors still apply. */
function copyViewport(panel: HTMLElement, travel: number) {
  const viewport = panel.getBoundingClientRect();
  const scrollers: { copy: Element; left: number; top: number }[] = [];
  function copyNode(source: Node): Node {
    if (!(source instanceof Element)) return source.cloneNode(false);
    // display:contents can have visible children despite having no box itself.
    if (getComputedStyle(source).display === 'none') return document.createComment('');
    const rect = source.getBoundingClientRect();
    // Preserve off-screen rows' space without copying their transcript or starting embedded documents.
    if ((rect.height && (rect.bottom <= viewport.top || rect.top >= viewport.bottom || rect.right <= viewport.left || rect.left >= viewport.right)) || source.matches('iframe, video, object, embed, script')) {
      const spacer = document.createElement('div');
      Object.assign(spacer.style, { height: `${rect.height}px`, width: `${rect.width}px`, flexShrink: '0', margin: getComputedStyle(source).margin });
      return spacer;
    }
    const copy = source.cloneNode(false) as Element;
    copy.removeAttribute('id');
    copy.removeAttribute('autofocus');
    if (source.scrollTop || source.scrollLeft) scrollers.push({ copy, top: source.scrollTop, left: source.scrollLeft });
    for (const child of source.childNodes) copy.append(copyNode(child));
    return copy;
  }
  const copy = copyNode(panel) as HTMLElement;
  copy.setAttribute('inert', '');
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, { position: 'fixed', top: `${viewport.top}px`, left: `${viewport.left - travel}px`,
    width: `${viewport.width}px`, height: `${viewport.height}px`, overflow: 'hidden', pointerEvents: 'none', zIndex: '1' });
  panel.after(copy);
  for (const { copy, left, top } of scrollers) { copy.scrollTop = top; copy.scrollLeft = left; }
  return copy;
}

/** The element follows the finger; see BackSwipePanel for how a commit leaves. */
export function panelTrack(swipe: BackSwipePanel, back: () => void): SwipeTrack | null {
  const el = swipe.panel();
  if (!el) return null;
  const width = el.getBoundingClientRect().width || window.innerWidth;
  const before = { transform: el.style.transform, transition: el.style.transition };
  const restore = () => {
    el.style.transform = before.transform;
    el.style.transition = before.transition;
    delete el.dataset.backSwipe;
  };
  let releasedAt = 0;
  el.style.transition = 'none';
  // Its leading edge casts a shadow over what it uncovers (backSwipe.css).
  el.dataset.backSwipe = '';
  return {
    distance: width,
    move: (travel) => { releasedAt = Math.min(travel, width); el.style.transform = `translateX(${releasedAt}px)`; },
    commit: () => {
      if (swipe.exit === 'owner' || prefersReducedMotion()) {
        // The owner closes in this task's render; with the inline transform
        // gone, its own transition carries the panel on from the finger.
        back();
        restore();
        return;
      }
      const copy = typeof el.animate === 'function' ? copyViewport(el, releasedAt) : null;
      restore();
      back();
      if (copy) {
        const slide = copy.animate([{ transform: `translateX(${releasedAt}px)` }, { transform: `translateX(${width}px)` }],
          { duration: SLIDE_MS, easing: EASE_OUT_CSS });
        slide.onfinish = slide.oncancel = () => copy.remove();
      }
    },
    cancel: () => {
      if (prefersReducedMotion()) { restore(); return; }
      el.style.transition = `transform ${SETTLE_MS}ms ${EASE_OUT_CSS}`;
      el.style.transform = before.transform;
      window.setTimeout(restore, SETTLE_MS);
    },
  };
}

/** An arrow comes out of the left edge at the finger's height and arms once the swipe would go back. */
export function arrowTrack(back: () => void, y: number): SwipeTrack {
  const host = document.querySelector('.terminal-shell') ?? document.body;
  const el = document.createElement('div');
  el.className = 'back-swipe-arrow';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = BACK_SWIPE_CHEVRON_MARKUP;
  el.style.top = `${Math.max(8, Math.min(window.innerHeight - ARROW_SIZE - 8, y - ARROW_SIZE / 2))}px`;
  host.appendChild(el);
  const leave = (state: 'done' | 'cancelled') => {
    el.dataset.state = state;
    window.setTimeout(() => el.remove(), prefersReducedMotion() ? 0 : SETTLE_MS);
  };
  return {
    distance: ARROW_DISTANCE,
    move: (travel) => {
      // Out from behind the edge, then slower: it stops short of the content.
      const x = -ARROW_SIZE + Math.min(travel, 64) + Math.max(0, Math.min(travel - 64, 96)) * 0.25;
      el.style.transform = `translateX(${x}px)`;
      el.style.opacity = String(Math.min(1, travel / 24));
      el.dataset.armed = String(travel >= ARROW_DISTANCE * SWIPE_COMMIT_FRACTION);
    },
    commit: () => {
      back();
      leave('done');
    },
    cancel: () => leave('cancelled'),
  };
}
