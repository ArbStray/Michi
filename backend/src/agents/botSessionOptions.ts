import { createHash } from 'node:crypto';
import { BOT_MAIN_TOOLS, nodePermissionForTier, type BotPermissionTier, type EffectiveAgentDefinitionV1 } from 'michi-shared';
import type { BotServices } from '../services/bots';
import { botServices } from '../services/bots';
import type { PrimaryAgentBinding } from '../services/chatManager';
import { DEFAULT_PLATFORM_POLICY } from './runs/effectivePermissionPolicy';
import { botBinding } from './botSession';
import { botInstructions, DEFAULT_READY_BOT_TOOLS } from './botInstructions';

/** Same session-open seam as primary agents; callers cannot supply Bot identity or policy. */
export function botSessionBinding(nodeId: string, ownerUserId: string, services: BotServices = botServices,
  readyTools: ReadonlySet<string> = DEFAULT_READY_BOT_TOOLS): (PrimaryAgentBinding & { permission: ReturnType<typeof nodePermissionForTier>; permissionTier: BotPermissionTier }) | null {
  const caller = botBinding(nodeId, ownerUserId, services);
  if (!caller) return null;
  const bot = services.registry.get(caller.ownerUserId, caller.botId);
  if (!bot) throw new Error('Bot session has no live Bot');
  const layer = caller.task ? 'task' : 'main';
  const instructions = botInstructions(bot, layer, readyTools);
  const profileHash = createHash('sha256').update(JSON.stringify([bot, layer, [...readyTools].sort()])).digest('hex');
  const effectiveDefinition: EffectiveAgentDefinitionV1 = {
    version: 1, name: bot.name, description: bot.role, instructions,
    runtimeProfile: { version: 1, ...bot.runtime, reasoning: bot.runtime.reasoning as EffectiveAgentDefinitionV1['runtimeProfile']['reasoning'] },
    fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: DEFAULT_PLATFORM_POLICY,
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: layer === 'task', allowArtifactContext: layer === 'task', maxEstimatedChars: 10000 },
  };
  const permission = nodePermissionForTier(bot.permissionTier);
  return {
    definitionId: null, definitionRevision: bot.revision, effectiveDefinition, profileHash, permission, permissionTier: bot.permissionTier,
    sessionOptions: {
      bootstrapInstructions: instructions, profileHash,
      enableFollowUps: false,
      toolProfile: {
        capabilitySnapshot: { bot: { layer, instructions } },
        ...(layer === 'main' ? { restricted: true, allowedToolNames: BOT_MAIN_TOOLS.filter(name => readyTools.has(name)) } : {}),
      },
    },
  };
}
