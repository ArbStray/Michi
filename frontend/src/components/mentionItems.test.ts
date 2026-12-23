import { buildAtMentionItems, PAGE_MENTION_CAP } from './mentionItems';
import type { PageDirectoryEntry } from 'michi-shared';
import type { CrossTreeGroup } from './mentionItems';
import type { ArtifactEntry, ChatNodeState } from '../state/chatTypes';
import type { SlashEntry } from '../state/slashEntries';
import { backendEntityId } from '../config/backendIdentity';

const mkCtx = (id: string, name: string, pageId: string | undefined = `pg-ctx-${id}`): ArtifactEntry => ({
  id, name, filePath: `docs/${name}.md`, source: 'user', createdAt: 1000, updatedAt: 1000, ...(pageId ? { pageId } : {}),
});

const mkNode = (nodeId: string, title: string, msgCount: number): ChatNodeState => ({
  nodeId,
  kind: 'chat',
  chatId: `chat-${nodeId}`,
  projectId: 'p1',
  messages: Array.from({ length: msgCount }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? 'user' as const : 'assistant' as const,
    text: `msg ${i}`,
    toolCalls: [],
  })),
  followUps: [],
  title,
  status: 'idle',
});

describe('buildAtMentionItems', () => {
  const contexts = [mkCtx('c1', 'api-spec'), mkCtx('c2', 'conventions')];
  const nodes = [mkNode('n1', 'Research thread', 3), mkNode('n2', 'Design doc', 1)];

  it('filters by query', () => {
    const items = buildAtMentionItems('api', contexts, nodes, 'other');
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe('api-spec');
  });

  it('excludes the current node', () => {
    const items = buildAtMentionItems('', contexts, nodes, 'n1');
    const nodeItems = items.filter(i => i.kind === 'node');
    expect(nodeItems).toHaveLength(1);
    expect(nodeItems[0].id).toBe('node-n2');
  });

  it('excludes nodes with no messages', () => {
    const emptyNode = mkNode('n3', 'Empty', 0);
    const items = buildAtMentionItems('', [], [emptyNode], 'other');
    expect(items.filter(i => i.kind === 'node')).toHaveLength(0);
  });

  it('keeps remote suggestion identities unencoded for MentionEditor to store as refId', () => {
    const nodeId = backendEntityId('ssh/a', 'n:1');
    const items = buildAtMentionItems('', [], [mkNode(nodeId, 'Remote', 1)], 'other');
    expect(items[0].token.replace(/^node:/, '')).toBe(nodeId);
  });

  it('orders same-tree nodes before artifacts before cross-tree nodes', () => {
    const cross: CrossTreeGroup[] = [{ treeTitle: 'Other', nodes: [mkNode('x1', 'Remote', 2)] }];
    const items = buildAtMentionItems('', contexts, nodes, 'other', cross);
    expect(items.map(i => i.id)).toEqual(['node-n1', 'node-n2', 'page-pg-ctx-c1', 'page-pg-ctx-c2', 'node-x1']);
  });
});

describe('buildAtMentionItems — cross-tree nodes', () => {
  const crossTreeNodes: CrossTreeGroup[] = [
    {
      treeTitle: 'API Research',
      nodes: [mkNode('x1', 'Auth flow', 4), mkNode('x2', 'Rate limiting', 2)],
    },
    {
      treeTitle: 'Deployment',
      nodes: [mkNode('x3', 'CDK setup', 5)],
    },
  ];

  it('includes cross-tree nodes after same-tree nodes', () => {
    const sameTree = [mkNode('n1', 'Local node', 1)];
    const items = buildAtMentionItems('', [], sameTree, 'other', crossTreeNodes);
    // 1 same-tree + 3 cross-tree
    expect(items.filter(i => i.kind === 'node')).toHaveLength(4);
    // Same-tree first
    expect(items[0].label).toBe('Local node');
    expect(items[0].description).toBe('1 message');
    // Cross-tree shows thread title
    expect(items[1].label).toBe('Auth flow');
    expect(items[1].description).toBe('API Research · 4 messages');
  });

  it('filters cross-tree nodes by query on node title', () => {
    const items = buildAtMentionItems('auth', [], [], 'other', crossTreeNodes);
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe('Auth flow');
  });

  it('filters cross-tree nodes by query on thread title', () => {
    const items = buildAtMentionItems('deploy', [], [], 'other', crossTreeNodes);
    expect(items).toHaveLength(1);
    expect(items[0].label).toBe('CDK setup');
    expect(items[0].description).toBe('Deployment · 5 messages');
  });

  it('excludes current node from cross-tree results', () => {
    const items = buildAtMentionItems('', [], [], 'x1', crossTreeNodes);
    const nodeItems = items.filter(i => i.kind === 'node');
    expect(nodeItems.map(i => i.id)).not.toContain('node-x1');
    expect(nodeItems).toHaveLength(2);
  });

  it('excludes cross-tree nodes with no messages', () => {
    const groups: CrossTreeGroup[] = [
      { treeTitle: 'Empty thread', nodes: [mkNode('e1', 'Ghost', 0)] },
    ];
    const items = buildAtMentionItems('', [], [], 'other', groups);
    expect(items.filter(i => i.kind === 'node')).toHaveLength(0);
  });

  it('cross-tree node token uses node:nodeId format', () => {
    const items = buildAtMentionItems('CDK', [], [], 'other', crossTreeNodes);
    expect(items[0].token).toBe('node:x3');
  });

  it('replaces a repeated tree title with the root chat’s message count and compact age', () => {
    vi.useFakeTimers();
    try {
      const now = new Date('2026-11-29T12:00:00Z').getTime();
      vi.setSystemTime(now);
      const root = { ...mkNode('root', 'API Research', 2), lastAssistantAt: now - 45 * 60_000 };
      const [item] = buildAtMentionItems('', [], [], 'other', [{ treeTitle: 'API Research', nodes: [root] }]);
      expect(item).toMatchObject({
        label: 'API Research', description: '2 messages · 45m', token: 'node:root', kind: 'node',
      });
      const latestMessage = { ...mkNode('latest', 'Deployment', 1), messages: [{ ...root.messages[0], createdAt: now - 3 * 3_600_000 }] };
      expect(buildAtMentionItems('', [], [], 'other', [{ treeTitle: 'Deployment', nodes: [latestMessage] }])[0].description)
        .toBe('1 message · 3h');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the stored message count and omits an unknown age for an unopened root chat', () => {
    const root = { ...mkNode('root', 'Unopened', 0), messagesLoaded: false, messageCount: 4 };
    expect(buildAtMentionItems('', [], [], 'other', [{ treeTitle: 'Unopened', nodes: [root] }])[0].description)
      .toBe('4 messages');
  });

  it('lists a not-yet-loaded node with its stored message count, and still leaves out a blank one', () => {
    const placeholder = { ...mkNode('p1', 'Unopened thread', 0), messagesLoaded: false, messageCount: 4 };
    const blank = { ...mkNode('p2', 'Blank chat', 0), messagesLoaded: true, messageCount: 0 };
    const sameTree = buildAtMentionItems('', [], [placeholder, blank], 'other');
    expect(sameTree.map(i => [i.id, i.description])).toEqual([['node-p1', '4 messages']]);
    const cross = buildAtMentionItems('Unopened', [], [], 'other', [{ treeTitle: 'Elsewhere', nodes: [placeholder, blank] }]);
    expect(cross.map(i => [i.id, i.description])).toEqual([['node-p1', 'Elsewhere · 4 messages']]);
  });
});

describe('buildAtMentionItems with pages (unified pages)', () => {
  const page = (over: Partial<PageDirectoryEntry>): PageDirectoryEntry => ({
    id: 'page-1', workspaceId: 'p1', title: 'Page', kind: 'page', collection: null, aliases: [], notesCount: 0, updatedAt: 1, ...over,
  });
  const report = page({ id: 'pg-ctx-c1', title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/q4.html', aliases: ['launch_v2'] });
  const plan = page({ id: 'page-2', title: 'Roadmap' });
  const saved = { ...mkCtx('c1', 'launch_v2'), pageId: 'pg-ctx-c1' };
  const plain = mkCtx('c2', 'conventions', '');

  it('lists pages by title with what they are, in place of the Artifacts that are pages, and not an Artifact without one', () => {
    const items = buildAtMentionItems('', [saved, plain], [], 'other', undefined, [report, plan]);
    expect(items.map(({ kind, label, description, token }) => ({ kind, label, description, token }))).toEqual([
      { kind: 'page', label: 'Launch review', description: 'HTML · @launch_v2', token: 'page:pg-ctx-c1' },
      { kind: 'page', label: 'Roadmap', description: 'Page', token: 'page:page-2' },
    ]);
  });

  it('still finds a page by its old @name or file name', () => {
    expect(buildAtMentionItems('launch_v2', [saved], [], 'other', undefined, [report, plan]).map((item) => item.label)).toEqual(['Launch review']);
    expect(buildAtMentionItems('q4.html', [saved], [], 'other', undefined, [report, plan]).map((item) => item.label)).toEqual(['Launch review']);
  });

  it("lists an Artifact's page the directory does not have yet by its @name", () => {
    const items = buildAtMentionItems('', [saved], [], 'other', undefined, [plan]);
    expect(items.map(({ label, token, pageKind }) => ({ label, token, pageKind }))).toEqual([
      { label: 'Roadmap', token: 'page:page-2', pageKind: 'page' },
      { label: 'launch_v2', token: 'page:pg-ctx-c1', pageKind: 'markdown' },
    ]);
  });

  it('mentions an Artifact that has a page as that page before the directory arrives, and caps the pages', () => {
    expect(buildAtMentionItems('', [saved, plain], [], 'other').map(({ kind, token }) => ({ kind, token }))).toEqual([
      { kind: 'page', token: 'page:pg-ctx-c1' },
    ]);
    const many = Array.from({ length: PAGE_MENTION_CAP + 10 }, (_, index) => page({ id: `p${index}`, title: `Page ${index}` }));
    expect(buildAtMentionItems('', [], [], 'other', undefined, many)).toHaveLength(PAGE_MENTION_CAP);
  });
});

describe('buildAtMentionItems skill mode', () => {
  it('lists skills only and keeps the exact slash entry for duplicate names', () => {
    const skill: SlashEntry = {
      name: 'review', source: 'skill', takesArgs: true,
      skill: { id: 'library-review', name: 'Review', origin: 'library' },
      sourceLabel: 'Michi',
    };
    const command: SlashEntry = { name: 'review', source: 'runtime', takesArgs: true };
    const items = buildAtMentionItems('rev', [], [], 'current', [], null, [command, skill]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'skill', label: 'review', token: 'skill:library-review', slashEntry: skill });
  });
});
