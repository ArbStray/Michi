import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentStatus } from '../services/api';
import { useDefaultBindingPicker } from './useDefaultBindingPicker';

const status: AgentStatus = {
  runtime: 'kiro', label: 'Kiro', hasRequiredKey: true, model: 'auto',
  availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }],
  capabilities: { modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
    supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, nativeResume: false,
    warmSessions: true, saveContext: true, spawnBranches: true },
};

describe('useDefaultBindingPicker', () => {
  it('reloads the runtime status when the catalog is empty because the status has not arrived', () => {
    const refreshAgentStatus = vi.fn();
    const retry = vi.fn();
    const { result } = renderHook(() => useDefaultBindingPicker({
      agentStatus: null, refreshAgentStatus, connectionId: undefined, menuOpen: false,
      catalog: { models: [], loading: false, error: null, retry },
    }));
    result.current.picker.retry();
    expect(refreshAgentStatus).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it('reloads the catalog once the runtime status is there', () => {
    const refreshAgentStatus = vi.fn();
    const retry = vi.fn();
    const { result } = renderHook(() => useDefaultBindingPicker({
      agentStatus: status, refreshAgentStatus, connectionId: undefined, menuOpen: false,
      catalog: { models: [], loading: false, error: null, retry },
    }));
    result.current.picker.retry();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(refreshAgentStatus).not.toHaveBeenCalled();
  });
});
