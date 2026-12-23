import type { ChatNodeState } from './chatTypes';
import { isSidebarConversationNode } from './conversationVisibility';

type OverviewNode = Pick<ChatNodeState, 'kind' | 'deletedAt' | 'pageId' | 'maintenanceJobId' | 'scheduledOnlyJobId' | 'branchOverviewEntries'> & Partial<Pick<ChatNodeState, 'botId'>>;
type VisibleNode = NonNullable<Parameters<typeof isSidebarConversationNode>[0]> & Pick<ChatNodeState, 'deletedAt'>;

function* visibleTreeNodes<T extends VisibleNode>(
  rootNodeId: string,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Readonly<Record<string, T | undefined>>,
): Generator<T> {
  const seen = new Set<string>();
  const stack = [rootNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes[id];
    if (!node || node.deletedAt) continue;
    // A Bot's conversation stays out, as everywhere the sidebar lists (owner 2026-12-18).
    if (isSidebarConversationNode(node)) yield node;
    for (const child of childrenOf.get(id) ?? []) stack.push(child);
  }
}

/** Home and the sidebar use the same branch-only walk, including legacy ties. */
export function latestTreeOverview(
  rootNodeId: string,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Readonly<Record<string, OverviewNode | undefined>>,
): string | null {
  let overview: { at: number; text: string } | null = null;
  for (const node of visibleTreeNodes(rootNodeId, childrenOf, nodes)) {
    // Within a branch the last entry wins a tie; across branches the first visited wins.
    const last = (node.branchOverviewEntries ?? []).reduce<{ at: number; text: string } | null>(
      (best, entry) => entry.text.trim() && (!best || entry.at >= best.at) ? entry : best,
      null,
    );
    if (last && (!overview || last.at > overview.at)) overview = last;
  }
  return overview?.text.trim() ?? null;
}

/** The latest turn, including failed turns (which need not have an overview). */
export function latestTreeTurn(
  rootNodeId: string,
  childrenOf: ReadonlyMap<string, readonly string[]>,
  nodes: Readonly<Record<string, ChatNodeState | undefined>>,
): ChatNodeState | undefined {
  let latest: ChatNodeState | undefined;
  let latestAt = -1;
  for (const node of visibleTreeNodes(rootNodeId, childrenOf, nodes)) {
    const at = Math.max(node.lastAssistantAt ?? 0, node.errorCompletedAt ?? 0, node.messages.at(-1)?.createdAt ?? 0);
    if (at > latestAt) {
      latest = node;
      latestAt = at;
    }
  }
  return latest;
}
