import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { DUR, EASE } from '../../motion/tokens';
import { useRef } from 'react';
import { useWidthSettle } from '../../motion/useWidthSettle';
import { LabelSwap } from './agentBlockMotion';
import './backendTerminal.css';

function SharedChip({ label }: { label: string }) {
  const present = useIsPresent();
  return <motion.span className="backend-terminal__shared" data-leaving={!present || undefined}
    aria-hidden={!present || undefined} inert={!present || undefined}
    initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: DUR.brief, ease: EASE.out } }}
    exit={{ opacity: 0, transition: { duration: DUR.soft } }}>
    {label}
  </motion.span>;
}

export function TerminalStatusHeader({ cwd, status, text, dot, shared }: {
  cwd: string; status: string; text: string; dot: string; shared?: string | null;
}) {
  const group = useRef<HTMLSpanElement>(null);
  useWidthSettle(group, `${status}/${shared ?? ''}`);
  return <div className="backend-terminal__header">
    <span className={`backend-terminal__dot${status === 'reconnecting' ? ' backend-terminal__dot--wait' : ''}`} style={{ color: dot }}>●</span>
    <span className="backend-terminal__cwd">{cwd || '~'}</span>
    <span ref={group} className="backend-terminal__labels">
      <AnimatePresence initial={false}>{shared && <SharedChip key={shared} label={shared} />}</AnimatePresence>
      <LabelSwap k={status}><span className="backend-terminal__status">{text}</span></LabelSwap>
    </span>
  </div>;
}
