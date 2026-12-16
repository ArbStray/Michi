import { artifactHasImagePreview, type AgentModelInfo } from 'michi-shared';

/**
 * The pending attachments the next send's model cannot read, and why: held
 * before the send (UX-RV-02), not reported after it. Only a model whose own
 * catalog lists no image input (AgentModelInfo.imageInput false) holds
 * images; a model the catalog says nothing about, and every other file
 * (runtimes hand those over as paths), go as they are.
 */
export interface AttachmentModelBlock {
  ids: ReadonlySet<string>;
  /** "GPT-5 Codex can’t read images" */
  reason: string;
  /** "Remove image", "Remove images" */
  removeLabel: string;
}

/** An attachment the runtimes hand over as an image (runtime/src/core/attachments.ts IMAGE_EXTENSIONS), by its path. */
export function isImageAttachment(item: { name: string; absPath?: string }): boolean {
  return artifactHasImagePreview(item.absPath || item.name);
}

/** What the send plate's tip says while a block holds the send. */
export const ATTACHMENT_BLOCK_SEND_TIP = 'Remove the image or switch model';

export function attachmentModelBlock(model: AgentModelInfo | undefined, modelLabel: string,
  attachments: ReadonlyArray<{ id: string; name: string; absPath?: string }>): AttachmentModelBlock | null {
  if (model?.imageInput !== false) return null;
  const images = attachments.filter(isImageAttachment);
  if (images.length === 0) return null;
  return {
    ids: new Set(images.map((item) => item.id)),
    reason: `${modelLabel || model.id} can’t read images`,
    removeLabel: images.length === 1 ? 'Remove image' : 'Remove images',
  };
}
