import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import perfHooks from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { instrumentDatabase, timedSync, withPerformanceContext, stalledTimeDuring, startEventLoopDiagnostics } from '../src/services/performanceDiagnostics';

const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Keeps the thread busy: macOS lets the timers of a sleeping one slip by tens of milliseconds. */
const spin = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };

test('SQL diagnostics preserve native operations and correlate slow calls without parameter values', () => {
  const events: Array<{ event: string; details: Record<string, unknown> }> = [];
  const db = instrumentDatabase(new DatabaseSync(':memory:'), 'test-db', (event, details) => events.push({ event, details }), 0);
  try {
    db.exec('CREATE TABLE sample(value TEXT)');
    const secret = 'private-message-do-not-log';
    withPerformanceContext('request-test', () => db.prepare('INSERT INTO sample VALUES (?)').run(secret));
    assert.equal(db.prepare('SELECT value FROM sample').get()?.value, secret);
    assert.equal(db.prepare('SELECT * FROM sample').all().length, 1);
    assert.equal(events.some(item => item.details.context === 'request-test'), true);
    assert.equal(JSON.stringify(events).includes(secret), false);
    assert.equal(JSON.stringify(events).includes('INSERT INTO sample'), false);
    assert.throws(() => db.prepare('SELECT * FROM missing'), /no such table/);
    assert.equal(events.at(-1)?.details.failed, true);
  } finally { db.close(); }
});

// Every statement Michi runs passes here: a hash of its SQL each time cost more than many of them.
test('only a slow statement has its SQL hashed for the report', (t) => {
  const hashes = t.mock.method(crypto, 'createHash');
  const events: string[] = [];
  const report = (_: string, details: Record<string, unknown>) => events.push(String(details.operation));
  const fast = instrumentDatabase(new DatabaseSync(':memory:'), 'fast', report, 60_000);
  const slow = instrumentDatabase(new DatabaseSync(':memory:'), 'slow', report, 0);
  try {
    fast.exec('CREATE TABLE sample(value INTEGER)');
    fast.prepare('SELECT value FROM sample').all();
    assert.equal(hashes.mock.callCount(), 0);
    slow.prepare('SELECT 1').get();
    assert.match(events[0], /^slow\.prepare:[0-9a-f]{12}$/);
    assert.equal(events[1], events[0].replace('prepare', 'get'), 'a statement keeps one label');
  } finally { fast.close(); slow.close(); }
});

test('synchronous timing preserves return and exception identity', () => {
  const events: unknown[] = [];
  const report = (_: string, details: unknown) => events.push(details);
  assert.equal(timedSync('fast', () => 42, report, 0), 42);
  const failure = new Error('expected');
  assert.throws(() => timedSync('fail', () => { throw failure; }, report, 0), error => error === failure);
  assert.equal(events.length, 2);
});

test('event-loop watchdog detects a stall and stops cleanly', async () => {
  const events: Array<Record<string, unknown>> = [];
  const stop = startEventLoopDiagnostics((_, details) => events.push(details), 20, 50);
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    const before = Date.now();
    block(110);
    assert.ok(stalledTimeDuring(before, Date.now()) >= 50);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(events.some(event => Number(event.delayMs) >= 50));
  } finally { stop(); }
  const count = events.length;
  block(110);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(events.length, count);
});

test('the watchdog wakes an idle backend at most ten times a second and tells a short block from a stall', async () => {
  const sampler = mock.method(perfHooks, 'monitorEventLoopDelay');
  const events: Array<Record<string, unknown>> = [];
  const stop = startEventLoopDiagnostics((_, details) => events.push(details));
  try {
    assert.ok(Number(sampler.mock.calls[0].arguments[0]?.resolution) >= 100);
    // Between two ticks of the one-second timer, where only the sampler sees them.
    await new Promise(resolve => setTimeout(resolve, 150));
    spin(120);
    await new Promise(resolve => setTimeout(resolve, 1_000));
    assert.equal(events.length, 0);
    spin(400);
    await new Promise(resolve => setTimeout(resolve, 1_000));
    assert.equal(events.length, 1);
    assert.ok(Math.abs(Number(events[0].delayMs) - 400) <= 60, `read ${events[0].delayMs} ms`);
  } finally { stop(); sampler.mock.restore(); }
});

test('diagnostic sink failures cannot change database results or errors', () => {
  const report = () => { throw new Error('logging unavailable'); };
  const db = instrumentDatabase(new DatabaseSync(':memory:'), 'test-db', report, 0);
  try {
    db.exec('CREATE TABLE sample(value INTEGER)');
    db.prepare('INSERT INTO sample VALUES (?)').run(42);
    assert.equal(db.prepare('SELECT value FROM sample').get()?.value, 42);
    assert.throws(() => db.prepare('SELECT * FROM missing'), /no such table/);
    const original = new Error('original failure');
    assert.throws(() => timedSync('fail', () => { throw original; }, report, 0), error => error === original);
  } finally { db.close(); }
});
