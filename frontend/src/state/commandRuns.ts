import { useCallback, useSyncExternalStore } from 'react';
import { COMMAND_RUN_ERROR_CODES, type CommandRunListResponse, type CommandRunStartRequest, type CommandRunStreamEvent, type CommandRunSummary } from 'michi-shared';
import { CommandRunApiError, CommandRunLink, clearCommandRun, listCommandRuns, startCommandRun, stopCommandRun } from '../services/api/commandRuns';
import type { StreamLinkStatus } from '../services/api/reconnectingSse';
import { TERMINAL_CLIENT_ID } from './terminalTarget';

export interface CommandRunSnapshot {
  run?: CommandRunSummary;
  output: string;
  status?: StreamLinkStatus;
  error?: string;
  busy?: boolean;
}

const EMPTY: CommandRunSnapshot = { output: '' };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'The command could not run.';
type Listener = () => void;

/** One connection cache, with independent subscriptions for each block's output. */
export class CommandRunsStore {
  private availability: CommandRunListResponse | undefined;
  private loading: Promise<void> | undefined;
  private readonly availabilityListeners = new Set<Listener>();
  private readonly runs = new Map<string, CommandRunSnapshot>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly links = new Map<string, CommandRunLink>();

  constructor(private readonly connectionId: string) {}
  getAvailability = () => this.availability;
  getRun = (id: string) => this.runs.get(id) ?? EMPTY;

  subscribeAvailability = (listener: Listener) => {
    this.availabilityListeners.add(listener);
    if (this.availabilityListeners.size === 1) window.addEventListener('focus', this.onFocus);
    if (!this.availability) void this.refresh();
    return () => {
      this.availabilityListeners.delete(listener);
      if (!this.availabilityListeners.size) window.removeEventListener('focus', this.onFocus);
    };
  };
  private onFocus = () => { void this.refresh(); };

  subscribeRun = (id: string, listener: Listener) => {
    let listeners = this.listeners.get(id);
    if (!listeners) { listeners = new Set(); this.listeners.set(id, listeners); }
    listeners.add(listener);
    this.attach(id);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        this.listeners.delete(id);
        this.detach(id);
      }
    };
  };

  refresh(): Promise<void> {
    if (this.loading) return this.loading;
    const before = new Map(this.runs);
    this.loading = listCommandRuns(this.connectionId).then((list) => {
      this.availability = list;
      // Preserve each run's newer events without blocking discovery of other runs.
      const unchanged = (id: string) => this.runs.get(id) === before.get(id) && !this.getRun(id).busy;
      const present = new Set(list.runs.map((run) => run.runId));
      for (const [id, snapshot] of this.runs) {
        if (snapshot.run && !present.has(id) && unchanged(id)) {
          this.detach(id);
          this.put(id, snapshot.error ? { output: '', error: snapshot.error } : EMPTY);
        }
      }
      for (const run of list.runs) if (unchanged(run.runId)) this.acceptSummary(run);
    }).catch((error: unknown) => {
      this.availability = { available: false, runs: [], message: errorText(error) };
    }).finally(() => {
      this.loading = undefined;
      this.availabilityListeners.forEach((listener) => listener());
    });
    return this.loading;
  }

  private put(id: string, snapshot: CommandRunSnapshot): void {
    this.runs.set(id, snapshot);
    this.listeners.get(id)?.forEach((listener) => listener());
  }
  private acceptSummary(run: CommandRunSummary): void {
    const previous = this.getRun(run.runId);
    const sameInstance = previous.run?.instance === run.instance;
    if (!sameInstance) this.detach(run.runId);
    this.put(run.runId, { ...(sameInstance ? previous : EMPTY), run, error: undefined, busy: false });
    this.attach(run.runId);
  }
  private detach(id: string): void {
    this.links.get(id)?.dispose();
    this.links.delete(id);
  }
  private attach(id: string): void {
    if (!this.listeners.get(id)?.size || !this.getRun(id).run || this.links.has(id)) return;
    const link = new CommandRunLink(this.connectionId, id, TERMINAL_CLIENT_ID, {
      onEvent: (event) => { if (this.links.get(id) === link) this.event(id, event); },
      onStatus: (status) => { if (this.links.get(id) === link) this.put(id, { ...this.getRun(id), status }); },
      onEnd: (error) => {
        if (this.links.get(id) !== link) return;
        this.detach(id);
        if (error.code === COMMAND_RUN_ERROR_CODES.notFound) this.put(id, EMPTY);
        else {
          this.put(id, { ...this.getRun(id), error: error.message });
          if (error.code === COMMAND_RUN_ERROR_CODES['phone-off']) void this.refresh();
        }
      },
    });
    this.links.set(id, link);
    link.start();
  }
  private event(id: string, event: CommandRunStreamEvent): void {
    const previous = this.getRun(id);
    if (event.type === 'reset') {
      this.put(id, { run: event.run, output: event.data, status: previous.status });
    } else if (event.type === 'data') {
      this.put(id, { ...previous, output: previous.output + event.data });
    } else if (event.type === 'end') {
      const retained = Math.max(0, event.seq - event.run.droppedChars);
      this.put(id, { ...previous, output: previous.output.slice(Math.max(0, previous.output.length - retained)), run: event.run, busy: false });
    } else {
      this.detach(id);
      if (event.reason === 'phone-off') void this.refresh();
      else this.put(id, EMPTY);
    }
  }

  async start(request: Omit<CommandRunStartRequest, 'clientId'>): Promise<void> {
    const id = request.runId;
    if (this.getRun(id).busy || this.getRun(id).run?.state === 'running') return;
    this.put(id, { ...this.getRun(id), busy: true, error: undefined });
    try {
      const run = await startCommandRun(this.connectionId, { ...request, clientId: TERMINAL_CLIENT_ID });
      this.acceptSummary(run);
    } catch (error) {
      this.put(id, { ...this.getRun(id), busy: false, error: errorText(error) });
      if (error instanceof CommandRunApiError && (error.code === COMMAND_RUN_ERROR_CODES['phone-off'] || error.code === COMMAND_RUN_ERROR_CODES.hosted)) {
        await this.refresh();
      }
    }
  }
  async stop(id: string): Promise<void> {
    if (this.getRun(id).busy) return;
    this.put(id, { ...this.getRun(id), busy: true, error: undefined });
    try { await stopCommandRun(this.connectionId, id, TERMINAL_CLIENT_ID); }
    catch (error) { this.put(id, { ...this.getRun(id), error: errorText(error) }); }
    finally { this.put(id, { ...this.getRun(id), busy: false }); }
  }
  async clear(id: string): Promise<void> {
    if (this.getRun(id).busy) return;
    this.put(id, { ...this.getRun(id), busy: true });
    try {
      await clearCommandRun(this.connectionId, id, TERMINAL_CLIENT_ID);
      this.detach(id);
      this.put(id, EMPTY);
    } catch (error) { this.put(id, { ...this.getRun(id), busy: false, error: errorText(error) }); }
  }
}

const connections = new Map<string, CommandRunsStore>();
export function commandRunsFor(connectionId: string): CommandRunsStore {
  let store = connections.get(connectionId);
  if (!store) { store = new CommandRunsStore(connectionId); connections.set(connectionId, store); }
  return store;
}

export function useCommandRun(connectionId: string, id: string) {
  const store = commandRunsFor(connectionId);
  const subscribe = useCallback((listener: Listener) => store.subscribeRun(id, listener), [store, id]);
  const snapshot = useCallback(() => store.getRun(id), [store, id]);
  const run = useSyncExternalStore(subscribe, snapshot, snapshot);
  const availability = useSyncExternalStore(store.subscribeAvailability, store.getAvailability, store.getAvailability);
  return { store, snapshot: run, availability };
}
