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
