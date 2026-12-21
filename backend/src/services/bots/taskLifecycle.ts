import { BOT_LIMITS, clipCodePoints, type DurableTurnSnapshot } from 'michi-shared';
import { botNodes } from './registry';
import { botTasks, onStopRequested } from './tasks';
import { BotError, type BotCaller, type BotServices, type BotTaskService } from './contract';
import { botNodeOwner, latestTurnId, turnExists } from './nodeRows';
import { runAfterCommit, runInTransaction } from '../db';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import type { TurnFinalizedEvent } from '../../agents/chatHubTypes';

/** The single resume rule for both human messages and say_to_task. */
export function acceptBotTaskMessage(
  owner: string, nodeId: string, human: boolean, tasks: BotTaskService = botTasks,
): void {
  const task = tasks.getBySessionNode(owner, nodeId);
  if (!task) return;
  if (task.state === 'done') {
    if (!human) throw new BotError('conflict', 'This task is done. Open a new task for new work.');
    return;
  }
  if (task.state === 'stopped' || task.state === 'idle') {
    tasks.transition(owner, task.ref, { state: 'running', by: human ? 'user' : 'bot' });
  }
}

/** A Bot human turn stays on the main DB connection, with its ledger and episode. */
export function beginBotTaskTurn(snapshot: DurableTurnSnapshot, begin: () => void): boolean {
  const node = botNodeOwner(snapshot.nodeId);
  if (!node) return false;
  const owner = node.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
  const binding = botNodes.bindingForNode(snapshot.nodeId, owner);
  if (binding?.role !== 'task') return false;
  runInTransaction(() => {
    // Replaying an already accepted message cannot resume an episode again.
    const existing = turnExists(snapshot.turnId);
    begin();
    if (existing || !snapshot.userMessage) return;
    const metadata = snapshot.userMessage.metadata ?? {};
    const synthetic = ['threadMessage', 'scheduledJobId', 'companionSend', 'autoContinue',
      'agentRunWake', 'crWake', 'botWake', 'redoes', 'startedFrom'];
    if (!synthetic.some(key => (metadata as Record<string, unknown>)[key] != null)) {
      acceptBotTaskMessage(owner, snapshot.nodeId, true);
    }
  });
  return true;
}

/** All runtime adapters finish at this boundary; cancel and old turns are inert. */
export function failBotTaskTurn(
  turn: Pick<TurnFinalizedEvent, 'nodeId' | 'turnId' | 'ownerUserId' | 'outcome' | 'stopReason' | 'error'>,
  services?: Pick<BotServices, 'nodes' | 'tasks'>,
): void {
  if (turn.outcome !== 'error' || turn.stopReason === 'cancelled') return;
  const owner = turn.ownerUserId ?? LOCAL_AGENT_OWNER_ID;
  const nodes = services?.nodes ?? botNodes, tasks = services?.tasks ?? botTasks;
  const binding = nodes.bindingForNode(turn.nodeId, owner);
  if (binding?.role !== 'task') return;
  // A late terminal event must not fail a newer foreground turn.
  const latest = latestTurnId(turn.nodeId);
  if (latest && latest !== turn.turnId) return;
  failBotTaskDelivery(owner, turn.nodeId, turn.error ?? 'Task turn failed', tasks);
}

export function failBotTaskDelivery(owner: string, nodeId: string, error: unknown, tasks: BotTaskService = botTasks): void {
  const task = tasks.getBySessionNode(owner, nodeId);
  if (!task || !['running', 'asking_bot', 'waiting_user'].includes(task.state)) return;
  tasks.transition(owner, task.ref, { state: 'failed', by: 'system',
    error: clipCodePoints(error instanceof Error ? error.message : String(error), BOT_LIMITS.taskResult) || 'Task turn failed' });
}

/** A person's answer to a task's choice card: its ledger line, its step's answer and the task
 * running again commit together. Fakes (services other than botServices) write without one. */
export function recordBotTaskChoice(
  services: BotServices, real: boolean, caller: BotCaller & { task: NonNullable<BotCaller['task']> }, requestId: string, answer: string,
): void {
  const write = () => {
    services.ledger.append(caller.ownerUserId, {
      botId: caller.botId, workspaceId: caller.workspaceId, task: caller.task, nodeId: caller.nodeId,
      kind: 'chose', text: answer, requestId, eventKey: `choice:${requestId}`,
    });
    services.steps.answer(caller.ownerUserId, caller.task, requestId, answer, 'user');
    services.tasks.transition(caller.ownerUserId, caller.task, { state: 'running', request: null, by: 'user' });
  };
  if (real) runInTransaction(write); else write();
}

/**
 * A person's Stop or ✓ Mark Done ends the task session's running turn once
 * the state change commits (owner 2026-12-18); its open card ends with that
 * turn. A rolled-back change cancels nothing.
 */
export function installBotTaskStop(hub: { cancel(chatId: string): boolean }): () => void {
  return onStopRequested((_owner, task) => {
    runAfterCommit(() => { hub.cancel(task.sessionNodeId); }, `bot-task-stop:${task.sessionNodeId}`);
  });
}
