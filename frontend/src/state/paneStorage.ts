import { namesRemoteEntity } from '../config/backendIdentity';
import { isPaneItem, type PaneItem } from './paneItems';
import { boundChatOfPane } from './boundReviewPanes';

export const PANE_OPEN_KEY = 'michi:panes:open';
export const PANE_FOCUS_KEY = 'michi:panes:focus';
export const PANE_ITEMS_KEY = 'michi:panes:items:v1';
export const PANE_ZOOM_KEY = 'michi:panes:zoom';

export function readPaneMap<T>(key: string, fallback: T): T {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
  } catch { /* corrupt or missing */ }
  return fallback;
}

export function writePaneMap(key: string, value: unknown): void {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* quota or private browsing */ }
}

/**
 * The threads this window had panes in for `projectId`, from the pane maps a
 * reload keeps (sessionStorage). Boot uses it to guess the visible thread of
 * a remote workspace before its metadata answers.
 */
export function rememberedPaneTreeIds(projectId: string): string[] {
  if (typeof window === 'undefined') return [];
  const prefix = `${projectId}::`;
  const keys = [
    ...Object.keys(readPaneMap<Record<string, unknown>>(PANE_FOCUS_KEY, {})),
    ...Object.keys(readPaneMap<Record<string, unknown>>(PANE_OPEN_KEY, {})),
  ];
  return [...new Set(keys.filter((key) => key.startsWith(prefix) && key !== `${prefix}workspace`)
    .map((key) => key.slice(prefix.length)))];
}

/**
 * The threads this window had panes open on or focused, of every slot, from
 * the pane maps a reload keeps: boot names them in its first-screen read so a
 * restored pane never points at a thread the store has not loaded. Pane items
 * (browser, Review) are left out.
 */
export function rememberedPaneNodeIds(): string[] {
  if (typeof window === 'undefined') return [];
  const items = readPaneItems();
  const open = Object.values(readPaneMap<Record<string, unknown>>(PANE_OPEN_KEY, {}))
    .flatMap((panes) => (Array.isArray(panes) ? panes : []));
  const focused = Object.values(readPaneMap<Record<string, unknown>>(PANE_FOCUS_KEY, {}));
  return [...new Set([...focused, ...open].filter((id): id is string => typeof id === 'string'
    && !!id && !(id in items) && boundChatOfPane(id) === null))];
}

/** Local first-screen ids, shared by the entry read and hydration. */
export function localFirstScreenNodeIds(): string[] {
  return rememberedPaneNodeIds()
    .filter((id) => !namesRemoteEntity(id) && !id.includes(',') && id.length <= 256);
}

export function readPaneItems(): Record<string, PaneItem> {
  const parsed = readPaneMap<Record<string, unknown>>(PANE_ITEMS_KEY, {});
  const items: Record<string, PaneItem> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (isPaneItem(value) && value.id === id) items[id] = value;
  }
  return items;
}
