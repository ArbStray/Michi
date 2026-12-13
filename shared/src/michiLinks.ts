export const MICHI_NODE_LINK_PREFIX = 'michi://node/';
const MICHI_PAGE_LINK_PREFIX = 'michi://page/';

/**
 * A Michi conversation's link. Markdown that Michi renders shows it as a chip
 * that opens the conversation (frontend/src/state/assistant/assistantLinks.ts
 * parses it).
 */
export function michiNodeLink(nodeId: string): string {
  return `${MICHI_NODE_LINK_PREFIX}${encodeURIComponent(nodeId)}`;
}

/**
 * `[title](michi://node/<nodeId>)`, ready for an agent to copy into its answer.
 * Brackets would end the label early and line breaks would split it, so both go.
 */
export function michiNodeMarkdownLink(title: string | null | undefined, nodeId: string): string {
  const label = (title ?? '').replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim() || '(untitled)';
  return `[${label}](${michiNodeLink(nodeId)})`;
}

/** A Spaces page's link, or one block of it: Markdown that Michi renders shows it as a chip that opens the page. */
export function michiPageLink(pageId: string, blockId?: string): string {
  return `${MICHI_PAGE_LINK_PREFIX}${encodeURIComponent(pageId)}${blockId ? `?block=${encodeURIComponent(blockId)}` : ''}`;
}
