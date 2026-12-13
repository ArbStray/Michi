import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FileDropOverlay } from './PaneDragOverlays';

it('keeps the same overlay through enter and leave and hides it immediately on drop', () => {
  const view = render(<FileDropOverlay visible={false} fileCount={2} />);
  const overlay = view.container.firstElementChild;
  expect(overlay?.getAttribute('aria-hidden')).toBe('true');
  view.rerender(<FileDropOverlay visible fileCount={2} />);
  expect(view.container.firstElementChild).toBe(overlay);
  view.rerender(<FileDropOverlay visible={false} fileCount={2} />);
  expect(overlay?.getAttribute('aria-hidden')).toBe('true');
  view.rerender(<FileDropOverlay visible={false} fileCount={0} />);
  expect(overlay?.hasAttribute('data-transition')).toBe(false);
});
