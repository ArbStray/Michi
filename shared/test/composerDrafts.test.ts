import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  clearSpawnPromptFromComposerDraft,
  composerDraftIsEmpty,
  mergeWindowComposerDraft,
  selectWindowComposerDraft,
} from '../src/index';

describe('legacy agent-spawn outbox in composer_draft', () => {
  test('is cleared, blank included, and window drafts stay', () => {
    const outbox = JSON.stringify({ __michiPendingSpawnPrompt: 'Go' });
    assert.equal(clearSpawnPromptFromComposerDraft(outbox), null);
    assert.equal(clearSpawnPromptFromComposerDraft(JSON.stringify({ __michiPendingSpawnPrompt: '  ' })), null);
    const draft = JSON.stringify({ value: 'kept', mentions: [] });
    const cleared = clearSpawnPromptFromComposerDraft(mergeWindowComposerDraft(outbox, 'w', draft));
    assert.equal(selectWindowComposerDraft(cleared, 'w'), draft);
    assert.equal(cleared?.includes('__michiPendingSpawnPrompt'), false);
  });

  test('a draft without an outbox has nothing to clear', () => {
    for (const raw of ['', '{"value":"x"}', '{"__michiPendingSpawnPrompt":7}', '[]', 'null', '{"__michiPendingSpawnPrompt":']) {
      assert.equal(clearSpawnPromptFromComposerDraft(raw), undefined, raw);
    }
  });
});

describe('composerDraftIsEmpty', () => {
  test('nothing stored, or only cleared window drafts, is empty', () => {
    for (const raw of [null, undefined, '', 'null', '{}', '{"__michiWindowDrafts":{}}', '{"__michiWindowDrafts":{"win-0":null,"win-1":null}}']) {
      assert.equal(composerDraftIsEmpty(raw), true, String(raw));
    }
    assert.equal(composerDraftIsEmpty(mergeWindowComposerDraft(null, 'w', null)), true);
  });

  test('a window draft, a legacy draft, an outbox or anything unreadable is something', () => {
    const typed = mergeWindowComposerDraft(null, 'w', JSON.stringify({ value: 'hi', mentions: [] }));
    for (const raw of [typed, '{"value":"x","mentions":[]}', '{"__michiPendingSpawnPrompt":"Go"}', '[]', '"text"', '{"__michiWindowDrafts":', '{"__michiWindowDrafts":[]}']) {
      assert.equal(composerDraftIsEmpty(raw), false, raw);
    }
  });
});
