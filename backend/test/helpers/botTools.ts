import type { BotCaller, BotServices } from '../../src/services/bots/contract';
import { unimplemented } from '../../src/services/bots/contract';
import type { BotTaskDto, BotStep } from 'michi-shared';
import type { ThreadMessagingDeps } from '../../src/agents/threadMessageTool';
import type { AgentSession } from '../../src/agents/types';

export function botFixture() {
  const task: BotTaskDto = {
    ref: { workspaceId: 'ws', databaseId: 'db', rowId: 'task' }, rev: 1,
    botId: 'bot', sessionNodeId: 'task-node', title: 'Fix keyboard', goal: 'Fix the keyboard',
    state: 'running', status: 'doing', origin: 'bot', requesterBotId: null, replyTo: null, parentMessage: null,
    steps: [], request: null, result: null, error: null, conversationIds: ['task-node'],
    startedAt: 1, endedAt: null, updatedAt: 1,
  };
  const main: BotCaller = {
    ownerUserId: 'owner', workspaceId: 'ws', nodeId: 'main', turnId: 'turn',
    botId: 'bot', role: 'main', task: null,
  };
  let binding: BotCaller | null = main;
  const records: Array<{ name: string; args: unknown[] }> = [];
  const record = (name: string, ...args: unknown[]) => { records.push({ name, args }); };
  const step: BotStep = { id: 'step', seq: 1, text: 'Check', result: null, status: 'running',
    requestId: null, closedBy: null, createdAt: 1, updatedAt: 1 };
  const services: BotServices = {
    registry: unimplemented('test registry'),
    nodes: { bindingForNode(nodeId, owner) {
      record('binding', nodeId, owner);
      return binding && nodeId === binding.nodeId && owner === binding.ownerUserId ? { ...binding } : null;
    } },
    tasks: {
      async openTask(owner, input) { record('open', owner, input); return task; },
      get(owner, ref) { record('get', owner, ref); return task; },
      getBySessionNode: () => task,
      listForBot(owner, bot) { record('list', owner, bot); return { tasks: [task], outgoing: [{ ...task, botId: 'other', title: 'Excluded' }] }; },
      openTasks: () => [task],
      transition(owner, ref, next) { record('transition', owner, ref, next); Object.assign(task, next); return task; },
      markDone(owner, ref, input) { record('done', owner, ref, input); return task; },
      stop: () => task,
    },
    steps: {
      list: () => task.steps,
      start(owner, ref, input) { record('start', owner, ref, input); return step; },
      finish(owner, ref, input) { record('finish', owner, ref, input); return step; },
      waitOn(owner, ref, id) { record('wait', owner, ref, id); Object.assign(step, { status: 'waiting', requestId: id }); return step; },
      answer(owner, ref, id, answer, by) { record('answer', owner, ref, id, answer, by); Object.assign(step, { status: 'done', result: answer }); return step; },
      recordHandoffResult: () => step,
    },
    ledger: {
      ...unimplemented<BotServices['ledger']>('test ledger'),
      append(owner, input) { record('ledger', owner, input); return null; },
    } as BotServices['ledger'],
  };
  const messaging: ThreadMessagingDeps = {
    async ensureSession(input) { record('ensure', input); return { id: 'task-session' } as AgentSession; },
    async acquireRestoreLock(nodeId) { record('lock', nodeId); return () => record('release'); },
    async startTurn(args) {
      record('turn', args);
      return { turnId: args.turnId, assistantId: 'assistant', done: Promise.resolve(), existing: false };
    },
    newTurnId: () => { throw new Error('Must use stable turn id'); },
    startWaitMs: 10,
  };
  return { task, step, main, services, records, messaging, setBinding(next: BotCaller | null) { binding = next; } };
}
