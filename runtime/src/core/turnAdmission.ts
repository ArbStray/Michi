export interface TurnActivity {
  /** A response is still running, as opposed to its owner finishing cleanup. */
  active: boolean;
  /** Held until the iterator and native cleanup have both finished. */
  owned: boolean;
  compacting?: boolean;
  stopping?: boolean;
}

export interface TurnCapabilities {
  compactDuringTurn: boolean;
}

/** Shared by the host's admission checks and the native session owners. */
export function canStartTurn(activity: TurnActivity): boolean {
  return !activity.active && !activity.owned && !activity.compacting;
}

export function canSteerTurn(activity: TurnActivity): boolean {
  return activity.active && !activity.compacting && !activity.stopping;
}

export function compactionAdmission(
  activity: TurnActivity,
  capabilities: TurnCapabilities,
): 'idle' | 'in_turn' | 'busy' {
  if (activity.compacting || activity.stopping) return 'busy';
  if (canStartTurn(activity)) return 'idle';
  return activity.active && capabilities.compactDuringTurn ? 'in_turn' : 'busy';
}
