import type { ChatNodeState, Project } from '../chatTypes';
import { isSidebarListedThread, isSidebarConversationNode } from '../conversationVisibility';
import { isSystemWorkspace } from '../assistant/systemWorkspace';
import { buildBranchChildrenOf } from '../tree';
import { nodeAwaiting } from '../spaceConversations/liveStatus';
import type { CompanionSnapshot } from '../../services/api/companion';
import { companionWaitingItems } from '../companion/companionToday';

/** Home's work strip (Q44): what Michi is doing, what waits for the user, what it finished today. */
export interface HomeWorkCounts {
  working: number;
  waiting: number;
  doneToday: number;
}

/** Counts listed conversations, including their branches, from their live completion facts. */
export function homeConversationCounts(projects: readonly Project[], nodes: Readonly<Record<string, ChatNodeState>>, now: number, waitingNodes: ReadonlySet<string>) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const today = day.getTime();
  let running = 0;
  let doneToday = 0;
  for (const project of projects) {
    if (project.deletedAt || project.archivedAt || isSystemWorkspace(project)) continue;
    let children: ReturnType<typeof buildBranchChildrenOf> | null = null;
    for (const tree of project.trees) {
      const root = nodes[tree.rootNodeId];
      if (!isSidebarListedThread(tree, root) || root?.temporary) continue;
      let active = false;
      let waiting = false;
      let completedAt = 0;
      const seen = new Set<string>();
      const stack = [tree.rootNodeId];
      while (stack.length) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const node = nodes[id];
        if (!node || node.deletedAt) continue;
        if (isSidebarConversationNode(node)) {
          active ||= node.status === 'streaming';
          waiting ||= !!nodeAwaiting(node) || waitingNodes.has(id);
          completedAt = Math.max(completedAt, node.lastCompletedAt ?? 0);
        }
        children ??= buildBranchChildrenOf(project.edges);
        stack.push(...(children.get(id) ?? []));
      }
      if (active) running += 1;
      else if (!waiting && completedAt >= today && completedAt <= now) doneToday += 1;
    }
  }
  return { running, doneToday };
}

/** The same waiting items as Today; running and finished counts come from conversations. */
export function homeWorkCounts(snapshot: Pick<CompanionSnapshot, 'delegations' | 'counts' | 'items'>, now: number, conversations: { running: number; doneToday: number }): HomeWorkCounts {
  return {
    working: conversations.running,
    waiting: companionWaitingItems(snapshot.items, now).length,
    doneToday: conversations.doneToday,
  };
}
