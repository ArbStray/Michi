import type { IBufferCell, IDisposable, ILink, Terminal } from '@xterm/xterm';
import { webUrl } from '../../services/openUrl';

/**
 * Links in a terminal's output: web addresses, and `path:line` (or
 * `path:line:column`) of a file in the workspace. A click or a tap opens
 * one; a drag across it still selects its text (xterm opens a link only
 * when the press and the release land on it).
 *
 * A path counts only once the workspace has the file: relative to the
 * shell's current folder when the shell reports it (OSC 7), then to the
 * folder the terminal started in, the workspace's. Anything else stays text.
 */

export type TerminalTextLink =
  | { kind: 'url'; start: number; end: number; url: string }
  | { kind: 'path'; start: number; end: number; path: string; line: number; column?: number };

const URL_RE = /\bhttps?:\/\/[^\s"'<>`\u0000-\u001f]+/gi;
/** Punctuation that ends a sentence around an address rather than the address. */
const URL_TRAILER = /[.,;:!?'"]+$/;
/**
 * A path and its line: `src/a.ts:12`, `./a.py:3:4`, `/abs/b.c:10`. It needs a
 * folder or an extension, so `localhost:3000` and `12:30` are not paths, and
 * it cannot sit inside a longer word or address.
 */
const PATH_RE = /(?<![\w.@+/~:-])((?:\.{1,2}\/|\/)?(?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*):(\d+)(?::(\d+))?(?![\w/])/g;

/** Drops a closing bracket the address did not open, and sentence punctuation after it. */
function trimUrl(raw: string): string {
  let url = raw.replace(URL_TRAILER, '');
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']] as const) {
    while (url.endsWith(close) && url.split(open).length < url.split(close).length) url = url.slice(0, -1).replace(URL_TRAILER, '');
  }
  return url;
}

/** The addresses and `path:line`s in one line of text, by UTF-16 offset (end exclusive). */
export function findTerminalLinks(text: string): TerminalTextLink[] {
  const links: TerminalTextLink[] = [];
  for (const match of text.matchAll(URL_RE)) {
    const raw = trimUrl(match[0]);
    const url = webUrl(raw);
    if (url) links.push({ kind: 'url', start: match.index, end: match.index + raw.length, url: raw });
  }
  const inUrl = (at: number) => links.some((link) => at >= link.start && at < link.end);
  for (const match of text.matchAll(PATH_RE)) {
    const path = match[1];
    if (inUrl(match.index)) continue;
    if (!path.includes('/') && !/\.\w+$/.test(path)) continue;
    const line = Number(match[2]);
    const column = match[3] === undefined ? undefined : Number(match[3]);
    if (!Number.isSafeInteger(line) || line < 1 || (column !== undefined && (!Number.isSafeInteger(column) || column < 1))) continue;
    links.push({ kind: 'path', start: match.index, end: match.index + match[0].length, path, line, ...(column ? { column } : {}) });
  }
  return links.sort((a, b) => a.start - b.start);
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/**
 * Where a path in the output may be, in the order to look: as written when
 * absolute, else under the shell's current folder, then under the workspace's.
 */
export function terminalPathCandidates(path: string, { cwd, root }: { cwd?: string | null; root?: string | null }): string[] {
  if (path.startsWith('/')) return [normalizePath(path)];
  const bases = [cwd, root].filter((base): base is string => !!base && base.startsWith('/'));
  const found = bases.map((base) => normalizePath(`${base}/${path}`));
  return found.length > 0 ? [...new Set(found)] : [path];
}

/** The workspace path a file pane opens: relative to the workspace's folder when inside it. */
export function workspaceRelativePath(path: string, root?: string | null): string {
  if (!root || !root.startsWith('/')) return path;
  const base = normalizePath(root);
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

export interface TerminalLinkHandlers {
  /** The folder the terminal started in: the workspace's. */
  root: string | null | undefined;
  openUrl: (url: string) => void;
  /** Opens a workspace file at a line, as `path:line[:column]`. */
  openFile: (reference: string) => void;
  /** Whether the workspace has a file at this path. */
  fileExists: (path: string) => Promise<boolean>;
  /**
   * Look up the paths on screen as output arrives, so a tap finds its link at
   * once: a touch screen sends no hover first, and a link has to be known
   * when the press lands.
   */
  lookAhead?: boolean;
}

/** A screen that is touched, not pointed at: it sends no hover before a tap. */
export function touchScreen(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
}

/** How long a path keeps its answer: files come and go as commands run. */
const KNOWN_MS = 15_000;
/** Paths looked up at most per pass over the screen. */
const LOOK_AHEAD_PATHS = 20;

interface Row { text: string; cells: Array<{ x: number; y: number; width: number }> }

/** One line as the shell wrote it, across the rows it wraps onto, with each UTF-16 unit's cell (1-based). */
function logicalLine(terminal: Terminal, y: number): Row | null {
  const buffer = terminal.buffer.active;
  let start = y;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start -= 1;
  const row: Row = { text: '', cells: [] };
  let cell: IBufferCell | undefined;
  for (let at = start; at < buffer.length; at += 1) {
    const line = buffer.getLine(at);
    if (!line || (at > start && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x += 1) {
      cell = line.getCell(x, cell);
      if (!cell) break;
      const width = cell.getWidth();
      if (width === 0) continue;
      const chars = cell.getChars() || ' ';
      row.text += chars;
      for (let unit = 0; unit < chars.length; unit += 1) row.cells.push({ x: x + 1, y: at + 1, width });
    }
  }
  return row.cells.length > 0 ? row : null;
}

/**
 * Adds the links to a pane's xterm. Disposing removes them, the folder
 * tracking and the handler for links the output marks itself (OSC 8).
 */
export function attachTerminalLinks(terminal: Terminal, handlers: TerminalLinkHandlers): IDisposable {
  let cwd: string | null = null;
  const known = new Map<string, { at: number; exists: boolean }>();
  const asking = new Map<string, Promise<boolean>>();
  const knownNow = (path: string): boolean | undefined => {
    const entry = known.get(path);
    return entry && Date.now() - entry.at < KNOWN_MS ? entry.exists : undefined;
  };
  const exists = (path: string): Promise<boolean> => {
    const now = knownNow(path);
    if (now !== undefined) return Promise.resolve(now);
    let pending = asking.get(path);
    if (!pending) {
      pending = handlers.fileExists(path).catch(() => false).then((found) => {
        known.set(path, { at: Date.now(), exists: found });
        asking.delete(path);
        return found;
      });
      asking.set(path, pending);
    }
    return pending;
  };
  const candidatesOf = (path: string) => terminalPathCandidates(path, { cwd, root: handlers.root });
  const resolvedNow = (path: string): string | null | undefined => {
    for (const candidate of candidatesOf(path)) {
      const found = knownNow(candidate);
      if (found === undefined) return undefined;
      if (found) return candidate;
    }
    return null;
  };
  const resolve = async (path: string): Promise<string | null> => {
    for (const candidate of candidatesOf(path)) if (await exists(candidate)) return candidate;
    return null;
  };

  const toLink = (row: Row, link: TerminalTextLink, target: string | null): ILink | null => {
    if (link.kind === 'path' && !target) return null;
    const first = row.cells[link.start];
    const last = row.cells[link.end - 1];
    if (!first || !last) return null;
    const text = row.text.slice(link.start, link.end);
    return {
      range: { start: { x: first.x, y: first.y }, end: { x: last.x + last.width - 1, y: last.y } },
      text,
      activate: () => {
        if (link.kind === 'url') handlers.openUrl(link.url);
        else handlers.openFile(`${workspaceRelativePath(target!, handlers.root)}:${link.line}${link.column ? `:${link.column}` : ''}`);
      },
    };
  };

  const provider = terminal.registerLinkProvider({
    provideLinks: (y, callback) => {
      const row = logicalLine(terminal, y - 1);
      const found = row ? findTerminalLinks(row.text) : [];
      if (!row || found.length === 0) { callback(undefined); return; }
      const finish = (targets: Array<string | null>) => {
        const links = found.map((link, index) => toLink(row, link, targets[index])).filter((link): link is ILink => !!link);
        callback(links.length > 0 ? links : undefined);
      };
      const now = found.map((link) => (link.kind === 'url' ? null : resolvedNow(link.path)));
      // Known already (looked up ahead, or hovered before): answer now, so a tap finds it.
      if (now.every((target) => target !== undefined)) { finish(now as Array<string | null>); return; }
      void Promise.all(found.map((link) => (link.kind === 'url' ? null : resolve(link.path)))).then(finish);
    },
  });

  // The shell's folder, for shells that report it (`ESC ] 7 ; file://host/path BEL`).
  const folder = terminal.parser.registerOscHandler(7, (data) => {
    try {
      const url = new URL(data);
      if (url.protocol === 'file:') cwd = decodeURIComponent(url.pathname);
    } catch { /* not a folder */ }
    return true;
  });

  // Links the output marks itself open the way addresses in it do.
  const previousHandler = terminal.options.linkHandler;
  terminal.options.linkHandler = { activate: (_event, text) => { const url = webUrl(text); if (url) handlers.openUrl(url); } };

  let lookAhead: IDisposable[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (handlers.lookAhead) {
    const scan = () => {
      timer = undefined;
      const buffer = terminal.buffer.active;
      const paths = new Set<string>();
      for (let y = buffer.viewportY; y < buffer.viewportY + terminal.rows && paths.size < LOOK_AHEAD_PATHS; y += 1) {
        const line = buffer.getLine(y);
        if (!line) break;
        for (const link of findTerminalLinks(line.translateToString(true))) if (link.kind === 'path') paths.add(link.path);
      }
      for (const path of paths) void resolve(path);
    };
    const soon = () => { if (!timer) timer = setTimeout(scan, 250); };
    lookAhead = [terminal.onWriteParsed(soon), terminal.onScroll(soon)];
  }

  return {
    dispose: () => {
      provider.dispose();
      folder.dispose();
      for (const listener of lookAhead) listener.dispose();
      if (timer) clearTimeout(timer);
      terminal.options.linkHandler = previousHandler ?? null;
    },
  };
}
