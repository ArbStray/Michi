import {
  COMMAND_RUN_ERROR_CODES,
  parseCommandRunStreamEvent,
  type CommandRunListResponse,
  type CommandRunStartRequest,
  type CommandRunStreamEvent,
  type CommandRunSummary,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import { ReconnectingSse, type StreamLinkStatus } from './reconnectingSse';

export class CommandRunApiError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) { super(message); }
}

const runsUrl = (connectionId: string) => `${backendApiBase(connectionId)}/command-runs`;
const runUrl = (connectionId: string, id: string) => `${runsUrl(connectionId)}/${encodeURIComponent(id)}`;
const headers = { 'Content-Type': 'application/json' };

async function failure(response: Response): Promise<CommandRunApiError> {
  const body = await response.json().catch(() => ({})) as { error?: unknown; code?: unknown };
  return new CommandRunApiError(response.status, typeof body.code === 'string' ? body.code : undefined,
    typeof body.error === 'string' ? body.error : `Command request failed (${response.status})`);
}

export async function listCommandRuns(connectionId: string): Promise<CommandRunListResponse> {
  const response = await backendFetch(runsUrl(connectionId));
  if (response.status === 404) return { available: false, runs: [], message: 'Update Michi on this machine to run commands here.' };
  if (!response.ok) throw await failure(response);
  return await response.json() as CommandRunListResponse;
}

export async function startCommandRun(connectionId: string, request: CommandRunStartRequest): Promise<CommandRunSummary> {
  const response = await backendFetch(runsUrl(connectionId), { method: 'POST', headers, body: JSON.stringify(request) });
  if (!response.ok) throw await failure(response);
  return await response.json() as CommandRunSummary;
}

export async function stopCommandRun(connectionId: string, id: string, clientId: string): Promise<void> {
  const response = await backendFetch(`${runUrl(connectionId, id)}/stop`, { method: 'POST', headers, body: JSON.stringify({ clientId }) });
  if (!response.ok) throw await failure(response);
}

export async function clearCommandRun(connectionId: string, id: string, clientId: string): Promise<void> {
  const response = await backendFetch(`${runUrl(connectionId, id)}?clientId=${encodeURIComponent(clientId)}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404) throw await failure(response);
}

export class CommandRunLink extends ReconnectingSse<CommandRunStreamEvent, CommandRunApiError> {
  constructor(connectionId: string, id: string, clientId: string, handlers: {
    onEvent(event: CommandRunStreamEvent): void;
    onStatus(status: StreamLinkStatus): void;
    onEnd(error: CommandRunApiError): void;
  }) {
    super({
      url: ({ seq, instance }) => {
        const query = new URLSearchParams({ after: String(seq), clientId });
        if (instance) query.set('instance', instance);
        return `${runUrl(connectionId, id)}/stream?${query}`;
      },
      parse: parseCommandRunStreamEvent,
      cursor: (event) => ({
        ...('seq' in event ? { seq: event.seq } : {}),
        ...(event.type === 'reset' ? { instance: event.run.instance } : {}),
      }),
      closed: (event) => event.type !== 'closed' ? null : event.reason === 'phone-off'
        ? new CommandRunApiError(403, COMMAND_RUN_ERROR_CODES['phone-off'], 'Commands were turned off for phone access on this machine.')
        : new CommandRunApiError(404, COMMAND_RUN_ERROR_CODES.notFound, 'This run was cleared.'),
      failure,
      ends: (error) => error.status === 400 || error.status === 403 || Object.values(COMMAND_RUN_ERROR_CODES).some((code) => code === error.code),
      ...handlers,
    });
  }
}
