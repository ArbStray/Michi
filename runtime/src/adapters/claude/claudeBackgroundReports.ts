/**
 * What a Claude session reports of the background work in its CLI process:
 * the background_tasks_changed level, its background commands (shells and
 * Monitor watches) for the host's backgroundTasks port, and its background
 * subagents for the registry, withdrawn and recorded as ended when the
 * process goes. Chat sessions only report.
 */
import { randomUUID } from 'node:crypto';
import { ownerMode, type BackgroundSubagentContext, type BackgroundSubagentSink } from '../../contract/host';
import { sessionOwnerContext } from '../../core/ownerContext';
import { subagentEndOf, SUBAGENT_SESSION_ENDED_ERROR, type BackgroundTaskInfo } from 'michi-shared';
import { ClaudeBackgroundTasks } from './claudeBackgroundTasks';
import type { ClaudeSessionCore } from './claudeSessionCore';

type BackgroundCore = Pick<ClaudeSessionCore, 'host' | 'owner' | 'ownerUserId' | 'workspaceId' | 'translatorPendingBackgroundSubagents'
  | 'readTaskOutput' | 'stopTask'>;

export class ClaudeBackgroundReports {
  /**
   * The live process's background tasks that are activity (shells, Monitor,
   * agents, workflows; not the CLI's ambient housekeeping), from its
   * background_tasks_changed level, and when that level last changed. Empty
   * for a CLI that predates the level.
   */
  nativeBackgroundTasks: ReadonlySet<string> = new Set();
  nativeBackgroundChangedAt = 0;
  /** This session's reports to the registry (unique per session object). */
  private readonly backgroundSubagentSource = `claude:${randomUUID()}`;
  /**
   * Background commands of the current process (shells and Monitor
   * watches), reported to the host's backgroundTasks port under a source of
   * the process's own, so an ended process's list stays beside the next one's.
   */
  readonly backgroundCommands = new ClaudeBackgroundTasks((tasks) => this.reportTasks(tasks));
  private backgroundTaskSource = `${this.backgroundSubagentSource}:0`;
  private backgroundTaskProcess = 0;
  private backgroundTasksReported = false;

  constructor(private readonly s: BackgroundCore, private readonly backgroundSubagents: BackgroundSubagentSink) {}

  /**
   * The CLI's background_tasks_changed: the whole set, replacing the last.
   * It names background shells and Monitor tasks, which the subagent tracker
   * does not follow. Ambient tasks are the CLI's own housekeeping: counting
   * them, or their coming and going, would keep every session.
   */
  observeNativeTasks(tasks: unknown): void {
    const ids = new Set<string>();
    for (const task of Array.isArray(tasks) ? tasks : []) {
      const entry = task as { task_id?: unknown; ambient?: unknown } | null;
      if (entry && typeof entry.task_id === 'string' && entry.ambient !== true) ids.add(entry.task_id);
    }
    const previous = this.nativeBackgroundTasks;
    if (ids.size === previous.size && [...ids].every((id) => previous.has(id))) return;
    this.nativeBackgroundTasks = ids;
    // A task that ended is reported by a turn the CLI starts next.
    this.nativeBackgroundChangedAt = Date.now();
  }

  /** Report this process's background commands to the host (chat sessions only). */
  private reportTasks(tasks: readonly BackgroundTaskInfo[]): void {
    const sink = this.s.host.backgroundTasks;
    const context = this.context();
    if (!sink || !context) return;
    if (tasks.length === 0 && !this.backgroundTasksReported) return;
    this.backgroundTasksReported = true;
    sink.report(context, this.backgroundTaskSource, tasks, {
      output: (taskId) => this.s.readTaskOutput(taskId),
      stop: (taskId) => this.s.stopTask(taskId),
    });
  }

  /** The process is going: its commands end with it, and nothing can read or stop them now. */
  endTasks(): void {
    const sink = this.s.host.backgroundTasks;
    const context = this.context();
    if (sink && context && this.backgroundTasksReported) sink.end(context, this.backgroundTaskSource);
    this.backgroundTasksReported = false;
  }

  /** A new process: a fresh source, and nothing of the last process's tracked. */
  beginProcess(): void {
    this.backgroundTaskProcess += 1;
    this.backgroundTaskSource = `${this.backgroundSubagentSource}:${this.backgroundTaskProcess}`;
    this.backgroundTasksReported = false;
    this.backgroundCommands.reset();
  }

  /**
   * Tell the registry which background subagents this session's process
   * tracks (chat sessions only), and which of them still run; an empty
   * list withdraws them.
   */
  reportSubagents(ids: readonly string[], runningIds: readonly string[]): void {
    const context = this.context();
    if (context) this.backgroundSubagents.report(context, this.backgroundSubagentSource, ids, runningIds);
  }

  /** Chat sessions only. */
  private context(): BackgroundSubagentContext | null {
    if (ownerMode(this.s.owner) !== 'interactive') return null;
    return sessionOwnerContext(this.s.host.principal, this.s.ownerUserId, this.s.workspaceId, this.s.owner);
  }

  /**
   * The process is going: its background agents end with it and nothing
   * will report them. Withdraw them and record how each ended: stopped,
   * or the outcome it finished with while idle that no turn reported.
   */
  endSubagents(): void {
    const context = this.context();
    if (!context) return;
    const now = Date.now();
    const ends = (this.s.translatorPendingBackgroundSubagents?.() ?? [])
      .map((entry) => subagentEndOf(entry, SUBAGENT_SESSION_ENDED_ERROR, now));
    this.backgroundSubagents.end(context, this.backgroundSubagentSource, ends);
  }
}
