import React from 'react';
import { BOT_LEDGER_GLYPH, type BotDto, type BotLedgerKind, type BotLedgerLine } from 'michi-shared';
import { relativeTime } from '../../../lib/relativeTime';
import { Button } from '../../ui/controls';
import { SkeletonList } from '../../ui/Loading';
import { HoverTip } from '../../ui/Popover';
import { ChevronLeftIcon } from '../icons';
import { BotAvatar } from './BotAvatar';
import '../rail/rail.css';
import './botLedger.css';

export interface BotLedgerViewProps {
  bot: Pick<BotDto, 'id' | 'name' | 'shape' | 'color'>;
  /** The lines loaded so far, in any order. */
  lines: readonly BotLedgerLine[];
  /** How far the Bot has read its ledger: lines at or below it have reached a turn. */
  cursorSeq: number;
  /** What `onLoadOlder` asks for next; null once the first line is loaded. */
  nextBefore: number | null;
  /** How the load stands. A failed load keeps the lines already shown. */
  status?: 'ready' | 'loading' | 'error';
  /** A page of older lines is on its way. */
  loadingOlder?: boolean;
  /** Opens where the line happened: its task or conversation. */
  onOpenSource: (line: BotLedgerLine) => void;
  onLoadOlder?: (before: number) => void;
  onRetry?: () => void;
  /** Shown as a Back button before the title, where the view replaced another. */
  onBack?: () => void;
  /** The clock the line times count from (tests pass a fixed one). */
  now?: number;
}

/** The glyph's ink: what waits on someone, what failed, what ended well; the rest is quiet. */
const TONE: Partial<Record<BotLedgerKind, 'you' | 'ok' | 'waiting' | 'asking' | 'failed'>> = {
  user_said: 'you',
  chose: 'ok', approved: 'ok', done: 'ok', marked_done: 'ok',
  needs_you: 'waiting',
  needs_bot: 'asking',
  denied: 'failed', failed: 'failed',
};

/** A line leads somewhere when it names a conversation or a task. */
const hasSource = (line: BotLedgerLine) => line.nodeId !== null || line.task !== null;

/**
 * A Bot's ledger (UI15): one line for each thing that happened in its
 * sessions, newest first, with a rule where the Bot has read up to. A line
 * opens its source; older lines load a page at a time.
 */
export function BotLedgerView({ bot, lines, cursorSeq, nextBefore, status = 'ready', loadingOlder = false, onOpenSource, onLoadOlder, onRetry, onBack, now }: BotLedgerViewProps) {
  const titleId = React.useId();
  const newestFirst = React.useMemo(() => [...lines].sort((a, b) => b.seq - a.seq), [lines]);
  // The rule sits above the newest line the Bot has read.
  const readFrom = newestFirst.findIndex((line) => line.seq <= cursorSeq);

  return (
    <section className="bot-ledger" aria-labelledby={titleId}>
      <header className="bot-ledger__head">
        {onBack && (
          <HoverTip label="Back">
            <button type="button" className="t-icon-btn bot-ledger__back" aria-label="Back" onClick={onBack}><ChevronLeftIcon size="lg" /></button>
          </HoverTip>
        )}
        <BotAvatar shape={bot.shape} color={bot.color} size="sm" />
        <h2 className="bot-ledger__title" id={titleId}>{bot.name}’s ledger</h2>
      </header>
      {status === 'loading' && newestFirst.length === 0 && <SkeletonList variant="side" label="Loading ledger…" onRetry={onRetry} />}
      {status === 'error' && (
        <div className="area-side__note" data-state="failed" role="status">
          <span>Couldn’t load the ledger.</span>
          {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
        </div>
      )}
      {status === 'ready' && newestFirst.length === 0 && <div className="area-side__note" data-state="empty">Nothing yet.</div>}
      {newestFirst.length > 0 && (
        <ol className="bot-ledger__lines">
          {newestFirst.map((line, index) => {
            const body = (
              <>
                <span className="bot-ledger__glyph" data-tone={TONE[line.kind]} aria-hidden="true">{BOT_LEDGER_GLYPH[line.kind]}</span>
                <span className="bot-ledger__text">{line.text}</span>
                <span className="bot-ledger__time">{relativeTime(line.at, now)}</span>
              </>
            );
            return (
              <React.Fragment key={line.seq}>
                {index === readFrom && <li className="bot-ledger__cursor" data-ledger-cursor=""><span>{bot.name} read up to here</span></li>}
                <li data-ledger-line={line.id}>
                  {hasSource(line)
                    ? <button type="button" className="bot-ledger__line" onClick={() => onOpenSource(line)}>{body}</button>
                    : <div className="bot-ledger__line">{body}</div>}
                </li>
              </React.Fragment>
            );
          })}
        </ol>
      )}
      {nextBefore !== null && onLoadOlder && newestFirst.length > 0 && (
        <div className="bot-ledger__more">
          <Button size="sm" variant="ghost" busy={loadingOlder} busyLabel="Loading…" onClick={() => onLoadOlder(nextBefore)}>Load older</Button>
        </div>
      )}
    </section>
  );
}
