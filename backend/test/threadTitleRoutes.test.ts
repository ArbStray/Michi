/**
 * POST /api/nodes/:nodeId/title: a title made again for a chat, from what the
 * user wrote in it, by the runtime's own title call; nothing stored. The
 * title call is a fake; the messages come from a real database.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { initDb, closeDb } from '../src/services/db';
import { getNode, saveMessage, saveNode, saveWorkspace, type NodeRow } from '../src/services/dbRepository';
import { setupThreadTitleRoutes } from '../src/routes/threadTitles';
import type { GenerateTitleOptions } from '../src/agents/types';

let tmpDir: string;
let server: ReturnType<typeof express.application.listen>;
let base: string;
let asked: Array<{ runtimeId: string; options: GenerateTitleOptions }>;
let answer: () => Promise<string | null>;
let runtimes: Set<string>;

function node(id: string, extra: Partial<NodeRow> = {}): NodeRow {
  return {
    id, workspace_id: 'ws', tree_id: null, parent_node_id: null, kind: 'chat', title: 'Old title', status: 'idle',
    position_x: null, position_y: null, minimized: 0, deleted_at: null, deletion_group_id: null, spawned_by_agent: 0,
    current_mode_id: null, pane_width: null, digest: null, follow_ups: null, acp_session_id: null, runtime_id: 'claude',
    provider_id: null, model_id: null, reasoning: null, resume_fingerprint: null, composer_draft: null, external_session_id: null,
    created_at: 1, ...extra,
  };
}

function message(nodeId: string, seq: number, role: string, content: string, metadata?: Record<string, unknown>) {
  saveMessage({ id: `${nodeId}-m${seq}`, node_id: nodeId, role, content, seq, created_at: seq, metadata: metadata ? JSON.stringify(metadata) : null });
}

const post = (nodeId: string) => fetch(`${base}/nodes/${encodeURIComponent(nodeId)}/title`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-title-test-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_REQUIRE_AUTH;
  closeDb();
  initDb();
  saveWorkspace({ id: 'ws', name: 'ws', cwd: null, active_tree_id: null, created_at: 1, updated_at: 1, settings: null, deleted_at: null, archived_at: null });
  asked = [];
  answer = async () => 'Tokyo fireworks plan';
  runtimes = new Set(['claude', 'codex']);
  const app = express();
  app.use(express.json());
  app.use('/api', setupThreadTitleRoutes({
    generator: (runtimeId) => (runtimes.has(runtimeId) ? async (options) => { asked.push({ runtimeId, options }); return answer(); } : undefined),
  }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('POST /api/nodes/:nodeId/title', () => {
  test('titles the chat from what the user wrote, oldest first, on the chat’s runtime, and stores nothing', async () => {
    saveNode(node('n1', { runtime_id: 'codex' }));
    message('n1', 1, 'user', 'Plan a Tokyo trip', { quotedText: 'Sumida river fireworks, July' });
    message('n1', 2, 'assistant', 'Sure: day one…');
    message('n1', 3, 'user', '  Now just the fireworks night  ');
    const reply = await post('n1');
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { title: 'Tokyo fireworks plan' });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].runtimeId, 'codex');
    assert.equal(asked[0].options.userText, 'Plan a Tokyo trip\n\nNow just the fireworks night');
    assert.equal(asked[0].options.contextText, 'Sumida river fireworks, July');
    assert.equal(getNode('n1')?.title, 'Old title');
  });

  test('says why when there is no title to make', async () => {
    assert.equal((await post('missing')).status, 404);
    saveNode(node('gone', { deleted_at: 5 }));
    assert.equal((await post('gone')).status, 404);
    saveNode(node('blank'));
    const blank = await post('blank');
    assert.equal(blank.status, 409);
    assert.equal(((await blank.json()) as { code: string }).code, 'empty');
    saveNode(node('crew', { runtime_id: 'crew' }));
    message('crew', 1, 'user', 'hello');
    const unsupported = await post('crew');
    assert.equal(unsupported.status, 409);
    assert.equal(((await unsupported.json()) as { code: string }).code, 'unsupported');
    assert.equal(asked.length, 0);
  });

  test('a title call that answers nothing, or fails, is a 502', async () => {
    saveNode(node('n2'));
    message('n2', 1, 'user', 'hello');
    answer = async () => '   ';
    assert.equal((await post('n2')).status, 502);
    answer = async () => { throw new Error('model down'); };
    const failed = await post('n2');
    assert.equal(failed.status, 502);
    assert.equal(((await failed.json()) as { code: string }).code, 'no_title');
  });
});
