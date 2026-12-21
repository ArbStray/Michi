import type { BotCaller, BotServices } from '../services/bots/contract';
import { botServices } from '../services/bots';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';
import { isBotNode } from '../services/bots/nodeRows';

/** An ordinary conversation (no bot_id) never reaches the Bot registry. */
export function botBinding(nodeId: string, ownerUserId: string | null | undefined, services: BotServices = botServices): BotCaller | null {
  if (services === botServices && !isBotNode(nodeId)) return null;
  return services.nodes.bindingForNode(nodeId, ownerUserId ?? LOCAL_AGENT_OWNER_ID);
}
