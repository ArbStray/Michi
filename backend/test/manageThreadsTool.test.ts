import assert from 'node:assert/strict';
import { beforeEach, afterEach, describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, initDb, getDb } from '../src/services/db';
import { saveWorkspace, saveTree, saveNode, getNode } from '../src/services/dbRepository';
import { manageThreadsTool, type ManageThreadsCaller } from '../src/agents/manageThreadsTool';
import type { HostApprovalRequest, HostApprovalResult } from '../src/agents/hostApproval';
import { urlOpenRequests } from '../src/services/urlOpenRequests';
import { __resetTurnGuard } from '../src/services/turnGuard';
import { recordUntrustedSource } from '../src/services/turnTrust';

const caller: ManageThreadsCaller = { workspaceId: 'w', nodeId: 'n', ownerUserId: 'alice', isAgentRun: false };
const scope = { workspaceId: 'w', treeId: 't', ownerUserId: 'alice' };
const args = { target: 'thread', threadId: 'other-tree', operation: 'rename', name: 'New name' };
let dir: string;
let asked: HostApprovalRequest[];
let answer: HostApprovalResult;
let beforeAnswer: (() => void) | undefined;
const approve = async (request: HostApprovalRequest) => { asked.push(request); beforeAnswer?.(); return answer; };
const text = (result: Awaited<ReturnType<typeof manageThreadsTool>>) => result.content[0].text;
async function applied(input = args, binding: ManageThreadsCaller = caller) {
  const promise = manageThreadsTool(binding, input, approve);
  await Promise.resolve();
  const request = urlOpenRequests.claimCommand(scope);
  assert.ok(request, 'command delivered to the bound workspace and tree');
  assert.equal(urlOpenRequests.acknowledge(scope, request.id, { status: 'applied' }), true);
  return { request, result: await promise };
}

describe('manage_threads', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manage-threads-'));
    process.env.MICHI_DATA_DIR = dir;
    process.env.MICHI_CLOUD = '1';
    closeDb(); initDb(); __resetTurnGuard();
    asked = []; answer = { approved: true }; beforeAnswer = undefined;
    saveWorkspace({ id: 'w', name: 'Work', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
    for (const [id, tree] of [['n', 't'], ['other', 'other-tree']]) {
      saveTree({ id: tree, root_node_id: id, workspace_id: 'w', created_at: 1, last_active_at: 1 });
      saveNode({ id, tree_id: tree, workspace_id: 'w', title: 'Original', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    }
    getDb().prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at) VALUES ('turn','n','a-user','active',1,1)").run();
  });
  const oldCloud = process.env.MICHI_CLOUD;
  afterEach(() => {
    closeDb(); __resetTurnGuard();
    fs.rmSync(dir, { recursive: true, force: true });
    if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  });
  it('passes every direct operation to the window without a card or a backend write', async () => {
    for (const operation of ['rename', 'pin', 'unpin', 'archive', 'unarchive', 'restore']) {
      getDb().prepare('UPDATE nodes SET deleted_at = ?, deletion_group_id = ? WHERE id = ?')
        .run(operation === 'restore' ? 2 : null, operation === 'restore' ? 'del' : null, 'other');
      const { request, result } = await applied({ ...args, operation });
      assert.equal(JSON.parse(text(result)).status, 'applied');
      assert.equal(request.kind, 'manage_threads');
    }
    for (const operation of ['rename', 'pin', 'unpin']) await applied({ ...args, target: 'workspace', operation });
    assert.equal(asked.length, 0);
    assert.equal(getNode('other')?.title, 'Original');
  });
  it('names the target in a single-use danger card and sends trash only after approval', async () => {
    const { request } = await applied({ ...args, operation: 'trash' });
    assert.deepEqual(asked[0], { toolName: 'manage_threads', title: 'Move “Original” to Trash?', lines: [],
      approveLabel: 'Move to Trash', presentation: { verb: 'Move to Trash', subject: 'Original', danger: true } });
    assert.equal(request.kind === 'manage_threads' && request.target === 'thread' && request.expectedTitle, 'Original');
    assert.equal(getNode('other')?.deleted_at, null);
  });
  it('after outside content, asks on a card for a direct operation too, and sends it only from the turn that asked', async () => {
    recordUntrustedSource({ nodeId: 'n', turnId: 'turn' }, { tool: 'web_search', runtimeId: 'pi' });
    answer = { approved: false, reason: 'declined' };
    assert.equal(JSON.parse(text(await manageThreadsTool(caller, args, approve))).status, 'declined');
    assert.deepEqual(asked[0], { toolName: 'manage_threads', title: 'Rename “Original” to “New name”?',
      lines: ['Michi asks because this conversation read content from outside it.'],
      approveLabel: 'Rename', presentation: { verb: 'Rename', subject: 'Original' } });
    assert.equal(urlOpenRequests.claimCommand(scope), null);
    answer = { approved: true };
    // The user stopped the turn and sent another while the card was open.
    beforeAnswer = () => {
      getDb().prepare("UPDATE turns SET status = 'completed'").run();
      getDb().prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at) VALUES ('turn-2','n','a-user-2','active',2,2)").run();
      __resetTurnGuard();
    };
    assert.match(text(await manageThreadsTool(caller, args, approve)), /^REFUSED/);
    assert.equal(urlOpenRequests.claimCommand(scope), null);
    beforeAnswer = undefined;
    // The new turn read nothing from outside: no card.
    const { result } = await applied();
    assert.equal(JSON.parse(text(result)).status, 'applied');
    assert.equal(asked.length, 2);
  });
  it('does not enqueue declined, unavailable or changed approvals', async () => {
    for (const reason of ['declined', 'no_answer', 'unavailable'] as const) {
      answer = { approved: false, reason };
      await manageThreadsTool(caller, { ...args, operation: 'trash' }, approve);
      assert.equal(urlOpenRequests.claimCommand(scope), null);
    }
    answer = { approved: true };
    beforeAnswer = () => { getDb().prepare("UPDATE nodes SET title = 'Changed' WHERE id = 'other'").run(); };
    assert.match(text(await manageThreadsTool(caller, { ...args, operation: 'trash' }, approve)), /^CONFLICT/);
    assert.equal(urlOpenRequests.claimCommand(scope), null);
  });
  it('refuses wrong owners, unbound sessions, Agent Runs, node ids and foreign workspace arguments', async () => {
    for (const binding of [{ ...caller, ownerUserId: 'bob' }, { ...caller, ownerUserId: null },
      { ...caller, workspaceId: null }, { ...caller, nodeId: null }, { ...caller, isAgentRun: true }]) {
      assert.equal((await manageThreadsTool(binding, args, approve)).isError, true);
    }
    assert.equal((await manageThreadsTool(caller, { ...args, threadId: 'other' }, approve)).isError, true);
    const { request } = await applied({ ...args, workspaceId: 'forged' } as typeof args);
    assert.equal(request.kind === 'manage_threads' && request.target === 'thread' && request.treeId, 'other-tree');
  });
  it('refuses the current tree, including a non-root caller', async () => {
    for (const operation of ['archive', 'trash']) {
      assert.equal((await manageThreadsTool(caller, { ...args, threadId: 't', operation }, approve)).isError, true);
    }
    saveNode({ id: 'child', tree_id: 'other-tree', parent_node_id: 'other', workspace_id: 'w', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    getDb().prepare("UPDATE turns SET node_id = 'child'").run();
    assert.equal((await manageThreadsTool({ ...caller, nodeId: 'child' }, { ...args, operation: 'trash' }, approve)).isError, true);
    assert.equal(asked.length, 0);
  });
  it('refuses archived/trashed/system workspaces, temporary chats, assistant/check-in nodes and non-user turns', async () => {
    const mutations = [
      ["UPDATE workspaces SET archived_at = 1", "UPDATE workspaces SET archived_at = NULL"],
      ["UPDATE workspaces SET deleted_at = 1", "UPDATE workspaces SET deleted_at = NULL"],
      [`UPDATE workspaces SET settings = '{"system":"assistant"}'`, "UPDATE workspaces SET settings = NULL"],
      ["UPDATE nodes SET memory_mode = 'off' WHERE id = 'n'", "UPDATE nodes SET memory_mode = NULL"],
      ["UPDATE nodes SET memory_mode = 'off' WHERE id = 'other'", "UPDATE nodes SET memory_mode = NULL"],
      [`INSERT INTO meta(key,value) VALUES ('assistant:purpose:n','checkin')`, "DELETE FROM meta WHERE key = 'assistant:purpose:n'"],
      [`INSERT INTO meta(key,value) VALUES ('assistant:purpose:other','checkin')`, "DELETE FROM meta WHERE key = 'assistant:purpose:other'"],
      ["UPDATE turns SET assistant_message_id = 'self-wake'", "UPDATE turns SET assistant_message_id = 'a-user'"],
      ["UPDATE turns SET status = 'completed'", "UPDATE turns SET status = 'active'"],
      ["UPDATE trees SET archived_at = 1 WHERE id = 't'", "UPDATE trees SET archived_at = NULL"],
      ["UPDATE trees SET archived_at = 1 WHERE id = 'other-tree'", "UPDATE trees SET archived_at = NULL"],
    ];
    for (const [set, reset] of mutations) {
      getDb().exec(set); __resetTurnGuard();
      assert.equal((await manageThreadsTool(caller, args, approve)).isError, true, set);
      getDb().exec(reset); __resetTurnGuard();
    }
    assert.equal(asked.length, 0);
  });
  it('times out without a window and never leaves a replayable command', async () => {
    const pending = manageThreadsTool(caller, args, approve);
    urlOpenRequests.claimCommand({ ...scope, ownerUserId: 'wrong' }, Date.now() + 30_001);
    assert.match(text(await pending), /No Michi window .*took the command.*nothing changed/);
    assert.equal(urlOpenRequests.claimCommand(scope), null);
  });
});
