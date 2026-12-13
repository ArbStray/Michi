import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import WarmFailedBanner from './WarmFailedBanner';

const status = vi.hoisted(() => ({ agentStatus: null, warmFailedError: '' }));
vi.mock('../../state/chatStore', () => ({ useChatProjects: () => status }));

it('fades a late startup failure and renders the same failure settled after remount', () => {
  const view = render(<WarmFailedBanner />);
  status.warmFailedError = 'Connection closed';
  view.rerender(<WarmFailedBanner />);
  expect(screen.getByRole('alert').hasAttribute('data-banner-arrival')).toBe(true);
  view.unmount();
  render(<WarmFailedBanner />);
  expect(screen.getByRole('alert').hasAttribute('data-banner-arrival')).toBe(false);
});
