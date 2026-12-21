/**
 * The retention sweep (services/dataRetention.ts): each step prunes in batches
 * until it has nothing left, a failing step does not stop the others, and the
 * freed pages go back a step at a time (dbCompaction.reclaimFreePagesStep).
 * The boot reclaim is capped so a start after a large cleanup stays short.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { closeDb, initDb } from '../src/services/db';
import { reclaimFreePagesStep } from '../src/services/dbCompaction';
import { RECLAIM_STEP_MS, runRetentionSweep, type RetentionStep } from '../src/services/dataRetention';

const MIB = 1024 * 1024;
let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-data-retention-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  delete process.env.MICHI_REQUIRE_AUTH;
  closeDb();
});

afterEach(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const freePages = (db: DatabaseSync) => Number((db.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count);

function leaveFreePages(db: DatabaseSync, mib: number): void {
  db.exec('CREATE TABLE junk (data BLOB)');
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${mib})
    INSERT INTO junk SELECT zeroblob(${MIB}) FROM n`);
  db.exec('DROP TABLE junk');
}

function counter(name: string, batches: number[]): RetentionStep & { calls: number } {
  const step = { name, calls: 0, prune: () => {
    const changed = batches[step.calls] ?? 0;
    step.calls += 1;
    return { changed, more: step.calls < batches.length };
  } };
  return step;
}

test('each step prunes batch by batch until it says nothing is left, with a pause after every batch', async () => {
  const outputs = counter('outputs', [200, 200, 37]);
  const events = counter('events', [0]);
  let pauses = 0;
  const result = await runRetentionSweep([outputs, events], {
    pause: async () => { pauses += 1; },
    reclaim: () => ({ freedPages: 0, remainingPages: 0 }),
  });
  assert.deepEqual(result.changed, { outputs: 437, events: 0 });
  assert.equal(outputs.calls, 3);
  assert.equal(events.calls, 1);
  assert.equal(pauses, 4);
  assert.deepEqual(result.failed, []);
});

test('a step that throws is reported and the steps after it still run', async () => {
  const broken: RetentionStep = { name: 'broken', prune: () => { throw new Error('locked'); } };
  const after = counter('after', [5]);
  const result = await runRetentionSweep([broken, after], {
    pause: async () => {},
    reclaim: () => ({ freedPages: 0, remainingPages: 0 }),
  });
  assert.deepEqual(result.failed, ['broken']);
  assert.equal(result.changed.after, 5);
});

test('freed pages go back a step at a time until none are left', async () => {
  const db = initDb();
  leaveFreePages(db, 20);
  const before = freePages(db);
  assert.ok(before > 2048 * 2);

  const step = reclaimFreePagesStep(db, 2048);
  assert.equal(step.freedPages, 2048);
  assert.equal(step.remainingPages, before - 2048);

  const result = await runRetentionSweep([], { pause: async () => {} });
  assert.equal(result.reclaimedPages, before - 2048);
  assert.equal(freePages(db), 0);
});

test('each reclaim step sizes itself to about RECLAIM_STEP_MS, on a slow file as on a fast one', async () => {
  // 1.5 ms a page is the owner's data.db at its slowest (256 pages took up to 442 ms on 2026-12-21).
  for (const msPerPage of [1.5, 0.05]) {
    let clock = 0;
    let free = 20_000;
    const steps: number[] = [];
    const result = await runRetentionSweep([], {
      pause: async () => {},
      clock: () => clock,
      reclaim: (maxPages) => {
        const freedPages = Math.min(maxPages, free);
        free -= freedPages;
        clock += freedPages * msPerPage;
        steps.push(freedPages * msPerPage);
        return { freedPages, remainingPages: free };
      },
    });
    assert.equal(result.reclaimedPages, 20_000);
    assert.ok(Math.max(...steps) <= RECLAIM_STEP_MS * 1.25, `${msPerPage} ms a page: longest step ${Math.max(...steps)} ms`);
    assert.ok(steps.length < 20_000 / 8, 'steps grow when pages are cheap');
  }
});

test('a start reclaims at most 256 MiB of free pages and leaves the rest to the sweep', (t) => {
  const db = initDb();
  leaveFreePages(db, 70);
  closeDb();
  const seen: string[] = [];
  const originalExec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql.startsWith('PRAGMA incremental_vacuum')) seen.push(sql);
    return originalExec.call(this, sql);
  });
  initDb();
  assert.deepEqual(seen, [`PRAGMA incremental_vacuum(${(256 * MIB) / 4096})`]);
});

test('every retention step runs against a migrated database', async () => {
  initDb();
  const { DATA_RETENTION_STEPS } = await import('../src/services/dataRetention');
  const result = await runRetentionSweep(DATA_RETENTION_STEPS, { pause: async () => {} });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(Object.keys(result.changed), ['toolOutputs', 'pageChangeBodies', 'pageRevisionSnapshots', 'maintenanceReceipts', 'agentRunEvents', 'turnChanges', 'turnStreamEvents']);
});
