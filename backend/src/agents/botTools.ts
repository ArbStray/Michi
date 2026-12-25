import { createHash } from 'node:crypto';
import {
  BOT_LEDGER_GLYPH, BOT_LIMITS, BOT_MAIN_TOOLS, BOT_TASK_TOOLS, BOT_TOOL, selectCurrentStep,
  type BotReceiptOutput, type BotTaskDto, type BotToolName,
} from 'michi-shared';
import { botServices, BotError, type BotCaller, type BotServices } from '../services/bots';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';
import { isBotNode } from '../services/bots/nodeRows';
import { typedTextOfTurn } from '../services/memory/typedText';
import { activeTurnTrust } from '../services/turnTrust';
import type { BuiltinTool, ParamField } from './builtinTools';
import { isScheduledJobToolName } from './scheduledJobToolNames';
import type { ThreadMessagingDeps } from './threadMessageTool';
import type { McpTextResult } from './tools/types';
import { deliverBotTask } from './botTaskDelivery';
import { runBotHandoffTool } from './botHandoffTools';
import { botReadExclusions } from '../services/bots/readScope';
import { judgeBotApproval } from './botApprovalTools';

type BotTool = BuiltinTool & { name: BotToolName };
const str = (optional = false): ParamField => ({ type: 'string', ...(optional ? { optional } : {}) });
const definition = (name: BotToolName, description: string, object: Record<string, ParamField>): BotTool =>
  ({ name, description, parameters: { object } });

export const BOT_TOOLS: readonly BotTool[] = [
  definition(BOT_TOOL.openTask, 'Open a task for one piece of work. Do the work inside its session.', {
    title: str(), goal: str(), new_work: { type: 'boolean', optional: true },
  }),
  definition(BOT_TOOL.say, 'Send a message to one of your task sessions.', { task_id: str(), text: str() }),
  definition(BOT_TOOL.stepStart, `Start the next milestone. text: what you are doing, at most ${BOT_LIMITS.stepText} characters.`, { text: str() }),
  definition(BOT_TOOL.stepFinish, `Finish the current milestone with its conclusion, at most ${BOT_LIMITS.stepResult} characters.`, { result: str() }),
  definition(BOT_TOOL.markDone, 'Finish the task with a short result.', { result: str() }),
  definition(BOT_TOOL.readLedger, 'Read a Bot ledger. Cite its lines using their L12 ids.', {
    bot: str(true), before: { type: 'integer', optional: true, minimum: 1 },
    limit: { type: 'integer', optional: true, minimum: 1 },
  }),
  definition(BOT_TOOL.askBot, 'Ask another Bot one question. The answer comes back here.', { bot: str(), question: str() }),
  definition(BOT_TOOL.handoff, 'Hand work to another Bot. The result comes back to reply_to.', {
    bot: str(), title: str(), goal: str(), reply_to: str(),
  }),
  definition(BOT_TOOL.createRoutine, 'Create a scheduled routine you run.', { name: str(), schedule: str(), prompt: str() }),
  definition(BOT_TOOL.answerWorker, 'Answer a worker question without involving the user.', { task_id: str(), answer: str() }),
  definition(BOT_TOOL.escalateToUser, 'Pass a worker question to the user as a choice card.', {
    task_id: str(), question: str(), options: { type: { array: 'string' }, minItems: 2 },
    recommended: { type: 'integer', minimum: 0 },
  }),
  definition(BOT_TOOL.judgeApproval, 'Judge an approval request in your task.', {
    request_id: str(), verdict: { type: 'string', enum: ['block', 'recommend_allow', 'recommend_deny', 'approve'] }, reason: str(),
  }),
];

export const BOT_TOOLS_READY: ReadonlySet<string> = new Set([
  BOT_TOOL.openTask, BOT_TOOL.say, BOT_TOOL.stepStart, BOT_TOOL.stepFinish, BOT_TOOL.markDone, BOT_TOOL.readLedger, BOT_TOOL.askBot, BOT_TOOL.handoff,
  BOT_TOOL.judgeApproval,
]);
export const isBotTool = (name: string): boolean => BOT_TOOLS.some(tool => tool.name === name);

const MAIN_EXTRAS = new Set(['memory_search', 'memory_save', 'michi_docs']);
const ORCHESTRATION = new Set([
  'send_to_thread', 'spawn_branches', 'manage_threads', 'propose_multi_model_plan',
  'list_workflows', 'propose_workflow', 'run_workflow', 'save_workflow', 'propose_delegation_policy',
]);

/** One policy for listing and executing, regardless of runtime or permission tier. */
export function botToolAllowed(name: string, caller: BotCaller | null): boolean {
  if (isBotTool(name)) {
    if (!caller || caller.role === 'branch' || !BOT_TOOLS_READY.has(name)) return false;
    if ((name === BOT_TOOL.askBot || name === BOT_TOOL.handoff) && caller.role !== 'main') return false;
    return (caller.role === 'main' ? BOT_MAIN_TOOLS : BOT_TASK_TOOLS).includes(name);
  }
  if (!caller || caller.role === 'branch') return true;
  if (caller.role === 'main') return name === 'list_tasks' || MAIN_EXTRAS.has(name);
  return !isScheduledJobToolName(name) && !ORCHESTRATION.has(name);
}

export function assertBotToolAllowed(name: string, caller: BotCaller | null): void {
  if (!botToolAllowed(name, caller)) {
    throw new BotError('layer', `${name} is not available in this ${caller?.role ?? 'non-Bot'} session.`);
  }
}

/** The source is always a runtime binding, never tool input. */
export function resolveBotCaller(
  binding: { nodeId?: string | null; ownerUserId?: string | null; turnId?: string | null },
  services: BotServices = botServices,
): BotCaller | null {
  if (!binding.nodeId) return null;
  const owner = binding.ownerUserId ?? (process.env.MICHI_CLOUD === '1' ? '' : LOCAL_AGENT_OWNER_ID);
  if (!owner) return null;
  let caller: BotCaller | null;
  try {
    caller = services.nodes.bindingForNode(binding.nodeId, owner);
  } catch (error) {
    // An ordinary chat runs on when the Bot registry is unavailable;
    // a persisted Bot node fails closed.
    if (!(error instanceof BotError) || error.code !== 'unavailable') throw error;
    if (isBotNode(binding.nodeId)) throw error;
    return null;
  }
  return caller && { ...caller, turnId: binding.turnId ?? caller.turnId };
}

export function botToolFailure(error: unknown): McpTextResult {
  if (!(error instanceof BotError)) throw error;
  return { content: [{ type: 'text', text: error.message }], isError: true };
}

export interface BotToolContext {
  toolCallId?: string | null;
  /** Tests can supply the same requested-turn port configured at server boot. */
  messaging?: ThreadMessagingDeps | null;
}

function requiredText(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new BotError('invalid', `${key} is required`);
  return value.trim();
}

function operationId(caller: BotCaller, ctx: BotToolContext, name: string): string {
  if (!caller.turnId || !ctx.toolCallId) throw new BotError('unavailable', `${name} requires an owning turn and tool call id.`);
  return `bot:${createHash('sha256').update(JSON.stringify([caller.nodeId, caller.turnId, ctx.toolCallId, name])).digest('hex')}`;
}


function receipt(task: BotTaskDto): McpTextResult {
  const output: BotReceiptOutput = { task: task.ref, botId: task.botId, sessionNodeId: task.sessionNodeId, title: task.title };
  return { content: [{ type: 'text', text: JSON.stringify(output) }] };
}

export function listBotTasks(caller: BotCaller, services: BotServices = botServices): object[] {
  return services.tasks.listForBot(caller.ownerUserId, caller.botId).tasks.map(task => ({
    task_id: task.ref.rowId, task: task.ref, title: task.title, botId: task.botId,
    sessionNodeId: task.sessionNodeId, state: task.state, currentStep: selectCurrentStep(task.steps), request: task.request,
  }));
}

export async function runBotTool(
  name: string, caller: BotCaller | null, args: Record<string, unknown>, ctx: BotToolContext,
  services: BotServices = botServices,
): Promise<McpTextResult> {
  try {
    assertBotToolAllowed(name, caller);
    if (!caller || !isBotTool(name)) throw new BotError('layer', `${name} requires a Bot session.`);
    const owner = caller.ownerUserId;
    switch (name) {
      case BOT_TOOL.askBot:
      case BOT_TOOL.handoff:
        return await runBotHandoffTool(name, caller, args, ctx, services);
      case BOT_TOOL.judgeApproval: return judgeBotApproval(caller, args);
      case BOT_TOOL.openTask: {
        if (args.new_work !== undefined && typeof args.new_work !== 'boolean') throw new BotError('invalid', 'new_work must be a boolean');
        const title = requiredText(args, 'title'), goal = requiredText(args, 'goal');
        const id = operationId(caller, ctx, name);
        const latest = typedTextOfTurn(caller.nodeId, caller.turnId!).at(-1)?.toLocaleLowerCase() ?? '';
        const named = args.new_work !== true && services.tasks.listForBot(owner, caller.botId).tasks.find(task =>
          task.state !== 'done' && task.title.trim() && latest.includes(task.title.toLocaleLowerCase()));
        if (named) throw new BotError('conflict',
          `The user's message names open task ${named.ref.rowId} “${named.title}”. Use say_to_task with task_id "${named.ref.rowId}", or new_work: true for separate work.`);
        const task = await services.tasks.openTask(owner, {
          botId: caller.botId, title, goal, origin: 'bot', operationId: id,
          dispatchedFrom: { nodeId: caller.nodeId, turnId: caller.turnId! },
        });
        if (task.state === 'running') await deliverBotTask(caller, task, goal, id, ctx, services);
        return receipt(task);
      }
      case BOT_TOOL.say: {
        const taskId = requiredText(args, 'task_id'), text = requiredText(args, 'text');
        const task = services.tasks.listForBot(owner, caller.botId).tasks.find(task => task.ref.rowId === taskId && task.botId === caller.botId);
        if (!task) throw new BotError('not_found', `No task ${taskId} belongs to this Bot.`);
        await deliverBotTask(caller, task, text, operationId(caller, ctx, name), ctx, services);
        return receipt(task);
      }
      case BOT_TOOL.stepStart:
      case BOT_TOOL.stepFinish:
      case BOT_TOOL.markDone: {
        if (!caller.task) throw new BotError('layer', 'This session is not bound to a task.');
        if (name === BOT_TOOL.stepStart) services.steps.start(owner, caller.task, {
          text: requiredText(args, 'text'), sourceKey: operationId(caller, ctx, name),
        });
        else if (name === BOT_TOOL.stepFinish) services.steps.finish(owner, caller.task, {
          result: requiredText(args, 'result'), sourceKey: operationId(caller, ctx, name),
        });
        else services.tasks.markDone(owner, caller.task, { result: requiredText(args, 'result'), by: 'bot' });
        return { content: [{ type: 'text', text: name === BOT_TOOL.markDone ? 'done' : 'ok' }] };
      }
      case BOT_TOOL.readLedger: {
        let sourceId = caller.botId;
        if (args.bot !== undefined) {
          const bot = requiredText(args, 'bot');
          const source = services.registry.get(owner, bot) ?? services.registry.findByName(owner, bot);
          if (!source) throw new BotError('not_found', `No Bot ${bot}.`);
          sourceId = source.id;
        }
        for (const field of ['before', 'limit']) {
          if (args[field] !== undefined && (!Number.isInteger(args[field]) || Number(args[field]) < 1)) {
            throw new BotError('invalid', `${field} must be a positive integer`);
          }
        }
        const carriedExclusions = services === botServices ? botReadExclusions(caller.nodeId, caller.turnId) : caller.carriedReadExclusions;
        const page = services.ledger.page(owner, caller.botId, sourceId, {
          before: args.before as number | undefined, limit: args.limit as number | undefined,
          ...(carriedExclusions?.length ? { carriedExclusions } : {}),
        });
        // The inspector marks the user's lines "You"; to the Bot reading them, "You" would be itself.
        return { content: [{ type: 'text', text: page.lines.map(line =>
          `[${line.id}] ${new Date(line.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ${line.kind === 'user_said' ? 'User' : BOT_LEDGER_GLYPH[line.kind]} ${line.text}`,
        ).join('\n') }] };
      }
      default: throw new BotError('unavailable', `${name} is not ready.`);
    }
  } catch (error) {
    return botToolFailure(error);
  }
}

/** Used when a runtime has not supplied its active-turn attribution callback. */
export function botCallerForSession(binding: { nodeId?: string | null; ownerUserId?: string | null; turnId?: string | null },
  services: BotServices = botServices): BotCaller | null {
  const caller = resolveBotCaller(binding, services);
  return caller && { ...caller, turnId: caller.turnId ?? activeTurnTrust(caller.nodeId)?.turnId ?? null };
}
