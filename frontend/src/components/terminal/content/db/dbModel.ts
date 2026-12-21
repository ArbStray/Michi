import type { MichiDatabase, MichiDbColumn, MichiDbRow, MichiDbView, MichiDbViewConfig } from 'michi-shared';
import { BOT_TASK_COLUMN_ID, isTaskDb, TASK_COLUMN } from 'michi-shared';
import { michiOneLine } from '../michiPlainText';
import { applyView as applySharedView, cellEditable, isAgentOneLiner, type ConversationLookup } from '../../../../../../shared/src/database/viewModel';

// The calculations live in the browser-safe shared model. Michi keeps its
// one-line summary presentation rule at this adapter boundary.
export * from '../../../../../../shared/src/database/viewModel';

export function applyView(
  db: Pick<MichiDatabase, 'columns' | 'rows'> & Partial<Pick<MichiDatabase, 'id' | 'kind'>>,
  config: MichiDbViewConfig,
  extra: { conversation?: ConversationLookup } = {},
) {
  return applySharedView(db, config, {
    isOneLiner: (identity, column) => isAgentOneLiner(identity, column),
    oneLineText: michiOneLine,
    ...extra,
  });
}

/** A Bot's task: a task row whose Bot cell is set (only the server sets it). */
export function isBotTaskRow(db: Pick<MichiDatabase, 'role'>, row: Pick<MichiDbRow, 'values'>): boolean {
  return isTaskDb(db) && (row.values[BOT_TASK_COLUMN_ID] ?? null) !== null;
}

/**
 * Whether a person can change this cell of `row`: its column takes edits
 * (cellEditable), and it is not a Bot task's Status, which the server writes
 * from the task's state (D14) and writes again at the task's next change.
 */
export function rowCellEditable(db: Pick<MichiDatabase, 'role'>, row: Pick<MichiDbRow, 'values'>, column: MichiDbColumn): boolean {
  return cellEditable(column) && !(column.id === TASK_COLUMN.status && isBotTaskRow(db, row));
}

/** Why a Bot task's Status does not change here. */
export const BOT_STATUS_REFUSAL = 'Its Bot sets Status';

/**
 * The group a view draws as its heading alone until it is opened: Done on a
 * task database's board, where most tasks end up (owner 2026-12-14). The
 * board's narrow form, a table, folds the same group.
 */
export function foldedGroupKey(
  db: Pick<MichiDatabase, 'role'>,
  view: Pick<MichiDbView, 'type'>,
  groupColumn: Pick<MichiDbColumn, 'id'> | undefined,
): string | undefined {
  return isTaskDb(db) && view.type === 'board' && groupColumn?.id === TASK_COLUMN.status ? 'done' : undefined;
}
