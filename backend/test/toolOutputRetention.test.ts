import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeDb, initDb } from '../src/services/db';
import { saveNode, saveWorkspace } from '../src/services/dbRepository';
import { pruneToolOutputs } from '../src/services/repository/toolOutputs';
import { purgeCompanionToolOutputs } from '../src/services/companion/repository';

const DAY = 86_400_000;
const now = 10 * DAY;
after(closeDb);

test('bounded passes retain parsed calls, skip active turns, and preserve message identity', () => {
  const db = initDb();
  for (const id of ['work', 'assistant']) {
    saveWorkspace({ id, name: id, created_at: 1, updated_at: 1 });
  }
  db.prepare('UPDATE workspaces SET settings=? WHERE id=?').run('{"system":"assistant"}', 'assistant');
  for (const [id, workspace_id] of [['chat', 'work'], ['upkeep', 'work'], ['busy', 'work'], ['v', 'assistant'], ['v-upkeep', 'assistant']]) {
    saveNode({ id, workspace_id, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  }
  db.exec("UPDATE nodes SET maintenance_job_id = 'job' WHERE id IN ('upkeep','busy','v-upkeep')");
  const edge = '😀'.repeat(256);
  const output = edge + '界'.repeat(14_000) + edge;
  const call = { id: 'shell', title: 'Bash', status: 'failed', inputJson: '{"cmd":"test"}', output };
  const calls = [call, { ...call, toolName: 'michi:edit_page' }, { ...call, title: 'michi_call_tool', inputJson: '{"tool":"read_page"}' },
    { ...call, output: 'x'.repeat(2560) }, { ...call, output: '' }];
  const raw = JSON.stringify(calls);
  const insert = db.prepare("INSERT INTO messages(id,node_id,role,content,tool_calls,seq,created_at,rev) VALUES (?,?,'assistant','answer',?,5,?,9)");
  for (const [id, node, age] of [
    ['noop', 'chat', 7 * DAY], ['old', 'chat', 7 * DAY], ['young', 'chat', 7 * DAY - 1],
    ['up', 'upkeep', DAY], ['new-up', 'upkeep', DAY - 1], ['held', 'busy', DAY], ['live', 'chat', 8 * DAY],
    ['private', 'v', 8 * DAY], ['live-v', 'v', 8 * DAY], ['private-up', 'v-upkeep', 8 * DAY],
  ] as const) insert.run(id, node, id === 'noop' ? 'bad json' : raw, now - age);
  const turn = db.prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,last_seq,started_at,updated_at) VALUES (?,?,?,'active',42,1,1)");
  turn.run('held-turn', 'busy', 'another-message');
  turn.run('chat-turn', 'chat', 'live');
  turn.run('v-turn', 'v', 'live-v');
  const turns = () => db.prepare('SELECT * FROM turns ORDER BY turn_id').all();
  const before = turns();
  const stored = (id: string) => db.prepare('SELECT tool_calls FROM messages WHERE id = ?').get(id)!.tool_calls as string;
  let changed = 0;
  for (let batch = 0; ; batch++) {
    assert.ok(batch < 10, 'no-op rows must not starve the next batch');
    const result = pruneToolOutputs(now, 1);
    assert.ok(result.changed <= 1);
    changed += result.changed;
    if (!result.more) break;
  }
  assert.equal(changed, 3);
  assert.deepEqual(JSON.parse(stored('old')), [{ ...call, output: `${edge}\n… 41 KB cleared after 7 days …\n${edge}` }, ...calls.slice(1)]);
  const cleared = calls.map(c => ({ ...c, output: 'Output cleared 1 day after upkeep' }));
  assert.deepEqual(JSON.parse(stored('up')), cleared);
  assert.deepEqual(JSON.parse(stored('private-up')), cleared);
  for (const id of ['young', 'new-up', 'held', 'live', 'private', 'live-v']) assert.equal(stored(id), raw, id);
  assert.deepEqual(pruneToolOutputs(now), { changed: 0, more: false });
  assert.equal(purgeCompanionToolOutputs(now), 1);
  assert.equal(stored('live-v'), raw);
  assert.deepEqual(JSON.parse(stored('private-up')), cleared);
  assert.deepEqual(turns(), before);
  assert.deepEqual({ ...db.prepare("SELECT id,node_id,seq,rev,content FROM messages WHERE id='old'").get() },
    { id: 'old', node_id: 'chat', seq: 5, rev: 9, content: 'answer' });
});
