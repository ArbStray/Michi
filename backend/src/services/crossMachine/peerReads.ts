/**
 * The target side of cross-machine reads (docs/features/cross-machine-collaboration.md, P0):
 * another Michi backend, through its saved connection to this one, reads this machine's
 * workspaces and threads. Each operation is the tool of the same name, run by this machine's
 * own readers with this machine's own rules, as for a conversation with no workspace of its own:
 *
 *  - only workspaces that are live, not a system one (the Michi assistant's) and whose
 *    "Let AI navigate this workspace" is on; the others are neither listed nor searched;
 *  - no temporary chat, in a list, a search or a read (the reader is no conversation here);
 *  - an archived workspace or thread reads as it does here: read-only, as every read is;
 *  - each tool's own checks (globalContext.ts, paneInspection*.ts) still run.
 *
 * Every id an answer carries is written as the caller names it, `remote:<its connection>:<id>`
 * (shared entityAddress), so what it hands its model routes back here. Message text is left as is.
 * Cloud (owner-scoped) backends serve none of this (routes/peer.ts).
 */

import { z } from 'zod';
import {
  PEER_PROTOCOL_VERSION, PEER_READ_OPERATIONS, PEER_WRITE_OPERATIONS, backendEntityId, decodePaneId, isLocalConnectionId, isSystemWorkspaceSettings,
  type PeerCapabilitiesV1, type PeerReadOperation, type PeerReadResponseV1, type PeerSearchRowV1, type PeerWorkspaceV1,
} from 'michi-shared';
import { getDb } from '../db';
import { getAiGlobalContext, listWorkspaces } from '../dbRepository';
import { listThreads, readNode, readNodeOverview, type EntityRefOf, type ReadNodeResult } from '../globalContext';
import { runSearch, SearchLimitError } from '../searchReader';
import { hiddenTemporaryChat } from '../memory/temporaryChat';
import { assistantTargetWorkspace, assistantTargetWorkspaceOfNode } from '../../assistant/identity';
import { inspectPaneTool, readPaneOutputTool, type PaneInspectionToolBinding } from '../../agents/paneInspectionTools';
import { AgentRunsRepository } from '../agentRunsRepository';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { localMachineId, localMachineName } from './machineIdentity';

export function peerCapabilities(): PeerCapabilitiesV1 {
  return {
    protocol: PEER_PROTOCOL_VERSION, machineId: localMachineId(), machineName: localMachineName(),
    operations: [...PEER_READ_OPERATIONS, ...PEER_WRITE_OPERATIONS],
  };
}

/** A caller's connection id is only a label it reads ids back by; it never names anything here. */
const CONNECTION_ID = /^[A-Za-z0-9._~-]{1,120}$/;

export function isCallerConnectionId(value: unknown): value is string {
  return typeof value === 'string' && CONNECTION_ID.test(value) && !isLocalConnectionId(value);
}

const NAVIGATION_OFF = '"Let AI navigate this workspace" is off for that workspace on this machine, so its threads cannot be read from another machine.';

const id = z.string().trim().min(1).max(160);
const schemas = {
  list_workspaces: z.object({}).passthrough(),
  list_threads: z.object({ workspaceId: id, includeScheduledRuns: z.boolean().optional() }),
  search_messages: z.object({
    query: z.string().trim().min(1).max(500),
    workspaceId: id.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    includeScheduledRuns: z.boolean().optional(),
  }),
  read_node: z.object({
    nodeId: id,
    role: z.enum(['user', 'assistant']).optional(),
    from: z.enum(['head', 'tail']).optional(),
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).optional(),
    messageId: id.optional(),
    charOffset: z.number().int().min(0).optional(),
    messageIds: z.boolean().optional(),
  }),
  read_node_overview: z.object({ nodeId: id }),
  inspect_pane: z.object({ paneId: id.optional(), nodeId: id.optional(), runId: id.optional(), executionRef: z.unknown().optional() }),
  read_pane_output: z.object({
    paneId: id.optional(), nodeId: id.optional(), runId: id.optional(), executionRef: z.unknown().optional(),
    selection: z.unknown().optional(), outputId: id.optional(), pageCursor: z.string().max(400).optional(), limitBytes: z.unknown().optional(),
  }),
} satisfies Record<PeerReadOperation, z.ZodType>;

export type Readable = { id: string; name: string; archived_at?: number | null } | PeerReadResponseV1;

/** A workspace this machine lets another read, or why not. */
export function readableWorkspace(workspaceId: string): Readable {
  const workspace = assistantTargetWorkspace(null, workspaceId);
  if (!workspace) return { status: 'not_found', text: `workspace not found: ${workspaceId}` };
  if (!getAiGlobalContext(workspace.id)) return { status: 'refused', text: NAVIGATION_OFF };
  return workspace;
}

/** The readable workspace of a live node that is no temporary chat; a node anywhere else is not found. */
export function readableNodeWorkspace(nodeId: string, ref: string): Readable {
  const workspace = hiddenTemporaryChat(null, nodeId) ? null : assistantTargetWorkspaceOfNode(null, nodeId);
  if (!workspace) return { status: 'not_found', text: `node not found: ${ref}` };
  return readableWorkspace(workspace.id);
}

export const isAnswer = (value: Readable): value is PeerReadResponseV1 => 'status' in value;

function fromRead(result: ReadNodeResult): PeerReadResponseV1 {
  if (result.status === 'ok') return { status: 'ok', text: result.text };
  return { status: result.status === 'not_found' ? 'not_found' : 'refused', text: result.text };
}

/** The node a chat pane read names: nodeId, a node paneId, or a chat turn's executionRef. Null: not a chat pane. */
function paneNode(args: { paneId?: string; nodeId?: string; executionRef?: unknown }): string | null {
  if (args.nodeId) return args.nodeId;
  if (args.paneId) {
    try {
      const target = decodePaneId(args.paneId);
      return target.kind === 'node' ? target.nodeId : null;
    } catch {
      return null;
    }
  }
  const ref = args.executionRef as { kind?: unknown; nodeId?: unknown } | undefined;
  return ref?.kind === 'chat_turn' && typeof ref.nodeId === 'string' ? ref.nodeId : null;
}

function paneBinding(workspaceId: string): PaneInspectionToolBinding {
  return { ownerUserId: null, workspaceId, runOwnerRunId: null, backendConnectionId: 'local', callerNodeId: null };
}

/** A pane tool's answer as is: its error text names its own code (NOT_FOUND: …), which the caller passes on. */
function fromPaneResult(result: { content: Array<{ text: string }>; isError?: boolean }): PeerReadResponseV1 {
  const text = result.content.map((part) => part.text).join('\n');
  return { status: result.isError ? 'refused' : 'ok', text };
}

/**
 * Runs one read for a caller that names this machine by `callerConnectionId`. Arguments carry
 * this machine's own ids (the caller decoded its references); bad ones answer `invalid`.
 */
export async function runPeerRead(callerConnectionId: string, op: PeerReadOperation, rawArgs: unknown): Promise<PeerReadResponseV1> {
  const parsed = schemas[op].safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 'invalid', text: `${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid'}` };
  }
  const refOf: EntityRefOf = (entityId) => backendEntityId(callerConnectionId, entityId);
  switch (op) {
    case 'list_workspaces': {
      const counts = new Map<string, number>();
      const rows = getDb().prepare('SELECT workspace_id, COUNT(*) AS open FROM trees WHERE archived_at IS NULL GROUP BY workspace_id')
        .all() as Array<{ workspace_id: string; open: number }>;
      for (const row of rows) counts.set(row.workspace_id, Number(row.open));
      const workspaces: PeerWorkspaceV1[] = listWorkspaces()
        .filter((ws) => ws.deleted_at == null && !isSystemWorkspaceSettings(ws.settings) && getAiGlobalContext(ws.id))
        .map((ws) => ({ id: refOf(ws.id), name: ws.name, archived: ws.archived_at != null, threads: counts.get(ws.id) ?? 0 }));
      return { status: 'ok', workspaces };
    }
    case 'list_threads': {
      const args = parsed.data as z.infer<typeof schemas.list_threads>;
      const workspace = readableWorkspace(args.workspaceId);
      if (isAnswer(workspace)) return workspace;
      // No current conversation: every temporary chat is left out (buildTopology).
      const result = listThreads(workspace.id, null, workspace.id, undefined, { includeScheduledRuns: args.includeScheduledRuns === true, refOf });
      return { status: result.status === 'ok' ? 'ok' : 'refused', text: result.text };
    }
    case 'search_messages': {
      const args = parsed.data as z.infer<typeof schemas.search_messages>;
      let workspaceId: string | undefined;
      if (args.workspaceId) {
        const workspace = readableWorkspace(args.workspaceId);
        if (isAnswer(workspace)) return workspace;
        workspaceId = workspace.id;
      }
      try {
        // Across workspaces the search itself leaves out system, deleted and navigation-off ones.
        const results = await runSearch({
          kind: 'keyword', query: args.query, workspaceId, limit: args.limit ?? 10,
          options: {
            excludeTemporaryChats: true, excludeDeletedWorkspaces: true, excludeNavigationDisabled: true,
            ...(args.includeScheduledRuns ? { includeScheduledRuns: true } : {}),
          },
        });
        const rows: PeerSearchRowV1[] = results.map((row) => ({
          workspaceId: refOf(row.workspace_id), workspaceName: row.workspace_name,
          nodeId: refOf(row.node_id), nodeTitle: row.node_title, messageId: row.id, role: row.role, snippet: row.snippet,
        }));
        return { status: 'ok', rows };
      } catch (error) {
        if (!(error instanceof SearchLimitError)) throw error;
        return { status: error.code === 'search_too_broad' ? 'too_broad' : 'busy', text: error.message };
      }
    }
    case 'read_node': {
      const { nodeId, messageIds, ...opts } = parsed.data as z.infer<typeof schemas.read_node>;
      const workspace = readableNodeWorkspace(nodeId, refOf(nodeId));
      if (isAnswer(workspace)) return workspace;
      return fromRead(readNode(workspace.id, null, nodeId, { ...opts, ...(messageIds ? { messageIds: true } : {}), refOf }, null));
    }
    case 'read_node_overview': {
      const { nodeId } = parsed.data as z.infer<typeof schemas.read_node_overview>;
      const workspace = readableNodeWorkspace(nodeId, refOf(nodeId));
      if (isAnswer(workspace)) return workspace;
      return fromRead(readNodeOverview(workspace.id, null, nodeId, null, refOf));
    }
    case 'inspect_pane':
    case 'read_pane_output': {
      const args = parsed.data as z.infer<typeof schemas.read_pane_output>;
      const nodeId = paneNode(args);
      let runId = args.runId;
      if (!runId && args.paneId) { try { const pane = decodePaneId(args.paneId); if (pane.kind === 'agent_run') runId = pane.runId; } catch { /* Validated by the pane tool. */ } }
      const execution = args.executionRef as { kind?: string; runId?: string } | undefined;
      if (!runId && execution?.kind === 'agent_run') runId = execution.runId;
      const run = runId ? new AgentRunsRepository().getRun(LOCAL_AGENT_OWNER_ID, runId) : null;
      if (!nodeId && !run) return { status: 'not_found', text: 'Thread or Agent Run not found on this machine.' };
      const workspace = nodeId ? readableNodeWorkspace(nodeId, refOf(nodeId)) : run!.parentNodeId
        ? readableNodeWorkspace(run!.parentNodeId, refOf(run!.parentNodeId)) : readableWorkspace(run!.workspaceId);
      if (isAnswer(workspace)) return workspace;
      const binding = paneBinding(workspace.id);
      if (op === 'inspect_pane') {
        return fromPaneResult(inspectPaneTool(binding, { paneId: args.paneId, nodeId: args.nodeId, runId: args.runId, executionRef: args.executionRef }, refOf));
      }
      return fromPaneResult(readPaneOutputTool(binding, {
        paneId: args.paneId, nodeId: args.nodeId, runId: args.runId, executionRef: args.executionRef, selection: args.selection,
        outputId: args.outputId, pageCursor: args.pageCursor, limitBytes: args.limitBytes,
      }, refOf));
    }
  }
}
