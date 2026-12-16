/**
 * ClaudeSession's types (its deps, its self-turn callback, its state and
 * turn owners) and the limits and helpers its parts share. ClaudeSession.ts
 * re-exports the public ones.
 */
import type {
  AgentReasoning,
  ChatMessage,
  RuntimePermissionBroker,
  RuntimeSessionOwner,
  RuntimeToolProfile,
} from '../../contract/types';
import type { NormalizedEvent } from '../../contract/events';
import type { McpSlotProvider } from '../../contract/mcp';
import type { BackgroundSubagentSink } from '../../contract/host';
import type { AgentToolBridge } from '../../contract/tools';
import type { ClaudeAdapterOptions } from './claudeAdapterOptions';

// claude --effort accepts low|medium|high|xhigh|max. Pi's "minimal" tier
// has no claude equivalent, so it maps to the next-lowest claude level.
export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export function reasoningToClaudeEffort(
  r: AgentReasoning | undefined,
): ClaudeEffort | undefined {
  if (!r) return undefined;
  if (r === 'minimal') return 'low';
  return r;
}

// Native restore's system/init deadline, the approval wait and the disposal
// deadlines are the adapter options' limits (ClaudeLimits).
// Bound host control waits; a timeout quarantines the process before reuse.
export const SDK_CONTROL_TIMEOUT_MS = 10_000;

export type SessionState = 'spawning' | 'idle' | 'in_turn' | 'crashed' | 'disposed';

/**
 * Who holds the session's one turn (takeTurn). `self` is the idle pump
 * running a turn Claude started on its own; every other owner parks the pump
 * while it holds the turn.
 */
export type TurnOwner = 'send' | 'warm' | 'compact' | 'model' | 'command' | 'self';

export interface ClaudeSessionDeps {
  nodeId: string;
  cwd: string;
  workspaceId: string | null;
  parentChatId?: string;
  model?: string | null;
  /** Text appended to claude's system prompt via --append-system-prompt.
   *  Populated by ClaudeRuntime.newSession with the michi preamble (ancestor
   *  chain, context manifest, [TITLE:]/[FOLLOW-UPS:] sentinels). */
  systemPromptAppend?: string;
  mcpRegistry: McpSlotProvider;
  bridge: AgentToolBridge;
  /** The adapter's options, as ClaudeRuntime received them; their host serves every port the session uses. */
  options: ClaudeAdapterOptions;
  /** Cloud-mode owner. Used to namespace the Claude project history directory
   *  so two users sharing the same cwd slug don't collide. Desktop: null. */
  ownerUserId?: string | null;
  owner?: RuntimeSessionOwner;
  profileHash?: string | null;
  replayHistory?: ChatMessage[];
  toolProfile?: RuntimeToolProfile;
  permissionBroker?: RuntimePermissionBroker;
  reasoning?: AgentReasoning | null;
  /** Anonymous warm processes have no durable node until handoff. */
  persistNativeIdentity?: boolean;
  /**
   * NewAgentSessionOptions.ephemeral (DESIGN-v2 §3.2): the CLI keeps no
   * transcript (persistSession false) and starts without telemetry
   * (claudeEphemeralEnv); a crashed process is never restored with --resume:
   * the turn fails.
   */
  ephemeral?: boolean;
  /** Where background subagents are reported (tests); the host's backgroundSubagents by default. */
  backgroundSubagents?: BackgroundSubagentSink;
  /**
   * A headless owner's outputSchema (RuntimeSessionBootstrapOptions): the
   * CLI's outputFormat, so every turn ends on its StructuredOutput tool and
   * turn_end carries the value.
   */
  outputSchema?: Record<string, unknown>;
}

export type SelfTurnIterator = AsyncIterableIterator<NormalizedEvent>;

export interface SelfTurnInfo {
  chatId: string;
  owner: RuntimeSessionOwner;
  ownerUserId: string | null;
  events: SelfTurnIterator;
}

export type SelfTurnCallback = (info: SelfTurnInfo) => void;

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
