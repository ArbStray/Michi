/**
 * services/autoContinue.ts over a real ChatHub and SQLite: which finished
 * turns Michi carries on by itself, when, how many in a row and at once,
 * when it withdraws, and that the continued turn keeps the conversation's
 * approval rules. The runtime is a scripted session; the clock and the
 * interval are the test's.
 */

import './isolatedConfigDir';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BACKEND_RESTARTED_ERROR, TURN_ERROR_CODES, applyTurnEvent, createDurableTurn, parseAutoContinuePlan, parseAutoContinueSource,
  type AutoContinuePlan, type DurableMessageMetadata,
} from 'michi-shared';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import { ChatHub, type TurnFinalizedEvent } from '../src/agents/chatHub';
import { registerRuntime } from '../src/agents/registry';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import type { AgentRuntime, AgentSession, NewAgentSessionOptions } from '../src/agents/types';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { ChatManager } from '../src/services/chatManager';
import { AUTO_CONTINUE_LIMITS, AutoContinue, autoContinueReasonOf, autoContinueTurnId, type AutoContinueDeps } from '../src/services/autoContinue';
import { michiWorkerState } from '../src/services/companion/sources/michi';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn, checkpointTurn, loadWorkspaceMeta, recoverInterruptedTurns } from '../src/services/dbRepository';
import { EventEmitter } from 'node:events';
import type express from 'express';
import { setupAutoContinueRoutes } from '../src/routes/autoContinue';
import { recordBlockSubmission } from '../src/services/pages/blockSubmissions';
import { classifyTurnFailure } from '../src/services/turnFailure';
import { isGuarded, turnGuard, type TurnGuard } from '../src/services/turnGuard';
import { chatOwner } from './helpers/owners';

const { WORK_WAIT_MS, USER_WAIT_MS, FRESHNESS_MS } = AUTO_CONTINUE_LIMITS;

/**
 * What the scripted runtime does with a prompt: end with a stop reason, fail with a message, report a
 * runtime_error (a code and a reset, as the adapters do), or wait for `release`.
 */
type Step = { stop: string } | { fail: string } | { report: { error: string; code?: string; resetsAt?: number } } | { stop: string; gate: Promise<void> };

let tmpDir: string;
let hub: ChatHub;
let now: number;
let chatsOn: boolean;
let paused: boolean;
let pendingPermission: boolean;
let shuttingDown: boolean;
let lockGate: Promise<void> | null;
let auto: AutoContinue;
const scripts = new Map<string, Step[]>();
const sent = new Map<string, string[]>();
const guards = new Map<string, TurnGuard>();
let turnCount = 0;

function seedChat(nodeId: string): void {
  getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,created_at) VALUES (?, 'ws', 'chat', 'idle', 1)").run(nodeId);
  scripts.set(nodeId, []);
  sent.set(nodeId, []);
}

/** A conversation Michi started (start_conversation) and follows. */
function makeWorkConversation(nodeId: string): void {
  getDb().prepare(`INSERT INTO companion_delegations (id, workspace_id, node_id, title, created_at, state, origin)
    VALUES (?, 'ws', ?, 'Work', 1, 'following', 'start_conversation')`).run(`d-${nodeId}`, nodeId);
}

function script(nodeId: string, ...steps: Step[]): void {
  scripts.get(nodeId)!.push(...steps);
}

const sessions = new Map<string, AgentSession>();
function sessionFor(nodeId: string): AgentSession {
  const existing = sessions.get(nodeId);
  if (existing) return existing;
  let stop: (() => void) | null = null;
  const session: AgentSession = {
    id: nodeId, nativeSessionId: `native-${nodeId}`, runtimeId: 'codex', currentModelId: 'test-model',
    owner: chatOwner(nodeId),
    getHistory: () => [], getPendingAssistant: () => undefined,
    cancel() { stop?.(); },
    async *send(text) {
      sent.get(nodeId)!.push(text);
      guards.set(`${nodeId}:${sent.get(nodeId)!.length}`, turnGuard(nodeId));
      const step = scripts.get(nodeId)!.shift() ?? { stop: 'end_turn' };
      yield { kind: 'chunk', text: 'Working on it.' };
      if ('gate' in step) {
        const stopped = new Promise<'stopped'>((resolve) => { stop = () => resolve('stopped'); });
        const ended = await Promise.race([step.gate, stopped]);
        stop = null;
        if (ended === 'stopped') {
          yield { kind: 'turn_end', stopReason: 'cancelled' };
          return;
        }
      }
      if ('fail' in step) throw new Error(step.fail);
      if ('report' in step) {
        yield { kind: 'runtime_error', ...step.report };
        return;
      }
      yield { kind: 'turn_end', stopReason: step.stop };
    },
  };
  sessions.set(nodeId, session);
  return session;
}

/** The user's own turn, finished. */
async function userTurn(nodeId: string, step: Step, text = 'Do the task'): Promise<string> {
  script(nodeId, step);
  const turnId = `user-${++turnCount}`;
  const started = await hub.startTurn({ chatId: nodeId, nodeId, turnId, text, session: sessionFor(nodeId), humanOrigin: true });
  await started.done;
  return turnId;
}

/** Advances the clock and runs what is due, then waits for the turns it started to finish. */
async function advance(ms: number): Promise<void> {
  now += ms;
  auto.tick();
  await settle();
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    const active = [...sessions.keys()].some((nodeId) => hub.isBusy(nodeId));
    if (!active && i > 3) return;
  }
}

function userMessages(nodeId: string): Array<{ content: string; metadata: Record<string, unknown> | null }> {
  return (getDb().prepare("SELECT content, metadata FROM messages WHERE node_id = ? AND role = 'user' ORDER BY seq").all(nodeId) as Array<{ content: string; metadata: string | null }>)
    .map((row) => ({ content: row.content, metadata: row.metadata ? JSON.parse(row.metadata) : null }));
}

function continuations(nodeId: string): string[] {
  return (sent.get(nodeId) ?? []).filter((text) => text.startsWith('[auto-continue'));
}

/** A turn still running, checkpointed, in the database as a process that died left it. */
function interrupted(nodeId: string, metadata?: DurableMessageMetadata, request = 'Publish the migration'): string {
  const workspaceId = getDb().prepare('SELECT workspace_id FROM nodes WHERE id = ?').get(nodeId)!.workspace_id as string;
  const turnId = `interrupted-${++turnCount}`;
  let snapshot = createDurableTurn({
    turnId, assistantId: `reply-${turnId}`, nodeId, workspaceId,
    displayUserText: request, userMetadata: metadata, startedAt: now - 100,
  });
  beginTurn(snapshot);
  snapshot = applyTurnEvent(snapshot, { event: 'chunk', data: { text: 'Migration prepared.', seq: 7 } });
  checkpointTurn(snapshot);
  return turnId;
}

/** A new process: startup recovery, then a fresh AutoContinue picks up what the restart cut short. Returns what it scheduled. */
function reboot(overrides: Partial<AutoContinueDeps> = {}): string[] {
  auto.stop();
  recoverInterruptedTurns(now);
  auto = makeAuto(overrides);
  const scheduled = [...auto.recoverRestartedTurns(now), ...auto.recoverPlannedTurns(now)];
  auto.tick();
  return scheduled;
}

/** The continuation a failed turn's answer records (DurableMessageMetadata.autoContinuePlan), if any. */
function planOf(turnId: string): AutoContinuePlan | undefined {
  const row = getDb().prepare(`SELECT m.metadata FROM turns t JOIN messages m ON m.id = t.assistant_message_id WHERE t.turn_id = ?`)
    .get(turnId) as { metadata: string | null } | undefined;
  return parseAutoContinuePlan(row?.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>).autoContinuePlan : undefined);
}

/** The hydration receipt of the node's latest failed turn: the record it carries for the failed line (loaders.ts last_turn_plan). */
function receiptPlan(nodeId: string): AutoContinuePlan | undefined {
  const node = loadWorkspaceMeta('ws')!.nodes.find((row) => row.id === nodeId);
  return node?.last_turn_plan ? parseAutoContinuePlan(JSON.parse(node.last_turn_plan)) : undefined;
}

/** One request through the auto-continue routes, in-process; resolves with the status and the JSON it answered. */
async function route(method: 'GET' | 'POST', url: string, body: unknown = {}): Promise<{ status: number; body: unknown }> {
  const router = setupAutoContinueRoutes(auto) as unknown as express.RequestHandler;
  const req = Object.assign(new EventEmitter(), {
    method, url, originalUrl: url, headers: { 'content-type': 'application/json' }, body, socket: { remoteAddress: '127.0.0.1' },
  });
  return new Promise((resolve, reject) => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, locals: {}, setHeader() {},
      status(code: number) { this.statusCode = code; return this; },
      json(answer: unknown) { resolve({ status: this.statusCode, body: answer }); return this; },
    });
    (router as unknown as (rq: unknown, rs: unknown, next: (error?: unknown) => void) => void)(req, res,
      (error?: unknown) => (error ? reject(error) : resolve({ status: 404, body: null })));
  });
}

function makeAuto(overrides: Partial<AutoContinueDeps> = {}): AutoContinue {
  const realHub = hub;
  const instance = new AutoContinue({
    hub: {
      onTurnFinalized: (listener) => realHub.onTurnFinalized(listener),
      onCancel: (listener) => realHub.onCancel(listener),
      startRequestedSelfTurn: (args) => realHub.startRequestedSelfTurn(args),
      isBusy: (chatId) => realHub.isBusy(chatId),
      getPendingPermission: (chatId) => (pendingPermission ? { requestId: 1, title: 'Run it?' } as never : realHub.getPendingPermission(chatId)),
      getPendingUserInput: (chatId) => realHub.getPendingUserInput(chatId),
      isShuttingDown: () => shuttingDown || realHub.isShuttingDown(),
    },
    ensureSession: async ({ nodeId }) => sessionFor(nodeId),
    acquireRestoreLock: async () => {
      if (lockGate) await lockGate;
      return () => {};
    },
    userChatsOn: () => chatsOn,
    michiPaused: () => paused,
    now: () => now,
    random: () => 0.5,
    every: () => () => {},
    ...overrides,
  });
  instance.start();
  return instance;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-auto-continue-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb();
  initDb();
  getDb().prepare("INSERT INTO workspaces (id,name,cwd,created_at,updated_at) VALUES ('ws','Workspace',?,1,1)").run(tmpDir);
  hub = new ChatHub({ retentionMs: 10, titleGenerator: null, memoryInjector: null, pageManifestBuilder: () => '' });
  now = 1_000_000;
  chatsOn = false;
  paused = false;
  pendingPermission = false;
  shuttingDown = false;
  lockGate = null;
  scripts.clear();
  sent.clear();
  sessions.clear();
  guards.clear();
  auto = makeAuto();
});

afterEach(() => {
  auto.stop();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('which finished turns continue', () => {
  const finished = (over: Partial<TurnFinalizedEvent>) => ({
    outcome: 'completed' as const, persisted: true, stopReason: 'end_turn', error: null, errorCode: null, ...over,
  });

  test('a limit, or a failure that clears up by itself', () => {
    assert.equal(autoContinueReasonOf(finished({ stopReason: 'max_tokens' })), 'max_tokens');
    assert.equal(autoContinueReasonOf(finished({ stopReason: 'max_turn_requests' })), 'max_turn_requests');
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, error: 'InternalServerException: try again' })), 'transient');
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, error: 'dispatch failure: io error' })), 'connection');
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, error: 'Kiro dropped', errorCode: 'connection' })), 'connection');
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, error: 'You have reached your usage limit' })), 'quota');
  });

  test('a usage limit with a reset still ahead is limited, without one quota; a passing 429 or overload is throttled', () => {
    const at = 1_000_000;
    const limited = (over: Partial<TurnFinalizedEvent>) => autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, ...over }), at);
    // Claude's wording of a reached plan limit, with the reset its rate_limit_event gave.
    assert.equal(limited({ error: 'You\'ve hit your limit · resets 3pm', errorCode: TURN_ERROR_CODES.providerLimited, errorResetsAt: at + 3_600_000 }), 'limited');
    assert.equal(limited({ error: 'You\'ve hit your limit · resets 3pm', errorCode: TURN_ERROR_CODES.providerLimited, errorResetsAt: null }), 'quota');
    assert.equal(limited({ error: 'You\'ve hit your limit · resets 3pm', errorCode: TURN_ERROR_CODES.providerLimited, errorResetsAt: at - 1 }), 'quota', 'a reset already past');
    assert.equal(limited({ error: 'usage', errorCode: TURN_ERROR_CODES.providerLimited, errorResetsAt: at + 9 * 24 * 3_600_000 }), 'quota', 'beyond the weekly window');
    // The same words under the older code (provider_overloaded) are still a usage limit.
    assert.equal(limited({ error: 'You\'ve hit your usage limit. Try again later.', errorCode: TURN_ERROR_CODES.providerOverloaded }), 'quota');
    // Kiro's request counter: a usage limit with no reset time, as before.
    assert.equal(limited({ error: 'ThrottlingException: MonthlyRequestCount exceeded' }), 'quota');
    assert.equal(limited({ error: 'API Error: 429 {"type":"rate_limit_error"}', errorCode: TURN_ERROR_CODES.providerOverloaded }), 'throttled');
    assert.equal(limited({ error: 'API Error: 529 Overloaded', errorCode: TURN_ERROR_CODES.providerOverloaded }), 'throttled');
    assert.equal(limited({ error: 'Too many requests, slow down' }), 'throttled');
    // Kiro's "<model> is experiencing high traffic" (THROTTLING) comes with the overloaded code.
    assert.equal(limited({ error: 'claude-fable-5.2 is experiencing high traffic. Try again.', errorCode: TURN_ERROR_CODES.providerOverloaded }), 'throttled');
  });

  test('credential failures wait only when an explicit session checker reports expiry', () => {
    const error = 'ExpiredTokenException: the token expired';
    assert.equal(classifyTurnFailure(error), 'credentials');
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', stopReason: null, error })), null);
    assert.equal(classifyTurnFailure(error, null, { signInExpired: true }), 'auth');
    assert.equal(classifyTurnFailure('request failed', 'auth', { signInExpired: true }), 'auth');
    assert.equal(classifyTurnFailure('Unexpected token in JSON', null, { signInExpired: true }), 'other');
    assert.equal(classifyTurnFailure(BACKEND_RESTARTED_ERROR, null, { signInExpired: true }), 'restart');
  });

  test('never a finished, stopped or declined turn, a sign-in failure, a restart or an unknown failure', () => {
    assert.equal(autoContinueReasonOf(finished({})), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'cancelled', stopReason: 'cancelled' })), null);
    assert.equal(autoContinueReasonOf(finished({ stopReason: 'refusal' })), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', error: 'ExpiredTokenException: the SSO session expired' })), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', error: 'Not logged in. Please run /login' })), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', error: 'request failed', errorCode: 'auth' })), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', error: BACKEND_RESTARTED_ERROR, errorCode: BACKEND_RESTARTED_ERROR })), null);
    assert.equal(autoContinueReasonOf(finished({ outcome: 'error', error: 'Unexpected token in JSON' })), null);
    assert.equal(autoContinueReasonOf(finished({ stopReason: 'max_tokens', persisted: false })), null, 'a turn whose end was not saved');
  });
});

describe('work conversations', () => {
  beforeEach(() => {
    seedChat('w1');
    makeWorkConversation('w1');
  });

  test('a turn stopped at its step limit continues after a minute idle, as a visible numbered message', async () => {
    const from = await userTurn('w1', { stop: 'max_turn_requests' });
    assert.equal(auto.pending().length, 1);
    await advance(WORK_WAIT_MS - 1);
    assert.deepEqual(continuations('w1'), [], 'not before the wait');
    await advance(1);
    assert.equal(continuations('w1').length, 1);
    const [continuation] = continuations('w1');
    assert.match(continuation, /^\[auto-continue 1\/3 · max_turn_requests\]\n\n/);
    assert.match(continuation, /stopped before it finished: it reached its step limit\. Michi continued it automatically\./);
    const messages = userMessages('w1');
    assert.equal(messages.length, 2);
    assert.equal(messages[1].content, '[auto-continue 1/3 · max_turn_requests] Continue from where you stopped.');
    assert.deepEqual(parseAutoContinueSource(messages[1].metadata?.autoContinue), { n: 1, of: 3, reason: 'max_turn_requests', fromTurnId: from });
    const turn = getDb().prepare('SELECT status, assistant_message_id FROM turns WHERE turn_id = ?').get(autoContinueTurnId(from)) as { status: string; assistant_message_id: string };
    assert.equal(turn.status, 'completed');
  });

  test('three in a row at most; a user message or a finished continuation starts the count over', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    script('w1', { stop: 'max_tokens' }, { stop: 'max_turn_requests' }, { stop: 'max_turn_requests' });
    for (let i = 0; i < 4; i++) await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1').map((text) => text.split('\n')[0]), [
      '[auto-continue 1/3 · max_turn_requests]',
      '[auto-continue 2/3 · max_tokens]',
      '[auto-continue 3/3 · max_turn_requests]',
    ]);
    assert.equal(auto.pending().length, 0, 'the third stopped again: nothing more');

    // The user writes (the conversation is theirs now, so their setting decides): the count starts over.
    chatsOn = true;
    await userTurn('w1', { stop: 'max_tokens' }, 'Keep going please');
    script('w1', { stop: 'end_turn' });
    await advance(USER_WAIT_MS);
    assert.equal(continuations('w1').at(-1)?.split('\n')[0], '[auto-continue 1/3 · max_tokens]');
    assert.equal(auto.pending().length, 0, 'a continued turn that finished leaves nothing');
  });

  test('a failed turn continues with its request and partial output restored', async () => {
    await userTurn('w1', { fail: 'dispatch failure: connection reset by peer' }, 'Refactor the parser');
    await advance(WORK_WAIT_MS);
    const [continuation] = continuations('w1');
    assert.match(continuation, /^\[auto-continue 1\/3 · connection\]/);
    assert.match(continuation, /\[INTERRUPTED TURN — context restore\]/);
    assert.match(continuation, /Interrupted request:\nRefactor the parser/);
    assert.match(continuation, /Partial response before the interruption:\nWorking on it\./);
    assert.match(continuation, /Michi continued it automatically\./);
  });

  test('a chain of continuations restores the request that started it, not the continuation', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' }, 'Write the migration');
    script('w1', { fail: 'InternalServerException' });
    await advance(WORK_WAIT_MS);
    await advance(WORK_WAIT_MS);
    const second = continuations('w1')[1];
    assert.match(second, /^\[auto-continue 2\/3 · transient\]/);
    assert.match(second, /Interrupted request:\nWrite the migration/);
  });

  test('the continued turn keeps the work conversation\'s rules, and the user has not taken it over', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    const before = guards.get('w1:1');
    assert.equal(before?.michiDriven, true, 'a followed work conversation is Michi-driven');
    await advance(WORK_WAIT_MS);
    assert.equal(guards.get('w1:2')?.michiDriven, true, 'its continuation is too');
    assert.equal(michiWorkerState('w1')?.userTookOver, false);
    // The user writing in it makes it theirs: their turns follow their own setting.
    chatsOn = true;
    await userTurn('w1', { stop: 'max_turn_requests' }, 'Let me take over');
    assert.equal(michiWorkerState('w1')?.userTookOver, true);
    await advance(WORK_WAIT_MS);
    assert.equal(continuations('w1').length, 1, 'not on a work conversation\'s wait');
    await advance(USER_WAIT_MS - WORK_WAIT_MS);
    assert.equal(continuations('w1').length, 2);
  });

  test('nothing continues while Michi is paused', async () => {
    paused = true;
    await userTurn('w1', { stop: 'max_turn_requests' });
    assert.equal(auto.pending().length, 0);
    paused = false;
    await userTurn('w1', { stop: 'max_turn_requests' });
    paused = true;
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), [], 'paused before it was due');
    assert.equal(auto.pending().length, 0);
  });

  test('past the freshness window nothing starts (a laptop that slept)', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    await advance(WORK_WAIT_MS + FRESHNESS_MS + 1);
    assert.deepEqual(continuations('w1'), []);
    assert.equal(auto.pending().length, 0);
  });

  test('an approval or question still waiting holds it until answered', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    pendingPermission = true;
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), []);
    assert.equal(auto.pending().length, 1);
    pendingPermission = false;
    await advance(1_000);
    assert.equal(continuations('w1').length, 1);
  });

  test('a card its reply shows holds it until the user answers it; a skip lets it go on', async () => {
    const from = await userTurn('w1', { stop: 'max_turn_requests' });
    const { assistant_message_id: reply } = getDb().prepare('SELECT assistant_message_id FROM turns WHERE turn_id = ?').get(from) as { assistant_message_id: string };
    const form = { id: 'cb-form', type: 'form', title: 'Trip', fields: [{ key: 'city', label: 'City', type: 'text' }] };
    getDb().prepare('UPDATE messages SET blocks = ? WHERE id = ?').run(JSON.stringify([{ id: 'b1', kind: 'blocks', blocks: [form] }]), reply);
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), [], 'the turn would go on without the answer');
    assert.equal(auto.pending().length, 1);
    // Skipped on its card: a skip sends nothing and stores what answers the card.
    recordBlockSubmission({
      workspaceId: 'ws', ownerUserId: 'local-user', host: { kind: 'chat', nodeId: 'w1', messageId: reply },
      blockId: 'cb-form', signature: 'sig', value: null, text: '',
    });
    await advance(1_000);
    assert.equal(continuations('w1').length, 1);
  });

  test('a message the user sent meanwhile withdraws it', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    await userTurn('w1', { stop: 'end_turn' }, 'Actually, stop there');
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), []);
  });

  test('shouldStart withdraws a continuation still queued when the user sent something first', async () => {
    await userTurn('w1', { stop: 'max_turn_requests' });
    let release!: () => void;
    lockGate = new Promise((resolve) => { release = resolve; });
    await advance(WORK_WAIT_MS);
    // It is opening: the user's message gets there first.
    lockGate = null;
    await userTurn('w1', { stop: 'end_turn' }, 'Never mind');
    release();
    await settle();
    assert.deepEqual(continuations('w1'), []);
    assert.equal(userMessages('w1').some((message) => message.metadata?.autoContinue), false, 'nothing was saved or shown');
  });

  test('a turn the user stopped never continues', async () => {
    script('w1', { stop: 'max_turn_requests', gate: new Promise(() => {}) });
    const started = await hub.startTurn({ chatId: 'w1', nodeId: 'w1', turnId: 'stopped-turn', text: 'Do it', session: sessionFor('w1'), humanOrigin: true });
    hub.cancel('w1', 'stopped-turn');
    await started.done;
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), []);
  });

  test('a process that starts after the turn ended picks nothing up (nothing runs after a restart)', async () => {
    auto.stop();
    await userTurn('w1', { stop: 'max_turn_requests' });
    auto = makeAuto();
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('w1'), []);
    assert.equal(auto.pending().length, 0);
  });
});

describe('the user\'s own conversations', () => {
  beforeEach(() => seedChat('u1'));

  test('continue only when the setting is on, after five minutes', async () => {
    await userTurn('u1', { stop: 'max_tokens' });
    assert.equal(auto.pending().length, 0, 'off by default');
    chatsOn = true;
    await userTurn('u1', { stop: 'max_tokens' });
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('u1'), [], 'a minute is a work conversation\'s wait');
    await advance(USER_WAIT_MS - WORK_WAIT_MS);
    assert.equal(continuations('u1').length, 1);
  });

  test('turning the setting off before it is due drops it', async () => {
    chatsOn = true;
    await userTurn('u1', { stop: 'max_tokens' });
    chatsOn = false;
    await advance(USER_WAIT_MS);
    assert.deepEqual(continuations('u1'), []);
  });

  test('the continued turn follows the conversation\'s own mode: it is not a Michi-driven turn', async () => {
    chatsOn = true;
    await userTurn('u1', { stop: 'max_turn_requests' });
    await advance(USER_WAIT_MS);
    const guard = guards.get('u1:2');
    assert.ok(guard);
    assert.equal(guard.michiDriven, false);
    assert.equal(isGuarded(guard), false, 'the chat\'s mode decides, as for the user\'s "continue"');
  });

  test('a sign-in failure is left to the Interrupted notice', async () => {
    chatsOn = true;
    await userTurn('u1', { fail: 'ExpiredTokenException: the token expired' });
    await advance(USER_WAIT_MS);
    assert.deepEqual(continuations('u1'), []);
  });
});

describe('usage limits and throttles', () => {
  const HOUR = 60 * 60_000;
  const MINUTE = 60_000;
  const { RESET_JITTER_MS, THROTTLED_BACKOFF_MS } = AUTO_CONTINUE_LIMITS;
  /** A Claude turn refused at its plan limit, as the adapter reports it (claudeEventTranslator). */
  const limitedUntil = (resetsAt?: number): Step => ({
    report: { error: 'You\'ve hit your limit · resets 3pm', code: TURN_ERROR_CODES.providerLimited, ...(resetsAt !== undefined ? { resetsAt } : {}) },
  });
  const throttled: Step = { report: { error: 'API Error: 429 {"type":"rate_limit_error"}', code: 'rate_limit' } };
  const heads = (nodeId: string) => continuations(nodeId).map((text) => text.split('\n')[0]);

  beforeEach(() => {
    seedChat('c1');
    chatsOn = true;
  });

  test('a usage limit with a reset continues once, at the reset plus a little, and its answer records when until it starts', async () => {
    const resetsAt = now + 3 * HOUR;
    const from = await userTurn('c1', limitedUntil(resetsAt));
    const due = resetsAt + RESET_JITTER_MS / 2;
    assert.deepEqual(planOf(from), { reason: 'limited', at: due, n: 1, of: 1, resetsAt });
    await advance(due - now - 1);
    assert.deepEqual(continuations('c1'), [], 'not before the reset');
    // The continuation meets the limit again: once is all.
    script('c1', limitedUntil(now + 5 * HOUR));
    await advance(1);
    assert.deepEqual(heads('c1'), ['[auto-continue 1/1 · limited]']);
    assert.match(continuations('c1')[0], /reached a usage limit, which has reset since/);
    assert.match(continuations('c1')[0], /Interrupted request:\nDo the task/);
    assert.equal(planOf(from), undefined, 'started: the record goes');
    assert.equal(planOf(autoContinueTurnId(from)), undefined);
    assert.equal(auto.pending().length, 0);
  });

  test('a usage limit without a reset stays quota, paced and counted as before, with no record', async () => {
    const from = await userTurn('c1', limitedUntil());
    assert.equal(auto.pending()[0]?.reason, 'quota');
    assert.equal(planOf(from), undefined);
    await advance(USER_WAIT_MS);
    assert.deepEqual(heads('c1'), ['[auto-continue 1/3 · quota]']);
  });

  test('the user\'s own chats follow "Auto-continue your chats": off, nothing waits; off before the reset, it is dropped with its record', async () => {
    chatsOn = false;
    const first = await userTurn('c1', limitedUntil(now + HOUR));
    assert.equal(auto.pending().length, 0);
    assert.equal(planOf(first), undefined);
    chatsOn = true;
    const second = await userTurn('c1', limitedUntil(now + HOUR));
    assert.ok(planOf(second));
    chatsOn = false;
    await advance(HOUR + RESET_JITTER_MS);
    assert.deepEqual(continuations('c1'), []);
    assert.equal(planOf(second), undefined);
  });

  test('a message the user sends withdraws it and its record', async () => {
    const from = await userTurn('c1', limitedUntil(now + HOUR));
    assert.equal(planOf(from)?.reason, 'limited');
    await userTurn('c1', { stop: 'end_turn' }, 'Do this instead');
    assert.equal(planOf(from), undefined);
    assert.equal(auto.pending().length, 0);
    await advance(2 * HOUR);
    assert.deepEqual(continuations('c1'), []);
  });

  test('the hydration receipt carries the record while it waits, so a reload shows the same line', async () => {
    const from = await userTurn('c1', limitedUntil(now + HOUR));
    assert.deepEqual(receiptPlan('c1'), planOf(from));
    assert.equal(receiptPlan('c1')?.reason, 'limited');
    await userTurn('c1', { stop: 'end_turn' }, 'Never mind');
    assert.equal(receiptPlan('c1'), undefined, 'a newer turn: nothing waits');
  });

  test('Don\'t resume withdraws it and its record, and neither a restart nor the time brings it back', async () => {
    const from = await userTurn('c1', limitedUntil(now + HOUR));
    assert.deepEqual(await auto.planFor('c1'), { turnId: from, plan: planOf(from) });
    assert.equal(await auto.decline('c1', 'another-turn'), false, 'only the turn the line shows');
    assert.equal(auto.pending().length, 1);
    assert.equal(await auto.decline('c1', from), true);
    assert.equal(auto.pending().length, 0);
    assert.equal(planOf(from), undefined);
    assert.equal(await auto.planFor('c1'), null);
    assert.deepEqual(reboot(), []);
    await advance(2 * HOUR);
    assert.deepEqual(continuations('c1'), []);
  });

  test('the routes: GET answers the waiting plan, POST decline withdraws it', async () => {
    const from = await userTurn('c1', throttled);
    assert.deepEqual(await route('GET', '/nodes/c1/auto-continue'), { status: 200, body: { turnId: from, plan: planOf(from) } });
    assert.equal((await route('POST', '/nodes/c1/auto-continue/decline', {})).status, 400);
    assert.deepEqual(await route('POST', '/nodes/c1/auto-continue/decline', { turnId: from }), { status: 200, body: { withdrawn: true } });
    assert.deepEqual(await route('GET', '/nodes/c1/auto-continue'), { status: 200, body: { plan: null } });
    assert.deepEqual(await route('POST', '/nodes/c1/auto-continue/decline', { turnId: from }), { status: 200, body: { withdrawn: false } });
    await advance(MINUTE);
    assert.deepEqual(continuations('c1'), []);
  });

  test('a Stop withdraws it and its record, so a restart does not bring it back', async () => {
    const from = await userTurn('c1', limitedUntil(now + HOUR));
    hub.cancel('c1', autoContinueTurnId(from));
    assert.equal(auto.pending().length, 0);
    assert.equal(planOf(from), undefined);
    assert.deepEqual(reboot(), []);
    await advance(2 * HOUR);
    assert.deepEqual(continuations('c1'), []);
  });

  test('an archived or deleted chat does not continue, and its record goes', async () => {
    seedChat('c2');
    const archived = await userTurn('c1', limitedUntil(now + HOUR));
    const deleted = await userTurn('c2', limitedUntil(now + HOUR));
    assert.equal(auto.pending().length, 2);
    getDb().prepare("UPDATE nodes SET status = 'archived' WHERE id = 'c1'").run();
    getDb().prepare("UPDATE nodes SET deleted_at = 1 WHERE id = 'c2'").run();
    await advance(HOUR + RESET_JITTER_MS);
    assert.deepEqual(continuations('c1'), []);
    assert.deepEqual(continuations('c2'), []);
    assert.equal(planOf(archived), undefined);
    assert.equal(planOf(deleted), undefined);
  });

  test('a backend restart keeps the time: the next process continues at the reset', async () => {
    const resetsAt = now + 2 * HOUR;
    const from = await userTurn('c1', limitedUntil(resetsAt));
    // The process goes away before the reset: what waits stays recorded.
    shuttingDown = true;
    now += HOUR;
    auto.tick();
    assert.ok(planOf(from), 'kept while the process goes away');
    shuttingDown = false;
    assert.deepEqual(reboot(), [from]);
    assert.equal(auto.pending()[0]?.dueAt, resetsAt + RESET_JITTER_MS / 2);
    await advance(HOUR + RESET_JITTER_MS / 2 - 1);
    assert.deepEqual(continuations('c1'), []);
    await advance(1);
    assert.deepEqual(heads('c1'), ['[auto-continue 1/1 · limited]']);
    assert.equal(planOf(from), undefined);
  });

  test('due while the process goes away: the record stays, and the next process starts it at once', async () => {
    const resetsAt = now + HOUR;
    const from = await userTurn('c1', limitedUntil(resetsAt));
    shuttingDown = true;
    now = resetsAt + RESET_JITTER_MS;
    auto.tick();
    assert.deepEqual(continuations('c1'), []);
    assert.equal(planOf(from)?.at, resetsAt + RESET_JITTER_MS / 2, 'not withdrawn by the shutdown');
    shuttingDown = false;
    assert.deepEqual(reboot(), [from]);
    await settle();
    assert.deepEqual(heads('c1'), ['[auto-continue 1/1 · limited]']);
  });

  test('a restart long after the reset, or after the user wrote, drops the record and continues nothing', async () => {
    seedChat('c2');
    const slept = await userTurn('c1', limitedUntil(now + HOUR));
    const superseded = await userTurn('c2', limitedUntil(now + HOUR));
    // A newer turn the process did not see finish (its end lost with the process).
    shuttingDown = true;
    auto.stop();
    getDb().prepare(`INSERT INTO turns (turn_id, node_id, assistant_message_id, status, last_seq, started_at, completed_at, updated_at)
      VALUES ('later', 'c2', 'reply-later', 'completed', 0, ?, ?, ?)`).run(now + 1, now + 1, now + 1);
    shuttingDown = false;
    now += HOUR + RESET_JITTER_MS + FRESHNESS_MS + 1;
    assert.deepEqual(reboot(), []);
    assert.equal(planOf(slept), undefined, 'a laptop that slept past it');
    assert.equal(planOf(superseded), undefined, 'no longer the latest turn');
    await advance(HOUR);
    assert.deepEqual(continuations('c1'), []);
    assert.deepEqual(continuations('c2'), []);
  });

  test('a throttled turn is retried after 1, 2, 4, 8 and 16 minutes, five at most; a user message starts the count over', async () => {
    const first = await userTurn('c1', throttled);
    assert.deepEqual(planOf(first), { reason: 'throttled', at: now + MINUTE, n: 1, of: 5 });
    script('c1', throttled, throttled, throttled, throttled, throttled);
    for (const [i, wait] of THROTTLED_BACKOFF_MS.entries()) {
      await advance(wait - 1);
      assert.equal(continuations('c1').length, i, `retry ${i + 1} not before ${wait / MINUTE} min`);
      await advance(1);
      assert.equal(continuations('c1').length, i + 1, `retry ${i + 1} after ${wait / MINUTE} min`);
    }
    assert.deepEqual(heads('c1'), [1, 2, 3, 4, 5].map((n) => `[auto-continue ${n}/5 · throttled]`));
    assert.equal(auto.pending().length, 0, 'the fifth failed too: no sixth');
    await userTurn('c1', throttled, 'Try once more');
    assert.deepEqual(auto.pending().map(({ reason, n, dueAt }) => ({ reason, n, inMs: dueAt - now })), [{ reason: 'throttled', n: 1, inMs: MINUTE }]);
  });

  test('a Stop cancels the throttled retries', async () => {
    const from = await userTurn('c1', throttled);
    assert.equal(planOf(from)?.reason, 'throttled');
    hub.cancel('c1', autoContinueTurnId(from));
    await advance(MINUTE);
    assert.deepEqual(continuations('c1'), []);
    assert.equal(planOf(from), undefined);
  });

  test('a throttled retry that meets a usage limit still continues at the reset, and the reverse', async () => {
    await userTurn('c1', throttled);
    const resetsAt = now + MINUTE + HOUR;
    script('c1', limitedUntil(resetsAt), throttled);
    await advance(MINUTE);
    assert.deepEqual(auto.pending().map(({ reason, n, of }) => ({ reason, n, of })), [{ reason: 'limited', n: 1, of: 1 }]);
    await advance(resetsAt + RESET_JITTER_MS / 2 - now);
    assert.deepEqual(heads('c1'), ['[auto-continue 1/5 · throttled]', '[auto-continue 1/1 · limited]']);
    assert.deepEqual(auto.pending().map(({ reason, n }) => ({ reason, n })), [{ reason: 'throttled', n: 1 }]);
  });
});

describe('a turn Auth paused', () => {
  const { AUTH_WAIT_MS, TICK_MS } = AUTO_CONTINUE_LIMITS;
  const AUTH_FAILURE = 'ExpiredTokenException: the token expired';
  let auth: { valid: boolean | null; renewedAt: number | null; checks: number };

  /** This machine's sign-in status, as authStatus.ts reads it; renew() is the user's ssh-add. */
  const renew = () => { auth.valid = true; auth.renewedAt = now; };

  beforeEach(() => {
    auth = { valid: false, renewedAt: null, checks: 0 };
    auto.stop();
    auto = makeAuto({
      signIn: {
        checker: { check: async () => { auth.checks += 1; return { valid: auth.valid, expiresAt: null, checkedAt: now }; } },
        renewedAt: () => auth.renewedAt,
      },
    });
    seedChat('m1');
  });

  test('waits for the sign-in, then continues once, in the user\'s own chat with the setting off', async () => {
    const from = await userTurn('m1', { fail: AUTH_FAILURE }, 'Deploy the stack');
    assert.deepEqual(auto.pending().map((candidate) => candidate.reason), ['auth']);
    assert.ok(auth.checks >= 1, 'checked at once, so the status sees the session lapse');
    await advance(USER_WAIT_MS);
    await advance(60 * 60_000);
    assert.deepEqual(continuations('m1'), [], 'not before the sign-in');
    assert.equal(auto.pending().length, 1);

    script('m1', { fail: AUTH_FAILURE });
    renew();
    await advance(TICK_MS);
    const [continuation] = continuations('m1');
    assert.match(continuation, /^\[auto-continue 1\/3 · sign-in renewed\]\n\n/);
    assert.match(continuation, /SSH sign-in expired/);
    assert.match(continuation, /Interrupted request:\nDeploy the stack/);
    assert.deepEqual(parseAutoContinueSource(userMessages('m1')[1].metadata?.autoContinue), { n: 1, of: 3, reason: 'auth', fromTurnId: from });

    // It lapsed again under the continuation: once per pause, the Interrupted notice has it.
    assert.equal(auto.pending().length, 0);
    auth.valid = false;
    await advance(TICK_MS);
    renew();
    await advance(TICK_MS);
    assert.equal(continuations('m1').length, 1);
  });

  test('its answer records the pause while it waits, for the failed line and the sidebar; started or after a restart, the record goes', async () => {
    const failedAt = now;
    const from = await userTurn('m1', { fail: AUTH_FAILURE });
    const plan = { reason: 'auth', at: failedAt, n: 1, of: 3 };
    assert.deepEqual(planOf(from), plan);
    assert.deepEqual(receiptPlan('m1'), plan);
    assert.deepEqual(await auto.planFor('m1'), { turnId: from, plan });
    await advance(TICK_MS);
    assert.deepEqual(planOf(from), plan, 'kept while it waits');
    renew();
    await advance(TICK_MS);
    assert.equal(continuations('m1').length, 1);
    assert.equal(planOf(from), undefined, 'started: the record goes');

    seedChat('m2');
    auth.valid = false;
    const paused = await userTurn('m2', { fail: AUTH_FAILURE });
    assert.equal(planOf(paused)?.reason, 'auth');
    // The wait was this process's: the next one has no sign-in to wait with.
    assert.deepEqual(reboot(), []);
    assert.equal(planOf(paused), undefined);
  });

  test('a credentials failure still being checked: the answer waits for the check, and Don\'t resume keeps it from pausing', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    auto.stop();
    auto = makeAuto({
      signIn: {
        checker: { check: async () => { await gate; return { valid: false, expiresAt: null, checkedAt: now }; } },
        renewedAt: () => auth.renewedAt,
      },
    });
    seedChat('m2');
    const asked = await userTurn('m1', { fail: 'ExpiredTokenException: the token expired' });
    const declined = await userTurn('m2', { fail: 'ExpiredTokenException: the token expired' });
    const answer = auto.planFor('m1');
    const decline = auto.decline('m2', declined);
    open();
    assert.deepEqual(await answer, { turnId: asked, plan: { reason: 'auth', at: now, n: 1, of: 3 } });
    assert.equal(await decline, false, 'it had not paused yet');
    await settle();
    assert.deepEqual(auto.pending().map((candidate) => candidate.nodeId), ['m1']);
    assert.equal(planOf(declined), undefined);
  });

  test('a Stop, a newer message, or archiving the chat while it waits withdraws it', async () => {
    seedChat('m2');
    seedChat('m3');
    const failed: string[] = [];
    for (const id of ['m1', 'm2', 'm3']) failed.push(await userTurn(id, { fail: AUTH_FAILURE }));
    assert.equal(auto.pending().length, 3);
    assert.equal(auto.pausedForSignIn(), 3, 'what Today\'s health area counts as paused');
    hub.cancel('m1', 'stop-while-paused');
    await userTurn('m2', { stop: 'end_turn' }, 'Never mind, I did it myself');
    getDb().prepare("UPDATE nodes SET status = 'archived' WHERE id = 'm3'").run();
    await advance(TICK_MS);
    assert.equal(auto.pending().length, 0, 'dropped while waiting, not only once signed in');
    for (const turnId of failed) assert.equal(planOf(turnId), undefined, `${turnId}: its record goes too`);
    assert.equal(auto.pausedForSignIn(), 0);
    renew();
    await advance(TICK_MS);
    for (const id of ['m1', 'm2', 'm3']) assert.deepEqual(continuations(id), [], id);
  });

  test('a credentials failure is Auth\'s when the session reads expired right after; otherwise the Interrupted notice keeps it', async () => {
    await userTurn('m1', { fail: 'ExpiredTokenException: the token expired' });
    await settle();
    assert.deepEqual(auto.pending().map((candidate) => candidate.reason), ['auth']);

    seedChat('m2');
    auth.valid = true;
    await userTurn('m2', { fail: 'ExpiredTokenException: the token expired' });
    await settle();
    assert.deepEqual(auto.pending().map((candidate) => candidate.nodeId), ['m1'], 'a valid session: not Auth');
  });

  test('a day without a sign-in gives up; no checker, nothing waits', async () => {
    await userTurn('m1', { fail: AUTH_FAILURE });
    await advance(AUTH_WAIT_MS + 1);
    assert.equal(auto.pending().length, 0);
    renew();
    await advance(TICK_MS);
    assert.deepEqual(continuations('m1'), []);

    auto.stop();
    auto = makeAuto();
    await userTurn('m1', { fail: AUTH_FAILURE });
    assert.equal(auto.pending().length, 0, 'nothing could tell it the sign-in came back');
  });
});

describe('across conversations', () => {
  test('at most three run at once; the rest wait for a slot', async () => {
    const gates: Array<() => void> = [];
    for (const id of ['a', 'b', 'c', 'd']) {
      seedChat(id);
      makeWorkConversation(id);
      await userTurn(id, { stop: 'max_turn_requests' });
      script(id, { stop: 'end_turn', gate: new Promise<void>((resolve) => { gates.push(resolve); }) });
    }
    now += WORK_WAIT_MS;
    auto.tick();
    await settle();
    const running = () => ['a', 'b', 'c', 'd'].filter((id) => continuations(id).length > 0);
    assert.equal(running().length, 3);
    assert.equal(auto.pending().length, 1);
    gates[0]();
    await settle();
    auto.tick();
    await settle();
    assert.equal(running().length, 4);
    for (const open of gates) open();
    await settle();
  });

  test('check-in, assistant and maintenance conversations never continue', async () => {
    getDb().prepare("INSERT INTO nodes (id,workspace_id,kind,status,maintenance_job_id,created_at) VALUES ('m1','ws','chat','idle','job-1',1)").run();
    scripts.set('m1', []);
    sent.set('m1', []);
    makeWorkConversation('m1');
    await userTurn('m1', { stop: 'max_turn_requests' });
    await advance(WORK_WAIT_MS);
    assert.deepEqual(continuations('m1'), []);
  });
});

describe('restart recovery', () => {
  beforeEach(() => seedChat('r1'));

  test('a checkpointed foreground turn continues once with its original receipt and sequence intact', async () => {
    const from = interrupted('r1');
    assert.deepEqual(reboot(), [from]);
    await settle();
    assert.deepEqual(auto.recoverRestartedTurns(now), [], 'the continuation is the latest turn now');
    await advance(10_000);
    assert.equal(continuations('r1').length, 1);
    assert.match(continuations('r1')[0], /^\[auto-continue 1\/3 · backend restarted\]/);
    assert.match(continuations('r1')[0], /Interrupted request:\nPublish the migration/);
    assert.match(continuations('r1')[0], /Migration prepared\./);
    assert.match(continuations('r1')[0], /confirm it did not take effect and is not still running/);
    const receipt = getDb().prepare('SELECT status, error, last_seq, assistant_message_id FROM turns WHERE turn_id = ?').get(from);
    assert.deepEqual({ ...receipt }, { status: 'error', error: 'backend_restarted', last_seq: 7, assistant_message_id: `reply-${from}` });
    const next = getDb().prepare('SELECT turn_id, status FROM turns WHERE node_id = ? AND turn_id <> ?').get('r1', from);
    assert.deepEqual({ ...next }, { turn_id: autoContinueTurnId(from), status: 'completed' });
    const source = userMessages('r1').at(-1)!.metadata!.autoContinue;
    assert.deepEqual(parseAutoContinueSource(source), { n: 1, of: 3, reason: 'restart', fromTurnId: from });
  });

  test('failed and cancelled receipts are not recovered, including a Stop still awaiting its runtime', async () => {
    await userTurn('r1', { fail: 'Unexpected token in JSON' });
    seedChat('cancelled');
    script('cancelled', { stop: 'end_turn', gate: new Promise(() => {}) });
    const stopped = await hub.startTurn({ chatId: 'cancelled', nodeId: 'cancelled', turnId: 'cancelled-turn',
      text: 'Do it', session: sessionFor('cancelled'), humanOrigin: true });
    hub.cancel('cancelled', 'cancelled-turn');
    await stopped.done;
    assert.equal(getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get('cancelled-turn')!.status, 'cancelled');
    seedChat('stopping');
    let release!: () => void;
    script('stopping', { stop: 'end_turn', gate: new Promise<void>((resolve) => { release = resolve; }) });
    const started = await hub.startTurn({ chatId: 'stopping', nodeId: 'stopping', turnId: 'stopping-turn',
      text: 'Do it', session: sessionFor('stopping'), humanOrigin: true });
    // The runtime has not settled the Stop when the process dies.
    sessionFor('stopping').cancel = () => {};
    hub.cancel('stopping', 'stopping-turn');
    assert.deepEqual(reboot(), []);
    await advance(10_000);
    assert.deepEqual(continuations('r1'), []);
    assert.deepEqual(continuations('cancelled'), []);
    assert.deepEqual(continuations('stopping'), []);
    assert.deepEqual({ ...getDb().prepare('SELECT status, error FROM turns WHERE turn_id = ?').get('stopping-turn') }, { status: 'cancelled', error: null });
    // The old turn's late end changes neither its receipt nor anything new.
    release();
    await started.done;
    assert.equal(getDb().prepare('SELECT status FROM turns WHERE turn_id = ?').get('stopping-turn')!.status, 'cancelled');
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM turns WHERE node_id = ?').get('stopping')!.n, 1);
  });

  test('a graceful shutdown interruption is handed off only at the next boot', async () => {
    let release!: () => void;
    script('r1', { stop: 'cancelled', gate: new Promise<void>((resolve) => { release = resolve; }) });
    const turnId = `user-${++turnCount}`;
    const started = await hub.startTurn({ chatId: 'r1', nodeId: 'r1', turnId, text: 'Do the task', session: sessionFor('r1'), humanOrigin: true });
    hub.prepareForShutdown();
    release();
    await started.done;
    assert.equal(getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(turnId)!.error, BACKEND_RESTARTED_ERROR);
    assert.equal(auto.pending().length, 0, 'the process going away schedules nothing');
    // The new process owns a new hub.
    hub = new ChatHub({ retentionMs: 10, titleGenerator: null, memoryInjector: null, pageManifestBuilder: () => '' });
    assert.deepEqual(reboot(), [turnId]);
    await settle();
    assert.equal(continuations('r1').length, 1);
    assert.deepEqual(reboot(), []);
  });

  test('a chain that already reached three stays a backend restart error', async () => {
    const from = interrupted('r1', { autoContinue: { n: 3, of: 3, reason: 'connection', fromTurnId: 'earlier' } });
    assert.deepEqual(reboot(), []);
    await advance(10_000);
    assert.deepEqual(continuations('r1'), []);
    assert.equal(getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(from)!.error, BACKEND_RESTARTED_ERROR);
  });

  test('three continuation starts within five minutes stop the next one, even after a new request', async () => {
    for (let i = 0; i < 3; i++) {
      const turnId = interrupted('r1', { autoContinue: { n: 1, of: 3, reason: 'restart', fromTurnId: `prior-${i}` } });
      getDb().prepare("UPDATE turns SET status = 'completed', started_at = ? WHERE turn_id = ?").run(now - 1_000, turnId);
    }
    const from = interrupted('r1');
    assert.deepEqual(reboot(), []);
    await advance(10_000);
    assert.deepEqual(continuations('r1'), []);
    assert.equal(getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(from)!.error, BACKEND_RESTARTED_ERROR);
  });

  test('a continuation outside the five minute window does not count', async () => {
    for (let i = 0; i < 3; i++) {
      const old = interrupted('r1', { autoContinue: { n: 1, of: 3, reason: 'connection', fromTurnId: `old-${i}` } });
      getDb().prepare("UPDATE turns SET status = 'completed', started_at = ? WHERE turn_id = ?").run(now - 300_001 - i, old);
    }
    interrupted('r1');
    reboot();
    await settle();
    assert.equal(continuations('r1').length, 1);
  });

  test('a turn the restart cut short long before this boot is not picked up', async () => {
    const from = interrupted('r1');
    recoverInterruptedTurns(now - FRESHNESS_MS - 1);
    assert.deepEqual(reboot(), []);
    await advance(10_000);
    assert.deepEqual(continuations('r1'), []);
    assert.equal(getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(from)!.error, BACKEND_RESTARTED_ERROR);
  });

  test('an archived thread or workspace, or a thread message or Agent Run wake turn, never continues', async () => {
    getDb().prepare("INSERT INTO trees (id, workspace_id, root_node_id, archived_at, created_at, last_active_at) VALUES ('archived', 'ws', 'r1', 1, 1, 1)").run();
    getDb().prepare("UPDATE nodes SET tree_id = 'archived' WHERE id = 'r1'").run();
    interrupted('r1');
    assert.deepEqual(reboot(), []);
    getDb().prepare('UPDATE trees SET archived_at = NULL').run();
    getDb().prepare('UPDATE workspaces SET archived_at = 1').run();
    interrupted('r1');
    assert.deepEqual(reboot(), []);
    getDb().prepare('UPDATE workspaces SET archived_at = NULL').run();
    interrupted('r1', { agentRunWake: { runId: 'run-1' } } as unknown as DurableMessageMetadata);
    assert.deepEqual(reboot(), []);
    interrupted('r1', { threadMessage: { fromNodeId: 'other' } } as unknown as DurableMessageMetadata);
    assert.deepEqual(reboot(), []);
    await advance(10_000);
    assert.deepEqual(continuations('r1'), []);
  });

  test('no session, a failed restore or a session replaced under the lock leaves the restart error intact', async () => {
    for (const ensureSession of [async () => null, async () => { throw new Error('Native resume failed'); }, async () => sessionFor('r1')]) {
      const from = interrupted('r1');
      assert.deepEqual(reboot({ ensureSession, isLiveSession: () => false }), [from]);
      await advance(0);
      assert.deepEqual(continuations('r1'), []);
      assert.equal(getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(from)!.error, BACKEND_RESTARTED_ERROR);
    }
  });

  test('a user turn winning the restore lock withdraws restart recovery', async () => {
    interrupted('r1');
    let release!: () => void;
    lockGate = new Promise((resolve) => { release = resolve; });
    reboot();
    await settle();
    lockGate = null;
    await userTurn('r1', { stop: 'end_turn' }, 'Never mind');
    release();
    await settle();
    assert.deepEqual(continuations('r1'), []);
  });

  test('two cloud workspaces restore only their own owner, session and transcript', async () => {
    const priorCloud = process.env.MICHI_CLOUD;
    process.env.MICHI_CLOUD = '1';
    try {
      getDb().prepare("UPDATE workspaces SET owner_user_id = 'alice' WHERE id = 'ws'").run();
      getDb().prepare("INSERT INTO workspaces (id,name,cwd,owner_user_id,created_at,updated_at) VALUES ('ws-b','Other',?,'bob',1,1)").run(tmpDir);
      seedChat('r2');
      getDb().prepare("UPDATE nodes SET workspace_id = 'ws-b' WHERE id = 'r2'").run();
      interrupted('r1', undefined, 'Alice request');
      interrupted('r2', undefined, 'Bob request');
      const restored: unknown[] = [];
      reboot({ ensureSession: async (input) => { restored.push(input); return sessionFor(input.nodeId); } });
      await settle();
      assert.deepEqual(restored, [
        { ownerUserId: 'alice', workspaceId: 'ws', nodeId: 'r1' },
        { ownerUserId: 'bob', workspaceId: 'ws-b', nodeId: 'r2' },
      ]);
      assert.equal(continuations('r1').length, 1);
      assert.equal(continuations('r2').length, 1);
      assert.match(continuations('r1')[0], /Alice request/);
      assert.doesNotMatch(continuations('r1')[0], /Bob request/);
      assert.match(continuations('r2')[0], /Bob request/);
      assert.doesNotMatch(continuations('r2')[0], /Alice request/);
    } finally {
      if (priorCloud === undefined) delete process.env.MICHI_CLOUD;
      else process.env.MICHI_CLOUD = priorCloud;
    }
  });

  test('without native resume the rebuilt session gets the history preamble and the continuation', async () => {
    const created: NewAgentSessionOptions[] = [];
    const runtime: AgentRuntime = {
      descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
      id: 'restart-preamble-test', label: 'Restart preamble test',
      capabilities: {
        modes: false, permissions: true, models: false, providerModels: false,
        reasoning: false, supportedReasoningLevels: [], apiKeys: false,
        warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false,
      },
      async warm() {},
      async newSession(options) {
        created.push(options);
        return { ...sessionFor(options.sessionId!), runtimeId: 'restart-preamble-test' };
      },
      async releaseSession() {},
      async shutdown() {},
    };
    registerRuntime(runtime);
    clearAllSessions();
    getDb().prepare("UPDATE nodes SET runtime_id = 'restart-preamble-test', acp_session_id = 'gone-native' WHERE id = 'r1'").run();
    const from = interrupted('r1');
    const manager = new ChatManager(undefined, tmpDir);
    try {
      assert.deepEqual(reboot({ ensureSession: (input) => manager.ensureParentSession(input) }), [from]);
      await settle();
      assert.equal(created.length, 1, 'a new session, not a native load');
      assert.equal(created[0].workspaceId, 'ws');
      assert.equal(created[0].ownerUserId, LOCAL_AGENT_OWNER_ID);
      const preamble = (created[0].mergeContexts ?? []).join('\n');
      assert.match(preamble, /Publish the migration/);
      assert.match(preamble, /Migration prepared\./);
      assert.equal(continuations('r1').length, 1);
      assert.match(continuations('r1')[0], /^\[auto-continue 1\/3 · backend restarted\]/);
    } finally {
      clearAllSessions();
    }
  });
});
