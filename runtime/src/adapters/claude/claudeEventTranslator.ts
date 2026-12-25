import { extractToolUsePurpose, TURN_ERROR_CODES, type SubagentInfo } from 'michi-shared';
import { NormalizedEvent, type RuntimeErrorCategory } from '../../contract/events';
import { omitInlineImages, truncateToolOutput } from '../../contract/toolPayload';
import { contextFillPercentage } from '../../contract/usage';
import { ClaudeEnvelope } from './claudeEnvelopeParser';
import { getClaudeModelEntry } from './claudeModelCatalog';
import { createClaudeSubagentTracker } from './claudeSubagentTracker';
import { claudeToolIdentity, MICHI_INTERNAL_MCP_NAME } from './claudeMcpConfig';
import { createClaudeTaskPlan } from './claudeTaskPlan';
import { claudeFileChange, singleToolOutput } from './claudeFileChange';
import { providerBoundaryErrorCode, providerResetAt } from '../../core/providerTurnError';
import { reportUnknownNativeEvent, type NativeEventObservability } from '../../core/unknownNativeEvents';
import { ToolCallEvents } from '../../core/toolCallEvents';

// Checked before child-envelope routing too: subagents must not hide a new
// native kind just because their output takes a different projection.
const ENVELOPE_TYPES = new Set(['system', 'assistant', 'user', 'stream_event', 'result', 'rate_limit_event']);
const SYSTEM_SUBTYPES = new Set([
  'init', 'api_retry', 'status', 'compact_boundary', 'model_fallback', 'informational',
  'task_started', 'task_progress', 'task_updated', 'task_notification',
]);
const STREAM_TYPES = new Set(['message_start', 'message_delta', 'content_block_start', 'content_block_delta']);
// Heartbeats and block/message boundaries carry no additional output.
const IGNORED_ENVELOPE_TYPES = new Set(['keep_alive']);
const IGNORED_STREAM_TYPES = new Set(['ping', 'content_block_stop', 'message_stop']);
// Tool arguments are backfilled from the complete assistant; signatures are opaque.
const IGNORED_DELTA_TYPES = new Set(['input_json_delta', 'signature_delta']);
const RESULT_SUBTYPES = new Set([
  'success', 'error_during_execution', 'error_max_turns', 'error_max_budget_usd', 'error_max_structured_output_retries',
]);

function observeEnvelope(env: ClaudeEnvelope, observability: NativeEventObservability | undefined): void {
  const type = String(env.type ?? '<missing>');
  if (type === 'system') {
    const subtype = String(env.subtype ?? '<missing>');
    if (!SYSTEM_SUBTYPES.has(subtype)) reportUnknownNativeEvent('claude', `system:${subtype}`, env, observability);
  } else if (type === 'stream_event') {
    const event = env.event as Record<string, unknown> | undefined;
    if (!event) return;
    const kind = String(event.type ?? '<missing>');
    if (!STREAM_TYPES.has(kind) && !IGNORED_STREAM_TYPES.has(kind)) {
      reportUnknownNativeEvent('claude', `stream_event:${kind}`, event, observability);
    } else if (kind === 'content_block_delta') {
      const delta = event.delta as Record<string, unknown> | undefined;
      if (!delta) return;
      const deltaType = String(delta.type ?? '<missing>');
      if (deltaType !== 'text_delta' && deltaType !== 'thinking_delta' && !IGNORED_DELTA_TYPES.has(deltaType)) {
        reportUnknownNativeEvent('claude', `stream_event:content_block_delta:${deltaType}`, delta, observability);
      }
    }
  } else if (type === 'result') {
    const subtype = String(env.subtype ?? '<missing>');
    if (!RESULT_SUBTYPES.has(subtype)) reportUnknownNativeEvent('claude', `result:${subtype}`, env, observability);
  } else if (!ENVELOPE_TYPES.has(type) && !IGNORED_ENVELOPE_TYPES.has(type)) {
    reportUnknownNativeEvent('claude', type, env, observability);
  }
}

/** The model a turn's context share is measured against until the CLI names its own. */
export const CLAUDE_FALLBACK_MODEL = 'claude-sonnet-4-6-20250514';

interface UsageShape {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function computeContextPct(usage: UsageShape, modelName: string, contextWindow?: number): number {
  const { entry } = getClaudeModelEntry(modelName);
  const used =
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.output_tokens ?? 0);
  return contextFillPercentage(used, contextWindow ?? entry.contextWindow) ?? 0;
}

/** A message's usage is one API call; result.usage sums every call in the turn. */
function messageUsage(value: unknown): UsageShape | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const usage: UsageShape = {};
  for (const key of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const) {
    const n = raw[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) usage[key] = n;
  }
  // Output-only deltas cannot tell us the size of the input context.
  return usage.input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined
    || usage.cache_read_input_tokens !== undefined ? usage : undefined;
}

function reportedContextWindow(env: ClaudeEnvelope, modelName: string): number | undefined {
  const models = env['modelUsage'];
  if (!models || typeof models !== 'object') return undefined;
  const modelKey = (id: string) => id.toLowerCase().replace(/^.*(?=claude-)/, '').replace(/\[\d+m\]$/, '');
  for (const [id, value] of Object.entries(models)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    if (id !== modelName && modelKey(id) !== modelKey(modelName)
      && entry.canonicalModel !== modelName) continue;
    const window = entry.contextWindow;
    if (typeof window === 'number' && Number.isFinite(window) && window > 0) return window;
  }
  return undefined;
}

/** A turn's token counts, in the usage_summary fields Codex also reports. */
interface TurnTokens {
  totalTokens: number;
  /** Every input token the turn's calls read: uncached, cache reads and cache writes. */
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Thinking tokens, already counted in outputTokens. */
  reasoningOutputTokens?: number;
}

/**
 * The token counts of a result's `usage`: the main agent loop of that turn
 * only (subagents report their own totals on the roster). The CLI's cost
 * figures are list-price estimates (`costBasis: 'list'`), so no cost is
 * derived from them or from a local price table.
 */
function resultTokens(value: unknown): TurnTokens | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined);
  const input = count(raw.input_tokens);
  const cacheRead = count(raw.cache_read_input_tokens);
  const cacheCreation = count(raw.cache_creation_input_tokens);
  const output = count(raw.output_tokens);
  if (input === undefined && cacheRead === undefined && cacheCreation === undefined && output === undefined) return undefined;
  const details = raw.output_tokens_details;
  const thinking = details && typeof details === 'object' ? count((details as Record<string, unknown>).thinking_tokens) : undefined;
  const inputTokens = (input ?? 0) + (cacheRead ?? 0) + (cacheCreation ?? 0);
  return {
    totalTokens: inputTokens + (output ?? 0),
    inputTokens,
    cachedInputTokens: cacheRead ?? 0,
    outputTokens: output ?? 0,
    ...(thinking !== undefined ? { reasoningOutputTokens: thinking } : {}),
  };
}

function addTokens(a: TurnTokens | undefined, b: TurnTokens | undefined): TurnTokens | undefined {
  if (!a || !b) return a ?? b;
  const reasoning = a.reasoningOutputTokens === undefined && b.reasoningOutputTokens === undefined
    ? undefined : (a.reasoningOutputTokens ?? 0) + (b.reasoningOutputTokens ?? 0);
  return {
    totalTokens: a.totalTokens + b.totalTokens,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(reasoning !== undefined ? { reasoningOutputTokens: reasoning } : {}),
  };
}

/** What the last native compaction reported (system status + compact_boundary). */
export interface ClaudeCompaction {
  trigger?: 'manual' | 'auto';
  preTokens?: number;
  postTokens?: number;
  result?: 'success' | 'failed';
  error?: string;
}

/** The text blocks of a local command's output message. */
function localCommandText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block) => (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text'
      && typeof (block as Record<string, unknown>).text === 'string' ? [(block as Record<string, unknown>).text as string] : []))
    .filter(Boolean)
    .join('\n\n');
}

/** A result's own account of why it failed; the SDK documents none of it as safe to show unbounded. */
/**
 * The CLI's note that a Code Mode script threw, was stopped, or was lost with
 * the process before. A step of the model's own work, not a notice for the
 * user: the model gets the same error and carries on.
 */
const SCRIPT_NOTICE = /^\s*Code that Claude ran (?:failed with this error: |was stopped before it finished\.)/;

function claudeResultErrorText(env: ClaudeEnvelope): string {
  const subtype = typeof env['subtype'] === 'string' ? env['subtype'] : '';
  const errors = Array.isArray(env['errors'])
    ? (env['errors'] as unknown[]).filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [];
  const result = env['result'];
  const defaults: Record<string, string> = {
    error_max_turns: 'Claude reached its turn limit.',
    error_max_budget_usd: 'Claude reached its spending limit for this session.',
    error_max_structured_output_retries: 'Claude could not produce a valid structured answer.',
    error_during_execution: 'Claude stopped with an error.',
  };
  const text = errors.length > 0 ? errors.join('\n')
    : typeof result === 'string' && result.trim() ? result
      : defaults[subtype] ?? `Claude ended the turn with ${subtype || 'an error'}.`;
  return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}

/** The category of an assistant frame's API `error` code (SDKAssistantMessageError). */
function claudeApiErrorCategory(code: string | undefined): { category?: RuntimeErrorCategory; retryable?: boolean } {
  switch (code) {
    case 'authentication_failed': case 'oauth_org_not_allowed': case 'account_on_hold':
    case 'verification_required': case 'cloud_credential_error':
      return { category: 'auth', retryable: false };
    case 'rate_limit': case 'overloaded':
      return { category: 'capacity', retryable: true };
    case 'server_error':
      return { category: 'transient', retryable: true };
    case 'model_not_found': case 'invalid_request':
      return { category: 'incompatible', retryable: false };
    case 'billing_error': case 'max_output_tokens':
      return { category: 'terminal', retryable: false };
    default:
      return {};
  }
}

/**
 * How the CLI words a failed turn when a usage limit was reached, not a
 * passing 429: the SDK's USAGE_LIMIT_ERROR_PREFIXES (sdk.d.ts, 0.3.337),
 * kept here because the SDK module loads only with a session
 * (claudeSdkTransport). claudeEventTranslator.test.ts holds it to the SDK's.
 */
export const CLAUDE_USAGE_LIMIT_PREFIXES: readonly string[] = [
  "You've hit your", "You've reached your", "You're out of usage credits",
  'Your org is out of usage · add funds to continue', 'Your org is out of usage · contact your admin',
  "Your seat type doesn't include usage credits", "Your seat type doesn't include usage",
  'Your usage allocation has been disabled by your admin', "Your group's usage limit is set to $0",
  'Fable 5 requires usage credits', "You're out of extra usage", "Your seat type doesn't include extra usage",
];

function claudeUsageLimitText(text: string): boolean {
  const trimmed = text.trimStart();
  return CLAUDE_USAGE_LIMIT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/**
 * The activity line for a CLI `api_retry` (SDKAPIRetryMessage): why the
 * request failed and which retry this is. `unknown` is the CLI's category for
 * a request that got no HTTP response at all.
 */
function claudeRetryDetail(env: ClaudeEnvelope): string {
  const status = typeof env['error_status'] === 'number' ? env['error_status'] : undefined;
  const attempt = typeof env['attempt'] === 'number' ? env['attempt'] : undefined;
  const max = typeof env['max_retries'] === 'number' ? env['max_retries'] : undefined;
  const reasons: Record<string, string> = {
    rate_limit: 'Rate limited',
    overloaded: 'API overloaded',
    authentication_failed: 'Sign-in rejected',
    cloud_credential_error: 'Cloud credentials unavailable',
  };
  const code = typeof env['error'] === 'string' ? env['error'] : '';
  const reason = reasons[code]
    ?? (status !== undefined ? `API error ${status}` : env['no_response'] ? 'No response' : 'Connection lost');
  return `${reason} · retrying${attempt !== undefined ? ` ${attempt}${max !== undefined ? `/${max}` : ''}` : ''}`;
}

/** Untrusted MCP server text, bounded before it reaches the UI. */
function boundedMcpText(value: string, max: number): string {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export interface TranslatorHandle {
  feed: (env: ClaudeEnvelope) => void;
  startTurn: () => void;
  getSessionId: () => string | null;
  /** Last persisted parent assistant envelope in this complete Michi turn. */
  getForkAnchor: () => string | null;
  /** See ClaudeSubagentTracker.hasBackgroundWork. */
  hasBackgroundSubagents: () => boolean;
  /** See ClaudeSubagentTracker.pendingBackground. */
  pendingBackgroundSubagents: () => SubagentInfo[];
  /** The compaction reported since the last call, if any; clears it. */
  takeCompaction: () => ClaudeCompaction | null;
  /**
   * End a host turn whose last result was held (TranslatorOptions.holdTurnEnd)
   * when no further CLI turn follows: its summary and turn_end, as that
   * result would have emitted them.
   */
  releaseHeldTurn: () => void;
  /**
   * Forget which MCP failures were reported, so the next init reports them
   * again. For a warm-up turn, whose events no host turn ever saw.
   */
  forgetMcpReports: () => void;
}

export interface TranslatorOptions {
  observability?: NativeEventObservability;
  /** See ClaudeSubagentTrackerOptions.onBackgroundChange. */
  onBackgroundSubagents?: (sessionIds: string[], runningIds: string[]) => void;
  /**
   * Asked for each parent tool call. True: the host refuses this call of
   * Claude's own subagent tool (a PreToolUse redirect), so no agent starts
   * and the roster gets no entry for it.
   */
  redirectsSubagent?: (toolUseId: string, toolName: string) => boolean;
  /** Whether Michi's approval turned this call down (claudeToolGate declineToolUse): its error result ends declined. */
  declinedToolCall?: (toolUseId: string) => boolean;
  /**
   * Asked at each successful `result`. True: the CLI runs another turn for
   * input the host sent during this one (a steer that was not folded in), so
   * this result is not the end of the host's turn. Its tokens are carried
   * into the summary of the result that ends it, and no turn_end is emitted.
   */
  holdTurnEnd?: () => boolean;
}

export function createTranslator(emit: (ev: NormalizedEvent) => void, options: TranslatorOptions = {}): TranslatorHandle {
  let claudeSessionId: string | null = null;
  let forkAnchor: string | null = null;
  let turnStartMs: number = Date.now();
  let modelName: string = CLAUDE_FALLBACK_MODEL;
  let latestUsage: UsageShape | undefined;
  /** Tokens of held results (see TranslatorOptions.holdTurnEnd) in this host turn. */
  let carriedTokens: TurnTokens | undefined;
  let compacting = false;
  let compaction: ClaudeCompaction | null = null;
  const contextWindows = new Map<string, number>();
  const contextPct = (usage: UsageShape) => computeContextPct(usage, modelName, contextWindows.get(modelName));
  const seenUnknownModels = new Set<string>();
  /** The API error code of this turn's synthetic assistant frame, named by the result that follows. */
  let pendingApiError: string | undefined;
  /**
   * The subscription limit the CLI last reported as refusing requests
   * (rate_limit_event status `rejected`), with its reset in Unix seconds;
   * null once it reports requests allowed again. The CLI reports a change
   * only, so it is kept across turns, and the reset is checked against the
   * clock when a turn fails on it.
   */
  let rejectedLimit: { resetsAt?: number } | null = null;
  /** The CLI announced a retry (retry_start) and no model output has arrived since. */
  let retrying = false;
  /** MCP servers already reported as `${name}:${status}`; one translator serves one CLI process. */
  const reportedMcp = new Set<string>();

  // Track which content-block index produced the last text/thinking delta so
  // that when the assistant emits multiple text (or thinking) blocks in one
  // turn — separated by tool_use blocks — we can insert a paragraph break
  // between them. Without this, the trailing "." of block N collides with the
  // leading word of block N+1 in the rendered transcript.
  //
  // Pi/Kiro use the same chunk/thought string-concat path on the frontend but
  // don't need this fix: a Pi turn closes after each LLM call so multi-text
  // splits never share an assistantId, and Kiro's agent_message_chunk carries
  // one block at a time without an intra-message index to collide on. Only
  // Claude packs "text → tool_use → text" into a single assistant message.
  let lastTextIndex: number | null = null;
  let lastThinkingIndex: number | null = null;

  // Tool-use blocks that have already been emitted from stream_event
  // content_block_start. The trailing `assistant` envelope re-iterates the
  // full content[] including these blocks; without this set we would emit
  // each tool_call twice and (worse) record textOffset = end-of-message for
  // the late copy, causing chips to pool at the bottom of the transcript.
  const streamedToolUseIds = new Set<string>();
  const toolCalls = new ToolCallEvents({ declined: options.declinedToolCall });

  // In-session subagents (the Agent/Task tool). With --forward-subagent-text
  // the CLI forwards each subagent's messages as top-level envelopes carrying
  // `parent_tool_use_id`; the tracker turns those, the parent tool input, the
  // system task_* lifecycle and the structured hand-back into a roster plus
  // per-agent activity instead of folding subagent output into the parent.
  const subagents = createClaudeSubagentTracker(emit, Date.now, { onBackgroundChange: options.onBackgroundSubagents });
  const taskPlan = createClaudeTaskPlan();

  function checkUnknownModel(name: string): void {
    const { isFallback } = getClaudeModelEntry(name);
    if (isFallback && !seenUnknownModels.has(name)) {
      seenUnknownModels.add(name);
      console.warn(
        `[claudeEventTranslator] Unknown model "${name}" — using fallback context window. ` +
          'Update claudeModelCatalog.ts to add this model.',
      );
    }
  }

  function startTurn(): void {
    turnStartMs = Date.now();
    latestUsage = undefined;
    carriedTokens = undefined;
    pendingApiError = undefined;
    forkAnchor = null;
    // A new turn must not inherit the previous turn's agents; the roster is
    // durable per assistant message, not per session.
    subagents.startTurn();
  }

  /** The host turn's summary (tokens of its held results included) and its end. */
  function emitUsageSummary(lastTokens: TurnTokens | undefined): void {
    const tokens = addTokens(carriedTokens, lastTokens);
    carriedTokens = undefined;
    // Token counts are the CLI's own. No cost is reported: see resultTokens.
    emit({ kind: 'usage_summary', contextUsagePercentage: latestUsage ? contextPct(latestUsage) : undefined,
      source: tokens ? 'native' : 'unverifiable', turnDurationMs: Date.now() - turnStartMs, ...tokens });
  }

  function endTurnSummary(lastTokens: TurnTokens | undefined, structuredOutput?: unknown): void {
    emitUsageSummary(lastTokens);
    emit({ kind: 'turn_end', stopReason: 'end_turn', ...(structuredOutput !== undefined ? { structuredOutput } : {}) });
  }

  function releaseHeldTurn(): void {
    subagents.endTurn();
    endTurnSummary(undefined);
  }

  /** User MCP servers the CLI could not start or sign in to; Michi's own slot is not the user's. */
  function reportMcpServers(servers: unknown): void {
    if (!Array.isArray(servers)) return;
    for (const entry of servers) {
      if (!entry || typeof entry !== 'object') continue;
      const { name, status, error } = entry as Record<string, unknown>;
      if (typeof name !== 'string' || name === MICHI_INTERNAL_MCP_NAME) continue;
      if (status !== 'failed' && status !== 'needs-auth') continue;
      const key = `${name}:${status}`;
      if (reportedMcp.has(key)) continue;
      reportedMcp.add(key);
      const detail = typeof error === 'string' && error.trim() ? boundedMcpText(error, 500) : '';
      emit({
        kind: 'mcp_server_error',
        serverName: boundedMcpText(name, 100),
        error: status === 'failed' ? detail || 'failed to connect' : 'needs authentication (run /mcp to sign in)',
      });
    }
  }

  function feed(env: ClaudeEnvelope): void {
    observeEnvelope(env, options.observability);
    const type = env['type'] as string | undefined;

    // A retry ends when the model answers again, a subagent's answer included,
    // or the turn ends. Retries the CLI absorbs are activity, not warnings: a
    // turn that runs out of them fails through its result.
    if (retrying && (type === 'assistant' || type === 'stream_event' || type === 'result')) {
      retrying = false;
      emit({ kind: 'retry_end' });
    }

    // SDKRateLimitEvent: the subscription's limit state, for the account, not a turn's output.
    if (type === 'rate_limit_event') {
      const info = env['rate_limit_info'];
      if (info && typeof info === 'object') {
        const { status, resetsAt } = info as Record<string, unknown>;
        if (status === 'rejected') rejectedLimit = typeof resetsAt === 'number' ? { resetsAt } : {};
        else if (status === 'allowed' || status === 'allowed_warning') rejectedLimit = null;
      }
      return;
    }

    // Subagent inner turns: the CLI stamps every forwarded subagent message
    // (and its partial stream_event frames) with parent_tool_use_id = the
    // parent Task tool_use id. Route these to the roster/activity surfaces so
    // subagent text/thinking/tool calls never leak into the parent transcript
    // or the parent's tool-call chip list. Must run before the assistant/user/
    // stream_event handlers below.
    const parentToolUseId = (env['parent_tool_use_id'] as string | null | undefined) ?? null;
    if (parentToolUseId) {
      subagents.onChildEnvelope(env, parentToolUseId);
      return;
    }

    const mainThread = !env['isSidechain'] && !env['parent_agent_id'] && !env['agent_id'];

    // system envelope
    if (type === 'system') {
      const subtype = env['subtype'] as string | undefined;

      if (subagents.onSystem(env)) return;

      if (subtype === 'init') {
        // The CLI emits init at the start of every turn. Outside a
        // foreground turn this is a self-initiated one (e.g. after a
        // background task finished): give it a fresh roster and its own clock.
        if (!subagents.isInTurn()) turnStartMs = Date.now();
        subagents.beginTurnIfIdle();
        claudeSessionId = (env['session_id'] as string | null) ?? null;
        if (typeof env['model'] === 'string') modelName = env['model'];
        // No emit — callers listen via getSessionId()
        reportMcpServers(env['mcp_servers']);
        return;
      }

      if (subtype === 'api_retry') {
        retrying = true;
        emit({ kind: 'retry_start', detail: claudeRetryDetail(env) });
        return;
      }

      // Native compaction, manual (/compact) or automatic: status
      // 'compacting', then a status carrying compact_result, then (on
      // success) compact_boundary with the context size before and after.
      if (subtype === 'status') {
        const result = env['compact_result'];
        if (env['status'] === 'compacting') {
          if (!compacting) {
            compacting = true;
            compaction = {};
            emit({ kind: 'compaction_start', detail: 'Claude Code is compacting the conversation' });
          }
          return;
        }
        if (compacting && (result === 'success' || result === 'failed' || env['status'] == null)) {
          compacting = false;
          const error = typeof env['compact_error'] === 'string' && env['compact_error'] ? env['compact_error'] : undefined;
          compaction = { ...compaction, ...(result === 'success' || result === 'failed' ? { result } : {}), ...(error ? { error } : {}) };
          emit({ kind: 'compaction_end', ...(result === 'failed' ? { detail: error ? `Compaction failed: ${error}` : 'Compaction failed' } : {}) });
        }
        return;
      }

      if (subtype === 'compact_boundary') {
        const meta = env['compact_metadata'] && typeof env['compact_metadata'] === 'object'
          ? env['compact_metadata'] as Record<string, unknown> : {};
        const tokens = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined);
        const preTokens = tokens(meta.pre_tokens);
        const postTokens = tokens(meta.post_tokens);
        compaction = {
          ...compaction,
          ...(meta.trigger === 'manual' || meta.trigger === 'auto' ? { trigger: meta.trigger } : {}),
          ...(preTokens !== undefined ? { preTokens } : {}),
          ...(postTokens !== undefined ? { postTokens } : {}),
        };
        // The compacted context is what the next call sends.
        if (postTokens !== undefined) {
          latestUsage = { input_tokens: postTokens };
          emit({ kind: 'context_usage', contextUsagePercentage: contextPct(latestUsage) });
        }
        return;
      }

      if (subtype === 'model_fallback' && mainThread) {
        const content = env['content'];
        let message: string;
        if (typeof content === 'string' && content.trim()) {
          message = content;
        } else {
          const original = env['original_model'];
          const fallback = env['fallback_model'];
          if (typeof original !== 'string' || !original.trim() || typeof fallback !== 'string' || !fallback.trim()) return;
          message = `Switched to ${fallback} because ${original} is not available`;
        }
        emit({ kind: 'warning', source: 'claude-cli', category: 'provider', code: subtype, message });
        return;
      }

      if (subtype === 'informational') {
        const content = env['content'];
        // The SDK uses these banners for visible runtime warnings, including
        // model restrictions. Preserve their text without inferring model state.
        if (env['level'] === 'warning' && env['isMeta'] !== true
          && typeof content === 'string' && content.trim() && !SCRIPT_NOTICE.test(content)) {
          emit({ kind: 'warning', source: 'claude-cli', category: 'runtime', code: subtype, message: content });
        }
        return;
      }

      return;
    }

    // assistant envelope
    if (type === 'assistant') {
      const message = env['message'] as Record<string, unknown> | undefined;
      if (!message) return;
      // stream_event UUIDs are transient; only the complete parent envelope
      // names a persisted transcript position. A tool cycle may emit several
      // such messages, so retain the final one rather than the first text.
      if (mainThread) {
        forkAnchor = typeof env['uuid'] === 'string' && env['uuid'] ? env['uuid'] : null;
      }

      // What a command the CLI ran itself printed (/cost, or its refusal of
      // a skill only the model may use): no model call, so no deltas stream
      // its text, and its model and usage are placeholders.
      if (typeof env['local_command_source'] === 'string' || env['local_command_run'] !== undefined) {
        const text = localCommandText(message['content']);
        if (text) emit({ kind: 'chunk', text });
        return;
      }

      // A failed API call arrives as a synthetic assistant frame; the result
      // that follows carries the text, so only its code is kept here.
      // A subagent's own failed call is not the main turn's.
      if (typeof env['error'] === 'string' && mainThread) pendingApiError = env['error'];

      // capture model name for cost/context calculations (a synthetic
      // frame's model names no real one)
      if (typeof message['model'] === 'string' && message['model'] !== '<synthetic>') {
        modelName = message['model'];
        checkUnknownModel(modelName);
      }

      const usage = messageUsage(message['usage']);
      if (usage) {
        latestUsage = usage;
        emit({ kind: 'context_usage', contextUsagePercentage: contextPct(usage) });
      }

      const content = message['content'];
      if (!Array.isArray(content)) return;

      for (const block of content) {
        const b = block as Record<string, unknown>;
        const btype = b['type'] as string | undefined;

        // text and thinking blocks are already streamed via stream_event
        // content_block_delta envelopes; emitting them again here would
        // duplicate every assistant message in the transcript.
        if (btype === 'tool_use') {
          const id = (b['id'] as string | undefined) ?? '';
          const name = (b['name'] as string | undefined) ?? '';
          const input = (b['input'] ?? {}) as Record<string, unknown>;
          const detail = extractToolUsePurpose(input)
            ?? Array.from(JSON.stringify(input)).slice(0, 200).join('');
          taskPlan.onToolUse(id, name, input);

          // A parent-level `Task` (newer CLI: `Agent`) spawns a subagent. Seed
          // the roster from its input (subagent_type / description / prompt) so
          // forwarded subagent frames — which arrive next — have somewhere to
          // land. The Task chip itself still renders inline (below) marking the
          // spawn point in the parent transcript.
          if (!(id && options.redirectsSubagent?.(id, name))) subagents.onParentToolUse(id, name, input);
          // The input is whole now; the call has not run yet (it may wait for approval).
          const call = { toolCallId: id, title: name, status: 'pending', detail, input, ...claudeToolIdentity(name) };
          emit(streamedToolUseIds.has(id) ? toolCalls.update(call) : toolCalls.call(call));
        }
      }

      return;
    }

    // stream_event envelope (partial streaming deltas)
    if (type === 'stream_event') {
      const event = env['event'] as Record<string, unknown> | undefined;
      if (!event) return;

      const evtype = event['type'] as string | undefined;
      if (evtype === 'message_start') {
        const message = event['message'] as Record<string, unknown> | undefined;
        if (typeof message?.['model'] === 'string') modelName = message['model'];
        latestUsage = messageUsage(message?.['usage']);
        if (latestUsage) emit({ kind: 'context_usage', contextUsagePercentage: contextPct(latestUsage) });
        // A new turn is starting. Reset the per-turn block-index trackers so
        // the first text/thinking block in the new turn doesn't accidentally
        // share an index with the previous turn (Claude restarts indices at
        // 0 each turn). Without this, two consecutive turns whose text is
        // both at idx=1 produce no \n\n between them, and weaveToolCalls
        // can't find a safe boundary to slice — every tool chip from the
        // previous turn snaps forward to end-of-message.
        if (lastTextIndex !== null) {
          // The previous turn produced text. Insert a paragraph break so the
          // next turn's text doesn't visually run into it AND so chip-weaver
          // has a boundary to slice at.
          emit({ kind: 'chunk', text: '\n\n' });
        }
        lastTextIndex = null;
        lastThinkingIndex = null;
        return;
      }
      if (evtype === 'message_delta' && latestUsage) {
        const usage = event['usage'] as Record<string, unknown> | undefined;
        const output = usage?.['output_tokens'];
        if (typeof output === 'number' && Number.isFinite(output) && output >= 0) {
          latestUsage = { ...latestUsage, output_tokens: output };
          emit({ kind: 'context_usage', contextUsagePercentage: contextPct(latestUsage) });
        }
        return;
      }
      if (evtype === 'content_block_start') {
        // Claude CLI emits this the moment the model commits to a new
        // content block. For tool_use we use it as the inline emit point so
        // the chip lands at the offset where the model actually decided to
        // call a tool — without this, every chip pools at end-of-message
        // because the trailing `assistant` envelope arrives after all text
        // has streamed.
        const block = event['content_block'] as Record<string, unknown> | undefined;
        if (block && block['type'] === 'tool_use') {
          const id = (block['id'] as string | undefined) ?? '';
          const name = (block['name'] as string | undefined) ?? '';
          if (id) {
            streamedToolUseIds.add(id);
            emit(toolCalls.call({
              toolCallId: id,
              title: name,
              // input is empty here — partial JSON streams in via
              // input_json_delta and the final assistant envelope backfills
              // the full input as `detail` via tool_call_update.
              detail: '',
              ...claudeToolIdentity(name),
            }));
          }
        }
        return;
      }

      if (evtype === 'content_block_delta') {
        const delta = event['delta'] as Record<string, unknown> | undefined;
        if (!delta) return;

        const blockIndex =
          typeof event['index'] === 'number' ? (event['index'] as number) : null;

        const dtype = delta['type'] as string | undefined;
        if (dtype === 'text_delta') {
          const text = (delta['text'] as string | undefined) ?? '';
          if (text) {
            if (
              blockIndex !== null &&
              lastTextIndex !== null &&
              blockIndex !== lastTextIndex
            ) {
              emit({ kind: 'chunk', text: '\n\n' });
            }
            lastTextIndex = blockIndex;
            emit({ kind: 'chunk', text });
          }
        } else if (dtype === 'thinking_delta') {
          const thinking = (delta['thinking'] as string | undefined) ?? '';
          if (thinking) {
            if (
              blockIndex !== null &&
              lastThinkingIndex !== null &&
              blockIndex !== lastThinkingIndex
            ) {
              emit({ kind: 'thought', text: '\n\n' });
            }
            lastThinkingIndex = blockIndex;
            emit({ kind: 'thought', text: thinking });
          }
        }
      }

      return;
    }

    // user envelope — tool_result correlation
    if (type === 'user') {
      const message = env['message'] as Record<string, unknown> | undefined;
      if (!message) return;

      const content = message['content'];
      if (!Array.isArray(content)) return;

      const output = singleToolOutput(env, content);
      for (const block of content) {
        const b = block as Record<string, unknown>;
        if (b['type'] === 'tool_result') {
          const toolUseId = (b['tool_use_id'] as string | undefined) ?? '';
          const resultContent = b['content'] ?? '';
          emit(toolCalls.update({
            toolCallId: toolUseId,
            status: b['is_error'] ? 'failed' : 'completed',
            // The model already has this result from the CLI; only the chip's copy drops its images.
            output: truncateToolOutput(omitInlineImages(resultContent)),
          }));

          const change = claudeFileChange(subagents.toolNameForId(toolUseId), b, output);
          if (change) emit(change);
          const plan = taskPlan.onToolResult(env, toolUseId, !!b['is_error'], typeof resultContent === 'string' ? resultContent : JSON.stringify(resultContent));
          if (plan) emit({ kind: 'plan', entries: plan });

          // Parent-level tool_result for an Agent call = its hand-back.
          subagents.onParentToolResult(b, env);
        }
      }

      return;
    }

    // result envelope — end of turn
    if (type === 'result') {
      const subtype = (env['subtype'] as string | undefined) ?? '';
      const contextWindow = reportedContextWindow(env, modelName);
      if (contextWindow !== undefined) contextWindows.set(modelName, contextWindow);

      const failed = subtype !== 'success' || env['is_error'] === true;

      // The CLI runs a queued steer as its own turn right after this one:
      // the host's turn goes on (see TranslatorOptions.holdTurnEnd). A failed
      // result ends it: the session withdraws the steer at turn_end.
      if (!failed && options.holdTurnEnd?.()) {
        carriedTokens = addTokens(carriedTokens, resultTokens(env['usage']));
        return;
      }

      // Safety: never leave a subagent pinned on "working" past the turn
      // (e.g. a missed hand-back). Emit before turn_end.
      subagents.endTurn();

      if (!failed) {
        // A session with an outputFormat: the turn's structured output (claudeSdkTransport).
        endTurnSummary(resultTokens(env['usage']), 'structured_output' in env ? env['structured_output'] ?? null : undefined);
      } else {
        emitUsageSummary(resultTokens(env['usage']));
        const apiError = pendingApiError;
        pendingApiError = undefined;
        const text = subtype === 'success'
          ? (typeof env['result'] === 'string' && env['result'].trim()
            ? env['result'].slice(0, 1000) : `Claude API error (${apiError ?? 'unknown'})`)
          : claudeResultErrorText(env);
        // A usage limit, not a passing 429: the CLI's wording says so, or the
        // subscription reported the limit refusing requests. Its reset comes
        // only from that report (SDKRateLimitInfo.resetsAt).
        const limited = claudeUsageLimitText(text) || (apiError === 'rate_limit' && rejectedLimit !== null);
        const resetsAt = limited ? providerResetAt(rejectedLimit?.resetsAt) : undefined;
        const code = limited ? TURN_ERROR_CODES.providerLimited : apiError ?? providerBoundaryErrorCode(text) ?? (subtype || 'error');
        emit({ kind: 'runtime_error', error: text, code, ...claudeApiErrorCategory(apiError), ...(resetsAt !== undefined ? { resetsAt } : {}) });
        emit({ kind: 'turn_end', stopReason: 'error' });
      }

      return;
    }
  }

  return {
    feed,
    startTurn,
    getSessionId: () => claudeSessionId,
    getForkAnchor: () => forkAnchor,
    hasBackgroundSubagents: () => subagents.hasBackgroundWork(),
    pendingBackgroundSubagents: () => subagents.pendingBackground(),
    takeCompaction: () => { const taken = compaction; compaction = null; return taken; },
    releaseHeldTurn,
    forgetMcpReports: () => reportedMcp.clear(),
  };
}
