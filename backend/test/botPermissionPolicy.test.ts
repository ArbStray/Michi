import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { chatPermissionMode, forcedChatDecision, resolveChatPolicy } from '../src/agents/permissionPolicy';
import { ApprovalCoordinator } from 'michi-runtime/internal/core/approvals';
import { michiPermissionPolicy } from '../src/agents/chatApprovalState';
import { callConsequence } from '../src/agents/callConsequence';
import { chatOwner } from './helpers/owners';

afterEach(__resetRuntimeDeps);

test('all Bot egress, including non-danger egress, asks under every tier and existing session trust', () => {
  configureRuntimeDeps({
    dataDir: '/tmp/bot-permissions',
    historyStore: {
      getNode: id => ({ id, workspace_id: 'ws', bot_id: id === 'bot' ? 'b1' : null, permission_mode: 'trust' }) as any,
      listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null,
    },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
    chatPermissions: { getMode: () => 'yolo', hasGrant: () => true, grant() {} },
  });
  const tool = 'mcp__calendar__create_event';
  assert.equal(chatPermissionMode(chatOwner('bot'), 'owner'), 'trust', 'Bot tier overrides the ordinary global setting');
  assert.equal(chatPermissionMode(chatOwner('ordinary'), 'owner'), 'yolo');
  assert.equal(michiPermissionPolicy.turnGuard!(chatOwner('bot'), 'owner'), 'egress');
  assert.equal(callConsequence({ toolName: tool }).consequence, 'egress');
  assert.equal(callConsequence({ toolName: tool }).danger, undefined);
  for (const mode of ['ask', 'trust', 'yolo'] as const) {
    assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', tool, true, mode), 'ask');
    assert.equal(forcedChatDecision(chatOwner('bot'), tool)?.decision, 'ask');
    assert.equal(forcedChatDecision(chatOwner('ordinary'), tool), null);
    if (mode !== 'ask') assert.equal(resolveChatPolicy(chatOwner('ordinary'), 'owner', tool, true, mode), 'allow');
    const coordinator = new ApprovalCoordinator({ permissions: michiPermissionPolicy });
    coordinator.accept('allow_session', chatOwner('bot'), undefined, 'owner');
    assert.equal(coordinator.policy(chatOwner('bot'), 'owner', tool, true, mode), 'ask');
    assert.equal(coordinator.policy(chatOwner('bot'), 'owner', 'Read', false, mode), 'allow');
  }
  assert.equal(resolveChatPolicy(chatOwner('bot'), 'owner', 'CronCreate', true, 'yolo'), 'deny');
});
