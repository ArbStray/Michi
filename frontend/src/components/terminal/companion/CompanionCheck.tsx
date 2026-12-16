import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { CompanionCheckDto, CompanionConfigurableSource, CompanionItemDto } from 'michi-shared';
import { CompanionApiError, checkCompanionNow } from '../../../services/api/companion';
import {
  companionCheckMarkOf,
  companionCheckView,
  type CompanionCheckMark,
  type CompanionCheckView,
} from '../../../state/companion/companionCheck';
import { companionAgo } from '../../../state/companion/companionView';
import { CalendarIcon, ChatIcon, CheckIcon, MailIcon, PullRequestIcon, RefreshIcon, SpinnerIcon, WarningIcon, WorkflowIcon, type IconComponent } from '../icons';
import { CompanionGlyph } from './CompanionGlyph';

/*
 * Today's refresh (owner 2026-12-01, mocks/today-refresh): the ⟳ in Today's
 * header asks for a Check now; while it runs, a strip under the header shows
 * each source (queued, reading with "3/5", done, couldn't read) and Michi's
 * look after them, and each row marks where it stands in the place of its
 * time; once the sources are done the strip sums up what changed. Every mark
 * comes from the backend's check (companionCheck.ts): nothing is staged.
 */

/** Each item's mark while a check is shown; empty otherwise. */
const MarksContext = createContext<ReadonlyMap<string, CompanionCheckMark>>(new Map());
export const CompanionCheckMarksProvider = MarksContext.Provider;

/** The mark of a row (or a fold) standing for these items. */
export function useCompanionCheckMark(items: readonly Pick<CompanionItemDto, 'id'>[]): CompanionCheckMark | null {
  const marks = useContext(MarksContext);
  return marks.size === 0 ? null : companionCheckMarkOf(marks, items.map((item) => item.id));
}

const MARK_WORDS: Partial<Record<CompanionCheckMark, string>> = { changed: 'Updated', new: 'New', resolved: 'Resolved', unread: 'Not read' };

/**
 * A row's time, or its mark in the same place: a spinner while it is read,
 * a ✓ that gives way to the time, or a word that stays while the check is
 * shown. Queued keeps the time, fainter (CSS).
 */
export function CheckMeta({ meta, mark, className }: { meta: string; mark: CompanionCheckMark | null; className: string }) {
  const word = mark ? MARK_WORDS[mark] : undefined;
  return (
    <span className={className} data-check={mark ?? undefined}>
      {mark === 'reading' ? <span className="companion-check__reading" role="img" aria-label="Reading"><SpinnerIcon variant="line" size="sm" className="companion-check__spin" /></span>
        : word ? <span className="companion-check__word">{mark === 'unread' && <WarningIcon size="sm" aria-hidden="true" />}{word}</span>
        : <>
          {mark === 'same' && <span className="companion-check__same" aria-label="Read, no change"><CheckIcon size="sm" /></span>}
          <span className="companion-check__meta">{meta}</span>
        </>}
    </span>
  );
}

/**
 * Items a poll of the check shown just resolved stay a moment, marked
 * Resolved, so the user sees which went; then they leave in one frame, as
 * any row a poll took away does (TR-28).
 */
export const RESOLVED_HOLD_MS = 1_200;

export function useResolvedHold(items: readonly CompanionItemDto[], resolved: readonly string[]): readonly CompanionItemDto[] {
  // The items on screen last time (with those held), and those already held once: each is held one time only.
  const last = useRef(new Map<string, CompanionItemDto>());
  const released = useRef(new Set<string>());
  const [held, setHeld] = useState<ReadonlyMap<string, CompanionItemDto>>(() => new Map());
  const present = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  // Resolved by the check, gone from the items now, on screen last time: it stays from this very render.
  const leaving = resolved.filter((id) => !present.has(id) && !held.has(id) && !released.current.has(id) && last.current.has(id));
  const leavingKey = leaving.join(' ');
  useEffect(() => {
    if (!leavingKey) return;
    const ids = leavingKey.split(' ');
    const kept = new Map(ids.map((id) => [id, last.current.get(id)!] as const));
    setHeld((current) => new Map([...current, ...kept]));
    setTimeout(() => {
      for (const id of ids) released.current.add(id);
      setHeld((current) => new Map([...current].filter(([id]) => !kept.has(id))));
    }, RESOLVED_HOLD_MS);
  }, [leavingKey]);
  useEffect(() => {
    last.current = new Map([...items.map((item) => [item.id, item] as const), ...held]);
  }, [items, held]);
  return useMemo(() => {
    const extra = [...held.values(), ...leaving.map((id) => last.current.get(id)!)].filter((item) => !present.has(item.id));
    return extra.length === 0 ? items : [...items, ...extra];
    // `leaving` is leavingKey's, read in this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, held, leavingKey, present]);
}

/** ⟳ and when the last check was: Check now. Busy while one runs; the strip under the header says where it is. */
export function CompanionRefreshButton({ lastCheckAt, running, clock }: { lastCheckAt: number | null; running: boolean; clock: number }) {
  const [asking, setAsking] = useState(false);
  const busy = asking || running;
  const ask = async () => {
    if (busy) return;
    setAsking(true);
    try {
      await checkCompanionNow();
    } catch (error) {
      toast.error(error instanceof CompanionApiError && error.code === 'not_owner'
        ? 'Another Michi window is doing the checking'
        : `Couldn’t check now: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      setAsking(false);
    }
  };
  return (
    <button type="button" className="t-text-btn companion-refresh" aria-busy={busy || undefined} aria-disabled={busy || undefined}
      aria-label={busy ? 'Checking' : 'Check now'} title={busy ? undefined : 'Check now'} onClick={() => { void ask(); }}>
      <RefreshIcon size="sm" aria-hidden="true" />
      <span className="companion-refresh__label">{busy ? 'Checking…' : lastCheckAt === null ? 'Check now' : companionAgo(lastCheckAt, clock)}</span>
    </button>
  );
}

const LANE: Record<CompanionConfigurableSource, { icon: IconComponent; label: string }> = {
  michi: { icon: ChatIcon, label: 'Chats' },
  cr: { icon: PullRequestIcon, label: 'CRs' },
  pipeline: { icon: WorkflowIcon, label: 'Pipelines' },
  email: { icon: MailIcon, label: 'Email' },
  calendar: { icon: CalendarIcon, label: 'Calendar' },
};

const LANE_STATE: Record<string, string> = { queued: 'waiting', running: 'reading', ok: 'done', error: 'couldn’t read', skipped: 'turned off' };

function Lane({ lane }: { lane: CompanionCheckView['lanes'][number] }) {
  const { icon: Icon, label } = LANE[lane.kind];
  return (
    <span className="companion-check__lane" data-state={lane.state} title={lane.detail ?? undefined}
      aria-label={`${label}: ${lane.count ?? LANE_STATE[lane.state]}${lane.detail ? ` (${lane.detail})` : ''}`}>
      <Icon size="sm" aria-hidden="true" />
      <span className="companion-check__label">{label}</span>
      {lane.count && <span className="companion-check__count">{lane.count}</span>}
      {lane.state === 'running' && <span className="companion-check__dot" aria-hidden="true" />}
      {lane.state === 'ok' && <CheckIcon size="sm" className="companion-check__done" aria-hidden="true" />}
      {lane.state === 'error' && <WarningIcon size="sm" aria-hidden="true" />}
      {lane.progress !== null && <span className="companion-check__bar" aria-hidden="true"><span style={{ width: `${Math.round(lane.progress * 100)}%` }} /></span>}
    </span>
  );
}

/**
 * The strip under Today's header while a check is shown: its sources and
 * Michi's look while they read, then what they found. A count in the summary
 * points at its rows (they light up).
 */
export function CompanionCheckStrip({ check, name, onPoint }: { check: CompanionCheckDto; name: string; onPoint(ids: readonly string[]): void }) {
  const view = companionCheckView(check);
  // While the sources read, Michi's step waits after them; once they are done, only a look that started is said.
  const look = (view.running ? view.look !== 'none' : view.look === 'running' || view.look === 'done') && (
    <span className="companion-check__lane companion-check__look" data-state={view.look}
      aria-label={`${name}: ${view.look === 'waiting' ? 'looks after the sources' : view.look === 'running' ? 'looking' : 'looked'}`}>
      <CompanionGlyph size="sm" />
      <span className="companion-check__label">{name}</span>
      {view.look === 'running' && <SpinnerIcon variant="line" size="sm" className="companion-check__spin" aria-hidden="true" />}
      {view.look === 'done' && <CheckIcon size="sm" className="companion-check__done" aria-hidden="true" />}
    </span>
  );
  const counts: Array<{ key: string; tone: string; text: string; ids: readonly string[] }> = [
    { key: 'changed', tone: 'changed', text: `${view.changed} updated`, ids: view.ids.changed },
    { key: 'new', tone: 'new', text: `${view.created} new`, ids: view.ids.created },
    { key: 'resolved', tone: 'resolved', text: `${view.resolved} resolved`, ids: view.ids.resolved },
  ].filter((count) => count.ids.length > 0);
  return (
    <div className="companion-check" role="status" aria-live="polite" data-running={view.running ? '' : undefined}>
      {view.running ? (
        <div className="companion-check__lanes">
          {view.lanes.map((lane) => <Lane key={lane.kind} lane={lane} />)}
          {look && <span className="companion-check__sep" aria-hidden="true" />}
          {look}
        </div>
      ) : (
        <div className="companion-check__sum">
          {view.unread.length > 0 && (
            <span className="companion-check__chip" data-tone="unread">
              <WarningIcon size="sm" aria-hidden="true" />
              {view.unread.map((kind) => LANE[kind].label).join(', ')} not read
            </span>
          )}
          {counts.map((count) => (
            <button key={count.key} type="button" className="companion-check__chip" data-tone={count.tone} onClick={() => onPoint(count.ids)}>{count.text}</button>
          ))}
          {counts.length === 0 && view.unread.length === 0 && <span className="companion-check__chip" data-tone="same"><CheckIcon size="sm" aria-hidden="true" />No changes</span>}
          {look}
          <span className="companion-check__meta">{view.read} read{view.seconds !== null ? ` · ${view.seconds}s` : ''}</span>
        </div>
      )}
    </div>
  );
}
