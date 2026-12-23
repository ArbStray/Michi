import { useId, useState } from 'react';
import { Button } from '../../ui/controls';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import type { AnswerReading } from './chatAsk';

/** Labels and their values on two columns: an opened answer, and a form shown where it cannot be answered. */
export function AnswerList({ rows, id }: { rows: ReadonlyArray<{ label: string; value: string }>; id?: string }) {
  return (
    <dl className="t-cb-kv" id={id}>
      {rows.map((row, i) => (
        <div key={i} className="t-cb-kv__row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * An answer to a card as the person's own message (the owner's decision,
 * 2026-12-23): what was asked in the quieter ink over the answer in brief. A
 * form's opens to every field, a Next step's to the words it sent, with Edit
 * where the message can be changed. The transcript draws it for the message
 * that carried the answer; the card's own place draws it while none does.
 */
export function AnswerBubble({ reading, onEdit, lang }: { reading: AnswerReading; onEdit?: () => void; lang?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { title, parts, rows, detail } = reading;
  const opens = !!rows?.length || !!detail;
  const head = (
    <>
      {title && <span className="t-cb-answer__title">{title}</span>}
      {!(open && rows) && (
        <span className="t-cb-answer__text" data-quiet={parts.length ? undefined : ''}>
          {parts.length ? parts.map((part, i) => (
            // A short part keeps to one line; the dot stays with the part before it.
            <span key={i}>{i > 0 && ' '}<span className={part.length <= 22 ? 't-cb-answer__part' : undefined}>{part}{i < parts.length - 1 && ' ·'}</span></span>
          )) : s.noAnswers}
        </span>
      )}
    </>
  );
  return (
    <div className="terminal-message terminal-message-user t-cb-answer" lang={lang}>
      {opens
        ? <button type="button" className="t-cb-answer__head" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{head}</button>
        : <div className="t-cb-answer__head">{head}</div>}
      {open && rows && <AnswerList rows={rows} id={id} />}
      {open && !rows && detail && <p className="t-cb-answer__detail" id={id}>{detail}</p>}
      {open && onEdit && <Button variant="ghost" size="decision" className="t-cb-answer__edit" onClick={onEdit}>{s.edit}</Button>}
    </div>
  );
}
