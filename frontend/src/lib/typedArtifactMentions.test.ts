import { describe, expect, it } from 'vitest';
import type { ArtifactEntry } from '../state/chatTypes';
import { encodePageMentionToken } from './pageMentionTokens';
import { findTypedArtifactMentions, typedArtifactMentionsToTokens } from './typedArtifactMentions';

const artifact = (name: string, pageId: string | undefined = `pg-ctx-${name}`): ArtifactEntry => ({ id: `c-${name}`, name, filePath: `${name}.md`, source: 'user', createdAt: 1, updatedAt: 1, ...(pageId ? { pageId } : {}) });
const artifacts = [artifact('notes'), artifact('notes-2'), artifact('云岛'), artifact('云岛花园123处'), artifact('page'), artifact('loose', '')];
const named = (text: string) => findTypedArtifactMentions(text, artifacts).map(({ artifact: hit, start, end }) => [hit.name, text.slice(start, end)]);

describe('findTypedArtifactMentions', () => {
  it('takes the longest name the text starts with', () => {
    expect(named('看 @notes-2 吧')).toEqual([['notes-2', '@notes-2']]);
    expect(named('看 @notes 吧')).toEqual([['notes', '@notes']]);
    expect(named('@云岛花园123处的评分')).toEqual([['云岛花园123处', '@云岛花园123处']]);
  });

  it('lets a name stop before Chinese or punctuation, never before more of an ASCII name', () => {
    expect(named('@notes-2的结论')).toEqual([['notes-2', '@notes-2']]);
    expect(named('@NOTES，然后')).toEqual([['notes', '@NOTES']]);
    expect(named('@notes-3 和 @notes-草稿 和 @notesx')).toEqual([]);
  });

  it('reads full-width forms as their ASCII ones', () => {
    expect(named('看看＠云岛花园１２３处')).toEqual([['云岛花园123处', '＠云岛花园１２３处']]);
  });

  it('starts a mention after Chinese, never after an ASCII word', () => {
    expect(named('看看@云岛花园123处')).toEqual([['云岛花园123处', '@云岛花园123处']]);
    expect(named('mail a@notes.com')).toEqual([]);
  });

  it('leaves tokens, code and Artifacts without a page alone', () => {
    expect(named('@page:pg-1 和 @node:n-1')).toEqual([]);
    expect(named('`@notes` 和\n```\n@notes\n```')).toEqual([]);
    expect(named('@loose')).toEqual([]);
  });

  it('names neither of two Artifacts whose names fold to the same', () => {
    expect(findTypedArtifactMentions('@ｐｌａｎ', [artifact('plan'), artifact('ｐｌａｎ')])).toEqual([]);
  });
});

describe('typedArtifactMentionsToTokens', () => {
  it('turns each mention into its page token and reports it', () => {
    const { text, mentions } = typedArtifactMentionsToTokens('比较 @notes 和 @云岛花园123处的评分', artifacts);
    expect(text).toBe(`比较 ${encodePageMentionToken('pg-ctx-notes')} 和 ${encodePageMentionToken('pg-ctx-云岛花园123处')}的评分`);
    expect(mentions).toEqual([
      { kind: 'page', refId: 'pg-ctx-notes', label: 'notes' },
      { kind: 'page', refId: 'pg-ctx-云岛花园123处', label: '云岛花园123处' },
    ]);
  });

  it('keeps a text without mentions as it is', () => {
    expect(typedArtifactMentionsToTokens('no mention here', artifacts)).toEqual({ text: 'no mention here', mentions: [] });
  });
});
