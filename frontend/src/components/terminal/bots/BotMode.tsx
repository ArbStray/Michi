import { createContext, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { botTaskKey, type BotTaskRef } from 'michi-shared';
import {
  BOT_FOCUS_MAIN, botBranchKey, botPanelBackPage, type BotPage, type BotPanel, type BotRouteAction, type BotRouteState,
} from '../../../state/bots/botRoute';
import type { PaneWidthMode } from '../../../state/paneLayout';
import { PaneShownContext, createPaneShownStore, setPaneHidden, type PaneShownStore } from '../../../hooks/paneShown';
import { HoverTip } from '../../ui/Popover';
import { CloseIcon, ListChecksIcon } from '../icons';
import { useNoticeCornerBeside } from '../noticeCorner';
import { PANE_REVEAL_MS, paneEntrance } from '../paneMotion';
import { scrollStripTo } from '../paneReveal';
import { usePaneLayout } from '../usePaneLayout';
import './botMode.css';

/** Where a task or a branch shows: the right panel, a pane beside the main chat (a task only), or a phone page. */
export type BotTaskPlacement = 'panel' | 'pane' | 'page';

export interface BotTaskView {
  placement: BotTaskPlacement;
  /** In the panel: the page its Back returns to (Tasks, the ledger, the main chat, another task or a branch). Null elsewhere. */
  backPage: BotPage | null;
}

/**
 * Where the task inside it shows, for its head: a pane's caption already
 * names the task, and a pane or a phone page has no Back or Close of its own,
 * so the head there is one row (BotTaskDetail).
 */
export const BotTaskPlacementContext = createContext<BotTaskPlacement>('panel');

/**
 * What Bot mode shows, filled by the lanes that own each part. The shell
 * decides only where each goes and which are on screen.
 */
export interface BotModeSlots {
  /** The Bot list: the sidebar on a desktop (the shell puts it there), the first page on a phone. */
  botList: ReactNode;
  /** The host Bot's main chat: a real conversation pane. */
  mainChat: (botId: string) => ReactNode;
  /** The main chat's caption: the Bot's mark and name. */
  mainCaption?: (botId: string) => ReactNode;
  /** A task: its header, Steps and conversation. */
  task: (task: BotTaskRef, view: BotTaskView) => ReactNode;
  /** A promoted task pane's caption: its title and whose it is. */
  taskCaption?: (task: BotTaskRef) => ReactNode;
  /** A branch of a Bot's conversation: what it came from and its conversation. */
  branch: (nodeId: string, view: BotTaskView) => ReactNode;
  /** The host Bot's Tasks. */
  tasks: (botId: string) => ReactNode;
  /** The host Bot's ledger. */
  ledger: (botId: string) => ReactNode;
  /** Before any Bot is chosen (a desktop's main area). */
  empty?: ReactNode;
}

export interface BotModeLayout {
  widthMode: PaneWidthMode;
  defaultPaneWidth: number;
  reduceMotion: boolean;
  /** Settings › Appearance › Pane dividers: a caption continues the divider its conversation draws. */
  paneRules: boolean;
}

interface BotModeProps {
  route: BotRouteState;
  dispatch: (action: BotRouteAction) => void;
  /** The phone layout (usePhoneLayout): one page at a time. */
  phone: boolean;
  slots: BotModeSlots;
  layout: BotModeLayout;
}

/**
 * Bot mode's main area. Desktop: the host Bot's main chat, the tasks promoted
 * beside it (panes keep their width and the strip scrolls sideways), and the
 * right panel: Tasks, the ledger, a task or a branch. Phone: one page of the
 * route's stack; Back is the shell's.
 */
export function BotMode(props: BotModeProps) {
  return props.phone ? <BotModePhone {...props} /> : <BotModeDesktop {...props} />;
}

const MAIN_PANE = 'main';
const NO_WIDTHS: readonly (number | undefined)[] = [];

const panelEntryId = (panel: BotPanel) => (panel.kind === 'task' ? `panel:${botTaskKey(panel.task)}`
  : panel.kind === 'branch' ? `panel:${botBranchKey(panel.nodeId)}` : `panel:${panel.kind}`);
const PANEL_LABEL: Record<BotPanel['kind'], string> = { tasks: 'Tasks', ledger: 'Ledger', task: 'Task', branch: 'Branch' };

/**
 * What arrives after the first render fades in over 120ms without moving
 * (paneMotion.ts); its frame is whole in the first frame. What is there at
 * mount renders settled, and reduced motion has no fade.
 */
function useEntrances(root: RefObject<HTMLElement | null>, ids: readonly string[], reduceMotion: boolean) {
  const previous = useRef<readonly string[] | null>(null);
  // The same ids in a new array are not a change.
  const key = ids.join('\n');
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = key ? key.split('\n') : [];
    if (!before || reduceMotion) return;
    for (const surface of root.current?.querySelectorAll<HTMLElement>('[data-bot-entry]') ?? []) {
      const id = surface.dataset.botEntry ?? '';
      if (before.includes(id) || typeof surface.animate !== 'function') continue;
      const { frames, duration, easing } = paneEntrance();
      surface.animate(frames, { duration, easing });
    }
  }, [key, reduceMotion, root]);
}

function BotModeDesktop({ route, dispatch, slots, layout: { widthMode, defaultPaneWidth, reduceMotion, paneRules } }: BotModeProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const { hostBotId, panel, panes, focus } = route;
  // One array for as long as the same panes are open: the strip's layout and its reveal compare it by identity.
  const paneKeys = panes.map(botTaskKey).join('\n');
  const paneIds = useMemo(() => (paneKeys ? [MAIN_PANE, ...paneKeys.split('\n')] : [MAIN_PANE]), [paneKeys]);
  const strip = usePaneLayout(stripRef, {
    paneIds, customWidths: NO_WIDTHS, mode: widthMode, defaultPaneWidth, enabled: !!hostBotId,
  });
  const focusedPane = focus === BOT_FOCUS_MAIN ? MAIN_PANE : focus;

  // The pane that takes focus shows whole. One that has just opened is scrolled to over time; the rest land at once.
  const lastReveal = useRef<{ focused: string; ids: readonly string[]; ready: boolean } | null>(null);
  const stopReveal = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const previous = lastReveal.current;
    lastReveal.current = { focused: focusedPane, ids: paneIds, ready: strip.ready };
    const element = stripRef.current;
    const index = paneIds.indexOf(focusedPane);
    if (!element || !strip.ready || index < 0) return;
    if (previous?.ready && previous.focused === focusedPane && previous.ids === paneIds) return;
    stopReveal.current?.();
    stopReveal.current = null;
    const left = strip.positions[index];
    const right = left + strip.widths[index];
    let to = element.scrollLeft;
    if (right > to + element.clientWidth) to = right - element.clientWidth;
    if (left < to) to = left;
    if (Math.abs(to - element.scrollLeft) < 0.5) return;
    const opened = !!previous?.ready && !previous.ids.includes(focusedPane);
    if (opened && !reduceMotion) stopReveal.current = scrollStripTo(element, to, PANE_REVEAL_MS, () => {});
    else element.scrollLeft = to;
  }, [focusedPane, paneIds, strip.ready, strip.positions, strip.widths, reduceMotion]);
  useLayoutEffect(() => () => { stopReveal.current?.(); }, []);

  const entryIds = useMemo(
    () => (hostBotId ? [`main:${hostBotId}`, ...paneIds.slice(1), ...(panel ? [panelEntryId(panel)] : [])] : []),
    [hostBotId, paneIds, panel],
  );
  useEntrances(rootRef, entryIds, reduceMotion);

  // The shell's Needs you notice sits left of the panel, not over its head and its list.
  const panelRef = useRef<HTMLElement>(null);
  useNoticeCornerBeside(panelRef, !!hostBotId && !!panel);

  if (!hostBotId) {
    return <div ref={rootRef} className="bot-mode chat-bubbles" data-layout="desktop"><div className="bot-mode__empty">{slots.empty}</div></div>;
  }
  const panelFocus = panel?.kind === 'task' ? () => dispatch({ type: 'focus', target: panel.task })
    : panel?.kind === 'branch' ? () => dispatch({ type: 'focus', target: { nodeId: panel.nodeId } }) : undefined;
  return (
    <div ref={rootRef} className="bot-mode chat-bubbles" data-layout="desktop" data-pane-rules={paneRules || undefined}>
      <div
        ref={stripRef}
        className="bot-mode__strip hide-sb"
        style={{ gridTemplateColumns: strip.gridTemplateColumns, overflowX: strip.overflow ? 'auto' : 'hidden', paddingRight: strip.paddingRight }}
      >
        <section
          className="bot-mode__pane"
          data-bot-pane={MAIN_PANE}
          data-focused={focusedPane === MAIN_PANE || undefined}
          aria-label="Main chat"
          style={strip.paneStyles[0]}
          onMouseDown={() => dispatch({ type: 'focus', target: BOT_FOCUS_MAIN })}
          onFocus={() => dispatch({ type: 'focus', target: BOT_FOCUS_MAIN })}
        >
          <header className="bot-mode__caption">
            <span className="bot-mode__caption-title">{slots.mainCaption?.(hostBotId)}</span>
            {!panel && <TasksButton onClick={() => dispatch({ type: 'openPanel', panel: 'tasks' })} />}
          </header>
          <div className="bot-mode__body" data-bot-entry={`main:${hostBotId}`}>{slots.mainChat(hostBotId)}</div>
        </section>
        {panes.map((task, index) => {
          const id = botTaskKey(task);
          return (
            <section
              key={id}
              className="bot-mode__pane"
              data-bot-pane={id}
              data-focused={focusedPane === id || undefined}
              aria-label="Task"
              style={strip.paneStyles[index + 1]}
              onMouseDown={() => dispatch({ type: 'focus', target: task })}
              onFocus={() => dispatch({ type: 'focus', target: task })}
            >
              <header className="bot-mode__caption">
                <span className="bot-mode__caption-title">{slots.taskCaption?.(task)}</span>
                <HoverTip label="Close pane">
                  <button type="button" className="t-icon-btn" aria-label="Close pane" onClick={() => dispatch({ type: 'closePane', task })}>
                    <CloseIcon />
                  </button>
                </HoverTip>
              </header>
              <div className="bot-mode__body" data-bot-entry={id}>
                <BotTaskPlacementContext.Provider value="pane">{slots.task(task, { placement: 'pane', backPage: null })}</BotTaskPlacementContext.Provider>
              </div>
            </section>
          );
        })}
      </div>
      {panel && (
        <aside
          ref={panelRef}
          className="bot-mode__panel"
          data-bot-panel={panel.kind}
          aria-label={PANEL_LABEL[panel.kind]}
          // A task's or a branch's conversation in the panel takes focus as a pane does; the lists have none to take.
          onMouseDown={panelFocus}
          onFocus={panelFocus}
        >
          <div className="bot-mode__body" data-bot-entry={panelEntryId(panel)}>
            {panel.kind === 'tasks' ? slots.tasks(hostBotId)
              : panel.kind === 'ledger' ? slots.ledger(hostBotId)
              : panel.kind === 'branch' ? slots.branch(panel.nodeId, { placement: 'panel', backPage: botPanelBackPage(route) })
              : slots.task(panel.task, { placement: 'panel', backPage: botPanelBackPage(route) })}
          </div>
        </aside>
      )}
    </div>
  );
}

function TasksButton({ onClick }: { onClick: () => void }) {
  return (
    <HoverTip label="Tasks">
      <button type="button" className="t-icon-btn" aria-label="Tasks" onClick={onClick}>
        <ListChecksIcon />
      </button>
    </HoverTip>
  );
}

const BOT_LIST_PAGE = 'bots';
const pageId = (page: BotPage) => (page.kind === 'task' ? `task:${botTaskKey(page.task)}`
  : page.kind === 'branch' ? botBranchKey(page.nodeId) : page.kind);

/**
 * One page at a time. The pages under the top one stay mounted and hidden, so
 * Back finds each as it was left: its scroll, its draft, what it had open.
 */
function BotModePhone({ route, dispatch, slots }: BotModeProps) {
  const { hostBotId, stack } = route;
  // Without a host there is nothing above the Bot list to show.
  const pages = hostBotId ? stack : [];
  const shownId = pages.length ? pageId(pages[pages.length - 1]) : BOT_LIST_PAGE;
  const pageRefs = useRef(new Map<string, HTMLElement>());
  // A hidden page's conversation stops its work as a hidden phone pane does (hooks/paneShown.ts).
  const shown = useRef(new Map<string, PaneShownStore>());
  const shownStore = (id: string): PaneShownStore => {
    let store = shown.current.get(id);
    if (!store) shown.current.set(id, store = createPaneShownStore());
    return store;
  };
  const ids = [BOT_LIST_PAGE, ...pages.map(pageId)].join('\n');
  useLayoutEffect(() => {
    const live = new Set(ids.split('\n'));
    for (const [id, store] of shown.current) {
      if (!live.has(id)) shown.current.delete(id);
      else setPaneHidden(store, id !== shownId, true, !!pageRefs.current.get(id)?.contains(document.activeElement));
    }
  }, [ids, shownId]);

  const page = (id: string, kind: string, content: ReactNode) => (
    <div
      key={id}
      ref={(element) => { if (element) pageRefs.current.set(id, element); else pageRefs.current.delete(id); }}
      className="bot-mode__page"
      data-bot-page={kind}
      data-shown={id === shownId || undefined}
      aria-hidden={id !== shownId || undefined}
      inert={id !== shownId || undefined}
    >
      <PaneShownContext.Provider value={shownStore(id)}>{content}</PaneShownContext.Provider>
    </div>
  );
  return (
    <div className="bot-mode chat-bubbles" data-layout="phone">
      {page(BOT_LIST_PAGE, BOT_LIST_PAGE, slots.botList)}
      {hostBotId && pages.map((entry) => page(pageId(entry), entry.kind,
        entry.kind === 'chat' ? (
          <>
            <header className="bot-mode__caption">
              <span className="bot-mode__caption-title">{slots.mainCaption?.(hostBotId)}</span>
              <TasksButton onClick={() => dispatch({ type: 'openPanel', panel: 'tasks' })} />
            </header>
            <div className="bot-mode__body">{slots.mainChat(hostBotId)}</div>
          </>
        ) : entry.kind === 'tasks' ? slots.tasks(hostBotId)
          : entry.kind === 'ledger' ? slots.ledger(hostBotId)
          : (
            <BotTaskPlacementContext.Provider value="page">
              {entry.kind === 'branch' ? slots.branch(entry.nodeId, { placement: 'page', backPage: null })
                : slots.task(entry.task, { placement: 'page', backPage: null })}
            </BotTaskPlacementContext.Provider>
          ),
      ))}
    </div>
  );
}
