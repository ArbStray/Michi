import {
  TIME_IDLE_MS,
  TIME_ITEM_KINDS,
  TIME_LIMITS,
  TIME_PULSE_MS,
  type TimeBeatInput,
  type TimeItemKind,
  type TimeSpentItem,
  type TimeSpentSnapshot,
} from 'michi-shared';
import { getDb } from './db';

/**
 * Time spent (Profile › time). A window beats every 30 s while the user has
 * an item in front of them; one window's beats on one item join into a row of
 * focus_spans while each comes within TIME_PULSE_MS of the last (ActivityWatch's
 * heartbeat merge, docs.activitywatch.net "Data model"). An `end` beat closes
 * the row at the user's last input. Reads remove overlaps between windows and
 * machines: at any moment only the item whose span began last counts.
 */

/** The owner of rows written without an authenticated user (a desktop backend). */
export const LOCAL_TIME_OWNER = 'local-user';

interface SpanRow {
  id: number;
  item_key: string;
  started_at: number;
  ended_at: number;
  closed: number;
}

/** A beat's body checked field by field, or why it was refused. */
export function parseTimeBeat(value: unknown): TimeBeatInput | string {
  if (!value || typeof value !== 'object') return 'body must be an object';
  const body = value as Record<string, unknown>;
  if (typeof body.windowId !== 'string' || !body.windowId || body.windowId.length > TIME_LIMITS.windowIdMax) return 'windowId is required';
  const item = body.item as Record<string, unknown> | undefined;
  if (!item || typeof item !== 'object') return 'item is required';
  if (typeof item.key !== 'string' || !item.key || item.key.length > TIME_LIMITS.keyMax) return 'item.key is required';
  if (!TIME_ITEM_KINDS.includes(item.kind as TimeItemKind)) return 'item.kind is not a time item kind';
  if (typeof item.title !== 'string') return 'item.title is required';
  if (item.workspaceId !== null && (typeof item.workspaceId !== 'string' || !item.workspaceId || item.workspaceId.length > 128)) return 'item.workspaceId must be a workspace id or null';
  let end: TimeBeatInput['end'];
  if (body.end !== undefined) {
    const idleMs = (body.end as Record<string, unknown> | null)?.idleMs;
    if (typeof idleMs !== 'number' || !Number.isFinite(idleMs) || idleMs < 0) return 'end.idleMs must be a duration';
    end = { idleMs };
  }
  return {
    windowId: body.windowId,
    item: { key: item.key, kind: item.kind as TimeItemKind, title: item.title.slice(0, TIME_LIMITS.titleMax), workspaceId: item.workspaceId as string | null },
    ...(end ? { end } : {}),
  };
}

/** The workspace when this caller may write to it; a gone or foreign one counts as none. */
function ownWorkspace(workspaceId: string | null, userId: string | undefined): string | null {
  if (!workspaceId) return null;
  const row = getDb().prepare(
    `SELECT id FROM workspaces WHERE id = ? AND deleted_at IS NULL AND purged_at IS NULL${userId ? ' AND owner_user_id = ?' : ''}`,
  ).get(...(userId ? [workspaceId, userId] : [workspaceId])) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * One beat at the backend's `now`: extend this window's open span on the item,
 * or start one. An `end` beat sets the span's end to its last input (which may
 * pull it back over beats sent while the user was already idle) and closes it.
 */
export function recordTimeBeat(userId: string | undefined, input: TimeBeatInput, now = Date.now()): void {
  const db = getDb();
  const owner = userId ?? LOCAL_TIME_OWNER;
  const { item } = input;
  const workspaceId = ownWorkspace(item.workspaceId, userId);
  const last = db.prepare(
    `SELECT id, item_key, started_at, ended_at, closed FROM focus_spans
      WHERE owner_user_id = ? AND window_id = ? ORDER BY ended_at DESC, id DESC LIMIT 1`,
  ).get(owner, input.windowId) as unknown as SpanRow | undefined;
  const open = !!last && last.closed === 0 && last.item_key === item.key && now - last.ended_at <= TIME_PULSE_MS;
  if (input.end) {
    if (!open || !last) return;
    const idleMs = Math.min(input.end.idleMs, TIME_IDLE_MS + TIME_PULSE_MS);
    db.prepare('UPDATE focus_spans SET ended_at = ?, closed = 1, title = ?, workspace_id = ? WHERE id = ?')
      .run(Math.max(last.started_at, now - idleMs), item.title, workspaceId, last.id);
    return;
  }
  if (open && last) {
    db.prepare('UPDATE focus_spans SET ended_at = ?, title = ?, workspace_id = ? WHERE id = ?')
      .run(Math.max(last.ended_at, now), item.title, workspaceId, last.id);
    return;
  }
  db.prepare(
    `INSERT INTO focus_spans (owner_user_id, window_id, item_key, kind, title, workspace_id, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(owner, input.windowId, item.key, item.kind, item.title, workspaceId, now, now);
}

export interface Piece {
  key: string;
  start: number;
  end: number;
}

/**
 * The spans without overlaps, in time order: where two overlap, the one that
 * began later counts, and the earlier one resumes after it if it outlasts it.
 * Touching pieces of one item join.
 */
export function paintSpans(spans: readonly Piece[]): Piece[] {
  const sorted = spans.filter((span) => span.end > span.start).sort((a, b) => a.start - b.start);
  const done: Piece[] = [];
  let active: Piece[] = [];
  for (const span of sorted) {
    const next: Piece[] = [];
    for (const piece of active) {
      if (piece.end <= span.start) { done.push(piece); continue; }
      if (piece.start < span.start) done.push({ ...piece, end: span.start });
      if (piece.end > span.end) next.push({ ...piece, start: Math.max(piece.start, span.end) });
    }
    next.push({ key: span.key, start: span.start, end: span.end });
    active = next;
  }
  done.push(...active);
  done.sort((a, b) => a.start - b.start);
  const joined: Piece[] = [];
  for (const piece of done) {
    const prev = joined[joined.length - 1];
    if (prev && prev.key === piece.key && prev.end === piece.start) prev.end = piece.end;
    else joined.push({ ...piece });
  }
  return joined;
}

interface ReadRow {
  item_key: string;
  kind: TimeItemKind;
  title: string;
  workspace_id: string | null;
  started_at: number;
  ended_at: number;
}

/** The time on each item between `from` and `to`, longest first. */
export function loadTimeSpent(userId: string | undefined, from: number, to: number): TimeSpentSnapshot {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > TIME_LIMITS.rangeMaxMs) {
    throw new RangeError('from and to must name a range of at most 400 days');
  }
  const rows = getDb().prepare(
    `SELECT s.item_key, s.kind, s.title, s.workspace_id, s.started_at, s.ended_at
       FROM focus_spans s LEFT JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.owner_user_id = ? AND s.ended_at > ? AND s.started_at < ?
        AND (s.workspace_id IS NULL OR (w.deleted_at IS NULL AND w.purged_at IS NULL))
      ORDER BY s.started_at, s.id`,
  ).all(userId ?? LOCAL_TIME_OWNER, from, to) as unknown as ReadRow[];
  // The item as its latest span names it.
  const named = new Map<string, ReadRow>();
  for (const row of rows) {
    const known = named.get(row.item_key);
    if (!known || row.ended_at >= known.ended_at) named.set(row.item_key, row);
  }
  const pieces = paintSpans(rows.map((row) => ({
    key: row.item_key, start: Math.max(row.started_at, from), end: Math.min(row.ended_at, to),
  })));
  const totals = new Map<string, number>();
  let totalMs = 0;
  for (const piece of pieces) {
    const ms = piece.end - piece.start;
    totals.set(piece.key, (totals.get(piece.key) ?? 0) + ms);
    totalMs += ms;
  }
  const items: TimeSpentItem[] = [...totals].map(([key, ms]) => {
    const row = named.get(key)!;
    return { key, kind: row.kind, title: row.title, workspaceId: row.workspace_id, ms };
  }).sort((a, b) => b.ms - a.ms || a.title.localeCompare(b.title));
  return {
    from,
    to,
    totalMs,
    items,
    spans: to - from <= TIME_LIMITS.spansRangeMaxMs ? pieces.slice(0, TIME_LIMITS.spansMax) : [],
  };
}
