import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { catalogKey, useRuntimeProfileChoices, type RuntimeFieldCatalog, type RuntimeProfileDraft } from './AgentRuntimeProfileFields';

// The Scheduled job editor's runtime fields read their choices from this hook.
const draft = (value: Partial<RuntimeProfileDraft>) => ({ runtimeId: '', providerId: '', modelId: '', ...value });

it('offers only available runtimes and requests the catalog entry the value needs', () => {
  const catalog: RuntimeFieldCatalog = {
    runtimes: [{ id: 'claude', label: 'Claude', available: true }, { id: 'crew', label: 'Kiro Crew', available: false }],
    providersFor: {}, modelsFor: {}, request: vi.fn(),
  };
  const { result } = renderHook(() => useRuntimeProfileChoices(draft({ runtimeId: 'claude', providerId: 'p' }), catalog));
  expect(result.current.runtimes.map((runtime) => runtime.id)).toEqual(['claude']);
  expect(catalog.request).toHaveBeenCalledWith('claude', 'p');
});

it('takes reasoning levels from the selected model and offers a retry when its entry failed', () => {
  const retry = vi.fn();
  const catalog: RuntimeFieldCatalog = {
    runtimes: [{ id: 'pi', label: 'Pi', available: true }],
    providersFor: {},
    modelsFor: { [catalogKey('pi', '')]: [{ id: 'model', supportedReasoningLevels: ['high'] }] },
    capabilitiesFor: { pi: { nativeResume: false, models: true, modes: false, permissions: false, providerModels: true, reasoning: true, supportedReasoningLevels: ['low', 'high'], apiKeys: true, warmSessions: false, saveContext: false, spawnBranches: false } },
    errorsFor: { [catalogKey('pi', '')]: 'offline' },
    retry,
    request: vi.fn(),
  };
  const { result } = renderHook(() => useRuntimeProfileChoices(draft({ runtimeId: 'pi', modelId: 'model' }), catalog));
  expect(result.current.reasoningLevels).toEqual(['high']);
  result.current.retry?.();
  expect(retry).toHaveBeenCalledWith('pi', '');
});
