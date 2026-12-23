import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import type { StreamTransportResponse } from 'michi-shared';
import { chatHub } from '../src/agents/chatHub';
import { registerSession, clearAllSessions } from '../src/agents/sessionRegistry';
import type { AgentSession } from '../src/agents/types';
import { setupMichiRoutes } from '../src/routes/michi';
import type { ChatManager } from '../src/services/chatManager';
import { closeDb, getDb, initDb } from '../src/services/db';
import { listMessages, saveNode, saveWorkspace } from '../src/services/dbRepository';
import { createStreamTransport } from '../src/services/streamTransport';

test('shutdown sends return 503 and the not-started code over HTTP and the stream transport', async (t) => {
  initDb();
  saveWorkspace({ id: 'shutdown-ws', name: 'Shutdown', owner_user_id: 'alice', created_at: 1, updated_at: 1 });
  saveNode({ id: 'shutdown-node', workspace_id: 'shutdown-ws', kind: 'chat', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
  let sends = 0;
  const session: AgentSession = {
    id: 'shutdown-node', runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined,
    send: async function* () { sends++; yield { kind: 'turn_end', stopReason: 'end_turn' }; },
    cancel() {},
  };
  registerSession(session, 'alice');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 'alice' } as typeof req.user; next(); });
  const transport = createStreamTransport();
  app.use('/api', transport.router);
  app.use('/api', setupMichiRoutes({} as ChatManager));
  const server = app.listen(0, '127.0.0.1');
  transport.attach(server);
  t.after(async () => {
    transport.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    clearAllSessions();
    closeDb();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const ticket = await fetch(`${base}/api/stream-transport`, { method: 'POST', headers: { origin: base } });
  const { token } = await ticket.json() as { token: string };
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/stream-transport?token=${token}`, { origin: base });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  chatHub.prepareForShutdown();
  const body = { text: 'keep this message', turnId: 'http-refused' };
  const response = await fetch(`${base}/api/chats/shutdown-node/message`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 503);
  const expected = { error: 'Message not started: the backend is restarting. Please try again.', code: 'turn_begin_failed' };
  assert.deepEqual(await response.json(), expected);

  const busy = t.mock.method(chatHub, 'refusesPersonTurn', () => true);
  const busyResponse = await fetch(`${base}/api/chats/shutdown-node/message`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, turnId: 'busy-refused' }),
  });
  assert.equal(busyResponse.status, 503);
  assert.deepEqual(await busyResponse.json(), expected);
  busy.mock.restore();

  const frames: StreamTransportResponse[] = [];
  const ended = new Promise<void>(resolve => socket.on('message', data => {
    const frame = JSON.parse(data.toString()) as StreamTransportResponse;
    frames.push(frame);
    if (frame.type === 'end') resolve();
  }));
  socket.send(JSON.stringify({ type: 'open', id: 'send', path: '/api/chats/shutdown-node/message', method: 'POST', body: JSON.stringify({ ...body, turnId: 'socket-refused' }) }));
  await ended;
  assert.deepEqual(frames[0], { type: 'headers', id: 'send', status: 503 });
  assert.deepEqual(JSON.parse(frames.flatMap(frame => frame.type === 'data' ? [frame.text] : []).join('')), expected);
  clearAllSessions();
  const closedSession = await fetch(`${base}/api/chats/shutdown-node/message`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, turnId: 'after-session-close' }),
  });
  assert.equal(closedSession.status, 503);
  assert.deepEqual(await closedSession.json(), expected);
  assert.equal(sends, 0);
  assert.deepEqual(listMessages('shutdown-node'), []);
  assert.equal(getDb().prepare('SELECT count(*) AS n FROM turns').get()?.n, 0);
  assert.equal(chatHub.isBusy('shutdown-node'), false);
});
