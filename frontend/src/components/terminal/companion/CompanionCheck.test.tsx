import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CheckMeta } from './CompanionCheck';

afterEach(cleanup);

it('keeps the reading animation on the outer SVG, outside its geometry', () => {
  render(<CheckMeta meta="Now" mark="reading" className="test-meta" />);
  const indicator = screen.getByRole('img', { name: 'Reading' });
  const animated = indicator.querySelector('.companion-check__spin');
  expect(animated?.tagName.toLowerCase()).toBe('svg');
  expect(indicator.querySelector('g')?.getAttribute('class')).toBeNull();
});
