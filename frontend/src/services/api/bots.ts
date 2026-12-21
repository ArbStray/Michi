import {
  BOT_ROUTES,
  type BotCreateInput,
  type BotDto,
  type BotLedgerPage,
  type BotListItem,
  type BotNodeBindingDto,
  type BotTaskDto,
  type BotTaskRef,
  type BotTasksResponse,
  type BotUpdateInput,
} from 'michi-shared';
import { backendApiBase, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { HttpResponseError, jsonResponse } from './httpError';

/**
 * Bots (shared/src/bots.ts BOT_ROUTES): the one module that calls the Bot
 * routes. Bots live on the backend that serves this window (Bot mode reads
 * no other machine's), so ids pass as the backend names them.
 */

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** A route with its `:name` parts filled, under this backend's /api. */
function url(route: string, params: Record<string, string> = {}, query: Record<string, string | number | undefined> = {}): string {
  const path = route.replace(/:([A-Za-z]+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ''));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  const qs = search.toString();
  return `${backendApiBase(LOCAL_BACKEND_CONNECTION_ID)}${path}${qs ? `?${qs}` : ''}`;
}

const init = (signal?: AbortSignal): RequestInit => (signal ? { signal } : {});
const post = (body: unknown): RequestInit => ({ method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });

async function read<T>(response: Response, operation: string, pick: (body: Record<string, unknown>) => T | undefined): Promise<T> {
  const body = await jsonResponse(response, operation);
  const value = body && typeof body === 'object' ? pick(body as Record<string, unknown>) : undefined;
  if (value === undefined) throw new HttpResponseError(`${operation} returned no data`, response.status);
  return value;
}

export async function fetchBots(signal?: AbortSignal): Promise<BotListItem[]> {
  return read(await backendFetch(url(BOT_ROUTES.list), init(signal)), 'Bots', (b) => (Array.isArray(b.bots) ? b.bots as BotListItem[] : undefined));
}

export async function createBot(input: BotCreateInput): Promise<BotDto> {
  return read(await backendFetch(url(BOT_ROUTES.list), post(input)), 'New Bot', (b) => b.bot as BotDto | undefined);
}

export async function updateBot(botId: string, input: BotUpdateInput): Promise<BotDto> {
  const response = await backendFetch(url(BOT_ROUTES.one, { botId }), { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(input) });
  return read(response, 'Bot settings', (b) => b.bot as BotDto | undefined);
}

export async function archiveBot(botId: string): Promise<BotDto> {
  return read(await backendFetch(url(BOT_ROUTES.archive, { botId }), post({})), 'Archive Bot', (b) => b.bot as BotDto | undefined);
}

export async function fetchBotTasks(botId: string, signal?: AbortSignal): Promise<BotTasksResponse> {
  return read(await backendFetch(url(BOT_ROUTES.tasks, { botId }), init(signal)), 'Tasks', (b) => (Array.isArray(b.tasks)
    ? { tasks: b.tasks as BotTaskDto[], outgoing: Array.isArray(b.outgoing) ? b.outgoing as BotTaskDto[] : [] }
    : undefined));
}

export async function fetchBotTask(botId: string, ref: BotTaskRef, signal?: AbortSignal): Promise<BotTaskDto> {
  const response = await backendFetch(url(BOT_ROUTES.task, { botId, rowId: ref.rowId }, { workspaceId: ref.workspaceId, databaseId: ref.databaseId }), init(signal));
  return read(response, 'Task', (b) => b.task as BotTaskDto | undefined);
}

/** ✓ Mark Done (D18c, G02): the server stops the task's running work and withdraws its card first. `expectRev` is the row revision shown. */
export async function markBotTaskDone(botId: string, ref: BotTaskRef, expectRev: number): Promise<BotTaskDto> {
  const response = await backendFetch(url(BOT_ROUTES.markDone, { botId, rowId: ref.rowId }),
    post({ workspaceId: ref.workspaceId, databaseId: ref.databaseId, expectRev }));
  return read(response, 'Mark done', (b) => b.task as BotTaskDto | undefined);
}

export async function stopBotTask(botId: string, ref: BotTaskRef): Promise<BotTaskDto> {
  const response = await backendFetch(url(BOT_ROUTES.stop, { botId, rowId: ref.rowId }), post({ workspaceId: ref.workspaceId, databaseId: ref.databaseId }));
  return read(response, 'Stop', (b) => b.task as BotTaskDto | undefined);
}

export async function fetchBotLedger(botId: string, page: { before?: number; limit?: number } = {}, signal?: AbortSignal): Promise<BotLedgerPage> {
  const response = await backendFetch(url(BOT_ROUTES.ledger, { botId }, { before: page.before, limit: page.limit }), init(signal));
  return read(response, 'Ledger', (b) => (Array.isArray(b.lines)
    ? { lines: b.lines as BotLedgerPage['lines'], cursorSeq: typeof b.cursorSeq === 'number' ? b.cursorSeq : 0, nextBefore: typeof b.nextBefore === 'number' ? b.nextBefore : null }
    : undefined));
}

/** Which Bot a conversation is, and as what; null for an ordinary one. */
export async function fetchBotNodeBinding(nodeId: string, signal?: AbortSignal): Promise<BotNodeBindingDto | null> {
  return read(await backendFetch(url(BOT_ROUTES.nodeBinding, { nodeId }), init(signal)), 'Conversation',
    (b) => ('binding' in b ? (b.binding as BotNodeBindingDto | null) : undefined));
}

const firstLine = (text: string) => text.split(/\n/)[0]!.trim();

/** One short line for a failed Bot action: the server's own words when it gave some, else `fallback`. */
export function botActionError(error: unknown, fallback: string): string {
  if (error instanceof HttpResponseError && error.serverMessage?.trim()) return firstLine(error.serverMessage);
  return fallback;
}
