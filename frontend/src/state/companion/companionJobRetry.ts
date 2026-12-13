import { useSyncExternalStore } from 'react';
import type { CompanionItemDto } from 'michi-shared';
import { retryScheduledJob } from '../../services/api/scheduledJobs';

/** A failed scheduled job's item, as its row's Retry needs it. */
export interface CompanionJobRetryTarget {
  itemId: string;
  jobId: string;
  /** The failed run the row shows (the item's version): a newer failure is a new row to retry. */
  version: string;
}

/** The jobs behind these items, or null when any is not a failed job: a row retries all of its items or none. */
export function companionRetryTargets(items: readonly CompanionItemDto[]): CompanionJobRetryTarget[] | null {
  if (items.length === 0) return null;
  const targets: CompanionJobRetryTarget[] = [];
  for (const item of items) {
    const jobId = item.facts.jobId;
    if (item.subtype !== 'michi_scheduled_failed' || typeof jobId !== 'string' || !jobId) return null;
    targets.push({ itemId: item.id, jobId, version: item.version });
  }
  return targets;
}

/*
 * The failed runs this window asked to retry, until the item's next version.
 * The item says `retrying` itself once the Michi source has seen the run (or
 * the queue) start; this covers the moment between the answer and that poll.
 * A retry that fails again is a new version, so its row offers Retry again.
 */
const asked = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;
const keyOf = (target: Pick<CompanionJobRetryTarget, 'itemId' | 'version'>) => `${target.itemId}\u0000${target.version}`;

function note(target: CompanionJobRetryTarget): void {
  asked.add(keyOf(target));
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/** Its job runs again, or waits for a run slot to. */
export function companionItemRetrying(item: CompanionItemDto): boolean {
  return item.facts.retrying === true || asked.has(keyOf({ itemId: item.id, version: item.version }));
}

/** Re-renders when this window asks for a retry (a group's Retry all moves its members' rows). */
export function useCompanionRetries(): number {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => revision,
    () => revision,
  );
}

/**
 * Retries these jobs one after another, so each start takes its slot before
 * the next asks and the rest queue rather than fail. Returns how many of them
 * wait for a slot and the error of each that could not be retried.
 */
export async function retryCompanionJobs(targets: readonly CompanionJobRetryTarget[]): Promise<{ queued: number; failed: Error[] }> {
  let queued = 0;
  const failed: Error[] = [];
  for (const target of targets) {
    try {
      const answer = await retryScheduledJob(target.jobId);
      if (answer.state === 'queued') queued += 1;
      note(target);
    } catch (error) {
      failed.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return { queued, failed };
}

/** For tests: forget what this window asked. @testonly */
export function resetCompanionRetriesForTest(): void {
  asked.clear();
  revision = 0;
}
