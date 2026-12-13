import { useLayoutEffect, type RefObject } from 'react';

/**
 * The top bar's right cluster states nothing of the pane caption it lies
 * over (owner 2026-12-08): a pane's state belongs in its own caption, so the
 * rightmost caption's content ends before the cluster (captionClusterInset)
 * and its badge is never under the icons; its title gives way first. Beneath
 * the icons lies the top bar's own surface, with no cell or rule of its own:
 * the caption fills fade out into it over CAPTION_FILL_FADE (owner
 * 2026-12-08, revised twice: a cell with a rule read as a block stuck on the
 * corner, and fills running on beneath the icons put a pane boundary and its
 * rule through them whenever the scroll stopped there).
 *
 * A caption is two cells in two strips that move together (Topbar.tsx): its
 * fill (background, focus recede, rule) and, over it, its title. Which cell
 * lies beneath the cluster changes with scroll, the fill sinks with pane
 * focus, and in the docked layout it is see-through, so no painted cover can
 * match it; each strip lies in a layer that does not scroll, and the layer
 * carries a mask instead. The titles' mask is opaque up to CAPTION_FADE
 * before the cluster, the fills' up to CAPTION_FILL_FADE before it, and both
 * are clear from the cluster's left edge on. The masks stay put while the
 * strips scroll beneath them on the compositor.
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

/** How far before the cluster the caption fills begin to give way to the top bar's surface, in px (owner 2026-12-08). */
export const CAPTION_FILL_FADE = 96;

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
 * Places the masks of the titles' and the fills' layers
 * (`[data-caption-titles]`, `[data-caption-fills-layer]`, index.css) where
 * the right cluster begins, in the titles' layer's coordinates (the two
 * layers share one box), and the rightmost caption's inset.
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
    const fills = layer.parentElement?.querySelector<HTMLElement>(':scope > [data-caption-fills-layer]') ?? null;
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
      fills?.removeAttribute('data-caption-fill-fade');
      fills?.style.removeProperty('--caption-fill-fade-start');
      fills?.style.removeProperty('--caption-fill-fade-end');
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
        const clusterEdge = start + CAPTION_FADE;
        fills?.style.setProperty('--caption-fill-fade-start', `${Math.max(0, clusterEdge - CAPTION_FILL_FADE)}px`);
        fills?.style.setProperty('--caption-fill-fade-end', `${clusterEdge}px`);
        fills?.setAttribute('data-caption-fill-fade', '');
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
