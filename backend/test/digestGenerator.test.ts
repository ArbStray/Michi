import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { streamDigestGeneration, type GenerationRequest } from '../src/services/digestGenerator';
import type { ChatManager } from '../src/services/chatManager';
import type { NormalizedEvent } from '../src/services/chatEvents';

const request: GenerationRequest = {
  workspace: { name: 'Test', createdAt: 1 }, rootTitle: 'Topic',
  nodes: [{ nodeId: 's1', depth: 0, messages: [{ role: 'assistant', text: 'Source notes' }] }],
  customPrompt: 'Focus on decisions', previousContent: '# Previous digest',
};

function manager(events: NormalizedEvent[]) {
  let prompt = '';
  let followUps: boolean | undefined;
  const fake = {
    async newChat(...args: Parameters<ChatManager['newChat']>) { followUps = args[4]; return 'digest-session'; },
    async *sendMessage(_id: string, text: string) { prompt = text; yield* events; },
  };
  return { chatManager: fake as unknown as ChatManager, prompt: () => prompt, followUps: () => followUps };
}

describe('streamDigestGeneration', () => {
  it('streams activity but keeps thoughts out of the final document', async () => {
    const fake = manager([
      { kind: 'thought', text: 'Compare source notes' },
      { kind: 'tool_call', toolCallId: 'tool1', title: 'Read notes', status: 'in_progress' },
      { kind: 'plan', entries: [{ content: 'Synthesize conclusions', status: 'in_progress', priority: 'high' }] },
      { kind: 'chunk', text: 'Title: Internal title\n\n# Result\n\nSummary' },
      { kind: 'turn_end' },
    ]);
    const events = [];
    for await (const event of streamDigestGeneration(fake.chatManager, request)) events.push(event);
    assert.deepEqual(events, [
      { kind: 'status', text: 'Preparing digest...' },
      { kind: 'status', text: 'Generating digest...' },
      { kind: 'thought', text: 'Compare source notes' },
      { kind: 'status', text: 'Read notes (in_progress)' },
      { kind: 'status', text: 'Synthesize conclusions' },
      { kind: 'chunk', text: 'Title: Internal title\n\n# Result\n\nSummary' },
      { kind: 'done', finalMarkdown: '# Result\n\nSummary' },
    ]);
    assert.equal(fake.followUps(), false);
    assert.match(fake.prompt(), /Focus on decisions/);
    assert.match(fake.prompt(), /# Previous digest/);
  });

  it('names a tool call by its title as first seen when an update leaves it unchanged', async () => {
    const fake = manager([
      { kind: 'tool_call', toolCallId: 'tool1', title: 'Read notes', status: 'pending' },
      // An update carries a title only when it changes: "" leaves it, and its status, as they were.
      { kind: 'tool_call_update', toolCallId: 'tool1', title: '', status: 'in_progress' },
      { kind: 'tool_call_update', toolCallId: 'tool1', title: 'Read notes.md', status: '' },
      { kind: 'tool_call_update', toolCallId: 'tool1', title: '', status: 'completed' },
      { kind: 'chunk', text: '# Result' },
      { kind: 'turn_end' },
    ]);
    const statuses: string[] = [];
    for await (const event of streamDigestGeneration(fake.chatManager, request)) if (event.kind === 'status') statuses.push(event.text);
    assert.deepEqual(statuses, [
      'Preparing digest...', 'Generating digest...',
      'Read notes (pending)', 'Read notes (in_progress)', 'Read notes.md (in_progress)', 'Read notes.md (completed)',
    ]);
  });

  it('keeps the reply\'s metadata markers out of the final document, but not quoted ones', async () => {
    const fake = manager([
      { kind: 'chunk', text: '[TITLE: Internal]\n# Result\n\nEnd replies with `[BRANCH-OVERVIEW: one line]`.\n\n' },
      { kind: 'chunk', text: '[FOLLOW-UP 1/3: Next?]\n[BRANCH-OVERVIEW: Summarized the threads]' },
      { kind: 'turn_end' },
    ]);
    let finalMarkdown = '';
    for await (const event of streamDigestGeneration(fake.chatManager, request)) {
      if (event.kind === 'done') finalMarkdown = event.finalMarkdown;
    }
    assert.equal(finalMarkdown, '# Result\n\nEnd replies with `[BRANCH-OVERVIEW: one line]`.');
  });

  it('propagates runtime errors instead of finishing with an empty digest', async () => {
    const fake = manager([{ kind: 'thought', text: 'Thinking' }, { kind: 'runtime_error', error: 'Runtime unavailable' }]);
    await assert.rejects(async () => {
      for await (const event of streamDigestGeneration(fake.chatManager, request)) assert.notEqual(event.kind, 'done');
    }, /Runtime unavailable/);
  });

  it('rejects a thought-only response with no final output', async () => {
    const fake = manager([{ kind: 'thought', text: 'Thinking' }, { kind: 'turn_end' }]);
    await assert.rejects(async () => {
      for await (const event of streamDigestGeneration(fake.chatManager, request)) assert.notEqual(event.kind, 'done');
    }, /returned no content/);
  });
});
