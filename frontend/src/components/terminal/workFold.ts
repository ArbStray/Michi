import { splitFinishedTurn as split, type FinishedTurnSplit } from 'michi-shared';
import { answerBlockShowsText } from '../../state/streamingProjection';
import type { AssistantBlock, ToolCallState } from '../../state/chatTypes';

export type { FinishedTurnSplit };

/** Keep the page's streaming visibility projection when locating the shared answer boundary. */
export function splitFinishedTurn(blocks: readonly AssistantBlock[] | undefined, tools: readonly ToolCallState[], showThoughts: boolean): FinishedTurnSplit | null {
  return split(blocks, tools, showThoughts, answerBlockShowsText);
}
