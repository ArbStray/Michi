import { useCallback, useState, type FocusEvent, type RefObject } from 'react';
import type { MentionEditorHandle } from '../MentionEditor';
import { HoverTip } from '../ui/Popover';
import { DictationNotice, dictationCopy } from './DictationNotice';
import { MicIcon } from './icons';
import { composerGlyphPx } from './PaneComposerToolbarLeft';
import { IconBtn } from './primitives';
import type { DictationLanguage } from 'michi-shared';
import { dictationShortcutTip, type DictationShortcut } from '../../lib/dictationShortcut';
import { useComposerDictation } from '../../state/useComposerDictation';

/** What the mic shows: the session's phase and the shortcut its tip names. */
export interface DictationButtonState {
  listening: boolean;
  finishing: boolean;
  notEnabled: boolean;
  toggle: () => void;
  /** e.g. "hold Right ⌥"; absent on a phone, which has no hover. */
  shortcut?: string;
}

/** The composer mic, the same in every composer: a toolbar icon button that
 * sits just before the send control, sized by the toolbar's glyph table. */
export function DictationButton({ dictation, phone }: { dictation: DictationButtonState; phone: boolean }) {
  const label = dictation.listening ? 'Stop dictation' : 'Dictate';
  const tip = dictation.notEnabled ? dictationCopy.not_enabled
    : dictation.finishing ? 'Finishing dictation…'
      : dictation.shortcut ? `${label} · ${dictation.shortcut}` : label;
  return (
    <HoverTip label={tip}>
      <IconBtn className="t-toolbar-chip composer-dictate" aria-label={label}
        aria-pressed={dictation.listening} aria-disabled={dictation.notEnabled || dictation.finishing || undefined}
        aria-busy={dictation.finishing || undefined}
        // Keep focus where it is: on a phone a tap must not raise the keyboard.
        onMouseDown={event => { event.preventDefault(); event.stopPropagation(); }} onClick={dictation.toggle}>
        <MicIcon size={composerGlyphPx('dictate', phone)} aria-hidden="true" />
      </IconBtn>
    </HoverTip>
  );
}

/**
 * One wiring of composer dictation for TPane, ManageComposer (Home, Digest,
 * WorkspaceManage) and NewChatSheet: the session, the mic's state, the error
 * line for the composer's pre-blocks, and a send that finishes dictation first.
 * `base` undefined (no workspace, read-only) hides the mic.
 */
export function useDictationControls({ base, focused, focusedPane = null, editorRef, send, phone, shortcut, language }: {
  base: string | undefined;
  /** Whether shortcut presses belong to this composer. */
  focused: boolean;
  focusedPane?: string | null;
  editorRef: RefObject<MentionEditorHandle | null>;
  send: () => void;
  phone: boolean;
  /** The dictation shortcut pref, which the tip names; the default when absent. */
  shortcut?: DictationShortcut;
  /** The dictation language pref; automatic when absent. */
  language?: DictationLanguage;
}) {
  const dictation = useComposerDictation(base, focused, focusedPane, () => editorRef.current?.beginDictation?.(), send, phone, language);
  const active = dictation.phase !== 'idle';
  const listening = dictation.phase === 'listening';
  const button: DictationButtonState | undefined = base ? {
    listening, finishing: dictation.phase === 'finishing', notEnabled: dictation.notEnabled, toggle: dictation.toggle,
    shortcut: phone ? undefined : dictationShortcutTip(shortcut),
  } : undefined;
  const notice = dictation.error ? <DictationNotice code={dictation.error} dismiss={dictation.dismiss} /> : null;
  /** Enter or Send while dictating: finish, and send once the final arrives. */
  const submitOr = useCallback((submit: () => void) => () => {
    if (active) void dictation.finishAndSend(); else submit();
  }, [active, dictation]);
  return { ...dictation, active, listening, button, notice, submitOr };
}

/** For composers that are not panes: shortcuts belong to the one holding focus. */
export function useFocusWithin() {
  const [focused, setFocused] = useState(false);
  const onFocus = useCallback(() => setFocused(true), []);
  const onBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
  }, []);
  return { focused, onFocus, onBlur };
}
