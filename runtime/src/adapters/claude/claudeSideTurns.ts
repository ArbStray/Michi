/**
 * The turns of a Claude session that are no conversation turn: the warm
 * pool's init without a model call, native compaction (/compact) and the
 * host's command bridge over SDK controls.
 */
import { compactionAdmission } from '../../core/turnAdmission';
import { randomUUID } from 'node:crypto';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { formatTokenCount } from 'michi-shared';
import type { CompactResult } from '../../contract/types';
import { ownerMode } from '../../contract/host';
import { withDeadline } from '../../core/runtimeLifecycle';
import { SDK_CONTROL_TIMEOUT_MS, type SessionState } from './claudeSessionTypes';
import { userEnvelope } from './claudeUserMessages';
import type { ClaudeSessionCore } from './claudeSessionCore';
import { sendInput } from './claudeSessionProcess';

type SideCore = ClaudeSessionCore;

/**
 * Trigger system/init without invoking the model.
 *
 * Writes a stream-json user envelope with `shouldQuery: false`. Claude
 * pays the ~7s cli init cost (auth, system-prompt parsing, internal state
 * setup), then closes the turn with `result/success` — no `assistant`
 * envelope is emitted and no Anthropic API call is made.
 *
 * Used by ClaudeWarmPool to pre-warm sessions in the background so the
 * user's first real message hits a session that has already paid init.
 *
 * Resolves when the synthetic `turn_end` arrives. Rejects only if called
 * on a disposed or crashed session.
 */
export async function warmInit(s: SideCore): Promise<void> {
  if (s.state === 'disposed' || s.state === 'crashed') {
    throw new Error(`warmInit on ${s.state} session`);
  }

  // See send(): a concurrent warm-init that loses leaves the active owner alone.
  s.takeTurn('warm');
  try {
    s.lastUsedAt = Date.now();
    s.state = 'in_turn';
    s.markTranslatorTurnStart?.();

    // Direct stream-json envelope (not via userEnvelope helper) because we
    // need the `shouldQuery: false` field. Verified empirically: claude
    // emits system/init + result/success with NO assistant envelope.
    const envelope: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: '__michi:warm__' },
      shouldQuery: false,
      parent_tool_use_id: null,
      session_id: s.externalSessionId ?? '',
      uuid: randomUUID(),
    };
    sendInput(s, envelope);

    // Drain until the synthetic turn_end the translator emits from
    // result/success. Every event is discarded — warm produces no visible
    // output, and the dummy turn intentionally does not write to history.
    for await (const ev of s.queue.drainUntilTurnEnd()) {
      void ev;
    }

    const stateAfterWarm = s.state as SessionState;
    if (stateAfterWarm !== 'crashed' && stateAfterWarm !== 'disposed') {
      s.state = 'idle';
    }
    s.lastUsedAt = Date.now();
  } finally {
    // The warm turn's events were discarded, MCP failures included: the
    // first real turn's init must report them.
    s.forgetTranslatorMcpReports?.();
    s.releaseTurn();
  }
}

/**
 * Native compaction: Claude Code's /compact, sent as an SDK user message
 * between turns. Resolves when its result arrives, with the context size
 * before and after from compact_boundary.
 */
export async function compact(s: SideCore, instructions?: string): Promise<CompactResult> {
  if (s.host.profile.isRestricted(s.toolProfile) || ownerMode(s.owner) !== 'interactive') {
    return { started: false, detail: 'unsupported' };
  }
  if (compactionAdmission(s.turnActivity, { compactDuringTurn: false }) === 'busy') {
    return { started: false, detail: 'Wait for the active turn to finish before compacting.' };
  }
  if (s.resumePending) {
    return { started: false, detail: 'Send a message first: Claude restores this conversation on its next turn.' };
  }
  if (s.state !== 'idle' || !s.transport || !s.externalSessionId) {
    return { started: false, detail: 'Claude has no conversation to compact yet.' };
  }
  s.takeTurn('compact');
  try {
    s.lastUsedAt = Date.now();
    s.state = 'in_turn';
    s.markTranslatorTurnStart?.();
    s.takeTranslatorCompaction?.();
    const text = instructions?.trim() ? `/compact ${instructions.trim().replace(/\s+/g, ' ')}` : '/compact';
    sendInput(s, userEnvelope(text));
    let stopReason: string | undefined;
    // Compaction is no conversation turn: its frames are not shown.
    for await (const ev of s.queue.drainUntilTurnEnd()) {
      if (ev.kind === 'turn_end') stopReason = ev.stopReason;
    }
    const compaction = s.takeTranslatorCompaction?.() ?? null;
    const stateAfter = s.state as SessionState;
    if (stateAfter !== 'crashed' && stateAfter !== 'disposed') s.state = 'idle';
    s.lastUsedAt = Date.now();
    if (stopReason !== 'end_turn' || compaction?.result === 'failed' || compaction?.postTokens === undefined) {
      return { started: false, detail: compaction?.error ? `Compaction failed: ${compaction.error}` : 'Claude did not compact the conversation.' };
    }
    return { started: true, completed: true,
      detail: compaction.preTokens !== undefined
        ? `Compacted ${formatTokenCount(compaction.preTokens)} → ${formatTokenCount(compaction.postTokens)} tokens.`
        : `Compacted to ${formatTokenCount(compaction.postTokens)} tokens.` };
  } finally {
    s.releaseTurn();
  }
}

/** Host command bridge over official SDK controls; these are not TUI pages. */
export async function executeCommand(s: SideCore, command: string, args?: Record<string, unknown>): Promise<{ success: boolean; message?: string; data?: unknown }> {
  if (s.turn || s.state === 'in_turn') throw new Error('Wait for the active turn to finish before executing a command.');
  if (s.state !== 'idle' || !s.transport) return { success: false, message: 'Claude session is not connected.' };
  const query = s.transport.query;
  if (command === 'model' && typeof args?.value === 'string' && args.value.trim()) {
    await s.setModel(args.value.trim());
    return { success: true, message: `Model changed to ${s.currentModelId}.` };
  }
  s.takeTurn('command');
  try {
    if (command === 'status') return { success: true, message: 'Claude session status', data: {
      engine: 'Claude Agent SDK', state: s.state, sessionId: s.externalSessionId,
      model: s.currentModelId, permissionMode: s.modes.nativePermissionMode,
      mcp: await withDeadline(query.mcpServerStatus(), SDK_CONTROL_TIMEOUT_MS, 'Claude status timed out'),
    } };
    if (command === 'model') return { success: true, data: { current: s.currentModelId,
      models: await withDeadline(query.supportedModels(), SDK_CONTROL_TIMEOUT_MS, 'Claude model list timed out') } };
    if (command === 'context') return { success: true, data: await withDeadline(query.getContextUsage({ detail: 'summary' }), SDK_CONTROL_TIMEOUT_MS, 'Claude context timed out') };
    if (command === 'mcp') return { success: true, data: await withDeadline(query.mcpServerStatus(), SDK_CONTROL_TIMEOUT_MS, 'Claude MCP status timed out') };
    return { success: false, message: `/${command} is not available through the Claude SDK command bridge.` };
  } finally { s.releaseTurn(); }
}
