import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerTurnErrorCode, TURN_ERROR_CODES } from '../src/turnErrors';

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
