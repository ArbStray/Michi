import { useLayoutEffect, useMemo, useRef } from 'react';
import { lastInputWasKeyboard } from '../../lib/inputModality';
import { useWidthSettle } from '../../motion/useWidthSettle';
import { LabelSwap } from './agentBlockMotion';

const RAPID_PICK_MS = 150;

type NameProps = { label: string; offline?: boolean };

function SettlingName({ label, offline }: NameProps) {
  const slot = useRef<HTMLSpanElement>(null);
  const button = useMemo(() => ({ get current() { return slot.current?.closest('button') ?? null; } }), []);
  useWidthSettle(button, JSON.stringify([label, offline]));
  return <span ref={slot}><LabelSwap k={label}>{label}</LabelSwap></span>;
}

/** A keyboard or rapid pick resets the label and its settle, preserving the button and focus. */
export function WorkspaceChipName(props: NameProps) {
  const { label, offline } = props;
  const previous = useRef({ label, offline, at: -Infinity, generation: 0 });
  const changed = previous.current.label !== label || previous.current.offline !== offline;
  const instant = changed && (lastInputWasKeyboard() || performance.now() - previous.current.at < RAPID_PICK_MS);
  const generation = previous.current.generation + Number(instant);
  useLayoutEffect(() => {
    if (changed) previous.current = { label, offline, at: performance.now(), generation };
  }, [label, offline, changed, generation]);
  return <SettlingName key={generation} {...props} />;
}
