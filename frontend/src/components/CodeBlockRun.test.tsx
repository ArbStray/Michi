import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandRunStreamEvent, CommandRunSummary } from 'michi-shared';
import LegacyCodeBlock from './LegacyCodeBlock';
import MarkdownContent from './MarkdownContent';
import { CodeBlockRunContext, type CodeBlockRunTarget } from './CodeBlockRunContext';

const api = vi.hoisted(() => ({
  list: vi.fn(), start: vi.fn(), stop: vi.fn(), clear: vi.fn(),
  links: [] as { handlers: { onEvent(event: CommandRunStreamEvent): void; onStatus(status: string): void }; dispose: ReturnType<typeof vi.fn> }[],
}));
vi.mock('../services/api/commandRuns', () => ({
  listCommandRuns: api.list, startCommandRun: api.start, stopCommandRun: api.stop, clearCommandRun: api.clear,
  CommandRunApiError: class extends Error {},
  CommandRunLink: class {
    dispose = vi.fn();
    constructor(_connection: string, _id: string, _client: string, readonly handlers: typeof api.links[number]['handlers']) { api.links.push(this); }
    start() { this.handlers.onStatus('open'); }
  },
}));

let target: CodeBlockRunTarget;
let run: CommandRunSummary;
let count = 0;
beforeEach(() => {
  api.list.mockReset().mockResolvedValue({ available: true, runs: [] });
  api.start.mockReset().mockImplementation(async (_connection: string, request: { runId: string; command: string }) => {
    run = { ...request, cwd: '/workspace', instance: `instance-${++count}`, state: 'running', startedAt: Date.now() - 400, droppedChars: 0 };
    return run;
  });
  api.stop.mockReset().mockResolvedValue(undefined);
  api.clear.mockReset().mockResolvedValue(undefined);
  api.links.length = 0;
  target = { connectionId: `connection-${++count}`, workspaceId: 'w', nodeId: 'n', messageId: 'm', cwd: '/workspace',
    remote: false, machineLabel: 'This computer', addToMessage: vi.fn(), openInTerminal: vi.fn() };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function block(text = 'echo hello', language = 'sh') {
  return render(<CodeBlockRunContext.Provider value={target}><LegacyCodeBlock text={text} language={language} deferHighlight /></CodeBlockRunContext.Provider>);
}
const ready = async () => waitFor(() => expect(screen.getByRole('button', { name: 'Run' }).getAttribute('aria-disabled')).not.toBe('true'));
const push = (event: CommandRunStreamEvent) => act(() => api.links.at(-1)!.handlers.onEvent(event));

describe('in-place command controls', () => {
  it('runs, streams safe text, ends with status/actions and replaces output on rerun', async () => {
    const view = block();
    await ready();
    const actions = view.container.querySelector('.michi-code-actions')!;
    expect(within(actions as HTMLElement).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Run', 'Copy code']);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByRole('button', { name: 'Stop' });
    expect(view.container.querySelector('[data-running="true"]')).toBeTruthy();
    push({ type: 'data', seq: 50, data: '\x1b[31m<img src=x onerror=alert(1)>\x1b[0m' });
    expect(view.container.querySelector('.code-run-output__text')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(view.container.querySelector('img')).toBeNull();
    push({ type: 'end', seq: 50, run: { ...run, state: 'exited', exitCode: 0, endedAt: run.startedAt + 400 } });
    expect(screen.getByText('exit 0 · 0.4s')).toBeTruthy();
    expect(screen.getAllByRole('status').some((status) => status.textContent === 'Exited 0')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }));
    expect(target.addToMessage).toHaveBeenCalledWith('$ echo hello\n<img src=x onerror=alert(1)>', expect.any(HTMLElement));
    fireEvent.click(screen.getByRole('button', { name: 'Open in Terminal' }));
    expect(target.openInTerminal).toHaveBeenCalledWith('echo hello');
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByRole('button', { name: 'Stop' });
    expect(view.container.querySelector('.code-run-output__text')?.textContent).toBe('');
    push({ type: 'end', seq: 0, run: { ...run, state: 'exited', exitCode: 127, endedAt: run.startedAt } });
    expect(screen.getByText('No output')).toBeTruthy();
    expect(screen.getByText('exit 127 · 0.0s').querySelector('svg.code-run-error')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(view.container.querySelector('.code-run-output')).toBeNull());
    expect(api.clear).toHaveBeenCalledOnce();
  });
  it('stops without showing an error, and ticks elapsed seconds while running', async () => {
    const view = block(); await ready();
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })); });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    const before = view.container.querySelector('.code-run-footer')!.textContent;
    act(() => { vi.advanceTimersByTime(2000); });
    expect(view.container.querySelector('.code-run-footer')!.textContent).not.toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await act(async () => {});
    expect(api.stop).toHaveBeenCalledOnce();
    push({ type: 'end', seq: 0, run: { ...run, state: 'stopped', endedAt: run.startedAt + 12_000 } });
    expect(screen.getByText('Stopped · 12s').className).not.toContain('error');
    expect(screen.getAllByRole('status').some((status) => status.textContent === 'Stopped')).toBe(true);
  });
  it('shows backend failure in the block without a toast', async () => {
    api.start.mockRejectedValue(new Error('Too many commands'));
    block(); await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Too many commands')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
  it('shows a lock and explains why this window cannot run', async () => {
    api.list.mockResolvedValue({ available: false, reason: 'phone-off', message: 'Turn on Terminal on your computer.', runs: [] });
    block();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run' }).querySelector('.lucide-lock-keyhole')).toBeTruthy());
    const button = screen.getByRole('button', { name: 'Run' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(screen.getByText('Turn on Terminal on your computer.')).toBeTruthy();
    expect(api.start).not.toHaveBeenCalled();
  });
  it.each(['echo first\necho second', 'echo \u202ehello'])('confirms the whole command %j; Escape cancels and Enter runs', async (command) => {
    block(command); await ready();
    const button = screen.getByRole('button', { name: 'Run' });
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Run command' })).toBeTruthy();
    expect(screen.getByText('/workspace')).toBeTruthy();
    expect(screen.getByText('This computer')).toBeTruthy();
    if (command.includes('\u202e')) {
      expect(screen.getByText('U+202E')).toBeTruthy();
      expect(screen.getByText('1 hidden character')).toBeTruthy();
    }
    expect(api.start).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByRole('button', { name: 'Stop' });
    push({ type: 'end', seq: 0, run: { ...run, state: 'exited', exitCode: 0, endedAt: run.startedAt } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(2));
  });
  it('confirms a horizontally clipped single line', async () => {
    const view = block(); await ready();
    Object.defineProperty(view.container.querySelector('.michi-code-scroll'), 'scrollWidth', { value: 800 });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(api.start).not.toHaveBeenCalled();
  });
  it('caps the attached output and retains the dropped-output marker', async () => {
    const view = block(); await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByRole('button', { name: 'Stop' });
    push({ type: 'reset', seq: 6000, data: 'x'.repeat(5000), run: { ...run, droppedChars: 1000 } });
    push({ type: 'end', seq: 6000, run: { ...run, state: 'exited', exitCode: 0, endedAt: run.startedAt + 400, droppedChars: 1000 } });
    expect(screen.getByText('… earlier output dropped')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }));
    expect(target.addToMessage).toHaveBeenCalledWith(`$ echo hello\n${'x'.repeat(4000)}`, expect.any(HTMLElement));
    view.unmount();
    expect(api.links.at(-1)?.dispose).toHaveBeenCalled();
  });
  it('labels remote code blocks with the target machine', async () => {
    target.remote = true; target.machineLabel = 'Office Mac';
    block(); await ready();
    expect(screen.getByText('Office Mac').closest('.michi-code-header')).toBeTruthy();
  });
  it('follows output until the reader scrolls up and copies only cleaned output', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const view = block(); await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByRole('button', { name: 'Stop' });
    const scroller = view.container.querySelector<HTMLElement>('.code-run-output__text')!;
    Object.defineProperties(scroller, { scrollHeight: { value: 400 }, clientHeight: { value: 100 } });
    push({ type: 'data', seq: 2, data: 'a\n' });
    expect(scroller.scrollTop).toBe(400);
    scroller.scrollTop = 20; fireEvent.scroll(scroller);
    push({ type: 'data', seq: 13, data: '\x1b[31mb\x1b[0m\n' });
    expect(scroller.scrollTop).toBe(20);
    push({ type: 'end', seq: 13, run: { ...run, state: 'exited', exitCode: 0, endedAt: run.startedAt + 400 } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy output' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('a\nb\n'));
  });
  it('offers no run outside answer context or in non-shell and streaming Markdown', () => {
    const view = block('const value = 1', 'js');
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    for (const props of [{ appendStreamingTail: true }, { revealTailChars: 3 }]) {
      view.rerender(<CodeBlockRunContext.Provider value={target}><MarkdownContent text={'```sh\necho hello\n```'} {...props} /></CodeBlockRunContext.Provider>);
      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    }
    view.rerender(<MarkdownContent text={'```sh\necho hello\n```'} />);
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });
});
