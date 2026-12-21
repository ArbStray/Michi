import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from './chatTypes';
import type { TreeNode } from './tree';
import { innerBranchState, orderSidebarChildren, sidebarChildPreview, type BranchFacts } from './sidebarBranches';

const branch = (nodeId: string, children: TreeNode[] = []): TreeNode => ({ nodeId, children, depth: 1 });
const node = (nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId, projectId: 'p', chatId: null, kind: 'chat', status: 'idle', title: nodeId,
  messages: [], followUps: [], ...extra,
});
const facts = (nodes: Record<string, ChatNodeState>, questions = new Set<string>()): BranchFacts => ({
  nodes, questions, focusedNodeId: null,
  getOpenState: (id) => nodes[id]?.status === 'streaming' ? 'streaming' : 'none',
});

describe('sidebar child preview', () => {
  it('does not let a hidden Bot branch light the inner-state dot', () => {
    const nodes = { bot: node('bot', { botId: 'b1', completionSeq: 2, seenCompletionSeq: 1 }) };
    expect(innerBranchState([branch('bot')], facts(nodes))).toBe('none');
  });

  it('orders waiting, running, unread, then most recent, before taking four', () => {
    const nodes = {
      old: node('old', { lastAssistantAt: 1, viewedAt: 1 }),
      recent: node('recent', { lastAssistantAt: 100, viewedAt: 100 }),
      unread: node('unread', { completionSeq: 2, seenCompletionSeq: 1 }),
      running: node('running', { status: 'streaming' }),
      waiting: node('waiting', { pendingPermission: { requestId: 'q' } as unknown as ChatNodeState['pendingPermission'] }),
      question: node('question'),
    };
    const ordered = orderSidebarChildren(Object.keys(nodes).map((id) => branch(id)), facts(nodes, new Set(['question'])));
    expect(ordered.map((b) => b.nodeId)).toEqual(['waiting', 'question', 'running', 'unread', 'recent', 'old']);
    expect(sidebarChildPreview(ordered, false).map((b) => b.nodeId)).toEqual(['waiting', 'question', 'running', 'unread']);
    expect(sidebarChildPreview(ordered, true)).toBe(ordered);
  });

  it('ranks a branch by hidden work and retains edge order on equal recency', () => {
    const children = [branch('a'), branch('b'), branch('c', [branch('waiting')])];
    expect(orderSidebarChildren(children, facts({
      a: node('a'), b: node('b'), c: node('c'), waiting: node('waiting'),
    }, new Set(['waiting']))).map((b) => b.nodeId)).toEqual(['c', 'a', 'b']);
    expect(sidebarChildPreview(children, false)).toHaveLength(3);
  });
});

describe('inner branch state', () => {
  it('uses waiting > running > unread and leaves a parent’s own state to its rail', () => {
    const nodes = {
      parent: node('parent', { pendingUserInput: { questions: [] } as unknown as ChatNodeState['pendingUserInput'] }),
      unread: node('unread', { completionSeq: 2, seenCompletionSeq: 1 }),
      running: node('running', { status: 'streaming' }),
      waiting: node('waiting'),
    };
    const input = facts(nodes, new Set(['waiting']));
    expect(innerBranchState([], input)).toBe('none');
    expect(innerBranchState([branch('unread')], input)).toBe('unread');
    expect(innerBranchState([branch('unread'), branch('running')], input)).toBe('running');
    expect(innerBranchState([branch('running', [branch('waiting')])], input)).toBe('waiting');
  });

  it('ignores deleted/hidden subtrees, missing nodes and resolved questions', () => {
    const nodes = {
      deleted: node('deleted', { deletedAt: 1 }), hidden: node('hidden', { pageId: 'page' }),
      waiting: node('waiting'), resolved: node('resolved', {
        pendingUserInput: { resolved: true, questions: [] } as unknown as ChatNodeState['pendingUserInput'],
      }),
    };
    expect(innerBranchState([
      branch('deleted', [branch('waiting')]), branch('hidden', [branch('waiting')]),
      branch('missing'), branch('resolved'),
    ], facts(nodes, new Set(['waiting'])))).toBe('none');
  });
});
