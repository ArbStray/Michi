import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCallState } from '../../../state/chatTypes';
import { stripEnv } from './commandPhrase';
import { subagentToolInfo } from './subagentTools';
import { changesState, findRecoveries, toolOutcomeIcon } from './toolEffect';
import { parseDetailStats, toolCommand, toolPath, toolPattern, toolPurpose, toolRowDetail } from './toolInput';
import { isTaskListCall, michiCopy, toolKind } from './toolKind';
import { setToolMemo } from './toolMemo';
import { summarizeOutcome } from './toolOutcome';
import { mergeToolPhrases, toolIntent, toolPhrase, toolRecord } from './toolPhrase';
import { stepName, stepView } from './toolStep';
import { summarizeWork } from './toolSummary';
import { isFailedStatus, isTerminalStatus } from './toolStatus';

const T0 = 1_000_000;
const json = (value: unknown) => JSON.stringify(value);

/** Calls as runtimes report them: Claude, Kiro, Codex and Pi, Michi's and MCP tools, subagents, cut-off input. */
function corpus(): ToolCallState[] {
  let n = 0;
  const call = (fields: Partial<ToolCallState> & { title: string }): ToolCallState => {
    n += 1;
    return { id: `c${n}`, status: 'completed', startedAt: T0 + n * 1000, endedAt: T0 + n * 1000 + 400 + n * 37, ...fields };
  };
  const testRun = { command: 'cd /repo && npm test -w frontend -- src/a.test.ts', description: 'Run the unit tests' };
  const task = { subagent_type: 'general-purpose', description: 'Explore the repo', prompt: 'Find every caller of parseDetailObject' };
  return [
    // Claude: the input, and the same input dumped into detail.
    call({ title: 'Bash', kind: 'tool', inputJson: json(testRun), detail: json(testRun), output: 'Tests  3 passed (3)' }),
    // A typecheck that failed under an env prefix, then passed without it: a recovery.
    call({ title: 'Bash', kind: 'tool', status: 'failed', inputJson: json({ command: 'CI=1 npm run typecheck -w frontend' }), output: 'src/a.ts(3,1): error TS2322\nExit code 2' }),
    call({ title: 'Bash', kind: 'tool', inputJson: json({ command: 'npm run typecheck -w frontend' }) }),
    // Commit and push: state changes with their own glyphs.
    call({ title: 'Bash', kind: 'tool', inputJson: json({ command: 'git add -A && git commit -m "perf: parse once"' }) }),
    call({ title: 'Bash', kind: 'execute', inputJson: json({ command: 'git push origin dev' }) }),
    // Codex: the command inside a zsh -lc wrapper, under `cmd`.
    call({ title: 'exec', kind: 'execute', inputJson: json({ cmd: "zsh -lc 'rg -n parseDetailObject frontend/src'" }) }),
    // Pi reports every tool as execute.
    call({ title: 'bash', kind: 'execute', inputJson: json({ command: 'ls -la frontend/src' }) }),
    call({ title: 'Read', kind: 'read', inputJson: json({ file_path: '/repo/frontend/src/index.css' }) }),
    // Kiro reads several files in one call.
    call({ title: 'Reading files', kind: 'read', inputJson: json({ operations: [{ mode: 'Line', path: '/repo/a.ts' }, { mode: 'Line', path: '/repo/b.ts' }] }) }),
    call({ title: 'Edit', kind: 'edit', inputJson: json({ file_path: '/repo/frontend/src/index.css', old_string: 'a {\n}', new_string: 'a {\n  color: red;\n}' }) }),
    // Kiro writes a whole file as an edit.
    call({ title: 'Creating new.ts', kind: 'edit', inputJson: json({ command: 'create', path: '/repo/new.ts', file_text: 'export {};\n' }) }),
    call({ title: 'Grep', kind: 'search', inputJson: json({ pattern: 'send-motion|data-send-motion', path: '/repo/frontend/src' }) }),
    call({ title: 'Finding files', kind: 'search', inputJson: json({ pattern: '**/*.test.ts' }) }),
    // An MCP tool whose detail the runtime overwrote with its result content.
    call({ title: 'mcp__docs__search', kind: 'tool', inputJson: json({ query: 'WeakMap' }), detail: json([{ type: 'text', text: 'WeakMap keys are held weakly' }]), output: 'WeakMap keys are held weakly' }),
    call({ title: 'Running: @docs-server/search_docs', kind: 'other', inputJson: json({ query: 'memo', __tool_use_purpose: 'Look up how memo works' }) }),
    // Michi's own tool, named from its input.
    call({ title: 'mcp__michi__search_messages', kind: 'tool', inputJson: json({ query: 'parse once' }) }),
    // A Claude subagent (input in detail too) and a Kiro one.
    call({ title: 'Task', kind: 'tool', inputJson: json(task), detail: json(task) }),
    call({ title: 'Delegating', kind: 'subagent', inputJson: json({ name: 'code_reviewer', task: 'Review the diff' }) }),
    // Kiro's task list: plumbing, left out of a run's sentence.
    call({ title: 'Completing #1', kind: 'other', inputJson: json({ completed_task_ids: ['1'] }) }),
    // Input cut off mid-string, and a detail cut off too.
    call({ title: 'Bash', kind: 'tool', status: 'failed', inputJson: '{"command": "npm run lint -w front', detail: '{"file_path": "/repo/x' }),
    // A plain-text detail beside a JSON input.
    call({ title: 'Read', kind: 'read', inputJson: json({ file_path: '/repo/README.md' }), detail: 'Read: /repo/README.md' }),
    // A declined call.
    call({ title: 'Bash', kind: 'tool', status: 'failed', inputJson: json({ command: 'rm -rf build' }), output: 'Permission to use Bash with command rm -rf build has been denied.' }),
    // The read failed, and a later read of the same file recovered it.
    call({ title: 'Read', kind: 'read', status: 'error', inputJson: json({ file_path: '/repo/missing.ts' }), output: 'File does not exist.' }),
    call({ title: 'Read', kind: 'read', inputJson: json({ file_path: '/repo/missing.ts' }) }),
    // Still running, and one whose input never arrived.
    call({ title: 'Bash', kind: 'tool', status: 'in_progress', inputJson: json({ command: 'npm run build' }) }),
    call({ title: 'Bash', kind: 'tool', status: 'failed' }),
  ];
}

/** Every question the transcript asks of one call. */
function callFacts(t: ToolCallState) {
  return {
    kind: toolKind(t), command: toolCommand(t), path: toolPath(t), pattern: toolPattern(t), purpose: toolPurpose(t),
    intent: toolIntent(t), subagent: subagentToolInfo(t), copy: michiCopy(t), taskList: isTaskListCall(t),
    changes: changesState(t), icon: toolOutcomeIcon(t), phrase: toolPhrase(t), name: stepName(t),
    step: stepView(t, false), stepRecovered: stepView(t, true), rowDetail: toolRowDetail(t),
  };
}

/** What a run's line says, as LineRun and LineWorkFold ask it. */
function runFacts(tools: readonly ToolCallState[]) {
  const recovered = findRecoveries(tools);
  return {
    recovered: [...recovered],
    outcome: summarizeOutcome(tools, recovered),
    work: summarizeWork(tools),
    merged: mergeToolPhrases(tools).map(({ tools: of, ...p }) => ({ ...p, ids: of.map((t) => t.id) })),
    record: toolRecord(tools),
  };
}

/** Each call alone, every three in a row, and the whole turn. */
function runs(tools: readonly ToolCallState[]): ToolCallState[][] {
  const out = tools.map((t) => [t]);
  for (let i = 0; i + 3 <= tools.length; i++) out.push(tools.slice(i, i + 3));
  out.push([...tools]);
  return out;
}

function transcript(tools: readonly ToolCallState[]) {
  return { calls: tools.map(callFacts), runs: runs(tools).map(runFacts) };
}

/** The summaries a settled transcript renders: each run's line and its steps' icons. */
function settledRender(tools: readonly ToolCallState[]) {
  for (const run of runs(tools)) summarizeOutcome(run, findRecoveries(run));
  for (const t of tools) { toolOutcomeIcon(t); stepName(t); }
}

function parseCallsOf(fn: () => void): number {
  const before = parseDetailStats.calls;
  fn();
  return parseDetailStats.calls - before;
}

function memoOff<T>(fn: () => T): T {
  setToolMemo(false);
  try { return fn(); } finally { setToolMemo(true); }
}

/** findRecoveries before it kept the first success per key: every failure compared with each later call. */
function pairwiseRecoveries(tools: readonly ToolCallState[]): Map<string, string> {
  const key = (tool: ToolCallState) => {
    const kind = toolKind(tool);
    if (kind === 'bash') {
      const command = toolCommand(tool);
      return command ? `bash:${stripEnv(command).replace(/\s+/g, ' ').trim()}` : undefined;
    }
    const path = toolPath(tool);
    return path ? `${kind}:${path}` : undefined;
  };
  const out = new Map<string, string>();
  tools.forEach((failed, i) => {
    if (!isFailedStatus(failed.status)) return;
    const k = key(failed);
    if (!k) return;
    const fix = tools.slice(i + 1).find((t) =>
      isTerminalStatus(t.status) && !isFailedStatus(t.status) && toolKind(t) === toolKind(failed) && key(t) === k);
    if (fix) out.set(failed.id, fix.id);
  });
  return out;
}

afterEach(() => { setToolMemo(true); });

describe('per-call memo', () => {
  it('says the same of every call and run as computing each answer afresh', () => {
    const fresh = memoOff(() => transcript(corpus()));
    const tools = corpus();
    expect(transcript(tools)).toEqual(fresh);
    // Asked again, from what was kept.
    expect(transcript(tools)).toEqual(fresh);
  });

  it('reads no input again for a settled transcript it has summarized', () => {
    const off = parseCallsOf(() => memoOff(() => settledRender(corpus())));
    const tools = corpus();
    const first = parseCallsOf(() => settledRender(tools));
    const again = parseCallsOf(() => settledRender(tools));
    expect(again).toBe(0);
    expect(first * 10).toBeLessThan(off);
  });

  it('follows a call updated in place while its input streams in', () => {
    const full = json({ command: 'git add -A && git commit -m "x" && npm test', description: 'Commit and run the tests' });
    const live: ToolCallState = { id: 'live', title: 'Bash', kind: 'tool', status: 'in_progress', startedAt: T0 };
    const before = corpus().slice(0, 3);
    for (let end = 0; end <= full.length; end += 5) {
      live.inputJson = full.slice(0, end) || undefined;
      const turn = [...before, live];
      expect(transcript(turn)).toEqual(memoOff(() => transcript(turn)));
    }
    live.inputJson = full;
    live.status = 'failed';
    live.output = 'Exit code 1';
    const turn = [...before, live];
    expect(transcript(turn)).toEqual(memoOff(() => transcript(turn)));
  });

  it('follows a streaming call copied on each update, as the turn projection does', () => {
    const full = json({ file_path: '/repo/frontend/src/a.ts', old_string: 'x', new_string: 'y' });
    let call: ToolCallState = { id: 'edit', title: 'Edit', kind: 'edit', status: 'pending', startedAt: T0 };
    for (let end = 0; end <= full.length; end += 4) {
      call = { ...call, inputJson: full.slice(0, end) || undefined };
      expect(callFacts(call)).toEqual(memoOff(() => callFacts(call)));
    }
    call = { ...call, status: 'completed', endedAt: T0 + 900 };
    expect(transcript([call])).toEqual(memoOff(() => transcript([call])));
  });

  it('finds the same recoveries as comparing every failure with each later call', () => {
    let seed = 7;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const shapes: Array<Partial<ToolCallState> & { title: string }> = [
      { title: 'Bash', kind: 'tool', inputJson: json({ command: 'npm test' }) },
      { title: 'Bash', kind: 'tool', inputJson: json({ command: 'CI=1  npm   test' }) },
      { title: 'Bash', kind: 'tool', inputJson: json({ command: 'npm run lint' }) },
      { title: 'Bash', kind: 'tool' },
      { title: 'Read', kind: 'read', inputJson: json({ file_path: '/a.ts' }) },
      { title: 'Edit', kind: 'edit', inputJson: json({ file_path: '/a.ts', old_string: 'a', new_string: 'b' }) },
      { title: 'Grep', kind: 'search', inputJson: json({ pattern: 'x', path: '/a.ts' }) },
      { title: 'mcp__docs__search', kind: 'tool', inputJson: json({ query: 'q' }) },
    ];
    const statuses = ['completed', 'failed', 'error', 'in_progress', 'cancelled'];
    for (let round = 0; round < 300; round++) {
      const tools = Array.from({ length: random(30) }, (_, i): ToolCallState => ({
        id: `r${round}-${i}`, status: statuses[random(statuses.length)], ...shapes[random(shapes.length)],
      }));
      const expected = [...memoOff(() => pairwiseRecoveries(tools))];
      expect([...findRecoveries(tools)]).toEqual(expected);
    }
  });
});
