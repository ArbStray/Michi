import { useCallback, useMemo, useRef } from 'react';
import { useNodesSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import {
  runningWorkTotal,
  sameBackgroundWorkIndicator,
  selectPaneWorkSummary,
  type BackgroundWorkIndicator,
} from '../../../state/backgroundWork';
import { useBackgroundSubagentLiveness, useBackgroundTasks, useWorkflowRunsForNodes } from '../../../state/workflowDomain';
import { useConversationAgentRunsLookup } from '../agentRuns/useConversationAgentRuns';

/** Chat panes only (pane items are launchers, browsers, files…), as one array until they change. */
export function useStableChatPanes(paneIds: readonly string[], paneItems: Readonly<Record<string, unknown>>): readonly string[] {
  const cache = useRef<readonly string[]>([]);
  const next = paneIds.filter((id) => !paneItems[id]);
  const prev = cache.current;
  if (next.length !== prev.length || next.some((id, index) => id !== prev[index])) cache.current = next;
  return cache.current;
}

const NO_NODES: readonly string[] = [];

/**
 * One open pane's running background work, for its caption badge: the same
 * summary the Background work drawer and the phone's status slot state
 * (selectPaneWorkSummary), Agent Runs and Restricted included. Null while
 * nothing of it runs, and for a pane that is no chat conversation.
 * A background agent no live process tracks any more does not count.
 *
 * Each caption holds its own, so a workflow's progress re-renders that
 * caption only, and stream chunks re-render none: the value stays the same
 * object until the pane's counts, waiting state or Run state change.
 */
export function usePaneWorkIndicator(nodeId: string, workspaceId: string | undefined): BackgroundWorkIndicator | null {
  const nodeIds = useMemo(() => (nodeId ? [nodeId] : NO_NODES), [nodeId]);
  const runs = useWorkflowRunsForNodes(nodeIds);
  const liveness = useBackgroundSubagentLiveness();
  const tasks = useBackgroundTasks();
  const agentRuns = useConversationAgentRunsLookup();
  const select = useCallback((nodes: Record<string, ChatNodeState>) => {
    const indicator = selectPaneWorkSummary(nodes[nodeId], runs, liveness, tasks, agentRuns, workspaceId)?.indicator;
    return indicator && runningWorkTotal(indicator.running) > 0 ? indicator : null;
  }, [nodeId, runs, liveness, tasks, agentRuns, workspaceId]);
  return useNodesSelector(select, sameBackgroundWorkIndicator) ?? null;
}
