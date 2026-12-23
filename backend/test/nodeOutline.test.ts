import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { MAX_OUTLINE_WHOLE_NODES, NODE_OUTLINE_COLUMNS, NODE_OUTLINE_VERSION } from 'michi-shared';

import { closeDb, getDb, initDb } from '../src/services/db';
import {
  loadWorkspaceMeta, loadWorkspaceOutline, saveEdge, saveMessage, saveNode, saveTree, saveWorkspace, type NodeRow,
} from '../src/services/dbRepository';
import { setupPersistenceRoutes } from '../src/routes/persistence';

type Row = Record<string, unknown>;
interface Body { workspace: Row; trees: Row[]; nodes: Row[]; nodeOutlines?: Row[]; edges: Row[]; messages: Row[]; contexts: Row[] }

function node(id: string, fields: Partial<NodeRow> = {}): NodeRow {
  return {
    id, workspace_id: 'ws', tree_id: 't-1', parent_node_id: null, kind: 'chat', title: id, status: 'idle',
    minimized: 0, spawned_by_agent: 0, created_at: 1, ...fields,
  };
}

const byId = (rows: Row[]) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));

describe('outline reads of one workspace', () => {
  let tmpDir: string;
  const originalCloud = process.env.MICHI_CLOUD;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-node-outline-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    saveWorkspace({ id: 'ws', name: 'Workspace', created_at: 1, updated_at: 1, active_tree_id: 't-1', cwd: null, settings: null });
    saveTree({ id: 't-1', workspace_id: 'ws', root_node_id: 'root', name: null, archived_at: null, pinned_at: null, last_active_at: 2, created_at: 1 });
    saveNode(node('root', { branch_overview: JSON.stringify([{ at: 1, text: 'Overview' }]), pinned_at: 7 }));
    saveNode(node('child', { parent_node_id: 'root', created_at: 2, runtime_id: 'claude', model_id: 'opus' }));
    saveNode(node('trashed', { parent_node_id: 'root', created_at: 3, deleted_at: 9, deletion_group_id: 'g-1' }));
    saveNode(node('purged', { parent_node_id: 'root', created_at: 4 }));
    getDb().prepare("UPDATE nodes SET purged_at = 5 WHERE id = 'purged'").run();
    saveEdge({ id: 'e-1', workspace_id: 'ws', source_node_id: 'root', target_node_id: 'child', kind: 'branch', created_at: 1 });
    for (const [seq, role] of [[0, 'user'], [1, 'assistant']] as const) {
      saveMessage({ id: `m-${seq}`, node_id: 'child', role, content: 'hi', blocks: null, tool_calls: null, metadata: null, seq, created_at: seq });
    }
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (originalCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = originalCloud;
  });

  async function read(...queries: string[]): Promise<Array<{ status: number; body: Body }>> {
    const app = express();
    app.use('/api', setupPersistenceRoutes());
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workspaces/ws`;
      const answers = [];
      for (const query of queries) {
        const res = await fetch(`${base}?${query}`);
        answers.push({ status: res.status, body: await res.json() as Body });
      }
      return answers;
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  test('sends the named threads as a whole read does, the others as their outline columns, and every tree and edge', async () => {
    const [{ body: whole }, { body: outline, status }] = await read('meta=1', `meta=1&outline=${NODE_OUTLINE_VERSION}&nodes=child,purged,unknown`);
    assert.equal(status, 200);
    assert.deepEqual(outline.nodes, whole.nodes.filter(n => n.id === 'child'));
    assert.equal(outline.nodes[0].message_count, 2);
    const expected = whole.nodes.filter(n => n.id !== 'child').map(n =>
      Object.fromEntries(NODE_OUTLINE_COLUMNS.filter(column => n[column] !== null).map(column => [column, n[column]])));
    assert.deepEqual(byId(outline.nodeOutlines!), byId(expected));
    assert.deepEqual(byId(outline.nodeOutlines!).map(n => n.id), ['root', 'trashed'], 'a purged thread is not read');
    assert.equal(outline.nodeOutlines!.find(n => n.id === 'trashed')!.deletion_group_id, 'g-1');
    assert.equal('branch_overview' in outline.nodeOutlines!.find(n => n.id === 'root')!, false);
    for (const key of ['workspace', 'trees', 'edges', 'messages', 'contexts'] as const) assert.deepEqual(outline[key], whole[key], key);
  });

  test('a column added to the outline comes with a new version, so an older backend answers whole', () => {
    assert.deepEqual([NODE_OUTLINE_VERSION, NODE_OUTLINE_COLUMNS.length], [1, 20]);
  });

  test('answers whole without the parameter, or for a version it does not know, and refuses a bad list', async () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `n${index}`).join(',');
    const [whole, newer, none, most, tooMany, empty] = await read(
      'meta=1', `meta=1&outline=${NODE_OUTLINE_VERSION + 1}&nodes=child`, 'meta=1&outline=1',
      `meta=1&outline=1&nodes=${ids(MAX_OUTLINE_WHOLE_NODES)}`, `meta=1&outline=1&nodes=${ids(MAX_OUTLINE_WHOLE_NODES + 1)}`, 'meta=1&outline=1&nodes=a,,b',
    );
    assert.equal('nodeOutlines' in whole.body, false);
    assert.deepEqual(newer.body, whole.body);
    assert.deepEqual([none.body.nodes.length, none.body.nodeOutlines!.length], [0, 3]);
    assert.equal(most.status, 200);
    assert.equal(tooMany.status, 400);
    assert.equal(empty.status, 400);
  });

  test('is scoped to the owner in cloud mode as a whole read is', () => {
    saveWorkspace({ id: 'ws', name: 'Workspace', created_at: 1, updated_at: 1, active_tree_id: 't-1', cwd: null, settings: null, owner_user_id: 'alice' });
    process.env.MICHI_CLOUD = '1';
    assert.equal(loadWorkspaceMeta('ws', 'bob'), null);
    assert.equal(loadWorkspaceOutline('ws', ['child'], 'bob'), null);
    const mine = loadWorkspaceOutline('ws', ['child'], 'alice')!;
    assert.deepEqual([mine.nodes.map(n => n.id), byId(mine.nodeOutlines as unknown as Row[]).map(n => n.id)], [['child'], ['root', 'trashed']]);
  });
});
