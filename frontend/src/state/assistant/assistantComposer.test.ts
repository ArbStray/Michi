import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeRemoteReads, resetRemoteReadsForTests } from './remoteReads';
import {
  addAssistantAttachments,
  getAssistantComposer,
  noteAssistantContextSent,
  pendingAssistantContext,
  removeAssistantAttachment,
  requestAssistantSend,
  resetAssistantComposerForTests,
  setAssistantPage,
  takeAssistantSends,
} from './assistantComposer';

afterEach(() => {
  resetAssistantComposerForTests();
  resetRemoteReadsForTests();
  vi.unstubAllGlobals();
});

describe('assistant composer context', () => {
  it('asks whether a remote thread on screen can be read, and then carries a reference the tools read there', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      const ready = url.includes('/backend-connections/dev-box/peer');
      return new Response(JSON.stringify(ready
        ? { status: 'ready', connectionId: 'dev-box', name: 'devbox', machineId: 'm', machineName: 'dev', operations: ['read_node'] }
        : { status: 'unsupported', connectionId: 'old', name: 'old', reason: 'older Michi' }), { status: 200 });
    }));
    setAssistantPage('a', { kind: 'pane', nodeId: 'remote:dev-box:n9', title: 'Fix CI' });
    expect(pendingAssistantContext('a')).toBe('On screen: Michi thread “Fix CI”, on a remote machine, which your tools can\'t read');
    await probeRemoteReads('dev-box');
    expect(asked.filter((url) => url.endsWith('/backend-connections/dev-box/peer'))).toHaveLength(1);
    expect(pendingAssistantContext('a')).toBe('On screen: Michi thread “Fix CI” on devbox (michi://node/remote%3Adev-box%3An9)');
    setAssistantPage('a', { kind: 'pane', nodeId: 'remote:old:n1', title: 'Old' });
    await probeRemoteReads('old');
    expect(pendingAssistantContext('a')).toBe('On screen: Michi thread “Old”, on a remote machine, which your tools can\'t read');
  });

  it('carries the page once, then only when the user moves', () => {
    setAssistantPage('a', { kind: 'home' });
    expect(pendingAssistantContext('a')).toBe('On screen: Home');
    noteAssistantContextSent('a');
    expect(pendingAssistantContext('a')).toBeNull();
    setAssistantPage('a', { kind: 'threads' });
    expect(pendingAssistantContext('a')).toBe('On screen: All threads');
  });

  it('sends attachments with the page and clears them after the send', () => {
    setAssistantPage('a', { kind: 'home' });
    noteAssistantContextSent('a');
    addAssistantAttachments('a', [{ kind: 'thread', id: 't1', title: 'S7' }]);
    expect(pendingAssistantContext('a')).toBe('On screen: Home\n- thread: S7 (michi://node/t1)');
    noteAssistantContextSent('a');
    expect(getAssistantComposer('a').attachments).toEqual([]);
    expect(pendingAssistantContext('a')).toBeNull();
  });

  it('removes one chip and keeps state per node', () => {
    addAssistantAttachments('a', [{ kind: 'thread', id: 't1', title: 'one' }, { kind: 'block', id: 'b1', title: 'two' }]);
    removeAssistantAttachment('a', { kind: 'thread', id: 't1' });
    expect(getAssistantComposer('a').attachments.map((i) => i.id)).toEqual(['b1']);
    expect(pendingAssistantContext('b')).toBeNull();
  });

  it('keeps the same state object when nothing changes', () => {
    setAssistantPage('a', { kind: 'home' });
    const before = getAssistantComposer('a');
    setAssistantPage('a', { kind: 'home' });
    addAssistantAttachments('a', []);
    expect(getAssistantComposer('a')).toBe(before);
  });

  it('holds requested sends until the pane takes them, once', () => {
    requestAssistantSend('a', '  Archive them  ');
    requestAssistantSend('a', '   ');
    requestAssistantSend('a', 'and then?');
    expect(getAssistantComposer('a').sends.map((s) => s.prompt)).toEqual(['Archive them', 'and then?']);
    expect(takeAssistantSends('a').map((s) => s.prompt)).toEqual(['Archive them', 'and then?']);
    expect(takeAssistantSends('a')).toEqual([]);
    expect(getAssistantComposer('a').sends).toEqual([]);
  });
});
