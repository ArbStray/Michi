import { REMOTE_CREDENTIALS, THROTTLED_BACKOFF_MS, type AutoContinuePlan, type AutoContinueSource } from 'michi-shared';
import { isLocalConnectionId, type BackendConnectionSummary } from '../../config/backendConnections';
import { remoteMachineName } from '../WorkspaceLocation';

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

/**
 * A throttled turn's five waits, 1·2·4·8·16 minutes: the tries made are
 * filled, the one it waits for now is ringed around a dot, those to come are
 * empty rings, each also named for a screen reader.
 */
export function BackoffSteps({ plan }: { plan: AutoContinuePlan }) {
  return (
    <ol className="error-tail__backoff" aria-label={`Try ${plan.n} of ${plan.of}`}>
      {THROTTLED_BACKOFF_MS.map((ms, i) => {
        const step = i + 1 < plan.n ? 'past' : i + 1 === plan.n ? 'now' : 'next';
        const minutes = `${ms / 60_000}m`;
        return (
          <li key={ms} data-step={step} aria-current={step === 'now' ? 'step' : undefined}
            aria-label={`${minutes}, ${step === 'past' ? 'tried' : step === 'now' ? 'next try' : 'later'}`}>
            <i aria-hidden="true" />
            <span aria-hidden="true">{minutes}</span>
          </li>
        );
      })}
    </ol>
  );
}
