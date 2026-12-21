import { pruneAgentRunEvents } from './agentRunsRepository';
import { getDb } from './db';
import { reclaimFreePagesStep } from './dbCompaction';
import { log } from './logger';
import { prunePageChangeBodies } from './pages/historyRepository';
import { pruneMaintenanceReceipts } from './pages/maintenanceRepository';
import { prunePageRevisionSnapshots } from './pages/repository';
import { pruneToolOutputs } from './repository/toolOutputs';
import { pruneTurnChanges } from './repository/turnChanges';
import { TURN_CHANGES_KEPT_DAYS } from './review/turnChanges';
import { mainThreadDb } from './turnPersistence.mainAdapter';
import { pruneTurnStreamEvents } from './turnStreamEvents';

/**
 * The retention sweep: data the owner keeps only for a while (2026-11-29,
 * docs/design/ux-guidelines.md §4 "数据保留期限") is cut down by each step's
 * prune, one short batch at a time with the event loop free in between, and
 * the pages that frees go back to the file system in steps of about
 * RECLAIM_STEP_MS each.
 *
 * A step's prune changes at most `limit` rows in one short transaction and
 * says whether more are left; a step that throws is logged and the next one
 * still runs. Startup never runs the sweep (server.ts starts it later), and
 * the boot reclaim in dbCompaction.ts is capped, so a large first cleanup
 * cannot hold a start past the update's health check.
 */

export interface RetentionStep {
  name: string;
  prune: (now: number, limit?: number) => { changed: number; more: boolean };
}

export interface RetentionSweepResult {
  changed: Record<string, number>;
  failed: string[];
  reclaimedPages: number;
}

/**
 * What the sweep cuts down, in this order (the periods are in each step). Each
 * batch size keeps one batch near 100 ms on the owner's 2 GB data.db
 * (measured 2026-11-29 on a copy: 200 messages of tool output took 994 ms,
 * 20 took up to 216 ms).
 */
export const DATA_RETENTION_STEPS: readonly RetentionStep[] = [
  { name: 'toolOutputs', prune: (now) => pruneToolOutputs(now, 10) },
  { name: 'pageChangeBodies', prune: (now) => prunePageChangeBodies(now, 500) },
  { name: 'pageRevisionSnapshots', prune: (now) => prunePageRevisionSnapshots(now, 50) },
  { name: 'maintenanceReceipts', prune: (now) => pruneMaintenanceReceipts(now, 100) },
  { name: 'agentRunEvents', prune: (now) => pruneAgentRunEvents(now, 10) },
  // A turn's diff is at most 1 MiB (TURN_CHANGES_MAX_BYTES); 20 is at most 20 MiB of text set to NULL.
  { name: 'turnChanges', prune: (now) => pruneTurnChanges(now, TURN_CHANGES_KEPT_DAYS, 20) },
  // A turn's replay rows are about its answer and tool output once (turnStreamEvents.ts); 20 turns a batch.
  { name: 'turnStreamEvents', prune: (now) => pruneTurnStreamEvents(mainThreadDb, now, 20) },
];

/** A step stops after this many batches in one sweep; the next sweep carries on. */
const MAX_BATCHES_PER_STEP = 1000;
/**
 * How long one reclaim step aims to hold the event loop. A page's cost differs
 * by machine and file: 256 pages took 80 ms on a fresh copy of the owner's
 * data.db and a median 256 ms (up to 442 ms) on the data.db itself
 * (2026-12-21), so each step's page count follows what the last one took.
 */
export const RECLAIM_STEP_MS = 40;
const FIRST_RECLAIM_PAGES = 32;
const MIN_RECLAIM_PAGES = 8;
const MAX_RECLAIM_PAGES = 1024;
/** At most 4 GiB of free pages (at 4 KiB) go back in one sweep. */
const MAX_RECLAIM_PAGES_PER_SWEEP = 1 << 20;
/** A sweep's reclaim stops after this many steps; the next sweep carries on. */
const MAX_RECLAIM_STEPS = 16_384;

/** The next step's page count: half after a step past RECLAIM_STEP_MS, double after one under half of it. */
export function nextReclaimPages(pages: number, tookMs: number): number {
  if (tookMs > RECLAIM_STEP_MS) return Math.max(MIN_RECLAIM_PAGES, Math.floor(pages / 2));
  if (tookMs < RECLAIM_STEP_MS / 2) return Math.min(MAX_RECLAIM_PAGES, pages * 2);
  return pages;
}

const nextTick = () => new Promise<void>((resolve) => { setImmediate(resolve); });

export async function runRetentionSweep(steps: readonly RetentionStep[], deps: {
  now?: () => number;
  pause?: () => Promise<void>;
  reclaim?: (maxPages: number) => { freedPages: number; remainingPages: number };
  /** Milliseconds for timing the reclaim steps (performance.now). */
  clock?: () => number;
} = {}): Promise<RetentionSweepResult> {
  const now = deps.now ?? Date.now;
  const clock = deps.clock ?? (() => performance.now());
  const pause = deps.pause ?? nextTick;
  const reclaim = deps.reclaim ?? ((maxPages: number) => reclaimFreePagesStep(getDb(), maxPages));
  const changed: Record<string, number> = {};
  const failed: string[] = [];
  for (const step of steps) {
    changed[step.name] = 0;
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_STEP; batch += 1) {
        const result = step.prune(now());
        changed[step.name] += result.changed;
        await pause();
        if (!result.more) break;
      }
    } catch (error) {
      failed.push(step.name);
      log.warn('scheduler', 'retention step failed; the next sweep retries it', { step: step.name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  let reclaimedPages = 0;
  try {
    let pages = FIRST_RECLAIM_PAGES;
    for (let i = 0; i < MAX_RECLAIM_STEPS && reclaimedPages < MAX_RECLAIM_PAGES_PER_SWEEP; i += 1) {
      const startedAt = clock();
      const { freedPages, remainingPages } = reclaim(pages);
      reclaimedPages += freedPages;
      if (freedPages === 0 || remainingPages === 0) break;
      pages = nextReclaimPages(pages, clock() - startedAt);
      await pause();
    }
  } catch (error) {
    log.warn('scheduler', 'reclaiming free pages failed; the next sweep retries it', { error: error instanceof Error ? error.message : String(error) });
  }
  return { changed, failed, reclaimedPages };
}
