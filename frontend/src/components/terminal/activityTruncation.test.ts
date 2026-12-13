import { describe, it, expect } from 'vitest';
import { capRows, truncateActivityBuckets } from './activityTruncation';

type B = 'now' | 'today' | 'yesterday' | 'earlier';
const ORDER: B[] = ['now', 'today', 'yesterday', 'earlier'];
const NOW_EXEMPT = new Set<B>(['now']);

function range(prefix: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}${i}`);
}

describe('truncateActivityBuckets', () => {
  it('never counts or truncates exempt buckets', () => {
    const groups = new Map<B, string[]>([
      ['now', range('n', 7)],
      ['today', range('t', 25)],
    ]);
    const { visible, hidden } = truncateActivityBuckets(groups, ORDER, 20, NOW_EXEMPT);
    expect(visible.get('now')).toHaveLength(7);
    expect(visible.get('today')).toHaveLength(20);
    expect(hidden).toBe(5);
  });
});

describe('capRows', () => {
  const rows = range('r', 9);
  const none = () => false;

  it('shows the first rows up to the limit and counts the rest', () => {
    expect(capRows(rows, 5, none, none)).toEqual({ shown: rows.slice(0, 5), hidden: 4 });
    expect(capRows(rows.slice(0, 4), 5, none, none)).toEqual({ shown: rows.slice(0, 4), hidden: 0 });
  });

  it('shows the one row over the limit instead of a Show 1 more', () => {
    expect(capRows(rows.slice(0, 6), 5, none, none)).toEqual({ shown: rows.slice(0, 6), hidden: 0 });
    expect(capRows(rows.slice(0, 7), 5, none, none).hidden).toBe(2);
  });

  it('never hides or counts an exempt row, and keeps the open one where it falls', () => {
    const exempt = (row: string) => row === 'r7';
    const kept = (row: string) => row === 'r8';
    const { shown, hidden } = capRows(rows, 3, exempt, kept);
    expect(shown).toEqual(['r0', 'r1', 'r2', 'r7', 'r8']);
    expect(hidden).toBe(4);
  });
});
