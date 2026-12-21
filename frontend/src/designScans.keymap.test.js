import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles, nameOf } from './designScans.shared';

// Typing, list navigation and Lightbox keys are not commands. Every other
// accelerator display reads state/keymap, never a second spelling of a default.
const typingOrList = new Set(['alt|enter', 'mod|enter', 'enter', 'mod|string(idx+1', 'alt|↑', 'alt|↓']);

describe('keymap display ownership', () => {
  it('does not handwrite command accelerators', () => {
    const found = [];
    for (const path of sourceFiles((name) => /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name))) {
      const name = nameOf(path);
      if (['lib/platform.ts', 'components/terminal/Lightbox.tsx', 'components/terminal/pages/settings/ShortcutsPane.tsx'].includes(name)) continue;
      const source = readSource(path)?.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) => comment.replace(/[^\n]/g, ' '));
      if (source === undefined) continue;
      for (const match of source.matchAll(/\bkbd\(([^\n]*?)\)/g)) {
        // Calls here have string literals, except palette row numbers.
        if (!match[1] || !/^['"]/.test(match[1].trim())) continue;
        const args = match[1].replaceAll(/[\s'"`]/g, '').toLowerCase().replaceAll(',', '|');
        if (typingOrList.has(args) || args.startsWith('mod|string(idx+1')) continue;
        found.push(`${name}:${source.slice(0, match.index).split('\n').length}: ${match[0]}`);
      }
      for (const match of source.matchAll(/(?:⌃|⌥|⇧)*⌘(?:[A-Z0-9,;]|\[|\]|\\)/g)) {
        if (match[0] === '⌘A') continue; // select all is outside the keymap
        found.push(`${name}:${source.slice(0, match.index).split('\n').length}: ${match[0]}`);
      }
    }
    expect(found, 'Read the command chord from useKeymap() and formatChord()').toEqual([]);
  });
});
