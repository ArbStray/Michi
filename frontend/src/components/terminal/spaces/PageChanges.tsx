import { Fragment } from 'react';
import { PAGE_CHANGE_UNDO_MS } from 'michi-shared';
import type { PageChangeDto } from 'michi-shared';
import { ChangeCard, isPageChangeRevertible, type AcceptedPageEdit } from './ChangeCard';
import type { ExactPageSource } from './SourceTrace';
import './pageChanges.css';

export interface PageChangesProps {
  changes: readonly PageChangeDto[];
  onAccept: (change: PageChangeDto, edited?: AcceptedPageEdit) => void | Promise<void>;
  onDismiss: (change: PageChangeDto) => void | Promise<void>;
  onReopen: (change: PageChangeDto) => void | Promise<void>;
  onRevert: (change: PageChangeDto) => void | Promise<void>;
  onRedo: (change: PageChangeDto) => void | Promise<void>;
  onRevertBatch: (batchId: string) => void | Promise<void>;
  onOpenSource: (source: ExactPageSource) => void | boolean | Promise<void | boolean>;
  /** The page is being read: with no changes yet, Activity says so. */
  loading: boolean;
  /** The page cannot be changed here (archived, out of date or not read yet): the actions are off. */
  readOnly?: boolean;
  error: string | null;
  hasMore?: boolean;
  onLoadMore?: () => void | Promise<void>;
}

export function PageChanges({ changes: allChanges, onAccept, onDismiss, onReopen, onRevert, onRedo, onRevertBatch, onOpenSource, loading, readOnly = false, error, hasMore = false, onLoadMore }: PageChangesProps) {
  const locked = loading || readOnly;
  const changes = allChanges.filter(change => change.source.kind !== 'maintenance');
  const cutoff = Date.now() - PAGE_CHANGE_UNDO_MS;
  const groups = new Map<string, PageChangeDto[]>();
  for (const change of [...changes].sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)) {
    const group = groups.get(change.batchId) ?? [];
    group.push(change);
    groups.set(change.batchId, group);
  }
  const batches = [...groups].map(([batchId, items]) => ({ batchId, items,
    expired: items[0]!.createdAt <= cutoff,
    applied: items.filter(isPageChangeRevertible).length, waiting: items.filter(item => item.proposalState === 'pending').length }));

  if (loading && changes.length === 0) return <div className="page-changes-status" role="status">Loading page changes…</div>;
  if (error && changes.length === 0 && !hasMore) return <div className="page-changes-status page-changes-status--error" role="alert">{error}</div>;
  if (changes.length === 0 && !hasMore && !error) return null;
  const waiting = changes.filter((change) => change.proposalState === 'pending').length;
  const reversible = changes.filter(isPageChangeRevertible).length;

  return (
    <details className="page-changes page-changes-history">
      <summary>Activity · {changes.length} changes{waiting ? ` · ${waiting} waiting` : ''}{reversible ? ` · ${reversible} reversible` : ''}</summary>
      {error && <div className="page-changes-status page-changes-status--error" role="alert">{error}</div>}
      {batches.map(({ batchId, items, applied, waiting, expired }, index) => (
        <Fragment key={batchId}>
          {expired && index > 0 && !batches[index - 1]!.expired && <div className="page-history-undo-limit">Undo lasts 7 days</div>}
          <section className="page-change-batch">
            <header className="page-change-batch__header">
              <span>{applied > 0 ? `${applied} agent update${applied === 1 ? '' : 's'}` : items.some((item) => item.applicationState === 'applied' && item.source.kind === 'user') ? 'Your changes' : items.some(item => item.proposalState === null) ? 'Agent updates' : 'Suggested changes'}{waiting > 0 ? ` · ${waiting} waiting for you` : ''}</span>
              {applied > 0 && <button type="button" disabled={locked} onClick={() => void onRevertBatch(batchId)}>Undo all ({applied})</button>}
            </header>
            {items.map((change) => (
              <ChangeCard key={change.id} change={change} onAccept={onAccept} onDismiss={onDismiss} onReopen={onReopen} onRevert={onRevert} onRedo={onRedo} onOpenSource={onOpenSource} loading={locked} error={error} />
            ))}
          </section>
        </Fragment>
      ))}
      {hasMore && <button type="button" className="page-changes-load-more" disabled={locked} onClick={() => { void onLoadMore?.(); }}>Load older activity</button>}
    </details>
  );
}
