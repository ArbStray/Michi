import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { taskDatabaseColumns, taskDatabaseViews, type PageDatabase } from 'michi-shared';
import { fetchPageDatabase } from '../../../services/api/pages';
import { fetchThreadStates } from '../../../services/api/spacesHome';
import { fetchTaskActivity } from '../../../services/api/taskDatabase';
import { notifyPageChanged } from '../../../state/pages/pageEvents';
import { resetResourcesForTests } from '../../../state/pages/resourceCache';
import NativeDatabase from './NativeDatabase';

vi.mock('../../../services/api/pages', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/pages')>(), fetchPageDatabase: vi.fn(),
}));
vi.mock('../../../services/api/spacesHome', () => ({ fetchThreadStates: vi.fn(), fetchHomeConversations: vi.fn() }));
vi.mock('../../../services/api/taskDatabase', () => ({ fetchTaskActivity: vi.fn(), fetchTaskOrigin: vi.fn() }));
vi.mock('./components/CustomDatabaseView', () => ({ CustomDatabaseView: () => null }));

const ids = Array.from({ length: 731 }, (_, index) => `n${String(index).padStart(4, '0')}`);
const database: PageDatabase = {
  id: 'shared-tasks', workspaceId: 'ws', title: 'Tasks', role: 'tasks', revision: 1, updatedAt: 1,
  columns: taskDatabaseColumns(), views: taskDatabaseViews(),
  rows: [{ id: 'r1', values: { task: 'Release', status: 'todo', threads: ids }, position: 0, updatedAt: 1, rev: 1, edited: {}, bodyEditedAt: null }],
};
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const Blocks = ({ first = true, second = true }: { first?: boolean; second?: boolean }) => <>
  {first && <NativeDatabase key="list" databaseId={database.id} workspaceId="ws" connectionId="local" viewId="tasks-needs-you" presentation="page" />}
  {second && <NativeDatabase key="board" databaseId={database.id} workspaceId="ws" connectionId="local" viewId="tasks-board" presentation="page" />}
</>;

beforeEach(() => {
  resetResourcesForTests();
  vi.useFakeTimers();
  vi.mocked(fetchPageDatabase).mockReset().mockResolvedValue(database);
  vi.mocked(fetchThreadStates).mockReset().mockResolvedValue([]);
  vi.mocked(fetchTaskActivity).mockReset().mockResolvedValue({ suggestions: [], marks: [], latestUpkeep: null });
});
afterEach(() => { vi.useRealTimers(); });

describe('task blocks sharing reads', () => {
  it('reads each batch and database once, keeps one poll after a block leaves, and stops after both leave', async () => {
    const { rerender, unmount } = render(<Blocks />);
    await flush();
    expect(vi.mocked(fetchThreadStates).mock.calls.map(([, options]) => options.nodeIds.length)).toEqual([500, 231]);
    expect(fetchTaskActivity).toHaveBeenCalledTimes(1);
    expect(fetchPageDatabase).toHaveBeenCalledTimes(1);

    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(fetchThreadStates).toHaveBeenCalledTimes(4);
    expect(fetchTaskActivity).toHaveBeenCalledTimes(2);
    expect(fetchPageDatabase).toHaveBeenCalledTimes(2);

    rerender(<Blocks first={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchThreadStates).toHaveBeenCalledTimes(6);
    expect(fetchTaskActivity).toHaveBeenCalledTimes(3);
    expect(fetchPageDatabase).toHaveBeenCalledTimes(8);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(fetchThreadStates).toHaveBeenCalledTimes(6);
    expect(fetchTaskActivity).toHaveBeenCalledTimes(3);
    expect(fetchPageDatabase).toHaveBeenCalledTimes(8);
  });

  it('shares pending reads until the last block leaves and refreshes upkeep after a page change', async () => {
    const { rerender, unmount } = render(<Blocks />);
    await flush();
    vi.mocked(fetchThreadStates).mockClear().mockImplementation(() => new Promise(() => {}));
    vi.mocked(fetchTaskActivity).mockClear().mockImplementation(() => new Promise(() => {}));
    await act(async () => { notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws', databaseId: database.id }); });
    expect(fetchTaskActivity).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(fetchThreadStates).toHaveBeenCalledTimes(2);
    const threadSignals = vi.mocked(fetchThreadStates).mock.calls.map(([, options]) => options.signal!);
    const activitySignal = vi.mocked(fetchTaskActivity).mock.calls.at(-1)![0].signal!;
    rerender(<Blocks first={false} />);
    expect(threadSignals.every((signal) => !signal.aborted)).toBe(true);
    expect(activitySignal.aborted).toBe(false);
    unmount();
    expect(threadSignals.every((signal) => signal.aborted)).toBe(true);
    expect(activitySignal.aborted).toBe(true);
  });
});
