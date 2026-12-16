import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { interactiveOwner, type RuntimeSessionOwner } from '../src/contract/types';
import { PendingSessionAcquisitions } from '../src/core/sessionAcquisition';
import {
  ProcessRetirement, SessionLifecycleOwner, sessionIdleTimeout, type NativeIdleState, type SessionReleaseReason,
} from '../src/core/sessionLifecycle';
import { stopProcessTree } from '../src/core/processTree';

const headless: RuntimeSessionOwner = { mode: 'headless', key: 'attempt-1', runId: 'run-1' } as RuntimeSessionOwner;

function owner(options: { processCap?: number; idleTimeoutMs?: number } = {}) {
  const turns = { active: new Set<string>(), owning: new Set<string>(), selfTurn: new Set<string>() };
  const sessions = new Map<string, { owner: RuntimeSessionOwner; idle: NativeIdleState }>();
  const disposed: Array<[string, SessionReleaseReason]> = [];
  const acquisitions = new PendingSessionAcquisitions<unknown>();
  const lifecycle = new SessionLifecycleOwner({
    topology: 'per-session', nativeResume: true, ...options,
    turns: () => ({
      isActive: (id) => turns.active.has(id),
      isOwnerTurnActive: (id) => turns.owning.has(id),
      hasPendingSelfTurn: (id) => turns.selfTurn.has(id),
    }),
    owner: (id) => sessions.get(id)?.owner,
    acquisitions,
    nativeIdle: (id) => sessions.get(id)!.idle,
    dispose: async (id, reason) => { disposed.push([id, reason]); sessions.delete(id); },
  });
  return { lifecycle, turns, sessions, disposed, acquisitions };
}

test('idle timeout follows native resume: two minutes, or thirty when the next message must replay', () => {
  assert.equal(sessionIdleTimeout(true), 120_000);
  assert.equal(sessionIdleTimeout(false), 1_800_000);
  assert.equal(owner().lifecycle.idleTimeoutMs, 120_000);
  assert.equal(owner({ idleTimeoutMs: 3_600_000 }).lifecycle.idleTimeoutMs, 3_600_000, 'the host setting wins');
});

test('idle release never takes a chat whose foreground, durable owner or self turn is active', () => {
  const { lifecycle, turns, sessions } = owner();
  sessions.set('chat', { owner: interactiveOwner('chat'), idle: { since: 0 } });
  const now = 10 * 60_000;
  assert.deepEqual(lifecycle.idleRelease('chat', now), { action: 'release' });
  for (const set of [turns.active, turns.owning, turns.selfTurn]) {
    set.add('chat');
    assert.deepEqual(lifecycle.idleRelease('chat', now), { action: 'keep', reason: 'owner_turn' });
    set.delete('chat');
  }
  assert.deepEqual(lifecycle.idleRelease('chat', 60_000), { action: 'keep', reason: 'recent' });
  sessions.set('run', { owner: headless, idle: { since: 0 } });
  assert.deepEqual(lifecycle.idleRelease('run', now), { action: 'keep', reason: 'not_chat' });
  assert.deepEqual(lifecycle.idleRelease('missing', now), { action: 'keep', reason: 'unknown_session' });
  sessions.set('busy', { owner: interactiveOwner('busy'), idle: { blocker: 'busy' } });
  assert.deepEqual(lifecycle.idleRelease('busy', now), { action: 'keep', reason: 'busy' });
  assert.deepEqual(owner({ idleTimeoutMs: 0 }).lifecycle.idleRelease('chat', now), { action: 'keep', reason: 'disabled' });
});

test('an idle_timeout release asks again behind the barrier; a manual one refuses a stale owner', async () => {
  const { lifecycle, turns, sessions, disposed } = owner();
  sessions.set('chat', { owner: interactiveOwner('chat'), idle: { since: 0 } });
  turns.owning.add('chat');
  await lifecycle.release('chat', interactiveOwner('chat'), 'idle_timeout');
  assert.deepEqual(disposed, [], 'a turn that began after the verdict keeps the session');
  await assert.rejects(lifecycle.release('chat', headless, 'manual_shutdown'), { code: 'SESSION_OWNER_MISMATCH' });
  turns.owning.delete('chat');
  await lifecycle.release('chat', interactiveOwner('chat'), 'idle_timeout');
  assert.deepEqual(disposed, [['chat', 'idle_timeout']]);
});

test('admission evicts until under the cap, throws the adapter error at it, and concurrent callers never overshoot', async () => {
  const { lifecycle } = owner({ processCap: 2 });
  let live = 2;
  let spare = 1;
  const evict = async () => { await Promise.resolve(); if (!spare) return false; spare -= 1; live -= 1; return true; };
  const capError = () => new Error('cap reached');
  const results = await Promise.allSettled([1, 2, 3].map(() => lifecycle.admit(() => live, evict, capError, () => { live += 1; })));
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'rejected']);
  assert.equal(live, 2, 'one eviction admits exactly one process');
  await assert.rejects(lifecycle.admit(() => live, null, capError, () => {}), /cap reached/);
});

test('shutdown cancels upkeep, waits for a running job, and runs every phase when one fails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { lifecycle } = owner();
  const ticks: number[] = [];
  let finishJob!: () => void;
  lifecycle.every(1_000, () => { ticks.push(Date.now()); if (ticks.length === 2) return new Promise<void>((resolve) => { finishJob = resolve; }); });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1_000);
  await settle();
  t.mock.timers.tick(1_000);
  await settle();
  assert.deepEqual(ticks, [1_000, 2_000], 'each run schedules the next');
  const order: string[] = [];
  const phases = [
    () => { order.push('starts'); throw new Error('start stop failed'); },
    () => { order.push('sessions'); },
    async () => { order.push('daemon'); },
  ];
  const done = lifecycle.shutdown(...phases);
  assert.equal(lifecycle.shutdown(...phases), done, 'one shutdown at a time');
  await Promise.resolve();
  assert.deepEqual(order, [], 'phases wait for the running upkeep');
  finishJob();
  await assert.rejects(done, /start stop failed/);
  assert.deepEqual(order, ['starts', 'sessions', 'daemon']);
  t.mock.timers.tick(10_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(ticks, [1_000, 2_000], 'no upkeep after shutdown');
  await assert.rejects(lifecycle.shutdown(...phases), /start stop failed/);
  assert.deepEqual(order, ['starts', 'sessions', 'daemon', 'starts', 'sessions', 'daemon'], 'a failed shutdown may be retried');
  assert.equal(lifecycle.idleRelease('chat', Infinity).action, 'keep');
});

test('a retirement is single-flight and a failed one is retried by the next caller', async () => {
  const retirement = new ProcessRetirement();
  let stops = 0;
  const failing = () => { stops += 1; return Promise.reject(new Error('exit unconfirmed')); };
  const first = retirement.run(failing);
  assert.equal(retirement.run(failing), first, 'published before the stop begins');
  await assert.rejects(first, /exit unconfirmed/);
  await Promise.resolve();
  assert.equal(retirement.pending, null);
  await retirement.run(async () => { stops += 1; });
  assert.equal(stops, 2);
});

test('stopProcessTree kills the whole tree after a clean exit, and fails closed when no exit is seen', async () => {
  const signals: Array<[number, string]> = [];
  const kill = ((pid: number, signal?: NodeJS.Signals | number) => { signals.push([pid, String(signal)]); }) as any;
  const child = Object.assign(new EventEmitter(), { pid: 4242, kill: () => true }) as any;
  const exited = new Promise<void>((resolve) => child.once('exit', resolve));
  setImmediate(() => child.emit('exit', 0));
  await stopProcessTree(child, exited, { softSignal: 'SIGTERM', softTimeoutMs: 1_000, killTimeoutMs: 1_000, unconfirmedMessage: 'x' }, kill);
  assert.deepEqual(signals, [[4242, 'SIGTERM'], [4242, 'SIGKILL']], 'descendants are killed even when the parent exited');
  signals.length = 0;
  await assert.rejects(stopProcessTree(child, new Promise(() => {}),
    { softSignal: 'SIGINT', softTimeoutMs: 5, killTimeoutMs: 5, unconfirmedMessage: 'exit could not be confirmed' }, kill),
  /exit could not be confirmed/);
  assert.deepEqual(signals, [[4242, 'SIGINT'], [4242, 'SIGKILL']]);
});
