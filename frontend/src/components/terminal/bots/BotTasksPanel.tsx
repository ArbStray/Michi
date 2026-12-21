import { useCommandKey } from '../../../state/keymapDisplay';
import { useId, useState, type ReactNode } from 'react';
import { botTaskKey, type BotTaskDto, type BotTaskRef } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { DONE_FIRST_PAGE, botTaskGroups, doneBotTaskPage, nextDoneShown } from '../../../state/bots/selectors';
import { Button } from '../../ui/controls';
import { SkeletonList } from '../../ui/Loading';
import { FoldLine } from '../FoldLine';
import { ArrowUpRightIcon, CloseIcon, NewThreadIcon, SettingsIcon } from '../icons';
import { BotIconAction, type BotFaceLookup } from './botTaskParts';
import { BotTaskRow } from './BotTaskRow';
import './botTasks.css';

/**
 * A Bot's Tasks, beside its main chat (D14/D15): the rows of the task
 * database that are this Bot's, plus the ones it handed to other Bots (D6).
 * Needs you first, oldest first (failed ones too); then Running; To do only
 * when it has any; Done of the last seven days folded, 5 at first and 10 per
 * "Show more", with the older ones counted and left to ⌘K and Pages.
 * Prop-driven: the caller reads the tasks and opens what is clicked.
 */
export function BotTasksPanel({
  bot,
  tasks,
  outgoing = [],
  now,
  botFace,
  currentTask = null,
  onOpenTask,
  onOpenPages,
  onNewConversation,
  onSettings,
  onClose,
  onSearchOlder,
  status = 'ready',
  onRetry,
}: {
  /** The host Bot: whose panel this is. */
  bot: { id: string; name: string; avatar: ReactNode };
  tasks: readonly BotTaskDto[];
  /** Tasks it handed to other Bots, still open or done in the window. */
  outgoing?: readonly BotTaskDto[];
  now: number;
  botFace: BotFaceLookup;
  /** The task whose detail is open. */
  currentTask?: BotTaskRef | null;
  onOpenTask: (ref: BotTaskRef) => void;
  onOpenPages: () => void;
  /** Absent: no way to open a task conversation here yet. */
  onNewConversation?: () => void;
  onSettings: () => void;
  onClose: () => void;
  /** ⌘K over this Bot's older Done tasks. */
  onSearchOlder?: () => void;
  /** How the read stands. A failed refresh keeps the tasks already shown. */
  status?: 'ready' | 'loading' | 'error';
  onRetry?: () => void;
}) {
  const commandKey = useCommandKey();
  const phone = usePhoneLayout();
  const groups = botTaskGroups(tasks, outgoing, now);
  const [doneOpen, setDoneOpen] = useState(false);
  const [doneShown, setDoneShown] = useState<number>(DONE_FIRST_PAGE);
  const doneId = useId();
  const currentKey = currentTask ? botTaskKey(currentTask) : null;
  const row = (task: BotTaskDto) => (
    <BotTaskRow key={botTaskKey(task.ref)} task={task} hostBotId={bot.id} botFace={botFace} now={now}
      current={botTaskKey(task.ref) === currentKey} onOpen={onOpenTask} />
  );
  const page = doneBotTaskPage(groups.done.length, doneShown);
  const hasDone = groups.done.length > 0 || groups.olderDoneCount > 0;
  const empty = !groups.waiting.length && !groups.running.length && !groups.todo.length && !hasDone;
  return (
    <aside className="bot-tasks" aria-label={`${bot.name} tasks`} data-phone={phone || undefined}>
      <header className="bot-tasks__head">
        {phone
          ? <h2 className="bot-tasks__who"><span className="bot-tasks__avatar" aria-hidden="true">{bot.avatar}</span><span>{bot.name}</span><small>Tasks</small></h2>
          : <h2 className="bot-tasks__title">Tasks</h2>}
        <BotIconAction label="Open in Pages" onClick={onOpenPages}><ArrowUpRightIcon /></BotIconAction>
        <span className="bot-tasks__spacer" />
        {onNewConversation && <BotIconAction label="New conversation" onClick={onNewConversation}><NewThreadIcon /></BotIconAction>}
        <BotIconAction label="Bot settings" onClick={onSettings}><SettingsIcon /></BotIconAction>
        <BotIconAction label="Close" onClick={onClose}><CloseIcon /></BotIconAction>
      </header>
      <div className="bot-tasks__body">
        {empty && status === 'loading' && <SkeletonList variant="side" label="Loading tasks…" onRetry={onRetry} />}
        {status === 'error' && (
          <div className="bot-tasks__note" role="status">
            <span>Couldn’t load tasks.</span>
            {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
          </div>
        )}
        {empty && status === 'ready' && <p className="bot-tasks__empty">No tasks yet</p>}
        <Group name="Needs you" tone="waiting" tasks={groups.waiting} row={row} />
        <Group name="Running" tasks={groups.running} row={row} />
        <Group name="To do" tasks={groups.todo} row={row} />
        {hasDone && (
          <section className="bot-tasks__group" aria-label="Done">
            <FoldLine className="bot-tasks__fold" lead={null} open={doneOpen} onToggle={() => setDoneOpen((open) => !open)}
              controls={doneOpen ? doneId : undefined}>
              Done <span className="bot-tasks__count">{groups.done.length}</span>
            </FoldLine>
            {doneOpen && (
              <div id={doneId} className="bot-tasks__rows">
                {groups.done.slice(0, page.visible).map(row)}
                {page.more > 0 && (
                  <button type="button" className="bot-tasks__more" onClick={() => setDoneShown(nextDoneShown)}>Show {page.more} more</button>
                )}
                {groups.olderDoneCount > 0 && (
                  <button type="button" className="bot-tasks__more" onClick={onSearchOlder} disabled={!onSearchOlder}>
                    {groups.olderDoneCount} older{commandKey('palette.toggle') ? ` · ${commandKey('palette.toggle')}` : ''}
                  </button>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}

function Group({ name, tone, tasks, row }: {
  name: string;
  tone?: 'waiting';
  tasks: readonly BotTaskDto[];
  row: (task: BotTaskDto) => ReactNode;
}) {
  const headingId = useId();
  if (!tasks.length) return null;
  return (
    <section className="bot-tasks__group" aria-labelledby={headingId}>
      <h3 id={headingId} className="bot-tasks__heading" data-tone={tone}>
        {name} <span className="bot-tasks__count">{tasks.length}</span>
      </h3>
      <div className="bot-tasks__rows">{tasks.map(row)}</div>
    </section>
  );
}
