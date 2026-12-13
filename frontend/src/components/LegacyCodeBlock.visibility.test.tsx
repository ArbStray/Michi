import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LegacyCodeBlock from './LegacyCodeBlock';
import MarkdownContent from './MarkdownContent';

const cachedCode = vi.hoisted(() => vi.fn(() => false));
vi.mock('./LegacyHighlightedCode', () => ({ cachedCode, default: ({ source }: { source: string }) => <span data-testid="highlighted">{source}</span> }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('code highlight visibility', () => {
  it('keeps offscreen code readable without mounting tokens, then highlights near the viewport', async () => {
    let intersect!: IntersectionObserverCallback;
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { intersect = callback; }
      disconnect = disconnect;
      observe = observe;
    });
    const { container, unmount } = render(<LegacyCodeBlock text={'const answer = 42;\n'} language="ts" lineNumbers />);
    expect(container.querySelector('code')?.textContent).toBe('const answer = 42;');
    expect(screen.queryByTestId('highlighted')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
    expect(observe).toHaveBeenCalledWith(container.firstElementChild);
    await act(async () => intersect([{ isIntersecting: false }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect(screen.queryByTestId('highlighted')).toBeNull();
    await act(async () => intersect([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect((await screen.findByTestId('highlighted')).textContent).toBe('const answer = 42;');
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });
});

it('reopens a tokenized block before the viewport observer runs', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const warm = render(<LegacyCodeBlock text="const warmed = 1" language="ts" />);
  await screen.findByTestId('highlighted');
  warm.unmount();
  cachedCode.mockReturnValueOnce(true);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  render(<LegacyCodeBlock text="const warmed = 1" language="ts" />);
  expect(screen.getByTestId('highlighted').textContent).toBe('const warmed = 1');
});

it('keeps the mounted code fence when the Markdown tail is parsed again', () => {
  const view = render(<MarkdownContent text={'```ts\nlet x\n```'} appendStreamingTail />);
  const block = view.container.querySelector('[data-michi-code-block]');
  expect(block).not.toBeNull();
  view.rerender(<MarkdownContent text={'```ts\nlet x\nlet y\n```'} appendStreamingTail />);
  expect(view.container.querySelector('[data-michi-code-block]')).toBe(block);
});
