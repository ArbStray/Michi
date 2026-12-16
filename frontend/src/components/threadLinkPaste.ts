import type { Editor } from '@tiptap/react';
import { parseAssistantLink } from '../state/assistant/assistantLinks';
import { isVisibleConversationNode } from '../state/conversationVisibility';
import { hasMentionableContent, nodeMentionLabel, type MentionCandidates } from './mentionItems';

/**
 * A thread link (michi://node/<id>, what a thread's Copy link copies) pasted
 * alone becomes that thread's chip, the one @ inserts, so the agent reads the
 * thread. A link with anything else in the paste, one to a message
 * (`?message=`), one this window has no thread for, and one to the
 * conversation being written in stay text, as does a paste into code.
 */
export function pastedThreadChip(text: string, candidates: MentionCandidates | undefined, currentNodeId: string): { refId: string; label: string } | null {
  const link = parseAssistantLink(text.trim());
  if (link?.kind !== 'node' || link.messageId) return null;
  const node = candidates?.node?.(link.id);
  if (!node || node.deletedAt || node.kind !== 'chat' || !isVisibleConversationNode(node)) return null;
  if (node.nodeId === currentNodeId || !hasMentionableContent(node)) return null;
  return { refId: node.nodeId, label: nodeMentionLabel(node) };
}

/** Quick test before the candidates are read: only a paste that is one michi:// node link can become a chip. */
const NODE_LINK_RE = /^\s*michi:\/\/node\/\S+\s*$/i;

/** Pastes a thread link as its chip; true when it did, false to leave the paste to the editor. */
export function pasteThreadLink(editor: Editor, event: ClipboardEvent, candidates: () => MentionCandidates | undefined, currentNodeId: string): boolean {
  const data = event.clipboardData;
  if (!data || data.files.length > 0) return false;
  const text = data.getData('text/plain');
  if (!NODE_LINK_RE.test(text)) return false;
  const { $from } = editor.state.selection;
  if ($from.parent.type.spec.code || editor.isActive('code')) return false;
  const chip = pastedThreadChip(text, candidates(), currentNodeId);
  if (!chip) return false;
  event.preventDefault();
  const before = $from.nodeBefore;
  const spaced = !!before && before.isText && !/\s$/.test(before.text ?? '');
  editor.chain().focus().insertContent([
    ...(spaced ? [{ type: 'text', text: ' ' }] : []),
    { type: 'mention', attrs: { refId: chip.refId, label: chip.label, kind: 'node' } },
    { type: 'text', text: ' ' },
  ]).run();
  return true;
}
