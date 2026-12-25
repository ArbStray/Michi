import type { FormField, FormFieldValue, MichiPageBlock } from 'michi-shared';
import type { PageBlock } from '../content/page/vendor-blocks/shared/desk-blocks';
import { asRichBlock } from '../content/page/richRenderers';
import { list, str } from '../content/page/michiPageModel';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { fieldValueText } from './ChatFields';
import { optionView, recommendedOf, stripParts } from './questionText';

/** A form block as the display catalog reads it (asRichBlock), with the id Michi gave it. */
export type ChatForm = Extract<PageBlock, { type: 'form' }>;
/** An actions block, read the same way. */
export type ChatActions = Extract<PageBlock, { type: 'actions' }>;

/** A poll or a choice: one question and its options. */
export interface ChatPick {
  kind: 'poll' | 'choice';
  /** The block as its submission is keyed (signature). */
  block: Record<string, unknown>;
  question: string;
  options: readonly string[];
  multi: boolean;
  /** A choice the agent already marked (`selected`): picked to start with, not sent. */
  preset?: number;
}

/** What a block asks, read as the page renderers read it, so a stored answer keeps its key. */
export type ChatAsk = { kind: 'form'; form: ChatForm } | ChatPick | { kind: 'actions'; actions: ChatActions };

/** Null for a block that asks nothing, or one that cannot be read. */
export function chatAskOf(block: MichiPageBlock): ChatAsk | null {
  if (block.type === 'choice') {
    const question = str(block.question).trim();
    const options = list(block.options).map(str).filter((option) => option.trim());
    if (!question || options.length === 0) return null;
    return { kind: 'choice', block, question, options, multi: false, preset: typeof block.selected === 'number' ? block.selected : undefined };
  }
  const read = asRichBlock(block, 0);
  if (read?.type === 'form') return { kind: 'form', form: read };
  if (read?.type === 'poll') return { kind: 'poll', block: read, question: read.question, options: read.options, multi: !!read.multi };
  if (read?.type === 'actions') return { kind: 'actions', actions: read };
  return null;
}

const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** The options a stored pick names, by place: a poll stores a list, a choice one place. */
export function placesOf(ask: ChatPick, value: unknown): number[] {
  return (ask.kind === 'poll' ? (Array.isArray(value) ? value : []) : [value]).filter(isIndex).filter((i) => i < ask.options.length);
}
/** The person's own words in a stored pick. */
export function ownWordsOf(ask: ChatPick, value: unknown): string[] {
  return (ask.kind === 'poll' ? (Array.isArray(value) ? value : []) : [value]).filter(isWords);
}

/** Which button a stored press names. */
export function pressedOf(value: unknown): number | null {
  const i = value && typeof value === 'object' ? (value as { button?: unknown }).button : undefined;
  return isIndex(i) ? i : null;
}

/** The words a press sends, where they say more than its label. */
export const promptOf = (button: ChatActions['buttons'][number]): string | undefined =>
  (button.prompt.trim() !== button.label.trim() ? button.prompt.trim() : undefined);

/** An answer as the person's message shows it (AnswerBubble). */
export interface AnswerReading {
  /** The form's title or the question; none for a Next step, whose label says it. */
  title?: string;
  /** The answer in brief, one part per field or the pick as a whole. */
  parts: string[];
  /** Every field and its answer, once opened. */
  rows?: Array<{ label: string; value: string }>;
  /** What a Next step sent, where it says more than its label. */
  detail?: string;
}

/** The fewest neighbours in a row that read as a span: 5/10 – 5/14. */
const SPAN_MIN = 3;

/** One field's answer in words; '' for none. An unbroken run of a dated strip reads as its two ends. */
function fieldText(field: FormField, value: unknown): string {
  if (field.type === 'multiselect' && Array.isArray(value)) {
    const options = field.options ?? [];
    const places = value.map((option) => options.indexOf(option as string));
    const unbroken = places.length >= SPAN_MIN && places.every((place, i) => place >= 0 && (i === 0 || place === places[i - 1] + 1));
    if (unbroken && stripParts(options)) return `${options[places[0]]} – ${options[places[places.length - 1]]}`;
  }
  // An option reads without its "(Recommended)" mark, as the card shows it.
  const shown = field.type === 'select' && typeof value === 'string' ? recommendedOf(value).label
    : field.type === 'multiselect' && Array.isArray(value) ? value.filter(isWords).map((option) => recommendedOf(option).label) : value;
  const text = fieldValueText(field, shown, s);
  return text === '—' ? '' : text;
}

/** An answer (what a submission stores) as words. */
export function readAnswer(ask: ChatAsk, value: unknown): AnswerReading {
  if (ask.kind === 'form') {
    const byKey = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const answers = ask.form.fields.map((field) => {
      const own = Object.hasOwn(byKey, field.key) ? byKey[field.key] : null;
      return { field, own, text: fieldText(field, own) };
    });
    return {
      title: ask.form.title,
      // A ticked box is named by its label; one left unticked says nothing here.
      parts: answers.flatMap(({ field, own, text }) => (field.type === 'checkbox' ? (own === true ? [field.label] : [])
        : field.type === 'select' && text ? [optionView(text).label] : text ? [text] : [])),
      rows: answers.filter(({ text }) => text).map(({ field, text }) => ({ label: field.label, value: text })),
    };
  }
  if (ask.kind === 'actions') {
    const at = pressedOf(value);
    const button = at === null ? undefined : ask.actions.buttons[at];
    const stored = value && typeof value === 'object' ? (value as { label?: unknown }).label : undefined;
    const label = button?.label ?? (typeof stored === 'string' ? stored : '');
    return { parts: label ? [label] : [], detail: button && promptOf(button) };
  }
  const picked = [...placesOf(ask, value).map((i) => optionView(ask.options[i]).label), ...ownWordsOf(ask, value)];
  return { title: ask.question, parts: picked.length ? [picked.join(', ')] : [] };
}

/** The message a form sends: its prompt, then its values as JSON. */
export const formMessage = (form: ChatForm, values: Record<string, FormFieldValue>): string => `${form.prompt}\n\n${JSON.stringify(values)}`;

/**
 * The answer a sent message carries, read back from its words: what formMessage,
 * pickSentence or a button's prompt wrote. Undefined where the words are not
 * those (the person rewrote the message), which then shows as it was written.
 */
export function answerFromMessage(ask: ChatAsk, message: string): unknown {
  const text = message.trim();
  if (ask.kind === 'form') {
    // JSON.stringify writes a line break in a value as \n, so the last blank line is the one before the values.
    const at = text.lastIndexOf('\n\n');
    if (at < 0 || text.slice(0, at).trim() !== ask.form.prompt.trim()) return undefined;
    try {
      const values: unknown = JSON.parse(text.slice(at + 2));
      return values && typeof values === 'object' && !Array.isArray(values) ? values : undefined;
    } catch { return undefined; }
  }
  if (ask.kind === 'actions') {
    const at = ask.actions.buttons.findIndex((button) => button.prompt.trim() === text);
    return at < 0 ? undefined : { button: at, label: ask.actions.buttons[at].label };
  }
  const lead = s.pickSentence(ask.question, []);
  if (!text.startsWith(lead.trimEnd())) return undefined;
  let rest = text.slice(lead.length).trim();
  const picks: Array<number | string> = [];
  // Longest first, so an option that begins with another is not cut short. What no option names is the person's own words.
  const byLength = ask.options.map((option, i) => ({ option: option.trim(), i })).sort((a, b) => b.option.length - a.option.length);
  while (rest) {
    const hit = byLength.find(({ option }) => rest === option || rest.startsWith(`${option}, `));
    if (!hit) { picks.push(rest); break; }
    picks.push(hit.i);
    rest = rest.slice(hit.option.length + 2);
  }
  return ask.kind === 'poll' ? picks : picks[0];
}
