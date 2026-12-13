import React from 'react';
import { useSettingsSave } from './useSettingsSave';
import { getElectron, type DesktopResidency, type DesktopResidencyPatch } from '../../../../lib/electronBridge';

export interface DesktopResidencyControl {
  /** True inside a desktop build whose bridge has the residency calls (DESIGN-v2 §5.1). */
  available: boolean;
  /** null while it loads, when it could not be read, or outside the desktop app. */
  residency: DesktopResidency | null;
  pending: ReadonlySet<string>;
  error: string | null;
  set(field: keyof DesktopResidencyPatch, on: boolean): Promise<void>;
}

/** Electron's error text without the IPC wrapper ("Error invoking remote method 'x': Error: …"). */
function ipcMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(reason);
}

/**
 * Reads and changes how Michi stays around when its windows are closed: the
 * menu bar / notification area icon, hiding the Dock icon, and opening at
 * login (Electron main owns them; desktop:getResidency / desktop:setResidency).
 */
export function useDesktopResidency(): DesktopResidencyControl {
  const electron = getElectron();
  const available = !!electron?.getResidency && !!electron.setResidency;
  const [residency, setResidency] = React.useState<DesktopResidency | null>(null);
  const { pending, save } = useSettingsSave();
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!available) return;
    let cancelled = false;
    electron!.getResidency!()
      .then((next) => { if (!cancelled) setResidency(next); })
      .catch((reason: unknown) => { if (!cancelled) { setResidency(null); setError(ipcMessage(reason)); } });
    return () => { cancelled = true; };
  }, [available, electron]);

  const set = (field: keyof DesktopResidencyPatch, on: boolean) => save(field, async () => {
    if (!available) return;
    setError(null);
    try {
      setResidency(await electron!.setResidency!({ [field]: on }));
    } catch (reason) {
      setError(ipcMessage(reason));
      try { setResidency(await electron!.getResidency!()); } catch { /* keep the last answer */ }
    }
  });

  return { available, residency, pending, error, set };
}
