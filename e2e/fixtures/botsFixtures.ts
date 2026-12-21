import { expect, type Page, type Route } from '@playwright/test';
import {
  BOTS_CHANGED_EVENT, BOT_ROUTES, taskDatabaseColumns, taskDatabaseViews, taskStatusForBotState,
  type BotLedgerLine, type BotListItem, type BotTaskDto, type BotTaskState, type BotsChangedEvent,
} from 'michi-shared';
import { installMockApi, sseBody, type MockOverrides } from './mockApi';
import { createPagesMockController } from './pagesFixtures';

export const BOTS_WORKSPACE = 'bots-workspace';
export const BOTS_DATABASE = 'bots-tasks';
export const BOTS_PAGE = 'bots-task-page';
const BOT_MESSAGE_TIMES = [Date.UTC(2026, 11, 17, 9), Date.UTC(2026, 11, 17, 9, 15)];
/** A branch of a task's session and a branch of Builder's main chat, each hanging from that conversation's reply. */
const BOT_BRANCHES: Record<string, { parent: string; title: string }> = {
  'bot-branch': { parent: 'session-running', title: 'Bot-only branch' },
  'bot-main-branch': { parent: 'builder-main', title: 'Main chat branch' },
};

export function botFixture(id: string, name: string, overrides: Partial<BotListItem> = {}): BotListItem {
  return {
    id, name, role: `${name} responsibilities`, shape: 'hex', color: 'c1', builtin: false,
    mainNodeId: `${id}-main`, defaultWorkspaceId: BOTS_WORKSPACE,
    runtime: { runtimeId: 'mock', modelId: 'mock-model' }, permissionTier: 'trust',
    memoryMode: 'own', memory: '', readExclusions: [], position: 1, revision: 7,
    createdAt: 1, updatedAt: 1, archivedAt: null, preview: null, lastActivityAt: Date.now() - 10 * 60_000,
    pendingCount: 0, running: false, unread: false,
    ...overrides,
  };
}

export function botTaskFixture(rowId: string, state: BotTaskState, overrides: Partial<BotTaskDto> = {}): BotTaskDto {
  const now = Date.now();
  return {
    ref: { workspaceId: BOTS_WORKSPACE, databaseId: BOTS_DATABASE, rowId }, rev: 11,
    botId: 'builder', sessionNodeId: `session-${rowId}`, title: `Task ${rowId}`,
    goal: `Finish ${rowId} and report the result.`, state, status: taskStatusForBotState(state),
    origin: 'bot', requesterBotId: null, replyTo: null, steps: [], request: null,
    result: state === 'done' ? 'Verified and finished.' : null, error: state === 'failed' ? 'Export timed out.' : null,
    conversationIds: [`session-${rowId}`], startedAt: now - 3_600_000,
    endedAt: ['done', 'failed', 'stopped'].includes(state) ? now - 600_000 : null,
    updatedAt: now - 600_000, ...overrides,
  };
}

function initialTasks(): BotTaskDto[] {
  const now = Date.now();
  const running = botTaskFixture('running', 'running', {
    title: 'Fix phone keyboard', goal: 'Close the keyboard after sending a comment on the phone.',
    conversationIds: ['session-running', 'bot-branch'],
    steps: Array.from({ length: 6 }, (_, i) => ({
      id: `step-${i}`, seq: i + 1, text: i === 5 ? 'Run tests' : `Milestone ${i + 1}`,
      result: i === 5 ? null : `Checked ${i + 1}`, status: i === 5 ? 'running' : 'done',
      requestId: null, closedBy: i === 5 ? null : 'bot', createdAt: now - 60_000, updatedAt: now - 30_000,
    })),
  });
  return [
    // Deliberately not in display order: the panel must sort by waiting age.
    botTaskFixture('approval', 'waiting_user', {
      title: 'Publish review', request: {
        id: '42', kind: 'approval', short: 'Publish needs approval', since: now - 60_000,
        approval: { command: 'cr comment --publish draft-7', cwd: '/work/review',
          recommendation: 'recommend_allow', reason: 'I checked the draft; publishing is an outbound action.' },
      },
      steps: [{ id: 'publish-step', seq: 1, text: 'Publish', result: null, status: 'waiting',
        requestId: '42', closedBy: null, createdAt: now - 60_000, updatedAt: now - 60_000 }],
    }),
    running,
    botTaskFixture('failed', 'failed', { title: 'Export PDF', endedAt: now - 1_800_000 }),
    botTaskFixture('choice', 'waiting_user', { title: 'Choose migration',
      request: { id: 'choice-1', kind: 'choice', short: 'Choose staged or direct', since: now - 3_000_000 } }),
    botTaskFixture('asking', 'asking_bot', { title: 'Ask Builder about schema' }),
    botTaskFixture('idle', 'idle', { title: 'Plan release' }),
    botTaskFixture('stopped', 'stopped', { title: 'Stopped investigation' }),
    botTaskFixture('done', 'done', { title: 'Completed alignment' }),
    botTaskFixture('old-done', 'done', { title: 'Old completed task', endedAt: now - 10 * 86_400_000 }),
    botTaskFixture('handoff', 'running', {
      botId: 'reviewer', title: 'Review phone keyboard', origin: 'handoff', requesterBotId: 'builder',
      replyTo: { botId: 'builder', nodeId: running.sessionNodeId, task: running.ref },
      steps: [{ id: 'review-step', seq: 1, text: 'Check patch', result: null, status: 'running',
        requestId: null, closedBy: null, createdAt: now - 60_000, updatedAt: now - 60_000 }],
    }),
  ];
}

declare global {
  interface Window {
    __botsFeed: { controllers: Set<ReadableStreamDefaultController<Uint8Array>>; connections: number };
  }
}

/** Like controlledChatStream: an HTTP response seam, with real SSE parsing and no app-state injection. */
async function installBotFeed(page: Page) {
  await page.addInitScript(() => {
    const state: Window['__botsFeed'] = { controllers: new Set(), connections: 0 };
    window.__botsFeed = state;
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (url.pathname !== '/api/chats/background/subscribe' || method !== 'POST') return original(input, init);
      state.connections++;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          state.controllers.add(controller);
          controller.enqueue(new TextEncoder().encode(': keepalive\n\n'));
          const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
          signal?.addEventListener('abort', () => {
            state.controllers.delete(controller);
            controller.error(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        },
        cancel() { state.controllers.clear(); },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    };
  });
}

export interface BotsMockOptions {
  bots?: BotListItem[];
  tasks?: BotTaskDto[];
  /** Replays a real pending permission frame for the seeded approval session. */
  approval?: boolean;
  /** As the backend boots a window: bodies of the active tree only, every other tree's read on its own. */
  lazyBodies?: boolean;
}

/** Isolated Bots API plus native Pages, nodes and ledger, all owned by one test. */
export function createBotsMock(options: BotsMockOptions = {}) {
  const bots = options.bots ?? [
    botFixture('builder', 'Builder', { running: true, pendingCount: 3 }),
    botFixture('reviewer', 'Reviewer', { shape: 'diamond', color: 'c2', position: 2 }),
    // Last on the wire and with a larger position: the UI must still put Michi first.
    botFixture('michi', 'Michi', { builtin: true, shape: 'michi', color: null, position: 9 }),
  ];
  const tasks = options.tasks ?? initialTasks();
  const requests: Array<{ method: string; path: string; query: Record<string, string>; body: Record<string, unknown> }> = [];
  const pages = createPagesMockController();
  const ledger: BotLedgerLine[] = tasks.map((task, i) => ({
    seq: i + 1, id: `L${i + 1}`, botId: task.botId, workspaceId: BOTS_WORKSPACE, kind: 'opened',
    text: `Opened ${task.title}`, nodeId: task.sessionNodeId, task: task.ref, messageId: null, requestId: null, at: task.startedAt,
  }));
  pages.workspaceNames.set(BOTS_WORKSPACE, 'Bot acceptance');
  pages.taskDatabases.set(BOTS_WORKSPACE, BOTS_DATABASE);
  pages.databases.set(BOTS_DATABASE, {
    id: BOTS_DATABASE, workspaceId: BOTS_WORKSPACE, role: 'tasks', title: 'Tasks', revision: 1, updatedAt: Date.now(),
    columns: [...taskDatabaseColumns(), { id: 'bot', name: 'Bot', type: 'select',
      options: bots.map((bot) => ({ value: bot.id, label: bot.name, color: 'blue' })) }],
    views: taskDatabaseViews(),
    rows: [
      ...tasks.map((task, i) => ({ id: task.ref.rowId, rev: task.rev, position: i, updatedAt: task.updatedAt,
        edited: {}, bodyEditedAt: null, values: { task: task.title, status: task.status, bot: task.botId, threads: task.conversationIds } })),
      { id: 'human', rev: 3, position: tasks.length, updatedAt: Date.now(), edited: {}, bodyEditedAt: null,
        values: { task: 'Human task', status: 'todo' } },
    ],
  });
  pages.pages.set(BOTS_PAGE, {
    id: BOTS_PAGE, workspaceId: BOTS_WORKSPACE, parentId: null, position: 0, title: 'Bot task database',
    color: null, updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null,
    revision: 1, viewVersion: 1, blocks: [{ id: 'task-view', rev: 1, type: 'task-view' }],
  });

  function conversationsList() {
    return [
      { id: 'ordinary', title: 'Ordinary conversation', botId: null },
      ...bots.map((bot) => ({ id: bot.mainNodeId, title: `${bot.name} main chat`, botId: bot.id })),
      ...tasks.map((task) => ({ id: task.sessionNodeId, title: task.title, botId: task.botId })),
      ...Object.entries(BOT_BRANCHES).map(([id, branch]) => ({ id, title: branch.title, botId: 'builder' })),
    ];
  }
  const treeOf = (id: string) => `tree-${BOT_BRANCHES[id]?.parent ?? id}`;
  const bodies = (node: { id: string; title: string }) => [
    { id: `${node.id}-user`, node_id: node.id, role: 'user', content: `Context for ${node.title}`, seq: 0, created_at: node.id === 'builder-main' ? BOT_MESSAGE_TIMES[0] : 1 },
    { id: `${node.id}-answer`, node_id: node.id, role: 'assistant', content: `${node.title} history stays here.`, seq: 1, created_at: node.id === 'builder-main' ? BOT_MESSAGE_TIMES[1] : 2 },
  ];
  function workspace() {
    const conversations = conversationsList();
    return {
      workspace: { id: BOTS_WORKSPACE, name: 'Bot acceptance', active_tree_id: 'tree-ordinary', created_at: 1 },
      trees: conversations.filter((node) => !BOT_BRANCHES[node.id]).map((node) => ({
        id: `tree-${node.id}`, workspace_id: BOTS_WORKSPACE, root_node_id: node.id,
        name: node.title, created_at: 1, last_active_at: 1,
      })),
      nodes: conversations.map((node) => ({
        id: node.id, title: node.title, bot_id: node.botId, workspace_id: BOTS_WORKSPACE,
        tree_id: treeOf(node.id), ...(options.lazyBodies ? { message_count: 2 } : {}),
        parent_node_id: BOT_BRANCHES[node.id]?.parent ?? null,
        kind: 'chat', acp_session_id: node.id, runtime_id: 'mock', model_id: 'mock-model',
        status: options.approval && node.id === 'session-approval' ? 'streaming' : 'idle',
        ...(options.approval && node.id === 'session-approval' ? { last_applied_turn_id: 'approval-turn', last_applied_seq: 0 } : {}),
        completion_seq: node.botId ? 5 : 0, seen_completion_seq: 0,
        last_completed_at: node.botId ? Date.now() : null, created_at: 1,
      })),
      messages: conversations.filter((node) => !options.lazyBodies || treeOf(node.id) === 'tree-ordinary').flatMap(bodies),
      edges: Object.entries(BOT_BRANCHES).map(([id, branch]) => ({
        source_node_id: branch.parent, target_node_id: id, kind: 'branch', anchor_message_id: `${branch.parent}-answer`, created_at: 3,
      })),
      contexts: [], artifacts: [],
    };
  }
  const json = (route: Route, data: unknown, status = 200) => route.fulfill({ status, json: data });
  const routeMatches = (template: string, path: string) =>
    new RegExp(`^${template.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(path);

  async function handle(route: Route): Promise<boolean> {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();
    let body: Record<string, unknown> = {};
    try { body = req.postDataJSON() ?? {}; } catch { /* GET has no JSON body. */ }
    requests.push({ method, path, query: Object.fromEntries(url.searchParams), body });
    if (method === 'GET' && (path === '/workspaces' || path === '/workspaces/all')) {
      await json(route, { workspaces: [workspace()] }); return true;
    }
    const treeRead = options.lazyBodies && method === 'GET' ? path.match(/^\/workspaces\/[^/]+\/trees\/([^/]+)\/messages$/) : null;
    if (treeRead) {
      const nodes = conversationsList().filter((node) => treeOf(node.id) === treeRead[1]);
      await json(route, { messages: nodes.flatMap(bodies), pages: nodes.map((node) => ({ nodeId: node.id, total: 2, before: null })) });
      return true;
    }
    if (path === '/agent/models') {
      await json(route, { models: [{ id: 'mock-model', name: 'Mock model', isDefault: true }] }); return true;
    }
    if (path === '/agent/runtime-catalog') {
      await json(route, { models: [{ id: 'mock-model', name: 'Mock model', isDefault: true }],
        providers: [], capabilities: { models: true, modes: false, permissions: true, nativeResume: false } });
      return true;
    }
    if (options.approval && path === '/chats/session-approval/stream') {
      await route.fulfill({ contentType: 'text/event-stream', body: sseBody([{
        event: 'permission_request', data: {
          requestId: 42, title: 'Publish review', detail: 'cr comment --publish draft-7\nin /work/review',
          options: [{ optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
          turnId: 'approval-turn', seq: 1, assistantId: 'session-approval-answer',
        },
      }]) }); return true;
    }
    if (path.endsWith('/permission-response')) { await json(route, { ok: true }); return true; }
    if (!Object.values(BOT_ROUTES).some((template) => routeMatches(template, path))) {
      if (path.startsWith('/bots/') || path.startsWith('/bot-nodes/')) {
        await json(route, { error: `Unmocked Bot route: ${method} ${path}` }, 404); return true;
      }
      return pages.handle(route);
    }
    const [, , id, , rowId, action] = path.split('/').map(decodeURIComponent);
    const bot = bots.find((item) => item.id === id);
    if (path === BOT_ROUTES.list && method === 'GET') {
      await json(route, { bots: bots.filter((item) => !item.archivedAt) }); return true;
    }
    if (path === BOT_ROUTES.list && method === 'POST') {
      const created = botFixture(`new-${bots.length}`, String(body.name), body as Partial<BotListItem>);
      bots.push(created);
      await json(route, { bot: created }, 201); return true;
    }
    if (routeMatches(BOT_ROUTES.nodeBinding, path) && method === 'GET') {
      const main = bots.find((item) => item.mainNodeId === id);
      const task = tasks.find((item) => item.conversationIds.includes(id) || (id === 'bot-branch' && item.ref.rowId === 'running'));
      await json(route, { binding: main ? { botId: main.id, role: 'main', task: null }
        : task ? { botId: task.botId, role: task.sessionNodeId === id ? 'task' : 'branch', task: task.ref }
        : id === 'bot-main-branch' ? { botId: 'builder', role: 'branch', task: null } : null });
      return true;
    }
    if (!bot) { await json(route, { error: 'Bot not found' }, 404); return true; }
    if (routeMatches(BOT_ROUTES.one, path) && method === 'PATCH') {
      if (body.expectRevision !== bot.revision) { await json(route, { error: 'Bot changed' }, 409); return true; }
      const { expectRevision: _, ...patch } = body;
      Object.assign(bot, patch, { revision: bot.revision + 1 });
      await json(route, { bot }); return true;
    }
    if (routeMatches(BOT_ROUTES.archive, path) && method === 'POST') {
      bot.archivedAt = Date.now(); bot.revision++;
      await json(route, { bot }); return true;
    }
    if (routeMatches(BOT_ROUTES.ledger, path) && method === 'GET') {
      const before = Number(url.searchParams.get('before') ?? Infinity);
      const lines = ledger.filter((line) => line.botId === id && line.seq < before).reverse();
      const limit = Number(url.searchParams.get('limit') ?? 20);
      await json(route, { lines: lines.slice(0, limit), cursorSeq: 1, nextBefore: lines.length > limit ? lines[limit - 1].seq : null });
      return true;
    }
    if (routeMatches(BOT_ROUTES.tasks, path) && method === 'GET') {
      await json(route, { tasks: tasks.filter((task) => task.botId === id),
        outgoing: tasks.filter((task) => task.requesterBotId === id) }); return true;
    }
    const task = tasks.find((item) => item.botId === id && item.ref.rowId === rowId
      && item.ref.workspaceId === (body.workspaceId ?? url.searchParams.get('workspaceId'))
      && item.ref.databaseId === (body.databaseId ?? url.searchParams.get('databaseId')));
    if (!task) { await json(route, { error: 'Task not found' }, 404); return true; }
    if (method === 'GET' && routeMatches(BOT_ROUTES.task, path)) { await json(route, { task }); return true; }
    if (method === 'POST' && (action === 'done' || action === 'stop')) {
      if (action === 'done' && body.expectRev !== task.rev) { await json(route, { error: 'Row changed' }, 409); return true; }
      Object.assign(task, { state: action === 'done' ? 'done' : 'stopped', status: action === 'done' ? 'done' : 'todo',
        request: null, endedAt: Date.now(), updatedAt: Date.now(), rev: task.rev + 1 });
      const row = pages.databases.get(task.ref.databaseId)?.rows.find((item) => item.id === task.ref.rowId);
      if (row) { row.values.status = task.status; row.rev = task.rev; row.updatedAt = task.updatedAt; }
      await json(route, { task }); return true;
    }
    await json(route, { error: `Unmocked Bot method: ${method} ${path}` }, 405); return true;
  }

  return {
    bots, tasks, ledger, pages, requests, handle,
    task: (rowId: string) => {
      const task = tasks.find((item) => item.ref.rowId === rowId);
      if (!task) throw new Error(`No fixture task ${rowId}`);
      return task;
    },
    async install(page: Page, enabled = true, overrides: MockOverrides = {}) {
      await installBotFeed(page);
      await installMockApi(page, { ...overrides, custom: async (route) =>
        (await overrides.custom?.(route)) || handle(route) });
      await page.addInitScript(({ enabled, workspaceId }) => {
        localStorage.setItem('michi:migrated', '1');
        localStorage.setItem('michi:v1:prefs', JSON.stringify({
          onboardingCompletedAt: 1, enableBotMode: enabled, sidebarCollapsed: false, sidebarView: 'structure',
          sidebarExpanded: { workspaces: { [workspaceId]: true }, threads: {}, branches: {} },
        }));
      }, { enabled, workspaceId: BOTS_WORKSPACE });
    },
    async pushChanged(page: Page, event: BotsChangedEvent) {
      await expect.poll(() => page.evaluate(() => window.__botsFeed.controllers.size)).toBeGreaterThan(0);
      await page.evaluate((body) => {
        for (const controller of window.__botsFeed.controllers) controller.enqueue(new TextEncoder().encode(body));
      }, `event: ${BOTS_CHANGED_EVENT}\ndata: ${JSON.stringify(event)}\n\n`);
    },
    feedConnections: (page: Page) => page.evaluate(() => window.__botsFeed.connections),
  };
}

export type BotsMock = ReturnType<typeof createBotsMock>;

export async function bootBots(page: Page, mock: BotsMock, enabled = true) {
  await mock.install(page, enabled);
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
}

export async function openBots(page: Page, botId = 'builder') {
  const button = page.getByRole('navigation', { name: 'Areas' }).locator('[data-area="bots"]');
  if (!(await button.isVisible())) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await button.click();
  // On a phone the drawer lists the Bots as well as the Bot list page: pick the first one shown.
  await page.locator(`[data-bot-row="${botId}"]:visible`).first().click();
  await expect(page.locator('.bot-mode:visible')).toBeVisible();
}
