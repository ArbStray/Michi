import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatNodeStoreContext } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { PaneMessageList } from './PaneMessageList';
import type { RuntimeWarning } from 'michi-shared';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

const node: ChatNodeState = {
  nodeId: 'mcp-error-node',
  kind: 'chat',
  chatId: null,
  projectId: 'p1',
  status: 'streaming',
  messages: [
    { id: 'u1', role: 'user', text: 'Continue this task', toolCalls: [] },
    { id: 'a1', role: 'assistant', text: '', toolCalls: [], streaming: true },
  ],
  followUps: [],
};
const failure = { serverName: 'treg', error: 'MCP HTTP headers helper returned a reserved header' };
const noop = () => {};

function list(value: ChatNodeState) {
  return <PaneMessageList
    node={value}
    prefs={DEFAULT_PREFS}
    contentStyle={{}}
    streaming={value.status === 'streaming'}
    onRetryTurn={noop}
    onContinueFollowUp={noop}
    onBranchFollowUp={noop}
  />;
}

describe('PaneMessageList MCP failures', () => {
  it('dismisses a failure and shows a subsequent distinct failure', () => {
    const { rerender } = render(list({ ...node, mcpServerError: failure }));
    expect(screen.getByRole('alert').hasAttribute('data-banner-arrival')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/MCP server/)).toBeNull();

    rerender(list({ ...node, mcpServerError: { ...failure, error: 'Connection refused' } }));
    expect(screen.getByRole('alert').hasAttribute('data-banner-arrival')).toBe(true);
    expect(screen.getByText(/MCP server/).textContent).toContain('Connection refused');
  });
});


it('shows a repeated provider warning for a different owning turn after dismissal', () => {
  const warning = { source: 'claude-cli', category: 'runtime' as const, message: 'Model restricted' };
  const warned = (id: string): ChatNodeState => ({ ...node, messages: [{ id, role: 'assistant', text: '', toolCalls: [], warnings: [warning] }] });
  // The banner reads the store's structure channel, which a warning advances.
  let current = warned('turn-one');
  let version = 0;
  const listeners = new Set<() => void>();
  const store = {
    getNode: (id: string) => (id === current.nodeId ? current : undefined),
    getNodes: () => ({ [current.nodeId]: current }), getSettledNodes: () => ({ [current.nodeId]: current }),
    subscribeNode: () => () => {},
    subscribe: () => () => {},
    getStructureVersion: () => version,
    subscribeStructure: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  render(<ChatNodeStoreContext.Provider value={store}>{list(current)}</ChatNodeStoreContext.Provider>);
  expect(screen.getByText('claude-cli: Model restricted')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss warning' }));
  expect(screen.queryByText('claude-cli: Model restricted')).toBeNull();
  act(() => {
    current = warned('turn-two');
    version += 1;
    for (const listener of listeners) listener();
  });
  expect(screen.getByText('claude-cli: Model restricted')).not.toBeNull();
  expect(screen.getByText('claude-cli: Model restricted').closest('[data-banner-arrival]')).not.toBeNull();
  expect(screen.queryByText(/MCP server/)).toBeNull();
});

function withWarnings(...lists: RuntimeWarning[][]): ChatNodeState {
  return { ...node, status: 'idle',
    messages: lists.map((warnings, i) => ({ id: `a${i}`, role: 'assistant', text: 'done', toolCalls: [], warnings })) };
}

function show(current: ChatNodeState) {
  const store = {
    getNode: (id: string) => (id === current.nodeId ? current : undefined),
    getNodes: () => ({ [current.nodeId]: current }), getSettledNodes: () => ({ [current.nodeId]: current }),
    subscribeNode: () => () => {},
    subscribe: () => () => {},
    getStructureVersion: () => 0,
    subscribeStructure: () => () => {},
  };
  return render(<ChatNodeStoreContext.Provider value={store}>{list(current)}</ChatNodeStoreContext.Provider>);
}

const fallback = { source: 'claude-cli', category: 'provider' as const, code: 'model_fallback', message: 'Switched models' };

it('shows a model fallback on the last reply', () => {
  show(withWarnings([], [fallback]));
  expect(screen.getByText('claude-cli: Switched models')).not.toBeNull();
});

it('drops an earlier fallback after a later reply, including the node copy', () => {
  show({ ...withWarnings([fallback], []), status: 'streaming', warning: fallback });
  expect(screen.queryByRole('button', { name: 'Dismiss warning' })).toBeNull();
});

it('still shows an earlier ordinary warning when the fallback after it expires', () => {
  const notice = { ...fallback, code: 'informational', message: 'Model restricted' };
  show(withWarnings([notice, fallback], []));
  expect(screen.getByText('claude-cli: Model restricted')).not.toBeNull();
});

it.each(['current', 'previous'])('checks the owning turn of a %s node fallback', turnId => {
  const warning = { ...fallback, turnId };
  show({ ...withWarnings([]), status: 'streaming', activeTurnId: 'current', warning });
  expect(!!screen.queryByText('claude-cli: Switched models')).toBe(turnId === 'current');
});

it('shows no banner for the Claude API retries history holds as warnings', () => {
  const retry = { source: 'anthropic-api', category: 'provider' as const, message: 'unknown' };
  const notice = { source: 'claude-cli', category: 'runtime' as const, message: 'Model restricted' };

  const { unmount } = show(withWarnings([retry, retry]));
  expect(screen.queryByRole('button', { name: 'Dismiss warning' })).toBeNull();
  expect(screen.queryByText(/anthropic-api/)).toBeNull();
  unmount();

  // A real notice from an earlier turn still shows past a later turn's retries.
  show(withWarnings([notice], [retry]));
  expect(screen.getByText('claude-cli: Model restricted')).not.toBeNull();
});
