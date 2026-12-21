import React from 'react';
import { resolveProfileReasoning } from '../../../lib/runtimeProfile';
import { filterAvailableRuntimes } from '../../../lib/runtimeVisibility';
import type { RuntimeReasoning } from 'michi-shared';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentRuntimeOption, AgentStatus } from '../../../services/api/agentRuntime';

export interface RuntimeProfileDraft {
  runtimeId: string;
  providerId: string;
  modelId: string;
  reasoning: RuntimeReasoning | '';
  /** A speed tier id the model lists; empty for standard. */
  serviceTier: string;
  modeId: string;
}

/**
 * Catalog shape shared by the primary profile and every fallback profile.
 * `modelsFor` is keyed by `catalogKey(runtimeId, providerId)` (providerId may be
 * empty for runtimes that own their model list). `requestModels` is fired
 * lazily so fallback rows do not fan out fetches until they need options.
 */
export interface RuntimeFieldCatalog {
  /** The machine's agent status: its default runtime, model and reasoning, which a model picker reads. */
  status?: AgentStatus;
  runtimes: AgentRuntimeOption[];
  providersFor: Record<string, AgentProviderInfo[] | undefined>;
  modelsFor: Record<string, AgentModelInfo[] | undefined>;
  errorsFor?: Record<string, string | undefined>;
  retry?: (runtimeId: string, providerId: string) => void;
  capabilitiesFor?: Record<string, AgentCapabilities | undefined>;
  request: (runtimeId: string, providerId: string) => void;
}

export const catalogKey = (runtimeId: string, providerId: string) => JSON.stringify([runtimeId, providerId]);

/**
 * The choices a runtime profile's fields offer for `value`: available
 * runtimes, the runtime's providers, the provider's models and reasoning
 * levels. Requests the catalog entry `value` needs; `retry` is set while
 * that entry failed to load.
 */
export function useRuntimeProfileChoices(value: Pick<RuntimeProfileDraft, 'runtimeId' | 'providerId' | 'modelId'>, catalog: RuntimeFieldCatalog | null | undefined) {
  const runtimes = filterAvailableRuntimes(catalog?.runtimes ?? []);
  const providers = catalog?.providersFor[value.runtimeId];
  const models = catalog?.modelsFor[catalogKey(value.runtimeId, value.providerId)];
  const { levels: reasoningLevels } = resolveProfileReasoning(catalog?.capabilitiesFor?.[value.runtimeId], models, value.modelId, providers?.find((provider) => provider.id === value.providerId));
  React.useEffect(() => {
    if (catalog && value.runtimeId) catalog.request(value.runtimeId, value.providerId);
  }, [catalog, value.runtimeId, value.providerId]);
  const retry = catalog?.errorsFor?.[catalogKey(value.runtimeId, value.providerId)]
    ? () => catalog.retry?.(value.runtimeId, value.providerId)
    : undefined;
  return { runtimes, providers, models, reasoningLevels, retry };
}
