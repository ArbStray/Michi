import { useReducer } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { botTaskKey, type BotTaskRef } from 'michi-shared';
import {
  BOT_FOCUS_MAIN, INITIAL_BOT_ROUTE, botBranchKey, botRouteReducer, type BotRouteAction, type BotRouteState,
} from '../../../state/bots/botRoute';
import { BotMode, type BotModeLayout, type BotModeSlots } from './BotMode';

const task = (rowId: string): BotTaskRef => ({ workspaceId: 'w1', databaseId: 'tasks', rowId });
const A = task('a');
const B = task('b');
const C = task('c');

const LAYOUT: BotModeLayout = { widthMode: 'half', defaultPaneWidth: 600, reduceMotion: false, paneRules: true };

/** Stand-ins for what the other lanes fill: each says what it was asked to show. */
const slots: BotModeSlots = {
  botList: <div>Bot list</div>,
  mainChat: (botId) => <div>Main chat of {botId}</div>,
  mainCaption: (botId) => <span>{botId}</span>,
  task: (ref, view) => <div>Task {ref.rowId} in {view.placement}{view.backPage ? `, back to ${view.backPage.kind}` : ''}</div>,
  taskCaption: (ref) => <span>Caption {ref.rowId}</span>,
  branch: (nodeId, view) => <div>Branch {nodeId} in {view.placement}{view.backPage ? `, back to ${view.backPage.kind}` : ''}</div>,
  tasks: (botId) => <div>Tasks of {botId}</div>,
  ledger: (botId) => <div>Ledger of {botId}</div>,
  empty: 'No Bots yet',
};

const route = (actions: BotRouteAction[]) => actions.reduce(botRouteReducer, INITIAL_BOT_ROUTE);
const builder = route([{ type: 'selectBot', botId: 'builder' }]);

let dispatched: BotRouteAction[] = [];
let send: (action: BotRouteAction) => void = () => {};
function Harness({ initial, phone = false, layout = LAYOUT }: { initial: BotRouteState; phone?: boolean; layout?: BotModeLayout }) {
  const [state, dispatch] = useReducer(botRouteReducer, initial);
  send = (action) => { dispatched.push(action); dispatch(action); };
  return <BotMode route={state} dispatch={send} phone={phone} slots={slots} layout={layout} />;
}

const pane = (id: string) => document.querySelector<HTMLElement>(`[data-bot-pane="${id}"]`)!;
const page = (kind: string) => document.querySelector<HTMLElement>(`[data-bot-page="${kind}"]`);

afterEach(() => {
  dispatched = [];
  vi.restoreAllMocks();
});

describe('BotMode on a desktop', () => {
  it('says there is no Bot before one is chosen, with no panel and no Bot list of its own', () => {
    render(<Harness initial={INITIAL_BOT_ROUTE} />);
    expect(screen.getByText('No Bots yet')).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByText('Bot list')).toBeNull();
  });

  it('shows the host’s main chat and its Tasks panel; the Bot list is the sidebar’s', () => {
    render(<Harness initial={builder} />);
    expect(within(pane('main')).getByText('Main chat of builder')).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: 'Tasks' })).getByText('Tasks of builder')).toBeTruthy();
    expect(screen.queryByText('Bot list')).toBeNull();
    expect(document.querySelectorAll('[data-bot-pane]')).toHaveLength(1);
    // The panel is open: the main chat's caption needs no button for it.
    expect(screen.queryByRole('button', { name: 'Tasks' })).toBeNull();
  });

  it('shows a task in the panel beside the main chat, with where its Back leads', () => {
    render(<Harness initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }])} />);
    expect(within(screen.getByRole('complementary', { name: 'Task' })).getByText('Task a in panel, back to tasks')).toBeTruthy();
    expect(screen.getByText('Main chat of builder')).toBeTruthy();
    expect(screen.queryByText('Tasks of builder')).toBeNull();
  });

  it('shows a branch in the panel as it shows a task: the main chat and the panes beside it stay, and it takes focus when pressed', () => {
    render(<Harness initial={route([
      { type: 'selectBot', botId: 'builder' }, { type: 'openTask', task: A }, { type: 'promoteTask', task: A },
      { type: 'openTask', task: B }, { type: 'openBranch', nodeId: 'n-branch' },
    ])} />);
    const panel = screen.getByRole('complementary', { name: 'Branch' });
    expect(panel.getAttribute('data-bot-panel')).toBe('branch');
    expect(within(panel).getByText('Branch n-branch in panel, back to task')).toBeTruthy();
    expect(document.querySelector(`[data-bot-entry="panel:${botBranchKey('n-branch')}"]`)).toBeTruthy();
    expect(screen.getByText('Main chat of builder')).toBeTruthy();
    expect([...document.querySelectorAll<HTMLElement>('[data-bot-pane]')].map((element) => element.dataset.botPane)).toEqual(['main', botTaskKey(A)]);

    act(() => { send({ type: 'focus', target: BOT_FOCUS_MAIN }); });
    dispatched = [];
    fireEvent.mouseDown(within(panel).getByText(/Branch n-branch/));
    expect(dispatched).toEqual([{ type: 'focus', target: { nodeId: 'n-branch' } }]);
    expect(pane('main').hasAttribute('data-focused')).toBe(false);
    // Its Back returns the panel to the task it was opened over.
    act(() => { send({ type: 'back' }); });
    expect(within(screen.getByRole('complementary', { name: 'Task' })).getByText(/Task b in panel/)).toBeTruthy();
  });

  it('shows the ledger in the panel', () => {
    render(<Harness initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openPanel', panel: 'ledger' }])} />);
    expect(within(screen.getByRole('complementary', { name: 'Ledger' })).getByText('Ledger of builder')).toBeTruthy();
  });

  it('puts promoted tasks beside the main chat, each with its caption and Close pane', () => {
    render(<Harness initial={route([
      { type: 'selectBot', botId: 'builder' },
      { type: 'openTask', task: A }, { type: 'promoteTask', task: A },
      { type: 'openTask', task: B }, { type: 'promoteTask', task: B },
    ])} />);
    const panes = [...document.querySelectorAll<HTMLElement>('[data-bot-pane]')].map((element) => element.dataset.botPane);
    expect(panes).toEqual(['main', botTaskKey(A), botTaskKey(B)]);
    expect(within(pane(botTaskKey(A))).getByText('Task a in pane')).toBeTruthy();
    expect(within(pane(botTaskKey(A))).getByText('Caption a')).toBeTruthy();
    expect(pane(botTaskKey(B)).hasAttribute('data-focused')).toBe(true);
    expect(pane('main').hasAttribute('data-focused')).toBe(false);
    // The main chat has no Close: it is never replaced or closed.
    expect(within(pane('main')).queryByRole('button', { name: 'Close pane' })).toBeNull();

    fireEvent.click(within(pane(botTaskKey(A))).getByRole('button', { name: 'Close pane' }));
    expect(dispatched).toContainEqual({ type: 'closePane', task: A });
    expect(pane(botTaskKey(A))).toBeNull();
    expect(screen.getByText('Task b in pane')).toBeTruthy();
  });

  it('gives focus to the conversation pressed', () => {
    render(<Harness initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openTask', task: A }, { type: 'promoteTask', task: A }])} />);
    expect(pane(botTaskKey(A)).hasAttribute('data-focused')).toBe(true);
    fireEvent.mouseDown(screen.getByText('Main chat of builder'));
    expect(dispatched).toContainEqual({ type: 'focus', target: BOT_FOCUS_MAIN });
    expect(pane('main').hasAttribute('data-focused')).toBe(true);
    fireEvent.mouseDown(screen.getByText('Task a in pane'));
    expect(pane(botTaskKey(A)).hasAttribute('data-focused')).toBe(true);
    // A task in the panel takes it too.
    act(() => { send({ type: 'openTask', task: B }); send({ type: 'focus', target: BOT_FOCUS_MAIN }); });
    dispatched = [];
    fireEvent.mouseDown(screen.getByText('Task b in panel, back to chat'));
    expect(dispatched).toEqual([{ type: 'focus', target: B }]);
    expect(pane('main').hasAttribute('data-focused')).toBe(false);
  });

  it('offers Tasks on the main chat’s caption while the panel is closed', () => {
    render(<Harness initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openPanel', panel: null }])} />);
    expect(screen.queryByRole('complementary')).toBeNull();
    fireEvent.click(within(pane('main')).getByRole('button', { name: 'Tasks' }));
    expect(dispatched).toEqual([{ type: 'openPanel', panel: 'tasks' }]);
    expect(screen.getByRole('complementary', { name: 'Tasks' })).toBeTruthy();
  });

  it('keeps each pane’s width and scrolls the strip once three no longer fit (ux-guidelines:162)', () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    render(<Harness initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openTask', task: A }, { type: 'promoteTask', task: A }])} layout={{ ...LAYOUT, reduceMotion: true }} />);
    const strip = document.querySelector<HTMLElement>('.bot-mode__strip')!;
    expect(strip.style.gridTemplateColumns).toBe('500px 500px');
    expect(strip.style.overflowX).toBe('hidden');
    act(() => { send({ type: 'openTask', task: B }); send({ type: 'promoteTask', task: B }); });
    expect(strip.style.gridTemplateColumns).toBe('500px 500px 500px');
    expect(strip.style.overflowX).toBe('auto');
    // The pane that just opened is brought into view.
    expect(strip.scrollLeft).toBe(500);
  });

  it('fades in what arrives after the first render, and nothing under reduced motion', () => {
    const animate = vi.fn(() => ({}) as Animation);
    HTMLElement.prototype.animate = animate;
    try {
      const view = render(<Harness initial={builder} />);
      expect(animate, 'what is there at mount renders settled').not.toHaveBeenCalled();
      act(() => { send({ type: 'openTask', task: A }); });
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.contexts[0]).toBe(document.querySelector(`[data-bot-entry="panel:${botTaskKey(A)}"]`));
      expect(animate.mock.calls[0]).toEqual([[{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ duration: 120 })]);
      act(() => { send({ type: 'promoteTask', task: A }); });
      // The new pane and the list the panel returned to; the main chat does not fade again.
      expect(animate.mock.contexts.slice(1).map((element) => (element as HTMLElement).dataset.botEntry).sort())
        .toEqual([botTaskKey(A), 'panel:tasks'].sort());
      view.unmount();

      animate.mockClear();
      render(<Harness initial={builder} layout={{ ...LAYOUT, reduceMotion: true }} />);
      act(() => { send({ type: 'openTask', task: C }); });
      expect(animate).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });
});

describe('BotMode on a phone', () => {
  const hidden = (element: HTMLElement | null) => !!element && !element.hasAttribute('data-shown') && element.hasAttribute('inert') && element.getAttribute('aria-hidden') === 'true';
  const shownPages = () => [...document.querySelectorAll<HTMLElement>('[data-bot-page][data-shown]')].map((element) => element.dataset.botPage);

  it('starts on the Bot list', () => {
    render(<Harness phone initial={INITIAL_BOT_ROUTE} />);
    expect(shownPages()).toEqual(['bots']);
    expect(within(page('bots')!).getByText('Bot list')).toBeTruthy();
    expect(screen.queryByText('No Bots yet')).toBeNull();
  });

  it('shows one page at a time: the main chat over the Bot list, with Tasks one tap away', () => {
    render(<Harness phone initial={builder} />);
    expect(shownPages()).toEqual(['chat']);
    expect(within(page('chat')!).getByText('Main chat of builder')).toBeTruthy();
    expect(hidden(page('bots'))).toBe(true);
    // No panel beside the chat, and no panes.
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.querySelector('[data-bot-pane]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }));
    expect(dispatched).toEqual([{ type: 'openPanel', panel: 'tasks' }]);
    expect(shownPages()).toEqual(['tasks']);
    expect(within(page('tasks')!).getByText('Tasks of builder')).toBeTruthy();
    expect(hidden(page('chat'))).toBe(true);
  });

  it('keeps the pages under the top one mounted, so Back finds Tasks and the chat as they were left', () => {
    render(<Harness phone initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openPanel', panel: 'tasks' }])} />);
    const tasks = page('tasks')!;
    const chat = page('chat')!;
    act(() => { send({ type: 'openTask', task: A }); });
    expect(shownPages()).toEqual(['task']);
    expect(screen.getByText('Task a in page')).toBeTruthy();
    expect(page('tasks')).toBe(tasks);
    expect(hidden(tasks)).toBe(true);

    act(() => { send({ type: 'back' }); });
    expect(shownPages()).toEqual(['tasks']);
    expect(page('tasks')).toBe(tasks);
    expect(page('task')).toBeNull();
    act(() => { send({ type: 'back' }); });
    expect(shownPages()).toEqual(['chat']);
    expect(page('chat')).toBe(chat);
    act(() => { send({ type: 'back' }); });
    expect(shownPages()).toEqual(['bots']);
  });

  it('pushes a branch as a page over the task it was opened from, and Back returns to that task as it was left', () => {
    render(<Harness phone initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openPanel', panel: 'tasks' }, { type: 'openTask', task: A }])} />);
    const task = page('task')!;
    act(() => { send({ type: 'openBranch', nodeId: 'n-branch' }); });
    expect(shownPages()).toEqual(['branch']);
    expect(within(page('branch')!).getByText('Branch n-branch in page')).toBeTruthy();
    expect(page('task')).toBe(task);
    expect(hidden(task)).toBe(true);
    act(() => { send({ type: 'back' }); });
    expect(shownPages()).toEqual(['task']);
    expect(page('task')).toBe(task);
    expect(page('branch')).toBeNull();
  });

  it('shows a promoted task as a page, never as a pane', () => {
    render(<Harness phone initial={route([{ type: 'selectBot', botId: 'builder' }, { type: 'openTask', task: A }, { type: 'promoteTask', task: A }, { type: 'openTask', task: A }])} />);
    expect(shownPages()).toEqual(['task']);
    expect(document.querySelector('[data-bot-pane]')).toBeNull();
  });
});
