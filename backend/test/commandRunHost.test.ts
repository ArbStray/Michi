import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { COMMAND_RUN_MAX_COMMAND_CHARS, type CommandRunStreamEvent } from 'michi-shared';
import { CommandRunError, CommandRunHost, type CommandRunHostOptions, type SpawnCommand } from '../src/services/commandRunHost';

class FakeCommand extends EventEmitter {
  pid: number | undefined;
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: Array<NodeJS.Signals | number | undefined> = [];
  kill(signal?: NodeJS.Signals | number) { this.signals.push(signal); return true; }
  exit(code: number | null = 0, signal: NodeJS.Signals | null = null) {
    this.emit('exit', code, signal);
    this.stdout.emit('close');
    this.stderr.emit('close');
  }
}

const id = (n = 1) => `run-${n.toString(16).padStart(16, '0')}`;
const request = (n = 1) => ({ runId: id(n), command: 'echo hello', cwd: '/definitely/not/here', clientId: 'w1' });
const pause = (ms = 5) => new Promise<void>(resolve => setTimeout(resolve, ms));

function harness(options: CommandRunHostOptions = {}) {
  const children: FakeCommand[] = [];
  const spawns: Array<Parameters<SpawnCommand>> = [];
  let now = 1000;
  const host = new CommandRunHost({
    spawnCommand: (...args) => { spawns.push(args); const child = new FakeCommand(); children.push(child); return child; },
    shell: '/bin/sh', flushMs: 0, now: () => now,
    env: { PATH: '/bin', SHELL: '/bin/sh', MICHI_REMOTE_TOKEN: 'secret', MICHI_OTHER_TOKEN: 'secret2', MICHI_DATA_DIR: '/data', ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production' },
    ...options,
  });
  const subscriber = (clientId = 'w1', phone = false) => {
    const events: CommandRunStreamEvent[] = [];
    const sub = {
      clientId, phone, events, closed: false,
      send: (event: CommandRunStreamEvent) => { if (sub.closed) return false; events.push(event); return true; },
      close: () => { sub.closed = true; },
    };
    return sub;
  };
  return { host, children, spawns, subscriber, advance: (ms: number) => { now += ms; } };
}

test('starts a non-interactive login shell with a safe environment; duplicate starts do nothing', async t => {
  const { host, children, spawns, subscriber } = harness();
  t.after(() => host.dispose());
  const run = host.start(request());
  assert.deepEqual(host.start({ ...request(), command: 'different command' }), run);
  assert.equal(children.length, 1);
  assert.equal(spawns[0][0], '/bin/sh');
  assert.deepEqual(spawns[0][1], process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-Command', 'echo hello'] : ['-lc', 'echo hello']);
  assert.equal(spawns[0][2].cwd, os.homedir());
  assert.equal(spawns[0][2].detached, process.platform !== 'win32');
  assert.deepEqual(spawns[0][2].stdio, ['ignore', 'pipe', 'pipe']);
  assert.deepEqual(spawns[0][2].env, { PATH: '/bin', SHELL: '/bin/sh', MICHI_DATA_DIR: '/data', TERM: 'xterm-256color', COLORTERM: 'truecolor' });
  const sub = subscriber();
  host.attach(id(), sub, -1);
  assert.deepEqual(sub.events[0], { type: 'reset', seq: 0, data: '', run });
  const euro = Buffer.from('€');
  children[0].stdout.write(euro.subarray(0, 1));
  children[0].stderr.write('err');
  children[0].stdout.write(euro.subarray(1));
  await pause();
  assert.deepEqual(sub.events.slice(1), [{ type: 'data', seq: 4, data: 'err€' }]);
  assert.equal(host.get(id())?.state, 'running');
});

test('replays missed output, resets expired or invalid cursors, and counts dropped UTF-16 characters', t => {
  const { host, children, subscriber } = harness({ replayChars: 5 });
  t.after(() => host.dispose());
  const run = host.start(request());
  children[0].stdout.write('abc😀def');
  assert.equal(host.get(id())?.droppedChars, 3);
  const sub = subscriber();
  host.attach(id(), sub, 5, run.instance);
  assert.deepEqual(sub.events, [{ type: 'data', seq: 8, data: 'def' }]);
  for (const [after, instance] of [[2, run.instance], [9, run.instance], [-1, run.instance], [8, 'old']] as const) {
    const late = subscriber();
    host.attach(id(), late, after, instance);
    assert.deepEqual(late.events[0], { type: 'reset', seq: 8, data: '😀def', run: host.get(id()) });
  }
});

test('reruns replace the instance and output for every subscriber; stale output is ignored', t => {
  const { host, children, subscriber, advance } = harness();
  t.after(() => host.dispose());
  const first = host.start(request());
  const sub = subscriber();
  const detach = host.attach(id(), sub, -1);
  children[0].stdout.write('old');
  children[0].exit(3);
  assert.deepEqual(sub.events.at(-1), { type: 'end', seq: 3, run: host.get(id()) });
  const ended = subscriber();
  host.attach(id(), ended, -1);
  assert.deepEqual(ended.events.map(event => event.type), ['reset', 'end']);
  advance(10);
  const second = host.start(request());
  assert.notEqual(first.instance, second.instance);
  assert.equal(second.state, 'running');
  assert.equal(second.exitCode, undefined);
  assert.deepEqual(sub.events.at(-1), { type: 'reset', seq: 0, data: '', run: second });
  children[0].emit('error', new Error('late error'));
  children[0].stdout.emit('data', Buffer.from('late'));
  detach();
  const count = sub.events.length;
  children[1].stdout.write('new');
  children[1].exit();
  assert.equal(sub.events.length, count);
  assert.deepEqual(ended.events.at(-2), { type: 'data', seq: 3, data: 'new' });
});

test('waits for late pipe data, maps signals and bounds the wait for inherited open pipes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { host, children, subscriber } = harness();
  t.after(() => host.dispose());
  host.start(request());
  const sub = subscriber();
  host.attach(id(), sub, -1);
  children[0].emit('exit', null, 'SIGTERM');
  t.mock.timers.tick(199);
  assert.equal(host.get(id())?.state, 'running');
  children[0].stdout.write('late');
  t.mock.timers.tick(1);
  assert.equal(host.get(id())?.exitCode, 128 + os.constants.signals.SIGTERM);
  assert.equal(host.get(id())?.state, 'exited');
  assert.deepEqual(sub.events.at(-2), { type: 'data', seq: 4, data: 'late' });
  assert.equal(sub.events.at(-1)?.type, 'end');
});

test('pipe closure ends promptly after exit and flushes incomplete UTF-8', t => {
  const { host, children, subscriber } = harness();
  t.after(() => host.dispose());
  host.start(request());
  const sub = subscriber();
  host.attach(id(), sub, -1);
  children[0].stdout.write(Buffer.from([0xe2]));
  children[0].exit(7);
  assert.equal(host.get(id())?.exitCode, 7);
  assert.deepEqual(sub.events.at(-2), { type: 'data', seq: 1, data: '�' });
  const caughtUp = subscriber();
  host.attach(id(), caughtUp, 1, host.get(id())!.instance);
  assert.deepEqual(caughtUp.events, [{ type: 'end', seq: 1, run: host.get(id()) }]);
});

test('stop signals the group, escalates after grace even if the shell exits, and reports stopped', { skip: process.platform === 'win32' }, t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const kills: Array<[number, string | number | undefined]> = [];
  t.mock.method(process, 'kill', (pid: number, signal?: string | number) => { kills.push([pid, signal]); return true; });
  const { host, children } = harness({ stopGraceMs: 30 });
  t.after(() => host.dispose());
  host.start(request());
  children[0].pid = 123456789;
  host.stop(id());
  host.stop(id());
  assert.deepEqual(kills, [[-123456789, 'SIGTERM']]);
  children[0].exit(null, 'SIGTERM');
  assert.equal(host.get(id())?.state, 'stopped');
  assert.equal(host.get(id())?.exitCode, 143);
  host.start(request());
  t.mock.timers.tick(30);
  assert.deepEqual(kills, [[-123456789, 'SIGTERM'], [-123456789, 'SIGKILL']]);
  assert.equal(host.get(id())?.state, 'running');
});

test('stop falls back to child.kill and escalates an unresponsive child', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
  const { host, children } = harness({ stopGraceMs: 30 });
  t.after(() => host.dispose());
  host.start(request());
  children[0].pid = 123456789;
  host.stop(id());
  t.mock.timers.tick(30);
  assert.deepEqual(children[0].signals, ['SIGTERM', 'SIGKILL']);
  children[0].exit(null, 'SIGKILL');
  assert.equal(host.get(id())?.state, 'stopped');
  assert.equal(host.get(id())?.exitCode, 137);
});

test('detach and phone-off leave commands running; clear kills and closes all remaining subscribers', t => {
  const { host, children, subscriber } = harness();
  t.after(() => host.dispose());
  host.start(request());
  const detached = subscriber('detached');
  host.attach(id(), detached, -1)();
  const desk = subscriber('desk');
  const phone = subscriber('phone', true);
  host.attach(id(), desk, -1);
  host.attach(id(), phone, -1);
  host.disconnectPhones();
  assert.equal(phone.closed, true);
  assert.deepEqual(phone.events.at(-1), { type: 'closed', reason: 'phone-off' });
  assert.equal(desk.closed, false);
  assert.deepEqual(children[0].signals, []);
  assert.equal(host.get(id())?.state, 'running');
  host.clear(id());
  assert.deepEqual(children[0].signals, ['SIGKILL']);
  assert.equal(desk.closed, true);
  assert.deepEqual(desk.events.at(-1), { type: 'closed', reason: 'closed' });
  assert.equal(host.get(id()), null);
  children[0].exit();
  host.clear(id());
});

test('validates ids and commands before spawning, and limits only running commands', t => {
  const { host, children } = harness({ maxRunning: 1 });
  t.after(() => host.dispose());
  for (const invalid of [{ runId: 'bad' }, { command: '' }, { command: ' \n' }, { command: null }, { command: 'x'.repeat(COMMAND_RUN_MAX_COMMAND_CHARS + 1) }]) {
    assert.throws(() => host.start({ ...request(), ...invalid }), (e: unknown) =>
      e instanceof CommandRunError && e.code === 'command_run_invalid' && e.status === 400);
  }
  host.start(request());
  assert.throws(() => host.start(request(2)), (e: unknown) =>
    e instanceof CommandRunError && e.code === 'command_run_limit' && e.status === 429);
  children[0].exit();
  host.start(request(2));
  assert.equal(children.length, 2);
  assert.throws(() => host.stop(id(3)), (e: unknown) => e instanceof CommandRunError && e.status === 404);
});

test('retention evicts by ended age and count, never by time running or attached status', t => {
  const { host, children, advance, subscriber } = harness({ endedRetentionMs: 100, maxEnded: 1 });
  t.after(() => host.dispose());
  host.start(request());
  host.start(request(2));
  host.start(request(3));
  const sub = subscriber();
  host.attach(id(), sub, -1);
  children[0].exit();
  advance(1);
  children[1].exit();
  assert.equal(host.get(id()), null);
  assert.equal(sub.closed, true);
  assert.equal(host.list().length, 2);
  advance(99);
  host.sweep();
  assert.ok(host.get(id(2)));
  advance(1);
  host.sweep();
  assert.deepEqual(host.list().map(run => run.runId), [id(3)]);
  advance(1_000_000);
  host.sweep();
  assert.equal(host.get(id(3))?.state, 'running');
});

test('spawn errors, including synchronous failures, append a message and exit 127', t => {
  const { host, children, subscriber } = harness();
  t.after(() => host.dispose());
  host.start(request());
  const sub = subscriber();
  host.attach(id(), sub, -1);
  children[0].emit('error', new Error('spawn /missing ENOENT'));
  assert.equal(host.get(id())?.exitCode, 127);
  assert.equal(host.get(id())?.state, 'exited');
  assert.deepEqual(sub.events.at(-2), { type: 'data', seq: 22, data: 'spawn /missing ENOENT\n' });
  const failed = new CommandRunHost({ spawnCommand: () => { throw new Error('EACCES'); } });
  t.after(() => failed.dispose());
  assert.equal(failed.start(request()).exitCode, 127);
});

test('list orders newest first, and dispose kills every running command', t => {
  const { host, children } = harness();
  t.after(() => host.dispose());
  host.start(request());
  host.start(request(2));
  assert.deepEqual(host.list().map(run => run.runId), [id(2), id()]);
  host.dispose();
  assert.deepEqual(children.map(child => child.signals), [['SIGKILL'], ['SIGKILL']]);
  assert.deepEqual(host.list(), []);
});

async function until(predicate: () => boolean, timeout = 3000) {
  const start = Date.now();
  while (!predicate() && Date.now() - start < timeout) await pause(10);
  assert.ok(predicate(), 'condition did not become true');
}

test('real /bin/sh preserves stdout and stderr and exits with the command code', { skip: process.platform === 'win32' }, async t => {
  const host = new CommandRunHost({ shell: '/bin/sh' });
  t.after(() => host.dispose());
  host.start({ ...request(), cwd: '/tmp', command: "printf 'a\\nb'; printf 'c' >&2; exit 3" });
  await until(() => host.get(id())?.state === 'exited');
  const events: CommandRunStreamEvent[] = [];
  host.attach(id(), { clientId: 'w', phone: false, send: event => { events.push(event); return true; }, close() {} }, -1);
  const reset = events[0];
  assert.equal(reset.type, 'reset');
  if (reset.type === 'reset') {
    assert.ok(reset.data.includes('a\nb'));
    assert.ok(reset.data.includes('c'));
    assert.equal(reset.data.length, 4);
    assert.equal(reset.run.exitCode, 3);
  }
  assert.equal(events[1].type, 'end');
});

test('real stop kills a nested shell and its sleep child promptly', { skip: process.platform !== 'linux' }, async t => {
  const host = new CommandRunHost({ shell: '/bin/sh', stopGraceMs: 50 });
  t.after(() => host.dispose());
  // Print the actual sleep PID without changing the process group or wait.
  host.start({ ...request(), cwd: '/tmp', command: "sh -c 'sleep 30 & echo $!; wait'" });
  let output = '';
  host.attach(id(), { clientId: 'w', phone: false, send: event => {
    if (event.type === 'reset' || event.type === 'data') output += event.data;
    return true;
  }, close() {} }, -1);
  await until(() => /\d+\n/.test(output));
  const pid = Number(output.trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const before = Date.now();
  host.stop(id());
  await until(() => host.get(id())?.state === 'stopped');
  assert.ok(Date.now() - before < 2000);
  // A dead orphan may remain a zombie until the container's init reaps it.
  const alive = () => {
    try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  };
  await until(() => !alive());
});
