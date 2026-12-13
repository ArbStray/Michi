import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatNodeState, ProjectEdge } from './chatTypes';
import { branchQuoteOrigin, passageContext, sameChatQuoteOrigins } from './quoteOrigins';
import { replyQuotesByMessage } from './replyQuotes';

const msg = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role, text, createdAt: 1000, ...extra }) as ChatMessage;
const node = (nodeId: string, messages: ChatMessage[], extra: Partial<ChatNodeState> = {}): ChatNodeState =>
  ({ nodeId, title: '', messages, status: 'idle', ...extra }) as ChatNodeState;

const REPLY = 'Today lives in the panel. With the default `half` width mode, each pane takes **half** of what is left, so both panes shrink when Today opens.';

describe('passageContext', () => {
  it('finds the passage in the reply’s words and keeps whole words around it', () => {
    expect(passageContext(REPLY, 'each pane takes half\nof what is left', 20)).toEqual({
      before: 'half width mode, ',
      after: ', so both panes',
      moreBefore: true,
      moreAfter: true,
    });
  });

  it('is null when the passage is not in the reply', () => {
    expect(passageContext(REPLY, 'not there')).toBeNull();
    expect(passageContext(REPLY, '  ')).toBeNull();
  });
});

describe('branchQuoteOrigin', () => {
  const parent = node('p', [msg('u0', 'user', 'Why?'), msg('r1', 'assistant', REPLY, { createdAt: 5000 })], { title: 'Docked panel' });
  const branch = node('b', [msg('b1', 'user', 'Why half?', { quotedText: 'each pane takes half of what is left' })]);
  const edge: ProjectEdge = { source: 'p', target: 'b', kind: 'branch', anchorMessageId: 'r1' };

  it('points the branch’s first message at the parent reply it quoted, by the branch’s own mark', () => {
    expect(branchQuoteOrigin('b', [edge], { p: parent, b: branch })).toEqual({
      messageId: 'b1',
      origin: {
        where: 'parent', nodeId: 'p', messageId: 'r1', markKey: 'b', title: 'Docked panel', at: 5000,
        context: { before: 'Today lives in the panel. With the default half width mode, ', after: ', so both panes shrink when Today opens.', moreBefore: false, moreAfter: false },
      },
    });
  });

  it('still opens the parent when its reply was retried away', () => {
    const { anchorMessageId: _gone, ...orphan } = edge;
    expect(branchQuoteOrigin('b', [orphan], { p: parent, b: branch })?.origin).toEqual({ where: 'parent', nodeId: 'p', markKey: 'b', title: 'Docked panel' });
  });

  it('offers nothing for a parent in Trash, a file quote or a branch without a quote', () => {
    expect(branchQuoteOrigin('b', [edge], { p: { ...parent, deletedAt: 1 } as ChatNodeState, b: branch })).toBeNull();
    const fileQuote = node('b', [msg('b1', 'user', 'Why?', { quotedText: 'x', quoteSource: { type: 'artifact', filePath: 'a.md' } })]);
    expect(branchQuoteOrigin('b', [edge], { p: parent, b: fileQuote })).toBeNull();
    expect(branchQuoteOrigin('b', [edge], { p: parent, b: node('b', [msg('b1', 'user', 'Why?')]) })).toBeNull();
    // A merge or link edge is not where a branch came from.
    expect(branchQuoteOrigin('b', [{ ...edge, kind: 'merge' }], { p: parent, b: branch })).toBeNull();
  });
});

describe('sameChatQuoteOrigins', () => {
  it('points a sent quote at the reply above that holds its passage, by its row’s mark', () => {
    const messages = [
      msg('u0', 'user', 'Why?'),
      msg('r1', 'assistant', REPLY, { createdAt: 5000 }),
      msg('u2', 'user', 'Say more', { quotedText: 'both panes shrink' }),
      msg('r3', 'assistant', 'Sure.'),
      msg('u4', 'user', 'And this?', { quotedText: 'never said' }),
    ];
    const origins = sameChatQuoteOrigins('n', messages, replyQuotesByMessage({ messages }));
    expect(origins.get('u2')).toMatchObject({ where: 'above', nodeId: 'n', messageId: 'r1', markKey: 'u2:quote', at: 5000 });
    expect(origins.get('u2')?.context?.before).toContain('so ');
    expect(origins.has('u4')).toBe(false);
  });
});
