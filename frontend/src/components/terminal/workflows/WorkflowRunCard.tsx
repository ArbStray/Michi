import { RunChip } from './RunChip';
import React from 'react';
import { isWorkflowRunTerminal, workflowProgress, type WorkflowAction, type WorkflowRunDtoV1 } from 'michi-shared';
import {
  ACTION_LABEL,
  NODE_STATUS_COLOR,
  RUNTIME_LABEL,
  runNounTitle,
  WORKFLOW_STATUS_LABEL,
  workflowChipOf,
  workflowElapsedLabel,
  workflowNow,
  workflowRuntimes,
  workflowStartedByLabel,
  workflowTokensLabel,
} from './workflowPresentation';
import { StepRunChildren, useCardRuns, workflowStepRunId } from './StepRunChildren';
import { WorkflowApprovals } from './WorkflowApprovals';
import { RuntimeDot, RuntimeNames } from './RuntimeDot';
import { worktreeChangesLine } from './WorktreeChanges';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { RevealOnShow } from '../agentBlockMotion';
import { useNow } from '../../../hooks/useNow';
import { buttonAt, useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import { cardClickOpens } from '../../../lib/cardClick';
import { HoverTip } from '../../ui/Popover';
import { WorkflowIcon } from '../icons';
import { SEGMENT_COLOR } from '../backgroundWork/workCardParts';
import { waitingNodeIds, workflowDisplayName } from '../backgroundWork/workflowCardModel';
import { cardStages, defaultStage, nodeTree, type StageState } from '../backgroundWork/workflowStages';
import './WorkflowRunCard.css';

/**
 * A workflow launched by this message, under the chip that launched it.
 * The shared card shell and the drawer's status chip: the workflow's icon, its
 * name and the status with the elapsed time on one row, a
 * progress strip of the run's stages, the live "now" strip, and a
 * footer. The card carries no run controls (they live in the run's detail);
 * a click anywhere on it opens the run, and its › is the keyboard target.
 */

export function WorkflowActions({ run, pending, onAction, focusFallback }: {
  run: WorkflowRunDtoV1;
  pending?: WorkflowPendingKind;
  onAction?: (action: WorkflowAction) => void;
  /** Where focus goes when the action pressed leaves no control in its place (Stop). */
  focusFallback?: () => HTMLElement | null;
}) {
  const focusAfter = useFocusAfterAction(!!pending);
  if (!onAction || run.actions.length === 0) return null;
  return (
    <>
      {run.actions.map((action, index) => (
        <button
          key={action}
          type="button"
          disabled={!!pending}
          onClick={(event) => {
            const row = event.currentTarget.parentElement;
            focusAfter(() => buttonAt(row, index) ?? focusFallback?.());
            onAction(action);
          }}
          aria-label={`${ACTION_LABEL[action]} workflow ${run.name}`}
          aria-busy={pending === action || undefined}
          className="workflow-action"
          data-action={action}
        >
          {pending === action ? `${ACTION_LABEL[action]}…` : ACTION_LABEL[action]}
        </button>
      ))}
    </>
  );
}

/** A stage's cell, in the hue its agents' cells had: done green, at work or watching run, waiting on you select. */
const STAGE_COLOR: Record<StageState, string> = {
  done: SEGMENT_COLOR.completed, running: NODE_STATUS_COLOR.running, watch: NODE_STATUS_COLOR.running,
  waiting: NODE_STATUS_COLOR.paused, failed: NODE_STATUS_COLOR.failed, stopped: NODE_STATUS_COLOR.cancelled, queued: SEGMENT_COLOR.queued,
};

/** One cell per stage, the same stages its count says, colored by state (a change eases in); hover names it. */
function ProgressRow({ run }: { run: WorkflowRunDtoV1 }) {
  const stages = cardStages(run, nodeTree(run.nodes), waitingNodeIds(run), runNounTitle(run.runtime));
  const current = defaultStage(stages);
  if (!current) return null;
  // The stage count is stable across rounds; a failure still shows here, not only in the drawer.
  const failed = workflowProgress(run).failed;
  return (
    <div className="workflow-run-card__progress">
      <div aria-hidden className="workflow-run-card__segments">
        {stages.map((stage) => (
          <span key={stage.key} title={stage.title} className="workflow-run-card__segment" style={{ background: STAGE_COLOR[stage.state] }} />
        ))}
      </div>
      <span className="workflow-run-card__count">
        {current.title} · <b>{stages.indexOf(current) + 1}</b>/{stages.length}
        {failed > 0 && <span style={{ color: 'var(--term-danger-text)' }}> · {failed} failed</span>}
      </span>
    </div>
  );
}

export function WorkflowRunCard({ run, pending, error, onOpen, onAnswer }: {
  run: WorkflowRunDtoV1;
  pending?: WorkflowPendingKind;
  error?: string;
  onOpen?: () => void;
  onAnswer?: (approvalId: string, optionId: string) => void;
}) {
  const pointerAnswer = React.useRef(false);
  const answered = React.useRef<string | null>(null);
  const stepRuns = useCardRuns(run);
  const live = !isWorkflowRunTerminal(run.status);
  const now = useNow(1_000, live);
  const doing = workflowNow(run, now);
  const chip = workflowChipOf(run);
  const needsYou = chip.kind === 'needs-you';
  // A receipt received from another card cuts immediately. Only the last approval
  // answered here by pointer leaves a collapsing, inert copy of its controls.
  React.useLayoutEffect(() => {
    if (error || (needsYou && !run.approvals?.some(approval => approval.id === answered.current))) answered.current = null;
  }, [run.approvals, error, needsYou]);
  const waiting = chip.kind === 'waiting';
  const tokens = workflowTokensLabel(run);
  // A script run names the runtimes its steps use (U1); Claude's and Kiro's name their own.
  const runtimes = run.runtime === 'michi' ? workflowRuntimes(run) : [];
  const startedBy = workflowStartedByLabel(run);
  return (
    <article
      data-testid="workflow-run-card"
      aria-label={`Workflow ${run.name}, ${needsYou ? 'needs approval' : waiting ? 'waiting' : WORKFLOW_STATUS_LABEL[run.status]}`}
      className={onOpen ? 'workflow-run-card workflow-run-card--opens' : 'workflow-run-card'}
      // A tap here opens the run; it does not reveal the message's actions (index.css's touch rule for them).
      data-tap-target={onOpen ? 'true' : undefined}
      onClick={onOpen ? (event) => { if (cardClickOpens(event)) onOpen(); } : undefined}
    >
      <div className="workflow-run-card__top">
        <HoverTip label="Workflow"><span className="workflow-run-card__icon-wrap"><WorkflowIcon size="lg" className="workflow-run-card__icon" /></span></HoverTip>
        <h3 className="workflow-run-card__name">{workflowDisplayName(run.name)}</h3>
        <RunChip {...chip} time={workflowElapsedLabel(run, now)} />
      </div>
      {run.description && run.description !== run.name && (
        <p className="workflow-run-card__description">{run.description}</p>
      )}
      {run.overrides?.map((line) => (
        <p key={line} data-testid="workflow-override" className="workflow-run-card__detail wf-notice">{line}</p>
      ))}
      <ProgressRow run={run} />
      {run.nodes.map((node) => {
        const id = workflowStepRunId(run.id, node, stepRuns);
        return id && <StepRunChildren key={node.id} runId={id} workspaceId={run.workspaceId} step={node.title} />;
      })}
      <RevealOnShow show={!!doing}>
        <div data-testid="workflow-now" className="workflow-run-card__now" data-wait={doing?.wait ? '' : undefined}>
          <span aria-hidden className="workflow-run-card__caret">{doing?.wait ? '◷' : '❯'}</span>
          {doing?.step && (
            <span data-testid="workflow-now-step" className="workflow-run-card__step">
              {doing.runtime ? <span className="wf-rt-model"><RuntimeDot runtimeId={doing.runtime} />{doing.step}</span> : doing.step}
            </span>
          )}
          <span className="workflow-run-card__doing" style={run.status === 'paused' ? { color: 'var(--term-waiting-text)' } : undefined}>{doing?.detail}</span>
        </div>
      </RevealOnShow>
      <RevealOnShow show={needsYou} collapseOnHide={!error && answered.current !== null}>
        <div data-card-click="ignore" style={{ marginTop: 10 }} onClickCapture={event => { pointerAnswer.current = event.detail > 0; }}>
          <WorkflowApprovals run={run} busy={pending === 'answer'} onAnswer={onAnswer && ((id, option) => {
            answered.current = pointerAnswer.current ? id : null;
            onAnswer(id, option);
          })} />
        </div>
      </RevealOnShow>
      <RevealOnShow show={!live && !!run.statusDetail && run.status !== 'completed'}>
        <p className="workflow-run-card__detail" style={{ color: run.status === 'failed' ? 'var(--term-danger-text)' : 'var(--term-muted)' }}>{run.statusDetail}</p>
      </RevealOnShow>
      <RevealOnShow show={!live && !!run.changes}>
        {run.changes && <p data-testid="workflow-changes-line" className="workflow-run-card__detail" style={{ color: 'var(--term-mid)' }}>{worktreeChangesLine(run.changes)}</p>}
      </RevealOnShow>
      <RevealOnShow show={!!error}>
        <div role="alert" className="workflow-run-card__detail" style={{ fontSize: 'var(--fs-xs)', color: 'var(--term-danger-text)' }}>{error}</div>
      </RevealOnShow>
      <div className="workflow-run-card__foot">
        {runtimes.length > 0 ? <RuntimeNames runtimes={runtimes} /> : <span>{RUNTIME_LABEL[run.runtime]}</span>}
        {tokens && (<><span aria-hidden className="workflow-run-card__sep">·</span><span className="workflow-run-card__mono">{tokens}</span></>)}
        {startedBy && (<><span aria-hidden className="workflow-run-card__sep">·</span><span data-testid="workflow-started-by">{startedBy}</span></>)}
        {onOpen && (
          <button type="button" onClick={onOpen} aria-label={`Open workflow ${run.name}`} className="workflow-run-card__open">
            <span aria-hidden>›</span>
          </button>
        )}
      </div>
    </article>
  );
}
