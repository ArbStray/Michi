// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

type Target = { transcript(id: string, text: string, final: boolean): void; phase(value: string): void };
const sessions = vi.hoisted(() => [] as Array<{ target: Target; start: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; finish: ReturnType<typeof vi.fn> }>);
vi.mock('../services/api/dictation', () => ({ dictationRelay: vi.fn(async () => ({ base: '/api', status: { available: true } })) }));
vi.mock('./dictationController', () => ({
  DictationSession: class Session {
    static current: unknown = null;
    start = vi.fn(async () => { Session.current = this; });
    cancel = vi.fn(() => { Session.current = null; this.target.phase('idle'); });
    cancelSend = vi.fn(); finish = vi.fn(async () => {});
    constructor(_base: string, public target: Target) { sessions.push(this); }
  },
}));
import { useComposerDictation } from './useComposerDictation';
import { useDictationShortcut } from '../hooks/useDictationShortcut';

beforeEach(() => { sessions.length = 0; });

it('a press before the lazy editor loads still listens, and its text lands once the editor is there', async () => {
  const edit = { transcript: vi.fn(), clear: vi.fn() };
  const beginEdit = vi.fn().mockReturnValueOnce(undefined).mockReturnValue(edit);
  const { result } = renderHook(() => useComposerDictation('/api', true, null, beginEdit, vi.fn(), false));
  act(() => { result.current.toggle(); });
  expect(sessions).toHaveLength(1);
  expect(sessions[0].start).toHaveBeenCalledOnce();
  sessions[0].target.transcript('r', '听写', false);
  expect(beginEdit).toHaveBeenCalledTimes(2);
  expect(edit.transcript).toHaveBeenCalledWith('r', '听写', false);
});

it('⌥↩ right after Right ⌥ cancels the dictation that press began and stays Steer', () => {
  // The composer's listener is added first, as on a first mount, where children's effects run before the shell's.
  renderHook(() => useComposerDictation('/api', true, null, () => undefined, vi.fn(), false));
  renderHook(() => useDictationShortcut());
  const key = (type: string, code: string) => {
    const event = new KeyboardEvent(type, { code, key: code === 'Enter' ? 'Enter' : 'Alt', altKey: true, bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(event); });
    return event;
  };
  key('keydown', 'AltRight');
  expect(sessions[0].start).toHaveBeenCalledOnce();
  expect(key('keydown', 'Enter').defaultPrevented).toBe(false);
  expect(sessions[0].cancel).toHaveBeenCalledOnce();
  expect(sessions[0].finish).not.toHaveBeenCalled();
});
