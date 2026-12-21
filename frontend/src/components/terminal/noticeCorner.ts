import { useLayoutEffect, type RefObject } from 'react';

/** How far from the window's right edge the notice corner sits (index.css reads it on .shell-notices). */
const INSET = '--shell-notices-inset';

/**
 * While `on`, the shell's notice corner (ShellNotices) sits left of `panel`:
 * a panel docked at the right of the page, under the topbar's right end,
 * whose head and list the corner would otherwise lie over and take the
 * clicks of. Publishes how far the panel's left edge is from the window's
 * right edge, as ShellNotices publishes the stack's height, and again
 * whenever the panel or the page around it changes size. A phone has no room
 * beside the page: mobile.css keeps the corner at the edge there.
 */
export function useNoticeCornerBeside(panel: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const element = panel.current;
    if (!on || !element) return undefined;
    const root = document.documentElement;
    const publish = () => {
      const inset = Math.ceil(root.clientWidth - element.getBoundingClientRect().left);
      if (inset > 0) root.style.setProperty(INSET, `${inset}px`);
      else root.style.removeProperty(INSET);
    };
    publish();
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    sizes?.observe(element);
    // The page narrows or widens around it (the window, the sidebar, a panel docked beside the page).
    if (element.parentElement) sizes?.observe(element.parentElement);
    return () => {
      sizes?.disconnect();
      root.style.removeProperty(INSET);
    };
  }, [panel, on]);
}
