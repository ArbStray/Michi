import { useContext, useEffect, useRef } from 'react';
import { isPhoneLayout } from '../hooks/usePhoneLayout';
import { isSystemWorkspace } from './assistant/systemWorkspace';
import { hasPendingBackgroundSubagent } from './backgroundWork';
import { ChatNodeStoreContext, useChatActions, useChatProjects } from './chatStore';
import type { ChatMessage, ChatNodeState, Project } from './chatTypes';
import { isSidebarConversationNode } from './conversationVisibility';
import { useRunningWorkNodeIds } from './runningWork';
import { findTreeIdForNode, isBranchEdge } from './tree';
import { LOCAL_TREE_FIRST_PAGE, treeFirstPage } from './treeMessageRequests';

/** Threads kept loaded, the one on screen included: going back and forth between a few never reads. */
export const KEPT_TREES = 8;
/** After a thread opens, so letting others go never competes with its first paint. */
export const RELEASE_DELAY_MS = 2000;

export interface OpenedTree {
  projectId: string;
  treeId: string;
}

/**
 * Opening the thread again reads all of these: its first page takes them. It
 * would leave out what the reader paged in above that, and with it the place
 * the pane restores.
 */
function fitFirstPage(messages: readonly ChatMessage[]): boolean {
  if (messages.length > LOCAL_TREE_FIRST_PAGE.limit) return false;
  let bytes = 0;
  return messages.every((message) => (bytes += new TextEncoder().encode(JSON.stringify(message)).length) <= LOCAL_TREE_FIRST_PAGE.maxBytes);
}

/**
 * None of the node's messages is only here: its turn ended and was saved, and
 * what a closed thread shows of it (its name) does not come from them. A name
 * or draft still to be saved is no reason to stay: rows are written without
 * messages, and everything beside them stays.
 */
function settled(node: ChatNodeState): boolean {
  return node.status === 'idle' && !node.activeTurnId && !node.backgroundTurnAssistantId
    && (!node.cancelPhase || node.cancelPhase === 'settled')
    && !node.compacting && !node.followUpsGenerating && node.commandResult?.status !== 'running'
    && !node.pendingPermission && (!node.pendingUserInput || !!node.pendingUserInput.resolved)
    && !node.pendingQueued?.length && !node.pendingComments?.length
    && (node.messages.length === 0 || (!!node.chatId && !!node.title?.trim()))
    && !node.messages.some((message) => message.streaming)
    && !hasPendingBackgroundSubagent(node)
    && fitFirstPage(node.messages);
}

/**
 * The nodes of a thread whose loaded messages can go, or null while it has to
 * stay. It goes whole or not at all: its branches read each other. It stays
 * while any of its nodes is in use (`inUse`) or unsettled, and while a thread
 * in `kept` merges or links it, whose pane or next send would read it back.
 *
 * Only this machine's ordinary conversations go (none otherwise): a remote's
 * page or a phone's is small (TREE_FIRST_PAGE) and costs a round trip, maybe
 * over a tunnel that is down, and the assistant's, a Bot's and a page
 * helper's conversations open on surfaces with loaders of their own.
 */
export function releasableNodeIds({ projectId, treeId }: OpenedTree, { kept, projects, nodes, inUse, phone }: {
  kept: ReadonlySet<string>;
  projects: readonly Project[];
  nodes: Readonly<Record<string, ChatNodeState>>;
  inUse: (nodeId: string) => boolean;
  phone: boolean;
}): string[] | null {
  const project = projects.find((candidate) => candidate.id === projectId);
  const tree = project?.trees.find((candidate) => candidate.id === treeId);
  if (!project || !tree || isSystemWorkspace(project) || treeFirstPage(project, phone) !== LOCAL_TREE_FIRST_PAGE
    || !isSidebarConversationNode(nodes[tree.rootNodeId])) return [];
  const treeOf = (nodeId: string) => findTreeIdForNode(nodeId, project);
  const readByKept = project.edges.some((edge) => {
    if (isBranchEdge(edge)) return false;
    const ends = [treeOf(edge.source), treeOf(edge.target)];
    return ends.includes(treeId) && ends.some((end) => end !== null && kept.has(end));
  });
  const members = project.chatIds.filter((id) => nodes[id] && !nodes[id].deletedAt && treeOf(id) === treeId);
  if (readByKept || !members.every((id) => !inUse(id) && settled(nodes[id]))) return null;
  return members.filter((id) => nodes[id].messages.length > 0);
}

/**
 * Lets go of the messages of threads opened a while ago, so a window's memory
 * follows the last few conversations and not every one opened since it
 * loaded. They become the placeholders hydration makes of threads not opened
 * yet, and opening one again reads it like any of those (useLazyTreeMessages).
 * Checked after a thread opens, the only thing that adds one; a thread that
 * had to stay is looked at again then.
 */
export function useConversationRetention(): void {
  const store = useContext(ChatNodeStoreContext);
  const { dispatch, nodeInUse } = useChatActions();
  const { projects, activeProjectId } = useChatProjects();
  const running = useRunningWorkNodeIds();
  const latest = useRef({ projects, running });
  latest.current = { projects, running };
  const recentRef = useRef<OpenedTree[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const treeId = projects.find((project) => project.id === activeProjectId)?.activeTreeId ?? null;

  useEffect(() => {
    if (!store || !activeProjectId || !treeId) return;
    recentRef.current = [{ projectId: activeProjectId, treeId }, ...recentRef.current.filter((tree) => tree.treeId !== treeId)];
    if (recentRef.current.length <= KEPT_TREES || timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const recent = recentRef.current.slice(0, KEPT_TREES);
      const read = {
        kept: new Set(recent.map((tree) => tree.treeId)), projects: latest.current.projects, nodes: store.getNodes(),
        inUse: (nodeId: string) => latest.current.running.has(nodeId) || nodeInUse(nodeId), phone: isPhoneLayout(),
      };
      const nodeIds: string[] = [];
      for (const tree of recentRef.current.slice(KEPT_TREES)) {
        const ids = releasableNodeIds(tree, read);
        if (ids) nodeIds.push(...ids);
        else recent.push(tree);
      }
      recentRef.current = recent;
      if (nodeIds.length > 0) dispatch({ type: 'messages-released', nodeIds });
    }, RELEASE_DELAY_MS);
  }, [store, activeProjectId, treeId, dispatch, nodeInUse]);
  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
}
