/**
 * A runtime scenario (fixtures/runtimeScenarios/<name>/input.ts) on Pi. Pi
 * has no native process: its peer is pi-agent-core's Agent loop, in-process.
 * `pi_transcript.ndjson` scripts what that loop does, line by line:
 *
 *   agent_event       an AgentEvent the loop emits to the session's subscriber
 *   before_tool_call  the loop asks the session's beforeToolCall hook about a
 *                     call, as agent-loop.js prepareToolCall does, after that
 *                     call's tool_execution_start; `expect` is the hook's
 *                     answer (null: the call runs)
 *
 * The real PiSession runs on that stub Agent; its events go through Michi's
 * SSE mapping and normalizeSse, as runScenario's do.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { toChatStreamEvent, type ChatStreamEvent } from '../../src/routes/chatStreamEvents';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../../src/agents/runtimeDeps';
import { chatOwner } from './owners';
import { normalizeSse, type ScenarioInput } from './runtimeScenario';

type PiEntry =
  | { type: 'agent_event'; event: Record<string, unknown> }
  | { type: 'before_tool_call'; toolCall: { id: string; name: string; arguments?: unknown }; args: unknown; expect: unknown };

export function readPiTranscript(file: string): PiEntry[] {
  assert.ok(fs.existsSync(file), `Missing runtime transcript: ${file}`);
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((line, i) => {
    const entry = JSON.parse(line);
    assert.ok(['agent_event', 'before_tool_call'].includes(entry.type), `${file}:${i + 1}: unknown entry type ${entry.type}`);
    return entry as PiEntry;
  });
}

export async function runPiScenario(t: TestContext, directory: string, input: ScenarioInput, cwd: string): Promise<unknown> {
  const file = path.join(directory, 'pi_transcript.ndjson');
  const entries = readPiTranscript(file);
  const piAi = require('../../src/agents/pi/piAi');
  const realAi = await piAi.loadPiAi();
  configureRuntimeDeps({
    dataDir: cwd,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    providerKeys: { getProviderApiKey: () => 'fake-key' },
    agentConfig: { getAgentConfig: () => ({ provider: 'deepseek' } as any), resolveModel: () => 'pi-model', resolveReasoning: () => undefined },
  } as any);
  t.after(__resetRuntimeDeps);
  // A chat in Ask mode, as the other runtimes' transcripts ask for the shell call.
  t.mock.method(require('../../src/agents/permissionPolicy'), 'chatPermissionMode', () => 'ask');
  t.mock.method(require('../../src/services/piMcpConfig'), 'readPiMcpServers', () => []);
  t.mock.method(piAi, 'loadPiAi', async () => ({ ...realAi, clampThinkingLevel: () => 'off' }));
  t.mock.method(require('../../src/agents/pi/piProviders'), 'resolvePiModel', async () => ({ id: 'pi-model', provider: 'deepseek', contextWindow: 1000 }));
  class Agent {
    state: any;
    private subscriber: ((event: any) => void) | undefined;
    private controller = new AbortController();
    constructor(public options: any) { this.state = { ...options.initialState }; }
    subscribe(fn: (event: any) => void) { this.subscriber = fn; return () => { this.subscriber = undefined; }; }
    abort() { this.controller.abort(); }
    async prompt() {
      this.controller = new AbortController();
      for (const [i, entry] of entries.entries()) {
        if (entry.type === 'agent_event') { this.subscriber?.(entry.event); continue; }
        const answer = await this.options.beforeToolCall({ toolCall: entry.toolCall, args: entry.args }, this.controller.signal);
        assert.deepEqual(answer ?? null, entry.expect, `${file}:${i + 1}: beforeToolCall`);
      }
      this.subscriber?.({ type: 'agent_end' });
    }
  }
  t.mock.method(piAi, 'loadPiAgentCore', async () => ({ Agent }));
  const { PiSession } = require('../../src/agents/pi/PiSession') as typeof import('../../src/agents/pi/PiSession');
  const session = new PiSession('matrix-node', {
    bridge: { spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected saveContext'); }, updateContext: () => { throw new Error('unexpected updateContext'); } },
    preamble: '', cwd, workspaceId: null, ownerUserId: null, enableFollowUps: false,
    requestedProvider: 'deepseek', requestedModel: 'pi-model', owner: chatOwner('matrix-node'),
  });
  t.after(() => session.dispose().catch(() => {}));
  const events: ChatStreamEvent[] = [];
  let acted = false;
  for await (const event of session.send(input.text)) {
    const sse = toChatStreamEvent(event);
    if (sse) events.push(sse);
    if (!acted && (input.action === 'approve' || input.action === 'deny') && event.kind === 'permission_request') {
      acted = true;
      const kind = input.action === 'approve' ? 'allow_once' : 'reject_once';
      const answer = event.options.find((option) => option.kind === kind);
      assert.ok(answer, `pi must offer ${kind}`);
      session.respondToPermission(event.requestId, answer.optionId);
    }
  }
  if (input.action) assert.ok(acted, `pi: the scenario's ${input.action} never ran`);
  return normalizeSse(events);
}
