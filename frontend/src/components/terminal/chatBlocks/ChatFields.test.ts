import { describe, expect, it } from 'vitest';
import type { FormField } from 'michi-shared';
import { CHAT_BLOCK_STRINGS as en } from './chatBlockLocale';
import { chatAnswerOf, fieldProblem, fieldStart, fieldValueText, rangeText, settledNumber, settledTime, sliderStops, stepperRange, typedTime } from './ChatFields';

const nights: FormField = { key: 'n', label: 'Nights', type: 'number', min: 1, max: 14, unit: 'nights' };
const time: FormField = { key: 't', label: 'Time', type: 'time' };

describe('a time box', () => {
  it('keeps digits and one colon as it is typed, and guesses nothing yet', () => {
    expect(['7', '07', '745', '0745', '07:45', '7:4a5', '1:2:3', '123456'].map(typedTime))
      .toEqual(['7', '07', '745', '0745', '07:45', '7:45', '1:23', '1234']);
  });

  it('reads 7:45, 745, 0745 and 7 as HH:mm when it settles, and leaves what is no time as typed', () => {
    expect(['7:45', '745', '0745', '7', '23:59', '', '25:00', '12:3'].map(settledTime))
      .toEqual(['07:45', '07:45', '07:45', '07:00', '23:59', '', '25:00', '12:3']);
  });
});

describe('a number box', () => {
  it('holds a number inside its range as it settles, and leaves words as typed', () => {
    expect(['3', '0', '20', ' 5 ', 'abc', ''].map((text) => settledNumber(nights, text))).toEqual(['3', '1', '14', '5', 'abc', '']);
  });
});

describe('fieldProblem', () => {
  it('turns back only a value that cannot be read; an empty one is sent as empty, required or not', () => {
    expect(fieldProblem(nights, '', en)).toBeUndefined();
    expect(fieldProblem(nights, '3', en)).toBeUndefined();
    expect(fieldProblem(nights, 'three', en)).toBe(en.badNumber);
    expect(fieldProblem(time, '', en)).toBeUndefined();
    expect(fieldProblem(time, '745', en)).toBeUndefined();
    expect(fieldProblem(time, '25:00', en)).toBe(en.badTime);
    expect(fieldProblem({ key: 'c', label: 'City', type: 'text', required: true }, '', en)).toBeUndefined();
  });
});

describe('chatAnswerOf', () => {
  const region: FormField = { key: 'r', label: 'Region', type: 'select', options: ['NA', 'EU'] };
  const tags: FormField = { key: 'm', label: 'Tags', type: 'multiselect', options: ['Red', 'Blue'] };

  it('sends a select’s own words in place of its option, once there are any', () => {
    expect(chatAnswerOf(region, 'EU', '')).toBe('EU');
    expect(chatAnswerOf(region, 'EU', ' JP ')).toBe('JP');
    expect(chatAnswerOf(region, 'EU', ' ')).toBe('EU');
  });

  it('puts a multiselect’s own words after the ticked options, once, and leaves out empty ones', () => {
    expect(chatAnswerOf(tags, ['Blue', 'Red'], 'Green')).toEqual(['Red', 'Blue', 'Green']);
    expect(chatAnswerOf(tags, ['Red'], 'Red')).toEqual(['Red']);
    expect(chatAnswerOf(tags, ['Red'], '  ')).toEqual(['Red']);
  });
});

describe('fieldValueText', () => {
  it('reads a stored answer as a person would, a dash for none', () => {
    expect(fieldValueText(nights, 3, en)).toBe('3 nights');
    expect(fieldValueText(nights, null, en)).toBe('—');
    expect(fieldValueText({ key: 'c', label: 'City', type: 'text' }, '', en)).toBe('—');
    expect(fieldValueText({ key: 'h', label: 'Hotel', type: 'checkbox' }, true, en)).toBe('Yes');
    expect(fieldValueText({ key: 'h', label: 'Hotel', type: 'checkbox' }, false, en)).toBe('No');
    const tags: FormField = { key: 'm', label: 'Tags', type: 'multiselect', options: ['红', '蓝'] };
    expect(fieldValueText(tags, ['红', '蓝'], en)).toBe('红, 蓝');
    expect(fieldValueText(tags, [], en)).toBe('—');
  });
});

describe('sliderStops', () => {
  const slider = (min: number, max: number, step?: number): FormField => ({ key: 's', label: 'Lines', type: 'slider', min, max, ...(step === undefined ? {} : { step }) });

  it('lists up to five stops, for a segmented control', () => {
    expect(sliderStops(slider(2, 6, 1))).toEqual([2, 3, 4, 5, 6]);
    expect(sliderStops(slider(1, 3))).toEqual([1, 2, 3]);
    expect(sliderStops(slider(0, 0.3, 0.1))).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('declines more stops, or a range its step does not divide', () => {
    expect(sliderStops(slider(0, 100, 10))).toBeNull();
    expect(sliderStops(slider(1, 6, 1))).toBeNull();
    expect(sliderStops(slider(0, 5, 2))).toBeNull();
    expect(sliderStops(nights)).toBeNull();
  });
});

describe('stepperRange', () => {
  it('covers a whole number of a short range, not an open, long or uneven one', () => {
    expect(stepperRange(nights)).toEqual({ min: 1, max: 14, step: 1 });
    expect(stepperRange({ ...nights, min: undefined })).toBeNull();
    expect(stepperRange({ ...nights, max: 500 })).toBeNull();
    expect(stepperRange({ ...nights, step: 0.5 })).toBeNull();
    expect(stepperRange({ ...nights, min: 0, max: 5, step: 2 })).toBeNull();
  });
});

describe('fieldStart', () => {
  it('puts a sent answer back in its control, what no option names as the person’s own words', () => {
    const tags: FormField = { key: 'm', label: 'Tags', type: 'multiselect', options: ['Red', 'Blue'], default: ['Red'] };
    const region: FormField = { key: 'r', label: 'Region', type: 'select', options: ['NA', 'EU'], default: 'NA' };
    expect(fieldStart(region, 'EU')).toEqual({ raw: 'EU', own: '' });
    expect(fieldStart(region, 'JP')).toEqual({ raw: null, own: 'JP' });
    // Sent empty is empty, not the agent's default again.
    expect(fieldStart(region, null)).toEqual({ raw: null, own: '' });
    expect(fieldStart(tags, ['Blue', 'Green'])).toEqual({ raw: ['Blue'], own: 'Green' });
    expect(fieldStart(nights, null)).toEqual({ raw: '', own: '' });
    expect(fieldStart(nights, 3)).toEqual({ raw: 3, own: '' });
  });
});

describe('rangeText', () => {
  it('says a number box’s bounds, and nothing without them', () => {
    expect(rangeText(nights)).toBe('1–14');
    expect(rangeText({ key: 'n', label: 'N', type: 'number', min: 0 })).toBe('≥ 0');
    expect(rangeText({ key: 'n', label: 'N', type: 'number', max: 10 })).toBe('≤ 10');
    expect(rangeText({ key: 'n', label: 'N', type: 'number' })).toBeUndefined();
  });
});
