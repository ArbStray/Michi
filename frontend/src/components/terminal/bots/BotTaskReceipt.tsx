import type { BotReceiptOutput, BotTaskDto, BotTaskRef } from 'michi-shared';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { botTaskView } from '../../../state/bots/selectors';
import { ChevronRightIcon } from '../icons';
import { BOT_TASK_STATE_WORD, BotTaskStateMark, ownerWord, type BotFaceLookup } from './botTaskParts';
import './botTasks.css';

/**
 * A task in the main chat, where it was asked for (UI03): the whole row opens
 * it, with no Open button and no request buttons (D10: the card is in the
 * task). Its owner's avatar, its title, and at the row end the same line as
 * its Tasks row (D18d): the current step while it runs, else its state, with
 * the request or the error under the title. Done is one quiet line.
 *
 * Until the live task arrives it shows what the tool call returned: the
 * owner and the title.
 */
export function BotTaskReceipt({ receipt, task = null, hostBotId, botFace, current = false, onOpen }: {
  receipt: BotReceiptOutput;
  /** The live task, once known. */
  task?: BotTaskDto | null;
  /** The Bot whose main chat this is. */
  hostBotId: string;
  botFace: BotFaceLookup;
  /** Its task is the one open beside the chat. */
  current?: boolean;
  onOpen: (ref: BotTaskRef) => void;
}) {
  const phone = usePhoneLayout();
  const botId = task?.botId ?? receipt.botId;
  const owner = botFace(botId);
  const foreign = botId !== hostBotId;
  const view = task ? botTaskView(task) : null;
  const title = task?.title ?? receipt.title;
  const end = !view ? '' : view.linePlace === 'end' ? view.line : BOT_TASK_STATE_WORD[view.state];
  const own = foreign && owner ? ownerWord(owner.name) : '';
  const line = view?.linePlace === 'below' ? view.line : '';
  const sub = [own, line].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      className="bot-task-receipt"
      data-state={view?.state}
      data-compact={view?.state === 'done' && !sub ? 'true' : undefined}
      data-phone={phone || undefined}
      aria-current={current ? 'true' : undefined}
      onClick={() => onOpen(receipt.task)}
    >
      {owner && <span className="bot-task-receipt__avatar" aria-hidden="true">{owner.avatar}</span>}
      <span className="bot-task-receipt__body">
        <span className="bot-task-receipt__title" title={title}>{title}</span>
        {sub && <span className="bot-task-receipt__sub" data-tone={line ? view?.state : 'owner'} title={sub}>{sub}</span>}
      </span>
      {view && <span className="bot-task-receipt__end" data-place={view.linePlace === 'end' ? 'step' : 'state'} title={end}>{end}</span>}
      {view && <BotTaskStateMark state={view.state} />}
      <ChevronRightIcon size="sm" className="bot-task-receipt__chev" />
    </button>
  );
}
