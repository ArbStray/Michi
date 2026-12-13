import React, { useRef } from 'react';
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig, type Variants } from 'motion/react';
import { DUR, EASE } from '../../motion/tokens';

// The count rolls the way it changed: up as a column fills, down as it empties.
const ROLL: Variants = {
  enter: (dir: number) => ({ y: `${dir * 100}%`, opacity: 0 }),
  shown: { y: 0, opacity: 1, transition: { duration: 0.2, ease: EASE.out, delay: 0.04 } },
  exit: (dir: number) => ({ y: `${-dir * 100}%`, opacity: 0, transition: { duration: DUR.collapse, ease: EASE.out } }),
};
const ROLL_STAGE: React.CSSProperties = { display: 'inline-grid', overflow: 'hidden', fontVariantNumeric: 'tabular-nums' };
const ROLL_LAYER: React.CSSProperties = { gridArea: '1 / 1' };

function RollingDigits({ value, dir }: { value: number; dir: number }) {
  // The number on its way out is not read out alongside the new one.
  const present = useIsPresent();
  return <motion.span style={ROLL_LAYER} custom={dir} variants={ROLL} initial="enter" animate="shown" exit="exit" aria-hidden={present ? undefined : true}>{value}</motion.span>;
}

/** A count that rolls to its new value; it is drawn settled the first time. */
export function RollingCount({ value, className }: { value: number; className?: string }) {
  const reduced = useReducedMotionConfig();
  const last = useRef(value);
  const dir = useRef(1);
  if (value !== last.current) {
    dir.current = value > last.current ? 1 : -1;
    last.current = value;
  }
  if (reduced) return <span className={className}>{value}</span>;
  return (
    <span className={className} style={ROLL_STAGE}>
      <AnimatePresence initial={false} custom={dir.current}>
        <RollingDigits key={value} value={value} dir={dir.current} />
      </AnimatePresence>
    </span>
  );
}
