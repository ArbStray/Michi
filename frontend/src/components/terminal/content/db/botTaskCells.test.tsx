import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { MichiDatabase, MichiDbEditOp, PageDatabase, PageDatabaseRow } from 'michi-shared';
import { BOT_TASK_COLUMN_ID, TASK_VIEW, taskDatabaseColumns, taskDatabaseViews } from 'michi-shared';
import { DatabaseView } from './DatabaseView';
import { applyOpsLocally } from './dbTestData';
import { BOT_STATUS_REFUSAL } from './dbModel';
import { addRowOp, boardDropOps, boardDropRefusal, cellEditOps, columnTypeOp, deleteColumnOp, renameColumnOp, setColumnOps } from './dbOps';
import { pageDatabaseForMichiView } from './nativeDatabaseAdapter';

// A Bot task's Bot cell and Status cell are the server's: it refuses a Bot
// cell written here, and writes Status from the task's state at its every
// change (backend services/bots/tasks.ts → pages/botTasks.ts).

const NOW = new Date(2026, 11, 18, 15, 0).getTime();
const pageRow = (id: string, values: PageDatabaseRow['values']): PageDatabaseRow =>
  ({ id, values, position: id === 'bot-task' ? 0 : 1, updatedAt: NOW - 60_000, rev: 3, edited: {}, bodyEditedAt: null });
const page: PageDatabase = {
  id: 'db-tasks', workspaceId: 'ws', title: 'Tasks', role: 'tasks', revision: 5, updatedAt: NOW,
  columns: [...taskDatabaseColumns(), { id: BOT_TASK_COLUMN_ID, name: 'Bot', type: 'select', options: [{ value: 'bot-builder', label: 'Builder' }] }],
  views: taskDatabaseViews(),
  rows: [
    pageRow('bot-task', { task: 'Fix phone keyboard', status: 'doing', [BOT_TASK_COLUMN_ID]: 'bot-builder', threads: [], next: '' }),
    pageRow('mine', { task: 'Write the brief', status: 'todo', threads: [], next: '' }),
  ],
};
const db = pageDatabaseForMichiView(page);
const col = (id: string) => db.columns.find((c) => c.id === id)!;
const row = (id: string) => db.rows.find((r) => r.id === id)!;

describe('the Bot column', () => {
  it('is the server’s: read-only, and not renamed, retyped or deleted here', () => {
    expect(col(BOT_TASK_COLUMN_ID)).toMatchObject({ builtin: true, editable: false });
    expect(cellEditOps(db, row('mine'), col(BOT_TASK_COLUMN_ID), 'bot-builder')).toEqual({ ok: false, reason: "Bot can't be changed" });
    expect(setColumnOps(db, [row('mine')], col(BOT_TASK_COLUMN_ID), 'bot-builder')).toMatchObject({ ok: false });
    expect(boardDropRefusal(db, col(BOT_TASK_COLUMN_ID), 'bot-builder')).toBe("Bot can't be changed");
    expect(renameColumnOp(col(BOT_TASK_COLUMN_ID), 'Owner')).toEqual([]);
    expect(columnTypeOp(col(BOT_TASK_COLUMN_ID), 'text')).toEqual([]);
    expect(deleteColumnOp(col(BOT_TASK_COLUMN_ID))).toEqual([]);
    // Other columns keep their own rules.
    expect(col('status').editable).toBeUndefined();
  });

  it('is never set by a new row, even under a view filtered by Bot', () => {
    expect(addRowOp({ task: 'New', [BOT_TASK_COLUMN_ID]: 'bot-builder', status: 'todo' }).op).toMatchObject({ op: 'row.add', values: { task: 'New', status: 'todo' } });
    expect(addRowOp({ [BOT_TASK_COLUMN_ID]: 'bot-builder' }).op).not.toHaveProperty(`values.${BOT_TASK_COLUMN_ID}`);
  });
});

describe('a Bot task’s Status', () => {
  it('is not changed by a cell edit, a batch or a board drop; a person’s task still is', () => {
    expect(cellEditOps(db, row('bot-task'), col('status'), 'done')).toEqual({ ok: false, reason: BOT_STATUS_REFUSAL });
    expect(setColumnOps(db, [row('mine'), row('bot-task')], col('status'), 'done')).toEqual({ ok: false, reason: BOT_STATUS_REFUSAL });
    expect(boardDropOps(db, col('status'), row('bot-task'), 'doing', 'done')).toEqual({ ok: false, reason: BOT_STATUS_REFUSAL });
    expect(boardDropRefusal(db, col('status'), 'done', row('bot-task'))).toBe(BOT_STATUS_REFUSAL);
    // Its other cells, and a person's task, change as before.
    expect(cellEditOps(db, row('bot-task'), col('next'), 'Ship it')).toMatchObject({ ok: true });
    expect(cellEditOps(db, row('mine'), col('status'), 'done')).toMatchObject({ ok: true });
    expect(setColumnOps(db, [row('mine')], col('status'), 'done')).toMatchObject({ ok: true });
    expect(boardDropOps(db, col('status'), row('mine'), 'todo', 'done')).toMatchObject({ ok: true });
    expect(boardDropRefusal(db, col('status'), 'done', row('mine'))).toBeNull();
  });
});

describe('a Bot task in the views', () => {
  const edits = vi.fn();
  beforeEach(() => { edits.mockReset(); window.localStorage.clear(); });
  function Harness({ initial, view }: { initial: MichiDatabase; view: string }) {
    const [current, setDb] = useState(initial);
    const [viewId, setView] = useState<string | null>(view);
    const edit = async (ops: MichiDbEditOp[], label: string) => {
      edits(ops, label);
      setDb((d) => applyOpsLocally(d, ops, 2));
      return true;
    };
    return <DatabaseView db={current} edit={edit} viewId={viewId} onViewChange={setView} threadOf={() => undefined} now={NOW} services={{}} />;
  }

  it('offers no edit of its Bot or Status in its details, and says its Bot sets Status', () => {
    render(<Harness initial={db} view={TASK_VIEW.board} />);
    fireEvent.click(screen.getByText('Fix phone keyboard'));
    const drawer = screen.getByRole('dialog', { name: 'Task' });
    expect(within(drawer).queryByRole('button', { name: 'Edit Status' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Edit Bot' })).toBeNull();
    expect(within(drawer).getByText('Set by Builder')).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: 'Edit Next step' })).toBeTruthy();
  });

  it('keeps a person’s task’s Status editable in its details', () => {
    render(<Harness initial={db} view={TASK_VIEW.board} />);
    fireEvent.click(screen.getByText('Write the brief'));
    const drawer = screen.getByRole('dialog', { name: 'Task' });
    expect(within(drawer).getByRole('button', { name: 'Edit Status' })).toBeTruthy();
  });

  it('does not carry its card to another Status on a sorted board, where cards only change column', () => {
    const sorted: MichiDatabase = { ...db, views: db.views.map((v) => v.id === TASK_VIEW.board ? { ...v, config: { ...v.config, sorts: [{ column: 'task', dir: 'asc' }] } } : v) };
    render(<Harness initial={sorted} view={TASK_VIEW.board} />);
    const slot = (title: string) => screen.getByText(title).closest<HTMLElement>('.michi-db-slot');
    expect(slot('Fix phone keyboard')?.dataset.movable).toBeUndefined();
    expect(slot('Write the brief')?.dataset.movable).toBe('true');
  });

  it('draws its Bot and Status cells in the table without an edit', () => {
    render(<Harness initial={db} view={TASK_VIEW.table} />);
    const cell = (rowId: string, colId: string) => [...document.querySelectorAll<HTMLElement>('[data-cell]')].find((el) => el.dataset.cell === `${rowId}\n${colId}`);
    expect(cell('bot-task', 'status')?.dataset.editable).toBeUndefined();
    expect(cell('bot-task', BOT_TASK_COLUMN_ID)?.dataset.editable).toBeUndefined();
    expect(cell('mine', 'status')?.dataset.editable).toBe('true');
    fireEvent.click(cell('bot-task', 'status')!);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(edits).not.toHaveBeenCalled();
  });
});
