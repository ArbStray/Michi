import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { HandoffReceipt } from './HandoffReceipt';
import { PaneMessageList } from './PaneMessageList';
import { DEFAULT_PREFS } from '../../state/prefs';
import type { ChatNodeState } from '../../state/chatTypes';
import type { HandoffReceipt as Receipt } from 'michi-shared';

const receipt: Receipt = { fromRuntime: 'claude', toRuntime: 'codex', totalMessages: 42, carriedMessages: 30,
  headMessages: 12, tailMessages: 18, cutMessages: 12, wasCut: true, charsCut: 5000,
  readNodeOffset: 13, charsIncluded: 72000, tokensIncluded: 18000, budget: 112000, budgetTokens: 28000 };

it('expands the whole line with accessible rows and a text-only omitted pointer', () => {
  render(<HandoffReceipt receipt={receipt} />);
  const toggle = screen.getByRole('button', { name: /Handed over.*Claude → Codex.*30 messages.*18k \/ 28k tokens/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Carried')).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
  for (const text of ['Carried', 'Cut', 'Not carried', 'Budget', 'Pointer',
    '30 messages · the first 12 and last 18, whole', '12 in the middle → their turn summaries',
    'tool calls and results (still in this chat)', '112,000 characters · about 28k tokens',
    'Omitted messages: read_node from 13']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
});

it('uncut and unknown-runtime receipts use what is available', () => {
  render(<HandoffReceipt receipt={{ ...receipt, fromRuntime: undefined, toRuntime: 'custom-runtime',
    carriedMessages: 42, headMessages: 42, tailMessages: 0, cutMessages: 0, wasCut: false, readNodeOffset: undefined, charsCut: 0 }} />);
  fireEvent.click(screen.getByRole('button', { name: /custom-runtime/ }));
  expect(screen.getByText('42 of 42 messages, whole')).toBeTruthy();
  expect(screen.queryByText('Cut')).toBeNull();
  expect(screen.queryByText('Pointer')).toBeNull();
});

it('a receipt sits immediately above its user message without hiding history; absent receipts render nothing', () => {
  const node: ChatNodeState = { nodeId: 'n', kind: 'chat', chatId: null, projectId: 'p', status: 'idle', followUps: [],
    messages: [{ id: 'old', role: 'assistant', text: 'Earlier answer', toolCalls: [] },
      { id: 'u', role: 'user', text: 'Next question', toolCalls: [], handoffReceipt: receipt }] };
  const { container, rerender } = render(<PaneMessageList node={node} prefs={DEFAULT_PREFS} contentStyle={{}} streaming={false}
    onRetryTurn={() => {}} onContinueFollowUp={() => {}} />);
  expect(container.querySelector('[data-msg-id="u"]')?.previousElementSibling?.classList.contains('t-handoff-receipt')).toBe(true);
  expect(screen.getByText('Earlier answer')).toBeTruthy();
  rerender(<PaneMessageList node={{ ...node, messages: node.messages.map(m => ({ ...m, handoffReceipt: undefined })) }}
    prefs={DEFAULT_PREFS} contentStyle={{}} streaming={false} onRetryTurn={() => {}} onContinueFollowUp={() => {}} />);
  expect(container.querySelector('.t-handoff-receipt')).toBeNull();
  expect(screen.getByText('Next question')).toBeTruthy();
  rerender(<HandoffReceipt />);
  expect(container.innerHTML).toBe('');
});
