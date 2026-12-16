/**
 * A Claude session's CLI process once it runs: writing its input, its SDK
 * task controls, reading its stderr, failing it, retiring it (with what goes
 * with it: pending questions, steers, background work, its slot and
 * translator) and disposing of the session.
 */
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { providerBoundaryErrorCode } from '../../core/providerTurnError';
import { killProcessTree, stopProcessTree } from '../../core/processTree';
import type { BackgroundTaskOutput } from 'michi-shared';
import { withDeadline } from '../../core/runtimeLifecycle';
import { SDK_CONTROL_TIMEOUT_MS } from './claudeSessionTypes';
import { claudeLacksRestrictedFlag, claudeLacksToolsFlag } from './claudeMcpConfig';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { disposeSlot } from './claudeSessionMcp';

type ProcessCore = ClaudeSessionCore;

export function clearInteractions(s: ProcessCore): void {
  s.pendingPermissions.cancelAll();
  for (const entry of s.pendingUserInputs.values()) entry.resolve(null);
  s.pendingUserInputs.clear();
}

export function retireProcess(s: ProcessCore): Promise<void> {
  if (s.retirement) return s.retirement;
  const child = s.child;
  const transport = s.transport;
  const queue = s.queue;
  const exit = s.exitPromise;
  if (s.state !== 'disposed') s.state = 'crashed';
  clearInteractions(s);
  // Steers the process had not started go with it.
  s.pendingSteers.clear();
  s.heldTurnEnd = false;
  // Background agents run inside the process and end with it; nothing
  // will report their outcome (the tracker goes with the translator), so
  // they are recorded as ended before the synthetic turn_end below.
  s.background.endSubagents();
  s.background.endTasks();
  return s.retirer.run(async () => {
    try {
      if (child) {
        await stopProcessTree(child, exit, {
          softSignal: 'SIGINT',
          softTimeoutMs: s.options.limits.disposeTermTimeoutMs,
          killTimeoutMs: s.options.limits.disposeKillTimeoutMs,
          unconfirmedMessage: 'Claude process exit could not be confirmed. Original session retained; retry after it stops.',
        }, killProcessTree);
      }
      transport?.close();
      await disposeSlot(s);
      if (s.child === child) {
        s.transport = null;
        s.child = null;
        s.skills.stopFollowing();
        s.markTranslatorTurnStart = null;
        s.forgetTranslatorMcpReports = null;
        s.getNativeForkAnchor = null;
        s.translatorHasBackgroundSubagents = null;
        s.translatorPendingBackgroundSubagents = null;
        s.background.nativeBackgroundTasks = new Set();
        s.takeTranslatorCompaction = null;
        s.releaseHeldTurn = null;
      }
      if (s.state === 'disposed') s.fireDisposedCallback();
    } finally {
      queue.push({ kind: 'turn_end', stopReason: s.turnAbort?.signal.aborted ? 'cancelled' : 'error' });
      queue.dispose();
    }
  });
}

export function failProcess(s: ProcessCore, error: Error): void {
  // Before anything else: a failed assistant process runs no more tools.
  s.assistantInitVerified = false;
  if (s.state === 'disposed' || s.state === 'crashed') return;
  s.lastFailure = error.message;
  s.lastGuardError = s.host.profile.isGuardError?.(error) ? error : null;
  s.host.observability.log('error', 'chat', 'claude process failed', {
    nodeId: s.nodeId,
    sessionId: s.id,
    nativeSessionId: s.externalSessionId,
    pid: s.child?.pid,
    resumePending: s.resumePending,
    error: error.message,
  });
  s.queue.push({ kind: 'runtime_error', error: error.message, code: providerBoundaryErrorCode(error) });
  void retireProcess(s).catch(() => {});
}

export function sendInput(s: ProcessCore, message: SDKUserMessage): void {
  if (!s.transport) throw new Error('Claude SDK input connection is unavailable. Original session retained.');
  s.transport.send({ ...message, session_id: s.externalSessionId ?? '' });
}

export function handleStderr(s: ProcessCore, chunk: string): void {
  const trimmed = chunk.trim();
  if (!trimmed) return;
  s.host.observability.log('warn', 'chat', 'claude stderr', {
    nodeId: s.nodeId, sessionId: s.id, pid: s.child?.pid,
    resumePending: s.resumePending, stderr: trimmed.slice(0, 2_000),
  });
  if (s.host.profile.isRestricted(s.toolProfile) && claudeLacksToolsFlag(trimmed)) {
    failProcess(s, new Error('This Claude Code has no --tools option, which the Michi assistant needs to run without built-in tools. Update Claude Code, or choose Codex or Pi for the assistant.'));
    return;
  }
  if (s.host.profile.isRestricted(s.toolProfile) && claudeLacksRestrictedFlag(trimmed)) {
    failProcess(s, new Error('This Claude Code has no --restricted option, which the Michi assistant runs with. Update Claude Code, or choose Codex or Pi for the assistant.'));
    return;
  }
  const warning = s.options.stderrWarning?.(trimmed);
  if (warning && !s.stderrWarningsSent.has(warning.message)) {
    s.stderrWarningsSent.add(warning.message);
    s.queue.push({ kind: 'warning', ...warning });
  }
}

/**
 * Stop one background task (a running Workflow) through the SDK control
 * channel. Unlike a prompt write, a failure here rejects instead of
 * tearing the session down.
 */
export async function stopTask(s: ProcessCore, taskId: string): Promise<void> {
  const transport = s.transport;
  if (!transport || s.state === 'crashed' || s.state === 'disposed') throw new Error('Claude is not running');
  await withDeadline(transport.query.stopTask(taskId), SDK_CONTROL_TIMEOUT_MS, 'Claude did not confirm the stop request');
}

/**
 * The end of one background command's output (a shell or Monitor task of
 * this process), through the SDK control channel.
 */
export async function readTaskOutput(s: ProcessCore, taskId: string): Promise<BackgroundTaskOutput> {
  const transport = s.transport;
  if (!transport || s.state === 'crashed' || s.state === 'disposed') throw new Error('Claude is not running');
  // Not in the SDK's declared Query type; the pinned SDK implements it.
  const query = transport.query as unknown as { getTaskOutput?: (id: string) => Promise<unknown> };
  if (typeof query.getTaskOutput !== 'function') throw new Error('This Claude version cannot read task output');
  const response = await withDeadline(query.getTaskOutput.call(transport.query, taskId), SDK_CONTROL_TIMEOUT_MS, 'Claude did not return the task output');
  const raw = (response && typeof response === 'object' ? response : {}) as { output?: unknown; total_bytes?: unknown; truncated?: unknown };
  const output = typeof raw.output === 'string' ? raw.output : '';
  return {
    output,
    totalBytes: typeof raw.total_bytes === 'number' && Number.isFinite(raw.total_bytes) ? raw.total_bytes : output.length,
    truncated: raw.truncated === true,
  };
}

/** ClaudeSession.dispose: the process, its slot and every pending question go. */
export async function disposeSession(s: ProcessCore): Promise<void> {
  // A prior disposal may have timed out with the process still owned here.
  if (s.disposedCallbackFired) return;
  s.state = 'disposed';
  s.idleGate.open(); // Unblock idle pump so it can check state and exit
  s.queue.dispose();
  s.markTranslatorTurnStart = null;
  s.translatorHasBackgroundSubagents = null;

  // Reject pending permissions
  s.pendingPermissions.cancelAll();

  // Reject pending user inputs
  for (const [, entry] of s.pendingUserInputs) entry.resolve(null);
  s.pendingUserInputs.clear();

  s.turnAbort?.abort();
  await retireProcess(s);

  await disposeSlot(s);

  s.fireDisposedCallback();
}
