import { describe, expect, it } from 'vitest';
import { restoreMentionTokens } from './mentions';

describe('restoreMentionTokens', () => {
  it('turns the @labels a message showed back into tokens, the longer label first', () => {
    const mentions = [
      { kind: 'node', refId: 'n-plan', label: 'Plan' },
      { kind: 'node', refId: 'n-plan-b', label: 'Plan B' },
      { kind: 'node', refId: 'n-gone', label: 'Edited out' },
      { kind: 'context', refId: 'c-1', label: 'notes' },
    ];
    expect(restoreMentionTokens('compare @Plan B with @Plan and @notes', mentions)).toEqual({
      text: 'compare @node:n-plan-b with @node:n-plan and @notes',
      mentions: [mentions[0], mentions[1], mentions[3]],
    });
  });

  it('leaves a word that only starts with a label as prose', () => {
    const plan = { kind: 'node', refId: 'n-plan', label: 'Plan' };
    expect(restoreMentionTokens('I read @Plan and also @Planned Parenthood', [plan])).toEqual({
      text: 'I read @node:n-plan and also @Planned Parenthood',
      mentions: [plan],
    });
    expect(restoreMentionTokens('only @Planned', [plan])).toEqual({ text: 'only @Planned', mentions: [] });
    expect(restoreMentionTokens('mail me@Plan or (@Plan)', [plan]).text).toBe('mail me@Plan or (@node:n-plan)');
  });

  it('ends a label where unspaced script or punctuation follows it', () => {
    const mentions = [
      { kind: 'page', refId: 'pg-1', label: 'launch_v2' },
      { kind: 'node', refId: 'n-1', label: '计划' },
    ];
    expect(restoreMentionTokens('看看@launch_v2的数据，@计划书和@计划.', mentions).text)
      .toBe('看看@page:pg-1的数据，@node:n-1书和@node:n-1.');
  });

  it('gives each of two chats with one title its own place, in the order they were sent', () => {
    const a = { kind: 'node', refId: 'n-a', label: 'Plan' };
    const b = { kind: 'node', refId: 'n-b', label: 'Plan' };
    expect(restoreMentionTokens('Compare @Plan with @Plan please', [a, b])).toEqual({
      text: 'Compare @node:n-a with @node:n-b please',
      mentions: [a, b],
    });
    expect(restoreMentionTokens('Only @Plan now', [a, b])).toEqual({ text: 'Only @node:n-a now', mentions: [a] });
  });

  it('orders chat and page labels together, so a chat label does not cut into a page label', () => {
    const chat = { kind: 'node', refId: 'n-plan', label: 'Plan' };
    const page = { kind: 'page', refId: 'pg-plan-b', label: 'Plan B' };
    expect(restoreMentionTokens('@Plan B then @Plan', [chat, page]).text).toBe('@page:pg-plan-b then @node:n-plan');
  });
});
