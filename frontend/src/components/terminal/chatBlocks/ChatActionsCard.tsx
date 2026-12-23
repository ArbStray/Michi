import { useId, useState } from 'react';
import { BusyLabel } from '../../ui/controls';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnsweredCard, CantAnswer, CardHandoff, CardHead, CardRoot, EndedLine, ReadOnlyList, WaitingFoot } from './ChatBlockCard';
import { tileStyle } from './cardTiles';
import { promptOf, readAnswer, type ChatActions } from './chatAsk';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';

/**
 * Next-step buttons in a chat reply: unlike the options a poll picks from,
 * each is bordered and carries ↵, since one press sends. A button's label is
 * over the words it sends in the person's name, whole, so what a press says
 * is read before it is pressed; buttons that send only their label are a row
 * of compact ones instead. The reply's lead-in asks the question, so the card
 * is titled Next step; its footer holds only Skip. A press stores which
 * button it was and sends its prompt.
 */
export function ChatActionsCard(props: { actions: ChatActions; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: props.actions, ...props.host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><ActionsContents actions={props.actions} answer={answer} /></CardHandoff>;
}

export function ActionsContents({ actions, answer }: { actions: ChatActions; answer: ChatBlockAnswer }) {
  const [pressed, setPressed] = useState<number | null>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const { buttons } = actions;

  const press = (i: number) => {
    if (answer.busy || answer.editing?.blocked) return;
    const button = buttons[i];
    setPressed(i);
    answer.submit({ button: i, label: button.label }, button.prompt, button.label);
  };
  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <EndedLine answer={answer} s={s} question={s.nextStep} />;
    case 'submitted':
    case 'send-failed': {
      const reading = readAnswer({ kind: 'actions', actions }, answer.answer?.value);
      return <AnsweredCard answer={answer} s={s} reading={reading} sendTitle={reading.parts[0] ?? ''} />;
    }
    case 'preview':
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={s.nextStep} titleId={titleId} />
          <ReadOnlyList items={buttons.map((button) => ({ label: button.label, description: promptOf(button) }))} />
          <CantAnswer s={s} />
        </CardRoot>
      );
    default: {
      const flow = !buttons.some(promptOf);
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={s.nextStep} titleId={titleId} />
          <div className="t-cb-acts t-cb-tiles" data-flow={flow ? '' : undefined} style={flow ? undefined : tileStyle(buttons.length)}>
            {buttons.map((button, i) => {
              const sending = answer.busy === 'submit' && pressed === i;
              const prompt = promptOf(button);
              return (
                <button key={i} type="button" className="t-cb-act" aria-disabled={answer.busy || answer.editing?.blocked ? true : undefined} aria-busy={sending || undefined}
                  onClick={() => press(i)}>
                  <span className="t-cb-act__head">
                    <span className="t-cb-act__label">{button.label}</span>
                    {/* ↵ and Sending… share one cell, so the card keeps its width while it sends (ST-13). */}
                    <span className="t-cb-act__go" aria-hidden={sending ? undefined : true}>
                      <BusyLabel busy={sending} label={s.sending}>↵</BusyLabel>
                    </span>
                  </span>
                  {prompt && <span className="t-cb-act__prompt">{prompt}</span>}
                </button>
              );
            })}
          </div>
          <WaitingFoot answer={answer} s={s} onSkip={answer.skip} />
        </CardRoot>
      );
    }
  }
}
