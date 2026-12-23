import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChecklistBlock, NextStepsBlock } from './data';
import type { MichiPageBlock } from 'michi-shared';

afterEach(cleanup);

it('renders next-step links and sends the original Markdown when starting a conversation', () => {
  const text = 'Read [the guide](https://example.com/guide)';
  const startConversation = vi.fn();
  const { container } = render(<NextStepsBlock block={{ type: 'next-steps', items: [{ who: 'user', text }] } as MichiPageBlock}
    ctx={{ depth: 0, startConversation }} />);
  expect(screen.getByRole('link', { name: 'the guide' }).getAttribute('href')).toBe('https://example.com/guide');
  expect(container.querySelector('span > p')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Start a conversation' }));
  expect(startConversation).toHaveBeenCalledWith(text);
});

it('checklist links navigate without ticking; its other words and checkbox still tick', () => {
  const toggleItem = vi.fn();
  const block = { id: 'check', type: 'checklist', items: [{ text: 'Read [the guide](https://example.com/guide)', done: false }] } as MichiPageBlock;
  const { container } = render(<ChecklistBlock block={block} ctx={{ depth: 0, toggleItem }} />);
  const link = screen.getByRole('link', { name: 'the guide' });
  link.addEventListener('click', event => event.preventDefault());
  fireEvent.click(link);
  expect(toggleItem).not.toHaveBeenCalled();
  fireEvent.click(container.querySelector('.michi-doc-checklist__text')!);
  expect(toggleItem).toHaveBeenLastCalledWith(block, 0);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(toggleItem).toHaveBeenCalledTimes(2);
  expect(container.querySelector('span > p')).toBeNull();
});
