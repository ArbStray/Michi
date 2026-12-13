import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunContractError, MAX_RUN_TTL_MS, MIN_RUN_TTL_MS, parseRunTtl } from 'michi-shared';

const rejects = (fn: () => unknown, pattern?: RegExp): void => {
  assert.throws(fn, (error) => error instanceof AgentRunContractError && (!pattern || pattern.test(error.message)));
};

describe('Custom Agent V1 public contracts', () => {
  test('preserves null retention and rejects TTLs outside policy', () => {
    assert.equal(parseRunTtl(null), null);
    assert.equal(parseRunTtl(MIN_RUN_TTL_MS), MIN_RUN_TTL_MS);
    assert.equal(parseRunTtl(MAX_RUN_TTL_MS), MAX_RUN_TTL_MS);
    rejects(() => parseRunTtl(0), /runTtlMs/);
    rejects(() => parseRunTtl(MIN_RUN_TTL_MS - 1), /runTtlMs/);
    rejects(() => parseRunTtl(MAX_RUN_TTL_MS + 1), /runTtlMs/);
  });
});
