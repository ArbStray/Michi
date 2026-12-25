import { useEffect, useId, useState } from 'react';
import { blockSubmissionSignature, formFieldInitialValue } from 'michi-shared';
import { useUnsent } from '../../../state/unsent';
import type { FieldRaw } from '../content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import { AnswerList } from './AnswerBubble';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { AnsweredCard, CantAnswer, CardHandoff, CardHead, CardRoot, EndedLine, WaitingFoot } from './ChatBlockCard';
import { ChatField, chatAnswerOf, fieldProblem, fieldStart, fieldValueText, settledRaw } from './ChatFields';
import { formMessage, readAnswer, type ChatForm } from './chatAsk';
import { useChatBlockAnswer, type ChatCardHost, type ChatBlockAnswer } from './useChatBlockAnswer';

/**
 * A form in a chat reply: its title, its fields (ChatFields) as the agent
 * filled them in, and a footer that sends `prompt` with the answers in the
 * person's name; a pick may be answered in the person's own words. Nothing is
 * required in a reply (the owner's decision, 2026-11-16): an empty field goes
 * as empty. A value that cannot be read is turned back under its field, and
 * focus goes to the first.
 */
export function ChatFormCard(props: { form: ChatForm; host: ChatCardHost }) {
  const answer = useChatBlockAnswer({ block: props.form, ...props.host });
  return <CardHandoff phase={answer.phase} loading={answer.loading}><FormContents form={props.form} answer={answer} host={props.host} /></CardHandoff>;
}

/** What a form holds before it is sent: each field's control, and the person's own words for a pick. */
interface UnsentForm { raw: FieldRaw[]; own: string[] }

/** `host`: where the card is, which keeps what is not sent yet; `from`: a sent answer to start from (AnswerEditor), in place of the agent's defaults and kept nowhere. */
export function FormContents({ form, answer, host, from }: { form: ChatForm; answer: ChatBlockAnswer; host?: ChatCardHost; from?: unknown }) {
  const { fields, title } = form;
  const [{ raw, own }, setUnsent] = useUnsent<UnsentForm>(host?.messageId ? host.nodeId : undefined, `form ${host?.messageId} ${blockSubmissionSignature(form)} ${form.id}`, () => {
    const sent = from && typeof from === 'object' ? from as Record<string, unknown> : null;
    const start = fields.map((field) => fieldStart(field, sent ? (Object.hasOwn(sent, field.key) ? sent[field.key] : null) : formFieldInitialValue(field)));
    return { raw: start.map((each) => each.raw), own: start.map((each) => each.own) };
  });
  const setRaw = (next: (was: FieldRaw[]) => FieldRaw[]) => setUnsent((was) => ({ ...was, raw: next(was.raw) }));
  const setOwn = (next: (was: string[]) => string[]) => setUnsent((was) => ({ ...was, own: next(was.own) }));
  const answered = answer.phase === 'submitted' || answer.phase === 'skipped' || answer.phase === 'answered-in-chat';
  useEffect(() => { if (answered) setUnsent(undefined); }, [answered, setUnsent]);
  const [errors, setErrors] = useState<ReadonlyMap<number, string>>(() => new Map());
  const id = useId();
  const titleId = `${id}-title`;
  const fieldId = (i: number) => `${id}-f${i}`;

  const set = (i: number, value: FieldRaw) => {
    setRaw((was) => was.map((old, j) => (j === i ? value : old)));
    if (errors.has(i)) setErrors((was) => { const next = new Map(was); next.delete(i); return next; });
  };
  const submit = () => {
    if (answer.busy) return;
    const settled = fields.map((field, i) => settledRaw(field, raw[i]));
    const problems = new Map(fields.flatMap((field, i) => {
      const problem = fieldProblem(field, settled[i], s);
      return problem ? [[i, problem] as const] : [];
    }));
    setRaw(() => settled);
    setErrors(problems);
    const first = [...problems.keys()][0];
    if (first !== undefined) { document.getElementById(fieldId(first))?.focus(); return; }
    // Keys are the model's words: built by entries, so a key like __proto__ is a key and nothing more.
    const values = Object.fromEntries(fields.map((field, i) => [field.key, chatAnswerOf(field, settled[i], own[i])]));
    answer.submit(values, formMessage(form, values), title);
  };
  switch (answer.phase) {
    case 'skipped':
    case 'answered-in-chat':
    case 'pending':
      return <EndedLine answer={answer} s={s} question={title} />;
    case 'submitted':
    case 'send-failed':
      return <AnsweredCard answer={answer} s={s} reading={readAnswer({ kind: 'form', form }, answer.answer?.value)} sendTitle={title} />;
    case 'preview':
      // A thread that cannot answer: what the form asks, as text, each field at its starting value.
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={title} titleId={titleId} />
          <AnswerList rows={fields.map((field) => ({ label: field.label, value: fieldValueText(field, formFieldInitialValue(field), s) }))} />
          <CantAnswer s={s} />
        </CardRoot>
      );
    default:
      return (
        <CardRoot answer={answer} labelledBy={titleId}>
          <CardHead title={title} titleId={titleId} />
          <div className="t-cb-form">
            {fields.map((field, i) => (
              <ChatField key={i} id={fieldId(i)} field={field} value={raw[i]} onChange={(value) => set(i, value)}
                own={own[i]} onOwn={(next) => setOwn((was) => was.map((old, j) => (j === i ? next : old)))} error={errors.get(i)}
                busy={!!answer.busy} onEnter={submit} s={s} />
            ))}
          </div>
          <WaitingFoot answer={answer} s={s} sends={form.prompt} sendsId={`${id}-sends`}
            primary={{ label: form.submitLabel?.trim() || s.submit, onPress: submit }} onSkip={answer.skip} />
        </CardRoot>
      );
  }
}
