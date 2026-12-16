/**
 * Starting a Claude session's CLI process: a fresh one (or a native fork),
 * a resume of its native session, and the spawn they share, which wires the
 * process's frames to the session (its identity on init, the assistant's
 * init check, steers, skills, background work, permission mode) and starts
 * the idle pump.
 */
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { assertToolCatalog, catalogUnavailable } from '../../core/restrictedCatalog';
import type { NormalizedEvent } from '../../contract/events';
import { ownerMode } from '../../contract/host';
import { NativeResumeUnavailableError } from '../../contract/errors';
import { EventQueue } from '../../core/eventQueue';
import { isInteractiveOwner } from './claudeOwner';
import { claudeSpawnPolicy } from './claudeRestrictedProfile';
import { createClaudeSdkTransport } from './claudeSdkTransport';
import { createTranslator } from './claudeEventTranslator';
import { claudeCodeModeScripts } from './claudeCodeMode';
import { claudeInitCatalog } from './claudeMcpConfig';
import { NO_CLAUDE_SKILL_LIBRARY, readClaudeSkillLibrary } from './claudeSkills';
import type { SessionState } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { authorizeSdkTool, nativeSubagentRedirect, sdkBuiltinTools } from './claudeToolGate';
import { createProcessMcpSlot, disposeSlot } from './claudeSessionMcp';
import { chatPromptCacheTtl, claudeSpawnEnvOverrides, effortFor, spawnCodeMode } from './claudeSpawnOptions';
import { checkAndRepairJsonl, liveTranscript } from './claudeTranscripts';
import { failProcess, handleStderr, retireProcess } from './claudeSessionProcess';
import { withdrawPendingSteers } from './claudeSessionCancel';
import { startIdlePump } from './claudeIdlePump';

type SpawnCore = ClaudeSessionCore;

export async function spawnFresh(s: SpawnCore, forkFrom?: string): Promise<void> {
  if (s.retirement) await s.retirement;
  if (s.child) await retireProcess(s);
  s.turnAbort?.signal.throwIfAborted();
  if (s.state === 'disposed') throw new Error('Claude session was disposed during startup');
  const tSpawnFresh = s.perf.now();
  s.perf.mark('claude:spawn_fresh_start', { sid: s.id });
  const mcpConfig = createProcessMcpSlot(s);
  // claude --session-id requires UUID format; michi nodeIds don't conform.
  // The placeholder is overwritten when system/init reports the real session_id.
  const sessionId = randomUUID();
  // Pin the CHILD identity before init, never the source token. Forking must
  // not repair, append to, or publish the parent's JSONL as the child's state.
  let forkBoundaryAt: string | null = null;
  if (forkFrom) {
    s.externalSessionId = sessionId;
    forkBoundaryAt = new Date().toISOString();
    if (ownerMode(s.owner) === 'interactive') {
      s.host.bindings.forkAnchors.saveClaudeForkBoundary({ nodeId: s.nodeId, nativeSessionId: sessionId, boundaryAt: forkBoundaryAt });
    }
  }
  await doSpawn(s, { sessionId, resumeSessionId: forkFrom, forkSession: !!forkFrom, mcpConfig, forkBoundaryAt });
  s.perf.measure('claude:spawn_fresh', tSpawnFresh, { sid: s.id });
}

export async function spawnResume(s: SpawnCore, externalSessionId: string): Promise<void> {
  if (s.ephemeral) throw new NativeResumeUnavailableError('An ephemeral Claude session is never resumed');
  if (s.retirement) await s.retirement;
  if (s.child) await retireProcess(s);
  s.turnAbort?.signal.throwIfAborted();
  if (s.state === 'disposed') throw new Error('Claude session was disposed during startup');
  // The caller supplied a validated opaque resume token. Retain it before
  // the CLI emits its next system/init envelope so crash/cancel recovery can
  // immediately describe the native state.
  s.externalSessionId = externalSessionId;
  // Invariant 4: JSONL tail integrity check
  checkAndRepairJsonl(s, s.cwd, externalSessionId, s.ownerUserId);

  // Dispose the old slot before creating a new one (each process needs a fresh slot).
  await disposeSlot(s);
  s.turnAbort?.signal.throwIfAborted();
  if (s.getState() === 'disposed') throw new Error('Claude session was disposed during startup');

  const mcpConfig = createProcessMcpSlot(s);
  const forkBoundaryAt = ownerMode(s.owner) === 'interactive'
    ? s.host.bindings.forkAnchors.readClaudeForkBoundary(s.nodeId, externalSessionId)
    : null;
  await doSpawn(s, { resumeSessionId: externalSessionId, mcpConfig, forkBoundaryAt });
}
/**
 * `forkBoundaryAt`: when this chat's native session was forked from its
 * parent's (ClaudeForkBoundary). The CLI then leaves out the background
 * work launched before it when it reports what a previous process left
 * unfinished: that work runs in the parent and reports there.
 */
export async function doSpawn(s: SpawnCore, opts: {
  sessionId?: string; resumeSessionId?: string; forkSession?: boolean; mcpConfig: string; forkBoundaryAt?: string | null;
}): Promise<void> {
  s.turnAbort?.signal.throwIfAborted();
  if (s.state === 'disposed') throw new Error('Claude session was disposed during startup');
  s.state = 'spawning';
  s.resumePending = !!opts.resumeSessionId;
  s.forkUnstarted = !!opts.forkSession;
  // The level is per process: a new one starts with no background tasks.
  s.background.nativeBackgroundTasks = new Set();
  s.assistantInitVerified = false;
  s.lastFailure = null;
  s.lastGuardError = null;

  // Reset queue for new spawn
  s.queue.dispose();
  s.queue = new EventQueue((idleMs) => {
    if (s.state === 'idle' || s.state === 'in_turn') {
      s.queue.push({ kind: 'heartbeat', idleMs });
    }
  });
  const queue = s.queue;
  const isCurrent = () => s.queue === queue && s.state !== 'crashed' && s.state !== 'disposed';
  s.background.beginProcess();

  const forward = (ev: NormalizedEvent) => {
    if (!isCurrent()) return;
    if (s.turnAbort?.signal.aborted && (ev.kind === 'mcp_server_error' || ev.kind === 'runtime_error'
      || ev.kind === 'retry_start' || ev.kind === 'retry_end'
      || (ev.kind === 'warning' && ev.source === 'claude-cli'))) return;
    // Drive the idle transition from the claude process's own end-of-turn
    // signal (the `result` envelope, which the translator turns into
    // turn_end) rather than from whether the HTTP consumer drains the
    // generator. The /chats/:id/message route breaks its for-await on
    // turn_end, which invokes the generator's .return() and unwinds straight
    // to send()'s finally — skipping the post-loop `state = 'idle'`
    // assignment. That left every finished session pinned in `in_turn`
    // forever, and reclaimActiveSession only reclaims idle/crashed/disposed,
    // so the slots were never reclaimable (→ ClaudeConcurrencyError 503s with
    // only a few sessions actually busy). Flipping here decouples liveness
    // from the consumer. Guarded on `in_turn` so synthetic turn_ends pushed
    // on crash/exit (state already 'crashed') don't get clobbered to idle.
    if (ev.kind === 'turn_end' && s.state === 'in_turn') {
      s.state = 'idle';
      s.lastUsedAt = Date.now();
      if (s.turn) s.turn.nativeEnded = true;
    }
    if (ev.kind === 'turn_end' && s.skills.skillReloadPending && s.transport) s.skills.reload(s.transport);
    if (ev.kind === 'turn_end') s.settleInterrupt?.();
    if (ev.kind === 'turn_end') {
      s.heldTurnEnd = false;
      // A turn that failed with a steer still queued: withdraw it rather
      // than let it start a turn of its own (Stop withdraws it itself).
      if (s.pendingSteers.size > 0 && !s.turnAbort?.signal.aborted) void withdrawPendingSteers(s);
    }
    s.queue.push(ev.kind === 'turn_end' && s.turnAbort?.signal.aborted
      ? { ...ev, stopReason: 'cancelled' } : ev);
  };
  // Code Mode scripts, which the SDK stream leaves out, as rows of their own.
  const scripts = claudeCodeModeScripts(() => liveTranscript(s), forward);
  const translator = createTranslator(forward, {
    observability: s.host.observability,
    // Background agents live in this process; retireProcess withdraws them.
    onBackgroundSubagents: (ids, running) => { if (isCurrent()) s.background.reportSubagents(ids, running); },
    redirectsSubagent: (id, name) => nativeSubagentRedirect(s, id, name) !== null,
    declinedToolCall: (id) => s.declinedToolUses.has(id),
    // A steer the CLI has not started when this result arrives runs as its
    // own CLI turn next; the host's turn goes on until that one ends.
    holdTurnEnd: () => {
      const hold = isCurrent() && s.state === 'in_turn' && s.pendingSteers.size > 0
        && !!s.turnAbort && !s.turnAbort.signal.aborted;
      if (hold) s.heldTurnEnd = true;
      return hold;
    },
  });
  s.markTranslatorTurnStart = translator.startTurn;
  s.forgetTranslatorMcpReports = translator.forgetMcpReports;
  s.getNativeForkAnchor = translator.getForkAnchor;
  s.translatorHasBackgroundSubagents = translator.hasBackgroundSubagents;
  s.translatorPendingBackgroundSubagents = translator.pendingBackgroundSubagents;
  s.takeTranslatorCompaction = translator.takeCompaction;
  s.releaseHeldTurn = translator.releaseHeldTurn;
  s.pendingSteers.clear();
  s.turnSteers.clear();
  s.heldTurnEnd = false;
  s.nativeCapabilities = new Set();
  s.authRetryPending = false;

  const onMessage = (envelope: Record<string, unknown>) => {
      if (!isCurrent()) return;
      s.background.backgroundCommands.observe(envelope);
      // msg_lifecycle_v1: the CLI reports each uuid-stamped user message
      // as queued, started (taken into a turn), completed or cancelled.
      if (envelope.type === 'command_lifecycle') {
        const uuid = envelope.command_uuid;
        if (typeof uuid !== 'string' || envelope.state === 'queued' || !s.pendingSteers.delete(uuid)) return;
        if (envelope.state === 'started') s.heldTurnEnd = false;
        // The CLI dropped the steer a held turn was waiting for: no CLI
        // turn follows, so the held result ends the host's turn after all.
        else if (s.heldTurnEnd && s.pendingSteers.size === 0 && !s.turnAbort?.signal.aborted) {
          s.heldTurnEnd = false;
          translator.releaseHeldTurn();
        }
        return;
      }
      // The whole command table again, after skills or plugins changed.
      if (envelope.type === 'system' && envelope.subtype === 'commands_changed') {
        if (s.transport) s.skills.observeCommands(s.transport, envelope.commands, true);
        return;
      }
      if (envelope.type === 'system' && envelope.subtype === 'background_tasks_changed') {
        s.background.observeNativeTasks(envelope.tasks);
        return;
      }
      if (envelope.type === 'system' && envelope.subtype === 'api_retry' && envelope.error === 'authentication_failed') {
        // Let the CLI's first retry renew expired credentials unseen; fail
        // fast if its credentials are still rejected, rather than back off.
        if (s.authRetryPending) {
          failProcess(s, new Error('Claude authentication failed. Refresh the CLI credentials and retry; the original session is retained.'));
          return;
        }
        s.authRetryPending = true;
        s.host.observability.log('info', 'chat', 'claude authentication retry', {
          nodeId: s.nodeId,
          sessionId: s.id,
          attempt: typeof envelope.attempt === 'number' ? envelope.attempt : undefined,
        });
        return;
      }
      if (['assistant', 'stream_event', 'result'].includes(String(envelope.type))) s.authRetryPending = false;
      const isInit = envelope['type'] === 'system' && envelope['subtype'] === 'init';
      if (s.resumePending && !isInit) {
        if (['assistant', 'stream_event', 'result'].includes(String(envelope['type']))) {
          failProcess(s, new Error('Claude native restore produced output before confirming its session identity. Original session retained; please retry.'));
        }
        return;
      }
      // The Michi assistant's process may not answer before its init has
      // been checked: on a new spawn as on a restore.
      if (!isInit && s.host.profile.isRestricted(s.toolProfile) && !s.assistantInitVerified) {
        if (['assistant', 'stream_event', 'result'].includes(String(envelope['type']))) {
          failProcess(s, catalogUnavailable(s.host, s.runtimeId, s.host.profile.toolset?.(s.toolProfile) ?? 'restricted',
            'Claude Code answered before reporting its tools and settings'));
        }
        return;
      }
      // Invariant 6: persist external_session_id on init before forwarding events
      if (isInit) {
        if (!s.initSeenThisTurn && s.stdinWriteAt) {
          s.initSeenThisTurn = true;
          s.perf.measure('claude:stdin_to_cli_init', s.stdinWriteAt, { sid: s.id });
        }
        const sessionId = envelope['session_id'];
        if (typeof sessionId !== 'string' || !sessionId.trim()) {
          failProcess(s, new Error('Claude initialization did not provide a valid session identity. Original session retained; please retry.'));
          return;
        }
        if (s.externalSessionId && s.externalSessionId !== sessionId) {
          failProcess(s, new Error('Claude native resume returned a different session identity. Original binding retained; please retry.'));
          return;
        }
        // A Meta agent process must report only its toolset's Michi tools,
        // Michi's MCP server alone and no bypass (assistant/policy.ts).
        // Init leads the first turn's output; any tool call that turn makes
        // meanwhile is denied by the PreToolUse hook and canUseTool anyway.
        if (s.host.profile.isRestricted(s.toolProfile)) {
          try {
            assertToolCatalog(s.host, { runtimeId: s.runtimeId, profile: s.toolProfile, observed: claudeInitCatalog(envelope) });
          } catch (error) {
            failProcess(s, error as Error);
            return;
          }
          s.assistantInitVerified = true;
        }
        // Keep the native token available for retry even when its DB write fails.
        s.externalSessionId = sessionId;
        const capabilities = envelope['capabilities'];
        if (Array.isArray(capabilities)) {
          s.nativeCapabilities = new Set(capabilities.filter((value): value is string => typeof value === 'string'));
        }
        // Recorded synchronously, before this envelope reaches the
        // translator: a throw stops the process before any event of it.
        if (s.persistNativeIdentity && isInteractiveOwner(s.owner)) {
          try {
            s.host.bindings.recordNativeSessionId(s.owner, sessionId);
          } catch (err) {
            failProcess(s, new Error(`Claude session identity could not be persisted: ${err instanceof Error ? err.message : String(err)}. Native identity retained in memory; please retry.`));
            return;
          }
        }
        if (s.initTimer) clearTimeout(s.initTimer);
        s.initTimer = undefined;
        if (s.resumePending) {
          s.host.observability.log('info', 'chat', 'claude native restore initialized', {
            nodeId: s.nodeId,
            sessionId: s.id,
            nativeSessionId: sessionId,
            durationMs: Math.round(s.perf.now() - s.stdinWriteAt),
          });
        }
        if (s.resumePending) queue.push({ kind: 'retry_end' });
        s.resumePending = false;
        s.forkUnstarted = false;
      } else if (!s.firstModelEnvelopeThisTurn && s.stdinWriteAt) {
        // First non-system envelope after stdin write — Anthropic actually responded.
        s.firstModelEnvelopeThisTurn = true;
        s.perf.measure('claude:stdin_to_first_model_envelope', s.stdinWriteAt, {
          sid: s.id,
          type: envelope['type'] as string | undefined,
        });
      }
      // Workflow progress goes to the workflow hub, never the turn queue.
      s.workflowTap.observe(envelope);
      // The CLI's own permission mode: on init (each turn) and on status
      // when it changes (EnterPlanMode, an approved plan, a set mode).
      if (envelope['type'] === 'system' && (envelope['subtype'] === 'init' || envelope['subtype'] === 'status')
        && typeof envelope['permissionMode'] === 'string') {
        s.modes.observe(envelope['permissionMode'] as PermissionMode);
      }
      scripts.observe(envelope);
      translator.feed(envelope);
  };

  const systemPromptAppend = s.systemPromptAppend || '';

  const tCliSpawn = s.perf.now();
  let child: ChildProcessWithoutNullStreams;
  let transportReady = false;
  let startupError: Error | undefined;
  let skillDir: string | null = null;
  let skillLibrary = NO_CLAUDE_SKILL_LIBRARY;
  try {
    const permissionMode = (s.turnAbort ? s.turnPermissionMode : undefined) ?? s.host.permissions.mode(s.owner, s.ownerUserId);
    // A restricted session (the Michi assistant) never bypasses, has no
    // built-in tools, loads no MCP server but the host's and none of the
    // user's settings (claudeRestrictedProfile.ts).
    const assistant = s.host.profile.isRestricted(s.toolProfile);
    const spawnPolicy = claudeSpawnPolicy(assistant, { ownerMode: ownerMode(s.owner), permissionMode, toolProfile: s.toolProfile });
    // A respawn during planning (a restore, a recovered Stop) keeps planning.
    const spawnMode = s.modes.supported() && s.modes.workMode === 'plan' ? 'plan' as const : spawnPolicy.permissionMode;
    s.modes.nativePermissionMode = spawnMode;
    // Session-scoped in the CLI: every spawn, a resume too, passes it again.
    // Off is sent as well, so a settings file cannot turn it on unseen.
    const ultracode = s.ultracode.desired();
    s.ultracode.wanted = ultracode;
    s.ultracode.native = ultracode;
    s.ultracode.reported = null;
    const bare = ownerMode(s.owner) === 'headless' ? true : s.options.cli().bare;
    s.spawnedBare = bare === true;
    skillDir = s.skills.libraryDir();
    // What the CLI is about to load, for the table it answers initialize with.
    if (skillDir) skillLibrary = await readClaudeSkillLibrary(skillDir);
    // A Stop or dispose while the library was read starts no process.
    s.turnAbort?.signal.throwIfAborted();
    if ((s.state as SessionState) === 'disposed') throw new Error('Claude session was disposed during startup');
    const effort = effortFor(s, s.reasoning, s.ownerUserId);
    s.spawnedEffort = effort;
    const promptCacheTtl = chatPromptCacheTtl(s);
    const codeMode = await spawnCodeMode(s, opts.resumeSessionId);
    s.turnAbort?.signal.throwIfAborted();
    if ((s.state as SessionState) === 'disposed') throw new Error('Claude session was disposed during startup');
    const transport = await createClaudeSdkTransport({
      onMessage,
      onError: (error) => { if (!transportReady) startupError = error; else if (isCurrent()) failProcess(s, error); },
      onStderr: (chunk) => handleStderr(s, chunk),
      spawnEnv: s.options.spawnEnv(),
      binaryPath: s.options.binaryPath(),
      log: (...args) => s.host.observability.log(...args),
      authorize: (name, input, id, signal) => authorizeSdkTool(s, name, input, id, signal),
      elicit: (req, signal) => s.elicit(req, signal),
      preToolUse: (name, input, id, signal) => s.enforceSdkPolicy(name, input, id, signal),
      onAgentToolUse: (agentId, name, input) => s.workflowTap.observeAgentToolUse(agentId, name, input),
      cwd: s.cwd,
      tools: spawnPolicy.tools ? [...spawnPolicy.tools] : sdkBuiltinTools(s),
      ...(spawnPolicy.disallowedTools ? { disallowedTools: [...spawnPolicy.disallowedTools] } : {}),
      // Restricted: mandatory host hooks, and no YOLO switch to bypassPermissions later.
      restricted: assistant || ownerMode(s.owner) === 'headless'
        || (!!s.toolProfile && (!s.toolProfile.assistant || !!s.toolProfile.allowedToolNames)) || !!s.permissionBroker,
      // The user's own settings, hooks, plugins and skills never reach the
      // assistant; nor do the library's (addDirs below).
      ...(spawnPolicy.isolateSettings ? { isolateSettings: true } : {}),
      ...(spawnPolicy.restrictedMode ? { restrictedMode: true } : {}),
      sessionId: opts.sessionId,
      resumeSessionId: opts.resumeSessionId,
      forkSession: opts.forkSession,
      ...(s.ephemeral ? { persistSession: false, quietTelemetry: true } : {}),
      ...(s.outputSchema ? { outputSchema: s.outputSchema } : {}),
      permissionMode: spawnMode,
      mcpConfigInline: opts.mcpConfig,
      ultracode,
      includeHookEvents: false,
      // Surface in-session Task subagents as a live roster (subagent_list_update /
      // subagent_tool_activity) instead of an opaque "Used N tools" chip.
      forwardSubagentText: s.options.cli().forwardSubagentText,
      // Default: let claude auto-discover the user's own MCP servers
      // (~/.claude/settings.json, project .mcp.json, plugin MCPs). __michi_internal__
      // is still injected via --mcp-config so the agent↔Michi protocol (approve,
      // save_artifact, spawn_branches) is always available. The strictMcp flag
      // locks a chat to ONLY __michi_internal__ as well.
      strictMcpConfig: ownerMode(s.owner) === 'headless' || spawnPolicy.strictMcpConfig === true
        || s.options.cli().strictMcp,
      // Bare mode skips SessionStart hooks, plugins, skills, MCP auto-discovery
      // (see ClaudeCliFlags.bare); an Agent Run never needs them.
      bare,
      model: s.model,
      effort,
      ...(promptCacheTtl ? { promptCacheTtl } : {}),
      ...(codeMode !== undefined ? { codeMode } : {}),
      // Opt-in override for multi-profile setups (Michi: agent.claudeConfigDir
      // in ~/.michi/config.json). Undefined for everyone else — claude keeps
      // its ~/.claude default.
      configDir: s.options.configDir?.(),
      systemPromptAppend,
      ...claudeSpawnEnvOverrides({
        autoMemoryOff: s.host.config.features.nativeMemory?.('claude', s.ownerUserId) === false,
        forkBoundaryAt: opts.forkBoundaryAt,
      }),
      // Library skills load with the user's settings. Isolated and bare
      // processes do not load them: the assistant has no library at all,
      // and bare chats and Agent Runs reach it through michi_skills where
      // their tools include it; a skill turn sends the skill's text. One
      // path in every mode, so warm processes keep identical arguments.
      ...(skillDir ? { addDirs: [skillDir] } : {}),
    });
    s.transport = transport;
    child = transport.child;
  } catch (error) {
    await retireProcess(s);
    throw error;
  }
  s.child = child;
  s.host.observability.log('info', 'chat', 'claude process spawned', {
    nodeId: s.nodeId,
    sessionId: s.id,
    nativeSessionId: s.externalSessionId,
    pid: child.pid,
    resume: !!opts.resumeSessionId,
    initTimeoutMs: s.options.limits.initTimeoutMs,
  });
  s.perf.measure('claude:cli_spawn_call', tCliSpawn, {
    sid: s.id,
    pid: child.pid,
    bare: s.options.cli().bare,
  });

  let exitResolve!: () => void;
  s.exitPromise = new Promise<void>((r) => { exitResolve = r; });

  child.on('error', (error: Error) => {
    if (!child.pid) exitResolve();
    if (s.child === child) failProcess(s, error);
  });

  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    exitResolve();
    s.host.observability.log('info', 'chat', 'claude process exited', {
      nodeId: s.nodeId,
      sessionId: s.id,
      pid: child.pid,
      code,
      signal,
      current: s.child === child,
    });
    // Background workflows run inside the CLI process and end with it.
    s.workflowTap.release('The Claude session ended before this workflow finished');
    if (s.child !== child) return;
    // Keep the captured group owned until descendants and MCP are retired.
    // This barrier also gates a native respawn after an unexpected exit.
    void retireProcess(s).catch(() => {});
  });

  transportReady = true;
  if (startupError || child.exitCode != null || child.signalCode != null || s.turnAbort?.signal.aborted || (s.state as SessionState) === 'disposed') {
    await retireProcess(s);
    throw startupError ?? new Error('Claude SDK startup ended before the session was ready');
  }
  // SDK control initialization is separate from native system/init. The
  // latter arrives with the first user message; binding persistence remains
  // gated on that validated identity rather than an allocated placeholder.
  s.state = 'idle';
  startIdlePump(s);
  // Whether this process can run Ultracode (model, workflows) is the CLI's
  // to say; the session state carries it to the chat's indicator.
  // A choice changed while the process started (setUltracode found none) is
  // applied once it is up.
  const spawned = s.transport;
  if (spawned && s.ultracode.supported()) {
    void Promise.resolve(spawned.initialized).then(() => {
      if (s.transport !== spawned) return;
      s.ultracode.sync(spawned);
      void s.ultracode.refreshReport(spawned);
    }, () => {});
  }
  // The skills the chat's menu offers, the library it was given, and its reloads.
  if (spawned) s.skills.follow(spawned, skillDir, skillLibrary);
}
