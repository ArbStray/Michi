import { afterEach, describe, expect, it } from 'vitest';
import type { CompanionCheckDto, CompanionCheckSource } from 'michi-shared';
import {
  COMPANION_CHECK_SHOWN_MS,
  COMPANION_CHECK_STALE_MS,
  companionCheckMarkOf,
  companionCheckMarks,
  companionCheckView,
  getCompanionCheck,
  noteCompanionCheck,
  resetCompanionCheckForTests,
  shownCompanionCheck,
} from './companionCheck';

const lane = (kind: CompanionCheckSource['kind'], overrides: Partial<CompanionCheckSource> = {}): CompanionCheckSource => ({
  kind, state: 'queued', total: null, done: 0, reading: [], detail: null, changed: [], created: [], resolved: [], unchanged: [], ...overrides,
});
const check = (sources: CompanionCheckSource[], overrides: Partial<CompanionCheckDto> = {}): CompanionCheckDto => ({
  id: 'c1', seq: 1, startedAt: 1_000, finishedAt: null, sources, look: 'waiting', ...overrides,
});
const item = (id: string, source: string, itemKey = `${source}:${id}`) => ({ id, source: source as never, itemKey });

afterEach(() => resetCompanionCheckForTests());

describe('a Check now, for Today', () => {
  it('keeps the newest copy: a later seq of the same check, or a later check; never an older one', () => {
    noteCompanionCheck(check([], { seq: 3 }));
    noteCompanionCheck(check([], { seq: 2 }));
    expect(getCompanionCheck()?.seq).toBe(3);
    noteCompanionCheck(check([], { id: 'c0', startedAt: 500, seq: 9 }));
    expect(getCompanionCheck()?.id).toBe('c1');
    noteCompanionCheck(check([], { id: 'c2', startedAt: 2_000, seq: 1 }));
    expect(getCompanionCheck()?.id).toBe('c2');
    noteCompanionCheck(null);
    expect(getCompanionCheck()?.id).toBe('c2');
  });

  it('is shown while it runs and a while after; one that never finished is dropped', () => {
    const running = check([]);
    expect(shownCompanionCheck(running, 1_000 + COMPANION_CHECK_STALE_MS - 1)).toBe(running);
    expect(shownCompanionCheck(running, 1_000 + COMPANION_CHECK_STALE_MS)).toBeNull();
    const done = check([], { finishedAt: 5_000 });
    expect(shownCompanionCheck(done, 5_000 + COMPANION_CHECK_SHOWN_MS - 1)).toBe(done);
    expect(shownCompanionCheck(done, 5_000 + COMPANION_CHECK_SHOWN_MS)).toBeNull();
  });

  it('marks each row: the one item a source reads now, all of one that reads in one call, what each poll stored', () => {
    const marks = companionCheckMarks(check([
      lane('cr', { state: 'running', total: 2, reading: ['cr:a', 'cr:c'] }),
      lane('pipeline', { state: 'running' }),
      lane('email'),
      lane('calendar', { state: 'error' }),
      lane('michi', { state: 'ok', changed: ['m1'], created: ['m2'], resolved: ['m3'], unchanged: ['m4'] }),
    ]), [item('a', 'cr'), item('b', 'cr'), item('c', 'cr'), item('p', 'pipeline'), item('e', 'email'), item('k', 'calendar'), item('x', 'system')]);
    expect(Object.fromEntries(marks)).toEqual({
      a: 'reading', b: 'queued', c: 'reading', p: 'batch', e: 'queued', k: 'unread', m1: 'changed', m2: 'new', m3: 'resolved', m4: 'same',
    });
    expect(companionCheckMarkOf(marks, ['m4', 'b'])).toBe('queued');
    expect(companionCheckMarkOf(marks, ['m4', 'a', 'b'])).toBe('reading');
    expect(companionCheckMarkOf(marks, ['p']), 'a row read in its source\'s one call only waits').toBe('batch');
    expect(companionCheckMarkOf(marks, ['p', 'm4']), 'its fold is the one that spins').toBe('reading');
    expect(companionCheckMarkOf(marks, ['m4', 'm1'])).toBe('changed');
    expect(companionCheckMarkOf(marks, ['m4'])).toBe('same');
    expect(companionCheckMarkOf(marks, ['x'])).toBeNull();
    expect(companionCheckMarks(null, [item('a', 'cr')]).size).toBe(0);
  });

  it('counts for the strip: each source\'s "done/total" while it reads one at a time, then what changed', () => {
    const running = companionCheckView(check([lane('cr', { state: 'running', total: 4, done: 1 }), lane('email', { state: 'running' })]));
    expect(running.running).toBe(true);
    expect(running.lanes.map((entry) => [entry.kind, entry.count, entry.progress])).toEqual([['cr', '1/4', 0.25], ['email', null, null]]);
    const done = companionCheckView(check([
      lane('cr', { state: 'ok', changed: ['a'], unchanged: ['b', 'c'] }),
      lane('email', { state: 'error' }),
    ], { finishedAt: 7_400 }));
    expect([done.running, done.changed, done.created, done.read, done.unread, done.seconds]).toEqual([false, 1, 0, 3, ['email'], 6.4]);
  });
});
