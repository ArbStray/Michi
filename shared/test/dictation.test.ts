import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DICTATION_FRAME_BYTES, isDictationErrorCode } from '../src/dictation';

test('a 200 ms frame of 16 kHz s16le mono is 6400 bytes', () => {
  assert.equal(DICTATION_FRAME_BYTES, 6400);
});

test('only the listed dictation error codes pass the guard', () => {
  assert.equal(isDictationErrorCode('not_enabled'), true);
  assert.equal(isDictationErrorCode('mic_blocked'), true);
  assert.equal(isDictationErrorCode('voice mode is not enabled'), false);
  assert.equal(isDictationErrorCode(undefined), false);
});

test('dictation languages: auto or one offered code, and the automatic set fits the service', async () => {
  const { DICTATION_AUTO_LANGUAGES, DICTATION_LANGUAGES, DICTATION_DEFAULT_LANGUAGE, isDictationLanguage } = await import('../src/dictation');
  const { SERVER_PREF_DEFAULTS } = await import('../src/prefs');
  assert.equal(DICTATION_DEFAULT_LANGUAGE, 'auto');
  assert.equal(SERVER_PREF_DEFAULTS.dictationLanguage, DICTATION_DEFAULT_LANGUAGE);
  assert.equal(isDictationLanguage('ja-JP'), true);
  assert.equal(isDictationLanguage('zh-TW'), false);
  // Transcribe identifies among 2-5 languages, one dialect per language.
  assert.ok(DICTATION_AUTO_LANGUAGES.length >= 2 && DICTATION_AUTO_LANGUAGES.length <= 5);
  assert.equal(new Set(DICTATION_AUTO_LANGUAGES.map((code) => code.split('-')[0])).size, DICTATION_AUTO_LANGUAGES.length);
  assert.ok(DICTATION_AUTO_LANGUAGES.every((code) => DICTATION_LANGUAGES.some((language) => language.code === code)));
});
