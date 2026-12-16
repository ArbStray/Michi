import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FoldLine } from '../FoldLine';
import { TurningChevronRightIcon } from '../icons';
import { useElementWidth } from '../review/useElementWidth';
import './subagentDetail.css';

/**
 * The parts the opened subagent detail is built from (SubagentDetail.tsx),
 * shared with what only an Agent Run adds to it (AgentRunControls.tsx): the
 * fold row, clamped text, and the footer line.
 */

/**
 * A fold row of the detail: FoldLine (the whole row toggles, its › turns) in
 * the detail's layout. `compact` is the same row in its second density, for
 * the "N earlier" rows: smaller, muted, with no rule above it.
 */
export function DetailFold({ label, count, density, open, onToggle, controls }: {
  label: ReactNode;
  /** Said after the label in quiet mono: how many it folds. */
  count?: ReactNode;
  density?: 'compact';
  open: boolean;
  onToggle: () => void;
  /** The id of what it folds, while that is in the page. */
  controls?: string;
}) {
  return (
    <FoldLine className={density === 'compact' ? 'subagent-fold subagent-fold--compact' : 'subagent-fold'} lead={null} open={open} onToggle={onToggle} controls={controls}>
      <span className="subagent-fold__label">{label}</span>
      {/* The space is the row's accessible name ("Steps 20"); the row's gap draws it. */}
      {count !== undefined && <>{' '}<span className="subagent-fold__count">{count}</span></>}
    </FoldLine>
  );
}

/**
 * The fade of a clipped box: its last line, whatever its height. The excerpt
 * (MultiModelWorkCard) fades its last quarter, which on the task's two lines
 * is too little to read as "there is more".
 */
const FADE = 'linear-gradient(to bottom, #000 calc(100% - 18px), transparent)';

/**
 * Text with no header row, clamped to a few lines while closed (the task to
 * 2, an error to 3, a result to 8: subagentDetail.css). While the text
 * overflows its clamp, or is open, a › sits on its first line in the chevron
 * column; text that fits has none. Closed and clipped, a click on the text
 * opens it too; open, only the › closes it. `label` runs into the text's
 * first line where its place does not say what the text is. The whole text
 * stays in the page either way.
 */
export function ClampedSection({ kind, name, label, text, children }: {
  kind: 'task' | 'error' | 'result';
  /** What the text is: the toggle's accessible name. */
  name: string;
  /** Said in muted text before the text's first words. */
  label?: string;
  /** The text shown, to measure again when it changes. */
  text: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const boxId = useId();
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const width = useElementWidth(box);
  useLayoutEffect(() => {
    const element = box.current;
    // Open, no clamp is left to measure against: the last closed measure stands.
    if (!element || open) return;
    // The label and the text share lines: the box's own scroll height, not the sum of its children's.
    setClipped(element.scrollHeight > element.clientHeight + 1);
  }, [text, open, width]);
  const folds = clipped || open;
  const fade = clipped && !open ? FADE : undefined;
  return (
    <div className="subagent-clampbox" data-kind={kind}>
      <div
        ref={box}
        id={boxId}
        className="subagent-clamp term-scrollbar"
        data-kind={kind}
        data-open={open}
        data-clipped={fade ? true : undefined}
        // The opened task scrolls in its box: reachable by keyboard.
        tabIndex={open && kind === 'task' ? 0 : undefined}
        style={{ maskImage: fade, WebkitMaskImage: fade }}
        // The › is the button; a click on the clipped text opens it too.
        onClick={fade ? () => setOpen(true) : undefined}
      >
        {label && <span className="subagent-clamp__label">{label}</span>}
        {children}
      </div>
      {/* Not FoldLine: FoldLine's toggle covers its whole line, and here that
          would cover an opened text, which stays selectable with its links
          clickable. This one is the › and the target around it. */}
      {folds && (
        <button type="button" className="subagent-clamp__toggle" aria-label={name} aria-expanded={open} aria-controls={boxId} onClick={() => setOpen((value) => !value)}>
          <TurningChevronRightIcon size="sm" groupClassName="subagent-clamp__chev" />
        </button>
      )}
    </div>
  );
}

/**
 * The detail's last row: what ran it in one line of quiet mono, and its one
 * action. The line shows whole items only: one that does not fit wraps out
 * of the line's height. `lead` is its first item, in ink (an Agent Run's
 * tier). `alert` (the action's error) goes under the row.
 */
export function DetailFooter({ lead, items, action, alert, testId }: {
  lead?: string;
  items: ReadonlyArray<string | null | undefined>;
  action?: ReactNode;
  alert?: ReactNode;
  testId?: string;
}) {
  const shown = [lead, ...items].filter((item): item is string => !!item);
  if (shown.length === 0 && !action) return alert ? <>{alert}</> : null;
  return (
    <>
      <div className="subagent-foot" data-testid={testId}>
        {shown.length > 0 && (
          <span data-testid="subagent-meta" className="subagent-foot__meta">
            {shown.map((item, index) => <span key={`${index}-${item}`} data-lead={lead && index === 0 ? '' : undefined}>{index > 0 ? ' · ' : ''}{item}</span>)}
          </span>
        )}
        {action && <span className="subagent-foot__action">{action}</span>}
      </div>
      {alert}
    </>
  );
}
