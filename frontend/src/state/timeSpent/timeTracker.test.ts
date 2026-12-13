import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimeBeatInput } from 'michi-shared';
import { resetCompanionPanelForTests } from '../companion/companionPanel';
import type { TrackedItem } from './timeItem';
import { resetTimeTrackerForTests, setTimeItem, startTimeTracker } from './timeTracker';

const posts = vi.hoisted(() => ({ calls: [] as Array<{ connectionId: string; input: TimeBeatInput }>, fail: null as Error | null }));
vi.mock('../../services/api/timeSpent', async (importActual) => {
  const actual = await importActual<typeof import('../../services/api/timeSpent')>();
  return {
    ...actual,
    postTimeBeat: vi.fn(async (connectionId: string, input: TimeBeatInput) => {
      posts.calls.push({ connectionId, input });
      if (posts.fail) throw posts.fail;
    }),
  };
});

const thread: TrackedItem = { connectionId: 'local', item: { key: 'thread:a', kind: 'thread', title: 'A', workspaceId: 'ws' } };
const mock: TrackedItem = { connectionId: 'local', item: { key: 'mock:m', kind: 'mock', title: 'm', workspaceId: 'ws' } };

let focused = true;
/** The beats sent so far, as key plus the end's idleMs (or 'beat'). */
async function sent(): Promise<string[]> {
  await vi.advanceTimersByTimeAsync(0);
  return posts.calls.map(({ input }) => `${input.item.key} ${input.end ? `end ${input.end.idleMs}` : 'beat'}`);
}
const input = () => window.dispatchEvent(new Event('keydown'));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-01T09:00:00Z') });
  posts.calls = [];
  posts.fail = null;
  focused = true;
  resetTimeTrackerForTests();
  resetCompanionPanelForTests({ open: false, tab: 'today' });
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
});

afterEach(() => {
  resetTimeTrackerForTests();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the time tracker', () => {
  it('beats for the item in front of the user, again every 30 s', async () => {
    setTimeItem(thread);
    const release = startTimeTracker();
    await vi.advanceTimersByTimeAsync(30_000);
    input();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await sent()).toEqual(['thread:a beat', 'thread:a beat', 'thread:a beat']);
    release();
  });

  it('ends the span at once when the item changes or the window loses focus', async () => {
    setTimeItem(thread);
    const release = startTimeTracker();
    setTimeItem(mock);
    focused = false;
    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await sent()).toEqual(['thread:a beat', 'thread:a end 0', 'mock:m beat', 'mock:m end 0']);
    release();
  });

  it('ends an idle span at the last input, and starts again on the next input', async () => {
    setTimeItem(thread);
    const release = startTimeTracker();
    await vi.advanceTimersByTimeAsync(10_000);
    input();
    // No input after 0:10; the tick at 3:30 finds 3:20 without any.
    await vi.advanceTimersByTimeAsync(200_000);
    const beats = await sent();
    expect(beats.slice(-1)).toEqual(['thread:a end 200000']);
    expect(beats.filter((beat) => beat.endsWith('beat'))).toHaveLength(7);
    posts.calls = [];
    input();
    expect(await sent()).toEqual(['thread:a beat']);
    release();
  });

  it('counts Today while the user works in the open Companion panel', async () => {
    const panel = document.createElement('div');
    panel.setAttribute('data-companion-panel', '');
    document.body.append(panel);
    setTimeItem(thread);
    const release = startTimeTracker();
    resetCompanionPanelForTests({ open: true, tab: 'today' });
    panel.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(await sent()).toEqual(['thread:a beat', 'thread:a end 0', 'today beat']);
    release();
  });

  it('counts nothing where nothing counts, and stops beating a backend without the routes', async () => {
    const release = startTimeTracker();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await sent()).toEqual([]);
    const { TimeRoutesMissing } = await import('../../services/api/timeSpent');
    posts.fail = new TimeRoutesMissing();
    setTimeItem(thread);
    await vi.advanceTimersByTimeAsync(0);
    input();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await sent()).toEqual(['thread:a beat']);
    release();
  });
});
