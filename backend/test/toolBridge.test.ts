import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeArtifactTool } from '../src/agents/artifactTools';
import { createAgentToolBridge, spawnBranchesToolResult } from '../src/agents/toolBridge';

const tmpDirs: string[] = [];

function mkTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-tool-bridge-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the tool bridge forwards live Agent Runs availability without caching it', () => {
  let enabled = false;
  const bridge = createAgentToolBridge({
    createChild: async () => ({ chatId: 'child', nodeId: 'child' }),
    agentRunToolsEnabled: () => enabled,
  });
  assert.equal(bridge.agentRunToolsEnabled?.(), false);
  enabled = true;
  assert.equal(bridge.agentRunToolsEnabled?.(), true);
});

describe('AgentToolBridge contexts', () => {
  test('does not report success when durable metadata cannot be recorded', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }),
      persistContext: () => false,
    });

    assert.deepEqual(bridge.saveContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'v1' }), { error: { code: 'UNAVAILABLE', message: 'could not register artifact @notes. Fix: retry when workspace storage is available' } });
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'v1');
  });

  test('returns the durable context id in save and update results', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }),
      persistContext: () => 'ctx-durable',
    });

    assert.deepEqual(
      bridge.saveContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'v1' }),
      { id: 'ctx-durable', name: 'notes', filePath: '.contexts/notes.md', size: 2 },
    );
    assert.deepEqual(
      bridge.updateContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'version two' }),
      { id: 'ctx-durable', name: 'notes', filePath: '.contexts/notes.md', size: 11 },
    );
  });

  test('saveContext creates a context file and updateContext rewrites it', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    const saved = bridge.saveContext({ cwd, name: 'notes', body: 'v1' });
    assert.deepEqual(saved, { name: 'notes', filePath: '.contexts/notes.md', size: 2 });
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'v1');

    const updated = bridge.updateContext({ cwd, name: 'notes', body: 'version two' });
    assert.deepEqual(updated, { name: 'notes', filePath: '.contexts/notes.md', size: 11 });
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'version two');
  });

  test('saveContext and updateContext do not write through a symlink a repository committed', () => {
    const cwd = mkTmpDir();
    const outside = path.join(mkTmpDir(), 'notes.md');
    fs.writeFileSync(outside, 'mine');
    fs.mkdirSync(path.join(cwd, '.contexts'));
    fs.symlinkSync(outside, path.join(cwd, '.contexts/notes.md'));
    const linkedCwd = mkTmpDir();
    fs.symlinkSync(path.dirname(outside), path.join(linkedCwd, '.contexts'));
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    assert.deepEqual(bridge.updateContext({ cwd, name: 'notes', body: 'payload' }), { error: { code: 'NOT_ALLOWED', message: 'artifact @notes has a symbolic link in its destination. Fix: use a regular .contexts directory and artifact file' } });
    assert.deepEqual(bridge.saveContext({ cwd, name: 'notes', body: 'payload' }), { error: { code: 'NOT_ALLOWED', message: 'artifact @notes has a symbolic link in its destination. Fix: use a regular .contexts directory and artifact file' } });
    assert.deepEqual(bridge.updateContext({ cwd: linkedCwd, name: 'notes', body: 'payload' }), { error: { code: 'NOT_ALLOWED', message: 'artifact @notes has a symbolic link in its destination. Fix: use a regular .contexts directory and artifact file' } });
    assert.equal(fs.readFileSync(outside, 'utf-8'), 'mine');
  });

  test('updateContext rejects missing or invalid contexts', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    assert.deepEqual(bridge.updateContext({ cwd, name: 'missing', body: 'new' }), { error: { code: 'NOT_FOUND', message: 'artifact @missing does not exist. Fix: create it with save_artifact' } });
    assert.deepEqual(bridge.updateContext({ cwd, name: '../bad', body: 'new' }), { error: { code: 'INVALID_ARGUMENT', message: 'name "../bad" may contain only letters of any language, digits, _ and -, with no spaces or other punctuation. Fix: rename it, for example to "bad"' } });
    assert.deepEqual(bridge.updateContext({ cwd, name: '...', body: 'new' }), { error: { code: 'INVALID_ARGUMENT', message: 'name "..." may contain only letters of any language, digits, _ and -, with no spaces or other punctuation. Fix: rename it using only those characters' } });
  });

  test('names in any language are saved in NFC, and the byte limit says how long the name was', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    assert.deepEqual(bridge.saveContext({ cwd, name: ' ガイド '.normalize('NFD'), body: 'v1' }), { name: 'ガイド', filePath: '.contexts/ガイド.md', size: 2 });
    assert.deepEqual(bridge.updateContext({ cwd, name: 'ガイド'.normalize('NFD'), body: 'v2' }), { name: 'ガイド', filePath: '.contexts/ガイド.md', size: 2 });
    assert.deepEqual(fs.readdirSync(path.join(cwd, '.contexts')), ['ガイド.md']);
    assert.deepEqual(bridge.saveContext({ cwd, name: 'हिन्दी', body: 'v1' }), { name: 'हिन्दी', filePath: '.contexts/हिन्दी.md', size: 2 });

    const longest = '札'.repeat(66);
    assert.deepEqual(bridge.saveContext({ cwd, name: longest, body: 'v1' }), { name: longest, filePath: `.contexts/${longest}.md`, size: 2 });
    assert.deepEqual(bridge.saveContext({ cwd, name: '札'.repeat(67), body: 'v1' }), { error: { code: 'INVALID_ARGUMENT',
      message: `name "${'札'.repeat(39)}…" is 201 bytes; a name may be at most 200 bytes of UTF-8 (a CJK character takes 3). Fix: shorten it` } });
  });
});

describe('AgentToolBridge spawned identity', () => {
  test('returns the backend-created nodeId together with chatId', async () => {
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'chat-child', nodeId: 'node-child' }),
    });
    const created = await bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Child', prompt: 'Investigate' }],
    });
    assert.deepEqual(created, [{
      title: 'Child', prompt: 'Investigate', chatId: 'chat-child', nodeId: 'node-child',
    }]);
  });
});

describe('AgentToolBridge branches on a delegation policy rule', () => {
  test('passes a topic\'s taskClass to its child, and refuses the whole call when one cannot resolve', async () => {
    const children: Array<{ title: string; role?: { taskClass?: string; profile?: string } }> = [];
    const bridge = createAgentToolBridge({
      createChild: async (args) => { children.push({ title: args.title, ...(args.role ? { role: args.role } : {}) }); return { chatId: `c-${children.length}`, nodeId: `n-${children.length}` }; },
      branchRoleRefusal: ({ role }) => (role.taskClass === 'exec' ? null : { code: 'INVALID_ARGUMENT', message: `spawn_branches: the delegation policy has no taskClass "${role.taskClass}". Fix: leave taskClass out` }),
    });
    await bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Codex pane', prompt: 'Implement', taskClass: ' exec ' }, { title: 'Here', prompt: 'Look' }],
    });
    assert.deepEqual(children, [{ title: 'Codex pane', role: { taskClass: 'exec' } }, { title: 'Here' }]);
    children.length = 0;
    const refused = await bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Fine', prompt: 'Look' }, { title: 'Bad', prompt: 'Review', taskClass: 'review' }],
    });
    assert.equal(refused.length, 2);
    for (const item of refused) {
      assert.ok("error" in item);
      assert.match(item.error.message, /no taskClass "review"/);
    }
    assert.deepEqual(children, [], 'no child is made before every topic resolves');
  });
});

describe('AgentToolBridge arbitrary files', () => {
  test('registers images, binaries and extensionless files without rewriting bytes', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }), persistContext: () => 'ctx-file' });
    for (const filename of ['shot.PNG', 'report.pdf', 'page.html', 'archive.zip', 'audio.mp3', 'video.mp4', 'data']) {
      const bytes = Buffer.from([0, 255, 128, 1, 2]);
      fs.writeFileSync(path.join(cwd, filename), bytes);
      for (const source of [filename, path.join(cwd, filename)]) {
        assert.deepEqual(bridge.saveContext({ cwd, chatId: 'c', name: 'output', path: source }), {
          id: 'ctx-file', name: 'output', filePath: filename, size: bytes.length,
        });
      }
      assert.deepEqual(fs.readFileSync(path.join(cwd, filename)), bytes);
    }
    assert.equal(fs.existsSync(path.join(cwd, '.contexts')), false);
  });

  test('rejects missing files, directories, traversal, external symlinks and ambiguous sources', () => {
    const cwd = mkTmpDir();
    const outside = mkTmpDir();
    fs.writeFileSync(path.join(outside, 'secret'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret'), path.join(cwd, 'escape'));
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }) });
    for (const source of ['missing', '.', 'escape', path.join(outside, 'secret'), path.relative(cwd, path.join(outside, 'secret'))]) {
      const result = bridge.saveContext({ cwd, name: 'file', path: source });
      assert.ok(result && 'error' in result);
      const expected = source === 'missing' ? { code: 'NOT_FOUND', message: 'path "missing" does not exist. Fix: pass the path of an existing workspace file' }
        : source === '.' ? { code: 'INVALID_ARGUMENT', message: 'path "." is not a regular file. Fix: pass the path of a regular workspace file' }
        : source === 'escape' ? { code: 'NOT_ALLOWED', message: 'path "escape" resolves through a disallowed symbolic link. Fix: use a regular file inside the workspace' }
        : { code: 'INVALID_ARGUMENT', message: `path "${source}" is outside this workspace (${cwd}). Fix: copy the file into the workspace and pass that path` };
      assert.deepEqual(result.error, expected);
    }
    assert.deepEqual(bridge.saveContext({ cwd, name: 'file' }), { error: { code: 'INVALID_ARGUMENT', message: 'artifact @file received neither body nor path. Fix: pass exactly one of body or path' } });
    assert.deepEqual(bridge.saveContext({ cwd, name: 'file', path: 'a', body: 'text' }), { error: { code: 'INVALID_ARGUMENT', message: 'artifact @file received both body and path. Fix: pass exactly one of body or path' } });
  });
});

test('spreadsheet registration explains the name and where to copy an external file', () => {
  const cwd = mkTmpDir();
  const source = path.join(mkTmpDir(), 'design.xlsx');
  const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }) });
  fs.writeFileSync(source, 'data');
  fs.writeFileSync(path.join(cwd, 'hotels.xlsx'), 'data');
  const save = (name: string, path: string) => writeArtifactTool('save_artifact', { name, path }, {
    onSaveArtifact: (name, body, path) => bridge.saveContext({ cwd, name, body, path }),
  });
  assert.deepEqual(save('云岛花园123处-20000101', 'hotels.xlsx').content, [{ type: 'text', text: 'Saved artifact: @云岛花园123处-20000101' }]);
  assert.deepEqual(save('云岛 hotels', 'hotels.xlsx'), { isError: true, content: [{ type: 'text',
    text: 'INVALID_ARGUMENT: name "云岛 hotels" may contain only letters of any language, digits, _ and -, with no spaces or other punctuation. Fix: rename it, for example to "云岛-hotels"' }] });
  const name = 'garden-metrics-design';
  assert.deepEqual(save(name, source), { isError: true, content: [{ type: 'text',
    text: `INVALID_ARGUMENT: path "${source}" is outside this workspace (${cwd}). Fix: copy the file into the workspace and pass that path` }] });
  fs.copyFileSync(source, path.join(cwd, 'design.xlsx'));
  assert.deepEqual(save(name, 'design.xlsx').content, [{ type: 'text', text: 'Saved artifact: @garden-metrics-design' }]);
});

test('one child failure leaves successful branches visible', async () => {
  const bridge = createAgentToolBridge({ createChild: async ({ title }) => {
    if (title === 'B') throw new Error('private database details');
    return { chatId: 'child-a', nodeId: 'node-a' };
  } });
  const results = await bridge.spawnBranches({ parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
    topics: ['A', 'B'].map(title => ({ title, prompt: 'Go' })) });
  assert.deepEqual(results, [
    { chatId: 'child-a', nodeId: 'node-a', title: 'A', prompt: 'Go' },
    { title: 'B', error: { code: 'UNAVAILABLE', message: 'child creation failed. Fix: retry this topic' } },
  ]);
  assert.deepEqual(spawnBranchesToolResult(results), { content: [{ type: 'text',
    text: 'Spawned 1 of 2 branches:\n- A (chatId: child-a)\nNot created:\n- "B" — UNAVAILABLE: child creation failed. Fix: retry this topic' }], details: { created: [results[0]] } });
  assert.deepEqual(spawnBranchesToolResult(results.slice(1)), { isError: true, content: [{ type: 'text',
    text: 'UNAVAILABLE: Spawned 0 of 1 branch:\nNot created:\n- "B" — UNAVAILABLE: child creation failed. Fix: retry this topic' }] });
});

test('both the per-call cap and a limit reached during creation account for every title', async () => {
  let created = 0;
  const bridge = createAgentToolBridge({
    createChild: async () => { created++; return { chatId: 'child', nodeId: 'child' }; },
    spawnRefusal: () => created ? 'spawn limit reached. Fix: continue in this thread' : null,
  });
  const results = await bridge.spawnBranches({ parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: false,
    topics: ['A', 'B', 'C', 'D', 'E', 'F'].map(title => ({ title, prompt: 'Go' })) });
  assert.equal(created, 1);
  assert.deepEqual(results.slice(1), [
    ...['B', 'C', 'D', 'E'].map(title => ({ title, error: { code: 'UNAVAILABLE', message: 'spawn limit reached. Fix: continue in this thread' } })),
    { title: 'F', error: { code: 'UNAVAILABLE', message: 'only 5 branches can be opened per call. Fix: submit this topic in a separate call' } },
  ]);
});
