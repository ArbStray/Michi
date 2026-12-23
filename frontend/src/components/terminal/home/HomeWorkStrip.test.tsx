import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { HomeWorkStrip } from './HomeWorkStrip';

afterEach(cleanup);
it('omits zero counts and keeps each nonzero conversation count', () => {
  const props = { name: 'Michi', onOpenToday: () => {} };
  const { container, rerender } = render(<HomeWorkStrip {...props} counts={{ working: 2, waiting: 0, doneToday: 3 }} />);
  expect([...container.querySelectorAll('.home-work__count')].map(el => el.getAttribute('data-kind'))).toEqual(['working', 'done']);
  rerender(<HomeWorkStrip {...props} counts={{ working: 0, waiting: 0, doneToday: 0 }} />);
  expect(container.querySelectorAll('.home-work__count')).toHaveLength(0);
  expect(container.textContent).toContain('All quiet today');
});
