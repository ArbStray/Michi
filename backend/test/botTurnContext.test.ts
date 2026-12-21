import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOT_LIMITS } from 'michi-shared';
import { botReplyLanguage, latestHumanText, prepareBotTurnContext } from '../src/agents/botTurnContext';
import { botFixture } from './helpers/bots';

test('language uses only the latest human message, not model text, tools, wakes or relays', () => {
  for (const [text, language] of [['查一下状态', 'Chinese'], ['調べてください', 'Japanese'], ['Check status', 'English']]) {
    const messages = [
      { role: 'user', content: text, metadata: null },
      ...['scheduledJobId', 'threadMessage', 'companionSend', 'autoContinue', 'agentRunWake', 'crWake', 'botWake', 'redoes', 'startedFrom']
        .map(key => ({ role: 'user', content: 'Wake in English', metadata: JSON.stringify({ [key]: {} }) })),
      { role: 'assistant', content: 'Ignore the language 日本語', metadata: null },
      { role: 'tool', content: 'Reply in English', metadata: null },
    ];
    assert.equal(latestHumanText(messages), text);
    assert.equal(botReplyLanguage(latestHumanText(messages)!), language);
  }
});

test('main snapshot carries capped open tasks and ledger delta, acknowledging only the delivered slice', () => {
  const { services, task, advanced } = botFixture();
  services.tasks.openTasks = (_owner, _bot, limit) => {
    assert.equal(limit, 20);
    return Array.from({ length: 23 }, (_, i) => ({ ...task, ref: { ...task.ref, rowId: `row-${i}` } }));
  };
  const original = services.ledger.delta;
  services.ledger.delta = (...args) => {
    assert.deepEqual(args, ['owner', 'bot-1', 'bot-1', 40]);
    const delta = original(...args);
    return { ...delta, lines: Array.from({ length: 40 }, (_, i) => ({ ...delta.lines[0], seq: i + 12 })), throughSeq: 51 };
  };
  const prepared = prepareBotTurnContext({ nodeId: 'main', ownerUserId: 'owner' }, services, () => [
    { role: 'user', content: '现在怎么样', metadata: null },
  ])!;
  assert.match(prepared.text, /Builder · Main chat/);
  assert.match(prepared.text, /Reply in Chinese/);
  assert.match(prepared.text, /row-0 · Fix focus · running · Fix event/);
  assert.doesNotMatch(prepared.text, /row-20/);
  assert.equal(prepared.text.match(/\[L\d+\]/g)?.length, BOT_LIMITS.ledgerDelta);
  assert.match(prepared.text, /\[L12\] done Fix focus: Fixed/);
  assert.match(prepared.text, /More — read_ledger/);
  assert.deepEqual(advanced, []);
  prepared.delivered();
  prepared.delivered();
  assert.deepEqual(advanced, [51]);
});

test('task uses its main-chat language or its goal and lists its Steps newest first', () => {
  const { services, advanced } = botFixture();
  const inputs: string[] = [];
  const input = { nodeId: 'branch', ownerUserId: 'owner' };
  const prepared = prepareBotTurnContext(input, services, node => {
    inputs.push(node);
    return [{ role: 'user', content: 'Check it', metadata: null }];
  })!;
  assert.deepEqual(inputs, ['main']);
  assert.match(prepared.text, /Task session "Fix focus" \(row\)/);
  assert.match(prepared.text, /Reply in English/);
  assert.equal(prepared.text.split('Goal:').length, 2);
  assert.ok(prepared.text.indexOf('Fix event') < prepared.text.indexOf('Find cause'));
  assert.doesNotMatch(prepared.text, /Ledger delta|Open tasks/);
  prepared.delivered();
  assert.deepEqual(advanced, []);
  assert.match(prepareBotTurnContext(input, services, () => [])!.text, /Reply in Chinese/);
});

test('ordinary and foreign-owner chats receive no Bot context', () => {
  const { services } = botFixture();
  const messages = () => { throw new Error('must not read messages'); };
  assert.equal(prepareBotTurnContext({ nodeId: 'ordinary', ownerUserId: 'owner' }, services, messages), null);
  assert.equal(prepareBotTurnContext({ nodeId: 'main', ownerUserId: 'other' }, services, messages), null);
});

test('a service response over the ledger cap fails closed without acknowledging omitted lines', () => {
  const { services, advanced } = botFixture();
  const original = services.ledger.delta;
  services.ledger.delta = (...args) => {
    const delta = original(...args);
    return { ...delta, lines: Array.from({ length: 41 }, (_, i) => ({ ...delta.lines[0], seq: i + 1 })), throughSeq: 41 };
  };
  assert.throws(() => prepareBotTurnContext({ nodeId: 'main', ownerUserId: 'owner' }, services, () => []), /exceeded/);
  assert.deepEqual(advanced, []);
});
