import { describe, expect, it } from 'vitest';
import { DUR } from './tokens';
import { isFresh } from './useFresh';

// tokens.css.test.js checks these against the --t-* tokens in index.css.
describe('motion tokens', () => {
  it('keep exits shorter than entrances', () => {
    expect(DUR.exit).toBeLessThan(DUR.enter);
    expect(DUR.dismiss).toBeLessThan(DUR.brief);
    expect(DUR.collapse).toBeLessThan(DUR.expand);
    // A scrim clears inside the collapse of the panel it dims.
    expect(DUR.scrimExit).toBeLessThan(DUR.collapse);
  });
});

describe('isFresh', () => {
  it('only counts items created within the window', () => {
    expect(isFresh(1_000, 1_500)).toBe(true);
    expect(isFresh(1_000, 2_000)).toBe(false);
    expect(isFresh(undefined, 1_000)).toBe(false);
    expect(isFresh(2_000, 1_000)).toBe(false);
  });
});
