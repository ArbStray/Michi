import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { BOT_MAIN_TOOLS, BOT_TASK_TOOLS } from 'michi-shared';
import { BOT_TOOLS, BOT_TOOLS_READY } from '../src/agents/botTools';
import { buildMcpServerForSlot, type McpSlot } from '../src/services/mcpServer';
import { buildPiTools, type BuildPiToolsOpts } from '../src/agents/pi/piTools';
import { chatOwner } from './helpers/owners';
import { botFixture } from './helpers/botTools';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { botModeFeature } from '../src/services/bots/featureGate';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';

const Type: any = new Proxy({}, { get: () => () => ({}) });
function piOpts(f: ReturnType<typeof botFixture>): BuildPiToolsOpts {
  return { bridge: {} as never, cwd: '/tmp', parentChatId: 'main', workspaceId: 'ws',
    owner: chatOwner('main'), ownerUserId: 'owner', enableFollowUps: true, imageQuota: {} as never,
    seenPaths: new Set(), Type, botServices: f.services, requestUserInput: async () => null,
    agentRunTools: { invoke: async () => ({}) } };
}
function slot(nodeId = 'main'): McpSlot {
  return { slotId: 'test', parentChatId: nodeId, nodeId, workspaceId: 'ws', ownerUserId: 'owner', cwd: '/tmp',
    owner: chatOwner(nodeId), onAskUser: async () => null, agentRuns: { invoke: async () => ({}) } } as McpSlot;
}
function mcpTools(f: ReturnType<typeof botFixture>, s = slot()) {
  return (buildMcpServerForSlot(s, undefined, f.services) as any)._registeredTools as Record<string, {
    handler: (args: unknown, extra?: unknown) => Promise<any>;
  }>;
}

beforeEach(() => {
  configureRuntimeDeps({
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as never,
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined } as never,
    dataDir: '/tmp/bot-tools-test',
  });
});
afterEach(__resetRuntimeDeps);

test('MCP and Pi offer the same ready Bot tools per layer and keep ordinary chats unchanged', () => {
  const f = botFixture();
  for (const role of ['main', 'task', 'branch', null] as const) {
    f.setBinding(role ? { ...f.main, role, task: role === 'main' ? null : f.task.ref } : null);
    const pi = buildPiTools(piOpts(f)).map(tool => tool.name);
    const mcp = Object.keys(mcpTools(f));
    const expected = role === 'main' ? BOT_MAIN_TOOLS : role === 'task' ? BOT_TASK_TOOLS : [];
    for (const tool of BOT_TOOLS) {
      const visible = BOT_TOOLS_READY.has(tool.name) && expected.includes(tool.name)
        && !(role === 'task' && ['ask_bot', 'handoff'].includes(tool.name));
      assert.equal(mcp.includes(tool.name), visible, `MCP ${role}: ${tool.name}`);
      assert.equal(pi.includes(tool.name), visible, `Pi ${role}: ${tool.name}`);
    }
    for (const names of [mcp, pi]) {
      assert.equal(names.filter(name => name === 'list_tasks').length, 1);
      if (role === 'main') assert.ok(names.every(name =>
        BOT_MAIN_TOOLS.includes(name) || ['memory_search', 'memory_save', 'michi_docs'].includes(name)));
      if (role === 'task') {
        assert.ok(names.includes('ask_user'));
        assert.ok(names.includes('spawn_agent'));
        assert.ok(!names.some(name => ['send_to_thread', 'spawn_branches', 'create_scheduled_job'].includes(name)));
      }
    }
    if (!role || role === 'branch') assert.ok(pi.includes('bash'));
  }
});

test('save_workflow is available to ordinary MCP and Pi chats only, never Bot layers', () => {
  scriptWorkflowsFeature.apply({ enableScriptWorkflows: true, enableAgentRuns: true });
  try {
    const f = botFixture();
    for (const role of ['main', 'task', null] as const) {
      f.setBinding(role ? { ...f.main, role, task: role === 'main' ? null : f.task.ref } : null);
      assert.equal(!!mcpTools(f).save_workflow, role === null, `MCP ${role}`);
      assert.equal(buildPiTools(piOpts(f)).some(tool => tool.name === 'save_workflow'), role === null, `Pi ${role}`);
    }
  } finally {
    scriptWorkflowsFeature.apply(null);
  }
});

test('MCP and Pi recheck live session identity when a previously listed tool is called', async () => {
  const f = botFixture();
  const mcp = mcpTools(f);
  const pi = buildPiTools(piOpts(f));
  f.setBinding({ ...f.main, role: 'task', task: f.task.ref });
  const taskMcp = mcpTools(f);
  const taskPi = buildPiTools(piOpts(f));
  f.setBinding(f.main);
  assert.equal((await taskMcp.ask_user.handler({ questions: [{ question: 'Pick' }] })).isError, true);
  assert.equal((await taskPi.find(tool => tool.name === 'bash').execute('call', { command: 'echo unsafe' })).isError, true);
  f.setBinding({ ...f.main, role: 'task', task: f.task.ref });
  const mcpResult = await mcp.open_task.handler({ title: 'x', goal: 'y' }, { toolCallId: 'call' });
  const piResult = await pi.find(tool => tool.name === 'open_task').execute('call', { title: 'x', goal: 'y' });
  for (const result of [mcpResult, piResult]) {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /not available/);
  }
  assert.equal(f.records.some(r => r.name === 'open'), false);
});

test('restricted Bot profiles keep their Bot identity; Kiro group discovery lists ready tools only', async () => {
  const f = botFixture();
  const restricted = mcpTools(f, { ...slot(), restricted: true });
  assert.ok(restricted.open_task);
  assert.equal(restricted.read_page, undefined);
  assert.ok(buildPiTools({ ...piOpts(f), toolProfile: { restricted: true, allowedToolNames: ['open_task'] } })
    .some(tool => tool.name === 'open_task'));
  f.setBinding(null);
  const groupSlot: McpSlot = { ...slot(), nodeId: null, sessionGroupCatalog: true };
  for (const tool of BOT_TOOLS) assert.equal(!!mcpTools(f, groupSlot)[tool.name], false, `${tool.name} listed while Bots is off`);
  botModeFeature.apply({ enableBotMode: true });
  try {
    const group = mcpTools(f, groupSlot);
    for (const tool of BOT_TOOLS) assert.equal(!!group[tool.name], BOT_TOOLS_READY.has(tool.name));
    const result = await group.open_task.handler({ title: 'x', goal: 'y' });
    assert.equal(result.isError, true);
    assert.equal(f.records.some(r => r.name === 'open'), false);
  } finally {
    botModeFeature.apply(null);
  }
});
