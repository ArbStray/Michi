// permissionRequestEvent (core/approvals.ts): the one permission_request every
// runtime sends. The cross-runtime run of the same approval is
// backend/test/runtimeScenarioMatrix.test.ts (permission-approved).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chatApprovalOptions, forcedApprovalOptions, permissionRequestEvent } from '../src/core/approvals';
import { canonicalClaudeToolName } from '../src/adapters/claude/claudeToolNames';
import { codexPermissionRequest } from '../src/adapters/codex/codexApprovalMapping';
import { acpPermissionToolName, kiroBrokerToolName } from '../src/adapters/kiro/kiroToolNames';

const ONCE = [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const }];

describe('permissionRequestEvent', () => {
  it('titles the request by the canonical tool, details the call, and names the call it gates', () => {
    assert.deepEqual(permissionRequestEvent({ requestId: 7, toolCallId: 'call-1', toolName: 'bash', input: { command: 'echo hello' }, options: ONCE, source: 'test' }), {
      kind: 'permission_request', requestId: 7, toolCallId: 'call-1', title: 'Approve bash?', detail: 'Command: echo hello', options: ONCE, source: 'test',
      call: { toolName: 'bash', input: { command: 'echo hello' } },
    });
  });

  it('leaves out what it does not know: no call id, no detail, no source', () => {
    assert.deepEqual(permissionRequestEvent({ requestId: 1, toolName: 'list_pages', input: {}, options: [] }),
      { kind: 'permission_request', requestId: 1, title: 'Approve list_pages?', options: [], call: { toolName: 'list_pages', input: {} } });
  });

  it("shows the agent's own words only where Michi has none", () => {
    const native = { title: 'Run command', detail: '$ echo hello' };
    assert.equal(permissionRequestEvent({ requestId: 1, toolName: 'bash', input: { command: 'ls' }, native, options: [] }).title, 'Approve bash?');
    assert.equal(permissionRequestEvent({ requestId: 1, toolName: 'bash', input: { command: 'ls' }, native, options: [] }).detail, 'Command: ls');
    assert.deepEqual(permissionRequestEvent({ requestId: 1, native, options: [] }),
      { kind: 'permission_request', requestId: 1, title: 'Run command', detail: '$ echo hello', options: [], call: { toolName: 'unknown' } });
    assert.equal(permissionRequestEvent({ requestId: 1, options: [] }).title, 'Approve tool use?');
  });

  it('leads with a reason, ends with notes, and names a subagent that asks', () => {
    const event = permissionRequestEvent({ requestId: 1, toolName: 'bash', input: { command: 'git push' }, options: forcedApprovalOptions(),
      reason: 'Michi asks before a push.', notes: ['Working directory: /w', undefined], subagent: { name: 'researcher\nsecond line' } });
    assert.equal(event.title, 'Approve bash? (subagent researcher)');
    assert.equal(event.detail, 'Michi asks before a push.\n\nCommand: git push\nWorking directory: /w');
    assert.equal(permissionRequestEvent({ requestId: 1, toolName: 'bash', options: [], subagent: {} }).title, 'Approve bash? (subagent)');
  });

  it('reviews a plan by its text', () => {
    assert.deepEqual(permissionRequestEvent({ requestId: 1, toolCallId: 'p', review: 'plan', input: { plan: '1. Do it' }, options: [] }),
      { kind: 'permission_request', requestId: 1, toolCallId: 'p', title: 'Approve the plan?', detail: 'Plan: 1. Do it', options: [],
        call: { toolName: 'unknown', input: { plan: '1. Do it' } } });
  });

  it('reads the same for one shell approval from Claude, Codex and Kiro v3', () => {
    const claude = permissionRequestEvent({ requestId: 1, toolCallId: 'tool-1', toolName: canonicalClaudeToolName('Bash'), input: { command: 'echo hello' },
      options: chatApprovalOptions('Bash') });
    const codex = codexPermissionRequest(1, { itemId: 'tool-1', command: 'echo hello' }, 'bash', chatApprovalOptions('bash'));
    // kiro-cli v3: the name is _meta.kiro.toolId, the request is titled with its command (permissionToolNames.test.ts).
    const request = { toolCall: { toolCallId: 'tool-1', status: 'pending', title: 'echo hello' },
      meta: { kiro: { toolId: 'run_command', consent: { capability: 'shell', resource: 'echo hello' } } } };
    const kiro = permissionRequestEvent({ requestId: 1, toolCallId: 'tool-1', toolName: kiroBrokerToolName(request.toolCall, request.meta),
      input: { command: 'echo hello' }, native: { title: request.toolCall.title }, options: chatApprovalOptions(acpPermissionToolName(request.toolCall, request.meta)) });
    const shape = (event: typeof claude) => ({ toolCallId: event.toolCallId, title: event.title, detail: event.detail,
      options: event.options.map((option) => `${option.kind}${option.disabled ? '(disabled)' : ''}`) });
    const expected = { toolCallId: 'tool-1', title: 'Approve bash?', detail: 'Command: echo hello',
      options: ['reject_once', 'allow_once', 'allow_always', 'allow_session'] };
    assert.deepEqual({ claude: shape(claude), codex: shape(codex), kiro: shape(kiro) }, { claude: expected, codex: expected, kiro: expected });
  });
});

describe('Kiro v3 Always allow', () => {
  it("is offered for a request kiro-cli names by its tool id, under Kiro's own name", () => {
    const shell = { toolCall: { toolCallId: 't', status: 'pending', title: 'echo hi' }, meta: { kiro: { toolId: 'run_command' } } };
    assert.equal(acpPermissionToolName(shell.toolCall, shell.meta), 'run_command');
    const always = chatApprovalOptions(acpPermissionToolName(shell.toolCall, shell.meta)).find((option) => option.kind === 'allow_always');
    assert.deepEqual(always, { optionId: 'allow_always', name: 'Always allow this tool', kind: 'allow_always' });
  });

  it('names a v3 shell request by its tool id, not by a command that reads like a built-in', () => {
    const titledWrite = { toolCall: { toolCallId: 't', status: 'pending', title: 'write' }, meta: { kiro: { toolId: 'run_command' } } };
    assert.equal(acpPermissionToolName(titledWrite.toolCall, titledWrite.meta), 'run_command');
  });

  it('stays unnamed, and not grantable, when nothing names the tool', () => {
    assert.equal(acpPermissionToolName({ toolCallId: 't', title: 'Running: echo hi' }, {}), undefined);
    assert.equal(chatApprovalOptions(undefined).find((option) => option.kind === 'allow_always')?.disabled, true);
  });
});
