import type { AgentTurnInput } from '../contract/types';

/**
 * The host's per-turn context ahead of the user's text, in the order every
 * runtime sends it: maintenance, then the standing instructions, then
 * memory, then the page context.
 */
export function isQuickEvent(event: { kind: string }): boolean {
  return event.kind === 'chunk' || event.kind === 'runtime_error' || event.kind === 'turn_end';
}

export function turnContextPrefix(
  maintenancePrefix: string,
  input: Pick<AgentTurnInput, 'instructionsContext' | 'memoryContext' | 'pageContext' | 'quickAnswer'> | undefined,
): string {
  // Editor selection answers use the user's text alone. Do not add project
  // rules, memories or usage notes: they slow this path and can add actions.
  if (input?.quickAnswer) return 'Answer the user directly in the fewest useful words. Do not use tools, ask questions, or explain your process.\n\n';
  return maintenancePrefix
    + (input?.instructionsContext ? `${input.instructionsContext}\n\n---\n\n` : '')
    + (input?.memoryContext ? `${input.memoryContext}\n\n---\n\n` : '')
    + (input?.pageContext ? `${input.pageContext}\n\n---\n\n` : '');
}
