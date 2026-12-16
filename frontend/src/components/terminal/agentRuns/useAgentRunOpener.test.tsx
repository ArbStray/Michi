import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentRunOpener } from './useAgentRunOpener';
import { agentRunSessionId } from './agentRunSubagent';

const revealNode = vi.fn(() => true);
const openBackgroundWork = vi.fn();
vi.mock('../../../state/chatStore', () => ({ useOptionalChatActions: () => ({ revealNode }) }));
vi.mock('../../../state/agentDomain', () => ({ useOptionalAgentDomain: () => ({ state: { runs: {} } }) }));
vi.mock('../backgroundWork/backgroundWorkEvents', () => ({ openBackgroundWork: (...args: unknown[]) => openBackgroundWork(...args) }));

describe('useAgentRunOpener', () => {
  afterEach(() => { vi.useRealTimers(); revealNode.mockClear(); openBackgroundWork.mockClear(); });

  it('opens a Run this window has not loaded in the conversation the caller names, with the Run in view', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAgentRunOpener());
    const identity = { backendConnectionId: 'conn-dev', id: 'run-3' };
    result.current(identity, undefined, 'remote:conn-dev:n-holder');
    expect(revealNode).toHaveBeenCalledWith('remote:conn-dev:n-holder', { workspaceId: undefined });
    vi.runAllTimers();
    expect(openBackgroundWork).toHaveBeenCalledWith({ nodeId: 'remote:conn-dev:n-holder', focus: { kind: 'subagent', sessionId: agentRunSessionId(identity) } });
    // Without one, a Run it has not loaded opens nothing.
    result.current({ backendConnectionId: 'conn-dev', id: 'run-4' }, 'remote:conn-dev:ws-dev');
    expect(revealNode).toHaveBeenCalledTimes(1);
  });
});
