import { expect, it } from 'vitest';
import { playBranchPush, isFreshBranch } from './branchMotion';

it('recognises only a branch edge created in this moment', () => {
  const now = 10_000;
  expect(isFreshBranch([{ source: 'a', target: 'b', createdAt: now - 50 }], 'b', now)).toBe(true);
  expect(isFreshBranch([{ source: 'a', target: 'b', kind: 'branch', createdAt: now - 50 }], 'b', now)).toBe(true);
  // Reopened or hydrated: an old edge, or a historical one with no timestamp.
  expect(isFreshBranch([{ source: 'a', target: 'b', createdAt: now - 5000 }], 'b', now)).toBe(false);
  expect(isFreshBranch([{ source: 'a', target: 'b' }], 'b', now)).toBe(false);
  expect(isFreshBranch([{ source: 'a', target: 'b', kind: 'merge', createdAt: now }], 'b', now)).toBe(false);
  expect(isFreshBranch([{ source: 'a', target: 'c', createdAt: now }], 'b', now)).toBe(false);
  expect(isFreshBranch(undefined, 'b', now)).toBe(false);
});

it('holds the parent in the viewport underneath the reduced push', () => {
  const parent = document.createElement('div');
  const child = document.createElement('div');
  Object.defineProperty(child, 'offsetLeft', { value: 390 });
  const original = Element.prototype.animate;
  Element.prototype.animate = vi.fn(() => ({ cancel: vi.fn() })) as unknown as Element['animate'];
  document.documentElement.dataset.reduceMotion = 'on';
  try {
    const cancel = playBranchPush(child, parent, null);
    expect(vi.mocked(parent.animate).mock.calls[0][0]).toEqual(Array(2).fill({ transform: 'translateX(390px)', visibility: 'visible' }));
    cancel();
  } finally { Element.prototype.animate = original; delete document.documentElement.dataset.reduceMotion; }
});
