import type { ServerPrefKey } from 'michi-shared';

/** The server pref behind Settings › Experimental › Bots. */
const BOT_MODE_PREF: ServerPrefKey = 'enableBotMode';

/**
 * Whether a Kiro session group's shared catalog lists the Bot tools. Any
 * chat of the group may be a Bot conversation only while Bots is on; a call
 * still runs only for one that is (botTools.assertBotToolAllowed).
 */
export class BotModeFeatureGate {
  private enabled = false;

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Reads the switch from the server prefs; true when it changed. */
  apply(prefs: Record<string, unknown> | null): boolean {
    const on = prefs?.[BOT_MODE_PREF] === true;
    const changed = on !== this.enabled;
    this.enabled = on;
    return changed;
  }
}

/** The backend's gate: server.ts applies the prefs at boot and on every prefs write. */
export const botModeFeature = new BotModeFeatureGate();
