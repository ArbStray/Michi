import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ASSISTANT_WORKSPACE_SYSTEM } from 'michi-shared';

import { closeDb, getDb, initDb } from '../src/services/db';
import { saveWorkspace } from '../src/services/dbRepository';
import { structureEvents } from '../src/services/structureEvents';
import type { HostApprovalRequest, HostApprovalResult } from '../src/agents/hostApproval';
import { workspaceInstructionsTool } from '../src/agents/workspaceInstructionsTool';

describe('update_workspace_instructions', () => {
  let tmpDir: string;
  let asked: HostApprovalRequest[];
  let changes: string[];
  let unsubscribe: () => void;
  const previousCloud = process.env.MICHI_CLOUD;

  const seed = (settings: Record<string, unknown> | null, extra: { archived_at?: number; owner_user_id?: string } = {}) => saveWorkspace({
    id: 'ws-1', name: 'Research', created_at: 1, updated_at: 1, settings: settings && JSON.stringify(settings), ...extra,
  });
  const stored = () => JSON.parse((getDb().prepare('SELECT settings FROM workspaces WHERE id = ?').get('ws-1') as { settings: string | null }).settings ?? 'null');
  const approver = (answer: HostApprovalResult | ((request: HostApprovalRequest) => HostApprovalResult)) => async (request: HostApprovalRequest) => {
    asked.push(request);
    return typeof answer === 'function' ? answer(request) : answer;
  };
  const call = (instructions: unknown, answer: Parameters<typeof approver>[0] = { approved: true }, ownerUserId?: string) =>
    workspaceInstructionsTool({ workspaceId: 'ws-1', ownerUserId }, { instructions }, approver(answer));
  const output = (result: { content: Array<{ text: string }> }) => result.content[0].text;
  const delivered = () => {
    structureEvents.flush();
    return changes.splice(0);
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-ws-instructions-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    asked = [];
    changes = [];
    structureEvents.flush();
    unsubscribe = structureEvents.subscribe({
      send: (event) => changes.push(...event.changes.map((change) => `${change.entity} ${change.op} ${change.workspaceId}`)),
    });
  });

  afterEach(() => {
    unsubscribe();
    structureEvents.flush();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (previousCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previousCloud;
  });

  test('saves only after the user approves the card that shows the old and new text', async () => {
    seed({ instructions: 'Reply in English.', aiGlobalContext: false });
    delivered();
    const result = await call('Reply in Japanese.\nKeep it short.');
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(output(result)), { status: 'saved', applies: 'Every chat in this workspace, from its next turn.' });
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0], {
      toolName: 'update_workspace_instructions',
      title: 'Change instructions for “Research”?',
      lines: ['Instructions: “Reply in English.” → “Reply in Japanese.\nKeep it short.”'],
      approveLabel: 'Save',
      presentation: { verb: 'Change instructions', subject: 'Research' },
    });
    assert.deepEqual(stored(), { instructions: 'Reply in Japanese.\nKeep it short.', aiGlobalContext: false });
    assert.deepEqual(delivered(), ['workspace updated ws-1']);
  });

  test('a declined or unanswered card, or no way to ask, saves nothing', async () => {
    seed({ instructions: 'Keep.' });
    delivered();
    const declined = await call('Replace.', { approved: false, reason: 'declined', note: 'not now' });
    assert.deepEqual(JSON.parse(output(declined)), {
      status: 'declined', userNote: 'not now',
      next: 'The user declined; the instructions were not changed. Do not retry unless the user asks.',
    });
    const unanswered = await call('Replace.', { approved: false, reason: 'no_answer' });
    assert.equal(JSON.parse(output(unanswered)).status, 'declined');
    const unavailable = await call('Replace.', { approved: false, reason: 'unavailable' });
    assert.equal(unavailable.isError, true);
    assert.match(output(unavailable), /^APPROVAL_UNAVAILABLE: /);
    assert.deepEqual(stored(), { instructions: 'Keep.' });
    assert.deepEqual(delivered(), []);
  });

  test('a change saved while the card was open is not overwritten', async () => {
    seed({ instructions: 'First.' });
    const result = await call('Mine.', () => {
      seed({ instructions: 'Theirs.' });
      return { approved: true };
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(output(result)).status, 'conflict');
    assert.equal(JSON.parse(output(result)).current, 'Theirs.');
    assert.deepEqual(stored(), { instructions: 'Theirs.' });
  });

  test('adds and removes instructions, and asks nothing when the text is the same', async () => {
    seed(null);
    await call('New.');
    assert.equal(asked[0].title, 'Add instructions for “Research”?');
    assert.deepEqual(asked[0].lines, ['Instructions: “New.”']);
    assert.deepEqual(stored(), { instructions: 'New.' });

    assert.deepEqual(JSON.parse(output(await call('New.'))), { status: 'unchanged' });
    assert.equal(asked.length, 1);

    await call('  ');
    assert.equal(asked[1].title, 'Remove instructions for “Research”?');
    assert.deepEqual(asked[1].lines, ['Instructions (removed): “New.”']);
    assert.equal(asked[1].approveLabel, 'Remove');
    assert.equal(stored(), null);
  });

  test('refuses without asking for an archived workspace, the assistant\'s own, or another owner\'s', async () => {
    seed({ instructions: 'Old.' }, { archived_at: 5 });
    assert.match(output(await call('New.')), /^UNAVAILABLE: /);
    seed(null);
    // Server-owned: no save can set the marker, so the assistant's store writes it directly.
    getDb().prepare('UPDATE workspaces SET settings = ? WHERE id = ?').run(JSON.stringify({ system: ASSISTANT_WORKSPACE_SYSTEM }), 'ws-1');
    assert.match(output(await call('New.')), /^UNAVAILABLE: /);
    process.env.MICHI_CLOUD = '1';
    getDb().prepare('UPDATE workspaces SET settings = ?, owner_user_id = ? WHERE id = ?').run(JSON.stringify({ instructions: 'Old.' }), 'owner-a', 'ws-1');
    assert.match(output(await call('New.', { approved: true }, 'owner-b')), /^UNAVAILABLE: /);
    assert.equal(asked.length, 0);
    assert.equal((await call('New.', { approved: true }, 'owner-a')).isError, undefined);
    assert.deepEqual(stored(), { instructions: 'New.' });
  });

  test('rejects arguments that are not the new text', async () => {
    seed(null);
    assert.match(output(await call(42)), /^INVALID_ARGUMENT: /);
    assert.match(output(await workspaceInstructionsTool({ workspaceId: 'ws-1' }, null, approver({ approved: true }))), /^INVALID_ARGUMENT: /);
    assert.equal(asked.length, 0);
  });
});
