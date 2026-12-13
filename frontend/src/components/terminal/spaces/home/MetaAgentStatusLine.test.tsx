import { MotionGlobalConfig } from 'motion/react';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FirstRunProgressDto, MetaAgentCursorRow, MetaAgentRecentRun, MetaAgentStop, WorkspaceHomeSummaryDto } from 'michi-shared';
import type { SpacesFirstRunStatus } from '../../../../services/api/spacesHome';

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { DEFAULT_META_STATUS, MetaAgentStatusLine, workspaceDetailText } from './MetaAgentStatusLine';

const NOW = new Date(2026, 9, 23, 10, 45).getTime();
const MIN = 60_000;

const cursor = (patch: Partial<MetaAgentCursorRow> = {}): MetaAgentCursorRow => ({
  workspaceId: 'ws-1', workspaceName: 'sample-notes', cursor: 1289, unread: 0, lastRunAt: NOW - 12 * MIN, state: 'synced', ...patch,
});
const read = (patch: Partial<MetaAgentRecentRun> = {}): MetaAgentRecentRun => ({
  at: NOW - 12 * MIN, since: NOW - 12 * MIN, workspaceId: 'ws-1', workspaceName: 'sample-notes', workspaceCount: 1, after: 1287, through: 1289,
  turns: 2, routedPages: 1, routedPageTitles: ['Michi 0.9 发布'], writes: 2, proposals: 1, cursorTo: 1289, noModelCall: false,
  kind: 'incremental', count: 1, state: 'done', ...patch,
});
const firstRun = (state: FirstRunProgressDto['state'], total: number, patch: Partial<FirstRunProgressDto> = {}): FirstRunProgressDto => ({
  workspaceId: 'ws-1', startedAt: 1, startSeq: 1289, readCount: state === 'done' ? total : 0, total, state, error: null, updatedAt: 2, ...patch,
});
const home = (run: FirstRunProgressDto | null): WorkspaceHomeSummaryDto => ({
  workspaceId: 'ws-1', workspaceName: 'sample-notes', homePageId: 'home-1', hiddenAt: null, firstRun: run,
});
const STOP: MetaAgentStop = { reason: 'signed-out', message: 'Kiro is not signed in', workspaceIds: ['ws-1'] };
const stopped = (reason: MetaAgentStop['reason'], message: string): MetaAgentCursorRow['problem'] => ({ reason, message, stopped: true });

afterEach(() => { document.body.innerHTML = ''; toast.error.mockReset(); });

describe('Pages upkeep detail rows in words', () => {
  it('says where each workspace stands without the cursor number', () => {
    expect(workspaceDetailText(null, cursor(), read(), NOW)).toBe('Up to date · read 12m ago · last run: 2 changes, 1 suggestion');
    expect(workspaceDetailText(null, cursor({ state: 'next', unread: 2 }), read({ noModelCall: true }), NOW))
      .toBe('2 new conversations to read next round · read 12m ago · last check found nothing new');
    expect(workspaceDetailText(null, cursor({ state: 'next', unread: 1, lastRunAt: null }), undefined, NOW)).toBe('1 new conversation to read next round');
    expect(workspaceDetailText(null, cursor({ state: 'no-new', lastRunAt: null }), undefined, NOW)).toBe('No new conversations yet');
    expect(workspaceDetailText(null, cursor(), read({ state: 'running' }), NOW)).toBe('Up to date · read 12m ago · reading now');
    expect(workspaceDetailText(null, undefined, undefined, NOW)).toBe('Not read yet');
  });

  it('says a workspace stopped, or that its last try failed and it tries again, in plain words', () => {
    const error = { state: 'error' as const, error: 'kiro-cli not found (looked for /x)' };
    expect(workspaceDetailText(null, cursor({ ...error, problem: stopped('runtime-missing', 'Kiro is not installed on this computer') }), read({ state: 'failed', error: 'kiro-cli not found' }), NOW))
      .toBe('Stopped: Kiro is not installed on this computer');
    expect(workspaceDetailText(firstRun('done', 38), cursor({ ...error, problem: { reason: 'quota', message: 'Kiro reached its usage or rate limit', stopped: false } }), undefined, NOW))
      .toBe('Last try failed: Kiro reached its usage or rate limit · retrying');
  });

  it('reads a finished first run as written, and where reading new conversations picks up', () => {
    expect(workspaceDetailText(firstRun('done', 38, { startSeq: 1289 }), cursor({ cursor: 1289 }), undefined, NOW)).toBe('History 38 · home written · continues from #1289');
    expect(workspaceDetailText(firstRun('done', 0, { startSeq: 0 }), cursor({ cursor: 0 }), undefined, NOW)).toBe('No conversations in the last 30 days · home written · continues with new conversations');
    expect(workspaceDetailText(firstRun('done', 0, { startSeq: 0 }), cursor({ cursor: 0 }), undefined, NOW, 7)).toBe('No conversations in the last 7 days · home written · continues with new conversations');
  });

  it('explains the first read in plain words', () => {
    const status: SpacesFirstRunStatus = { requestedAt: 1, workspaces: [home(firstRun('reading', 21))], summary: { state: 'waiting', summarizedAt: null }, haltedReason: null };
    render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={status.workspaces} clock={NOW} mode="first-run" firstRun={status} />);
    const list = screen.getByRole('list', { name: 'Pages upkeep per workspace' });
    expect(within(list).getByText('First time: it reads your past conversations once. After that it only reads conversations that finish.')).toBeTruthy();
  });

  it('says the Home summary waits for first reads only while one runs; with every home written, it updates within the hour', () => {
    const summaryRow = (run: FirstRunProgressDto) => {
      const status: SpacesFirstRunStatus = { requestedAt: 1, workspaces: [home(run)], summary: { state: 'waiting', summarizedAt: NOW - 20 * MIN }, haltedReason: null, closed: true };
      const view = render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={status.workspaces} clock={NOW} firstRun={status} />);
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      const text = within(screen.getByRole('list', { name: 'Pages upkeep per workspace' })).getByText('Home (global)').parentElement!.textContent;
      view.unmount();
      return text;
    };
    expect(summaryRow(firstRun('done', 38))).toBe('·Home (global)Updates within the hour');
    expect(summaryRow(firstRun('reading', 21))).toBe('·Home (global)Waits for every workspace overview');
  });
});

describe('Pages upkeep status line states', () => {
  it('can leave the latest write to a page header without hiding maintenance status or actions', () => {
    const status = { ...DEFAULT_META_STATUS, lastWrite: { workspaceName: 'sample-notes', at: NOW - 12 * MIN }, runtimeLabel: 'Claude', followsGlobal: true };
    const view = render(<MetaAgentStatusLine status={status} workspaces={[]} clock={NOW} />);
    expect(screen.getByText(/wrote sample-notes 12m ago/)).toBeTruthy();
    view.rerender(<MetaAgentStatusLine status={status} workspaces={[]} clock={NOW} showLastWrite={false} />);
    expect(screen.queryByText(/wrote sample-notes/)).toBeNull();
    expect(screen.getByText(/Pages upkeep checks new conversations every 60 s · Claude \(follows global\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Details' })).toBeTruthy();
  });

  it('stopped: names the reason, retries, and offers another runtime only when that helps', async () => {
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const onOpenSettings = vi.fn();
    const view = render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={[]} clock={NOW} mode="stopped" stop={STOP} onRetry={onRetry} onOpenSettings={onOpenSettings} />);
    expect(screen.getByText('Pages upkeep stopped: Kiro is not signed in')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change runtime' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Retrying…' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy());
    expect(onRetry).toHaveBeenCalledTimes(1);
    view.unmount();

    render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={[]} clock={NOW} mode="stopped" onRetry={onRetry} onOpenSettings={onOpenSettings}
      stop={{ reason: 'other', message: 'The model returned an empty answer', workspaceIds: [] }} />);
    expect(screen.getByText('Pages upkeep stopped: The model returned an empty answer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change runtime' })).toBeNull();
  });

  it('stopped: offers no Retry or Change runtime for a workspace-data stop', () => {
    render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={[]} clock={NOW} mode="stopped" onRetry={vi.fn()} onOpenSettings={vi.fn()}
      cursors={[cursor({ state: 'error' })]}
      stop={{ reason: 'workspace-data', message: 'Conversation data in sample-notes is out of step', workspaceIds: ['ws-1'] }} />);
    expect(screen.getByText('Pages upkeep stopped: Conversation data in sample-notes is out of step')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change runtime' })).toBeNull();
  });

  it('running: a workspace that stopped shows in its own row only, with what helps it, and Open stays', async () => {
    const onRetry = vi.fn().mockResolvedValue(undefined);
    const onOpenSettings = vi.fn();
    const ws = (workspaceId: string, workspaceName: string) => ({ ...home(firstRun('done', 3, { workspaceId })), workspaceId, workspaceName });
    const workspaces = [ws('ws-1', 'sample-notes'), ws('ws-2', 'labor'), ws('ws-3', 'notes'), ws('ws-4', 'michi')];
    const cursors = [
      cursor({ state: 'error', problem: stopped('runtime-missing', 'Claude is not installed on this computer') }),
      cursor({ workspaceId: 'ws-2', workspaceName: 'labor', state: 'error', problem: stopped('other', 'The model refused') }),
      cursor({ workspaceId: 'ws-3', workspaceName: 'notes', state: 'error', problem: stopped('workspace-data', 'Conversation data in notes is out of step') }),
      cursor({ workspaceId: 'ws-4', workspaceName: 'michi' }),
    ];
    const view = render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={workspaces} clock={NOW} cursors={cursors}
      onRetry={onRetry} onOpenSettings={onOpenSettings} onOpenWorkspace={vi.fn()} />);
    expect(document.querySelector('.spaces-home-status__text')?.textContent).toBe('Pages upkeep checks new conversations every 60 s·Details');
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const item = (name: string) => screen.getByText(name, { selector: '.spaces-home-status__name' }).closest('li')!;
    const actions = (name: string) => within(item(name)).queryAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(within(item('labor')).getByText('Stopped: The model refused')).toBeTruthy();
    expect(actions('sample-notes')).toEqual(['Retry sample-notes', 'Change runtime for sample-notes', 'Open sample-notes']);
    expect(actions('labor')).toEqual(['Retry labor', 'Open labor']);
    expect(actions('notes')).toEqual(['Open notes']);
    expect(actions('michi')).toEqual(['Open michi']);
    fireEvent.click(within(item('sample-notes')).getByRole('button', { name: 'Change runtime for sample-notes' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    fireEvent.click(within(item('labor')).getByRole('button', { name: 'Retry labor' }));
    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));

    // A stop of everything has its Retry on the line, not again in each row.
    view.rerender(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={workspaces} clock={NOW} cursors={cursors} mode="stopped"
      stop={{ reason: 'other', message: 'The model refused', workspaceIds: [] }} onRetry={onRetry} onOpenSettings={onOpenSettings} onOpenWorkspace={vi.fn()} />);
    expect(actions('labor')).toEqual(['Open labor']);
  });

  it('stopped: a failed retry says so', async () => {
    const onRetry = vi.fn().mockRejectedValue(new Error('Could not resume A: changed'));
    render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={[]} clock={NOW} mode="stopped" stop={STOP} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Couldn’t retry: Could not resume A: changed'));
  });

  it('running: a failure it is still retrying shows beside the usual line', () => {
    const cursors = [cursor({ state: 'error', problem: { reason: 'quota', message: 'Claude reached its usage or rate limit', stopped: false } })];
    render(<MetaAgentStatusLine status={{ ...DEFAULT_META_STATUS, runtimeLabel: 'Claude', followsGlobal: true }} workspaces={[]} clock={NOW} cursors={cursors} />);
    expect(document.querySelector('.spaces-home-status__text')?.textContent)
      .toBe('Pages upkeep checks new conversations every 60 s · Claude (follows global)·Details·Claude reached its usage or rate limit · retrying');
  });

  it('paused: says so and resumes, apart from the stopped state', () => {
    const onResume = vi.fn();
    render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={[]} clock={NOW} mode="paused" stop={STOP} onResume={onResume} />);
    expect(screen.getByText('Pages upkeep is paused')).toBeTruthy();
    expect(screen.queryByText(/stopped/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('first run: reads the range Settings chose until the queued range is known', () => {
    const status: SpacesFirstRunStatus = { requestedAt: 1, workspaces: [home(firstRun('reading', 21))], summary: { state: 'waiting', summarizedAt: null }, haltedReason: null };
    const line = (props: Partial<React.ComponentProps<typeof MetaAgentStatusLine>>) => {
      const view = render(<MetaAgentStatusLine status={DEFAULT_META_STATUS} workspaces={status.workspaces} clock={NOW} mode="first-run" firstRun={status} {...props} />);
      const text = document.querySelector('.spaces-home-status__text')?.textContent;
      view.unmount();
      return text;
    };
    expect(line({})).toContain('reading the last 30 days');
    expect(line({ firstRunDays: 7 })).toContain('reading the last 7 days');
    expect(line({ firstRunDays: 7, recentRuns: [read({ kind: 'first-run', firstRunDays: 90 })] })).toContain('reading the last 90 days');
  });
});

it('swaps the workspace mark on completion and leaves a reading count update in place', () => {
  MotionGlobalConfig.skipAnimations = false;
  const props = { status: DEFAULT_META_STATUS, clock: NOW, mode: 'first-run' as const };
  const reading = (readCount: number) => home(firstRun('reading', 8, { readCount }));
  const view = render(<MetaAgentStatusLine {...props} workspaces={[reading(2)]} />);
  const spin = screen.getByRole('img', { name: 'In progress' });
  view.rerender(<MetaAgentStatusLine {...props} workspaces={[reading(6)]} />);
  expect(screen.getByRole('img', { name: 'In progress' })).toBe(spin);
  view.rerender(<MetaAgentStatusLine {...props} workspaces={[home(firstRun('done', 8))]} />);
  expect(spin.closest('[aria-hidden="true"]')).toBeTruthy();
});

afterEach(() => { MotionGlobalConfig.skipAnimations = true; });
