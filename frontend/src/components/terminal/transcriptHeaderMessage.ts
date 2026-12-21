import { createContext } from 'react';
import type { ChatMessage } from '../../state/chatTypes';

/**
 * A message the pane's transcript header (TPane `transcriptHeader`) already
 * shows: a Bot task's goal, which opens its session as a thread message and
 * stands in the task's lead above the messages. The list leaves that message
 * out, and the turn it started reads as the conversation's own instead of
 * folding into "Talked with …" (collabFold.ts). The message stays in the
 * conversation as it was stored: this only says what the list draws.
 */
export type TranscriptHeaderMessage = (message: ChatMessage) => boolean;

export const TranscriptHeaderMessageContext = createContext<TranscriptHeaderMessage | null>(null);
