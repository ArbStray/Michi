import React, { useId } from 'react';
import { motion, type TargetAndTransition } from 'motion/react';
import { DUR, EASE } from '../../../motion/tokens';
import { useHeightSettle } from '../../../motion/useHeightSettle';
import { Button } from '../../ui/controls';
import { HoverTip } from '../../ui/Popover';
import { ChatIcon, ClockIcon, MinusIcon } from '../icons';
import { AnswerBubble } from './AnswerBubble';
import type { AnswerReading } from './chatAsk';
import type { ChatBlockStrings } from './chatBlockLocale';
import { QuestionContext } from './QuestionContext';
import type { ChatBlockAnswer, ChatCardPhase } from './useChatBlockAnswer';

const RECEIPT_FADE: TargetAndTransition = { opacity: [0, 1], transition: { duration: DUR.enter, ease: EASE.out } };
const SETTLED = { opacity: 1 };

export function CardHandoff({ phase, loading, children }: { phase: ChatCardPhase; loading: boolean; children: React.ReactNode }) {
  const frame = React.useRef<HTMLDivElement>(null);
  const keyboard = React.useRef(false);
  const interactive = (phase === 'waiting' || phase === 'send-failed') && !loading;
  const ended = phase === 'submitted' || phase === 'answered-in-chat' || phase === 'pending' || phase === 'skipped';
  const [previous, setPrevious] = React.useState(interactive);
  const [handoffs, setHandoffs] = React.useState(0);
  if (previous !== interactive) {
    setPrevious(interactive);
    if (previous && ended && !keyboard.current) setHandoffs(handoffs + 1);
  }
  useHeightSettle(frame, String(handoffs));
  const arriving = ended && handoffs > 0 && !keyboard.current;
  return <motion.div ref={frame} initial={false} animate={arriving ? RECEIPT_FADE : SETTLED}
    data-card-handoff={arriving ? '' : undefined}
    onKeyDownCapture={event => { if (event.key === 'Enter' || event.key === ' ') keyboard.current = true; }}
    onPointerDownCapture={() => { keyboard.current = false; }}>
    {children}
  </motion.div>;
}

/**
 * The pieces every chat card is drawn from (the owner's decision,
 * 2026-12-23): a square card in a 1px line, its title, what it asks and a
 * footer that stays in view while the card is taller than the pane. A card is
 * there only while it waits, so nothing on it says so; an amber dot marks the
 * one field still empty. Answered, the card is gone and the answer is the
 * person's message (AnswerBubble); skipped or answered in the chat, it is one
 * quiet line. Focus moves to the root when an answer settles.
 */
export function CardRoot({ answer, labelledBy, describedBy, bare, gone, children }: {
  answer: Pick<ChatBlockAnswer, 'phase' | 'busy' | 'rootRef'>;
  labelledBy: string;
  /** What it says about its answer ("Skipped"): read with its name when focus lands on it. */
  describedBy?: string;
  /** With no frame: an ended card's line, or an answer in the card's place. */
  bare?: 'line' | 'answer';
  /** Its answer is a message in the transcript: nothing of the card is drawn. */
  gone?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      ref={answer.rootRef}
      className="t-cb-card"
      data-phase={answer.phase}
      data-bare={bare}
      data-gone={gone ? '' : undefined}
      data-busy={answer.busy ?? undefined}
      role="group"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-busy={answer.busy ? true : undefined}
      tabIndex={-1}
    >
      {children}
    </div>
  );
}

/** The head of a card: its title, then what a long question says around its ask (QuestionContext), or how many to pick. */
export function CardHead({ title, titleId, context, hint }: { title: string; titleId: string; context?: string; hint?: string }) {
  return (
    <div className="t-cb-head">
      <span className="t-cb-title" id={titleId}>{title}</span>
      {context && <QuestionContext text={context} />}
      {hint && <span className="t-cb-hint">{hint}</span>}
    </div>
  );
}

/**
 * An ended card with no answer of its own, as one quiet line: a mark, what it
 * asked, and Skipped or a link to the message the person answered with. While
 * a reply's stored answers load, only what it asked.
 */
export function EndedLine({ answer, s, question }: { answer: ChatBlockAnswer; s: ChatBlockStrings; question: string }) {
  const id = useId();
  const { phase } = answer;
  const inChat = phase === 'answered-in-chat';
  const ended = phase === 'skipped' || inChat;
  return (
    <CardRoot answer={answer} labelledBy={`${id}-title`} describedBy={ended ? `${id}-end` : undefined} bare="line">
      {phase === 'skipped' && <MinusIcon size="sm" className="t-cb-mark" />}
      {inChat && <ChatIcon size="sm" className="t-cb-mark" />}
      <span className="t-cb-line__q" id={`${id}-title`} title={question}>{question}</span>
      {ended && (
        <span className="t-cb-line__end" id={`${id}-end`}>
          {!inChat ? s.skipped : answer.showChatAnswer
            ? <button type="button" className="t-cb-link" onClick={answer.showChatAnswer}>{s.answeredInChatLink}</button>
            : s.answeredInChat}
        </span>
      )}
    </CardRoot>
  );
}

/**
 * An answered card. Its answer is the person's message, so once that message
 * is in the transcript the card keeps only a name for assistive tech and the
 * focus. Until then (it waits in the queue, or no message carries it) the
 * answer stands here; one that did not go out says so, with Send again.
 */
export function AnsweredCard({ answer, s, reading, sendTitle }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  reading: AnswerReading;
  /** The title the message is sent under again. */
  sendTitle: string;
}) {
  const id = useId();
  const failed = answer.phase === 'send-failed';
  const name = reading.title ?? reading.parts[0] ?? s.nextStep;
  return (
    <CardRoot answer={answer} labelledBy={`${id}-title`} describedBy={failed ? undefined : `${id}-end`} bare="answer" gone={!failed && answer.shownBy === 'message'}>
      <span id={`${id}-title`} className="t-cb-sr">{name}</span>
      {!failed && <span id={`${id}-end`} className="t-cb-sr">{answer.shownBy === 'queue' ? s.queued : s.submitted}</span>}
      {(failed || answer.shownBy !== 'message') && <AnswerBubble reading={reading} />}
      {!failed && answer.shownBy === 'queue' && <span className="t-cb-after" aria-hidden="true"><ClockIcon size="sm" />{s.queued}</span>}
      {failed && (
        <div className="t-cb-after">
          <FootNote key={answer.failedHere ? 'alert' : 'status'} text={s.sendFailed} urgent={answer.failedHere} />
          <Button ref={answer.resendRef} variant="ghost" size="decision" onClick={() => answer.resend(sendTitle)}>{s.sendAgain}</Button>
        </div>
      )}
    </CardRoot>
  );
}

/**
 * A failure. One the person's own press just caused is said as it happens;
 * one read from what is stored (a reload) is a status (ST-17).
 */
function FootNote({ text, urgent }: { text: string; urgent: boolean }) {
  return <p className="t-cb-note" role={urgent ? 'alert' : 'status'}>{text}</p>;
}

/** What a failed attempt says, if anything. */
function errorText(error: ChatBlockAnswer['error'], s: ChatBlockStrings): string | null {
  return error === 'save' ? s.saveFailed : error === 'skip' ? s.skipFailed : error === 'send' ? s.sendFailedUnsaved : null;
}

/** The card's one primary action (Send, Vote): its label, and whether there is anything to send yet. */
interface PrimaryAction {
  label: string;
  /** Nothing to send yet (a poll with nothing picked): the disabled primary look (ST-11). */
  disabled?: boolean;
  onPress: () => void;
}

/**
 * The waiting card's footer: what went wrong, if anything, over Skip and the
 * one primary action. What the primary action sends is not drawn: it is the
 * button's tip and, hidden, its description. Buttons have no primary action:
 * each says what it sends, and each is an action. An answer being changed
 * says what sending it again does, and Skip is Cancel.
 */
export function WaitingFoot({ answer, s, sends, sendsId, primary, onSkip }: {
  answer: ChatBlockAnswer;
  s: ChatBlockStrings;
  sends?: string;
  sendsId?: string;
  primary?: PrimaryAction;
  onSkip: () => void;
}) {
  const failed = errorText(answer.error, s);
  const { editing } = answer;
  const described = !failed && sends !== undefined && sendsId ? sendsId : undefined;
  const submit = primary && (
    <Button variant="primary" size="decision" busy={answer.busy === 'submit'} busyLabel={s.sending} disabled={primary.disabled || editing?.blocked}
      aria-disabled={answer.busy === 'skip' || undefined} aria-describedby={described}
      onClick={() => { if (!answer.busy) primary.onPress(); }}>
      {primary.label}
    </Button>
  );
  return (
    <div className="t-cb-foot">
      {failed && <FootNote text={failed} urgent />}
      {editing && <p className="t-cb-note" data-quiet="">{editing.note}</p>}
      {described && <span id={sendsId} className="t-cb-sr">{sends}</span>}
      <div className="t-cb-foot__actions">
        <Button variant="ghost" size="decision" busy={answer.busy === 'skip'} busyLabel={s.skipping} aria-disabled={answer.busy === 'submit' || undefined}
          onClick={() => { if (!answer.busy) onSkip(); }}>
          {editing ? s.cancel : s.skip}
        </Button>
        {submit && (described && sends?.trim() ? <HoverTip label={sends}>{submit}</HoverTip> : submit)}
      </div>
    </div>
  );
}

/** What a poll, a choice or buttons offer, as text: a card shown where it cannot be answered. */
export function ReadOnlyList({ items }: { items: ReadonlyArray<{ label: string; description?: string }> }) {
  return (
    <ul className="t-cb-ro">
      {items.map((item, i) => <li key={i}><span>{item.label}</span>{item.description && <span className="t-cb-ro__desc"> — {item.description}</span>}</li>)}
    </ul>
  );
}

/** Under a card shown where it cannot be answered. */
export function CantAnswer({ s }: { s: ChatBlockStrings }) {
  return <p className="t-cb-ro__why">{s.cantAnswer}</p>;
}
