import { describe, expect, it } from 'vitest';
import { blockRevealTracker, departedBlocks, withLeaving, type RevealedPage } from './blockReveal';

const page = (id: string, ...blocks: string[]): RevealedPage => ({ id, blocks: blocks.map((block) => ({ id: block, rev: 1, type: 'markdown', text: block })) });

describe('blockRevealTracker', () => {
  it('reveals only blocks that arrive after the home has settled on screen', () => {
    const tracker = blockRevealTracker(1000, 600);
    // The home opens with the Meta agent still writing: no blocks yet.
    expect(tracker.claim(page('home'), [], true, 0)).toEqual([]);
    // It writes them while the person watches.
    expect(tracker.claim(page('home', 'a', 'b'), ['a', 'b'], true, 5000)).toEqual(['a', 'b']);
    // Once seen, a block stays settled.
    expect(tracker.claim(page('home', 'a', 'b'), ['a', 'b'], true, 6000)).toEqual([]);
  });

  it('opens an already-written home settled, however late its own copy arrives', () => {
    const tracker = blockRevealTracker(1000, 600);
    // The home endpoint's copy first, then a remote backend takes three seconds for the page's own.
    expect(tracker.claim(page('home', 'a'), ['a'], false, 0)).toEqual([]);
    expect(tracker.claim(page('home', 'a', 'b'), ['a', 'b'], false, 200)).toEqual([]);
    // Live at last: this look starts the quiet window; what it brings is the page loading.
    expect(tracker.claim(page('home', 'a', 'b', 'c'), ['a', 'b', 'c'], true, 3000)).toEqual([]);
    expect(tracker.claim(page('home', 'a', 'b', 'c', 'x'), ['x'], true, 3500)).toEqual([]);
    expect(tracker.claim(page('home', 'a', 'b', 'c', 'x', 'd'), ['d'], true, 4500)).toEqual(['d']);
    // Stale again (offline): nothing rises in.
    expect(tracker.claim(page('home', 'a', 'b', 'c', 'x', 'd', 'e'), ['e'], false, 9000)).toEqual([]);
  });

  it('starts over, settled, on another page', () => {
    const tracker = blockRevealTracker(1000, 600);
    tracker.claim(page('one', 'a'), ['a'], true, 0);
    expect(tracker.claim(page('two', 'x', 'y'), ['x', 'y'], true, 5000)).toEqual([]);
    expect(tracker.claim(page('two', 'x', 'y'), ['x', 'y'], true, 9000)).toEqual([]);
  });

  it('leaves the blocks the person adds, however long the save takes', () => {
    const tracker = blockRevealTracker(1000, 600);
    tracker.claim(page('home', 'a'), ['a'], true, 0);
    const ended = tracker.ownEdit();
    // Drawn before it is saved, and the save takes three seconds.
    expect(tracker.claim(page('home', 'a', 'b'), ['a', 'b'], true, 5000)).toEqual([]);
    expect(tracker.claim(page('home', 'a', 'b', 'c'), ['c'], true, 7900)).toEqual([]);
    ended(8000);
    // Just after: still the person's (the saved page coming back).
    expect(tracker.claim(page('home', 'a', 'b', 'c', 'd'), ['d'], true, 8300)).toEqual([]);
    // Later, a block the Meta agent writes rises in again.
    expect(tracker.claim(page('home', 'a', 'b', 'c', 'd', 'e'), ['e'], true, 9000)).toEqual(['e']);
  });
});

describe('blockRevealTracker.others', () => {
  it('is true only once the page has settled on screen and its last save was not the person’s', () => {
    const tracker = blockRevealTracker(1000, 600);
    const home = page('home', 'a');
    expect(tracker.others(home, true, 0)).toBe(false);
    tracker.claim(home, ['a'], true, 0);
    // Still loading and settling.
    expect(tracker.others(home, true, 500)).toBe(false);
    expect(tracker.others(home, true, 1000)).toBe(true);
    // Stale again, or another page: no.
    expect(tracker.others(home, false, 1000)).toBe(false);
    expect(tracker.others(page('two', 'a'), true, 1000)).toBe(false);
    // The person's own edit in flight, and just after.
    const ended = tracker.ownEdit();
    expect(tracker.others(home, true, 2000)).toBe(false);
    ended(2000);
    expect(tracker.others(home, true, 2500)).toBe(false);
    expect(tracker.others(home, true, 2600)).toBe(true);
    // The page's last save was the person's, from here or another machine.
    expect(tracker.others({ ...home, updatedBy: 'user' }, true, 3000)).toBe(false);
    expect(tracker.others({ ...home, updatedBy: 'agent' }, true, 3000)).toBe(true);
  });

  it('leaves blocks the person’s own save brings settled, and reveals the agent’s', () => {
    const tracker = blockRevealTracker(1000, 600);
    tracker.claim(page('home', 'a'), ['a'], true, 0);
    expect(tracker.claim({ ...page('home', 'a', 'b'), updatedBy: 'user' }, ['a', 'b'], true, 5000)).toEqual([]);
    expect(tracker.claim({ ...page('home', 'a', 'b', 'c'), updatedBy: 'agent' }, ['a', 'b', 'c'], true, 6000)).toEqual(['c']);
  });
});

describe('departedBlocks and withLeaving', () => {
  const blocks = (...ids: string[]) => ids.map((id) => ({ id }));

  it('names the blocks gone from the page with the block each stood before', () => {
    expect(departedBlocks(blocks('a', 'b', 'c', 'd'), blocks('a', 'd'), blocks('a', 'd'))).toEqual([
      { block: { id: 'b' }, before: 'd' },
      { block: { id: 'c' }, before: 'd' },
    ]);
    expect(departedBlocks(blocks('a', 'b'), blocks('a'), blocks('a'))).toEqual([{ block: { id: 'b' }, before: null }]);
    // Hidden from this view or shown elsewhere, but still on the page: not gone.
    expect(departedBlocks(blocks('a', 'b'), blocks('a'), blocks('a', 'b'))).toEqual([]);
  });

  it('puts leaving blocks back where they stood, and drops one the page shows again', () => {
    const leaving = [{ block: { id: 'b' }, before: 'd' }, { block: { id: 'z' }, before: null }];
    expect(withLeaving(blocks('a', 'd'), leaving).map((entry) => [entry.block.id, entry.index, entry.leaving])).toEqual([
      ['a', 0, false], ['b', -1, true], ['d', 1, false], ['z', -1, true],
    ]);
    expect(withLeaving(blocks('a', 'b', 'd'), leaving).map((entry) => entry.block.id)).toEqual(['a', 'b', 'd', 'z']);
  });
});
