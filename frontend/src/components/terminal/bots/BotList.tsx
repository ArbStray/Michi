import React from 'react';
import type { BotListItem, BotPreviewKind } from 'michi-shared';
import { useCommandKey } from '../../../state/keymapDisplay';
import { relativeTime } from '../../../lib/relativeTime';
import { Button } from '../../ui/controls';
import { SkeletonList } from '../../ui/Loading';
import { HoverTip } from '../../ui/Popover';
import { PlusIcon, SearchIcon } from '../icons';
import { SidebarScroller } from '../SidebarScroller';
import { BotAvatar } from './BotAvatar';
import '../sidebar.css';
import '../rail/rail.css';
import './botList.css';

export interface BotListProps {
  /** The Bots to list, in any order; an archived Bot is left out by whoever loads them. */
  bots: readonly BotListItem[];
  /** The Bot whose main chat is in view: its row is the current one. */
  currentBotId: string | null;
  /** How the load stands. A failed refresh keeps the Bots already listed. */
  status?: 'ready' | 'loading' | 'error';
  onSelect: (botId: string) => void;
  /** Opens ⌘K. */
  onSearch: () => void;
  onNewBot: () => void;
  onRetry?: () => void;
  /** The clock the row times count from (tests pass a fixed one). */
  now?: number;
}

/** Michi first, then the others in their saved order. */
export function orderBots<T extends Pick<BotListItem, 'builtin' | 'position' | 'createdAt'>>(bots: readonly T[]): { builtin: T[]; others: T[] } {
  const byPosition = (a: T, b: T) => a.position - b.position || a.createdAt - b.createdAt;
  return {
    builtin: bots.filter((bot) => bot.builtin).sort(byPosition),
    others: bots.filter((bot) => !bot.builtin).sort(byPosition),
  };
}

/**
 * The row's second line: what waits on the user or failed, else the latest
 * reply (the user's own behind "You:", which the server never adds), or the
 * Bot's role before it has one.
 */
export function botPreviewText(bot: Pick<BotListItem, 'preview' | 'role'>): string {
  const preview = bot.preview;
  const text = !preview ? bot.role : preview.kind === 'reply' && preview.by === 'user' ? `You: ${preview.text}` : preview.text;
  return text.replace(/\s+/g, ' ').trim();
}

/** The second line's ink: a pending request in the waiting tone, a failure in the error tone. */
const PREVIEW_TONE: Partial<Record<BotPreviewKind, 'waiting' | 'failed'>> = { pending: 'waiting', failed: 'failed' };

/** What the avatar's states say, for a screen reader. */
function stateWords(bot: BotListItem): string {
  return [
    bot.running && 'running',
    bot.pendingCount > 0 && `${bot.pendingCount} ${bot.pendingCount === 1 ? 'needs' : 'need'} you`,
    bot.unread && 'new report',
  ].filter(Boolean).join(', ');
}

const ROW = '[data-bot-row]';

/**
 * The left column in Bot mode: Michi, a rule, then the other Bots, each with
 * its mark, name, last activity time and one line: what waits on you, what
 * failed, or its latest reply. There is no Recent here (D12); a
 * task is found from the main chat's receipts, the Tasks panel and ⌘K.
 * Rows are buttons: Enter or Space opens a Bot's main chat, ↑ ↓ Home End move
 * between rows.
 */
export function BotList({ bots, currentBotId, status = 'ready', onSelect, onSearch, onNewBot, onRetry, now }: BotListProps) {
  const commandKey = useCommandKey();
  const { builtin, others } = React.useMemo(() => orderBots(bots), [bots]);
  const listed = builtin.length + others.length > 0;

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW));
    const at = rows.findIndex((row) => row === document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
      : Math.min(rows.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)));
    rows[next]?.focus();
  };

  const row = (bot: BotListItem) => {
    const current = bot.id === currentBotId;
    const states = stateWords(bot);
    return (
      <button key={bot.id} type="button" className="area-side__row is-strong bot-row" data-bot-row={bot.id} aria-current={current ? 'true' : undefined}
        onClick={() => onSelect(bot.id)}>
        <BotAvatar shape={bot.shape} color={bot.color} size="lg" running={bot.running} pendingCount={bot.pendingCount} unread={bot.unread} />
        <span className="area-side__text">
          <span className="bot-row__line">
            <span className="area-side__label">{bot.name}</span>
            <span className="bot-row__time">{relativeTime(bot.lastActivityAt, now)}</span>
          </span>
          <span className="area-side__sub" data-tone={bot.preview ? PREVIEW_TONE[bot.preview.kind] : undefined}>{botPreviewText(bot)}</span>
        </span>
        {states && <span className="sr-only">{states}</span>}
      </button>
    );
  };

  return (
    <div className="area-side bot-list" aria-label="Bots">
      <div className="sidebar-view-bar bot-list__head">
        <span className="bot-list__title">Bots</span>
        <HoverTip label="Search" kbd={commandKey('palette.toggle')}>
          <button type="button" className="t-icon-btn sidebar-view-search" aria-label="Search" onClick={onSearch}>
            <SearchIcon />
          </button>
        </HoverTip>
        <HoverTip label="New Bot">
          <button type="button" className="t-icon-btn sidebar-view-search" aria-label="New Bot" onClick={onNewBot}>
            <PlusIcon />
          </button>
        </HoverTip>
      </div>
      <SidebarScroller className="area-side__grow">
        {status === 'loading' && !listed && <SkeletonList variant="side" label="Loading Bots…" onRetry={onRetry} />}
        {status === 'error' && (
          <div className="area-side__note" data-state="failed" role="status">
            <span>Couldn’t load Bots.</span>
            {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>}
          </div>
        )}
        {status === 'ready' && !listed && <div className="area-side__note" data-state="empty">No Bots yet.</div>}
        {listed && (
          <div className="bot-list__rows" onKeyDown={onKeyDown}>
            {builtin.map(row)}
            {builtin.length > 0 && others.length > 0 && <div className="bot-list__rule" role="separator" />}
            {others.map(row)}
          </div>
        )}
      </SidebarScroller>
    </div>
  );
}
