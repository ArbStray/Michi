import { act, render, screen } from '@testing-library/react';
import { MotionConfig } from 'motion/react';
import { expect, it, vi } from 'vitest';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import type { Project } from '../../state/chatTypes';
import { RowAttentionChip } from './RowAttentionChip';
import { ScheduledJobGlyph } from './rail/AreaSidebars';
import { NoticeCount } from './shellNoticeParts';
import { FreshSidebarRow, SidebarRowMotion } from './sidebar/sidebarRowMotion';

it('only fades an attention chip on arrival or replacement and frees its space immediately', () => {
  const view = render(<RowAttentionChip attention="failed" />);
  const first = screen.getByText('Failed');
  expect(first.style.opacity).not.toBe('0');
  view.rerender(<RowAttentionChip attention="waiting" />);
  expect(screen.getByText('Needs you')).not.toBe(first);
  expect(screen.getByText('Needs you').style.opacity).toBe('0');
  view.rerender(<RowAttentionChip attention="none" />);
  expect(view.container.children.length).toBe(0);
});

it('holds the clock through a short job and draws an already running job settled', () => {
  vi.useFakeTimers();
  try {
    const view = render(<ScheduledJobGlyph />);
    view.rerender(<ScheduledJobGlyph runId="first" />);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS - 1));
    expect(view.container.querySelector('.area-side__spin')).toBeNull();
    view.rerender(<ScheduledJobGlyph />);
    view.rerender(<ScheduledJobGlyph runId="next" />);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS));
    expect(view.container.querySelector('.area-side__spin')).not.toBeNull();
    view.unmount();
    expect(render(<ScheduledJobGlyph runId="restored" />).container.querySelector('.area-side__spin')).not.toBeNull();
  } finally { vi.useRealTimers(); }
});

it('rolls a notice count once and presents only its current value under reduced motion', () => {
  const view = render(<NoticeCount tone="ask" count={2} />);
  view.rerender(<NoticeCount tone="ask" count={3} />);
  expect(screen.getByText('2').getAttribute('aria-hidden')).toBe('true');
  view.rerender(<MotionConfig reducedMotion="always"><NoticeCount tone="ask" count={3} /></MotionConfig>);
  view.rerender(<MotionConfig reducedMotion="always"><NoticeCount tone="ask" count={4} /></MotionConfig>);
  expect(view.container.textContent).toBe('4');
});

const workspace = (id: string): Project => ({ id, name: id, trees: [], edges: [], chatIds: [], activeTreeId: null, createdAt: Date.now() });
function Rows({ projects, visible = projects }: { projects: Project[]; visible?: Project[] }) {
  return <SidebarRowMotion projects={projects}>{visible.map(p => <FreshSidebarRow key={p.id} id={p.id} createdAt={p.createdAt}>
    <div data-relocation-row={p.id}>{p.id}</div>
  </FreshSidebarRow>)}</SidebarRowMotion>;
}

it('grows only a birth observed by the list, including when an existing row remounts within its freshness window', () => {
  const a = workspace('A'), b = workspace('B');
  const view = render(<Rows projects={[a]} />);
  const height = (id: string) => screen.getByText(id).parentElement!.style.height;
  expect(height('A')).toBe('');
  view.rerender(<Rows projects={[a, b]} />);
  expect(height('B')).toBe('0px');
  view.rerender(<Rows projects={[a, b]} visible={[a]} />);
  view.rerender(<Rows projects={[a, b]} />);
  expect(height('B')).toBe('');
});

it('marks only the pinned row and skips the wash when it immediately moves again', () => {
  const a = workspace('A'), b = workspace('B');
  const view = render(<Rows projects={[a,b]} />);
  const animateA = screen.getByText('A').animate = vi.fn();
  const animateB = screen.getByText('B').animate = vi.fn();
  view.rerender(<Rows projects={[{ ...b, pinnedAt: 1 }, a]} />);
  expect(animateA).not.toHaveBeenCalled();
  expect(animateB).toHaveBeenCalledTimes(1);
  view.rerender(<Rows projects={[a,b]} />);
  expect(animateB).toHaveBeenCalledTimes(1);
});
