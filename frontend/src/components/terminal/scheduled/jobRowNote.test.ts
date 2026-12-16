import { describe, expect, it } from 'vitest';
import { SCHEDULED_SKIP_REASONS, scheduledSkipNote, type ScheduledJobDto, type ScheduledJobRunDto } from 'michi-shared';
import { RUN_STRIP_SIZE, jobRowNote, runMarks } from './jobRowNote';

const now = Date.UTC(2026, 11, 11, 12, 0);

function job(overrides: Partial<ScheduledJobDto> = {}): ScheduledJobDto {
  return {
    id: 'job-1', workspaceId: 'ws-1', name: 'Digest', prompt: 'p',
    schedule: { kind: 'cron', expression: '0 9 * * 1-5', timezone: null },
    runtimeId: null, providerId: null, modelId: null, reasoning: null, permissionMode: 'trust',
    sessionMode: 'fresh', notify: true, enabled: true, autoPaused: false, timeoutSeconds: 1800,
    nextRunAt: now + 3 * 3_600_000, lastRunAt: now - 3_600_000, lastStatus: 'succeeded', lastError: null,
    consecutiveFailures: 0, activeRunId: null, persistentNodeId: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  };
}

function run(id: string, overrides: Partial<ScheduledJobRunDto> = {}): ScheduledJobRunDto {
  return {
    id, jobId: 'job-1', workspaceId: 'ws-1', nodeId: null, treeId: null, trigger: 'scheduled', status: 'succeeded',
    scheduledFor: now - 3_600_000, startedAt: now - 3_600_000, finishedAt: now - 3_500_000, summary: null, error: null,
    ...overrides,
  };
}

describe('jobRowNote: why a row did not go as scheduled', () => {
  it('keeps the next run when nothing went off schedule', () => {
    expect(jobRowNote(job(), run('r1'), now, false)).toEqual({ text: 'Next in 3h' });
    expect(jobRowNote(job({ activeRunId: 'r2' }), run('r2', { status: 'running' }), now, false)).toEqual({ text: 'Running now', tone: 'active' });
    expect(jobRowNote(job({ enabled: false }), null, now, false)).toEqual({ text: 'Paused' });
  });

  it('names the skipped run and why in short words, the phone’s shorter, the full note in the tip', () => {
    const lastError = scheduledSkipNote('09:00', SCHEDULED_SKIP_REASONS.stillRunning);
    expect(jobRowNote(job({ lastError }), run('r1'), now, false)).toEqual({
      text: 'Skipped 09:00 · last run still going', short: 'Skipped 09:00 · still going',
      tip: 'Skipped the 09:00 run: the last run was still running · Next in 3h', off: true,
    });
    // A reason the page has no short words for reads in full; the phone keeps the time.
    expect(jobRowNote(job({ lastError: scheduledSkipNote(null, 'something new') }), null, now, false))
      .toMatchObject({ text: 'Skipped a run · something new', short: 'Skipped a run' });
  });

  it('says how late the latest run started', () => {
    const late = run('r1', { lateNote: 'Scheduled for 09:00, ran 42 min late' });
    expect(jobRowNote(job(), late, now, false)).toEqual({
      text: 'Ran 42 min late', tip: 'Scheduled for 09:00, ran 42 min late · Next in 3h', off: true,
    });
    // Still running: the row says so, not how late it began.
    expect(jobRowNote(job({ activeRunId: 'r1' }), { ...late, status: 'running' }, now, false).text).toBe('Running now');
  });

  it('says a paused job’s last run stopped at an expired sign-in, on which machine', () => {
    const paused = job({ enabled: false, lastStatus: 'failed', lastError: 'Auth credentials expired. Run ssh-add' });
    expect(jobRowNote(paused, null, now, false, 'devbox')).toMatchObject({ text: 'Paused · Signed out on devbox', tone: 'waiting', off: true });
    expect(jobRowNote({ ...paused, enabled: true }, null, now, false)).toMatchObject({ text: 'Signed out', tone: 'waiting', off: true });
  });

  it('keeps the auto-pause words and puts the failure in the tip', () => {
    const lastError = 'Run failed. Paused after 5 failed runs in a row.';
    expect(jobRowNote(job({ autoPaused: true, lastStatus: 'failed', lastError }), null, now, false))
      .toEqual({ text: 'Paused after repeated failures', tone: 'danger', tip: lastError, off: true });
  });
});

describe('runMarks: a row’s recent runs', () => {
  it('lists the newest runs oldest first and ends in the skip the job’s note tells of', () => {
    const runs = [run('r3', { status: 'failed' }), run('r2', { lateNote: 'Scheduled for 09:00, ran 42 min late' }), run('r1')];
    const lastError = scheduledSkipNote('09:00', SCHEDULED_SKIP_REASONS.stillRunning);
    expect(runMarks(job({ lastError }), runs).map((mark) => mark.label)).toEqual(['succeeded', 'succeeded late', 'failed', 'skipped']);
  });

  it('holds at most RUN_STRIP_SIZE marks', () => {
    const runs = Array.from({ length: 20 }, (_, index) => run(`r${index}`));
    expect(runMarks(job(), runs)).toHaveLength(RUN_STRIP_SIZE);
    expect(runMarks(job({ lastError: scheduledSkipNote(null, 'x') }), runs)).toHaveLength(RUN_STRIP_SIZE);
  });
});
