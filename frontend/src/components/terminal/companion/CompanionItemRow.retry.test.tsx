import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionItemDto } from 'michi-shared';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { resetCompanionRetriesForTest } from '../../../state/companion/companionJobRetry';
import { companionTodayView, type CompanionTodayEntry } from '../../../state/companion/companionToday';
import { CompanionItemRow } from './CompanionItemRow';

const mocks = vi.hoisted(() => ({
  retry: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../MentionEditor', () => import('../../../test/mentionEditorStub'));
vi.mock('../../../services/api/scheduledJobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/scheduledJobs')>()),
  retryScheduledJob: mocks.retry,
}));

const NOW = 10_000_000;

function job(id: string, name: string, facts: CompanionItemDto['facts'] = {}): CompanionItemDto {
  return companionItem(id, {
    source: 'michi', subtype: 'michi_scheduled_failed', bucket: 'needs_you', severity: 'digest', itemKey: `michi:job:${id}`, version: `run-${id}`,
    title: `Scheduled job "${name}" failed`, summary: 'failed to load AWS credentials', changedAt: NOW - 60_000,
    target: { kind: 'node', workspaceId: 'ws', nodeId: `node-${id}` }, facts: { jobId: `job-${id}`, runId: `run-${id}`, ...facts },
  });
}

const AUTH = companionItem('auth', { source: 'system', subtype: 'system_auth', bucket: 'needs_you', severity: 'now', title: 'Auth session expired' });

function entry(items: CompanionItemDto[]): CompanionTodayEntry {
  const snapshot = companionSnapshot({ items });
  return companionTodayView({ items: snapshot.items, settings: snapshot.settings, activity: [] }, NOW).waiting.rows[0];
}

function Host({ children }: { children(open: Set<string>, toggle: (key: string) => void): React.ReactNode }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return <>{children(open, toggle)}</>;
}

function row(value: CompanionTodayEntry) {
  render(<Host>{(open, toggle) => <CompanionItemRow entry={value} clock={NOW} open={open} onToggle={toggle} onOpen={vi.fn()} onAsk={vi.fn()} />}</Host>);
}

beforeEach(() => {
  resetCompanionRetriesForTest();
  resetCompanionStoreForTests();
  mocks.retry.mockReset().mockResolvedValue({ state: 'started' });
  mocks.toast.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(() => {
  resetCompanionStoreForTests();
});

describe('Retry on a failed scheduled job', () => {
  it('runs the job again from its row and says Retrying until the run ends', async () => {
    const report = job('a', 'Nightly report');
    row(entry([report]));
    fireEvent.click(screen.getByRole('button', { name: 'Retry: Scheduled job "Nightly report" failed' }));
    await waitFor(() => expect(screen.getByText('Retrying…')).toBeTruthy());
    expect(mocks.retry).toHaveBeenCalledWith('job-a');
    expect(screen.queryByText('failed to load AWS credentials')).toBeNull();
    // Asked once: a second press while it runs starts nothing more.
    fireEvent.click(screen.getByRole('button', { name: 'Retrying: Scheduled job "Nightly report" failed' }));
    expect(mocks.retry).toHaveBeenCalledTimes(1);
  });

  it('shows a run the backend already retries, from another window or before a reload', () => {
    row(entry([job('a', 'Nightly report', { retrying: true })]));
    expect(screen.getByText('Retrying…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retrying: Scheduled job "Nightly report" failed' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('retries a group with Retry all, one job after another, and names the one that could not', async () => {
    mocks.retry.mockResolvedValueOnce({ state: 'started' }).mockRejectedValueOnce(new Error('The workspace for this job is archived'))
      .mockResolvedValueOnce({ state: 'queued' });
    row(entry([job('a', 'Nightly report'), job('b', 'CR check'), job('c', 'Slack digest')]));
    fireEvent.click(screen.getByRole('button', { name: 'Retry all (3): 3 scheduled jobs failed' }));
    await waitFor(() => expect(mocks.retry).toHaveBeenCalledTimes(3));
    expect(mocks.retry.mock.calls.map(([id]) => id).sort()).toEqual(['job-a', 'job-b', 'job-c']);
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Couldn’t retry 1 of 3 jobs: The workspace for this job is archived'));
  });

  it('names each job of an opened group by its name alone, and one that timed out says so', () => {
    row(entry([job('a', 'Nightly report'), job('b', 'CR check', { status: 'timed_out' })]));
    fireEvent.click(screen.getByRole('button', { name: /^2 scheduled jobs failed$/ }));
    expect(screen.getByText('Nightly report')).toBeTruthy();
    expect(screen.getByText('CR check')).toBeTruthy();
    expect(screen.getAllByText('Timed out')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry: Nightly report' })).toBeTruthy();
  });

  it('waits while Auth is out, since the run would fail its sign-in again', () => {
    resetCompanionStoreForTests({ availability: 'available', snapshot: companionSnapshot({ items: [AUTH] }) });
    row(entry([job('a', 'Nightly report')]));
    const button = screen.getByRole('button', { name: 'Retry: Scheduled job "Nightly report" failed' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Auth expired: refresh your credentials first');
  });

  it('offers no Retry on a row that is not a failed job', () => {
    row(entry([companionItem('cr', { title: 'CR-1 needs attention', facts: { cr: 'CR-1', threadsAwaitingYou: 1 } })]));
    expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });
});
