import type { ChatStreamEvent, DurableTurnSnapshot } from 'michi-shared';
import type { DbPrimitives } from './turnPersistence.core';

/**
 * A turn's stream events in data.db (migration 0132), so a turn's replay
 * outlives ChatHub's in-memory log. The turn record stays what hydration
 * reads; these rows only serve GET /chats/:id/stream (routes/chatReplay.ts).
 */

/** The write envelope of a checkpoint or finalization: the events not yet stored. */
export type TurnWriteSnapshot = DurableTurnSnapshot & { streamEvents?: readonly ChatStreamEvent[] };

/**
 * A finished turn's rows are dropped by the retention sweep this long after it
 * ended. Replay only bridges a reconnect (a sleeping laptop, a backend restart);
 * past that the saved turn answers. A day is no longer than any copy of the
 * same data the owner keeps (tool output 7 days, 2026-11-29), and bounds the
 * table by one day of turns: 262 turns in 137 chats on 2026-12-10, where the
 * last 32 turns of each chat would have kept nearly all 9,128.
 */
export const TURN_STREAM_EVENTS_KEPT_MS = 24 * 60 * 60 * 1000;

interface EventRow {
  seq: number;
  first_seq: number;
  chunk_lengths: string | null;
  payload: string;
}

/** The events that are only the next piece of a text (the answer's or a thought's): consecutive ones are stored as one row. */
type TextEvent = Extract<ChatStreamEvent, { event: 'chunk' | 'thought' }>;

function isTextEvent(event: ChatStreamEvent): event is TextEvent {
  return event.event === 'chunk' || event.event === 'thought';
}

function chunkIdentity(event: ChatStreamEvent): string {
  const { text: _text, seq: _seq, observedAt: _observedAt, ...identity } = event.data as Record<string, unknown>;
  return JSON.stringify(identity);
}

const INSERT_SQL = `INSERT OR IGNORE INTO turn_stream_events
  (turn_id, seq, event_id, message_id, first_seq, chunk_lengths, payload)
  SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)`;

/**
 * Inside the checkpoint or finalization transaction. Events at or below the
 * stored watermark are skipped, so a repeated or overlapping batch (a
 * checkpoint still in flight when finalization writes) adds nothing; the
 * deterministic key makes a replayed insert a no-op. Only this turn's own
 * events are written: a late event of another turn is dropped here rather
 * than failing the turn's write. Consecutive chunks of the answer, or of a
 * thought, merge into one row that keeps every chunk's length, so a cursor
 * inside it reads exactly the text it has not applied, and the first one's
 * time, which is when the text's block started. Returns the bytes written.
 */
export function appendTurnStreamEvents(db: DbPrimitives, snapshot: TurnWriteSnapshot): number {
  const events = snapshot.streamEvents;
  if (!events?.length) return 0;
  const stored = db.get<{ seq: number | null }>(
    'SELECT MAX(seq) AS seq FROM turn_stream_events WHERE turn_id = ?', snapshot.turnId,
  )?.seq ?? -1;
  const rows: Array<{ event: ChatStreamEvent; first: number; lengths: number[] | null }> = [];
  let through = stored;
  for (const event of events) {
    const seq = event.data.seq;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= through || seq > snapshot.lastAppliedSeq) continue;
    if (event.data.turnId !== snapshot.turnId || event.data.nodeId !== snapshot.nodeId
      || event.data.assistantId !== snapshot.assistantId) continue;
    through = seq;
    const previous = rows.at(-1);
    if (isTextEvent(event) && previous?.event.event === event.event
      && seq === previous.event.data.seq! + 1 && chunkIdentity(event) === chunkIdentity(previous.event)) {
      previous.lengths!.push(event.data.text.length);
      previous.event = { ...event, data: { ...previous.event.data, seq, text: previous.event.data.text + event.data.text } };
    } else {
      rows.push({ event, first: seq, lengths: isTextEvent(event) ? [event.data.text.length] : null });
    }
  }
  let bytes = 0;
  for (const row of rows) {
    const seq = row.event.data.seq!;
    const payload = JSON.stringify(row.event);
    const lengths = row.lengths ? JSON.stringify(row.lengths) : null;
    const result = db.run(INSERT_SQL, snapshot.turnId, seq, `${snapshot.turnId}:${seq}`, snapshot.assistantId,
      row.first, lengths, payload, snapshot.assistantId);
    if (result.changes) bytes += Buffer.byteLength(payload) + (lengths ? Buffer.byteLength(lengths) : 0);
  }
  return bytes;
}

/** The stored events from `fromSeq` (inclusive), a merged row cut to the text from that seq. */
export function readTurnStreamEvents(db: DbPrimitives, turnId: string, fromSeq: number): ChatStreamEvent[] {
  return db.all<EventRow>(`SELECT seq, first_seq, chunk_lengths, payload FROM turn_stream_events
    WHERE turn_id = ? AND seq >= ? ORDER BY seq`, turnId, fromSeq).map(row => {
    const event = JSON.parse(row.payload) as ChatStreamEvent;
    if (!isTextEvent(event) || fromSeq <= row.first_seq || !row.chunk_lengths) return event;
    const lengths = JSON.parse(row.chunk_lengths) as number[];
    const offset = lengths.slice(0, fromSeq - row.first_seq).reduce((sum, length) => sum + length, 0);
    return { ...event, data: { ...event.data, text: event.data.text.slice(offset) } };
  });
}

/** The newest stored event of a turn: its seq and event name, or null when none is stored. */
export function lastTurnStreamEvent(db: DbPrimitives, turnId: string): { seq: number; event: string } | null {
  return db.get<{ seq: number; event: string }>(`SELECT seq, json_extract(payload, '$.event') AS event
    FROM turn_stream_events WHERE turn_id = ? ORDER BY seq DESC LIMIT 1`, turnId) ?? null;
}

/**
 * The most rows one call of pruneTurnStreamEvents deletes, so a batch of the
 * retention sweep stays short. A turn holds up to 13,265 rows (6 MB, on
 * 2026-12-21), and deleting one whole held the event loop for up to 6 s on the
 * owner's data.db.
 */
export const TURN_STREAM_EVENTS_ROWS_PER_BATCH = 200;

// The turns that still hold rows, found from the rows' own key with one index
// seek per turn instead of a scan of every turn: 57 of 10,697 on 2026-12-21.
const PRUNABLE_TURNS_SQL = `WITH RECURSIVE held(turn_id) AS (
    SELECT (SELECT turn_id FROM turn_stream_events ORDER BY turn_id LIMIT 1)
    UNION ALL
    SELECT (SELECT turn_id FROM turn_stream_events WHERE turn_id > held.turn_id ORDER BY turn_id LIMIT 1)
    FROM held WHERE held.turn_id IS NOT NULL)
  SELECT t.turn_id FROM held JOIN turns t ON t.turn_id = held.turn_id
  WHERE t.status <> 'active' AND COALESCE(t.completed_at, t.updated_at) <= ?
  ORDER BY COALESCE(t.completed_at, t.updated_at), t.turn_id LIMIT ?`;

/**
 * The retention sweep's step (services/dataRetention.ts): the rows of turns
 * that ended more than TURN_STREAM_EVENTS_KEPT_MS ago, oldest turn first, at
 * most `limit` turns and `rowLimit` rows a call. A turn's rows go newest
 * first, so the first transaction takes its done or error and its replay is
 * unavailable (turnStreamReplayState) before the rest go in later calls.
 * `changed` counts the turns left without rows. An active turn keeps its rows.
 */
export function pruneTurnStreamEvents(
  db: DbPrimitives,
  now: number,
  limit: number,
  rowLimit = TURN_STREAM_EVENTS_ROWS_PER_BATCH,
): { changed: number; more: boolean } {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(rowLimit) || rowLimit < 1) {
    throw new RangeError('Invalid turn stream events retention batch');
  }
  const cutoff = now - TURN_STREAM_EVENTS_KEPT_MS;
  const turns = db.all<{ turn_id: string }>(PRUNABLE_TURNS_SQL, cutoff, limit + 1);
  let changed = 0;
  let budget = rowLimit;
  for (const { turn_id } of turns.slice(0, limit)) {
    if (budget === 0) return { changed, more: true };
    const wanted = budget;
    const deleted = db.runInTransaction(() => db.run(`DELETE FROM turn_stream_events WHERE turn_id = ?
      AND seq IN (SELECT seq FROM turn_stream_events WHERE turn_id = ? ORDER BY seq DESC LIMIT ?)
      AND EXISTS (SELECT 1 FROM turns WHERE turn_id = ? AND status <> 'active')`, turn_id, turn_id, wanted, turn_id).changes);
    budget -= deleted;
    if (deleted === 0) continue;
    if (deleted === wanted && db.get('SELECT 1 AS held FROM turn_stream_events WHERE turn_id = ? LIMIT 1', turn_id)) {
      return { changed, more: true };
    }
    changed += 1;
  }
  return { changed, more: turns.length > limit };
}
