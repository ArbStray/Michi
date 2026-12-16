import React from 'react';
import { act, render } from '@testing-library/react';
import { MotionConfig, MotionGlobalConfig } from 'motion/react';
import { describe, expect, it, onTestFinished } from 'vitest';
import { DUR, LINE_MOTION } from '../../motion/tokens';
import { FadeOnChange, LINE_GLYPH_SHAKE, LineGlyphSwap, LineSwap } from './agentBlockMotion';

const current = (container: HTMLElement) => [...container.querySelectorAll('.layer')].find((el) => !el.hasAttribute('data-leaving'))!;
/** Lets the leaving layer finish (setupTests skips animations, so its exit ends on the next tick). */
const settle = () => act(async () => {});

describe('LineSwap', () => {
  it('dips the rest only when its lead changed with it, and keeps that decision under the same key', async () => {
    const rest = (lead: string, text: string) => (
      <LineSwap rest lead={lead} k={`record|${lead}|${text}`} layerClassName="layer">{text}</LineSwap>
    );
    const { container, rerender } = render(rest('Reading…', 'read 1 file'));
    // Present on the first render: settled, no dip.
    expect(current(container).hasAttribute('data-dip')).toBe(false);

    // Only the rest changed: it cross-fades in place.
    rerender(rest('Reading…', 'read 2 files'));
    expect(current(container).textContent).toBe('read 2 files');
    expect(current(container).hasAttribute('data-dip')).toBe(false);
    await settle();

    // The lead changed with it: the rest dips, back once the lead has settled.
    rerender(rest('Searching…', 'read 2 files'));
    expect(current(container).textContent).toBe('read 2 files');
    expect(current(container).hasAttribute('data-dip')).toBe(true);
    // A streamed re-render under the same key leaves the layer's entrance as it is.
    rerender(rest('Searching…', 'read 2 files'));
    expect(current(container).hasAttribute('data-dip')).toBe(true);
    await settle();

    // An empty rest that comes back under a new lead dips too.
    rerender(<LineSwap rest lead="Searching…" k={null} layerClassName="layer">{null}</LineSwap>);
    await settle();
    expect(container.querySelectorAll('.layer')).toHaveLength(0);
    rerender(rest('Working…', 'read 2 files, searched 1 folder'));
    expect(current(container).hasAttribute('data-dip')).toBe(true);
    // One that comes back under the same lead cross-fades.
    rerender(<LineSwap rest lead="Working…" k={null} layerClassName="layer">{null}</LineSwap>);
    await settle();
    rerender(rest('Working…', 'read 3 files'));
    expect(current(container).hasAttribute('data-dip')).toBe(false);
  });

  it('never marks a lead layer as dipping, and hides the leaving one from assistive tech at once', async () => {
    const { container, rerender } = render(<LineSwap k="Reading…" layerClassName="layer">Reading…</LineSwap>);
    rerender(<LineSwap k="Searching…" layerClassName="layer">Searching…</LineSwap>);
    expect(current(container).textContent).toBe('Searching…');
    expect(current(container).hasAttribute('data-dip')).toBe(false);
    const leaving = container.querySelector('.layer[data-leaving]');
    expect(leaving?.textContent).toBe('Reading…');
    expect(leaving?.getAttribute('aria-hidden')).toBe('true');
    await settle();
    expect(container.querySelectorAll('.layer')).toHaveLength(1);
  });
});

it('cross-fades status words with only the current word accessible', async () => {
  const { container, rerender } = render(<FadeOnChange k="running">Running</FadeOnChange>);
  rerender(<FadeOnChange k="done">Done</FadeOnChange>);
  expect(container.querySelector('[aria-hidden="true"][data-leaving]')?.textContent).toBe('Running');
  expect(container.querySelector('span > span:not([aria-hidden])')?.textContent).toBe('Done');
  await settle();
});

describe('LineGlyphSwap', () => {
  const frames = (count: number) => act(async () => {
    for (let i = 0; i < count; i += 1) await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });
  });
  const slot = (shake: boolean, glyph = shake ? 'fail' : 'spin') => (
    <LineGlyphSwap glyph={glyph} shake={shake} className="ico" layerClassName="glyph"><i /></LineGlyphSwap>
  );
  const offset = (container: HTMLElement) => container.querySelector<HTMLElement>('.ico')!.style.transform;

  it('shakes a failure: 5px left, 5px right and back over DUR.mark, linear, and tints nothing', () => {
    expect(LINE_GLYPH_SHAKE).toEqual({ x: [-5, 5, 0], transition: { duration: DUR.mark, ease: 'linear' } });
    expect(DUR.mark).toBe(0.165);
    expect(LINE_MOTION.shake).toBe(5);
  });

  it('shakes the slot once when a failure arrives on a shown line, not when the line mounts failed', async () => {
    MotionGlobalConfig.skipAnimations = false;
    onTestFinished(() => { MotionGlobalConfig.skipAnimations = true; });
    // Mounted failed (a reload, a remount): still.
    const failed = render(slot(true));
    await frames(2);
    expect(offset(failed.container)).not.toContain('translateX');
    failed.unmount();

    const { container, rerender } = render(slot(false));
    await frames(2);
    expect(offset(container)).not.toContain('translateX');
    rerender(slot(true));
    await frames(1);
    expect(offset(container), 'the shake starts 5px to the left').toMatch(/translateX\(-?\d/);
    // Rendering again while failed does not replay it.
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, DUR.mark * 1000 + 80); }); });
    expect(offset(container)).not.toContain('translateX');
    rerender(slot(true));
    await frames(2);
    expect(offset(container)).not.toContain('translateX');
    expect(container.querySelector('[data-fail-flash]')).toBeNull();
  });

  it('stays still under reduced motion', async () => {
    MotionGlobalConfig.skipAnimations = false;
    onTestFinished(() => { MotionGlobalConfig.skipAnimations = true; });
    const under = (node: React.ReactNode) => <MotionConfig reducedMotion="always">{node}</MotionConfig>;
    const { container, rerender } = render(under(slot(false)));
    rerender(under(slot(true)));
    await frames(2);
    expect(offset(container)).not.toContain('translateX');
  });
});
