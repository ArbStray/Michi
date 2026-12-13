export const CONVERSATION_TOOL_OUTPUT_DAYS = 7;
export const UPKEEP_TOOL_OUTPUT_DAYS = 1;
export const UPKEEP_CLEARED_OUTPUT = `Output cleared ${UPKEEP_TOOL_OUTPUT_DAYS} day after upkeep`;

export function clearedOutputMarker(removedBytes: number): string {
  return `… ${Math.round(removedBytes / 1024)} KB cleared after ${CONVERSATION_TOOL_OUTPUT_DAYS} days …`;
}

/** Capture the whole marker line so the payload well can accent it in place. */
export const TOOL_OUTPUT_MARKER_LINE = new RegExp(
  `^(… \\[\\d+ chars omitted\\] …|… \\d+ KB cleared after ${CONVERSATION_TOOL_OUTPUT_DAYS} days …|${UPKEEP_CLEARED_OUTPUT})$`, 'm',
);
