import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManageThreadsCommand } from 'michi-shared';
import { executeThreadCommand } from './executeThreadCommand';
import type { ChatActionsValue, ChatNodeState, Project } from './chatTypes';

let project: Project;
let nodes: Record<string, ChatNodeState>;
const actions = {
  renameProject: vi.fn(), pinProject: vi.fn(), unpinProject: vi.fn(), renameTree: vi.fn(),
  pinTree: vi.fn(), unpinTree: vi.fn(), archiveTree: vi.fn(), unarchiveTree: vi.fn(),
  deleteTree: vi.fn(), restoreDeletion: vi.fn(),
};
const command = (operation: string): ManageThreadsCommand => ({
  kind: 'manage_threads', callerNodeId: 'caller', target: 'thread', treeId: 'target', rootNodeId: 'root',
  operation, name: 'Renamed', expectedTitle: 'Original',
} as ManageThreadsCommand);
const execute = (c: ManageThreadsCommand) => executeThreadCommand(c, project, id => nodes[id], actions as unknown as ChatActionsValue);
beforeEach(() => {
  vi.clearAllMocks();
  actions.archiveTree.mockReturnValue(true);
  actions.unarchiveTree.mockReturnValue(true);
  actions.deleteTree.mockReturnValue('group');
  actions.restoreDeletion.mockReturnValue('root');
  project = { id: 'w', name: 'Work', createdAt: 1, activeTreeId: 'current', artifacts: [],
    trees: [{ id: 'target', rootNodeId: 'root', createdAt: 1, lastActiveAt: 1 },
      { id: 'current', rootNodeId: 'caller', createdAt: 1, lastActiveAt: 1 }],
    chatIds: ['root', 'child', 'caller'], edges: [
      { source: 'root', target: 'child', kind: 'branch' },
      { source: 'root', target: 'caller', kind: 'merge' },
      { source: 'root', target: 'caller', kind: 'link' },
      { source: 'root', target: 'caller', kind: 'digest-source' },
    ] };
  nodes = Object.fromEntries(['caller', 'root', 'child'].map(nodeId => [nodeId, {
    nodeId, projectId: 'w', title: 'Original', kind: 'chat', status: 'idle',
  } as ChatNodeState]));
});
describe('window thread command executor', () => {
  it('uses the sidebar actions for all thread operations', () => {
    for (const [operation, action] of [
      ['rename', 'renameTree'], ['pin', 'pinTree'], ['unpin', 'unpinTree'],
      ['archive', 'archiveTree'], ['unarchive', 'unarchiveTree'], ['trash', 'deleteTree'],
    ] as const) {
      expect(execute(command(operation))).toEqual({ status: 'applied' });
      expect(actions[action]).toHaveBeenCalled();
    }
    expect(actions.renameTree).toHaveBeenCalledWith('target', 'Renamed', 'w');
    expect(actions.deleteTree).toHaveBeenCalledWith('target');
    nodes.root.deletedAt = 1; nodes.root.deletionGroupId = 'deletion';
    expect(execute(command('restore'))).toEqual({ status: 'applied' });
    expect(actions.restoreDeletion).toHaveBeenCalledWith('deletion');
  });
  it('uses the existing workspace rename and pin actions', () => {
    for (const operation of ['rename', 'pin', 'unpin'] as const) {
      expect(execute({ kind: 'manage_threads', callerNodeId: 'caller', target: 'workspace', operation, name: 'New' })).toEqual({ status: 'applied' });
    }
    expect(actions.renameProject).toHaveBeenCalledWith('w', 'New');
    expect(actions.pinProject).toHaveBeenCalledWith('w');
    expect(actions.unpinProject).toHaveBeenCalledWith('w');
  });
  it('rejects a missing, moved, renamed or streaming target without calling its action', () => {
    nodes.root.projectId = 'elsewhere';
    expect(execute(command('trash')).status).toBe('failed');
    nodes.root.projectId = 'w'; nodes.root.title = 'New title';
    expect(execute(command('trash')).status).toBe('failed');
    nodes.root.title = 'Original'; nodes.child.status = 'streaming';
    expect(execute(command('trash')).status).toBe('failed');
    expect(actions.deleteTree).not.toHaveBeenCalled();
    project.trees = [];
    expect(execute(command('rename')).status).toBe('failed');
    expect(actions.renameTree).not.toHaveBeenCalled();
  });
  it('protects the caller through branch edges while reference edges do not make it a descendant', () => {
    expect(execute(command('trash')).status).toBe('applied');
    actions.deleteTree.mockClear();
    project.edges.push({ source: 'child', target: 'caller', kind: 'branch' });
    expect(execute(command('trash')).status).toBe('failed');
    expect(execute(command('archive')).status).toBe('failed');
    expect(actions.deleteTree).not.toHaveBeenCalled();
    expect(actions.archiveTree).not.toHaveBeenCalled();
  });
  it('preserves read-only archive and rejects unavailable workspaces and temporary callers', () => {
    project.trees[0].archivedAt = 1;
    expect(execute(command('rename')).status).toBe('failed');
    expect(execute(command('unarchive')).status).toBe('applied');
    project.archivedAt = 1;
    expect(execute(command('pin')).status).toBe('failed');
    project.archivedAt = undefined; project.deletedAt = 1;
    expect(execute(command('pin')).status).toBe('failed');
    project.deletedAt = undefined; nodes.caller.temporary = true;
    expect(execute(command('pin')).status).toBe('failed');
  });
  it('reports action refusals and refuses restoration of a group that includes another tree', () => {
    actions.deleteTree.mockReturnValue(null);
    expect(execute(command('trash')).status).toBe('failed');
    actions.archiveTree.mockReturnValue(false);
    expect(execute(command('archive')).status).toBe('failed');
    nodes.root.deletedAt = 1; nodes.root.deletionGroupId = 'group';
    nodes.caller.deletedAt = 1; nodes.caller.deletionGroupId = 'group';
    expect(execute(command('restore')).status).toBe('failed');
    expect(actions.restoreDeletion).not.toHaveBeenCalled();
  });
});
