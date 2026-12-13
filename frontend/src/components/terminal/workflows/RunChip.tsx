import { useRef } from 'react';
import { useWidthSettle } from '../../../motion/useWidthSettle';
import { GlyphSwap, LabelSwap } from '../agentBlockMotion';
import { CheckIcon, CloseIcon } from '../icons';
import './runChip.css';

export function RunChip({ kind, label, color, fill, time, testId }: {
  kind: string; label: string; color: string; fill: string; time?: string; testId?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  // A chip can change its words without changing its kind (Running → Adding 1 late answer, Stopped → Interrupted).
  const shown = `${kind}|${label}`;
  useWidthSettle(ref, shown);
  const glyph = kind === 'completed' ? <CheckIcon size="sm" /> : kind === 'failed' ? <CloseIcon size="sm" />
    : ['needs-you', 'proposed', 'waiting'].includes(kind) ? '◷'
    : <span className={kind === 'running' ? 'term-dot-i term-dot-i--run' : 'term-dot-i'} />;
  return (
    <span ref={ref} className="run-chip" data-chip={kind} data-testid={testId} style={{ color, backgroundColor: fill }}>
      <span aria-hidden="true" className="run-chip__glyph"><GlyphSwap glyph={kind} justify="center">{glyph}</GlyphSwap></span>
      <LabelSwap k={shown}>{label}</LabelSwap>
      {time && <span className="run-chip__time">{time}</span>}
    </span>
  );
}
