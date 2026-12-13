import { useLayoutEffect, useMemo, useState, type CSSProperties, type RefObject } from 'react';
import { resolvePaneLayout, type PaneWidthMode } from '../../state/paneLayout';
import { dockedPanelRoom, PANE_DOCK_EVENT } from './paneMotion';

interface Options {
  paneIds: readonly string[];
  customWidths: readonly (number | undefined)[];
  mode?: PaneWidthMode;
  defaultPaneWidth: number;
  enabled: boolean;
  /** The zoomed pane fills the strip; the others stay mounted, hidden at their own width. */
  zoomedId?: string | null;
}

/**
 * The tracks of a pane strip (the Dashboard's panes, the top bar's caption
 * titles and fills). Each layout is final in the commit that asks for it:
 * nothing here moves or resizes a track over time (paneMotion.ts).
 */
export function usePaneLayout(ref: RefObject<HTMLDivElement | null>, options: Options) {
  const { paneIds, customWidths, mode = 'adaptive', defaultPaneWidth, enabled, zoomedId = null } = options;
  // room: what the docked Michi panel holds of the strip's width, which two or more panes keep.
  const [geometry, setGeometry] = useState({ width: 0, gap: 0, padding: 0, room: 0 });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const next = {
        width: element.clientWidth,
        gap: parseFloat(style.getPropertyValue('--term-dashboard-gap')) || 0,
        padding: parseFloat(style.getPropertyValue('--term-dashboard-padding')) || 0,
        room: dockedPanelRoom(element.closest('.terminal-shell')),
      };
      setGeometry(current => current.width === next.width && current.gap === next.gap && current.padding === next.padding
        && current.room === next.room ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // In the commit the docked panel mounts or unmounts, so the first painted frame has the panes at their new widths.
    window.addEventListener(PANE_DOCK_EVENT, measure);
    return () => {
      observer.disconnect();
      window.removeEventListener(PANE_DOCK_EVENT, measure);
    };
  }, [enabled, ref]);

  const layout = useMemo(() => {
    const zoomedIndex = zoomedId ? paneIds.indexOf(zoomedId) : -1;
    const base = {
      viewportWidth: geometry.width, sizingWidth: geometry.width + geometry.room, gap: geometry.gap, padding: geometry.padding,
      paneCount: paneIds.length, customWidths, mode, defaultPaneWidth,
    };
    const active = resolvePaneLayout({ ...base, zoomedIndex });
    const zoomed = active.widths.length > 1 && zoomedIndex >= 0;
    // Panes behind a zoom keep the width they had, so their content never reflows.
    const natural = zoomed ? resolvePaneLayout(base).widths : active.widths;
    const zoomHiddenIds = new Set<string>();
    let left = geometry.padding;
    const positions: number[] = [];
    const paneStyles: CSSProperties[] = [];
    const widths = paneIds.map((id, index) => {
      const width = active.widths[index];
      if (zoomed && width === 0) {
        // Out of the grid, under the zoomed pane: still mounted and laid out.
        zoomHiddenIds.add(id);
        positions.push(geometry.padding);
        paneStyles.push({ position: 'absolute', left: geometry.padding, width: natural[index], top: geometry.padding, bottom: geometry.padding, zIndex: 0, pointerEvents: 'none' });
        return 0;
      }
      positions.push(left);
      paneStyles.push({ gridColumn: zoomed ? 1 : index + 1, gridRow: 1, ...(zoomed ? { position: 'relative', zIndex: 1 } : {}) });
      left += width + geometry.gap;
      return width;
    });
    const trackWidths = zoomed ? active.widths.filter(width => width > 0) : active.widths;
    const contentWidth = trackWidths.reduce((sum, width) => sum + width, 0)
      + Math.max(0, trackWidths.length - 1) * geometry.gap;
    const edgePaneId = paneIds[active.edgeIndex] ?? null;
    return { ...active, widths, positions, paneStyles, contentWidth, zoomed, zoomHiddenIds, edgePaneId };
  }, [geometry, paneIds, customWidths, mode, defaultPaneWidth, zoomedId]);

  return { ...layout, ready: geometry.width > 0, padding: geometry.padding, gap: geometry.gap, room: geometry.room };
}
