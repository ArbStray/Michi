import { describe, expect, it } from 'vitest';
import { firstBranchProfile, resolveNodeBinding } from './nodeBindingResolution';
import type { ChatNodeState } from './chatTypes';
import type { AgentProviderInfo, AgentStatus } from '../services/api';

const status = {
  runtime: 'kiro',
  provider: undefined,
  model: 'kiro-model-a',
  reasoning: 'medium',
} as unknown as AgentStatus;

const piStatus = {
  runtime: 'pi',
  provider: 'openai',
  model: 'gpt-x',
  reasoning: 'high',
} as unknown as AgentStatus;

function node(partial: Partial<ChatNodeState>): ChatNodeState {
  return partial as ChatNodeState;
}

describe('resolveNodeBinding', () => {
  it('a fresh branch inherits the parent pending model without consuming it', () => {
    const nextModelSelection = { runtimeId: 'codex', modelId: 'next-model', reasoning: 'high' as const, source: 'user' as const };
    const parent = node({ nodeId: 'parent', runtimeId: 'codex', modelId: 'old-model', reasoning: 'low', nextModelSelection });
    const child = node({ nodeId: 'child', parentNodeId: 'parent', chatId: null });
    expect(firstBranchProfile(child, parent)).toMatchObject({ runtimeId: 'codex', modelId: 'next-model', reasoning: 'high' });
    expect(parent.nextModelSelection).toEqual(nextModelSelection);
  });
  const freeProvider: AgentProviderInfo = {
    id: 'openrouter-free', label: 'OpenRouter Free Trial', keyLabel: '', envVars: [],
    defaultModel: 'free-model', supportsReasoning: false, modelLocked: true,
  };

  it('shows the locked execution model instead of a stale model bound to the free provider', () => {
    const r = resolveNodeBinding(
      node({ runtimeId: 'pi', providerId: 'openrouter-free', modelId: 'deepseek-v4-flash' }),
      { ...piStatus, providers: [freeProvider] },
    );
    expect(r.provider).toBe('openrouter-free');
    expect(r.model).toBe('free-model');
  });

  it('does NOT leak the previous runtime model when a runtime override is pending', () => {
    const r = resolveNodeBinding(
      node({ runtimeId: 'kiro', modelId: 'kiro-model-a', reasoning: 'low' }),
      status,
      { runtime: 'codex' },
    );
    expect(r.runtime).toBe('codex');
    expect(r.model).toBeUndefined();
    expect(r.provider).toBeUndefined();
    expect(r.reasoning).toBeUndefined();
    expect(r.source).toBe('pending');
  });

  describe('per-runtime memory', () => {
    const statusWithMemory = {
      ...status,
      providerByRuntime: { pi: 'deepseek' },
      modelByRuntime: { pi: 'deepseek-chat', kiro: 'kiro-model-a', claude: 'sonnet' },
      reasoningByRuntime: { pi: 'low' },
    } as unknown as AgentStatus;

    it('drops the remembered model when the pending provider differs from the remembered one', () => {
      const r = resolveNodeBinding(node({}), statusWithMemory, { runtime: 'pi', provider: 'openai' });
      expect(r.provider).toBe('openai');
      expect(r.model).toBeUndefined();
    });
  });
});


describe('the next-turn model selection', () => {
  const bound = node({ runtimeId: 'kiro', modelId: 'kiro-model-a', reasoning: 'low',
    nextModelSelection: { runtimeId: 'kiro', modelId: 'kiro-model-b', reasoning: 'high' } });

  it('shows the durable pending model and effort while the live binding stays unchanged', () => {
    expect(resolveNodeBinding(bound, status)).toMatchObject({ model: 'kiro-model-b', reasoning: 'high' });
    expect(bound.modelId).toBe('kiro-model-a');
    expect(bound.reasoning).toBe('low');
  });

  it('keeps the user picker choice above the agent selection', () => {
    expect(resolveNodeBinding(bound, status, { model: 'person-model', reasoning: 'medium' }))
      .toMatchObject({ model: 'person-model', reasoning: 'medium' });
  });

  it('never carries a pending selection into another runtime', () => {
    expect(resolveNodeBinding(bound, status, { runtime: 'codex' }))
      .toMatchObject({ runtime: 'codex', model: undefined, reasoning: undefined });
  });
});
