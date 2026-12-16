import React, { useRef } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig, type Variants } from 'motion/react';
import { DUR, EASE, SPRING, TRANSITION } from '../../../../motion/tokens';

const STAGE: React.CSSProperties = { display: 'inline-grid' };
const LAYER: React.CSSProperties = { gridArea: '1 / 1', display: 'inline-flex' };
const DRAW = { duration: DUR.move, ease: EASE.out };
const FADE_IN = { duration: DUR.brief, ease: EASE.out };
const STATUS_IN = { scale: SPRING.snappy, opacity: FADE_IN };
const DONE_IN = { scale: TRANSITION.mark, opacity: FADE_IN };
const FADE_OUT = { duration: DUR.soft, ease: 'linear' } as const;
const REPLAY_OUT = { opacity: 0, transition: { duration: 0 } };
const GLYPH: Variants = {
  enter: { scale: 0.5, opacity: 0 },
  shown: { scale: 1, opacity: 1 },
  exit: (again: boolean) => (again ? REPLAY_OUT : {
    scale: 0.5, opacity: 0,
    transition: { scale: { duration: DUR.soft, ease: EASE.out }, opacity: FADE_OUT },
  }),
};

function Glyph({ status, size, draw }: { status: string; size: number; draw: boolean }) {
  const c = size / 2;
  const r = size / 2 - 1;
  return (
    <svg className="michi-task-status" data-status={status} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      {status === 'todo' && <circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" />}
      {status === 'doing' && <circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1.4" />}
      {status === 'waiting' && <circle cx={c} cy={c} r={r} fill="currentColor" />}
      {status === 'done' && (
        <motion.path d={`M${size * 0.2} ${size * 0.55} L${size * 0.42} ${size * 0.76} L${size * 0.82} ${size * 0.28}`}
          fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
          initial={draw ? { pathLength: 0 } : false} animate={{ pathLength: 1 }} transition={DRAW} />
      )}
      {!['todo', 'doing', 'waiting', 'done'].includes(status) && <circle cx={c} cy={c} r={r} fill="none" stroke="currentColor" strokeWidth="1" opacity="0.6" />}
    </svg>
  );
}

/**
 * A task's status as a glyph, drawn apart from conversation dots: To do a
 * dashed ring, In progress a ring, Waiting on you a filled dot, Done a check.
 * A status a person added is a faint ring.
 *
 * Drawn settled at first. A new status scales in over the old one; Done lands
 * without overshoot and its check draws itself, and again whenever `cheer`
 * changes (a task arriving in the Done column).
 */
export function TaskStatusGlyph({ status, size = 10, cheer = '' }: { status: string; size?: number; cheer?: string }) {
  const last = useRef({ status, cheer });
  const play = useRef(0);
  // A check settling again makes way at once; another status scales out under the new one.
  const again = useRef(false);
  const swap = last.current.status !== status;
  if (swap || (cheer && cheer !== last.current.cheer && status === 'done')) {
    play.current += 1;
    again.current = !swap;
  }
  last.current = { status, cheer };
  const done = status === 'done';
  // Reduced motion is no motion: the new status is simply there, in one frame.
  const still = useReducedMotionConfig() === true;
  if (still) return <span style={STAGE}><span style={LAYER}><Glyph status={status} size={size} draw={false} /></span></span>;
  return (
    <span style={STAGE}>
      <AnimatePresence initial={false} custom={again.current}>
        <motion.span
          key={`${status}:${play.current}`}
          style={LAYER}
          custom={again.current}
          variants={GLYPH}
          initial="enter"
          animate="shown"
          exit="exit"
          transition={done ? DONE_IN : STATUS_IN}
        >
          <Glyph status={status} size={size} draw={play.current > 0} />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
