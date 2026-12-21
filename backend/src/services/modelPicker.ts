import type { DatabaseSync } from 'node:sqlite';
import { emptyModelPickerPreferences, isModelPickerIdentity, isModelPickerPreferences, isPersonChatMessage, modelPickerKey,
  type ModelPickerPreferences, type ModelPickerPreferencePatch, type ModelPickerUsage } from 'michi-shared';

// Same owner-scoped SQLite settings store as chatServiceTierPreferences.
function settingsKey(owner: string | undefined) {
  if (process.env.MICHI_CLOUD === '1' && !owner) throw new Error('Model preferences require an authenticated owner');
  return `model_picker:${owner ? `user:${owner}` : 'desktop'}`;
}
export function readModelPickerPreferences(db: DatabaseSync, owner?: string): ModelPickerPreferences {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(settingsKey(owner)) as { value: string } | undefined;
  if (row) {
    try { const value: unknown = JSON.parse(row.value); if (isModelPickerPreferences(value)) return value; } catch { /* Unreadable preferences start empty. */ }
  }
  return emptyModelPickerPreferences();
}
export function writeModelPickerPreferences(db: DatabaseSync, patch: ModelPickerPreferencePatch, owner?: string): ModelPickerPreferences {
  const current = readModelPickerPreferences(db, owner);
  const unique = <T extends { runtime: string; provider?: string; model: string }>(items: T[]) =>
    items.filter((item, i) => items.findIndex(other => modelPickerKey(item) === modelPickerKey(other)) === i);
  const next: ModelPickerPreferences = {
    pins: patch.pins ? unique(patch.pins) : current.pins,
    slots: patch.slots ?? current.slots,
    efforts: patch.effort ? { ...current.efforts, [modelPickerKey(patch.effort.model)]: patch.effort.level } : current.efforts,
  };
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(settingsKey(owner), JSON.stringify(next));
  return next;
}

/** Count person-initiated durable turns, not assistant/self turns or message copies in branches. */
export function modelPickerUsage(db: DatabaseSync, owner?: string, now = Date.now()): ModelPickerUsage[] {
  if (process.env.MICHI_CLOUD === '1' && !owner) throw new Error('Model usage requires an authenticated owner');
  const rows = db.prepare(`SELECT u.metadata, n.runtime_id AS runtime, n.provider_id AS provider, n.model_id AS model
    FROM turns t JOIN messages u ON u.id = t.user_message_id AND u.node_id = t.node_id AND u.role = 'user'
    JOIN nodes n ON n.id = t.node_id JOIN workspaces w ON w.id = n.workspace_id
    WHERE t.started_at >= ? AND t.started_at <= ? AND w.purged_at IS NULL
      ${owner ? 'AND w.owner_user_id = ?' : ''}`)
    .all(now - 60 * 24 * 60 * 60 * 1000, now, ...(owner ? [owner] : [])) as unknown as Array<{
      metadata: string | null; runtime: string | null; provider: string | null; model: string | null;
    }>;
  const counts = new Map<string, ModelPickerUsage>();
  for (const row of rows) {
    let metadata;
    try { metadata = row.metadata ? JSON.parse(row.metadata) : undefined; } catch { continue; }
    if (!isPersonChatMessage(metadata)) continue;
    // Older turns did not snapshot their model. Their conversation binding is
    // the only available attribution; new turns always retain the original pick.
    const identity = metadata?.modelSelection ?? { runtime: row.runtime, provider: row.provider ?? undefined, model: row.model };
    if (!isModelPickerIdentity(identity)) continue;
    const key = modelPickerKey(identity);
    const held = counts.get(key);
    if (held) held.count += 1;
    else counts.set(key, { ...identity, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || modelPickerKey(a).localeCompare(modelPickerKey(b)));
}
