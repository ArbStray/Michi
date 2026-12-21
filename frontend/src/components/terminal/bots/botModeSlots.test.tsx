import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HttpResponseError } from '../../../services/api/httpError';
import { fixtureStep, fixtureTask } from './botTaskFixtures';
import { MICHI, NEW_BOT_RUNTIME, botItem } from './botTestFixtures';

const api = vi.hoisted(() => ({
  fetchBots: vi.fn(),
  fetchBotTasks: vi.fn(),
  fetchBotTask: vi.fn(),
  fetchBotLedger: vi.fn(),
  markBotTaskDone: vi.fn(),
  stopBotTask: vi.fn(),
  createBot: vi.fn(),
  updateBot: vi.fn(),
  archiveBot: vi.fn(),
}));
const env = vi.hoisted(() => ({
  phone: false,
  nodes: {} as Record<string, { title?: string; botId?: string; parentNodeId?: string; messages?: [] }>,
}));

vi.mock('../../../services/api/bots', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => env.phone }));
vi.mock('../../../state/prefs', () => ({
  usePrefsContext: () => null,
  usePrefs: () => ({ prefs: { paneWidthMode: 'half', defaultPaneWidth: 600, reduceMotion: 'on', paneRules: false } }),
}));
vi.mock('../../../state/chatStore', async () => {
  const { BOT_AGENT_STATUS: status } = await import('./botTestFixtures');
  return {
    useNodesSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector(env.nodes),
    useOptionalChatNodeReader: () => (nodeId: string) => env.nodes[nodeId],
    useOptionalChatProjects: () => ({ projects: [{ id: 'w1', name: 'Michi-Remote', trees: [] }], activeProjectId: 'w1', agentStatus: status }),
  };
});
vi.mock('../../../hooks/useRuntimeCatalog', async () => {
  const { botCatalog } = await import('./botTestFixtures');
  return { useRuntimeCatalog: (opts: { runtime?: string | null; provider?: string | null }) => ({
    ...botCatalog(opts.runtime, opts.provider), loading: false, waiting: false, error: null, retry: vi.fn(),
  }) };
});
const REVIEW_GOAL = vi.hoisted(() => 'Review the inputmode change in Fix phone keyboard.');
vi.mock('./BotConversation', async () => {
  const { useContext } = await import('react');
  const { TranscriptHeaderMessageContext } = await import('../transcriptHeaderMessage');
  return {
    BotConversation: function Conversation({ nodeId, header, permissionNote }: { nodeId: string; header?: ReactNode; permissionNote?: ReactNode }) {
      // Which delivered message the session's list leaves out because the lead shows it.
      const inHeader = useContext(TranscriptHeaderMessageContext);
      const delivered = { id: 'u', role: 'user' as const, text: REVIEW_GOAL, toolCalls: [], threadMessage: { fromNodeId: 'builder-main', fromTitle: 'Bot' } };
      return <div data-conversation={nodeId} data-goal-in-header={inHeader?.(delivered) ? '' : undefined}>{header}<div data-note="">{permissionNote}</div></div>;
    },
  };
});

const { default: BotModeContent, BotModeSidebar } = await import('./BotModeArea');
const { resetBotStoreForTests, getBotStore } = await import('../../../state/bots/botStore');
const { forgetBotRouteForTests, getBotRoute, BOT_ROUTE_STORAGE_KEY } = await import('../../../state/bots/botRoute');
const { openBotConversation } = await import('../../../state/bots/botDestination');
const { openBotDialog } = await import('./botModeSlots');
const { getSourceNavState, resetSourceNavForTests } = await import('../../../state/sourceNav/sourceNav');

const BUILDER = botItem({ pendingCount: 1 });
const REVIEWER = botItem({ id: 'reviewer', name: 'Reviewer', shape: 'diamond', color: 'c1', position: 2, mainNodeId: 'reviewer-main' });

const fpk = fixtureTask('fpk', {
  title: 'Fix phone keyboard',
  rev: 3,
  state: 'waiting_user',
  status: 'waiting',
  steps: [fixtureStep({ text: '找原因', result: 'inputmode' }), fixtureStep({ text: '跑测试', status: 'waiting', requestId: 'rq1' })],
  request: {
    id: 'rq1', kind: 'approval', short: 'npm test', since: Date.now() - 60_000,
    approval: { command: 'npm run test:e2e -- comment', cwd: '~/wt', recommendation: 'recommend_allow', reason: 'Only local tests.' },
  },
});
const review = fixtureTask('rev', {
  title: 'Review: Fix phone keyboard', goal: REVIEW_GOAL, botId: 'reviewer', origin: 'handoff', requesterBotId: 'builder',
  replyTo: { botId: 'builder', nodeId: 'chat-fpk', task: fpk.ref },
  steps: [fixtureStep({ text: '读改动', status: 'running' })],
});

function serve() {
  api.fetchBots.mockResolvedValue([MICHI, BUILDER, REVIEWER]);
  api.fetchBotTasks.mockImplementation(async (botId: string) => (
    botId === 'builder' ? { tasks: [fpk], outgoing: [review] } : botId === 'reviewer' ? { tasks: [review], outgoing: [] } : { tasks: [], outgoing: [] }));
  api.fetchBotLedger.mockResolvedValue({ lines: [], cursorSeq: 0, nextBefore: null });
}

function renderMode() {
  return render(<><BotModeSidebar onSearch={vi.fn()} /><BotModeContent /></>);
}

const panel = () => document.querySelector<HTMLElement>('.bot-mode__panel')!;
const selectBot = async (name: string) => fireEvent.click(await within(screen.getByLabelText('Bots')).findByRole('button', { name: new RegExp(`^${name}`) }));

beforeEach(() => {
  env.phone = false;
  env.nodes = {};
  window.sessionStorage.removeItem(BOT_ROUTE_STORAGE_KEY);
  forgetBotRouteForTests();
  resetBotStoreForTests();
  resetSourceNavForTests();
  openBotDialog(null);
  for (const fn of Object.values(api)) fn.mockReset();
  serve();
});
afterEach(cleanup);

describe('Bot mode wired to the Bot store', () => {
  it('lands a desktop on Michi, then shows a chosen Bot’s main chat and its Tasks', async () => {
    renderMode();
    await waitFor(() => expect(document.querySelector('[data-conversation="michi-main"], [data-conversation]')?.getAttribute('data-conversation')).toBe(MICHI.mainNodeId));
    await selectBot('Builder');
    await waitFor(() => expect(document.querySelector('[data-bot-pane="main"] [data-conversation]')?.getAttribute('data-conversation')).toBe('builder-main'));
    const tasks = within(panel());
    await waitFor(() => expect(tasks.getByRole('button', { name: /^Fix phone keyboard/ })).toBeTruthy());
    // Outgoing: Reviewer's task under Builder, with its owner.
    expect(tasks.getByRole('button', { name: /Review: Fix phone keyboard/ }).textContent).toContain("Reviewer's");
  });

  it('opens a task in the host’s panel with its source, Steps and session, and the Bot’s reason in the approval card', async () => {
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ }));
    const detail = within(panel());
    expect(detail.getByRole('heading', { name: 'Fix phone keyboard' })).toBeTruthy();
    expect(detail.getByRole('button', { name: /From.*Builder · main chat/ })).toBeTruthy();
    expect(detail.getByRole('region', { name: 'Steps' }).textContent).toContain('跑测试');
    expect(panel().querySelector('[data-conversation]')?.getAttribute('data-conversation')).toBe('chat-fpk');
    expect(panel().querySelector('[data-note]')?.textContent).toBe('Builder suggests Allow: Only local tests.');
    // No buttons for the request outside its card (D10).
    expect(detail.queryByRole('button', { name: /Allow|Deny/ })).toBeNull();
    expect(getBotRoute().hostBotId).toBe('builder');
  });

  it('marks done on the revision shown, and says in one line why it did not', async () => {
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ }));
    api.markBotTaskDone.mockRejectedValueOnce(new HttpResponseError('The task changed.\nReload.', 409, 'conflict', 'The task changed.\nReload.'));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Mark done' }));
    expect(await within(panel()).findByRole('alert')).toHaveProperty('textContent', 'The task changed.');
    expect(api.markBotTaskDone).toHaveBeenCalledWith('builder', fpk.ref, 3);
    api.markBotTaskDone.mockResolvedValueOnce({ ...fpk, state: 'done', status: 'done', request: null, endedAt: Date.now(), result: 'Done.' });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(within(panel()).queryByRole('button', { name: 'Mark done' })).toBeNull());
    expect(within(panel()).queryByRole('alert')).toBeNull();
  });

  it('names a handed-over task’s source by its parent conversation’s title, and ⤢ puts it beside the main chat', async () => {
    env.nodes = { 'chat-fpk': { title: 'Fix phone keyboard (session)' } };
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: /Review: Fix phone keyboard/ }));
    expect(within(panel()).getByRole('button', { name: /From.*Fix phone keyboard \(session\)/ })).toBeTruthy();
    expect(within(panel()).getByRole('button', { name: /Reviewer's/ })).toBeTruthy();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Open beside the main chat' }));
    expect(getBotRoute().panes.map((pane) => pane.rowId)).toEqual(['rev']);
    expect(document.querySelectorAll('[data-bot-pane]')).toHaveLength(2);
    // Its caption says whose it is; the pane says it once.
    const pane = document.querySelectorAll<HTMLElement>('[data-bot-pane]')[1];
    expect(pane.querySelector('.bot-mode__caption')?.textContent).toContain("Reviewer's");
    expect(pane.textContent?.split("Reviewer's")).toHaveLength(2);
  });

  it('shows a task’s goal once: its lead has it, and its session leaves out the message that delivered it', async () => {
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: /Review: Fix phone keyboard/ }));
    expect(within(panel()).getAllByText(REVIEW_GOAL)).toHaveLength(1);
    expect(panel().querySelector('[data-conversation="chat-rev"]')?.hasAttribute('data-goal-in-header')).toBe(true);
    // The main chat has no lead: nothing is left out there.
    expect(document.querySelector('[data-bot-pane="main"] [data-conversation]')?.hasAttribute('data-goal-in-header')).toBe(false);
  });

  it('opens a task’s source at the reply that dispatched it, in the conversation it was dispatched from', async () => {
    const dispatched = { ...fpk, parentMessage: { nodeId: 'builder-main', messageId: 'a-open' } };
    // Handed over from Builder's main chat, its result going back to the Fix phone keyboard task.
    const handed = { ...review, parentMessage: { nodeId: 'builder-main', messageId: 'a-handoff' } };
    // Each Bot has its own main chat (the shared Michi fixture borrows Builder's).
    api.fetchBots.mockResolvedValue([{ ...MICHI, mainNodeId: 'michi-main' }, BUILDER, REVIEWER]);
    api.fetchBotTasks.mockImplementation(async (botId: string) => (
      botId === 'builder' ? { tasks: [dispatched], outgoing: [handed] } : botId === 'reviewer' ? { tasks: [handed], outgoing: [] } : { tasks: [], outgoing: [] }));
    env.nodes = { 'chat-fpk': { title: 'Fix phone keyboard (session)' } };
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ }));
    expect(getSourceNavState().jump).toBeNull();
    fireEvent.click(within(panel()).getByRole('button', { name: /From.*Builder · main chat/ }));
    expect(getSourceNavState().jump).toMatchObject({ nodeId: 'builder-main', messageId: 'a-open' });
    expect(getBotRoute().hostBotId).toBe('builder');
    // Reviewer's task names the conversation the handoff was made in, and lands on that reply as Builder.
    await selectBot('Reviewer');
    fireEvent.click(await within(panel()).findByRole('button', { name: /Review: Fix phone keyboard/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /From.*Builder · main chat/ }));
    expect(getSourceNavState().jump).toMatchObject({ nodeId: 'builder-main', messageId: 'a-handoff' });
    expect(getBotRoute().hostBotId).toBe('builder');
  });

  it('opens the source of a task with no recorded reply as before: the Bot, or the task its result returns to', async () => {
    renderMode();
    await selectBot('Reviewer');
    fireEvent.click(await within(panel()).findByRole('button', { name: /Review: Fix phone keyboard/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /From/ }));
    expect(getSourceNavState().jump).toBeNull();
    expect(getBotRoute()).toMatchObject({ panel: { kind: 'task', task: fpk.ref } });
  });

  it('lets ⌘K open a task session in the host’s panel and a main chat as its Bot', async () => {
    renderMode();
    await selectBot('Builder');
    await waitFor(() => expect(getBotStore().tasks.reviewer?.status).toBe('ready'));
    act(() => { expect(openBotConversation('chat-rev')).toBe(true); });
    expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'task', task: review.ref } });
    act(() => { expect(openBotConversation('reviewer-main')).toBe(true); });
    expect(getBotRoute().hostBotId).toBe('reviewer');
    expect(openBotConversation('some-ordinary-chat')).toBe(false);
  });

  describe('a branch of a Bot’s conversation (owner 2026-12-18)', () => {
    const branchPanel = () => document.querySelector<HTMLElement>('.bot-mode__panel[data-bot-panel="branch"]')!;
    beforeEach(() => {
      // Each Bot has its own main chat (the shared Michi fixture borrows Builder's).
      api.fetchBots.mockResolvedValue([{ ...MICHI, mainNodeId: 'michi-main' }, BUILDER, REVIEWER]);
      env.nodes = {
        'builder-main': { title: 'Builder', botId: 'builder', messages: [] },
        'main-branch': { title: 'Which files change?', botId: 'builder', parentNodeId: 'builder-main', messages: [] },
        'chat-rev': { title: 'Review session', botId: 'reviewer', messages: [] },
        'rev-branch': { title: 'Why inputmode?', botId: 'reviewer', parentNodeId: 'chat-rev', messages: [] },
        'rev-branch-2': { title: 'And on iPad?', botId: 'reviewer', parentNodeId: 'rev-branch', messages: [] },
        'new-branch': { botId: 'builder', parentNodeId: 'builder-main', messages: [] },
      };
    });

    it('opens a main chat’s branch in the panel beside the main chat, under what it came from; Back returns to Tasks', async () => {
      renderMode();
      await selectBot('Builder');
      await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ });
      act(() => { expect(openBotConversation('main-branch')).toBe(true); });
      const branch = within(branchPanel());
      expect(branch.getByRole('heading', { name: 'Which files change?' })).toBeTruthy();
      expect(branchPanel().querySelector('[data-conversation]')?.getAttribute('data-conversation')).toBe('main-branch');
      // The host's main chat is still there, and it is the host's own branch: no owner chip.
      expect(document.querySelector('[data-bot-pane="main"] [data-conversation]')?.getAttribute('data-conversation')).toBe('builder-main');
      expect(branch.queryByRole('button', { name: /Builder's/ })).toBeNull();
      expect(branch.getByRole('button', { name: /From.*Builder · main chat/ })).toBeTruthy();
      expect(document.querySelectorAll('[data-bot-pane]')).toHaveLength(1);
      fireEvent.click(branch.getByRole('button', { name: 'Tasks' }));
      expect(getBotRoute().panel).toEqual({ kind: 'tasks' });
    });

    it('opens another Bot’s task branch in the host’s panel, says whose it is and which task it hangs under; Back returns to the task it was opened over', async () => {
      renderMode();
      await selectBot('Builder');
      await waitFor(() => expect(getBotStore().tasks.reviewer?.status).toBe('ready'));
      fireEvent.click(await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ }));
      act(() => { expect(openBotConversation('rev-branch')).toBe(true); });
      expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'branch', nodeId: 'rev-branch' } });
      const branch = within(branchPanel());
      expect(branch.getByRole('heading', { name: 'Why inputmode?' })).toBeTruthy();
      expect(branch.getByRole('button', { name: /Reviewer's/ })).toBeTruthy();
      expect(branch.getByRole('button', { name: /From.*Review: Fix phone keyboard/ })).toBeTruthy();
      // One Back, named for the task the panel showed before.
      fireEvent.click(branch.getByRole('button', { name: 'Fix phone keyboard' }));
      expect(getBotRoute().panel).toEqual({ kind: 'task', task: fpk.ref });

      // Its source opens the task it hangs under, in the same panel.
      act(() => { openBotConversation('rev-branch'); });
      fireEvent.click(within(branchPanel()).getByRole('button', { name: /From.*Review: Fix phone keyboard/ }));
      expect(getBotRoute()).toMatchObject({ hostBotId: 'builder', panel: { kind: 'task', task: review.ref } });
    });

    it('names a branch of a branch by the branch above it, and opens that one from its source', async () => {
      renderMode();
      await selectBot('Builder');
      await waitFor(() => expect(getBotStore().tasks.reviewer?.status).toBe('ready'));
      act(() => { expect(openBotConversation('rev-branch-2')).toBe(true); });
      fireEvent.click(within(branchPanel()).getByRole('button', { name: /From.*Why inputmode\?/ }));
      expect(getBotRoute().panel).toEqual({ kind: 'branch', nodeId: 'rev-branch' });
      // Back from the upper branch returns to the lower one it was opened from.
      expect(within(branchPanel()).getByRole('button', { name: 'And on iPad?' })).toBeTruthy();
    });

    it('opens a branch made a moment ago, which has no name yet and the task lists do not know', async () => {
      renderMode();
      await selectBot('Builder');
      await within(panel()).findByRole('button', { name: /^Fix phone keyboard/ });
      act(() => { expect(openBotConversation('new-branch')).toBe(true); });
      expect(branchPanel().querySelector('[data-conversation]')?.getAttribute('data-conversation')).toBe('new-branch');
      expect(within(branchPanel()).getByRole('heading', { name: 'Untitled' })).toBeTruthy();
    });

    it('is a page on a phone: its title on one row, the shell’s Back, no Back or Close of its own', async () => {
      env.phone = true;
      render(<BotModeContent />);
      fireEvent.click(await within(await screen.findByLabelText('Bots')).findByRole('button', { name: /^Builder/ }));
      await waitFor(() => expect(getBotStore().tasks.builder?.status).toBe('ready'));
      act(() => { expect(openBotConversation('main-branch')).toBe(true); });
      const page = document.querySelector<HTMLElement>('[data-bot-page="branch"][data-shown]')!;
      expect(within(page).getByRole('heading', { name: 'Which files change?' })).toBeTruthy();
      expect(page.querySelector('[data-conversation]')?.getAttribute('data-conversation')).toBe('main-branch');
      expect(within(page).queryByRole('button', { name: 'Tasks' })).toBeNull();
      expect(within(page).queryByRole('button', { name: 'Close' })).toBeNull();
      expect(getBotRoute().stack).toEqual([{ kind: 'chat' }, { kind: 'branch', nodeId: 'main-branch' }]);
    });
  });

  it('creates a Bot at Trust from New Bot and opens its main chat', async () => {
    const planner = botItem({ id: 'planner', name: 'Planner', mainNodeId: 'planner-main', permissionTier: 'trust', position: 9 });
    api.createBot.mockImplementationOnce(async () => {
      api.fetchBots.mockResolvedValue([MICHI, BUILDER, REVIEWER, planner]);
      return planner;
    });
    renderMode();
    await waitFor(() => expect(getBotStore().bots.status).toBe('ready'));
    fireEvent.click(screen.getByRole('button', { name: 'New Bot' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Planner' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createBot).toHaveBeenCalledTimes(1));
    expect(api.createBot.mock.calls[0][0]).toMatchObject({ name: 'Planner', permissionTier: 'trust', runtime: NEW_BOT_RUNTIME, defaultWorkspaceId: 'w1' });
    await waitFor(() => expect(getBotRoute().hostBotId).toBe('planner'));
    expect(screen.queryByRole('dialog', { name: 'New Bot' })).toBeNull();
  });

  it('saves settings with the revision the form started from, only from Bot settings', async () => {
    api.updateBot.mockResolvedValueOnce({ ...BUILDER, role: 'Builds.', revision: 8 });
    renderMode();
    await selectBot('Builder');
    fireEvent.click(await within(panel()).findByRole('button', { name: 'Bot settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Bot settings' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Role' }), { target: { value: 'Builds.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateBot).toHaveBeenCalledWith('builder', { role: 'Builds.', expectRevision: 7 }));
    await waitFor(() => expect(getBotStore().bots.bots.find((bot) => bot.id === 'builder')?.revision).toBe(8));
  });

  it('starts a phone on the Bot list, then pages to the main chat', async () => {
    env.phone = true;
    render(<BotModeContent />);
    const list = await screen.findByLabelText('Bots');
    await waitFor(() => expect(within(list).getByRole('button', { name: /^Builder/ })).toBeTruthy());
    expect(getBotRoute().hostBotId).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: /^Builder/ }));
    await waitFor(() => expect(document.querySelector('[data-bot-page="chat"][data-shown] [data-conversation]')?.getAttribute('data-conversation')).toBe('builder-main'));
  });
});
