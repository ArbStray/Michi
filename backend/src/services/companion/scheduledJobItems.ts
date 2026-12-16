import { CHAT_STREAM_EVENTS, type ChatStreamEvent, type ScheduledJobRunEvent } from 'michi-shared';
import { log } from '../logger';
import { scheduledJobEvents, type ScheduledJobEventBus } from '../scheduledJobs/events';
import type { ConversationWaitingHub } from './conversationWaiting';
import { companionEvents, type CompanionEventBus } from './delivery';
import { getItemByKey } from './repository';
import { jobsOfRunThread, resolveMichiJobItem } from './sources/michi';

export interface ScheduledJobItemsDeps {
  /** The Michi source's next poll, now (CompanionService.pollSoon); it refreshes the row's Retrying. */
  pollSoon(): void;
  bus?: ScheduledJobEventBus;
  /** chatHub's feed: a turn in a failed run's own thread tries the run again where it stopped. */
  hub?: ConversationWaitingHub;
  events?: CompanionEventBus;
  resolveJobItem?(jobId: string): boolean;
  jobsOfRunThread?(nodeId: string): string[];
}

/**
 * Today's failed-job rows follow their job's runs as they happen: a run
 * starting shows its row as retrying, and one ending well clears the row,
 * without waiting for the Michi source's minute poll (a failure's new run is
 * the next poll's new version). A turn in a run's own thread (a Continue, a
 * Resume) does the same for that job's row. Jobs with no open failed row are
 * left alone. Returns the unsubscribe.
 */
export function watchScheduledJobItems(deps: ScheduledJobItemsDeps): () => void {
  const bus = deps.bus ?? scheduledJobEvents;
  const events = deps.events ?? companionEvents;
  const resolve = deps.resolveJobItem ?? resolveMichiJobItem;
  const jobsOf = deps.jobsOfRunThread ?? jobsOfRunThread;
  const follow = (jobId: string, ended: boolean) => {
    const item = getItemByKey(`michi:job:${jobId}`);
    if (!item || item.status === 'resolved' || item.status === 'muted') return;
    if (ended && resolve(jobId)) events.emitChanged('items');
    else deps.pollSoon();
  };
  const warn = (error: unknown, fields: Record<string, string>) =>
    log.warn('scheduler', 'scheduled job item signal failed', { ...fields, err: error instanceof Error ? error.message : String(error) });
  const stopRuns = bus.subscribe({
    send: (event: ScheduledJobRunEvent) => {
      if (event.phase === 'attention') return;
      try {
        follow(event.jobId, event.phase === 'finished');
      } catch (error) {
        warn(error, { jobId: event.jobId });
      }
    },
  });
  const stopTurns = deps.hub?.subscribeBackground({
    includeForeground: true,
    send: (chatId: string, event: ChatStreamEvent) => {
      if (event.event !== CHAT_STREAM_EVENTS.turnStart && event.event !== CHAT_STREAM_EVENTS.done && event.event !== CHAT_STREAM_EVENTS.error) return;
      const nodeId = event.data.nodeId ?? chatId;
      try {
        for (const jobId of jobsOf(nodeId)) follow(jobId, event.event === CHAT_STREAM_EVENTS.done);
      } catch (error) {
        // Today's updates must never break a turn's feed.
        warn(error, { nodeId });
      }
    },
    close: () => {},
  });
  return () => {
    stopRuns();
    stopTurns?.();
  };
}
