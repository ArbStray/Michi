import type { BotTaskDto, BotTaskRef } from 'michi-shared';
import { relativeTime } from '../../../lib/relativeTime';
import { botTaskView } from '../../../state/bots/selectors';
import { BOT_TASK_STATE_WORD, BotTaskStateMark, ownerWord, type BotFaceLookup } from './botTaskParts';

/**
 * One task in the Tasks panel (D14, D18b, D18d): its title, and at the row
 * end what it does now (the current step) or, when it waits on you or
 * failed, how long ago, with the request or the error on a second line.
 * The state's glyph stays at the row end; a Bot avatar before the title
 * only says the task is another Bot's (an outgoing handoff, D6). The row's
 * name says so in words, before the title where the avatar is: the second
 * line shows "{Bot}'s" only while no request or error takes it. Cut text
 * keeps its full words in the row's text and in a tip.
 */
export function BotTaskRow({ task, hostBotId, botFace, now, current = false, onOpen }: {
  task: BotTaskDto;
  /** The Bot whose panel this is. */
  hostBotId: string;
  botFace: BotFaceLookup;
  now: number;
  /** Its detail is the one open. */
  current?: boolean;
  onOpen: (ref: BotTaskRef) => void;
}) {
  const view = botTaskView(task);
  const foreign = task.botId !== hostBotId;
  const owner = foreign ? botFace(task.botId) : null;
  const end = view.linePlace === 'end' ? view.line : view.since !== null ? relativeTime(view.since, now) : '';
  const below = view.linePlace === 'below' ? view.line : owner ? ownerWord(owner.name) : '';
  return (
    <button
      type="button"
      className="bot-task-row"
      data-state={task.state}
      data-lines={below ? 2 : 1}
      aria-current={current ? 'true' : undefined}
      onClick={() => onOpen(task.ref)}
    >
      <span className="bot-task-row__title" title={task.title}>
        {owner && <span className="bot-task-row__avatar" aria-hidden="true">{owner.avatar}</span>}
        {owner && <span className="sr-only">{`${ownerWord(owner.name)} `}</span>}
        <span className="bot-task-row__name">{task.title}</span>
      </span>
      <span className="bot-task-row__end" data-place={view.linePlace === 'end' ? 'step' : 'time'} title={end || undefined}>{end}</span>
      <BotTaskStateMark state={task.state} />
      {below && (
        <span className="bot-task-row__sub" data-tone={view.linePlace === 'below' ? task.state : 'owner'} title={below}
          // The owner's words are in the row's name already, before the title.
          aria-hidden={view.linePlace === 'below' ? undefined : true}>{below}</span>
      )}
      <span className="sr-only">{BOT_TASK_STATE_WORD[task.state]}</span>
    </button>
  );
}
