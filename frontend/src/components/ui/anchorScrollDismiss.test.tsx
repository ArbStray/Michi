import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionMenu } from './ActionMenu';
import { MichiMenu } from '../terminal/content/page/MichiMenu';
import { SourcesPopover } from '../terminal/content/page/SourcesPopover';

/**
 * A surface placed once at its anchor closes when the anchor moves under it,
 * and only then (useDismissWhenAnchorMoves). A pane beside it that follows a
 * streaming reply scrolls on every frame: that closed each of these the moment
 * it opened, so a failed turn's "Run again…" could not be reached.
 */
type Surface = (anchor: HTMLElement, onClose: () => void) => React.ReactElement;

const surfaces: Array<[string, string, Surface]> = [
  ['a row\'s actions (ActionMenu)', 'Open', (anchor, onClose) => (
    <ActionMenu anchor={anchor as HTMLButtonElement} label="Row actions" items={[{ id: 'open', label: 'Open', onSelect: () => {} }]} onClose={onClose} />
  )],
  ['a page block menu (MichiMenu)', 'Ask', (anchor, onClose) => (
    <MichiMenu anchor={anchor} label="Block" entries={[{ id: 'a', label: 'Ask', onSelect: () => {} }]} onClose={onClose} />
  )],
  ['a block\'s Sources', 'plan.md', (anchor, onClose) => (
    <SourcesPopover anchor={anchor} label="Plan" count={1} rows={[{ key: 'r', kind: 'file', label: 'plan.md' }]} onOpenThread={() => {}} onClose={onClose} />
  )],
];

function Host({ surface, onClose }: { surface: Surface; onClose: () => void }) {
  const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);
  return (
    <>
      <div data-testid="its-pane"><button type="button" ref={setAnchor}>More</button></div>
      <div data-testid="the-pane-beside-it" />
      {anchor && surface(anchor, onClose)}
    </>
  );
}

describe.each(surfaces)('%s', (_name, entry, surface) => {
  afterEach(cleanup);

  function open() {
    const onClose = vi.fn();
    render(<Host surface={surface} onClose={onClose} />);
    expect(screen.getByText(entry)).toBeTruthy();
    return onClose;
  }

  it('stays open while the pane beside it, or its own list, scrolls', () => {
    const onClose = open();
    fireEvent.scroll(screen.getByTestId('the-pane-beside-it'));
    fireEvent.scroll(screen.getByText(entry));
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['the scroller that holds its anchor scrolls', () => fireEvent.scroll(screen.getByTestId('its-pane'))],
    ['the page scrolls', () => fireEvent.scroll(document)],
    ['the window scrolls', () => fireEvent(window, new Event('scroll'))],
    ['the window resizes', () => fireEvent(window, new Event('resize'))],
  ])('closes when %s', (_when, move) => {
    const onClose = open();
    move();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
