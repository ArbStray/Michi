import { useContext, type ReactNode } from 'react';
import type { BotTaskDto } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { botStepsLayout, isBotTaskRunning } from '../../../state/bots/selectors';
import { Button } from '../../ui/controls';
import { CheckIcon, CloseIcon, ColumnsIcon, StopIcon } from '../icons';
import {
  BOT_TASK_STATE_WORD, BotDetailBack, BotIconAction, BotOwnerChip, BotSourceLine, BotTaskStateMark,
  type BotFaceLookup, type BotSource,
} from './botTaskParts';
import { BotTaskPlacementContext } from './BotMode';
import { BotTaskSteps } from './BotTaskSteps';
import './botTasks.css';

/** Where a task came from: its Bot's main chat (parentTitle null) or a parent task. Opening it lands on the reply that dispatched the task, when the task recorded one (BotTaskDto.parentMessage). */
export type BotTaskSource = BotSource;

/**
 * One task opened in the Bot's right column, or beside the main chat (D6,
 * D8, UI05). Its head: one Back (to Tasks or the task before), Stop while it
 * runs, ✓ Mark done (D18c), ⤢ open beside the main chat, Close. Then its
 * title and state, "{Bot}'s" when it is another Bot's (D6), the line it came
 * from, its goal once, its Steps, and its conversation. A pane's caption
 * names the task and whose it is, so neither shows a second time under it.
 *
 * The request card and the conversation are slots their owners compose. The
 * card goes under the waiting step, or above the conversation when no step
 * waits on it: one place to answer it (D10).
 */
export function BotTaskDetail({
  task,
  hostBotId,
  botFace,
  backLabel = 'Tasks',
  onBack,
  onStop,
  onMarkDone,
  onOpenBeside,
  onClose,
  onOpenBot,
  source = null,
  onOpenSource,
  requestSlot,
  conversation,
  notice = null,
}: {
  task: BotTaskDto;
  /** The Bot whose column this is. */
  hostBotId: string;
  botFace: BotFaceLookup;
  /** "Tasks", or the title of the task opened before this one. */
  backLabel?: string;
  /** Absent where Back is not this view's (a pane beside the main chat, a phone page whose Back is the shell's). */
  onBack?: () => void;
  onStop?: () => void;
  onMarkDone?: () => void;
  /** Absent where there is no room beside the main chat (phone). */
  onOpenBeside?: () => void;
  onClose?: () => void;
  /** Opens a Bot's main chat. */
  onOpenBot: (botId: string) => void;
  source?: BotTaskSource | null;
  onOpenSource?: () => void;
  requestSlot?: ReactNode;
  /**
   * The task session's messages and composer. A function gets the task's lead
   * (source, goal, Steps) to place above its messages, so they scroll together.
   */
  conversation?: ReactNode | ((lead: ReactNode) => ReactNode);
  /** Why the last Stop or Mark done failed, in one line. */
  notice?: string | null;
}) {
  const phone = usePhoneLayout();
  const placement = useContext(BotTaskPlacementContext);
  // A pane's caption says whose task it is (BotTaskCaption): the chip would say it twice.
  const owner = task.botId !== hostBotId && placement !== 'pane' ? botFace(task.botId) : null;
  const running = isBotTaskRunning(task.state);
  const lead = <BotTaskDetailLead task={task} botFace={botFace} source={source} onOpenSource={onOpenSource} requestSlot={requestSlot} />;
  // A pane's caption names the task, and a pane or a phone page has no Back or Close here: the title, state and actions share one row.
  const oneRow = placement !== 'panel' && !onBack && !onClose;
  const title = (
    <h2 className={placement === 'pane' && oneRow ? 'sr-only' : 'bot-task-detail__title'} title={task.title}>{task.title}</h2>
  );
  const state = task.state !== 'idle' && (
    <span className="bot-task-detail__state" data-state={task.state}>
      {BOT_TASK_STATE_WORD[task.state]}
      <BotTaskStateMark state={task.state} />
    </span>
  );
  const actions = (
    <>
      {running && onStop && (
        <Button size="sm" className="bot-task-detail__stop" onClick={onStop}><StopIcon size="sm" />Stop</Button>
      )}
      {task.state !== 'done' && onMarkDone && <BotIconAction label="Mark done" onClick={onMarkDone}><CheckIcon /></BotIconAction>}
      {onOpenBeside && <BotIconAction label="Open beside the main chat" onClick={onOpenBeside}><ColumnsIcon /></BotIconAction>}
      {onClose && <BotIconAction label="Close" onClick={onClose}><CloseIcon /></BotIconAction>}
    </>
  );
  return (
    <section className="bot-task-detail" aria-label={task.title} data-phone={phone || undefined} data-placement={placement}>
      {oneRow ? (
        <header className="bot-task-detail__head" data-one-row="">
          {title}
          {state}
          <span className="bot-tasks__spacer" />
          {actions}
        </header>
      ) : (
        <>
          <header className="bot-task-detail__head">
            {onBack && <BotDetailBack label={backLabel} onBack={onBack} />}
            <span className="bot-tasks__spacer" />
            {actions}
          </header>
          <div className="bot-task-detail__titlebar">
            {title}
            {state}
          </div>
        </>
      )}
      {notice && <p className="bot-task-detail__notice" role="alert">{notice}</p>}
      {owner && <BotOwnerChip owner={owner} onOpen={() => onOpenBot(task.botId)} />}
      {typeof conversation === 'function'
        ? conversation(lead)
        : <div className="bot-task-detail__body">{lead}{conversation}</div>}
    </section>
  );
}

/** What a task says above its conversation: where it came from, its goal once, its Steps. */
export function BotTaskDetailLead({ task, botFace, source = null, onOpenSource, requestSlot }: {
  task: BotTaskDto;
  botFace: BotFaceLookup;
  source?: BotTaskSource | null;
  onOpenSource?: () => void;
  requestSlot?: ReactNode;
}) {
  const underStep = botStepsLayout(task.steps, task.state, task.request).requestStepId !== null;
  const goal = task.goal.trim();
  return (
    <div className="bot-task-lead">
      {source && <BotSourceLine source={source} botFace={botFace} onOpen={onOpenSource} />}
      {goal && goal !== task.title && <p className="bot-task-lead__goal">{goal}</p>}
      <BotTaskSteps steps={task.steps} state={task.state} request={task.request} result={task.result}
        requestSlot={underStep ? requestSlot : undefined} />
      {task.state === 'failed' && task.error ? <p className="bot-task-lead__error">{task.error}</p> : null}
      {!underStep && requestSlot ? <div className="bot-task-lead__request">{requestSlot}</div> : null}
    </div>
  );
}
