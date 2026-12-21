import { useLayoutEffect, type RefObject } from 'react';

/**
 * The top bar's right cluster states nothing of the pane caption it lies
 * over (owner 2026-12-08): a pane's state belongs in its own caption, so the
 * rightmost caption's content ends before the cluster (captionClusterInset)
 * and its badge is never under the icons; its title gives way first. The
 * cluster has no cell or rule of its own. Beneath it the caption fills run
 * on, so as the strip rests the icons lie on the rightmost pane's colour,
 * sunk with it when it is unfocused; when the strip is scrolled sideways a
 * gap between two panes can stop beneath them (owner 2026-12-21, replacing
 * the 2026-12-08 fade of the fills into the top bar's own surface).
 *
 * A caption is two cells in two strips that move together (Topbar.tsx): its
 * fill (its pane's colour and focus recede) and, over it, its title. Which
 * title lies beneath the cluster changes with scroll, so no painted cover
 * can hide it; the titles' strip lies in a layer that does not scroll, and
 * the layer carries a mask instead, opaque up to CAPTION_FADE before the
 * cluster and clear from the cluster's left edge on. The mask stays put
 * while the strip scrolls beneath it on the compositor.
 *
 * Nothing here filters, or reads the page behind it. On macOS Chromium draws
 * a window as separate CoreAnimation layers only while nothing on it has a
 * backdrop-filter or a reference (SVG `url()`) filter; one such element puts
 * the whole window into a single surface, and under window glass that surface
 * flickered while a pane streamed and painted late while scrolling. Until
 * 2026-11-17 the cluster had a backdrop filter, then the strip an SVG filter;
 * a mask keeps the layers. docs/validation/2026-11-18-caption-title-layer.md
 */
export const CAPTION_FADE = 16;

/**
 * Where the titles' fade begins, in px from the left edge of the titles'
 * layer, for a cluster whose left edge is at `clusterLeft`; null when the
 * cluster lies beyond the layer (a docked panel) and nothing needs fading.
 */
export function captionFadeStart(layer: { left: number; width: number }, clusterLeft: number): number | null {
  if (clusterLeft >= layer.left + layer.width) return null;
  return Math.max(0, Math.round(clusterLeft - CAPTION_FADE - layer.left));
}

/**
 * How much of the rightmost caption the cluster takes, in px: its content
 * then ends where the titles' fade begins. Measured at the end of the
 * captions' scroll, where that caption meets the strip's end: `right` is its
 * unscrolled right edge in the layer, `end` where the strip's content ends
 * in the layer, `fadeStart` captionFadeStart's.
 */
export function captionClusterInset(cell: { right: number; width: number }, end: number, fadeStart: number): number {
  return Math.round(Math.min(cell.width, Math.max(0, Math.min(cell.right, end) - fadeStart)));
}

const CAPTION_CELL = ':scope > [data-pane-caption-id]:not([aria-hidden="true"])';

/**
 * Places the mask of the titles' layer (`[data-caption-titles]`, index.css)
 * where the right cluster begins, in the layer's coordinates, and the
 * rightmost caption's inset.
 * Measured when the layer, the cluster, the top bar or a caption cell
 * resizes, and when the captions change; scrolling moves none of them. The
 * cluster is pinned to the top bar's right edge, so it moves with the bar's
 * width (the window's) or its own. The layer's left edge moves with the
 * sidebar, which changes the layer's width too; a dock that changed by the
 * same amount in the same frame would hide that, and nothing does so today.
 * The mask's properties are registered as not inherited, so the titles
 * inside are not restyled.
 */
export function useCaptionFade(layerRef: RefObject<HTMLElement | null>, enabled: boolean): void {
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const bar = layer?.closest<HTMLElement>('.terminal-topbar');
    const cluster = bar?.querySelector<HTMLElement>('.terminal-topbar-right');
    if (!enabled || !layer || !bar || !cluster) return undefined;
    const strip = layer.querySelector<HTMLElement>('[data-pane-captions]');
    let inset: HTMLElement | null = null;
    const setInset = (cell: HTMLElement | null, px = 0) => {
      if (inset && inset !== cell) inset.style.removeProperty('--caption-cluster-inset');
      inset = cell;
      cell?.style.setProperty('--caption-cluster-inset', `${px}px`);
    };
    const clear = () => {
      layer.removeAttribute('data-caption-fade');
      layer.style.removeProperty('--caption-fade-start');
      layer.style.removeProperty('--caption-fade-end');
      setInset(null);
    };
    let placed: number | null | undefined;
    const place = () => {
      const box = layer.getBoundingClientRect();
      const start = captionFadeStart(box, cluster.getBoundingClientRect().left);
      if (start !== placed) {
        placed = start;
        if (start === null) {
          clear();
          return;
        }
        layer.style.setProperty('--caption-fade-start', `${start}px`);
        layer.style.setProperty('--caption-fade-end', `${start + CAPTION_FADE}px`);
        layer.setAttribute('data-caption-fade', '');
      }
      if (start === null || !strip) return;
      // Layout offsets, not rects: the strip's scroll transform must not count.
      let last: HTMLElement | null = null;
      let right = -Infinity;
      for (const cell of strip.querySelectorAll<HTMLElement>(CAPTION_CELL)) {
        const edge = strip.offsetLeft + cell.offsetLeft + cell.offsetWidth;
        if (edge > right) { right = edge; last = cell; }
      }
      if (!last) return setInset(null);
      const end = strip.offsetLeft + strip.clientWidth - (parseFloat(getComputedStyle(strip).paddingRight) || 0);
      setInset(last, captionClusterInset({ right, width: last.offsetWidth }, end, start));
    };
    place();
    const observer = new ResizeObserver(place);
    const watchCells = () => {
      for (const cell of strip?.querySelectorAll<HTMLElement>(':scope > [data-pane-caption-id]') ?? []) {
        // Border box: the inset changes the cell's padding, which must not measure again.
        observer.observe(cell, { box: 'border-box' });
      }
    };
    observer.observe(layer);
    observer.observe(cluster);
    observer.observe(bar);
    watchCells();
    const mutations = new MutationObserver(() => { watchCells(); place(); });
    // Added, removed or reordered panes; a zoom or an exit resizes the cells.
    if (strip) mutations.observe(strip, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      clear();
    };
  }, [layerRef, enabled]);
}
