import type { ReactNode } from 'react';
import { taskStatusForBotState, type BotTaskState } from 'michi-shared';
import { HoverTip } from '../../ui/Popover';
import { TaskStatusGlyph } from '../content/db/TaskStatusGlyph';
import { ChevronLeftIcon, ChevronRightIcon, SpinnerIcon } from '../icons';
import { isBotTaskRunning } from '../../../state/bots/selectors';

/**
 * Parts the Bot task surfaces share: how a Bot looks (its avatar comes from
 * the caller, BotAvatar in Bot mode), the task's state mark at a row end
 * (D18b), the state's word, an icon button with its tip, and what a task and
 * a branch opened in the panel both have: the one Back, whose it is, and the
 * line it came from. Their look is botTasks.css's, under `.bot-task-detail`.
 */

export interface BotFace {
  name: string;
  avatar: ReactNode;
}

/** A Bot's name and avatar by id; null when the Bot is not known here. */
export type BotFaceLookup = (botId: string) => BotFace | null;

/** The word a receipt and the detail title show for a state that has no line at the row end. */
export const BOT_TASK_STATE_WORD: Record<BotTaskState, string> = {
  idle: 'open',
  running: 'running',
  asking_bot: 'running',
  waiting_user: 'needs you',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

/**
 * A task's state at the end of its row: a spinner while it works, else the
 * task database's glyph for its status (D14): To do a dashed ring, Waiting on
 * you a dot (red when it failed), Done a check.
 */
export function BotTaskStateMark({ state }: { state: BotTaskState }) {
  return (
    <span className="bot-task-mark" data-state={state} aria-hidden="true">
      {isBotTaskRunning(state)
        ? <SpinnerIcon size={12} variant="line" className="agent-glyph-run" />
        : <TaskStatusGlyph status={taskStatusForBotState(state)} size={10} />}
    </span>
  );
}

/** An icon-only button with its tip; the tip's words are its name. */
export function BotIconAction({ label, onClick, className, children }: {
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <HoverTip label={label}>
      <button type="button" className={['t-icon-btn', 'bot-icon-action', className].filter(Boolean).join(' ')} aria-label={label} onClick={onClick}>
        {children}
      </button>
    </HoverTip>
  );
}

/** A Bot's own word for something of its: "Reviewer's". */
export const ownerWord = (name: string): string => `${name}'s`;

/** The panel's one Back: to Tasks, the ledger, or the task or branch opened before (no breadcrumbs, D11). */
export function BotDetailBack({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button type="button" className="t-text-btn bot-task-detail__back" onClick={onBack}>
      <ChevronLeftIcon />
      <span className="bot-task-detail__back-label">{label}</span>
    </button>
  );
}

/** "{Bot}'s", on what another Bot owns (D6); it opens that Bot's main chat. */
export function BotOwnerChip({ owner, onOpen }: { owner: BotFace; onOpen: () => void }) {
  return (
    <div className="bot-task-detail__owner">
      <button type="button" className="bot-owner-chip" onClick={onOpen}>
        <span className="bot-owner-chip__avatar" aria-hidden="true">{owner.avatar}</span>
        {ownerWord(owner.name)}
        <ChevronRightIcon size="sm" />
      </button>
    </div>
  );
}

/** Where a task or a branch came from: a Bot's main chat (parentTitle null) or the conversation above it, by its title. */
export interface BotSource {
  botId: string;
  parentTitle: string | null;
}

/** "From {Bot} · main chat", or "From {parent's title}"; a button when it opens that conversation. */
export function BotSourceLine({ source, botFace, onOpen }: { source: BotSource; botFace: BotFaceLookup; onOpen?: () => void }) {
  const from = botFace(source.botId);
  const parts = (
    <>
      From
      {from && <span className="bot-task-lead__avatar" aria-hidden="true">{from.avatar}</span>}
      <span className="bot-task-lead__source-title">{source.parentTitle ?? `${from?.name ?? 'Bot'} · main chat`}</span>
    </>
  );
  return onOpen
    ? <button type="button" className="bot-task-lead__source" onClick={onOpen}>{parts}<ChevronRightIcon size="sm" /></button>
    : <div className="bot-task-lead__source">{parts}</div>;
}
