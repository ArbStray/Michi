import React from 'react';
import { MotionConfig } from 'motion/react';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { PREFS_KEY, usePrefs } from '../state/prefs';
import { stillWebAnimations, useSkipAnimations } from './reducedMotion';
import { TRANSITION } from './tokens';

stillWebAnimations();

/**
 * App-wide motion settings. `reducedMotion="user"` only reads the OS setting,
 * so the in-app Reduce motion preference maps to "always". That alone drops
 * transforms and layout moves and keeps opacity and colour animations, so
 * under either trigger motion also skips every animation (reducedMotion.ts):
 * reduced motion is no motion, fades included.
 */
export function MotionRoot({ children }: { children: React.ReactNode }) {
  const { prefs } = usePrefs();
  return <ReducedMotionConfig reduce={prefs.reduceMotion}>{children}</ReducedMotionConfig>;
}

function ReducedMotionConfig({ reduce, children }: { reduce: boolean; children: React.ReactNode }) {
  const reduced = useReducedMotion(reduce);
  useSkipAnimations(reduced);
  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'user'} skipAnimations={reduced} transition={TRANSITION.enter}>
      {children}
    </MotionConfig>
  );
}

/** Reduce motion as this device stored it (a local pref), off when unreadable. */
function storedReduceMotion(): boolean {
  try {
    return JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? 'null')?.reduceMotion === true;
  } catch {
    return false;
  }
}

/**
 * MotionRoot for a root that renders without PrefsProvider (the page preview,
 * the dev specimens), which must not fetch or save prefs: the stored Reduce
 * motion pref, read once, picks the MotionConfig and writes
 * html[data-reduce-motion] as PrefsProvider does, so both triggers reach it.
 */
export function StandaloneMotionRoot({ children }: { children: React.ReactNode }) {
  const [reduce] = React.useState(storedReduceMotion);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.reduceMotion = reduce ? 'on' : 'off';
  }, [reduce]);
  return <ReducedMotionConfig reduce={reduce}>{children}</ReducedMotionConfig>;
}
