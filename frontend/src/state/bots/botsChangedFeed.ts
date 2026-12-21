import { isBotsChangedEvent, type BotsChangedEvent } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';

/**
 * `bots_changed` frames from the background feed (services/api/stream.ts),
 * for the Bot stores. Bots live on the backend serving this window, so only
 * its feed counts; another machine's frames are dropped. An invalidation
 * only: listeners refetch what it names. A feed that opens again may have
 * missed some, so listeners hear that too and refetch what they hold.
 */

type Listener = { changed: (event: BotsChangedEvent) => void; reopened: () => void };

const listeners = new Set<Listener>();

export function subscribeBotsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One frame's data. Malformed frames are ignored like other control frames. */
export function receiveBotsChangedFrame(connectionId: string, data: string): void {
  if (connectionId !== LOCAL_BACKEND_CONNECTION_ID) return;
  let event: unknown;
  try { event = JSON.parse(data); } catch { return; }
  if (!isBotsChangedEvent(event)) return;
  for (const listener of [...listeners]) listener.changed(event);
}

/** The feed (re)opened: frames sent while it was down are lost. */
export function receiveBotsFeedOpened(connectionId: string): void {
  if (connectionId !== LOCAL_BACKEND_CONNECTION_ID) return;
  for (const listener of [...listeners]) listener.reopened();
}
