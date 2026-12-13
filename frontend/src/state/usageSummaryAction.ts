import type { ChatStreamPayloads } from 'michi-shared';
import type { ChatAction } from './chatTypes';

export function usageSummaryAction(nodeId: string, assistantId: string, data: ChatStreamPayloads['usage_summary']): ChatAction {
  return {
    type: 'usage-summary',
    nodeId,
    assistantId,
    contextUsagePercentage: data.contextUsagePercentage,
    totalCredits: data.totalCredits,
    charge: data.charge,
    turnDurationMs: data.turnDurationMs,
    source: data.source,
    totalTokens: data.totalTokens,
    inputTokens: data.inputTokens,
    cachedInputTokens: data.cachedInputTokens,
    outputTokens: data.outputTokens,
    reasoningOutputTokens: data.reasoningOutputTokens,
  };
}
