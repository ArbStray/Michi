import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { TimeBeatInput, TimeItem } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { loadTimeSpent, paintSpans, parseTimeBeat, recordTimeBeat } from '../src/services/timeSpent';

const S = 1_000;
const M = 60 * S;
const T0 = Date.parse('2026-12-01T09:00:00.000Z');

const thread: TimeItem = { key: 'thread:root-a', kind: 'thread', title: 'Thread A', workspaceId: 'ws' };
const mock: TimeItem = { key: 'mock:today-refresh', kind: 'mock', title: 'today-refresh', workspaceId: 'ws' };

function beat(item: TimeItem, at: number, extra: Partial<TimeBeatInput> = {}, userId?: string): void {
  recordTimeBeat(userId, { windowId: 'w1', item, ...extra }, at);
}

/** Beats every 30 s from `start` through `end`, as a window does while the user is there. */
function stay(item: TimeItem, start: number, end: number, windowId = 'w1'): void {
  for (let at = start; at <= end; at += 30 * S) recordTimeBeat(undefined, { windowId, item }, at);
}

function totals(from = T0 - 60 * M, to = T0 + 6 * 60 * M): Record<string, number> {
  return Object.fromEntries(loadTimeSpent(undefined, from, to).items.map((item) => [item.key, item.ms]));
}

describe('time spent', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-time-spent-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb();
    initDb();
    getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('ws', 'ws', 1, 1)").run();
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.MICHI_CLOUD;
  });

  test('beats on one item join into one span', () => {
    stay(thread, T0, T0 + 10 * M);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM focus_spans').get()!.n, 1);
    assert.deepEqual(totals(), { 'thread:root-a': 10 * M });
  });

  test('a gap longer than the pulse starts a new span and counts nothing for the gap', () => {
    stay(thread, T0, T0 + 5 * M);
    stay(thread, T0 + 20 * M, T0 + 25 * M);
    assert.deepEqual(totals(), { 'thread:root-a': 10 * M });
  });

  test('an end beat cuts the span back to the last input, and the next beat starts afresh', () => {
    stay(thread, T0, T0 + 6 * M);
    // Idle since T0 + 3 min; the window says so at T0 + 6 min.
    beat(thread, T0 + 6 * M, { end: { idleMs: 3 * M } });
    stay(thread, T0 + 6 * M + 20 * S, T0 + 7 * M + 20 * S);
    assert.deepEqual(totals(), { 'thread:root-a': 4 * M });
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM focus_spans').get()!.n, 2);
  });

  test('switching items counts each for its own time', () => {
    stay(thread, T0, T0 + 4 * M);
    beat(thread, T0 + 4 * M + 10 * S, { end: { idleMs: 0 } });
    stay(mock, T0 + 4 * M + 10 * S, T0 + 9 * M + 10 * S);
    assert.deepEqual(totals(), { 'thread:root-a': 4 * M + 10 * S, 'mock:today-refresh': 5 * M });
  });

  test('two windows at once count the moment once, for the item opened later', () => {
    stay(thread, T0, T0 + 10 * M, 'desk');
    stay(mock, T0 + 4 * M, T0 + 6 * M, 'phone');
    const snapshot = loadTimeSpent(undefined, T0 - M, T0 + 20 * M);
    assert.equal(snapshot.totalMs, 10 * M);
    assert.deepEqual(Object.fromEntries(snapshot.items.map((item) => [item.key, item.ms])), { 'thread:root-a': 8 * M, 'mock:today-refresh': 2 * M });
    assert.deepEqual(snapshot.spans.map((span) => span.key), ['thread:root-a', 'mock:today-refresh', 'thread:root-a']);
  });

  test('a read clips spans to its range and names an item by its latest span', () => {
    stay(thread, T0, T0 + 10 * M);
    stay({ ...thread, title: 'Renamed' }, T0 + 30 * M, T0 + 31 * M);
    const snapshot = loadTimeSpent(undefined, T0 + 5 * M, T0 + 60 * M);
    assert.deepEqual(snapshot.items.map((item) => [item.title, item.ms]), [['Renamed', 6 * M]]);
  });

  test('a workspace the caller does not own is not stored, and rows are scoped to their owner', () => {
    process.env.MICHI_CLOUD = '1';
    getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at, owner_user_id) VALUES ('theirs', 'theirs', 1, 1, 'user-b')").run();
    beat({ ...thread, workspaceId: 'theirs' }, T0, {}, 'user-a');
    beat({ ...thread, workspaceId: 'theirs' }, T0 + 30 * S, {}, 'user-a');
    assert.equal(getDb().prepare('SELECT workspace_id FROM focus_spans').get()!.workspace_id, null);
    assert.equal(loadTimeSpent('user-a', T0 - M, T0 + M).totalMs, 30 * S);
    assert.equal(loadTimeSpent('user-b', T0 - M, T0 + M).totalMs, 0);
  });

  test('a deleted workspace drops out of reads', () => {
    stay(thread, T0, T0 + 2 * M);
    getDb().prepare("UPDATE workspaces SET deleted_at = 1 WHERE id = 'ws'").run();
    assert.deepEqual(totals(), {});
  });

  test('paintSpans lets the later span win and joins touching pieces', () => {
    assert.deepEqual(paintSpans([
      { key: 'a', start: 0, end: 10 },
      { key: 'b', start: 3, end: 5 },
      { key: 'a', start: 10, end: 12 },
      { key: 'c', start: 20, end: 20 },
    ]), [
      { key: 'a', start: 0, end: 3 },
      { key: 'b', start: 3, end: 5 },
      { key: 'a', start: 5, end: 12 },
    ]);
  });

  test('parseTimeBeat refuses unknown kinds and malformed ends', () => {
    assert.equal(typeof parseTimeBeat({ windowId: 'w', item: { ...thread, kind: 'chat' } }), 'string');
    assert.equal(typeof parseTimeBeat({ windowId: 'w', item: thread, end: { idleMs: -1 } }), 'string');
    assert.deepEqual(parseTimeBeat({ windowId: 'w', item: { ...thread, title: 'x'.repeat(300) } }), { windowId: 'w', item: { ...thread, title: 'x'.repeat(200) } });
  });
});
