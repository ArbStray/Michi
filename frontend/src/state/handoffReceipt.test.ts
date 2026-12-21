import { describe, expect, it } from 'vitest';
import { mapMessageRow } from './chatHydration';
import { reduceNodes } from './chatReducers';
import type { ChatNodeState } from './chatTypes';
import { parseHandoffReceipt, type HandoffReceipt } from 'michi-shared';

const receipt: HandoffReceipt = { fromRuntime: 'claude', toRuntime: 'codex', totalMessages: 42, carriedMessages: 30,
  headMessages: 12, tailMessages: 18, cutMessages: 12, wasCut: true, charsCut: 5000,
  readNodeOffset: 13, charsIncluded: 72000, tokensIncluded: 18000, budget: 112000, budgetTokens: 28000 };

it('hydrates the receipt only on user messages, from stored JSON or live metadata', () => {
  for (const metadata of [{ handoffReceipt: receipt }, JSON.stringify({ handoffReceipt: receipt })]) {
    expect(mapMessageRow({ role: 'user', metadata }).handoffReceipt).toEqual(receipt);
    expect(mapMessageRow({ role: 'assistant', metadata }).handoffReceipt).toBeUndefined();
  }
});

it('rejects corrupt counts and offsets without breaking old messages', () => {
  for (const value of [null, {}, { ...receipt, readNodeOffset: 0 }, { ...receipt, carriedMessages: -1 },
    { ...receipt, cutMessages: 11 }, { ...receipt, tokensIncluded: Infinity }, { ...receipt, wasCut: false },
    { ...receipt, toRuntime: 42 }]) expect(parseHandoffReceipt(value)).toBeUndefined();
  expect(mapMessageRow({ role: 'user', metadata: '{}' }).handoffReceipt).toBeUndefined();
  expect(parseHandoffReceipt({ ...receipt, fromRuntime: undefined })).toBeDefined();
});

describe('live handoff receipt', () => {
  const state = (): Record<string, ChatNodeState> => ({ n: { nodeId: 'n', kind: 'chat', projectId: 'p', chatId: 'n',
    status: 'streaming', followUps: [], messages: [
      { id: 'old', role: 'user', text: 'before', toolCalls: [] },
      { id: 'old-a', role: 'assistant', text: 'before', toolCalls: [] },
      { id: 'u', role: 'user', text: 'next', toolCalls: [] },
      { id: 'a', role: 'assistant', text: '', toolCalls: [], streaming: true },
    ] } });
  it('attaches the sender turn_start receipt to this turn only', () => {
    const nodes = reduceNodes(state(), { type: 'turn-start-metadata', nodeId: 'n', assistantId: 'a', userMetadata: { handoffReceipt: receipt } });
    expect(nodes.n.messages[2].handoffReceipt).toEqual(receipt);
    expect(nodes.n.messages.filter(m => m.handoffReceipt)).toHaveLength(1);
    expect(reduceNodes(nodes, { type: 'turn-start-metadata', nodeId: 'n', assistantId: 'missing', userMetadata: { handoffReceipt: receipt } })).toBe(nodes);
  });
  it('enriches an existing observer row when hydration precedes the turn_start', () => {
    const nodes = reduceNodes(state(), { type: 'observer-turn-start', nodeId: 'n', turnId: 't', assistantId: 'a', userText: 'next', userMetadata: { handoffReceipt: receipt } });
    expect(nodes.n.messages[2].handoffReceipt).toEqual(receipt);
    expect(nodes.n.messages).toHaveLength(4);
  });
  it('hydrates observer turn_start through the same parser', () => {
    const nodes = reduceNodes(state(), { type: 'observer-turn-start', nodeId: 'n', turnId: 't2', assistantId: 'a2', userText: 'go', userMetadata: { handoffReceipt: receipt } });
    expect(nodes.n.messages.find(m => m.id === 'u-a2')?.handoffReceipt).toEqual(receipt);
  });
});
