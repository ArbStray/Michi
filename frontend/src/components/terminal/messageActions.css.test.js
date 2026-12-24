import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// MessageBlock keeps no hover state: index.css alone shows a message's
// actions, so a pointer over a message, even a streaming one, commits no
// render. Read from disk: vitest stubs CSS imports.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../index.css'), 'utf8');
const TAP_CONTROLS = "a[href], button, input, select, textarea, summary, [role='button'], [data-mention], [data-tap-target]";
// A message steered into a turn shows inside its reply (steerPlacement): its
// actions wait until its own frame is hovered, not just the reply around it.
const EVERY_FRAME_HOVERED = ':not(.terminal-message-frame:not(:hover) .t-msg-actions)';

describe('message actions', () => {
  it('rest hidden and show while their message is hovered', () => {
    expect(css).toMatch(/\n\.t-msg-actions \{\s*opacity: 0;\s*pointer-events: none;/);
    expect(css).toContain(`@media (hover: hover) {\n  .terminal-message-frame:hover .t-msg-actions${EVERY_FRAME_HOVERED} {\n    opacity: 1;\n    pointer-events: auto;`);
    // A user message's row floats over the next line: only its shown buttons take pointers.
    expect(css).toContain('.t-user-msg-actions { pointer-events: none; }');
    // A line from elsewhere sits at the left: its row floats from that edge.
    expect(css).toMatch(/\.terminal-message-frame\[data-role='user'\] \.t-user-msg-actions--start \{\s*right: auto;\s*left: 0;/);
  });

  it('stay shown under the latest answer only on touch and in the phone layout (owner 2026-12-22)', () => {
    const pinned = "[data-msg-actions='pinned'] > .t-msg-actions {";
    expect(css.split(pinned)).toHaveLength(2);
    // Except a line that counts a finished roster: that count stays shown (owner 2026-12-15, kept 2026-12-23).
    expect(css).toMatch(/\n\[data-msg-actions='pinned'\] > \.t-msg-actions:has\(\.t-answer-meta__agents\) \{\s*opacity: 1;\s*pointer-events: auto;/);
    expect(css).toContain(`@media (hover: none), (max-width: 700px), (pointer: coarse) and (max-height: 500px) {\n  ${pinned}\n    opacity: 1;\n    pointer-events: auto;`);
    // Keyboard focus shows them as the pointer does, so a hidden row is never a dead end.
    expect(css).toContain(".terminal-message-frame[data-role='assistant']:has(:focus-visible) .t-msg-actions,\n.t-msg-actions:has(:focus-visible) {\n  opacity: 1;\n  pointer-events: auto;");
  });

  it('leave a tap on a control in the message to the control on a touch screen, and stay up for a tap on themselves', () => {
    expect(css).toContain(`@media (hover: none) {\n  .terminal-message-frame:hover:not(:has(:is(${TAP_CONTROLS}):not(.t-msg-actions *):hover))\n    .t-msg-actions${EVERY_FRAME_HOVERED} {`);
  });
});
