import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import type {
  AgentRunDtoV1, AgentRunEventV1, AgentRunInteractionDtoV1,
  AgentRunListQueryV1, CancelAgentRunRequestV1,
} from 'michi-shared';
import { AgentRunEventType, AgentRunStatus, AgentRunWaitingReason, isAgentRunTerminal, isDelegatedSubagentRun } from 'michi-shared';
import {
  cancelAgentRun, getAgentRunDetail, getAgentRunEvents, listAgentRuns,
  subscribeAgentRuns, type AgentRunRouteTarget,
} from '../services/api';
import { SseHttpError } from '../services/api/sseParser';
import { HttpResponseError } from '../services/api/httpError';
import { backendConnectionIdForWorkspace } from '../config/backendConnections';
import { backendEntityId, serverEntityId } from '../config/backendIdentity';
import {
  type AgentResourceIdentity, type LocatedAgentResource, agentResourceKey,
  identityOf, workspaceAgentIndexKey,
} from './agentIdentity';
import { forgetKnownAgentRuns, noteKnownAgentRuns } from './agentRunNotifications';

export interface AgentDomainState {
  runs: Record<string, LocatedAgentResource<AgentRunDtoV1>>;
  eventsByRun: Record<string, AgentRunEventV1[]>;
  interactionsByRun: Record<string, AgentRunInteractionDtoV1[]>;
  cursors: Record<string, number>;
  optimisticCancel: Record<string, boolean>;
  errors: string[];
}

export const initialAgentDomainState: AgentDomainState = {
  runs: {}, eventsByRun: {}, interactionsByRun: {}, cursors: {},
  optimisticCancel: {}, errors: [],
};

export type AgentDomainAction =
  | { type: 'upsert-runs'; resources: Array<LocatedAgentResource<AgentRunDtoV1>> }
  | { type: 'replace-run-feed'; resource: LocatedAgentResource<AgentRunDtoV1>; events: AgentRunEventV1[]; interactions?: AgentRunInteractionDtoV1[] }
  | { type: 'apply-event'; backendConnectionId: string; event: AgentRunEventV1 }
  | { type: 'optimistic-cancel'; runKey: string; active: boolean }
  | { type: 'error'; message: string };

function applyStatusEvent(run: AgentRunDtoV1, event: AgentRunEventV1): AgentRunDtoV1 {
  if (event.seq <= run.latestEventSeq || isAgentRunTerminal(run.status)) return run;
  const payload = event.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return run;
  let next: AgentRunStatus;
  let waitingReason: AgentRunWaitingReason | null = null;
  switch (event.type) {
    case AgentRunEventType.RunStatusChanged:
      if (payload.from !== run.status || !Object.values(AgentRunStatus).includes(payload.to as AgentRunStatus)) return run;
      next = payload.to as AgentRunStatus;
      if (next === AgentRunStatus.Waiting && typeof payload.waitingReason === 'string') {
        waitingReason = payload.waitingReason as AgentRunWaitingReason;
      }
      break;
    case AgentRunEventType.InteractionRequested:
      // Runtime previews lack the id of a committed, pending interaction.
      if (!payload.interactionId || !Object.values(AgentRunWaitingReason).includes(payload.kind as AgentRunWaitingReason)) return run;
      next = AgentRunStatus.Waiting;
      waitingReason = payload.kind as AgentRunWaitingReason;
      break;
    case AgentRunEventType.InteractionResolved:
      next = AgentRunStatus.Running;
      break;
    case AgentRunEventType.RecoveryStarted:
      next = AgentRunStatus.Recovering;
      break;
    default:
      return run;
  }
  return {
    ...run,
    status: next,
    waitingReason,
    completedAt: isAgentRunTerminal(next) ? event.createdAt : run.completedAt,
    latestEventSeq: event.seq,
  };
}

export function agentDomainReducer(state: AgentDomainState, action: AgentDomainAction): AgentDomainState {
  switch (action.type) {
    case 'upsert-runs': {
      const runs = { ...state.runs };
      let eventsByRun = state.eventsByRun;
      for (const resource of action.resources) {
        const key = agentResourceKey(identityOf(resource));
        const previous = runs[key]?.value;
        if (previous && (previous.latestEventSeq > resource.value.latestEventSeq ||
          (previous.eventsClearedAt !== undefined && resource.value.eventsClearedAt === undefined))) continue;
        runs[key] = resource;
        if (resource.value.eventsClearedAt !== undefined && eventsByRun[key]?.length) {
          if (eventsByRun === state.eventsByRun) eventsByRun = { ...eventsByRun };
          delete eventsByRun[key];
        }
      }
      return { ...state, eventsByRun, runs };
    }
    case 'replace-run-feed': {
      const runKey = agentResourceKey(identityOf(action.resource));
      const known = state.runs[runKey];
      const cleared = action.resource.value.eventsClearedAt !== undefined;
      if (known?.value.eventsClearedAt !== undefined && !cleared) return state;
      const ordered = cleared ? [] : [...action.events].sort((a, b) => a.seq - b.seq).filter((event, index, all) => index === 0 || all[index - 1].seq !== event.seq);
      // A detail read and the workspace stream can finish in either order.
      const lastFetched = ordered.at(-1)?.seq ?? -1;
      for (const event of cleared ? [] : state.eventsByRun[runKey] ?? []) {
        if (event.seq > lastFetched) ordered.push(event);
      }
      const cursor = ordered.at(-1)?.seq ?? action.resource.value.latestEventSeq ?? -1;
      const stale = known && known.value.latestEventSeq > action.resource.value.latestEventSeq;
      const snapshot = stale ? known : action.resource;
      const value = ordered.reduce(applyStatusEvent, snapshot.value);
      const base = { ...state, runs: { ...state.runs, [runKey]: { ...snapshot, value } } };
      let interactionsByRun = base.interactionsByRun;
      if (action.interactions) {
        const fetched = new Map(action.interactions.map((interaction) => [interaction.id, interaction]));
        if (stale) {
          for (const item of interactionsByRun[runKey] ?? []) {
            if (!fetched.has(item.id) || item.status !== 'pending') fetched.set(item.id, item);
          }
        }
        interactionsByRun = { ...interactionsByRun, [runKey]: [...fetched.values()] };
      }
      return { ...base, eventsByRun: { ...base.eventsByRun, [runKey]: ordered }, interactionsByRun, cursors: { ...base.cursors, [runKey]: cursor } };
    }
    case 'apply-event': {
      const runKey = agentResourceKey({ backendConnectionId: action.backendConnectionId, id: action.event.runId });
      const cursor = state.cursors[runKey] ?? -1;
      if (action.event.seq <= cursor || action.event.seq !== cursor + 1) return state;
      const resource = state.runs[runKey];
      if (!resource || resource.value.eventsClearedAt !== undefined) return state;
      const updated = { ...resource, value: applyStatusEvent(resource.value, action.event) };
      const base = { ...state, runs: { ...state.runs, [runKey]: updated } };
      return { ...base, eventsByRun: { ...base.eventsByRun, [runKey]: [...(base.eventsByRun[runKey] ?? []), action.event] }, cursors: { ...base.cursors, [runKey]: action.event.seq } };
    }
    case 'optimistic-cancel': return { ...state, optimisticCancel: { ...state.optimisticCancel, [action.runKey]: action.active } };
    case 'error': return { ...state, errors: [...state.errors.slice(-49), action.message] };
  }
}

export interface AgentDomainApi {
  listRuns: typeof listAgentRuns;
  getDetail: typeof getAgentRunDetail;
  getEvents: typeof getAgentRunEvents;
  subscribe: typeof subscribeAgentRuns;
  cancelRun: typeof cancelAgentRun;
}

// Built on first use, not at import: importing this module (TPane does, through
// AgentRunControls) must not read services/api exports that a test's mock leaves out.
let defaultApi: AgentDomainApi | undefined;
const getDefaultApi = (): AgentDomainApi => (defaultApi ??= { listRuns: listAgentRuns, getDetail: getAgentRunDetail, getEvents: getAgentRunEvents, subscribe: subscribeAgentRuns, cancelRun: cancelAgentRun });

export interface AgentDomainContextValue {
  state: AgentDomainState;
  loadRuns(query: AgentRunListQueryV1): Promise<void>;
  reconcileRun(identity: AgentResourceIdentity): Promise<void>;
  subscribeWorkspace(workspaceId: string): () => void;
  cancel(target: AgentRunRouteTarget, request: CancelAgentRunRequestV1): Promise<void>;
  dispatch: React.Dispatch<AgentDomainAction>;
}

const AgentDomainContext = createContext<AgentDomainContextValue | null>(null);

/** A workspace's live Run feed, shared by its subscribers: it stops when the last one releases it. */
interface WorkspaceFeed { refs: number; stop: () => void }

/** One subscriber's hold on `feed`: releasing it again does nothing. */
function releaseOnce(feed: WorkspaceFeed): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    feed.refs -= 1;
    if (feed.refs === 0) feed.stop();
  };
}

/** The workspaces (as the renderer names them) with a Run that has not ended. */
function unfinishedRunWorkspaces(runs: AgentDomainState['runs']): Set<string> {
  const workspaceIds = new Set<string>();
  for (const resource of Object.values(runs)) {
    if (isAgentRunTerminal(resource.value.status)) continue;
    workspaceIds.add(backendEntityId(resource.backendConnectionId, serverEntityId(resource.value.workspaceId)));
  }
  return workspaceIds;
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const RUN_LIST_PAGE_SIZE = 100;
/** The workspace is not ours (403) or the request can never be valid (400): retrying cannot help. */
const FATAL_STATUSES = new Set([400, 403]);

export function AgentDomainProvider({ children, api = getDefaultApi() }: { children: React.ReactNode; api?: AgentDomainApi }) {
  const [state, baseDispatch] = useReducer(agentDomainReducer, initialAgentDomainState);
  const stateRef = useRef(state); stateRef.current = state;
  const subscriptions = useRef(new Map<string, WorkspaceFeed>());
  /** When each workspace's Runs were last listed to the end, by its backend's clock. */
  const listedAt = useRef(new Map<string, number>());
  const dispatch = useCallback<React.Dispatch<AgentDomainAction>>((action) => {
    stateRef.current = agentDomainReducer(stateRef.current, action);
    baseDispatch(action);
  }, []);

  useEffect(() => () => { for (const feed of [...subscriptions.current.values()]) feed.stop(); subscriptions.current.clear(); }, []);
  // Readers above this provider (the chat store opens a server notice's Run pane) look names up there.
  useEffect(() => {
    noteKnownAgentRuns(state.runs);
    return () => forgetKnownAgentRuns(state.runs);
  }, [state.runs]);

  const loadRuns = useCallback(async (query: AgentRunListQueryV1) => {
    dispatch({ type: 'upsert-runs', resources: await api.listRuns(query) });
  }, [api]);
  const reads = useRef(new Map<string, Promise<void>>());
  const reconcileRun = useCallback((identity: AgentResourceIdentity, atSeq?: number) => {
    const seq = atSeq ?? stateRef.current.runs[agentResourceKey(identity)]?.value.latestEventSeq;
    const key = JSON.stringify([identity.backendConnectionId, identity.id, seq]);
    const pending = reads.current.get(key);
    if (pending) return pending;
    const read = (async () => {
      const { backendConnectionId, value: { run, events, interactions } } = await api.getDetail(identity);
      const last = events.at(-1)?.seq ?? -1;
      // The detail route returns the first page. A denial may be beyond it.
      const rest = run.eventsClearedAt === undefined && last < run.latestEventSeq ? await api.getEvents(identity, last) : [];
      dispatch({ type: 'replace-run-feed', resource: { backendConnectionId, value: run },
        events: [...events, ...rest.filter((event) => event.seq <= run.latestEventSeq)], interactions });
    })().finally(() => reads.current.delete(key));
    reads.current.set(key, read);
    return read;
  }, [api, dispatch]);
  const cancel = useCallback(async (target: AgentRunRouteTarget, request: CancelAgentRunRequestV1) => {
    const runKey = agentResourceKey(target.identity); dispatch({ type: 'optimistic-cancel', runKey, active: true });
    try { await api.cancelRun(target, request); } finally { dispatch({ type: 'optimistic-cancel', runKey, active: false }); }
  }, [api, dispatch]);
  const subscribeWorkspace = useCallback((workspaceId: string) => {
    const backendConnectionId = backendConnectionIdForWorkspace(workspaceId);
    const workspaceKey = workspaceAgentIndexKey(backendConnectionId, workspaceId);
    const existing = subscriptions.current.get(workspaceKey);
    if (existing) { existing.refs += 1; return releaseOnce(existing); }
    let stopped = false;
    let unsubscribeTransport: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = RETRY_MIN_MS;
    let snapshot: AbortController | undefined;
    const refreshWorkspace = async (signal: AbortSignal) => {
      // This store never lets a Run go, so after one whole list only the Runs changed since are asked for.
      const changedSince = listedAt.current.get(workspaceKey);
      let readAt: number | undefined;
      // Pages are ordered by id, so the first page alone can miss even a live Run.
      let cursor: string | undefined;
      do {
        const page = await api.listRuns({ version: 1, workspaceId, includeArchived: true, limit: RUN_LIST_PAGE_SIZE, cursor, lean: true, ...(changedSince === undefined ? {} : { changedSince }) }, signal);
        if (signal.aborted) return;
        if (cursor === undefined) readAt = page.listedAt;
        if (page.length > 0) dispatch({ type: 'upsert-runs', resources: page });
        if (page.length < RUN_LIST_PAGE_SIZE) {
          if (readAt !== undefined) listedAt.current.set(workspaceKey, readAt);
          return;
        }
        const next = page[page.length - 1].value.id;
        if (next === cursor) throw new Error('Run list cursor did not advance');
        cursor = next;
      } while (!signal.aborted);
    };
    const loadSnapshot = () => {
      snapshot?.abort();
      snapshot = new AbortController();
      const { signal } = snapshot;
      void refreshWorkspace(signal).catch((error: Error) => {
        if (!signal.aborted) dispatch({ type: 'error', message: error.message });
      });
    };
    // Runs deleted on the server: resuming them would answer every reconnect with 404.
    const gone = new Set<string>();
    const dropDeletedRuns = async (runIds: string[]): Promise<boolean> => {
      const missing = await Promise.all(runIds.map((id) => api.getDetail({ backendConnectionId, id }).then(
        () => false,
        (error: unknown) => error instanceof HttpResponseError && error.status === 404,
      )));
      runIds.forEach((id, index) => { if (missing[index]) gone.add(id); });
      return missing.some(Boolean);
    };
    const connect = () => {
      // Each connection resumes from the cursors applied so far.
      const cursors: Record<string, number> = {};
      for (const [key, cursor] of Object.entries(stateRef.current.cursors)) {
        const resource = stateRef.current.runs[key];
        // Older Runs read for the topbar's history need no replay when the
        // workspace reconnects. The new snapshot carries their final state.
        if (resource?.backendConnectionId === backendConnectionId && resource.value.workspaceId === workspaceId
          && !isAgentRunTerminal(resource.value.status) && !gone.has(resource.value.id)) cursors[resource.value.id] = cursor;
      }
      unsubscribeTransport = api.subscribe(workspaceId, {
        cursors,
        onOpen: () => {
          delay = RETRY_MIN_MS;
          // The stream replays known cursors only. Discover Runs created before
          // it connected, including ones that finished during a disconnect.
          loadSnapshot();
        },
        onEnvelope: async (envelope) => {
          if (envelope.event === 'heartbeat') return;
          if (envelope.event === 'agent_run_gap' && envelope.runId) {
            await reconcileRun({ backendConnectionId, id: envelope.runId }, envelope.gapAfterSeq ?? undefined); return;
          }
          const event = envelope.eventData; if (!event) return;
          const runKey = agentResourceKey({ backendConnectionId, id: event.runId });
          const cursor = stateRef.current.cursors[runKey] ?? -1;
          const run = stateRef.current.runs[runKey]?.value;
          if (!run || event.seq > cursor + 1) { await reconcileRun({ backendConnectionId, id: event.runId }, event.seq); return; }
          if (event.seq <= cursor) return;
          dispatch({ type: 'apply-event', backendConnectionId, event });
          // A terminal transition names the state, but the finalized bundle lives
          // on the Run. Older permission resolutions carry only an interaction id.
          const payload = event.payload;
          const ended = event.type === AgentRunEventType.RunStatusChanged && payload && typeof payload === 'object'
            && !Array.isArray(payload) && isAgentRunTerminal(payload.to as AgentRunStatus);
          const resolvedPermission = event.type === AgentRunEventType.InteractionResolved
            && (run.waitingReason === AgentRunWaitingReason.Permission || run.waitingReason === AgentRunWaitingReason.ParentInput);
          if (isDelegatedSubagentRun(run) && (ended || resolvedPermission)) {
            await reconcileRun({ backendConnectionId, id: event.runId }, event.seq);
          }
        },
        onMalformed: (error) => dispatch({ type: 'error', message: error.message }),
        onDisconnect: (error) => {
          if (stopped) return;
          if (error) dispatch({ type: 'error', message: error.message });
          const giveUp = () => { if (subscriptions.current.get(workspaceKey) === feed) subscriptions.current.delete(workspaceKey); };
          if (error instanceof SseHttpError && FATAL_STATUSES.has(error.status)) { giveUp(); return; }
          // The saved Runs can still be read when the live feed fails to open.
          if (!snapshot) loadSnapshot();
          if (error instanceof SseHttpError && error.status === 404) {
            // A resumed Run was deleted, or the workspace is gone: retry only without the deleted Runs.
            void dropDeletedRuns(Object.keys(cursors)).then((dropped) => {
              if (stopped) return;
              if (!dropped) { giveUp(); return; }
              delay = RETRY_MIN_MS;
              timer = setTimeout(connect, delay);
            });
            return;
          }
          // A restarted or briefly unreachable backend, or one that cut a slow
          // feed: the reconnect's replay brings the Runs back to their cursors.
          timer = setTimeout(connect, delay);
          delay = Math.min(delay * 2, RETRY_MAX_MS);
        },
      });
    };
    const feed: WorkspaceFeed = {
      refs: 1,
      stop: () => {
        if (stopped) return;
        stopped = true; if (timer) clearTimeout(timer); snapshot?.abort(); unsubscribeTransport?.();
        // Given up already: the workspace's state is a later feed's to report.
        if (subscriptions.current.get(workspaceKey) !== feed) return;
        subscriptions.current.delete(workspaceKey);
      },
    };
    subscriptions.current.set(workspaceKey, feed); connect(); return releaseOnce(feed);
  }, [api, reconcileRun]);

  // A workspace's feed stays live while one of its Runs has not ended, also
  // once nothing that shows the workspace subscribes (another one is active):
  // a Run the user left still ends where the sidebar lists its chat as running.
  const held = useRef(new Map<string, () => void>());
  useEffect(() => {
    const wanted = unfinishedRunWorkspaces(state.runs);
    for (const [workspaceId, release] of held.current) {
      if (wanted.has(workspaceId)) continue;
      held.current.delete(workspaceId);
      release();
    }
    for (const workspaceId of wanted) {
      if (!held.current.has(workspaceId)) held.current.set(workspaceId, subscribeWorkspace(workspaceId));
    }
  }, [state.runs, subscribeWorkspace]);
  useEffect(() => {
    const holds = held.current;
    return () => { for (const release of holds.values()) release(); holds.clear(); };
  }, []);

  const value = useMemo<AgentDomainContextValue>(() => ({ state, loadRuns, reconcileRun, subscribeWorkspace, cancel, dispatch }), [state, loadRuns, reconcileRun, subscribeWorkspace, cancel, dispatch]);
  return <AgentDomainContext.Provider value={value}>{children}</AgentDomainContext.Provider>;
}

export function useOptionalAgentDomain(): AgentDomainContextValue | null {
  return useContext(AgentDomainContext);
}

export function useAgentDomain(): AgentDomainContextValue {
  const value = useOptionalAgentDomain();
  if (!value) throw new Error('useAgentDomain must be used within AgentDomainProvider');
  return value;
}
