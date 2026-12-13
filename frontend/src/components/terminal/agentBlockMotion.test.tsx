import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FadeOnChange, LineSwap } from './agentBlockMotion';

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
