import { useCallback, useRef, type MutableRefObject } from 'react';
import { discardBlankBranches as apiDiscardBlankBranches } from '../services/api';
import { isBlankBranch } from './conversationVisibility';
import type { ChatNodeState } from './chatTypes';

/**
 * Discard a blank branch (isBlankBranch) whose pane closed: nothing was in it,
 * so nothing is kept, in Trash or for ⌘Z. Closes come in bursts (Close other
 * panes), and one workspace mutation runs at a time: they wait here and go
 * together, one mutation per workspace, after the writes ahead of them (their
 * own creation among them) have landed. A send that left the composer keeps it,
 * though nothing is in it yet. The backend discards a branch only if
 * it holds nothing there either (discardBlankBranches); this window then drops
 * what was discarded. Quiet either way: a branch it could not discard stays
 * blank, and no list shows it.
 */
export function useDiscardBlankBranch({ nodesRef, commandsInFlightRef, sendUnderway, runWorkspaceMutation, dropPurgedNodes, prunePaneIds }: {
  nodesRef: MutableRefObject<Record<string, ChatNodeState>>;
  commandsInFlightRef: MutableRefObject<Set<string>>;
  sendUnderway: (nodeId: string) => boolean;
  runWorkspaceMutation: (projectId: string, mutation: () => Promise<void>) => Promise<void>;
  dropPurgedNodes: (ids: ReadonlySet<string>) => void;
  prunePaneIds: (ids: ReadonlySet<string>) => void;
}): (nodeId: string) => void {
  const queuedRef = useRef(new Map<string, Set<string>>());
  const drainingRef = useRef(false);
  const stillBlank = useCallback((id: string) => {
    const node = nodesRef.current[id];
    return isBlankBranch(node) && !node?.deletedAt && !sendUnderway(id);
  }, [nodesRef, sendUnderway]);

  const drain = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      for (const [projectId, ids] of queuedRef.current) {
        queuedRef.current.delete(projectId);
        await runWorkspaceMutation(projectId, async () => {
          // A send or a draft may have reached one while the writes ahead landed.
          const blank = [...ids].filter(stillBlank);
          if (blank.length === 0) return;
          const discarded = new Set(await apiDiscardBlankBranches(projectId, blank));
          dropPurgedNodes(discarded);
          // Reopened meanwhile, it goes as it does from another window's panes.
          prunePaneIds(discarded);
        }).catch(() => {}).finally(() => {
          for (const id of ids) commandsInFlightRef.current.delete(id);
        });
      }
    } finally {
      drainingRef.current = false;
    }
  }, [commandsInFlightRef, dropPurgedNodes, prunePaneIds, runWorkspaceMutation, stillBlank]);

  return useCallback((nodeId: string) => {
    const node = nodesRef.current[nodeId];
    if (!node || !stillBlank(nodeId) || commandsInFlightRef.current.has(nodeId)) return;
    commandsInFlightRef.current.add(nodeId);
    const queued = queuedRef.current.get(node.projectId);
    if (queued) queued.add(nodeId);
    else queuedRef.current.set(node.projectId, new Set([nodeId]));
    // After the rest of this burst has queued.
    void Promise.resolve().then(drain);
  }, [commandsInFlightRef, drain, nodesRef, stillBlank]);
}
