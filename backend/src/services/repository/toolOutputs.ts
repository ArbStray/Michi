import { ASSISTANT_WORKSPACE_SYSTEM, CONVERSATION_TOOL_OUTPUT_DAYS, UPKEEP_CLEARED_OUTPUT, UPKEEP_TOOL_OUTPUT_DAYS, isRecord } from 'michi-shared';
import { headTailOutput, keepsParsedToolOutput, TOOL_OUTPUT_TRANSPORT_LIMIT } from '../../routes/toolOutputTransport';
import { getDb, prepareCached, runInTransaction } from '../db';

/** Rewrite only existing outputs. Callers read and rewrite the row in the same transaction. */
export function rewriteMessageToolOutputs(row: { id: string; tool_calls: string },
  replacement: (call: Record<string, unknown>) => unknown): number {
  let calls: unknown;
  try {
    calls = JSON.parse(row.tool_calls);
  } catch {
    return 0;
  }
  if (!Array.isArray(calls)) return 0;
  let changed = false;
  for (const call of calls) {
    if (!isRecord(call) || call.output == null) continue;
    const next = replacement(call);
    if (next === call.output) continue;
    call.output = next;
    changed = true;
  }
  if (!changed) return 0;
  return Number(prepareCached('UPDATE messages SET tool_calls = ? WHERE id = ?').run(JSON.stringify(calls), row.id).changes);
}

/** A maintenance node waits for every turn. In other conversations older, settled turns can be pruned. */
export const TOOL_OUTPUT_TURN_IDLE_SQL = `NOT EXISTS (
  SELECT 1 FROM turns t WHERE t.node_id = n.id AND t.completed_at IS NULL
    AND (n.maintenance_job_id IS NOT NULL OR m.id IN (t.assistant_message_id, t.user_message_id))
)`;

const DAY_MS = 86_400_000;
// A conversation's message whose tool_calls fit the transport limit has no output to cut, so it is not read.
// A pass continues past rows with only small, parsed or already cleared outputs. Restarting the process starts a fresh pass.
const scanCursor = new WeakMap<ReturnType<typeof getDb>, number>();

function retainedConversationOutput(call: Record<string, unknown>): unknown {
  const { output, title, toolName, inputJson } = call;
  if (typeof output !== 'string' || output.length <= TOOL_OUTPUT_TRANSPORT_LIMIT || keepsParsedToolOutput([title, toolName], inputJson)) return output;
  return headTailOutput(output, 'retention');
}

/** Process at most `limit` candidate messages. `more` means this pass has more candidates to inspect. */
export function pruneToolOutputs(now: number, limit = 200): { changed: number; more: boolean } {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid tool output retention batch');
  const db = getDb();
  const { changed, next } = runInTransaction(() => {
    // Look ahead by ID only: a single message can hold several large outputs.
    const rows = prepareCached(`SELECT m.rowid AS cursor, m.id, n.maintenance_job_id AS upkeep
      FROM messages m JOIN nodes n ON n.id = m.node_id JOIN workspaces w ON w.id = n.workspace_id
      WHERE m.rowid > ? AND m.tool_calls IS NOT NULL AND m.created_at <= ?
        AND (n.maintenance_job_id IS NOT NULL OR (m.created_at <= ? AND length(m.tool_calls) > ? AND
          (CASE WHEN json_valid(w.settings) THEN json_extract(w.settings, '$.system') END) IS NOT ?))
        AND ${TOOL_OUTPUT_TURN_IDLE_SQL}
      ORDER BY m.rowid LIMIT ?`).all(scanCursor.get(db) ?? 0, now - UPKEEP_TOOL_OUTPUT_DAYS * DAY_MS,
        now - CONVERSATION_TOOL_OUTPUT_DAYS * DAY_MS, TOOL_OUTPUT_TRANSPORT_LIMIT, ASSISTANT_WORKSPACE_SYSTEM, limit + 1) as Array<{
      cursor: number; id: string; upkeep: string | null;
    }>;
    const more = rows.length > limit;
    if (more) rows.pop();
    const read = prepareCached('SELECT tool_calls FROM messages WHERE id = ?');
    let changed = 0;
    for (const { id, upkeep } of rows) {
      const { tool_calls } = read.get(id) as { tool_calls: string };
      changed += rewriteMessageToolOutputs({ id, tool_calls }, upkeep === null ? retainedConversationOutput : () => UPKEEP_CLEARED_OUTPUT);
    }
    return { changed, next: more ? rows[rows.length - 1].cursor : 0 };
  });
  scanCursor.set(db, next);
  return { changed, more: next !== 0 };
}
