import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followUpsMetadataOutputMode, followUpsTurnReminder } from '../src/agents/followUpsExperiment';
import { buildStableSystemPrompt, FOLLOW_UPS_REMINDER, followUpReminder, SKILL_TURN_NOTE } from '../src/agents/preamble';
import { kiroMcpSessionReminder } from '../src/agents/hostText/kiro';
import { CODEX_METADATA_OUTPUT_MODE } from 'michi-runtime/internal/adapters/codex/codexTurnMetadata';

test('all native chats use final-answer sentinel metadata', () => {
  assert.equal(CODEX_METADATA_OUTPUT_MODE, 'sentinel');
  assert.equal(followUpsMetadataOutputMode(true), 'sentinel');
  assert.equal(followUpsMetadataOutputMode(false), 'sentinel');
});

test("Codex's instructions ask for the overview line, follow-ups on or off, and name no overview tool", () => {
  for (const enabled of [true, false]) {
    const instructions = buildStableSystemPrompt('sentinel', enabled);
    assert.match(instructions, /last line of the final answer[\s\S]*\[BRANCH-OVERVIEW:/);
    assert.doesNotMatch(instructions, /set_branch_overview/);
  }
  assert.match(FOLLOW_UPS_REMINDER, /\[BRANCH-OVERVIEW: \.\.\.\]/);
});

test('session routing and skill notes never name the retired overview tool', () => {
  assert.doesNotMatch(kiroMcpSessionReminder('current-session'), /set_branch_overview/);
  assert.doesNotMatch(SKILL_TURN_NOTE, /set_branch_overview/);
  assert.match(SKILL_TURN_NOTE, /no.*BRANCH-OVERVIEW/);
});

test("the per-turn reminder: Codex repeats Claude's reminder from the first turn, Claude from the second", () => {
  for (const userTurnCount of [1, 2, 7]) {
    assert.equal(followUpsTurnReminder(userTurnCount, true), FOLLOW_UPS_REMINDER);
    assert.equal(followUpsTurnReminder(userTurnCount, true, false), '');
    assert.equal(followUpsTurnReminder(userTurnCount, false, true), followUpReminder(userTurnCount, true));
    assert.equal(followUpsTurnReminder(userTurnCount, false, false), '');
  }
});
