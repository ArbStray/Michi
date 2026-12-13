import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EffortGauge } from './EffortGauge';
import { effortGaugeParts } from './icons';

const needle = (svg: Element) => svg.querySelectorAll('path')[2].getAttribute('d');
const fill = (svg: Element) => svg.querySelectorAll('path')[1];

afterEach(() => { delete document.documentElement.dataset.reduceMotion; });

describe('EffortGauge', () => {
  it('draws the level it mounts at, settled', () => {
    const { container } = render(<EffortGauge value={0.5} />);
    const svg = container.querySelector('svg')!;
    expect(needle(svg)).toBe(effortGaugeParts(0.5).needle);
    expect(fill(svg).getAttribute('d')).toBe(effortGaugeParts(0.5).fill);
    expect(svg.getAttribute('data-effort')).toBe('0.5');
  });

  it('names the new level at once and moves the needle there from where it was', async () => {
    const view = render(<EffortGauge value={0} />);
    const svg = view.container.querySelector('svg')!;
    expect(fill(svg).getAttribute('visibility')).toBe('hidden');
    view.rerender(<EffortGauge value={1} />);
    expect(svg.getAttribute('data-effort')).toBe('1');
    // A render must not draw the target before the spring: it would jump there and back.
    expect(needle(svg)).toBe(effortGaugeParts(0).needle);
    await waitFor(() => expect(needle(svg)).toBe(effortGaugeParts(1).needle));
    expect(fill(svg).getAttribute('d')).toBe(effortGaugeParts(1).fill);
    expect(fill(svg).hasAttribute('visibility')).toBe(false);
  });

  it('lands at once under reduced motion', () => {
    document.documentElement.dataset.reduceMotion = 'on';
    const view = render(<EffortGauge value={0.25} />);
    view.rerender(<EffortGauge value={0.75} />);
    expect(needle(view.container.querySelector('svg')!)).toBe(effortGaugeParts(0.75).needle);
  });
});
