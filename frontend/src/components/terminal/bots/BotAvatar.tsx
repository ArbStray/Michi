import type { BotColor, BotShape } from 'michi-shared';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import { UnreadDot } from '../UnreadDot';
import './botAvatar.css';

/** sm sits in a line of text or a chip, md in a header or a picker, lg in a Bot list row. */
type BotAvatarSize = 'sm' | 'md' | 'lg';

/** Michi's glyph inside its round ground (16, 24 and 40px in botAvatar.css), per size. */
const GLYPH_PX: Record<BotAvatarSize, number> = { sm: 10, md: 15, lg: 25 };

/** Counts past this show as "9+", as the sidebar's unread count does. */
const COUNT_MAX = 9;

interface BotAvatarProps {
  shape: BotShape;
  /** Null for the built-in Michi Bot, whose mark has no identity color. */
  color: BotColor | null;
  size?: BotAvatarSize;
  /** Something of the Bot's runs now: the spinner's arc turns around the mark. */
  running?: boolean;
  /** Its tasks waiting on the user: a count at the top right, none at 0. */
  pendingCount?: number;
  /** An unopened report: the unread dot at the bottom right. */
  unread?: boolean;
  /** Names the mark where no name stands beside it; without one it is decoration. */
  label?: string;
}

/**
 * A Bot's identity mark: its shape in its color, or Michi's glyph for the
 * built-in Bot. The states sit around the mark and outside its box, so a row
 * keeps its layout when one appears.
 */
export function BotAvatar({ shape, color, size = 'md', running = false, pendingCount = 0, unread = false, label }: BotAvatarProps) {
  const michi = shape === 'michi';
  return (
    <span className="bot-avatar" data-size={size} data-running={running ? '' : undefined}
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <span className="bot-avatar__mark" data-shape={shape} data-color={michi ? undefined : color ?? undefined}>
        {michi && <CompanionGlyph size={GLYPH_PX[size]} />}
      </span>
      {running && <span className="bot-avatar__ring" />}
      {pendingCount > 0 && <span className="bot-avatar__count">{pendingCount > COUNT_MAX ? `${COUNT_MAX}+` : pendingCount}</span>}
      {unread && <span className="bot-avatar__unread"><UnreadDot mark="self" inline /></span>}
    </span>
  );
}
