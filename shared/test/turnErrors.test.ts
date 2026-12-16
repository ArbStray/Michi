import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerTurnErrorCode, TURN_ERROR_CODES } from '../src/turnErrors';
import { parseChatStreamEvent } from '../src/chatStreamEvents';

test('provider failures have stable wire codes distinct from unknown execution', () => {
  const codes: readonly string[] = Object.values(TURN_ERROR_CODES);
  assert.ok(codes.includes('provider_overloaded'));
  assert.ok(codes.includes('provider_forbidden'));
  assert.equal(TURN_ERROR_CODES.outcomeUnknown, 'turn_outcome_unknown');
});

test('provider classification uses structured status and category, never diagnostic words', () => {
  for (const status of [429, 529]) assert.equal(providerTurnErrorCode({ status }), 'provider_overloaded');
  assert.equal(providerTurnErrorCode({ statusCode: 403 }), 'provider_forbidden');
  assert.equal(providerTurnErrorCode({ category: 'capacity' }), 'provider_overloaded');
  // Kiro's rpcData for "<model> is experiencing high traffic" (backend.log, 2026-12-08).
  assert.equal(providerTurnErrorCode({ errorType: 'ModelThrottleError', retryErrorType: 'THROTTLING', requestId: 'r' }), 'provider_overloaded');
  assert.equal(providerTurnErrorCode({ errorType: 'ServiceThrottleError', retryErrorType: 'THROTTLING' }), 'provider_overloaded');
  assert.equal(providerTurnErrorCode({ retryErrorType: 'TRANSIENT' }), undefined);
  assert.equal(providerTurnErrorCode({ message: 'API Error: 403' }), undefined);
  assert.equal(providerTurnErrorCode({ code: 'turn_active' }), undefined);
});

test('a usage limit is its own code, named only by an adapter that read the provider\'s limit', () => {
  assert.equal(providerTurnErrorCode({ code: 'provider_limited' }), 'provider_limited');
  assert.equal(providerTurnErrorCode({ code: 'provider_limited', status: 429 }), 'provider_limited', 'the 429 it came with does not make it a throttle');
  assert.equal(providerTurnErrorCode({ code: 'rate_limit', status: 429 }), 'provider_overloaded');
});

test('the error frame keeps the reset its runtime read, and only a finite one', () => {
  const parse = (data: Record<string, unknown>) => {
    const event = parseChatStreamEvent('error', JSON.stringify(data));
    assert.ok(event && event.event === 'error');
    return event.data;
  };
  assert.equal(parse({ message: 'limit', code: 'provider_limited', resetsAt: 1_900_000 }).resetsAt, 1_900_000);
  assert.equal('resetsAt' in parse({ message: 'limit', code: 'provider_limited', resetsAt: 'soon' }), false);
  assert.equal('resetsAt' in parse({ message: 'limit' }), false);
});
