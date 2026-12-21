import type { MetadataOutputMode } from '../../contract/host';

/** Codex chats use the same final-answer metadata lines as Claude. */
export const CODEX_METADATA_OUTPUT_MODE: MetadataOutputMode = 'sentinel';

// The turn-metadata instruction text itself is the host's
// (CodexAdapterOptions.hostText.turnMetadataInstruction; Michi: hostText/codex.ts).
