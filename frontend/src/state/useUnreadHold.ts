import { useEffect, useMemo, useRef } from 'react';
import type { ChatNodeState, Project } from './chatTypes';
import { isSidebarListedThread } from './conversationVisibility';
import { subtreeOpenState, treeHasUnread } from './sidebarSelectors';
import { findTreeIdForNode } from './tree';

interface Committed {
  nodes: Record<string, ChatNodeState>;
  focusedNodeId: string | null;
  focusedTreeId: string | null;
  heldTreeId: string | null;
}

/**
 * Recent keeps an opened unread thread in place until another thread opens
 * or it starts a turn. Owned by ChatProvider, so closing the phone drawer
 * cannot forget it. Read the previous commit's facts: focusing a conversation
 * marks it seen in that same update.
 */
export function useUnreadHold(
  projects: readonly Project[],
  nodes: Record<string, ChatNodeState>,
  focusedNodeId: string | null,
): string | null {
  const committedRef = useRef<Committed | null>(null);
  const previous = committedRef.current;
  const projectId = focusedNodeId === null ? undefined : nodes[focusedNodeId]?.projectId;
  const project = useMemo(() => projects.find((candidate) => candidate.id === projectId), [projects, projectId]);
  const focusedTreeId = useMemo(
    () => project && focusedNodeId !== null ? findTreeIdForNode(focusedNodeId, project) : null,
    [project, focusedNodeId],
  );
  let heldTreeId = previous?.heldTreeId ?? null;
  if (previous && project && focusedTreeId !== null && focusedTreeId !== previous.focusedTreeId) {
    const tree = project.trees.find((candidate) => candidate.id === focusedTreeId)!;
    const wasUnread = treeHasUnread(tree, project.edges, previous.nodes, previous.focusedNodeId);
    heldTreeId = heldTreeId === focusedTreeId || wasUnread ? focusedTreeId : null;
  }
  if (heldTreeId !== null) {
    const owner = projects.find((candidate) => candidate.trees.some((tree) => tree.id === heldTreeId));
    const held = owner?.trees.find((tree) => tree.id === heldTreeId);
    if (!owner || !held || owner.deletedAt || owner.archivedAt || !isSidebarListedThread(held, nodes[held.rootNodeId])
      || subtreeOpenState(
        held.rootNodeId,
        owner.edges,
        (id) => !nodes[id]?.deletedAt,
        (id) => nodes[id]?.status === 'streaming' ? 'streaming' : 'none',
      ) === 'streaming') heldTreeId = null;
  }
  useEffect(() => {
    committedRef.current = { nodes, focusedNodeId, focusedTreeId, heldTreeId };
  });
  return heldTreeId;
}
