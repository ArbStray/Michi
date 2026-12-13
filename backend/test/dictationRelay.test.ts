import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants, createServer, type ServerHttp2Session, type ServerHttp2Stream, type IncomingHttpHeaders } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { DICTATION_CHUNK_MAX_BYTES, DICTATION_MAX_SECONDS, DICTATION_SAMPLE_RATE } from 'michi-shared';
import { readDictationCredential } from '../src/agents/kiro/kiroAuth';
import { setupDictationRoutes } from '../src/routes/dictation';
import { DictationSessions } from '../src/services/dictation/dictationSessions';
import { KrsVoice } from '../src/services/dictation/krsVoice';
import { log } from '../src/services/logger';

const token = 'fixture-dictation-bearer';
const arn = 'arn:aws:codewhisperer:eu-central-1:123456789012:profile/abcdefgh1234';

const signedIn: typeof readDictationCredential = open => {
  open?.(token, arn, 'eu-central-1');
  return undefined;
};

async function fixture(
  t: TestContext,
  handle: (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => void,
  credentials = signedIn,
) {
  const servers = new Set<ServerHttp2Session>();
  const upstream = createServer();
  upstream.on('session', session => { servers.add(session); session.on('close', () => servers.delete(session)); });
  let requests = 0;
  upstream.on('stream', (stream, headers) => { requests++; handle(stream, headers); });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const origin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const sessions = new DictationSessions(new KrsVoice({ origin }), credentials);
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', setupDictationRoutes(sessions));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/dictation`;
  const logs = ['info', 'warn', 'error', 'debug', 'errorNow', 'acpStderr'].map(level => t.mock.method(log, level as keyof typeof log, () => {}));
  t.after(() => {
    for (const session of servers) session.destroy();
    upstream.close();
    server.closeAllConnections();
    server.close();
    for (const spy of logs) assert.ok(!JSON.stringify(spy.mock.calls.map(call => call.arguments)).includes(token));
  });
  const request = async (path: string, method: string, status: number, body?: unknown) => {
    const res = await fetch(url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(res.status, status);
    assert.ok(!JSON.stringify([...res.headers]).includes(token));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res;
  };
  const json = async (path: string, method: string, status: number, body?: unknown) => {
    const text = await (await request(path, method, status, body)).text();
    assert.ok(!text.includes(token));
    return text ? JSON.parse(text) : undefined;
  };
  const events = async function*(id: string) {
    const res = await request(`/${id}/stream`, 'GET', 200);
    assert.equal(res.headers.get('content-type')?.split(';')[0], 'text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { assert.equal(pending, ''); return; }
      pending += decoder.decode(value, { stream: true });
      let separator;
      while ((separator = pending.indexOf('\n\n')) >= 0) {
        const frame = pending.slice(0, separator);
        pending = pending.slice(separator + 2);
        assert.ok(!frame.includes(token));
        assert.ok(frame.startsWith('data: '));
        yield JSON.parse(frame.slice(6));
      }
    }
  };
  return { json, events, start: async (body?: unknown) => String((await json('', 'POST', 200, body)).id), requests: () => requests };
}

test('relays ordered PCM and live partials, then drains finals before done', async t => {
  const bytes: Buffer[] = [];
  const f = await fixture(t, (stream, headers) => {
    for (const [name, value] of Object.entries({ ':method': 'POST', ':path': '/voice/transcribe', authorization: `Bearer ${token}`,
      'user-agent': 'kiro', 'x-amzn-kiro-profile-arn': arn, 'content-type': 'audio/pcm', 'media-encoding': 'pcm',
      'sample-rate': '16000', 'enable-partials': 'true',
      // Automatic by default: Transcribe identifies among five languages, segment by segment.
      'language-options': 'zh-CN,en-US,ja-JP,ko-KR,es-US', 'language-identification': 'MULTIPLE' })) assert.equal(headers[name], value);
    assert.equal(headers['language-code'], undefined);
    stream.respond({ ':status': 200, 'content-type': 'application/x-ndjson' });
    stream.on('data', (chunk: Buffer) => {
      bytes.push(chunk);
      if (bytes.length === 1) stream.write('\n{"type":"other"}\n' + 'x'.repeat(66_000) + '\n{"type":"partial","resultId":"a","text":"test"}\n');
    });
    stream.on('end', () => stream.end('{"type":"final","resultId":"a","text":"test。"}\n{"type":"final","resultId":"b","text":"中文。"}'));
  });
  assert.deepEqual(await f.json('/status', 'GET', 200), { available: true });
  assert.equal(f.requests(), 0);
  const id = await f.start();
  const events = f.events(id);
  const first = events.next();
  const audio = (seq: number, pcm: string, status: number) => f.json(`/${id}/audio`, 'POST', status, { seq, pcm });
  await audio(1, 'AQI=', 409);
  for (const pcm of ['AA==', '?AAA', Buffer.alloc(DICTATION_CHUNK_MAX_BYTES + 2).toString('base64')]) await audio(0, pcm, 400);
  await f.json(`/${randomUUID()}/end`, 'POST', 404);
  await f.json('/invalid/end', 'POST', 400);
  await audio(0, 'AQI=', 204);
  assert.deepEqual((await first).value, { type: 'partial', resultId: 'a', text: 'test' });
  await audio(1, 'AwQ=', 204);
  await f.json(`/${id}/end`, 'POST', 204);
  assert.deepEqual((await events.next()).value, { type: 'final', resultId: 'a', text: 'test.' });
  assert.deepEqual((await events.next()).value, { type: 'final', resultId: 'b', text: '中文。' });
  assert.deepEqual((await events.next()).value, { type: 'done' });
  assert.equal((await events.next()).done, true);
  assert.deepEqual(Buffer.concat(bytes), Buffer.from([1, 2, 3, 4]));
  await f.json(`/${id}/end`, 'POST', 404);
});

for (const [status, message, code] of [
  [403, `Voice Mode is not enabled ${token}`, 'not_enabled'], [403, token, 'sign_in'], [401, token, 'sign_in'],
  [403, token.repeat(66_000), 'sign_in'], [402, token, 'busy'], [429, token, 'busy'],
  [500, token, 'connection_lost'], [0, '', 'connection_lost'],
] as const) {
  test(`maps KRS ${status || 'reset'} to ${code} (${message.length} bytes of message)`, async t => {
    const f = await fixture(t, stream => {
      if (!status) { stream.close(constants.NGHTTP2_CANCEL); return; }
      stream.respond({ ':status': status });
      stream.end(JSON.stringify({ message }));
    });
    const id = await f.start();
    const events = f.events(id);
    assert.deepEqual((await events.next()).value, { type: 'error', code });
    assert.equal((await events.next()).done, true);
    if (code === 'not_enabled') {
      assert.deepEqual(await f.json('/status', 'GET', 200), { available: false, code });
      assert.equal((await f.json('', 'POST', 403)).code, code);
      const expires = Date.now() + 600_000;
      t.mock.method(Date, 'now', () => expires);
      assert.deepEqual(await f.json('/status', 'GET', 200), { available: true });
    }
    assert.equal(f.requests(), 1);
  });
}

test('expired store token prevents any upstream request', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'expired-dictation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'data.sqlite3');
  const store = new DatabaseSync(path);
  store.exec('CREATE TABLE auth_kv(key TEXT, value TEXT); CREATE TABLE state(key TEXT, value TEXT)');
  store.prepare('INSERT INTO auth_kv VALUES (?, ?)').run('kirocli:odic:token', JSON.stringify({ access_token: token, expires_at: new Date(0).toISOString() }));
  store.prepare('INSERT INTO state VALUES (?, ?)').run('api.codewhisperer.profile', JSON.stringify({ arn }));
  store.close();
  const f = await fixture(t, () => assert.fail('unexpected upstream request'), open => readDictationCredential(open, [path]));
  assert.deepEqual(await f.json('/status', 'GET', 200), { available: false, code: 'sign_in' });
  assert.equal((await f.json('', 'POST', 401)).code, 'sign_in');
  assert.equal(f.requests(), 0);
});

test('the audio limit ends the request and delivers too_long without forwarding more audio', async t => {
  let received = 0;
  let drained!: () => void;
  const ended = new Promise<void>(resolve => { drained = resolve; });
  const f = await fixture(t, stream => {
    stream.respond({ ':status': 200 });
    stream.on('data', data => { received += data.length; });
    stream.on('end', () => {
      stream.end('{"type":"final","resultId":"last","text":"最后一句。","isPartial":false}\n');
      drained();
    });
  });
  const id = await f.start();
  const events = f.events(id);
  const last = events.next();
  const limit = DICTATION_SAMPLE_RATE * 2 * DICTATION_MAX_SECONDS;
  let seq = 0;
  for (let offset = 0; offset < limit; offset += DICTATION_CHUNK_MAX_BYTES) {
    const pcm = Buffer.alloc(Math.min(DICTATION_CHUNK_MAX_BYTES, limit - offset)).toString('base64');
    await f.json(`/${id}/audio`, 'POST', 204, { seq: seq++, pcm });
  }
  assert.equal((await f.json(`/${id}/audio`, 'POST', 400, { seq, pcm: 'AAA=' })).code, 'too_long');
  // The utterance in flight at the limit still arrives before too_long.
  assert.deepEqual((await last).value, { type: 'final', resultId: 'last', text: '最后一句。' });
  assert.deepEqual((await events.next()).value, { type: 'error', code: 'too_long' });
  assert.equal((await events.next()).done, true);
  await ended;
  assert.equal(received, limit);
});

test('replacement and DELETE close the subscriber and abort its KRS request', async t => {
  const closed: Promise<unknown>[] = [];
  const f = await fixture(t, stream => {
    closed.push(once(stream, 'close'));
    stream.respond({ ':status': 200 });
    stream.write('{"type":"partial","resultId":"a","text":"hello"}\n');
  });
  const id = await f.start();
  const events = f.events(id);
  assert.equal((await events.next()).value.type, 'partial');
  const next = await f.start();
  assert.equal((await events.next()).done, true);
  await closed[0];
  await f.json(`/${id}/end`, 'POST', 404);
  const replacement = f.events(next);
  assert.equal((await replacement.next()).value.type, 'partial');
  await f.json(`/${next}`, 'DELETE', 204);
  assert.equal((await replacement.next()).done, true);
  await closed[1];
});

test('audio renews idle time, and only the disconnected subscriber starts a grace period', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const voice = new KrsVoice();
  const abort = t.mock.fn();
  t.mock.method(voice, 'open', () => ({ write() {}, end() {}, abort }));
  const sessions = new DictationSessions(voice, signedIn);
  const idle = sessions.get(sessions.start().id!)!;
  t.mock.timers.tick(9000);
  idle.audio(0, Buffer.alloc(2));
  t.mock.timers.tick(9999);
  assert.equal(sessions.get(idle.id), idle);
  t.mock.timers.tick(1);
  assert.equal(sessions.get(idle.id), undefined);
  const ending = sessions.get(sessions.start().id!)!;
  const observer = { send() {}, close() {} };
  const detach = ending.attach(observer);
  ending.end();
  detach();
  t.mock.timers.tick(9999);
  const detachAgain = ending.attach({ ...observer });
  detach(); // A late close on the first response must not cancel its replacement.
  t.mock.timers.tick(10_000);
  assert.equal(sessions.get(ending.id), ending);
  detachAgain();
  t.mock.timers.tick(10_000);
  assert.equal(sessions.get(ending.id), undefined);
  assert.equal(abort.mock.callCount(), 2);
});

test('a dropped connection while waiting for finals ends with connection_lost', async t => {
  const f = await fixture(t, stream => {
    stream.respond({ ':status': 200 });
    stream.write('{"type":"partial","text":"hello","resultId":"a"}\n');
    stream.on('end', () => stream.session!.destroy());
    stream.resume();
  });
  const id = await f.start();
  const events = f.events(id);
  assert.equal((await events.next()).value.type, 'partial');
  await f.json(`/${id}/end`, 'POST', 204);
  assert.deepEqual((await events.next()).value, { type: 'error', code: 'connection_lost' });
});

test('a fixed language is sent as Language-Code; an unknown one is refused before KRS', async t => {
  const seen: Array<Record<string, unknown>> = [];
  const f = await fixture(t, (stream, headers) => {
    seen.push({ code: headers['language-code'], options: headers['language-options'], identification: headers['language-identification'] });
    stream.respond({ ':status': 200, 'content-type': 'application/x-ndjson' });
    stream.on('end', () => stream.end());
  });
  assert.equal((await f.json('', 'POST', 400, { language: 'zh-TW' })).error, 'Unknown dictation language');
  assert.equal(f.requests(), 0);
  const id = await f.start({ language: 'ja-JP' });
  const events = f.events(id);
  const done = events.next();
  await f.json(`/${id}/end`, 'POST', 204);
  assert.deepEqual((await done).value, { type: 'done' });
  assert.deepEqual(seen, [{ code: 'ja-JP', options: undefined, identification: undefined }]);
});
