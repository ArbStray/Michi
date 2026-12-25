/**
 * A saved page's notes handed to a conversation (docs/features/unified-pages.md,
 * "Add to chat"): the person's open notes become comments in its composer, as
 * a file pane's Comment does, so each travels with its passage and can be
 * edited or dropped there before the message goes. Notes the conversation
 * already has, waiting or sent, are left out. Pure: PageView draws from it.
 */
import type { PageBlock } from 'michi-shared';
import type { ChatNodeState, PendingComment, Project } from '../../../state/chatTypes';
import type { PagePaneItem } from '../../../state/paneItems';
import { isFileFeedbackTargetValid, type FileFeedbackTarget } from '../../../state/fileFeedback';
import type { QuoteSource } from '../../../lib/quoteSource';
import { anchorQuote, anchorSpot } from '../../../lib/noteAnchors';
import { isAgentNote, isDone, noteAnchor, noteText } from './noteModel';

export type NoteComment = Pick<PendingComment, 'quotedText' | 'body'> & { source: QuoteSource };

/** The file or link the notes are about, as a comment names it. */
interface NotedFile { name: string; filePath: string }

function noteComment(note: PageBlock, file: NotedFile): NoteComment {
  const anchor = noteAnchor(note);
  const spot = anchorSpot(anchor);
  return {
    quotedText: anchorQuote(anchor),
    body: noteText(note).trim(),
    source: {
      type: 'artifact',
      ...file,
      ...(anchor?.kind === 'text' ? {
        selector: { exact: anchor.exact, ...(anchor.prefix ? { prefix: anchor.prefix } : {}), ...(anchor.suffix ? { suffix: anchor.suffix } : {}) },
      } : {}),
      ...(spot ? { spot } : {}),
    },
  };
}

const commentKey = (comment: Pick<PendingComment, 'quotedText' | 'body' | 'source'>) =>
  JSON.stringify([comment.source?.filePath, comment.source?.spot, comment.quotedText.trim(), comment.body.trim()]);

/** The person's open notes the conversation does not have yet, oldest first. */
export function notesForChat(
  notes: readonly PageBlock[],
  file: NotedFile,
  chat: Pick<ChatNodeState, 'messages' | 'pendingComments' | 'pendingQueued'>,
): NoteComment[] {
  const has = new Set([
    ...(chat.pendingComments ?? []),
    ...(chat.pendingQueued ?? []).flatMap((queued) => queued.comments ?? []),
    ...chat.messages.flatMap((message) => message.comments ?? []),
  ].map(commentKey));
  return notes
    .filter((note) => !isDone(note) && !isAgentNote(note))
    .map((note) => noteComment(note, file))
    .filter((comment) => comment.body && !has.has(commentKey(comment)));
}

/**
 * The conversation a page's notes go to: the one it was opened from while that
 * is on screen, else one open beside it, else where it was opened from, else
 * the thread's first. Null outside a thread, and for another workspace's page,
 * whose path means nothing there.
 */
export function notesChatTarget(
  item: PagePaneItem,
  openPanes: readonly string[],
  projects: readonly Project[],
  nodes: Readonly<Record<string, ChatNodeState>>,
): FileFeedbackTarget | null {
  const { treeId, projectId, backendConnectionId, originChatNodeId: origin } = item;
  if (!treeId || item.workspaceId !== projectId) return null;
  const root = projects.find((project) => project.id === projectId)?.trees.find((tree) => tree.id === treeId)?.rootNodeId;
  const order = [origin && openPanes.includes(origin) ? origin : undefined, ...openPanes, origin, root];
  for (const nodeId of order) {
    if (!nodeId) continue;
    const target = { backendConnectionId, projectId, treeId, nodeId };
    if (isFileFeedbackTargetValid(target, projects, nodes)) return target;
  }
  return null;
}
