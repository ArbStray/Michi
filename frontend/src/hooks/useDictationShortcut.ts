import { useEffect } from 'react';
import { isImeComposing } from '../lib/ime';
import { DICTATION_CHORD_WINDOW_MS, DICTATION_SHORTCUT_EVENT, type DictationShortcutDetail } from 'michi-shared';
import { DEFAULT_DICTATION_SHORTCUT, eventModifiers, modifierForCode, parseDictationShortcut, type DictationShortcut } from '../lib/dictationShortcut';

function dispatch(action: DictationShortcutDetail['action']) {
  window.dispatchEvent(new CustomEvent<DictationShortcutDetail>(DICTATION_SHORTCUT_EVENT, { detail: { action } }));
}

/**
 * Hold: the press starts dictation and the release ends it. Toggle: each press
 * flips it. A lone modifier (Right ⌥) can still turn out to be a chord such as
 * ⌥↩ Steer, so in Toggle its release is the press, unless another key or a
 * click came in between, and in Hold it starts at once and a chord within
 * DICTATION_CHORD_WINDOW_MS cancels what it began.
 */
export function useDictationShortcut({ key, mode }: DictationShortcut = DEFAULT_DICTATION_SHORTCUT) {
  useEffect(() => {
    const binding = parseDictationShortcut(key);
    if (!binding) return;
    const pressed = new Set<string>();
    let holding = false;
    /** The lone modifier is down and nothing has been pressed with it. */
    let alone = false;
    /** Pending while a lone-modifier hold may still be a chord. */
    let young: ReturnType<typeof setTimeout> | undefined;
    function reset() {
      clearTimeout(young);
      young = undefined;
      holding = false;
      alone = false;
    }
    function end(released: boolean) {
      if (holding) dispatch(young ? 'cancel' : 'stop');
      else if (released && alone && mode === 'toggle') dispatch('toggle');
      reset();
    }
    function interrupt() {
      alone = false;
      if (!young) return;
      reset();
      dispatch('cancel');
    }
    function down(event: KeyboardEvent) {
      if (!binding || (event.target instanceof Element && event.target.closest('[data-dictation-recording]'))) return;
      if (isImeComposing(event)) { if (event.code !== binding.code) interrupt(); return; }
      if (event.code === 'Escape' && document.documentElement.dataset.dictating === 'on') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) { reset(); dispatch('cancel'); }
        return;
      }
      pressed.add(event.code);
      if (event.code !== binding.code) { interrupt(); return; }
      const mods = eventModifiers(event);
      if (binding.modifier) {
        if (event.repeat || pressed.size !== 1 || !mods.every(mod => mod === binding.modifier)) return;
        alone = true;
        if (mode !== 'hold') return;
        holding = true;
        young = setTimeout(() => { young = undefined; }, DICTATION_CHORD_WINDOW_MS);
        dispatch('start');
      } else if (mods.length === binding.mods.length && binding.mods.every(mod => mods.includes(mod))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) { holding = mode === 'hold'; dispatch(holding ? 'start' : 'toggle'); }
      }
    }
    function up(event: KeyboardEvent) {
      pressed.delete(event.code);
      // macOS can omit the letter's keyup when Command is released last.
      if (modifierForCode(event.code) === 'Meta') pressed.clear();
      const mod = modifierForCode(event.code);
      if (event.code === binding?.code || (mod && binding?.mods.includes(mod))) end(event.code === binding?.code);
    }
    function blur() { pressed.clear(); end(false); }
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('pointerdown', interrupt, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('pointerdown', interrupt, true);
      window.removeEventListener('blur', blur);
      end(false);
    };
  }, [key, mode]);
}
