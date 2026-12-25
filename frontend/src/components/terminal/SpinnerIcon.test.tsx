import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { AgentRunGlyph, SpinnerIcon } from './icons';

it.each([
  ['a spinner', <SpinnerIcon className="turn" />],
  ['a line spinner', <SpinnerIcon variant="line" className="turn" />],
  ['a running agent glyph', <AgentRunGlyph running className="turn" />],
])('turns %s on an HTML element: Electron runs an animated SVG on the main thread, every frame', (_name, icon) => {
  const turning = render(icon).container.querySelector('.turn');
  expect(turning).toBeInstanceOf(HTMLElement);
  expect(turning?.querySelector('svg')).not.toBeNull();
});
