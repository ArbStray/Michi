import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isCommandRunLanguage, parseCommandRunStreamEvent, type CommandRunSummary } from '../src/index';

const run: CommandRunSummary = {
  runId: 'run-0123456789abcdef', instance: 'i1', command: 'git status', cwd: '/w',
  state: 'exited', exitCode: 0, startedAt: 1, endedAt: 2, droppedChars: 0,
};

describe('command run stream events', () => {
  test('reads each event the host sends', () => {
    assert.deepEqual(parseCommandRunStreamEvent('reset', JSON.stringify({ seq: 3, data: 'abc', run })), { type: 'reset', seq: 3, data: 'abc', run });
    assert.deepEqual(parseCommandRunStreamEvent('data', JSON.stringify({ seq: 5, data: 'de' })), { type: 'data', seq: 5, data: 'de' });
    assert.deepEqual(parseCommandRunStreamEvent('end', JSON.stringify({ seq: 5, run })), { type: 'end', seq: 5, run });
    assert.deepEqual(parseCommandRunStreamEvent('closed', JSON.stringify({ reason: 'phone-off' })), { type: 'closed', reason: 'phone-off' });
  });

  test('drops events without a usable run or seq', () => {
    assert.equal(parseCommandRunStreamEvent('reset', JSON.stringify({ seq: 3, data: 'abc', run: { ...run, state: 'done' } })), null);
    assert.equal(parseCommandRunStreamEvent('end', JSON.stringify({ run })), null);
    assert.equal(parseCommandRunStreamEvent('data', 'not json'), null);
    assert.equal(parseCommandRunStreamEvent('peers', JSON.stringify({ seq: 1 })), null);
  });

  test('keeps a stopped run without an exit code', () => {
    const { exitCode: _exitCode, ...stopped } = { ...run, state: 'stopped' as const };
    assert.deepEqual(parseCommandRunStreamEvent('end', JSON.stringify({ seq: 1, run: stopped })), { type: 'end', seq: 1, run: stopped });
  });
});

test('only shell fences offer a run', () => {
  for (const language of ['bash', 'sh', 'zsh', 'shell', 'console', 'BASH']) assert.equal(isCommandRunLanguage(language), true, language);
  for (const language of ['', 'text', 'python', 'powershell', 'sh-session', undefined]) assert.equal(isCommandRunLanguage(language), false, String(language));
});
