import type { ScheduledJobDto } from 'michi-shared';
import type { ChatNodeState, Project, Tree } from './chatTypes';
import { backendEntityId, entityConnectionId } from '../config/backendIdentity';
import { projectConnectionId } from '../config/backendConnections';
import { isSystemWorkspace } from './assistant/systemWorkspace';
import { isSidebarListedThread } from './conversationVisibility';

/**
 * Where Recent lists a thread, by who started its root (owner decisions
 * 2026-12-08): the person's own conversations sit in the time buckets, a
 * scheduled job's runs under Scheduled (its newest run, one row per job), and
 * Michi's own work nowhere (its Today item opens it). Once the person writes
 * in one it is theirs too (`claimedAt`), and a claimed run still counts as its
 * job's run (newestJobRuns).
 */
export type RecentKind = 'yours' | 'scheduled' | 'michi';

type OriginFacts = Pick<ChatNodeState, 'origin' | 'originJobId' | 'claimedAt'>;

/**
 * What a thread's root is for Recent. No mark (a person's conversation, or a
 * row from an older backend without the columns) or a claim: yours. A
 * scheduled mark without its job can join no job's row, so it stays yours
 * rather than leaving Recent.
 */
export function recentKindOf(root: OriginFacts | null | undefined): RecentKind {
  if (!root || root.claimedAt != null) return 'yours';
  if (root.origin === 'scheduled') return root.originJobId ? 'scheduled' : 'yours';
  if (root.origin === 'michi') return 'michi';
  return 'yours';
}

/**
 * The renderer's id of the job whose run `root` is (`remote:<connection>:<id>`
 * for a remote workspace's, as useScheduledJobs lists it), whether claimed or
 * not; null for anything else.
 */
export function originJobKey(project: Pick<Project, 'id' | 'backendConnectionId'>, root: OriginFacts | null | undefined): string | null {
  if (root?.origin !== 'scheduled' || !root.originJobId) return null;
  try {
    return backendEntityId(projectConnectionId(project), root.originJobId);
  } catch {
    // Scoped to another machine: no job of this workspace's.
    return null;
  }
}

export interface JobRun {
  /** The job's renderer id (originJobKey). */
  jobId: string;
  /** Its newest run's thread, and where it lives. */
  tree: Tree;
  project: Project;
}

/**
 * Each job's newest run among the threads Recent can list (a live workspace
 * that is not the assistant's, a listed thread): the latest `createdAt` among
 * the threads whose root has that job's mark, claimed or not, the most
 * recently active one on a tie. An older run is history: no row shows it.
 */
export function newestJobRuns(
  projects: readonly Project[],
  nodes: Readonly<Record<string, ChatNodeState | undefined>>,
): Map<string, JobRun> {
  const newest = new Map<string, JobRun>();
  for (const project of projects) {
    if (project.deletedAt || project.archivedAt || isSystemWorkspace(project)) continue;
    for (const tree of project.trees) {
      const root = nodes[tree.rootNodeId];
      if (root?.origin !== 'scheduled' || !isSidebarListedThread(tree, root)) continue;
      const jobId = originJobKey(project, root);
      if (!jobId) continue;
      const held = newest.get(jobId);
      if (held && (held.tree.createdAt > tree.createdAt
        || (held.tree.createdAt === tree.createdAt && held.tree.lastActiveAt >= tree.lastActiveAt))) continue;
      newest.set(jobId, { jobId, tree, project });
    }
  }
  return newest;
}

/** One machine's job list as the shared store (useScheduledJobs) holds it. */
export interface JobListing {
  connectionId: string;
  jobs: readonly Pick<ScheduledJobDto, 'id' | 'name' | 'enabled' | 'autoPaused' | 'visibility'>[];
  loading: boolean;
  error: string | null;
  unavailable: boolean;
}

export type JobRowJob =
  /** Listed: the row shows its name, dimmed while it is paused. */
  | { kind: 'job'; name: string; paused: boolean }
  /** Its machine's list is not loaded (yet, or it failed, or it has no scheduler): the row shows the run's title. */
  | { kind: 'unknown' }
  /** The loaded list lacks it (deleted) or it shows its runs only in Scheduled: no row. */
  | { kind: 'none' };

/** What the Scheduled section shows for `jobId` (a renderer id), from the machines' lists. */
export function jobRowJob(jobId: string, machines: readonly JobListing[]): JobRowJob {
  const connectionId = entityConnectionId(jobId);
  const machine = machines.find((candidate) => candidate.connectionId === connectionId);
  const job = machine?.jobs.find((candidate) => candidate.id === jobId);
  if (job) return job.visibility === 'scheduled' ? { kind: 'none' } : { kind: 'job', name: job.name, paused: !job.enabled || job.autoPaused };
  const loaded = !!machine && !machine.loading && !machine.error && !machine.unavailable;
  return loaded ? { kind: 'none' } : { kind: 'unknown' };
}

/** Whether `jobId` has a row in Recent's Scheduled section. */
export type JobRowShown = (jobId: string) => boolean;

/** Every job a row: what Recent shows while no machine's list is known. */
export const EVERY_JOB_ROW: JobRowShown = () => true;

/** {@link JobRowShown} from the machines' lists (jobRowJob). */
export function jobRowsShownBy(machines: readonly JobListing[]): JobRowShown {
  return (jobId) => jobRowJob(jobId, machines).kind !== 'none';
}
