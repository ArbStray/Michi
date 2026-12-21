import { BOT_TASK_COLUMN_ID, type PageDatabase, type PageDatabaseRow } from 'michi-shared';
import { getDatabase, saveDatabase } from './repository';
import { invalidateDatabasePages, pagesTransaction, PageWriteError } from './core';

/** Lifecycle writes are server-owned: they cannot become agent proposals or pin views. */
export function writeBotTaskDatabase(owner: string, databaseId: string, change: (database: PageDatabase) => PageDatabase, by: 'user' | 'agent' = 'agent'): void {
  pagesTransaction(() => {
    const current = getDatabase(databaseId, owner, { write: true });
    const next = change(current);
    if (next === current) return;
    const now = Date.now();
    saveDatabase({ ...next, revision: current.revision + 1, updatedAt: now }, owner, { now, actor: 'agent' });
    invalidateDatabasePages(databaseId, now, by);
  });
}

export function withBotOption(database: PageDatabase, botId: string, name: string): PageDatabase {
  const existing = database.columns.find(c => c.id === BOT_TASK_COLUMN_ID);
  if (existing && existing.type !== 'select') throw new PageWriteError(409, 'invalid', 'The Bot column must be a select column');
  const option = existing?.options?.find(o => o.value === botId);
  if (option?.label === name) return database;
  const options = option
    ? existing!.options!.map(o => o.value === botId ? { ...o, label: name } : o)
    : [...(existing?.options ?? []), { value: botId, label: name }];
  return { ...database, columns: existing
    ? database.columns.map(c => c.id === BOT_TASK_COLUMN_ID ? { ...c, options } : c)
    : [...database.columns, { id: BOT_TASK_COLUMN_ID, name: 'Bot', type: 'select', options }] };
}

export function projectBotTaskStatus(owner: string, databaseId: string, rowId: string, status: string, by: 'user' | 'agent'): void {
  writeBotTaskDatabase(owner, databaseId, database => {
    const row = database.rows.find(r => r.id === rowId);
    if (!row) throw new PageWriteError(404, 'not_found', 'Task row not found');
    const edited = { ...row.edited };
    if (by === 'user') edited.status = Date.now();
    else delete edited.status;
    const next: PageDatabaseRow = { ...row, values: { ...row.values, status }, edited, rev: row.rev + 1, updatedAt: Date.now() };
    return { ...database, rows: database.rows.map(r => r.id === rowId ? next : r) };
  }, by);
}
