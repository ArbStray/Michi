import type { DelegationProfileV1 } from 'michi-shared';
import { resolveModel, resolveProvider, resolveReasoning } from './agentConfig';
import { getModelReasoningOptions } from '../agents/modelReasoning';
import type { AgentReasoning, AgentRuntime } from '../agents/types';

export interface NewThreadProfile {
  providerId: string | null;
  modelId: string | null;
  reasoning: AgentReasoning | null;
}

/**
 * The profile a thread created by Michi opens with, resolved the way
 * ensure-session resolves one: runtimes without provider models carry no
 * provider, and a reasoning level the model cannot use is replaced by the
 * model's own (or dropped) instead of failing the session.
 */
export async function resolveNewThreadProfile(
  runtime: AgentRuntime,
  requested: { providerId?: string | null; modelId?: string | null; reasoning?: AgentReasoning | null },
): Promise<NewThreadProfile> {
  const providerId = runtime.capabilities.providerModels ? requested.providerId ?? null : null;
  const modelId = requested.modelId ?? null;
  const effort = await getModelReasoningOptions(runtime, modelId, providerId, requested.reasoning ?? null);
  return { providerId, modelId: effort.modelId ?? modelId, reasoning: (effort.value ?? null) as AgentReasoning | null };
}

/** A delegation profile's new chat settings; omitted fields use that runtime's user defaults. */
export async function resolveDelegationThreadProfile(
  runtime: AgentRuntime,
  chosen: DelegationProfileV1 | undefined,
  userId?: string,
): Promise<NewThreadProfile & { serviceTier: string | null }> {
  const profile = await resolveNewThreadProfile(runtime, {
    providerId: chosen?.providerId ?? (resolveProvider(runtime.id, userId) || null),
    modelId: chosen?.modelId ?? (resolveModel(runtime.id, userId) || null),
    reasoning: chosen?.reasoning ?? resolveReasoning(runtime.id, userId) ?? null,
  });
  return { ...profile, serviceTier: chosen?.serviceTier ?? null };
}
