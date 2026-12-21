import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { parseChatStreamEvent, type UserInputQuestion } from 'michi-shared';
import { botFixtures, openTask } from './helpers/botFixtures';
import { getDb } from '../src/services/db';
import { botServices } from '../src/services/bots';
import { BotApprovalService, type BotApprovalAnswerPort } from '../src/services/bots/approvals';
import { bindBotApproval } from '../src/agents/botApprovalEvents';
import { buildMcpServerForSlot, type McpSlot } from '../src/services/mcpServer';
import { buildPiTools, type BuildPiToolsOpts } from '../src/agents/pi/piTools';
import { chatOwner } from './helpers/owners';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { urlOpenRequests } from '../src/services/urlOpenRequests';
import { taintedMichiToolGate } from '../src/agents/taintedToolGate';
import { prepareBotTurnContext } from '../src/agents/botTurnContext';
import { askUserApprover, withHostApprovalCall } from '../src/agents/hostApproval';
import { forcedChatDecision, resolveChatPolicy } from '../src/agents/permissionPolicy';
import { callConsequence } from '../src/agents/callConsequence';

botFixtures();
beforeEach(() => configureRuntimeDeps({
  historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as never,
  agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }),
    resolveModel: () => '', resolveReasoning: () => undefined } as never,
  dataDir: '/tmp/bot-approval-tools',
}));
afterEach(__resetRuntimeDeps);

const Type: unknown = new Proxy({}, { get: () => () => ({}) });

for (const transport of ['MCP', 'Pi'] as const) {
  for (const tier of ['trust', 'yolo'] as const) {
    test(`${transport} ${tier}: open_url waits for Bot review, cannot be Bot-approved, and runs only after the person answers`, async () => {
      const task = await openTask();
      getDb().prepare("UPDATE bots SET permission_tier=? WHERE id='builder'").run(tier);
      let wakes = 0;
      const service = new BotApprovalService(botServices, { owe() { wakes++; } });
      const source = { nodeId: task.sessionNodeId, ownerUserId: 'alice', turnId: 'worker' };
      const caller = { ...source, ownerUserId: 'alice', botId: 'builder', workspaceId: 'ws',
        role: 'main' as const, task: null, nodeId: 'builder-main' };
      const port: BotApprovalAnswerPort = { pending: () => true, answer: () => { throw new Error('Bot must never answer this egress'); } };
      let questions: UserInputQuestion[] = [];
      let release!: (answer: string) => void;
      const answer = new Promise<string>(resolve => { release = resolve; });
      const ask = async (asked: UserInputQuestion[]) => {
        questions = asked;
        bindBotApproval(source, parseChatStreamEvent('user_input_request', JSON.stringify({
          requestId: 51, interactionId: 'host-card', questions: asked,
        }))!, service);
        const selected = await answer;
        bindBotApproval(source, { event: 'user_input_resolved', data: {
          requestId: 51, interactionId: 'host-card', answers: [{ question: asked[0].question, answer: selected }],
        } }, service);
        return { [asked[0].question]: selected };
      };
      const scope = { workspaceId: 'ws', treeId: getDb().prepare('SELECT tree_id FROM nodes WHERE id=?')
        .get(task.sessionNodeId)!.tree_id as string, ownerUserId: 'alice' };
      const args = { url: 'https://example.com/review' };
      let call: Promise<unknown>;
      if (transport === 'MCP') {
        const slot = { slotId: 'test', parentChatId: source.nodeId, nodeId: source.nodeId, workspaceId: 'ws',
          ownerUserId: 'alice', owner: chatOwner(source.nodeId), cwd: '/work', onAskUser: ask,
          getActivePageTurnAttribution: () => ({ turnId: 'worker', assistantId: 'assistant' }),
        } as unknown as McpSlot;
        const server = buildMcpServerForSlot(slot, undefined, botServices) as unknown as {
          _registeredTools: Record<string, { handler(args: unknown, extra: unknown): Promise<unknown> }>;
        };
        call = server._registeredTools.open_url.handler(args, { toolCallId: 'call' });
      } else {
        const opts: BuildPiToolsOpts = { bridge: {} as never, cwd: '/work', parentChatId: source.nodeId, workspaceId: 'ws',
          owner: chatOwner(source.nodeId), ownerUserId: 'alice', enableFollowUps: true, imageQuota: {} as never,
          seenPaths: new Set(), Type, botServices, getActivePageTurnAttribution: () => ({ turnId: 'worker', assistantId: 'assistant' }),
          requestUserInput: async asked => {
            const answers = await ask(asked);
            return [{ question: asked[0].question, answer: answers[asked[0].question] }];
          },
        };
        call = buildPiTools(opts).find(tool => tool.name === 'open_url').execute('call', args);
      }
      assert.equal(wakes, 1);
      assert.equal(botServices.tasks.get('alice', task.ref)?.state, 'asking_bot');
      assert.equal(urlOpenRequests.claim(scope), null, 'no browser work before approval');
      const item = service.get('alice', 'host-card')!;
      assert.equal(item.egress, true);
      assert.equal(item.consequence.danger, undefined, 'non-danger egress still asks');
      assert.deepEqual(item.action.input, args);
      assert.equal(item.action.cwd, '/work');
      assert.throws(() => service.judge(caller, item.id, 'approve', 'Open it.', port), { code: 'forbidden' });
      const context = prepareBotTurnContext({ nodeId: 'builder-main', ownerUserId: 'alice', turnId: 'review' }, botServices, () => []);
      assert.ok(context?.text.includes('"request_id":"host-card"'));
      service.judge(caller, item.id, 'recommend_allow', 'This opens the requested site.', port);
      assert.equal(botServices.tasks.get('alice', task.ref)?.request?.approval?.reason, 'This opens the requested site.');
      assert.equal(urlOpenRequests.claim(scope), null);
      release(questions[0].approval!.approve);
      await call;
      assert.equal(urlOpenRequests.claim(scope)?.url, args.url);
      assert.throws(() => service.judge(caller, item.id, 'approve', 'Late.', port), { code: 'conflict' });
    });

    test(`${transport} ${tier}: an unavailable approval channel refuses open_url without executing it`, async () => {
      const task = await openTask();
      getDb().prepare("UPDATE bots SET permission_tier=? WHERE id='builder'").run(tier);
      const scope = { workspaceId: 'ws', treeId: getDb().prepare('SELECT tree_id FROM nodes WHERE id=?')
        .get(task.sessionNodeId)!.tree_id as string, ownerUserId: 'alice' };
      let result: { isError?: boolean; content: Array<{ text?: string }> };
      if (transport === 'MCP') {
        const slot = { slotId: 'no-channel', parentChatId: task.sessionNodeId, nodeId: task.sessionNodeId,
          workspaceId: 'ws', ownerUserId: 'alice', owner: chatOwner(task.sessionNodeId), cwd: '/work' } as McpSlot;
        const server = buildMcpServerForSlot(slot) as unknown as {
          _registeredTools: Record<string, { handler(args: unknown, extra: unknown): Promise<typeof result> }>;
        };
        result = await server._registeredTools.open_url.handler({ url: 'https://example.com/refused' }, {});
      } else {
        const opts: BuildPiToolsOpts = { bridge: {} as never, cwd: '/work', parentChatId: task.sessionNodeId, workspaceId: 'ws',
          owner: chatOwner(task.sessionNodeId), ownerUserId: 'alice', enableFollowUps: true, imageQuota: {} as never,
          seenPaths: new Set(), Type, botServices };
        result = await buildPiTools(opts).find(tool => tool.name === 'open_url').execute('call', { url: 'https://example.com/refused' });
      }
      assert.equal(result.isError, true);
      assert.match(result.content[0].text ?? '', /NEEDS_USER_APPROVAL/);
      assert.equal(urlOpenRequests.claim(scope), null);
    });
  }
}

test('ordinary open_url keeps its existing no-ask dispatch policy', () => {
  assert.deepEqual(taintedMichiToolGate('ordinary', 'open_url', { url: 'https://example.com' }, false), { kind: 'run' });
});

test('the main Bot can judge in Ask without asking for permission to review its own request', () => {
  configureRuntimeDeps({
    historyStore: { getNode: () => ({ id: 'main', bot_id: 'builder', workspace_id: 'ws', permission_mode: 'ask' }),
      listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as never,
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined } as never,
    dataDir: '/tmp/bot-approval-tools',
  });
  for (const tool of ['judge_approval', 'mcp____michi_internal____judge_approval', '@michi/judge_approval']) {
    assert.equal(callConsequence({ toolName: tool }).consequence, 'local');
    assert.equal(forcedChatDecision(chatOwner('main'), tool), null);
    assert.equal(resolveChatPolicy(chatOwner('main'), 'alice', tool, true, 'ask', true), 'allow');
  }
});

test('concurrent host tools attach their own original arguments to their own approval cards', async () => {
  const seen: UserInputQuestion[] = [];
  const approve = askUserApprover(async questions => {
    seen.push(questions[0]);
    return { [questions[0].question]: 'Apply' };
  }, 'Apply');
  await Promise.all(['first', 'second'].map(subject =>
    withHostApprovalCall({ toolName: 'edit_database', input: { id: subject }, cwd: `/work/${subject}` }, async () => {
      await Promise.resolve();
      return approve({ toolName: 'edit_database', title: subject, lines: [], approveLabel: 'Apply' });
    })));
  assert.deepEqual(seen.map(question => question.approval?.call), [
    { toolName: 'edit_database', input: { id: 'first' }, cwd: '/work/first' },
    { toolName: 'edit_database', input: { id: 'second' }, cwd: '/work/second' },
  ]);
});
