/**
 * Which approval rules hold for a chat's running turn (design D19, Q26,
 * lane D 2026-11-12; narrowed 2026-11-13). Michi asks by consequence
 * (agents/callConsequence.ts): this module says which turns the consequence
 * rules apply to. Only turns Michi drives or a check-in's own turn: a turn
 * the user sent follows the chat's mode, whatever it read (KiroCrew decides
 * by who started the turn too).
 *
 * - michiDriven: Michi, not the user, sent the turn's message: a follow-up
 *   (`companionSend`), a message relayed from another conversation
 *   (`threadMessage`), or the first message of a conversation Michi started
 *   (start_conversation notes it before the turn starts, and a followed
 *   delegation the user has not written in says so durably). These are the
 *   "work conversations". In Trust and YOLO they follow the mode as the
 *   user's own turns do, so nothing there asks (owner 2026-12-23,
 *   guardForApprovals). In Ask they run without asking, except a dangerous
 *   call that leaves the machine (a push, a deploy, a code review or its
 *   comments, a message or email) and a start of other work. A Bot's
 *   conversation keeps those asks in every mode.
 * - outsideContent: the turn holds Companion material (turnTrust
 *   activeCompanionTaint: its own reads, or what its live session took in
 *   earlier), or read web pages, another MCP server's results or content
 *   passed in from another conversation. Its own shell output does not count.
 *   On its own it guards nothing; a conversation it starts records it
 *   (turnHoldsOutsideContent), which makes that conversation outsideSourced.
 * - outsideSourced: a Michi-driven conversation that started from content
 *   someone else wrote (Companion material, or content passed in with a
 *   message from a turn that held outside content). Sticky for the
 *   conversation; the approval card says so.
 * - background: a check-in's own turn (a check-in node, however the
 *   scheduler's lane or the coordinator started it: check-ins and the work
 *   heartbeat). Nobody is there to answer, so whatever leaves the machine,
 *   or Michi cannot read, or reads credentials is refused rather than asked
 *   (permissionPolicy.backgroundRefusal); its closed toolset holds no such
 *   tool, and its name and settings tools refuse a turn that is not the
 *   user's (companion/tools.ts requireUserTurn).
 * - workflowStep: a step of a plan v2 run (workflow plans, retired; a lane
 *   turn registered before then still reads as one), or
 *   a thread step of a script workflow (services/workflows/): the turn id is
 *   one the run registered in multi_model_turns, never what a
 *   message's metadata claims, so a turn the user sent in a lane's branch
 *   has none. It carries the step's lane access and its autonomy (a plan
 *   v2 run's snapshot, a script step's branch mode), which
 *   permissionPolicy.workflowLaneDecision applies before any other rule, for as long as that turn runs, whatever the run's
 *   status: a stop or a settle does not open a window.
 *
 * Never throws: a read that fails counts as guarded (fail closed), and as a
 * read-only step asking in Ask when it may hide one. No open database guards
 * nothing: no turn, and so no step, can be read or run without one (the
 * backend opens it before any session and closes it after every runtime
 * shut down).
 */

import type { DatabaseSync } from 'node:sqlite';
import { isChatPermissionMode, type ChatPermissionMode } from 'michi-shared';
import { activeCompanionTaint, activeTurnTrust, getTurnTrust, recordUntrustedSource, turnTaintOf, type TrustSource, type TurnRef } from './turnTrust';
import { openDbOrNull, prepareCached } from './db';
import { assistantPurposeOf } from '../assistant/identity';
import { log } from './logger';
import { resolveChatPermissionMode } from './chatPermissions';
import { isBotNode } from './bots/nodeRows';

/** A plan v2 step's rules (see workflowStep above). */
export interface WorkflowStepGuard {
  /** The step's lane: `read-only` may only read; `write` may change the checkout. */
  access: 'read-only' | 'write';
  /** The mode the step asks by: a plan v2 run's snapshot (state.autonomy.mode); a script thread step's branch mode, global setting first. */
  autonomy: ChatPermissionMode;
  /** Null when the step's registration cannot be read. */
  runId: string | null;
  stepId: string | null;
}

export interface TurnGuard {
  michiDriven: boolean;
  outsideContent: boolean;
  outsideSourced: boolean;
  background: boolean;
  workflowStep?: WorkflowStepGuard;
  purposeUnreadable?: true;
}

/** No consequence rule holds: the chat's mode decides everything, as before. */
export const UNGUARDED: TurnGuard = Object.freeze({ michiDriven: false, outsideContent: false, outsideSourced: false, background: false });
const FAIL_CLOSED: TurnGuard = Object.freeze({ michiDriven: true, outsideContent: true, outsideSourced: true, background: false });
/** A check-in's own turn: Michi's, from collector material, with nobody to ask. */
const BACKGROUND: TurnGuard = Object.freeze({ michiDriven: true, outsideContent: true, outsideSourced: true, background: true });

/** Whether any consequence rule holds for the turn: Michi drove it, it is a check-in's own, or a workflow step (outsideSourced implies michiDriven). */
export function isGuarded(guard: TurnGuard): boolean {
  return guard.michiDriven || guard.background || guard.workflowStep !== undefined;
}

/** Undefined when the recorded purpose cannot be read. */
function checkinNode(nodeId: string): boolean | undefined {
  try {
    return assistantPurposeOf(nodeId) === 'checkin';
  } catch {
    return undefined;
  }
}

/** Tools whose output turn trust records as outside content but which only ran a command here. */
const SHELL_SOURCE_TOOLS: ReadonlySet<string> = new Set([
  'bash', 'Bash', 'BashOutput', 'TaskOutput', 'KillShell', 'PowerShell', 'REPL', 'Monitor', 'shell', 'execute_bash', 'run_command', 'execute',
]);

/**
 * The source a message records on the turn it starts when the sending turn
 * held outside content (turnHoldsOutsideContent): the conversation then
 * started, or continued, from content someone else wrote. Beside the
 * untrusted source thread messages already record (threadMessageWakes.ts),
 * which any command output of the sender's sets too.
 */
export const PASSED_OUTSIDE_TOOL = 'passed_outside';

const outsideSource = (source: TrustSource): boolean => !SHELL_SOURCE_TOOLS.has(source.tool);

/**
 * Whether a turn holds outside content (see outsideContent above): Companion
 * material, its own or (as its chat's running turn) carried from an earlier
 * turn, or web pages, another MCP server's results or passed-in content.
 * Fails closed: true when it cannot be read.
 */
export function turnHoldsOutsideContent(ref: TurnRef): boolean {
  try {
    const taint = turnTaintOf(ref);
    if (taint === 'checkin' || taint === 'collector') return true;
    return getTurnTrust(ref).sources.some(outsideSource);
  } catch {
    return true;
  }
}

/**
 * Records on the turn a message starts (`to`) that it came from a turn that
 * held outside content (`fromNodeId`'s). Throws when the write fails: the
 * caller sends nothing then.
 */
export function recordPassedOutsideContent(to: TurnRef, fromNodeId: string, runtimeId: string): void {
  recordUntrustedSource(to, { tool: PASSED_OUTSIDE_TOOL, runtimeId, detail: `from:${fromNodeId}` });
}

// ---------------------------------------------------------------------------
// Turns Michi started (before their first message is on record)
// ---------------------------------------------------------------------------

const MAX_NOTED = 512;
/** nodeId → turnId of a turn Michi is starting there (start_conversation). */
const notedStarts = new Map<string, string>();

/** start_conversation: the conversation's first turn is Michi's, before the delegation that says so is recorded. */
export function noteMichiStartedTurn(nodeId: string, turnId: string): void {
  if (!nodeId || !turnId) return;
  notedStarts.delete(nodeId);
  notedStarts.set(nodeId, turnId);
  while (notedStarts.size > MAX_NOTED) notedStarts.delete(notedStarts.keys().next().value!);
}

/** @testonly */
export function __resetTurnGuard(): void {
  notedStarts.clear();
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

interface TurnRow { turn_id: string; user_message_id: string | null }

function runningTurn(nodeId: string): TurnRow | null {
  const row = prepareCached("SELECT turn_id, user_message_id FROM turns WHERE node_id = ? AND status = 'active' ORDER BY started_at DESC, rowid DESC LIMIT 1")
    .get(nodeId) as unknown as TurnRow | undefined;
  return row ?? null;
}

function messageMetadata(nodeId: string, messageId: string | null): Record<string, unknown> | null {
  if (!messageId) return null;
  const row = prepareCached('SELECT metadata FROM messages WHERE id = ? AND node_id = ?').get(messageId, nodeId) as { metadata: string | null } | undefined;
  if (!row?.metadata) return null;
  try {
    const parsed = JSON.parse(row.metadata) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** A user message Michi sent: a follow-up, or one relayed from another conversation. */
function sentByMichi(metadata: Record<string, unknown> | null): boolean {
  return !!metadata && (metadata.companionSend !== undefined || metadata.threadMessage !== undefined);
}

/**
 * A conversation Michi started and still follows, which the user has not
 * written in (its first message is Michi's; a second one without Michi's
 * metadata is the user's). Michi's automatic continuations and Agent Run
 * wakes are not the user's: a continued turn keeps the rules of the turn it
 * continues, and a wake turn those of the chat.
 */
function followedWorkConversation(nodeId: string): boolean {
  const followed = prepareCached("SELECT 1 FROM companion_delegations WHERE node_id = ? AND state = 'following' LIMIT 1").get(nodeId);
  if (!followed) return false;
  const human = prepareCached(`SELECT COUNT(*) AS n FROM messages WHERE node_id = ? AND role = 'user'
      AND (metadata IS NULL OR NOT json_valid(metadata)
        OR (json_extract(metadata, '$.companionSend') IS NULL AND json_extract(metadata, '$.threadMessage') IS NULL
          AND json_extract(metadata, '$.autoContinue') IS NULL AND json_extract(metadata, '$.agentRunWake') IS NULL
          AND json_extract(metadata, '$.crWake') IS NULL))`)
    .get(nodeId) as { n: number } | undefined;
  return Number(human?.n ?? 0) <= 1;
}

/**
 * A work conversation (followedWorkConversation): one Michi started and
 * follows, which the user has not written in. False when it cannot be read.
 */
export function isMichiWorkConversation(nodeId: string): boolean {
  if (!openDbOrNull() || !nodeId) return false;
  try {
    return followedWorkConversation(nodeId);
  } catch {
    return false;
  }
}

function michiDriven(nodeId: string, turn: TurnRow | null): boolean {
  if (turn && notedStarts.get(nodeId) === turn.turn_id) return true;
  if (turn && sentByMichi(messageMetadata(nodeId, turn.user_message_id))) return true;
  return followedWorkConversation(nodeId);
}

/**
 * Whether Michi, not the user, drove the chat's turn `turnId` (michiDriven
 * above): a turn start_conversation noted, a message Michi sent, or a work
 * conversation the user has not written in. True when it cannot be read
 * (fail closed).
 */
export function isMichiDrivenTurn(nodeId: string, turnId: string): boolean {
  const db = openDbOrNull();
  if (!db || !nodeId || !turnId) return true;
  try {
    const row = db.prepare('SELECT turn_id, user_message_id FROM turns WHERE turn_id = ? AND node_id = ?')
      .get(turnId, nodeId) as unknown as TurnRow | undefined;
    return michiDriven(nodeId, row ?? { turn_id: turnId, user_message_id: null });
  } catch {
    return true;
  }
}

/** A step Michi cannot read: it only reads, and asks in Ask. */
const unreadableStep = (runId: string | null, stepId: string | null): WorkflowStepGuard => ({ access: 'read-only', autonomy: 'ask', runId, stepId });

function jsonRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const entries = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];

interface StepRow { run_id: string; thread_key: string | null; plan_json: string | null; state_json: string | null }

/**
 * The running turn's step, when the turn is one a plan v2 run registered on
 * this node (multi_model_turns role 'answer', thread_key = stepId), whatever
 * the run's status. A step whose run, plan or state cannot be read, or whose
 * lane says anything but `write`, only reads; an autonomy that is not a
 * mode asks.
 */
function workflowStepOf(db: DatabaseSync, nodeId: string, turnId: string): WorkflowStepGuard | undefined {
  // Every turn a run requests has an `mm-` id (multiModel/types.ts).
  if (!turnId.startsWith('mm-')) return undefined;
  let row: StepRow | undefined;
  try {
    row = db.prepare(`SELECT t.run_id, t.thread_key, r.plan_json, r.state_json FROM multi_model_turns t
        LEFT JOIN multi_model_runs r ON r.id = t.run_id WHERE t.turn_id = ? AND t.node_id = ? AND t.role = 'answer'`)
      .get(turnId, nodeId) as unknown as StepRow | undefined;
  } catch {
    return unreadableStep(null, null);
  }
  if (!row) return undefined;
  const stepId = row.thread_key;
  const plan = jsonRecord(row.plan_json);
  if (!plan) return unreadableStep(row.run_id, stepId);
  if (plan.version === 3) return scriptThreadStepOf(db, nodeId, row.run_id, stepId, plan, jsonRecord(row.state_json));
  if (plan.version !== 2) return undefined;
  const state = jsonRecord(row.state_json);
  if (!state) return unreadableStep(row.run_id, stepId);
  const laneKey = entries(plan.steps).find((step) => step.id === stepId)?.lane;
  const lane = entries(plan.lanes).find((candidate) => candidate.key === laneKey);
  const autonomy = state.autonomy && typeof state.autonomy === 'object' ? (state.autonomy as Record<string, unknown>).mode : undefined;
  return {
    access: lane?.access === 'write' ? 'write' : 'read-only',
    autonomy: isChatPermissionMode(autonomy) ? autonomy : 'ask',
    runId: row.run_id,
    stepId,
  };
}

/** The mode the chat's turns run under, global setting first, as its workspace's owner has it; Ask when it is no mode. */
function modeOf(db: DatabaseSync, nodeId: string): ChatPermissionMode {
  const owner = db.prepare('SELECT w.owner_user_id FROM nodes n JOIN workspaces w ON w.id = n.workspace_id WHERE n.id = ?')
    .get(nodeId) as { owner_user_id?: unknown } | undefined;
  const mode = resolveChatPermissionMode(nodeId, typeof owner?.owner_user_id === 'string' ? owner.owner_user_id : null);
  return isChatPermissionMode(mode) ? mode : 'ask';
}

/**
 * A script workflow's thread step (services/workflows/executors/threadExecutor.ts):
 * the turn's thread_key is its role, whose access the run resolved
 * (plan.roles; a nested workflow()'s `<template>/<role>` in
 * state.nestedRoles, split at the first '/' as the runner's roleFor does);
 * the branch's mode as its own turns resolve it (resolveChatPermissionMode:
 * the global setting when it is on, else the setting the run seeded from the
 * chat that started it) stands for the autonomy, so a step asks only where
 * its chat would. A role that cannot be read, or says anything but `write`,
 * only reads; a mode that cannot be read asks.
 */
function scriptThreadStepOf(db: DatabaseSync, nodeId: string, runId: string, role: string | null, plan: Record<string, unknown>,
  state: Record<string, unknown> | null): WorkflowStepGuard {
  const own = (value: unknown, key: string): unknown =>
    value && typeof value === 'object' && !Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, key) ? (value as Record<string, unknown>)[key] : undefined;
  const slash = role === null ? -1 : role.indexOf('/');
  const resolved = role === null ? undefined
    : slash > 0 ? own(own(state?.nestedRoles, role.slice(0, slash)), role.slice(slash + 1))
      : own(plan.roles, role);
  const access = own(resolved, 'access');
  return {
    access: access === 'write' ? 'write' : 'read-only',
    autonomy: modeOf(db, nodeId),
    runId,
    stepId: role,
  };
}

/** Any turn of this conversation took in content passed in with a message from a turn that held outside content. */
function passedInContent(db: DatabaseSync, nodeId: string): boolean {
  return !!db.prepare('SELECT 1 FROM turn_trust WHERE node_id = ? AND tool = ? LIMIT 1').get(nodeId, PASSED_OUTSIDE_TOOL);
}

/**
 * Whether the chat's running turn is one the user sent themselves (the rule
 * that a conversation the user asks for in their own turn starts without a
 * card, 2026-11-12): chatHub names a turn the user sent `a-…` and one Michi
 * requested `self-…` (a note, a worker report, a thread reply, a wake), and
 * no message metadata says Michi sent it (michiDriven). Whatever the turn
 * read does not matter. False when there is no running turn, or it cannot be
 * read (fail closed: the start asks).
 */
export function userSentRunningTurn(nodeId: string | null | undefined): boolean {
  if (typeof nodeId !== 'string' || !nodeId) return false;
  const db = openDbOrNull();
  if (!db) return false;
  try {
    const row = db.prepare("SELECT assistant_message_id FROM turns WHERE node_id = ? AND status = 'active' ORDER BY started_at DESC, rowid DESC LIMIT 1")
      .get(nodeId) as { assistant_message_id?: unknown } | undefined;
    if (typeof row?.assistant_message_id !== 'string' || !row.assistant_message_id.startsWith('a-')) return false;
    return !turnGuard(nodeId).michiDriven;
  } catch {
    return false;
  }
}

/**
 * The rules that hold for the chat's running turn (or, between turns, its
 * last state: a workflow asking after the turn ended). UNGUARDED when no
 * database is open or the node is not a chat.
 */
export function turnGuard(nodeId: string | null | undefined): TurnGuard {
  if (typeof nodeId !== 'string' || !nodeId) return UNGUARDED;
  const db = openDbOrNull();
  if (!db) return UNGUARDED;
  const checkin = checkinNode(nodeId);
  if (checkin === undefined) return { ...BACKGROUND, purposeUnreadable: true };
  if (checkin) return BACKGROUND;
  // null until the running turn is read: until then it may be a step.
  let step: WorkflowStepGuard | undefined | null = null;
  try {
    const turn = runningTurn(nodeId);
    step = turn ? workflowStepOf(db, nodeId, turn.turn_id) : undefined;
    const companion = activeCompanionTaint(nodeId) !== null;
    const trust = activeTurnTrust(nodeId);
    const readOutside = companion || (trust?.sources ?? []).some(outsideSource);
    const driven = michiDriven(nodeId, turn);
    const sourced = driven && (companion || passedInContent(db, nodeId));
    const guard = driven || readOutside ? { michiDriven: driven, outsideContent: readOutside, outsideSourced: sourced, background: false } : UNGUARDED;
    return step ? { ...guard, workflowStep: step } : guard;
  } catch (err) {
    log.warn('chat', 'turn guard read failed; the turn asks before anything leaves the machine', {
      nodeId, error: err instanceof Error ? err.message : String(err),
    });
    const unread = step === null ? unreadableStep(null, null) : step;
    return unread ? { ...FAIL_CLOSED, workflowStep: unread } : FAIL_CLOSED;
  }
}

/**
 * The guard as approvals read it (owner 2026-12-23): a turn Michi drove asks
 * for what the user's own turn would, so in Trust or YOLO it is unguarded,
 * and Ask is how the user has its outbound calls and starts of other work
 * ask. Every gate reads this one: the runtime port and Pi
 * (permissionPolicy.chatTurnGuard), the MCP dispatch
 * (taintedToolGate.taintedMichiToolGate) and a Run's snapshot
 * (agentRunsRepository). Unchanged for a check-in, a workflow step (its lane
 * rules read the mode), a Bot's conversation (its outbound calls always ask),
 * and a turn or mode that cannot be read (fail closed).
 */
export function guardForApprovals(nodeId: string, guard: TurnGuard): TurnGuard {
  if (!guard.michiDriven || guard.background || guard.workflowStep || guard.purposeUnreadable || guard === FAIL_CLOSED) return guard;
  const db = openDbOrNull();
  if (!db) return guard;
  try {
    return isBotNode(nodeId) || modeOf(db, nodeId) === 'ask' ? guard : { ...guard, michiDriven: false, outsideSourced: false };
  } catch {
    return guard;
  }
}
