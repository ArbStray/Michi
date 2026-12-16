/**
 * discardBlankBranches: a window closing a blank branch's pane asks the
 * backend to discard it, and only a branch that holds nothing here goes.
 * Repository level, as trashPurgeRepository.test.ts: the route is a thin wrapper.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { initDb, closeDb, getDb } from '../src/services/db';
import { saveWorkspace, saveNode, listNodes, listEdges, discardBlankBranches } from '../src/services/dbRepository';
import type { NodeRow } from '../src/services/dbRepository';

function insertWorkspace(id: string) {
  saveWorkspace({
    id, name: 'test', cwd: null, active_tree_id: null,
    created_at: 1, updated_at: 1, settings: null,
    deleted_at: null, archived_at: null,
  });
}

function insertNode(wsId: string, id: string, fields: Partial<NodeRow> = {}) {
  saveNode({
    id, workspace_id: wsId, tree_id: null, parent_node_id: null,
    kind: 'chat', title: null, status: 'idle',
    position_x: null, position_y: null, minimized: 0,
    deleted_at: null, deletion_group_id: null,
    spawned_by_agent: 0, current_mode_id: null, pane_width: null,
    digest: null, follow_ups: null, acp_session_id: null,
    runtime_id: null, provider_id: null, model_id: null,
    reasoning: null, resume_fingerprint: null,
    composer_draft: null, external_session_id: null,
    created_at: 1,
    ...fields,
  } as NodeRow);
}

function insertEdge(wsId: string, source: string, target: string, kind = 'branch') {
  getDb().prepare('INSERT INTO edges (id, workspace_id, source_node_id, target_node_id, kind) VALUES (?, ?, ?, ?, ?)')
    .run(`${kind}-${source}-${target}`, wsId, source, target, kind);
}

/** A thread root with a blank branch under it, joined by its branch edge. */
function blankBranch(wsId: string, id: string, fields: Partial<NodeRow> = {}) {
  insertNode(wsId, id, { parent_node_id: 'root', ...fields });
  insertEdge(wsId, 'root', id);
}

const liveIds = (wsId: string) => listNodes(wsId).map((node) => node.id).sort();

describe('discardBlankBranches', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-blank-branch-test-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    closeDb();
    initDb();
    insertWorkspace('ws1');
    insertNode('ws1', 'root', { title: 'Thread' });
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('discards a branch with nothing in it, and its branch edge', () => {
    blankBranch('ws1', 'blank', { composer_draft: '{"__michiWindowDrafts":{"win-0":null}}' });

    assert.deepEqual(discardBlankBranches('ws1', ['blank']), ['blank']);
    assert.deepEqual(liveIds('ws1'), ['root']);
    assert.equal(listEdges('ws1').length, 0);
    const row = getDb().prepare('SELECT purged_at FROM nodes WHERE id = ?').get('blank') as { purged_at: number | null };
    assert.ok(row.purged_at, 'tombstoned, so a stale write cannot bring it back');
  });

  test('keeps a branch that holds something, or was made into something', () => {
    const draft = JSON.stringify({ __michiWindowDrafts: { 'win-0': JSON.stringify({ value: 'hi', mentions: [] }) } });
    blankBranch('ws1', 'drafted', { composer_draft: draft });
    blankBranch('ws1', 'named', { title: 'Named' });
    blankBranch('ws1', 'pinned', { pinned_at: 5 } as Partial<NodeRow>);
    blankBranch('ws1', 'spawned', { spawned_by_agent: 1 });
    blankBranch('ws1', 'trashed', { deleted_at: 5, deletion_group_id: 'g1' });
    blankBranch('ws1', 'messaged');
    getDb().prepare('INSERT INTO messages (id, node_id, role, content, seq, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('m1', 'messaged', 'user', 'hello', 1, 1);
    blankBranch('ws1', 'turned');
    getDb().prepare('INSERT INTO turns (turn_id, node_id, assistant_message_id, status, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('t1', 'turned', 'a1', 'running', 1, 1);
    blankBranch('ws1', 'parent');
    blankBranch('ws1', 'child', { parent_node_id: 'parent' });
    insertEdge('ws1', 'parent', 'child');
    blankBranch('ws1', 'linked');
    insertEdge('ws1', 'linked', 'root', 'link');
    blankBranch('ws1', 'reviewed');
    getDb().prepare('INSERT INTO review_drafts (id, workspace_id, chat_node_id, kind, source_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('r1', 'ws1', 'reviewed', 'comment', 'k', 1, 1);
    const kept = ['drafted', 'named', 'pinned', 'spawned', 'trashed', 'messaged', 'turned', 'parent', 'linked', 'reviewed'];

    assert.deepEqual(discardBlankBranches('ws1', [...kept, 'root']), []);
    assert.deepEqual(liveIds('ws1'), ['child', ...kept, 'root'].sort());
  });

  test('never discards a thread root or another workspace\'s branch', () => {
    insertWorkspace('ws2');
    insertNode('ws2', 'root2');
    insertNode('ws2', 'other', { parent_node_id: 'root2' });
    insertEdge('ws2', 'root2', 'other');
    insertNode('ws1', 'bare');

    assert.deepEqual(discardBlankBranches('ws1', ['other', 'bare', 'missing']), []);
    assert.deepEqual(liveIds('ws2'), ['other', 'root2']);
    assert.deepEqual(liveIds('ws1'), ['bare', 'root']);
  });
});
