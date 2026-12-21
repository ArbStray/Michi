import { describe, expect, it } from 'vitest';
import { throttledFor, throttleTrail } from './failedTurnWait';
import type { ChatMessage } from '../../state/chatTypes';

const message = (id: string, role: 'user' | 'assistant', extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, text: '', toolCalls: [], ...extra,
});
const tryN = (n: number, createdAt: number) => message(`c${n}`, 'user', {
  createdAt, autoContinue: { n, of: 5, reason: 'throttled', fromTurnId: `t${n}` },
});

describe('throttledFor', () => {
  it('adds up the waits made, 1·2·4·8·16 minutes', () => {
    expect(throttledFor(1)).toBe('1 min');
    expect(throttledFor(3)).toBe('7 min');
    expect(throttledFor(5)).toBe('31 min');
  });
});

describe('throttleTrail', () => {
  it('reads when each throttled try went out, back to the chain\'s first', () => {
    const messages = [
      message('u0', 'user', { createdAt: 1 }), message('a0', 'assistant'),
      message('u1', 'user', { createdAt: 5 }), message('a1', 'assistant'),
      tryN(1, 10), message('a2', 'assistant'),
      tryN(2, 20), message('a3', 'assistant'),
    ];
    expect(throttleTrail(messages, 6)).toEqual([10, 20]);
  });

  it('stops at a message that is not a throttled try, and has none for the person\'s own', () => {
    const messages = [
      message('u1', 'user', { createdAt: 5 }), message('a1', 'assistant'),
      message('c1', 'user', { createdAt: 8, autoContinue: { n: 1, of: 3, reason: 'restart', fromTurnId: 't1' } }), message('a2', 'assistant'),
      tryN(1, 10), message('a3', 'assistant'),
    ];
    expect(throttleTrail(messages, 4)).toEqual([10]);
    expect(throttleTrail(messages, 0)).toEqual([]);
  });
});
