import { describe, expect, it } from 'vitest';
import { deriveActivityData } from './ActivityView';
import type { ChatNodeState, Project, ProjectEdge } from '../../state/chatTypes';
import { NodeStatusIndex } from '../../state/nodeStatusIndex';

const node = (nodeId: string, extra: Partial<ChatNodeState> = {}) => ({
  nodeId, chatId: null, projectId: 'p1', kind: 'chat', messages: [], followUps: [], status: 'idle', ...extra,
}) as ChatNodeState;

describe('deriveActivityData', () => {
  it('lists the user’s threads but not Meta agent maintenance runs or page helpers', () => {
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-user', chatIds: ['user', 'run', 'helper'], edges: [],
      trees: [
        { id: 't-user', rootNodeId: 'user', createdAt: 0, lastActiveAt: 10 },
        { id: 't-run', rootNodeId: 'run', createdAt: 0, lastActiveAt: 30 },
        { id: 't-helper', rootNodeId: 'helper', createdAt: 0, lastActiveAt: 20 },
      ],
    };
    const nodes = { user: node('user'), run: node('run', { maintenanceJobId: 'job-maint' }), helper: node('helper', { pageId: 'page-1' }) };
    expect(deriveActivityData([project], nodes).trees.map((item) => item.tree.id)).toEqual(['t-user']);
  });

  it('lists no Bot conversation: they live in Bot mode and ⌘K (owner 2026-12-18)', () => {
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-user', chatIds: ['user', 'main', 'session', 'brief'], edges: [],
      trees: [
        { id: 't-user', rootNodeId: 'user', createdAt: 0, lastActiveAt: 10 },
        { id: 't-main', rootNodeId: 'main', createdAt: 0, lastActiveAt: 30 },
        { id: 't-session', rootNodeId: 'session', createdAt: 0, lastActiveAt: 20 },
        { id: 't-brief', rootNodeId: 'brief', createdAt: 1, lastActiveAt: 40 },
      ],
    };
    const nodes = {
      user: node('user'),
      main: node('main', { botId: 'bot-1', status: 'streaming' }),
      session: node('session', { botId: 'bot-1', lastAssistantAt: 5, viewedAt: 1 }),
      brief: node('brief', { botId: 'bot-1', origin: 'scheduled', originJobId: 'job-brief' }),
    };
    const data = deriveActivityData([project], nodes);
    expect(data.trees.map((item) => item.tree.id)).toEqual(['t-user']);
    expect(data.jobs).toEqual([]);
  });

  it('puts a thread in Now while a workflow one of its conversations launched still runs', () => {
    const noon = new Date().setHours(12, 0, 0, 0);
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-a', chatIds: ['a', 'b', 'b-child'],
      edges: [{ source: 'b', target: 'b-child', kind: 'branch' }],
      trees: [
        { id: 't-a', rootNodeId: 'a', createdAt: 0, lastActiveAt: noon },
        { id: 't-b', rootNodeId: 'b', createdAt: 0, lastActiveAt: noon - 1_000 },
      ],
    };
    const nodes = { a: node('a'), b: node('b'), 'b-child': node('b-child') };
    const buckets = (items: ReturnType<typeof deriveActivityData>) => items.trees.map((item) => [item.tree.id, item.bucket]);
    expect(buckets(deriveActivityData([project], nodes))).toEqual([['t-a', 'today'], ['t-b', 'today']]);
    // b's branch launched it; its turn has ended (idle).
    expect(buckets(deriveActivityData([project], nodes, new Set(['b-child'])))).toEqual([['t-b', 'now'], ['t-a', 'today']]);
    // A deleted branch's run does not keep the thread in Now.
    const deleted = { ...nodes, 'b-child': node('b-child', { deletedAt: 1 }) };
    expect(buckets(deriveActivityData([project], deleted, new Set(['b-child'])))).toEqual([['t-a', 'today'], ['t-b', 'today']]);
  });

  it('puts unread threads above Now and read ones below it', () => {
    const noon = new Date().setHours(12, 0, 0, 0);
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-read', chatIds: ['read', 'run', 'old', 'old-child'],
      edges: [{ source: 'old', target: 'old-child', kind: 'branch' }],
      trees: [
        { id: 't-read', rootNodeId: 'read', createdAt: 0, lastActiveAt: noon },
        { id: 't-run', rootNodeId: 'run', createdAt: 0, lastActiveAt: noon - 1_000 },
        { id: 't-old', rootNodeId: 'old', createdAt: 0, lastActiveAt: noon - 3 * 86_400_000 },
      ],
    };
    const nodes = {
      read: node('read', { lastAssistantAt: 5, viewedAt: 5 }),
      // Running wins over an unseen earlier reply.
      run: node('run', { status: 'streaming', lastAssistantAt: 5, viewedAt: 1 }),
      old: node('old'),
      'old-child': node('old-child', { lastAssistantAt: 5, viewedAt: 1 }),
    };
    const buckets = (items: ReturnType<typeof deriveActivityData>) => items.trees.map((item) => [item.tree.id, item.bucket]);
    expect(buckets(deriveActivityData([project], nodes))).toEqual([['t-old', 'unread'], ['t-run', 'now'], ['t-read', 'today']]);
    // The branch the user is looking at counts as read.
    expect(buckets(deriveActivityData([project], nodes, undefined, 'old-child')))
      .toEqual([['t-run', 'now'], ['t-read', 'today'], ['t-old', 'earlier']]);
  });

  it('keeps a thread in Now after its visible answer until done, then moves it to Unread', () => {
    const noon = new Date().setHours(12, 0, 0, 0);
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-read', chatIds: ['read', 'run'], edges: [],
      trees: [
        { id: 't-read', rootNodeId: 'read', createdAt: 0, lastActiveAt: noon },
        { id: 't-run', rootNodeId: 'run', createdAt: 0, lastActiveAt: noon - 1_000 },
      ],
    };
    const buckets = (run: ChatNodeState) => deriveActivityData([project], { read: node('read'), run })
      .trees.map((item) => [item.tree.id, item.bucket]);
    // The visible answer is complete (idle), its turn's tail still streams.
    expect(buckets(node('run', { visibleResponseComplete: true, backgroundTurnAssistantId: 'a1', completionSeq: 0, seenCompletionSeq: 0 })))
      .toEqual([['t-run', 'now'], ['t-read', 'today']]);
    // done counts the completion: straight to Unread, never through Today.
    expect(buckets(node('run', { completionSeq: 1, seenCompletionSeq: 0 })))
      .toEqual([['t-run', 'unread'], ['t-read', 'today']]);
  });

  it('keeps the held thread in Unread even while a non-conversation pane is focused', () => {
    const noon = new Date().setHours(12, 0, 0, 0);
    const project: Project = {
      id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-read', chatIds: ['read', 'old', 'old-child'],
      edges: [{ source: 'old', target: 'old-child', kind: 'branch' }],
      trees: [
        { id: 't-read', rootNodeId: 'read', createdAt: 0, lastActiveAt: noon },
        { id: 't-old', rootNodeId: 'old', createdAt: 0, lastActiveAt: noon - 3 * 86_400_000 },
      ],
    };
    // Opening the thread marked its reply seen.
    const nodes = { read: node('read'), old: node('old'), 'old-child': node('old-child', { lastAssistantAt: 5, viewedAt: 6 }) };
    const buckets = (items: ReturnType<typeof deriveActivityData>) => items.trees.map((item) => [item.tree.id, item.bucket]);
    // Anywhere in the thread, root or branch, it keeps its place.
    expect(buckets(deriveActivityData([project], nodes, undefined, 'old-child', 't-old')))
      .toEqual([['t-old', 'unread'], ['t-read', 'today']]);
    expect(buckets(deriveActivityData([project], nodes, undefined, 'old', 't-old')))
      .toEqual([['t-old', 'unread'], ['t-read', 'today']]);
    expect(buckets(deriveActivityData([project], nodes, undefined, null, 't-old')))
      .toEqual([['t-old', 'unread'], ['t-read', 'today']]);
    // ChatProvider releases the hold when another thread takes the focus.
    expect(buckets(deriveActivityData([project], nodes, undefined, 'read', null)))
      .toEqual([['t-read', 'today'], ['t-old', 'earlier']]);
    expect(buckets(deriveActivityData([project], nodes, undefined, 'old', null)))
      .toEqual([['t-read', 'today'], ['t-old', 'earlier']]);
    // A reply the user sends moves it to Now as usual.
    const replying = { ...nodes, old: node('old', { status: 'streaming' }) };
    expect(buckets(deriveActivityData([project], replying, undefined, 'old', 't-old')))
      .toEqual([['t-old', 'now'], ['t-read', 'today']]);
  });

  // The node status index's candidates only skip walks that find nothing.
  it('buckets the same with the unread candidates as without them', () => {
    let seed = 5;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    for (let round = 0; round < 300; round += 1) {
      const pick = () => ids[Math.floor(rand() * ids.length)];
      const nodes: Record<string, ChatNodeState> = {};
      for (const id of ids) {
        if (rand() < 0.15) continue;
        nodes[id] = node(id, {
          ...(rand() < 0.35 ? { completionSeq: 2, seenCompletionSeq: rand() < 0.3 ? 2 : 1 } : {}),
          ...(rand() < 0.15 ? { status: 'streaming' as const } : {}),
          ...(rand() < 0.15 ? { deletedAt: 1 } : {}),
          ...(rand() < 0.1 ? { pageId: 'page' } : {}),
          ...(rand() < 0.1 ? { kind: 'digest' as const } : {}),
        });
      }
      const edges: ProjectEdge[] = Array.from({ length: Math.floor(rand() * 10) }, () => ({
        source: pick(), target: pick(), kind: (['branch', 'merge', 'link', undefined] as const)[Math.floor(rand() * 4)],
      }));
      const project: Project = {
        id: 'p1', name: 'One', createdAt: 0, activeTreeId: null, chatIds: ids, edges,
        trees: [pick(), pick(), pick()].map((root, i) => ({ id: `t-${i}-${root}`, rootNodeId: root, createdAt: 0, lastActiveAt: i, ...(rand() < 0.2 ? { archivedAt: 1 } : {}) })),
      };
      const focus = rand() < 0.5 ? pick() : null;
      const candidates = NodeStatusIndex.of(nodes).unreadCandidates().candidates;
      const buckets = (items: ReturnType<typeof deriveActivityData>) => items.trees.map((item) => `${item.tree.id}:${item.bucket}`);
      expect(buckets(deriveActivityData([project], nodes, undefined, focus, undefined, candidates)))
        .toEqual(buckets(deriveActivityData([project], nodes, undefined, focus)));
    }
  });
});

describe('deriveActivityData: who started a thread', () => {
  const noon = new Date().setHours(12, 0, 0, 0);
  const run = (jobId: string, extra: Partial<ChatNodeState> = {}) => ({ origin: 'scheduled' as const, originJobId: jobId, ...extra });
  function world() {
    const nodes: Record<string, ChatNodeState> = {
      mine: node('mine'),
      older: node('older', { origin: null, originJobId: null, claimedAt: null }),
      prework: node('prework', { origin: 'michi' }),
      answered: node('answered', { origin: 'michi', claimedAt: noon }),
      'a-1': node('a-1', run('job-a')),
      'a-2': node('a-2', run('job-a')),
      'a-3': node('a-3', run('job-a', { claimedAt: noon })),
      'b-1': node('b-1', run('job-b')),
      'b-2': node('b-2', run('job-b', { claimedAt: noon - 5_000 })),
    };
    const trees = [
      { id: 't-mine', rootNodeId: 'mine', createdAt: 0, lastActiveAt: noon - 1_000 },
      { id: 't-older', rootNodeId: 'older', createdAt: 0, lastActiveAt: noon - 2_000 },
      { id: 't-prework', rootNodeId: 'prework', createdAt: 0, lastActiveAt: noon },
      { id: 't-answered', rootNodeId: 'answered', createdAt: 0, lastActiveAt: noon - 3_000 },
      // job-a ran three times; its newest run is the claimed one.
      { id: 't-a-1', rootNodeId: 'a-1', createdAt: 1, lastActiveAt: noon - 4_000 },
      { id: 't-a-2', rootNodeId: 'a-2', createdAt: 2, lastActiveAt: noon - 100 },
      { id: 't-a-3', rootNodeId: 'a-3', createdAt: 3, lastActiveAt: noon - 6_000 },
      // job-b's newest run is unclaimed; its claimed older run stays the person's.
      { id: 't-b-1', rootNodeId: 'b-1', createdAt: 5, lastActiveAt: noon - 200 },
      { id: 't-b-2', rootNodeId: 'b-2', createdAt: 4, lastActiveAt: noon - 5_000 },
    ];
    const project: Project = { id: 'p1', name: 'One', createdAt: 0, activeTreeId: 't-mine', chatIds: Object.keys(nodes), edges: [], trees };
    return { nodes, project };
  }

  it('buckets the person’s threads, claimed ones included, and leaves Michi’s and the scheduled runs out', () => {
    const { nodes, project } = world();
    expect(deriveActivityData([project], nodes).trees.map((item) => item.tree.id))
      .toEqual(['t-mine', 't-older', 't-answered', 't-b-2', 't-a-3']);
  });

  it('lists one entry per job, its newest run, the most recently active first', () => {
    const { nodes, project } = world();
    const { jobs } = deriveActivityData([project], nodes);
    expect(jobs.map((job) => [job.jobId, job.tree.id, job.claimed])).toEqual([
      ['job-b', 't-b-1', false],
      ['job-a', 't-a-3', true],
    ]);
  });

  it('lists no job for a Scheduled-only run, a trashed one or an archived workspace', () => {
    const { nodes, project } = world();
    const hidden = {
      ...nodes,
      'b-1': node('b-1', run('job-b', { scheduledOnlyJobId: 'job-b' })),
      'a-3': node('a-3', run('job-a', { deletedAt: 1 })),
    };
    expect(deriveActivityData([project], hidden).jobs.map((job) => job.tree.id)).toEqual(['t-a-2', 't-b-2']);
    expect(deriveActivityData([{ ...project, archivedAt: 1 }], nodes)).toEqual({ trees: [], jobs: [] });
  });
});
