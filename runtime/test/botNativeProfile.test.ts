import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botProfile, isSelfSchedulingTool } from '../src/core/botProfile';
import { claudeSpawnPolicy } from '../src/adapters/claude/claudeRestrictedProfile';
import { codexRestrictedThreadConfig } from '../src/adapters/codex/codexRestrictedProfile';
import { codexChatTurnPolicy } from '../src/adapters/codex/codexTurnPolicy';
import { CODEX_HOST_MCP_SERVER } from '../src/adapters/codex/codexProtocol';
import type { RuntimeToolProfile } from '../src/contract/types';

const profile = (layer: 'main' | 'task'): RuntimeToolProfile => ({
  capabilitySnapshot: { bot: { layer, instructions: 'Bot instructions' } },
  ...(layer === 'main' ? { restricted: true, allowedToolNames: ['open_task', 'list_tasks'] } : {}),
});

test('main uses the closed Claude profile, retaining only host MCP; task disables timers and keeps work tools', () => {
  for (const permissionMode of ['ask', 'trust', 'yolo'] as const) {
    const main = claudeSpawnPolicy(true, { ownerMode: 'interactive', permissionMode, toolProfile: profile('main') });
    assert.deepEqual(main.tools, []);
    assert.equal(main.strictMcpConfig, true);
    const task = claudeSpawnPolicy(false, { ownerMode: 'interactive', permissionMode, toolProfile: profile('task') });
    assert.equal(task.permissionMode, 'default', 'Bot egress must reach the host even in YOLO');
    assert.ok(task.disallowedTools?.includes('CronCreate'));
    assert.ok(task.disallowedTools?.includes('ScheduleWakeup'));
    assert.equal(task.tools, undefined);
    assert.ok(!task.disallowedTools?.includes('Bash'));
  }
});

test('Codex main uses its existing closed config and preserves the host server', () => {
  const config = codexRestrictedThreadConfig({
    // The base holds only Michi's slot; user servers come from config/read and are named to disable.
    mcp_servers: { [CODEX_HOST_MCP_SERVER]: { url: 'http://localhost/mcp' } },
  }, ['external']);
  assert.equal(config.web_search, 'disabled');
  const features = config.features as Record<string, unknown>;
  assert.equal(features.shell_tool, false);
  assert.equal(features.plugins, false);
  assert.equal(features.goals, false);
  assert.deepEqual(features.multi_agent_v2, { enabled: false, max_concurrent_threads_per_session: 1 });
  const servers = config.mcp_servers as Record<string, { enabled?: boolean }>;
  assert.equal(servers.external?.enabled, false);
  assert.notEqual(servers[CODEX_HOST_MCP_SERVER]?.enabled, false);
});

test('the Bot egress guard keeps Codex Trust and YOLO behind native approval', () => {
  for (const mode of ['trust', 'yolo'] as const) {
    const policy = codexChatTurnPolicy(mode, '/work', 'egress');
    assert.equal(policy.approvalPolicy, 'on-request');
    assert.equal(policy.sandboxPolicy.type, 'workspaceWrite');
    assert.equal('networkAccess' in policy.sandboxPolicy && policy.sandboxPolicy.networkAccess, false);
  }
  assert.equal(codexChatTurnPolicy('yolo', '/work').approvalPolicy, 'never', 'ordinary YOLO stays unchanged');
});

test('the shared profile marker and native scheduler names are precise', () => {
  assert.deepEqual(botProfile(profile('main')), { layer: 'main', instructions: 'Bot instructions' });
  assert.equal(botProfile({ assistant: true }), null);
  assert.equal(botProfile({ capabilitySnapshot: { bot: { layer: 'unknown', instructions: '' } } }), null);
  for (const name of ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'schedule_task', 'set_interval']) assert.equal(isSelfSchedulingTool(name), true, name);
  for (const name of ['Bash', 'Read', 'create_routine', 'mcp__other__CronCreate']) assert.equal(isSelfSchedulingTool(name), false, name);
});
