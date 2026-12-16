import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Dot } from './primitives';

describe('Dot', () => {
  it('is the running spinner through the running-dot class: its size and its arc in the colour, no fill, no glow', () => {
    const { container } = render(<Dot color="var(--term-run)" size={7} pulse />);
    const dot = container.firstElementChild as HTMLElement;
    expect(dot.className).toBe('term-dot-i term-dot-i--run');
    expect(dot.style.animation).toBe('');
    expect(dot.style).toMatchObject({ width: '7px', height: '7px', borderTopColor: 'var(--term-run)' });
    expect(dot.style.background).toBe('');
    expect(dot.style.boxShadow).toBe('');
  });

  it('stays still without pulse', () => {
    const { container } = render(<Dot color="var(--term-danger)" />);
    const dot = container.firstElementChild as HTMLElement;
    expect(dot.className).toBe('');
    expect(dot.style.background).toBe('var(--term-danger)');
    expect(dot.style.boxShadow).toBe('');
  });
});
