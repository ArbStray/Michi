import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PaneMessageList } from './PaneMessageList';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import { DEFAULT_PREFS } from '../../state/prefs';

const noop = () => {};
const usage = (tokens: number, ms: number) => ({
  source: 'native', totalTokens: tokens, inputTokens: tokens, outputTokens: 0, turnDurationMs: ms,
}) as unknown as ChatMessage['usageSummary'];
const message = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, text, toolCalls: [], ...extra,
});

function list(messages: ChatMessage[]) {
  const node: ChatNodeState = {
    nodeId: 'n', kind: 'chat', chatId: null, projectId: 'project',
    status: 'idle', followUps: [], messagesLoaded: true, messages,
  };
  return <PaneMessageList
    node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={false}
    onRetryTurn={noop} onContinueFollowUp={noop} onBranchFollowUp={noop}
  />;
}

describe('PaneMessageList reply runs', () => {
  it('shows replies with no user message between them as one message', () => {
    const { container } = render(list([
      message('u1', 'user', 'Run the suite'),
      message('a1', 'assistant', 'Started four subagents.', { usageSummary: usage(10_000, 2_000) }),
      message('a2', 'assistant', 'The pane group came back.', { usageSummary: usage(5_000, 1_000) }),
      message('u2', 'user', 'Reproduce the bug'),
      message('a3', 'assistant', 'On it.', { usageSummary: usage(1_000, 500) }),
    ]));
    // One meta line per run, not per reply, with the run's usage.
    expect(screen.queryByText('> michi')).toBeNull();
    expect(container.querySelectorAll('.t-answer-meta')).toHaveLength(2);
    const usageLines = screen.getAllByTestId('turn-usage').map((el) => el.textContent);
    expect(usageLines).toEqual(['15k tokens', '1k tokens']);
    const part = container.querySelector('[data-msg-id="a1"]')!;
    expect(part.getAttribute('data-run-part')).toBe('true');
    expect(part.querySelector('[data-message-action="copy"]')).toBeNull();
    expect(container.querySelector('[data-msg-id="a2"]')!.getAttribute('data-run-end')).toBe('true');
    expect(container.querySelector('[data-msg-id="a3"]')!.hasAttribute('data-run-end')).toBe(false);
  });

  // The actions show by index.css's [data-run-hovered], under a fine pointer.
  it('marks the last part of a run while an earlier part of it is hovered', () => {
    const { container } = render(list([
      message('u1', 'user', 'Go'),
      message('a1', 'assistant', 'One.'), message('a2', 'assistant', 'Two.'), message('a3', 'assistant', 'Three.'),
      message('u2', 'user', 'Again'),
      message('b1', 'assistant', 'Four.'), message('b2', 'assistant', 'Five.'),
    ]));
    const frame = (id: string) => container.querySelector(`[data-msg-id="${id}"]`)!;
    const marked = () => [...container.querySelectorAll('[data-run-hovered]')].map((el) => el.getAttribute('data-msg-id'));
    fireEvent.mouseEnter(frame('a1'));
    expect(marked()).toEqual(['a3']);
    fireEvent.mouseLeave(frame('a1'));
    fireEvent.mouseEnter(frame('a2'));
    expect(marked()).toEqual(['a3']);
    fireEvent.mouseLeave(frame('a2'));
    expect(marked()).toEqual([]);
    fireEvent.mouseEnter(frame('b1'));
    expect(marked()).toEqual(['b2']);
    fireEvent.mouseLeave(frame('b1'));
    for (const id of ['u1', 'a3', 'b2']) fireEvent.mouseEnter(frame(id));
    expect(marked()).toEqual([]);
  });

  it('copies the whole run from its last part', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { container } = render(list([
      message('u1', 'user', 'Go'),
      message('a1', 'assistant', 'First part.'),
      message('a2', 'assistant', 'Second part.'),
    ]));
    fireEvent.click(container.querySelector('[data-msg-id="a2"] [data-message-action="copy"]')!);
    expect(writeText).toHaveBeenCalledWith('First part.\n\nSecond part.');
  });
});

describe('PaneMessageList: an Agent Run wake', () => {
  const thread = (agentRunWake: ChatMessage['agentRunWake']) => [
    message('u1', 'user', 'Split it into two Runs'),
    message('a1', 'assistant', 'Started two Agent Runs.', { usageSummary: usage(10_000, 2_000) }),
    message('w1', 'user', 'Background Agent work reached its Watch condition.', { agentRunWake }),
    message('a2', 'assistant', 'Both Runs are merged.', { usageSummary: usage(5_000, 1_000) }),
  ];

  it.each<NonNullable<ChatMessage['agentRunWake']>>([
    { kind: 'end', runIds: ['run-1', 'run-2'] },
    { kind: 'question', runIds: ['run-2'] },
  ])('leaves out the %o prompt and reads the woken reply as the same message', (agentRunWake) => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { container } = render(list(thread(agentRunWake)));
    expect(container.querySelector('[data-msg-id="w1"]')).toBeNull();
    expect(screen.queryByText(/Watch condition/)).toBeNull();
    expect(screen.queryByText(/Results from|Agent Run result|Question from an Agent Run/)).toBeNull();
    const first = container.querySelector('[data-msg-id="a1"]')!;
    expect(first.getAttribute('data-run-part')).toBe('true');
    expect(first.getAttribute('data-next-role')).toBe('assistant');
    expect(container.querySelector('[data-msg-id="a2"]')!.getAttribute('data-run-end')).toBe('true');
    expect(screen.getAllByTestId('turn-usage').map((el) => el.textContent)).toEqual(['15k tokens']);
    fireEvent.click(container.querySelector('[data-msg-id="a2"] [data-message-action="copy"]')!);
    expect(writeText).toHaveBeenCalledWith('Started two Agent Runs.\n\nBoth Runs are merged.');
  });
});

describe('PaneMessageList answer meta lines', () => {
  const actionsOf = (container: HTMLElement, id: string) =>
    container.querySelector(`[data-msg-id="${id}"] .t-answer-meta`) as HTMLElement | null;
  /** Shown at rest; the others show on hover (index.css). */
  const pinned = (line: HTMLElement | null) => line?.getAttribute('data-msg-actions') === 'pinned';
  const thread = [
    message('u1', 'user', 'First'),
    message('a1', 'assistant', 'Earlier answer.'),
    message('u2', 'user', 'Second'),
    message('a2', 'assistant', 'Latest answer.'),
  ];

  function at(status: ChatNodeState['status'], messages = thread) {
    const node: ChatNodeState = {
      nodeId: 'n', kind: 'chat', chatId: null, projectId: 'project',
      status, followUps: [], messagesLoaded: true, messages,
    };
    return <PaneMessageList
      node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={status === 'streaming'}
      onRetryTurn={noop} onContinueFollowUp={noop} onBranchFollowUp={noop}
    />;
  }

  it('keeps the latest answer\'s line shown and earlier ones for hover', () => {
    const { container } = render(at('idle'));
    expect(pinned(actionsOf(container, 'a2'))).toBe(true);
    expect(pinned(actionsOf(container, 'a1'))).toBe(false);
  });

  it('shows none under an answer still streaming, and leaves the earlier one to hover', () => {
    const { container } = render(at('streaming'));
    expect(actionsOf(container, 'a2')).toBeNull();
    expect(pinned(actionsOf(container, 'a1'))).toBe(false);
  });

  it('does not pin a failed answer: its error row has the actions', () => {
    const { container } = render(at('error'));
    expect(pinned(actionsOf(container, 'a2'))).toBe(false);
  });

  it('pins nothing while the latest message is the user\'s', () => {
    const { container } = render(at('idle', [...thread, message('u3', 'user', 'Third')]));
    expect(actionsOf(container, 'a2')).not.toBeNull();
    expect(pinned(actionsOf(container, 'a2'))).toBe(false);
  });
});

describe('PaneMessageList: replies Michi carried on by itself', () => {
  const tryN = (n: number): Partial<ChatMessage> => ({ autoContinue: { n, of: 5, reason: 'throttled', fromTurnId: `t${n}` } });
  const cont = (id: string, n: number) => message(id, 'user', `[auto-continue ${n}/5 · throttled]\n\nPlease continue.`, tryN(n));
  /** The person's message, then a throttled reply and `tries` throttled continuations, each with an empty reply. */
  const throttledChain = (tries: number) => [
    message('u1', 'user', 'Find my mahjong app'),
    message('a0', 'assistant', ''),
    ...Array.from({ length: tries }, (_, k) => [cont(`c${k + 1}`, k + 1), message(`a${k + 1}`, 'assistant', '')]).flat(),
  ];

  function pane(messages: ChatMessage[], status: ChatNodeState['status'], onRetryTurn: (i: number) => void = noop) {
    const node: ChatNodeState = {
      nodeId: 'n', kind: 'chat', chatId: null, projectId: 'project',
      status, followUps: [], messagesLoaded: true, messages,
      ...(status === 'error' ? { error: 'API Error: 429 rate_limit_exceeded', errorKind: 'provider_overloaded' } : {}),
    };
    return <PaneMessageList
      node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={false}
      onRetryTurn={onRetryTurn} onContinueFollowUp={noop} onBranchFollowUp={noop}
    />;
  }
  const drawn = (container: HTMLElement) => [...container.querySelectorAll('[data-msg-id]')].map((el) => el.getAttribute('data-msg-id'));

  it('draws five throttled tries that wrote nothing as the one failed line, whose Retry sends the person\'s message again', () => {
    const onRetryTurn = vi.fn();
    const { container } = render(pane(throttledChain(5), 'error', onRetryTurn));
    expect(drawn(container)).toEqual(['u1', 'a5']);
    expect(screen.queryByText(/Retried after throttling/)).toBeNull();
    expect(screen.queryByText(/auto-continue/)).toBeNull();
    // The failed line draws the tries; its meta line does not count them again.
    expect(screen.queryByTestId('turn-retries')).toBeNull();
    fireEvent.click(screen.getByTestId('error-tail-retry'));
    expect(onRetryTurn).toHaveBeenCalledWith(0);
  });

  it('counts the tries on the answer that came through, and its Retry starts from the person\'s message', () => {
    const onRetryTurn = vi.fn();
    const messages = [...throttledChain(1), cont('c2', 2), message('a2', 'assistant', 'It is in ~/Desktop/mahjong-score.')];
    const { container } = render(pane(messages, 'idle', onRetryTurn));
    expect(drawn(container)).toEqual(['u1', 'a2']);
    expect(screen.getByTestId('turn-retries').textContent).toBe('2 retries');
    fireEvent.click(container.querySelector('[data-msg-id="a2"] [aria-label^="Retry this turn"]')!);
    expect(onRetryTurn).toHaveBeenCalledWith(0);
  });

  it('keeps what a try wrote, with a line where Michi carried it on', () => {
    const onRetryTurn = vi.fn();
    const messages = [
      message('u1', 'user', 'Find my mahjong app'),
      message('a0', 'assistant', 'Searched the desktop.'),
      cont('c1', 1),
      message('a1', 'assistant', 'Found it.'),
    ];
    const { container } = render(pane(messages, 'idle', onRetryTurn));
    expect(drawn(container)).toEqual(['u1', 'a0', 'a1']);
    expect(container.querySelector('[data-msg-id="a1"] .t-run-joint')?.textContent).toBe('Retried after throttling');
    expect(container.querySelector('[data-msg-id="a0"] .t-run-joint')).toBeNull();
    // Something was written before Michi's prompt: Retry carries on from that prompt, as before.
    fireEvent.click(container.querySelector('[data-msg-id="a1"] [aria-label^="Retry this turn"]')!);
    expect(onRetryTurn).toHaveBeenCalledWith(2);
  });

  it('treats the person\'s message as their latest: its Retry runs at once', () => {
    const onRetryTurn = vi.fn();
    const { container } = render(pane(throttledChain(2), 'error', onRetryTurn));
    fireEvent.click(container.querySelector('[data-msg-id="u1"] [aria-label^="Retry this turn"]')!);
    expect(screen.queryByText(/Replaces this message/)).toBeNull();
    expect(onRetryTurn).toHaveBeenCalledWith(0);
  });
});
