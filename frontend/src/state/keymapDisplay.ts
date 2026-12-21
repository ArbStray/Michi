import { formatChord } from '../lib/chord';
import { useKeymap, type KeymapCommandId, type ResolvedKeymap } from './keymap';

/** No key means no key cap, in menus, tooltips and the palette alike. */
export function commandKey(keymap: ResolvedKeymap, id: KeymapCommandId): string | undefined {
  const chord = keymap.chordOf(id);
  return chord ? formatChord(chord) : undefined;
}

export function useCommandKey(): (id: KeymapCommandId) => string | undefined {
  const keymap = useKeymap();
  return (id) => commandKey(keymap, id);
}
