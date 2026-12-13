import { chatLabel } from './chatStore';
import type { ChatNodeState } from './chatTypes';
import { paneItemTitle, type PaneItem } from './paneItems';

/**
 * A pane's name on every surface that lists panes (captions, tabs, the phone
 * title and switcher, arrivals): a pane item's own title or its kind's name;
 * `override` for a conversation (the Assistant workspace names them all);
 * else the conversation's title, then its first message. An empty chat with
 * a parent is "New branch", as PaneArrivals heads it; a root, and a merge (which
 * has a parent too), stay chatLabel's "New thread". Empty when the conversation is gone; each surface supplies
 * its own last word.
 */
export function paneTitle(node: ChatNodeState | undefined, item: PaneItem | undefined, { override }: { override?: string } = {}): string {
  if (item) return paneItemTitle(item);
  if (override) return override;
  if (!node) return '';
  if (node.title) return node.title;
  if (node.parentNodeId && !node.mergeSources?.length && !node.messages.some((m) => m.role === 'user')) return 'New branch';
  return chatLabel(node);
}

/** The naming transition happens once a pane has an explicit title. */
export function paneTitlePhase(node: ChatNodeState | undefined, item?: PaneItem, override?: string): string {
  return (override || (item ? item.title : node?.title))?.trim() ? 'titled' : 'placeholder';
}
