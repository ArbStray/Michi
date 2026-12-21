import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createPiSdkHarness } from '../src/agents/pi/piSdkHarness';
import { PiSession } from '../src/agents/pi/PiSession';
import { loadPiAi, loadPiAgentCore, loadPiTypebox } from '../src/agents/pi/piAi';
import type { PiSessionDeps } from '../src/agents/pi/PiSession';
import { runOwner } from './helpers/owners';

const deps: PiSessionDeps = {
  bridge: { spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } },
  preamble: 'Only follow the host prompt.', cwd: '/tmp', enableFollowUps: false,
  workspaceId: 'workspace', ownerUserId: 'user', owner: runOwner('run', 'attempt'), profileHash: 'profile',
};

/** A solid-colour PNG of the given size. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const body = Buffer.concat([head.subarray(4), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body), 0);
    return Buffer.concat([head.subarray(0, 4), body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3, 0xff);
  row[0] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sizeOf(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.readUInt32BE(0) === 0x89504e47) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  assert.equal(bytes.readUInt16BE(0), 0xffd8, 'image block is a PNG or JPEG');
  let at = 2;
  while (at + 9 < bytes.length) {
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('no JPEG frame size');
}

/** A tool image taller than DeepSeek's 8192 px limit enters the model request at Michi's 2000 px edge. */
test('a tool result image taller than 8192 px reaches the provider fitted to 2000 px', async () => {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const { Type } = await loadPiTypebox();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  const tall = png(40, 10804);
  const shot = {
    name: 'shot', label: 'Shot', description: 'A tool that returns a full-page screenshot', parameters: Type.Object({}),
    async execute() { return { content: [{ type: 'image', mimeType: 'image/png', data: tall.toString('base64') }], details: {} }; },
  };
  let requests = 0;
  let captured: any;
  const session = new PiSession('sdk-tool-image-fit', deps);
  const harness = await createPiSdkHarness('sdk-tool-image-fit', deps, core, {
    initialState: { systemPrompt: deps.preamble, model, tools: [shot], thinkingLevel: 'off', messages: [] },
    afterToolCall: (context: any, signal?: AbortSignal) => (session as any).afterToolCall(context, signal),
    streamFn: (_model: any, context: any) => {
      captured = context;
      const stream = ai.createAssistantMessageEventStream();
      const result = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: requests++ === 0 ? [{ type: 'toolCall', id: 'call-shot', name: 'shot', arguments: {} }] : [{ type: 'text', text: 'SEEN' }],
        usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: requests === 1 ? 'toolUse' : 'stop', timestamp: Date.now(),
      };
      queueMicrotask(() => stream.push({ type: 'done', reason: result.stopReason, message: result }));
      return stream;
    },
  });
  await harness.configureAuth(model.provider, 'synthetic-test-key');
  try {
    await harness.prompt('Look at the screenshot');
    const block = captured.messages
      .filter((message: any) => message.role === 'toolResult')
      .flatMap((message: any) => message.content)
      .find((part: any) => part.type === 'image');
    assert.ok(block, 'the tool image is in the request');
    const { width, height } = sizeOf(block.data);
    assert.equal(Math.max(width, height), 2000, 'long edge is fitted to 2000 px');
  } finally { await harness.dispose(); }
});

/** An image already within the limits is not decoded or re-encoded on its way to the provider. */
test('a tool result image within the limits reaches the provider unchanged', async () => {
  const ai: any = await loadPiAi();
  const core: any = await loadPiAgentCore();
  const { Type } = await loadPiTypebox();
  const model = ai.getModel('openai', 'gpt-4.1-mini');
  // Valid 1x1 PNG that Pi's Photon build cannot decode: only an over-limit image may be decoded here.
  const small = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=';
  const shot = {
    name: 'shot', label: 'Shot', description: 'A tool that returns a small screenshot', parameters: Type.Object({}),
    async execute() { return { content: [{ type: 'image', mimeType: 'image/png', data: small }], details: {} }; },
  };
  let requests = 0;
  let captured: any;
  const session = new PiSession('sdk-tool-image-keep', deps);
  const harness = await createPiSdkHarness('sdk-tool-image-keep', deps, core, {
    initialState: { systemPrompt: deps.preamble, model, tools: [shot], thinkingLevel: 'off', messages: [] },
    afterToolCall: (context: any, signal?: AbortSignal) => (session as any).afterToolCall(context, signal),
    streamFn: (_model: any, context: any) => {
      captured = context;
      const stream = ai.createAssistantMessageEventStream();
      const result = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: requests++ === 0 ? [{ type: 'toolCall', id: 'call-shot', name: 'shot', arguments: {} }] : [{ type: 'text', text: 'SEEN' }],
        usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: requests === 1 ? 'toolUse' : 'stop', timestamp: Date.now(),
      };
      queueMicrotask(() => stream.push({ type: 'done', reason: result.stopReason, message: result }));
      return stream;
    },
  });
  await harness.configureAuth(model.provider, 'synthetic-test-key');
  try {
    await harness.prompt('Look at the screenshot');
    const block = captured.messages
      .filter((message: any) => message.role === 'toolResult')
      .flatMap((message: any) => message.content)
      .find((part: any) => part.type === 'image');
    assert.equal(block?.data, small);
  } finally { await harness.dispose(); }
});

/** agent-core calls the same afterToolCall directly, without the SDK's tool_result hook. */
test('the afterToolCall seam fits an oversized tool image for the agent-core engine too', async () => {
  const session = new PiSession('core-tool-image-fit', deps);
  const tall = png(40, 10804).toString('base64');
  const out: any = await (session as any).afterToolCall({
    result: { content: [{ type: 'text', text: 'Read image shot.png' }, { type: 'image', mimeType: 'image/png', data: tall }] }, isError: false,
  });
  const block = out.content.find((part: any) => part.type === 'image');
  const { width, height } = sizeOf(block.data);
  assert.equal(Math.max(width, height), 2000, 'long edge is fitted to 2000 px');
});
