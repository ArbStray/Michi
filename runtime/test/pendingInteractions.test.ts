import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { interactiveOwner } from '../src/contract/types';
import { PendingPermissions } from '../src/core/pendingInteractions';

const owner = interactiveOwner('chat');

test('validates before settling and notifies only the turn whose permission expires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = new PendingPermissions();
  const { signal } = new AbortController();
  const expired: string[] = [];
  const first = pending.register(1, { signal, timeoutMs: 10, onTimeout: () => expired.push('first') });
  const second = pending.register(2, { signal, timeoutMs: 20, onTimeout: () => expired.push('second') });
  assert.throws(() => pending.answer({ mode: 'headless', key: 'run' }, 1, 'allow_session'), /Invalid permission option/);
  pending.answer(owner, 1, 'allow_always');
  pending.cancel(1);
  assert.equal(await first, 'allow_always');
  assert.equal(getEventListeners(signal, 'abort').length, 1);
  t.mock.timers.tick(20);
  pending.answer(owner, 2, 'allow_once');
  assert.equal(await second, null);
  assert.deepEqual(expired, ['second']);
  assert.equal(pending.size, 0);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('abort, explicit cancellation and session teardown release listeners without timeout notifications', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = new PendingPermissions();
  const controller = new AbortController();
  const options = { signal: controller.signal, timeoutMs: 10, onTimeout: () => assert.fail('unexpected expiry') };
  const aborted = pending.register(1, options);
  controller.abort();
  assert.equal(await aborted, null);
  assert.equal(await pending.register(2, options), null);
  const { signal } = new AbortController();
  const cancelled = pending.register(3, { ...options, signal });
  const retired = pending.register(4, { ...options, signal });
  pending.cancel(3);
  pending.cancelAll();
  assert.deepEqual(await Promise.all([cancelled, retired]), [null, null]);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  assert.equal(pending.size, 0);
  t.mock.timers.tick(10);
});
