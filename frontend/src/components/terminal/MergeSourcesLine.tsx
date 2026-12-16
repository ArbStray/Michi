import React, { useId, useRef, useState } from 'react';
import type { MergeSource } from '../../state/mergeSources';
import { plural } from 'michi-shared';
import { FoldLine } from './FoldLine';
import { Reveal } from './agentBlockMotion';
import { MergeIcon } from './icons';

/** Names the caption spells out before "and N more"; the folded rows list every source. */
const NAMED = 3;

type OpenThread = (name: string, kind: string, nodeId?: string) => void;

function SourceName({ source, onMentionClick }: { source: MergeSource; onMentionClick?: OpenThread }) {
  if (source.gone || !onMentionClick) return <>{source.title}</>;
  return (
    <button type="button" className="terminal-message-thread-link"
      onClick={(event) => { event.stopPropagation(); onMentionClick(source.title, 'node', source.nodeId); }}>
      {source.title}
    </button>
  );
}

/**
 * A merge thread's sources as a source line, like the first message's
 * "From …" line under it: "Merged A and B ›", whole line toggles, the names
 * open their threads (owner 2026-12-03, docs/design/ux-guidelines.md). The
 * rows under it say what each source asked and how much of it came along.
 * Memoized: a streamed chunk rerenders the list, not this line.
 */
export const MergeSourcesLine = React.memo(function MergeSourcesLine({ sources, onMentionClick }: {
  sources: readonly MergeSource[];
  /** Opens a source the way a "From …" link opens its thread. */
  onMentionClick?: OpenThread;
}) {
  const [open, setOpen] = useState(false);
  const openedByClick = useRef(false);
  const bodyId = useId();
  if (sources.length === 0) return null;
  const named = sources.length > NAMED + 1 ? sources.slice(0, NAMED) : sources;
  const more = sources.length - named.length;
  const parts: React.ReactNode[] = named.map((source, i) => (
    <React.Fragment key={source.nodeId}>
      {i === 0 ? '' : i === named.length - 1 && !more ? ' and ' : ', '}
      <SourceName source={source} onMentionClick={onMentionClick} />
    </React.Fragment>
  ));
  return (
    <div className="mm-plan-result mm-merge-sources" title="Threads merged into this one">
      <FoldLine className="mm-plan-result__line" lead={<span className="ic"><MergeIcon size="sm" /></span>}
        open={open} onToggle={() => { openedByClick.current = !open; setOpen(!open); }} controls={open ? bodyId : undefined}>
        <span>Merged {parts}{more ? ` and ${more} more` : ''}</span>
      </FoldLine>
      <Reveal show={open} scrollOnOpen={openedByClick}>
        <div id={bodyId} className="mm-plan-result__body mm-merge-sources__body">
          {sources.map((source) => (
            <div key={source.nodeId} className="mm-merge-source">
              <SourceName source={source} onMentionClick={onMentionClick} />
              {source.ask && <span className="mm-merge-source__ask" title={source.ask}>{source.ask}</span>}
              <span className="mm-merge-source__count">{source.gone ? 'Deleted' : plural(source.messages, 'message')}</span>
            </div>
          ))}
        </div>
      </Reveal>
    </div>
  );
});
