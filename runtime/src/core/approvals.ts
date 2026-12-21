import type { ChatPermissionMode, PermissionOption } from 'michi-shared';
import { ownerMode, type RuntimeSessionOwner } from '../contract/types';
import type { NormalizedEvent } from '../contract/events';
import type { ForcedPermissionAsk, HostPermissionDecision, HostTurnGuard, PermissionCallDetail, PermissionPolicyPort } from '../contract/host';
import { firstString, permissionDetail, permissionDetailLine } from './permissionPrompt';

// ---------------------------------------------------------------------------
// Chat approvals
//
// The approval state machine every session shares: single-use approvals,
// trust for the rest of a session, always-allow grants kept by the host, and
// whether one approval also answers another pending request. Policy and
// grants come from the host's PermissionPolicyPort. The coordinator knows no
// runtime's tool names: an adapter passes its own canonical form.
// ---------------------------------------------------------------------------

/** The name two tool names share when one always-allow grant covers both. */
export type ToolNameCanonicalizer = (toolName: string) => string;

const sameName: ToolNameCanonicalizer = (toolName) => toolName;

/**
 * Whether approving `approvedTool` with `choice` also answers a pending
 * request for `pendingTool`: trust for the session covers every tool, an
 * always-allow grant covers the same canonical tool.
 */
export function approvalCoversTool(
  choice: string | null,
  approvedTool?: string,
  pendingTool?: string,
  canonicalize: ToolNameCanonicalizer = sameName,
): boolean {
  return choice === 'allow_session' || (choice === 'allow_always' && !!approvedTool && !!pendingTool
    && canonicalize(approvedTool) === canonicalize(pendingTool));
}

/** A forced ask's options: the answer approves this one call, never the tool or the session. */
export function forcedApprovalOptions(): PermissionOption[] {
  return [
    { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
    { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
  ];
}

/** The host keeps grants; providers receive only single-use approvals. A request without a tool name cannot be granted. */
export function chatApprovalOptions(toolName?: string): PermissionOption[] {
  return [
    { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
    { optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
    { optionId: 'allow_always', name: 'Always allow this tool', kind: 'allow_always', ...(!toolName ? { disabled: true } : {}) },
    { optionId: 'allow_session', name: 'Trust all tools for this session', kind: 'allow_session' },
  ];
}

export type PermissionRequestEvent = Extract<NormalizedEvent, { kind: 'permission_request' }>;

/** What an adapter knows about one approval; permissionRequestEvent turns it into the event. */
export interface PermissionRequestSpec {
  requestId: number;
  /**
   * The id of the tool call this request gates, as the runtime's tool_call
   * events carry it: Claude's toolUseID, Codex's itemId, ACP's
   * toolCall.toolCallId. The frontend finds the call by it to show the
   * command and its folder. Absent only when the protocol names no call
   * (a host tool asked from Michi's MCP server).
   */
  toolCallId?: string;
  /**
   * The adapter's canonical tool name: bash, edit, write, read, or the
   * tool's own name (canonicalClaudeToolName, canonicalToolNameFromMethod,
   * kiroBrokerToolName). Undefined when the request names no tool.
   */
  toolName?: string;
  /** The call's arguments. */
  input?: unknown;
  /** The ACP call kind, when its tool name alone does not classify it. */
  callKind?: string;
  options: PermissionOption[];
  source?: string;
  /** Why Michi asks (a forced ask's reason, a sandbox escalation): shown first, then a blank line. */
  reason?: string;
  /** Lines after the call's own detail (Codex: its working directory and the agent's reason). */
  notes?: Array<string | undefined>;
  /**
   * The agent's own words, used only where Michi has none: its title when
   * no tool name is known, its detail when the input gives none.
   */
  native?: { title?: string; detail?: string };
  /** A subagent asks; its name, when known, follows the title. */
  subagent?: { name?: string };
  /** A plan review (ExitPlanMode, exit_plan_mode): the input's plan is the detail. */
  review?: 'plan';
}

/** A request's headline when neither Michi nor the agent names the tool. */
export const UNNAMED_PERMISSION_TITLE = 'Approve tool use?';

/**
 * The one `permission_request` event every runtime sends, so the same
 * approval reads the same on Claude, Codex and ACP agents:
 * - title: `Approve <canonical tool>?`; `Approve the plan?` for a plan
 *   review; the agent's own title only when no tool name is known; a
 *   subagent's request ends in `(subagent <name>)`.
 * - detail: permissionDetail of the canonical name and input (`Command:
 *   echo hello`), else the agent's own detail; a reason leads, notes follow.
 * - toolCallId: the gated call's, when given.
 * Options are the caller's (chatApprovalOptions, forcedApprovalOptions, a
 * Run's single-use pair, or the agent's own by kind).
 */
export function permissionRequestEvent(spec: PermissionRequestSpec): PermissionRequestEvent {
  const toolName = spec.toolName?.trim() || undefined;
  const base = spec.review === 'plan' ? 'Approve the plan?'
    : toolName ? `Approve ${toolName}?`
    : spec.native?.title?.trim() || UNNAMED_PERMISSION_TITLE;
  const subagentName = spec.subagent ? (spec.subagent.name ?? '').split(/\r?\n/)[0].trim().slice(0, 80) : '';
  const title = spec.subagent ? `${base} (subagent${subagentName ? ` ${subagentName}` : ''})` : base;
  const args = spec.input && typeof spec.input === 'object' && !Array.isArray(spec.input) ? spec.input as Record<string, unknown> : undefined;
  const own = spec.review === 'plan'
    ? (args ? permissionDetailLine('Plan', firstString(args, ['plan', 'planFilePath']), 6000) : undefined)
    : permissionDetail(toolName ?? '', spec.input);
  const body = [own ?? (spec.native?.detail?.trim() || undefined), ...(spec.notes ?? [])].filter(Boolean).join('\n');
  const detail = [spec.reason?.trim(), body].filter(Boolean).join('\n\n');
  return {
    kind: 'permission_request',
    requestId: spec.requestId,
    ...(spec.toolCallId ? { toolCallId: spec.toolCallId } : {}),
    title,
    ...(detail ? { detail } : {}),
    options: spec.options,
    call: { toolName: toolName ?? 'unknown', ...(spec.input !== undefined ? { input: spec.input } : {}),
      ...(spec.callKind ? { kind: spec.callKind } : {}),
      ...(typeof args?.cwd === 'string' ? { cwd: args.cwd } : {}) },
    ...(spec.source ? { source: spec.source } : {}),
  };
}

export interface ApprovalCoordinatorOptions {
  permissions: PermissionPolicyPort;
  /**
   * Used only by covers(): whether answering one request also answers a
   * pending request for another tool name. Defaults to the name itself.
   * policy() and accept() pass the port the raw tool name, and the port
   * decides the grant key; for covers() to agree with decide(), the port
   * must key grants by the same canonical form.
   */
  canonicalize?: ToolNameCanonicalizer;
}

/** The key session trust is held under: an interactive owner's; a headless owner holds none. */
function trustKey(owner: RuntimeSessionOwner): string | undefined {
  return ownerMode(owner) === 'interactive' ? owner.key : undefined;
}

/**
 * One instance per runtime session. Recreating a session drops its trust for
 * all tools; an explicit permission change (the port's reset token) revokes
 * it even during the current turn. Only interactive owners acquire trust or
 * grants; a headless owner's approvals are single-use.
 */
export class ApprovalCoordinator {
  private sessionTrust: { ownerKey: string | undefined; ownerUserId: string | null; resetToken: string | undefined } | undefined;
  private readonly permissions: PermissionPolicyPort;
  private readonly canonicalize: ToolNameCanonicalizer;

  constructor(options: ApprovalCoordinatorOptions) {
    this.permissions = options.permissions;
    this.canonicalize = options.canonicalize ?? sameName;
  }

  /** A reset token that cannot be read counts as none. */
  private resetToken(owner: RuntimeSessionOwner, ownerUserId?: string | null): string | undefined {
    if (ownerMode(owner) !== 'interactive') return undefined;
    try { return this.permissions.resetToken?.(owner, ownerUserId); }
    catch { return undefined; }
  }

  /**
   * The host's forced ask for this call (PermissionPolicyPort.forced), or
   * null. A port that throws counts as forcing one: the call asks.
   */
  forcedAsk(owner: RuntimeSessionOwner, ownerUserId: string | null, toolName: string, nativeRequest: boolean,
    hostTool?: boolean, call?: PermissionCallDetail): ForcedPermissionAsk | null {
    if (!this.permissions.forced) return null;
    try {
      return this.permissions.forced({ owner, ownerUserId, toolName, nativeRequest, ...(hostTool ? { hostTool } : {}), ...(call ? { call } : {}) });
    } catch {
      return { reason: 'Michi could not check what this call does, so it asks.' };
    }
  }

  /** The host's guard of the owner's running turn (PermissionPolicyPort.turnGuard); `none` when absent or unreadable. */
  turnGuard(owner: RuntimeSessionOwner | undefined, ownerUserId?: string | null): HostTurnGuard {
    try { return this.permissions.turnGuard?.(owner, ownerUserId) ?? 'none'; }
    catch { return 'egress'; }
  }

  /**
   * A forced ask first (no trust or grant stands in for it), then session
   * trust while it holds for this owner and user, otherwise the host's
   * policy. `hostTool`, `call`: see PermissionDecisionRequest.
   */
  policy(owner: RuntimeSessionOwner, ownerUserId: string | null, toolName: string, nativeRequest: boolean,
    mode?: ChatPermissionMode, hostTool?: boolean, call?: PermissionCallDetail): HostPermissionDecision {
    if (this.forcedAsk(owner, ownerUserId, toolName, nativeRequest, hostTool, call)) return 'ask';
    if (this.sessionTrust && (ownerMode(owner) !== 'interactive' || this.sessionTrust.ownerKey !== trustKey(owner)
      || this.sessionTrust.ownerUserId !== (this.permissions.resolveOwnerUserId(owner, ownerUserId) ?? null)
      || this.sessionTrust.resetToken !== this.resetToken(owner, ownerUserId))) this.sessionTrust = undefined;
    if (ownerMode(owner) === 'interactive' && this.sessionTrust) return 'allow';
    return this.permissions.decide({ owner, ownerUserId, toolName, nativeRequest, mode, ...(hostTool ? { hostTool } : {}), ...(call ? { call } : {}) });
  }

  /**
   * Records an answer and returns whether it approves the request. Always
   * allow writes a host grant for `toolName`; trust for the session lasts
   * until the session or its reset token changes. An approval of a named
   * tool is told to the host (PermissionPolicyPort.approved).
   */
  accept(optionId: string | null, owner: RuntimeSessionOwner, toolName: string | undefined, ownerUserId?: string | null): boolean {
    const approved = this.record(optionId, owner, toolName, ownerUserId);
    if (approved && toolName) {
      try { this.permissions.approved?.({ owner, ownerUserId, toolName }); }
      catch { /* The answer stands; the host only misses the note. */ }
    }
    return approved;
  }

  private record(optionId: string | null, owner: RuntimeSessionOwner, toolName: string | undefined, ownerUserId?: string | null): boolean {
    if (optionId === 'allow_once') return true;
    if (ownerMode(owner) !== 'interactive') return false;
    if (optionId === 'allow_always' && toolName) {
      this.permissions.grant({ owner, toolName, ownerUserId });
      return true;
    }
    if (optionId === 'allow_session') {
      this.sessionTrust = { ownerKey: trustKey(owner), ownerUserId: this.permissions.resolveOwnerUserId(owner, ownerUserId) ?? null,
        resetToken: this.resetToken(owner, ownerUserId) };
      return true;
    }
    return false;
  }

  /** approvalCoversTool with this coordinator's canonical names; a forced pending request is never covered. */
  covers(choice: string | null, approvedTool?: string, pendingTool?: string, pendingForced = false): boolean {
    return !pendingForced && approvalCoversTool(choice, approvedTool, pendingTool, this.canonicalize);
  }
}
