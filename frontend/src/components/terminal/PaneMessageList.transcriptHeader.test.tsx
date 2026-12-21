import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';
import { PaneMessageList } from './PaneMessageList';
import { TranscriptHeaderMessageContext, type TranscriptHeaderMessage } from './transcriptHeaderMessage';

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => <span>{text}</span>,
}));

const noop = () => {};
const GOAL = 'Make the phone keyboard close after a comment is sent.';
// A Bot task's goal, delivered into its session as a thread message (backend botTaskDelivery.ts).
const goal: ChatMessage = { id: 'u-goal', role: 'user', text: GOAL, toolCalls: [], threadMessage: { fromNodeId: 'builder-main', fromTitle: 'Bot', hop: 1 } };
const reply = (streaming: boolean): ChatMessage => ({ id: 'a-1', role: 'assistant', text: 'Reading the composer first.', toolCalls: [], streaming });

function list(node: ChatNodeState, inHeader: TranscriptHeaderMessage | null) {
  const pane = <PaneMessageList node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={node.status === 'streaming'}
    onRetryTurn={noop} onContinueFollowUp={noop} onBranchFollowUp={noop} />;
  return inHeader ? <TranscriptHeaderMessageContext.Provider value={inHeader}>{pane}</TranscriptHeaderMessageContext.Provider> : pane;
}

const session = (status: ChatNodeState['status']): ChatNodeState => ({
  nodeId: 'node-fpk', kind: 'chat', chatId: null, projectId: 'ws', status, followUps: [], messagesLoaded: true,
  messages: [goal, reply(status === 'streaming')],
});
const isGoal: TranscriptHeaderMessage = (message) => message.id === 'u-goal';

describe('PaneMessageList with a message its header shows (a Bot task’s goal, UI05)', () => {
  it('leaves that message out and shows the turn it started as the conversation’s own, live and done', () => {
    for (const status of ['streaming', 'idle'] as const) {
      const { container, unmount } = render(list(session(status), isGoal));
      expect(screen.queryByText(GOAL)).toBeNull();
      expect(container.querySelector('[data-msg-id="u-goal"]')).toBeNull();
      expect(screen.queryByText(/Replying to|Talked with/)).toBeNull();
      expect(screen.getByText('Reading the composer first.')).toBeTruthy();
      unmount();
    }
  });

  it('folds the same turn as a thread message where no header shows it', () => {
    render(list(session('streaming'), null));
    expect(screen.getByText('Replying to Bot…')).toBeTruthy();
  });
});
