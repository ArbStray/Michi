import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Running is told by its spinner in the running colour; its words stay in the
// ink, apart from the failed words on every palette (tokens.test.ts "Bot task
// states"). Bone runs in its rust accent, which sat close to its failed crimson.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'botTasks.css'), 'utf8');

/** The variable the rule for exactly this selector list paints its text with. */
function colorOf(selector) {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at)).match(/(?:^|[\s{;])color:\s*var\((--[\w-]+)\)/)?.[1] ?? null;
}

describe('Bot task state colours', () => {
  it('writes a running task’s words in the ink and a failed one’s in the danger text', () => {
    const running = [
      ".bot-task-row__end[data-place='step']",
      ".bot-task-receipt__end[data-place='step']",
      ".bot-task-detail__state[data-state='running'],\n.bot-task-detail__state[data-state='asking_bot']",
    ];
    const failed = [
      ".bot-task-row__sub[data-tone='failed']",
      ".bot-task-receipt[data-state='failed'] .bot-task-receipt__end",
      ".bot-task-detail__state[data-state='failed']",
    ];
    for (const selector of running) expect(colorOf(selector), selector).toBe('--term-mid');
    for (const selector of failed) expect(colorOf(selector), selector).toBe('--term-danger-text');
  });

  it('turns the running spinner in the running colour', () => {
    expect(colorOf(".bot-task-mark[data-state='running'],\n.bot-task-mark[data-state='asking_bot']")).toBe('--term-run');
  });
});
