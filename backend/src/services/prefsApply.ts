/**
 * Makes server prefs written outside PUT /prefs take effect
 * (docs/features/settings-sync.md): what PUT /prefs runs after a write
 * (server.ts onPrefsWritten), the notification level the desktop notifier
 * reads from SQLite, and open windows reading their prefs again.
 */
import { isChatNotificationLevel, SERVER_PREF_KEYS, type PrefsWrite, type ServerPrefKey } from 'michi-shared';
import { changeUserNotificationLevel, setNotificationLevel } from './attention/notificationLevel';
import { notifyServerPrefsChanged } from './chatSettingEvents';
import { log } from './logger';
import { readPrefs, writePrefs, writePrefsChecked } from './prefsConfig';

let prefsWritten: (() => Promise<void> | void) | null = null;

/** server.ts registers what PUT /prefs runs after a write, so prefs merged from another machine run it too. */
export function setPrefsWrittenHandler(handler: () => Promise<void> | void): void {
  prefsWritten = handler;
}

/**
 * After `keys` changed in config.json without PUT /prefs (settings sync): runs the handler, updates the
 * notification level copy and tells open windows. Never throws: the prefs are already written, and each
 * step that fails is logged without keeping the others from running.
 */
export async function applyChangedPrefs(keys: readonly ServerPrefKey[], onWritten = prefsWritten): Promise<void> {
  if (keys.length === 0) return;
  try {
    await onWritten?.();
  } catch (error) {
    log.warn('workspace', 'applying changed prefs failed', { keys: keys.join(','), error: String(error) });
  }
  if (keys.includes('notifications')) {
    try {
      const level = readPrefs()?.notifications;
      if (isChatNotificationLevel(level)) setNotificationLevel(level);
    } catch (error) {
      log.warn('workspace', 'updating the notification level failed', { error: String(error) });
    }
  }
  notifyServerPrefsChanged();
}

/** The UI and agent use the same locked write and the same backend/live-window effects. */
export async function saveServerPrefs(
  incoming: Record<string, unknown>, verify?: (previous: Record<string, unknown>) => void,
  onWritten?: () => Promise<void> | void,
): Promise<void> {
  if (isChatNotificationLevel(incoming.notifications)) changeUserNotificationLevel(incoming.notifications, verify, incoming);
  else writePrefs(incoming, verify);
  await applyChangedPrefs(SERVER_PREF_KEYS.filter(key => key in incoming), onWritten);
}

export async function saveServerPrefsChecked(write: PrefsWrite, onWritten?: () => Promise<void> | void) {
  const result = writePrefsChecked(write);
  if (result.wrote) await applyChangedPrefs(result.applied as ServerPrefKey[], onWritten);
  return result;
}
