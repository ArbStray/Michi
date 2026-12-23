import { describe, expect, it } from 'vitest';
import type { MichiPageBlock } from 'michi-shared';
import { CHAT_BLOCK_STRINGS as s } from './chatBlockLocale';
import { answerFromMessage, chatAskOf, formMessage, readAnswer, type ChatAsk } from './chatAsk';

const ask = (block: Record<string, unknown>): ChatAsk => chatAskOf(block as unknown as MichiPageBlock)!;
const days = ['5/10 周一', '5/11 周二', '5/12 周三', '5/13 周四', '5/14 周五'];
const TRIP = ask({ type: 'form', id: 'f', title: '餐厅条件', prompt: '按这些条件查：', fields: [
  { key: 'city', label: '城市', type: 'select', options: ['罗马', '东京（推荐）'] },
  { key: 'people', label: '人数', type: 'number', min: 1, max: 14, unit: '人' },
  { key: 'dates', label: '哪几天', type: 'multiselect', options: days },
  { key: 'share', label: '可以拼桌', type: 'checkbox' },
  { key: 'diet', label: '忌口', type: 'text' },
] });
const POLL = ask({ type: 'poll', id: 'p', question: 'Which day?', options: ['Mon', 'Mon, early', 'Tue'], multi: true });
const CHOICE = ask({ type: 'choice', id: 'c', question: 'Seat?', options: ['Window', 'Aisle'] });
const NEXT = ask({ type: 'actions', id: 'n', buttons: [{ label: 'Book it', prompt: 'Book the trip' }, { label: 'Wait', prompt: 'Wait' }] });

describe('readAnswer', () => {
  it('reads a form in brief, leaving out what is empty, and field by field', () => {
    expect(readAnswer(TRIP, { city: '东京（推荐）', people: 3, dates: days, share: true, diet: '' })).toEqual({
      title: '餐厅条件',
      parts: ['东京', '3 人', '5/10 周一 – 5/14 周五', '可以拼桌'],
      rows: [
        { label: '城市', value: '东京' }, { label: '人数', value: '3 人' }, { label: '哪几天', value: '5/10 周一 – 5/14 周五' }, { label: '可以拼桌', value: 'Yes' },
      ],
    });
  });

  it('reads days as a span only while they run on, three or more', () => {
    const dates = (picked: string[]) => readAnswer(TRIP, { dates: picked }).parts;
    expect(dates([days[0], days[1]])).toEqual(['5/10 周一, 5/11 周二']);
    expect(dates([days[0], days[1], days[3]])).toEqual(['5/10 周一, 5/11 周二, 5/13 周四']);
    expect(dates([...days.slice(0, 3), '6/1'])).toEqual(['5/10 周一, 5/11 周二, 5/12 周三, 6/1']);
  });

  it('reads a press as its label, with the words it sent where they say more', () => {
    expect(readAnswer(NEXT, { button: 0 })).toEqual({ parts: ['Book it'], detail: 'Book the trip' });
    expect(readAnswer(NEXT, { button: 1 })).toEqual({ parts: ['Wait'], detail: undefined });
  });
});

describe('answerFromMessage', () => {
  it('reads back what each card sent', () => {
    const values = { city: 'Osaka', people: null, dates: [days[1]], share: false, diet: 'No nuts\n\n{"x":1}' };
    if (TRIP.kind !== 'form') throw new Error('not a form');
    expect(answerFromMessage(TRIP, formMessage(TRIP.form, values))).toEqual(values);
    expect(answerFromMessage(POLL, s.pickSentence('Which day?', ['Mon, early', 'Tue', 'Fri, late']))).toEqual([1, 2, 'Fri, late']);
    expect(answerFromMessage(CHOICE, s.pickSentence('Seat?', ['Aisle']))).toBe(1);
    expect(answerFromMessage(CHOICE, s.pickSentence('Seat?', ['Exit row']))).toBe('Exit row');
    expect(answerFromMessage(NEXT, 'Book the trip')).toEqual({ button: 0, label: 'Book it' });
  });

  it('gives none for words the person rewrote', () => {
    expect(answerFromMessage(TRIP, '按这些条件查：\n\n东京，三个人')).toBeUndefined();
    expect(answerFromMessage(TRIP, 'Something else\n\n{"city":"东京"}')).toBeUndefined();
    expect(answerFromMessage(POLL, 'Tuesday works')).toBeUndefined();
    expect(answerFromMessage(NEXT, 'Book two trips')).toBeUndefined();
  });
});
