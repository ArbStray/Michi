import type { Transition } from 'motion/react';

/**
 * Motion tokens for `motion` (motion.dev): the JS mirror of the CSS duration
 * tokens in index.css (`--t-*`) and the shared curves already used by
 * DrawerShell, paneMotion and branchMotion. Durations are in seconds.
 * tokens.css.test.js keeps them in step with index.css.
 *
 * Loops (spinners, skeletons, carets) stay in CSS; these are for
 * enter/exit, layout and disclosure transitions.
 */
export const DUR = {
  // Mirrors the eleven one-shot tokens, --t-quick … --t-slow.
  quick: 0.06,
  soft: 0.1,
  /** Menus and popovers growing in; status cross-fades. */
  brief: 0.12,
  /** Menus and popovers fading out, a little faster than `brief`. */
  dismiss: 0.08,
  enter: 0.18,
  /** Exits hold, then go (EASE.sticky), still inside their entrance's time. */
  exit: 0.165,
  /** Layout moves and settles, the pane strip's scroll to a new pane. */
  move: 0.22,
  /** Disclosures, drawers, sheets and panels closing. */
  collapse: 0.16,
  /** A scrim clears just before the panel it dims has finished collapsing. */
  scrimExit: 0.14,
  decay: 0.36,
  slow: 0.6,
  // motion only (no CSS counterpart).
  /** Disclosure bodies: "collapse fast, expand soft". */
  expand: 0.26,
  /** A status mark landing: the done check, a failure's shake. */
  mark: 0.165,
  /** Things travelling across the screen: the branch flight, a board card changing place. */
  travel: 0.25,
} as const;

type Bezier = [number, number, number, number];

export const EASE: Record<'out' | 'drawer' | 'term' | 'responsive' | 'sticky' | 'expressive', Bezier> = {
  /** DrawerShell's slide; the default for entrances. */
  out: [0.23, 1, 0.32, 1],
  /** = PANE_EASE: panels, disclosures, layout settles. */
  drawer: [0.32, 0.72, 0, 1],
  /** = --t-ease. */
  term: [0.2, 0, 0.6, 1],
  /** = --t-ease-responsive: moves at once and settles, with no overshoot (a board card changing place). */
  responsive: [0, 0, 0, 1],
  /** = --t-ease-sticky: holds, then goes. Exits (--t-exit). */
  sticky: [1, 0, 0.83, 1],
  /** = --t-ease-expressive: slow out of rest and slow into place (the branch flight, the done check). */
  expressive: [0.84, 0, 0.16, 1],
};

/**
 * How long a wait may last before a loader says so (states.md ST-14,
 * transitions.md TR-31): a read that lands sooner paints no "Loading…" or
 * spinner frame. A dwell in milliseconds, not a motion token (TK-32); the line
 * chrome's spinner (AgentLineBlocks.tsx) and the delayed LoadingNote share it.
 */
export const SPINNER_DELAY_MS = 200;

/** A curve as a CSS easing, for inline transitions and WAAPI: built from EASE, never retyped (TK-30). */
export const cssBezier = ([a, b, c, d]: readonly number[]): string => `cubic-bezier(${a}, ${b}, ${c}, ${d})`;

export const SPRING = {
  /** Small things settling with no overshoot: icons, bubbles, chips. */
  snappy: { type: 'spring', visualDuration: 0.22, bounce: 0 },
} as const satisfies Record<string, Transition>;

/**
 * The on-screen keyboard's own move, approximately: iOS lowers it in about
 * 350ms, fast at first with a long settle, and Safari carries the page down
 * with it. What a phone send moves while the keyboard goes down (the thread's
 * rise, the composer's rest) rides this curve, so the screen moves one way at
 * once instead of the thread rising while the page falls.
 */
export const KEYBOARD_MOVE: { duration: number; ease: Bezier } = { duration: 0.35, ease: [0.38, 0.7, 0.125, 1] };

/**
 * The 'line' agent-block chrome (agentBlockMotion: LineSwap, LineGlyphSwap,
 * useLineDrawer, LineFlash). Seconds; `shift` and `shake` are px. Under
 * reduced motion nothing here animates.
 */
export const LINE_MOTION = {
  /** Lead label swap: the old label rises out (its opacity linear) as the new one rises in at once. */
  labelOut: 0.12,
  labelIn: 0.18,
  shift: 3,
  /** The rest of the record fades out in place and back: at once, or after `restDelay` when the lead changed too (it dips). */
  restOut: 0.09,
  restIn: 0.17,
  restDelay: 0.15,
  /** Status glyph: scale .6 → 1 on EASE.out, the old one's opacity leaving linearly. */
  glyphOut: 0.1,
  glyphIn: 0.18,
  glyphFrom: 0.6,
  /** Transform drawer: "expand soft, collapse fast". */
  drawerOpen: DUR.expand,
  drawerClose: 0.18,
  drawerFadeIn: 0.14,
  /** A failure arriving shakes the status glyph this far left, then right, then back (DUR.mark, linear). */
  shake: 5,
  /** One danger tint, 12% → 0, when a Settings note turns to a failure (SettingsNote). */
  flash: 0.7,
  flashFrom: 0.12,
} as const;

/** Ready-made transitions for the common cases. */
export const TRANSITION = {
  enter: { duration: DUR.enter, ease: EASE.out },
  exit: { duration: DUR.exit, ease: EASE.sticky },
  /** The done check landing: no overshoot. */
  mark: { duration: DUR.mark, ease: EASE.expressive },
  /** A board card travelling to its new place: no overshoot. */
  travel: { duration: DUR.travel, ease: EASE.responsive },
  expand: {
    height: { duration: DUR.expand, ease: EASE.drawer },
    opacity: { duration: 0.16, delay: 0.04, ease: 'linear' },
  },
  collapse: { duration: DUR.collapse, ease: EASE.drawer },
} as const satisfies Record<string, Transition>;
