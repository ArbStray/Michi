import { useCallback, useEffect, useRef, useState } from 'react';
import { DICTATION_DEFAULT_LANGUAGE, DICTATION_SHORTCUT_EVENT, type DictationErrorCode, type DictationLanguage, type DictationShortcutDetail } from 'michi-shared';
import type { beginDictationEdit } from '../lib/dictation/editor';
import { isImeComposing } from '../lib/ime';
import { dictationRelay } from '../services/api/dictation';
import { DictationSession, type DictationPhase } from './dictationController';

export function useComposerDictation(base: string | undefined, focused: boolean, focusedPane: string | null,
  beginEdit: () => ReturnType<typeof beginDictationEdit> | undefined, send: () => void, phone: boolean,
  language: DictationLanguage = DICTATION_DEFAULT_LANGUAGE) {
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [error, setError] = useState<DictationErrorCode | null>(null);
  const [notEnabled, setNotEnabled] = useState(false);
  const session = useRef<DictationSession | null>(null);
  const callbacks = useRef({ beginEdit, send, language });
  callbacks.current = { beginEdit, send, language };
  useEffect(() => {
    let live = true;
    setNotEnabled(false);
    setError(null);
    if (base) void dictationRelay(base).then(({ status }) => {
      if (live) setNotEnabled(!status.available && status.code === 'not_enabled');
    }, () => {});
    return () => { live = false; session.current?.cancel(); };
  }, [base]);

  const act = useCallback((action: DictationShortcutDetail['action']) => {
    const current = session.current;
    if (current) {
      if (action === 'cancel') current.cancel();
      if (action === 'stop' || action === 'toggle') void current.finish();
      return;
    }
    if (action !== 'toggle' && action !== 'start') return;
    if (!base) return;
    // The field's editor loads lazily, and a toolbar can show before it: a
    // press before it is ready still listens, and the text lands at the caret
    // once the editor is there (at the first words, about a second later).
    let edit = callbacks.current.beginEdit();
    const started = new DictationSession(base, {
      transcript(id, text, final) { edit ??= callbacks.current.beginEdit(); edit?.transcript(id, text, final); },
      clear() { edit?.clear(); },
      error(code) { setNotEnabled(code === 'not_enabled'); setError(code); },
      phase(value) { if (value === 'idle') session.current = null; setPhase(value); },
      send: () => callbacks.current.send(),
    }, callbacks.current.language);
    session.current = started;
    void started.start();
  }, [base]);

  useEffect(() => {
    const shortcut = (event: Event) => {
      const { action } = (event as CustomEvent<DictationShortcutDetail>).detail;
      const owner = DictationSession.current;
      if (owner ? session.current === owner : focused) {
        event.stopImmediatePropagation();
        act(action);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (phone || !session.current || session.current !== DictationSession.current || isImeComposing(event)) return;
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') session.current.cancel();
      else void session.current.finish(true);
    };
    const visibility = () => {
      if (document.hidden) { session.current?.cancelSend(); void session.current?.finish(); }
    };
    window.addEventListener(DICTATION_SHORTCUT_EVENT, shortcut);
    // On document, after the shortcut's window listener: ⌥↩ just after Right ⌥
    // cancels the dictation that press began, and stays Steer.
    document.addEventListener('keydown', key, true);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener(DICTATION_SHORTCUT_EVENT, shortcut);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [focused, phone, act]);
  useEffect(() => () => { session.current?.cancelSend(); void session.current?.finish(); }, [focusedPane]);
  return { phase, error, notEnabled, toggle: () => act('toggle'), dismiss: () => setError(null), finishAndSend: () => session.current?.finish(true) };
}
