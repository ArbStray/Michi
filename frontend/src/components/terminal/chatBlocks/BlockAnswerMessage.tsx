import { useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { ChatMessage } from '../../../state/chatTypes';
import { isImeComposing } from '../../../lib/ime';
import { ChatBlocksHostContext } from '../ChatBlocksView';
import { ActionsContents } from './ChatActionsCard';
import { AnswerBubble } from './AnswerBubble';
import { answerFromMessage, chatAskOf, readAnswer, type ChatAsk } from './chatAsk';
import { ChoiceContents } from './ChatChoiceCard';
import { FormContents } from './ChatFormCard';
import type { ChatBlockAnswer } from './useChatBlockAnswer';

/**
 * What an answering message answered and with what: the block from the reply
 * it names (chatBlockFollowUps), the answer from the message's own words.
 * Null where the reply is not here or the words were rewritten, so the
 * message shows as it was written.
 */
function useBlockAnswer(message: ChatMessage): { ask: ChatAsk; value: unknown } | null {
  const block = useContext(ChatBlocksHostContext)?.followUps?.answers.get(message.id);
  return useMemo(() => {
    const ask = block && chatAskOf(block);
    const value = ask ? answerFromMessage(ask, message.text) : undefined;
    return ask && value !== undefined ? { ask, value } : null;
  }, [block, message.text]);
}

/** A message that answered a card, as the answer (AnswerBubble); `plain` where it cannot be read back. */
export function BlockAnswerMessage({ message, lang, onEdit, plain }: { message: ChatMessage; lang?: string; onEdit?: () => void; plain: ReactNode }) {
  const read = useBlockAnswer(message);
  return read ? <AnswerBubble reading={readAnswer(read.ask, read.value)} lang={lang} onEdit={onEdit} /> : plain;
}

/** That message being changed: its card again, starting from what was sent; `plain` edits the words where it cannot be read back. */
export function BlockAnswerEditor({ message, note, blocked, onSave, onCancel, plain }: {
  message: ChatMessage;
  /** What sending it again does, or why it cannot be sent now. */
  note: string;
  blocked: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  plain: ReactNode;
}) {
  const read = useBlockAnswer(message);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resendRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { rootRef.current?.focus({ preventScroll: true }); }, []);
  if (!read) return plain;
  const { ask, value } = read;
  const answer: ChatBlockAnswer = {
    phase: 'waiting', loading: false, busy: null, error: null, failedHere: false, answer: null, shownBy: null, showChatAnswer: null,
    editing: { note, blocked },
    submit: (_value, text) => {
      if (blocked) return;
      if (text.trim() === message.text.trim()) onCancel();
      else onSave(text.trim());
    },
    skip: onCancel, resend: () => {}, rootRef, resendRef,
  };
  return (
    <div className="t-chat-blocks" onKeyDown={(event) => { if (event.key === 'Escape' && !isImeComposing(event)) { event.preventDefault(); onCancel(); } }}>
      <div className="t-chat-blocks__card">
        {ask.kind === 'form' ? <FormContents form={ask.form} answer={answer} from={value} />
          : ask.kind === 'actions' ? <ActionsContents actions={ask.actions} answer={answer} />
            : <ChoiceContents ask={ask} answer={answer} from={value} />}
      </div>
    </div>
  );
}
