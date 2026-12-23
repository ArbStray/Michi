import { useEffect, useId, useMemo } from 'react';
import { blockSubmissionSignature } from 'michi-shared';
import { useUnsent } from '../../../state/unsent';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnsweredCard, CantAnswer, CardHandoff, CardHead, CardRoot, EndedLine, ReadOnlyList, WaitingFoot } from './ChatBlockCard';
import { OptionList, optionLayout } from './ChatOptions';
import { ownWordsOf, placesOf, readAnswer, type ChatPick } from './chatAsk';
import { askOf, optionView } from './questionText';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';

/**
 * A poll (one pick, or several with `multi`) or a choice in a chat reply: the
 * question (a long one as its ask, with the rest under it), its options one a
 * row (days as a strip), the person's own answer, and Vote (Send for a
 * choice) in the footer. What is stored and sent is the option as written: a
 * poll stores the picked places in option order, a choice the one place, as
 * the page renderers did, and an own answer goes as its words, after a poll's
 * places or in place of a choice's.
 */
export function ChatChoiceCard({ ask, host }: { ask: ChatPick; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: ask.block, ...host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><ChoiceContents ask={ask} answer={answer} host={host} /></CardHandoff>;
}

/** What was picked and typed, not sent yet: kept while the reader is away (useUnsent). */
interface UnsentChoice { picked: number[]; own: string }

/** `host`: where the card is, which keeps what is not sent yet; `from`: a sent answer to start from (AnswerEditor), kept nowhere. */
export function ChoiceContents({ ask, answer, host, from }: { ask: ChatPick; answer: ChatBlockAnswer; host?: ChatCardHost; from?: unknown }) {
  const { kind, block, question, options, multi, preset } = ask;
  const [{ picked, own }, setUnsent] = useUnsent<UnsentChoice>(host?.messageId ? host.nodeId : undefined, `choice ${host?.messageId} ${blockSubmissionSignature(block)} ${String(block.id)}`,
    () => (from !== undefined
      ? { picked: placesOf(ask, from), own: ownWordsOf(ask, from).join(', ') }
      : { picked: preset !== undefined && options[preset] !== undefined ? [preset] : [], own: '' }));
  const answered = answer.phase === 'submitted' || answer.phase === 'skipped' || answer.phase === 'answered-in-chat';
  useEffect(() => { if (answered) setUnsent(undefined); }, [answered, setUnsent]);
  // A single pick is either an option or the person's own words: picking an option sets the words aside, typing drops the option.
  const ownOn = own.trim() !== '' && (multi || picked.length === 0);
  const id = useId();
  const titleId = `${id}-title`;
  const asked = useMemo(() => askOf(question), [question]);
  const title = asked?.ask ?? question;
  const labels = (places: readonly number[]) => places.map((i) => options[i]);
  const choose = (i: number, on: boolean) => {
    if (answer.busy) return;
    setUnsent((was) => ({
      picked: multi ? (on ? [...was.picked.filter((j) => j !== i), i] : was.picked.filter((j) => j !== i)) : on ? [i] : [],
      own: !multi && on ? '' : was.own,
    }));
  };
  const typeOwn = (text: string) => {
    if (answer.busy) return;
    setUnsent((was) => ({ picked: !multi && text.trim() ? [] : was.picked, own: text }));
  };
  const vote = () => {
    if (answer.busy || (picked.length === 0 && !ownOn)) return;
    const places = options.flatMap((_, i) => (picked.includes(i) ? [i] : []));
    const words = ownOn ? [own.trim()] : [];
    const value = kind === 'poll' ? [...places, ...words] : words.length ? words[0] : places[0];
    answer.submit(value, s.pickSentence(question, [...labels(places), ...words]), question);
  };

  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <EndedLine answer={answer} s={s} question={title} />;
    case 'submitted':
    case 'send-failed':
      return <AnsweredCard answer={answer} s={s} reading={readAnswer(ask, answer.answer?.value)} sendTitle={question} />;
    case 'preview':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={title} titleId={titleId} context={asked?.context} />
          <ReadOnlyList items={options.map(optionView)} />
          <CantAnswer s={s} />
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={title} titleId={titleId} context={asked?.context} hint={multi ? s.pickAny : undefined} />
          <OptionList id={id} options={options} layout={optionLayout(options) === 'strip' ? 'strip' : 'rows'} multi={multi}
            picked={(i) => picked.includes(i)} onPick={choose} own={own} ownOn={ownOn} onOwn={typeOwn} ownLabel={s.ownLabel}
            labelledBy={titleId} busy={!!answer.busy} onEnter={vote} s={s} />
          <WaitingFoot answer={answer} s={s} sends={multi ? s.sendsPicks : s.sendsPick} sendsId={`${id}-sends`}
            primary={{ label: kind === 'poll' ? s.vote : s.submit, disabled: picked.length === 0 && !ownOn, onPress: vote }} onSkip={answer.skip} />
        </CardRoot>
      );
  }
}
