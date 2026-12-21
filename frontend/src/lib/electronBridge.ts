/** Typed access to the preload bridge. Browser callers must feature-detect it. */
import type { BrowserShellChord, LegacyDesktopBridge } from 'michi-shared';
export type {
  AppUpdateState, AppUpdateStatus, ChooseFolderResult, ChooseFoldersResult, SaveMarkdownResult,
  BrowserSurfaceState, TerminalSurfaceSnapshot, FileTreeEntry, GitChangeEntry,
  DesktopLifetimeStatus, FilePreviewResult, BackgroundServiceStatus, ScheduledRunTarget,
  DesktopNotificationTarget, DesktopResidency, DesktopResidencyPatch,
} from 'michi-shared';

export interface ElectronBridge extends LegacyDesktopBridge {
  requestMicrophoneAccess?(): Promise<boolean>;
  openMicrophoneSettings?(): Promise<void>;
  /** DOM File stays at the renderer/preload boundary, outside the IPC DTOs. */
  getPathForFile?(file: File): string | null;
}

declare global {
  interface Window {
    electron?: ElectronBridge;
  }
}

export function getElectron(): ElectronBridge | null {
  if (typeof window === 'undefined') return null;
  return window.electron ?? null;
}

export function microphoneSettingsAction(): (() => void) | undefined {
  type MicrophoneBridge = { openMicrophoneSettings?: () => void };
  const bridge = (window as Window & { michi?: MicrophoneBridge }).michi ?? getElectron() as MicrophoneBridge | null;
  return bridge?.openMicrophoneSettings?.bind(bridge);
}

/** Replays a chord Electron passed on (from a Browser pane or an iframe) for the shell's own keydown handlers. */
export function replayShellChord(chord: BrowserShellChord): void {
  window.dispatchEvent(new KeyboardEvent('keydown', {
    code: chord.code, key: chord.key, metaKey: chord.meta, ctrlKey: chord.control, shiftKey: chord.shift, altKey: chord.alt, bubbles: true, cancelable: true,
  }));
}
