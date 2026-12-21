import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHandoffReceipt, type HandoffReceipt } from '../src/handoffReceipt';
import { parseChatStreamEvent } from '../src/chatStreamEvents';

const receipt: HandoffReceipt = { fromRuntime: 'claude', toRuntime: 'codex', totalMessages: 42, carriedMessages: 30,
  headMessages: 12, tailMessages: 18, cutMessages: 12, wasCut: true, charsCut: 5000,
  readNodeOffset: 13, charsIncluded: 72000, tokensIncluded: 18000, budget: 112000, budgetTokens: 28000 };

test('turn_start preserves the receipt in the existing durable metadata envelope', () => {
  const event = parseChatStreamEvent('turn_start', JSON.stringify({ turnId: 't', assistantId: 'a', nodeId: 'n',
    userText: 'next', userMetadata: { handoffReceipt: receipt }, startedAt: 1 }));
  assert.equal(event?.event, 'turn_start');
  if (event?.event !== 'turn_start') throw new Error('expected turn_start');
  assert.deepEqual(parseHandoffReceipt(event.data.userMetadata?.handoffReceipt), receipt);
});

test('invalid persisted receipts are ignored, including inconsistent counts and missing cut pointers', () => {
  for (const value of [null, {}, { ...receipt, readNodeOffset: undefined }, { ...receipt, carriedMessages: 29 },
    { ...receipt, budget: -1 }, { ...receipt, charsCut: 0 }, { ...receipt, toRuntime: 42 }]) {
    assert.equal(parseHandoffReceipt(value), undefined);
  }
  assert.equal(parseHandoffReceipt({ ...receipt, fromRuntime: undefined })?.toRuntime, 'codex');
});
