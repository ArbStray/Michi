import { useCallback, useEffect, useMemo } from 'react';
import { useStructuralSelector } from '../chatStore';
import type { ChatNodeState, Project } from '../chatTypes';
import type { PaneItem } from '../paneItems';
import { threadTitle } from '../spaceConversations/liveStatus';
import { findTreeIdForNode } from '../tree';
import { timeItemOf, type TimeView } from './timeItem';
import { setTimeItem, startTimeTracker } from './timeTracker';

export interface TimeSpentShellState {
  /** Workspaces are loaded: only then does the tracker run. */
  hydrated: boolean;
  /** The Dashboard is up and no dialog lies over it. */
  dashboardInFront: boolean;
  activeProject: Project | null;
  focusedPane: string | null;
  paneItems: Record<string, PaneItem>;
  /** A Page open on its own route. */
  page: { backendConnectionId: string; workspaceId: string; pageId: string; title: string } | null;
}

/** Tells the time tracker what the shell has in front of the user (Profile › time). */
export function useTimeSpentTracking({ hydrated, dashboardInFront, activeProject, focusedPane, paneItems, page }: TimeSpentShellState): void {
  useEffect(() => (hydrated ? startTimeTracker() : undefined), [hydrated]);

  const thread = useMemo(() => {
    if (!dashboardInFront || !focusedPane || !activeProject?.chatIds.includes(focusedPane)) return null;
    const treeId = findTreeIdForNode(focusedPane, activeProject);
    const tree = activeProject.trees.find((candidate) => candidate.id === treeId);
    return tree ? { projectId: activeProject.id, rootNodeId: tree.rootNodeId, name: tree.name?.trim() ?? '' } : null;
  }, [dashboardInFront, focusedPane, activeProject]);
  const threadName = useStructuralSelector(useCallback(
    (nodes: Record<string, ChatNodeState>) => (thread ? thread.name || threadTitle(nodes[thread.rootNodeId]) : ''),
    [thread],
  ));
  const pane = dashboardInFront && focusedPane && !thread ? paneItems[focusedPane] ?? null : null;

  const view = useMemo<TimeView | null>(() => {
    if (thread) return { kind: 'thread', projectId: thread.projectId, rootNodeId: thread.rootNodeId, title: threadName };
    if (pane) return { kind: 'pane', pane };
    if (page) return { kind: 'page', ...page };
    return null;
  }, [thread, threadName, pane, page]);

  useEffect(() => { setTimeItem(timeItemOf(view)); }, [view]);
  useEffect(() => () => setTimeItem(null), []);
}
