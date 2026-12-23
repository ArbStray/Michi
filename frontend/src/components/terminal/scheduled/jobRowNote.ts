import {
  REMOTE_CREDENTIALS,
  SCHEDULED_SKIP_REASONS,
  isLocalCredentialError,
  isRemoteCredentialError,
  parseScheduledSkipNote,
  turnInterruptionCause,
  type ScheduledJobDto,
  type ScheduledJobRunDto,
} from 'michi-shared';
import { relativeTime } from './scheduleModel';

/**
 * What a Scheduled row's meta line says after the schedule: when the job runs
 * next, or why it did not go as scheduled (skipped, late, paused), in short
 * words. `short` is the phone's, where the line stands alone; `tip` the full
 * sentence a HoverTip shows.
 */
export interface JobRowNote {
  text: string;
  short?: string;
  tip?: string;
  tone?: 'danger' | 'active' | 'waiting';
  /** Something did not go as scheduled: the phone shows the note in place of the schedule. */
  off?: boolean;
}

/** A skip reason in row words: [wide, phone]. Unknown reasons read in full, and not on a phone. */
const SKIP_WORDS: Record<string, [string, string]> = {
  [SCHEDULED_SKIP_REASONS.stillRunning]: ['last run still going', 'still going'],
  [SCHEDULED_SKIP_REASONS.unconfirmedStop]: ['last run not stopped yet', 'not stopped yet'],
  [SCHEDULED_SKIP_REASONS.claimedElsewhere]: ['another Michi ran it', 'ran elsewhere'],
  [SCHEDULED_SKIP_REASONS.workspaceMissing]: ['workspace in Trash', 'in Trash'],
  [SCHEDULED_SKIP_REASONS.workspaceArchived]: ['workspace archived', 'archived'],
};

/** "Scheduled for 09:00, ran 42 min late" → "Ran 42 min late". */
function lateWords(note: string): string {
  const match = /ran (.+) late$/.exec(note);
  return match ? `Ran ${match[1]} late` : 'Ran late';
}

/** Why the last run stopped when it was not the job's doing: an expired or refused sign-in. */
export function signInWords(job: ScheduledJobDto, machine: string | null): string | null {
  const error = job.lastError;
  if (!error || (job.lastStatus !== 'failed' && job.lastStatus !== 'timed_out')) return null;
  const where = machine ? ` on ${machine}` : '';
  if (isRemoteCredentialError(error) || isLocalCredentialError(error)) return `${REMOTE_CREDENTIALS.name} expired${where}`;
  if (turnInterruptionCause(error) === 'credentials') return `Signed out${where}`;
  return null;
}

function nextWords(job: ScheduledJobDto, now: number): string {
  // A due run waits for the scheduler's next tick (or a backend to start).
  if (job.nextRunAt) return job.nextRunAt <= now ? 'Due now' : `Next ${relativeTime(job.nextRunAt, now)}`;
  return 'No upcoming run';
}

/**
 * The row's note. `latest` is the job's newest run (runs come newest first),
 * `machine` the remote machine's name, null on this computer.
 */
export function jobRowNote(job: ScheduledJobDto, latest: ScheduledJobRunDto | null, now: number, workspaceArchived: boolean,
  machine: string | null = null): JobRowNote {
  if (job.activeRunId) return { text: 'Running now', tone: 'active' };
  const signIn = signInWords(job, machine);
  if (job.autoPaused) return { text: 'Paused after repeated failures', tone: 'danger', tip: job.lastError ?? undefined, off: true };
  if (!job.enabled) return signIn ? { text: `Paused · ${signIn}`, tone: 'waiting', tip: job.lastError ?? undefined, off: true } : { text: 'Paused' };
  // The backend skips its runs until the workspace is unarchived.
  if (workspaceArchived) return { text: 'Workspace archived' };
  const next = nextWords(job, now);
  const skip = parseScheduledSkipNote(job.lastError);
  if (skip) {
    const lead = skip.clock ? `Skipped ${skip.clock}` : 'Skipped a run';
    const words = SKIP_WORDS[skip.reason];
    return { text: `${lead} · ${words?.[0] ?? skip.reason}`, short: words ? `${lead} · ${words[1]}` : lead,
      tip: `${job.lastError} · ${next}`, off: true };
  }
  if (signIn) return { text: signIn, tone: 'waiting', tip: `${job.lastError} · ${next}`, off: true };
  if (latest?.lateNote && latest.status !== 'running') {
    return { text: lateWords(latest.lateNote), tip: `${latest.lateNote} · ${next}`, off: true };
  }
  return { text: next };
}

/** One mark of a row's recent runs: a run, or the skip the job's note tells of. */
export interface RunMark {
  key: string;
  status: ScheduledJobRunDto['status'] | null;
  skipped?: boolean;
  late?: boolean;
  label: string;
}

/** How many marks a row's run strip holds. */
export const RUN_STRIP_SIZE = 6;

const MARK_WORDS: Record<ScheduledJobRunDto['status'], string> = {
  running: 'running', succeeded: 'succeeded', failed: 'failed', cancelled: 'cancelled', timed_out: 'timed out', interrupted: 'interrupted',
};

/**
 * The row's recent runs, oldest first, and last the skip the job's note tells
 * of: a skip note stays until a later run ends, so it is newer than every run listed.
 */
export function runMarks(job: ScheduledJobDto, runs: readonly ScheduledJobRunDto[]): RunMark[] {
  const skip = parseScheduledSkipNote(job.lastError);
  const take = RUN_STRIP_SIZE - (skip ? 1 : 0);
  const marks: RunMark[] = runs.slice(0, take).reverse().map((run) => ({
    key: run.id, status: run.status, late: !!run.lateNote || undefined,
    label: `${MARK_WORDS[run.status]}${run.lateNote ? ' late' : ''}`,
  }));
  if (skip) marks.push({ key: 'skip', status: null, skipped: true, label: 'skipped' });
  return marks;
}
