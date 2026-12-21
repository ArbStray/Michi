/** What was actually replayed when a chat lost its native runtime context. */
export interface HandoffReceipt {
  fromRuntime?: string;
  toRuntime?: string;
  totalMessages: number;
  carriedMessages: number;
  headMessages: number;
  tailMessages: number;
  cutMessages: number;
  wasCut: boolean;
  charsCut: number;
  readNodeOffset?: number;
  charsIncluded: number;
  tokensIncluded: number;
  budget: number;
  budgetTokens: number;
}

export function parseHandoffReceipt(value: unknown): HandoffReceipt | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const counts = ['totalMessages', 'carriedMessages', 'headMessages', 'tailMessages', 'cutMessages',
    'charsCut', 'charsIncluded', 'tokensIncluded', 'budget', 'budgetTokens'] as const;
  if (counts.some(key => !Number.isSafeInteger(v[key]) || (v[key] as number) < 0)
    || typeof v.wasCut !== 'boolean' || v.budget === 0
    || (v.headMessages as number) + (v.tailMessages as number) !== v.carriedMessages
    || (v.carriedMessages as number) + (v.cutMessages as number) !== v.totalMessages
    || v.wasCut !== ((v.charsCut as number) > 0)
    || (v.wasCut && (!Number.isSafeInteger(v.readNodeOffset) || (v.readNodeOffset as number) < 1))
    || (!v.wasCut && (v.cutMessages !== 0 || v.readNodeOffset !== undefined))
    || ['fromRuntime', 'toRuntime'].some(key => v[key] !== undefined && (typeof v[key] !== 'string' || !v[key]))) return undefined;
  return Object.fromEntries([
    ...counts.map(key => [key, v[key]]), ['wasCut', v.wasCut],
    ...['fromRuntime', 'toRuntime', 'readNodeOffset'].filter(key => v[key] !== undefined).map(key => [key, v[key]]),
  ]) as unknown as HandoffReceipt;
}
