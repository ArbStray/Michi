import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import express from 'express';
import type { CommandRunListResponse, CommandRunSummary } from 'michi-shared';
import { setupCommandRunRoutes } from '../src/routes/commandRuns';
import { CommandRunHost } from '../src/services/commandRunHost';

class FakeCommand extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: Array<NodeJS.Signals | number | undefined> = [];
  kill(signal?: NodeJS.Signals | number) { this.signals.push(signal); return true; }
  exit() {
    this.emit('exit', null, 'SIGTERM');
    this.stdout.emit('close');
    this.stderr.emit('close');
  }
}

const runId = 'run-0123456789abcdef';
const start = { runId, command: 'echo hi', cwd: '/', clientId: 'w1' };

async function fixture(t: TestContext, hosted = false) {
  const children: FakeCommand[] = [];
  const host = new CommandRunHost({
    spawnCommand: () => { const child = new FakeCommand(); children.push(child); return child; },
    flushMs: 0, maxRunning: 1,
  });
  let phoneOn = false;
  const app = express();
  app.use(express.json());
  app.use('/api', setupCommandRunRoutes(host, { hosted, phoneAllowed: () => phoneOn }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { host.dispose(); server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/command-runs`;
  const call = (path = '', options: { method?: string; body?: unknown; phone?: boolean; signal?: AbortSignal } = {}) => fetch(base + path, {
    method: options.method ?? 'GET',
    signal: options.signal,
    headers: { 'content-type': 'application/json', ...(options.phone ? { 'x-michi-via': 'phone' } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return {
    host, children, call,
    setPhone(enabled: boolean) { phoneOn = enabled; if (!enabled) host.disconnectPhones(); },
  };
}

test('hosted and phone-off gates refuse all command actions while listing their unavailability', async t => {
  for (const hosted of [true, false]) {
    const f = await fixture(t, hosted);
    const options = { phone: true };
    const list = await f.call('', options);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    const body = await list.json() as CommandRunListResponse;
    assert.equal(body.available, false);
    assert.equal(body.reason, hosted ? 'hosted' : 'phone-off');
    assert.ok(body.message);
    assert.deepEqual(body.runs, []);
    for (const [path, method] of [['', 'POST'], [`/${runId}/stream?clientId=p1`, 'GET'], [`/${runId}/stop`, 'POST'], [`/${runId}?clientId=p1`, 'DELETE']]) {
      const refused = await f.call(path, { ...options, method, ...(method === 'POST' ? { body: start } : {}) });
      assert.equal(refused.status, 403);
      assert.equal(refused.headers.get('cache-control'), 'no-store');
      assert.equal((await refused.json() as { code: string }).code, hosted ? 'command_run_hosted' : 'command_run_phone_off');
    }
    assert.equal(f.children.length, 0);
  }
});

test('start, stream replay/live output, stop, rerun and clear share one command across callers', async t => {
  const f = await fixture(t);
  const created = await f.call('', { method: 'POST', body: start });
  assert.equal(created.status, 200);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const run = await created.json() as CommandRunSummary;
  assert.deepEqual(await (await f.call('', { method: 'POST', body: start })).json(), run);
  assert.equal(f.children.length, 1);
  assert.deepEqual((await (await f.call()).json() as CommandRunListResponse).runs, [run]);
  f.children[0].stdout.write('hi');
  const stream = await f.call(`/${runId}/stream?after=-1&clientId=w2`, { signal: AbortSignal.timeout(5000) });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('cache-control'), 'no-store');
  assert.equal(stream.headers.get('content-type'), 'text/event-stream');
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  const until = async (pattern: RegExp) => {
    while (!pattern.test(seen)) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false, `stream closed before ${pattern}: ${seen}`);
      seen += decoder.decode(chunk.value);
    }
  };
  await until(/event: reset\ndata: [^\n]*"data":"hi"/);
  assert.match(seen, /: connected/);
  f.children[0].stderr.write('!');
  await until(/event: data\ndata: \{"type":"data","seq":3,"data":"!"\}/);
  const stopped = await f.call(`/${runId}/stop`, { method: 'POST', body: { clientId: 'w1' } });
  assert.deepEqual(await stopped.json(), { ok: true });
  assert.deepEqual(f.children[0].signals, ['SIGTERM']);
  f.children[0].exit();
  await until(/event: end\ndata: [^\n]*"state":"stopped"/);
  const replay = await f.call(`/${runId}/stream?after=2&instance=${run.instance}&clientId=w3`, { signal: AbortSignal.timeout(5000) });
  const replayReader = replay.body!.getReader();
  let replayText = '';
  while (!replayText.includes('event: end')) {
    const chunk = await replayReader.read();
    assert.equal(chunk.done, false);
    replayText += decoder.decode(chunk.value);
  }
  assert.match(replayText, /event: data\ndata: \{"type":"data","seq":3,"data":"!"\}/);
  await replayReader.cancel();
  const rerun = await (await f.call('', { method: 'POST', body: start })).json() as CommandRunSummary;
  assert.notEqual(rerun.instance, run.instance);
  await until(/event: reset\ndata: [^\n]*"seq":0,"data":""/);
  const cleared = await f.call(`/${runId}?clientId=w1`, { method: 'DELETE' });
  assert.deepEqual(await cleared.json(), { ok: true });
  await until(/event: closed\ndata: \{"type":"closed","reason":"closed"\}/);
  assert.equal((await reader.read()).done, true);
  assert.deepEqual(f.children[1].signals, ['SIGKILL']);
  assert.equal(f.host.get(runId), null);
});

test('turning Terminal off disconnects phone subscribers without stopping the command', async t => {
  const f = await fixture(t);
  f.setPhone(true);
  assert.equal((await f.call('', { method: 'POST', body: start, phone: true })).status, 200);
  const stream = await f.call(`/${runId}/stream?clientId=p1`, { phone: true, signal: AbortSignal.timeout(5000) });
  const text = stream.text();
  f.setPhone(false);
  assert.match(await text, /event: closed\ndata: \{"type":"closed","reason":"phone-off"\}/);
  assert.deepEqual(f.children[0].signals, []);
  assert.equal(f.host.get(runId)?.state, 'running');
});

test('an HTTP stream disconnect leaves the command running', async t => {
  const f = await fixture(t);
  await f.call('', { method: 'POST', body: start });
  const stream = await f.call(`/${runId}/stream?clientId=w1`);
  await stream.body!.cancel();
  assert.equal(f.host.get(runId)?.state, 'running');
  assert.deepEqual(f.children[0].signals, []);
});

test('invalid inputs return 400, unknown runs return 404, and running limits return 429', async t => {
  const f = await fixture(t);
  for (const invalid of [
    { runId: 'bad' }, { command: '' }, { command: null }, { command: 12 }, { command: 'x'.repeat(65537) },
    { clientId: 'not allowed' }, { clientId: '' }, { clientId: ['w1'] },
  ]) {
    const response = await f.call('', { method: 'POST', body: { ...start, ...invalid } });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, 'command_run_invalid');
  }
  for (const [path, method, body] of [
    [`/bad/stream?clientId=w1`, 'GET', undefined],
    [`/bad/stop`, 'POST', { clientId: 'w1' }],
    [`/${runId}/stream`, 'GET', undefined],
    [`/${runId}`, 'DELETE', undefined],
  ] as const) {
    assert.equal((await f.call(path, { method, body })).status, 400);
  }
  for (const [path, method] of [[`/${runId}/stream?clientId=w1`, 'GET'], [`/${runId}/stop`, 'POST']]) {
    const response = await f.call(path, { method, ...(method === 'POST' ? { body: { clientId: 'w1' } } : {}) });
    assert.equal(response.status, 404);
    assert.equal((await response.json() as { code: string }).code, 'command_run_not_found');
  }
  assert.deepEqual(await (await f.call(`/${runId}?clientId=w1`, { method: 'DELETE' })).json(), { ok: true });
  await f.call('', { method: 'POST', body: start });
  const limited = await f.call('', { method: 'POST', body: { ...start, runId: 'run-fedcba9876543210' } });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json() as { code: string }).code, 'command_run_limit');
});
