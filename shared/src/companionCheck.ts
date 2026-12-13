/**
 * A Check now as it runs, and the last one (Today's refresh, owner
 * 2026-12-01): which sources it reads, the item each reads one at a time
 * (a CR's details), and what each stored, by item id. Today keeps its rows
 * on screen and marks each where it stands (reading, the same, changed,
 * new, resolved, not read), then sums them up.
 *
 * The backend sends it on the change feed as its own event
 * (COMPANION_CHECK_SSE_EVENT), which bumps no revision and asks no window to
 * read the snapshot again; the snapshot's status carries the newest too
 * (CompanionStatusDto.check), for a window that opens or reconnects in the
 * middle. A scheduled poll makes none: only Check now does.
 */

import type { CompanionConfigurableSource } from './companion';
import { COMPANION_CONFIGURABLE_SOURCES } from './companion';

/** SSE event name of a Check now's progress on GET /companion/events. */
export const COMPANION_CHECK_SSE_EVENT = 'companion_check';

/** The most item ids each list of a source carries; the rest are left out (their rows just settle). */
export const COMPANION_CHECK_IDS_MAX = 200;

/**
 * Where one source stands in the check: `queued` (its turn on its MCP server
 * has not come), `running`, `ok`, `error` (it could not read; `detail` says
 * why), `skipped` (turned off meanwhile).
 */
export type CompanionCheckSourceState = 'queued' | 'running' | 'ok' | 'error' | 'skipped';

export const COMPANION_CHECK_SOURCE_STATES: readonly CompanionCheckSourceState[] = Object.freeze(['queued', 'running', 'ok', 'error', 'skipped']);

export interface CompanionCheckSource {
  kind: CompanionConfigurableSource;
  state: CompanionCheckSourceState;
  /** How many items this poll reads one at a time, once it knows; null for a source that reads all in one call. */
  total: number | null;
  /** How many of those it has read. */
  done: number;
  /** The items it reads now, a few at once (CompanionItemDto.itemKey); empty between reads and for a source that reads all in one call. */
  reading: string[];
  /** A short, user-safe reason for `error` and `skipped`. */
  detail: string | null;
  /** What the poll stored, once `ok`: item ids it changed, created, resolved, and read as they were. */
  changed: string[];
  created: string[];
  resolved: string[];
  unchanged: string[];
}

/**
 * Michi's own look after the sources (a check-in): `waiting` for them,
 * `running`, `done`, or `none` (the sources were done and no check-in
 * started).
 */
export type CompanionCheckLook = 'waiting' | 'running' | 'done' | 'none';

export const COMPANION_CHECK_LOOKS: readonly CompanionCheckLook[] = Object.freeze(['waiting', 'running', 'done', 'none']);

export interface CompanionCheckDto {
  id: string;
  /** Bumps with every change in this process: of two copies of one check, the higher is newer. */
  seq: number;
  startedAt: number;
  /** When every source had finished; null while any is queued or running. */
  finishedAt: number | null;
  sources: CompanionCheckSource[];
  look: CompanionCheckLook;
}

/** Of two copies, the one to keep: a later check, or the same check at a higher seq. */
export function newerCompanionCheck(current: CompanionCheckDto | null, next: CompanionCheckDto | null): CompanionCheckDto | null {
  if (!next) return current;
  if (!current) return next;
  if (next.id === current.id) return next.seq >= current.seq ? next : current;
  return next.startedAt >= current.startedAt ? next : current;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const ids = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= COMPANION_CHECK_IDS_MAX && value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200)
    ? [...value] as string[]
    : null;

function parseSource(value: unknown): CompanionCheckSource | null {
  if (!isObject(value)) return null;
  const { kind, state, total, done, reading, detail } = value;
  if (!(COMPANION_CONFIGURABLE_SOURCES as readonly unknown[]).includes(kind)) return null;
  if (!(COMPANION_CHECK_SOURCE_STATES as readonly unknown[]).includes(state)) return null;
  if (total !== null && !(Number.isInteger(total) && (total as number) >= 0)) return null;
  if (!(Number.isInteger(done) && (done as number) >= 0)) return null;
  if (detail !== null && typeof detail !== 'string') return null;
  const lists = [ids(reading), ids(value.changed), ids(value.created), ids(value.resolved), ids(value.unchanged)];
  if (lists.some((list) => list === null)) return null;
  const [readingNow, changed, created, resolved, unchanged] = lists as string[][];
  return {
    kind: kind as CompanionConfigurableSource,
    state: state as CompanionCheckSourceState,
    total: total as number | null,
    done: done as number,
    reading: readingNow,
    detail: detail as string | null,
    changed, created, resolved, unchanged,
  };
}

/** A check from the feed or the snapshot, checked field by field; null for anything else. */
export function parseCompanionCheck(value: unknown): CompanionCheckDto | null {
  if (!isObject(value)) return null;
  const { id, seq, startedAt, finishedAt, look } = value;
  if (typeof id !== 'string' || id.length === 0 || id.length > 100) return null;
  if (!Number.isInteger(seq) || (seq as number) < 0 || !isTime(startedAt)) return null;
  if (finishedAt !== null && !isTime(finishedAt)) return null;
  if (!(COMPANION_CHECK_LOOKS as readonly unknown[]).includes(look)) return null;
  if (!Array.isArray(value.sources) || value.sources.length > COMPANION_CONFIGURABLE_SOURCES.length) return null;
  const sources = value.sources.map(parseSource);
  if (sources.some((source) => source === null)) return null;
  return {
    id,
    seq: seq as number,
    startedAt,
    finishedAt: finishedAt as number | null,
    sources: sources as CompanionCheckSource[],
    look: look as CompanionCheckLook,
  };
}
