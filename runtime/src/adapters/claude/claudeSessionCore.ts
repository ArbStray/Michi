/**
 * What ClaudeSession's modules share of the session: its fields (read and
 * written through to the session, so a module sees what the session sees),
 * its collaborators and the few session methods they call back into.
 * ClaudeSession builds the one core over its own fields (ClaudeSession.ts);
 * nothing else does. Each module takes the Pick of it that it uses. The
 * fields are documented where ClaudeSession declares them.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { BackgroundTaskOutput, ChatPermissionMode, SubagentInfo } from 'michi-shared';
import type {
  AgentReasoning, CancelAck, ChatMessage, MaintenanceExecutionContext, RuntimePermissionBroker, RuntimeSessionOwner, RuntimeToolProfile,
} from '../../contract/types';
import type { UserInputAnswer } from '../../contract/events';
import type { McpSlotProvider } from '../../contract/mcp';
import type { RuntimeHost, RuntimePerf } from '../../contract/host';
import type { AgentToolBridge } from '../../contract/tools';
import type { ApprovalCoordinator } from '../../core/approvals';
import type { PendingPermissions } from '../../core/pendingInteractions';
import type { TurnActivity } from '../../core/turnAdmission';
import type { EventQueue } from '../../core/eventQueue';
import type { ProcessRetirement } from '../../core/sessionLifecycle';
import type { AsyncGate } from '../../core/asyncGate';
import type { ClaudeWorkflowTap } from '../../core/workflows/claudeWorkflowTap';
import type { ClaudeAdapterOptions } from './claudeAdapterOptions';
import type { ClaudePreToolUseVerdict, ClaudeSdkTransport } from './claudeSdkTransport';
import type { ElicitationRequest, ElicitationResult, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { makeOnApprove } from './claudeToolGate';
import type { ClaudeCompaction } from './claudeEventTranslator';
import type { ClaudeEffort, SelfTurnCallback, SessionState, TurnOwner } from './claudeSessionTypes';
import type { ClaudeUltracode } from './claudeUltracode';
import type { ClaudeNativeSkills } from './claudeNativeSkills';
import type { ClaudeBackgroundReports } from './claudeBackgroundReports';
import type { ClaudeWorkModes } from './claudeWorkModes';

export interface ClaudeSessionCore {
  // Identity and configuration.
  readonly id: string;
  readonly runtimeId: 'claude';
  readonly owner: RuntimeSessionOwner;
  readonly runtimeProfileHash: string | null;
  readonly nodeId: string;
  readonly cwd: string;
  readonly workspaceId: string | null;
  readonly model: string | undefined;
  readonly currentModelId: string | null;
  readonly ownerUserId: string | null;
  readonly toolProfile: RuntimeToolProfile | undefined;
  readonly permissionBroker: RuntimePermissionBroker | undefined;
  readonly reasoning: AgentReasoning | null;
  readonly systemPromptAppend: string | undefined;
  readonly persistNativeIdentity: boolean;
  readonly ephemeral: boolean;
  readonly outputSchema: Record<string, unknown> | undefined;
  readonly enableFollowUps: boolean;
  readonly mcpRegistry: McpSlotProvider;
  readonly bridge: AgentToolBridge;
  readonly options: ClaudeAdapterOptions;
  readonly host: RuntimeHost;
  readonly perf: RuntimePerf;
  readonly approvals: ApprovalCoordinator;
  readonly workflowTap: ClaudeWorkflowTap;
  readonly history: ChatMessage[];

  // Collaborators.
  readonly ultracode: ClaudeUltracode;
  readonly skills: ClaudeNativeSkills;
  readonly background: ClaudeBackgroundReports;
  readonly modes: ClaudeWorkModes;

  // The process and its turn.
  state: SessionState;
  child: ChildProcessWithoutNullStreams | null;
  transport: ClaudeSdkTransport | null;
  queue: EventQueue;
  exitPromise: Promise<void>;
  initTimer: ReturnType<typeof setTimeout> | undefined;
  slotId: string | null;
  externalSessionId: string | null;
  spawnedBare: boolean;
  spawnedEffort: ClaudeEffort | undefined;
  resumePending: boolean;
  forkUnstarted: boolean;
  authRetryPending: boolean;
  assistantInitVerified: boolean;
  lastFailure: string | null;
  lastGuardError: Error | null;
  lastUsedAt: number;
  agentRunCatalogAvailable: boolean;
  agentRunCatalogRefresh: boolean;
  nativeCapabilities: ReadonlySet<string>;
  turnAbort: AbortController | null;
  isQuickAnswerTurn?: () => boolean;
  turnPermissionMode: ChatPermissionMode | undefined;
  settleInterrupt: (() => void) | null;
  heldTurnEnd: boolean;
  stdinWriteAt: number;
  initSeenThisTurn: boolean;
  firstModelEnvelopeThisTurn: boolean;
  idlePumpRunning: boolean;
  readonly turnActivity: TurnActivity;
  readonly turn: { owner: TurnOwner; nativeEnded: boolean } | null;
  readonly cancellation: Promise<CancelAck> | null;
  readonly retirer: ProcessRetirement;
  readonly retirement: Promise<void> | null;
  readonly selfTurnCallback: SelfTurnCallback | null;
  readonly idleGate: AsyncGate;
  readonly pendingPermissions: PendingPermissions;
  readonly pendingUserInputs: Map<number, { resolve: (answers: UserInputAnswer[] | null) => void }>;
  readonly pendingSteers: Set<string>;
  readonly turnSteers: Set<string>;
  readonly subagentRedirects: Map<string, string | null>;
  /** Recent tool_use ids whose approval Michi turned down (declineToolUse): their error result ends declined. */
  readonly declinedToolUses: Set<string>;
  readonly stderrWarningsSent: Set<string>;
  readonly disposedCallbackFired: boolean;

  // The live translator's.
  markTranslatorTurnStart: (() => void) | null;
  forgetTranslatorMcpReports: (() => void) | null;
  getNativeForkAnchor: (() => string | null) | null;
  translatorHasBackgroundSubagents: (() => boolean) | null;
  translatorPendingBackgroundSubagents: (() => SubagentInfo[]) | null;
  takeTranslatorCompaction: (() => ClaudeCompaction | null) | null;
  releaseHeldTurn: (() => void) | null;

  // ClaudeSession's own methods.
  readonly askRunHostPermission: (tool: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean>;
  getState(): SessionState;
  takeTurn(owner: TurnOwner): void;
  releaseTurn(): void;
  ensureSelfTurnController(): AbortController | null;
  fireDisposedCallback(): void;
  publishSessionState(): void;
  supportsModes(): boolean;
  setModel(modelId: string): Promise<void>;
  respondToPermission(requestId: number, optionId: string): void;
  skipUserInput(requestId: number): void;
  stopTask(taskId: string): Promise<void>;
  readTaskOutput(taskId: string): Promise<BackgroundTaskOutput>;
  getActivePageTurnAttribution(): { turnId: string; assistantId: string } | null;
  getActiveMaintenanceExecutionContext(): MaintenanceExecutionContext | null;
  /** ClaudeSession's own: tests reach these on the session, and the session's modules call them there. */
  makeOnApprove(): ReturnType<typeof makeOnApprove>;
  assistantSdkVerdict(name: string, input: Record<string, unknown>, signal: AbortSignal): PermissionResult | undefined;
  enforceSdkPolicy(name: string, input: Record<string, unknown>, id: string, signal: AbortSignal): Promise<ClaudePreToolUseVerdict | undefined>;
  elicit(req: ElicitationRequest, signal: AbortSignal): Promise<ElicitationResult>;
}
