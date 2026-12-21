import {
  BOT_COLORS, BOT_LIMITS, BOT_MEMORY_MODES, BOT_PERMISSION_TIERS, BOT_SHAPES,
  codePoints, parseAgentRunAttemptDtoV1, type BotCreateInput, type BotRuntimeProfile, type RuntimeReasoning,
} from 'michi-shared';
import { BotError } from '../contract';

export const botNameKey = (name: string): string => name.normalize('NFKC').toLowerCase().trim();

function text(value: unknown, key: string, max: number, nonempty = false): string {
  if (typeof value !== 'string') throw new BotError('invalid', `Invalid ${key}`);
  const result = nonempty ? value.trim() : value;
  if (codePoints(result) > max || (nonempty && !result)) throw new BotError('invalid', `Invalid ${key}`);
  return result;
}

export function validateBotRuntime(value: unknown): BotRuntimeProfile & { reasoning?: RuntimeReasoning | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['runtimeId', 'providerId', 'modelId', 'reasoning'].includes(key))) {
    throw new BotError('invalid', 'Invalid runtime profile');
  }
  try {
    // The shared runtime parser is private; this strict public parser delegates to it.
    const profile = parseAgentRunAttemptDtoV1({
      version: 1, id: 'profile-validation', runId: 'profile-validation', attemptIndex: 0, profileIndex: 0,
      runtimeProfile: { ...value, version: 1 }, status: 'preparing', publicSessionId: 'profile-validation',
      recoveryEnvelope: null, startedAt: 0, checkpointAt: null, completedAt: null, error: null,
    }).runtimeProfile;
    if (!profile.modelId) throw new Error('modelId is required');
    return { runtimeId: profile.runtimeId, modelId: profile.modelId,
      providerId: profile.providerId ?? null, reasoning: profile.reasoning ?? null };
  } catch (error) { throw new BotError('invalid', error instanceof Error ? error.message : 'Invalid runtime profile'); }
}

/** Checks every field; `memory` stays out of the result when it was left out, so an update can tell. */
export function validateBotInput(value: BotCreateInput): BotCreateInput {
  const name = text(value.name, 'name', BOT_LIMITS.name, true);
  const role = text(value.role, 'role', BOT_LIMITS.role);
  if (!BOT_SHAPES.includes(value.shape) || (value.shape as string) === 'michi'
    || !BOT_COLORS.includes(value.color) || !BOT_PERMISSION_TIERS.includes(value.permissionTier)
    || !BOT_MEMORY_MODES.includes(value.memoryMode)) throw new BotError('invalid', 'Invalid Bot settings');
  if (!Array.isArray(value.readExclusions) || new Set(value.readExclusions).size !== value.readExclusions.length) {
    throw new BotError('invalid', 'Invalid read exclusions');
  }
  const exclusions = value.readExclusions.map(id => text(id, 'Bot id', 200, true));
  const memory = value.memory === undefined ? undefined : text(value.memory, 'memory', BOT_LIMITS.memory);
  return { name, role, shape: value.shape, color: value.color, permissionTier: value.permissionTier,
    memoryMode: value.memoryMode, defaultWorkspaceId: text(value.defaultWorkspaceId, 'workspace id', 200, true),
    readExclusions: exclusions, runtime: validateBotRuntime(value.runtime), ...(memory === undefined ? {} : { memory }) };
}
