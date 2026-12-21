import type { ChatNodeState } from './chatTypes';
import type { TreeNode } from './tree';
import { isSidebarConversationNode } from './conversationVisibility';
import { isNodeUnread, nodeAttention, type OpenState } from './sidebarSelectors';

export type InnerBranchState = 'none' | 'unread' | 'running' | 'waiting';
const RANK: Record<InnerBranchState, number> = { none: 0, unread: 1, running: 2, waiting: 3 };
export const SIDEBAR_CHILD_LIMIT = 4;

export interface BranchFacts {
  nodes: Readonly<Record<string, ChatNodeState | undefined>>;
  focusedNodeId: string | null;
  questions: ReadonlySet<string>;
  getOpenState: (nodeId: string) => OpenState;
}

/** The strongest state inside these branches, excluding deleted/hidden subtrees. */
export function innerBranchState(children: readonly TreeNode[], facts: BranchFacts): InnerBranchState {
  let best: InnerBranchState = 'none';
  const stack = [...children];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const branch = stack.pop()!;
    if (seen.has(branch.nodeId)) continue;
    seen.add(branch.nodeId);
    const node = facts.nodes[branch.nodeId];
    if (!node || node.deletedAt || !isSidebarConversationNode(node)) continue;
    const state: InnerBranchState = nodeAttention(branch.nodeId, node, facts.focusedNodeId, Date.now(), facts.questions) === 'waiting'
      ? 'waiting'
      : facts.getOpenState(branch.nodeId) === 'streaming' ? 'running'
      : isNodeUnread(node, facts.focusedNodeId) ? 'unread' : 'none';
    if (RANK[state] > RANK[best]) best = state;
    if (best === 'waiting') return best;
    stack.push(...branch.children);
  }
  return best;
}

/** State outranks recency; ties retain the existing order (including pins). */
export function orderSidebarChildren(children: readonly TreeNode[], facts: BranchFacts): TreeNode[] {
  return children.map((branch) => {
    const node = facts.nodes[branch.nodeId];
    return {
      branch,
      rank: RANK[innerBranchState([branch], facts)],
      at: node?.lastAssistantAt ?? node?.messages?.[node.messages.length - 1]?.createdAt ?? 0,
    };
  }).sort((a, b) => b.rank - a.rank || b.at - a.at).map(({ branch }) => branch);
}

export function sidebarChildPreview(children: readonly TreeNode[], showAll: boolean): readonly TreeNode[] {
  return showAll ? children : children.slice(0, SIDEBAR_CHILD_LIMIT);
}
