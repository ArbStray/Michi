import { describe, expect, it } from 'vitest';
import { quoteLandingTop } from './quoteLanding';

describe('quoteLandingTop', () => {
  it('centres a passage that fits in half the pane', () => {
    expect(quoteLandingTop(60, 500)).toBe(220);
    expect(quoteLandingTop(250, 500)).toBe(125);
  });

  it('starts a taller passage a quarter of the way down, so its first line shows', () => {
    expect(quoteLandingTop(251, 500)).toBe(125);
    expect(quoteLandingTop(2000, 500)).toBe(125);
  });
});
