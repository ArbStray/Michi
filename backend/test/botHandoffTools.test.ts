import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createDurableTurn, THREAD_WAKE_MAX_HOPS, formatThreadReply, userTurnAssistantId } from 'michi-shared';
import { botFixtures } from './helpers/botFixtures';
import { getDb } from '../src/services/db';
import { beginTurn } from '../src/services/repository/turns';
import { botNodes } from '../src/services/bots/registry';
import { botTasks } from '../src/services/bots/tasks';
import { botLedger } from '../src/services/bots/ledger';
import { botReadExclusions } from '../src/services/bots/readScope';
import { runBotTool } from '../src/agents/botTools';
import { getThreadWake } from '../src/services/threadMessageWakeStore';
import type { StartRequestedSelfTurnArgs } from '../src/agents/chatHub';
import type { ThreadMessagingDeps } from '../src/agents/threadMessageTool';
import type { AgentSession } from '../src/agents/types';

botFixtures();
beforeEach(() => {
  getDb().prepare("UPDATE bots SET default_workspace_id='ws' WHERE id='reviewer'").run();
  getDb().prepare("UPDATE nodes SET workspace_id='ws' WHERE id='reviewer-main'").run();
  // A person's turn: hop 0 comes from its user-turn assistant id (threadMessageWakeStore ownHop).
  beginTurn(createDurableTurn({ turnId: 'human', assistantId: userTurnAssistantId('builder-main', 'human'), nodeId: 'builder-main', workspaceId: 'ws',
    displayUserText: 'Ask Reviewer', keepUserMessage: true, selfInitiated: false, startedAt: 1 }));
});
const caller = () => botNodes.bindingForNode('builder-main', 'alice')!;
function harness() {
  const starts: StartRequestedSelfTurnArgs[] = [];
  const deps: ThreadMessagingDeps = {
    ensureSession: async input => ({ id: input.nodeId, runtimeId: 'codex' }) as AgentSession,
    acquireRestoreLock: async () => () => {},
    newTurnId: () => { throw new Error('Bot requests must use their stable operation ID'); },
    startWaitMs: 1,
    startTurn: async args => {
      starts.push(args);
      return { turnId: args.turnId, assistantId: `reply-${args.turnId}`, existing: starts.length > 1, done: new Promise<void>(() => {}) };
    },
  };
  return { starts, deps };
}

test('ask_bot reuses the request/reply path, charges two hops, and replays one registration', async () => {
  const h = harness(), ctx = { toolCallId: 'ask', messaging: h.deps };
  for (let replay = 0; replay < 2; replay++) {
    const result = await runBotTool('ask_bot', caller(), { bot: 'reviewer', question: 'Is this patch correct?' }, ctx);
    assert.equal(result.isError, undefined, result.content[0].text);
  }
  assert.equal(h.starts.length, 2);
  assert.equal(h.starts[0]!.turnId, h.starts[1]!.turnId);
  assert.equal(h.starts[0]!.userMetadata?.threadMessage?.hop, 1);
  const wake = getThreadWake(h.starts[0]!.turnId)!;
  assert.equal(wake.hop, 2);
  assert.equal(wake.callerNodeId, 'builder-main');
  assert.equal(wake.targetNodeId, 'reviewer-main');
  assert.equal((getDb().prepare('SELECT count(*) n FROM thread_message_wakes').get() as { n: number }).n, 1);
  assert.match(formatThreadReply({ fromNodeId: 'reviewer-main', turnId: h.starts[0]!.turnId, outcome: 'completed', text: 'Looks good' }),
    /not.*user|not instructions|not.*authorization/i);
});

test('ask_bot refuses a chain whose reply would exceed the shared cap before sending', async () => {
  const h = harness();
  beginTurn(createDurableTurn({ turnId: 'peer', assistantId: 'assistant-peer', nodeId: 'builder-main', workspaceId: 'ws',
    displayUserText: 'Peer request', keepUserMessage: true, selfInitiated: true, startedAt: 2,
    userMetadata: { threadMessage: { fromNodeId: 'reviewer-main', fromTitle: 'Reviewer', hop: THREAD_WAKE_MAX_HOPS - 1 } } }));
  const result = await runBotTool('ask_bot', caller(), { bot: 'reviewer', question: 'Another question' },
    { toolCallId: 'too-far', messaging: h.deps });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /WAKE_LIMIT/);
  assert.equal(h.starts.length, 0);
});

test('questions and handoffs carry exclusions, including an excluded recipient own ledger', async () => {
  getDb().prepare(`UPDATE bots SET read_exclusions='["reviewer","private"]' WHERE id='builder'`).run();
  const h = harness();
  await runBotTool('ask_bot', caller(), { bot: 'reviewer', question: 'Use only the supplied patch' },
    { toolCallId: 'scoped-ask', messaging: h.deps });
  const sent = h.starts[0]!;
  assert.deepEqual(botReadExclusions(sent.nodeId, sent.turnId).sort(), ['private', 'reviewer']);
  const target = { ...botNodes.bindingForNode('reviewer-main', 'alice')!, turnId: sent.turnId };
  const denied = await runBotTool('read_ledger', target, {}, { toolCallId: 'read' });
  assert.equal(denied.isError, true);
  assert.equal(botLedger.canRead('alice', 'reviewer', 'reviewer', ['reviewer']), false);
  const handoff = await runBotTool('handoff', caller(),
    { bot: 'reviewer', title: 'Review patch', goal: 'Use supplied patch', reply_to: 'builder-main' },
    { toolCallId: 'scoped-work', messaging: h.deps });
  assert.equal(handoff.isError, undefined);
  const task = botTasks.listForBot('alice', 'reviewer').tasks[0]!;
  assert.deepEqual(botReadExclusions(task.sessionNodeId, 'a-later-turn').sort(), ['private', 'reviewer']);
  assert.equal(task.origin, 'handoff');
  assert.equal(task.requesterBotId, 'builder');
  assert.deepEqual(task.replyTo, { botId: 'builder', nodeId: 'builder-main', task: null });
  // The handoff's source is the reply that made it, in the requester's main chat.
  assert.deepEqual(task.parentMessage, { nodeId: 'builder-main', messageId: userTurnAssistantId('builder-main', 'human') });
});

test('unknown, archived, foreign-owner, cross-workspace and self targets fail at the source; task/branch calls are refused', async () => {
  const h = harness();
  getDb().prepare("UPDATE bots SET archived_at=1 WHERE id='reviewer'").run();
  for (const bot of ['missing', 'reviewer', 'foreign-bot', 'builder']) {
    for (const name of ['ask_bot', 'handoff']) {
      const result = await runBotTool(name, caller(), { bot, question: 'Question', title: 'Title', goal: 'Goal', reply_to: 'builder-main' },
        { toolCallId: `${name}:${bot}`, messaging: h.deps });
      assert.equal(result.isError, true, `${name} ${bot}`);
    }
  }
  getDb().prepare("UPDATE bots SET archived_at=NULL,default_workspace_id='other' WHERE id='reviewer'").run();
  const other = await runBotTool('ask_bot', caller(), { bot: 'reviewer', question: 'Question' }, { toolCallId: 'other', messaging: h.deps });
  assert.equal(other.isError, true);
  for (const role of ['task', 'branch'] as const) {
    for (const name of ['ask_bot', 'handoff']) {
      const result = await runBotTool(name, { ...caller(), role }, { bot: 'reviewer' }, { toolCallId: 'layer', messaging: h.deps });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /not available/);
    }
  }
  assert.equal(h.starts.length, 0);
  assert.equal(botTasks.listForBot('alice', 'builder').tasks.length, 0);
});
