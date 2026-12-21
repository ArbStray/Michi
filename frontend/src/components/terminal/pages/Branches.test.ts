import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from '../../../state/chatTypes';
import { buildBranchDirectoryRows, buildBranchDocumentRows, fallbackBranchOverview } from './Branches';

function node(nodeId: string, extras: Partial<ChatNodeState> = {}): ChatNodeState {
  return {
    nodeId,
    kind: 'chat',
    chatId: null,
    projectId: 'p1',
    messages: [],
    followUps: [],
    status: 'idle',
    ...extras,
  };
}

describe('buildBranchDocumentRows', () => {

  it('skips deleted and digest nodes', () => {
    const nodes = {
      root: node('root'),
      deleted: node('deleted', { deletedAt: 123 }),
      digest: node('digest', { kind: 'digest' }),
    };
    const rows = buildBranchDocumentRows('root', [
      { source: 'root', target: 'deleted', kind: 'branch' },
      { source: 'root', target: 'digest', kind: 'branch' },
    ], nodes);
    expect(rows.map((row) => row.nodeId)).toEqual(['root']);
  });

  it('skips what no list shows, a blank branch among them', () => {
    const nodes = {
      root: node('root'),
      blank: node('blank', { parentNodeId: 'root' }),
      said: node('said', { parentNodeId: 'root', messages: [{ id: 'u1', role: 'user', text: 'hi', toolCalls: [] }] }),
    };
    const rows = buildBranchDocumentRows('root', [
      { source: 'root', target: 'blank', kind: 'branch' },
      { source: 'root', target: 'said', kind: 'branch' },
    ], nodes);
    expect(rows.map((row) => row.nodeId)).toEqual(['root', 'said']);
  });

  it('skips a Bot’s conversations: they show in Bot mode (owner 2026-12-18)', () => {
    const nodes = {
      root: node('root', { botId: 'bot-1' }),
      branch: node('branch', { parentNodeId: 'root', botId: 'bot-1', title: 'Only the phone' }),
    };
    const edges = [{ source: 'root', target: 'branch', kind: 'branch' as const }];
    expect(buildBranchDocumentRows('root', edges, nodes)).toEqual([]);
    // The same thread, a person's.
    const mine = { root: { ...nodes.root, botId: null }, branch: { ...nodes.branch, botId: null } };
    expect(buildBranchDocumentRows('root', edges, mine).map((row) => row.nodeId)).toEqual(['root', 'branch']);
  });

  it('derives the directory parentage from the same Markdown document order', () => {
    const documentRows = [
      { nodeId: 'root', depth: 0, title: 'Root', overview: null, entries: [], generated: false, streaming: false },
      { nodeId: 'a', depth: 1, title: 'A', overview: null, entries: [], generated: false, streaming: false },
      { nodeId: 'aa', depth: 2, title: 'AA', overview: null, entries: [], generated: false, streaming: true },
      { nodeId: 'b', depth: 1, title: 'B', overview: null, entries: [], generated: false, streaming: false },
    ];

    expect(buildBranchDirectoryRows(documentRows)).toMatchObject([
      { nodeId: 'root', hasChildren: true },
      { nodeId: 'a', parentNodeId: 'root', hasChildren: true },
      { nodeId: 'aa', parentNodeId: 'a', hasChildren: false, streaming: true },
      { nodeId: 'b', parentNodeId: 'root', hasChildren: false },
    ]);
  });
});

describe('fallbackBranchOverview', () => {
  it('uses the first useful paragraph of the latest assistant answer', () => {
    const overview = fallbackBranchOverview(node('n1', {
      messages: [{
        id: 'a1',
        role: 'assistant',
        text: '[TITLE: T]\n\n#### Result\n\nRotating tokens are the current favorite.\n\nMore detail.',
        toolCalls: [],
      }],
    }));
    expect(overview).toBe('Rotating tokens are the current favorite.');
  });

  it('falls back to the opening user prompt for an unanswered branch', () => {
    const overview = fallbackBranchOverview(node('n1', {
      messages: [{ id: 'u1', role: 'user', text: '/branch Compare the storage models', toolCalls: [] }],
    }));
    expect(overview).toBe('Compare the storage models');
  });
});
