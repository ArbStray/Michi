/**
 * Telling every window that a conversation became the person's.
 *
 * A person's message claims a conversation a scheduled run or Michi started
 * (nodes.claimed_at, turnPersistence.core claimByPersonMessage), on the
 * database worker or on this thread. That write records no structure change,
 * so a window would list the conversation with the person's only at its next
 * full read. Around each turn write that can claim (a begin, or a snapshot
 * carrying a steer), this reads the node before and after and records one
 * node change when the claim landed: every window re-reads that workspace
 * (frontend useStructureSync) and Recent moves the conversation at once.
 * Chat turns run untagged (structureEvents.ts), so the window that sent the
 * message hears it too.
 */
import type { DurableTurnSnapshot } from 'michi-shared';
import { getNode } from './dbRepository';
import { recordStructureChange } from './structureEvents';

type TurnWrite<R> = (snapshot: DurableTurnSnapshot) => R;

function unclaimed(nodeId: string): boolean {
  const node = getNode(nodeId);
  return !!node?.origin && node.claimed_at == null;
}

function announceIfClaimed(nodeId: string): void {
  const node = getNode(nodeId);
  if (!node?.origin || node.claimed_at == null) return;
  // 'restored': the conversation joins the person's lists, as Move to workspace records it (scheduledOnly.ts).
  recordStructureChange({
    entity: 'node', op: 'restored', workspaceId: node.workspace_id, nodeId: node.id,
    ...(node.tree_id ? { treeId: node.tree_id } : {}),
  });
}

/** A begin writes the turn's user message: it can claim. */
export const beginCanClaim = (snapshot: DurableTurnSnapshot): boolean => !!snapshot.userMessage;
/** A checkpoint or finalize writes the steers it carries: only those can claim. */
export const steerCanClaim = (snapshot: DurableTurnSnapshot): boolean => (snapshot.steeredMessages?.length ?? 0) > 0;

/** `write`, recording the node change when it claimed the conversation (synchronous or not). */
export function announcingClaims<R>(write: TurnWrite<R>, canClaim: (snapshot: DurableTurnSnapshot) => boolean): TurnWrite<R> {
  return (snapshot) => {
    if (!canClaim(snapshot) || !unclaimed(snapshot.nodeId)) return write(snapshot);
    const result = write(snapshot);
    if (result instanceof Promise) {
      return result.then((value) => {
        announceIfClaimed(snapshot.nodeId);
        return value;
      }) as R;
    }
    announceIfClaimed(snapshot.nodeId);
    return result;
  };
}
