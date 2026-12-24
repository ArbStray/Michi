import { RAPID_INPUT_MS, SidebarRowMotion } from './sidebarRowMotion';
import { RollingCount } from '../RollingCount';
import React, { useCallback, useId, useMemo } from 'react';
import { useChatProjects } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { usePrefs } from '../../../state/prefs';
import { countUnread } from '../../../state/sidebarSelectors';
import { jobRowsShownBy } from '../../../state/conversationOrigin';
import { useScheduledJobsSnapshot } from '../scheduled/useScheduledJobs';
import { useUnreadSelector } from '../../../state/nodeStatusHooks';
import { useVisibleRemoteRecoveryIssues, type RemoteRecoveryIssue } from '../../../state/remoteRecovery';
import { useCommandKey } from '../../../state/keymapDisplay';
import { HoverTip } from '../../ui/Popover';
import { OPEN_SETTINGS_SECTION_EVENT } from '../scheduled/metaAgent/metaAgentNav';
import { NewThreadIcon, PlusIcon, SearchIcon } from '../icons';
import { tabStripKeyTarget } from '../tabKeys';
import { scrollSidebarListToTop } from '../SidebarScroller';

const VIEWS = [
  { view: 'structure', label: 'By workspace' },
  { view: 'activity', label: 'Recent' },
] as const;

/** The panel the view tabs control; its id comes from SidebarViewTabs. */
export function SidebarViewPanel({ tabsId, children }: { tabsId: string; children: React.ReactNode }) {
  const { prefs } = usePrefs();
  const { projects } = useChatProjects();
  return (
    <div className="sidebar-view-panel" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${prefs.sidebarView}`}>
      <SidebarRowMotion projects={projects}>{children}</SidebarRowMotion>
    </div>
  );
}

/**
 * Where the desktop's New thread (+) stands: at the end of the view tabs row
 * while the conversation list is on screen, in the top bar otherwise (the
 * sidebar collapsed, another area's sidebar, the workspace not ready), so
 * exactly one + shows (owner 2026-12-22). The Topbar asks this. The sidebar
 * draws its + with the tabs row, which exists only for the conversation list
 * of a ready workspace, and hides it while collapsed (sidebar.css). The phone
 * keeps its own rule: its drawer's row has the +, and the top bar's + leaves
 * only a phone's dashboard.
 */
export function newThreadInViewTabs({ phone, sidebarCollapsed, conversationList, workspaceReady }: {
  phone: boolean;
  sidebarCollapsed: boolean;
  /** The sidebar shows the conversation list, not another area's (Pages, Scheduled, Bots). */
  conversationList: boolean;
  workspaceReady: boolean;
}): boolean {
  return !phone && !sidebarCollapsed && conversationList && workspaceReady;
}

/**
 * By project / Recent: the sidebar's two views (the `sidebarView` pref, also
 * ⌥⌘U). Recent carries the unread count, so a finished reply is findable
 * from either view. It counts only what Recent lists (selectUnreadTotal):
 * a job row by its job lists as Recent last read them.
 */
export function SidebarViewTabs({ id, onOpenPalette, onNewThread, workspaceReady = true, phoneDrawer = false }: {
  id: string;
  onOpenPalette?: () => void;
  /** New thread at the row's end: the phone drawer's, or the desktop's while newThreadInViewTabs. */
  onNewThread?: () => void;
  workspaceReady?: boolean;
  /** The phone drawer's row (its pen glyph, beside Search); the desktop's + otherwise. */
  phoneDrawer?: boolean;
}) {
  const commandKey = useCommandKey();
  const { prefs, setPref } = usePrefs();
  const { projects, focusedNodeId } = useChatProjects();
  const { machines } = useScheduledJobsSnapshot();
  const jobRowShown = useMemo(() => jobRowsShownBy(machines), [machines]);
  // Walks only the workspaces holding an unread candidate (selectUnreadTotal).
  const unreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) => countUnread(projects, nodes, focusedNodeId, candidates, jobRowShown),
    [projects, focusedNodeId, jobRowShown],
  );
  const unread = useUnreadSelector(unreadSelector);
  const lastClick = React.useRef(-Infinity);
  const pointerFade = React.useRef<string | null>(null);
  React.useLayoutEffect(() => { pointerFade.current = null; }, [prefs.sidebarView]);
  const select = (view: (typeof VIEWS)[number]['view'], focus = false) => {
    if (prefs.sidebarView !== view) setPref('sidebarView', view);
    if (focus) document.getElementById(`${id}-${view}`)?.focus();
  };
  return (
    <div className="sidebar-view-bar" data-new-thread={!phoneDrawer && onNewThread ? '' : undefined}>
      {workspaceReady && <div className="sidebar-view-tabs" data-fade={pointerFade.current === prefs.sidebarView || undefined} role="tablist" aria-label="Sidebar view">
        {VIEWS.map(({ view, label }, index) => {
          const selected = prefs.sidebarView === view;
          const count = view === 'activity' && unread > 0 ? unread : 0;
          return (
            <button
              key={view}
              id={`${id}-${view}`}
              type="button"
              role="tab"
              className="t-underline-tab sidebar-view-tabs__tab"
              aria-label={count ? `${label}, ${count} unread` : undefined}
              aria-selected={selected}
              aria-controls={`${id}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={event => {
                // As on a phone's tab bar, the tab already showing takes its list back to the top.
                if (selected) {
                  scrollSidebarListToTop(document.getElementById(`${id}-panel`));
                  return;
                }
                const now = performance.now();
                pointerFade.current = event.detail > 0 && now - lastClick.current >= RAPID_INPUT_MS ? view : null;
                lastClick.current = now;
                select(view);
              }}
              onKeyDown={(event) => {
                const next = tabStripKeyTarget(event, index, VIEWS.length);
                if (next === null) return;
                event.preventDefault();
                pointerFade.current = null;
                select(VIEWS[next].view, true);
              }}
            >
              {label}
              {count > 0 && <span className="sidebar-view-tabs__count" aria-hidden="true">{count > 9 ? '9+' : <RollingCount value={count} />}</span>}
            </button>
          );
        })}
      </div>}
      {onOpenPalette && (
        <HoverTip label="Search" kbd={commandKey('palette.toggle')} disabled={!workspaceReady}>
          <button
            type="button"
            className="t-icon-btn sidebar-view-search"
            aria-label="Search"
            disabled={!workspaceReady}
            onClick={onOpenPalette}
          >
            <SearchIcon />
          </button>
        </HoverTip>
      )}
      {onNewThread && (
        <HoverTip label="New thread" kbd={phoneDrawer ? undefined : commandKey('thread.new')} disabled={!workspaceReady}>
          <button
            type="button"
            className="t-icon-btn sidebar-view-search"
            aria-label="New thread"
            disabled={!workspaceReady}
            onClick={onNewThread}
          >
            {phoneDrawer ? <NewThreadIcon /> : <PlusIcon />}
          </button>
        </HoverTip>
      )}
    </div>
  );
}

/** A stable id for one sidebar's tabs and the panel they control. */
export function useSidebarViewTabsId(): string {
  return `sidebar-view-${useId().replace(/[^\w-]/g, '')}`;
}

function offlineLabel(issues: readonly RemoteRecoveryIssue[]): string {
  return issues.length === 1 ? `${issues[0].name} offline` : `${issues.length} machines offline`;
}

/** Opens Settings on the Machines page (TerminalShell listens). */
function openMachinesSettings(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: 'machines' } }));
}

/**
 * The sidebar foot: a remote machine that went offline or failed to connect,
 * once it has stayed that way past the recovery grace period (the same issues
 * the topbar's recovery button reports). Nothing while every machine is fine.
 */
export function SidebarConnectionChip() {
  const issues = useVisibleRemoteRecoveryIssues();
  if (issues.length === 0) return null;
  const label = offlineLabel(issues);
  return (
    <div className="sidebar-foot">
      <button
        type="button"
        className="sidebar-conn-chip"
        aria-label={`${label}, open Machines settings`}
        aria-haspopup="dialog"
        title={issues.map((issue) => issue.diagnostic.message || issue.name).join('\n')}
        onClick={openMachinesSettings}
      >
        <span className="sidebar-conn-chip__dot" aria-hidden="true" />
        <span className="sidebar-conn-chip__label">{label}</span>
      </button>
    </div>
  );
}
