import { describe, expect, it } from 'vitest';
import { BOT_LIMITS, type BotStep, type BotTaskDto } from 'michi-shared';
import {
  botStepLine,
  botStepsLayout,
  botTaskGroups,
  botTaskView,
  currentBotStep,
  doneBotTaskPage,
  isBotTaskGoalMessage,
  nextDoneShown,
  DONE_FIRST_PAGE,
} from './selectors';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

let seq = 0;
function step(patch: Partial<BotStep> & Pick<BotStep, 'text'>): BotStep {
  seq += 1;
  return { id: `s${seq}`, seq, result: null, status: 'done', requestId: null, closedBy: null, createdAt: NOW, updatedAt: NOW, ...patch };
}

function task(rowId: string, patch: Partial<BotTaskDto> = {}): BotTaskDto {
  return {
    ref: { workspaceId: 'w1', databaseId: 'd1', rowId },
    rev: 1, botId: 'builder', sessionNodeId: `n-${rowId}`, title: rowId, goal: '', state: 'running', status: 'doing',
    origin: 'bot', requesterBotId: null, replyTo: null, parentMessage: null, steps: [], request: null, result: null, error: null,
    conversationIds: [], startedAt: NOW - DAY, endedAt: null, updatedAt: NOW - MIN, ...patch,
  };
}

describe('Bot task selectors', () => {
  it('reads the current step as the newest running one', () => {
    const steps = [step({ text: 'a', status: 'running' }), step({ text: 'b', status: 'done' }), step({ text: 'c', status: 'running' })];
    expect(currentBotStep({ steps })?.text).toBe('c');
    expect(currentBotStep({ steps: [step({ text: 'x' })] })).toBeNull();
  });

  it('places each state’s line where the row shows it', () => {
    const running = task('r', { steps: [step({ text: '改 Composer', status: 'running' })] });
    expect(botTaskView(running)).toMatchObject({ line: '改 Composer', linePlace: 'end', since: null });
    const waiting = task('w', { state: 'waiting_user', request: { id: 'q', kind: 'approval', short: 'npm test 要你批准', since: NOW - 3 * MIN } });
    expect(botTaskView(waiting)).toMatchObject({ line: 'npm test 要你批准', linePlace: 'below', since: NOW - 3 * MIN, status: 'waiting' });
    const failed = task('f', { state: 'failed', error: 'PDF export crashed', endedAt: NOW - 5 * MIN });
    expect(botTaskView(failed)).toMatchObject({ line: 'PDF export crashed', linePlace: 'below', since: NOW - 5 * MIN, status: 'waiting' });
    const done = task('d', { state: 'done', result: 'Shipped', endedAt: NOW - DAY });
    expect(botTaskView(done)).toMatchObject({ line: 'Shipped', linePlace: 'none', since: NOW - DAY, status: 'done' });
    expect(botTaskView(task('s', { state: 'stopped', endedAt: NOW - 2 * MIN }))).toMatchObject({ linePlace: 'none', status: 'todo' });
  });

  it('groups own and outgoing tasks once each: waiting oldest first, failed with them, To do for stopped', () => {
    const groups = botTaskGroups(
      [
        task('late', { state: 'waiting_user', request: { id: 'a', kind: 'choice', short: 'A / B', since: NOW - MIN } }),
        task('early', { state: 'waiting_user', request: { id: 'b', kind: 'choice', short: 'A / B', since: NOW - 40 * MIN } }),
        task('broke', { state: 'failed', error: 'x', endedAt: NOW - 10 * MIN }),
        task('run'),
        task('stop', { state: 'stopped', endedAt: NOW - MIN }),
        task('old', { state: 'done', endedAt: NOW - 8 * DAY }),
      ],
      [task('run', {}), task('handed', { botId: 'reviewer' })],
      NOW,
    );
    expect(groups.waiting.map((t) => t.title)).toEqual(['early', 'broke', 'late']);
    expect(groups.running.map((t) => t.title).sort()).toEqual(['handed', 'run']);
    expect(groups.todo.map((t) => t.title)).toEqual(['stop']);
    expect(groups.done).toEqual([]);
    expect(groups.olderDoneCount).toBe(1);
  });

  it('pages Done 5 first, then 10 at a time', () => {
    expect(DONE_FIRST_PAGE).toBe(BOT_LIMITS.donePage);
    expect(doneBotTaskPage(17, DONE_FIRST_PAGE)).toEqual({ visible: 5, more: 10 });
    expect(doneBotTaskPage(17, nextDoneShown(5))).toEqual({ visible: 15, more: 2 });
    expect(doneBotTaskPage(17, nextDoneShown(15))).toEqual({ visible: 17, more: 0 });
    expect(doneBotTaskPage(3, 5)).toEqual({ visible: 3, more: 0 });
  });

  it('writes a step with ：after CJK text and : after other text', () => {
    expect(botStepLine({ text: '找原因', result: 'inputmode 不对' })).toEqual({ text: '找原因', separator: '：', result: 'inputmode 不对' });
    expect(botStepLine({ text: 'Find cause', result: '键盘 bug' })).toEqual({ text: 'Find cause', separator: ': ', result: '键盘 bug' });
    expect(botStepLine({ text: 'Find cause', result: null }).separator).toBe('');
  });

  it('lays Steps out per D18a', () => {
    const done = [1, 2, 3, 4, 5].map((n) => step({ text: `d${n}` }));
    const running = step({ text: 'now', status: 'running' });
    const live = botStepsLayout([...done, running], 'running', null);
    expect(live.mode).toBe('running');
    expect(live.shown.map((s) => s.text)).toEqual(['now', 'd5', 'd4', 'd3']);
    expect(live.folded.map((s) => s.text)).toEqual(['d2', 'd1']);

    const waitStep = step({ text: 'pick', status: 'waiting', requestId: 'q1' });
    const waiting = botStepsLayout([...done, waitStep], 'waiting_user', { id: 'q1' });
    expect(waiting).toMatchObject({ mode: 'waiting', requestStepId: waitStep.id });
    expect(waiting.shown.map((s) => s.text)).toEqual(['pick']);
    expect(waiting.folded).toHaveLength(5);

    const finished = botStepsLayout(done, 'done', null);
    expect(finished).toMatchObject({ mode: 'done', shown: [] });
    expect(finished.folded.map((s) => s.text)).toEqual(['d5', 'd4', 'd3', 'd2', 'd1']);
  });
});

describe('isBotTaskGoalMessage', () => {
  const from = { fromNodeId: 'builder-main', fromTitle: 'Bot', hop: 1 };
  const goal = 'Make the keyboard close.';
  it('finds the thread message that delivered the goal, and only that', () => {
    expect(isBotTaskGoalMessage({ goal }, { role: 'user', text: ` ${goal}\n`, threadMessage: from })).toBe(true);
    // A later say_to_task, the person's own words, a reply, and a task with no goal stay in the list.
    expect(isBotTaskGoalMessage({ goal }, { role: 'user', text: 'Also check iPad.', threadMessage: from })).toBe(false);
    expect(isBotTaskGoalMessage({ goal }, { role: 'user', text: goal })).toBe(false);
    expect(isBotTaskGoalMessage({ goal }, { role: 'user', text: goal, threadMessage: { ...from, kind: 'reply' } })).toBe(false);
    expect(isBotTaskGoalMessage({ goal }, { role: 'assistant', text: goal, threadMessage: from })).toBe(false);
    expect(isBotTaskGoalMessage({ goal: ' ' }, { role: 'user', text: ' ', threadMessage: from })).toBe(false);
  });
});
