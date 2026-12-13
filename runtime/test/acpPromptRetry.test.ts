import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultHost } from '../src/core/defaultHost';
import { AcpAgentRuntime } from '../src/adapters/kiro/AcpAgentRuntime';
import { AcpAgentSession } from '../src/adapters/kiro/AcpAgentSession';
import { ACPNotRunningError, type AcpClient } from '../src/adapters/kiro/acpClient';

async function send(runtime: AcpAgentRuntime) {
    const session = new AcpAgentSession('node', 'native', runtime, '/tmp');
    for await (const _ of session.send('hello')) { /* drain */ }
}

function customRuntime() {
    return new AcpAgentRuntime({ host: createDefaultHost(), bridge: {}, engine: 'v2', launch: { bin: '/custom/kiro', args: () => [] } });
}

test('lost prompt response with a custom Kiro v2 launch', async () => {
    const runtime = customRuntime();
    let prompts = 0;
    runtime.ensureClient = async () => ({ async *prompt() {
        if (++prompts === 1) throw new ACPNotRunningError('process exited');
        yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
    } }) as unknown as AcpClient;
    runtime.recoverSession = async () => true;
    await send(runtime);
    assert.equal(prompts, 2);
});

test('a custom launch safely recovers an initialization failure before submitting its prompt', async () => {
    const runtime = customRuntime();
    let opens = 0, prompts = 0;
    runtime.ensureClient = async () => {
        if (++opens === 1) throw new ACPNotRunningError('process exited during initialize');
        return { async *prompt() { prompts++; yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' }; } } as unknown as AcpClient;
    };
    runtime.recoverSession = async () => true;
    await send(runtime);
    assert.equal(prompts, 1);
    assert.equal(opens, 2);
});
