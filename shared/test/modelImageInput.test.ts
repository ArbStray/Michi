import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { imageInputOf, normalizeAgentModel, parseScheduledSkipNote, scheduledSkipNote, SCHEDULED_SKIP_REASONS } from '../src/index';

describe('a model’s image input on the wire', () => {
  test('a catalog input list without image says the model reads no images; one with it, or none, says nothing', () => {
    assert.deepEqual(imageInputOf(['text']), { imageInput: false });
    assert.deepEqual(imageInputOf(['text', 'image']), {});
    assert.deepEqual(imageInputOf(undefined), {});
  });
  test('the normalizer keeps imageInput false and drops anything else', () => {
    assert.equal(normalizeAgentModel({ id: 'm', imageInput: false })?.imageInput, false);
    for (const imageInput of [true, 'false', undefined]) {
      assert.equal('imageInput' in normalizeAgentModel({ id: 'm', imageInput })!, false);
    }
  });
});

describe('a skip note’s words', () => {
  test('reads back the due time and reason it was written with', () => {
    const note = scheduledSkipNote('09:00', SCHEDULED_SKIP_REASONS.stillRunning);
    assert.equal(note, 'Skipped the 09:00 run: the last run was still running');
    assert.deepEqual(parseScheduledSkipNote(note), { clock: '09:00', reason: SCHEDULED_SKIP_REASONS.stillRunning });
    assert.deepEqual(parseScheduledSkipNote(scheduledSkipNote(null, 'x')), { clock: null, reason: 'x' });
  });
  test('is not any other error that starts with Skipped', () => {
    assert.equal(parseScheduledSkipNote('Skipped conversations that were deleted or archived'), null);
    assert.equal(parseScheduledSkipNote(null), null);
  });
});
