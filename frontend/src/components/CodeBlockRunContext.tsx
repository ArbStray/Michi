import { createContext } from 'react';

export interface CodeBlockRunTarget {
  connectionId: string;
  cwd: string;
  workspaceId: string;
  nodeId: string;
  messageId: string;
  machineLabel: string;
  remote: boolean;
  addToMessage(quote: string, anchor: HTMLElement): void;
  openInTerminal(command: string): void | Promise<void>;
}

/** Only completed answer Markdown receives this context. Other Markdown stays inert. */
export const CodeBlockRunContext = createContext<CodeBlockRunTarget | null>(null);

/** TPane owns the current editor draft, including edits not committed to the store yet. */
export const CommandOutputQuoteContext = createContext<((quote: string) => void) | null>(null);

/** Message-level eligibility; only answer segments pass it into CodeBlockRunContext. */
export const AnswerRunTargetContext = createContext<CodeBlockRunTarget | null>(null);
