import { describe, expect, it } from 'vitest';
import { BOT_TOOL } from 'michi-shared';
import { michiToolName, michiToolPhrase } from './michiToolCopy';

describe('Bot tool copy', () => {
  it.each(Object.values(BOT_TOOL))('%s has a human verb and object in every runtime spelling', name => {
    expect(michiToolName(name)).toBe(name);
    expect(michiToolName(`mcp____michi_internal____${name}`)).toBe(name);
    expect(michiToolPhrase(name, null)).toMatchObject({
      verb: expect.any(String), object: expect.any(String),
    });
    expect(michiToolPhrase(name, null)?.object).not.toContain('_');
  });

  it('names tasks and steps without displaying row identifiers', () => {
    expect(michiToolPhrase('open_task', { title: 'Keyboard', task_id: 'row-id' }))
      .toMatchObject({ verb: 'open', object: 'task “Keyboard”' });
    expect(michiToolPhrase('step_start', { text: 'Verify focus' }))
      .toMatchObject({ verb: 'start', object: 'step “Verify focus”' });
    expect(michiToolPhrase('say_to_task', { task_id: 'row-id' })?.object).not.toContain('row-id');
  });
});
