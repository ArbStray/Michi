import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { botFixtures, openTask } from './helpers/botFixtures';
import { setupBotTaskRoutes } from '../src/routes/botTasks';

botFixtures();
test('task routes bind owner and Bot, reject unknown fields, and map Bot errors', async () => {
  const task = await openTask();
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { user: { id: req.headers['x-user'] ?? 'alice' } }); next(); });
  app.use('/api', setupBotTaskRoutes());
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const query = `workspaceId=${task.ref.workspaceId}&databaseId=${task.ref.databaseId}`;
  const path = `/bots/builder/tasks/${task.ref.rowId}`;
  const post = (url: string, body: unknown) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    assert.equal((await fetch(`${base}/bots/builder/tasks`)).status, 200);
    assert.equal((await fetch(`${base}${path}?${query}`)).status, 200);
    assert.equal((await fetch(`${base}${path}?${query}`, { headers: { 'x-user': 'bob' } })).status, 404);
    assert.equal((await fetch(`${base}/bots/reviewer/tasks/${task.ref.rowId}?${query}`)).status, 404);
    assert.equal((await fetch(`${base}${path}?${query}&extra=1`)).status, 400);
    assert.equal((await fetch(`${base}/bots/builder/ledger?readerBotId=reviewer`)).status, 400);
    assert.equal((await fetch(`${base}/bots/builder/ledger?limit=0`)).status, 400);
    assert.equal((await fetch(`${base}/bots/builder/ledger?limit=1`)).status, 200);
    const fields = { workspaceId: task.ref.workspaceId, databaseId: task.ref.databaseId };
    assert.equal((await post(`${path}/done`, { ...fields, result: 'Not accepted' })).status, 400);
    assert.equal((await post(`${path}/done`, { ...fields, expectRev: 999 })).status, 409);
    assert.equal((await post(`${path}/stop`, fields)).status, 200);
    const done = await post(`${path}/done`, fields);
    assert.equal(done.status, 200);
    assert.equal((await done.json() as { task: { state: string } }).task.state, 'done');
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
