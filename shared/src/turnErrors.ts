/**
 * Machine-readable turn error codes: the `code` of a refused send or replay,
 * of a stream `error` frame, and a node's errorKind. Whether a code means the
 * turn never began decides whether Retry may run the prompt again.
 */
export const TURN_ERROR_CODES = {
  /** 409 on send: another turn owns the chat and this one never began; resend the same request. */
  active: 'turn_active',
  /** The send was refused before its turn began. */
  beginFailed: 'turn_begin_failed',
  /** The turn ID already has a receipt: the turn began, so it is not run again. */
  alreadyBegan: 'turn_already_began',
  persistenceFailed: 'turn_persistence_failed',
  replayUnavailable: 'turn_replay_unavailable',
  /** `turns.error` too: a Michi restart cut the turn short. */
  backendRestarted: 'backend_restarted',
  /** Client-only: the renderer could not confirm whether the turn ran. */
  outcomeUnknown: 'turn_outcome_unknown',
  /** The provider turned the request away for now: a 429, overloaded or throttled. Clears up in minutes. */
  providerOverloaded: 'provider_overloaded',
  /** A usage or subscription window ran out; it clears when the provider's window resets. */
  providerLimited: 'provider_limited',
  providerForbidden: 'provider_forbidden',
} as const;

export type TurnErrorCode = typeof TURN_ERROR_CODES[keyof typeof TURN_ERROR_CODES];

/** Normalize provider metadata without interpreting diagnostic text. Adapters own text-only protocols. */
export function providerTurnErrorCode(error: unknown): TurnErrorCode | undefined {
  if (!error || typeof error !== 'object') return undefined;
  // `retryErrorType` is Kiro's retry class in its ACP error data; THROTTLING
  // covers its model, service and client throttles.
  const { code, status, statusCode, category, retryErrorType } = error as Record<string, unknown>;
  if (status === 403 || statusCode === 403 || code === TURN_ERROR_CODES.providerForbidden) {
    return TURN_ERROR_CODES.providerForbidden;
  }
  // Only an adapter that read the provider's own limit names one: a 429 alone says nothing about a window.
  if (code === TURN_ERROR_CODES.providerLimited) return TURN_ERROR_CODES.providerLimited;
  if (status === 429 || status === 529 || statusCode === 429 || statusCode === 529
    || category === 'capacity' || code === TURN_ERROR_CODES.providerOverloaded
    || code === 'overloaded' || code === 'rate_limit' || retryErrorType === 'THROTTLING') {
    return TURN_ERROR_CODES.providerOverloaded;
  }
  return undefined;
}

/** `turns.error` and the stream error `code` of a turn a Michi restart cut short. */
export const BACKEND_RESTARTED_ERROR = TURN_ERROR_CODES.backendRestarted;

/** The one sentence shown for a turn a restart cut short, live or after a reload. */
export const BACKEND_RESTARTED_MESSAGE =
  'Michi restarted while this task was running. Review the partial output above, then resume.';
