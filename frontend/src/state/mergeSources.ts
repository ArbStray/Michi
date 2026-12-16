import type { ChatNodeState } from './chatTypes';
import { branchRibbonText } from './mapOverviewSelectors';
import { nodeMessageCount } from './nodeMessageCount';

/** One thread a merge thread was made from, as the merge thread's source line names it. */
export interface MergeSource {
  nodeId: string;
  title: string;
  /** What that thread was opened to ask; null while its messages are not loaded. */
  ask: string | null;
  messages: number;
  /** Deleted or no longer known here: named, never opened. */
  gone: boolean;
}

export const NO_MERGE_SOURCES: readonly MergeSource[] = [];

/** A merge thread's sources in the order the merge took them (a branch parent first). */
export function mergeSourcesOf(
  nodes: Readonly<Record<string, ChatNodeState | undefined>>,
  nodeId: string,
  labelOf: (node: ChatNodeState | undefined) => string,
): readonly MergeSource[] {
  const node = nodes[nodeId];
  if (!node || (node.mergeSources?.length ?? 0) === 0) return NO_MERGE_SOURCES;
  const ids = [...(node.parentNodeId ? [node.parentNodeId] : []), ...(node.mergeSources ?? [])];
  return ids.map((id) => {
    const src = nodes[id];
    const gone = !src || !!src.deletedAt;
    return {
      nodeId: id,
      title: src?.title || labelOf(src) || 'Deleted thread',
      ask: src && !gone ? branchRibbonText(src) : null,
      messages: src && !gone ? nodeMessageCount(src) : 0,
      gone,
    };
  });
}

/** Equal by what the line shows, so a pane rerenders only when one of them changes. */
export function sameMergeSources(a: readonly MergeSource[], b: readonly MergeSource[]): boolean {
  return a === b || (a.length === b.length && a.every((s, i) => {
    const t = b[i];
    return s.nodeId === t.nodeId && s.title === t.title && s.ask === t.ask && s.messages === t.messages && s.gone === t.gone;
  }));
}
