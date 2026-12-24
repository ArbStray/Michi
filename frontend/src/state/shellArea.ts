import type { PageId } from './commands';

/**
 * The places the left rail switches between. Each has its own sidebar and main area.
 * `bots` (Bot mode) is offered only while Settings › Experimental › Bots is on.
 */
export type ShellArea = 'conversations' | 'bots' | 'files' | 'spaces' | 'scheduled' | 'settings';

export function areaForPage(page: PageId): ShellArea {
  if (page === 'spaces' || page === 'space') return 'spaces';
  if (page === 'scheduled') return 'scheduled';
  if (page === 'files') return 'files';
  if (page === 'settings') return 'settings';
  if (page === 'bots') return 'bots';
  return 'conversations';
}

/** What the Spaces area shows when its page is `spaces`: the global Home, one workspace's home, or All tasks. */
export type SpacesHomeTarget =
  | { kind: 'home' }
  | { kind: 'workspace'; workspaceId: string; backendConnectionId: string }
  | { kind: 'all-tasks' };

export const SPACES_HOME: SpacesHomeTarget = { kind: 'home' };
export const ALL_TASKS: SpacesHomeTarget = { kind: 'all-tasks' };

/**
 * The older Settings sections that requests may still name. `meta-agent` is
 * kept as a request id only: Settings › Meta agent became the Pages upkeep
 * part of Settings › <name> (DESIGN-v2 §1.5), where a request for it opens.
 */
export type SettingsAreaSection = 'general' | 'runtime' | 'meta-agent' | 'appearance' | 'data';

export const SETTINGS_AREA_SECTIONS: ReadonlyArray<{ id: SettingsAreaSection; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'runtime', label: 'Runtime (global)' },
  { id: 'meta-agent', label: 'Pages upkeep' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'data', label: 'Data & backup' },
];

/**
 * The page an area opens on when entered from the rail. Conversations returns
 * to the last conversation page; Spaces always opens its Home; Bots, Scheduled
 * and Settings have a single page whose own selection is remembered separately.
 */
export function entryPageForArea(area: ShellArea, lastConversationPage: PageId): PageId {
  switch (area) {
    case 'conversations': return areaForPage(lastConversationPage) === 'conversations' ? lastConversationPage : 'home';
    case 'bots': return 'bots';
    case 'spaces': return 'spaces';
    case 'scheduled': return 'scheduled';
    case 'files': return 'files';
    case 'settings': return 'settings';
  }
}
