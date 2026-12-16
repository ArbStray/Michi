/**
 * Stop: the cancel phases a turn shows (requested, acknowledged), the
 * reservation that keeps a turn Stop beat from starting, the cancel
 * listeners, and the timeout that force-finishes a turn whose runtime never
 * ends. A renderer disconnect calls none of this.
 */
import { CHAT_STREAM_EVENTS } from "michi-shared";
import { log as appLog } from "../services/logger";
import { CANCEL_TIMEOUT_MS } from "../config/constants";
import type { ChatHubCore } from './chatHubCore';
import { dropPersonWaiting } from './chatHubAdmission';
import { append, scheduleEvict, type TurnLog } from './chatTurnLog';
import { finishWithDone } from './chatTurnFinish';

type CancelCore = Pick<ChatHubCore, 'turns' | 'retainedTurns' | 'retentionMs' | 'subscribers' | 'backgroundSubscribers' | 'activeSessions'
  | 'activeTurnCompletions' | 'forceReleaseWaiters' | 'waitingPeople' | 'personGates' | 'cancelledTurnIds' | 'cancelRequestedAt'
  | 'cancelTimers' | 'cancelListeners' | 'persistence' | 'turnFinalizedListeners' | 'noteMaybeFree'>;

export function cancelTurn(hub: CancelCore, chatId: string, requestedTurnId?: string): boolean {
  // A person's send stopped while it waited gives up its place at once; nothing else is cancelled for it.
  if (requestedTurnId) dropPersonWaiting(hub, chatId, requestedTurnId);
  const log = hub.turns.get(chatId);
  if (!log || log.status !== "active") {
    if (requestedTurnId) {
      reserveCancellation(hub, requestedTurnId);
      notifyCancel(hub, chatId, requestedTurnId);
    }
    return false;
  }
  const turnId = requestedTurnId ?? log.turnId;
  if (turnId !== log.turnId) {
    // Stop for a send still waiting behind the active turn (409 turn_active):
    // the active turn keeps running, and the waiting one must never start.
    reserveCancellation(hub, turnId);
    notifyCancel(hub, chatId, turnId);
    return false;
  }
  hub.cancelledTurnIds.add(log.turnId);
  hub.cancelRequestedAt.set(log.turnId, Date.now());
  try {
    hub.persistence.stopRequested?.(log.turnId);
  } catch (error) {
    appLog.warn("chat", "stop request not recorded", { turnId: log.turnId, error: error instanceof Error ? error.message : String(error) });
  }
  append(hub, chatId, log, {
    event: CHAT_STREAM_EVENTS.cancelPhase,
    data: {
      phase: "requested",
      source: "michi_simulated",
      confidence: "projected",
      nativeMethod: "cancel",
    },
  });
  const session = hub.activeSessions.get(chatId);
  void Promise.resolve(session ? session.cancel() : log.selfCancel?.()).then((ack) => {
    const current = hub.turns.get(chatId);
    if (!current || current.turnId !== log.turnId || current.status !== "active") return;
    if (ack && typeof ack === "object" && ack.acknowledged === true) {
      append(hub, chatId, current, {
        event: CHAT_STREAM_EVENTS.cancelPhase,
        data: {
          phase: "acknowledged",
          // Provenance comes from the runtime, not from the fact that an ack
          // arrived. Kiro's ACP notify and Claude's confirmed process death
          // are `inferred`; only Codex/Pi have a real interrupt response.
          source: ack.source ?? "native",
          confidence: ack.confidence ?? "native",
          nativeMethod: ack.nativeMethod ?? "cancel",
        },
      });
    }
  }).catch(() => {});
  // Start a force-finish timer: if the streaming generator does not end
  // within the deadline, force the turn into a terminal state so the chat
  // is never stuck on "Cancel requested" indefinitely.
  scheduleCancelTimeout(hub, chatId, log);
  notifyCancel(hub, chatId, log.turnId);
  return true;
}

function notifyCancel(hub: Pick<ChatHubCore, 'cancelListeners'>, chatId: string, turnId: string): void {
  for (const listener of hub.cancelListeners) {
    try {
      listener({ chatId, turnId });
    } catch (err) {
      appLog.warn('chat', 'cancel listener failed', { chatId, turnId, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/** A Stop that beat its turn's start: startTurn refuses that id until retention ends. */
function reserveCancellation(hub: Pick<ChatHubCore, 'cancelledTurnIds' | 'cancelRequestedAt' | 'retentionMs'>, turnId: string): void {
  hub.cancelledTurnIds.add(turnId);
  hub.cancelRequestedAt.set(turnId, Date.now());
  const expiry = setTimeout(() => {
    hub.cancelledTurnIds.delete(turnId);
    hub.cancelRequestedAt.delete(turnId);
  }, hub.retentionMs);
  expiry.unref?.();
}

function scheduleCancelTimeout(hub: CancelCore, chatId: string, log: TurnLog): void {
  // Clear any previous timer for this chat (idempotent cancel).
  const prev = hub.cancelTimers.get(chatId);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(async () => {
    hub.cancelTimers.delete(chatId);
    const current = hub.turns.get(chatId);
    if (!current || current.turnId !== log.turnId || current.status !== "active") return;
    appLog.warn('chat', 'cancel timeout: force-finishing stuck turn', {
      turnId: log.turnId,
      nodeId: log.nodeId,
      elapsedMs: Date.now() - (log.snapshot.startedAt ?? 0),
    });
    try {
      await finishWithDone(hub, chatId, current, 'cancelled');
    } catch (err) {
      appLog.warn('chat', 'cancel timeout force-finish failed', {
        turnId: log.turnId,
        nodeId: log.nodeId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    if (hub.turns.get(chatId) !== current) return;
    // Clean up the active session reference so isActive() returns false.
    hub.activeSessions.delete(chatId);
    // The stuck runTurn may never settle: let go of the chat's claim, so
    // whenFree resolves and the queued turns waiting on it go on (awaitForeground).
    // Its late done.then deletes the entry only while it is still its own.
    if (current.done && hub.activeTurnCompletions.get(chatId) === current.done) {
      hub.activeTurnCompletions.delete(chatId);
    }
    for (const release of [...hub.forceReleaseWaiters.get(chatId) ?? []]) release();
    // A stuck self-turn's queue lets go too, so its pending self-turn stops refusing people.
    current.releaseSelfTurnQueue?.();
    hub.noteMaybeFree(chatId);
    for (const sub of hub.subscribers.get(chatId) ?? []) {
      try { sub.close(); } catch { /* ignore */ }
    }
    scheduleEvict(hub, chatId, current);
  }, CANCEL_TIMEOUT_MS);
  timer.unref?.();
  hub.cancelTimers.set(chatId, timer);
}

export function clearCancelTimer(hub: Pick<ChatHubCore, 'cancelTimers'>, chatId: string): void {
  const timer = hub.cancelTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    hub.cancelTimers.delete(chatId);
  }
}
