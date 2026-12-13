import { useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePaneLayout } from './usePaneLayout';
import { PANE_DOCK_EVENT } from './paneMotion';
import type { PaneWidthMode } from '../../state/paneLayout';

const animate = vi.fn();
const originalAnimate = HTMLElement.prototype.animate;
const customWidths: (number | undefined)[] = [];
let stripWidth = 1200;

function Harness({ ids, mode = 'adaptive', widths = customWidths, zoomedId = null }: {
  ids: string[]; mode?: PaneWidthMode; widths?: (number | undefined)[]; zoomedId?: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const layout = usePaneLayout(ref, { paneIds: ids, customWidths: widths, mode, defaultPaneWidth: 800, enabled: true, zoomedId });
  return <div className="terminal-shell">
    <div ref={ref} data-testid="strip" data-overflow={layout.overflow} style={{ display: 'grid', gridTemplateColumns: layout.gridTemplateColumns }}>
      {ids.map((id, i) => <div key={id} data-node-id={id} style={layout.paneStyles[i]}>{id}</div>)}
    </div>
  </div>;
}

const tracks = (strip: HTMLElement) => Array.from(strip.children).map(child => (child as HTMLElement).dataset.nodeId);

beforeEach(() => {
  animate.mockClear();
  stripWidth = 1200;
  HTMLElement.prototype.animate = animate as typeof HTMLElement.prototype.animate;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => stripWidth);
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  HTMLElement.prototype.animate = originalAnimate;
});

describe('pane strip layout', () => {
  it('opens a pane with every track at its final width in that commit, and animates none', () => {
    const { rerender, getByTestId } = render(<Harness ids={['a']} />);
    const strip = getByTestId('strip');
    expect(strip.style.gridTemplateColumns).toBe('1200px');
    rerender(<Harness ids={['a', 'b']} />);
    expect(strip.style.gridTemplateColumns).toBe('600px 600px');
    rerender(<Harness ids={['a', 'b', 'c']} />);
    expect(strip.style.gridTemplateColumns).toBe('800px 800px 800px');
    expect(tracks(strip)).toEqual(['a', 'b', 'c']);
    expect(animate).not.toHaveBeenCalled();
  });

  it('closes a pane in the commit that asks: its track is gone, the rest have the room, nothing animates', () => {
    const { rerender, getByTestId } = render(<Harness ids={['a', 'b', 'c']} />);
    const strip = getByTestId('strip');
    rerender(<Harness ids={['a', 'c']} />);
    expect(tracks(strip)).toEqual(['a', 'c']);
    expect(strip.style.gridTemplateColumns).toBe('600px 600px');
    // Down to one: the survivor fills the strip at once, with no staged fade then expand.
    rerender(<Harness ids={['c']} />);
    expect(tracks(strip)).toEqual(['c']);
    expect(strip.style.gridTemplateColumns).toBe('1200px');
    expect(strip.querySelector<HTMLElement>('[data-node-id="c"]')!.style.position).toBe('');
    expect(animate).not.toHaveBeenCalled();
  });

  it('applies a width mode, a manual width and a zoom at once', () => {
    const { rerender, getByTestId } = render(<Harness ids={['a', 'b', 'c']} />);
    const strip = getByTestId('strip');
    rerender(<Harness ids={['a', 'b', 'c']} mode="half" />);
    expect(strip.style.gridTemplateColumns).toBe('600px 600px 600px');
    rerender(<Harness ids={['a', 'b', 'c']} mode="half" widths={[520, undefined, undefined]} />);
    expect(strip.style.gridTemplateColumns).toBe('520px 600px 600px');
    rerender(<Harness ids={['a', 'b', 'c']} mode="half" zoomedId="b" />);
    expect(strip.style.gridTemplateColumns).toBe('1200px');
    expect(animate).not.toHaveBeenCalled();
  });

  it('measures the docked Michi panel’s room in the commit it opens or closes, so one pane has its width in that frame', () => {
    const { getByTestId } = render(<Harness ids={['a']} />);
    const strip = getByTestId('strip');
    const panel = document.createElement('aside');
    panel.setAttribute('data-companion-panel', '');
    panel.setAttribute('data-layout', 'docked');
    panel.getBoundingClientRect = () => ({ width: 400 }) as DOMRect;
    // The panel mounts beside the strip, which is 400px narrower from that commit on.
    act(() => {
      strip.closest('.terminal-shell')!.append(panel);
      stripWidth = 800;
      window.dispatchEvent(new Event(PANE_DOCK_EVENT));
    });
    expect(strip.style.gridTemplateColumns).toBe('800px');
    act(() => {
      panel.remove();
      stripWidth = 1200;
      window.dispatchEvent(new Event(PANE_DOCK_EVENT));
    });
    expect(strip.style.gridTemplateColumns).toBe('1200px');
    expect(animate).not.toHaveBeenCalled();
  });

  it('keeps two panes at their widths beside the docked panel, where the strip scrolls', () => {
    const { getByTestId } = render(<Harness ids={['a', 'b']} />);
    const strip = getByTestId('strip');
    expect(strip.dataset.overflow).toBe('false');
    const panel = document.createElement('aside');
    panel.setAttribute('data-companion-panel', '');
    panel.setAttribute('data-layout', 'docked');
    panel.getBoundingClientRect = () => ({ width: 400 }) as DOMRect;
    act(() => {
      strip.closest('.terminal-shell')!.append(panel);
      stripWidth = 800;
      window.dispatchEvent(new Event(PANE_DOCK_EVENT));
    });
    // Sized against the strip with the panel's room given back, they overflow the narrower strip.
    expect(strip.style.gridTemplateColumns).toBe('600px 600px');
    expect(strip.dataset.overflow).toBe('true');
    expect(animate).not.toHaveBeenCalled();
  });
});
