import { useCallback, useRef, type MutableRefObject } from 'react';
import { prewarmSession } from '../services/api/sessions';
import type { ChatNodeState } from './chatTypes';

/**
 * All panes share this gate through ChatProvider, including phone and remote
 * panes. Composers call it on every key: it reads the one node, as reading the
 * store's map puts the held draft into a copy of all of them (heldNodeWrites.ts).
 */
export function useSessionPrewarm(
  readNode: (nodeId: string) => ChatNodeState | undefined,
  boundSessions: MutableRefObject<Set<string>>,
  boundAt: MutableRefObject<Map<string, number>>,
): (nodeId: string) => void {
  const attempts = useRef(new Map<string, number>());
  return useCallback((nodeId: string) => {
    const node = readNode(nodeId);
    if (!node || !node.chatId || node.status === 'streaming' || node.deletedAt) return;
    const now = Date.now();
    // The history binding outlives the process: the backend releases idle
    // sessions after an hour, and a feed reconnect invalidates boundAt.
    const lastBound = boundAt.current.get(nodeId);
    if (boundSessions.current.has(nodeId) && lastBound !== undefined && now - lastBound < 60 * 60_000) return;
    for (const [id, at] of attempts.current) {
      if (now - at >= 30_000) attempts.current.delete(id);
    }
    if (attempts.current.has(nodeId)) return;
    attempts.current.set(nodeId, now);
    void prewarmSession(nodeId, node.projectId).catch(() => {});
  }, [readNode, boundSessions, boundAt]);
}
