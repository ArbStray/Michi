import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { saveAgentOptions, type AgentStatus } from '../services/api';
import { useDefaultBindingPicker } from './useDefaultBindingPicker';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('../services/api', async (original) => ({ ...(await original<object>()), saveAgentOptions: vi.fn() }));
vi.mock('./useRuntimeCatalog', () => ({
  useWarmRuntimeCatalogs: vi.fn(),
  useRuntimeCatalog: () => ({ models: [], providers: [], capabilities: null, loading: false, error: null, retry: vi.fn() }),
}));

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

  it('saves quick runtime picks in order, and only the newest reloads status or takes its pick back', async () => {
    const saves: Array<(result: { ok: true } | { ok: false; error: string }) => void> = [];
    vi.mocked(saveAgentOptions).mockImplementation(() => new Promise((resolve) => { saves.push(resolve); }));
    const refreshAgentStatus = vi.fn();
    const { result } = renderHook(() => useDefaultBindingPicker({
      agentStatus: status, refreshAgentStatus, connectionId: undefined, menuOpen: true,
      catalog: { models: [], loading: false, error: null, retry: vi.fn() },
    }));
    act(() => { result.current.switchRuntime('claude'); });
    act(() => { result.current.switchRuntime('codex'); });
    await waitFor(() => expect(saves).toHaveLength(1));
    await act(async () => saves[0]({ ok: false, error: 'Superseded' }));
    expect(toast.error).not.toHaveBeenCalled();
    expect(result.current.picker.binding.runtime).toBe('codex');
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(vi.mocked(saveAgentOptions).mock.calls).toEqual([[{ runtime: 'claude' }], [{ runtime: 'codex' }]]);
    expect(refreshAgentStatus).not.toHaveBeenCalled();
    await act(async () => saves[1]({ ok: true }));
    expect(refreshAgentStatus).toHaveBeenCalledOnce();
  });
});
