import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOT_MAIN_TOOLS, BOT_TASK_TOOLS } from 'michi-shared';
import { botInstructions } from '../src/agents/botInstructions';
import { botSessionBinding } from '../src/agents/botSessionOptions';
import { botSystemPrompt } from '../src/agents/preamble';
import { metaAgentToolsetOf, assertMetaAgentToolCatalog } from '../src/agents/metaAgentGuard';
import { botFixture } from './helpers/bots';

test('stable instructions include the role, never a Bot\'s own memory text; tool names follow readyTools and layer', () => {
  const { bot } = botFixture();
  const all = new Set([...BOT_MAIN_TOOLS, ...BOT_TASK_TOOLS]);
  const main = botInstructions(bot, 'main', all);
  assert.match(main, /Build small changes/);
  assert.doesNotMatch(main, /Keep it small/, 'Michi Memory is the only memory a Bot reads');
  assert.match(main, /open_task/);
  assert.doesNotMatch(main, /step_start|step_finish|mark_done|ask_user/);
  const task = botInstructions(bot, 'task', all);
  assert.match(task, /step_start/);
  assert.match(task, /mark_done/);
  assert.doesNotMatch(task, /open_task|create_routine|say_to_task/);
  const noTools = botInstructions(bot, 'main', new Set());
  for (const name of all) assert.ok(!noTools.includes(name), name);
});

test('Bot identity seeds runtime, permissions, stable prompt and closed main catalog without changing ordinary chats', () => {
  const { services, bot } = botFixture();
  bot.permissionTier = 'yolo';
  const main = botSessionBinding('main', 'owner', services)!;
  assert.equal(main.effectiveDefinition.runtimeProfile.runtimeId, 'claude');
  assert.deepEqual(main.permission, { mode: 'yolo', approveForMe: false });
  assert.equal(main.sessionOptions?.enableFollowUps, false);
  assert.equal(botSystemPrompt(main.sessionOptions?.toolProfile), main.sessionOptions?.bootstrapInstructions);
  assert.equal(metaAgentToolsetOf(main.sessionOptions?.toolProfile), 'chat');
  assert.throws(() => assertMetaAgentToolCatalog({
    runtimeId: 'claude', profile: main.sessionOptions?.toolProfile, observed: ['Bash'],
  }), /restriction check failed/);
  const task = botSessionBinding('task', 'owner', services)!;
  assert.equal(task.sessionOptions?.toolProfile?.restricted, undefined);
  assert.equal(metaAgentToolsetOf(task.sessionOptions?.toolProfile), null);
  assert.match(task.sessionOptions!.bootstrapInstructions!, /task session layer/);
  assert.equal(botSessionBinding('ordinary', 'owner', services), null);
});
