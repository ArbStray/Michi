import { describe, expect, it } from 'vitest';
import { attachmentModelBlock } from './attachmentModelBlock';

const image = { id: 'a1', name: 'shot.png', absPath: '/w/.attachments/shot.png' };
const file = { id: 'a2', name: 'notes.txt', absPath: '/w/.attachments/notes.txt' };

describe('attachmentModelBlock', () => {
  it('holds the images a model whose catalog lists no image input can’t read, never other files', () => {
    expect(attachmentModelBlock({ id: 'gpt-5-codex', imageInput: false }, 'GPT-5 Codex', [image, file])).toEqual({
      ids: new Set(['a1']), reason: 'GPT-5 Codex can’t read images', removeLabel: 'Remove image',
    });
    expect(attachmentModelBlock({ id: 'm', imageInput: false }, '', [image, { ...image, id: 'a3' }])?.removeLabel).toBe('Remove images');
    expect(attachmentModelBlock({ id: 'm', imageInput: false }, '', [file])).toBeNull();
  });

  it('lets everything go when the catalog says nothing, or there is no model yet', () => {
    expect(attachmentModelBlock({ id: 'claude-sonnet' }, 'Sonnet', [image])).toBeNull();
    expect(attachmentModelBlock(undefined, '', [image])).toBeNull();
  });
});
