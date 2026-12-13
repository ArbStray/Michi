/**
 * What the user's agent's Pages upkeep did to a workspace's tasks, worked out
 * from the task database's change records: the suggestions waiting on the
 * person, the tasks it added or changed in the last day, and its latest
 * update. Also who made a task.
 */
import {
  isTaskDb, TASK_ACTIVITY_LIMITS, TASK_ACTIVITY_WINDOW_MS,
  type PageChangeDto, type PageDatabase, type TaskActivity, type TaskMark, type TaskOrigin, type TaskUpkeep,
} from 'michi-shared';
import { companionActorOf, presentChanges } from './checkinSources';
import { PageWriteError } from './core';
import { firstRowChange, pendingRowProposals, upkeepRowChanges } from './historyRepository';
import { threadStates } from './homeSections';
import { getDatabase } from './repository';

type UpkeepChange = ReturnType<typeof upkeepRowChanges>[number];
type RowChange = UpkeepChange & { target: Extract<PageChangeDto['target'], { kind: 'row' }> };
const isRow = <T extends PageChangeDto>(change: T): change is T & { target: RowChange['target'] } => change.target.kind === 'row';

function taskDatabase(databaseId: string, ownerUserId: string): PageDatabase {
  const database = getDatabase(databaseId, ownerUserId);
  if (!isTaskDb(database)) throw new PageWriteError(400, 'invalid', 'Only a task database has task activity');
  return database;
}

export function taskActivity(databaseId: string, ownerUserId: string, now = Date.now()): TaskActivity {
  const database = taskDatabase(databaseId, ownerUserId);
  const live = new Set(database.rows.map((row) => row.id));
  // A check-in's suggestion opens the post it made (checkinSources.ts); the response is the outer edge.
  const suggestions = presentChanges(pendingRowProposals(databaseId, ownerUserId, TASK_ACTIVITY_LIMITS.suggestions)
    .filter((change) => isRow(change) && live.has(change.target.rowId)), ownerUserId);
  const recent = upkeepRowChanges(databaseId, ownerUserId, now - TASK_ACTIVITY_WINDOW_MS, TASK_ACTIVITY_LIMITS.upkeepChanges).filter(isRow);
  const marks = new Map<string, TaskMark>();
  for (const change of recent) {
    const rowId = change.target.rowId;
    if (change.applicationState !== 'applied' || !live.has(rowId) || change.rowAction === 'removed') continue;
    const prior = marks.get(rowId);
    marks.set(rowId, { rowId, kind: prior?.kind === 'new' || change.rowAction === 'added' ? 'new' : 'updated', at: change.createdAt });
  }
  return {
    suggestions,
    marks: [...marks.values()].sort((a, b) => b.at - a.at),
    latestUpkeep: latestUpkeep(recent, ownerUserId, now),
  };
}

function latestUpkeep(recent: readonly RowChange[], ownerUserId: string, now: number): TaskUpkeep | null {
  const newest = recent.at(-1);
  if (!newest) return null;
  const batch = recent.filter((change) => change.batchId === newest.batchId);
  if (batch.some((change) => change.applicationState === 'reverted')) return null;
  // Written straight away, not suggested first and accepted since.
  const written = batch.filter((change) => change.applicationState === 'applied' && change.proposalState === null);
  const counts = {
    added: written.filter((change) => change.rowAction === 'added').length,
    updated: written.filter((change) => change.rowAction === 'updated').length,
    removed: written.filter((change) => change.rowAction === 'removed').length,
    suggested: batch.filter((change) => change.proposalState === 'pending').length,
  };
  if (!counts.added && !counts.updated && !counts.removed && !counts.suggested) return null;
  return { batchId: newest.batchId, at: newest.createdAt, ...counts, source: upkeepSource(newest, ownerUserId, now) };
}

/** The one conversation an upkeep batch read, while it is still there. */
function upkeepSource(change: PageChangeDto, ownerUserId: string, now: number): TaskUpkeep['source'] {
  if (change.source.kind !== 'maintenance') return null;
  const cited = [...new Map(change.source.evidence.map((entry) => [entry.nodeId, entry])).values()];
  if (cited.length !== 1) return null;
  const entry = cited[0]!;
  const card = threadStates({ ownerUserId, nodeIds: [entry.nodeId], now })[0];
  return card ? { nodeId: entry.nodeId, turnId: entry.turnId, assistantId: entry.messageId ?? entry.assistantId, title: card.title } : null;
}

/**
 * Who made a task, from its first change record; null when that is not its
 * creation (a task the database was made with). The user's own agent (upkeep,
 * a check-in, or a conversation in its workspace) is a CompanionActor, shown
 * "Created by <name>".
 */
export function taskOrigin(databaseId: string, rowId: string, ownerUserId: string): TaskOrigin | null {
  const database = taskDatabase(databaseId, ownerUserId);
  if (!database.rows.some((row) => row.id === rowId)) throw new PageWriteError(404, 'not_found', 'Task not found');
  const first = firstRowChange(databaseId, rowId, ownerUserId, database.workspaceId);
  if (first?.rowAction !== 'added') return null;
  const linked = first.conversations;
  const source = first.source;
  if (source.kind === 'user') return { by: 'you', conversations: linked, at: first.createdAt };
  const read = source.kind === 'maintenance' ? new Set(source.evidence.map((entry) => entry.nodeId)).size : 0;
  return { by: companionActorOf(source) ?? 'agent', conversations: linked || read, at: first.createdAt };
}
