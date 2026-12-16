import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, PresenceContext, motion, useIsPresent } from 'motion/react';
import { lastInputWasKeyboard } from '../../../../lib/inputModality';
import { useReducedMotion } from '../../../../hooks/useReducedMotion';
import { useStillLayer } from '../../../../motion/reducedMotion';
import { DUR, EASE, SPINNER_DELAY_MS } from '../../../../motion/tokens';
import { useWidthSettle } from '../../../../motion/useWidthSettle';
import { useElapsed } from '../../../ui/Loading';
import { LabelSwap, LineFlash, Reveal, RevealOnShow, revealOpened } from '../../agentBlockMotion';

const REPEAT_WINDOW_MS = 150;

/** Capture the initiating choice before a save or catalog read can change its rows. */
export function useChoiceEntrance() {
  const last = useRef(-Infinity);
  const pointer = useRef(false);
  function mark() {
    const now = performance.now();
    pointer.current = !lastInputWasKeyboard() && now - last.current >= REPEAT_WINDOW_MS;
    last.current = now;
  }
  return { pointer, mark };
}

export function ChoiceRows({ pointer, identity, children }: { pointer: { current: boolean }; identity?: string; children: ReactNode }) {
  const key = children ? identity ?? 'shown' : null;
  const previous = useRef(key);
  const reduced = useReducedMotion();
  const enter = previous.current !== key && pointer.current;
  useLayoutEffect(() => { previous.current = key; }, [key]);
  if (key === null) return null;
  return <PresenceContext.Provider value={null}><motion.div className="settings-choice-rows" key={key} initial={enter ? { opacity: 0, ...(reduced ? {} : { height: 0, overflow: 'hidden' }) } : false}
    animate={{ opacity: 1, ...(reduced ? {} : { height: 'auto' }), transitionEnd: { overflow: 'visible' } }}
    transition={{ duration: DUR.collapse, ease: EASE.out }} style={{ display: 'flow-root' }}>{children}</motion.div></PresenceContext.Provider>;
}

export function SettingsWait({ busy, label }: { busy: boolean; label: string }) {
  const shown = useElapsed(busy ? SPINNER_DELAY_MS : null, label);
  const reduce = useReducedMotion();
  return <span className="settings-row__note settings-wait" aria-busy={busy || undefined}>
    <PresenceContext.Provider value={null}>{shown && <motion.span role="status" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: DUR.brief }}>{label}</motion.span>}</PresenceContext.Provider>
  </span>;
}

export function SettingsNote({ children, failed = false }: { children: ReactNode; failed?: boolean }) {
  const reduced = useReducedMotion();
  return <div className="settings-note-motion">
    {reduced ? children : <RevealOnShow show={!!children}>{children}</RevealOnShow>}
    <LineFlash on={!reduced && !!children && failed} className="settings-note-flash" />
  </div>;
}

export function SettingsEditor({ children }: { children: ReactNode }) {
  const show = !!children;
  const previous = useRef(show);
  const scroll = useRef(false);
  const last = useRef(-Infinity);
  const instant = useRef(false);
  const reduced = useReducedMotion();
  if (previous.current !== show) {
    const now = performance.now();
    instant.current = lastInputWasKeyboard() || now - last.current < REPEAT_WINDOW_MS;
    last.current = now;
    scroll.current = show && !instant.current;
    previous.current = show;
  }
  if (instant.current) return <>{children}</>;
  if (reduced) return <AnimatePresence initial={false}>{show && <FadingEditor key="editor" scroll={scroll}>{children}</FadingEditor>}</AnimatePresence>;
  return <Reveal show={show} preset="arrive" scrollOnOpen={scroll}>{children}</Reveal>;
}

/** Changing this key settles the new subtree immediately for a keyboard or rapid repeat. */
export function useSwapReset(kind: string) {
  const last = useRef({ kind, time: -Infinity, reset: 0 });
  if (last.current.kind !== kind) {
    const time = performance.now();
    const snap = lastInputWasKeyboard() || time - last.current.time < REPEAT_WINDOW_MS;
    last.current = { kind, time, reset: last.current.reset + Number(snap) };
  }
  return last.current.reset;
}

export function SettingsStatusLabel({ kind, children }: { kind: string; children: ReactNode }) {
  const reset = useSwapReset(kind);
  return <StatusPill key={reset} kind={kind}>{children}</StatusPill>;
}

function StatusPill({ kind, children }: { kind: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useWidthSettle(ref, kind);
  return <span className="settings-status-swap" ref={ref}><LabelSwap k={kind}>{children}</LabelSwap></span>;
}

function FadingEditor({ children, scroll }: { children: ReactNode; scroll: { current: boolean } }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current && ref.current) revealOpened(ref.current, false);
    scroll.current = false;
  }, [scroll]);
  return <motion.div ref={ref} inert={!present} aria-hidden={!present || undefined} initial={still ? false : { opacity: 0 }} animate={{ opacity: 1 }}
    exit={still ? still.exit : { opacity: 0 }} transition={{ duration: DUR.brief }} style={still?.style}>{children}</motion.div>;
}
