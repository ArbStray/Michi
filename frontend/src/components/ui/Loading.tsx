import React from 'react';
import { SKELETON_STILL_LOADING_MS } from '../../state/nodeMessagesSelfHeal';
import { SPINNER_DELAY_MS } from '../../motion/tokens';
import { Button } from './controls';
import './Loading.css';

/** True once `ms` has passed (null: never), restarting when `key` changes. */
export function useElapsed(ms: number | null, key?: unknown): boolean {
  const [elapsed, setElapsed] = React.useState<{ ms: number; key: unknown } | null>(null);
  React.useEffect(() => {
    setElapsed(null);
    if (ms === null) return undefined;
    const timer = setTimeout(() => setElapsed({ ms, key }), ms);
    return () => clearTimeout(timer);
  }, [ms, key]);
  return elapsed !== null && Object.is(elapsed.ms, ms) && Object.is(elapsed.key, key);
}

type SlowProps = {
  /** Offered with "Still loading…" once the load is slow. */
  onRetry?: () => void;
  /** When the load counts as slow; false: never. */
  slowAfterMs?: number | false;
  /** Restarts the timers (a different page, run or file in the same place). */
  resetKey?: unknown;
};

function useSlow({ slowAfterMs = SKELETON_STILL_LOADING_MS, resetKey }: SlowProps): boolean {
  return useElapsed(slowAfterMs === false ? null : slowAfterMs, resetKey);
}

function SlowLine({ onRetry }: { onRetry?: () => void }) {
  return <div className="ui-loading-slow">
    <span role="status">Still loading…</span>
    {onRetry && <Button variant="ghost" size="sm" onClick={onRetry}>Retry</Button>}
  </div>;
}

/** Nothing until the load is slow, then "Still loading…" with Retry: for a skeleton drawn by its own surface. */
export function StillLoading({ onRetry, slowAfterMs, resetKey }: SlowProps) {
  return useSlow({ slowAfterMs, resetKey }) ? <SlowLine onRetry={onRetry} /> : null;
}

const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');

/**
 * The one status line a region shows while it loads when its layout is not
 * known (ST-14): muted, where the content will appear, and after
 * SKELETON_STILL_LOADING_MS "Still loading…" with Retry.
 *
 * `delayed`, for a wait that may be short (a local file read, a folder's
 * listing, a cached chunk): the box keeps its place and its aria-busy, but
 * says nothing until SPINNER_DELAY_MS has passed, so a read that lands sooner
 * paints no "Loading…" frame (ST-14, TR-31). The slow line is unaffected.
 */
export function LoadingNote({ label, className, style, inset, delayed = false, onRetry, slowAfterMs, resetKey }: SlowProps & {
  label: string;
  className?: string;
  /** Layout and size (an indent in a tree); never its colour (ST-05). */
  style?: React.CSSProperties;
  /** `pane`: the pane gutter around it, for a loader that fills a pane or a page. */
  inset?: 'pane';
  /** Say nothing until the wait passes SPINNER_DELAY_MS. */
  delayed?: boolean;
}) {
  const slow = useSlow({ slowAfterMs, resetKey });
  const shown = useElapsed(delayed ? SPINNER_DELAY_MS : null, resetKey) || !delayed;
  return <div className={cx('ui-loading-note', inset && `ui-loading-note--${inset}`, className)} style={style} aria-busy="true" data-delayed={shown ? undefined : ''}>
    <span role="status">{slow ? 'Still loading…' : shown ? label : ''}</span>
    {slow && onRetry && <Button variant="ghost" size="sm" onClick={onRetry}>Retry</Button>}
  </div>;
}

const LINE_WIDTHS = ['72%', '54%', '64%', '46%', '58%'];

/**
 * Bars that hold a list's place while it loads (ST-14: a known layout loads
 * as a skeleton). `side` lines them up with the sidebar's rows, `line` with
 * menu and picker rows, `card` draws Scheduled's 48px blocks.
 */
export function SkeletonList({ label, rows = 3, variant = 'line', className, onRetry, slowAfterMs, resetKey }: SlowProps & {
  label: string;
  rows?: number;
  variant?: 'line' | 'side' | 'card';
  className?: string;
}) {
  const slow = useSlow({ slowAfterMs, resetKey });
  return <div className={cx('ui-skeleton', `ui-skeleton--${variant}`, className)} role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, index) => <span key={index} className="ui-skeleton__row" aria-hidden="true">
      <span className="ui-skeleton__bar" style={variant === 'card' ? undefined : { width: LINE_WIDTHS[index % LINE_WIDTHS.length] }} />
    </span>)}
    {slow && <SlowLine onRetry={onRetry} />}
  </div>;
}

/**
 * A document's place while it loads: caption, title and a few paragraphs,
 * then "Still loading…" with Retry once it is slow.
 */
export function DocumentSkeleton({ label = 'Loading page…', onRetry, slowAfterMs, resetKey }: SlowProps & { label?: string }) {
  const slow = useSlow({ slowAfterMs, resetKey });
  return <div className="ui-skeleton ui-skeleton--doc" aria-busy="true">
    <span className="sr-only" role="status">{label}</span>
    <span className="ui-skeleton__bar ui-skeleton__caption" aria-hidden="true" />
    <span className="ui-skeleton__bar ui-skeleton__title" aria-hidden="true" />
    <span className="ui-skeleton__bar" style={{ width: '62%' }} aria-hidden="true" />
    <span className="ui-skeleton__bar ui-skeleton__para" aria-hidden="true" />
    <span className="ui-skeleton__bar" style={{ width: '48%' }} aria-hidden="true" />
    {slow && <SlowLine onRetry={onRetry} />}
  </div>;
}

/** One bar filling a block whose height is known (a component frame), padding included. */
export function SkeletonBlock({ label, height, className }: { label: string; height: number; className?: string }) {
  return <div className={cx('ui-skeleton', 'ui-skeleton--block', className)} style={{ height }} role="status" aria-label={label} aria-busy="true">
    <span className="ui-skeleton__bar" aria-hidden="true" />
  </div>;
}
