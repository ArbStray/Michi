import { Terminal, type ILink, type ILinkProvider } from '@xterm/xterm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTerminalLinks, findTerminalLinks, terminalPathCandidates, workspaceRelativePath, type TerminalLinkHandlers } from './terminalLinks';

const texts = (line: string) => findTerminalLinks(line).map((link) => line.slice(link.start, link.end));

describe('findTerminalLinks', () => {
  it('finds addresses, less the punctuation and brackets around them', () => {
    expect(texts('Local: http://localhost:5173/ (ready).')).toEqual(['http://localhost:5173/']);
    expect(texts('see https://example.com/a_(b), then https://x.dev/y.')).toEqual(['https://example.com/a_(b)', 'https://x.dev/y']);
    expect(texts('ftp://example.com and http:// alone')).toEqual([]);
  });

  it('finds path:line and path:line:column, as compilers and grep write them', () => {
    expect(findTerminalLinks('src/main.c:10:5: error: x')).toEqual([{ kind: 'path', start: 0, end: 15, path: 'src/main.c', line: 10, column: 5 }]);
    expect(texts('./app.py:3 ../lib/b.ts:7 /abs/c.go:12 README.md:1')).toEqual(['./app.py:3', '../lib/b.ts:7', '/abs/c.go:12', 'README.md:1']);
  });

  it('leaves hosts, times and addresses’ own ports and paths alone', () => {
    expect(texts('localhost:3000 at 12:30')).toEqual([]);
    expect(findTerminalLinks('open https://h.dev/src/a.ts:12 now').map((link) => link.kind)).toEqual(['url']);
    expect(texts('x:src/a.ts:12 a.ts:12b a.ts:0')).toEqual([]);
  });
});

describe('terminal paths', () => {
  it('looks under the shell’s folder, then the workspace’s; an absolute path as written', () => {
    expect(terminalPathCandidates('src/a.ts', { cwd: '/ws/pkg', root: '/ws' })).toEqual(['/ws/pkg/src/a.ts', '/ws/src/a.ts']);
    expect(terminalPathCandidates('../a.ts', { cwd: null, root: '/ws/pkg' })).toEqual(['/ws/a.ts']);
    expect(terminalPathCandidates('/etc/../ws/./a.ts', { cwd: '/x', root: '/ws' })).toEqual(['/ws/a.ts']);
    expect(terminalPathCandidates('a.ts', { cwd: null, root: '' })).toEqual(['a.ts']);
  });

  it('opens a file inside the workspace by its workspace path', () => {
    expect(workspaceRelativePath('/ws/src/a.ts', '/ws')).toBe('src/a.ts');
    expect(workspaceRelativePath('/elsewhere/a.ts', '/ws')).toBe('/elsewhere/a.ts');
  });
});

/** A real xterm, headless: its buffer and parser, with the provider taken from registerLinkProvider. */
function setup(handlers: Partial<TerminalLinkHandlers> & { files?: string[] } = {}, cols = 80) {
  const terminal = new Terminal({ cols, rows: 10, allowProposedApi: false });
  let provider: ILinkProvider | undefined;
  const register = terminal.registerLinkProvider.bind(terminal);
  vi.spyOn(terminal, 'registerLinkProvider').mockImplementation((next) => { provider = next; return register(next); });
  const files = new Set(handlers.files ?? []);
  const all = {
    root: '/ws',
    openUrl: vi.fn(),
    openFile: vi.fn(),
    fileExists: vi.fn(async (path: string) => files.has(path)),
    ...handlers,
  };
  const attached = attachTerminalLinks(terminal, all);
  const write = (data: string) => new Promise<void>((done) => terminal.write(data, done));
  const links = (y: number) => new Promise<ILink[] | undefined>((done) => provider!.provideLinks(y, done));
  const linksNow = (y: number): ILink[] | undefined | 'pending' => {
    const got: { links: ILink[] | undefined | 'pending' } = { links: 'pending' };
    provider!.provideLinks(y, (links) => { got.links = links; });
    return got.links;
  };
  return { terminal, handlers: all, attached, write, links, linksNow };
}

const click = (link: ILink) => link.activate(new MouseEvent('mouseup'), link.text);

describe('attachTerminalLinks', () => {
  afterEach(() => vi.useRealTimers());

  it('links an address and a path the workspace has, and opens each its way', async () => {
    const { write, links, handlers } = setup({ files: ['/ws/src/app.ts'] });
    await write('see src/app.ts:12 and https://example.com/x.\r\n');
    const found = (await links(1))!;
    expect(found.map((link) => [link.text, link.range])).toEqual([
      ['src/app.ts:12', { start: { x: 5, y: 1 }, end: { x: 17, y: 1 } }],
      ['https://example.com/x', { start: { x: 23, y: 1 }, end: { x: 43, y: 1 } }],
    ]);
    click(found[0]);
    expect(handlers.openFile).toHaveBeenCalledWith('src/app.ts:12');
    click(found[1]);
    expect(handlers.openUrl).toHaveBeenCalledWith('https://example.com/x');
  });

  it('shows no link for a path the workspace does not have', async () => {
    const { write, links } = setup({ files: [] });
    await write('missing/thing.ts:4\r\n');
    expect(await links(1)).toBeUndefined();
  });

  it('follows the folder the shell reports, before the workspace’s', async () => {
    const { write, links, handlers } = setup({ files: ['/ws/pkg/src/a.ts', '/ws/src/a.ts'] });
    await write('\x1b]7;file://host/ws/pkg\x07src/a.ts:3:2\r\n');
    click((await links(1))![0]);
    expect(handlers.openFile).toHaveBeenCalledWith('pkg/src/a.ts:3:2');
  });

  it('keeps a link whole across the rows it wraps onto, and counts wide characters as two cells', async () => {
    const { write, links } = setup({}, 20);
    await write('文档 https://example.com/a/long/path\r\n');
    const found = (await links(2))!;
    expect(found[0].text).toBe('https://example.com/a/long/path');
    // 文 and 档 take two cells each: the address starts at cell 6.
    expect(found[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 16, y: 2 } });
  });

  it('opens links the output marks itself (OSC 8) the same way', async () => {
    const { terminal, handlers } = setup();
    terminal.options.linkHandler!.activate(new MouseEvent('mouseup'), 'https://example.com/osc', { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } });
    expect(handlers.openUrl).toHaveBeenCalledWith('https://example.com/osc');
    terminal.options.linkHandler!.activate(new MouseEvent('mouseup'), 'file:///etc/passwd', { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } });
    expect(handlers.openUrl).toHaveBeenCalledTimes(1);
  });

  it('on a touch screen, looks up the paths on screen as output arrives, so a tap finds its link at once', async () => {
    vi.useFakeTimers();
    const { write, linksNow, handlers } = setup({ files: ['/ws/a.ts'], lookAhead: true });
    const written = write('a.ts:1\r\n');
    await vi.runAllTimersAsync();
    await written;
    await vi.advanceTimersByTimeAsync(300);
    expect(handlers.fileExists).toHaveBeenCalledWith('/ws/a.ts');
    const now = linksNow(1);
    expect(now).not.toBe('pending');
    expect((now as ILink[])[0].text).toBe('a.ts:1');
  });

  it('removes its provider and handlers when disposed', async () => {
    const { terminal, attached } = setup();
    attached.dispose();
    expect(terminal.options.linkHandler).toBeNull();
  });
});
