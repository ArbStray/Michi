import { WorkspaceChipName } from '../WorkspaceChipName';
import React, { createContext, useContext, useId, useRef, useState, useSyncExternalStore } from 'react';
import { measureSurface, PopoverSurface } from '../../ui/Popover';
import { GlyphSwap, LabelSwap, RevealOnShow } from '../agentBlockMotion';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { useFadeOnShow } from '../useFadeOnShow';
import { SPINNER_DELAY_MS } from '../../../motion/tokens';
import { useElapsed } from '../../ui/Loading';
import { toast } from 'sonner';
import {
  companionIntentOf,
  type CompanionIntent,
  type CompanionItemDto,
  type CompanionItemWorkDto,
} from 'michi-shared';
import { Button } from '../../ui/controls';
import { isImeComposing } from '../../../lib/ime';
import { useCompanionName } from '../../../state/companion/companionName';
import { CompanionGlyph } from './CompanionGlyph';
import { CompanionVisibleText } from './CompanionVisibleText';
import { ChevronDownIcon, CloseIcon, FolderIcon, HandIcon, WarningIcon } from '../icons';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { ComposerShell } from '../ComposerShell';
import LazyMentionEditor from '../../LazyMentionEditor';
import type { MentionEditorHandle } from '../../MentionEditor';
import type { MentionRecord } from '../../../lib/mentions';
import { ActionMenu } from '../../ui/ActionMenu';
import '../spaces/conversation/conversation.css';

/**
 * Handing a Today item to Michi (owner, 2026-11-23): what the rows share to
 * start an item's intent and to follow it. CompanionToday provides it; a row
 * without it offers no ✦.
 */
export interface CompanionWorkActions {
  /** The workspaces a conversation may start in, and the one an item's would start in. */
  workspaces: ReadonlyArray<{ id: string; name: string }>;
  defaultWorkspace(item: CompanionItemDto): string | null;
  /** Starts the intent with the user's message; rejects with a user-safe message. */
  start(item: CompanionItemDto, intent: CompanionIntent, text: string, workspaceId: string | null): Promise<void>;
  /** Opens the conversation the item's work started. */
  openWork(item: CompanionItemDto): void;
}

const WorkContext = createContext<CompanionWorkActions | null>(null);
export const CompanionWorkProvider = WorkContext.Provider;
export const useCompanionWork = (): CompanionWorkActions | null => useContext(WorkContext);

/** An item's work that still has a say on its row: running, waiting, or with a result. */
export const workRuns = (work: CompanionItemWorkDto | null | undefined): boolean => work?.state === 'running' || work?.state === 'waiting';

/** An item's work with a conversation to open: not one that never began (`Couldn’t start: …`, its conversation removed). */
export const workOpens = (work: CompanionItemWorkDto | null | undefined): boolean => !!work && work.neverOpened !== true;

/** What the row's work line says (WorkLine), in words. */
export function companionWorkWords(item: CompanionItemDto, work: CompanionItemWorkDto): string {
  switch (work.state) {
    case 'running':
      return companionIntentOf(item, work.intent)?.doing ?? `${work.label}…`;
    case 'waiting':
      return work.summary ?? 'Needs you';
    case 'done':
      return work.summary ?? 'Done';
    case 'failed':
      return work.summary ?? 'Couldn’t finish';
  }
}

/**
 * The revision of a review whose result is a draft: Michi reviewed the CR as
 * it stands and the user has published no comment on that revision (the
 * backend's `reviewedRevision`, absent from an older one). Null otherwise.
 */
export function companionWorkDraft(item: CompanionItemDto): number | null {
  const { work, facts } = item;
  if (item.subtype !== 'cr_review_requested' && item.subtype !== 'cr_review_stale') return null;
  if (!work || work.intent !== 'review' || work.state !== 'done' || work.stale) return null;
  if (facts.reviewedRevision === undefined || facts.reviewedRevision === facts.revision) return null;
  return typeof facts.revision === 'number' ? facts.revision : null;
}

/** The word after an item's work: `Older` when the item changed since, `Draft` when its review is not on the CR (owner, 2026-12-09). */
export function WorkMark({ item }: { item: CompanionItemDto }) {
  const name = useCompanionName();
  if (item.work?.stale) return <span className="companion-work__stale">Older</span>;
  const draft = companionWorkDraft(item);
  if (draft === null) return null;
  return <span className="companion-work__stale" data-tone="draft" title={`${name}’s review of rev ${draft} hasn’t been published`}>Draft</span>;
}

/**
 * The work line's place under a row's words. A result from before the item's
 * latest change stays off the row (owner, 2026-12-09): the row says why it is
 * back, and its menu and a phone's sheet still open that work.
 */
export function WorkLineSlot({ item }: { item: CompanionItemDto | null | undefined }) {
  const reduced = useReducedMotion();
  const work = item?.work;
  const show = !!work && !(work.stale && work.state === 'done');
  const fade = useFadeOnShow(show);
  const line = show && item && <WorkLine item={item} />;
  return reduced ? (show && <div className="companion-work-slot" data-fade-in={fade}>{line}</div>)
    : <RevealOnShow show={show}>{line}</RevealOnShow>;
}

function WorkSpinner({ startedAt }: { startedAt: number }) {
  const [delay] = useState(() => Math.max(0, startedAt + SPINNER_DELAY_MS - Date.now()));
  const elapsed = useElapsed(delay || null);
  return <span aria-hidden="true" className="agent-spinner" style={{ visibility: !delay || elapsed ? undefined : 'hidden' }} />;
}

/**
 * The line under a row's words for its work: Michi's glyph and the result,
 * a spinner while it runs, a hand while it waits on the user, a warning when
 * it failed. A press opens the conversation, above the row's own click.
 */
export function WorkLine({ item }: { item: CompanionItemDto }) {
  const work = item.work;
  const actions = useCompanionWork();
  const name = useCompanionName();
  if (!work) return null;
  const words = companionWorkWords(item, work);
  const icon = work.state === 'running' ? <WorkSpinner key={work.id} startedAt={work.startedAt} />
    : work.state === 'waiting' ? <HandIcon size="sm" />
      : work.state === 'failed' ? <WarningIcon size="sm" />
        : <CompanionGlyph size="sm" />;
  const content = (
    <>
      <GlyphSwap glyph={work.state}>{icon}</GlyphSwap>
      <span className="companion-work__text"><LabelSwap k={work.state} layerStyle={{ overflow: 'hidden', textOverflow: 'ellipsis' }}><CompanionVisibleText text={words} /></LabelSwap></span>
      <WorkMark item={item} />
    </>
  );
  // A start that never began has no conversation to open: its line only says why.
  if (!workOpens(work)) return <span className="companion-work" data-state={work.state} title={words}>{content}</span>;
  return (
    <button type="button" className="companion-work" data-state={work.state} data-stale={work.stale ? '' : undefined}
      title={work.stale ? `${words} · from before the latest change` : words}
      aria-label={`${name}: ${words}. Open the conversation`}
      onClick={(event) => { event.stopPropagation(); actions?.openWork(item); }}>
      {content}
    </button>
  );
}

/**
 * The first message of an intent, which the user reads and may change
 * before it goes (Q4), in the composer "Start a task in [workspace]" uses
 * (NewChatSheet): "<✦ Review> in [📁 Chats ⌄]", the message, Start. ↵ starts
 * it, ⇧↵ is a new line, Esc or × leaves it.
 */
export function IntentComposer({ item, intent, onDone, onCancel = onDone, autoFocus = true, inSheet = false }: {
  item: CompanionItemDto;
  intent: CompanionIntent;
  /** It started: the surface it sits in closes. */
  onDone(): void;
  /** × or Esc: the message is left (in a phone's sheet, back to its steps). */
  onCancel?: () => void;
  autoFocus?: boolean;
  inSheet?: boolean;
}) {
  const present = useIsPresent();
  const actions = useCompanionWork();
  const [draft, setDraft] = useState<{ value: string; mentions: MentionRecord[] }>({ value: intent.prompt, mentions: [] });
  const [workspaceId, setWorkspaceId] = useState<string | null>(() => actions?.defaultWorkspace(item) ?? null);
  const [busy, setBusy] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const editorRef = useRef<MentionEditorHandle>(null);
  const id = useId();
  React.useEffect(() => {
    if (!autoFocus) return undefined;
    const timer = window.setTimeout(() => editorRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);
  const chosen = actions?.workspaces.find((workspace) => workspace.id === workspaceId);
  const label = chosen?.name ?? 'Default workspace';
  if (!actions) return null;
  const text = draft.value.trim();
  const submit = async () => {
    if (!text || busy) return;
    setBusy(true);
    try {
      await actions.start(item, intent, text, workspaceId);
      onDone();
    } catch (error) {
      toast.error(`Couldn’t start: ${error instanceof Error && error.message ? error.message : 'unknown error'}`);
      setBusy(false);
    }
  };
  return (
    <section className="space-new-chat companion-intent" data-layout={inSheet ? 'sheet' : undefined} aria-labelledby={`${id}-title`}
      onPointerDown={(event) => {
        // A portaled workspace menu still belongs to this composer for outside presses.
        if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isImeComposing(event) || menuAnchor) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}>
      <ComposerShell
        position="static"
        preBlocks={(
          <div className="space-new-chat__head">
            <CompanionGlyph size="sm" />
            <b id={`${id}-title`}>{intent.label}</b>
            {actions.workspaces.length > 0 && (
              <>
                <span>in</span>
                <button type="button" className="space-new-chat__ws" aria-haspopup="menu" aria-expanded={Boolean(menuAnchor)}
                  aria-label={`Workspace: ${chosen?.name ?? 'Default workspace'}`}
                  onClick={(event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)}>
                  <FolderIcon size="sm" aria-hidden="true" />
                  <WorkspaceChipName label={label} />
                  <ChevronDownIcon size="sm" aria-hidden="true" />
                </button>
              </>
            )}
            <span className="space-new-chat__spacer" />
            <button type="button" className="t-icon-btn" aria-label="Close" onClick={onCancel}><CloseIcon aria-hidden="true" /></button>
          </div>
        )}
        input={(
          <LazyMentionEditor ref={editorRef} value={draft.value} mentions={draft.mentions} onChange={setDraft}
            className="hide-sb space-new-chat__input"
            artifacts={NO_ARTIFACTS} currentNodeId="__companion_intent__" enableSlash={false} onSubmit={() => { void submit(); }} />
        )}
        toolbarRight={<Button variant="primary" size="sm" busy={busy} busyLabel="Starting…" disabled={!text} onClick={() => { void submit(); }}>Start</Button>}
      />
      <AnimatePresence>{present && menuAnchor && (
        <ActionMenu key="workspaces" anchor={menuAnchor} label="Start it in" onClose={() => setMenuAnchor(null)}
          items={actions.workspaces.map((workspace) => ({
            id: workspace.id,
            label: workspace.name,
            icon: <FolderIcon size="sm" aria-hidden="true" />,
            onSelect: () => { setWorkspaceId(workspace.id); editorRef.current?.focus(); },
          }))} />
      )}</AnimatePresence>
    </section>
  );
}

const NO_ARTIFACTS: never[] = [];

/** Where a surface hung over a row goes: `place` gives its top-left from the row's box and its own size. */
function useOverRow(anchor: HTMLElement | null, place: (rect: DOMRect, size: { width: number; height: number }) => { left: number; top: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const placeRef = useRef(place);
  placeRef.current = place;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!anchor) return undefined;
    const update = () => {
      const surface = ref.current;
      if (!surface) return;
      const next = placeRef.current(anchor.getBoundingClientRect(), measureSurface(surface));
      setPos((current) => (current && current.left === next.left && current.top === next.top ? current : next));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(anchor);
    if (ref.current) observer?.observe(ref.current);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      observer?.disconnect();
    };
  }, [anchor]);
  return { ref, style: pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' as const, left: 0, top: 0 } };
}

/**
 * The bar a pointer brings up over a row (owner, 2026-11-26, B): in the
 * row's own trailing slot, over its time, as Gmail's row actions are. It
 * sits in the row and CSS's :hover shows it (companion.css), so it comes up
 * in the frame the row's fill does, with no script on the way. It takes the
 * row's fill (lit: the row opens), its left edge fades into the words it
 * runs over, and it stands as tall as the row's title and summary.
 */
export function HoverBar({ lit, children }: { lit: boolean; children: React.ReactNode }) {
  return <div className="companion-bar" role="toolbar" aria-label="Actions" data-lit={lit ? '' : undefined}>{children}</div>;
}

/** How many intent messages are open under a row: while one is, no row brings up its bar. */
let openComposers = 0;
const composerListeners = new Set<() => void>();
const subscribeComposers = (notify: () => void) => { composerListeners.add(notify); return () => { composerListeners.delete(notify); }; };
const tellComposers = (delta: number) => { openComposers += delta; for (const notify of [...composerListeners]) notify(); };
export const useComposerOpen = (): boolean => useSyncExternalStore(subscribeComposers, () => openComposers > 0, () => false);

/** The intent composer hung under its row (desktop); Esc and a press outside leave it. */
export function IntentPopover({ anchor, item, intent, onClose }: {
  anchor: HTMLElement;
  item: CompanionItemDto;
  intent: CompanionIntent;
  onClose(): void;
}) {
  const present = useIsPresent();
  const { ref, style } = useOverRow(present ? anchor : null, (rect, size) => {
    const left = Math.max(8, Math.min(window.innerWidth - size.width - 8, rect.right - size.width));
    const below = rect.bottom + 4;
    const top = below + size.height > window.innerHeight - 8 && rect.top - 4 - size.height >= 8 ? rect.top - 4 - size.height : below;
    return { left, top };
  });
  React.useLayoutEffect(() => {
    if (!present) return undefined;
    tellComposers(1);
    return () => tellComposers(-1);
  }, [present]);
  React.useEffect(() => {
    if (!present) return undefined;
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    // A press that opened it is over by now; the next one outside closes it.
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [onClose, ref, present]);
  return (
    <PopoverSurface ref={ref} className="companion-intent-pop" escapeLayer="over" left={style.left} top={style.top} style={{ visibility: style.visibility, border: 'none', padding: 0, borderRadius: 'var(--term-composer-radius)' }}>
      <IntentComposer item={item} intent={intent} autoFocus={present} onDone={() => {
        if (ref.current?.contains(document.activeElement) && !anchor.closest('[inert]')) {
          anchor.querySelector<HTMLElement>('.companion-hit:not(:disabled)')?.focus({ preventScroll: true });
        }
        onClose();
      }} />
    </PopoverSurface>
  );
}
