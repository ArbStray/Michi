import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARTIFACT_NAME_MAX_BYTES, artifactNameFromText, artifactNameKey, artifactNameProblem, normalizeArtifactName } from '../src/index';

const NFD_GUIDE = 'ガイド'.normalize('NFD');

test('names in any language are valid, marks included', () => {
  for (const name of ['云岛花园123处-20000101', 'notes_v2', 'ガイド', 'हिन्दी', 'Café', '한국어']) {
    assert.equal(artifactNameProblem(name), null, name);
  }
});

test('spaces, punctuation and an empty name are invalid', () => {
  for (const name of ['', 'two words', '../bad', 'a.md', 'a/b', 'emoji😀']) {
    assert.equal(artifactNameProblem(name), 'invalid_name', name);
  }
});

test('the limit counts UTF-8 bytes, not characters', () => {
  assert.equal(ARTIFACT_NAME_MAX_BYTES, 200);
  assert.equal(artifactNameProblem('a'.repeat(200)), null);
  assert.equal(artifactNameProblem('a'.repeat(201)), 'name_too_long');
  assert.equal(artifactNameProblem('札'.repeat(66)), null);
  assert.equal(artifactNameProblem('札'.repeat(67)), 'name_too_long');
});

test('normalizing composes NFD and trims', () => {
  assert.equal(normalizeArtifactName(` ${NFD_GUIDE}\n`), 'ガイド');
});

test('a name made from text keeps marks and fits the limit', () => {
  assert.equal(artifactNameFromText(NFD_GUIDE), 'ガイド');
  assert.equal(artifactNameFromText('हिन्दी notes'), 'हिन्दी-notes');
  assert.equal(artifactNameFromText('Plan Notes (v2).final'), 'Plan-Notes-v2-final');
  assert.equal(artifactNameFromText('...'), '');
  const long = artifactNameFromText('札'.repeat(70));
  assert.equal(long, '札'.repeat(66));
  assert.equal(artifactNameFromText(`${'a'.repeat(199)} b`), 'a'.repeat(199));
});

test('the key folds case and normalization', () => {
  assert.equal(artifactNameKey(NFD_GUIDE), artifactNameKey('ガイド'));
  assert.equal(artifactNameKey('Notes'), 'notes');
});
