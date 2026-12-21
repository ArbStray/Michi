import React, { useCallback } from 'react';
import { GlyphSwap } from './terminal/agentBlockMotion';
import { BranchIcon, CheckIcon, CornerDownRightIcon } from './terminal/icons';

export interface FollowUpRowProps {
  index: number;
  question: string;
  onContinue: (question: string) => void;
  /** Absent: the row offers no Branch (a conversation that branches only from selected text). */
  onBranch?: (question: string) => void;
  disabled?: boolean;
  /** Already branched from here (phones): the button reads Branched, its
   *  glyph turns to a check and the row quiets; branching again still works. */
  branched?: boolean;
  /** The turn it follows ended on screen: the row pops in, 90ms after the
   *  one above it. Otherwise it renders settled (index.css). */
  arriving?: boolean;
  /** Its pop has ended. */
  onArrived?: () => void;
}

export function FollowUpRow({
  index,
  question,
  onContinue,
  onBranch,
  disabled = false,
  branched = false,
  arriving = false,
  onArrived,
}: FollowUpRowProps): React.JSX.Element {
  const ariaContinue = onBranch
    ? `Continue follow-up in current pane: ${question}. Press B to branch into a new pane.`
    : `Continue follow-up in current pane: ${question}`;
  const ariaBranch = `Branch follow-up into new pane: ${question}`;

  const pointerBranch = React.useRef(false);
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (disabled || !onBranch) return;
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        e.stopPropagation();
        pointerBranch.current = false;
        onBranch(question);
      }
    },
    [disabled, onBranch, question],
  );

  const handleBranchClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (disabled || !onBranch) return;
      pointerBranch.current = e.detail > 0;
      onBranch(question);
    },
    [disabled, onBranch, question],
  );

  return (
    <div
      className="t-followup-row"
      role="group"
      style={{ '--followup-delay': `${index * 90}ms` } as React.CSSProperties}
      data-disabled={disabled ? 'true' : undefined}
      data-branched={branched ? 'true' : undefined}
      data-branch-tap={branched && pointerBranch.current ? '' : undefined}
      data-arriving={arriving ? '' : undefined}
      onAnimationEnd={onArrived ? (e) => { if (e.target === e.currentTarget) onArrived(); } : undefined}
    >
      {/* Outside the button: a mark, not part of its name; clicks fall through to it. */}
      <span className="t-followup-lead" aria-hidden><CornerDownRightIcon /></span>
      <button
        type="button"
        className="t-followup-text"
        aria-label={ariaContinue}
        disabled={disabled}
        onClick={() => onContinue(question)}
        onKeyDown={handleKeyDown}
      >
        {question}
      </button>
      {onBranch && <button
        type="button"
        className="t-followup-branch"
        aria-label={ariaBranch}
        title="Branch into new pane"
        disabled={disabled}
        onClick={handleBranchClick}
      >
        <span className="t-followup-branch-glyph" aria-hidden>
          <GlyphSwap key={branched && !pointerBranch.current ? 'settled' : 'tap'} glyph={branched ? 'branched' : 'branch'} justify="center">
            {branched ? <CheckIcon /> : <BranchIcon />}
          </GlyphSwap>
        </span>
        <span className="t-followup-branch-label">{branched ? 'Branched' : 'Branch'}</span>
      </button>}
    </div>
  );
}
