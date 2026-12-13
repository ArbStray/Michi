import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisiblePoll } from './visiblePoll';
import type { ChatMessage } from './chatTypes';

/**
 * Whether the thread's latest turn was sent by the scheduler (a scheduled job
 * or Space maintenance). Such runs report completion through their job's own
 * notify setting, so the thread completion notice must stay quiet,
 * including after a reload or on a feed that carries no scheduled-run events.
 */
export function latestTurnIsScheduled(messages: readonly ChatMessage[] | undefined): boolean {
  if (!messages) return false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return !!messages[i].scheduledJobId;
  }
  return false;
}

/**
 * Fired by the chat store for every scheduled run lifecycle frame, so open
 * Scheduled views refresh. What deserves a notification is the backend's
 * attention service's (scheduled_run records), not this event's.
 */
export const SCHEDULED_JOB_RUN_WINDOW_EVENT = 'michi:scheduled-job-run';

/** Fired by the chat store when a job is created, edited or deleted elsewhere. */
export const SCHEDULED_JOBS_CHANGED_WINDOW_EVENT = 'michi:scheduled-jobs-changed';

/** All reads for the selected job or run share its lifetime, including event and poll refreshes. */
export function useScheduledJobRead<T>(jobId: string, id: string, read: (id: string, signal: AbortSignal) => Promise<T>,
  failureMessage: string, options: { refreshKey?: string; pollWhile?: (data: T | null) => boolean } = {}) {
  const [result, setResult] = useState<{ jobId: string; id: string; data: T | null; error: string | null } | null>(null);
  const current = result?.jobId === jobId && result.id === id ? result : null;
  const data = current?.data ?? null;
  const setData = useCallback((next: T) => setResult({ jobId, id, data: next, error: null }), [jobId, id]);
  const refresh = useRef<(() => void) | null>(null);
  useEffect(() => {
    let controller: AbortController;
    const load = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void read(id, signal).then((next) => {
        if (signal.aborted) return;
        setData(next);
      }).catch((reason: unknown) => {
        if (signal.aborted) return;
        setResult(previous => ({ jobId, id, error: reason instanceof Error ? reason.message : failureMessage,
          data: previous?.jobId === jobId && previous.id === id ? previous.data : null }));
      });
    };
    const onRun = (event: Event) => {
      if ((event as CustomEvent<{ jobId?: string }>).detail?.jobId === jobId) load();
    };
    refresh.current = load;
    window.addEventListener(SCHEDULED_JOB_RUN_WINDOW_EVENT, onRun);
    load();
    return () => {
      controller.abort();
      refresh.current = null;
      window.removeEventListener(SCHEDULED_JOB_RUN_WINDOW_EVENT, onRun);
    };
  }, [jobId, id, read, setData, failureMessage, options.refreshKey]);
  const poll = useCallback(() => refresh.current?.(), []);
  useVisiblePoll(poll, { intervalMs: 10_000, enabled: options.pollWhile?.(data) ?? true, focus: false });
  return { data, setData, error: current?.error ?? null };
}
