import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOT_LEDGER_GLYPH,
  BOT_LEDGER_KINDS,
  BOT_LIMITS,
  type BotStep,
  type BotTaskDto,
  botTaskLine,
  clipCodePoints,
  codePoints,
  groupBotTasks,
  isBotsChangedEvent,
  nodePermissionForTier,
  parseBotReceiptOutput,
  selectCurrentStep,
  stepsNewestFirst,
  taskStatusForBotState,
} from '../src/bots';

const step = (seq: number, status: BotStep['status'], text = `s${seq}`): BotStep => ({
  id: `st${seq}`, seq, text, result: status === 'done' ? 'ok' : null, status, requestId: null, closedBy: null, createdAt: seq, updatedAt: seq,
});

const task = (over: Partial<BotTaskDto>): BotTaskDto => ({
  ref: { workspaceId: 'w', databaseId: 'd', rowId: over.title ?? 'r' }, rev: 1, botId: 'b', sessionNodeId: 'n', title: 't', goal: '',
  state: 'running', status: 'doing', origin: 'bot', requesterBotId: null, replyTo: null, parentMessage: null, steps: [], request: null, result: null, error: null,
  conversationIds: [], startedAt: 0, endedAt: null, updatedAt: 0, ...over,
});

test('code points count emoji and CJK as one each', () => {
  assert.equal(codePoints('找原因'), 3);
  assert.equal(codePoints('👍🏽'), 2);
  assert.equal(clipCodePoints('一二三四五', 3), '一二三');
});

test('D14 status mapping', () => {
  assert.equal(taskStatusForBotState('running'), 'doing');
  assert.equal(taskStatusForBotState('asking_bot'), 'doing');
  assert.equal(taskStatusForBotState('waiting_user'), 'waiting');
  assert.equal(taskStatusForBotState('failed'), 'waiting');
  assert.equal(taskStatusForBotState('done'), 'done');
  assert.equal(taskStatusForBotState('stopped'), 'todo');
});

test('D18d current step is the newest running step', () => {
  assert.equal(selectCurrentStep([step(1, 'running'), step(3, 'running'), step(2, 'done')])?.seq, 3);
  assert.equal(selectCurrentStep([step(1, 'done'), step(2, 'waiting')]), null);
  assert.deepEqual(stepsNewestFirst([step(1, 'done'), step(3, 'done'), step(2, 'done')]).map((s) => s.seq), [3, 2, 1]);
});

test('task line: request, failure, result, else current step', () => {
  assert.equal(botTaskLine(task({ steps: [step(1, 'running', '找原因')] })), '找原因');
  assert.equal(botTaskLine(task({ state: 'waiting_user', request: { id: 'q', kind: 'choice', short: '要你选', since: 1 } })), '要你选');
  assert.equal(botTaskLine(task({ state: 'failed', error: 'PDF 打不开' })), 'PDF 打不开');
  assert.equal(botTaskLine(task({ state: 'done', result: '改好了', steps: [step(1, 'running')] })), '改好了');
});

test('D15 groups: failed waits on you, stopped is To do, Done keeps seven days', () => {
  const now = BOT_LIMITS.doneWindowMs * 3;
  const g = groupBotTasks([
    task({ title: 'a', state: 'failed', endedAt: 5, updatedAt: 5 }),
    task({ title: 'b', state: 'waiting_user', request: { id: 'q', kind: 'approval', short: 'x', since: 1 } }),
    task({ title: 'c', state: 'stopped' }),
    task({ title: 'd', state: 'done', endedAt: now - 1000 }),
    task({ title: 'e', state: 'done', endedAt: now - BOT_LIMITS.doneWindowMs - 1 }),
    task({ title: 'f', state: 'asking_bot' }),
  ], now);
  assert.deepEqual(g.waiting.map((t) => t.title), ['b', 'a']);
  assert.deepEqual(g.running.map((t) => t.title), ['f']);
  assert.deepEqual(g.todo.map((t) => t.title), ['c']);
  assert.deepEqual(g.done.map((t) => t.title), ['d']);
  assert.equal(g.olderDoneCount, 1);
});

test('tiers map to node permission fields', () => {
  assert.deepEqual(nodePermissionForTier('approve_for_me'), { mode: 'ask', approveForMe: true });
  assert.deepEqual(nodePermissionForTier('yolo'), { mode: 'yolo', approveForMe: false });
});

test('receipt output and change event parsers reject malformed input', () => {
  const ok = { task: { workspaceId: 'w', databaseId: 'd', rowId: 'r' }, botId: 'b', sessionNodeId: 'n', title: 't' };
  assert.deepEqual(parseBotReceiptOutput(JSON.stringify(ok)), ok);
  assert.equal(parseBotReceiptOutput('{"task":{}}'), null);
  assert.equal(parseBotReceiptOutput('not json'), null);
  assert.equal(isBotsChangedEvent({ change: 'task', botId: 'b', workspaceId: 'w', rowId: 'r', at: 1 }), true);
  assert.equal(isBotsChangedEvent({ change: 'other', botId: 'b', workspaceId: 'w' }), false);
});

test('a Bot task row\'s Bot cell is written only by the server', async () => {
  const { applyPageDatabaseOps, parsePageDatabaseOps, BOT_TASK_COLUMN_ID } = await import('../src/pages/database');
  const db = {
    id: 'db', workspaceId: 'ws', title: 'Tasks', revision: 1, updatedAt: 1,
    columns: [{ id: 'task', name: 'Task', type: 'text' as const },
      { id: BOT_TASK_COLUMN_ID, name: 'Bot', type: 'select' as const, options: [{ value: 'builder' }, { value: 'reviewer' }] }],
    views: [], rows: [{ id: 'r', values: { task: 'Fix', [BOT_TASK_COLUMN_ID]: 'builder' }, position: 0, rev: 1, edited: {}, bodyEditedAt: null, updatedAt: 1 }],
  };
  const apply = (actor: 'user' | 'agent', ops: unknown[]) => {
    const parsed = parsePageDatabaseOps(ops, actor);
    if (!parsed.ok) throw new Error(parsed.error);
    return applyPageDatabaseOps(db, parsed.ops, { actor, revision: 2, now: 2, newId: prefix => `${prefix}-new` }).database;
  };
  for (const actor of ['user', 'agent'] as const) {
    assert.throws(() => apply(actor, [{ op: 'row.update', id: 'r', expectRev: 1, values: { [BOT_TASK_COLUMN_ID]: 'reviewer' } }]), /hand it off/);
    assert.throws(() => apply(actor, [{ op: 'row.update', id: 'r', expectRev: 1, values: { [BOT_TASK_COLUMN_ID]: null } }]), /hand it off/);
    assert.throws(() => apply(actor, [{ op: 'row.add', values: { task: 'New', [BOT_TASK_COLUMN_ID]: 'builder' } }]), /hand it off/);
  }
  const saved = apply('user', [{ op: 'row.update', id: 'r', values: { task: 'Renamed', [BOT_TASK_COLUMN_ID]: 'builder' } }]);
  assert.equal(saved.rows[0]!.values.task, 'Renamed');
});

test('a Bot task row\'s Status is read-only; other rows keep theirs editable (owner 2026-12-18)', async () => {
  const { applyPageDatabaseOps, parsePageDatabaseOps, BOT_TASK_COLUMN_ID } = await import('../src/pages/database');
  const row = (id: string, bot: string | null) => ({ id, values: { task: id, status: 'doing', [BOT_TASK_COLUMN_ID]: bot },
    position: 0, rev: 1, edited: {}, bodyEditedAt: null, updatedAt: 1 });
  const db = {
    id: 'db', workspaceId: 'ws', title: 'Tasks', revision: 1, updatedAt: 1,
    columns: [{ id: 'task', name: 'Task', type: 'text' as const }, { id: 'status', name: 'Status', type: 'select' as const, options: [{ value: 'doing' }, { value: 'done' }] },
      { id: BOT_TASK_COLUMN_ID, name: 'Bot', type: 'select' as const, options: [{ value: 'builder' }] }],
    views: [], rows: [row('bot-row', 'builder'), row('plain', null)],
  };
  const apply = (actor: 'user' | 'agent', ops: unknown[]) => {
    const parsed = parsePageDatabaseOps(ops, actor);
    if (!parsed.ok) throw new Error(parsed.error);
    return applyPageDatabaseOps(db, parsed.ops, { actor, revision: 2, now: 2, newId: prefix => `${prefix}-new` }).database;
  };
  for (const actor of ['user', 'agent'] as const) {
    assert.throws(() => apply(actor, [{ op: 'row.update', id: 'bot-row', expectRev: 1, values: { status: 'done' } }]), /Its Bot sets Status/, actor);
    assert.equal(apply(actor, [{ op: 'row.update', id: 'plain', expectRev: 1, values: { status: 'done' } }]).rows[1]!.values.status, 'done');
    assert.equal(apply(actor, [{ op: 'row.update', id: 'bot-row', expectRev: 1, values: { task: 'Renamed', status: 'doing' } }]).rows[0]!.values.task, 'Renamed');
  }
});

test('a Bot task database\'s Bot column keeps its type and options; it may be renamed, resized or moved', async () => {
  const { applyPageDatabaseOps, parsePageDatabaseOps, BOT_TASK_COLUMN_ID } = await import('../src/pages/database');
  const db = {
    id: 'db', workspaceId: 'ws', title: 'Tasks', revision: 1, updatedAt: 1,
    columns: [{ id: 'task', name: 'Task', type: 'text' as const },
      { id: BOT_TASK_COLUMN_ID, name: 'Bot', type: 'select' as const, options: [{ value: 'builder' }] }],
    views: [], rows: [{ id: 'r', values: { task: 'Fix', [BOT_TASK_COLUMN_ID]: 'builder' }, position: 0, rev: 1, edited: {}, bodyEditedAt: null, updatedAt: 1 }],
  };
  const apply = (actor: 'user' | 'agent', ops: unknown[]) => {
    const parsed = parsePageDatabaseOps(ops, actor);
    if (!parsed.ok) throw new Error(parsed.error);
    return applyPageDatabaseOps(db, parsed.ops, { actor, revision: 2, now: 2, newId: prefix => `${prefix}-new` }).database;
  };
  // Agents edit rows only (parsePageDatabaseOps); a person's schema edits reach the guard.
  for (const op of [
    { op: 'column.update', id: BOT_TASK_COLUMN_ID, patch: { type: 'text' } },
    { op: 'column.update', id: BOT_TASK_COLUMN_ID, patch: { options: [] } },
    { op: 'column.update', id: BOT_TASK_COLUMN_ID, patch: { editable: true } },
    { op: 'column.delete', id: BOT_TASK_COLUMN_ID },
    { op: 'option.add', id: BOT_TASK_COLUMN_ID, option: { value: 'x' } },
  ]) {
    assert.throws(() => apply('user', [op]), /set by Bots/, op.op);
    assert.throws(() => apply('agent', [op]), /agents may only edit rows/, op.op);
  }
  const renamed = apply('user', [{ op: 'column.update', id: BOT_TASK_COLUMN_ID, patch: { name: 'Owner', width: 160 } }]);
  assert.equal(renamed.columns.find(c => c.id === BOT_TASK_COLUMN_ID)!.name, 'Owner');
  assert.equal(apply('user', [{ op: 'column.delete', id: 'task' }]).columns.length, 1);
});

test('ledger glyphs: one per kind, the user\'s own line marked in English', () => {
  assert.deepEqual(Object.keys(BOT_LEDGER_GLYPH).sort(), [...BOT_LEDGER_KINDS].sort());
  assert.equal(BOT_LEDGER_GLYPH.user_said, 'You');
  // Michi's interface is English (owner 2026-12-18): no glyph is a CJK word.
  for (const glyph of Object.values(BOT_LEDGER_GLYPH)) assert.doesNotMatch(glyph, /\p{Script=Han}/u);
});
