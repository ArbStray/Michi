import { getDb, isDbOpen } from '../db';

/** Carried scope is data owned by the server, never tool arguments. */
export function botReadExclusions(nodeId: string, turnId?: string | null): string[] {
  if (!isDbOpen()) return [];
  const rows = getDb().prepare('SELECT exclusions FROM bot_read_scopes WHERE node_id=? AND turn_id IN (?,?)')
    .all(nodeId, '', turnId ?? '') as Array<{ exclusions: string }>;
  return [...new Set(rows.flatMap(row => JSON.parse(row.exclusions) as string[]))];
}

export function carryBotReadScope(nodeId: string, turnId: string, exclusions: readonly string[]): void {
  const prior = getDb().prepare('SELECT exclusions FROM bot_read_scopes WHERE node_id=? AND turn_id=?')
    .get(nodeId, turnId) as { exclusions: string } | undefined;
  const merged = [...new Set([...(prior ? JSON.parse(prior.exclusions) as string[] : []), ...exclusions])].sort();
  getDb().prepare(`INSERT INTO bot_read_scopes(node_id,turn_id,exclusions) VALUES(?,?,?)
    ON CONFLICT(node_id,turn_id) DO UPDATE SET exclusions=excluded.exclusions`)
    .run(nodeId, turnId, JSON.stringify(merged));
}
