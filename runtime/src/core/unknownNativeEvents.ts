import type { RuntimeObservability } from '../contract/host';

export type NativeEventObservability = Pick<RuntimeObservability, 'log'>;

/** Kind names come off the wire: both their length and their number are bounded. */
const MAX_KIND_CHARS = 120;
const MAX_KINDS = 200;
const OVERFLOW_KIND = '<other>';
const MAX_PAYLOAD_KEYS = 20;
const MAX_KEY_CHARS = 80;

const counts = new Map<string, number>();
const logged = new Set<string>();
const keyOf = (runtimeId: string, nativeKind: string) => `${runtimeId}\u0000${nativeKind}`;

/**
 * A native event, method or update kind the runtime's translator does not
 * handle and does not list as ignored. Counted process-wide, across sessions
 * and turns; the first one of each (runtime id, kind) seen with an
 * observability port is logged as a warning with the payload's top-level
 * keys. Payload values are never read or retained.
 */
export function reportUnknownNativeEvent(
  runtimeId: string,
  nativeKind: string,
  payload: unknown,
  observability: NativeEventObservability | undefined,
): void {
  let kind = nativeKind.slice(0, MAX_KIND_CHARS);
  if (!counts.has(keyOf(runtimeId, kind)) && counts.size >= MAX_KINDS) kind = OVERFLOW_KIND;
  const key = keyOf(runtimeId, kind);
  counts.set(key, (counts.get(key) ?? 0) + 1);
  if (!observability || logged.has(key)) return;
  logged.add(key);
  const payloadKeys = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? Object.keys(payload).sort().slice(0, MAX_PAYLOAD_KEYS).map((name) => name.slice(0, MAX_KEY_CHARS))
    : [];
  observability.log('warn', 'runtime', 'Unhandled native event', { runtimeId, nativeKind: kind, payloadKeys });
}

/** Per-kind counts for diagnostics, a detached copy. */
export function unknownNativeEventCounts(): Array<{ runtimeId: string; nativeKind: string; count: number }> {
  return Array.from(counts, ([key, count]) => {
    const [runtimeId, nativeKind] = key.split('\u0000');
    return { runtimeId, nativeKind, count };
  });
}
