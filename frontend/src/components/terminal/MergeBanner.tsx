import { useCallback, useEffect, useState } from 'react';
import { useChatActions, useChatStore, useOptionalNodesSelector, type ChatNodeState } from '../../state/chatStore';
import {
  estimateMergePreambleTokens,
  MERGE_PREAMBLE_TOKEN_WARN,
  mergeContextNodeIds,
} from '../../state/mergePreamble';
import { useBannerArrival } from './useBannerArrival';
import { WarningIcon } from './icons';

interface MergeEstimate { unloaded: string; tokens: number; sourceTitles: string }
const NO_MERGE: MergeEstimate = { unloaded: '', tokens: 0, sourceTitles: '' };
const sameEstimate = (a: MergeEstimate, b: MergeEstimate) =>
  a.unloaded === b.unloaded && a.tokens === b.tokens && a.sourceTitles === b.sourceTitles;

export default function MergeBanner({ nodeId }: { nodeId: string }) {
  const { activeProject } = useChatStore();
  const { ensureCompleteHistory } = useChatActions();
  const [dismissed, setDismissed] = useState(false);
  const [failedLoad, setFailedLoad] = useState('');
  const edges = activeProject?.edges;

  // A selection, not a snapshot read: the banner sits in every pane, and a
  // streaming pane renders it each frame, where a whole-map read would build
  // the map anew (heldNodeWrites.ts).
  const { unloaded, tokens, sourceTitles } = useOptionalNodesSelector(useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = nodes[nodeId];
    // Before the first send only.
    const sources = node && node.messages.length === 0 && !dismissed ? node.mergeSources ?? [] : [];
    if (sources.length === 0 || !edges) return NO_MERGE;
    const isAlive = (id: string) => !nodes[id]?.deletedAt;
    // The send loads every merged history before it renders the preamble;
    // a placeholder or a recent page alone would undercount it.
    const unloaded = mergeContextNodeIds(sources, nodes, edges, isAlive).filter((id) => nodes[id]?.messagesLoaded === false).join('\n');
    const tokens = !unloaded || unloaded === failedLoad ? estimateMergePreambleTokens(sources, nodes, edges, isAlive) : 0;
    const sourceTitles = tokens > MERGE_PREAMBLE_TOKEN_WARN ? sources.map((s) => nodes[s]?.title ?? 'Untitled').join(' + ') : '';
    return { unloaded, tokens, sourceTitles };
  }, [nodeId, dismissed, edges, failedLoad]), sameEstimate);

  useEffect(() => {
    if (!unloaded) return;
    ensureCompleteHistory(unloaded.split('\n')).catch(() => setFailedLoad(unloaded));
  }, [unloaded, ensureCompleteHistory]);

  const arrival = useBannerArrival(tokens > MERGE_PREAMBLE_TOKEN_WARN);
  if (tokens <= MERGE_PREAMBLE_TOKEN_WARN) return null;

  return (
    <div
      role="alert"
      data-banner-arrival={arrival}
      style={{
        padding: '8px 12px',
        background: 'var(--term-alt)',
        borderBottom: '1px solid var(--term-line)',
        color: 'var(--term-fg)',
        fontSize: 'var(--fs-sm)',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexShrink: 0,
      }}
    >
      <WarningIcon size="sm" style={{ flexShrink: 0 }} />
      <span style={{ flex: 1 }}>
        Merging from {sourceTitles}. Will inject ~{tokens.toLocaleString()} tokens. May exceed model context.
      </span>
      <button
        role="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        style={{
          cursor: 'pointer',
          color: 'var(--term-muted)',
          background: 'none',
          border: 'none',
          padding: '0 2px',
          font: 'inherit',
          fontSize: 'var(--fs-sm)',
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
