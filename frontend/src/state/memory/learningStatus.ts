import { CHAT_SETTINGS_CHANGED_EVENT } from 'michi-shared';
import { useEffect, useRef, useState } from 'react';
import { fetchMemoryExtractionStatus } from '../../services/api/memories';

/** Refresh mounted memory readers when a settings tool changes memory on this backend. */
export function useMemorySettingsRefresh(refresh: () => void): void {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  useEffect(() => {
    const changed = (event: Event) => {
      const key: unknown = (event as CustomEvent<{ key?: unknown }>).detail?.key;
      if (key === 'memory.mode' || key === 'memory.extraction' || key === 'chat.memory') latest.current();
    };
    window.addEventListener(CHAT_SETTINGS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(CHAT_SETTINGS_CHANGED_EVENT, changed);
  }, []);
}

/**
 * Memory on this machine's backend as Settings › Memory sets it: `memoryOn`
 * (Use memory) and `learning` (Learn from conversations, automatic memory;
 * off until Settings › Memory turns it on, and off whenever memory is). Null
 * until the backend answers, or when it can't. Refreshed after an agent changes memory settings.
 */
export function useMemoryLearning(): { memoryOn: boolean; learning: boolean } | null {
  const [state, setState] = useState<{ memoryOn: boolean; learning: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  useMemorySettingsRefresh(() => setRevision(value => value + 1));
  useEffect(() => {
    const controller = new AbortController();
    fetchMemoryExtractionStatus(controller.signal).then(
      (status) => setState(status ? { memoryOn: status.enabled, learning: status.enabled && !status.paused } : null),
      () => {},
    );
    return () => controller.abort();
  }, [revision]);
  return state;
}
