import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './chatTypes';
import { announceRerun, onRerun, rerunReplacement, retryTrimmedMessages } from './branchAnchors';

const signal = new AbortController().signal;
const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', text: 'first', toolCalls: [] },
  { id: 'a1', role: 'assistant', text: 'first answer', toolCalls: [] },
  { id: 'u2', clientKey: 'u2-local', role: 'user', text: 'second', toolCalls: [] },
  { id: 'a2', role: 'assistant', text: 'second answer', toolCalls: [] },
];
// A reply in two parts: the trim of the last turn keeps the first part (retryTrimmedMessages).
const twoPartReply = messages.concat({ id: 'a2b', role: 'assistant', text: 'second answer, continued', toolCalls: [] });

describe('rerunReplacement', () => {
  it('names the user message the resend replaces, its row key, and the id reserved for its replacement', () => {
    expect(rerunReplacement('n', messages, undefined, 'u-new', signal)).toEqual({
      nodeId: 'n', rowKey: 'u2-local', replacedId: 'u2', at: 2, previousUserKey: 'u1', userMessageId: 'u-new', signal,
    });
    expect(rerunReplacement('n', twoPartReply, 2, 'u-new', signal)).toEqual({
      nodeId: 'n', rowKey: 'u2-local', replacedId: 'u2', at: 2, previousUserKey: 'u1', userMessageId: 'u-new', signal,
    });
    expect(rerunReplacement('n', messages, 0, 'u-new', signal)).toEqual({
      nodeId: 'n', rowKey: 'u1', replacedId: 'u1', at: 0, previousUserKey: null, userMessageId: 'u-new', signal,
    });
  });

  it('agrees with the trim about where the resend lands', () => {
    for (const fromIndex of [undefined, 0, 2]) {
      expect(rerunReplacement('n', messages, fromIndex, 'u-new', signal)!.at).toBe(retryTrimmedMessages(messages, fromIndex).length);
    }
  });

  it('is null when the trim drops no user message: the resend then adds rows of its own', () => {
    expect(rerunReplacement('n', twoPartReply, undefined, 'u-new', signal)).toBeNull();
    expect(rerunReplacement('n', messages, 1, 'u-new', signal)).toBeNull();
  });
});

describe('announceRerun', () => {
  it('reaches every listener until it unsubscribes', () => {
    const heard = vi.fn();
    const stop = onRerun(heard);
    const rerun = rerunReplacement('n', messages, undefined, 'u-new', signal)!;
    announceRerun(rerun);
    expect(heard).toHaveBeenCalledWith(rerun);
    stop();
    announceRerun(rerun);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
