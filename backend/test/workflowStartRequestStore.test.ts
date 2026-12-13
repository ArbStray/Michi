import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeDb, getDb } from '../src/services/db';
import { SqliteScriptRunStore } from '../src/services/workflows/store';

test('an accepted Start reserves its proposal for the requesting owner and proposing turn', () => {
  const db = getDb();
  try {
    db.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('w', 'Workflows', 1);
      INSERT INTO nodes (id, workspace_id) VALUES ('chat', 'w');
    `);
    const insert = db.prepare(`INSERT INTO multi_model_runs
      (id, native_id, owner_user_id, workspace_id, caller_node_id, caller_turn_id, status, plan_json, state_json, created_at, updated_at)
      VALUES (?, ?, 'owner', 'w', 'chat', ?, 'proposed', '{"version":3,"kind":"script","body":"return 1"}', ?, ?, 1)`);
    insert.run('queued', 'wfs_queued', 'turn-a', JSON.stringify({ version: 3, startRequest: { userId: 'owner', at: 2 } }), 1);
    const store = new SqliteScriptRunStore();
    const caller = { ownerUserId: 'owner', workspaceId: 'w', nodeId: 'chat', turnId: 'turn-a' };
    assert.equal(store.proposedFor(caller)?.id, 'queued');
    assert.equal(store.proposedFor({ ...caller, turnId: 'turn-b' })?.id, undefined);
    assert.equal(store.proposedFor({ ...caller, ownerUserId: 'other' }), null);
    assert.equal(store.proposedFor({ ...caller, workspaceId: 'other' }), null);
    insert.run('draft', 'wfs_draft', 'turn-b', '{"version":3}', 3);
    assert.equal(store.proposedFor(caller)?.id, 'queued');
    assert.equal(store.proposedFor({ ...caller, turnId: 'turn-c' })?.id, 'draft');
  } finally {
    closeDb();
  }
});
