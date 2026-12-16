/**
 * Subscribing to a chat's turns: the replay of the logs the hub still holds,
 * then the live frames. A foreground route attaches to one turn; a window's
 * background feed replays from its cursors, with a gap barrier where the
 * hub's ring no longer reaches them. Private turns are never replayed.
 */
import type { BackgroundCursor, BackgroundSubscribeOptions, BackgroundSubscriber, HubSubscriber } from './chatHubTypes';
import type { ChatHubCore } from './chatHubCore';
import { pendingInteractionRecovery, replayableLogs, subscribersFor, type TurnLog } from './chatTurnLog';

type ReplayCore = Pick<ChatHubCore, 'turns' | 'retainedTurns' | 'subscribers'>;

export function subscribeChat(
  hub: ReplayCore,
  chatId: string,
  sub: HubSubscriber,
  opts: { fromTurnId?: string; fromSeq?: number } = {},
): () => void {
  const set = subscribersFor(hub, chatId);
  set.add(sub);
  // Generic internal subscribers retain historical all-turn semantics.
  // Public foreground routes use subscribeTurn() below, which is strictly
  // foreground-only and pinned to a concrete turn id.
  const logs = replayableLogs(hub, chatId).filter((log) => !log.private);
  if (logs.length > 0) {
    const matchingIndex = opts.fromTurnId
      ? logs.findIndex((log) => log.turnId === opts.fromTurnId)
      : -1;
    const startIndex = matchingIndex >= 0 ? matchingIndex : logs.length - 1;
    for (let index = startIndex; index < logs.length; index += 1) {
      const log = logs[index];
      const fromSeq = index === matchingIndex ? opts.fromSeq ?? 0 : 0;
      for (const { seq, ev } of log.events) {
        if (seq >= fromSeq) sub.send(ev);
      }
    }
  }
  return () => {
    set.delete(sub);
    if (set.size === 0) hub.subscribers.delete(chatId);
  };
}

export function subscribeBackgroundFeed(
  hub: Pick<ChatHubCore, 'turns' | 'retainedTurns' | 'backgroundSubscribers'>,
  sub: BackgroundSubscriber,
  opts: BackgroundSubscribeOptions = {},
): () => void {
  const cursors = opts.cursors ?? {};
  const durableCursors = opts.durableCursors ?? {};
  const chatIds = new Set([
    ...hub.retainedTurns.keys(),
    ...hub.turns.keys(),
    ...Object.keys(cursors),
  ]);
  const gaps: Array<{ chatId: string; cursor: BackgroundCursor }> = [];
  const replayPlans: Array<{
    chatId: string;
    logs: TurnLog[];
    replayCursor?: BackgroundCursor;
    startIndex: number;
  }> = [];
  for (const chatId of chatIds) {
    // retainedTurns is append-only oldest→newest. Current is newer than a
    // retained predecessor; preserve that order so reconnect never sends a
    // prior turn after a later turn has advanced the reducer watermark.
    // Private turns (a check-in) are never replayed to anyone.
    const logs = replayableLogs(hub, chatId).filter((log) => !log.private);
    const cursor = cursors[chatId];
    let replayCursor = cursor;
    let startIndex = 0;
    if (cursor) {
      const matchingIndex = logs.findIndex((log) => log.turnId === cursor.turnId);
      if (matchingIndex < 0) {
        const durable = durableCursors[chatId];
        const durableIsNotAhead = durable
          && durable.turnId === cursor.turnId
          && durable.seq <= cursor.seq;
        if (!durable || durableIsNotAhead) continue;
        gaps.push({ chatId, cursor: durable });

        // SQLite is authoritative through durable.seq. Continue with any
        // newer in-memory frames after the frontend has installed that
        // snapshot. If the durable turn itself has already left the ring,
        // there is no safe tail to replay.
        const durableIndex = logs.findIndex((log) => log.turnId === durable.turnId);
        if (durableIndex < 0) continue;
        startIndex = durableIndex;
        replayCursor = durable;
      } else {
        startIndex = matchingIndex;
      }
    }
    replayPlans.push({ chatId, logs, replayCursor, startIndex });
  }

  // Gap is a graph/state barrier, not merely another chat event. Emit every
  // barrier before any ordinary replay frame so a newly discovered child is
  // installed by the frontend before that child's turn/interaction frames
  // can arrive. This also makes cross-chat replay independent of Map
  // insertion order.
  for (const { chatId, cursor } of gaps) {
    sub.gap?.(chatId, cursor);
  }

  for (const { chatId, logs, replayCursor, startIndex } of replayPlans) {
    if (replayCursor) {
      const cursorLog = logs.find((log) =>
        log.turnId === replayCursor!.turnId
        && (log.selfInitiated || sub.includeForeground)
        && log.status === 'active'
        && (sub.ownerUserId === undefined || sub.ownerUserId === log.ownerUserId),
      );
      if (cursorLog) {
        for (const event of pendingInteractionRecovery(cursorLog, replayCursor.seq)) {
          sub.send(chatId, event, cursorLog.selfInitiated);
        }
      }
    }
    for (let index = startIndex; index < logs.length; index += 1) {
      const log = logs[index];
      if (!log.selfInitiated && !sub.includeForeground) continue;
      if (sub.ownerUserId !== undefined && sub.ownerUserId !== log.ownerUserId) continue;
      const fromSeq = replayCursor && index === startIndex ? replayCursor.seq + 1 : 0;
      for (const { seq, ev } of log.events) {
        if (seq >= fromSeq) sub.send(chatId, ev, log.selfInitiated);
      }
    }
  }
  // Replay is synchronous; registering only after it succeeds avoids
  // leaking a subscriber when its writer throws before a detach callback can
  // be returned to the route.
  hub.backgroundSubscribers.add(sub);
  return () => hub.backgroundSubscribers.delete(sub);
}

export function subscribeForegroundTurn(
  hub: ReplayCore,
  chatId: string,
  turnId: string,
  sub: HubSubscriber,
  fromSeq = 0,
): (() => void) | null {
  const log = replayableLogs(hub, chatId).find((candidate) =>
    candidate.turnId === turnId && !candidate.selfInitiated,
  );
  if (!log) return null;
  const guarded: HubSubscriber = {
    send: (event) => {
      if (event.data.turnId === turnId) sub.send(event);
    },
    close: () => sub.close(),
  };
  const set = subscribersFor(hub, chatId);
  set.add(guarded);
  for (const { seq, ev } of log.events) {
    if (seq >= fromSeq) guarded.send(ev);
  }
  if (log.status !== 'active') guarded.close();
  return () => {
    set.delete(guarded);
    if (set.size === 0) hub.subscribers.delete(chatId);
  };
}
