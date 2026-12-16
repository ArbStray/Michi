import { isCheckinNodeId, type ManageThreadsCommand, type UiCommandAck } from 'michi-shared';
import type { ChatActionsValue, ChatNodeState, Project } from './chatTypes';
import { descendants } from './tree';

type Actions = Pick<ChatActionsValue, 'renameProject' | 'pinProject' | 'unpinProject' | 'renameTree'
  | 'pinTree' | 'unpinTree' | 'archiveTree' | 'unarchiveTree' | 'deleteTree' | 'restoreDeletion'>;

/** The same undoable actions as the menus; never write a second copy of workspace structure. */
export function executeThreadCommand(
  command: ManageThreadsCommand, project: Project | undefined,
  getNode: (id: string) => ChatNodeState | undefined, actions: Actions,
): UiCommandAck {
  const fail = (reason: string): UiCommandAck => ({ status: 'failed', reason });
  if (!project || project.deletedAt || project.archivedAt || project.system) return fail('Workspace is unavailable.');
  const caller = getNode(command.callerNodeId);
  if (!caller || caller.projectId !== project.id || caller.kind !== 'chat' || caller.deletedAt
    || caller.temporary || isCheckinNodeId(caller.nodeId)) return fail('Calling conversation is unavailable.');
  if (command.target === 'workspace') {
    if (command.operation === 'rename') actions.renameProject(project.id, command.name!);
    else if (command.operation === 'pin') actions.pinProject(project.id);
    else actions.unpinProject(project.id);
    return { status: 'applied' };
  }
  const tree = project.trees.find(t => t.id === command.treeId && t.rootNodeId === command.rootNodeId);
  const root = tree && getNode(tree.rootNodeId);
  if (!tree || !root || root.projectId !== project.id || root.kind !== 'chat') return fail('Thread is unavailable.');
  const members = descendants(root.nodeId, project.edges);
  members.add(root.nodeId);
  if ([...members].some(id => isCheckinNodeId(id) || getNode(id)?.temporary)) return fail('Thread is not an ordinary chat.');
  if ((command.operation === 'archive' || command.operation === 'trash') && members.has(caller.nodeId)) {
    return fail('Cannot archive or trash the thread containing this turn.');
  }
  if (tree.archivedAt && !['unarchive', 'restore', 'trash'].includes(command.operation)) return fail('Archived threads are read-only.');
  if (command.operation === 'restore') {
    if (!root.deletedAt || !root.deletionGroupId) return fail('Thread is not in Trash.');
    // A restore must not recover a different tree that happens to share a malformed group id.
    if (project.chatIds.some(id => getNode(id)?.deletionGroupId === root.deletionGroupId && !members.has(id))) {
      return fail('The deletion group includes another thread.');
    }
    return actions.restoreDeletion(root.deletionGroupId) ? { status: 'applied' } : fail('Could not restore the thread.');
  }
  if (root.deletedAt) return fail('Thread is in Trash; restore it first.');
  switch (command.operation) {
    case 'rename': actions.renameTree(tree.id, command.name!, project.id); break;
    case 'pin': actions.pinTree(tree.id); break;
    case 'unpin': actions.unpinTree(tree.id); break;
    case 'unarchive':
      if ((actions.unarchiveTree(tree.id) as unknown) === false) return fail('Could not unarchive the thread.');
      break;
    case 'archive':
    case 'trash':
      if ([...members].some(id => getNode(id)?.status === 'streaming')) return fail('Thread is still streaming.');
      if (command.operation === 'archive') {
        if ((actions.archiveTree(tree.id) as unknown) === false) return fail('Could not archive the thread.');
      } else {
        if ((root.title ?? 'Untitled') !== command.expectedTitle) return fail('The approved thread title changed.');
        if (!actions.deleteTree(tree.id)) return fail('Could not move the thread to Trash.');
      }
      break;
  }
  return { status: 'applied' };
}
