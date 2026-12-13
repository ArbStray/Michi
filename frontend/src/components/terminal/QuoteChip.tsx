import { useId, useRef, useState } from 'react';
import { splitQuotePreview } from '../../lib/commentFormat';
import type { AnyQuoteSource } from '../../lib/quoteFormat';
import { relativeTime } from '../../lib/relativeTime';
import { quoteSourceOf, sentContextChips } from '../../state/assistant/assistantContext';
import type { QuoteOrigin } from '../../state/quoteOrigins';
import { HoverCard } from '../ui/HoverCard';
import { useInAssistantScope } from './assistant/assistantScope';
import { SentAttachmentChips } from './assistant/AssistantAttachments';
import { CtxExpandButton, oneLine, sourceMeta, useClipped } from './ContextItem';
import { QuoteSourceIcon, ReplyIcon } from './icons';

interface Props {
  text: string;
  /** Where the quote came from (ChatMessage.quoteSource). */
  source?: AnyQuoteSource;
  /** Names the row for the passage it marks (replyQuoteKey). */
  replyKey?: string;
  /** The reply the passage is in (quoteOrigins): the row goes back to it. */
  origin?: QuoteOrigin;
  onOpenOrigin?: (origin: QuoteOrigin) => void;
}

/** The branch card's width (BranchQuoteUnderline CARD_WIDTH): the two cards are one kind. */
const ORIGIN_CARD_WIDTH = 364;
/** Longer passages keep their two ends (splitQuotePreview), so the card stays a few lines. */
const ORIGIN_PASSAGE_CHARS = 120;

/**
 * The passage a sent user message replied to, as the composer's quote row
 * showed it: the reply arrow, then the passage on one line. It can no
 * longer be dismissed, only unfolded, and offers that only when the line
 * cuts text. Attached context (the ⌘J assistant's page and chips) shows as
 * the chips the composer showed (`Today · <title>`), not as its wire lines;
 * a selection sent with it keeps its quote row. A quote of a reply (its
 * origin) goes back to the passage: hovering the row shows where it is, and
 * the card or the row's ↰ jumps there.
 */
export function QuoteChip({ text, source, replyKey, origin, onOpenOrigin }: Props) {
  // The source isn't stored: after a reload the assistant's own messages read it from the quote's opening.
  const inAssistant = useInAssistantScope();
  const resolved = source ?? (inAssistant ? quoteSourceOf(text) : undefined);
  const attached = resolved?.type === 'attached' ? sentContextChips(text) : null;
  if (attached && attached.chips.length > 0) {
    return (
      <>
        <SentAttachmentChips chips={attached.chips} />
        {attached.selection && <QuoteRow text={attached.selection} replyKey={replyKey} />}
      </>
    );
  }
  // A file's or attached context's quote is not from a reply.
  return <QuoteRow text={text} source={resolved} replyKey={replyKey} origin={resolved ? undefined : origin} onOpenOrigin={onOpenOrigin} />;
}

function originLabel(origin: QuoteOrigin): string {
  return origin.where === 'parent' ? `Go to the passage in ${origin.title}` : 'Go to the passage above';
}

/**
 * Where the passage is, as a footnote card like the branch card the parent
 * shows on it: the conversation, then the passage among the words around it,
 * underlined as it is there. The whole card goes there.
 */
function QuoteOriginCard({ origin, passage, onOpen }: { origin: QuoteOrigin; passage: string; onOpen: () => void }) {
  const { head, tail } = splitQuotePreview(passage.replace(/\s+/g, ' ').trim(), ORIGIN_PASSAGE_CHARS);
  const context = origin.context;
  return (
    <button type="button" className="t-branch-card-item t-quote-origin" aria-label={originLabel(origin)} onClick={onOpen}>
      <span className="t-branch-card-head">
        <QuoteSourceIcon className="t-branch-card-glyph" />
        <span className="t-branch-card-title">{origin.where === 'parent' ? origin.title : 'Earlier in this chat'}</span>
        {origin.at !== undefined && (
          <span className="t-branch-card-state"><span className="t-branch-card-time">{relativeTime(origin.at)}</span></span>
        )}
      </span>
      <span className="t-quote-origin-text">
        {context && `${context.moreBefore ? '…' : ''}${context.before}`}
        <span className="t-quote-origin-passage">{head}</span>
        {tail !== undefined && (
          <>
            <span className="t-quote-origin-gap" aria-hidden>⋯</span>
            <span className="t-quote-origin-passage">{tail}</span>
          </>
        )}
        {context && `${context.after}${context.moreAfter ? '…' : ''}`}
      </span>
    </button>
  );
}

function QuoteRow({ text, source, replyKey, origin, onOpenOrigin }: Props) {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const excerptRef = useRef<HTMLSpanElement>(null);
  const clipped = useClipped(expanded, text, excerptRef);
  const meta = sourceMeta(source, false);
  const back = origin && onOpenOrigin ? () => onOpenOrigin(origin) : undefined;

  const row = (
    <div
      className={['t-ctx is-quote is-msg', expanded ? 'is-expanded' : '', back ? 't-reveal-host' : ''].filter(Boolean).join(' ')}
      data-reply-key={replyKey}
    >
      <span className="t-ctx-mark">
        <ReplyIcon size="md" />
        <span className="t-ctx-label sr-only">Replying to selection</span>
      </span>
      <div className="t-ctx-line" id={textId}>
        <span ref={excerptRef} data-testid="quote-preview" className="t-ctx-excerpt">
          {expanded ? text.trim() : oneLine(text)}
        </span>
        {meta && <span className="t-ctx-meta">{meta}</span>}
        {back && origin && (
          // Over the row's unfold (the chevron's ::after covers the row); shown with its hover or focus, always on touch.
          <button type="button" className="t-ctx-btn t-ctx-jump t-reveal" aria-label={originLabel(origin)} onClick={back}>
            <QuoteSourceIcon size="sm" />
          </button>
        )}
      </div>
      {(clipped || expanded) && (
        <CtxExpandButton
          label="Show full quote"
          expanded={expanded}
          controls={textId}
          onToggle={() => setExpanded((v) => !v)}
        />
      )}
    </div>
  );
  if (!back || !origin) return row;
  // Hovering the row, or the keyboard on its buttons, shows where the passage is (HoverCard: none on touch).
  return (
    <HoverCard
      label={origin.where === 'parent' ? `Quoted from ${origin.title}` : 'Quoted from earlier in this chat'}
      width={ORIGIN_CARD_WIDTH}
      card={(close) => <QuoteOriginCard origin={origin} passage={text} onOpen={() => { close(); back(); }} />}
    >
      {row}
    </HoverCard>
  );
}
