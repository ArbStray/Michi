import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { AcpAgentSession } from 'michi-runtime/internal/adapters/kiro/AcpAgentSession';
import type { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { ACPError, ACPProcessExitedError, ACPRequestNotSentError } from 'michi-runtime/internal/adapters/kiro/acpClient';
import { michiTestHost } from './helpers/michiTestHost';
import { runOwner } from './helpers/owners';

type Update = Record<string, unknown>;

/**
 * Build a mock runtime whose client.prompt() plays a scripted sequence of
 * "attempts" — each attempt is either an array of updates to yield or an Error
 * to throw partway. Records recoverSession calls so tests can assert respawn.
 */
function scriptedRuntime(attempts: Array<Update[] | Error>) {
  let call = 0;
  const recoverCalls: Array<{ sid: string; cwd: string }> = [];
  const client = {
    async *prompt() {
      const script = attempts[Math.min(call, attempts.length - 1)];
      call += 1;
      if (script instanceof Error) {
        // Yield nothing, then fail — models the zero-visible-output case.
        throw script;
      }
      for (const u of script) yield u;
    },
  };
  const runtime = {
    host: michiTestHost(),
    ensureClient: async () => client,
    getCurrentMode: () => null,
    getCurrentModel: () => null,
    recoverSession: async (sid: string, cwd: string) => {
      recoverCalls.push({ sid, cwd });
      return true;
    },
  } as unknown as AcpAgentRuntime;
  return { runtime, recoverCalls, calls: () => call };
}

function connErr(): ACPError {
  return new ACPError('Internal error', {
    method: 'session/prompt',
    rpcCode: -32603,
    rpcData: 'Encountered an error in the response stream: An unknown error occurred: dispatch failure',
  });
}

describe('AcpAgentSession connection-class auto-retry', () => {
  it('classifies a provider refusal once and never automatically resends it', async () => {
    const failure = new ACPError('Internal error', { rpcData: 'unexpected status 403 Forbidden' });
    const { runtime, recoverCalls, calls } = scriptedRuntime([failure]);
    const session = new AcpAgentSession('provider-refused', 'refused-session', runtime, '/tmp');
    await assert.rejects(async () => {
      for await (const _event of session.send('hi')) { /* drain */ }
    }, (error: unknown) => {
      assert.equal((error as { acpErrorKind?: string }).acpErrorKind, 'provider_forbidden');
      return true;
    });
    assert.equal(calls(), 1);
    assert.equal(recoverCalls.length, 0);
  });
  it('classifies a Kiro model throttle as overloaded and never automatically resends it', async () => {
    const failure = new ACPError('claude-fable-5.2 is experiencing high traffic.', {
      method: 'session/prompt',
      rpcCode: -32000,
      rpcData: { errorType: 'ModelThrottleError', retryErrorType: 'THROTTLING', requestId: 'r-1' },
    });
    const { runtime, recoverCalls, calls } = scriptedRuntime([failure]);
    const session = new AcpAgentSession('provider-throttled', 'throttled-session', runtime, '/tmp');
    await assert.rejects(async () => {
      for await (const _event of session.send('hi')) { /* drain */ }
    }, (error: unknown) => {
      assert.equal((error as { acpErrorKind?: string }).acpErrorKind, 'provider_overloaded');
      return true;
    });
    assert.equal(calls(), 1);
    assert.equal(recoverCalls.length, 0);
  });
  it('gives up after a second consecutive failure (only one retry)', async () => {
    const { runtime, recoverCalls } = scriptedRuntime([connErr(), connErr()]);
    const session = new AcpAgentSession('node-5', 'sid-5', runtime, '/tmp');

    let thrown: unknown;
    try {
      for await (const _ev of session.send('hi')) { /* drain */ }
    } catch (e) {
      thrown = e;
    }

    assert.equal(recoverCalls.length, 1, 'exactly one retry attempt');
    assert.equal((thrown as { acpErrorKind?: string }).acpErrorKind, 'connection');
  });

  it('surfaces original error when recovery itself fails', async () => {
    let recoverCount = 0;
    const dying = {
      async *prompt() {
        throw connErr();
      },
    };
    const runtime = {
      host: michiTestHost(),
      ensureClient: async () => dying,
      getCurrentMode: () => null,
      getCurrentModel: () => null,
      recoverSession: async () => {
        recoverCount += 1;
        return false; // recovery failed
      },
    } as unknown as AcpAgentRuntime;
    const session = new AcpAgentSession('node-6', 'sid-6', runtime, '/tmp');

    let thrown: unknown;
    try {
      for await (const _ev of session.send('hi')) { /* drain */ }
    } catch (e) {
      thrown = e;
    }

    assert.equal(recoverCount, 1);
    assert.equal((thrown as { acpErrorKind?: string }).acpErrorKind, 'connection');
  });
});

describe('AcpAgentSession prompt the agent already took', () => {
  it('does not resend a prompt rejected as prompt_submitted, and keeps the message as it was', async () => {
    const submitted = new ACPError('ThrottlingException', {
      method: 'session/prompt',
      rpcCode: -32603,
      rpcData: { code: 'prompt_submitted' },
    });
    const { runtime, recoverCalls, calls } = scriptedRuntime([submitted, [{ sessionUpdate: 'turn_end', stopReason: 'end_turn' }]]);
    const session = new AcpAgentSession('node-7', 'sid-7', runtime, '/tmp');

    const events: Array<{ kind?: string }> = [];
    let thrown: unknown;
    try {
      for await (const ev of session.send('hi')) events.push(ev as { kind?: string });
    } catch (e) {
      thrown = e;
    }

    assert.equal(calls(), 1, 'one prompt call, no resend');
    assert.equal(recoverCalls.length, 0);
    assert.equal(events.some((ev) => ev.kind === 'retry_start'), false);
    assert.equal((thrown as { acpErrorKind?: string }).acpErrorKind, 'connection');
    assert.equal((thrown as Error).message, 'ThrottlingException');
  });
});

describe('AcpAgentSession first-message preamble', () => {
  /** Sends one message per script and says which prompts carried the preamble; an `ensure` error fails before any prompt. */
  async function preambles(scripts: Array<{ ensure?: Error; prompt?: Error; stop?: boolean }>): Promise<boolean[]> {
    const prompts: string[] = [];
    let script: { ensure?: Error; prompt?: Error; stop?: boolean } = {};
    const client = {
      async *prompt(_sid: string, text: string) {
        prompts.push(text);
        if (script.prompt) throw script.prompt;
        yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
      },
    };
    const runtime = {
      host: michiTestHost(),
      ensureClient: async () => { if (script.ensure) throw script.ensure; return client; },
      refreshAgentRunTools: async () => { if (script.stop) void session.cancel(); },
      getCurrentMode: () => null,
      getCurrentModel: () => null,
      recoverSession: async () => false,
    } as unknown as AcpAgentRuntime;
    const session: AcpAgentSession = new AcpAgentSession('node-first', 'sid-first', runtime, '/tmp');
    session.primeFirstMessage('FIRST-TURN-ONLY');
    for (script of scripts) {
      const sent = (async () => { for await (const _event of session.send('hi')) { /* drain */ } })();
      if (script.ensure || script.prompt) await assert.rejects(sent);
      else await sent;
    }
    return prompts.map((text) => text.includes('FIRST-TURN-ONLY'));
  }

  it('waits for the first message that reaches the agent', async () => {
    assert.deepEqual(await preambles([{ ensure: new Error('spawn kiro-cli ENOENT') }, {}, {}]), [true, false]);
    assert.deepEqual(await preambles([{ stop: true }, {}, {}]), [true, false]);
    assert.deepEqual(await preambles([{ prompt: new ACPRequestNotSentError('ACP process is not running') }, {}, {}]), [true, true, false]);
  });

  it('is not sent again after a prompt the agent may have taken', async () => {
    assert.deepEqual(await preambles([{ prompt: new ACPProcessExitedError('ACP process exited with code 1') }, {}]), [true, false]);
  });
});

describe('AcpAgentSession agent_run owner retry behavior', () => {
  it('agent_run owner surfaces ACPProcessExitedError without retry', async () => {
    const { runtime, recoverCalls } = scriptedRuntime([
      new ACPProcessExitedError('ACP process exited with code 1'),
    ]);
    const session = new AcpAgentSession('attempt-2', 'sid-run-2', runtime, '/tmp', {
      owner: runOwner('run-2', 'attempt-2'),
    });

    let thrown: unknown;
    try {
      for await (const _ev of session.send('task')) { /* drain */ }
    } catch (e) {
      thrown = e;
    }

    assert.ok(thrown instanceof ACPProcessExitedError);
    assert.equal(recoverCalls.length, 0, 'no recovery for agent_run owner');
  });
});

describe('AcpAgentSession Pages turn context and attribution', () => {
  it('sends manifest context only to the model and exposes attribution only for the owning send', async () => {
    let activeGetter: (() => { turnId: string; assistantId: string } | null) | undefined;
    let modelText = '';
    let duringPrompt: { turnId: string; assistantId: string } | null = null;
    const client = {
      async *prompt(_sid: string, text: string) {
        modelText = text;
        duringPrompt = activeGetter?.() ?? null;
        yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
      },
    };
    const runtime = {
      host: michiTestHost(),
      ensureClient: async () => client,
      getCurrentMode: () => null,
      getCurrentModel: () => null,
      beginMcpSessionTurn: (_sid: string, getter: typeof activeGetter) => {
        activeGetter = getter;
        return () => { activeGetter = undefined; };
      },
    } as unknown as AcpAgentRuntime;
    const session = new AcpAgentSession('node-pages', 'sid-pages', runtime, '/tmp', {
      owner: { mode: 'interactive', key: 'node-pages' },
    });

    for await (const _event of session.send('raw user text', {
      turnId: 'turn-canonical',
      assistantMessageId: 'assistant-canonical',
      pageContext: 'Michi Pages manifest (JSON): {}',
    })) { /* drain */ }

    assert.match(modelText, /^Michi Pages manifest \(JSON\): \{\}\n\n---\n\nraw user text/);
    assert.deepEqual(duringPrompt, { turnId: 'turn-canonical', assistantId: 'assistant-canonical' });
    assert.deepEqual(session.getHistory(), [{ role: 'user', content: 'raw user text' }]);
    assert.equal(session.getActivePageTurnAttribution(), null);
    assert.equal(activeGetter, undefined);
  });

  it('sends the workspace instructions, then the Michi Memory block, ahead of the Pages context, after the first-message preamble, and keeps them out of history', async () => {
    const prompts: string[] = [];
    const client = {
      async *prompt(_sid: string, text: string) {
        prompts.push(text);
        yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
      },
    };
    const runtime = {
      host: michiTestHost(),
      ensureClient: async () => client,
      getCurrentMode: () => null,
      getCurrentModel: () => null,
    } as unknown as AcpAgentRuntime;
    const session = new AcpAgentSession('node-memory', 'sid-memory', runtime, '/tmp', {
      owner: { mode: 'interactive', key: 'node-memory' },
    });
    session.primeFirstMessage('FIRST-MESSAGE PREAMBLE');

    for await (const _event of session.send('first question', {
      instructionsContext: 'Workspace instructions as they are now:\n\nUse pnpm.',
      memoryContext: '<michi-memory>\n- Reply in Chinese. (preference)\n</michi-memory>',
      pageContext: 'Michi Pages manifest (JSON): {}',
    })) { /* drain */ }
    for await (const _event of session.send('second question')) { /* drain */ }

    assert.match(prompts[0]!, /^FIRST-MESSAGE PREAMBLE\nWorkspace instructions as they are now:\n\nUse pnpm\.\n\n---\n\n<michi-memory>\n- Reply in Chinese\. \(preference\)\n<\/michi-memory>\n\n---\n\nMichi Pages manifest \(JSON\): \{\}\n\n---\n\nfirst question/);
    assert.match(prompts[1]!, /^second question/, 'a turn without a block sends none');
    assert.deepEqual(session.getHistory().filter((m) => m.role === 'user').map((m) => m.content), ['first question', 'second question']);
  });
});

describe('AcpAgentSession auto-retry is visible to the UI', () => {
  it('transient retry reads as "model unavailable", not "cannot reach"', async () => {
    const { runtime } = scriptedRuntime([
      new ACPError('failed to generate a response'),
      [{ sessionUpdate: 'turn_end', stopReason: 'end_turn' }],
    ]);
    const session = new AcpAgentSession('vis-2', 'sid-vis-2', runtime, '/tmp');

    const events = [];
    for await (const ev of session.send('hi')) events.push(ev);

    const retryStart = events.find((e) => e.kind === 'retry_start') as
      | { kind: 'retry_start'; detail?: string }
      | undefined;
    assert.ok(retryStart, 'transient failure must also surface a retry_start');
    assert.equal(
      retryStart.detail,
      'The selected model is temporarily unavailable. Retrying (attempt 1)…',
      'transient retry detail describes model availability without claiming Kiro is unreachable',
    );
  });
});

describe('AcpAgentSession model fallback', () => {
  it('reports a move to the fallback model as one provider warning and carries on', async () => {
    const { runtime } = scriptedRuntime([[
      { sessionUpdate: 'warning', source: 'kiro', category: 'provider', code: 'model_fallback',
        message: 'Switched to claude-opus-5.5 because claude-fable-5.2 is not available' },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } },
    ]]);
    const session = new AcpAgentSession('fallback-node', 'fallback-session', runtime, '/tmp');
    const events: Array<Record<string, unknown>> = [];
    for await (const event of session.send('hi')) events.push(event as Record<string, unknown>);
    assert.deepEqual(events.filter((event) => event.kind === 'warning'), [{
      kind: 'warning', source: 'kiro', category: 'provider', code: 'model_fallback',
      message: 'Switched to claude-opus-5.5 because claude-fable-5.2 is not available',
    }]);
    assert.ok(events.some((event) => event.kind === 'chunk' && event.text === 'done'));
  });
});
