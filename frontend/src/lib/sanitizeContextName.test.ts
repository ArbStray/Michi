import { describe, it, expect } from 'vitest';
import { sanitizeContextName } from './sanitizeContextName';

describe('sanitizeContextName', () => {
  it('falls back to "context" for empty result', () => {
    expect(sanitizeContextName('   .md', [])).toBe('context');
    expect(sanitizeContextName('', [])).toBe('context');
  });

  it('dedups with numeric suffix when name collides', () => {
    expect(sanitizeContextName('notes.md', ['notes'])).toBe('notes-2');
    expect(sanitizeContextName('notes.md', ['notes', 'notes-2'])).toBe('notes-3');
  });

  it('keeps combining marks and composes a macOS (NFD) file name', () => {
    expect(sanitizeContextName('ガイド.pdf'.normalize('NFD'), [])).toBe('ガイド');
    expect(sanitizeContextName('हिन्दी नोट्स.md', [])).toBe('हिन्दी-नोट्स');
    expect(sanitizeContextName('云岛花园123处 20000101.xlsx', [])).toBe('云岛花园123处-20000101');
  });

  it('cuts a long name to the 200-byte limit', () => {
    expect(sanitizeContextName(`${'札'.repeat(80)}.pdf`, [])).toBe('札'.repeat(66));
  });
});
