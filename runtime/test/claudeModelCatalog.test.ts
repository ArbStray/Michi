import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getClaudeModelEntry, getClaudeReasoningCapabilities, resolveClaudeCliModelId } from '../src/adapters/claude/claudeModelCatalog';

describe('claudeModelCatalog', () => {
  test('provider-prefixed ids and explicit extended windows retain the context budget', () => {
    assert.equal(getClaudeModelEntry('global.anthropic.claude-opus-5-5[1m]').entry.contextWindow, 1_000_000);
    assert.equal(getClaudeModelEntry('claude-new-model[1m]').entry.contextWindow, 1_000_000);
    assert.equal(getClaudeModelEntry('claude-haiku-4-5[1m]').entry.contextWindow, 1_000_000);
  });

  test('the haiku alias names Haiku 5.5, with its window and effort levels', () => {
    assert.equal(resolveClaudeCliModelId('haiku'), 'claude-haiku-5-5');
    assert.equal(getClaudeModelEntry('haiku').entry.contextWindow, 1_000_000);
    assert.equal(getClaudeModelEntry('global.anthropic.claude-haiku-5-5').entry.contextWindow, 1_000_000);
    assert.equal(getClaudeModelEntry('claude-haiku-4-5').entry.contextWindow, 200_000);
    assert.deepEqual(getClaudeReasoningCapabilities('claude-haiku-5-5').supportedReasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  });
});
