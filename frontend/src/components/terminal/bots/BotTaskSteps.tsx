import { useId, useState, type ReactNode } from 'react';
import type { BotStep, BotTaskRequest, BotTaskState } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { botStepLine, botStepsLayout, isBotTaskRunning } from '../../../state/bots/selectors';
import { FoldLine } from '../FoldLine';
import { CheckIcon, EmptyRingIcon, SpinnerIcon } from '../icons';
import './botTaskSteps.css';

/**
 * A Bot task's Steps (D18): milestones the Bot wrote, "what it did: the
 * conclusion", newest on top, never tool events. Their marks sit on the left
 * as one timeline, the one place a state goes before its text (D18b): ✓ done,
 * a spinner while it runs, a dot while it waits on you (a wait never spins).
 *
 * - Running: the steps not done and the latest 3 done; older ones behind "{N} earlier".
 * - Waiting: the request card right under the step it waits on (D10: the one
 *   place it can be answered); every done step behind "{N} steps done".
 * - Done: all of them behind "{N} steps · done", the result below.
 *
 * A step left running or waiting by a task that stopped or failed keeps a
 * still ring: nothing runs there.
 */
export function BotTaskSteps({ steps, state, request = null, result = null, requestSlot }: {
  steps: readonly BotStep[];
  state: BotTaskState;
  request?: BotTaskRequest | null;
  /** mark_done's result, shown under the folded Steps once the task is done. */
  result?: string | null;
  /** The request card, composed by its owner; placed under the waiting step. */
  requestSlot?: ReactNode;
}) {
  const phone = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const foldedId = useId();
  const layout = botStepsLayout(steps, state, request);
  const live = isBotTaskRunning(state);
  const waiting = state === 'waiting_user';
  const outcome = layout.mode === 'done' && result ? <div className="bot-steps__result">{result}</div> : null;
  if (!steps.length) return outcome;

  const line = (step: BotStep) => (
    <div key={step.id} className="bot-step" data-status={step.status}>
      <div className="bot-step__line">
        <StepMark status={step.status} live={live} waiting={waiting} />
        <StepText step={step} />
      </div>
      {step.id === layout.requestStepId && requestSlot ? <div className="bot-step__request">{requestSlot}</div> : null}
    </div>
  );
  const n = layout.folded.length;
  const caption = layout.mode === 'done'
    ? `${n} ${n === 1 ? 'step' : 'steps'} · done`
    : layout.mode === 'waiting' ? `${n} ${n === 1 ? 'step' : 'steps'} done` : `${n} earlier`;
  const fold = n > 0 && (
    <div className="bot-step bot-step--fold">
      <FoldLine className="bot-step__fold" open={open} onToggle={() => setOpen((value) => !value)} controls={open ? foldedId : undefined}
        lead={<span className="bot-step__mark" data-mark={layout.mode === 'done' ? 'done' : 'none'} aria-hidden="true">{layout.mode === 'done' && <CheckIcon size="sm" />}</span>}>
        {caption}
      </FoldLine>
    </div>
  );
  return (
    <>
      <section className="bot-steps" aria-label="Steps" data-mode={layout.mode} data-phone={phone || undefined}>
        {layout.shown.map(line)}
        {fold}
        {open && n > 0 && <div id={foldedId} className="bot-steps__folded">{layout.folded.map(line)}</div>}
      </section>
      {outcome}
    </>
  );
}

const STEP_WORD: Record<string, string> = { done: 'Done:', running: 'Now:', waiting: 'Needs you:', still: 'Interrupted:' };

function StepMark({ status, live, waiting }: { status: BotStep['status']; live: boolean; waiting: boolean }) {
  const still = (status === 'running' && !live) || (status === 'waiting' && !waiting);
  const mark = status === 'done' ? 'done' : still ? 'still' : status;
  return (
    <>
      <span className="bot-step__mark" data-mark={mark} aria-hidden="true">
        {mark === 'done' && <CheckIcon size="sm" />}
        {mark === 'running' && <SpinnerIcon size="sm" variant="line" className="agent-glyph-run" />}
        {mark === 'waiting' && <span className="bot-step__dot" />}
        {mark === 'still' && <EmptyRingIcon size="sm" />}
      </span>
      <span className="sr-only">{STEP_WORD[mark]}</span>
    </>
  );
}

function StepText({ step }: { step: BotStep }) {
  const { text, separator, result } = botStepLine(step);
  return (
    <span className="bot-step__text">
      {text}
      {result && <span className="bot-step__result">{separator}{result}</span>}
    </span>
  );
}
