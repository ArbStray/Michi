/**
 * Who goes next on a chat: people first (a person's send waiting, or queued
 * in a window, holds the queue of backend-requested turns), and the release
 * signals and waits ChatHub.whenFree and the queues are built on.
 */
import type { ChatHubCore } from './chatHubCore';

/**
 * How long a person's send refused as busy (409 turn_active) keeps its place
 * ahead of the agent turns queued on that chat without being retried. The
 * client retries the same request at least every 2 s (frontend
 * services/api/stream.ts), so a send whose window closed lapses soon.
 */
export const PERSON_WAIT_TTL_MS = 5_000;
/**
 * A window's place for the messages a person queued in its composer while a
 * turn runs (notePersonQueued): `queued:<window key>`. The window sends them
 * when that turn ends; the place holds the queue until then.
 */
export const QUEUED_PLACE_PREFIX = 'queued:';
/** Window keys: what a window mints, nothing longer (they are map keys). */
export const QUEUED_PLACE_KEY = /^[A-Za-z0-9_-]{1,64}$/;
/** Windows that may keep a queued place on one chat at once. */
export const MAX_QUEUED_PLACES = 8;

/** whenFree's one abort listener and one shutdown reaction, made once per call and removed by dispose. */
export function oneShotEnder(hub: Pick<ChatHubCore, 'shutdownWaiters'>, signal?: AbortSignal): { promise: Promise<'shutdown' | 'aborted'>; dispose: () => void } {
  let end!: (reason: 'shutdown' | 'aborted') => void;
  const promise = new Promise<'shutdown' | 'aborted'>((resolve) => { end = resolve; });
  const onAbort = () => end('aborted');
  const onShutdown = () => end('shutdown');
  signal?.addEventListener('abort', onAbort, { once: true });
  hub.shutdownWaiters.add(onShutdown);
  return {
    promise,
    dispose: () => {
      signal?.removeEventListener('abort', onAbort);
      hub.shutdownWaiters.delete(onShutdown);
    },
  };
}

/** A one-shot freeWaiters entry for whenFree; dispose removes it whether or not it fired. */
export function nextReleaseSignal(hub: Pick<ChatHubCore, 'freeWaiters'>, chatId: string): { promise: Promise<void>; dispose: () => void } {
  let waiters = hub.freeWaiters.get(chatId);
  if (!waiters) {
    waiters = new Set();
    hub.freeWaiters.set(chatId, waiters);
  }
  let fire!: () => void;
  const promise = new Promise<void>((resolve) => { fire = resolve; });
  const entry = () => fire();
  waiters.add(entry);
  return {
    promise,
    dispose: () => {
      const current = hub.freeWaiters.get(chatId);
      if (!current) return;
      current.delete(entry);
      if (current.size === 0) hub.freeWaiters.delete(chatId);
    },
  };
}

/**
 * Waits for a person's turn (its activeTurnCompletions entry) to end, or
 * for the cancel timeout to force-finish it: a stuck runtime iterator can
 * leave that promise pending for good, and the queue behind it must go on.
 */
export async function awaitForeground(hub: Pick<ChatHubCore, 'forceReleaseWaiters'>, chatId: string, foreground: Promise<void>): Promise<void> {
  let waiters = hub.forceReleaseWaiters.get(chatId);
  if (!waiters) {
    waiters = new Set();
    hub.forceReleaseWaiters.set(chatId, waiters);
  }
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  waiters.add(release);
  try {
    await Promise.race([foreground.catch(() => {}), released]);
  } finally {
    const current = hub.forceReleaseWaiters.get(chatId);
    current?.delete(release);
    if (current?.size === 0) hub.forceReleaseWaiters.delete(chatId);
  }
}

/** A person's turn began here: every window's queued place has been served, or renews itself. */
export function dropQueuedPlaces(hub: Pick<ChatHubCore, 'waitingPeople'>, chatId: string): void {
  const waiting = hub.waitingPeople.get(chatId);
  if (!waiting) return;
  for (const key of [...waiting.keys()]) if (key.startsWith(QUEUED_PLACE_PREFIX)) waiting.delete(key);
  if (waiting.size === 0) hub.waitingPeople.delete(chatId);
}

/** When the last live place of a person's waiting send on this chat lapses, or null; drops lapsed places. */
export function personWaitingUntil(hub: Pick<ChatHubCore, 'waitingPeople'>, chatId: string): number | null {
  const waiting = hub.waitingPeople.get(chatId);
  if (!waiting) return null;
  const now = Date.now();
  let until: number | null = null;
  for (const [turnId, expiresAt] of waiting) {
    if (expiresAt <= now) waiting.delete(turnId);
    else if (until === null || expiresAt > until) until = expiresAt;
  }
  if (waiting.size === 0) hub.waitingPeople.delete(chatId);
  return until;
}

/** A person's send began or was stopped: it keeps no place, and the queue holding for it looks again. */
export function dropPersonWaiting(hub: Pick<ChatHubCore, 'waitingPeople' | 'personGates'>, chatId: string, turnId: string): void {
  const waiting = hub.waitingPeople.get(chatId);
  if (waiting?.delete(turnId) && waiting.size === 0) hub.waitingPeople.delete(chatId);
  hub.personGates.get(chatId)?.();
}

/**
 * Run when a queued backend-requested turn's place comes up, before it is
 * asked shouldStart or anything is saved. A person's turn running here ends
 * first. Then, while a person's send waits (notePersonWaiting), the queue
 * holds for it until it has begun and ended, or its place lapsed. It holds
 * for nobody when this turn is already committed (a retry of a turn that
 * began before a restart runs under its durable identity as it is), when a
 * runtime self-turn is queued (the runtime already runs that turn, so a
 * person's prompt would wait on it), or at shutdown.
 */
export async function yieldToPeople(
  hub: Pick<ChatHubCore, 'activeTurnCompletions' | 'forceReleaseWaiters' | 'waitingPeople' | 'personGates' | 'shuttingDown'
    | 'queuedRuntimeSelfTurns' | 'lookupDurableTurn' | 'noteMaybeFree'>,
  chatId: string,
  turnId: string,
): Promise<void> {
  let ended: Promise<void> | undefined;
  for (;;) {
    const foreground = hub.activeTurnCompletions.get(chatId);
    if (foreground && foreground !== ended) {
      await awaitForeground(hub, chatId, foreground);
      ended = foreground;
      continue;
    }
    const until = personWaitingUntil(hub, chatId);
    if (until === null || !mayHoldQueueFor(hub, chatId, turnId)) return;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        if (hub.personGates.get(chatId) === wake) {
          hub.personGates.delete(chatId);
          hub.noteMaybeFree(chatId);
        }
        resolve();
      };
      const timer = setTimeout(wake, Math.max(0, until - Date.now()));
      timer.unref?.();
      hub.personGates.set(chatId, wake);
    });
  }
}

function mayHoldQueueFor(hub: Pick<ChatHubCore, 'shuttingDown' | 'queuedRuntimeSelfTurns' | 'lookupDurableTurn'>, chatId: string, turnId: string): boolean {
  return !hub.shuttingDown
    && !hub.queuedRuntimeSelfTurns.get(chatId)
    && hub.lookupDurableTurn(turnId) === null;
}
