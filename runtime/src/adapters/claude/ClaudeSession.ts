import { canStartTurn, type TurnActivity } from '../../core/turnAdmission';
import { ApprovalCoordinator } from '../../core/approvals';
import { PendingPermissions } from '../../core/pendingInteractions';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  AgentSession,
  AgentTurnInput,
  CancelAck,
  ChatMessage,
  CompactResult,
  RuntimePermissionBroker,
  RuntimeSessionOwner,
  RuntimeToolProfile,
  MaintenanceExecutionContext,
  SteerResult,
} from '../../contract/types';
import type { NormalizedEvent, UserInputAnswer } from '../../contract/events';
import { interactiveOwner, sameOwner } from '../../contract/types';
import type { McpSlotProvider } from '../../contract/mcp';
import {
  ownerMode,
  RuntimeHostConfigError,
  type FollowUpsExperimentMode, type RuntimeHost, type RuntimePerf,
} from '../../contract/host';
import type { ClaudeAdapterOptions } from './claudeAdapterOptions';
import type { AgentToolBridge } from '../../contract/tools';
import type { ClaudePreToolUseVerdict, ClaudeSdkTransport } from './claudeSdkTransport';
import type { ElicitationRequest, ElicitationResult, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_MODES, type ClaudeWorkMode } from './claudeModes';
import { resolveClaudeCliModelId } from './claudeModelCatalog';
import type { ClaudeCompaction } from './claudeEventTranslator';
import { prepareAttachments } from '../../core/attachments';
import type { AgentReasoning } from '../../contract/types';
import type { BackgroundTaskOutput, SubagentInfo } from 'michi-shared';
import { EventQueue } from '../../core/eventQueue';
import { ProcessRetirement } from '../../core/sessionLifecycle';
import { abortable, withDeadline } from '../../core/runtimeLifecycle';
import { AsyncGate } from '../../core/asyncGate';
import { createClaudeWorkflowTap, type ClaudeWorkflowTap } from '../../core/workflows/claudeWorkflowTap';
import { sessionOwnerContext } from '../../core/ownerContext';
import { bindMaintenanceTurn, pageAttributionFor } from '../../core/maintenanceTurn';
import { expandSkillPrompt, skillContextText, skillHistoryText } from '../../core/skills';
import { isQuickEvent, turnContextPrefix } from '../../core/turnText';
import { claudeHostCommands } from './claudeSkills';
import {
  SDK_CONTROL_TIMEOUT_MS,
  type ClaudeEffort, type ClaudeSessionDeps, type SelfTurnCallback, type SessionState, type TurnOwner,
} from './claudeSessionTypes';
import { buildClaudeImageBlocks, skillCommandContent, skillContextBlock, userEnvelope, userMessage } from './claudeUserMessages';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { ClaudeUltracode } from './claudeUltracode';
import { ClaudeNativeSkills } from './claudeNativeSkills';
import { ClaudeBackgroundReports } from './claudeBackgroundReports';
import { ClaudeWorkModes } from './claudeWorkModes';
import { askRunHostPermission, assistantSdkVerdict, enforceSdkPolicy, makeOnApprove } from './claudeToolGate';
import { elicit } from './claudeUserInput';
import { refreshAgentRunTools, syncMcpSlotBinding } from './claudeSessionMcp';
import { effortFor } from './claudeSpawnOptions';
import { spawnFresh, spawnResume } from './claudeSessionSpawn';
import { disposeSession, failProcess, readTaskOutput, retireProcess, sendInput, stopTask } from './claudeSessionProcess';
import { cancelActiveTurn, steer } from './claudeSessionCancel';
import { compact, executeCommand, warmInit } from './claudeSideTurns';

// Session-state versions keep rising across sessions and backend restarts,
// so a renderer never takes a newer session's state for an older one.
let lastStateVersion = Date.now();
function nextStateVersion(): number {
  lastStateVersion = Math.max(Date.now(), lastStateVersion + 1);
  return lastStateVersion;
}

export type { ClaudeSessionDeps, SelfTurnCallback, SelfTurnInfo, SelfTurnIterator } from './claudeSessionTypes';

// ---- ClaudeSession -----------------------------------------------------------

export class ClaudeSession implements AgentSession {
  // `id` and `nodeId` are mutable so a warm-pool session (spawned with an
  // anonymous UUID before any chat exists) can adopt the real chat's
  // identifier at handoff via rebindIdentity(). After rebindIdentity has
  // run once, the firstTurnPrefixConsumed gate prevents further mutation.
  public id: string;
  public owner: RuntimeSessionOwner;
  public runtimeProfileHash: string | null;
  public readonly runtimeId = 'claude';
  public readonly parentChatId: string | undefined;

  /** The work mode (claudeModes.ts) of a chat that has modes; null otherwise. */
  get currentModeId(): ClaudeWorkMode | null {
    return this.modes.supported() ? this.modes.workMode : null;
  }

  /** Model currently bound to this session (reflects setModel). */
  get currentModelId(): string | null {
    return this.model ?? null;
  }

  get nativeSessionId(): string | null {
    return this.externalSessionId;
  }

  /** Assistant text accumulated during the in-flight turn, exposed via
   *  getPendingAssistant() for auto-branch ancestor "in progress" stitching.
   *  Non-null only between turn start and the finally block. */
  private pendingAssistantBuf: string[] | null = null;

  /** Whether to request and emit follow-ups. Bound per chat after spawn so
   *  warm-pool spawn args remain stable; reminders and metadata callbacks
   *  consult the current setting when the turn runs. */
  private enableFollowUps = true;

  /**
   * Chat approvals over the host's permission policy, comparing tool names
   * by the host's grant key: in Michi, Claude's write and exec tool names
   * share theirs with the canonical tool, so one grant answers both.
   */
  private readonly approvals: ApprovalCoordinator;
  private turnPermissionMode: import('michi-shared').ChatPermissionMode | undefined;
  /** The live process runs with --bare, which skips Ultracode's reminders. */
  private spawnedBare = false;
  private readonly stateListeners = new Set<() => void>();
  private stateVersion = nextStateVersion();
  private nodeId: string;
  private readonly cwd: string;
  private workspaceId: string | null;
  /** Updated only after the SDK acknowledges an in-session model change. */
  private model: string | undefined;
  private ownerUserId: string | null;
  private toolProfile: RuntimeToolProfile | undefined;
  private permissionBroker: RuntimePermissionBroker | undefined;
  private reasoning: AgentReasoning | null;
  /** The --effort the live process started with; a running CLI keeps it (see servesEffortOf). */
  private spawnedEffort: ClaudeEffort | undefined;
  private readonly systemPromptAppend: string | undefined;
  private readonly mcpRegistry: McpSlotProvider;
  private readonly bridge: AgentToolBridge;
  private readonly options: ClaudeAdapterOptions;
  private readonly host: RuntimeHost;
  /** The host's perf marks (observability port). */
  private readonly perf: RuntimePerf;

  private state: SessionState = 'spawning';
  private child: ChildProcessWithoutNullStreams | null = null;
  private transport: ClaudeSdkTransport | null = null;
  private settleInterrupt: (() => void) | null = null;
  private cancellation: Promise<CancelAck> | null = null;
  /** The process stop in flight (SessionLifecycleOwner's retirement rule): one per process, retried once it settles. */
  private readonly retirer = new ProcessRetirement();
  private get retirement(): Promise<void> | null { return this.retirer.pending; }
  private turnAbort: AbortController | null = null;
  private quickTurn: AbortController | null = null;
  private activePageTurnAttribution: { turnId: string; assistantId: string } | null = null;
  private activeMaintenanceExecutionContext: MaintenanceExecutionContext | null = null;
  private resumePending = false;
  private initTimer: ReturnType<typeof setTimeout> | undefined;
  private exitPromise: Promise<void> = Promise.resolve();
  private slotId: string | null = null;
  private agentRunCatalogAvailable = false;
  private agentRunCatalogRefresh = false;
  private externalSessionId: string | null = null;
  private persistNativeIdentity: boolean;
  /** ClaudeSessionDeps.ephemeral: no transcript, no telemetry, never restored. */
  readonly ephemeral: boolean;
  /** ClaudeSessionDeps.outputSchema: a headless owner's structured output. */
  private readonly outputSchema: Record<string, unknown> | undefined;
  /** Last acquisition, turn start or turn end (see getIdleSince). */
  private lastUsedAt = Date.now();
  /**
   * A native fork spawned and no turn run yet: the CLI writes the child's
   * transcript with its first turn, so until then the child id resumes nothing.
   */
  private forkUnstarted = false;
  private readonly stderrWarningsSent = new Set<string>();
  /** The host's follow-up protocol, fixed at construction. */
  private readonly followUpsExperimentMode: FollowUpsExperimentMode;

  private queue: EventQueue;
  private readonly history: ChatMessage[] = [];
  private getNativeForkAnchor: (() => string | null) | null = null;
  private markTranslatorTurnStart: (() => void) | null = null;
  /** Lets the next init report the user MCP servers again (see warmInit). */
  private forgetTranslatorMcpReports: (() => void) | null = null;
  /** The live process's background subagents (see hasBackgroundWork). */
  private translatorHasBackgroundSubagents: (() => boolean) | null = null;
  /** Them as roster entries (see ClaudeBackgroundReports.endSubagents). */
  private translatorPendingBackgroundSubagents: (() => SubagentInfo[]) | null = null;
  /** The live translator's last native compaction (see compact()). */
  private takeTranslatorCompaction: (() => ClaudeCompaction | null) | null = null;
  /**
   * Steers (SDK user messages sent during a turn) the CLI has not started
   * yet, by uuid. Its command_lifecycle frames say when it does: folded into
   * the running turn, or as its own turn right after it, which the host's
   * turn then waits for (TranslatorOptions.holdTurnEnd).
   */
  private readonly pendingSteers = new Set<string>();
  /** Every steer sent during the current turn, started or not. */
  private readonly turnSteers = new Set<string>();
  /** The redirect decision (nativeSubagentRedirect) of recent Agent/Task calls, by tool_use id, oldest first. */
  private readonly subagentRedirects = new Map<string, string | null>();
  /** Recent tool_use ids whose approval was turned down, oldest first (declineToolUse). */
  private readonly declinedToolUses = new Set<string>();
  /**
   * A result of this turn was held for a pending steer and no CLI turn has
   * started since: the CLI is between that result and the steer's turn.
   */
  private heldTurnEnd = false;
  /** Ends a held turn when no CLI turn follows (see heldTurnEnd). */
  private releaseHeldTurn: (() => void) | null = null;
  /** The CLI's protocol capabilities, from system/init. */
  private nativeCapabilities: ReadonlySet<string> = new Set();
  /**
   * The CLI reported an authentication_failed retry and no model output has
   * arrived since. The first such retry is the CLI renewing expired
   * credentials (Bedrock's hourly STS rotation); a second one fails the process.
   */
  private authRetryPending = false;
  /** Ultracode: the chat's choice, the live process's and what the CLI reports of it. */
  private readonly ultracode: ClaudeUltracode;
  /** The CLI's skills: its command table, the host's library in it, reloads. */
  private readonly skills: ClaudeNativeSkills;
  /** The process's background work as the host's ports see it. */
  private readonly background: ClaudeBackgroundReports;
  /** Work modes (Default / Plan) and the SDK permission mode. */
  private readonly modes: ClaudeWorkModes;
  /** This session's fields and methods as its modules use them (claudeSessionCore.ts). */
  private readonly core: ClaudeSessionCore;

  // Per-chat preamble — set by ClaudeRuntime.newSession after pulling the
  // session out of the warm pool (or right after spawnFresh on a cold spawn).
  // Prepended to the first real send() text, then discarded. The warm-init
  // turn does NOT consume the prefix — it's specifically for the first user
  // turn AFTER warm.
  private firstTurnPrefix: string = '';
  private firstTurnPrefixConsumed: boolean = false;

  // Per-turn perf instrumentation. Reset in send() before writeStdin; read by
  // the envelope parser callback to time the first init/model envelope after
  // we write a user prompt. All no-cost when metrics are off.
  private stdinWriteAt = 0;
  private initSeenThisTurn = false;
  private firstModelEnvelopeThisTurn = false;
  /**
   * The Michi assistant's process passed the init check (only its Michi
   * tools, only Michi's MCP server, default mode). Until then, and once the
   * process has failed, none of its tools run: not through the SDK's gates,
   * not through its MCP slot. Reset on every spawn.
   */
  private assistantInitVerified = false;
  /** Why this spawn's process failed, kept until the next spawn. */
  private lastFailure: string | null = null;
  private lastGuardError: Error | null = null;

  /**
   * The session's one turn, null when it is free. `nativeEnded`: the CLI's
   * result for it arrived while its owner still drains the events, so the
   * CLI runs nothing of it. Only takeTurn, releaseTurn and the result
   * handler change it.
   */
  private turn: { owner: TurnOwner; nativeEnded: boolean } | null = null;

  // Permission state
  private readonly pendingPermissions = new PendingPermissions();
  /** Questions wait for the user with no time limit: answered, skipped, or ended with the turn or the call. */
  private readonly pendingUserInputs = new Map<
    number,
    { resolve: (answers: UserInputAnswer[] | null) => void }
  >();

  // Disposed callback
  private disposedCallback: (() => void) | undefined;
  private disposedCallbackFired = false;
  // Idle pump: drains self-initiated turns when no send() is active
  private readonly idleGate = new AsyncGate();
  private selfTurnCallback: SelfTurnCallback | null = null;
  private idlePumpRunning = false;
  /** Background workflows (the `Workflow` tool) reported outside turns. */
  private readonly workflowTap: ClaudeWorkflowTap;

  constructor(id: string, deps: ClaudeSessionDeps) {
    this.id = id;
    this.nodeId = deps.nodeId;
    this.cwd = deps.cwd;
    this.workspaceId = deps.workspaceId;
    this.parentChatId = deps.parentChatId;
    this.model = deps.model ?? undefined;
    this.ownerUserId = deps.ownerUserId ?? null;
    this.owner = deps.owner ?? interactiveOwner(deps.nodeId);
    this.runtimeProfileHash = deps.profileHash ?? null;
    this.toolProfile = deps.toolProfile;
    this.permissionBroker = deps.permissionBroker;
    this.reasoning = deps.reasoning ?? null;
    this.persistNativeIdentity = deps.persistNativeIdentity ?? true;
    this.ephemeral = deps.ephemeral === true;
    this.outputSchema = ownerMode(this.owner) === 'headless' ? deps.outputSchema : undefined;
    this.systemPromptAppend = deps.systemPromptAppend;
    this.mcpRegistry = deps.mcpRegistry;
    this.bridge = deps.bridge;
    this.options = deps.options;
    this.host = deps.options.host;
    // ClaudeRuntime asserts both ports; a session built directly is checked
    // here (its subagent sink may come with its deps instead).
    const backgroundSubagents = deps.backgroundSubagents ?? this.host.backgroundSubagents;
    const workflows = this.host.workflows;
    if (!workflows || !backgroundSubagents) {
      throw new RuntimeHostConfigError('ClaudeSession', [
        ...(workflows ? [] : ['workflows'] as const),
        ...(backgroundSubagents ? [] : ['backgroundSubagents'] as const),
      ]);
    }
    this.perf = this.host.observability.perf;
    this.approvals = new ApprovalCoordinator({
      permissions: this.host.permissions,
      canonicalize: (toolName) => this.host.permissions.grantKey?.(toolName) ?? toolName,
    });
    this.followUpsExperimentMode = this.host.prompt.followUpsExperimentMode();

    this.queue = new EventQueue((idleMs) => {
      if (this.state === 'idle' || this.state === 'in_turn') {
        this.queue.push({ kind: 'heartbeat', idleMs });
      }
    });
    this.history.push(...(deps.replayHistory ?? []).map((message) => ({ ...message })));
    this.workflowTap = createClaudeWorkflowTap({
      hub: workflows,
      context: () => sessionOwnerContext(this.host.principal, this.ownerUserId, this.workspaceId, this.owner),
      stopTask: (taskId) => this.stopTask(taskId),
    });
    this.core = this.buildCore();
    this.ultracode = new ClaudeUltracode(this.core);
    this.skills = new ClaudeNativeSkills(this.core);
    this.background = new ClaudeBackgroundReports(this.core, backgroundSubagents);
    this.modes = new ClaudeWorkModes(this.core);
  }

  /**
   * The core over this session's own fields: a field the session reassigns
   * is read (and written) through to it, never copied; the rest are the
   * very objects it holds.
   */
  private buildCore(): ClaudeSessionCore {
    const self = this;
    return {
      runtimeId: this.runtimeId, cwd: this.cwd, systemPromptAppend: this.systemPromptAppend, ephemeral: this.ephemeral,
      outputSchema: this.outputSchema, mcpRegistry: this.mcpRegistry, bridge: this.bridge, options: this.options, host: this.host,
      perf: this.perf, approvals: this.approvals, workflowTap: this.workflowTap, history: this.history, retirer: this.retirer,
      idleGate: this.idleGate, pendingPermissions: this.pendingPermissions, pendingUserInputs: this.pendingUserInputs,
      pendingSteers: this.pendingSteers, turnSteers: this.turnSteers, subagentRedirects: this.subagentRedirects,
      declinedToolUses: this.declinedToolUses,
      stderrWarningsSent: this.stderrWarningsSent, askRunHostPermission: this.askRunHostPermission,
      get ultracode() { return self.ultracode; }, get skills() { return self.skills; },
      get background() { return self.background; }, get modes() { return self.modes; },
      get id() { return self.id; }, get owner() { return self.owner; }, get runtimeProfileHash() { return self.runtimeProfileHash; },
      get nodeId() { return self.nodeId; }, get workspaceId() { return self.workspaceId; }, get model() { return self.model; },
      get currentModelId() { return self.currentModelId; }, get ownerUserId() { return self.ownerUserId; },
      get toolProfile() { return self.toolProfile; }, get permissionBroker() { return self.permissionBroker; },
      get reasoning() { return self.reasoning; }, get persistNativeIdentity() { return self.persistNativeIdentity; },
      get enableFollowUps() { return self.enableFollowUps; }, get turnActivity() { return self.turnActivity; }, get turn() { return self.turn; },
      get cancellation() { return self.cancellation; }, get retirement() { return self.retirement; },
      get selfTurnCallback() { return self.selfTurnCallback; }, get disposedCallbackFired() { return self.disposedCallbackFired; },
      get state() { return self.state; }, set state(value) { self.state = value; },
      get child() { return self.child; }, set child(value) { self.child = value; },
      get transport() { return self.transport; }, set transport(value) { self.transport = value; },
      get queue() { return self.queue; }, set queue(value) { self.queue = value; },
      get exitPromise() { return self.exitPromise; }, set exitPromise(value) { self.exitPromise = value; },
      get initTimer() { return self.initTimer; }, set initTimer(value) { self.initTimer = value; },
      get slotId() { return self.slotId; }, set slotId(value) { self.slotId = value; },
      get externalSessionId() { return self.externalSessionId; }, set externalSessionId(value) { self.externalSessionId = value; },
      get spawnedBare() { return self.spawnedBare; }, set spawnedBare(value) { self.spawnedBare = value; },
      get spawnedEffort() { return self.spawnedEffort; }, set spawnedEffort(value) { self.spawnedEffort = value; },
      get resumePending() { return self.resumePending; }, set resumePending(value) { self.resumePending = value; },
      get forkUnstarted() { return self.forkUnstarted; }, set forkUnstarted(value) { self.forkUnstarted = value; },
      get authRetryPending() { return self.authRetryPending; }, set authRetryPending(value) { self.authRetryPending = value; },
      get assistantInitVerified() { return self.assistantInitVerified; }, set assistantInitVerified(value) { self.assistantInitVerified = value; },
      get lastFailure() { return self.lastFailure; }, set lastFailure(value) { self.lastFailure = value; },
      get lastGuardError() { return self.lastGuardError; }, set lastGuardError(value) { self.lastGuardError = value; },
      get lastUsedAt() { return self.lastUsedAt; }, set lastUsedAt(value) { self.lastUsedAt = value; },
      get agentRunCatalogAvailable() { return self.agentRunCatalogAvailable; }, set agentRunCatalogAvailable(value) { self.agentRunCatalogAvailable = value; },
      get agentRunCatalogRefresh() { return self.agentRunCatalogRefresh; }, set agentRunCatalogRefresh(value) { self.agentRunCatalogRefresh = value; },
      get nativeCapabilities() { return self.nativeCapabilities; }, set nativeCapabilities(value) { self.nativeCapabilities = value; },
      get turnAbort() { return self.turnAbort; }, set turnAbort(value) { self.turnAbort = value; },
      get isQuickAnswerTurn() { return () => self.quickTurn !== null && self.quickTurn === self.turnAbort; },
      get turnPermissionMode() { return self.turnPermissionMode; }, set turnPermissionMode(value) { self.turnPermissionMode = value; },
      get settleInterrupt() { return self.settleInterrupt; }, set settleInterrupt(value) { self.settleInterrupt = value; },
      get heldTurnEnd() { return self.heldTurnEnd; }, set heldTurnEnd(value) { self.heldTurnEnd = value; },
      get stdinWriteAt() { return self.stdinWriteAt; }, set stdinWriteAt(value) { self.stdinWriteAt = value; },
      get initSeenThisTurn() { return self.initSeenThisTurn; }, set initSeenThisTurn(value) { self.initSeenThisTurn = value; },
      get firstModelEnvelopeThisTurn() { return self.firstModelEnvelopeThisTurn; },
      set firstModelEnvelopeThisTurn(value) { self.firstModelEnvelopeThisTurn = value; },
      get idlePumpRunning() { return self.idlePumpRunning; }, set idlePumpRunning(value) { self.idlePumpRunning = value; },
      get markTranslatorTurnStart() { return self.markTranslatorTurnStart; }, set markTranslatorTurnStart(value) { self.markTranslatorTurnStart = value; },
      get forgetTranslatorMcpReports() { return self.forgetTranslatorMcpReports; },
      set forgetTranslatorMcpReports(value) { self.forgetTranslatorMcpReports = value; },
      get getNativeForkAnchor() { return self.getNativeForkAnchor; }, set getNativeForkAnchor(value) { self.getNativeForkAnchor = value; },
      get translatorHasBackgroundSubagents() { return self.translatorHasBackgroundSubagents; },
      set translatorHasBackgroundSubagents(value) { self.translatorHasBackgroundSubagents = value; },
      get translatorPendingBackgroundSubagents() { return self.translatorPendingBackgroundSubagents; },
      set translatorPendingBackgroundSubagents(value) { self.translatorPendingBackgroundSubagents = value; },
      get takeTranslatorCompaction() { return self.takeTranslatorCompaction; }, set takeTranslatorCompaction(value) { self.takeTranslatorCompaction = value; },
      get releaseHeldTurn() { return self.releaseHeldTurn; }, set releaseHeldTurn(value) { self.releaseHeldTurn = value; },
      getState: () => this.getState(), takeTurn: (owner) => this.takeTurn(owner), releaseTurn: () => this.releaseTurn(),
      ensureSelfTurnController: () => this.ensureSelfTurnController(), fireDisposedCallback: () => this.fireDisposedCallback(),
      publishSessionState: () => this.publishSessionState(), supportsModes: () => this.modes.supported(),
      setModel: (modelId) => this.setModel(modelId), respondToPermission: (requestId, optionId) => this.respondToPermission(requestId, optionId),
      skipUserInput: (requestId) => this.skipUserInput(requestId), stopTask: (taskId) => this.stopTask(taskId),
      readTaskOutput: (taskId) => this.readTaskOutput(taskId), getActivePageTurnAttribution: () => this.getActivePageTurnAttribution(),
      getActiveMaintenanceExecutionContext: () => this.getActiveMaintenanceExecutionContext(),
      makeOnApprove: () => this.makeOnApprove(), elicit: (req, signal) => this.elicit(req, signal),
      assistantSdkVerdict: (name, input, signal) => this.assistantSdkVerdict(name, input, signal),
      enforceSdkPolicy: (name, input, id, signal) => this.enforceSdkPolicy(name, input, id, signal),
    };
  }

  /**
   * Background work lives in this CLI process (do not reclaim it): a
   * workflow, or a background subagent that still runs or finished while
   * idle with no turn yet reporting its outcome.
   */
  hasBackgroundWork(): boolean {
    return this.workflowTap.hasOpenRuns() || this.translatorHasBackgroundSubagents?.() === true
      || this.background.nativeBackgroundTasks.size > 0;
  }

  /**
   * Why this chat's process must stay now, as far as the session can tell,
   * or null when it may be released once idle long enough (getIdleSince):
   * it is not idle, a turn still holds it, a question or approval waits, a
   * steer is queued, a native fork has not run yet, or background work runs
   * in the process.
   */
  idleReleaseBlocker(): string | null {
    if (this.state !== 'idle') return this.state;
    if (this.turn || this.turnAbort || this.cancellation || this.retirement) return 'busy';
    if (this.pendingPermissions.size > 0 || this.pendingUserInputs.size > 0) return 'pending_interaction';
    if (this.pendingSteers.size > 0 || this.heldTurnEnd) return 'steer';
    if (this.forkUnstarted) return 'fork_unstarted';
    if (this.hasBackgroundWork()) return 'background_work';
    return null;
  }

  /** Since when nothing has used the session: its last use, or its process's background set changing. */
  getIdleSince(): number {
    return Math.max(this.lastUsedAt, this.background.nativeBackgroundChangedAt);
  }

  /** Refresh idle retention (session directory lookups and reuse). */
  touch(): void {
    this.lastUsedAt = Date.now();
  }

  /** Stop one background task (a running Workflow) through the SDK control channel (claudeSessionProcess.ts). */
  stopTask(taskId: string): Promise<void> {
    return stopTask(this.core, taskId);
  }

  /** The end of one background command's output, through the SDK control channel (claudeSessionProcess.ts). */
  readTaskOutput(taskId: string): Promise<BackgroundTaskOutput> {
    return readTaskOutput(this.core, taskId);
  }

  // ---- Public AgentSession interface ----------------------------------------

  getHistory(): ChatMessage[] {
    return this.history;
  }

  /**
   * True iff the underlying claude CLI process is still usable for a turn.
   * Returns false on `disposed` (explicit teardown) or `crashed` (process
   * exited unexpectedly). The warm pool uses this to skip dead entries on
   * `take()` instead of handing them to a chat that would error on first send.
   */
  isAlive(): boolean {
    return this.state !== 'disposed' && this.state !== 'crashed';
  }

  get workflowLane(): boolean {
    return !(this.transport && this.spawnedBare);
  }

  getState(): SessionState {
    return this.state;
  }

  getLastUsedAt(): number {
    return this.lastUsedAt;
  }

  getPendingAssistant(): string | undefined {
    return this.pendingAssistantBuf?.join('');
  }

  getActivePageTurnAttribution(): { turnId: string; assistantId: string } | null {
    return this.owner.mode === 'interactive' ? this.activePageTurnAttribution : null;
  }

  getActiveMaintenanceExecutionContext(): MaintenanceExecutionContext | null {
    return this.activeMaintenanceExecutionContext;
  }

  private maintenanceContextForSend(input?: AgentTurnInput): MaintenanceExecutionContext | null {
    return bindMaintenanceTurn(input, {
      maintenance: this.host.profile.isMaintenance?.(this.toolProfile) === true, owner: this.owner, workspaceId: this.workspaceId,
      expectedOwnerUserId: this.host.principal.resolve(this.ownerUserId), runtimeLabel: 'Claude',
    });
  }

  async *send(text: string, input?: AgentTurnInput): AsyncIterableIterator<NormalizedEvent> {
    if (this.state === 'disposed') {
      yield { kind: 'turn_end', stopReason: 'error' };
      return;
    }

    const tSendIn = this.perf.now();
    this.perf.mark('claude:send_entered', { sid: this.id, textLen: text.length, state: this.state });
    const maintenanceContext = this.maintenanceContextForSend(input);
    // Claiming the turn must be the first mutating step. A losing send must
    // leave the active owner (foreground or idle-pump self-turn) entirely
    // alone: takeTurn throws before it touches the gate or the queue.
    this.takeTurn('send');
    const controller = new AbortController();
    this.turnAbort = controller;
    const quick = input?.quickAnswer === true;
    if (quick) this.quickTurn = controller;
    const pageTurnAttribution = pageAttributionFor(input, this.owner);
    this.perf.measure('claude:send_lock_acquired', tSendIn, { sid: this.id });
    try {
      this.activePageTurnAttribution = pageTurnAttribution;
      this.activeMaintenanceExecutionContext = maintenanceContext;
      if (this.cancellation) await abortable(this.cancellation, controller.signal);
      this.lastUsedAt = Date.now();
      if (!quick && this.resumePending && this.state !== 'crashed') {
        yield { kind: 'retry_start', detail: 'Restoring original Claude session' };
      }
      if (!quick && this.retirement) {
        yield { kind: 'retry_start', detail: 'Waiting for previous Claude task to stop' };
        await abortable(this.retirement, controller.signal);
      }
      this.turnPermissionMode = input?.permissionMode ?? this.host.permissions.mode(this.owner, this.ownerUserId);
      const desiredPermissionMode = this.modes.desiredNativeMode();
      if (!quick && this.child && desiredPermissionMode !== this.modes.nativePermissionMode) {
        yield { kind: 'retry_start', detail: 'Applying permission mode' };
        if (!this.transport) throw new Error('Claude SDK transport is unavailable');
        try {
          await abortable(this.modes.applyNativeMode(desiredPermissionMode), controller.signal);
        } catch (error) {
          this.workflowTap.expectStop('Stopped by a permission-mode change: the Claude session restarted');
          await this.retireProcess();
          throw error;
        }
        if (!quick) yield { kind: 'retry_end' };
      }
      // Before the crash check: a CLI that dies while this waits on it is
      // restored below, like one that died before the turn began.
      await this.ultracode.reconcile(controller.signal);
      if (this.state === 'crashed') {
        // An ephemeral session has no transcript to resume from, by design.
        if (this.ephemeral) {
          if (this.lastGuardError) throw this.lastGuardError;
          throw new Error(this.lastFailure
            ? `Claude stopped during a session Michi keeps no record of: ${this.lastFailure} It is not restored.`
            : 'Claude stopped during a session Michi keeps no record of. It is not restored.');
        }
        if (!this.externalSessionId) {
          // Keep the reason: the turn that saw it may be long gone.
          if (this.lastGuardError) throw this.lastGuardError;
          throw new Error(this.lastFailure
            ? `Claude stopped before its native session was initialized: ${this.lastFailure} No replacement session was created.`
            : 'Claude stopped before its native session was initialized. No replacement session was created.');
        }
        if (!quick) yield { kind: 'retry_start', detail: 'Restoring original Claude session' };
        const tResume = this.perf.now();
        if (this.child) await abortable(this.retireProcess(), controller.signal);
        await this.spawnResume(this.externalSessionId);
        this.perf.measure('claude:send_spawn_resume', tResume, { sid: this.id });
      }
      controller.signal.throwIfAborted();
      if (!quick) await refreshAgentRunTools(this.core, controller.signal);
      // Non-image attachments have no stream-json block type, so name them by
      // path rather than dropping them silently; the CLI can Read them itself.
      // Images are fitted to the model's limits before the turn starts, so a
      // cancel while that runs ends the turn here.
      const { images: imageAttachments, promptNote } = prepareAttachments(quick ? undefined : input?.attachments, text);
      const imageBlocks = await abortable(buildClaudeImageBlocks(imageAttachments, controller.signal), controller.signal);

      const skill = quick ? undefined : input?.skill;
      const skillCommand = skill ? await this.skills.commandFor(skill, controller.signal) : null;
      // That may have waited for a process that has died since.
      if (skill && ((this.state as SessionState) === 'crashed' || (this.state as SessionState) === 'disposed')) {
        throw this.lastGuardError ?? new Error(this.lastFailure ?? 'Claude stopped before the skill could run.');
      }

      this.state = 'in_turn';

      // Inject per-chat preamble on the first real turn, then mark consumed.
      // Empty prefix is a no-op. The warm-init turn does NOT pass through
      // this branch — it uses its own envelope path in warmInit().
      const turnPrefix = quick || this.firstTurnPrefixConsumed || !this.firstTurnPrefix ? '' : `${this.firstTurnPrefix}\n\n---\n\n`;
      if (!quick) this.firstTurnPrefixConsumed = true;
      // A skill the CLI does not run itself reaches the model as its text, then the turn's.
      const outgoingText = turnPrefix + (skill && !skillCommand ? expandSkillPrompt(skill, text) : text);

      // Append follow-up reminder for the model only — keep history clean so
      // fork/branch transcripts don't accumulate reminder noise. A skill
      // turn follows the skill's own output rules instead.
      const userTurnCount = this.history.filter(m => m.role === 'user').length + 1;
      const reminder = quick ? '' : skill ? (this.host.prompt.skillTurnNote?.() ?? '')
        : (this.host.profile.isRestricted(this.toolProfile) || this.toolProfile?.assistant) ? '' : this.host.prompt.followUpsTurnReminder(
          userTurnCount,
          false,
          this.followUpsExperimentMode,
          this.enableFollowUps,
        );
      const modelPrefix = turnContextPrefix(this.host.profile.maintenancePromptPrefix?.(maintenanceContext) ?? '', input);
      const textForModel = modelPrefix + (reminder ? outgoingText + reminder : outgoingText) + promptNote;

      // History keeps a skill turn as its command: the skill's text is the model's.
      const skillContext = skill ? skillContextText(text, skill.args) : '';
      this.history.push({ role: 'user', content: skill ? turnPrefix + skillHistoryText(skill, text) : outgoingText });
      if (!quick) this.markTranslatorTurnStart?.();
      this.pendingSteers.clear();
      this.turnSteers.clear();
      this.heldTurnEnd = false;
      this.initSeenThisTurn = false;
      this.firstModelEnvelopeThisTurn = false;
      this.stdinWriteAt = this.perf.now();
      const tStdin = this.stdinWriteAt;
      if (this.resumePending) {
        this.initTimer = setTimeout(() => failProcess(this.core, new Error(
          `Claude native restore did not initialize within ${this.options.limits.initTimeoutMs / 1000} seconds. Original session retained; please retry.`,
        )), this.options.limits.initTimeoutMs);
      }
      const human = ownerMode(this.owner) === 'interactive' && input?.humanOrigin === true && this.options.cli().humanOrigin;
      const outgoingMessage = skillCommand
        ? userMessage(skillCommandContent(skillContextBlock(modelPrefix + turnPrefix, skillContext, reminder + promptNote),
          imageBlocks, skillCommand), human)
        : userEnvelope(textForModel, imageBlocks, human);
      const nativeUserMessageId = outgoingMessage.uuid;
      sendInput(this.core, outgoingMessage);
      this.perf.measure('claude:write_stdin', tStdin, { sid: this.id });

      // tStdin → first event is the claude CLI + Anthropic black-box TTFT.
      const tAfterStdin = this.perf.now();
      let firstEventSeen = false;
      let firstChunkSeen = false;
      const assistantChunks: string[] = [];
      this.pendingAssistantBuf = assistantChunks;
      for await (const ev of this.queue.drainUntilTurnEnd()) {
        if (!firstEventSeen) {
          firstEventSeen = true;
          this.perf.measure('claude:stdin_to_first_event', tAfterStdin, { sid: this.id, kind: ev.kind });
        }
        if (ev.kind === 'chunk') {
          if (!firstChunkSeen) {
            firstChunkSeen = true;
            this.perf.measure('claude:stdin_to_first_chunk', tAfterStdin, { sid: this.id });
          }
          assistantChunks.push(ev.text);
        }
        if (ev.kind === 'runtime_error') {
          // ChatHub stops at the error. Take the turn's terminal frame out of
          // the queue now, so it cannot leak into the next turn.
          const terminal = this.queue.takeBufferedThroughTurnEnd();
          yield ev;
          if (terminal) {
            if (this.cancellation) await this.cancellation;
            yield terminal;
            break;
          }
          continue;
        }
        if (ev.kind === 'turn_end' && this.cancellation) await this.cancellation;
        if (ev.kind === 'turn_end' && ev.stopReason === 'end_turn' && !controller.signal.aborted
          && ownerMode(this.owner) === 'interactive' && input?.assistantMessageId && this.externalSessionId) {
          const nativeMessageId = this.getNativeForkAnchor?.();
          if (nativeMessageId) {
            try {
              this.host.bindings.forkAnchors.saveForkAnchor({
                nodeId: this.owner.key, nativeSessionId: this.externalSessionId,
                assistantMessageId: input.assistantMessageId, userMessageId: input.userMessageId,
                nativeMessageId, nativeUserMessageId,
              }, this.runtimeId);
            } catch (error) {
              this.host.observability.log('warn', 'chat', 'Claude fork anchor could not be persisted', {
                nodeId: this.owner.key, error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
        if (!quick || isQuickEvent(ev)) yield ev;
      }
      if (assistantChunks.length > 0) {
        this.history.push({ role: 'assistant', content: assistantChunks.join('') });
      }
      const stateAfterDrain = this.state as SessionState;
      if (stateAfterDrain === 'crashed' && this.lastGuardError) throw this.lastGuardError;
      if (stateAfterDrain !== 'crashed' && stateAfterDrain !== 'disposed') {
        this.state = 'idle';
      }
      this.lastUsedAt = Date.now();
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      if (this.retirement) await this.retirement.catch(() => {});
      yield { kind: 'turn_end', stopReason: 'cancelled' };
    } finally {
      if (this.initTimer) clearTimeout(this.initTimer);
      this.initTimer = undefined;
      if (this.state === 'in_turn') {
        controller.abort();
        await this.retireProcess().catch(() => {});
      }
      if (this.cancellation) await this.cancellation;
      if (this.quickTurn === controller) this.quickTurn = null;
      if (this.turnAbort === controller) this.turnAbort = null;
      if (this.activePageTurnAttribution === pageTurnAttribution) this.activePageTurnAttribution = null;
      if (this.activeMaintenanceExecutionContext === maintenanceContext) this.activeMaintenanceExecutionContext = null;
      this.pendingAssistantBuf = null;
      this.releaseTurn();
    }
  }

  /**
   * Rebind this session's public id + internal nodeId. Used exclusively
   * when a warm-pool session is handed off to a real chat that has a
   * stable michi-side nodeId.
   *
   * Idempotent until first user send is consumed; throws after to prevent
   * silent identity changes that would corrupt the session directory / db state.
   */
  rebindIdentity(
    newId: string,
    newNodeId: string,
    opts?: {
      workspaceId?: string | null;
      ownerUserId?: string | null;
      owner?: RuntimeSessionOwner;
      profileHash?: string | null;
      toolProfile?: RuntimeToolProfile;
      permissionBroker?: RuntimePermissionBroker;
      reasoning?: AgentReasoning | null;
      replayHistory?: ChatMessage[];
    },
  ): void {
    if (this.firstTurnPrefixConsumed) {
      throw new Error('rebindIdentity called after first turn already sent');
    }
    // A warm process was spawned without any restriction: a tool profile or
    // permission broker cannot be attached to it after the fact.
    if (opts?.toolProfile || opts?.permissionBroker) {
      throw new Error('A warm Claude session cannot take a tool profile or permission broker');
    }
    this.id = newId;
    this.nodeId = newNodeId;
    this.persistNativeIdentity = true;
    if (opts && 'workspaceId' in opts) this.workspaceId = opts.workspaceId ?? null;
    if (opts && 'ownerUserId' in opts) this.ownerUserId = opts.ownerUserId ?? null;
    if (opts?.owner) this.owner = opts.owner;
    if (opts && 'profileHash' in opts) this.runtimeProfileHash = opts.profileHash ?? null;
    if (opts && 'toolProfile' in opts) this.toolProfile = opts.toolProfile;
    if (opts && 'permissionBroker' in opts) this.permissionBroker = opts.permissionBroker;
    if (opts && 'reasoning' in opts) this.reasoning = opts.reasoning ?? null;
    if (opts?.replayHistory) {
      this.history.splice(0, this.history.length, ...opts.replayHistory.map((message) => ({ ...message })));
    }
    syncMcpSlotBinding(this.core);
    // A warm process was spawned before it knew the chat: take its Ultracode
    // choice now rather than at the first turn (which checks it again).
    this.ultracode.wanted = this.ultracode.desired();
    if (this.transport) this.ultracode.sync(this.transport);
  }

  /**
   * Whether the live process runs at the effort a fresh spawn for this chat
   * would use. --effort is fixed at spawn and rebindIdentity cannot change
   * it, so a warm process that started at another effort must not take the
   * chat (ClaudeSessionManager cold-spawns instead).
   */
  servesEffortOf(reasoning: AgentReasoning | null, ownerUserId: string | null): boolean {
    return this.spawnedEffort === effortFor(this.core, reasoning, ownerUserId);
  }

  matchesOwner(owner: RuntimeSessionOwner): boolean {
    return sameOwner(this.owner, owner);
  }

  getOwnerUserId(): string | null {
    return this.ownerUserId;
  }

  /**
   * Attach a per-chat preamble to be prepended to the first real send().
   *
   * Idempotent until first send consumes it; throws on later calls so the
   * caller can't silently lose context by re-setting after a turn.
   * Called by ClaudeRuntime.newSession once it has the chat's
   * NewAgentSessionOptions in hand.
   */
  setFirstTurnPrefix(prefix: string): void {
    if (this.firstTurnPrefixConsumed) {
      throw new Error('setFirstTurnPrefix called after first turn already sent / consumed');
    }
    this.firstTurnPrefix = prefix;
  }

  /**
   * Honor opts.enableFollowUps from newSession. Safe to call after warm-pool
   * handoff (before the first send): it gates per-turn reminders and metadata
   * follow-ups while preserving the byte-identical spawn args.
   */
  setEnableFollowUps(enableFollowUps: boolean): void {
    this.enableFollowUps = enableFollowUps;
  }

  /** Trigger system/init without invoking the model (claudeSideTurns.ts). */
  warmInit(): Promise<void> {
    return warmInit(this.core);
  }

  /** Keep the process only after both native interrupt acknowledgment and the
   * terminal result. A control ACK alone does not establish a turn boundary. */
  cancel(): Promise<CancelAck> {
    if (this.cancellation) return this.cancellation;
    if (!this.turnAbort && this.state !== 'in_turn') {
      return Promise.resolve({ acknowledged: false, source: 'inferred', confidence: 'unknown' });
    }
    const work = cancelActiveTurn(this.core);
    this.cancellation = work;
    void work.finally(() => { if (this.cancellation === work) this.cancellation = null; }).catch(() => {});
    return work;
  }

  /** Same-turn steer (claudeSessionCancel.ts). */
  steer(text: string): Promise<SteerResult> {
    return steer(this.core, text);
  }

  /** Native compaction, Claude Code's /compact (claudeSideTurns.ts). */
  compact(instructions?: string): Promise<CompactResult> {
    return compact(this.core, instructions);
  }

  private retireProcess(): Promise<void> {
    return retireProcess(this.core);
  }

  /** Switch models without discarding the native process or session. */
  async setModel(modelId: string): Promise<void> {
    if (this.turn || this.state === 'in_turn') {
      throw new Error('Cannot switch model during an active turn — cancel the turn first');
    }
    if (this.state === 'disposed') {
      throw new Error('Cannot switch model on a disposed session');
    }
    if (!modelId || modelId === this.model) {
      this.model = modelId || this.model;
      return;
    }
    this.takeTurn('model');
    try {
      if (this.retirement) await this.retirement;
      if (this.transport && this.state !== 'crashed') {
        try {
          await withDeadline(this.transport.query.setModel(resolveClaudeCliModelId(modelId)), SDK_CONTROL_TIMEOUT_MS, 'Claude model change timed out');
        } catch (error) {
          // A late ACK after a timeout must not leave native model and durable
          // binding disagreeing. Explicit rejections leave the current model.
          if (error instanceof Error && error.message.includes('timed out')) {
            this.workflowTap.expectStop('Stopped by a model switch: the Claude session restarted');
            await this.retireProcess();
          }
          throw error;
        }
      }
      this.model = modelId;
      // Only an unused, uninitialized process may be replaced without resume.
      if (!this.transport && !this.externalSessionId && !this.firstTurnPrefixConsumed) {
        await this.spawnFresh();
      } else if (this.transport && this.state !== 'crashed') {
        // Whether Ultracode can run depends on the model (xhigh effort).
        void this.ultracode.refreshReport(this.transport);
      }
    } finally {
      this.releaseTurn();
    }
  }

  getSessionState(): import('michi-shared').AgentSessionState {
    const modes = this.modes.supported();
    return { runtimeId: 'claude', nativeEngine: 'agent-sdk', version: this.stateVersion, modelId: this.currentModelId,
      currentModeId: this.currentModeId,
      availableModes: modes ? CLAUDE_MODES.map(({ id, label, description }) => ({ id, name: label, description })) : [],
      commands: [...claudeHostCommands(), ...this.skills.advertised()],
      ...(this.ultracode.supported() ? { ultracode: this.ultracode.state() } : {}) };
  }

  onSessionState(notify: () => void): () => void {
    this.stateListeners.add(notify);
    return () => { this.stateListeners.delete(notify); };
  }

  /** The chat's Ultracode choice changed (ClaudeUltracode.set). */
  setUltracode(enabled: boolean): Promise<void> {
    return this.ultracode.set(enabled);
  }

  /** A changed mode reaches the running turn's stream and every state listener. */
  private publishSessionState(): void {
    this.stateVersion = nextStateVersion();
    const state = this.getSessionState();
    // Outside a turn a queued event would open a self-turn; listeners carry it.
    if (this.state === 'in_turn' && this.turnAbort && !this.turnAbort.signal.aborted) {
      this.queue.push({ kind: 'session_state', state });
    }
    for (const notify of [...this.stateListeners]) {
      try { notify(); } catch { /* a listener's failure is its own */ }
    }
  }

  /** Switch the work mode (ClaudeWorkModes.set). */
  setMode(modeId: string): Promise<void> {
    return this.modes.set(modeId);
  }

  /** Host command bridge over SDK controls (claudeSideTurns.ts). */
  executeCommand(command: string, args?: Record<string, unknown>): Promise<{ success: boolean; message?: string; data?: unknown }> {
    return executeCommand(this.core, command, args);
  }

  respondToPermission(requestId: number, optionId: string): void {
    this.pendingPermissions.answer(this.owner, requestId, optionId);
  }

  cancelPermission(requestId: number): void {
    this.pendingPermissions.cancel(requestId);
  }

  respondToUserInput(requestId: number, answers: UserInputAnswer[]): void {
    const entry = this.pendingUserInputs.get(requestId);
    if (!entry) return;
    this.pendingUserInputs.delete(requestId);
    entry.resolve(answers);
  }

  skipUserInput(requestId: number): void {
    const entry = this.pendingUserInputs.get(requestId);
    if (!entry) return;
    this.pendingUserInputs.delete(requestId);
    entry.resolve(null);
  }

  dispose(): Promise<void> {
    return disposeSession(this.core);
  }

  onDisposed(cb: () => void): void {
    this.disposedCallback = cb;
    if (this.disposedCallbackFired) cb();
  }

  /**
   * Register a callback invoked when the session receives a self-initiated
   * turn (e.g. a background task-notification completion). The callback
   * receives an async iterator of NormalizedEvents for the self-turn.
   */
  onSelfTurn(cb: SelfTurnCallback): void {
    this.selfTurnCallback = cb;
  }

  // ---- Spawn ------------------------------------------------------------------

  /** A new process, or a native fork of `forkFrom` (claudeSessionSpawn.ts). */
  spawnFresh(forkFrom?: string): Promise<void> {
    return spawnFresh(this.core, forkFrom);
  }

  /** A process resuming the native session `externalSessionId` (claudeSessionSpawn.ts). */
  spawnResume(externalSessionId: string): Promise<void> {
    return spawnResume(this.core, externalSessionId);
  }

  /** The Michi assistant's verdict on an SDK tool call (claudeToolGate.ts). */
  private assistantSdkVerdict(name: string, input: Record<string, unknown>, signal: AbortSignal): PermissionResult | undefined {
    return assistantSdkVerdict(this.core, name, input, signal);
  }

  /** The PreToolUse hook's verdict (claudeToolGate.ts). */
  private enforceSdkPolicy(name: string, input: Record<string, unknown>, id: string, signal: AbortSignal): Promise<ClaudePreToolUseVerdict | undefined> {
    return enforceSdkPolicy(this.core, name, input, id, signal);
  }

  private fireDisposedCallback(): void {
    if (this.disposedCallbackFired) return;
    this.disposedCallbackFired = true;
    this.disposedCallback?.();
  }

  private get turnActivity(): TurnActivity {
    return {
      active: this.state === 'in_turn', owned: this.turn !== null,
      compacting: this.turn?.owner === 'compact',
      stopping: !!(this.turnAbort?.signal.aborted || this.cancellation || this.retirement),
    };
  }

  // ---- Turn mutex ------------------------------------------------------------

  /**
   * Take the session's one turn for `owner`, or throw ESESSION_BUSY without
   * changing anything when another owner holds it. Every owner but the idle
   * pump then parks the pump: the gate closes and a pump waiting in pull()
   * gets null. A frame that arrives meanwhile stays queued until the turn is
   * released. A pump left running would take it, fail to claim the turn,
   * hand it back and take it again without ever yielding to the event loop.
   */
  private takeTurn(owner: TurnOwner): void {
    if (!canStartTurn({ active: false, owned: this.turn !== null })) {
      throw Object.assign(new Error('Session is busy with an in-flight turn'), { code: 'ESESSION_BUSY' });
    }
    this.turn = { owner, nativeEnded: false };
    if (owner === 'self') return;
    this.idleGate.close();
    this.queue.interruptWaiter();
  }

  private releaseTurn(): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    if (turn.owner !== 'self') this.idleGate.open();
  }

  /** An interaction can be the first frame of a native background turn. Its
   * callbacks and the idle pump must capture the same cancellation identity. */
  private ensureSelfTurnController(): AbortController | null {
    if (!this.turnAbort && !this.turn && this.state === 'idle') {
      this.turnAbort = new AbortController();
    }
    return this.turnAbort;
  }

  // ---- Permission handling ---------------------------------------------------

  /** The Run broker's host approval of one Agent Run tool call (claudeToolGate.ts); the slot keeps this function. */
  private readonly askRunHostPermission = (tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<boolean> =>
    askRunHostPermission(this.core, tool, input, signal);

  /** canUseTool's approval of one tool call (claudeToolGate.ts). */
  private makeOnApprove() {
    return makeOnApprove(this.core);
  }

  /** MCP elicitation on the user-input card (claudeUserInput.ts). */
  private elicit(req: ElicitationRequest, signal: AbortSignal): Promise<ElicitationResult> {
    return elicit(this.core, req, signal);
  }
}
