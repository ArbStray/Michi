/**
 * What kind of failure ended a turn, from what the turn row and its error
 * frame keep (the message and the stream's code): one reading of the three
 * classifiers Michi already has, for code that decides whether trying again
 * by itself is worthwhile (services/autoContinue.ts).
 *
 * - restart: Michi restarted under the turn (BACKEND_RESTARTED_ERROR).
 * - auth: this machine's sign-in session (REMOTE_CREDENTIALS: Auth)
 *   lapsed under the agent: the runtimes' own words for it
 *   (isRemoteCredentialError: ssh-add named, Auth expired or invalid, the
 *   AWS credential helper getting no cookie), or any credentials failure
 *   while this machine's session read expired (`signInExpired`). It clears
 *   once the user signs in again, which Michi can see.
 * - credentials: signed out, or the credentials expired or were refused
 *   (turnInterruptionCause, the sign-in reasons of classifyMetaAgentRunError,
 *   Kiro's auth class). Only the user clears these up.
 * - limited: a usage or subscription window ran out. The runtime said so
 *   (`provider_limited`: Claude's usage-limit wording or rejected limit,
 *   Codex's usageLimitExceeded), or the message names a usage limit or quota
 *   (classifyMetaAgentRunError's quota reason, Kiro's request counters). It
 *   clears when the window resets; the error frame's `resetsAt` says when,
 *   if the provider did.
 * - throttled: the provider turned the request away for now: a 429, 529,
 *   overloaded or throttling (`provider_overloaded`, or the rest of the
 *   quota reason's words). It clears in minutes.
 * - transient / connection: Kiro's retryable classes (classifyAcpError), or
 *   the stream's `connection` code.
 * - other: anything else, a missing runtime included.
 */

import { BACKEND_RESTARTED_ERROR, TURN_ERROR_CODES, isRemoteCredentialError, turnInterruptionCause } from 'michi-shared';
import { classifyAcpError } from 'michi-runtime/internal/adapters/kiro/acpErrors';
import { KIRO_QUOTA_MARKERS } from 'michi-runtime/internal/adapters/kiro/kiroErrorMarkers';
import { classifyMetaAgentRunError } from './metaAgent/stopReason';

export type TurnFailureKind = 'restart' | 'auth' | 'credentials' | 'limited' | 'throttled' | 'transient' | 'connection' | 'other';

/**
 * A usage window, not a passing rate limit: Codex's and Claude's wording
 * ("You've hit your usage limit", "You've hit your limit · resets 3pm",
 * "You're out of extra usage"; claudeEventTranslator CLAUDE_USAGE_LIMIT_PREFIXES),
 * a quota, or Kiro's request counters.
 */
const LIMITED = [
  /\busage limit\b/, /\busagelimitexceeded\b/, /\bquota\b/, /\byou['’]ve (?:hit|reached) your\b/, /\bout of (?:usage|extra usage)\b/,
];

function limitedText(text: string): boolean {
  const lower = text.toLowerCase();
  return LIMITED.some((pattern) => pattern.test(lower)) || KIRO_QUOTA_MARKERS.some((marker) => lower.includes(marker));
}

export interface TurnFailureContext {
  /** This machine's sign-in session read expired when the turn failed. */
  signInExpired?: boolean;
}

export function classifyTurnFailure(error: string | null | undefined, code?: string | null, context: TurnFailureContext = {}): TurnFailureKind {
  if (error === BACKEND_RESTARTED_ERROR || code === BACKEND_RESTARTED_ERROR) return 'restart';
  const text = error ?? '';
  if (text && isRemoteCredentialError(text)) return 'auth';
  const credentials = (): TurnFailureKind => (context.signInExpired ? 'auth' : 'credentials');
  if (turnInterruptionCause(text, code) === 'credentials') return credentials();
  const run = classifyMetaAgentRunError(text, { runtimeId: '', workspaceName: '' }).reason;
  if (run === 'signed-out') return credentials();
  if (run === 'runtime-missing') return 'other';
  if (code === TURN_ERROR_CODES.providerLimited || limitedText(text)) return 'limited';
  if (run === 'quota' || code === TURN_ERROR_CODES.providerOverloaded) return 'throttled';
  const acp = classifyAcpError(text);
  if (acp === 'auth') return credentials();
  if (acp === 'transient' || acp === 'connection') return acp;
  return code === 'connection' ? 'connection' : 'other';
}
