import type { BotCaller, BotServices } from '../../src/services/bots/contract';
import { unimplemented } from '../../src/services/bots/contract';
import type { BotDto, BotTaskDto } from 'michi-shared';

export function botFixture() {
  const bot: BotDto = {
    id: 'bot-1', name: 'Builder', role: 'Build small changes', shape: 'hex', color: 'c1', builtin: false,
    mainNodeId: 'main', defaultWorkspaceId: 'ws', runtime: { runtimeId: 'claude', modelId: 'model' },
    permissionTier: 'ask', memoryMode: 'own', memory: 'Keep it small', readExclusions: [],
    position: 0, revision: 1, createdAt: 1, updatedAt: 1, archivedAt: null,
  };
  const task: BotTaskDto = {
    ref: { workspaceId: 'ws', databaseId: 'db', rowId: 'row' }, rev: 1, botId: bot.id,
    sessionNodeId: 'task', title: 'Fix focus', goal: '修好焦点', state: 'running', status: 'doing',
    origin: 'bot', requesterBotId: null, replyTo: null, parentMessage: null, steps: [
      { id: 's1', seq: 1, text: 'Find cause', result: 'Found event', status: 'done', requestId: null, closedBy: 'bot', createdAt: 1, updatedAt: 1 },
      { id: 's2', seq: 2, text: 'Fix event', result: null, status: 'running', requestId: null, closedBy: null, createdAt: 2, updatedAt: 2 },
    ], request: null, result: null, error: null, conversationIds: ['task'], startedAt: 1, endedAt: null, updatedAt: 1,
  };
  const advanced: number[] = [];
  const caller = (nodeId: string, ownerUserId: string): BotCaller | null => ['main', 'task', 'branch'].includes(nodeId) && ownerUserId === 'owner'
    ? { botId: bot.id, nodeId, ownerUserId, workspaceId: 'ws', turnId: null,
      role: nodeId === 'main' ? 'main' : nodeId === 'branch' ? 'branch' : 'task', task: nodeId === 'main' ? null : task.ref } : null;
  const services: BotServices = {
    registry: { ...unimplemented<BotServices['registry']>('registry'), get: (owner, id) => owner === 'owner' && id === bot.id ? bot : null } as BotServices['registry'],
    nodes: { bindingForNode: caller },
    tasks: { get: () => task, openTasks: () => [task] } as unknown as BotServices['tasks'],
    steps: { list: () => task.steps } as unknown as BotServices['steps'],
    ledger: {
      delta: () => ({ lines: [{ seq: 12, id: 'L12', botId: bot.id, workspaceId: 'ws',
        kind: 'done', text: 'Fixed', nodeId: 'task', task: task.ref, messageId: null, requestId: null, at: 1 }],
        throughSeq: 12, hasMore: true }),
      advance: (_owner: string, _reader: string, _source: string, through: number) => { advanced.push(through); },
    } as unknown as BotServices['ledger'],
  };
  return { bot, task, services, advanced };
}
