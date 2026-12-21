import {
  BOT_LIMITS,
  botTaskKey,
  botTaskLine,
  groupBotTasks,
  selectCurrentStep,
  stepsNewestFirst,
  taskStatusForBotState,
  type BotStep,
  type BotTaskDto,
  type BotTaskGroups,
  type BotTaskRequest,
  type BotTaskState,
} from 'michi-shared';
import type { ChatMessage } from '../chatTypes';

/**
 * What the Tasks row, the task detail and the main-chat receipt read from a
 * Bot task. Thin wrappers over shared/src/bots.ts so the three surfaces say
 * the same thing (D18d): the current step is selectCurrentStep's, the line is
 * botTaskLine's, the groups are groupBotTasks'. Nothing here keeps state.
 */

export type BotTaskStatus = ReturnType<typeof taskStatusForBotState>;

/** D18d: the newest running step, or null. */
export const currentBotStep = (task: Pick<BotTaskDto, 'steps'>): BotStep | null => selectCurrentStep(task.steps);

/** D18d: the one line a row, a receipt and a board card show for a task. */
export const botTaskLineOf = (task: Pick<BotTaskDto, 'state' | 'steps' | 'request' | 'result' | 'error'>): string => botTaskLine(task);

/**
 * The message that delivered the task's goal into its session (backend
 * botTaskDelivery.ts: a thread message whose text is the goal). The task's
 * lead shows the goal once above the session (UI05), so the session's list
 * leaves this message out; the runtime keeps it as it was sent.
 */
export function isBotTaskGoalMessage(task: Pick<BotTaskDto, 'goal'>, message: Pick<ChatMessage, 'role' | 'text' | 'threadMessage'>): boolean {
  const goal = task.goal.trim();
  return !!goal && message.role === 'user' && !!message.threadMessage && message.threadMessage.kind !== 'reply'
    && message.text.trim() === goal;
}

/** Work is going on: the task runs, or its Bot is judging a question (D16). */
export const isBotTaskRunning = (state: BotTaskState): boolean => state === 'running' || state === 'asking_bot';

/**
 * Where a row puts its line (D18b/D18d). Running: the current step at the
 * row end. Waiting and failed: the time at the row end, the request or the
 * error on a second line. The rest: the time alone.
 */
export interface BotTaskView {
  state: BotTaskState;
  status: BotTaskStatus;
  /** botTaskLine(task). */
  line: string;
  /** The line goes at the row end (running) or under the title (waiting, failed). */
  linePlace: 'end' | 'below' | 'none';
  /** When the time at the row end counts from; null while it runs. */
  since: number | null;
}

export function botTaskView(task: Pick<BotTaskDto, 'state' | 'steps' | 'request' | 'result' | 'error' | 'endedAt' | 'updatedAt'>): BotTaskView {
  const line = botTaskLine(task);
  const status = taskStatusForBotState(task.state);
  if (isBotTaskRunning(task.state)) return { state: task.state, status, line, linePlace: line ? 'end' : 'none', since: null };
  const since = task.state === 'waiting_user'
    ? task.request?.since ?? task.updatedAt
    : task.endedAt ?? task.updatedAt;
  const below = (task.state === 'waiting_user' || task.state === 'failed') && line !== '';
  return { state: task.state, status, line, linePlace: below ? 'below' : 'none', since };
}

/**
 * The Tasks panel's groups (D14/D15, C01 default): the Bot's own tasks and
 * the ones it handed out, each once, in groupBotTasks' order.
 */
export function botTaskGroups(tasks: readonly BotTaskDto[], outgoing: readonly BotTaskDto[], now: number): BotTaskGroups {
  const seen = new Set<string>();
  const all: BotTaskDto[] = [];
  for (const task of [...tasks, ...outgoing]) {
    const key = botTaskKey(task.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    all.push(task);
  }
  return groupBotTasks(all, now);
}

/** D15: how many Done rows show at first. */
export const DONE_FIRST_PAGE = BOT_LIMITS.donePage;

/**
 * D15 paging of the Done group: `shown` rows asked for, of `total`. Returns
 * how many show and what the next "Show {n} more" adds (0: no such line).
 */
export function doneBotTaskPage(total: number, shown: number): { visible: number; more: number } {
  const visible = Math.min(total, Math.max(0, shown));
  return { visible, more: Math.min(total - visible, BOT_LIMITS.doneMore) };
}

/** The Done rows asked for after one more "Show more". */
export const nextDoneShown = (shown: number): number => shown + BOT_LIMITS.doneMore;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A step as one line, `text：result` for CJK text and `text: result` otherwise (D18). */
export function botStepLine(step: Pick<BotStep, 'text' | 'result'>): { text: string; separator: string; result: string } {
  const result = step.result ?? '';
  return { text: step.text, separator: result ? (CJK.test(step.text) ? '：' : ': ') : '', result };
}

/**
 * Which Steps show and which fold (D18a), newest first.
 * - done: everything folds into "{N} steps · done"; the result goes below.
 * - waiting: the steps not done, the request under the waiting step; all done ones fold into "{N} steps done".
 * - otherwise: the steps not done and the latest 3 done; older ones fold into "{N} earlier".
 */
export interface BotStepsLayout {
  mode: 'done' | 'waiting' | 'running';
  /** Shown above the fold, newest first. */
  shown: BotStep[];
  /** Behind the fold line, newest first. */
  folded: BotStep[];
  /** The step the request card sits under (waiting); null when none matches. */
  requestStepId: string | null;
}

export const LIVE_DONE_STEPS = 3;

export function botStepsLayout(steps: readonly BotStep[], state: BotTaskState, request: Pick<BotTaskRequest, 'id'> | null): BotStepsLayout {
  const ordered = stepsNewestFirst(steps);
  const done = ordered.filter((step) => step.status === 'done');
  const open = ordered.filter((step) => step.status !== 'done');
  if (state === 'done') return { mode: 'done', shown: [], folded: ordered, requestStepId: null };
  const waitingSteps = open.filter((step) => step.status === 'waiting');
  if (state === 'waiting_user' && waitingSteps.length > 0) {
    const under = (request && waitingSteps.find((step) => step.requestId === request.id)) || waitingSteps[0];
    return { mode: 'waiting', shown: open, folded: done, requestStepId: under.id };
  }
  const shown = stepsNewestFirst([...open, ...done.slice(0, LIVE_DONE_STEPS)]);
  return { mode: 'running', shown, folded: done.slice(LIVE_DONE_STEPS), requestStepId: null };
}
