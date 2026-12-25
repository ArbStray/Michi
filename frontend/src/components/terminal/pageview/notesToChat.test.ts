import { describe, expect, it } from 'vitest';
import type { NoteAnchor, PageBlock } from 'michi-shared';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { pagePaneId, type PagePaneItem } from '../../../state/paneItems';
import { notesChatTarget, notesForChat, type NoteComment } from './notesToChat';

const FILE = { name: 'Launch plan', filePath: 'docs/plan.md' };
const note = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, rev: 1, type: 'markdown', text, ...extra }) as PageBlock;
const passage: NoteAnchor = { kind: 'text', exact: 'ship on Friday', prefix: 'We ', suffix: ' at noon', start: 3 };
const emptyChat = { messages: [] };
const asComment = (comment: NoteComment) => ({ id: 'c', createdAt: 1, ...comment });

describe('notesForChat', () => {
  it("takes the person's open notes in page order, each with the place it is about", () => {
    const button: NoteAnchor = { kind: 'element', selector: '#cta', tag: 'button', text: 'Buy', x: 0.5, y: 0.5 };
    const point: NoteAnchor = { kind: 'point', x: 0.4, y: 0.625 };
    const comments = notesForChat([
      note('n1', 'Too early', { anchor: passage }),
      note('n2', 'An agent wrote this', { sources: [{ nodeId: 'n', turnId: 't', assistantId: 'a' }] }),
      note('n3', 'Already handled', { resolved: true }),
      note('n4', 'Louder', { anchor: button }),
      note('n5', 'Crop here', { anchor: point }),
      note('n6', 'Shorter overall'),
    ], FILE, emptyChat);
    expect(comments).toEqual([
      { quotedText: 'ship on Friday', body: 'Too early', source: { type: 'artifact', ...FILE, selector: { exact: 'ship on Friday', prefix: 'We ', suffix: ' at noon' } } },
      { quotedText: 'Buy', body: 'Louder', source: { type: 'artifact', ...FILE, spot: '<button> at selector `#cta`' } },
      { quotedText: '', body: 'Crop here', source: { type: 'artifact', ...FILE, spot: 'point 40% across, 63% down' } },
      { quotedText: '', body: 'Shorter overall', source: { type: 'artifact', ...FILE } },
    ]);
  });

  it('leaves out notes the conversation has, waiting, queued or sent, until their words change', () => {
    const notes = [note('n1', 'One', { anchor: passage }), note('n2', 'Two'), note('n3', 'Three'), note('n4', 'Four')];
    const [one, two, three] = notesForChat(notes, FILE, emptyChat).map(asComment);
    const chat = {
      pendingComments: [one!],
      pendingQueued: [{ comments: [two!] }] as unknown as ChatNodeState['pendingQueued'],
      messages: [{ comments: [three!] }] as unknown as ChatNodeState['messages'],
    };
    expect(notesForChat(notes, FILE, chat).map((comment) => comment.body)).toEqual(['Four']);
    expect(notesForChat([note('n1', 'One, reworded', { anchor: passage })], FILE, chat).map((comment) => comment.body)).toEqual(['One, reworded']);
    // The same words about another file are another comment.
    expect(notesForChat([notes[1]!], { ...FILE, filePath: 'docs/other.md' }, chat)).toHaveLength(1);
  });
});

describe('notesChatTarget', () => {
  const chat = (nodeId: string, extra: Partial<ChatNodeState> = {}) => ({ nodeId, projectId: 'ws', kind: 'chat', messages: [], ...extra }) as unknown as ChatNodeState;
  const project = {
    id: 'ws', chatIds: ['root', 'left', 'right'], activeTreeId: 'tree', trees: [{ id: 'tree', rootNodeId: 'root' }],
    edges: [{ id: 'e1', source: 'root', target: 'left' }, { id: 'e2', source: 'root', target: 'right' }],
  } as unknown as Project;
  const nodes = { root: chat('root'), left: chat('left'), right: chat('right') };
  const item: PagePaneItem = {
    id: pagePaneId('local', 'ws', 'pg'), kind: 'page', projectId: 'ws', treeId: 'tree', title: 'Plan', createdAt: 1,
    backendConnectionId: 'local', workspaceId: 'ws', pageId: 'pg', originChatNodeId: 'right',
  };
  const to = (over: Partial<PagePaneItem>, openPanes: string[], from: Record<string, ChatNodeState> = nodes) => notesChatTarget({ ...item, ...over }, openPanes, [project], from)?.nodeId ?? null;

  it('goes where the page was opened from while that is on screen, else to a chat beside it, else back there, else the first', () => {
    expect(to({}, ['left', item.id, 'right'])).toBe('right');
    expect(to({}, [item.id, 'left'])).toBe('left');
    expect(to({}, [item.id])).toBe('right');
    expect(to({ originChatNodeId: undefined }, [item.id])).toBe('root');
    expect(to({}, [item.id], { ...nodes, right: chat('right', { deletedAt: 1 } as never) })).toBe('root');
  });

  it('is nowhere outside a thread, or for another workspace\'s page', () => {
    expect(to({ treeId: null }, ['left'])).toBeNull();
    expect(to({ workspaceId: 'other' }, ['left'])).toBeNull();
  });
});
