import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentRunEventType,
  AgentRunStatus,
  WORK_ACTIVITY_EVENT,
  type AgentRunEventV1,
  type DurableTurnSnapshot,
  type RunningWorkFrameV1,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { ChatHub } from '../src/agents/chatHub';
import type { AgentSession } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { encodeWorkActivityEvent, WorkActivity, type WorkActivitySources } from '../src/services/workActivity';

// Whether the backend is busy, for the desktop app's sleep blocker
// (services/workActivity.ts): fed by the sources' own change events.

function gatedSession(gate: Promise<void>): AgentSession {
  return {
    id: 'node-a',
    runtimeId: 'pi',
    getHistory: () => [],
    getPendingAssistant: () => undefined,
    send: async function* (): AsyncGenerator<NormalizedEvent> {
      await gate;
      yield { kind: 'chunk', text: 'hi' };
      yield { kind: 'turn_end', stopReason: 'end_turn' };
    },
    cancel: () => undefined,
  };
}

function realHub(): ChatHub {
  const noop = (_snapshot: DurableTurnSnapshot) => {};
  return new ChatHub({ retentionMs: 5_000, workspaceIdForNode: () => 'workspace-a', persistence: { begin: noop, checkpoint: noop, finalize: noop } });
}

function fakeSources() {
  let chatActive = false;
  const chatListeners = new Set<() => void>();
  const runListeners = new Set<(event: AgentRunEventV1) => void>();
  const workflowListeners = new Set<(owner: string, run: WorkflowRunDtoV1, previous: WorkflowRunDtoV1) => void>();
  const backgroundListeners = new Set<(frame: RunningWorkFrameV1) => void>();
  let live: Array<{ ownerUserId: string; run: WorkflowRunDtoV1 }> = [];
  let seq = 0;
  const base = { protocol: 1 as never, epoch: 'e', seq: 0 };
  const sources: WorkActivitySources = {
    chat: {
      hasActiveTurn: () => chatActive,
      onTurnActivity: (listener) => { chatListeners.add(listener); return () => chatListeners.delete(listener); },
    },
    agentRuns: { subscribeAll: (listener) => { runListeners.add(listener); return () => runListeners.delete(listener); } },
    workflows: {
      subscribe: (listener) => { workflowListeners.add(listener); return () => workflowListeners.delete(listener); },
      liveRuns: () => live,
    },
    background: {
      subscribe: (_owner, listener) => {
        backgroundListeners.add(listener);
        listener({ ...base, type: 'snapshot', entries: [] } as RunningWorkFrameV1);
        return () => { backgroundListeners.delete(listener); };
      },
    },
    ownerUserId: 'local',
  };
  const workflow = (id: string, status: WorkflowRunDtoV1['status']) => ({ id, status, runtime: 'pi' } as unknown as WorkflowRunDtoV1);
  return {
    sources,
    setLive(runs: WorkflowRunDtoV1[]) { live = runs.map((run) => ({ ownerUserId: 'local', run })); },
    chat(active: boolean) { chatActive = active; for (const listener of chatListeners) listener(); },
    run(runId: string, to: AgentRunStatus) {
      const event = { version: 1, runId, seq: ++seq, attemptId: null, type: AgentRunEventType.RunStatusChanged,
        payload: { version: 1, from: null, to }, createdAt: 1 } as AgentRunEventV1;
      for (const listener of runListeners) listener(event);
    },
    workflow(id: string, status: WorkflowRunDtoV1['status']) {
      const run = workflow(id, status);
      for (const listener of workflowListeners) listener('local', run, run);
    },
    workflowRun: workflow,
    background(frame: Record<string, unknown>) {
      for (const listener of backgroundListeners) listener({ ...base, ...frame } as unknown as RunningWorkFrameV1);
    },
    listenerCounts: () => [chatListeners.size, runListeners.size, workflowListeners.size, backgroundListeners.size],
  };
}

describe('WorkActivity', () => {
  it('is busy while any source has work, and says so once per change', () => {
    const fake = fakeSources();
    const activity = new WorkActivity();
    const changes: boolean[] = [];
    activity.subscribe((busy) => changes.push(busy));
    const disconnect = activity.connect(fake.sources);
    assert.equal(activity.busy(), false);

    fake.chat(true);
    fake.run('run-1', AgentRunStatus.Running);
    assert.equal(activity.busy(), true);
    fake.chat(false);
    assert.equal(activity.busy(), true, 'the Agent Run still runs');
    fake.run('run-1', AgentRunStatus.Waiting);
    assert.equal(activity.busy(), false, 'a Run waiting for the user or its children is not work here');
    fake.run('run-1', AgentRunStatus.Recovering);
    fake.run('run-1', AgentRunStatus.Completed);
    assert.equal(activity.busy(), false);

    fake.workflow('wf-1', 'running');
    assert.equal(activity.busy(), true);
    fake.workflow('wf-1', 'paused');
    assert.equal(activity.busy(), false, 'a paused workflow is not work');

    fake.background({ type: 'upsert', entry: { nodeId: 'n-1', workspaceId: 'ws', subagents: 0, workflows: 0, commands: 1 } });
    assert.equal(activity.busy(), true, 'a background command outlives its turn');
    fake.background({ type: 'remove', nodeId: 'n-1' });
    assert.equal(activity.busy(), false);

    assert.deepEqual(changes, [true, false, true, false, true, false, true, false]);
    disconnect();
    assert.deepEqual(fake.listenerCounts(), [0, 0, 0, 0]);
  });

  it('reads what the sources hold when it connects', () => {
    const fake = fakeSources();
    fake.setLive([fake.workflowRun('wf-live', 'running')]);
    const activity = new WorkActivity();
    activity.connect(fake.sources);
    assert.equal(activity.busy(), true);
  });

  it('follows a real ChatHub turn from its start to its end', async () => {
    const hub = realHub();
    const activity = new WorkActivity();
    const changes: boolean[] = [];
    activity.subscribe((busy) => changes.push(busy));
    const fake = fakeSources();
    activity.connect({ ...fake.sources, chat: hub });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = await hub.startTurn({ chatId: 'node-a', nodeId: 'node-a', text: 'hello', session: gatedSession(gate) });
    assert.equal(hub.hasActiveTurn(), true);
    assert.equal(activity.busy(), true, 'busy from the turn start');
    release();
    await started.done;
    assert.equal(hub.hasActiveTurn(), false);
    assert.equal(activity.busy(), false, 'idle once the turn is finalized');
    assert.deepEqual(changes, [true, false]);
  });

  it('frames its state for the desktop feed', () => {
    assert.equal(encodeWorkActivityEvent(true), `event: ${WORK_ACTIVITY_EVENT}\ndata: {"busy":true}\n\n`);
  });
});
