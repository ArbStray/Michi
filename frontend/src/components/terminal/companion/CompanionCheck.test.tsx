import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CheckMeta } from './CompanionCheck';

afterEach(cleanup);

it('turns the reading spinner on an HTML element, which Electron composites, not on its SVG', () => {
  render(<CheckMeta meta="Now" mark="reading" className="test-meta" />);
  const indicator = screen.getByRole('img', { name: 'Reading' });
  const animated = indicator.querySelector('.companion-check__spin');
  expect(animated).toBeInstanceOf(HTMLElement);
  expect(animated?.querySelector('svg')?.getAttribute('class')).toBeNull();
});
