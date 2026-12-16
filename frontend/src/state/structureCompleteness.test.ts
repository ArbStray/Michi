import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isFirstScreenSnapshot,
  isStructureComplete,
  markStructureComplete,
  markStructurePartial,
  partialStructureConnections,
  resetStructureCompletenessForTests,
  revealWhenStructureLoads,
  STRUCTURE_WAIT_MS,
} from './structureCompleteness';

describe('structure completeness', () => {
  afterEach(() => {
    resetStructureCompletenessForTests();
    vi.useRealTimers();
  });

  it('tracks each connection from a first screen to its full read', () => {
    expect(isStructureComplete()).toBe(true);
    markStructurePartial('local');
    expect(isStructureComplete('local')).toBe(false);
    expect(isStructureComplete('remote-1')).toBe(true);
    expect(isStructureComplete()).toBe(false);
    expect(partialStructureConnections()).toEqual(['local']);
    markStructureComplete('local');
    expect(isStructureComplete()).toBe(true);
    expect(partialStructureConnections()).toEqual([]);
  });

  it('reads the first-screen marker a meta read stamps on its workspaces', () => {
    expect(isFirstScreenSnapshot([{ workspace: { id: 'a' } }])).toBe(false);
    expect(isFirstScreenSnapshot([{ workspace: { id: 'a' }, firstScreen: true }])).toBe(true);
    expect(isFirstScreenSnapshot([])).toBe(false);
  });

  it('a thread the whole store lacks is gone; one a first screen lacks opens once the rest is read', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    expect(revealWhenStructureLoads('local', retry)).toBe(false);
    markStructurePartial('local');
    expect(revealWhenStructureLoads('local', retry)).toBe(true);
    markStructurePartial('remote-1');
    markStructureComplete('remote-1');
    expect(retry).not.toHaveBeenCalled();
    markStructureComplete('local');
    expect(retry).toHaveBeenCalledTimes(1);
    markStructurePartial('local');
    markStructureComplete('local');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('lets a request go when the full read takes too long: the person has moved on', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    markStructurePartial('local');
    expect(revealWhenStructureLoads('local', retry)).toBe(true);
    vi.advanceTimersByTime(STRUCTURE_WAIT_MS + 1);
    markStructureComplete('local');
    expect(retry).not.toHaveBeenCalled();
  });
});
