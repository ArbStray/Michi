/**
 * Who started a root conversation (nodes.origin, origin_job_id, claimed_at;
 * migration 0131): server marks set when ensureDurableGraphNode creates it,
 * a person's later message (or Move to workspace) claiming it, graph
 * snapshots that cannot change them, and the backfill of older rows.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CHAT_SENT_BY_MICHI_KEYS, applyTurnEvent, createDurableTurn, type ChatStreamEvent, type DurableMessageMetadata } from 'michi-shared';
import { closeDb, getDb, getDbPath, initDb } from '../src/services/db';
import { dbWorker, initDbWorker, shutdownDbWorker } from '../src/services/dbWorkerClient';
import {
  beginTurn, checkpointTurn, finalizeTurn, getNode, loadAllWorkspacesMeta, saveNode, saveTree, saveWorkspace, type NodeRow,
} from '../src/services/dbRepository';
import { ensureDurableGraphNode, type ConversationOrigin } from '../src/services/graphCommands';
import { moveRunThreadToWorkspace } from '../src/services/scheduledJobs/scheduledOnly';
import { ScheduledJobsRepository, type ScheduledJobRecord } from '../src/services/scheduledJobs/repository';
import { announcingClaims, beginCanClaim, steerCanClaim } from '../src/services/conversationClaim';
import { structureEvents } from '../src/services/structureEvents';
import type { WorkspaceStructureChange } from 'michi-shared';

const ev = (event: ChatStreamEvent['event'], data: Record<string, unknown>) => ({ event, data }) as ChatStreamEvent;

/** One value per key that says Michi sent a user message (shared CHAT_SENT_BY_MICHI_KEYS). */
const MICHI_SENT: Record<(typeof CHAT_SENT_BY_MICHI_KEYS)[number], unknown> = {
  autoContinue: { turnId: 't-0', reason: 'subagents' },
  companionSend: { delegationId: 'd-1' },
  threadMessage: { fromNodeId: 'n-other', fromTitle: 'Other' },
  scheduledJobId: 'job-1',
  agentRunWake: { runId: 'run-1' },
  crWake: { cr: 'CR-123456', events: ['comment'] },
};

function origins(nodeId: string): Pick<NodeRow, 'origin' | 'origin_job_id' | 'claimed_at'> {
  const row = getDb().prepare('SELECT origin, origin_job_id, claimed_at FROM nodes WHERE id = ?').get(nodeId) as
    Pick<NodeRow, 'origin' | 'origin_job_id' | 'claimed_at'> | undefined;
  assert.ok(row, `node ${nodeId} exists`);
  return { origin: row.origin, origin_job_id: row.origin_job_id, claimed_at: row.claimed_at };
}

function ensureRoot(nodeId: string, origin?: ConversationOrigin): void {
  ensureDurableGraphNode({
    workspace: { id: 'ws-1', name: 'Workspace', cwd: null, createdAt: 1 },
    tree: { id: `t-${nodeId}`, rootNodeId: nodeId, createdAt: 1, lastActiveAt: 1 },
    node: { id: nodeId, treeId: `t-${nodeId}`, parentNodeId: null, kind: 'chat', createdAt: 1 },
    edges: [],
  }, origin ? { origin } : {});
}

function ensureBranch(nodeId: string, parentNodeId: string, spawnedByAgent: boolean): void {
  const treeId = getNode(parentNodeId)?.tree_id;
  assert.ok(treeId, `parent ${parentNodeId} exists`);
  ensureDurableGraphNode({
    workspace: { id: 'ws-1', name: 'Workspace', cwd: null, createdAt: 1 },
    node: { id: nodeId, treeId, parentNodeId, kind: 'chat', createdAt: 2, spawnedByAgent },
    edges: [{ id: `e-${nodeId}`, sourceNodeId: parentNodeId, targetNodeId: nodeId, kind: 'branch', createdAt: 2 }],
  });
}

/** One finished turn in the node; its user message carries `metadata` and is written at `at`. */
function turn(nodeId: string, id: string, at: number, metadata?: Record<string, unknown>): void {
  const begun = createDurableTurn({ turnId: id, assistantId: `a-${id}`, nodeId, workspaceId: 'ws-1', displayUserText: `input ${id}`,
    startedAt: at, ...(metadata ? { userMetadata: metadata as DurableMessageMetadata } : {}) });
  beginTurn(begun);
  const answered = applyTurnEvent(begun, ev('chunk', { seq: 1, text: `answer ${id}` }));
  finalizeTurn(applyTurnEvent(answered, ev('done', { seq: 2, stopReason: 'end_turn', completedAt: at + 1 })));
}

describe('conversation origin', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-conversation-origin-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    saveWorkspace({ id: 'ws-1', name: 'Workspace', cwd: null, created_at: 1, updated_at: 1, settings: null });
  });

  afterEach(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('ensureDurableGraphNode marks the root it creates, never a branch, and a replay keeps the mark', () => {
    ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
    ensureRoot('n-michi', { kind: 'michi' });
    ensureRoot('n-mine');
    assert.deepEqual(origins('n-run'), { origin: 'scheduled', origin_job_id: 'job-1', claimed_at: null });
    assert.deepEqual(origins('n-michi'), { origin: 'michi', origin_job_id: null, claimed_at: null });
    assert.deepEqual(origins('n-mine'), { origin: null, origin_job_id: null, claimed_at: null });

    // A replay of the same root, with or without marks, changes nothing.
    ensureRoot('n-run');
    ensureRoot('n-mine', { kind: 'michi' });
    assert.equal(origins('n-run').origin, 'scheduled');
    assert.equal(origins('n-mine').origin, null);

    ensureDurableGraphNode({
      workspace: { id: 'ws-1', name: 'Workspace', cwd: null, createdAt: 1 },
      node: { id: 'n-branch', treeId: 't-n-run', parentNodeId: 'n-run', kind: 'chat', createdAt: 2 },
      edges: [{ id: 'e-branch', sourceNodeId: 'n-run', targetNodeId: 'n-branch', kind: 'branch', createdAt: 2 }],
    }, { origin: { kind: 'scheduled', jobId: 'job-1' } });
    assert.deepEqual(origins('n-branch'), { origin: null, origin_job_id: null, claimed_at: null }, 'only a root has an origin');
  });

  test('a window graph snapshot cannot set, change or clear the columns, and a branch it adds does not take them', () => {
    ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
    getDb().prepare('UPDATE nodes SET claimed_at = 42 WHERE id = ?').run('n-run');
    const loaded = getNode('n-run')!;
    assert.deepEqual([loaded.origin, loaded.origin_job_id, loaded.claimed_at], ['scheduled', 'job-1', 42], 'rows load with the columns');

    // What a window's graph snapshot sends for the node, here with the columns in it.
    const stored: NodeRow = { id: 'n-run', workspace_id: 'ws-1', tree_id: 't-n-run', parent_node_id: null, kind: 'chat', title: null,
      status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 };
    saveNode({ ...stored, title: 'Renamed', origin: null, origin_job_id: null, claimed_at: null });
    assert.deepEqual(origins('n-run'), { origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 42 });
    assert.equal(getNode('n-run')?.title, 'Renamed', 'the rest of the snapshot is written');
    saveNode({ ...stored, origin: 'michi', origin_job_id: 'job-x', claimed_at: 7 });
    assert.deepEqual(origins('n-run'), { origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 42 });

    // A new root or branch from a window is the person's, whatever the snapshot says.
    const fresh = { workspace_id: 'ws-1', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 3 };
    saveTree({ id: 't-forged', workspace_id: 'ws-1', root_node_id: 'n-forged', last_active_at: 3, created_at: 3 });
    saveNode({ ...fresh, id: 'n-forged', tree_id: 't-forged', origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 9 });
    saveNode({ ...fresh, id: 'n-branch', tree_id: 't-n-run', parent_node_id: 'n-run', origin: 'michi' });
    assert.deepEqual(origins('n-forged'), { origin: null, origin_job_id: null, claimed_at: null });
    assert.deepEqual(origins('n-branch'), { origin: null, origin_job_id: null, claimed_at: null });

    const meta = loadAllWorkspacesMeta().find((workspace) => workspace.workspace.id === 'ws-1');
    const row = meta?.nodes.find((node) => node.id === 'n-run');
    assert.deepEqual([row?.origin, row?.origin_job_id, row?.claimed_at], ['scheduled', 'job-1', 42], 'windows load the columns');
  });

  test('a person\'s message after the first claims it; the first message never does', () => {
    ensureRoot('n-michi', { kind: 'michi' });
    // Michi's own first message reads as a person's (no Michi key): it is still the first.
    turn('n-michi', 'first', 100, { startedFrom: { kind: 'today', itemId: 'i-1', auto: true } });
    assert.equal(origins('n-michi').claimed_at, null);
    turn('n-michi', 'second', 200);
    assert.equal(origins('n-michi').claimed_at, 200);
    turn('n-michi', 'third', 300);
    assert.equal(origins('n-michi').claimed_at, 200, 'the first claim stands');

    // A person's message never claims a conversation nobody else started.
    ensureRoot('n-mine');
    turn('n-mine', 'mine-1', 100);
    turn('n-mine', 'mine-2', 200);
    assert.equal(origins('n-mine').claimed_at, null);
  });

  test('a person\'s message in a branch claims the root: a branch they opened with its first, one an agent spawned with a later one', () => {
    ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
    turn('n-run', 'run-1', 100, { scheduledJobId: 'job-1' });
    ensureBranch('n-agent', 'n-run', true);
    turn('n-agent', 'agent-1', 150);
    assert.equal(origins('n-run').claimed_at, null, 'an agent-spawned branch\'s first message is its task');
    ensureBranch('n-person', 'n-run', false);
    turn('n-person', 'sent', 180, { threadMessage: MICHI_SENT.threadMessage });
    assert.equal(origins('n-run').claimed_at, null, 'a Michi-sent message in a branch claims nothing');
    // A branch of that branch is the same conversation.
    ensureBranch('n-nested', 'n-person', false);
    turn('n-nested', 'nested-1', 200);
    assert.deepEqual(origins('n-run'), { origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 200 });
    assert.equal(origins('n-nested').claimed_at, null, 'the claim marks the root only');

    ensureRoot('n-run-2', { kind: 'scheduled', jobId: 'job-1' });
    turn('n-run-2', 'run-2', 100, { scheduledJobId: 'job-1' });
    ensureBranch('n-agent-2', 'n-run-2', true);
    turn('n-agent-2', 'agent-2-1', 150);
    turn('n-agent-2', 'agent-2-2', 250);
    assert.equal(origins('n-run-2').claimed_at, 250, 'the person\'s reply in an agent-spawned branch claims it');

    // A branch of the person's own conversation claims nothing.
    ensureRoot('n-mine');
    turn('n-mine', 'mine-1', 100);
    ensureBranch('n-mine-branch', 'n-mine', false);
    turn('n-mine-branch', 'mine-branch-1', 200);
    assert.equal(origins('n-mine').claimed_at, null);
  });

  for (const key of CHAT_SENT_BY_MICHI_KEYS) {
    test(`a user message Michi sent (${key}) does not claim it`, () => {
      ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
      turn('n-run', 'run-1', 100, { scheduledJobId: 'job-1' });
      turn('n-run', 'sent', 200, { [key]: MICHI_SENT[key] });
      assert.equal(origins('n-run').claimed_at, null);
      // A key set to null is not set (isPersonChatMessage): the person wrote it.
      turn('n-run', 'person', 300, { [key]: null });
      assert.equal(origins('n-run').claimed_at, 300);
    });
  }

  test('a steer the person typed claims it; one Michi sent does not', () => {
    ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
    let snapshot = createDurableTurn({ turnId: 'run', assistantId: 'a-run', nodeId: 'n-run', workspaceId: 'ws-1',
      displayUserText: 'Summarize', startedAt: 100, userMetadata: { scheduledJobId: 'job-1' } as DurableMessageMetadata });
    beginTurn(snapshot);
    snapshot = applyTurnEvent(snapshot, ev('steer_accepted', { seq: 1, messageId: 's-michi', text: 'From another thread', createdAt: 150,
      userMetadata: { threadMessage: MICHI_SENT.threadMessage } }));
    checkpointTurn(snapshot);
    assert.equal(origins('n-run').claimed_at, null);
    snapshot = applyTurnEvent(snapshot, ev('steer_accepted', { seq: 2, messageId: 's-person', text: 'Keep it short', createdAt: 170 }));
    checkpointTurn(snapshot);
    assert.equal(origins('n-run').claimed_at, 170);
    snapshot = applyTurnEvent(snapshot, ev('done', { seq: 3, stopReason: 'end_turn' }));
    finalizeTurn(snapshot);
    assert.equal(origins('n-run').claimed_at, 170);
  });

  test('turns the database worker persists claim it the same way', async () => {
    ensureRoot('n-michi', { kind: 'michi' });
    turn('n-michi', 'first', 100);
    await initDbWorker(getDbPath());
    try {
      const second = createDurableTurn({ turnId: 'second', assistantId: 'a-second', nodeId: 'n-michi', workspaceId: 'ws-1', displayUserText: 'Thanks', startedAt: 250 });
      await dbWorker.beginTurn(second);
      ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
      turn('n-run', 'run', 100, { scheduledJobId: 'job-1' });
      ensureBranch('n-run-branch', 'n-run', false);
      await dbWorker.beginTurn(createDurableTurn({ turnId: 'branch', assistantId: 'a-branch', nodeId: 'n-run-branch', workspaceId: 'ws-1',
        displayUserText: 'Dig in', startedAt: 350 }));
    } finally {
      await shutdownDbWorker();
    }
    assert.equal(origins('n-michi').claimed_at, 250);
    assert.equal(origins('n-run').claimed_at, 350, 'a branch claims its root through the worker too');
  });

  test('a claim tells every window, once; writes that claim nothing stay silent', async () => {
    const heard: WorkspaceStructureChange[] = [];
    const unsubscribe = structureEvents.subscribe({ send: (event) => heard.push(...event.changes) });
    const begin = announcingClaims(beginTurn, beginCanClaim);
    const checkpoint = announcingClaims(checkpointTurn, steerCanClaim);
    const workerBegin = announcingClaims((snapshot: Parameters<typeof beginTurn>[0]) => dbWorker.beginTurn(snapshot), beginCanClaim);
    const claims = () => heard.filter((change) => change.entity === 'node' && change.op === 'restored');
    try {
      ensureRoot('n-run', { kind: 'scheduled', jobId: 'job-1' });
      begin(createDurableTurn({ turnId: 'run', assistantId: 'a-run', nodeId: 'n-run', workspaceId: 'ws-1', displayUserText: 'Summarize',
        startedAt: 100, userMetadata: { scheduledJobId: 'job-1' } as DurableMessageMetadata }));
      structureEvents.flush();
      assert.equal(claims().length, 0, 'the run\'s own first message claims nothing');

      begin(createDurableTurn({ turnId: 'reply', assistantId: 'a-reply', nodeId: 'n-run', workspaceId: 'ws-1', displayUserText: 'Why?', startedAt: 200 }));
      structureEvents.flush();
      assert.deepEqual(claims().map(({ workspaceId, nodeId, treeId }) => ({ workspaceId, nodeId, treeId })),
        [{ workspaceId: 'ws-1', nodeId: 'n-run', treeId: 't-n-run' }]);

      begin(createDurableTurn({ turnId: 'again', assistantId: 'a-again', nodeId: 'n-run', workspaceId: 'ws-1', displayUserText: 'And?', startedAt: 300 }));
      structureEvents.flush();
      assert.equal(claims().length, 1, 'an already claimed conversation is not announced again');

      // A steer claims through a checkpoint.
      ensureRoot('n-michi', { kind: 'michi' });
      let snapshot = createDurableTurn({ turnId: 'm', assistantId: 'a-m', nodeId: 'n-michi', workspaceId: 'ws-1', displayUserText: 'Review', startedAt: 100 });
      begin(snapshot);
      checkpoint(applyTurnEvent(snapshot, ev('chunk', { seq: 1, text: 'Reading' })));
      structureEvents.flush();
      assert.equal(claims().length, 1);
      snapshot = applyTurnEvent(snapshot, ev('steer_accepted', { seq: 2, messageId: 's-person', text: 'Skip tests', createdAt: 170 }));
      checkpoint(snapshot);
      structureEvents.flush();
      assert.deepEqual(claims().map((change) => change.nodeId), ['n-run', 'n-michi']);

      // The worker's asynchronous write announces too, after it committed.
      ensureRoot('n-run-2', { kind: 'scheduled', jobId: 'job-1' });
      turn('n-run-2', 'first', 100, { scheduledJobId: 'job-1' });
      await initDbWorker(getDbPath());
      try {
        await workerBegin(createDurableTurn({ turnId: 'w', assistantId: 'a-w', nodeId: 'n-run-2', workspaceId: 'ws-1', displayUserText: 'Thanks', startedAt: 400 }));
      } finally {
        await shutdownDbWorker();
      }
      structureEvents.flush();
      assert.deepEqual(claims().map((change) => change.nodeId), ['n-run', 'n-michi', 'n-run-2']);

      // A branch the person opens claims the root and announces the root, once.
      ensureRoot('n-run-3', { kind: 'scheduled', jobId: 'job-1' });
      turn('n-run-3', 'run-3', 100, { scheduledJobId: 'job-1' });
      ensureBranch('n-run-3-branch', 'n-run-3', false);
      begin(createDurableTurn({ turnId: 'b-1', assistantId: 'a-b-1', nodeId: 'n-run-3-branch', workspaceId: 'ws-1', displayUserText: 'Dig in', startedAt: 500 }));
      begin(createDurableTurn({ turnId: 'b-2', assistantId: 'a-b-2', nodeId: 'n-run-3-branch', workspaceId: 'ws-1', displayUserText: 'More', startedAt: 600 }));
      structureEvents.flush();
      assert.deepEqual(claims().slice(3).map(({ nodeId, treeId }) => ({ nodeId, treeId })), [{ nodeId: 'n-run-3', treeId: 't-n-run-3' }]);

      // A person's own conversation never announces.
      ensureRoot('n-mine');
      turn('n-mine', 'mine-1', 100);
      begin(createDurableTurn({ turnId: 'mine-2', assistantId: 'a-mine-2', nodeId: 'n-mine', workspaceId: 'ws-1', displayUserText: 'More', startedAt: 200 }));
      structureEvents.flush();
      assert.equal(claims().length, 4);
    } finally {
      unsubscribe();
    }
  });

  test('moving a Scheduled-only run to its workspace claims it', () => {
    const repo = new ScheduledJobsRepository();
    repo.insertJob(job({ visibility: 'scheduled' }));
    ensureDurableGraphNode({
      workspace: { id: 'ws-1', name: 'Workspace', cwd: null, createdAt: 1 },
      tree: { id: 't-run', rootNodeId: 'n-run', createdAt: 1, lastActiveAt: 1 },
      node: { id: 'n-run', treeId: 't-run', parentNodeId: null, kind: 'chat', createdAt: 1 },
      edges: [],
    }, { scheduledOnlyJobId: 'job-1', origin: { kind: 'scheduled', jobId: 'job-1' } });
    insertRun('run-1', 'job-1', 'n-run');
    const moved = moveRunThreadToWorkspace('run-1', 5_000);
    assert.equal(moved.kind, 'moved');
    assert.deepEqual(origins('n-run'), { origin: 'scheduled', origin_job_id: 'job-1', claimed_at: 5_000 });
    moveRunThreadToWorkspace('run-1', 9_000);
    assert.equal(origins('n-run').claimed_at, 5_000, 'idempotent');
  });

  test('the migration backfills old scheduled runs, Michi\'s prework and their later person replies', () => {
    const repo = new ScheduledJobsRepository();
    repo.insertJob(job());
    repo.insertJob(job({ id: 'job-m', executionKind: 'maintenance' }));
    const db = getDb();
    const root = (id: string) => {
      saveTree({ id: `t-${id}`, workspace_id: 'ws-1', root_node_id: id, last_active_at: 1, created_at: 1 });
      saveNode({ id, workspace_id: 'ws-1', tree_id: `t-${id}`, kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    };
    let seq = 0;
    const message = (nodeId: string, role: 'user' | 'assistant', at: number, metadata?: Record<string, unknown>) =>
      db.prepare('INSERT INTO messages (id, node_id, role, content, seq, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(`m-${seq}`, nodeId, role, `text ${seq}`, seq++, metadata ? JSON.stringify(metadata) : null, at);
    const prework = { startedFrom: { kind: 'today', itemId: 'i-1', auto: true } };

    // An old run of a scheduled job, continued by a later run (persistent) and a thread message: unclaimed.
    root('old-run');
    insertRun('run-old', 'job-1', 'old-run');
    message('old-run', 'user', 10, { scheduledJobId: 'job-1' });
    message('old-run', 'assistant', 11);
    message('old-run', 'user', 20, { scheduledJobId: 'job-1' });
    message('old-run', 'user', 30, { threadMessage: MICHI_SENT.threadMessage });
    // An old run the person answered at 500, after a Michi-sent message.
    root('old-run-replied');
    insertRun('run-replied', 'job-1', 'old-run-replied');
    message('old-run-replied', 'user', 10, { scheduledJobId: 'job-1' });
    message('old-run-replied', 'user', 400, { companionSend: MICHI_SENT.companionSend });
    message('old-run-replied', 'user', 500, { quotedText: 'that part' });
    message('old-run-replied', 'user', 600);
    // A run whose run row is gone: its first message names the job.
    root('orphan-run');
    message('orphan-run', 'user', 10, { scheduledJobId: 'job-gone' });
    // Maintenance: marked, or named only by its job.
    root('maintenance');
    db.prepare("UPDATE nodes SET maintenance_job_id = 'job-m' WHERE id = 'maintenance'").run();
    insertRun('run-m', 'job-m', 'maintenance');
    message('maintenance', 'user', 10, { scheduledJobId: 'job-m' });
    root('maintenance-unmarked');
    message('maintenance-unmarked', 'user', 10, { scheduledJobId: 'job-m' });
    // Michi's prework, recorded and answered by the person at 700.
    root('prework');
    db.prepare(`INSERT INTO companion_item_work (id, item_id, item_version, intent, label, origin, workspace_id, node_id, created_at)
      VALUES ('w-1', 'i-1', 'v1', 'review', 'Review', 'prework', 'ws-1', 'prework', 1)`).run();
    message('prework', 'user', 10, prework);
    message('prework', 'assistant', 11);
    message('prework', 'user', 700);
    // Prework named only on its first message, then only Michi-sent messages.
    root('prework-unrecorded');
    message('prework-unrecorded', 'user', 10, prework);
    // The keys there were when 0131 ran (it ran on every data.db before a later key, crWake with 0134, could be stored).
    for (const key of CHAT_SENT_BY_MICHI_KEYS.filter((one) => one !== 'crWake')) message('prework-unrecorded', 'user', 20, { [key]: MICHI_SENT[key] });
    // The user's ✦ on an item, and an ordinary conversation.
    root('sparkle');
    db.prepare(`INSERT INTO companion_item_work (id, item_id, item_version, intent, label, origin, workspace_id, node_id, created_at)
      VALUES ('w-2', 'i-2', 'v1', 'review', 'Review', 'user', 'ws-1', 'sparkle', 1)`).run();
    message('sparkle', 'user', 10, { startedFrom: { kind: 'today', itemId: 'i-2', auto: false } });
    message('sparkle', 'user', 20);
    root('mine');
    message('mine', 'user', 10);
    message('mine', 'user', 20);
    // A branch of a run, and an extracted branch holding a copy of the run's first message.
    saveNode({ id: 'run-branch', workspace_id: 'ws-1', tree_id: 't-old-run', parent_node_id: 'old-run', kind: 'chat', status: 'idle',
      minimized: 0, spawned_by_agent: 0, created_at: 2 });
    root('extracted');
    db.prepare("UPDATE nodes SET forked_from_node_id = 'old-run' WHERE id = 'extracted'").run();
    message('extracted', 'user', 10, { scheduledJobId: 'job-1' });

    // Back to the schema before 0131, then migrate again.
    db.exec(`ALTER TABLE nodes DROP COLUMN origin; ALTER TABLE nodes DROP COLUMN origin_job_id; ALTER TABLE nodes DROP COLUMN claimed_at;
      DELETE FROM schema_migrations WHERE version = '0131_conversation_origin';`);
    closeDb();
    initDb();

    const all = getDb().prepare('SELECT id, origin, origin_job_id, claimed_at FROM nodes ORDER BY id').all()
      .map((row) => [row.id, row.origin, row.origin_job_id, row.claimed_at]);
    assert.deepEqual(all, [
      ['extracted', null, null, null],
      ['maintenance', null, null, null],
      ['maintenance-unmarked', null, null, null],
      ['mine', null, null, null],
      ['old-run', 'scheduled', 'job-1', null],
      ['old-run-replied', 'scheduled', 'job-1', 500],
      ['orphan-run', 'scheduled', 'job-gone', null],
      ['prework', 'michi', null, 700],
      ['prework-unrecorded', 'michi', null, null],
      ['run-branch', null, null, null],
      ['sparkle', null, null, null],
    ]);
  });

  test('the 0147 migration claims runs from the branches the person wrote in', () => {
    const db = getDb();
    const node = (id: string, treeId: string, parent: string | null, spawnedByAgent = 0) => {
      if (!parent) saveTree({ id: treeId, workspace_id: 'ws-1', root_node_id: id, last_active_at: 1, created_at: 1 });
      saveNode({ id, workspace_id: 'ws-1', tree_id: treeId, parent_node_id: parent, kind: 'chat', status: 'idle', minimized: 0,
        spawned_by_agent: spawnedByAgent, created_at: 1 });
    };
    let seq = 0;
    const message = (nodeId: string, at: number, metadata?: Record<string, unknown>) =>
      db.prepare("INSERT INTO messages (id, node_id, role, content, seq, metadata, created_at) VALUES (?, ?, 'user', 'text', ?, ?, ?)")
        .run(`m-${seq}`, nodeId, seq++, metadata ? JSON.stringify(metadata) : null, at);
    const run = (id: string) => {
      node(id, `t-${id}`, null);
      db.prepare("UPDATE nodes SET origin = 'scheduled', origin_job_id = 'job-1' WHERE id = ?").run(id);
      message(id, 10, { scheduledJobId: 'job-1' });
    };

    // A branch the person opened, after a message another thread sent it.
    run('opened');
    node('opened-b', 't-opened', 'opened');
    message('opened-b', 250, { threadMessage: MICHI_SENT.threadMessage });
    message('opened-b', 300);
    // Agent-spawned branches: only their task, or the person's later reply.
    run('agent-only');
    node('agent-only-b', 't-agent-only', 'agent-only', 1);
    message('agent-only-b', 100);
    run('agent-replied');
    node('agent-replied-b', 't-agent-replied', 'agent-replied', 1);
    message('agent-replied-b', 100);
    message('agent-replied-b', 400);
    // A branch the person deleted, and a run claimed before.
    run('deleted');
    node('deleted-b', 't-deleted', 'deleted');
    message('deleted-b', 300);
    db.prepare("UPDATE nodes SET deleted_at = 900 WHERE id = 'deleted-b'").run();
    run('claimed');
    db.prepare("UPDATE nodes SET claimed_at = 50 WHERE id = 'claimed'").run();
    node('claimed-b', 't-claimed', 'claimed');
    message('claimed-b', 300);
    // The person's own conversation.
    node('mine', 't-mine', null);
    message('mine', 10);
    node('mine-b', 't-mine', 'mine');
    message('mine-b', 300);

    db.prepare("DELETE FROM schema_migrations WHERE version = '0147_branch_claims'").run();
    closeDb();
    initDb();

    const claimed = getDb().prepare('SELECT id, claimed_at FROM nodes WHERE parent_node_id IS NULL ORDER BY id').all()
      .map((row) => [row.id, row.claimed_at]);
    assert.deepEqual(claimed, [
      ['agent-only', null],
      ['agent-replied', 400],
      ['claimed', 50],
      ['deleted', null],
      ['mine', null],
      ['opened', 300],
    ]);
  });
});

function job(overrides: Partial<ScheduledJobRecord> = {}): ScheduledJobRecord {
  return {
    id: 'job-1', ownerUserId: null, workspaceId: 'ws-1', name: 'Digest', prompt: 'Summarize the news',
    schedule: { kind: 'every', everySeconds: 3600 }, runtimeId: 'kiro', providerId: 'kiro', modelId: 'auto',
    reasoning: null, permissionMode: 'trust', sessionMode: 'fresh', persistentNodeId: null, notify: true,
    enabled: true, autoPaused: false, consecutiveFailures: 0, timeoutSeconds: 1800, nextRunAt: null,
    lastRunAt: null, lastStatus: null, lastError: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  };
}

function insertRun(id: string, jobId: string, nodeId: string): void {
  getDb().prepare(`INSERT INTO scheduled_job_runs (id, job_id, workspace_id, node_id, trigger, status, started_at, claimed_by)
    VALUES (?, ?, 'ws-1', ?, 'scheduled', 'succeeded', 1, 'test')`).run(id, jobId, nodeId);
}
