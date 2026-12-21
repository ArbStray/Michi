import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botFixtures } from './helpers/botFixtures';
import { botLedger } from '../src/services/bots/ledger';
import { botEvents } from '../src/services/bots/events';
import { getDb, runInTransaction } from '../src/services/db';
import { BOT_LIMITS } from 'michi-shared';

botFixtures();
const append = (key: string, workspaceId = 'ws') => botLedger.append('alice', {
  botId: 'builder', workspaceId, kind: 'user_said', text: '😀'.repeat(170), eventKey: key,
});
test('append clips by code point, dedupes durable keys, hooks share the transaction and events wait for commit', () => {
  let events = 0, hookCalls = 0;
  const off = botEvents.subscribe('alice', () => { events++; });
  const unhook = botLedger.onLine((_owner, line) => {
    hookCalls++;
    assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM bot_ledger_lines WHERE seq=?').get(line.seq) as { n: number }).n, 1);
    assert.equal(events, 0);
  });
  try {
    const line = append('one')!;
    assert.equal(Array.from(line.text).length, BOT_LIMITS.ledgerLine);
    assert.equal(events, 1); assert.equal(hookCalls, 1);
    assert.equal(append('one'), null); assert.equal(hookCalls, 1);
  } finally { off(); unhook(); }
  const reject = botLedger.onLine(() => { throw new Error('hook rollback'); });
  try { assert.throws(() => append('rollback'), /hook rollback/); } finally { reject(); }
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM bot_ledger_lines').get() as { n: number }).n, 1);
  let rolledBackEvents = 0;
  const unsubscribe = botEvents.subscribe('alice', () => { rolledBackEvents++; });
  try {
    assert.throws(() => runInTransaction(() => { append('outer-rollback'); throw new Error('abort'); }), /abort/);
    assert.equal(rolledBackEvents, 0);
  } finally { unsubscribe(); }
});
test('delta is oldest first, capped with hasMore, and monotonic cursors only advance explicitly', () => {
  for (let i = 0; i < 45; i++) append(`line-${i}`);
  const first = botLedger.delta('alice', 'reviewer', 'builder', 1000);
  assert.equal(first.lines.length, 40); assert.equal(first.hasMore, true);
  assert.ok(first.lines[0]!.seq < first.lines[39]!.seq);
  assert.deepEqual(botLedger.delta('alice', 'reviewer', 'builder', 1000), first);
  botLedger.advance('alice', 'reviewer', 'builder', first.throughSeq);
  botLedger.advance('alice', 'reviewer', 'builder', 0);
  const rest = botLedger.delta('alice', 'reviewer', 'builder', 40);
  assert.equal(rest.lines.length, 5); assert.equal(rest.hasMore, false);
  botLedger.advance('alice', 'reviewer', 'builder', rest.throughSeq);
  assert.deepEqual(botLedger.delta('alice', 'reviewer', 'builder', 40), { lines: [], throughSeq: rest.throughSeq, hasMore: false });
  const page = botLedger.page('alice', 'reviewer', 'builder', { limit: 2 });
  assert.equal(page.lines.length, 2); assert.ok(page.lines[0]!.seq > page.lines[1]!.seq);
  assert.equal(page.nextBefore, page.lines[1]!.seq);
  assert.equal(botLedger.page('alice', 'reviewer', 'builder', { before: page.nextBefore!, limit: 2 }).lines[0]!.seq, page.lines[1]!.seq - 1);
  assert.throws(() => botLedger.delta('alice', 'builder', 'builder', 0), /limit/);
});
test('owner-wide reads intersect exclusions; archived workspaces never supply lines', () => {
  append('local'); append('other', 'other');
  assert.equal(botLedger.canRead('alice', 'reviewer', 'builder'), true, 'different default workspaces are readable in P1');
  assert.equal(botLedger.canRead('alice', 'builder', 'builder'), true);
  assert.equal(botLedger.canRead('alice', 'builder', 'builder', ['builder']), false, 'a carried exclusion hides even the reader\'s own ledger');
  assert.equal(botLedger.canRead('alice', 'reviewer', 'builder', ['builder']), false);
  assert.equal(botLedger.canRead('bob', 'reviewer', 'builder'), false);
  assert.equal(botLedger.canRead('alice', 'reviewer', 'foreign-bot'), false);
  getDb().prepare("UPDATE bots SET read_exclusions='[\"builder\"]' WHERE id='reviewer'").run();
  assert.equal(botLedger.canRead('alice', 'reviewer', 'builder'), false);
  assert.throws(() => botLedger.page('alice', 'reviewer', 'builder', {}), /cannot read/);
  getDb().prepare("UPDATE workspaces SET archived_at=1 WHERE id='other'").run();
  assert.equal(botLedger.page('alice', 'builder', 'builder', {}).lines.length, 1);
  assert.throws(() => append('archived', 'other'), /Live workspace/);
  assert.throws(() => append('foreign', 'foreign'), /Live workspace/);
  getDb().prepare("UPDATE bots SET archived_at=1 WHERE id='builder'").run();
  assert.equal(botLedger.canRead('alice', 'reviewer', 'builder'), false);
});
test('page caps at ledgerPageMax', () => {
  for (let i = 0; i < 105; i++) append(`line-${i}`);
  const page = botLedger.page('alice', 'builder', 'builder', { limit: 1000 });
  assert.equal(page.lines.length, BOT_LIMITS.ledgerPageMax); assert.notEqual(page.nextBefore, null);
});
