import { useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Reveal, RevealList, type RevealRow } from './agentBlockMotion';
import { CheckIcon, ChevronRightIcon, ClockIcon, DocIcon } from './icons';
import './ReceiptLedger.css';

/** A row's growing boxes stay in the list's columns, so verbs and Views still line up. */
const LEDGER_ROW: CSSProperties = { gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'subgrid' };

/**
 * Under a reply: everything it changed, one row per thing, in one list. A row
 * that arrives while the reply is on screen grows in; `enter` false (a reply
 * that came with history) shows later rows settled too.
 */
export function ReceiptLedger({ rows, enter, label = 'What this reply changed', footer }: {
  rows: readonly RevealRow[];
  enter: boolean;
  label?: string;
  /** One action for the whole list (a check-in's Undo all), under its rows, in its box. */
  footer?: ReactNode;
}) {
  return (
    <div className="receipt-ledger">
      <div role="list" className="receipt-ledger__list" aria-label={label}>
        <RevealList rows={rows} enter={enter} rowStyle={LEDGER_ROW} />
        {footer && <div className="receipt-ledger__foot">{footer}</div>}
      </div>
    </div>
  );
}

/** The row's mark: what kind of thing it is; the companion's changes, which have no kind of their own, a check. */
function KindIcon({ kind }: { kind: 'page' | 'scheduled-job' | 'companion' }) {
  const Icon = kind === 'page' ? DocIcon : kind === 'scheduled-job' ? ClockIcon : CheckIcon;
  return <Icon size="sm" className="receipt-row__glyph" />;
}

/**
 * One thing a reply changed: verb, name, a short note and its own View.
 * The verbs line up in a column. The row opens from anywhere on it (UX-PD-02):
 * its details when given (the chevron is the row's button, its ::after covers
 * the row, and View and the open details sit above it), else what an `opens`
 * action opens (View's ::after covers the row), as a page's result card does
 * (ST-20). An action that changes something, such as Undo, keeps to its word.
 */
export function ReceiptRow({ kind, verb, object, meta, action, details, detailsName = 'details' }: {
  kind: 'page' | 'scheduled-job' | 'companion';
  verb: string;
  object: string;
  meta?: string | null;
  /**
   * `busy`: its work runs (ST-13): it reads "…", ignores presses and says so to assistive tech.
   * `opens`: it opens the thing the row names.
   */
  action?: { label: string; onClick: () => void; busy?: boolean; opens?: boolean } | null;
  details?: ReactNode;
  /** What the chevron opens, for its label. */
  detailsName?: string;
}) {
  const [open, setOpen] = useState(false);
  const openedByClickRef = useRef(false);
  const detailsId = useId();
  const line = meta ? `${verb} ${object} · ${meta}` : `${verb} ${object}`;
  const actionIsRow = !details && !!action?.opens;
  // The spaces between the cells keep the row's text readable as one line; a grid ignores them.
  return (
    <div role="listitem" className="receipt-row" data-receipt={kind}>
      <KindIcon kind={kind} />
      <span className="receipt-row__verb">{verb}</span>{' '}
      <span className="receipt-row__object" title={details || actionIsRow ? undefined : line}>{object}</span>{' '}
      {meta && <span className="receipt-row__meta">{meta}</span>}
      {(action || details) && <>{' '}<span className="receipt-row__actions">
        {action && (
          <button type="button" className="receipt-row__link" aria-disabled={action.busy || undefined} aria-busy={action.busy || undefined}
            data-row-button={actionIsRow || undefined}
            // It covers the name, so it carries the name's full line.
            title={actionIsRow ? line : undefined}
            onClick={action.busy ? undefined : action.onClick}>{action.busy ? `${action.label}…` : action.label}</button>
        )}
        {details && (
          <button
            type="button"
            className="receipt-row__toggle"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`${open ? 'Hide' : 'Show'} ${detailsName}`}
            // It covers the name, so it carries the name's full line.
            title={line}
            onClick={() => { openedByClickRef.current = !open; setOpen(!open); }}
          >
            <ChevronRightIcon />
          </button>
        )}
      </span></>}
      {details && (
        <div className="receipt-row__details" id={detailsId}>
          {/* A few facts: find reads them whatever it searches for. */}
          <Reveal show={open} scrollOnOpen={openedByClickRef} find={{ probe: () => true, reveal: () => setOpen(true) }}>{details}</Reveal>
        </div>
      )}
    </div>
  );
}
