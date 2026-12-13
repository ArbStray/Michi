import { useLayoutEffect, useRef } from 'react';
import { CheckIcon, CopyIcon, type IconSize } from './icons';

const REPEAT_WINDOW_MS = 150;

export function CopyFeedbackGlyph({ copied, size }: { copied: boolean; size?: IconSize }) {
  const slot = useRef<HTMLSpanElement>(null);
  const previous = useRef(copied);
  const lastChange = useRef(-Infinity);
  useLayoutEffect(() => {
    if (previous.current === copied) return;
    previous.current = copied;
    const now = performance.now();
    slot.current?.toggleAttribute('data-instant', now - lastChange.current < REPEAT_WINDOW_MS);
    lastChange.current = now;
  }, [copied]);
  return (
    <span ref={slot} className="copy-feedback-glyph" data-copied={copied} aria-hidden="true">
      <CopyIcon size={size} />
      <CheckIcon size={size} />
    </span>
  );
}
