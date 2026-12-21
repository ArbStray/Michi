import { BOT_LEDGER_KINDS, BOT_LIMITS, clipCodePoints, ledgerLineId, type BotLedgerLine } from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { ownerMatchParams, ownerMatchSql } from '../agentOwner';
import { BotError, type BotLedgerService } from './contract';
import { botEvents } from './events';
import { liveBot, liveWorkspace, requireTask } from './tasks/store';

interface LineRecord {
  seq: number; bot_id: string; workspace_id: string; kind: BotLedgerLine['kind']; text: string;
  node_id: string | null; database_id: string | null; row_id: string | null;
  message_id: string | null; request_id: string | null; created_at: number;
}
const lineDto = (row: LineRecord): BotLedgerLine => ({
  seq: row.seq, id: ledgerLineId(row.seq), botId: row.bot_id, workspaceId: row.workspace_id,
  kind: row.kind, text: row.text, nodeId: row.node_id,
  task: row.database_id && row.row_id ? { workspaceId: row.workspace_id, databaseId: row.database_id, rowId: row.row_id } : null,
  messageId: row.message_id, requestId: row.request_id, at: row.created_at,
});
const hooks = new Set<(owner: string, line: BotLedgerLine) => void>();
const cursor = (owner: string, reader: string, source: string): number =>
  (getDb().prepare('SELECT last_seq FROM bot_ledger_cursors WHERE owner_user_id=? AND reader_bot_id=? AND source_bot_id=?')
    .get(owner, reader, source) as { last_seq: number } | undefined)?.last_seq ?? 0;
function cap(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new BotError('invalid', 'limit must be a positive integer');
  return Math.min(value, max);
}
function authorize(owner: string, reader: string, source: string, exclusions?: readonly string[]): void {
  if (!botLedger.canRead(owner, reader, source, exclusions)) throw new BotError('forbidden', 'This Bot cannot read that ledger');
}
function read(owner: string, source: string, comparison: '<' | '>', seq: number, limit: number): BotLedgerLine[] {
  return (getDb().prepare(`SELECT l.* FROM bot_ledger_lines l JOIN workspaces w ON w.id=l.workspace_id
    WHERE l.owner_user_id=? AND l.bot_id=? AND l.seq${comparison}? AND ${ownerMatchSql('w')}
    AND w.deleted_at IS NULL AND w.archived_at IS NULL AND w.purged_at IS NULL
    ORDER BY l.seq ${comparison === '<' ? 'DESC' : 'ASC'} LIMIT ?`)
    .all(owner, source, seq, ...ownerMatchParams(owner), limit) as unknown as LineRecord[]).map(lineDto);
}
export const botLedger: BotLedgerService = {
  append(owner, input) {
    return runInTransaction(() => {
      liveBot(owner, input.botId);
      liveWorkspace(owner, input.workspaceId);
      if (!input.eventKey.trim()) throw new BotError('invalid', 'eventKey is required');
      if (!BOT_LEDGER_KINDS.includes(input.kind)) throw new BotError('invalid', 'Invalid ledger kind');
      if (input.task && input.task.workspaceId !== input.workspaceId) throw new BotError('invalid', 'Task workspace does not match ledger');
      if (input.task) requireTask(owner, input.task);
      if (input.nodeId && !getDb().prepare(`SELECT 1 FROM nodes WHERE id=? AND workspace_id=? AND deleted_at IS NULL AND purged_at IS NULL`)
        .get(input.nodeId, input.workspaceId)) throw new BotError('not_found', 'Ledger conversation not found');
      const result = getDb().prepare(`INSERT INTO bot_ledger_lines
        (bot_id,owner_user_id,workspace_id,event_key,kind,text,node_id,database_id,row_id,message_id,request_id,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(bot_id,event_key) DO NOTHING`)
        .run(input.botId, owner, input.workspaceId, input.eventKey, input.kind, clipCodePoints(input.text, BOT_LIMITS.ledgerLine),
          input.nodeId ?? null, input.task?.databaseId ?? null, input.task?.rowId ?? null, input.messageId ?? null, input.requestId ?? null, Date.now());
      if (!result.changes) return null;
      const line = lineDto(getDb().prepare('SELECT * FROM bot_ledger_lines WHERE seq=?').get(result.lastInsertRowid) as unknown as LineRecord);
      for (const hook of hooks) hook(owner, line);
      botEvents.publish(owner, { change: 'ledger', botId: input.botId, workspaceId: input.workspaceId });
      return line;
    });
  },
  canRead(owner, reader, source, carried = []) {
    try {
      const readerBot = liveBot(owner, reader);
      liveBot(owner, source);
      if (carried.includes(source)) return false;
      if (reader === source) return true;
      return !carried.includes(source) && !(JSON.parse(readerBot.read_exclusions) as string[]).includes(source);
    } catch (error) {
      if (error instanceof BotError) return false;
      throw error;
    }
  },
  delta(owner, reader, source, limit) {
    authorize(owner, reader, source);
    const last = cursor(owner, reader, source), size = cap(limit, BOT_LIMITS.ledgerDelta, BOT_LIMITS.ledgerDelta);
    const found = read(owner, source, '>', last, size + 1), lines = found.slice(0, size);
    return { lines, throughSeq: lines.at(-1)?.seq ?? last, hasMore: found.length > size };
  },
  advance(owner, reader, source, throughSeq) {
    authorize(owner, reader, source);
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) throw new BotError('invalid', 'Invalid ledger cursor');
    getDb().prepare(`INSERT INTO bot_ledger_cursors(reader_bot_id,source_bot_id,owner_user_id,last_seq,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(reader_bot_id,source_bot_id) DO UPDATE SET last_seq=MAX(last_seq,excluded.last_seq),updated_at=excluded.updated_at`)
      .run(reader, source, owner, throughSeq, Date.now());
  },
  page(owner, reader, source, input) {
    authorize(owner, reader, source, input.carriedExclusions);
    const before = input.before ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(before) || before < 1) throw new BotError('invalid', 'Invalid ledger before');
    const size = cap(input.limit, BOT_LIMITS.ledgerPage, BOT_LIMITS.ledgerPageMax);
    const found = read(owner, source, '<', before, size + 1), lines = found.slice(0, size);
    return { lines, cursorSeq: cursor(owner, reader, source), nextBefore: found.length > size ? lines.at(-1)!.seq : null };
  },
  onLine(hook) { hooks.add(hook); return () => { hooks.delete(hook); }; },
};
