import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { executeBash } from '../src/agents/tools/bash';
import * as processes from '../src/agents/processTree';

test('bash abort before dispatch never creates a child', async (t) => {
  t.mock.method(processes, 'spawnAgentProcess', () => { assert.fail('must not spawn'); });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(executeBash({ command: 'echo should-not-run' }, '/tmp', { signal: controller.signal }), { name: 'AbortError' });
});

test('bash publishes output while running and stops publishing on abort', { skip: process.platform === 'win32' }, async () => {
  const controller = new AbortController();
  const updates: string[] = [];
  const running = executeBash({ command: `trap 'echo stopped >&2; exit' TERM; echo ready >&2; sleep 2` }, '/tmp', {
    signal: controller.signal,
    onOutput: (output) => {
      updates.push(output);
      controller.abort();
    },
  });
  await assert.rejects(running, { name: 'AbortError' });
  assert.deepEqual(updates, ['ready\n']);
});

for (const ignoreTerm of [false, true]) {
  test(`bash cancellation retires its real process group${ignoreTerm ? ' with forced escalation' : ''}`, { skip: process.platform === 'win32' }, async (t) => {
    const spawn = processes.spawnAgentProcess;
    let child: ReturnType<typeof spawn> | undefined;
    let closed: Promise<unknown> | undefined;
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    t.mock.method(processes, 'spawnAgentProcess', (...args: Parameters<typeof spawn>) => {
      child = spawn(...args);
      closed = once(child, 'close');
      child.stdout.on('data', () => ready());
      return child;
    });
    t.after(() => { if (child?.pid) processes.killProcessTree(child.pid, 'SIGKILL'); });
    const controller = new AbortController();
    const command = `${ignoreTerm ? "trap '' TERM; " : ''}echo ready; sleep 60 & wait`;
    const stopped = assert.rejects(executeBash({ command }, '/tmp', { signal: controller.signal }), { name: 'AbortError' });
    await started;
    const at = Date.now();
    controller.abort();
    await stopped;
    await closed;
    assert.ok(Date.now() - at < 4_000, 'cancel has a bounded escalation path');
    assert.ok(child?.exitCode !== null || child?.signalCode !== null);
  });
}

test('bash progress includes new output beyond the final capture cap', { skip: process.platform === 'win32' }, async () => {
  const updates: string[] = [];
  const result = await executeBash({ command: `node -e 'process.stdout.write("x".repeat(1024*1024)+"\\n")'; echo progress-after-cap; sleep 0.3` }, '/tmp', {
    onOutput: output => updates.push(output),
  });
  assert.equal(result.details?.exitCode, 0);
  assert.ok(updates.some(output => output.includes('progress-after-cap')));
  const output = result.content[0];
  assert.ok(output?.type === 'text');
  assert.match(output.text, /output buffer hit/);
});
