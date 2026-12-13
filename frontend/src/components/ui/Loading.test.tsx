import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentSkeleton, LoadingNote, SkeletonList, StillLoading } from './Loading';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import { SKELETON_STILL_LOADING_MS } from '../../state/nodeMessagesSelfHeal';

describe('loaders', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('says what is loading, then that it is still loading, with Retry', () => {
    const onRetry = vi.fn();
    render(<LoadingNote label="Loading workflow…" onRetry={onRetry} />);
    expect(screen.getByRole('status').textContent).toBe('Loading workflow…');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getByRole('status').textContent).toBe('Still loading…');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('starts over when what it loads changes, and never turns slow when told not to', () => {
    const view = render(<LoadingNote label="Loading a…" resetKey="a" />);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS - 1000); });
    view.rerender(<LoadingNote label="Loading b…" resetKey="b" />);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('status').textContent).toBe('Loading b…');
    view.rerender(<LoadingNote label="Loading c…" slowAfterMs={false} />);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS * 2); });
    expect(screen.getByRole('status').textContent).toBe('Loading c…');
  });

  it('commits a fresh delay when the target or timeout changes', () => {
    const commits: (string | null | undefined)[] = [];
    const note = (key: string, slowAfterMs: number) => (
      <React.Profiler id="note" onRender={() => commits.push(document.querySelector('[role="status"]')?.textContent)}>
        <LoadingNote label={`Loading ${key}…`} delayed resetKey={key} slowAfterMs={slowAfterMs} />
      </React.Profiler>
    );
    const view = render(note('a', SKELETON_STILL_LOADING_MS));
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    commits.length = 0;
    view.rerender(note('b', SKELETON_STILL_LOADING_MS));
    expect(commits[0]).toBe('');
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    commits.length = 0;
    view.rerender(note('b', SKELETON_STILL_LOADING_MS * 2));
    expect(commits[0]).toBe('Loading b…');
  });

  it('a delayed note keeps its box and aria-busy but says nothing until the wait passes the spinner delay', () => {
    const view = render(<LoadingNote label="Loading file…" delayed resetKey="a" />);
    const note = screen.getByRole('status').parentElement!;
    expect(note.getAttribute('aria-busy')).toBe('true');
    expect(note.hasAttribute('data-delayed')).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => { vi.advanceTimersByTime(SPINNER_DELAY_MS - 1); });
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('status').textContent).toBe('Loading file…');
    expect(note.hasAttribute('data-delayed')).toBe(false);
    // Another file in the same place waits again.
    view.rerender(<LoadingNote label="Loading other…" delayed resetKey="b" />);
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => { vi.advanceTimersByTime(SPINNER_DELAY_MS); });
    expect(screen.getByRole('status').textContent).toBe('Loading other…');
    // Slow still says so, with Retry.
    view.rerender(<LoadingNote label="Loading other…" delayed resetKey="b" onRetry={() => {}} />);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getByRole('status').textContent).toBe('Still loading…');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('names a skeleton by what it holds, draws its rows out of the accessibility tree, and adds the slow line', () => {
    render(<SkeletonList label="Loading pages…" rows={4} variant="side" />);
    const list = screen.getByRole('status', { name: 'Loading pages…' });
    expect(list.querySelectorAll('.ui-skeleton__row[aria-hidden="true"]')).toHaveLength(4);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getByText('Still loading…')).toBeTruthy();
  });

  it('announces a document skeleton once, and adds nothing to a surface\'s own skeleton until it is slow', () => {
    render(<><DocumentSkeleton /><StillLoading onRetry={() => {}} /></>);
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toEqual(['Loading page…']);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getAllByText('Still loading…')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });
});
