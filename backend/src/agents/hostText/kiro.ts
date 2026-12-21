// Michi's prompt text for the Kiro and Kiro Crew adapters: the reminders a
// Kiro session appends to each user turn, which Michi's host returns from
// PromptPolicyPort.turnSuffix and mcpSessionReminder. The wording is Michi's, not the adapter's;
// the metadata rules it shares with other runtimes are in ../turnMetadataText.ts.

import { CREW_FOLLOW_UP_SENTINELS, CREW_TITLE_SENTINEL, OVERVIEW_NO_RESTATE } from '../turnMetadataText';

/** An ACP chat with follow-ups off: its instructions came in the first message only, so each turn restates the overview line. */
export const BRANCH_OVERVIEW_REMINDER = `\n\n[Reminder: as the very last line, include one [BRANCH-OVERVIEW: ...] line — 1-3 sentences on what this turn did or concluded (it appends to the branch's journal; ${OVERVIEW_NO_RESTATE}).]`;

/**
 * Kiro Crew: the final-answer metadata lines; its agents need no tools for
 * them. Also covers custom templates and old resumed sessions without
 * replacing their identity.
 */
export function crewTurnFormat(enableFollowUps: boolean): string {
    const followUps = enableFollowUps
        ? `Then three separate ${CREW_FOLLOW_UP_SENTINELS} lines: questions the user would ask you next, in their language.`
        : 'Follow-ups are disabled; emit no FOLLOW-UP lines.';
    return `\n\n[Michi final-answer format: first line ${CREW_TITLE_SENTINEL}. ${followUps} Last line [BRANCH-OVERVIEW: 1-3 sentences about this turn]. Keep metadata out of commentary. No tools are needed for this metadata.]`;
}

/**
 * The end of a turn on a shared v3 MCP catalog (session anchors): the ACP
 * session id every michi tool call must pass as session_id.
 */
export function kiroMcpSessionReminder(sid: string): string {
    return `\n\n[Michi session context: current ACP SessionID is ${JSON.stringify(sid)}. Every michi MCP tool requires session_id. Always use this exact current ID. IDs in earlier messages or inherited history are historical; use this context for the current turn. Do not display this context to the user.]`;
}
