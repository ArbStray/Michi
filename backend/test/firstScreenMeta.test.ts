import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { LEAN_NODE_FIELDS } from 'michi-shared';

import { closeDb, getDb, initDb } from '../src/services/db';
import {
  loadFirstScreenWorkspacesMeta, saveEdge, saveMessage, saveNode, saveTree, saveWorkspace, type NodeRow,
} from '../src/services/dbRepository';
import { setupPersistenceRoutes } from '../src/routes/persistence';
import { VIA_HEADER } from '../src/services/accessLog';

const OVERVIEW = JSON.stringify([{ at: 1, text: 'Overview' }]);

function node(id: string, workspaceId: string, treeId: string, fields: Partial<NodeRow> = {}): NodeRow {
  return {
    id, workspace_id: workspaceId, tree_id: treeId, parent_node_id: null, kind: 'chat', title: id, status: 'idle',
    minimized: 0, spawned_by_agent: 0, created_at: 1, ...fields,
  };
}

/** A thread `t-<name>` with root `<name>`, active at `at`. */
function thread(workspaceId: string, name: string, at: number, fields: { archived?: boolean; pinned?: boolean } = {}): void {
  saveTree({
    id: `t-${name}`, workspace_id: workspaceId, root_node_id: name, name: null,
    archived_at: fields.archived ? at : null, pinned_at: fields.pinned ? at : null, last_active_at: at, created_at: 1,
  });
  saveNode(node(name, workspaceId, `t-${name}`, { branch_overview: OVERVIEW }));
}

interface Body {
  workspaces: Array<{
    workspace: { id: string };
    trees: Array<{ id: string }>;
    nodes: Array<Record<string, unknown>>;
    edges: Array<{ id: string }>;
    contexts: Array<{ id: string }>;
  }>;
  partial?: boolean;
  structureCursor?: unknown;
  leanNodeFields?: string[];
}

describe('first-screen workspace metadata', () => {
  let tmpDir: string;
  const originalCloud = process.env.MICHI_CLOUD;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-first-screen-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    // ws: eight threads, newest first a1..a5 listed, one archived, one in Trash,
    // the active one oldest, plus a pinned old one and a branch inside a1.
    saveWorkspace({ id: 'ws', name: 'Workspace', created_at: 1, updated_at: 1, active_tree_id: 't-old-active', cwd: null, settings: null });
    thread('ws', 'a1', 100);
    saveNode(node('a1-child', 'ws', 't-a1', { parent_node_id: 'a1' }));
    saveEdge({ id: 'branch-a1', workspace_id: 'ws', source_node_id: 'a1', target_node_id: 'a1-child', kind: 'branch', created_at: 1 });
    thread('ws', 'archived', 99, { archived: true });
    thread('ws', 'trashed', 98);
    saveNode(node('trashed', 'ws', 't-trashed', { deleted_at: 98 }));
    thread('ws', 'a2', 97);
    thread('ws', 'a3', 96);
    thread('ws', 'pinned', 10, { pinned: true });
    thread('ws', 'pane', 5);
    saveNode(node('pane-child', 'ws', 't-pane', { parent_node_id: 'pane' }));
    saveEdge({ id: 'branch-pane', workspace_id: 'ws', source_node_id: 'pane', target_node_id: 'pane-child', kind: 'branch', created_at: 1 });
    thread('ws', 'old-active', 2);
    // A merge chat in a recent thread, its source in an old one; a digest source older still.
    thread('ws', 'merge', 95);
    thread('ws', 'merge-src', 3);
    saveEdge({ id: 'merge-edge', workspace_id: 'ws', source_node_id: 'merge-src', target_node_id: 'merge', kind: 'merge', created_at: 1 });
    thread('ws', 'unrelated', 1);
    saveMessage({ id: 'm-0', node_id: 'a1', role: 'user', content: 'hi', blocks: null, tool_calls: null, metadata: null, seq: 0, created_at: 1 });
    saveMessage({ id: 'm-1', node_id: 'a1', role: 'assistant', content: 'hello', blocks: null, tool_calls: null, metadata: null, seq: 1, created_at: 2 });
    // ws-small: fewer threads than the first screen keeps.
    saveWorkspace({ id: 'ws-small', name: 'Small', created_at: 1, updated_at: 0, active_tree_id: null, cwd: null, settings: null });
    thread('ws-small', 's1', 50);
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (originalCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = originalCloud;
  });

  async function withServer<T>(run: (base: string) => Promise<T>): Promise<T> {
    const app = express();
    app.use('/api', setupPersistenceRoutes());
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  const treeIds = (body: Body, workspaceId: string) =>
    body.workspaces.find(w => w.workspace.id === workspaceId)!.trees.map(t => t.id).sort();
  const nodeIds = (body: Body, workspaceId: string) =>
    body.workspaces.find(w => w.workspace.id === workspaceId)!.nodes.map(n => n.id as string).sort();

  test('keeps the newest listed threads, the pinned, the active and the requested ones, and says it is partial', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/workspaces/all?meta=1&firstTrees=2&nodes=pane-child`);
      assert.equal(res.status, 200);
      const body = await res.json() as Body;
      assert.equal(body.partial, true);
      assert.ok(body.structureCursor, 'the cursor rides along as on a full read');
      assert.deepEqual(body.workspaces.map(w => w.workspace.id).sort(), ['ws', 'ws-small'], 'every workspace is listed');
      // a1, a2 by recency (archived and trashed do not take a place); pinned; active; pane's tree; nothing else.
      assert.deepEqual(treeIds(body, 'ws'), ['t-a1', 't-a2', 't-old-active', 't-pane', 't-pinned']);
      assert.deepEqual(nodeIds(body, 'ws'), ['a1', 'a1-child', 'a2', 'old-active', 'pane', 'pane-child', 'pinned']);
      const ws = body.workspaces.find(w => w.workspace.id === 'ws')!;
      assert.deepEqual(ws.edges.map(e => e.id).sort(), ['branch-a1', 'branch-pane']);
      assert.equal(ws.nodes.find(n => n.id === 'a1')!.message_count, 2, 'counts as on a full read');
      assert.equal(ws.nodes.find(n => n.id === 'a1')!.branch_overview, OVERVIEW, 'not lean unless asked');
      assert.deepEqual(treeIds(body, 'ws-small'), ['t-s1']);
    });
  });

  test('a merge chat brings its source thread, one cross-tree hop', async () => {
    await withServer(async (base) => {
      const body = await (await fetch(`${base}/workspaces/all?meta=1&firstTrees=4`)).json() as Body;
      // a1, a2, a3, merge by recency; merge-src through the merge edge.
      assert.deepEqual(treeIds(body, 'ws'), ['t-a1', 't-a2', 't-a3', 't-merge', 't-merge-src', 't-old-active', 't-pinned']);
      const ws = body.workspaces.find(w => w.workspace.id === 'ws')!;
      assert.ok(ws.edges.some(e => e.id === 'merge-edge'), 'an edge whose ends both came');
    });
  });

  test('archived and trashed threads wait for the full read, unless named; a first screen that leaves nothing out matches it', async () => {
    await withServer(async (base) => {
      const full = await (await fetch(`${base}/workspaces/all?meta=1`)).json() as Body;
      const wide = await (await fetch(`${base}/workspaces/all?meta=1&firstTrees=500`)).json() as Body;
      assert.equal(wide.partial, true);
      const left = treeIds(full, 'ws').filter(id => !treeIds(wide, 'ws').includes(id));
      assert.deepEqual(left, ['t-archived', 't-trashed']);
      const named = await (await fetch(`${base}/workspaces/all?meta=1&firstTrees=500&nodes=archived,trashed`)).json() as Body;
      assert.equal('partial' in named, false);
      assert.equal('partial' in full, false);
      assert.deepEqual(named.workspaces, full.workspaces);
    });
  });

  test('a system workspace comes whole: the structure re-read leaves it to its own flows', async () => {
    saveWorkspace({ id: 'ws-assistant', name: 'Michi', created_at: 1, updated_at: 1, active_tree_id: null, cwd: null, settings: null });
    // The marker is server-owned: no snapshot sets it.
    getDb().prepare('UPDATE workspaces SET settings = ? WHERE id = ?').run(JSON.stringify({ system: 'assistant' }), 'ws-assistant');
    for (let i = 0; i < 4; i++) thread('ws-assistant', `helper-${i}`, 40 - i);
    await withServer(async (base) => {
      const body = await (await fetch(`${base}/workspaces/all?meta=1&firstTrees=1`)).json() as Body;
      assert.deepEqual(treeIds(body, 'ws-assistant'), ['t-helper-0', 't-helper-1', 't-helper-2', 't-helper-3']);
      assert.deepEqual(treeIds(body, 'ws-small'), ['t-s1']);
    });
  });

  test('lean rules hold, and phone access is lean without asking', async () => {
    await withServer(async (base) => {
      const phone = await (await fetch(`${base}/workspaces/all?meta=1&firstTrees=2`, { headers: { [VIA_HEADER]: 'phone' } })).json() as Body;
      assert.equal(phone.partial, true);
      assert.deepEqual(phone.leanNodeFields, [...LEAN_NODE_FIELDS]);
      const a1 = phone.workspaces.find(w => w.workspace.id === 'ws')!.nodes.find(n => n.id === 'a1')!;
      assert.equal('branch_overview' in a1, false);
    });
  });

  test('a lean row says a cleared draft is none, and defers one that holds text', async () => {
    // What a window writes for an emptied draft; deferred, the window would take the blank branch for one with content.
    saveNode(node('a1-child', 'ws', 't-a1', { parent_node_id: 'a1', composer_draft: '{"__michiWindowDrafts":{"win-0":null}}' }));
    saveNode(node('pane-child', 'ws', 't-pane', { parent_node_id: 'pane', composer_draft: '{"__michiWindowDrafts":{"win-0":"{\\"text\\":\\"hi\\"}"}}' }));
    await withServer(async (base) => {
      const body = await (await fetch(`${base}/workspaces/all?meta=1&lean=1`)).json() as Body;
      const nodes = body.workspaces.find(w => w.workspace.id === 'ws')!.nodes;
      assert.equal(nodes.find(n => n.id === 'a1-child')!.composer_draft, null);
      assert.equal('composer_draft' in nodes.find(n => n.id === 'pane-child')!, false);
    });
  });

  test('refuses malformed first-screen parameters', async () => {
    await withServer(async (base) => {
      const long = 'x'.repeat(257);
      const many = Array.from({ length: 201 }, (_, i) => `n${i}`).join(',');
      for (const query of [
        'meta=1&firstTrees=0', 'meta=1&firstTrees=501', 'meta=1&firstTrees=abc', 'meta=1&firstTrees=1.5',
        'meta=1&nodes=a1', 'firstTrees=2', 'meta=1&firstTrees=2&firstTrees=3',
        `meta=1&firstTrees=2&nodes=${long}`, `meta=1&firstTrees=2&nodes=${many}`, 'meta=1&firstTrees=2&nodes=a1,,a2',
        'meta=1&firstTrees=2&nodes=a1&nodes=a2',
      ]) {
        const res = await fetch(`${base}/workspaces/all?${query}`);
        assert.equal(res.status, 400, query);
      }
      // An id the backend does not hold is not an error: it brings nothing.
      const res = await fetch(`${base}/workspaces/all?meta=1&firstTrees=2&nodes=gone`);
      assert.equal(res.status, 200);
    });
  });

  test('cloud: a first screen reads only the owner\'s workspaces, whatever ids it names', () => {
    process.env.MICHI_CLOUD = '1';
    saveWorkspace({ id: 'ws-alice', name: 'Alice', created_at: 1, updated_at: 1, active_tree_id: null, cwd: null, settings: null, owner_user_id: 'alice' });
    thread('ws-alice', 'alice-1', 10);
    thread('ws-alice', 'alice-2', 9);
    saveWorkspace({ id: 'ws-bob', name: 'Bob', created_at: 1, updated_at: 1, active_tree_id: null, cwd: null, settings: null, owner_user_id: 'bob' });
    thread('ws-bob', 'bob-1', 10);
    const { workspaces, partial } = loadFirstScreenWorkspacesMeta('alice', { firstScreen: { trees: 1, nodeIds: ['bob-1', 'alice-2'] } });
    assert.equal(partial, false, 'alice\'s every thread came: alice-1 by recency, alice-2 by name');
    assert.deepEqual(workspaces.map(w => w.workspace.id), ['ws-alice']);
    assert.deepEqual(workspaces[0].trees.map(t => t.id).sort(), ['t-alice-1', 't-alice-2']);
    const narrow = loadFirstScreenWorkspacesMeta('alice', { firstScreen: { trees: 1, nodeIds: ['bob-1'] } });
    assert.equal(narrow.partial, true);
    assert.deepEqual(narrow.workspaces.flatMap(w => w.nodes.map(n => n.id)), ['alice-1']);
  });
});
