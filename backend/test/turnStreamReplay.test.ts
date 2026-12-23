import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyTurnEvent, createDurableTurn, type ChatStreamEvent, type DurableTurnSnapshot } from 'michi-shared';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';
import { beginTurn, checkpointTurn, deleteTree, finalizeTurn, getNode, getSavedTurn, listMessages,
  purgeWorkspaceNodes, recoverInterruptedTurns, saveEdge, saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { getTurnStreamReplay, turnStreamReplayState } from '../src/services/repository/turns';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { chatReplayAvailable, subscribeChatReplay } from '../src/routes/chatReplay';
import { coreCheckpointTurn, coreFinalizeTurn, type DbPrimitives } from '../src/services/turnPersistence.core';
import { mainThreadDb } from '../src/services/turnPersistence.mainAdapter';
import { pruneTurnStreamEvents, readTurnStreamEvents, TURN_STREAM_EVENTS_KEPT_MS } from '../src/services/turnStreamEvents';
import { BACKEND_RESTARTED_ERROR } from '../src/services/turnPersistence.recipes';

let directory: string;
const previousDataDir = process.env.MICHI_DATA_DIR;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-turn-stream-'));
  process.env.MICHI_DATA_DIR = directory;
  closeDb(); initDb();
  for (const name of ['one', 'two']) {
    saveWorkspace({ id: `ws-${name}`, name, owner_user_id: name, created_at: 1, updated_at: 1 });
    saveTree({ id: `tree-${name}`, workspace_id: `ws-${name}`, root_node_id: name, created_at: 1, last_active_at: 1 });
    saveNode({ id: name, workspace_id: `ws-${name}`, tree_id: `tree-${name}`, kind: 'chat',
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  }
});
afterEach(async () => {
  await shutdownDbWorker();
  closeDb();
  if (previousDataDir === undefined) delete process.env.MICHI_DATA_DIR;
  else process.env.MICHI_DATA_DIR = previousDataDir;
  delete process.env.MICHI_CLOUD;
  fs.rmSync(directory, { recursive: true, force: true });
});

function turn(id = 'turn', nodeId = 'one') {
  return createDurableTurn({ turnId: id, assistantId: `a-${id}`, nodeId, workspaceId: `ws-${nodeId}`,
    displayUserText: 'Question', startedAt: 1 });
}
function event(seq: number, name = 'chunk', text = 'text', turnId = 'turn', nodeId = 'one'): ChatStreamEvent {
  return { event: name, data: { text, seq, turnId, assistantId: `a-${turnId}`, chatId: nodeId, nodeId,
    observedAt: 100 + seq, ...(name === 'done' ? { completedAt: 200, stopReason: 'end_turn', persisted: true } : {}),
    ...(name === 'error' ? { message: text, completedAt: 200 } : {}) } } as ChatStreamEvent;
}
function rows() {
  return getDb().prepare('SELECT event_id, first_seq, seq FROM turn_stream_events ORDER BY turn_id, seq').all();
}
function replay(hub: ChatHub, turnId = 'turn', fromSeq = 0) {
  const events: ChatStreamEvent[] = [];
  let closed = false;
  const detach = subscribeChatReplay(hub, 'one', turnId, { send: event => events.push(event), close: () => { closed = true; } }, fromSeq);
  return { events, closed, detach };
}
/** Begin `id`, checkpoint `frames` but the last, and finalize with the last (its snapshot through `terminal`). */
function runTurn(id: string, frames: ChatStreamEvent[], nodeId = 'one', base: DurableTurnSnapshot = turn(id, nodeId),
  terminal: (snapshot: DurableTurnSnapshot) => DurableTurnSnapshot = (snapshot) => snapshot): DurableTurnSnapshot {
  let snapshot = base;
  beginTurn(snapshot);
  for (const frame of frames.slice(0, -1)) snapshot = applyTurnEvent(snapshot, frame);
  if (frames.length > 1) checkpointTurn({ ...snapshot, streamEvents: frames.slice(0, -1) });
  snapshot = terminal(applyTurnEvent(snapshot, frames.at(-1)!));
  finalizeTurn({ ...snapshot, streamEvents: frames.slice(-1) });
  return snapshot;
}
const settle = () => new Promise(resolve => setImmediate(resolve));
/** A frame's fields, whichever event it is. */
const data = (frame: ChatStreamEvent) => frame.data as Record<string, any>;

test('duplicate and overlapping checkpoint batches preserve every cursor inside coalesced text', () => {
  let snapshot = turn();
  beginTurn(snapshot);
  const events = [event(0, 'turn_start'), event(1, 'chunk', 'A😀'), event(2, 'chunk', 'B'), event(3, 'chunk', 'C')];
  for (const frame of events.slice(0, 3)) snapshot = applyTurnEvent(snapshot, frame);
  checkpointTurn({ ...snapshot, streamEvents: events.slice(0, 3) });
  checkpointTurn({ ...snapshot, streamEvents: events.slice(0, 3) });
  snapshot = applyTurnEvent(snapshot, events[3]);
  checkpointTurn({ ...snapshot, streamEvents: events });
  assert.deepEqual(rows().map(row => [row.event_id, row.first_seq, row.seq]), [
    ['turn:0', 0, 0], ['turn:2', 1, 2], ['turn:3', 3, 3],
  ]);
  for (const [cursor, expected] of [[0, 'A😀BC'], [1, 'A😀BC'], [2, 'BC'], [3, 'C'], [4, '']] as const) {
    const saved = readTurnStreamEvents(mainThreadDb, 'turn', cursor);
    assert.equal(saved.filter(ev => ev.event === 'chunk').map(ev => data(ev).text).join(''), expected);
    assert.ok(saved.every(ev => ev.data.turnId === 'turn' && ev.data.assistantId === 'a-turn' && ev.data.seq! >= cursor));
  }
  // A turn not ended replays from ChatHub only: a stored replay would stop short of its end.
  assert.equal(turnStreamReplayState('one', 'turn'), null);
  const done = event(4, 'done');
  finalizeTurn({ ...applyTurnEvent(snapshot, done), streamEvents: [...events, done] });
  assert.deepEqual(getTurnStreamReplay('one', 'turn', 2)!.events.map(ev => [ev.event, ev.data.seq, data(ev).text]),
    [['chunk', 2, 'B'], ['chunk', 3, 'C'], ['done', 4, 'text']]);
});

test('a thought is stored once per write, and every cursor replays the blocks the live stream showed', () => {
  const frames = [event(0, 'turn_start'), event(1, 'thought', 'First '), event(2, 'thought', '想😀'), event(3, 'thought', ' last.'),
    event(4, 'chunk', 'An '), event(5, 'chunk', 'answer.'), event(6, 'thought', 'More'), event(7, 'thought', ' thought'), event(8, 'done', '')];
  const live = runTurn('turn', frames);
  assert.deepEqual(rows().map(row => [row.first_seq, row.seq]), [[0, 0], [1, 3], [4, 5], [6, 7], [8, 8]]);
  assert.deepEqual(live.assistantMessage.blocks.map(block => 'startedAt' in block ? [block.kind, block.startedAt, block.endedAt] : [block.kind]),
    [['thinking', 101, 104], ['answer', 104, 106], ['thinking', 106, 200]]);
  for (let cursor = 0; cursor < frames.length; cursor++) {
    // What a client applied before it lost the stream, then what the replay sends it.
    let resumed = turn();
    for (const frame of [...frames.slice(0, cursor), ...getTurnStreamReplay('one', 'turn', cursor)!.events]) resumed = applyTurnEvent(resumed, frame);
    assert.deepEqual(resumed.assistantMessage.blocks, live.assistantMessage.blocks, `from ${cursor}`);
    assert.equal(resumed.lastAppliedSeq, live.lastAppliedSeq);
  }
});

test('a failed event batch rolls back the receipt and snapshot, and retries the unflushed tail', () => {
  let snapshot = turn();
  beginTurn(snapshot);
  const first = event(0, 'chunk', 'saved');
  snapshot = applyTurnEvent(snapshot, first);
  checkpointTurn({ ...snapshot, streamEvents: [first] });
  const next = event(1, 'chunk', 'tail');
  snapshot = applyTurnEvent(snapshot, next);
  getDb().exec(`CREATE TRIGGER fail_stream BEFORE INSERT ON turn_stream_events
    BEGIN SELECT RAISE(ABORT, 'disk failure'); END`);
  assert.throws(() => checkpointTurn({ ...snapshot, streamEvents: [next] }), /disk failure/);
  assert.equal(getSavedTurn('one', 'turn')!.turn.last_seq, 0);
  assert.equal(listMessages('one').at(-1)!.content, 'saved');
  getDb().exec('DROP TRIGGER fail_stream');
  checkpointTurn({ ...snapshot, streamEvents: [first, next] });
  assert.equal(getSavedTurn('one', 'turn')!.turn.last_seq, 1);
  // Each write's chunks are one row; rows of two writes stay apart.
  assert.deepEqual(readTurnStreamEvents(mainThreadDb, 'turn', 0).map(ev => data(ev).text), ['saved', 'tail']);
  assert.deepEqual(readTurnStreamEvents(mainThreadDb, 'turn', 1).map(ev => data(ev).text), ['tail']);
});

test('process restart loses only the unflushed tail and keeps the checkpoint watermark on replay and hydration', () => {
  let snapshot = turn();
  beginTurn(snapshot);
  const events = [event(0, 'turn_start'), event(1, 'chunk', 'saved'), event(2, 'chunk', ' tail')];
  for (const frame of events.slice(0, 2)) snapshot = applyTurnEvent(snapshot, frame);
  checkpointTurn({ ...snapshot, streamEvents: events.slice(0, 2) });
  snapshot = applyTurnEvent(snapshot, events[2]); // Never flushed before the process disappears.
  closeDb(); initDb();
  assert.equal(recoverInterruptedTurns(300), 1);
  const saved = getSavedTurn('one', 'turn')!;
  assert.equal(saved.turn.last_seq, 1);
  assert.equal(saved.message!.content, 'saved');
  const hub = new ChatHub();
  assert.equal(chatReplayAvailable(hub, 'one', 'turn'), true);
  const result = replay(hub);
  assert.ok(result.detach);
  assert.equal(result.closed, true);
  assert.deepEqual(result.events.map(frame => [frame.event, frame.data.seq]), [['turn_start', 0], ['chunk', 1], ['error', undefined]]);
  assert.equal(data(result.events.at(-1)!).code, 'backend_restarted');
  assert.equal(result.events.at(-1)!.data.assistantId, 'a-turn');
  assert.equal(getNode('one')!.last_applied_seq, 1);
});

test('a restart error the turn stored is replayed once, and a turn ended without its frame is 410', () => {
  const restarted = event(1, 'error', 'The backend restarted', 'stopped');
  data(restarted).code = BACKEND_RESTARTED_ERROR;
  // As ChatHub's shutdown path writes it: the live error frame, and the restart marker on the receipt.
  runTurn('stopped', [event(0, 'chunk', 'partial', 'stopped'), restarted], 'one', turn('stopped'),
    (snapshot) => ({ ...snapshot, error: BACKEND_RESTARTED_ERROR }));
  assert.equal(getSavedTurn('one', 'stopped')!.turn.error, BACKEND_RESTARTED_ERROR);
  assert.deepEqual(replay(new ChatHub(), 'stopped').events.map(frame => [frame.event, frame.data.seq]),
    [['chunk', 0], ['error', 1]]);

  // Rows that end before the receipt's last_seq (a write that skipped the terminal frame) cannot end a replay.
  let short = turn('short');
  beginTurn(short);
  const chunk = event(0, 'chunk', 'only', 'short');
  short = applyTurnEvent(short, chunk);
  checkpointTurn({ ...short, streamEvents: [chunk] });
  finalizeTurn(applyTurnEvent(short, event(1, 'done', '', 'short')));
  assert.equal(chatReplayAvailable(new ChatHub(), 'one', 'short'), false);
  assert.equal(replay(new ChatHub(), 'short').detach, null);
});

test('foreground replay uses memory until eviction, then SQLite with the live ids and completion facts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hub = new ChatHub({ retentionMs: 20, lookupDurableTurn: () => null });
  const live: ChatStreamEvent[] = [];
  hub.subscribeBackground({ send: (_chat, frame) => live.push(frame), close: () => {}, includeForeground: true });
  const session: AgentSession = {
    id: 'one', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined, cancel: () => {},
    send: async function* () {
      yield { kind: 'chunk', text: 'first' };
      yield { kind: 'chunk', text: 'second' };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    },
  };
  const started = await hub.startTurn({ chatId: 'one', nodeId: 'one', text: 'Question', turnId: 'turn', session });
  await started.done;
  const memory = replay(hub);
  assert.equal(memory.events.filter(frame => frame.event === 'chunk').length, 2);
  await settle();
  t.mock.timers.tick(20);
  assert.equal(hub.subscribeTurn('one', 'turn', { send: () => {}, close: () => {} }), null);
  assert.equal(chatReplayAvailable(hub, 'one', 'turn'), true);
  const durable = replay(hub);
  assert.ok(durable.detach);
  assert.equal(durable.closed, true);
  const liveTurn = live.filter(frame => frame.data.turnId === 'turn');
  // Two chunks coalesce into one row; every other frame is the live one, ids and seq included.
  assert.deepEqual(durable.events.filter(frame => frame.event !== 'chunk'), liveTurn.filter(frame => frame.event !== 'chunk'));
  assert.equal(durable.events.filter(frame => frame.event === 'chunk').map(frame => data(frame).text).join(''), 'firstsecond');
  assert.ok(typeof data(durable.events.at(-1)!).nodeCompletionSeq === 'number', 'durable done carries the committed completion facts');
  const assistantId = getSavedTurn('one', 'turn')!.turn.assistant_message_id;
  assert.ok(durable.events.every(frame => frame.data.turnId === 'turn' && frame.data.assistantId === assistantId));
  assert.equal(durable.events.at(-1)!.data.seq, getSavedTurn('one', 'turn')!.turn.last_seq);
  const fromSecond = replay(hub, 'turn', liveTurn.find(frame => frame.event === 'chunk' && data(frame).text === 'second')!.data.seq!);
  assert.equal(data(fromSecond.events.find(frame => frame.event === 'chunk')!).text, 'second');
});

test('late frames of an older turn neither add to it once it ended nor reach a newer turn', () => {
  const older = runTurn('older', [event(0, 'chunk', 'old', 'older'), event(1, 'done', '', 'older')]);
  let newer = turn('newer');
  beginTurn(newer);
  const newerSeq = Number(getNode('one')!.last_applied_seq);
  // A checkpoint of the finished turn, arriving late, writes nothing.
  const lateOlder = event(2, 'chunk', 'late', 'older');
  checkpointTurn({ ...applyTurnEvent(older, lateOlder), status: 'active', streamEvents: [lateOlder] });
  // A frame of the older turn in the newer turn's batch is not the newer turn's.
  const own = event(0, 'chunk', 'new', 'newer');
  newer = applyTurnEvent(newer, own);
  checkpointTurn({ ...newer, streamEvents: [event(0, 'chunk', 'late', 'older'), own] });
  assert.deepEqual(rows().map(row => row.event_id), ['newer:0', 'older:0', 'older:1']);
  assert.deepEqual(getTurnStreamReplay('one', 'older', 0)!.events.map(frame => data(frame).text), ['old', '']);
  assert.deepEqual(readTurnStreamEvents(mainThreadDb, 'newer', 0).map(frame => data(frame).text), ['new']);
  assert.equal(getNode('one')!.last_applied_turn_id, 'newer');
  assert.ok(Number(getNode('one')!.last_applied_seq) >= newerSeq);
  assert.equal(getSavedTurn('one', 'older')!.turn.last_seq, 1);
});

test('worker checkpoint and finalization store replay atomically and ignore duplicate appends', async () => {
  await initDbWorker(getDbPath());
  let snapshot = turn();
  await dbWorker.beginTurn(snapshot);
  const chunk = event(0, 'chunk', 'worker');
  snapshot = applyTurnEvent(snapshot, chunk);
  await dbWorker.checkpointTurn({ ...snapshot, streamEvents: [chunk] });
  await dbWorker.checkpointTurn({ ...snapshot, streamEvents: [chunk] });
  const done = event(1, 'done');
  snapshot = applyTurnEvent(snapshot, done);
  await dbWorker.finalizeTurn({ ...snapshot, streamEvents: [chunk, done] });
  await dbWorker.finalizeTurn({ ...snapshot, streamEvents: [chunk, done] });
  assert.deepEqual(rows().map(row => row.event_id), ['turn:0', 'turn:1']);
  assert.equal(getSavedTurn('one', 'turn')!.turn.last_seq, 1);
  assert.deepEqual(replay(new ChatHub()).events.map(frame => frame.event), ['chunk', 'done']);
});

test('a self-turn stores no replay: the background feed delivers it', async () => {
  const hub = new ChatHub();
  async function* events(): AsyncIterableIterator<NormalizedEvent> {
    yield { kind: 'chunk', text: 'self' };
    yield { kind: 'turn_end', stopReason: 'end_turn' };
  }
  hub.startSelfTurn({ chatId: 'one', nodeId: 'one', events: events() });
  const ended = () => getDb().prepare("SELECT turn_id FROM turns WHERE node_id = 'one' AND status <> 'active'").get() as { turn_id: string } | undefined;
  for (let i = 0; i < 500 && !ended(); i++) await settle();
  assert.ok(ended(), 'the self-turn finalized');
  assert.equal(listMessages('one').at(-1)!.content, 'self');
  assert.deepEqual(rows(), []);
});

test('retention drops a turn\'s rows a day after it ended; receipts, active turns and newer turns remain', () => {
  let active = turn('active');
  beginTurn(active);
  const pending = event(0, 'chunk', 'pending', 'active');
  active = applyTurnEvent(active, pending);
  checkpointTurn({ ...active, streamEvents: [pending] });
  runTurn('old', [event(0, 'chunk', 'a', 'old'), event(1, 'done', '', 'old')]);
  runTurn('new', [event(0, 'chunk', 'b', 'new', 'two'), event(1, 'done', '', 'new', 'two')], 'two');
  getDb().prepare('UPDATE turns SET completed_at = ? WHERE turn_id = ?').run(1_000, 'old');
  getDb().prepare('UPDATE turns SET completed_at = ? WHERE turn_id = ?').run(5_000, 'new');
  const now = 1_000 + TURN_STREAM_EVENTS_KEPT_MS;
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, now - 1, 20), { changed: 0, more: false });
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, now, 20), { changed: 1, more: false });
  assert.equal(getTurnStreamReplay('one', 'old', 0), null);
  assert.equal(replay(new ChatHub(), 'old').detach, null);
  assert.ok(getSavedTurn('one', 'old'));
  assert.ok(getTurnStreamReplay('two', 'new', 0));
  assert.deepEqual(rows().map(row => row.event_id), ['active:0', 'new:0', 'new:1']);
  // Far in the future the active turn still keeps its rows; `more` pages through the rest.
  runTurn('later', [event(0, 'done', '', 'later')]);
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, Number.MAX_SAFE_INTEGER, 1), { changed: 1, more: true });
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, Number.MAX_SAFE_INTEGER, 1), { changed: 1, more: false });
  assert.deepEqual(rows().map(row => row.event_id), ['active:0']);
});

test('retention deletes a long turn a bounded number of rows a call, newest first, so its replay is gone from the first', () => {
  const frames = Array.from({ length: 6 }, (_, seq) => event(seq, seq % 2 ? 'thought' : 'chunk', `t${seq}`, 'long'));
  runTurn('long', [...frames, event(6, 'done', '', 'long')]);
  runTurn('short', [event(0, 'done', '', 'short')]);
  getDb().prepare("UPDATE turns SET completed_at = 1000 WHERE turn_id = 'long'").run();
  getDb().prepare("UPDATE turns SET completed_at = 2000 WHERE turn_id = 'short'").run();
  assert.equal(rows().length, 8);
  assert.ok(getTurnStreamReplay('one', 'long', 0));
  const now = 2_000 + TURN_STREAM_EVENTS_KEPT_MS;

  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, now, 20, 3), { changed: 0, more: true });
  assert.deepEqual(rows().map(row => row.event_id), ['long:0', 'long:1', 'long:2', 'long:3', 'short:0']);
  assert.equal(getTurnStreamReplay('one', 'long', 0), null, 'the done went first');
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, now, 20, 3), { changed: 0, more: true });
  assert.deepEqual(pruneTurnStreamEvents(mainThreadDb, now, 20, 3), { changed: 2, more: false });
  assert.deepEqual(rows(), []);
});

test('tree deletion removes only its own event rows across merge, link and digest-source edges', () => {
  // Both trees in one workspace, but their turns are independently owned.
  getDb().prepare('UPDATE trees SET workspace_id = ? WHERE id = ?').run('ws-one', 'tree-two');
  getDb().prepare('UPDATE nodes SET workspace_id = ? WHERE id = ?').run('ws-one', 'two');
  for (const nodeId of ['one', 'two']) {
    runTurn(`t-${nodeId}`, [event(0, 'done', '', `t-${nodeId}`, nodeId)], nodeId, { ...turn(`t-${nodeId}`, nodeId), workspaceId: 'ws-one' });
  }
  for (const kind of ['merge', 'link', 'digest-source']) {
    saveEdge({ id: kind, workspace_id: 'ws-one', source_node_id: 'one', target_node_id: 'two', kind });
  }
  deleteTree('tree-one');
  assert.equal(getNode('one'), null);
  assert.ok(getNode('two'));
  assert.deepEqual(rows().map(row => row.event_id), ['t-two:0']);
  assert.ok(getTurnStreamReplay('two', 't-two', 0));
  assert.equal(getDb().prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('deleting a chat for good removes its rows with its messages, though the node row stays as a tombstone', () => {
  // A branch, not the tree's root: purging a root drops its whole tree, and the turn with it.
  saveNode({ id: 'child', workspace_id: 'ws-one', tree_id: 'tree-one', kind: 'chat',
    status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 2 });
  runTurn('gone', [event(0, 'chunk', 'secret', 'gone', 'child'), event(1, 'done', '', 'gone', 'child')], 'child',
    { ...turn('gone', 'child'), workspaceId: 'ws-one' });
  runTurn('kept', [event(0, 'done', '', 'kept')]);
  assert.deepEqual(rows().map(row => row.event_id), ['gone:0', 'gone:1', 'kept:0']);
  getDb().prepare('UPDATE nodes SET deleted_at = 1 WHERE id = ?').run('child');
  assert.equal(purgeWorkspaceNodes('ws-one', ['child']), 1);
  assert.ok(getDb().prepare('SELECT 1 FROM turns WHERE turn_id = ?').get('gone'), 'the receipt outlives the purge');
  assert.deepEqual(rows().map(row => row.event_id), ['kept:0']);
  assert.equal(turnStreamReplayState('child', 'gone'), null);
});

test('long-answer write volume: existing snapshots versus paced coalesced replay', (t) => {
  function measure(id: string, withEvents: boolean) {
    let bytes = 0;
    let writes = 0;
    const db: DbPrimitives = {
      ...mainThreadDb,
      run(sql, ...params) {
        const result = mainThreadDb.run(sql, ...params);
        if (result.changes) {
          writes += result.changes;
          bytes += params.reduce<number>((sum, value) => sum + (typeof value === 'string' ? Buffer.byteLength(value) : 0), 0);
        }
        return result;
      },
    };
    let snapshot = turn(id);
    beginTurn(snapshot);
    let pending: ChatStreamEvent[] = [];
    const text = 'A long streamed answer. '.repeat(4);
    let rawBytes = 0;
    for (let seq = 0; seq < 4_000; seq++) {
      const frame = event(seq, 'chunk', text, id);
      rawBytes += Buffer.byteLength(JSON.stringify(frame));
      snapshot = applyTurnEvent(snapshot, frame);
      pending.push(frame);
      if ((seq + 1) % 200 === 0) {
        coreCheckpointTurn(db, { ...snapshot, ...(withEvents ? { streamEvents: pending } : {}) });
        pending = [];
      }
    }
    const done = event(4_000, 'done', '', id);
    snapshot = applyTurnEvent(snapshot, done);
    coreFinalizeTurn(db, { ...snapshot, ...(withEvents ? { streamEvents: [done] } : {}) });
    const stored = getDb().prepare(`SELECT COUNT(*) AS rows,
      COALESCE(SUM(length(CAST(payload AS BLOB)) + COALESCE(length(chunk_lengths), 0)), 0) AS bytes
      FROM turn_stream_events WHERE turn_id = ?`).get(id)!;
    return { writes, bytes, eventRows: stored.rows, eventBytes: stored.bytes, naiveEventRows: 4_001,
      naiveEventBytes: rawBytes + Buffer.byteLength(JSON.stringify(done)) };
  }
  const before = measure('before', false);
  const after = measure('after_', true); // Same id length keeps payload sizes comparable.
  assert.equal(before.eventRows, 0);
  assert.equal(after.eventRows, 21);
  // The stored text is the answer once, plus each row's frame and chunk lengths.
  assert.ok((after.eventBytes as number) < 1.1 * 384_000);
  assert.ok((after.bytes - before.bytes) < 0.05 * before.bytes, 'replay adds under 5% to what the turn already writes');
  t.diagnostic(JSON.stringify({ chunks: 4_000, answerBytes: 384_000, checkpoints: 20, before, after }));
});
