import type React from 'react';
import { REMOTE_CREDENTIALS, THROTTLED_BACKOFF_MS, type AutoContinuePlan, type AutoContinueSource } from 'michi-shared';
import type { ChatMessage } from '../../state/chatTypes';
import { isLocalConnectionId, type BackendConnectionSummary } from '../../config/backendConnections';
import { remoteMachineName } from '../WorkspaceLocation';
import { RetryIcon } from './icons';

/**
 * A failed turn Michi carries on by itself (backend services/autoContinue.ts),
 * as its failed line words it (MessageBlock ErrorTail, the quiet tone): it
 * waits for a time or a sign-in, not for the user, so the words say when.
 */

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** "3:42" to `at`, from `now`; "0:00" once it is due. */
function countdown(at: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The machine a turn ran on, in a sentence: "this computer" for the local backend, else its connection's name. */
export function turnMachineName(connectionId: string | undefined, connections: BackendConnectionSummary[]): string {
  return !connectionId || isLocalConnectionId(connectionId) ? 'this computer' : remoteMachineName(connectionId, connections) ?? 'this computer';
}

/** The line's words while the continuation waits. */
export function waitingWords(plan: AutoContinuePlan, now: number, machine: string): [string, string] {
  if (plan.reason === 'limited') return ['Usage limit reached', `resumes at ${clock(plan.at)}`];
  if (plan.reason === 'throttled') return ['Throttled', plan.at > now ? `retrying in ${countdown(plan.at, now)}` : 'retrying now'];
  return [`${REMOTE_CREDENTIALS.name} expired on ${machine}`, 'resumes after sign-in'];
}

/** What Details says of a Auth pause, in one sentence. */
export function authNote(machine: string, failedAt: number | undefined): string {
  const whose = machine === 'this computer' ? 'this computer’s' : `${machine}’s`;
  const when = failedAt !== undefined ? ` at ${clock(failedAt)}` : '';
  return `The turn stopped when ${whose} ${REMOTE_CREDENTIALS.name} expired${when}. It carries on by itself once ${machine} is signed in.`;
}

/** The failed turn was Michi's last throttled retry in a row: nothing more waits. */
export function throttledOut(source: AutoContinueSource | undefined): boolean {
  return source?.reason === 'throttled' && source.n >= source.of;
}

/**
 * The source line over a continuation Michi sent (systemInputLine): why it
 * went on. The rest keep their count.
 */
export function autoContinueCaption(source: AutoContinueSource): string {
  if (source.reason === 'limited') return 'Resumed after usage limit reset';
  if (source.reason === 'throttled') return `Retried after throttling · try ${source.n}`;
  if (source.reason === 'auth') return `Resumed after ${REMOTE_CREDENTIALS.name} sign-in`;
  return `Automatic continuation ${source.n}/${source.of}`;
}

/** What the line between two parts of a reply says, where Michi carried it on after it had written something. */
export function continuationJointWords(source: AutoContinueSource): string {
  return source.reason === 'throttled' ? 'Retried after throttling' : autoContinueCaption(source);
}

/**
 * The line between two parts of one reply where Michi carried it on (its
 * prompt is not drawn: messageRuns isCarryOnInput): why it went on.
 */
export function ContinuationJoint({ source }: { source: AutoContinueSource }) {
  return (
    <div className="t-run-joint" data-find-skip>
      <RetryIcon size="sm" aria-hidden />
      <span>{continuationJointWords(source)}</span>
    </div>
  );
}

/**
 * The minutes the first `made` throttled waits add up to (1·2·4·8·16), as
 * the failed line says how long Michi kept trying: "31 min", "1 h 3 min".
 */
export function throttledFor(made: number): string {
  const minutes = THROTTLED_BACKOFF_MS.slice(0, made).reduce((sum, ms) => sum + ms, 0) / 60_000;
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}

/**
 * When Michi sent each throttled try behind the failed turn, oldest first:
 * its continuation prompts back from `from` (the failed turn's request) to
 * the chain's first. A try whose prompt is not loaded is left out.
 */
export function throttleTrail(messages: readonly ChatMessage[], from: number): readonly (number | undefined)[] {
  const sends: (number | undefined)[] = [];
  for (let k = from; k >= 0; k--) {
    const message = messages[k];
    if (message.role !== 'user') continue;
    if (message.autoContinue?.reason !== 'throttled') break;
    sends.unshift(message.createdAt);
    if (message.autoContinue.n <= 1) break;
  }
  return sends;
}

type BackoffStep = 'past' | 'now' | 'next';
const stepOf = (i: number, made: number, waiting: boolean): BackoffStep => (i < made ? 'past' : waiting && i === made ? 'now' : 'next');

/**
 * A throttled turn's tries on its failed line, one dot per wait
 * (1·2·4·8·16 minutes): a try made is filled; while Michi waits, the next is
 * a ring that fills as its wait runs out (`progress`, 0 to 1); those to come
 * are empty rings. By shape, not hue, each also named for a screen reader.
 */
export function BackoffRail({ made, of, progress }: { made: number; of: number; progress?: number }) {
  const waiting = progress !== undefined;
  return (
    <ol className="error-tail__rail" aria-label={waiting ? `Try ${made + 1} of ${of}` : `${made} of ${of} tries made`}>
      {THROTTLED_BACKOFF_MS.slice(0, of).map((ms, i) => {
        const step = stepOf(i, made, waiting);
        return (
          <li key={ms} data-step={step} aria-current={step === 'now' ? 'step' : undefined}
            aria-label={`${ms / 60_000}m, ${step === 'past' ? 'tried' : step === 'now' ? 'next try' : 'later'}`}
            style={step === 'now' ? { '--p': progress } as React.CSSProperties : undefined} />
        );
      })}
    </ol>
  );
}

/**
 * What a throttled turn's Details shows: each wait as a bar, so the doubling
 * reads at a glance, with when that try went out (`trail`) or, for the one
 * Michi waits for, when it will (`nextAt`).
 */
export function BackoffBars({ made, of, trail, nextAt }: {
  made: number;
  of: number;
  trail?: readonly (number | undefined)[];
  nextAt?: number;
}) {
  const longest = THROTTLED_BACKOFF_MS[of - 1] ?? THROTTLED_BACKOFF_MS[THROTTLED_BACKOFF_MS.length - 1];
  // The trail may start later than the first try when older messages are not loaded.
  const offset = made - (trail?.length ?? 0);
  return (
    <ol className="error-tail__waits" aria-label="Waits before each try">
      {THROTTLED_BACKOFF_MS.slice(0, of).map((ms, i) => {
        const step = stepOf(i, made, nextAt !== undefined);
        const at = step === 'past' ? trail?.[i - offset] : step === 'now' ? nextAt : undefined;
        return (
          <li key={ms} data-step={step}>
            <span className="error-tail__wait-bar" aria-hidden="true"><i style={{ width: `${(ms / longest) * 100}%` }} /></span>
            <span>{ms / 60_000}m</span>
            <span>{at !== undefined ? clock(at) : step === 'next' ? '' : '—'}</span>
          </li>
        );
      })}
    </ol>
  );
}
