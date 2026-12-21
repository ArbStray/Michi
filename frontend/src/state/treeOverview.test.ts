import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from './chatTypes';
import { buildBranchChildrenOf } from './tree';
import { firstOverviewSentence, latestTreeOverview, latestTreeTurn } from './treeOverview';

const node = (entries: Array<{ at: number; text: string }>, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId: 'n', projectId: 'p', chatId: null, kind: 'chat', status: 'idle',
  title: 'Conversation', messages: [], followUps: [], branchOverviewEntries: entries, ...extra,
});

describe('latestTreeTurn', () => {
  it('lets a newer successful branch supersede an older failed sibling', () => {
    const children = buildBranchChildrenOf([{ source: 'root', target: 'failed' }, { source: 'root', target: 'success' }]);
    const nodes = {
      root: node([]),
      failed: node([], { status: 'error', errorCompletedAt: 10 }),
      success: node([{ at: 20, text: 'Completed.' }], { lastAssistantAt: 20 }),
    };
    expect(latestTreeTurn('root', children, nodes)).toBe(nodes.success);
    nodes.failed.errorCompletedAt = 30;
    expect(latestTreeTurn('root', children, nodes)).toBe(nodes.failed);
  });
});

describe('latestTreeOverview', () => {
  it('leaves a Bot conversation out, as the sidebar does (owner 2026-12-18)', () => {
    const edges = buildBranchChildrenOf([{ source: 'root', target: 'bot' }]);
    expect(latestTreeOverview('root', edges, {
      root: node([{ at: 5, text: 'Root result.' }]),
      bot: node([{ at: 9, text: 'Bot result.' }], { botId: 'b1' }),
    })).toBe('Root result.');
  });

  it('selects the newest nonblank entry across branch descendants, without crossing other edge kinds', () => {
    const edges = buildBranchChildrenOf([
      { source: 'root', target: 'child' }, { source: 'child', target: 'deep' },
      { source: 'root', target: 'linked', kind: 'link' },
      { source: 'root', target: 'merged', kind: 'merge' },
      { source: 'root', target: 'digest', kind: 'digest-source' },
    ]);
    expect(latestTreeOverview('root', edges, {
      root: node([{ at: 5, text: 'Root' }]),
      child: node([{ at: 6, text: 'Child' }, { at: 100, text: '  ' }]),
      deep: node([{ at: 8, text: '  Deep result.  ' }]),
      linked: node([{ at: 99, text: 'Wrong workspace' }]),
      merged: node([{ at: 99, text: 'Merged' }]),
      digest: node([{ at: 99, text: 'Digest' }]),
      unrelated: node([{ at: 100, text: 'Another tree' }]),
    })).toBe('Deep result.');
  });

  it('preserves Home legacy ties: last entry within a node, first visited node across the tree', () => {
    const children = buildBranchChildrenOf([{ source: 'root', target: 'first' }, { source: 'root', target: 'second' }]);
    expect(latestTreeOverview('root', children, {
      root: node([]), first: node([{ at: 0, text: 'First branch' }]),
      second: node([{ at: 0, text: 'Old' }, { at: 0, text: 'Last legacy' }]),
    })).toBe('Last legacy');
    expect(latestTreeOverview('root', children, {
      root: node([{ at: 0, text: 'Root wins equal times' }]),
      first: node([{ at: 0, text: 'First branch' }]),
    })).toBe('Root wins equal times');
  });

  it('skips missing and deleted subtrees, hidden entries, and terminates on cycles', () => {
    const children = buildBranchChildrenOf([
      { source: 'root', target: 'deleted' }, { source: 'deleted', target: 'deep' },
      { source: 'root', target: 'missing' }, { source: 'missing', target: 'deep' },
      { source: 'root', target: 'helper' }, { source: 'helper', target: 'root' },
    ]);
    expect(latestTreeOverview('root', children, {
      root: node([]), deleted: node([{ at: 99, text: 'Deleted' }], { deletedAt: 1 }),
      deep: node([{ at: 100, text: 'Unreachable' }]),
      helper: node([{ at: 101, text: 'Helper' }], { pageId: 'page' }),
    })).toBeNull();
  });
});

describe('firstOverviewSentence', () => {
  it.each([
    ['  Fixed it. More details.', 'Fixed it.'],
    ['检查通过。下一步', '检查通过。'],
    ['检查通过；下一步', '检查通过；'],
    ['Checked; next', 'Checked;'],
    ['First line\nsecond line', 'First line'],
    ['First line\r\nsecond line', 'First line'],
    ['No punctuation', 'No punctuation'],
    ['Edited `treeOverview.ts` for v1.2. Then tests', 'Edited `treeOverview.ts` for v1.2.'],
    ['  ', null],
    [null, null],
  ])('cuts %j to %j without adding an ellipsis', (text, expected) => {
    expect(firstOverviewSentence(text)).toBe(expected);
  });
});
