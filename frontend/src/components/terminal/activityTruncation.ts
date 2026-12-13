// Truncation for the Activity view: show only the most recent N trees by
// default, with a "Show more" toggle. Activity is a "what's moving lately"
// lens, not an archive — anything older belongs to Structure view / search.

/** Trees rendered before the first "Show more". */
export const ACTIVITY_PREVIEW_LIMIT = 20;
/** Trees revealed per "Show more" click. */
export const ACTIVITY_PAGE_SIZE = 20;

export interface TruncatedBuckets<K extends string, T> {
  /** Buckets in `order`, each holding only the items that survived the cap. Empty buckets are omitted. */
  visible: Map<K, T[]>;
  /** Items removed by the cap across all non-exempt buckets. */
  hidden: number;
}

/**
 * Walk buckets in `order`, keeping the first `limit` items across all
 * non-exempt buckets. Exempt buckets (e.g. `now`) are passed through whole and
 * never count toward the cap — a streaming tree must always be visible.
 *
 * `groups` is expected to already be sorted (bucket priority, then recency),
 * so keeping the head of the walk equals keeping the most recent trees.
 */
export function truncateActivityBuckets<K extends string, T>(
  groups: ReadonlyMap<K, readonly T[]>,
  order: readonly K[],
  limit: number,
  exempt: ReadonlySet<K>,
): TruncatedBuckets<K, T> {
  const visible = new Map<K, T[]>();
  let counted = 0;
  let hidden = 0;
  for (const bucket of order) {
    const items = groups.get(bucket);
    if (!items || items.length === 0) continue;
    if (exempt.has(bucket)) {
      visible.set(bucket, [...items]);
      continue;
    }
    const room = Math.max(0, limit - counted);
    const kept = items.slice(0, room);
    counted += kept.length;
    hidden += items.length - kept.length;
    if (kept.length > 0) visible.set(bucket, kept);
  }
  return { visible, hidden };
}

/**
 * The smallest `limit` under which `truncateActivityBuckets` keeps the first
 * item `matches` accepts; 0 when an exempt bucket holds it or none matches.
 */
export function limitShowing<K extends string, T>(
  groups: ReadonlyMap<K, readonly T[]>,
  order: readonly K[],
  exempt: ReadonlySet<K>,
  matches: (item: T) => boolean,
): number {
  let counted = 0;
  for (const bucket of order) {
    for (const item of groups.get(bucket) ?? []) {
      if (exempt.has(bucket)) {
        if (matches(item)) return 0;
        continue;
      }
      counted += 1;
      if (matches(item)) return counted;
    }
  }
  return 0;
}

/** Job rows Recent's Scheduled section shows when it opens (owner 2026-12-08). */
export const SCHEDULED_PREVIEW_LIMIT = 5;
/** Job rows each "Show N more" brings in. */
export const SCHEDULED_PAGE_SIZE = 10;

export interface CappedRows<T> {
  /** The rows to render, in their order. */
  shown: T[];
  /** Rows behind "Show more". */
  hidden: number;
}

/**
 * The rows a capped list renders, in order: every row `exempt` accepts (it
 * waits on the user or the agent, never hidden, as Recent's Unread and Now
 * buckets are not), the first `limit` of the others, and the row `kept`
 * accepts (the open conversation's) wherever it falls. One row over the cap
 * is rendered instead of a "Show 1 more" in its place, as By workspace does.
 */
export function capRows<T>(
  items: readonly T[],
  limit: number,
  exempt: (item: T) => boolean,
  kept: (item: T) => boolean,
): CappedRows<T> {
  const countable = items.reduce((n, item) => (exempt(item) ? n : n + 1), 0);
  const room = countable - limit === 1 ? limit + 1 : limit;
  const shown: T[] = [];
  let counted = 0;
  let hidden = 0;
  for (const item of items) {
    if (exempt(item)) {
      shown.push(item);
    } else if (counted < room) {
      counted += 1;
      shown.push(item);
    } else if (kept(item)) {
      shown.push(item);
    } else {
      hidden += 1;
    }
  }
  return { shown, hidden };
}
