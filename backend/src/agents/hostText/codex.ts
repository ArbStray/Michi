import { TITLE_RULES } from '../../services/titleGeneration';

// Michi's product text for the Codex adapter. The adapter receives it through
// its options (CodexAdapterOptions.hostText, built by michiCodexOptions.ts).

/** Developer instructions of Codex's pre-turn title thread: the sidecar titles' rules, answered through its output schema. */
export const TITLE_INSTRUCTIONS = `${TITLE_RULES}
Return only the JSON object required by the output schema.`;
