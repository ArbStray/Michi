import { useSyncExternalStore } from 'react';

let dashboardVisible = false;
let dashboardUncovered = false;
let pageUncovered = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = () => { for (const listener of listeners) listener(); };
const getSnapshot = () => dashboardVisible;
const getUncovered = () => dashboardUncovered;
const getPageUncovered = () => pageUncovered;

export function setPanePresenceDashboardVisible(visible: boolean): void {
  if (dashboardVisible === visible) return;
  dashboardVisible = visible;
  notify();
}

export function usePanePresenceDashboardVisible(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The same flag read outside React: this window shows the Dashboard page. */
export const isPanePresenceDashboardVisible = getSnapshot;

/**
 * The Dashboard page is up and no layer TerminalShell owns lies over it: no
 * shell dialog (Settings, palette, artifacts, background work, new workspace,
 * remote sign-in or recovery) and, in the phone layout, neither the Michi
 * panel nor the drawer. Modals opened elsewhere are not tracked here;
 * isPaneSeenInWindow asks for those separately.
 */
export function setDashboardUncovered(uncovered: boolean): void {
  if (dashboardUncovered === uncovered) return;
  dashboardUncovered = uncovered;
  notify();
}

export function useDashboardUncovered(): boolean {
  return useSyncExternalStore(subscribe, getUncovered, getUncovered);
}

/** The same flag read outside React. */
export const isDashboardUncovered = getUncovered;

/**
 * No layer TerminalShell owns lies over the page that is up, whichever it
 * is: the same layers as setDashboardUncovered. What Bot mode shows counts
 * as seen only under it (isNodeSeenInWindow); Bot mode is mounted only while
 * the Bots area is that page.
 */
export function setPageUncovered(uncovered: boolean): void {
  if (pageUncovered === uncovered) return;
  pageUncovered = uncovered;
  notify();
}

export function usePageUncovered(): boolean {
  return useSyncExternalStore(subscribe, getPageUncovered, getPageUncovered);
}

/** The same flag read outside React. */
export const isPageUncovered = getPageUncovered;
