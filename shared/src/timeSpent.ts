/**
 * Time spent (Profile › time): how long the user had each item in front of
 * them. A window beats every TIME_BEAT_INTERVAL_MS while the user is there;
 * the backend joins one window's beats on one item into a span
 * (backend/src/services/timeSpent.ts, the heartbeat merge of ActivityWatch's
 * data model).
 */

/** What an item is: a thread (a root chat and its branches), a Page, a mock (mocks/<name>, through a file preview), a file, a web page, a review, a terminal, a workflow run, or Today. */
export type TimeItemKind = 'thread' | 'page' | 'mock' | 'file' | 'web' | 'review' | 'terminal' | 'workflow' | 'today';

export const TIME_ITEM_KINDS: readonly TimeItemKind[] = ['thread', 'page', 'mock', 'file', 'web', 'review', 'terminal', 'workflow', 'today'];

export interface TimeItem {
  /** What counts as one item: `thread:<root node id>`, `page:<page id>`, `mock:<name>`, `file:<path>`, … */
  key: string;
  kind: TimeItemKind;
  title: string;
  /** The item's workspace on the backend the beat goes to; null for Today. */
  workspaceId: string | null;
}

/** POST /api/profile/time/beat. */
export interface TimeBeatInput {
  windowId: string;
  item: TimeItem;
  /**
   * The user left the item (switched, the window lost focus, or stopped
   * acting): the span ends `idleMs` before now, at the last input.
   */
  end?: { idleMs: number };
}

/** One item's time in the range asked for. */
export interface TimeSpentItem extends TimeItem {
  ms: number;
}

/** GET /api/profile/time?from=&to= */
export interface TimeSpentSnapshot {
  from: number;
  to: number;
  totalMs: number;
  /** Longest first. */
  items: TimeSpentItem[];
  /** For a range of a day or less: when each item was in front of the user, in order, overlaps removed. */
  spans: Array<{ key: string; start: number; end: number }>;
}

export const TIME_BEAT_INTERVAL_MS = 30_000;
/** No input for this long: the user is away, and the span ends at the last input (ActivityWatch's AFK default). */
export const TIME_IDLE_MS = 3 * 60_000;
/** Beats this close on one item from one window join into one span. */
export const TIME_PULSE_MS = TIME_BEAT_INTERVAL_MS * 2 + 5_000;

export const TIME_LIMITS = {
  keyMax: 400,
  titleMax: 200,
  windowIdMax: 128,
  /** The longest range one read covers. */
  rangeMaxMs: 400 * 24 * 60 * 60_000,
  /** A range this short or shorter also returns its spans. */
  spansRangeMaxMs: 36 * 60 * 60_000,
  spansMax: 2_000,
} as const;
