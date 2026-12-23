/**
 * Deleted workspaces and purged nodes keep tombstone rows (purged_at) for the
 * GC window, and their titles stay in nodes_fts. The grouped search's title
 * pass must leave them out like every other search channel.
 *
 * Nodes inside a Tree are removed physically when deleteWorkspace drops the
 * Tree (FK cascade), so these fixtures use Nodes without a Tree: those keep
 * their tombstone row and title.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { deleteWorkspace, purgeWorkspaceNodes, saveMessage, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { nodeGroupedSearch, runSearchRequest } from '../src/routes/search';

function seedWorkspace(id: string): void {
  saveWorkspace({ id, name: id, cwd: null, created_at: 1, updated_at: 1, settings: null });
}

function seedTreelessChat(workspaceId: string, id: string, title: string): void {
  saveNode({ id, workspace_id: workspaceId, kind: 'chat', title, status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
}

function dropNodesFts(): void {
  const db = getDb();
  db.exec('DROP TRIGGER IF EXISTS nodes_fts_ai');
  db.exec('DROP TRIGGER IF EXISTS nodes_fts_ad');
  db.exec('DROP TRIGGER IF EXISTS nodes_fts_au');
  db.exec('DROP TABLE IF EXISTS nodes_fts');
}

describe('grouped search title pass and tombstones', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-tombstones-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    seedWorkspace('ws-live');
    seedWorkspace('ws-gone');
    seedTreelessChat('ws-live', 'n-live', 'Kestrel live plan');
    seedTreelessChat('ws-live', 'n-purged', 'Kestrel purged plan');
    seedTreelessChat('ws-gone', 'n-gone', 'Kestrel deleted plan');
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function titleHits(): string[] {
    return nodeGroupedSearch('kestrel').map((row) => row.nodeId).sort();
  }

  function tombstone(): void {
    deleteWorkspace('ws-gone');
    purgeWorkspaceNodes('ws-live', ['n-purged']);
    // The tombstone rows are still there; only search must hide them.
    const rows = getDb().prepare('SELECT id FROM nodes WHERE purged_at IS NOT NULL ORDER BY id').all() as Array<{ id: string }>;
    assert.deepEqual(rows.map((row) => row.id), ['n-gone', 'n-purged']);
  }

  test('FTS title pass leaves out deleted workspaces and purged nodes', () => {
    assert.deepEqual(titleHits(), ['n-gone', 'n-live', 'n-purged']);
    tombstone();
    assert.deepEqual(titleHits(), ['n-live']);
  });

  test('LIKE title fallback leaves out deleted workspaces and purged nodes', () => {
    tombstone();
    dropNodesFts();
    assert.deepEqual(titleHits(), ['n-live']);
  });
});

describe('a workspace in Trash, not purged yet', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-trashed-workspace-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    for (const [workspace, node] of [['ws-live', 'n-live'], ['ws-trash', 'n-trash']] as const) {
      seedWorkspace(workspace);
      seedTreelessChat(workspace, node, 'Osprey 迁移 plan');
      saveMessage({ id: `m-${node}`, node_id: node, role: 'user', content: 'osprey rollout 灰度发布', seq: 1, created_at: 2 });
    }
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const trash = (deletedAt: number | null) => getDb().prepare('UPDATE workspaces SET deleted_at = ? WHERE id = ?').run(deletedAt, 'ws-trash');

  /** Every path of routes/search.ts: message and title hits, by FTS and by substring, and the semantic ranking. */
  function hits(workspaceId?: string): Record<string, string[]> {
    const ids = (kind: 'keyword' | 'grouped' | 'semantic', query: string) =>
      [...new Set((runSearchRequest({ kind, query, limit: 20, ...(workspaceId ? { workspaceId } : {}) }, getDb()) as Array<{ nodeId?: string; node_id?: string }>)
        .map((row) => row.nodeId ?? row.node_id!))].sort();
    return {
      keyword: ids('keyword', 'rollout'), keywordCjk: ids('keyword', '灰度'), semantic: ids('semantic', 'rollout'),
      messages: ids('grouped', 'rollout'), messagesCjk: ids('grouped', '灰度'), titles: ids('grouped', 'plan'), titlesCjk: ids('grouped', '迁移'),
    };
  }
  const all = (ids: string[]) => ({ keyword: ids, keywordCjk: ids, semantic: ids, messages: ids, messagesCjk: ids, titles: ids, titlesCjk: ids });

  test('none of its threads is found, across workspaces or in it, until it is restored', () => {
    assert.deepEqual(hits(), all(['n-live', 'n-trash']));
    trash(3);
    assert.deepEqual(hits(), all(['n-live']));
    assert.deepEqual(hits('ws-trash'), all([]));
    trash(null);
    assert.deepEqual(hits(), all(['n-live', 'n-trash']));
  });
});
