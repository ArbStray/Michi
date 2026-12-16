import { useMemo } from 'react';
import type { ReviewDiffLine, ReviewFileDiff } from 'michi-shared';
import { DiffView } from '../diff/DiffView';
import { diffLines } from '../content/page/vendor-blocks/src/desk/blocks/catalog/text/diff-lines';

/** The exact text an approval would replace, using the same diff viewer as Review. */
export function ApprovalTextDiff({ label, before, after }: { label: string; before: string; after: string }) {
  const { diff, added, removed } = useMemo(() => {
    let oldLine = 0;
    let newLine = 0;
    let added = 0;
    let removed = 0;
    const lines: ReviewDiffLine[] = diffLines(before, after).map(({ kind, text }) => {
      if (kind === 'add') {
        added++;
        return { t: '+', n: ++newLine, s: text };
      }
      if (kind === 'del') {
        removed++;
        return { t: '-', o: ++oldLine, s: text };
      }
      return { t: ' ', o: ++oldLine, n: ++newLine, s: text };
    });
    const diff: ReviewFileDiff = { path: 'instructions.txt', lines, fullContext: true };
    return { diff, added, removed };
  }, [before, after]);

  return (
    <div className="ask-text-diff">
      <div className="ask-text-diff-heading">
        <span className="ask-card-detail-label">{label}</span>
        <span className="ask-text-diff-counts" aria-label={`${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} ${removed === 1 ? 'line' : 'lines'} removed`}>
          <span className="ask-text-diff-added" aria-hidden>+{added}</span>
          <span className="ask-text-diff-removed" aria-hidden>−{removed}</span>
        </span>
      </div>
      <DiffView key={JSON.stringify([before, after])} diff={diff} layout="unified" wrap ignoreWhitespace={false} deferLargeDiff={false} />
    </div>
  );
}
