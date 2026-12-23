import type React from 'react';
import { DatePickerInput, DatesProvider } from '@mantine/dates';
import { formFieldValueText, isCalendarDay, isTimeOfDay, type FormField, type FormFieldValue } from 'michi-shared';
import { answerOf, blankValue, type FieldRaw } from '../content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import { MichiMantine } from '../content/page/mantine/MichiMantine';
import { isImeComposing } from '../../../lib/ime';
import { SEGMENTED_MAX, Segmented } from '../../ui/Segmented';
import { CalendarIcon, MinusIcon, PlusIcon } from '../icons';
import type { ChatBlockStrings } from './chatBlockLocale';
import { OptionList, optionLayout } from './ChatOptions';
import { textWidth } from './questionText';

/**
 * A chat form's fields (the owner's decision, 2026-12-23): a pick shows its
 * options (ChatOptions), a whole number of a short range is a stepper, a few
 * slider steps a segmented control, and the rest are boxes in the card's
 * quiet fill. Only the date keeps Mantine's picker, which Michi has no
 * primitive for, drawn to the same box. On a phone each label is over its
 * control; on a wide card the labels are a column at the left, except over
 * options one a row or a label too long for it. The help is under the
 * control, an error in the help's place. Nothing is required: a chat form
 * sends whatever is filled in (the owner's decision, 2026-11-16), and only a
 * value that cannot be read (a word in a number box, 25:00) is turned back.
 */

/** The most stops a number takes as a stepper: past it, typing is quicker. */
const STEPPER_MAX = 20;
/** A label wider than this (Latin-letter units) goes over its control on a wide card too. */
const LABEL_COLUMN = 24;

/** A number field's range where a stepper covers it; null for an open, long or uneven one. */
export function stepperRange(field: FormField): { min: number; max: number; step: number } | null {
  if (field.type !== 'number' || field.min === undefined || field.max === undefined) return null;
  const { min, max, step = 1 } = field;
  if (![min, max, step].every(Number.isInteger) || step < 1 || (max - min) % step !== 0 || (max - min) / step > STEPPER_MAX) return null;
  return { min, max, step };
}

/**
 * A slider's stops (min, min + step, …, max) where there are at most
 * SEGMENTED_MAX of them, drawn as a segmented control; null for more, or for
 * a range its step does not divide.
 */
export function sliderStops(field: FormField): number[] | null {
  if (field.type !== 'slider' || field.min === undefined || field.max === undefined) return null;
  const { min, max } = field;
  const step = field.step ?? 1;
  const span = (max - min) / step;
  const count = Math.round(span);
  if (!(step > 0) || Math.abs(span - count) > 1e-9 || count < 1 || count + 1 > SEGMENTED_MAX) return null;
  return Array.from({ length: count + 1 }, (_, k) => Number((min + k * step).toFixed(10)));
}

/** A number box's range, shown quietly inside it: "1–50", "≥ 0", "≤ 10"; none where it has no bounds. */
export function rangeText(field: FormField): string | undefined {
  const { min, max } = field;
  if (min !== undefined && max !== undefined) return `${min}–${max}`;
  if (min !== undefined) return `≥ ${min}`;
  if (max !== undefined) return `≤ ${max}`;
  return undefined;
}

/**
 * What a time box keeps of what is typed: digits and one colon, four digits
 * at most without it. It guesses nothing while typing (745 could be 7:45 or
 * 74:5); settledTime reads it once the box is left or sent.
 */
export function typedTime(text: string): string {
  const kept = text.replace(/[^\d:]/g, '');
  const colon = kept.indexOf(':');
  const once = colon < 0 ? kept : kept.slice(0, colon + 1) + kept.slice(colon + 1).replace(/:/g, '');
  return once.slice(0, colon < 0 ? 4 : 5);
}

/** A typed time as HH:mm where it reads as one (7:45, 745, 0745, 7); anything else as typed. */
export function settledTime(text: string): string {
  const t = text.trim();
  const parts = /^(\d{1,2})(?::?(\d{2}))?$/.exec(t);
  if (!parts) return t;
  const time = `${parts[1].padStart(2, '0')}:${parts[2] ?? '00'}`;
  return isTimeOfDay(time) ? time : t;
}

/** A number box's text held inside the field's range, as Mantine's box did on leaving it; what is not a number stays as typed. */
export function settledNumber(field: FormField, text: string): string {
  const t = text.trim();
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return t;
  const held = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n));
  return held === n ? t : String(held);
}

/** What the box holds once its text has settled (on leaving it, and on submit). */
export function settledRaw(field: FormField, raw: FieldRaw): FieldRaw {
  if (typeof raw !== 'string') return raw;
  if (field.type === 'number') return settledNumber(field, raw);
  if (field.type === 'time') return settledTime(raw);
  return raw;
}

/** Why a filled-in value cannot be sent; an empty one always can. */
export function fieldProblem(field: FormField, raw: FieldRaw, s: ChatBlockStrings): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  if (field.type === 'number' && !Number.isFinite(Number(raw.trim()))) return s.badNumber;
  if (field.type === 'time' && !isTimeOfDay(settledTime(raw))) return s.badTime;
  return undefined;
}

/** A stored answer as a person reads it: `3 nights`, `Yes`, `Red, Blue`; "—" for none. */
export function fieldValueText(field: FormField, value: unknown, s: ChatBlockStrings): string {
  if (typeof value === 'boolean') return value ? s.yes : s.no;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').join(', ') || '—';
  if (typeof value === 'number') return Number.isFinite(value) ? formFieldValueText(field, value) : '—';
  if (typeof value === 'string') return value.trim() ? value : '—';
  return '—';
}

/** What a chat form's field sends: answerOf's value, with the person's own words in place of a select's option and after a multiselect's. */
export function chatAnswerOf(field: FormField, raw: FieldRaw, own: string): FormFieldValue {
  const words = own.trim();
  if (field.type === 'select' && words) return words;
  const value = answerOf(field, raw);
  return field.type === 'multiselect' && words && Array.isArray(value) ? [...value.filter((option) => option !== words), words] : value;
}

/** A sent answer back in its control, to be changed: an option as itself, what no option names as the person's own words. */
export function fieldStart(field: FormField, value: unknown): { raw: FieldRaw; own: string } {
  const options = field.options ?? [];
  if (field.type === 'select' && typeof value === 'string') return options.includes(value) ? { raw: value, own: '' } : { raw: null, own: value };
  if (field.type === 'multiselect' && Array.isArray(value)) {
    const words = value.filter((item): item is string => typeof item === 'string');
    return { raw: words.filter((item) => options.includes(item)), own: words.filter((item) => !options.includes(item)).join(', ') };
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return { raw: value, own: '' };
  return { raw: field.type === 'number' ? '' : blankValue({ ...field, default: undefined }), own: '' };
}

const pct = (field: FormField, value: number) => {
  const min = field.min ?? 0;
  const span = (field.max ?? 100) - min;
  return span > 0 ? `${Math.min(100, Math.max(0, ((value - min) / span) * 100))}%` : '0%';
};

export interface ChatFieldProps {
  id: string;
  field: FormField;
  value: FieldRaw;
  onChange: (value: FieldRaw) => void;
  /** The person's own words for a select or a multiselect; other fields have none. */
  own: string;
  onOwn: (own: string) => void;
  /** Said under the control in place of its help, which marks it invalid. */
  error?: string;
  /** The card is sending: the value holds still. */
  busy?: boolean;
  onEnter: () => void;
  s: ChatBlockStrings;
}

export function ChatField({ id, field, value, onChange, own, onOwn, error, busy, onEnter, s }: ChatFieldProps) {
  const noteId = `${id}-note`;
  const described = error || field.help ? noteId : undefined;
  const note = error
    ? <p className="t-cb-error" id={noteId}>{error}</p>
    : field.help ? <p className="t-cb-help" id={noteId}>{field.help}</p> : null;
  const change = (next: FieldRaw) => { if (!busy) onChange(next); };
  const enter = (multiline: boolean) => (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
    if (multiline && !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    onEnter();
  };
  const box = { id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined, readOnly: busy || undefined };
  const labelId = `${id}-label`;
  const label = <label className="t-cb-label" id={labelId} htmlFor={id}>{field.label}</label>;
  const wrap = (control: React.ReactNode, labelled: React.ReactNode = label, look: { stack?: boolean; inline?: boolean; need?: boolean } = {}) => (
    <div className="t-cb-field" data-stack={look.stack || textWidth(field.label) > LABEL_COLUMN ? '' : undefined}
      data-inline={look.inline ? '' : undefined} data-need={look.need ? '' : undefined}>
      {labelled}{control}{note}
    </div>
  );

  switch (field.type) {
    case 'checkbox':
      // A native box with its label beside it, not a switch.
      return wrap(
        <label className="t-cb-check">
          <input type="checkbox" className="t-cb-checkbox" id={id} aria-describedby={described} checked={value === true}
            onChange={(event) => change(event.currentTarget.checked)} />
          <span>{field.label}</span>
        </label>,
        null,
      );
    case 'select':
    case 'multiselect': {
      const multi = field.type === 'multiselect';
      const options = field.options ?? [];
      const layout = optionLayout(options);
      const ownOn = own.trim() !== '';
      const ticked = Array.isArray(value) ? value : [];
      const picked = (i: number) => (multi ? ticked.includes(options[i]) : !ownOn && value === options[i]);
      const pick = (i: number, on: boolean) => {
        if (busy) return;
        if (multi) { onChange(on ? options.filter((option) => option === options[i] || ticked.includes(option)) : ticked.filter((option) => option !== options[i])); return; }
        onOwn('');
        onChange(on ? options[i] : null);
      };
      return wrap(
        <OptionList id={id} options={options} layout={layout} multi={multi} picked={picked} onPick={pick} own={own} ownOn={ownOn}
          onOwn={onOwn} ownLabel={`${field.label}: ${s.ownLabel}`} labelledBy={labelId} describedBy={described} busy={busy} onEnter={onEnter} s={s} />,
        <span className="t-cb-label"><span id={labelId}>{field.label}</span>{multi && <span className="t-cb-hint">{s.pickAny}</span>}</span>,
        { stack: layout === 'rows', need: !ownOn && !options.some((_, i) => picked(i)) },
      );
    }
    case 'slider': {
      const current = typeof value === 'number' ? value : field.min ?? 0;
      const stops = sliderStops(field);
      if (stops) {
        // A few steps read as a segmented control: each stop one segment, the unit after them.
        return wrap(
          <div className="t-cb-seg">
            <Segmented label={field.label} labelledBy={labelId} describedBy={described} tone="accent"
              opts={stops.map((stop) => String(stop))} value={typeof value === 'number' ? String(value) : ''}
              onChange={(next) => change(Number(next))} />
            {field.unit && <span className="t-cb-unit__text">{field.unit}</span>}
          </div>,
          <span className="t-cb-label" id={labelId}>{field.label}</span>,
        );
      }
      const shown = formFieldValueText(field, current);
      return wrap(
        <div className="t-cb-slider">
          <input type="range" className="t-cb-range" id={id} aria-describedby={described} min={field.min} max={field.max} step={field.step ?? 'any'} value={current}
            aria-valuetext={shown} style={{ '--pct': pct(field, current) } as React.CSSProperties}
            onChange={(event) => change(Number(event.currentTarget.value))} />
          <output htmlFor={id} aria-hidden="true">{shown}</output>
        </div>,
      );
    }
    case 'date':
      return wrap(
        <MichiMantine>
          <DatesProvider settings={{ locale: 'en', firstDayOfWeek: 1 }}>
            <DatePickerInput
              id={id}
              className="t-cb-date t-cb-control"
              size="xs"
              aria-describedby={described}
              value={isCalendarDay(value) ? value : null}
              onChange={(next) => change(typeof next === 'string' && next ? next : null)}
              valueFormat="YYYY-MM-DD"
              placeholder={s.datePlaceholder}
              leftSection={<CalendarIcon size="md" />}
              leftSectionPointerEvents="none"
              clearable
              readOnly={busy}
            />
          </DatesProvider>
        </MichiMantine>,
      );
    case 'time':
      return wrap(
        <input type="text" className="ui-input t-cb-input t-cb-control" {...box} inputMode="numeric" autoComplete="off" spellCheck={false}
          placeholder={s.timePlaceholder} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(typedTime(event.currentTarget.value))}
          onBlur={(event) => { const settled = settledTime(event.currentTarget.value); if (settled !== event.currentTarget.value) change(settled); }}
          onKeyDown={enter(false)} />,
      );
    case 'number': {
      const range = stepperRange(field);
      if (range) {
        const at = typeof value === 'number' ? value : typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
        const move = (by: number) => change(at === null ? range.min : Math.min(range.max, Math.max(range.min, at + by)));
        return wrap(
          <div className="t-cb-step" id={id} role="group" tabIndex={-1} aria-labelledby={labelId} aria-describedby={described}>
            <button type="button" aria-label={s.less(field.label)} disabled={at === null || at <= range.min} onClick={() => move(-range.step)}><MinusIcon size="md" /></button>
            <output aria-live="polite">{at === null ? '—' : formFieldValueText(field, at)}</output>
            <button type="button" aria-label={s.more(field.label)} disabled={at !== null && at >= range.max} onClick={() => move(range.step)}><PlusIcon size="md" /></button>
          </div>,
          <span className="t-cb-label" id={labelId}>{field.label}</span>,
          { inline: true, need: at === null },
        );
      }
      const whole = field.step !== undefined && Number.isInteger(field.step) && (field.min === undefined || Number.isInteger(field.min));
      const typed = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
      const bounds = rangeText(field);
      const rangeId = `${id}-range`;
      return wrap(
        <span className="t-cb-unit">
          {/* The range sits quietly inside the box, at its end, and is read with the box's description. */}
          <span className="t-cb-num t-cb-control" data-range={bounds ? '' : undefined}
            style={bounds ? { '--cb-range-ch': String(bounds.length) } as React.CSSProperties : undefined}>
            <input type="text" className="ui-input t-cb-input" {...box} aria-describedby={[bounds && rangeId, described].filter(Boolean).join(' ') || undefined}
              inputMode={whole ? 'numeric' : 'decimal'} autoComplete="off"
              value={typed} onChange={(event) => change(event.currentTarget.value)}
              onBlur={(event) => { const settled = settledNumber(field, event.currentTarget.value); if (settled !== event.currentTarget.value) change(settled); }}
              onKeyDown={enter(false)} />
            {bounds && <span className="t-cb-num__range" id={rangeId}>{bounds}</span>}
          </span>
          {field.unit && <span className="t-cb-unit__text">{field.unit}</span>}
        </span>,
      );
    }
    case 'textarea':
      return wrap(
        <textarea className="ui-input t-cb-input" {...box} rows={2} placeholder={s.optional} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(event.currentTarget.value)} onKeyDown={enter(true)} />,
      );
    default:
      return wrap(
        <input type="text" className="ui-input t-cb-input" {...box} placeholder={s.optional} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(event.currentTarget.value)} onKeyDown={enter(false)} />,
      );
  }
}
