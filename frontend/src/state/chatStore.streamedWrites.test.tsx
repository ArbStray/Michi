import { vi } from 'vitest';

vi.mock('../services/api', () => ({
  __esModule: true,
  listAgentModes: () => Promise.resolve({ availableModes: [], defaultModeId: null }),
  fetchAgentStatus: () => Promise.resolve(null),
  fetchPrefs: () => Promise.resolve(null),
  savePrefs: () => Promise.resolve(),
  deleteWorkspace: () => Promise.resolve({ ok: true }),
  setChatMode: () => Promise.resolve('fake-chat'),
  respondToPermission: () => Promise.resolve({ ok: true }),
  warmCwd: () => Promise.resolve({ ok: true }),
  subscribeChat: vi.fn(() => () => {}),
  subscribeBackground: vi.fn(() => () => {}),
  cancelChat: () => Promise.resolve(),
  ensureSession: vi.fn(),
  streamMessage: vi.fn(),
}));

// jsdom lacks matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

import { render, renderHook, act } from '@testing-library/react';
import React from 'react';
import {
  ChatProvider, UNWATCHED_STREAM_RENDER_MS, useChatActions, useChatNode, useChatNodeReader, useChatNodesSnapshot, useNodesSelector,
} from './chatStore';
import type { ChatAction, ChatNodeState } from './chatTypes';
import MergeBanner from '../components/terminal/MergeBanner';
import { NodeChangeTracker } from './nodeChanges';
import { PrefsProvider } from './prefs';

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

// The streamed answer's text (block-first: chunks append to answer blocks).
const reply = (node: ChatNodeState | undefined) => {
  const message = node?.messages.find((m) => m.id === 'n1-a0');
  return message ? (message.blocks ?? []).map((block) => ('rawText' in block ? block.rawText : '')).join('') : null;
};
const chunk = (text: string) => ({ type: 'chunk', nodeId: 'n1', assistantId: 'n1-a0', text }) as ChatAction;

function start(dispatch: (action: ChatAction) => void) {
  act(() => dispatch({ type: 'create', nodeId: 'n1', projectId: 'p1' } as ChatAction));
  act(() => dispatch({ type: 'user-send', nodeId: 'n1', assistantId: 'n1-a0', userText: 'hi' } as ChatAction));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('streamed writes', () => {
  // A reply streaming in a thread nobody has open: the sidebar and Home read
  // the whole map, and need its turn's start and end, not each token.
  it('to a node nobody subscribes to are read at once and render together after UNWATCHED_STREAM_RENDER_MS', () => {
    const { result } = renderHook(
      () => ({
        dispatch: useChatActions().dispatch,
        read: useChatNodeReader(),
        rendered: useNodesSelector((nodes) => reply(nodes.n1)),
      }),
      { wrapper },
    );
    start(result.current.dispatch);
    const before = result.current.rendered;

    act(() => { for (const text of ['a', 'b', 'c']) result.current.dispatch(chunk(text)); });
    expect(reply(result.current.read('n1'))).toBe(`${before ?? ''}abc`);
    act(() => { vi.advanceTimersByTime(UNWATCHED_STREAM_RENDER_MS - 1); });
    expect(result.current.rendered).toBe(before);

    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.rendered).toBe(`${before ?? ''}abc`);
  });

  it('to a node someone subscribes to render in the next animation frame', () => {
    const { result } = renderHook(
      () => ({ dispatch: useChatActions().dispatch, shown: useChatNode('n1') }),
      { wrapper },
    );
    start(result.current.dispatch);
    const before = reply(result.current.shown) ?? '';

    act(() => { for (const text of ['a', 'b']) result.current.dispatch(chunk(text)); });
    act(() => { vi.advanceTimersByTime(20); });
    expect(reply(result.current.shown)).toBe(`${before}ab`);
  });

  // Each key typed in a composer writes the draft and asks for a prewarm.
  it('stay held when a composer asks for its session', () => {
    const { result } = renderHook(
      () => ({ dispatch: useChatActions().dispatch, prewarm: useChatActions().prewarmSession, shown: useChatNode('n1') }),
      { wrapper },
    );
    act(() => result.current.dispatch({ type: 'create', nodeId: 'n1', projectId: 'p1' } as ChatAction));
    const note = vi.spyOn(NodeChangeTracker.prototype, 'note');
    for (const value of ['h', 'hi']) {
      act(() => { result.current.dispatch({ type: 'set-composer-draft', nodeId: 'n1', draft: { value, mentions: [] } }); result.current.prewarm('n1'); });
    }
    act(() => { vi.advanceTimersByTime(20); });
    expect(result.current.shown?.composerDraft?.value).toBe('hi');
    expect(note).not.toHaveBeenCalled();
  });

  // A frame of an open pane's stream must not copy the map or render
  // ChatProvider: both walk every node of every workspace (4,474 on
  // 2026-12-21), sixty or a hundred and twenty times a second.
  it('to a node someone subscribes to render it in the next frame without building the map; whole-map readers follow together', () => {
    const { result } = renderHook(
      () => ({
        dispatch: useChatActions().dispatch,
        shown: useChatNode('n1'),
        rendered: useNodesSelector((nodes) => reply(nodes.n1)),
      }),
      { wrapper },
    );
    start(result.current.dispatch);
    const before = reply(result.current.shown) ?? '';
    const note = vi.spyOn(NodeChangeTracker.prototype, 'note');

    act(() => { for (const text of ['a', 'b']) result.current.dispatch(chunk(text)); });
    act(() => { vi.advanceTimersByTime(20); });
    expect(reply(result.current.shown)).toBe(`${before}ab`);
    expect(note).not.toHaveBeenCalled();
    expect(result.current.rendered ?? '').toBe(before);

    act(() => { result.current.dispatch(chunk('c')); });
    act(() => { vi.advanceTimersByTime(20); });
    expect(reply(result.current.shown)).toBe(`${before}abc`);
    expect(note).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(UNWATCHED_STREAM_RENDER_MS); });
    expect(result.current.rendered).toBe(`${before}abc`);
    expect(note.mock.calls.map(([, , ids]) => ids)).toEqual([['n1'], ['n1']]);
  });

  // Every pane renders the merge banner, so a streaming pane renders it each
  // frame: it selects from the published map instead of reading the map.
  it('to an open pane build no map for the banners it renders each frame', () => {
    let dispatch!: (a: ChatAction) => void;
    function Pane() {
      dispatch = useChatActions().dispatch;
      useChatNode('n1');
      return <MergeBanner nodeId="n1" />;
    }
    render(<Pane />, { wrapper });
    start(dispatch);
    const note = vi.spyOn(NodeChangeTracker.prototype, 'note');

    act(() => { dispatch(chunk('a')); });
    act(() => { vi.advanceTimersByTime(20); });
    act(() => { dispatch(chunk('b')); });
    act(() => { vi.advanceTimersByTime(20); });
    expect(note).not.toHaveBeenCalled();
  });

  // Each copy of the map walks every node of every workspace: 0.9 ms at
  // 3,300 nodes, past V8's fast-property limit.
  it('enter the map in one write when it is next read, not one per action', () => {
    const { result } = renderHook(
      () => ({ dispatch: useChatActions().dispatch, snapshot: useChatNodesSnapshot }),
      { wrapper },
    );
    start(result.current.dispatch);
    const note = vi.spyOn(NodeChangeTracker.prototype, 'note');

    act(() => { for (const text of ['a', 'b', 'c', 'd']) result.current.dispatch(chunk(text)); });
    expect(note).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(UNWATCHED_STREAM_RENDER_MS); });
    // The node change tracker and the status index's own tracker: one map each.
    expect(note.mock.calls.map(([, , ids]) => ids)).toEqual([['n1'], ['n1']]);
  });

  it('show in a structural write that follows them', () => {
    const { result } = renderHook(
      () => ({ dispatch: useChatActions().dispatch, read: useChatNodeReader(), rendered: useNodesSelector((nodes) => nodes.n1?.status) }),
      { wrapper },
    );
    start(result.current.dispatch);
    act(() => {
      result.current.dispatch(chunk('a'));
      result.current.dispatch({ type: 'done', nodeId: 'n1', assistantId: 'n1-a0' } as ChatAction);
    });
    expect(result.current.rendered).toBe('idle');
    expect(reply(result.current.read('n1'))).toContain('a');
  });
});
