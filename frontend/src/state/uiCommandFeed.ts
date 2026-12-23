/**
 * Whether each backend connection tells this window when an agent left it a
 * command to claim (`ui_command_waiting` frames on the background feed,
 * shared/src/uiCommands.ts). The first frame of a feed attempt says so; from
 * then on the claim in useLinkOpening waits for the next one instead of asking
 * every two seconds. An attempt that ends takes that back until the next one
 * says it again, and a backend from before the frame never does. A leaf
 * module: the feed parser (services/api/stream.ts) writes here.
 */

export interface UiCommandFeed {
  /** The backend sent a frame. */
  waiting(): void;
  /** The attempt ended. */
  close(): void;
}

const announcing = new Map<string, UiCommandFeed>();
const listeners = new Set<(connectionId: string) => void>();

function changed(connectionId: string): void {
  for (const listener of [...listeners]) {
    try {
      listener(connectionId);
    } catch {
      // A failing reader must not stop the feed.
    }
  }
}

/** One background feed attempt of `connectionId`. */
export function openUiCommandFeed(connectionId: string): UiCommandFeed {
  const feed: UiCommandFeed = {
    waiting() {
      announcing.set(connectionId, feed);
      changed(connectionId);
    },
    close() {
      // A newer attempt may already have announced itself.
      if (announcing.get(connectionId) !== feed) return;
      announcing.delete(connectionId);
      changed(connectionId);
    },
  };
  return feed;
}

/** The connection's open feed announces waiting commands. */
export const uiCommandsAnnounced = (connectionId: string): boolean => announcing.has(connectionId);

/** Hears of a waiting command, and of a feed that ended: both are reasons to claim now. */
export function subscribeUiCommands(listener: (connectionId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
