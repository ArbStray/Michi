import { describe, expect, it } from 'vitest';
import { COMMAND_RUN_ID_PATTERN, isCommandRunLanguage } from 'michi-shared';
import { cleanCommandOutput, commandFromCode, commandNeedsConfirmation, commandRunId, hiddenCommandCharacters } from './commandRun';

describe('code block commands', () => {
  it('extracts only dollar prompts from a console transcript and removes the final fence newline', () => {
    expect(commandFromCode('$ pwd\n/tmp\n$ echo ok\nok\n', 'console')).toBe('pwd\necho ok');
    expect(commandFromCode('echo a\necho b\n', 'bash')).toBe('echo a\necho b');
    expect(commandFromCode('output only\n', 'console')).toBe('');
  });
  it('gives the same block a stable id, scoped to workspace, thread, message and exact command', () => {
    const values = ['w', 'n', 'm', 'echo 🐈'] as const;
    const id = commandRunId(...values);
    expect(id).toMatch(COMMAND_RUN_ID_PATTERN);
    expect(commandRunId(...values)).toBe(id);
    for (let index = 0; index < values.length; index++) {
      const changed = [...values] as [string, string, string, string];
      changed[index] += '!';
      expect(commandRunId(...changed)).not.toBe(id);
    }
  });
  it('recognizes shell fences only', () => {
    for (const language of ['bash', 'SH', 'zsh', 'shell', 'console']) expect(isCommandRunLanguage(language)).toBe(true);
    for (const language of ['text', 'js', 'powershell', '']) expect(isCommandRunLanguage(language)).toBe(false);
  });
  it('requires confirmation only for a command that is not fully visible', () => {
    expect(commandNeedsConfirmation('echo ok', false)).toBe(false);
    expect(commandNeedsConfirmation('echo ok', true)).toBe(true);
    expect(commandNeedsConfirmation('echo ok\npwd', false)).toBe(true);
    expect(commandNeedsConfirmation('echo \u202eok', false)).toBe(true);
    expect(hiddenCommandCharacters('echo\tok\n🐈')).toBe(0);
    const hidden = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200f\u200b\u200c\u200d\u2060\ufeff\x00\x08\x0d\x1b\x7f\x80\x9f';
    expect(hiddenCommandCharacters(hidden)).toBe(23);
  });
  it('strips CSI and OSC, preserves text instead of interpreting HTML, and applies carriage returns per line', () => {
    expect(cleanCommandOutput('\x1b[31mred\x1b[0m\n\x1b]0;title\x07ok\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\')).toBe('red\noklink');
    expect(cleanCommandOutput('10%\r20%\r30%\r\nnext\rfinal')).toBe('30%\nfinal');
    expect(cleanCommandOutput('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
    expect(cleanCommandOutput('ok\x1b[31')).toBe('ok');
    expect(cleanCommandOutput('ok\x1b]unfinished')).toBe('ok');
  });
});
