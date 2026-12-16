/**
 * The scheduler's words for what happened to a due run that did not go as
 * scheduled (ScheduledJobDto.lastError, ScheduledJobRunDto.lateNote), and
 * which stops are not the job's failures. Kept apart from the scheduler so
 * the Scheduled page, the agent's job tools and the log read one wording.
 */
import {
  SCHEDULED_RUN_LATE_AFTER_MS, SCHEDULED_SKIP_REASONS, parseScheduledSkipNote, scheduledSkipNote,
  type ScheduledJobRunDto, type ScheduledJobSchedule,
} from 'michi-shared';
import { classifyTurnFailure } from '../turnFailure';
import { systemTimeZone, wallClockAt } from './cron';

/** Why a due run was skipped, as the job's lastError ends (shared, so the Scheduled page reads the same words). */
export const SKIP_REASONS = SCHEDULED_SKIP_REASONS;

/** The clock a job's times read in: its cron timezone, else the backend's. */
export function scheduleTimeZone(schedule: ScheduledJobSchedule): string {
  return schedule.kind === 'cron' && schedule.timezone ? schedule.timezone : systemTimeZone();
}

/** "09:05" in `timeZone`. */
export function clockText(at: number, timeZone: string): string {
  const wall = wallClockAt(at, timeZone);
  return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`;
}

/** "Skipped the 09:00 run: <reason>"; "Skipped a run: <reason>" when the job has no due time. */
export function skipNote(schedule: ScheduledJobSchedule, dueAt: number | null, reason: string): string {
  return scheduledSkipNote(dueAt === null ? null : clockText(dueAt, scheduleTimeZone(schedule)), reason);
}

/** Whether a job's lastError is a skip note (skipNote). */
export function isSkipNote(text: string | null | undefined): boolean {
  return parseScheduledSkipNote(text) !== null;
}

function lateWords(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Scheduled for 09:00, ran 42 min late" for a scheduled run that started
 * SCHEDULED_RUN_LATE_AFTER_MS or more after its due time; null otherwise.
 * A run that started on a later day names the due day: "Scheduled for Oct 17
 * 09:00, ran 2 d late". Read from what the run row keeps (scheduled_for,
 * started_at).
 */
export function lateNote(run: Pick<ScheduledJobRunDto, 'trigger' | 'scheduledFor' | 'startedAt'>, schedule: ScheduledJobSchedule): string | null {
  if (run.trigger !== 'scheduled' || run.scheduledFor === null) return null;
  const lateMs = run.startedAt - run.scheduledFor;
  if (lateMs < SCHEDULED_RUN_LATE_AFTER_MS) return null;
  const timeZone = scheduleTimeZone(schedule);
  const due = wallClockAt(run.scheduledFor, timeZone);
  const started = wallClockAt(run.startedAt, timeZone);
  const sameDay = due.year === started.year && due.month === started.month && due.day === started.day;
  const when = `${sameDay ? '' : `${MONTHS[due.month - 1]} ${due.day} `}${clockText(run.scheduledFor, timeZone)}`;
  return `Scheduled for ${when}, ran ${lateWords(Math.floor(lateMs / 60_000))} late`;
}

/**
 * A failed run that is not the job's failure: it met a usage or rate limit,
 * or its sign-in expired (Auth included) or was refused
 * (classifyTurnFailure). It does not count toward the auto-pause, as a run
 * the user stopped (`cancelled`) does not.
 */
export function stopIsNotJobFailure(error: string | null | undefined): boolean {
  if (!error) return false;
  const kind = classifyTurnFailure(error);
  return kind === 'limited' || kind === 'throttled' || kind === 'credentials' || kind === 'auth';
}
