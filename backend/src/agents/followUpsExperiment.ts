import { FOLLOW_UPS_REMINDER, followUpReminder, type MetadataOutputMode } from './preamble';

/**
 * The per-turn reminder of a native runtime's session: Codex (`everyTurn`)
 * repeats it from the first turn, Claude from its second.
 */
export function followUpsTurnReminder(
  userTurnCount: number,
  everyTurn: boolean,
  enableFollowUps: boolean = true,
): string {
  if (everyTurn) return enableFollowUps ? FOLLOW_UPS_REMINDER : '';
  return followUpReminder(userTurnCount, enableFollowUps);
}

/** Every chat writes its overview and follow-ups as final-answer lines. */
export function followUpsMetadataOutputMode(_everyTurn: boolean): MetadataOutputMode {
  return 'sentinel';
}
