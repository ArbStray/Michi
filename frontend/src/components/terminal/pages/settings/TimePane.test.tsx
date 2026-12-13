import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimeSpentSnapshot } from 'michi-shared';
import { backendEntityId } from '../../../../config/backendIdentity';
import { formatDuration, rangeStart, TimePane } from './TimePane';

const M = 60_000;
const remoteWs = backendEntityId('devbox', 'ws-r');
const api = vi.hoisted(() => ({
  answers: {} as Record<string, TimeSpentSnapshot | 'missing' | 'down'>,
  ranges: [] as Array<{ connectionId: string; from: number; to: number }>,
}));
vi.mock('../../../../services/api/timeSpent', async (importActual) => {
  const actual = await importActual<typeof import('../../../../services/api/timeSpent')>();
  return {
    ...actual,
    fetchTimeSpent: vi.fn(async (connectionId: string, from: number, to: number) => {
      api.ranges.push({ connectionId, from, to });
      const answer = api.answers[connectionId];
      if (answer === 'missing') throw new actual.TimeRoutesMissing();
      if (!answer || answer === 'down') throw new Error('down');
      return answer;
    }),
  };
});
vi.mock('../../../../state/chatStore', () => ({
  useChatProjects: () => ({ projects: [{ id: 'ws-l', name: 'Local work' }, { id: remoteWs, name: 'Michi-Remote', backendConnectionId: 'devbox' }] }),
}));

const now = Date.now();
const snapshot = (items: TimeSpentSnapshot['items'], spans: TimeSpentSnapshot['spans'] = []): TimeSpentSnapshot => ({
  from: now - 60 * M, to: now, totalMs: items.reduce((sum, item) => sum + item.ms, 0), items, spans,
});
const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent);

afterEach(() => {
  api.answers = {};
  api.ranges = [];
});

describe('Settings › Time', () => {
  it('reads every connected machine and lists each item longest first, with when today', async () => {
    api.answers = {
      local: snapshot([
        { key: 'today', kind: 'today', title: 'Today', workspaceId: null, ms: 5 * M },
        { key: 'mock:today-refresh', kind: 'mock', title: 'today-refresh', workspaceId: 'ws-l', ms: 10 * M },
      ], [{ key: 'today', start: now - 50 * M, end: now - 45 * M }]),
      devbox: snapshot([
        { key: 'thread:a', kind: 'thread', title: 'Today and reviews', workspaceId: remoteWs, ms: 72 * M },
        { key: 'mock:today-refresh', kind: 'mock', title: 'today-refresh', workspaceId: remoteWs, ms: 20 * M },
      ], [{ key: 'thread:a', start: now - 40 * M, end: now - 10 * M }]),
    };
    render(<TimePane />);
    await act(async () => {});
    expect(api.ranges.map((range) => range.connectionId).sort()).toEqual(['devbox', 'local']);
    expect(api.ranges[0].from).toBe(rangeStart('today', api.ranges[0].to));
    expect(screen.getByText('1h 47m')).toBeTruthy();
    expect(rows()).toEqual(['Today and reviewsMichi-Remote1h 12m', 'today-refreshLocal work30m', 'Today5m']);
    expect(screen.getByRole('img', { name: 'When time was counted today' }).children).toHaveLength(2);
  });

  it('adds up by workspace and asks for 7 days from local midnight', async () => {
    api.answers = {
      local: snapshot([{ key: 'thread:l', kind: 'thread', title: 'Local thread', workspaceId: 'ws-l', ms: 30 * M }]),
      devbox: snapshot([
        { key: 'thread:a', kind: 'thread', title: 'A', workspaceId: remoteWs, ms: 40 * M },
        { key: 'page:p', kind: 'page', title: 'P', workspaceId: remoteWs, ms: 10 * M },
      ]),
    };
    render(<TimePane />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('radio', { name: 'Workspace' }));
    expect(rows()).toEqual(['Michi-Remote50m', 'Local work30m']);
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: '7 days' })); });
    const last = api.ranges[api.ranges.length - 1];
    expect(last.from).toBe(rangeStart('7d', last.to));
    expect(new Date(last.from).getHours()).toBe(0);
  });

  it('leaves out a backend without the routes and says when one did not answer', async () => {
    api.answers = { local: 'missing', devbox: 'down' };
    render(<TimePane />);
    await act(async () => {});
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t load time.');
    api.answers = { local: 'missing', devbox: snapshot([{ key: 'thread:a', kind: 'thread', title: 'A', workspaceId: remoteWs, ms: 3 * M }]) };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
    expect(rows()).toEqual(['AMichi-Remote3m']);
    expect(screen.queryByText(/didn’t answer/)).toBeNull();
  });

  it('formats durations in hours and minutes', () => {
    expect([formatDuration(20_000), formatDuration(42 * M), formatDuration(65 * M)]).toEqual(['<1m', '42m', '1h 05m']);
  });
});
