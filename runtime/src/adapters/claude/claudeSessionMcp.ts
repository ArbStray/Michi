/**
 * A Claude session's MCP slot on the host's server (Michi's tools): the one
 * each process gets, its binding to the session's identity, the Agent Run
 * tools it carries and the bridge's business effects it offers.
 */
import type { McpSlotCallbacks } from '../../contract/mcp';
import { ownerMode } from '../../contract/host';
import {
  AGENT_RUN_TOOL_NAMES, resolveAgentRunToolsForSession, type AgentRunToolName, type RunWorkerToolProfile,
} from '../../contract/tools';
import { resolveSubmitCallback } from '../../core/runMcpSlot';
import { abortable, withDeadline } from '../../core/runtimeLifecycle';
import { resolveShowImage, shownImage } from '../../core/showImage';
import { hostEventSink } from '../../core/hostEventSink';
import { isHeadlessOwner } from './claudeOwner';
import { buildClaudeMcpConfig, CLAUDE_UP_FRONT_TOOL_META, MICHI_INTERNAL_MCP_NAME } from './claudeMcpConfig';
import { SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { assistantToolsAvailable, isToolAllowed } from './claudeToolGate';
import { makeOnAskUser } from './claudeUserInput';

type McpCore = ClaudeSessionCore;

/** Rebinds the live slot to this session's identity; every field is set, so undefined clears an optional one. */
export function syncMcpSlotBinding(s: McpCore): void {
  if (!s.slotId || !s.mcpRegistry.get(s.slotId)) return;
  const agentRuns = resolveAgentRunTools(s);
  const available = !!agentRuns && agentRuns.isAvailable?.() !== false;
  s.agentRunCatalogRefresh = available !== s.agentRunCatalogAvailable;
  s.mcpRegistry.rebind(s.slotId, {
    owner: s.owner,
    exposedToolNames: s.toolProfile?.allowedToolNames ? new Set(s.toolProfile.allowedToolNames) : undefined,
    parentChatId: s.id,
    nodeId: ownerMode(s.owner) === 'interactive' ? s.nodeId : null,
    workspaceId: s.workspaceId,
    ownerUserId: s.ownerUserId,
    agentRuns,
    agentRunToolNames: allowedAgentRunToolNames(s),
    runPermissionBroker: s.permissionBroker,
    askRunPermission: s.askRunHostPermission,
    onSubmitAgentResult: submitAgentResultCallback(s),
  });
}

export function initialAgentRunTools(s: McpCore) {
  const tools = resolveAgentRunTools(s);
  s.agentRunCatalogAvailable = !!tools && tools.isAvailable?.() !== false;
  s.agentRunCatalogRefresh = false;
  return tools;
}

export async function refreshAgentRunTools(s: McpCore, signal: AbortSignal): Promise<void> {
  if (!s.bridge.agentRuns && !s.bridge.agentRunToolsForSession) return;
  const enabled = s.bridge.agentRunToolsEnabled?.();
  if (!s.agentRunCatalogRefresh && (enabled === undefined || enabled === s.agentRunCatalogAvailable)) return;
  syncMcpSlotBinding(s);
  if (!s.agentRunCatalogRefresh || !s.transport) return;
  const tools = s.slotId ? s.mcpRegistry.get(s.slotId)?.agentRuns : undefined;
  const available = !!tools && tools.isAvailable?.() !== false;
  await abortable(withDeadline(s.transport.query.reconnectMcpServer(MICHI_INTERNAL_MCP_NAME),
    SDK_CONTROL_TIMEOUT_MS, 'Claude did not refresh its Agent Run tools'), signal);
  s.agentRunCatalogAvailable = available;
  s.agentRunCatalogRefresh = false;
}

export function resolveAgentRunTools(s: McpCore) {
  return resolveAgentRunToolsForSession(s.bridge, {
    runtimeId: s.runtimeId,
    sessionId: s.id,
    owner: s.owner,
    ownerUserId: s.ownerUserId,
    workspaceId: s.workspaceId,
    nodeId: ownerMode(s.owner) === 'interactive' ? s.nodeId : null,
  }) ?? undefined;
}

/**
 * An Agent Run's submit_agent_result, bound to its attempt's collector.
 * Only a Run session gets one, and its owner never changes (a warm chat
 * process is the only session rebound, and never to a Run profile).
 */
export function submitAgentResultCallback(s: McpCore): ((payload: unknown) => ReturnType<RunWorkerToolProfile['runWorkerTools']['submitAgentResult']>) | undefined {
  if (!isHeadlessOwner(s.owner) || !s.toolProfile) return undefined;
  return resolveSubmitCallback(s.owner, s.toolProfile);
}

export function allowedAgentRunToolNames(s: McpCore): AgentRunToolName[] {
  return AGENT_RUN_TOOL_NAMES.filter((name) => isToolAllowed(s, name));
}

/** The assistant's slot also carries its allow-list, should the slot's database lookup ever miss. */
export function assistantSlotExposure(s: McpCore): Pick<McpSlotCallbacks, 'restricted' | 'maintenance' | 'exposedToolNames' | 'isServing' | 'getActiveMaintenanceExecutionContext'> {
  if (!s.host.profile.isRestricted(s.toolProfile)) return {};
  const allowed = s.toolProfile?.allowedToolNames;
  return {
    restricted: true,
    ...(s.host.profile.isMaintenance?.(s.toolProfile) ? { maintenance: true as const } : {}),
    ...(allowed ? { exposedToolNames: new Set(allowed) } : {}),
    ...(s.host.profile.isMaintenance?.(s.toolProfile) ? { getActiveMaintenanceExecutionContext: () => s.getActiveMaintenanceExecutionContext() } : {}),
    // Checked on every call, so a failed process stops being served at
    // once, not when its child has exited and the slot is disposed.
    isServing: () => assistantToolsAvailable(s),
  };
}

export function createProcessMcpSlot(s: McpCore): string {
  const slot = s.mcpRegistry.create(s.id, s.cwd, s.ownerUserId ?? null, {
    owner: s.owner,
    getActivePageTurnAttribution: () => s.getActivePageTurnAttribution(),
    exposedToolNames: s.toolProfile?.allowedToolNames ? new Set(s.toolProfile.allowedToolNames) : undefined,
    // The host's tools report their effect (branches, artifacts, images) here.
    sink: hostEventSink((event) => s.queue.push(event)),
    ...bridgeSlotCallbacks(s),
    onShowImage: (inputPath) => {
      if (!isToolAllowed(s, 'show_image')) return { error: 'show_image is not enabled for this session' };
      const r = resolveShowImage(s.cwd, inputPath);
      if (!r.ok) return { error: r.error };
      return shownImage(r);
    },
    onAskUser: makeOnAskUser(s),
    agentRuns: initialAgentRunTools(s),
    agentRunToolNames: allowedAgentRunToolNames(s),
    runPermissionBroker: s.permissionBroker,
    askRunPermission: s.askRunHostPermission,
    onSubmitAgentResult: submitAgentResultCallback(s),
    ...assistantSlotExposure(s),
    // Tools the host marks loadUpFront (Michi's memory tools) skip Claude Code's tool search: the model sees their descriptions.
    upFrontToolMeta: CLAUDE_UP_FRONT_TOOL_META,
  }, {
    nodeId: ownerMode(s.owner) === 'interactive' ? s.nodeId : null,
    workspaceId: s.workspaceId,
  });
  s.slotId = slot.slotId;

  return buildClaudeMcpConfig(s.mcpRegistry.endpoint(slot.slotId), {
    // The assistant has no ToolSearch to load deferred tools: its Michi tools load up front.
    alwaysLoad: ownerMode(s.owner) === 'headless' || s.host.profile.isRestricted(s.toolProfile),
  });
}

/**
 * The slot callbacks of the bridge's business effects, one for each method
 * the bridge has: a tool whose effect the bridge lacks is not offered.
 */
export function bridgeSlotCallbacks(s: McpCore): Pick<McpSlotCallbacks, 'onSpawnBranches' | 'onSaveArtifact' | 'onUpdateArtifact'> {
  return {
    ...(s.bridge.spawnBranches ? {
      onSpawnBranches: async (topics: Array<{ title: string; prompt: string }>) => {
        if (!isToolAllowed(s, 'spawn_branches')) return topics.map(({ title }) => ({ title, error: {
          code: 'NOT_ALLOWED' as const, message: 'spawn_branches is disabled in this session. Fix: use a session with spawn_branches enabled',
        } }));
        return s.bridge.spawnBranches!({
          parentChatId: s.id,
          cwd: s.cwd,
          enableFollowUps: s.enableFollowUps,
          ownerUserId: s.ownerUserId,
          topics,
        });
      },
    } : {}),
    ...(s.bridge.saveContext ? {
      onSaveArtifact: (name: string, body: string | undefined, path?: string) => {
        if (!isToolAllowed(s, 'save_artifact')) return { error: { code: 'NOT_ALLOWED' as const,
          message: `save_artifact for @${name} is disabled in this session. Fix: use a session with save_artifact enabled` } };
        return s.bridge.saveContext!({ cwd: s.cwd, chatId: s.id, ownerUserId: s.ownerUserId, name, body, path });
      },
    } : {}),
    ...(s.bridge.updateContext ? {
      onUpdateArtifact: (name: string, body: string) => {
        if (!isToolAllowed(s, 'update_artifact')) return { error: { code: 'NOT_ALLOWED' as const,
          message: `update_artifact for @${name} is disabled in this session. Fix: use a session with update_artifact enabled` } };
        return s.bridge.updateContext!({ cwd: s.cwd, chatId: s.id, ownerUserId: s.ownerUserId, name, body });
      },
    } : {}),
  };
}

export async function disposeSlot(s: McpCore): Promise<void> {
  if (!s.slotId) return;
  const slotId = s.slotId;
  await withDeadline(s.mcpRegistry.dispose(slotId), s.options.limits.disposeTermTimeoutMs,
    'Claude tool connection cleanup timed out. Original session retained; please retry.');
  if (s.slotId === slotId) s.slotId = null;
}
