import {
  parseTerminalStreamEvent,
  TERMINAL_ERROR_CODES,
  TERMINAL_MAX_INPUT_CHARS,
  type TerminalCreateRequest,
  type TerminalListResponse,
  type TerminalStreamEvent,
  type TerminalSummary,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { ReconnectingSse, type StreamLinkStatus } from './reconnectingSse';
import { fetchStream } from './streamTransport';

/**
 * Terminals a Michi backend runs (backend/src/routes/terminals.ts). Requests
 * use the browser's default (same-origin) credentials, as mobileAccess.ts
 * explains: the loopback API refuses credentialed cross-origin requests.
 */

export class TerminalApiError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) {
    super(message);
  }
}

const terminalsUrl = (connectionId: string) => `${backendApiBase(connectionId)}/terminals`;
const terminalUrl = (connectionId: string, terminalId: string) => `${terminalsUrl(connectionId)}/${encodeURIComponent(terminalId)}`;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function failure(response: Response): Promise<TerminalApiError> {
  const body = await response.json().catch(() => ({})) as { code?: unknown; error?: unknown };
  return new TerminalApiError(response.status, typeof body.code === 'string' ? body.code : undefined,
    typeof body.error === 'string' ? body.error : `Terminal request failed (${response.status})`);
}

/** An older backend has no terminal routes. */
const OUTDATED: TerminalListResponse = {
  available: false, reason: 'unsupported', terminals: [],
  message: 'Update Michi on this machine to use its terminals here.',
};

export async function listTerminals(connectionId: string, signal?: AbortSignal): Promise<TerminalListResponse> {
  const response = await backendFetch(terminalsUrl(connectionId), { signal });
  if (response.status === 404) return OUTDATED;
  if (!response.ok) throw await failure(response);
  return await response.json() as TerminalListResponse;
}

export async function createTerminal(connectionId: string, request: TerminalCreateRequest): Promise<TerminalSummary> {
  const response = await backendFetch(terminalsUrl(connectionId), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request),
  });
  if (response.status === 404) throw new TerminalApiError(404, TERMINAL_ERROR_CODES.unsupported, OUTDATED.message!);
  if (!response.ok) throw await failure(response);
  return await response.json() as TerminalSummary;
}

export async function restartTerminal(connectionId: string, terminalId: string, clientId: string): Promise<TerminalSummary> {
  const response = await backendFetch(`${terminalUrl(connectionId, terminalId)}/restart`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ clientId }),
  });
  if (!response.ok) throw await failure(response);
  return await response.json() as TerminalSummary;
}

/** Closing a pane: the terminal ends unless another window still shows it. */
export async function closeTerminal(connectionId: string, terminalId: string, clientId: string): Promise<void> {
  const response = await backendFetch(`${terminalUrl(connectionId, terminalId)}?clientId=${encodeURIComponent(clientId)}`, {
    method: 'DELETE',
  });
  if (!response.ok && response.status !== 404) throw await failure(response);
}

export type TerminalLinkStatus = StreamLinkStatus;

export interface TerminalLinkHandlers {
  onEvent(event: TerminalStreamEvent): void;
  onStatus(status: TerminalLinkStatus): void;
  /** The stream will not resume: the terminal closed, or this phone lost access. */
  onEnd(error: TerminalApiError): void;
}

const RESIZE_DEBOUNCE_MS = 80;

const ENDING_CODES: ReadonlySet<string> = new Set([
  TERMINAL_ERROR_CODES['phone-off'], TERMINAL_ERROR_CODES.hosted, TERMINAL_ERROR_CODES.unsupported, TERMINAL_ERROR_CODES.notFound,
]);
const ends = (error: TerminalApiError) => error.status === 400 || error.status === 403 || (error.code !== undefined && ENDING_CODES.has(error.code));

/**
 * One window's live connection to a terminal. Output resumes from the last
 * seq after a dropped connection. Input is sent in order, one request at a
 * time; input whose delivery is uncertain is dropped, never sent twice (a
 * repeated Enter could run a command again).
 */
export class TerminalLink {
  private readonly stream: ReconnectingSse<TerminalStreamEvent, TerminalApiError>;
  private stopped = false;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private queue = '';
  private sending = false;
  private size: { cols: number; rows: number } | null = null;

  constructor(
    private readonly connectionId: string,
    private readonly terminalId: string,
    private readonly clientId: string,
    handlers: TerminalLinkHandlers,
  ) {
    this.stream = new ReconnectingSse({
      url: ({ seq, instance }) => {
        const query = new URLSearchParams({ after: String(seq), clientId });
        if (instance) query.set('instance', instance);
        return `${terminalUrl(connectionId, terminalId)}/stream?${query}`;
      },
      parse: parseTerminalStreamEvent,
      cursor: (event) => ({ ...('seq' in event ? { seq: event.seq } : {}), ...(event.type === 'reset' ? { instance: event.instance } : {}) }),
      closed: (event) => event.type !== 'closed' ? null : event.reason === 'phone-off'
        ? new TerminalApiError(403, TERMINAL_ERROR_CODES['phone-off'], 'Terminals were turned off for phone access on this machine.')
        : new TerminalApiError(404, TERMINAL_ERROR_CODES.notFound, 'This terminal was closed.'),
      failure,
      ends,
      ...handlers,
      onEnd: (error) => { this.stopped = true; handlers.onEnd(error); },
      onOpen: () => this.sendSize(),
      onDisconnect: () => { this.queue = ''; },
    });
  }

  start(): void { this.stream.start(); }

  get connected(): boolean { return this.stream.connected; }

  write(data: string): void {
    if (!this.connected || this.stopped || !data) return;
    this.queue += data;
    void this.pump();
  }

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => { this.resizeTimer = null; this.sendSize(); }, RESIZE_DEBOUNCE_MS);
  }

  dispose(): void {
    this.stopped = true;
    this.stream.dispose();
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.queue = '';
  }

  private async pump(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue && this.connected && !this.stopped) {
        let end = Math.min(this.queue.length, TERMINAL_MAX_INPUT_CHARS);
        // Never split a surrogate pair across two requests.
        if (end < this.queue.length && /[\uD800-\uDBFF]/.test(this.queue[end - 1])) end--;
        const data = this.queue.slice(0, end);
        this.queue = this.queue.slice(end);
        const response = await fetchStream(`${terminalUrl(this.connectionId, this.terminalId)}/input`, {
          method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ clientId: this.clientId, data }),
        });
        if (!response.ok) {
          this.queue = '';
          const error = await failure(response);
          if (ends(error)) { this.stream.interrupt(); }
          break;
        }
        await response.body?.cancel().catch(() => {});
      }
    } catch {
      this.queue = '';
    } finally {
      this.sending = false;
    }
  }

  private sendSize(): void {
    if (!this.size || !this.connected || this.stopped) return;
    void fetchStream(`${terminalUrl(this.connectionId, this.terminalId)}/resize`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ clientId: this.clientId, ...this.size }),
    }).then((response) => response.body?.cancel()).catch(() => {});
  }
}
