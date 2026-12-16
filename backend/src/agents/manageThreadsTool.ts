/**
 * manage_threads: a chat renames, pins, archives, moves to Trash or restores
 * threads of its own workspace, or renames and pins the workspace. The open
 * Michi window showing the chat does it with the same actions as its menus
 * (frontend/src/state/executeThreadCommand.ts), so the window stays the one
 * writer of workspace structure and each change can be undone there. Moving
 * to Trash asks on a single-use card; so does every change in a turn that
 * read outside content.
 */
import { isSystemWorkspaceSettings, type ManageThreadsCommand, type ThreadOperation } from 'michi-shared';
import { anyCheckinNode } from '../assistant/identity';
import { deletionGroupNodes, getNode, getWorkspace, listNodes, listTrees } from '../services/dbRepository';
import { isTemporaryChat } from '../services/memory/temporaryChat';
import { userSentRunningTurn } from '../services/turnGuard';
import { urlOpenRequests } from '../services/urlOpenRequests';
import type { HostApprover } from './hostApproval';
import { declinedApprovalNext } from './singleUseApproval';
import { CodedToolError, codedErrorResult, jsonResult } from './tools/types';
import { chatEditNote, requireChatEdit, requireSameChatEditTurn } from './chatEditApproval';

export interface ManageThreadsCaller {
  workspaceId: string | null;
  nodeId: string | null;
  ownerUserId?: string | null;
  isAgentRun: boolean;
}
const operations: readonly ThreadOperation[] = ['rename', 'pin', 'unpin', 'archive', 'unarchive', 'trash', 'restore'];

/** Re-read after approval: neither the current conversation nor the approved title may have changed. */
function resolve(caller: ManageThreadsCaller, input: Record<string, unknown>): ManageThreadsCommand {
  if (caller.isAgentRun || !caller.nodeId || !caller.workspaceId) throw new Error('Only an ordinary chat can manage threads.');
  if (process.env.MICHI_CLOUD === '1' && !caller.ownerUserId) throw new Error('Missing workspace owner.');
  const workspace = getWorkspace(caller.workspaceId, caller.ownerUserId ?? undefined);
  const node = getNode(caller.nodeId);
  if (!workspace || workspace.deleted_at || workspace.archived_at || isSystemWorkspaceSettings(workspace.settings)) {
    throw new Error('This workspace is unavailable, archived, in Trash, or belongs to the assistant.');
  }
  const currentTree = listTrees(workspace.id).find(t => t.id === node?.tree_id);
  if (!node || node.workspace_id !== workspace.id || node.deleted_at || node.kind !== 'chat'
    || !currentTree || currentTree.archived_at || anyCheckinNode([node.id])) throw new Error('This conversation is not a writable ordinary chat.');
  if (isTemporaryChat(node.id)) throw new Error('Temporary chats cannot manage threads.');
  if (!userSentRunningTurn(node.id)) throw new Error('Only a turn sent by the user can manage threads.');
  const operation = input.operation as ThreadOperation;
  if (!operations.includes(operation) || !['thread', 'workspace'].includes(String(input.target))) {
    throw new Error('Pass target (thread or workspace) and a supported operation.');
  }
  const name = input.name;
  if (operation === 'rename' && (typeof name !== 'string' || !name.trim() || name.length > 500)) {
    throw new Error('Rename requires a non-empty name of at most 500 characters.');
  }
  const base = { kind: 'manage_threads' as const, callerNodeId: node.id, ...(operation === 'rename' ? { name: (name as string).trim() } : {}) };
  if (input.target === 'workspace') {
    if (operation !== 'rename' && operation !== 'pin' && operation !== 'unpin') throw new Error('Workspaces support rename, pin and unpin only.');
    return { ...base, target: 'workspace', operation };
  }
  const tree = listTrees(workspace.id).find(t => t.id === input.threadId);
  const root = tree && getNode(tree.root_node_id);
  if (!tree || !root || root.workspace_id !== workspace.id || root.kind !== 'chat') {
    throw new Error('Use a thread id (not a node id) from list_threads in this workspace.');
  }
  const members = listNodes(workspace.id, caller.ownerUserId ?? undefined).filter(n => n.tree_id === tree.id);
  if (anyCheckinNode(members.map(n => n.id)) || members.some(n => isTemporaryChat(n.id))) {
    throw new Error('Check-in, assistant and temporary threads cannot be managed.');
  }
  if ((operation === 'archive' || operation === 'trash') && members.some(n => n.id === node.id)) {
    throw new Error('Cannot archive or trash the thread containing this turn.');
  }
  if (operation === 'restore' ? !root.deleted_at || !root.deletion_group_id : !!root.deleted_at) {
    throw new Error(operation === 'restore' ? 'This thread is not in Trash.' : 'This thread is in Trash; restore it first.');
  }
  if (operation === 'restore' && deletionGroupNodes(root.deletion_group_id!)
    .some(n => n.workspace_id !== workspace.id || n.tree_id !== tree.id)) throw new Error('The deletion group includes another thread.');
  if (tree.archived_at && !['unarchive', 'restore', 'trash'].includes(operation)) {
    throw new Error('Archived threads are read-only; unarchive the thread first.');
  }
  return { ...base, target: 'thread', operation, treeId: tree.id, rootNodeId: root.id,
    ...(operation === 'trash' ? { expectedTitle: root.title ?? 'Untitled' } : {}) };
}

/** What the card names: the operation and its thread or workspace. */
function cardOf(command: ManageThreadsCommand, workspaceName: string, threadTitle: string | undefined) {
  const subject = command.target === 'workspace' ? workspaceName : threadTitle ?? 'Untitled';
  const verbs: Record<ThreadOperation, string> = {
    rename: 'Rename', pin: 'Pin', unpin: 'Unpin', archive: 'Archive', unarchive: 'Unarchive', trash: 'Move to Trash', restore: 'Restore',
  };
  const verb = verbs[command.operation];
  const title = command.operation === 'rename' ? `Rename “${subject}” to “${command.name}”?`
    : command.operation === 'trash' ? `Move “${subject}” to Trash?` : `${verb} “${subject}”?`;
  return { verb, subject, title };
}

export async function manageThreadsTool(caller: ManageThreadsCaller, args: unknown, approve: HostApprover) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return codedErrorResult('INVALID_ARGUMENT', 'Pass a target and operation.');
  const input = args as Record<string, unknown>;
  try {
    const asked = requireChatEdit(caller);
    let command = resolve(caller, input);
    const title = command.target === 'thread' ? getNode(command.rootNodeId)?.title ?? 'Untitled' : undefined;
    const outside = chatEditNote(asked.nodeId);
    const trash = command.target === 'thread' && command.operation === 'trash';
    if (trash || outside.length) {
      const card = cardOf(command, getWorkspace(caller.workspaceId!, caller.ownerUserId ?? undefined)?.name ?? 'this workspace', title);
      const approval = await approve({
        toolName: 'manage_threads', title: card.title, lines: outside,
        approveLabel: card.verb,
        presentation: { verb: card.verb, subject: card.subject, ...(trash ? { danger: true } : {}) },
      });
      if (!approval.approved) {
        if (approval.reason === 'unavailable') return codedErrorResult('APPROVAL_UNAVAILABLE', 'No approval channel is available; nothing changed.');
        return jsonResult({ status: 'declined', ...(approval.note ? { userNote: approval.note } : {}),
          next: declinedApprovalNext(approval.reason, 'nothing changed') });
      }
      requireSameChatEditTurn(caller, asked);
      command = resolve(caller, input);
      const now = command.target === 'thread' ? getNode(command.rootNodeId)?.title ?? 'Untitled' : undefined;
      if (now !== title) return codedErrorResult('CONFLICT', 'The thread title changed during approval; nothing changed.');
    }
    const node = getNode(asked.nodeId);
    const outcome = await urlOpenRequests.enqueueCommand({
      workspaceId: caller.workspaceId!, treeId: node!.tree_id ?? null, ownerUserId: caller.ownerUserId ?? null,
    }, command);
    if (outcome.status === 'expired') return codedErrorResult('WINDOW_TIMEOUT', outcome.claimed
      ? 'A Michi window took the command but did not acknowledge it in time. Its result is unknown; inspect the thread before retrying.'
      : 'No Michi window showing this conversation took the command within 30 seconds, so nothing changed.');
    return outcome.status === 'failed' ? codedErrorResult('WINDOW_FAILED', outcome.reason) : jsonResult(outcome);
  } catch (error) {
    if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
    return codedErrorResult('UNAVAILABLE', (error as Error).message);
  }
}
