import { useCallback } from 'react';
import { useChatActions, useChatPanes } from './chatStore';
import type { PaneItem } from './paneItems';
import { recordUndoGroup } from './undoStack';

/**
 * What Close Others closes for `keepId`: every other pane in the tree's slot
 * except browser items, in either mode. The browser dock has its own Close
 * Others for those, and a page lost by accident cannot be reopened.
 */
function closeOthersTargets(
  keepId: string,
  { openPanes, tabPanes, paneItems = {} }: { openPanes: string[]; tabPanes?: string[]; paneItems?: Record<string, PaneItem> },
  excluded?: ReadonlySet<string>,
): string[] {
  // Single-page mode shows one page of the slot; its tabs are the rest.
  return (tabPanes ?? openPanes).filter((id) => id !== keepId && paneItems[id]?.kind !== 'browser' && !excluded?.has(id));
}

/** Close Others for a caption, tab or phone menu. The phone excludes its tree branches. */
export function useCloseOtherPanes(excluded?: ReadonlySet<string>): { closeOtherPanes: (keepId: string) => void; canCloseOtherPanes: (keepId: string) => boolean } {
  const panes = useChatPanes();
  const { closePane, focusPane } = useChatActions();
  const closeOtherPanes = useCallback((keepId: string) => {
    // One ⌘Z reopens them all.
    recordUndoGroup(() => { for (const id of closeOthersTargets(keepId, panes, excluded)) closePane(id); }, (n) => `Closed ${n} panes`);
    // Left alone, it fills the strip (resolvePaneLayout) and keeps its width for the next pane.
    focusPane(keepId);
  }, [panes, excluded, closePane, focusPane]);
  const canCloseOtherPanes = useCallback((keepId: string) => closeOthersTargets(keepId, panes, excluded).length > 0, [panes, excluded]);
  return { closeOtherPanes, canCloseOtherPanes };
}
