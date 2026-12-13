/**
 * A turn's Review read from the stored chat, with the service's own turn lookup (no stub): the ref names
 * the turn by its assistant message id, the one id the chat holds (ChatMessage.id), in both formats ChatHub
 * stores (a person's turn and a self-turn). A message of another chat, or of another owner on a cloud
 * backend, reads as absent.
 */

import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { selfTurnAssistantId, userTurnAssistantId } from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { createReviewService } from '../src/services/review/service';
import { NotFoundError } from '../src/services/workspaceSandbox';

let dataDir: string;
let root: string;

const NODE = 'n-chat-1';
const TURN = '2f087eaf-a298-44fc-a51b-c2823ec84f16';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** A finished turn as ChatHub stores it: the receipt and its assistant message with one edit. */
function storeTurn(nodeId: string, turnId: string, assistantId: string, seq: number): void {
  const toolCalls = JSON.stringify([{ title: 'Edit', status: 'completed', inputJson: JSON.stringify({ path: path.join(root, 'a.ts') }) }]);
  getDb().prepare("INSERT INTO messages (id, node_id, role, content, tool_calls, seq, created_at) VALUES (?, ?, 'assistant', 'Done.', ?, ?, 1)")
    .run(assistantId, nodeId, toolCalls, seq);
  getDb().prepare("INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, updated_at) VALUES (?, ?, ?, 'completed', 3, 1, 1)")
    .run(turnId, nodeId, assistantId);
}

const service = () => createReviewService({
  resolveRoot: (_req, workspaceId) => {
    if (workspaceId !== 'ws-1') throw new NotFoundError(workspaceId);
    return root;
  },
});

const read = (nodeId: string, turnId: string, user?: string) => service()
  .source({ user: user ? { id: user, email: '' } : undefined } as never, { kind: 'turn', workspaceId: 'ws-1', nodeId, turnId });

async function status(work: Promise<unknown>): Promise<number> {
  try {
    await work;
    return 200;
  } catch (error) {
    return (error as { status?: number }).status ?? 500;
  }
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-review-turn-'));
  process.env.MICHI_DATA_DIR = dataDir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('ws-1', 'W', 'owner-1', 1, 1)").run();
  getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES (?, 'ws-1')").run(NODE);
  getDb().prepare("INSERT INTO nodes (id, workspace_id) VALUES ('n-chat-2', 'ws-1')").run();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-review-turn-repo-')));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\n');
  fs.writeFileSync(path.join(root, 'b.ts'), 'one\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(root, 'a.ts'), 'one\ntwo\n');
  fs.writeFileSync(path.join(root, 'b.ts'), 'one\ntwo\n');
});

afterEach(() => {
  closeDb();
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a turn source from the stored chat', () => {
  test('a person\'s turn, named by its assistant message id, lists only the files it edited', async () => {
    storeTurn(NODE, TURN, userTurnAssistantId(NODE, TURN), 1);
    const source = await read(NODE, 'a-n-chat-1-2f087eaf-a298-44fc-a51b-c2823ec84f16');
    assert.deepEqual(source.files.map((file) => file.path), ['a.ts']);
  });

  test('a self-turn, named by its assistant message id', async () => {
    storeTurn(NODE, 'self-turn-9', selfTurnAssistantId(NODE, 'self-turn-9'), 1);
    const source = await read(NODE, 'self-n-chat-1-self-turn-9');
    assert.deepEqual(source.files.map((file) => file.path), ['a.ts']);
  });

  test('another chat\'s message, or no such message, reads as absent', async () => {
    storeTurn(NODE, TURN, userTurnAssistantId(NODE, TURN), 1);
    assert.equal(await status(read('n-chat-2', userTurnAssistantId(NODE, TURN))), 404);
    assert.equal(await status(read(NODE, 'a-n-chat-1-missing')), 404);
  });

  test('on a cloud backend, only the workspace\'s owner reads it', async () => {
    storeTurn(NODE, TURN, userTurnAssistantId(NODE, TURN), 1);
    process.env.MICHI_CLOUD = '1';
    assert.equal(await status(read(NODE, userTurnAssistantId(NODE, TURN), 'owner-2')), 404);
    const source = await read(NODE, userTurnAssistantId(NODE, TURN), 'owner-1');
    assert.deepEqual(source.files.map((file) => file.path), ['a.ts']);
  });
});
