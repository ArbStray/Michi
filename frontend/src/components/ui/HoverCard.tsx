import React from 'react';
import { lastInputWasKeyboard, lastInputWasTouch } from '../../lib/inputModality';
import { HOVER_TIP_DELAY_MS, hoverTipsWarm, PopoverSurface, warmHoverTips } from './Popover';
import './HoverCard.css';

/** The gap between the anchor and the card; the card's bridge spans it. */
const CARD_GAP = 6;
const VIEWPORT_MARGIN = 8;

interface HoverCardAnchorProps {
  ref?: React.Ref<HTMLElement>;
  onMouseEnter?: React.MouseEventHandler<HTMLElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onPointerDown?: React.PointerEventHandler<HTMLElement>;
  'aria-describedby'?: string;
}

export interface HoverCardProps {
  /** The card's contents, rendered only while it is open; `close` is for an action in it that leaves (it navigates). */
  card: (close: () => void) => React.ReactNode;
  /** The card's accessible name. */
  label: string;
  /** CSS px; the card never runs wider than the window. */
  width?: number;
  disabled?: boolean;
  children: React.ReactElement<HoverCardAnchorProps>;
}

const within = (ref: React.RefObject<HTMLElement | null>, target: EventTarget | null): boolean => target instanceof Node && !!ref.current?.contains(target);

/** The anchor's first line box: an inline link that wraps opens its card under where it starts. */
function anchorBox(el: HTMLElement): DOMRect {
  const first = el.getClientRects()[0];
  return first ?? el.getBoundingClientRect();
}

/**
 * A card of details and actions for one anchor (a smart link), on hover or
 * keyboard focus. It keeps HoverTip's rules (TR-14): the default dwell
 * (HOVER_TIP_DELAY_MS, none within the warm window after a tip or card
 * closed), keyboard focus opens it at once, a click's focus and a tap open
 * nothing, and the anchor, the card and the gap between them are one hover
 * area (a transparent bridge, no hide timer). It closes in one frame on Esc,
 * on blur unless focus moved into it, and on a press outside it (or on the
 * anchor, which then does its own thing). The anchor is cloned, so layout is
 * unchanged. The card is a PopoverSurface that only fades in, on
 * `--term-float-bg` with `--ui-radius-lg` (TK-03, TK-20), placed under the
 * anchor's first line or above it when there is no room.
 */
export function HoverCard({ card, label, width = 340, disabled = false, children }: HoverCardProps) {
  const anchorRef = React.useRef<HTMLElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = React.useState(false);
  const [place, setPlace] = React.useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const cardId = React.useId();
  const childRef = children.props.ref;

  const clearTimer = React.useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);

  const hide = React.useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  const showNow = React.useCallback(() => {
    if (disabled || lastInputWasTouch()) return;
    clearTimer();
    setOpen(true);
  }, [clearTimer, disabled]);

  const showAfterHover = React.useCallback(() => {
    if (disabled || lastInputWasTouch()) return;
    clearTimer();
    if (hoverTipsWarm()) {
      setOpen(true);
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setOpen(true);
    }, HOVER_TIP_DELAY_MS);
  }, [clearTimer, disabled]);

  React.useEffect(() => {
    if (disabled) hide();
    return clearTimer;
  }, [clearTimer, disabled, hide]);

  const measure = React.useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor?.isConnected) {
      hide();
      return;
    }
    const box = anchorBox(anchor);
    const cardWidth = cardRef.current?.offsetWidth || Math.min(width, window.innerWidth - 2 * VIEWPORT_MARGIN);
    const cardHeight = cardRef.current?.offsetHeight ?? 0;
    const left = Math.min(Math.max(VIEWPORT_MARGIN, box.left), Math.max(VIEWPORT_MARGIN, window.innerWidth - cardWidth - VIEWPORT_MARGIN));
    const below = box.bottom + CARD_GAP;
    const roomAbove = box.top - CARD_GAP - VIEWPORT_MARGIN;
    const roomBelow = window.innerHeight - VIEWPORT_MARGIN - below;
    setPlace(prev => {
      const above = prev?.bottom !== undefined
        ? cardHeight <= roomAbove || roomAbove > roomBelow
        : cardHeight > roomBelow && roomAbove > roomBelow;
      const next = above ? { left, bottom: window.innerHeight - box.top + CARD_GAP } : { left, top: below };
      return prev?.left === left && prev.top === next.top && prev.bottom === next.bottom ? prev : next;
    });
  }, [hide, width]);

  // Placed before paint, then again once the card has its real size.
  const placed = place !== null;
  React.useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return undefined;
    }
    measure();
    let frame: number | null = null;
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(() => { frame = null; measure(); });
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (cardRef.current) observer?.observe(cardRef.current);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [open, measure, placed]);

  React.useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const focusInCard = !!cardRef.current?.contains(document.activeElement);
      hide();
      if (focusInCard) anchorRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && cardRef.current?.contains(target)) return;
      hide();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown, true);
      warmHoverTips();
    };
  }, [open, hide]);

  const setAnchor = React.useCallback((el: HTMLElement | null) => {
    anchorRef.current = el;
    if (typeof childRef === 'function') childRef(el);
    else if (childRef != null) (childRef as React.MutableRefObject<HTMLElement | null>).current = el;
  }, [childRef]);

  /** A pointer or focus that leaves the anchor for the card, or the card for the anchor, stays in the card's area. */
  const hideUnlessInto = (other: React.RefObject<HTMLElement | null>, to: EventTarget | null) => {
    if (!within(other, to)) hide();
  };

  const shown = open && !disabled;
  const anchor = React.cloneElement(children, {
    ref: setAnchor,
    'aria-describedby': shown ? cardId : children.props['aria-describedby'],
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => {
      children.props.onMouseEnter?.(event);
      showAfterHover();
    },
    onMouseLeave: (event: React.MouseEvent<HTMLElement>) => {
      children.props.onMouseLeave?.(event);
      hideUnlessInto(cardRef, event.relatedTarget);
    },
    onFocus: (event: React.FocusEvent<HTMLElement>) => {
      children.props.onFocus?.(event);
      if (lastInputWasKeyboard()) showNow();
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      children.props.onBlur?.(event);
      hideUnlessInto(cardRef, event.relatedTarget);
    },
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      children.props.onPointerDown?.(event);
      hide();
    },
  });

  return (
    <>
      {anchor}
      {shown && (
        <PopoverSurface
          ref={cardRef}
          role="group"
          aria-label={label}
          escapeLayer="over"
          fadeOnly
          left={place?.left ?? -9999}
          top={place?.top}
          bottom={place?.bottom}
          width={width}
          maxWidth={`calc(100vw - ${2 * VIEWPORT_MARGIN}px)`}
          className="ui-hover-card"
          onMouseLeave={(event) => hideUnlessInto(anchorRef, event.relatedTarget)}
          style={{
            '--card-gap': `${CARD_GAP}px`,
            visibility: place ? 'visible' : 'hidden',
            background: 'var(--term-float-bg)',
            border: '1px solid var(--term-line)',
            borderRadius: 'var(--ui-radius-lg)',
            boxShadow: 'var(--term-float-shadow)',
          } as React.CSSProperties}
        >
          <div id={cardId} onBlur={(event) => { if (!within(cardRef, event.relatedTarget)) hideUnlessInto(anchorRef, event.relatedTarget); }}>{card(hide)}</div>
        </PopoverSurface>
      )}
    </>
  );
}
