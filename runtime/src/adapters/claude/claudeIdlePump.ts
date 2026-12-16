/**
 * The idle pump of a Claude session: the turns the CLI starts on its own
 * (a background task's completion) while no other owner holds the session.
 */
import type { NormalizedEvent } from '../../contract/events';
import type { SessionState } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { retireProcess } from './claudeSessionProcess';

type PumpCore = ClaudeSessionCore;

/**
 * Background loop that drains events pushed to the queue while the session
 * is idle (no active send/warmInit). When it detects the start of a
 * self-initiated turn, it emits the events via selfTurnCallback.
 *
 * Coordination with every other turn owner (takeTurn):
 *   - claiming the turn closes idleGate and wakes a pump waiting in pull()
 *   - idlePump awaits idleGate.wait() before each pull()
 *   - releasing the turn opens idleGate again
 *
 * The pump auto-stops when the session is disposed or crashed.
 */
export function startIdlePump(s: PumpCore): void {
  if (s.idlePumpRunning) return;
  s.idlePumpRunning = true;

  const run = async () => {
    while (s.state !== 'disposed' && s.state !== 'crashed') {
      await s.idleGate.wait();
      if ((s.state as SessionState) === 'disposed' || (s.state as SessionState) === 'crashed') break;
      // Re-check gate: due to microtask ordering, the gate may have been
      // re-closed between wait() resolving and this continuation running.
      if (!s.idleGate.isOpen) continue;

      const ev = await s.queue.pull();
      if ((s.state as SessionState) === 'disposed' || (s.state as SessionState) === 'crashed') break;
      if (ev === null) {
        // null means either queue disposed or send() interrupted us.
        // If queue is disposed, exit. Otherwise loop back to gate.wait().
        if (s.queue.isDisposed) break;
        continue;
      }

      // Heartbeats in idle are noise — skip
      if (ev.kind === 'heartbeat') continue;

      // A real event arrived while idle → self-initiated turn. Claim the
      // session's turn before yielding the first frame, synchronously, so a
      // racing send() cannot interrupt the self iterator's queue waiter.
      try {
        s.takeTurn('self');
      } catch {
        // Race: another owner claimed the turn between our pull() and this
        // point. Push the event back so its owner can drain it, then loop
        // back to gate.wait(), which blocks: that owner closed the gate.
        s.queue.pushFront(ev);
        continue;
      }
      const controller = s.turnAbort ?? new AbortController();
      s.turnAbort = controller;
      let completed = false;
      try {
        s.state = 'in_turn';
        s.lastUsedAt = Date.now();
        s.turnPermissionMode = s.host.permissions.mode(s.owner, s.ownerUserId);

        // Build an async iterator that yields this first event + rest of
        // turn. The pump MUST await full consumption before releasing the
        // mutex — EventQueue has a single waiter slot.
        let drainResolve!: () => void;
        const drainDone = new Promise<void>((r) => { drainResolve = r; });
        const firstEvent = ev;
        const queue = s.queue;
        // A native result can arrive before the SDK's interrupt ACK. Keep
        // the self-turn owned until both settle, just as send() does, so a
        // later send/cancel cannot accidentally operate on this cancellation.
        const settleTerminal = async (event: Extract<NormalizedEvent, { kind: 'turn_end' }>): Promise<NormalizedEvent> => {
          if (s.cancellation) await s.cancellation;
          completed = true;
          return controller.signal.aborted ? { ...event, stopReason: 'cancelled' } : event;
        };
        async function* selfTurnIterator(): AsyncIterableIterator<NormalizedEvent> {
          try {
            yield firstEvent.kind === 'turn_end' ? await settleTerminal(firstEvent) : firstEvent;
            if (firstEvent.kind === 'turn_end') return;
            for await (const next of queue.drainUntilTurnEnd()) {
              if (next.kind === 'runtime_error') {
                // Settle before yielding: a consumer that stops at the error
                // (ChatHub throws on it) never resumes this generator, and an
                // unsettled turn would retire a healthy process.
                const terminal = queue.takeBufferedThroughTurnEnd();
                const settled = terminal ? await settleTerminal(terminal) : null;
                yield next;
                if (settled) {
                  yield settled;
                  return;
                }
                continue;
              }
              yield next.kind === 'turn_end' ? await settleTerminal(next) : next;
            }
          } finally {
            drainResolve();
          }
        }

        const events = selfTurnIterator();
        if (!s.selfTurnCallback) {
          for await (const discard of events) void discard;
        } else {
          try {
            s.selfTurnCallback({
              chatId: s.id,
              owner: s.owner,
              ownerUserId: s.ownerUserId,
              events,
            });
          } catch (err) {
            // A synchronous callback failure must still release the pump's
            // single waiter; consume the already-claimed runtime turn.
            for await (const discard of events) void discard;
            throw err;
          }
          await drainDone;
        }

        s.lastUsedAt = Date.now();
      } finally {
        // A consumer can return early after durable cancellation/failure.
        // It does not prove that the native self-turn stopped.
        const stateAfterDrain = s.state as SessionState;
        if (!completed && stateAfterDrain !== 'crashed' && stateAfterDrain !== 'disposed') {
          controller.abort();
          await retireProcess(s).catch(() => {});
        }
        if (s.cancellation) await s.cancellation;
        if (s.turnAbort === controller) s.turnAbort = null;
        if (completed && s.state === 'in_turn') s.state = 'idle';
        s.releaseTurn();
      }
    }
    s.idlePumpRunning = false;
  };

  run().catch((err) => {
    console.warn('[ClaudeSession] idle pump error:', err);
    s.idlePumpRunning = false;
  });
}
