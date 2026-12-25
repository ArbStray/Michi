/**
 * Permission and approval for a Claude session's tool calls: the
 * PreToolUse hook's verdict (enforceSdkPolicy), canUseTool's
 * (authorizeSdkTool, makeOnApprove), the Run broker's and the host's own
 * approvals, plan review (ExitPlanMode), native AskUserQuestion, and the
 * tool profile's allow-list.
 */
import { chatApprovalOptions, forcedApprovalOptions, permissionRequestEvent } from '../../core/approvals';
import { botProfile, isSelfSchedulingTool } from '../../core/botProfile';
import { nextInteractionRequestId } from '../../core/pendingInteractions';
import { isRunExternalTool } from '../../contract/tools';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { restrictedToolApproval } from './claudeRestrictedProfile';
import { STRUCTURED_OUTPUT_TOOL, type ClaudePreToolUseVerdict } from './claudeSdkTransport';
import { michiMcpToolName } from './claudeMcpConfig';
import { CLAUDE_SDK_TOOL_NAMES, canonicalClaudeToolName } from './claudeToolNames';
import { CLAUDE_SUBAGENT_TOOLS } from './claudeSubagentTracker';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { makeOnAskUser, type AskUserQuestions } from './claudeUserInput';

type GateCore = Pick<ClaudeSessionCore, 'host' | 'options' | 'approvals' | 'pendingPermissions' | 'subagentRedirects' | 'declinedToolUses' | 'workflowTap'
  | 'owner' | 'ownerUserId' | 'workspaceId' | 'nodeId' | 'toolProfile' | 'permissionBroker' | 'outputSchema' | 'state' | 'turnAbort'
  | 'turn' | 'turnPermissionMode' | 'queue' | 'pendingUserInputs' | 'assistantInitVerified' | 'ensureSelfTurnController'
  | 'respondToPermission' | 'skipUserInput' | 'assistantSdkVerdict' | 'makeOnApprove' | 'isQuickAnswerTurn'>;

const ASSISTANT_TOOL_DENIAL = 'The Michi assistant does not edit files, run commands or use other tools';
const ASSISTANT_UNVERIFIED = 'The Michi assistant\'s tools are unavailable: Claude Code has not reported a safe setup for this session';
// The PreToolUse hook's reason when the host requires its own approval (ClaudeAdapterOptions.requireHostApproval).
const HOST_APPROVAL_REQUIRED = 'This tool call needs the user\'s approval in this turn';
// Recent Agent/Task calls whose redirect decision is kept (ClaudeSession.subagentRedirects).
const SUBAGENT_REDIRECTS_LIMIT = 64;
// Recent calls whose approval was turned down (ClaudeSession.declinedToolUses).
const DECLINED_TOOL_USES_LIMIT = 64;

/**
 * The approval turned this call down (the user's Deny, the policy's deny):
 * the CLI reports its result as an error, and the translator's
 * ToolCallEvents ends it declined, as Codex and ACP agents do.
 */
function declineToolUse<T>(s: GateCore, toolUseId: string, denial: T): T {
  if (toolUseId) {
    s.declinedToolUses.add(toolUseId);
    if (s.declinedToolUses.size > DECLINED_TOOL_USES_LIMIT) s.declinedToolUses.delete(s.declinedToolUses.values().next().value as string);
  }
  return denial;
}

// Reviewing a plan (ExitPlanMode) is the user's decision in every approval
// mode: no policy, grant or session trust answers it.
const PLAN_REVIEW_OPTIONS = [
  { optionId: 'reject_once', name: 'Keep planning', kind: 'reject_once' as const },
  { optionId: 'allow_once', name: 'Approve plan', kind: 'allow_once' as const },
];
const PLAN_REJECTED = 'The user did not approve the plan. Stay in plan mode and wait for their feedback before continuing.';

/** Whether the assistant's tools may run now (see assistantInitVerified). */
export function assistantToolsAvailable(s: GateCore): boolean {
  return s.assistantInitVerified && s.state !== 'crashed' && s.state !== 'disposed';
}

/**
 * The Michi assistant's verdict on an SDK tool call, ahead of every other
 * policy and taken on the name as Claude reports it: nothing runs until the
 * process has passed its init check, nor once it has failed; then only the
 * assistant's own Michi tools run (mcp____michi_internal____<tool>), and
 * they enforce their own scope and optional approvals
 * or leave receipts. Built-in tools, other MCP servers' tools and Michi
 * tools outside the list are denied. Undefined for every other session.
 */
export function assistantSdkVerdict(s: GateCore, name: string, input: Record<string, unknown>, signal: AbortSignal): PermissionResult | undefined {
  if (!s.host.profile.isRestricted(s.toolProfile) || s.host.profile.isMaintenance?.(s.toolProfile)) return undefined;
  if (!assistantToolsAvailable(s)) return { behavior: 'deny', message: ASSISTANT_UNVERIFIED };
  if (signal.aborted || s.turnAbort?.signal.aborted) return { behavior: 'deny', message: 'Turn cancelled' };
  return restrictedToolApproval(s.options, michiMcpToolName(name), s.toolProfile) === 'allow'
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: ASSISTANT_TOOL_DENIAL };
}

/** A maintenance turn has no native tools and may call only its dedicated MCP catalog. */
export function maintenanceSdkVerdict(s: GateCore, name: string, input: Record<string, unknown>, signal: AbortSignal): PermissionResult | undefined {
  if (!s.host.profile.isMaintenance?.(s.toolProfile)) return undefined;
  if (!assistantToolsAvailable(s)) return { behavior: 'deny', message: 'Maintenance tools are unavailable until Claude reports a verified restricted setup.' };
  if (signal.aborted || s.turnAbort?.signal.aborted) return { behavior: 'deny', message: 'Turn cancelled' };
  const toolName = michiMcpToolName(name);
  return toolName && isToolAllowed(s, toolName)
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: 'This Claude session may run only dedicated maintenance tools.' };
}

/**
 * Whether the host wants this call of an unrestricted session answered by
 * canUseTool, whatever the CLI's own settings and mode would decide
 * (ClaudeAdapterOptions.requireHostApproval). A callback that throws asks:
 * the approval policy then decides.
 */
export function hostRequiresApproval(s: GateCore, name: string, input: Record<string, unknown>): boolean {
  const check = s.options.requireHostApproval;
  if (!check) return false;
  try {
    return check({ owner: s.owner, ownerUserId: s.ownerUserId, toolName: name, hostToolName: michiMcpToolName(name), input }) === true;
  } catch (error) {
    s.host.observability.log('warn', 'chat', 'claude host approval check failed; the call asks', {
      nodeId: s.nodeId, toolName: name, error: error instanceof Error ? error.message : String(error),
    });
    return true;
  }
}

/**
 * The host's reason when it redirects this call of Claude's own subagent
 * tool (PermissionPolicyPort.nativeSubagentPolicy), else null. The
 * PreToolUse hook and the roster share one decision per call, whichever
 * sees it first, so a redirected call gets no roster entry to fail. A
 * policy that throws redirects nothing: the call keeps the permission flow.
 */
export function nativeSubagentRedirect(s: GateCore, toolUseId: string, toolName: string): string | null {
  const permissions = s.host.permissions;
  if (!permissions.nativeSubagentPolicy || !CLAUDE_SUBAGENT_TOOLS.has(toolName)) return null;
  const decided = s.subagentRedirects.get(toolUseId);
  if (decided !== undefined) return decided;
  let message: string | null = null;
  try {
    const policy = permissions.nativeSubagentPolicy(s.owner, s.ownerUserId);
    if (policy.mode === 'redirect') message = policy.message;
  } catch (error) {
    s.host.observability.log('warn', 'chat', 'claude native subagent policy failed; the call is not redirected', {
      nodeId: s.nodeId, toolName, error: error instanceof Error ? error.message : String(error),
    });
  }
  s.subagentRedirects.set(toolUseId, message);
  if (s.subagentRedirects.size > SUBAGENT_REDIRECTS_LIMIT) s.subagentRedirects.delete(s.subagentRedirects.keys().next().value as string);
  return message;
}

/** Apply mandatory Run restrictions before native auto-approval. Ordinary
 * chat policy still handles native permission requests through canUseTool;
 * a call the host requires approval for asks it even where the user's
 * settings or the mode would approve it. */
export async function enforceSdkPolicy(s: GateCore, name: string, input: Record<string, unknown>, id: string, signal: AbortSignal): Promise<ClaudePreToolUseVerdict | undefined> {
  if (s.isQuickAnswerTurn?.()) return { behavior: 'deny', message: 'Quick answers do not use tools' };
  const assistant = s.assistantSdkVerdict(name, input, signal);
  if (assistant) return assistant;
  const maintenance = maintenanceSdkVerdict(s, name, input, signal);
  if (maintenance) return maintenance;
  const toolName = name.replace(/^mcp____michi_internal____/, '');
  if (signal.aborted || s.turnAbort?.signal.aborted) return { behavior: 'deny', message: 'Turn cancelled' };
  // The CLI's own tool of outputFormat: how the turn hands back its structured output.
  if (toolName === STRUCTURED_OUTPUT_TOOL && s.outputSchema) return { behavior: 'allow', updatedInput: input };
  if (!isToolAllowed(s, toolName)) return { behavior: 'deny', message: 'tool is not enabled for this Agent Run' };
  const redirect = nativeSubagentRedirect(s, id, toolName);
  if (redirect !== null) return { behavior: 'deny', message: redirect };
  if (toolName === 'ToolSearch' && s.toolProfile && !s.host.profile.isMaintenance?.(s.toolProfile)) return { behavior: 'allow', updatedInput: input };
  if (s.permissionBroker) return authorizeSdkTool(s, name, input, id, signal);
  if (hostRequiresApproval(s, name, input)) return { behavior: 'ask', message: HOST_APPROVAL_REQUIRED };
  return undefined;
}

export async function authorizeSdkTool(s: GateCore, toolName: string, input: Record<string, unknown>, toolUseId: string, signal: AbortSignal): Promise<PermissionResult> {
  if (s.isQuickAnswerTurn?.()) return { behavior: 'deny', message: 'Quick answers do not use tools' };
  const assistant = s.assistantSdkVerdict(toolName, input, signal);
  if (assistant) return assistant;
  const maintenance = maintenanceSdkVerdict(s, toolName, input, signal);
  if (maintenance) return maintenance;
  // The host's policy is told the name was its own server's, since it sees it without the prefix.
  const hostTool = michiMcpToolName(toolName) !== null;
  toolName = toolName.replace(/^mcp____michi_internal____/, '');
  if (signal.aborted || s.turnAbort?.signal.aborted) return { behavior: 'deny', message: 'Turn cancelled' };
  if (toolName === STRUCTURED_OUTPUT_TOOL && s.outputSchema) return { behavior: 'allow', updatedInput: input };
  if (!isToolAllowed(s, toolName)) return { behavior: 'deny', message: 'tool is not enabled for this Agent Run' };
  // Fresh MCP discovery and the Run broker gate these at host dispatch.
  if (hostTool && s.permissionBroker && isRunExternalTool(toolName)) return { behavior: 'allow', updatedInput: input };
  // Native AskUserQuestion uses the same durable interaction UI as ask_user.
  if (toolName === 'AskUserQuestion') {
    // A question asked while idle opens a self-turn. A tool approval decides
    // that itself (makeOnApprove): while a workflow runs, the run carries it.
    s.ensureSelfTurnController();
    const questionTurn = s.turnAbort;
    // A native question is still subject to the Run's mandatory host policy.
    // Do not let the interaction shortcut bypass an explicit broker denial.
    if (s.permissionBroker) {
      const permission = await s.makeOnApprove()({ toolName, input, toolUseId }, signal);
      if (permission.behavior === 'deny') return permission;
    }
    if (!Array.isArray(input.questions)) return { behavior: 'deny', message: 'Invalid user questions' };
    // Claude's own tool asks choices only: a field it was sent is not drawn.
    const questions = (input.questions as AskUserQuestions)
      .map((question) => (question && typeof question === 'object' && 'field' in question ? { ...question, field: undefined } : question));
    const answers = await makeOnAskUser(s)(questions, signal);
    return answers && !signal.aborted && !questionTurn?.signal.aborted && s.turnAbort === questionTurn
      ? { behavior: 'allow', updatedInput: { ...input, answers } } : { behavior: 'deny', message: 'User input cancelled' };
  }
  const result = await s.makeOnApprove()({ toolName, input, toolUseId, ...(hostTool ? { hostTool } : {}) }, signal);
  return result.behavior === 'allow' ? { behavior: 'allow', updatedInput: (result.updatedInput ?? input) as Record<string, unknown> } : result;
}

export async function askRunHostPermission(s: GateCore, tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> {
  if (s.isQuickAnswerTurn?.()) return false;
  const turn = s.turnAbort;
  if (!turn || turn.signal.aborted || signal?.aborted) return false;
  const requestId = nextInteractionRequestId();
  // A tool of Michi's MCP server, asked at host dispatch: MCP names no tool call.
  s.queue.push(permissionRequestEvent({ requestId, toolName: canonicalClaudeToolName(tool), input,
    options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }] }));
  const answer = await awaitPermission(s, requestId, tool, signal);
  return turn === s.turnAbort && !turn.signal.aborted && answer === 'allow_once';
}

export function makeOnApprove(s: GateCore) {
  // hostTool: toolName is a tool of Michi's MCP server, its prefix removed (authorizeSdkTool).
  return async (params: { toolName: string; input: unknown; toolUseId: string; hostTool?: boolean }, signal?: AbortSignal): Promise<
    { behavior: 'allow'; updatedInput?: unknown } | { behavior: 'deny'; message: string }
  > => {
    if (s.isQuickAnswerTurn?.() && params.toolName !== STRUCTURED_OUTPUT_TOOL) return { behavior: 'deny', message: 'Quick answers do not use tools' };
    // No chat turn is running or claimed: the asker is background work.
    // While workflows run, they carry its chat approval (below) instead of
    // a self-turn, so it gets a self-turn identity only if asked in the chat.
    const viaWorkflowPossible = !s.turnAbort && s.turn?.owner !== 'self'
      && !s.permissionBroker && !s.host.profile.isRestricted(s.toolProfile) && s.workflowTap.hasOpenRuns();
    // The self-turn identity is created only when a request is queued in the
    // chat: one answered by policy must not leave an idle controller behind,
    // which would send later workflow approvals to the chat.
    let permissionTurn = viaWorkflowPossible ? null : s.turnAbort;
    const isActive = () => !signal?.aborted && !permissionTurn?.signal.aborted
      && s.turnAbort === permissionTurn && s.state !== 'disposed' && s.state !== 'crashed';
    if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
    if (s.host.profile.isRestricted(s.toolProfile) && !s.host.profile.isMaintenance?.(s.toolProfile)) {
      // Only the assistant's own Michi tools, which enforce their own approvals.
      return restrictedToolApproval(s.options, michiMcpToolName(params.toolName), s.toolProfile) === 'allow'
        ? { behavior: 'allow', updatedInput: params.input }
        : { behavior: 'deny', message: ASSISTANT_TOOL_DENIAL };
    }
    const maintenance = maintenanceSdkVerdict(s, params.toolName, params.input as Record<string, unknown>, signal ?? new AbortController().signal);
    if (maintenance) return maintenance;
    if (!isToolAllowed(s, params.toolName)) {
      return { behavior: 'deny', message: 'tool is not enabled for this Agent Run' };
    }
    if (s.permissionBroker) {
      const decision = await s.permissionBroker.requestPermission({
        owner: s.owner,
        ownerUserId: s.ownerUserId,
        workspaceId: s.workspaceId,
        toolName: canonicalClaudeToolName(params.toolName),
        input: params.input,
        toolCallId: params.toolUseId,
      });
      if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
      if (decision === 'deny') return declineToolUse(s, params.toolUseId, { behavior: 'deny', message: 'denied by Run permission policy' });
      if (decision !== 'ask') return { behavior: 'allow', updatedInput: params.input };
      // Ask uses the same runtime-native request queue as chat permissions,
      // but the resulting event is projected into a durable Run interaction.
      if (!permissionTurn) permissionTurn = s.ensureSelfTurnController();
      if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
      const requestId = nextInteractionRequestId();
      s.queue.push(permissionRequestEvent({
        requestId,
        toolCallId: params.toolUseId,
        toolName: canonicalClaudeToolName(params.toolName),
        input: params.input,
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
        ],
        source: 'claude_prompt_tool',
      }));
      const answer = await awaitPermission(s, requestId, params.toolName, signal);
      if (!isActive()) return { behavior: 'deny', message: 'denied by Run permission policy' };
      return answer?.startsWith('allow')
        ? { behavior: 'allow', updatedInput: params.input }
        : declineToolUse(s, params.toolUseId, { behavior: 'deny', message: 'denied by Run permission policy' });
    }
    // The user reviews a plan in every approval mode (Ask, Trust, YOLO):
    // no policy, grant, session trust or workflow answers ExitPlanMode.
    // The CLI hands it to canUseTool even under bypassPermissions.
    if (params.toolName === 'ExitPlanMode') {
      if (!permissionTurn) permissionTurn = s.ensureSelfTurnController();
      if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
      const requestId = nextInteractionRequestId();
      s.queue.push(permissionRequestEvent({
        requestId,
        toolCallId: params.toolUseId,
        review: 'plan',
        input: params.input,
        options: PLAN_REVIEW_OPTIONS.map((option) => ({ ...option })),
        source: 'claude_prompt_tool',
      }));
      const answer = await awaitPermission(s, requestId, params.toolName, signal);
      if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
      return answer?.startsWith('allow') ? { behavior: 'allow', updatedInput: params.input } : { behavior: 'deny', message: PLAN_REJECTED };
    }

    // A turn decides under the mode it started with. Background work asking
    // between turns (a workflow agent) follows the chat's current mode, so
    // moving the chat to Ask holds a running workflow's next tool call.
    const call = { input: params.input };
    const policy = s.approvals.policy(s.owner, s.ownerUserId, params.toolName, true,
      s.turn ? s.turnPermissionMode : undefined, params.hostTool === true, call);
    if (policy === 'allow') return { behavior: 'allow', updatedInput: params.input };
    if (policy === 'deny') return declineToolUse(s, params.toolUseId, { behavior: 'deny', message: 'policy denied' });

    // 'ask': push permission_request, await user decision. A forced ask (the
    // host's consequence rules) approves this one call only.
    const forced = s.approvals.forcedAsk(s.owner, s.ownerUserId, params.toolName, true, params.hostTool === true, call);
    const options = forced ? forcedApprovalOptions() : chatApprovalOptions(params.toolName);
    const request = (requestId: number) => permissionRequestEvent({
      requestId, toolCallId: params.toolUseId, toolName: canonicalClaudeToolName(params.toolName), input: params.input,
      options, source: 'claude_prompt_tool', ...(forced ? { reason: forced.reason } : {}),
    });
    // The card's words, also for a workflow that carries the request.
    const { title, detail } = request(0);

    // Queuing a background asker's request would open a self-turn that
    // holds the chat until the workflow ends, so the running workflows
    // carry it instead.
    const viaWorkflow = viaWorkflowPossible
      ? s.workflowTap.requestApproval({ title, ...(detail ? { detail } : {}), options, toolName: params.toolName }, s.options.limits.approveTimeoutMs)
      : null;
    let result: string | null = null;
    let askInChat = !viaWorkflow;
    if (viaWorkflow) {
      const outcome = await viaWorkflow;
      if (signal?.aborted || s.state === 'disposed' || s.state === 'crashed') {
        return { behavior: 'deny', message: 'permission request is no longer active' };
      }
      if (outcome.kind === 'answered') result = outcome.optionId;
      // Every workflow showing it completed while the asker still waits:
      // it was not a workflow agent, so ask in the chat.
      else if (outcome.kind === 'unhosted') askInChat = true;
      // Nobody answered (timeout, a stopped run, the CLI went away).
      else return { behavior: 'deny', message: 'permission request is no longer active' };
    }
    if (askInChat) {
      // The request may be the first frame of a self-turn (see ensureSelfTurnController).
      if (!permissionTurn) permissionTurn = s.ensureSelfTurnController();
      if (!isActive()) return { behavior: 'deny', message: 'permission request is no longer active' };
      const requestId = nextInteractionRequestId();
      s.queue.push(request(requestId));
      result = await awaitPermission(s, requestId, params.toolName, signal, forced !== null);
      if (!isActive()) {
        return { behavior: 'deny', message: 'permission request is no longer active' };
      }
    }

    if (s.approvals.accept(result, s.owner, params.toolName, s.ownerUserId)) {
      for (const [id, request] of s.pendingPermissions) {
        // A grant never answers a plan review.
        if (request.toolName === 'ExitPlanMode') continue;
        if (s.approvals.covers(result, params.toolName, request.toolName, request.forced === true)) s.respondToPermission(id, 'allow_once');
      }
      s.workflowTap.answerCovered((toolName) => s.approvals.covers(result, params.toolName, toolName), 'allow_once');
      return { behavior: 'allow', updatedInput: params.input };
    }
    return declineToolUse(s, params.toolUseId, { behavior: 'deny', message: 'denied by user' });
  };
}

export function sdkBuiltinTools(s: GateCore): string[] | undefined {
  if (s.host.profile.isMaintenance?.(s.toolProfile)) return [];
  const allowed = s.toolProfile?.allowedToolNames;
  if (!allowed) return undefined;
  const native = new Set(['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
    'Agent', 'Task', 'TaskOutput', 'TaskStop', 'WebSearch', 'WebFetch', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'TodoWrite']);
  return [...new Set(['ToolSearch', ...allowed.flatMap(name => CLAUDE_SDK_TOOL_NAMES.get(name) ?? (native.has(name) ? [name] : []))])];
}

export function isToolAllowed(s: GateCore, toolName: string): boolean {
  if (botProfile(s.toolProfile) && isSelfSchedulingTool(toolName)) return false;
  const allowed = s.toolProfile?.allowedToolNames;
  if (!allowed) return true;
  toolName = toolName.replace(/^mcp____michi_internal____/, '');
  // ToolSearch only discovers the permitted MCP server's schemas; actual
  // execution still passes the profile check and broker.
  // The assistant has no built-in tools at all, ToolSearch included.
  if (toolName === 'ToolSearch') return !s.host.profile.isRestricted(s.toolProfile);
  const canonical = canonicalClaudeToolName(toolName);
  return allowed.includes(toolName) || allowed.includes(canonical)
    || allowed.some(name => CLAUDE_SDK_TOOL_NAMES.get(name)?.includes(toolName));
}

export function awaitPermission(s: GateCore, requestId: number, toolName?: string, signal?: AbortSignal, forced = false): Promise<string | null> {
  const queue = s.queue;
  return s.pendingPermissions.register(requestId, {
    toolName, signal, forced, timeoutMs: s.options.limits.approveTimeoutMs,
    onTimeout: () => queue.push({ kind: 'permission_resolved', requestId }),
  });
}
