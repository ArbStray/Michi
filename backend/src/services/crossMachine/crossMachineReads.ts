/**
 * Target resolution for the thread and pane tools, shared by every surface: the Michi
 * assistant (assistant/tools.ts), the MCP tools (services/mcpServer.ts) and Pi's
 * (agents/pi/piTools.ts, through the GlobalContextProvider server.ts wires to the
 * functions below). docs/features/cross-machine-collaboration.md, P0.
 *
 *  - A call that names nothing on another machine runs as it always did, here.
 *  - A reference `remote:<connection>:<id>` (a node, workspace or chat pane, from an earlier
 *    result or the assistant's On screen line) routes to that connection's machine; the
 *    answer's ids come back in the same form, so paging and follow-up reads go there too.
 *  - `machine` (list_threads without a workspaceId, search_messages, the assistant's
 *    list_workspaces) widens a list or search to a named machine or to every one ('all'),
 *    and names the machines that could not take part and why.
 *
 * The caller's side of the checks (the target runs its own, services/crossMachine/peerReads.ts):
 * a temporary chat is refused before this is reached (globalContext.temporaryChatRefuses);
 * an ordinary conversation reads other machines only when its own workspace lets AI navigate;
 * an Agent Run reads no other machine's panes (its Read policy is this machine's); a backend
 * without saved connections (a remote, cloud) reads no other machine.
 */

import {
  encodePaneId, isSystemWorkspaceSettings, michiNodeMarkdownLink, namesRemoteEntity, remoteEntityIdentity,
  type PeerReachability, type PeerReadOperation, type PeerSearchRowV1, type PeerWorkspaceV1,
} from 'michi-shared';
import { getAiGlobalContext, listWorkspaces } from '../dbRepository';
import {
  DISABLED_MESSAGE, NO_WORKSPACE_MESSAGE, listThreads, readNode, readNodeOverview, searchMessages,
  type ListThreadsResult, type ReadNodeOpts, type ReadNodeResult, type SearchMessagesResult,
} from '../globalContext';
import { runSearch, SearchLimitError } from '../searchReader';
import type { SearchResult } from '../../routes/search';
import {
  inspectPaneTool, readPaneOutputTool, type InspectPaneToolArgs, type PaneInspectionToolBinding, type ReadPaneOutputToolArgs,
} from '../../agents/paneInspectionTools';
import type { McpTextResult } from '../../agents/tools/types';
import { crossMachineEnabled, findMachine, peerRead, savedMachines } from './peerClient';

/** How this machine is named next to the others in a merged answer. */
const THIS_MACHINE = 'this machine';

export interface CrossMachineCaller {
  ownerUserId: string | null | undefined;
  /** The calling conversation's workspace; null for the Michi assistant, which has none to gate on. */
  sessionWorkspaceId: string | null;
  /** The Michi assistant: reads across workspaces by its own rules, so no session gate applies. */
  assistant?: boolean;
}

export interface CrossMachineResult {
  status: string;
  text: string;
  isError?: boolean;
}

const fail = (status: string, text: string): CrossMachineResult => ({ status, text, isError: true });

/** An argument as a reference: a michi:// link or a percent-encoded `remote:` id read as the id it names. */
function asReference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let ref = value.trim().replace(/^michi:\/\/node\//i, '').replace(/\?message=.*$/, '');
  if (/^remote%3a/i.test(ref)) {
    try { ref = decodeURIComponent(ref); } catch { return null; }
  }
  return namesRemoteEntity(ref) ? ref : null;
}

/** The connection and target id of a reference; a malformed one is an error the tool reports. */
function decode(ref: string): { connectionId: string; id: string } | CrossMachineResult {
  try {
    return remoteEntityIdentity(ref) ?? fail('invalid', `Not a reference to another machine: ${ref}`);
  } catch {
    return fail('invalid', `Malformed reference to another machine: ${ref}`);
  }
}

const isResult = (value: unknown): value is CrossMachineResult => !!value && typeof value === 'object' && 'text' in value;

/** The caller's own side of the checks. Null: it may read other machines. */
export function callerRefusal(caller: CrossMachineCaller): CrossMachineResult | null {
  if (!crossMachineEnabled()) return fail('unavailable', 'This Michi backend does not connect to other machines, so it cannot read them.');
  if (caller.assistant) return null;
  if (!caller.sessionWorkspaceId) return fail('no_workspace', NO_WORKSPACE_MESSAGE);
  if (!getAiGlobalContext(caller.sessionWorkspaceId, caller.ownerUserId ?? undefined)) return fail('disabled', DISABLED_MESSAGE);
  return null;
}

export function unknownMachine(selector: string): CrossMachineResult {
  const names = savedMachines().map((machine) => `"${machine.name}"`);
  return fail('not_found', names.length
    ? `No connected machine is named "${selector}". Connected machines: ${names.join(', ')}.`
    : 'No other machines are connected to this one (Settings › Machines).');
}

/** Why a machine was not read, worded for the model to pass on. */
function unreachableText(machine: Exclude<PeerReachability, { status: 'ready' }>): string {
  switch (machine.status) {
    case 'unsupported': return `${machine.name} was not read: ${machine.reason}. Updating Michi on it (Settings › Machines) makes it readable.`;
    case 'machine_changed': return `${machine.name} was not read: ${machine.reason}. If that is intended, save the connection again in Settings › Machines.`;
    default: return `${machine.name} is unreachable, so it was not read: ${machine.reason}.`;
  }
}

function notReadLine(machine: Exclude<PeerReachability, { status: 'ready' }>): string {
  const why = machine.status === 'unsupported' ? 'Michi version too old to be read'
    : machine.status === 'machine_changed' ? 'the connection now reaches another machine' : `unreachable: ${machine.reason}`;
  return `${machine.name} (${why})`;
}

const machineLine = (name: string) => `[Read on ${name}, another machine. Ids below route there; pass them on as they are.]`;

/** One read of a target on another machine, by connection. */
async function readThere(connectionId: string, op: PeerReadOperation, args: Record<string, unknown>): Promise<CrossMachineResult> {
  const outcome = await peerRead(connectionId, op, args);
  if (outcome.status === 'failed') return fail(outcome.machine.status, unreachableText(outcome.machine));
  const { response, machine } = outcome;
  const text = response.text ?? '';
  if (response.status === 'ok') return { status: 'ok', text: `${machineLine(machine.name)}\n\n${text}` };
  return fail(response.status, `${text} (on ${machine.name})`);
}

// ── Reads of one target ────────────────────────────────────────────────────

/** read_node, read_node_overview: a node reference. */
export async function readNodeThere(caller: CrossMachineCaller, op: 'read_node' | 'read_node_overview', nodeRef: string, opts: Record<string, unknown> = {}): Promise<CrossMachineResult> {
  const refused = callerRefusal(caller);
  if (refused) return refused;
  const target = decode(nodeRef);
  if (isResult(target)) return target;
  if (!findMachine(target.connectionId)) return unknownMachine(target.connectionId);
  return readThere(target.connectionId, op, { ...opts, nodeId: target.id });
}

/** list_threads of one workspace reference. */
export async function listThreadsThere(caller: CrossMachineCaller, workspaceRef: string, options: { includeScheduledRuns?: boolean } = {}): Promise<CrossMachineResult> {
  const refused = callerRefusal(caller);
  if (refused) return refused;
  const target = decode(workspaceRef);
  if (isResult(target)) return target;
  if (!findMachine(target.connectionId)) return unknownMachine(target.connectionId);
  return readThere(target.connectionId, 'list_threads', { workspaceId: target.id, ...(options.includeScheduledRuns ? { includeScheduledRuns: true } : {}) });
}

/** A node or Run pane id's entity, as written (`node:<id>`, `run:<encoded id>`); null for any other. */
function remotePane(paneId: string): { kind: 'node' | 'agent_run'; ref: string } | null {
  if (paneId.startsWith('node:')) return { kind: 'node', ref: paneId.slice('node:'.length) };
  if (!paneId.startsWith('run:')) return null;
  try {
    return { kind: 'agent_run', ref: decodeURIComponent(paneId.slice('run:'.length)) };
  } catch {
    return null;
  }
}

/** The connection a pane call's references name, all of them the same one; null when none does. */
function paneTarget(args: { paneId?: string; nodeId?: string; runId?: string; executionRef?: unknown; workflowRunId?: string }):
  { connectionId: string; args: Record<string, unknown> } | CrossMachineResult | null {
  // A pane id that names another machine's entity carries a `remote:` reference, which
  // decodePaneId (one segment per id) does not take: read the prefix here.
  const pane = typeof args.paneId === 'string' ? remotePane(args.paneId) : null;
  const paneRef = pane ? asReference(pane.ref) : null;
  const nodeRef = asReference(args.nodeId);
  const runRef = asReference(args.runId);
  const execution = args.executionRef && typeof args.executionRef === 'object' ? args.executionRef as Record<string, unknown> : null;
  const executionRef = asReference(execution?.kind === 'agent_run' ? execution.runId : execution?.nodeId);
  const refs = [paneRef, nodeRef, runRef, executionRef].filter((ref): ref is string => ref !== null);
  if (!refs.length) return null;
  const decoded = refs.map(decode);
  const bad = decoded.find(isResult);
  if (bad) return bad;
  const targets = decoded as Array<{ connectionId: string; id: string }>;
  if (new Set(targets.map(target => target.connectionId)).size > 1) return fail('invalid', 'These references name different machines; read one at a time.');
  if (args.workflowRunId !== undefined) return fail('invalid', 'Remote workflow reads are not supported.');
  const server = (ref: string) => (decode(ref) as { id: string }).id;
  return {
    connectionId: targets[0].connectionId,
    args: {
      ...args,
      ...(paneRef && pane ? { paneId: encodePaneId(pane.kind === 'node' ? { kind: 'node', nodeId: server(paneRef) } : { kind: 'agent_run', runId: server(paneRef) }) } : {}),
      ...(nodeRef ? { nodeId: server(nodeRef) } : {}),
      ...(runRef ? { runId: server(runRef) } : {}),
      ...(execution && executionRef ? { executionRef: { ...execution, [execution.kind === 'agent_run' ? 'runId' : 'nodeId']: server(executionRef) } } : {}),
    },
  };
}

function asPaneResult(result: CrossMachineResult): McpTextResult {
  return { content: [{ type: 'text', text: result.text }], ...(result.isError ? { isError: true } : {}) };
}

function paneCaller(binding: PaneInspectionToolBinding): CrossMachineCaller {
  return { ownerUserId: binding.ownerUserId, sessionWorkspaceId: binding.workspaceId, assistant: binding.assistant === true && !binding.runOwnerRunId };
}

/** inspect_pane: a chat pane on another machine when its references name one, else here. */
export async function inspectPaneAnywhere(binding: PaneInspectionToolBinding, args: InspectPaneToolArgs): Promise<McpTextResult> {
  const target = paneTarget(args);
  if (!target) return inspectPaneTool(binding, args);
  if (isResult(target)) return asPaneResult(target);
  if (binding.runOwnerRunId) return asPaneResult(fail('unavailable', 'An Agent Run reads panes on this machine only.'));
  const refused = callerRefusal(paneCaller(binding));
  if (refused) return asPaneResult(refused);
  if (!findMachine(target.connectionId)) return asPaneResult(unknownMachine(target.connectionId));
  return asPaneResult(await readThere(target.connectionId, 'inspect_pane', target.args));
}

/** read_pane_output: as inspectPaneAnywhere; a pageCursor goes along with the pane it pages. */
export async function readPaneOutputAnywhere(binding: PaneInspectionToolBinding, args: ReadPaneOutputToolArgs): Promise<McpTextResult> {
  const target = paneTarget(args);
  if (!target) return readPaneOutputTool(binding, args);
  if (isResult(target)) return asPaneResult(target);
  if (binding.runOwnerRunId) return asPaneResult(fail('unavailable', 'An Agent Run reads panes on this machine only.'));
  const refused = callerRefusal(paneCaller(binding));
  if (refused) return asPaneResult(refused);
  if (!findMachine(target.connectionId)) return asPaneResult(unknownMachine(target.connectionId));
  return asPaneResult(await readThere(target.connectionId, 'read_pane_output', {
    ...target.args,
    ...(args.selection !== undefined ? { selection: args.selection } : {}),
    ...(args.outputId !== undefined ? { outputId: args.outputId } : {}),
    ...(args.pageCursor !== undefined ? { pageCursor: args.pageCursor } : {}),
    ...(args.limitBytes !== undefined ? { limitBytes: args.limitBytes } : {}),
  }));
}

// ── Across machines ───────────────────────────────────────────────────────

/** The machines a `machine` argument names: every saved one for 'all' (this one too), else the one. */
function machinesOf(selector: string): { local: boolean; remote: Array<{ connectionId: string; name: string }> } | CrossMachineResult {
  const value = selector.trim();
  if (value.toLowerCase() === 'all') return { local: true, remote: savedMachines() };
  const machine = findMachine(value);
  return machine ? { local: false, remote: [machine] } : unknownMachine(value);
}

/** This machine's workspaces another machine's tools may read: live, not a system one, AI navigation on. */
function localReadableWorkspaces(ownerUserId: string | null | undefined): PeerWorkspaceV1[] {
  return listWorkspaces(ownerUserId ?? undefined)
    .filter((ws) => ws.deleted_at == null && !isSystemWorkspaceSettings(ws.settings) && getAiGlobalContext(ws.id, ownerUserId ?? undefined))
    .map((ws) => ({ id: ws.id, name: ws.name, archived: ws.archived_at != null, threads: 0 }));
}

/**
 * The workspaces of the machines `machine` names, by machine, as JSON: discovery for
 * list_threads without a workspaceId and the assistant's list_workspaces. `local` lists this
 * machine's for 'all'.
 */
export async function listWorkspacesAcrossMachines(
  caller: CrossMachineCaller, machine: string, local: () => unknown[],
): Promise<CrossMachineResult> {
  const refused = callerRefusal(caller);
  if (refused) return refused;
  const chosen = machinesOf(machine);
  if (isResult(chosen)) return chosen;
  const outcomes = await Promise.all(chosen.remote.map((target) => peerRead(target.connectionId, 'list_workspaces', {})));
  const machines: Array<Record<string, unknown>> = chosen.local ? [{ machine: THIS_MACHINE, workspaces: local() }] : [];
  const notRead: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === 'failed') {
      if (!chosen.local) return fail(outcome.machine.status, unreachableText(outcome.machine));
      notRead.push(notReadLine(outcome.machine));
    } else {
      machines.push({ machine: outcome.machine.name, connection: outcome.machine.connectionId, workspaces: outcome.response.workspaces ?? [] });
    }
  }
  return {
    status: 'ok',
    text: JSON.stringify({
      machines,
      ...(notRead.length ? { notRead } : {}),
      note: 'Only workspaces whose threads you may read are listed. Pass a workspace id to list_threads or search_messages; ids of another machine route there.',
    }),
  };
}

export interface LocalSearch {
  rows?: SearchResult[];
  /** The local search's own refusal or limit, worded. */
  error?: string;
}

interface SearchLine { machine: string; row: PeerSearchRowV1 }

function searchLine({ machine, row }: SearchLine): string {
  return `- [${machine}] ${row.workspaceName} · ${michiNodeMarkdownLink(row.nodeTitle, row.nodeId)} (workspace: ${row.workspaceId}, node: ${row.nodeId}, message: ${row.messageId}) ${row.role}: ${row.snippet}`;
}

/**
 * search_messages on the machines `machine` names, or in one workspace reference. Up to
 * `limit` matches per machine, grouped by machine; the machines that could not take part are
 * named, and a single named machine that cannot is reported as such.
 */
export async function searchAcrossMachines(caller: CrossMachineCaller, input: {
  query: string; limit: number; machine?: string; workspaceRef?: string; includeScheduledRuns?: boolean;
  local: () => Promise<LocalSearch>;
}): Promise<CrossMachineResult> {
  const refused = callerRefusal(caller);
  if (refused) return refused;
  let chosen: { local: boolean; remote: Array<{ connectionId: string; name: string }> };
  let workspaceId: string | undefined;
  if (input.workspaceRef) {
    const target = decode(input.workspaceRef);
    if (isResult(target)) return target;
    const machine = findMachine(target.connectionId);
    if (!machine) return unknownMachine(target.connectionId);
    chosen = { local: false, remote: [machine] };
    workspaceId = target.id;
  } else {
    const named = machinesOf(input.machine ?? 'all');
    if (isResult(named)) return named;
    chosen = named;
  }
  const args = { query: input.query, limit: input.limit, ...(workspaceId ? { workspaceId } : {}), ...(input.includeScheduledRuns ? { includeScheduledRuns: true } : {}) };
  const [local, ...outcomes] = await Promise.all([
    chosen.local ? input.local() : Promise.resolve<LocalSearch>({ rows: [] }),
    ...chosen.remote.map((target) => peerRead(target.connectionId, 'search_messages', args)),
  ]);
  const lines: SearchLine[] = (local.rows ?? []).map((row) => ({ machine: THIS_MACHINE, row: {
    workspaceId: row.workspace_id, workspaceName: row.workspace_name, nodeId: row.node_id, nodeTitle: row.node_title,
    messageId: row.id, role: row.role, snippet: row.snippet,
  } }));
  const notRead: string[] = local.error ? [`${THIS_MACHINE} (${local.error})`] : [];
  let searched = chosen.local && !local.error ? 1 : 0;
  for (const outcome of outcomes) {
    if (outcome.status === 'failed') {
      if (chosen.remote.length === 1 && !chosen.local) return fail(outcome.machine.status, unreachableText(outcome.machine));
      notRead.push(notReadLine(outcome.machine));
      continue;
    }
    const { response, machine } = outcome;
    if (response.status !== 'ok') {
      if (chosen.remote.length === 1 && !chosen.local) return fail(response.status, `${response.text ?? response.status} (on ${machine.name})`);
      notRead.push(`${machine.name} (${response.text ?? response.status})`);
      continue;
    }
    searched += 1;
    for (const row of response.rows ?? []) lines.push({ machine: machine.name, row });
  }
  const skipped = notRead.length ? `\nNot searched: ${notRead.join('; ')}.` : '';
  const where = `${searched} machine${searched === 1 ? '' : 's'}`;
  if (lines.length === 0) return { status: 'ok', text: `No matches for "${input.query}" on ${where}.${skipped}` };
  return {
    status: 'ok',
    text: `Found ${lines.length} match${lines.length === 1 ? '' : 'es'} on ${where} (up to ${input.limit} per machine):\n`
      + `${lines.map(searchLine).join('\n')}${skipped}\n\n`
      + 'Use read_node(nodeId) with the node id above, as it is, to read a transcript; another machine\'s ids route there. Cite a conversation with its [title](michi://node/…) link above.',
  };
}

// ── The GlobalContextProvider shape (Pi, through server.ts; MCP calls these too) ──

/** list_threads: a workspace reference reads there; `machine` without a workspace lists the machines' workspaces. */
export async function listThreadsAnywhere(
  sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
  targetWorkspaceId?: string, currentNodeId?: string,
  options: { includeScheduledRuns?: boolean; machine?: string } = {},
): Promise<ListThreadsResult | CrossMachineResult> {
  const caller = { ownerUserId, sessionWorkspaceId };
  const ref = asReference(targetWorkspaceId);
  if (ref) return listThreadsThere(caller, ref, options);
  if (!targetWorkspaceId && options.machine?.trim()) {
    return listWorkspacesAcrossMachines(caller, options.machine, () => localReadableWorkspaces(ownerUserId).map(({ threads: _threads, ...ws }) => ws));
  }
  return listThreads(sessionWorkspaceId, ownerUserId, targetWorkspaceId, currentNodeId, { includeScheduledRuns: options.includeScheduledRuns });
}

/** search_messages: with `machine`, across machines (this one searched as scope 'all' searches it). */
export async function searchMessagesAnywhere(
  sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
  query: string, scope: 'current' | 'all' = 'current', limit = 10,
  options: { includeScheduledRuns?: boolean; machine?: string } = {},
): Promise<SearchMessagesResult | CrossMachineResult> {
  if (!options.machine?.trim()) return searchMessages(sessionWorkspaceId, ownerUserId, query, scope, limit, options);
  const trimmed = query.trim();
  if (!trimmed) return { status: 'ok', text: 'Empty query.' };
  const clamped = Math.max(1, Math.min(50, Math.floor(limit) || 10));
  return searchAcrossMachines({ ownerUserId, sessionWorkspaceId }, {
    query: trimmed, limit: clamped, machine: options.machine, includeScheduledRuns: options.includeScheduledRuns,
    local: () => localSearchRows(ownerUserId, trimmed, clamped, options.includeScheduledRuns === true),
  });
}

/** This machine's part of a search across machines: every workspace AI navigation may read. */
export async function localSearchRows(ownerUserId: string | null | undefined, query: string, limit: number, includeScheduledRuns: boolean): Promise<LocalSearch> {
  if (process.env.MICHI_CLOUD === '1' && !ownerUserId) return { error: NO_WORKSPACE_MESSAGE };
  try {
    return {
      rows: await runSearch({
        kind: 'keyword', query, limit, userId: ownerUserId ?? undefined,
        options: { excludeTemporaryChats: true, excludeDeletedWorkspaces: true, excludeNavigationDisabled: true, ...(includeScheduledRuns ? { includeScheduledRuns: true } : {}) },
      }),
    };
  } catch (error) {
    if (error instanceof SearchLimitError) return { error: error.message };
    throw error;
  }
}

/** read_node: a node reference reads there, with the same paging options. */
export async function readNodeAnywhere(
  sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
  nodeId: string, opts?: ReadNodeOpts, readerNodeId?: string | null,
): Promise<ReadNodeResult | CrossMachineResult> {
  const ref = asReference(nodeId);
  if (!ref) return readNode(sessionWorkspaceId, ownerUserId, nodeId, opts, readerNodeId);
  const { refOf: _refOf, ...rest } = opts ?? {};
  return readNodeThere({ ownerUserId, sessionWorkspaceId }, 'read_node', ref, rest as Record<string, unknown>);
}

/** read_node_overview: a node reference reads there. */
export async function readNodeOverviewAnywhere(
  sessionWorkspaceId: string | null, ownerUserId: string | null | undefined,
  nodeId: string, readerNodeId?: string | null,
): Promise<ReadNodeResult | CrossMachineResult> {
  const ref = asReference(nodeId);
  if (!ref) return readNodeOverview(sessionWorkspaceId, ownerUserId, nodeId, readerNodeId);
  return readNodeThere({ ownerUserId, sessionWorkspaceId }, 'read_node_overview', ref);
}

/** A reference argument, for the surfaces that branch on one themselves (the assistant's tools). */
export { asReference as crossMachineReference };
