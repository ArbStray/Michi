import { useCallback, useContext, useMemo, type ReactNode } from 'react';
import { AnswerRunTargetContext, CommandOutputQuoteContext, type CodeBlockRunTarget } from './CodeBlockRunContext';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../config/backendConnections';
import { useOptionalChatActions, useOptionalChatProjects, useOptionalNodesSelector } from '../state/chatStore';
import { useBackendConnections } from '../state/useBackendConnections';
import { isSystemWorkspace } from '../state/assistant/systemWorkspace';
import { findTreeIdForNode } from '../state/tree';
import { pasteIntoTerminal, TerminalExitedError } from '../state/terminalPaste';
import { IS_MAC } from '../lib/platform';
import { focusPaneComposer } from './terminal/paneFocus';

export function useCodeBlockRunTarget(workspaceId: string | undefined, nodeId: string | undefined, messageId: string, disabled: boolean): CodeBlockRunTarget | null {
  const projects = useOptionalChatProjects()?.projects;
  const workspace = projects?.find((project) => project.id === workspaceId);
  const actions = useOptionalChatActions();
  const quoteToComposer = useContext(CommandOutputQuoteContext);
  const connections = useBackendConnections();
  const nodeUnavailable = useOptionalNodesSelector(useCallback((nodes) => {
    const node = nodeId ? nodes[nodeId] : undefined;
    return !node || !!node.deletedAt || node.kind !== 'chat' || node.projectId !== workspaceId;
  }, [nodeId, workspaceId]));
  return useMemo<CodeBlockRunTarget | null>(() => {
    const cwd = workspace?.cwd ?? workspace?.folders?.[0]?.path;
    const treeId = workspace && nodeId ? findTreeIdForNode(nodeId, workspace) : null;
    const archived = workspace?.archivedAt || workspace?.trees.find((tree) => tree.id === treeId)?.archivedAt;
    if (disabled || !workspace || !cwd || !nodeId || nodeUnavailable !== false || archived || workspace.deletedAt || isSystemWorkspace(workspace) || !actions || !quoteToComposer) return null;
    const connectionId = workspace.backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
    const remote = !isLocalConnectionId(connectionId);
    return {
      connectionId, cwd, nodeId, workspaceId: workspace.id, messageId, remote,
      machineLabel: remote ? connections.find((connection) => connection.id === connectionId)?.name ?? 'Remote machine' : IS_MAC ? 'This Mac' : 'This computer',
      addToMessage: (quote, anchor) => {
        quoteToComposer(quote);
        focusPaneComposer(anchor);
      },
      openInTerminal: async (command) => {
        try { await pasteIntoTerminal(actions.openTerminalPane(workspace.id), command); }
        catch (error) {
          // A hidden pane may only learn that its shell exited when reopened.
          if (!(error instanceof TerminalExitedError)) throw error;
          await pasteIntoTerminal(actions.openTerminalPane(workspace.id), command);
        }
      },
    };
  }, [workspace, nodeId, nodeUnavailable, disabled, actions, quoteToComposer, messageId, connections]);
}

export function CodeBlockRunTargetProvider({ workspaceId, nodeId, messageId, disabled, children }: {
  workspaceId?: string; nodeId?: string; messageId: string; disabled: boolean; children: ReactNode;
}) {
  return workspaceId && nodeId
    ? <ConnectedTarget workspaceId={workspaceId} nodeId={nodeId} messageId={messageId} disabled={disabled}>{children}</ConnectedTarget>
    : <AnswerRunTargetContext.Provider value={null}>{children}</AnswerRunTargetContext.Provider>;
}

function ConnectedTarget({ workspaceId, nodeId, messageId, disabled, children }: {
  workspaceId: string; nodeId: string; messageId: string; disabled: boolean; children: ReactNode;
}) {
  const target = useCodeBlockRunTarget(workspaceId, nodeId, messageId, disabled);
  return <AnswerRunTargetContext.Provider value={target}>{children}</AnswerRunTargetContext.Provider>;
}
