import type { ScheduledJobRunEvent } from 'michi-shared';
import { log } from '../logger';
import { scheduledJobEvents, type ScheduledJobEventBus } from '../scheduledJobs/events';
import { companionEvents, type CompanionEventBus } from './delivery';
import { getItemByKey } from './repository';
import { resolveMichiJobItem } from './sources/michi';

export interface ScheduledJobItemsDeps {
  /** The Michi source's next poll, now (CompanionService.pollSoon); it refreshes the row's Retrying. */
  pollSoon(): void;
  bus?: ScheduledJobEventBus;
  events?: CompanionEventBus;
  resolveJobItem?(jobId: string): boolean;
}

/**
 * Today's failed-job rows follow their job's runs as they happen: a run
 * starting shows its row as retrying, and one ending well clears the row,
 * without waiting for the Michi source's minute poll (a failure's new run is
 * the next poll's new version). Jobs with no open failed row are left alone.
 * Returns the unsubscribe.
 */
export function watchScheduledJobItems(deps: ScheduledJobItemsDeps): () => void {
  const bus = deps.bus ?? scheduledJobEvents;
  const events = deps.events ?? companionEvents;
  const resolve = deps.resolveJobItem ?? resolveMichiJobItem;
  const send = (event: ScheduledJobRunEvent) => {
    if (event.phase === 'attention') return;
    try {
      const item = getItemByKey(`michi:job:${event.jobId}`);
      if (!item || item.status === 'resolved' || item.status === 'muted') return;
      if (event.phase === 'finished' && resolve(event.jobId)) events.emitChanged('items');
      else deps.pollSoon();
    } catch (error) {
      log.warn('scheduler', 'scheduled job item signal failed', { jobId: event.jobId, err: error instanceof Error ? error.message : String(error) });
    }
  };
  return bus.subscribe({ send });
}
