import { createElement } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DndContextProps } from '@dnd-kit/core';
import type { MichiDatabase, MichiDbEditOp, MichiDbRow, MichiDbView, MichiDbViewType } from 'michi-shared';
import { TASK_VIEW } from 'michi-shared';
import { DatabaseView } from '../DatabaseView';
import { taskDatabase } from '../dbTestData';
import { BOARD_PAGE } from './BoardView';

// The board's own handlers, taken from the real DndContext it draws: jsdom lays nothing out, so a card is
// put down by handing them what dnd-kit hands them (e2e/specs/pages-task-board.spec.ts drags for real).
const dnd = vi.hoisted(() => ({ props: null as DndContextProps | null }));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    DndContext: (props: DndContextProps) => {
      dnd.props = props;
      return createElement(actual.DndContext, props);
    },
  };
});

const NOW = new Date(2026, 11, 14, 15, 0).getTime();
const row = (id: string, task: string, status: string, position: number): MichiDbRow => ({ id, values: { task, status }, position, updatedAt: 1 });
const done = (n: number) => Array.from({ length: n }, (_, i) => row(`d${i}`, `Shipped ${i}`, 'done', 10 + i));
const tasks = (doneCount = 3) => taskDatabase([row('t1', 'Write the migration', 'todo', 0), row('t2', 'Review the plan', 'doing', 1), ...done(doneCount)]);

type Edit = (ops: MichiDbEditOp[], label: string) => Promise<boolean>;
function show(db: MichiDatabase, { edit = vi.fn<Edit>(async () => true), drawAs }: { edit?: Edit; drawAs?: (view: MichiDbView) => MichiDbViewType } = {}) {
  render(<DatabaseView db={db} edit={edit} viewId={TASK_VIEW.board} onViewChange={vi.fn()} threadOf={() => undefined} now={NOW} drawAs={drawAs} />);
  return edit;
}
const column = (name: string) => screen.getByRole('region', { name });
const cards = (name: string) => [...column(name).querySelectorAll<HTMLElement>('.michi-card')];
const doneLine = () => within(column('Done')).getByRole('button', { name: /^Done/ });

/** Puts the card of `rowId` down on a column, as dnd-kit reports a drag from `from` let go over it. */
function putDown(rowId: string, from: string, to: string, activatorEvent: Event) {
  const active = { id: `card:\n${rowId}`, data: { current: { row: rowId, column: from } }, rect: { current: { initial: null, translated: null } } };
  const over = { id: `column:${to}`, data: { current: { column: to } } };
  const event = { active, over, activatorEvent, collisions: null, delta: { x: 0, y: 0 } };
  act(() => { dnd.props!.onDragStart!(event as never); });
  act(() => { dnd.props!.onDragEnd!(event as never); });
}

beforeEach(() => { dnd.props = null; });

describe('a task board’s Done column', () => {
  it('draws its heading with the count and the line that opens it, and no cards', () => {
    show(tasks());
    expect(cards('To do').map((el) => el.textContent)).toEqual([expect.stringContaining('Write the migration')]);
    expect(cards('Done')).toHaveLength(0);
    expect(doneLine().getAttribute('aria-expanded')).toBe('false');
    expect(doneLine().getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Done 3' })).toBe(doneLine());
    // Nothing else to press in it while it is shut.
    expect(within(column('Done')).getAllByRole('button')).toHaveLength(1);
  });

  it('opens on its line to a page of cards, and folds back to start over', () => {
    show(tasks(BOARD_PAGE + 5));
    fireEvent.click(doneLine());
    expect(doneLine().getAttribute('aria-expanded')).toBe('true');
    expect(cards('Done')).toHaveLength(BOARD_PAGE);
    fireEvent.click(within(column('Done')).getByRole('button', { name: '5 more' }));
    expect(cards('Done')).toHaveLength(BOARD_PAGE + 5);
    // The cards sit in one element that leaves whole: taken out one at a time, each has the page measured
    // again (13 s for 200 cards in a browser, against 0.2 s).
    expect(column('Done').querySelector('.michi-db-col__cards')?.querySelectorAll('.michi-card')).toHaveLength(BOARD_PAGE + 5);
    fireEvent.click(doneLine());
    expect(cards('Done')).toHaveLength(0);
    expect(column('Done').querySelector('.michi-db-col__cards')).toBeNull();
    expect(within(column('Done')).queryByRole('button', { name: /more$/ })).toBeNull();
    fireEvent.click(doneLine());
    expect(cards('Done')).toHaveLength(BOARD_PAGE);
  });

  it('takes a card put down on it while shut: the status edit goes out and the count goes up', async () => {
    let settle!: (ok: boolean) => void;
    const edit = show(tasks(), { edit: vi.fn<Edit>(() => new Promise<boolean>((resolve) => { settle = resolve; })) });
    expect(doneLine().getAttribute('aria-expanded')).toBe('false');
    putDown('t1', 'todo', 'done', new MouseEvent('pointerdown'));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edit).mock.calls[0][0]).toEqual([{ op: 'row.update', id: 't1', values: { status: 'done' } }]);
    // Gone from To do at once, counted in Done, and still not drawn there.
    expect(cards('To do')).toHaveLength(0);
    expect(cards('Done')).toHaveLength(0);
    expect(within(column('Done')).getByRole('button', { name: 'Done 4' })).toBe(doneLine());
    await act(async () => { settle(true); });
    expect(cards('Done')).toHaveLength(0);
  });

  it('hands focus to its line when a card is put down on it by keyboard', async () => {
    show(tasks());
    cards('To do')[0].focus();
    putDown('t1', 'todo', 'done', new KeyboardEvent('keydown', { code: 'Space' }));
    expect(cards('Done')).toHaveLength(0);
    expect(document.activeElement).toBe(doneLine());
    // The edit settles.
    await act(async () => {});
  });

  it('folds the same way where the board is drawn as a table', () => {
    show(taskDatabase(done(3)), { drawAs: () => 'table' });
    const line = screen.getByRole('button', { name: 'Done 3' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Shipped 0')).toBeNull();
    // Every task done and folded away is not an empty table.
    expect(screen.queryByText('Nothing matches these filters')).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Shipped 0')).toBeTruthy();
  });
});
