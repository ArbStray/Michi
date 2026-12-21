import { useContext, type ReactNode } from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { CloseIcon, CornerDownRightIcon } from '../icons';
import { BotDetailBack, BotIconAction, BotOwnerChip, BotSourceLine, type BotFaceLookup, type BotSource } from './botTaskParts';
import { BotTaskPlacementContext } from './BotMode';
import './botTasks.css';

/**
 * A branch of a Bot's conversation, opened where a task opens: the Bot's
 * right column, or a phone page (D8; owner 2026-12-18). Its head is a task's
 * without what only a task has: one Back (to what the column showed before),
 * Close, its title, "{Bot}'s" when it is another Bot's (D6), and the line it
 * came from: the Bot's main chat, a task, or the branch above it. A phone
 * page's Back is the shell's, so its title has the row.
 */
export function BotBranchDetail({ title, owner, botFace, source, backLabel = 'Tasks', onBack, onClose, onOpenBot, onOpenSource, conversation }: {
  title: string;
  /** The Bot whose branch this is, when it is not the column's. */
  owner: { botId: string } | null;
  botFace: BotFaceLookup;
  source: BotSource | null;
  /** "Tasks", "Ledger", or the title of the task or branch opened before this one. */
  backLabel?: string;
  /** Absent on a phone page, whose Back is the shell's. */
  onBack?: () => void;
  onClose?: () => void;
  /** Opens a Bot's main chat. */
  onOpenBot: (botId: string) => void;
  onOpenSource?: () => void;
  /** The branch's messages and composer; it gets the line the branch came from to place above them. */
  conversation: (lead: ReactNode) => ReactNode;
}) {
  const phone = usePhoneLayout();
  const placement = useContext(BotTaskPlacementContext);
  const face = owner ? botFace(owner.botId) : null;
  const heading = (
    <>
      <span className="bot-task-detail__branch-mark" aria-hidden="true"><CornerDownRightIcon size="sm" /></span>
      <h2 className="bot-task-detail__title" title={title}>{title}</h2>
    </>
  );
  return (
    <section className="bot-task-detail" aria-label={title} data-phone={phone || undefined} data-placement={placement}>
      {onBack || onClose ? (
        <>
          <header className="bot-task-detail__head">
            {onBack && <BotDetailBack label={backLabel} onBack={onBack} />}
            <span className="bot-tasks__spacer" />
            {onClose && <BotIconAction label="Close" onClick={onClose}><CloseIcon /></BotIconAction>}
          </header>
          <div className="bot-task-detail__titlebar">{heading}</div>
        </>
      ) : (
        <header className="bot-task-detail__head" data-one-row="">{heading}</header>
      )}
      {owner && face && <BotOwnerChip owner={face} onOpen={() => onOpenBot(owner.botId)} />}
      {conversation(source ? <div className="bot-task-lead"><BotSourceLine source={source} botFace={botFace} onOpen={onOpenSource} /></div> : null)}
    </section>
  );
}
