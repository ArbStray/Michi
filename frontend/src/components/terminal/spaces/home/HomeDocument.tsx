import React from 'react';
import type { PageBlock, PageChangeDto, PageDto, PageEditOp, WorkspaceHomeSummaryDto } from 'michi-shared';
import { useChatNodesSnapshot } from '../../../../state/chatStore';
import { usePage, type PageApplyResult, type UsePageResult } from '../../../../state/pages/usePage';
import { fetchPageActivitySeen } from '../../../../services/api/pages';
import type { ExactPageSource } from '../../../../state/pages/revealSource';
import NativeDatabase from '../NativeDatabase';
import { NativeTaskView } from '../NativeTaskView';
import { LiveThreadCards } from '../NativeThreadCards';
import { PageChangeTargets } from '../PageChangeTargets';
import { pageChangeHandlers } from '../nativePageHost';
import { openSpacesPage } from '../../../../state/metaChat/spacesPages';
import { pageBlockTarget } from '../metaChat/blockTarget';
import { NativePageDocument, openNewChatSheet, useSpacesSourceNav } from './homeLinks';
import { useCompanionTargeting } from '../NativePageDocument';
import { useCompanionName } from '../../../../state/companion/companionName';
import { homeChangesShown } from './homeFormat';
import { useBlockReveal } from '../blockReveal';
// The targeted block's outline and the click cursor are the Space page's (`.space-doc`).
import '../spaces.css';

const startConversation = (text: string, workspaceId: string) => { openNewChatSheet({ text, workspaceId }); };

/** How the panel's "Targeting" chip names a home block: as on a Space page (pageBlockTarget). */
const homeBlockTitle = (block: PageBlock): string => pageBlockTarget(block).title;

export type WorkspaceDotTone = 'pending' | 'calm';

/**
 * A workspace's dot as its Spaces sidebar row draws it: not written yet, or
 * calm. What needs you is Today's (D13), and suggestions show on their page
 * and in the sidebar count (Q20), so the dot says neither.
 */
export function workspaceDotTone(home: WorkspaceHomeSummaryDto): WorkspaceDotTone {
  return home.firstRun && home.firstRun.state !== 'done' ? 'pending' : 'calm';
}

const hasTable = (block: PageBlock) => block.type === 'markdown' && /^\s*\|/m.test(block.text);

/**
 * Marks each table row whose first cell names a workspace with that workspace's
 * dot tone (`data-home-tone`); the row's first cell draws the dot. The table is
 * Markdown drawn by MarkdownContent, so the mark is an attribute on its row.
 */
function WorkspaceRowDots({ container, homes }: {
  container: React.RefObject<HTMLDivElement | null>;
  homes: readonly WorkspaceHomeSummaryDto[];
}) {
  const tones = React.useMemo(() => new Map(homes.map((home) => [home.workspaceName.trim().toLowerCase(), workspaceDotTone(home)] as const)), [homes]);
  React.useLayoutEffect(() => {
    for (const row of Array.from(container.current?.querySelectorAll<HTMLTableRowElement>('tbody tr') ?? [])) {
      const tone = tones.get(row.cells[0]?.textContent?.trim().toLowerCase() ?? '');
      if (tone) row.setAttribute('data-home-tone', tone);
      else row.removeAttribute('data-home-tone');
    }
  });
  return null;
}

/** One segment of a home's blocks; a segment holding a table marks its workspace rows. */
function HomeSegment({ segment, homes, occupied, children }: {
  segment: string;
  homes: readonly WorkspaceHomeSummaryDto[] | null;
  occupied: boolean;
  children(onEmpty: () => void): React.ReactNode;
}) {
  const [retained, setRetained] = React.useState(occupied);
  React.useLayoutEffect(() => { if (occupied) setRetained(true); }, [occupied]);
  const onEmpty = React.useCallback(() => setRetained(false), []);
  const ref = React.useRef<HTMLDivElement>(null);
  if (!occupied && !retained) return null;
  return <div ref={ref} className="spaces-home-blocks" data-segment={segment}>
    {children(onEmpty)}
    {homes && homes.length > 0 && <WorkspaceRowDots container={ref} homes={homes} />}
  </div>;
}

export interface HomeDocument {
  page: PageDto | null;
  pageState: UsePageResult;
  readOnly: boolean;
  /** Renders some of the page's top-level blocks with the full page's editing, marks and changes. */
  renderBlocks(blocks: readonly PageBlock[], key: string): React.ReactNode;
}

/**
 * A home page read through the ordinary page hook, so its blocks edit, mark
 * and undo like any other page. `initial` is the page the home endpoint
 * returned; it is shown until the page hook has its own copy.
 */
export function useHomeDocument({ backendConnectionId, initial, allowEmptyEditor = true, workspaceHomes = null, renderPagesSection }: {
  backendConnectionId: string;
  initial: PageDto | null;
  /** A workspace home's page cards, drawn where its pages section block sits. */
  renderPagesSection?: () => React.ReactNode;
  /** The workspace homes, whose rows a table on this home marks. */
  workspaceHomes?: readonly WorkspaceHomeSummaryDto[] | null;
  /** The empty-page editor appears in the last segment only. */
  allowEmptyEditor?: boolean;
}): HomeDocument {
  const workspaceId = initial?.workspaceId ?? '';
  const pageId = initial?.id ?? '';
  const pageState = usePage({ backendConnectionId, workspaceId, pageId, enabled: Boolean(pageId) });
  const page = pageState.page ?? initial;
  const changes: PageChangeDto[] = React.useMemo(() => pageState.changes ?? [], [pageState.changes]);
  const readOnly = !pageState.page || pageState.stale || pageState.status !== 'ready';
  const sourceNav = useSpacesSourceNav();
  const pageTitle = page?.title ?? '';
  const nodes = useChatNodesSnapshot();
  const identity = React.useMemo(() => ({ backendConnectionId, workspaceId }), [backendConnectionId, workspaceId]);

  // Marks and change lines show what changed since the person last left this home; until that
  // point is known only waiting suggestions show, so returning does not flash every old change.
  const [seenAt, setSeenAt] = React.useState<{ pageId: string; seq: number } | null>(null);
  React.useEffect(() => {
    if (!pageId) return undefined;
    let cancelled = false;
    void fetchPageActivitySeen(pageId, identity).then(
      (result) => { if (!cancelled) setSeenAt({ pageId, seq: result.lastSeenChangeSeq }); },
      () => { if (!cancelled) setSeenAt({ pageId, seq: Number.MAX_SAFE_INTEGER }); },
    );
    return () => { cancelled = true; };
  }, [identity, pageId]);
  const lastSeen = seenAt?.pageId === pageId ? Math.max(seenAt.seq, pageState.lastSeenChangeSeq) : Number.MAX_SAFE_INTEGER;
  const shownChanges = React.useMemo(() => homeChangesShown(changes, lastSeen), [changes, lastSeen]);
  const leaveRef = React.useRef({ acknowledge: pageState.acknowledgeThrough, latest: 0, seen: lastSeen });
  const latestChange = changes.reduce((max, change) => Math.max(max, change.seq), 0);
  // Passive effects run every cleanup before any new body, so the leave cleanup below still reads the page being left.
  React.useEffect(() => { leaveRef.current = { acknowledge: pageState.acknowledgeThrough, latest: latestChange, seen: lastSeen }; });
  React.useEffect(() => () => {
    const { acknowledge, latest, seen } = leaveRef.current;
    if (latest > seen && seen !== Number.MAX_SAFE_INTEGER) void acknowledge(latest).catch(() => {});
  }, [pageId]);

  const openSource = React.useCallback(
    (source: ExactPageSource) => sourceNav.openExactSourcePopover(identity, source, { page: { backendConnectionId, workspaceId, pageId, title: pageTitle } }),
    [backendConnectionId, identity, pageId, pageTitle, sourceNav, workspaceId],
  );
  // Only a conversation is named by its title; what a home run read is on the change record itself.
  const sourceLabel = React.useCallback((source: PageChangeDto['source']) => (
    source.kind === 'chat' || source.kind === 'helper' ? nodes[source.nodeId]?.title?.trim() || undefined : undefined
  ), [nodes]);
  const openPage = React.useCallback((target: string) => {
    void openSpacesPage({ pageId: target, backendConnectionId, currentPageId: pageId, ...(workspaceId ? { workspaceId } : {}) });
  }, [backendConnectionId, pageId, workspaceId]);

  // Blocks are the panel's targets, as on a Space page: Ask <name>, and a
  // click while the panel is open names the block (DESIGN-v2 §1.3).
  const targeting = useCompanionTargeting(page ?? null, homeBlockTitle, readOnly);

  // Blocks the Meta agent writes while the home is on screen rise in, 40ms apart across both segments; see
  // blockRevealTracker. The segments' documents claim their blocks and mark the person's edits as theirs.
  const reveal = useBlockReveal(page ?? null, !readOnly);
  // An empty home draws no segment; it still has to learn the page it opened with.
  React.useLayoutEffect(() => { reveal.claim([]); });

  const applyEdits = React.useCallback(async (ops: PageEditOp[], revision: number): Promise<PageApplyResult> => {
    if (readOnly) return 'failed';
    return pageState.apply(ops, revision);
  }, [pageState, readOnly]);

  const renderBlocks = React.useCallback((blocks: readonly PageBlock[], key: string) => {
    if (!page) return null;
    const showEmptyEditor = allowEmptyEditor && key === 'rest' && !page.blocks.length;
    const decorations = (block: PageBlock) => <>
      <PageChangeTargets
        quiet
        changes={shownChanges}
        history={changes}
        target={{ kind: 'block', pageId: page.id, blockId: block.id }}
        sourceLabel={sourceLabel}
        {...pageChangeHandlers(pageState)}
        onOpenSource={openSource}
        loading={readOnly}
        error={pageState.error}
      />
    </>;
    // Sources live in the block menu, without a footer below the content.
    return <HomeSegment key={key} segment={key} occupied={blocks.length > 0 || showEmptyEditor} homes={workspaceHomes && blocks.some(hasTable) ? workspaceHomes : null}>{(onEmpty) => <NativePageDocument
      onEmptySegment={showEmptyEditor ? undefined : onEmpty}
      page={page}
      visibleBlocks={blocks}
      reveal={reveal}
      onOpenSource={(source) => openSource({ kind: 'chat', ...source })}
      sourceLabel={(source) => sourceLabel({ kind: 'chat', ...source })}
      onEdit={applyEdits}
      onOpenPage={openPage}
      onStartConversation={startConversation}
      renderThreads={(block) => <LiveThreadCards block={block} connectionId={backendConnectionId} workspaceId={workspaceId} onOpen={(card) => {
        void sourceNav.openConversationFromSpaces({ backendConnectionId, workspaceId: card.workspaceId, nodeId: card.nodeId, messageId: card.messageId, focus: false });
      }} />}
      onOpenConversation={(nodeId) => { void sourceNav.openConversationFromSpaces({ backendConnectionId, workspaceId: null, nodeId, messageId: null, focus: false }); }}
      renderDatabaseRef={(block, compact, blockReadOnly) => <NativeDatabase
        databaseId={block.databaseId}
        workspaceId={workspaceId}
        connectionId={backendConnectionId}
        viewId={block.viewId}
        compact={compact}
        readOnly={blockReadOnly || readOnly}
        onNavigatePage={openPage}
        onOpenSource={openSource}
      />}
      renderPagesSection={renderPagesSection}
      renderTaskView={(block, compact, blockReadOnly) => <NativeTaskView workspaceId={workspaceId} connectionId={backendConnectionId}
        viewId={block.viewId} title={block.title} compact={compact} readOnly={blockReadOnly || readOnly}
        onNavigatePage={openPage} onOpenSource={openSource}
        onOpenThread={(card) => { void sourceNav.openConversationFromSpaces({ backendConnectionId, workspaceId: card.workspaceId, nodeId: card.nodeId, messageId: card.messageId, focus: false }); }} />}
      renderDecorations={decorations}
      onAskAssistant={targeting.onAskAssistant}
      onSelectionChange={targeting.onSelectionChange}
      selectedBlockIds={targeting.selectedBlockIds}
      selectOnClick={targeting.selectOnClick}
      readOnly={readOnly}
    />}</HomeSegment>;
  }, [allowEmptyEditor, applyEdits, backendConnectionId, changes, openPage, openSource, page, pageState, readOnly, renderPagesSection, reveal, targeting, shownChanges, sourceLabel, sourceNav, workspaceHomes, workspaceId]);

  return { page, pageState, readOnly, renderBlocks };
}

/** A dashed stand-in for blocks the agent's Pages upkeep has not written yet. */
export function HomePlaceholder({ title, text }: { title?: string; text?: string }) {
  const name = useCompanionName();
  text ??= `${name} writes this after it has written each workspace overview.`;
  return (
    <section className="spaces-home-placeholder" aria-label={title ?? 'Not written yet'}>
      {title && <h2 className="spaces-home-h2">{title}</h2>}
      <span className="spaces-home-placeholder__line" aria-hidden="true" />
      <span className="spaces-home-placeholder__line spaces-home-placeholder__line--short" aria-hidden="true" />
      <p className="spaces-home-muted">{text}</p>
    </section>
  );
}
