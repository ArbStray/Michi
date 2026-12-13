import React from 'react';
import type { PageBlock, PageDto } from 'michi-shared';
import { prefersReducedMotion } from '../../../hooks/useReducedMotion';
import { DUR, EASE, cssBezier } from '../../../motion/tokens';
import { FRESH_MS } from '../../../motion/useFresh';

/**
 * How blocks that someone else writes into an open page arrive and leave: the
 * Pages Home recipe (motion.md MO-05 Staggers, transitions.md TR-29) and the
 * collapse the owner chose for blocks removed from an open page (TR-36,
 * decision 2026-11-30), kept in one place for every document that copies them
 * (TK-32).
 */

/** What the tracker reads of a page: its id, its blocks and who saved it last. */
export type RevealedPage = Pick<PageDto, 'id' | 'blocks'> & Partial<Pick<PageDto, 'updatedBy'>>;

export const REVEAL_MS = 200;
export const REVEAL_STAGGER_MS = 40;
/** Past this many blocks the rest rise together, so a long home is not still arriving a second later. */
export const REVEAL_STAGGER_CAP = 6;

/**
 * Which of a page's blocks are new arrivals: blocks someone else (the page
 * assistant, a conversation, Pages upkeep) writes while the page is on
 * screen. The blocks a page opens with (and any that come in while its own
 * copy loads and settles), and the ones the person adds themselves, here or
 * on another machine (the page's `updatedBy` is `user`), are simply there.
 * `others` says the same of a rewrite or a removal.
 */
export function blockRevealTracker(quietMs = FRESH_MS, graceMs = 600) {
  let state: { pageId: string; seen: Set<string>; quietUntil: number | null } | null = null;
  let editing = 0;
  let ownUntil = 0;
  // The page has settled on screen and what it shows now is someone else's.
  const settled = (page: RevealedPage, quietUntil: number, now: number) => now >= quietUntil && editing === 0 && now >= ownUntil && page.updatedBy !== 'user';
  return {
    /**
     * The ids among `ids` to reveal. The first look at a page (or at another
     * page) only learns its blocks. The quiet window starts at the first look
     * while the page's own copy is `live` (loaded, ready, not stale); nothing
     * is revealed before it ends, nor while the person's own edit is in flight
     * or just after.
     */
    claim(page: RevealedPage, ids: readonly string[], live: boolean, now = Date.now()): string[] {
      if (!state || state.pageId !== page.id) {
        state = { pageId: page.id, seen: new Set(page.blocks.map((block) => block.id)), quietUntil: live ? now + quietMs : null };
        return [];
      }
      const seen = state.seen;
      const fresh = ids.filter((id) => !seen.has(id));
      for (const id of fresh) seen.add(id);
      if (!live) return [];
      if (state.quietUntil === null) {
        state.quietUntil = now + quietMs;
        return [];
      }
      return settled(page, state.quietUntil, now) ? fresh : [];
    },
    /**
     * Whether a change the page shows now (a block rewritten, a block gone) is
     * someone else's: the page has been looked at, is live and quiet, no edit
     * of the person's is in flight or just over, and its last save was not theirs.
     */
    others(page: RevealedPage, live: boolean, now = Date.now()): boolean {
      return live && state !== null && state.pageId === page.id && state.quietUntil !== null && settled(page, state.quietUntil, now);
    },
    /** The person's own edit starts: blocks that appear until it ends, and a moment after, are theirs. Returns its end. */
    ownEdit() {
      editing += 1;
      let ended = false;
      return (now = Date.now()) => {
        if (ended) return;
        ended = true;
        editing -= 1;
        ownUntil = Math.max(ownUntil, now + graceMs);
      };
    },
  };
}

export type BlockReveal = {
  claim(ids: readonly string[]): string[];
  /** The place of the next revealed block in this commit, for the stagger. */
  next(): number;
  /** Whether what the page shows now came from someone else (blockRevealTracker.others). */
  others(): boolean;
  /** The person's own edit starts; call what it returns when the edit ends. */
  ownEdit(): (now?: number) => void;
};

/** Rises a block in place. Leaves no style behind: `fill: backwards` holds only the delay. */
export function riseIn(el: HTMLElement, order: number) {
  if (typeof el.animate !== 'function') return;
  // Reduced motion keeps the fade and drops the rise, as motion's own components do.
  const still = prefersReducedMotion();
  el.animate(
    still ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
    { duration: REVEAL_MS, delay: Math.min(order, REVEAL_STAGGER_CAP) * REVEAL_STAGGER_MS, easing: `cubic-bezier(${EASE.out.join(',')})`, fill: 'backwards' },
  );
}

/**
 * Collapses a block someone else removed from the open page: height, padding
 * and margins close over 160 ms on EASE.drawer while it fades over 100 ms, as
 * RevealList's rows do; the gap after it goes with it. Under reduced motion
 * only the fade plays and the room goes when the block does (MO-15). The
 * caller makes the block inert in the same commit (BlockFrame `leaving`) and
 * drops it when `finished` settles; `cancel` undoes the animation on a block
 * that came back.
 */
export function collapseOut(el: HTMLElement): { finished: Promise<void>; cancel(): void } {
  if (typeof el.animate !== 'function') return { finished: Promise.resolve(), cancel: () => {} };
  const still = prefersReducedMotion();
  const animations: Animation[] = [];
  if (!still) {
    const style = getComputedStyle(el);
    // Measured with its fraction: a whole-pixel start would jump on the first frame.
    const height = el.getBoundingClientRect().height;
    el.style.overflow = 'hidden';
    animations.push(el.animate(
      [
        { height: `${height}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom },
        { height: '0px', marginTop: '0px', marginBottom: 'calc(-1 * var(--doc-gap, 0px))', paddingTop: '0px', paddingBottom: '0px' },
      ],
      { duration: DUR.collapse * 1000, easing: cssBezier(EASE.drawer), fill: 'forwards' },
    ));
  }
  animations.push(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DUR.soft * 1000, easing: 'linear', fill: 'forwards' }));
  const finished = Promise.all(animations.map((animation) => animation.finished)).then(() => {}, () => {});
  return {
    finished,
    cancel: () => {
      for (const animation of animations) animation.cancel();
      el.style.overflow = '';
    },
  };
}

/** How long a rewritten block stays marked: the `.t-msg-flash` recipe's `--t-slow` (michiPage.css `data-rewrite-flash`). */
const REWRITE_FLASH_MS = DUR.slow * 1000;
/** The timer that ends each marked block's flash, so a newer flash restarts it and an older timer never cuts it short. */
const rewriteFlashes = new WeakMap<Element, { timer: number }>();

/**
 * Marks a block someone else rewrote in place while the page was open: the
 * in-view landing tint, there at once and decaying over `--t-slow` (MO-24);
 * reduced motion holds it still for as long (MO-15). A block already lit
 * starts again.
 */
export function flashRewritten(el: HTMLElement): void {
  const lit = rewriteFlashes.get(el);
  if (lit) {
    window.clearTimeout(lit.timer);
    el.removeAttribute('data-rewrite-flash');
    // A removed and re-added attribute in one frame does not restart the animation without a style flush.
    void el.offsetWidth;
  }
  el.setAttribute('data-rewrite-flash', '');
  const own = { timer: 0 };
  own.timer = window.setTimeout(() => {
    if (rewriteFlashes.get(el) !== own) return;
    rewriteFlashes.delete(el);
    el.removeAttribute('data-rewrite-flash');
  }, REWRITE_FLASH_MS);
  rewriteFlashes.set(el, own);
}

/**
 * The reveal of one page on screen: a tracker of its blocks, and a stagger
 * count shared by every document segment that draws part of it in one commit.
 * `live` is the page's own copy, loaded and current: before it, what arrives is
 * the page loading, not the Meta agent writing.
 */
export function useBlockReveal(page: RevealedPage | null, live: boolean): BlockReveal {
  const [tracker] = React.useState(() => blockRevealTracker());
  const pageRef = React.useRef(page);
  pageRef.current = page;
  const liveRef = React.useRef(live);
  liveRef.current = live;
  const reveal = React.useMemo<BlockReveal>(() => {
    let batch: { n: number } | null = null;
    return {
      claim: (ids) => (pageRef.current ? tracker.claim(pageRef.current, ids, liveRef.current) : []),
      // Every segment's layout effect in one commit runs in one task: the count starts again after it.
      next: () => {
        if (!batch) {
          batch = { n: 0 };
          queueMicrotask(() => { batch = null; });
        }
        return batch.n++;
      },
      others: () => (pageRef.current ? tracker.others(pageRef.current, liveRef.current) : false),
      ownEdit: tracker.ownEdit,
    };
  }, [tracker]);
  return reveal;
}

/**
 * The frames a document draws for its top-level blocks, by block id. Frames
 * are the list's own children; the pieces of an agent's Markdown sit inside
 * theirs.
 */
export function drawnBlockFrames(list: HTMLElement): Map<string, HTMLElement> {
  return new Map(Array.from(list.querySelectorAll<HTMLElement>(':scope > .michi-doc-block[data-block-id]')).map((el) => [el.dataset.blockId ?? '', el] as const));
}

/**
 * After a commit, so the blocks are drawn but not yet painted: claims the
 * blocks the list shows and raises the fresh ones in order. A block not drawn
 * yet is still counted as seen: it never rises in late.
 */
export function revealDrawn(frames: ReadonlyMap<string, HTMLElement>, blockIds: readonly string[], reveal: BlockReveal) {
  const fresh = reveal.claim(blockIds);
  for (const id of fresh) {
    const el = frames.get(id);
    if (el) riseIn(el, reveal.next());
  }
}

/** A block someone else removed, kept on screen while it collapses. */
export interface LeavingBlock<T extends { id: string } = PageBlock> {
  block: T;
  /** The id of the block it stood before, still on the page; null when it was last. */
  before: string | null;
}

/**
 * The blocks of `previous` that `current` no longer shows and the page no
 * longer has (not merely hidden from this view or moved to another segment),
 * each with the block it stood before.
 */
export function departedBlocks<T extends { id: string }>(previous: readonly T[], current: readonly { id: string }[], page: readonly { id: string }[]): LeavingBlock<T>[] {
  const shown = new Set(current.map((block) => block.id));
  const kept = new Set(page.map((block) => block.id));
  const gone: LeavingBlock<T>[] = [];
  for (let i = 0; i < previous.length; i += 1) {
    const block = previous[i];
    if (shown.has(block.id) || kept.has(block.id)) continue;
    const next = previous.slice(i + 1).find((candidate) => shown.has(candidate.id));
    gone.push({ block, before: next ? next.id : null });
  }
  return gone;
}

export type DrawnBlock<T extends { id: string }> = { block: T; index: number; leaving: false } | { block: T; index: -1; leaving: true };

/**
 * `current` in order, each with its place there, and the leaving blocks put
 * back where they stood. A leaving block that `current` shows again is left
 * out: it is simply there.
 */
export function withLeaving<T extends { id: string }>(current: readonly T[], leaving: readonly LeavingBlock<T>[]): DrawnBlock<T>[] {
  const shown = new Set(current.map((block) => block.id));
  const pending = leaving.filter((entry) => !shown.has(entry.block.id));
  const out: DrawnBlock<T>[] = [];
  const place = (before: string | null) => {
    for (const entry of pending) if (entry.before === before) out.push({ block: entry.block, index: -1, leaving: true });
  };
  current.forEach((block, index) => {
    place(block.id);
    out.push({ block, index, leaving: false });
  });
  place(null);
  // A leaving block whose anchor has gone too comes last.
  for (const entry of pending) if (entry.before !== null && !shown.has(entry.before)) out.push({ block: entry.block, index: -1, leaving: true });
  return out;
}
