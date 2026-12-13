export type PaneWidthMode = 'fixed' | 'half' | 'adaptive';

/** Neither pane of a two-pane split is narrower than this. */
export const SPLIT_PANE_MIN = 280;

export function normalizePaneWidthMode(value: unknown): PaneWidthMode {
  return value === 'fixed' || value === 'adaptive' ? value : 'half';
}

export interface PaneLayoutInput {
  viewportWidth: number;
  paneCount: number;
  defaultPaneWidth: number;
  mode?: PaneWidthMode;
  customWidths?: readonly (number | undefined)[];
  gap?: number;
  padding?: number;
  /** A zoomed pane fills the strip alone; the others get no track. */
  zoomedIndex?: number;
  /**
   * What two or more panes are sized against when it is wider than the strip:
   * the strip with the docked ⌘J panel's room given back. Beside the panel
   * they keep the widths they had (a pane wider than the strip excepted) and
   * the strip scrolls, as niri never resizes the windows a new one opens beside.
   */
  sizingWidth?: number;
}

/** Shared by the body and caption strips; viewportWidth never includes the sidebar. */
export function resolvePaneLayout({
  viewportWidth, paneCount, defaultPaneWidth, mode = 'adaptive',
  customWidths = [], gap = 0, padding = 0, zoomedIndex = -1, sizingWidth = viewportWidth,
}: PaneLayoutInput) {
  const available = Math.max(0, viewportWidth - padding * 2);
  // A lone pane takes the strip as it is: nothing beside it to keep in place.
  const room = paneCount > 1 ? Math.max(available, sizingWidth - padding * 2) : available;
  if (paneCount > 1 && zoomedIndex >= 0 && zoomedIndex < paneCount) {
    return {
      widths: Array.from({ length: paneCount }, (_, i) => (i === zoomedIndex ? available : 0)),
      overflow: false,
      paddingRight: padding,
      gridTemplateColumns: `${available}px`,
      edgeIndex: zoomedIndex,
      splitMax: null,
    };
  }
  const half = Math.max(0, (room - gap) / 2);
  const fixed = Math.min(room, defaultPaneWidth);
  const halves = mode === 'half' || (mode === 'adaptive' && paneCount === 2);
  const defaultWidth = paneCount === 1 ? available : halves ? half : fixed;
  // A lone pane fills the strip: a width it was given beside others (a seam,
  // the Review's ⤢, a drag) waits for the next pane, as the right pane's
  // saved width waits for a third.
  let widths = Array.from({ length: paneCount }, (_, i) => {
    const custom = paneCount > 1 ? customWidths[i] : undefined;
    return typeof custom === 'number' && Number.isFinite(custom) && custom > 0
      ? Math.min(custom, room)
      : defaultWidth;
  });
  // Two panes that start as halves split the strip: the seam is the left
  // pane's width, and the right pane takes the rest, so the pair always fills
  // the strip (a sash between two views, as VS Code's SplitView keeps them).
  const splitRoom = room - gap;
  const split = halves && paneCount === 2 && splitRoom >= SPLIT_PANE_MIN * 2;
  if (split) {
    const left = Math.min(Math.max(widths[0], SPLIT_PANE_MIN), splitRoom - SPLIT_PANE_MIN);
    widths = [left, splitRoom - left];
  }
  // Each pane still shows whole in the strip.
  if (room > available) widths = widths.map(width => Math.min(width, available));
  const contentWidth = widths.reduce((sum, width) => sum + width, 0)
    + Math.max(0, paneCount - 1) * gap;
  const overflow = contentWidth > available + 0.5;
  // The same trailing room lets both strips center their last pane without drifting.
  const paddingRight = padding + (overflow ? Math.max(0, (available - (widths.at(-1) ?? 0)) / 2) : 0);
  // The pane whose right side is the strip's right side: the last, when the
  // panes fill the strip exactly (one pane, two halves), or when it is as wide
  // as the strip and so has no centering room after it. Its edge does not resize.
  const last = widths.length - 1;
  const lastWidth = widths[last] ?? 0;
  const atEdge = lastWidth > 0 && (overflow ? lastWidth : contentWidth) >= available - 0.5;
  return {
    widths,
    overflow,
    paddingRight,
    gridTemplateColumns: widths.length ? widths.map(width => `${width}px`).join(' ') : 'none',
    edgeIndex: atEdge ? last : -1,
    /** In a split, the widest the left pane goes: the seam's limit. */
    splitMax: split ? splitRoom - SPLIT_PANE_MIN : null,
  };
}
