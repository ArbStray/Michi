import { providerTurnErrorCode, type TurnErrorCode } from 'michi-shared';

/**
 * A runtime sometimes supplies only a CLI stderr/result string. Interpret its
 * HTTP status or API error type here, once, before it becomes a runtime event.
 * Hosts and views consume the resulting code, never this diagnostic text.
 */
export function providerBoundaryErrorCode(error: unknown): TurnErrorCode | undefined {
  const structured = providerTurnErrorCode(error);
  if (structured) return structured;
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const status = text.match(/\b(?:API Error:|unexpected status)\s*(403|429|529)\b/i)?.[1]
    ?? text.match(/^\s*(403|429|529):/)?.[1];
  if (status) return providerTurnErrorCode({ status: Number(status) });
  if (/"type"\s*:\s*"(?:overloaded_error|rate_limit_error)"/.test(text)) {
    return providerTurnErrorCode({ category: 'capacity' });
  }
  if (/"type"\s*:\s*"permission_error"/.test(text)) {
    return providerTurnErrorCode({ status: 403 });
  }
  return undefined;
}

/**
 * The longest a provider's usage window runs, with a day to spare: Claude's
 * and Codex's weekly windows. A reset said to be further off is not believed.
 */
export const PROVIDER_RESET_HORIZON_MS = 8 * 24 * 60 * 60_000;

/**
 * A usage window's reset as a provider reports it, in Unix seconds (Claude's
 * `rate_limit_info.resetsAt`, Codex's `RateLimitWindow.resetsAt`), as epoch
 * ms. Undefined unless it is a time still ahead and within the horizon: a
 * stale reading names no reset, and a value in another unit lands outside.
 */
export function providerResetAt(seconds: unknown, now = Date.now()): number | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const at = Math.round(seconds * 1000);
  return at > now && at <= now + PROVIDER_RESET_HORIZON_MS ? at : undefined;
}
