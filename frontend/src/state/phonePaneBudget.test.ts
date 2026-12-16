import { describe, expect, it } from 'vitest';
import { planPhonePaneBudget } from './phonePaneBudget';

describe('phone pane budget', () => {
  const tree = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  const plan = (openPanes: string[], focused = 'a', recent = openPanes) =>
    planPhonePaneBudget({ openPanes, focused, recent, evictable: id => tree.has(id) });

  it('keeps six panes, then evicts the least recently touched tree pane, even while it streams', () => {
    expect(plan(['a', 'b', 'c', 'd', 'e', 'f']).close).toEqual([]);
    expect(plan(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'g', ['f', 'e', 'd', 'c', 'b', 'a']).close).toEqual(['a']);
  });

  it('counts a background arrival as touched and protects focus and panes outside the tree', () => {
    expect(plan(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'review'], 'a', ['review', 'f', 'e', 'd', 'c', 'b', 'a']))
      .toEqual({ recent: ['a', 'g', 'review', 'f', 'e', 'd', 'c', 'b'], close: ['b', 'c'] });
    expect(plan(['a', 'review', 'terminal', 'page', 'run', 'files', 'other'], 'a').close).toEqual([]);
  });

  it('forgets closed panes and touches a reopened pane', () => {
    expect(plan(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'a', ['a', 'f', 'e', 'd', 'c', 'b', 'closed']))
      .toEqual({ recent: ['a', 'g', 'f', 'e', 'd', 'c', 'b'], close: ['b'] });
  });
});
