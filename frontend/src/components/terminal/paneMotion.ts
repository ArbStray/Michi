import { DUR, EASE, cssBezier } from '../../motion/tokens';

/**
 * Opening or closing a pane lands the strip's layout in one frame (owner,
 * 2026-12-08): no track or caption slides, resizes or fades. Two things
 * still take time: a new pane's content fades in (paneEntrance) and the
 * strip scrolls to a pane that has just opened (PANE_REVEAL_MS).
 */
export const PANE_EASE = cssBezier(EASE.drawer);

/** The strip's scroll to a pane that has just opened, or to the focused pane beside the docked Michi panel as it opens. */
export const PANE_REVEAL_MS = DUR.move * 1000;

/**
 * Sent on window in the commit the docked Michi panel takes or gives back
 * its room: each pane strip measures its new width at once, so the first
 * painted frame already has the panes at their new widths.
 */
export const PANE_DOCK_EVENT = 'michi:pane-dock';

/** The docked Michi panel, which is in the row for as long as it holds its room. */
const DOCKED_PANEL = '[data-companion-panel][data-layout="docked"]';

/** The room the docked Michi panel takes from the pane strips in `shell`, 0 when none. */
export function dockedPanelRoom(shell: ParentNode | null | undefined): number {
  return shell?.querySelector<HTMLElement>(DOCKED_PANEL)?.getBoundingClientRect().width ?? 0;
}

// Panes made by the action that is opening the Dashboard (Home's first send).
// The Dashboard's next mount plays their entrance once and clears the list;
// every other pane on screen at mount renders settled (TR-20).
const madeForEntrance = new Set<string>();
export function markPaneEntrance(id: string): void { madeForEntrance.add(id); }
export function pendingPaneEntrances(): ReadonlySet<string> { return new Set(madeForEntrance); }
export function clearPaneEntrances(): void { madeForEntrance.clear(); }

/**
 * How a new pane's content arrives inside its entry surface: it fades in
 * over 120ms and does not move. Only the content fades. The pane's wrapper,
 * with its background and its caption, is there whole in the first frame, so
 * nothing behind the pane ever shows through. Reduced motion keeps this fade.
 */
export function paneEntrance(): { frames: Keyframe[]; duration: number; easing: string } {
  return {
    frames: [{ opacity: 0 }, { opacity: 1 }],
    duration: DUR.brief * 1000,
    easing: cssBezier(EASE.out),
  };
}
