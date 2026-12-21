import type { RuntimeToolProfile } from '../contract/types';

/** Host-owned Bot session data, carried by the existing capability snapshot. */
export function botProfile(profile: RuntimeToolProfile | null | undefined): { layer: 'main' | 'task'; instructions: string } | null {
  const snapshot = profile?.capabilitySnapshot;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const bot = snapshot.bot;
  if (!bot || typeof bot !== 'object' || Array.isArray(bot)) return null;
  return (bot.layer === 'main' || bot.layer === 'task') && typeof bot.instructions === 'string'
    ? { layer: bot.layer, instructions: bot.instructions } : null;
}

/** Native timers must never create work outside the managed Bot lifecycle. */
export function isSelfSchedulingTool(name: string): boolean {
  return /^(cron_?(create|delete|list|update|get)|schedule_?wakeup|schedule_?task|create_?schedule|set_?(timeout|interval))$/i.test(name);
}
