import { createHash } from 'node:crypto';
import { BOT_TOOL, type BotReplyTo } from 'michi-shared';
import { BotError, type BotCaller, type BotServices } from '../services/bots/contract';
import { botServices } from '../services/bots';
import { threadMessagingDeps, sendToThreadTool } from './threadMessageTool';
import { deliverBotTask, inheritedBotReadExclusions } from './botTaskDelivery';
import type { BotToolContext } from './botTools';
import type { McpTextResult } from './tools/types';

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new BotError('invalid', `${key} is required`);
  return value.trim();
}

export async function runBotHandoffTool(
  name: string, caller: BotCaller, args: Record<string, unknown>, ctx: BotToolContext, services: BotServices = botServices,
): Promise<McpTextResult> {
  if (caller.role !== 'main') throw new BotError('layer', `${name} is only available in a Bot main chat.`);
  if (!caller.turnId || !ctx.toolCallId) throw new BotError('invalid', `${name} needs a turn and tool call id.`);
  const label = text(args, 'bot');
  const target = services.registry.get(caller.ownerUserId, label) ?? services.registry.findByName(caller.ownerUserId, label);
  if (!target || target.archivedAt !== null) throw new BotError('not_found', `No live Bot ${label} belongs to this owner.`);
  if (target.id === caller.botId) throw new BotError('invalid', `${name} cannot target this same Bot.`);
  // Match the existing thread-message workspace boundary; settings exclusions
  // further narrow it, they never authorize crossing into another workspace.
  if (target.defaultWorkspaceId !== caller.workspaceId) throw new BotError('forbidden', 'The target Bot must be in this workspace.');
  const id = `bot:${createHash('sha256').update(JSON.stringify([caller.nodeId, caller.turnId, ctx.toolCallId, name])).digest('hex')}`;
  const exclusions = inheritedBotReadExclusions(caller, services);
  if (name === BOT_TOOL.askBot) {
    const question = text(args, 'question');
    return sendToThreadTool({ ...caller, isAgentRun: false }, { nodeId: target.mainNodeId, text: question, wake: true },
      async () => ({ approved: true }), ctx.messaging === undefined ? threadMessagingDeps() : ctx.messaging,
      { bot: { targetBotId: target.id, turnId: id, readExclusions: exclusions } });
  }
  if (name !== BOT_TOOL.handoff) throw new BotError('invalid', 'Unknown Bot handoff tool');
  const destination = text(args, 'reply_to');
  const binding = services.nodes.bindingForNode(destination, caller.ownerUserId);
  if (!binding || binding.botId !== caller.botId || binding.role === 'branch' || binding.workspaceId !== caller.workspaceId) {
    throw new BotError('invalid', 'reply_to must be your main chat or one of your task sessions.');
  }
  const replyTo: BotReplyTo = { botId: caller.botId, nodeId: binding.nodeId, task: binding.task };
  const task = await services.tasks.openTask(caller.ownerUserId, {
    botId: target.id, title: text(args, 'title'), goal: text(args, args.goal !== undefined ? 'goal' : 'brief'),
    origin: 'handoff', requesterBotId: caller.botId, replyTo, operationId: id,
    dispatchedFrom: { nodeId: caller.nodeId, turnId: caller.turnId },
  });
  if (task.state === 'running') await deliverBotTask(caller, task, task.goal, id, ctx, services);
  return { content: [{ type: 'text', text: JSON.stringify({
    task: task.ref, botId: task.botId, sessionNodeId: task.sessionNodeId, title: task.title,
  }) }] };
}
