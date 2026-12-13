import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ openLauncherPane: vi.fn() }));
vi.mock('../../state/chatStore', () => ({ useChatActions: () => ({ openLauncherPane: state.openLauncherPane }) }));

import PaneLauncher from './PaneLauncher';
import { PlusIcon } from './icons';

describe('PaneLauncher', () => {
  it('draws New pane as a boxed plus, not the bare plus New thread draws in the same top bar', () => {
    const { container } = render(<><PaneLauncher /><span data-testid="new-thread"><PlusIcon /></span></>);
    const button = screen.getByRole('button', { name: 'New pane' });
    const drawn = (root: Element) => [...root.querySelectorAll('svg > *')].map((shape) => shape.outerHTML).join('');
    // The box is what tells the two apart at a glance: a rect around the plus.
    expect(button.querySelector('svg rect')).not.toBeNull();
    expect(drawn(button)).not.toBe(drawn(screen.getByTestId('new-thread')));
    expect(container.querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(button);
    expect(state.openLauncherPane).toHaveBeenCalledTimes(1);
  });
});
