/**
 * The SDK user messages a Claude turn sends: plain text, text with image
 * blocks, or a skill command with the turn's own text before it.
 */
import { randomUUID } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { readInlineImages, type ResolvedAttachment } from '../../core/attachments';

export interface ClaudeImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: string; data: string };
}

/**
 * When there are image attachments, send the turn as a stream-json content
 * array (text block + image blocks) instead of a plain string. The claude CLI
 * accepts the same content-block schema as the Messages API. With no images,
 * the plain-string form is preserved so nothing changes for text-only turns.
 */
export function userEnvelope(text: string, imageBlocks: ClaudeImageBlock[] = [], human = false): SDKUserMessage {
  const content = imageBlocks.length > 0
    ? [{ type: 'text' as const, text }, ...imageBlocks]
    : text;
  return userMessage(content, human);
}

export type ClaudeUserContent = string | Array<{ type: 'text'; text: string } | ClaudeImageBlock>;

export function userMessage(content: ClaudeUserContent, human: boolean): SDKUserMessage {
  // A person typed this prompt (and ClaudeCliFlags.humanOrigin is on). The CLI
  // gates prompt keywords that launch background work (e.g. `ultracode` →
  // Workflow) on a human origin.
  const origin: Pick<SDKUserMessage, 'origin'> = human ? { origin: { kind: 'human' } } : {};
  return { type: 'user', message: { role: 'user', content: content as SDKUserMessage['message']['content'] }, parent_tool_use_id: null, session_id: '', uuid: randomUUID(), ...origin };
}

/**
 * The CLI runs a message as a command when its last content block is text
 * starting with '/' (no leading whitespace). Anything after the command
 * would become the skill's arguments, so the turn's other text and its
 * images come first: they reach the model in the same turn as the skill.
 */
export function skillCommandContent(context: string, imageBlocks: ClaudeImageBlock[], command: string): ClaudeUserContent {
  if (!context && imageBlocks.length === 0) return command;
  return [...(context ? [{ type: 'text' as const, text: context }] : []), ...imageBlocks, { type: 'text' as const, text: command }];
}

/**
 * The text a skill turn sends before its command: the model prefix and
 * first-turn preamble, the turn's own text other than the skill's
 * arguments, then the reminder and attachment note. Each prefix part ends
 * in a separator, which leads into nothing when the turn has no text of
 * its own.
 */
export function skillContextBlock(prefix: string, context: string, suffix: string): string {
  return ((context ? prefix + context : prefix.replace(/\n\n---\n\n$/, '')) + suffix).trim();
}

export async function buildClaudeImageBlocks(images: ResolvedAttachment[], signal: AbortSignal): Promise<ClaudeImageBlock[]> {
  return (await readInlineImages(images, { signal })).map(({ mimeType, data }) => ({
    type: 'image', source: { type: 'base64', media_type: mimeType, data },
  }));
}
