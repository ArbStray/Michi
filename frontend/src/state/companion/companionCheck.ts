import { useSyncExternalStore } from 'react';
import { newerCompanionCheck, type CompanionCheckDto, type CompanionCheckSource, type CompanionItemDto } from 'michi-shared';

/**
 * Where a Check now stands, for Today's refresh (shared/src/companionCheck.ts):
 * the newest copy from the change feed's `companion_check` events and the
 * snapshot's status, kept apart from the snapshot so a step of the check
 * re-renders Today's marks and strip, not its whole view.
 *
 * From it, what Today shows for each row (companionCheckMarks) and in its
 * strip (companionCheckView): while the check runs, then for
 * COMPANION_CHECK_SHOWN_MS after it finished. One that never finished is
 * dropped after COMPANION_CHECK_STALE_MS (a restart forgets it; the poll
 * timeout is three minutes).
 */

/** How long the marks and the summary stay after the sources are done. */
export const COMPANION_CHECK_SHOWN_MS = 2 * 60_000;
/** A check still unfinished this long after it started is taken as lost. */
export const COMPANION_CHECK_STALE_MS = 6 * 60_000;

let current: CompanionCheckDto | null = null;
const listeners = new Set<() => void>();

/** A copy from the feed or a snapshot: kept if it is newer. */
export function noteCompanionCheck(check: CompanionCheckDto | null | undefined): void {
  const next = newerCompanionCheck(current, check ?? null);
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function getCompanionCheck(): CompanionCheckDto | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCompanionCheck(): CompanionCheckDto | null {
  return useSyncExternalStore(subscribe, getCompanionCheck, getCompanionCheck);
}

/** @testonly */
export function resetCompanionCheckForTests(): void {
  current = null;
  listeners.clear();
}

/**
 * A row's mark: `queued` (its source has not read yet), `reading` (this
 * item, now, on its own: a CR's details), `batch` (its source reads it with
 * all the others in one call: the row only waits, its fold or lane shows the
 * one spinner, MO-13), `same` (read, as it was), `changed`, `new`,
 * `resolved` (the poll took it off; Today holds its row a moment), `unread`
 * (its source could not read).
 */
export type CompanionCheckMark = 'queued' | 'reading' | 'batch' | 'same' | 'changed' | 'new' | 'resolved' | 'unread';

/** The check Today shows now, or null: none, finished too long ago, or lost. */
export function shownCompanionCheck(check: CompanionCheckDto | null, now: number): CompanionCheckDto | null {
  if (!check) return null;
  if (check.finishedAt === null) return now - check.startedAt < COMPANION_CHECK_STALE_MS ? check : null;
  return now - check.finishedAt < COMPANION_CHECK_SHOWN_MS ? check : null;
}

const running = (source: CompanionCheckSource) => source.state === 'queued' || source.state === 'running';

/** Each item's mark, by id: the items of the sources the check reads, and those its polls resolved. */
export function companionCheckMarks(check: CompanionCheckDto | null, items: readonly Pick<CompanionItemDto, 'id' | 'source' | 'itemKey'>[]): ReadonlyMap<string, CompanionCheckMark> {
  const marks = new Map<string, CompanionCheckMark>();
  if (!check) return marks;
  for (const source of check.sources) {
    for (const id of source.unchanged) marks.set(id, 'same');
    for (const id of source.changed) marks.set(id, 'changed');
    for (const id of source.created) marks.set(id, 'new');
    for (const id of source.resolved) marks.set(id, 'resolved');
  }
  const bySource = new Map(check.sources.map((source) => [source.kind as string, source]));
  for (const item of items) {
    const source = bySource.get(item.source);
    if (!source) continue;
    if (running(source)) marks.set(item.id, source.state !== 'running' ? 'queued' : source.reading.includes(item.itemKey) ? 'reading' : source.total === null ? 'batch' : 'queued');
    else if (source.state === 'error') marks.set(item.id, 'unread');
  }
  return marks;
}

/**
 * Several items as one row (a group, a fold): what most needs saying among
 * theirs; one being read, alone or with its source's others, makes the row
 * the one that reads.
 */
export function companionCheckMarkOf(marks: ReadonlyMap<string, CompanionCheckMark>, ids: readonly string[]): CompanionCheckMark | null {
  const own = new Set(ids.map((id) => marks.get(id)).filter((mark): mark is CompanionCheckMark => !!mark));
  if (own.size === 0) return null;
  if (ids.length > 1 && own.has('batch')) return 'reading';
  return (['reading', 'batch', 'queued', 'unread', 'changed', 'new', 'resolved'] as const).find((mark) => own.has(mark)) ?? 'same';
}

export interface CompanionCheckLane {
  kind: CompanionCheckSource['kind'];
  state: CompanionCheckSource['state'];
  /** "3/5" while it reads items one at a time. */
  count: string | null;
  /** 0–1, for its bar, while it reads items one at a time. */
  progress: number | null;
  detail: string | null;
}

export interface CompanionCheckView {
  running: boolean;
  lanes: CompanionCheckLane[];
  look: CompanionCheckDto['look'];
  /** What the polls stored, counted. */
  changed: number;
  created: number;
  resolved: number;
  read: number;
  /** Sources that could not read. */
  unread: CompanionCheckSource['kind'][];
  /** Every id each count is about, so the summary can point at its rows. */
  ids: { changed: string[]; created: string[]; resolved: string[] };
  seconds: number | null;
}

export function companionCheckView(check: CompanionCheckDto): CompanionCheckView {
  const all = (key: 'changed' | 'created' | 'resolved' | 'unchanged') => check.sources.flatMap((source) => source[key]);
  const ids = { changed: all('changed'), created: all('created'), resolved: all('resolved') };
  return {
    running: check.finishedAt === null,
    lanes: check.sources.map((source) => {
      const counting = source.state === 'running' && source.total !== null && source.total > 0;
      return {
        kind: source.kind,
        state: source.state,
        count: counting ? `${Math.min(source.done, source.total!)}/${source.total}` : null,
        progress: counting ? Math.min(1, source.done / source.total!) : null,
        detail: source.detail,
      };
    }),
    look: check.look,
    changed: ids.changed.length,
    created: ids.created.length,
    resolved: ids.resolved.length,
    read: ids.changed.length + ids.created.length + ids.resolved.length + all('unchanged').length,
    unread: check.sources.filter((source) => source.state === 'error').map((source) => source.kind),
    ids,
    seconds: check.finishedAt === null ? null : Math.max(0, Math.round((check.finishedAt - check.startedAt) / 100) / 10),
  };
}
