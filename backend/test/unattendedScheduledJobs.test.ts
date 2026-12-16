/**
 * Unattended scheduled jobs: the run mode keeps a new thread each run, Trust
 * permissions and Scheduled-only runs, whether the job is created that way or
 * switched to it later. The executor's side (declined approvals and
 * questions) is in scheduledJobsChatExecutor.test.ts.
 */
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveNode, saveTree, saveWorkspace } from '../src/services/dbRepository';
import { ScheduledJobsRepository, type ScheduledJobRecord } from '../src/services/scheduledJobs/repository';
import { ScheduledJobEventBus } from '../src/services/scheduledJobs/events';
import { JobValidationError, ScheduledJobScheduler, type ScheduledJobExecutor } from '../src/services/scheduledJobs/scheduler';

const NEVER_RUNS: ScheduledJobExecutor = { start: async () => { throw new Error('not run in these tests'); } };

describe('Unattended scheduled jobs', () => {
  let tmpDir: string;
  let scheduler: ScheduledJobScheduler;
  const now = Date.parse('2026-11-09T12:00:00Z');
  const base = { workspaceId: 'ws-a', name: 'Nightly check', prompt: 'Check the build.', schedule: { kind: 'every', everySeconds: 3600 } };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-unattended-'));
    process.env.MICHI_DATA_DIR = tmpDir;
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    saveWorkspace({ id: 'ws-a', name: 'A', cwd: '/tmp/a', created_at: 1, updated_at: 1, settings: null });
    let ids = 0;
    scheduler = new ScheduledJobScheduler({
      repository: new ScheduledJobsRepository(), executor: NEVER_RUNS, events: new ScheduledJobEventBus(),
      workspaceExists: (id) => id === 'ws-a', runtimeExists: () => true, clock: () => now,
      instanceId: 'instance-a', createId: () => `job-${++ids}`, pollIntervalMs: 60_000,
    });
  });

  afterEach(async () => {
    await scheduler.stop();
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const unattendedFields = (job: { runMode?: string; sessionMode: string; permissionMode: string; visibility?: string }) =>
    ({ runMode: job.runMode, sessionMode: job.sessionMode, permissionMode: job.permissionMode, visibility: job.visibility });

  test('existing and new jobs are interactive unless they ask for unattended', () => {
    const job = scheduler.createJob({ ...base, sessionMode: 'persistent', permissionMode: 'ask' });
    assert.deepEqual(unattendedFields(job), { runMode: 'interactive', sessionMode: 'persistent', permissionMode: 'ask', visibility: 'workspace' });
    // A row from before migration 0139 reads as interactive.
    assert.equal(getDb().prepare('SELECT run_mode FROM scheduled_jobs WHERE id = ?').get(job.id)?.run_mode, 'interactive');
  });

  test('an unattended job gets its settings filled in and refuses others', () => {
    const job = scheduler.createJob({ ...base, runMode: 'unattended' });
    assert.deepEqual(unattendedFields(job), { runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
    assert.equal(new ScheduledJobsRepository().getJob(job.id)?.record.runMode, 'unattended');
    // Naming the same values is fine.
    scheduler.createJob({ ...base, runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });

    for (const [field, value, message] of [
      ['sessionMode', 'persistent', /New thread each run/],
      ['permissionMode', 'ask', /Trust permissions/],
      ['permissionMode', 'yolo', /Trust permissions/],
      ['visibility', 'workspace', /Only in Scheduled/],
    ] as const) {
      assert.throws(() => scheduler.createJob({ ...base, runMode: 'unattended', [field]: value }), (error: unknown) =>
        error instanceof JobValidationError && message.test(error.message));
      assert.throws(() => scheduler.updateJob(job.id, { [field]: value }), JobValidationError, `an edit cannot change ${field}`);
    }
    assert.throws(() => scheduler.createJob({ ...base, runMode: 'quiet' }), /Run mode must be interactive or unattended/);
  });

  test('switching to unattended brings the settings along and leaves the ongoing thread; switching back keeps them', () => {
    const job = scheduler.createJob({ ...base, sessionMode: 'persistent', permissionMode: 'ask' });
    saveTree({ id: 't-ongoing', workspace_id: 'ws-a', root_node_id: 'n-ongoing', last_active_at: 1, created_at: 1 });
    saveNode({ id: 'n-ongoing', workspace_id: 'ws-a', tree_id: 't-ongoing', kind: 'chat', title: 'Nightly check', status: 'idle', minimized: 0, spawned_by_agent: 0, created_at: 1 });
    getDb().prepare("UPDATE scheduled_jobs SET persistent_node_id = 'n-ongoing' WHERE id = ?").run(job.id);
    assert.equal(scheduler.getJob(job.id).persistentNodeId, 'n-ongoing');

    assert.deepEqual(scheduler.validateUpdate(job.id, { runMode: 'unattended' }),
      { runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' },
      'the approval card shows every setting that changes');
    const unattended = scheduler.updateJob(job.id, { runMode: 'unattended' });
    assert.deepEqual(unattendedFields(unattended), { runMode: 'unattended', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
    assert.equal(unattended.persistentNodeId, null);
    assert.deepEqual(scheduler.validateUpdate(job.id, { name: 'Renamed' }), { name: 'Renamed' }, 'other edits change only themselves');

    const interactive = scheduler.updateJob(job.id, { runMode: 'interactive' });
    assert.deepEqual(unattendedFields(interactive), { runMode: 'interactive', sessionMode: 'fresh', permissionMode: 'trust', visibility: 'scheduled' });
    assert.equal(scheduler.updateJob(job.id, { permissionMode: 'ask' }).permissionMode, 'ask', 'an interactive job is free again');
  });

  test('the record the executor gets carries the run mode', () => {
    const job = scheduler.createJob({ ...base, runMode: 'unattended' });
    const record: ScheduledJobRecord | undefined = new ScheduledJobsRepository().getJob(job.id)?.record;
    assert.equal(record?.runMode, 'unattended');
    assert.equal(record?.permissionMode, 'trust');
  });
});
