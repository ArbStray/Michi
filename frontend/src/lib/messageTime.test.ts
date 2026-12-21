import { describe, expect, it } from 'vitest';
import { shouldShowMessageTime } from './messageTime';

describe('shouldShowMessageTime', () => {
  const start = new Date(2026, 11, 17, 9).getTime();

  it('shows the first dated message', () => {
    expect(shouldShowMessageTime(start)).toBe(true);
  });

  it.each([
    [14 * 60_000 + 59_999, false],
    [15 * 60_000, true],
    [16 * 60_000, true],
    [-60_000, false],
  ])('compares a gap of %i ms', (gap, expected) => {
    expect(shouldShowMessageTime(start + gap, start)).toBe(expected);
  });

  it('separates local calendar days even a minute apart', () => {
    expect(shouldShowMessageTime(
      new Date(2027, 0, 1, 0, 0).getTime(),
      new Date(2026, 11, 31, 23, 59).getTime(),
    )).toBe(true);
  });

  it('omits undated messages and starts again after an undated message', () => {
    expect(shouldShowMessageTime(undefined, start)).toBe(false);
    expect(shouldShowMessageTime(undefined)).toBe(false);
    expect(shouldShowMessageTime(0, start)).toBe(false);
    expect(shouldShowMessageTime(start, undefined)).toBe(true);
  });
});
