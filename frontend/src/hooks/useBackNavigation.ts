import { useCallback, useEffect } from 'react';
import { backTarget, hasBackLayer, modalOpen, subscribeBackLayers } from '../lib/backStack';
import { arrowTrack, panelTrack } from '../lib/backSwipeTracks';
import { useSwipeTrack, type SwipeStart, type SwipeTrack } from './useEdgeSwipe';

/**
 * The back swipe: right from the left screen edge, it steps back the top of
 * the back stack (lib/backStack.ts) with the finger. With nothing to go
 * back to, the swipe is `root`'s (the shell opens its drawer); a modal that
 * cannot be dismissed keeps it from both.
 */
export function useBackSwipe(enabled: boolean, root?: (start: SwipeStart) => SwipeTrack | null): void {
  const begin = useCallback((start: SwipeStart): SwipeTrack | null => {
    const target = backTarget();
    if (!target) return modalOpen() ? null : root?.(start) ?? null;
    if (target.kind === 'escape') return arrowTrack(target.back, start.y);
    const { swipe } = target.layer;
    if (swipe === false) return null;
    return swipe ? panelTrack(swipe, target.back) : arrowTrack(target.back, start.y);
  }, [root]);
  useSwipeTrack(enabled, 1, 'edge', begin);
}

const ENTRY_KEY = 'michiBack';

function isOurEntry(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>)[ENTRY_KEY] === true;
}

/** What the window's history holds of ours, as one mounted useSystemBack knows it. */
interface SystemBackState {
  /** Our entry is on top. */
  armed: boolean;
  /** Pops we started ourselves (dropping our entry) that have not landed: they are not the user's Back. */
  ownPops: number;
}

/**
 * What the last unmounted useSystemBack left, until the end of its task. The
 * history is the window's, not the effect's: a remount in the same task (React
 * StrictMode replays every effect in development) takes it over instead of
 * reading `history.state`, which a pop still on its way has not changed yet.
 * Read again, a reload with ours on top dropped it twice, back to the site
 * before Michi, and a layer open at mount was stepped back by its own effect.
 */
let left: { state: SystemBackState; timer: number } | null = null;

/**
 * The system Back (Android's gesture and button; a browser's back) steps the
 * back stack too. While there is somewhere to go back to, one history entry
 * of ours sits on top of the page's: Back pops it and the app steps back
 * instead of leaving. With nothing left, the entry goes and Back leaves the
 * app, as the system expects.
 */
export function useSystemBack(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const carried = left;
    left = null;
    if (carried) window.clearTimeout(carried.timer);
    // A reload while ours was on top keeps it on top.
    let { armed, ownPops }: SystemBackState = carried?.state ?? { armed: isOurEntry(window.history.state), ownPops: 0 };
    let live = true;
    const sync = () => {
      if (!live || ownPops > 0) return; // our pop is on its way; sync again when it lands
      const want = hasBackLayer();
      if (want && !armed) {
        const state = window.history.state;
        window.history.pushState({ ...(typeof state === 'object' && state ? state : {}), [ENTRY_KEY]: true }, '');
        armed = true;
      } else if (!want && armed) {
        armed = false;
        ownPops += 1;
        window.history.back();
      }
    };
    const onPop = (event: PopStateEvent) => {
      const atOurs = isOurEntry(event.state);
      if (ownPops > 0) {
        ownPops -= 1;
        armed = atOurs;
        sync();
        return;
      }
      if (atOurs) {
        // Forward again, onto our entry.
        armed = true;
        sync();
        return;
      }
      armed = false;
      backTarget()?.back();
      // The layer closes in this task's render; arm again for what is left.
      window.setTimeout(sync, 0);
    };
    window.addEventListener('popstate', onPop);
    const unsubscribe = subscribeBackLayers(sync);
    // A remount's layers mount again in this task too: until they have, the stack only looks empty.
    if (carried) window.setTimeout(sync, 0);
    else sync();
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener('popstate', onPop);
      // Our entry goes once nothing mounts again in this task (see `left`).
      const leaving = { state: { armed, ownPops }, timer: 0 };
      leaving.timer = window.setTimeout(() => {
        if (left !== leaving) return;
        left = null;
        if (leaving.state.armed) window.history.back();
      }, 0);
      left = leaving;
    };
  }, [enabled]);
}
