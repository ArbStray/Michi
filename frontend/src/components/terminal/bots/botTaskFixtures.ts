import type { BotStep, BotTaskDto } from 'michi-shared';

/** In-memory Bot tasks for the Tasks and Steps tests (no API: wave 2 wires data). */

export const FIXTURE_NOW = 1_800_000_000_000;
export const MIN = 60_000;
export const DAY = 24 * 60 * MIN;

let seq = 0;
export function fixtureStep(patch: Partial<BotStep> & Pick<BotStep, 'text'>): BotStep {
  seq += 1;
  return { id: `step-${seq}`, seq, result: null, status: 'done', requestId: null, closedBy: 'bot', createdAt: FIXTURE_NOW, updatedAt: FIXTURE_NOW, ...patch };
}

export function fixtureTask(rowId: string, patch: Partial<BotTaskDto> = {}): BotTaskDto {
  return {
    ref: { workspaceId: 'w1', databaseId: 'tasks', rowId },
    rev: 1,
    botId: 'builder',
    sessionNodeId: `chat-${rowId}`,
    title: rowId,
    goal: '',
    state: 'running',
    status: 'doing',
    origin: 'bot',
    requesterBotId: null,
    replyTo: null,
    parentMessage: null,
    steps: [],
    request: null,
    result: null,
    error: null,
    conversationIds: [`chat-${rowId}`],
    startedAt: FIXTURE_NOW - DAY,
    endedAt: null,
    updatedAt: FIXTURE_NOW - MIN,
    ...patch,
  };
}

/** Five done steps under one running step (spec A04). */
export function runningWithFiveDone(): BotStep[] {
  return [
    fixtureStep({ text: '读代码', result: '找到 Composer' }),
    fixtureStep({ text: '复现', result: '手机上能复现' }),
    fixtureStep({ text: '找原因', result: 'inputmode 不对' }),
    fixtureStep({ text: '改 inputmode', result: '改好了' }),
    fixtureStep({ text: '加测试', result: '3 个用例' }),
    fixtureStep({ text: '跑 npm test', status: 'running' }),
  ];
}
