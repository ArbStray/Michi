/**
 * Whether this backend has work in progress, for Electron main's sleep
 * blocker (WORK_ACTIVITY_EVENT on the desktop feed, routes/attention.ts):
 * busy while
 *
 * - a chat turn runs (chatHub.hasActiveTurn). A scheduled run is a chat turn
 *   (scheduledJobs/chatExecutor.ts), and so is a check-in
 *   (companion/conversation.ts);
 * - an Agent Run is queued, preparing, running or recovering. One waiting
 *   (for the user, or for its children, who count themselves) is not;
 * - a workflow run is running (WorkflowRunHub), not paused or awaiting Start;
 * - a conversation has background subagents or commands running
 *   (RunningWorkIndex), which can outlive its turn.
 *
 * Event-fed only, from the sources' own change signals, as the running-work
 * index is: nothing here polls. Not persisted: after a restart the sources
 * report again (the hub's re-attached runs, the Agent Runs recovery moves).
 * Process-wide, every owner's work: on the desktop it is all the one user's.
 */
import {
  AgentRunEventType,
  AgentRunStatus,
  isRecord,
  isWorkflowRunActive,
  WORK_ACTIVITY_EVENT,
  type AgentRunEventV1,
  type WorkActivityEvent,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import type { AgentRunEventBus } from '../agents/runs/agentRunEventBus';
import type { ChatHub } from '../agents/chatHub';
import type { RunningWorkIndex } from './runningWork/runningWorkIndex';
import type { WorkflowRunHub } from './workflowRunHub';
import { log } from './logger';

/** An Agent Run doing work, or about to: not waiting and not ended. */
const WORKING_RUN_STATUSES: ReadonlySet<string> = new Set([
  AgentRunStatus.Queued, AgentRunStatus.Preparing, AgentRunStatus.Running, AgentRunStatus.Recovering,
]);

export interface WorkActivitySources {
  chat: Pick<ChatHub, 'hasActiveTurn' | 'onTurnActivity'>;
  agentRuns?: Pick<AgentRunEventBus, 'subscribeAll'>;
  workflows: Pick<WorkflowRunHub, 'subscribe' | 'liveRuns'>;
  /** Background subagents and commands (and workflows started from a conversation). */
  background: Pick<RunningWorkIndex, 'subscribe'>;
  /** The owner whose running-work list is read: on the desktop every scope is the local one. */
  ownerUserId: string;
}

export type WorkActivityListener = (busy: boolean) => void;

function workflowWorking(run: Pick<WorkflowRunDtoV1, 'status' | 'runtime' | 'multiModel' | 'scriptPlan'>): boolean {
  return run.status === 'running' && isWorkflowRunActive(run);
}

export class WorkActivity {
  private current = false;
  private chatBusy = false;
  private readonly agentRuns = new Set<string>();
  private readonly workflowRuns = new Set<string>();
  /** Conversations on the running-work list. */
  private readonly background = new Set<string>();
  private readonly listeners = new Set<WorkActivityListener>();

  /** Busy now. */
  busy(): boolean {
    return this.current;
  }

  /** Called on each change of busy(), not with the current value. Returns the unsubscribe. */
  subscribe(listener: WorkActivityListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * Listen to `sources`, then read what they hold now, so nothing between
   * the two is missed. Returns the disconnect.
   */
  connect(sources: WorkActivitySources): () => void {
    const readChat = () => {
      this.chatBusy = sources.chat.hasActiveTurn();
      this.evaluate();
    };
    const disconnects = [
      sources.chat.onTurnActivity(readChat),
      ...(sources.agentRuns ? [sources.agentRuns.subscribeAll((event) => this.observeAgentRun(event))] : []),
      sources.workflows.subscribe((_owner, run) => this.observeWorkflow(run)),
      sources.background.subscribe(sources.ownerUserId, (frame) => {
        // A snapshot names the whole list (sent first on subscribe), a change one conversation.
        if (frame.type === 'snapshot') {
          this.background.clear();
          for (const entry of frame.entries) this.background.add(entry.nodeId);
        } else if (frame.type === 'upsert') {
          this.background.add(frame.entry.nodeId);
        } else {
          this.background.delete(frame.nodeId);
        }
        this.evaluate();
      }),
    ];
    for (const { run } of sources.workflows.liveRuns()) this.observeWorkflow(run);
    readChat();
    return () => { for (const disconnect of disconnects) disconnect(); };
  }

  private observeAgentRun(event: AgentRunEventV1): void {
    if (event.type !== AgentRunEventType.RunStatusChanged || !isRecord(event.payload)) return;
    const to = event.payload.to;
    if (typeof to === 'string' && WORKING_RUN_STATUSES.has(to)) this.agentRuns.add(event.runId);
    else this.agentRuns.delete(event.runId);
    this.evaluate();
  }

  private observeWorkflow(run: Pick<WorkflowRunDtoV1, 'id' | 'status' | 'runtime' | 'multiModel' | 'scriptPlan'>): void {
    if (workflowWorking(run)) this.workflowRuns.add(run.id);
    else this.workflowRuns.delete(run.id);
    this.evaluate();
  }

  private evaluate(): void {
    const next = this.chatBusy || this.agentRuns.size > 0 || this.workflowRuns.size > 0 || this.background.size > 0;
    if (next === this.current) return;
    this.current = next;
    for (const listener of [...this.listeners]) {
      try {
        listener(next);
      } catch (error) {
        log.warn('chat', 'work activity listener failed', { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
}

/** One SSE frame of WORK_ACTIVITY_EVENT for the desktop feed. */
export function encodeWorkActivityEvent(busy: boolean): string {
  const event: WorkActivityEvent = { busy };
  return `event: ${WORK_ACTIVITY_EVENT}\ndata: ${JSON.stringify(event)}\n\n`;
}
