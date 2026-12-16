import { describe, expect, it } from 'vitest';
import { DELEGATION_ACCESS } from '../../../services/api/delegationPolicies';
import { ACCESS_HELP, ACCESS_ICON, ACCESS_LABEL, accessLandsAtOnce, accessSummary, modelIdLabel } from './delegationPresentation';

describe('modelIdLabel', () => {
  it('drops the provider and keeps GPT joined to its version', () => {
    expect(modelIdLabel('openai.gpt-6.2-astra')).toBe('GPT-6.2 Astra');
    expect(modelIdLabel('claude-sonnet-5-5')).toBe('Claude Sonnet 5 5');
  });

  it('drops every dotted prefix of a regional id and keeps a bare id\'s version', () => {
    expect(modelIdLabel('global.openai.gpt-6.2-astra')).toBe('GPT-6.2 Astra');
    expect(modelIdLabel('us.anthropic.claude-sonnet-5-5')).toBe('Claude Sonnet 5 5');
    expect(modelIdLabel('gpt-6.2-astra')).toBe('GPT-6.2 Astra');
  });
});

describe('the four access tiers', () => {
  it('names them lowest first, each with one line of what it does', () => {
    // Insertion order is the ladder's order: DELEGATION_ACCESS.
    expect(Object.keys(ACCESS_LABEL)).toEqual([...DELEGATION_ACCESS]);
    expect(ACCESS_LABEL).toEqual({ read: 'Read-only', worktree: 'Git worktree', folder: 'Workspace folder', full: 'Full access' });
    expect(ACCESS_HELP).toEqual({
      read: 'Reads the workspace folder. Changes nothing.',
      worktree: 'Edits a copy without ignored files. Changes land after review.',
      folder: 'Edits in place, ignored files too. Changes land at once.',
      full: 'Edits your home folder and temp files. Changes land at once.',
    });
    expect(Object.keys(ACCESS_ICON)).toEqual([...DELEGATION_ACCESS]);
  });

  it('adds the folder count only to the two tiers folders narrow', () => {
    expect(accessSummary('worktree')).toBe('Git worktree');
    expect(accessSummary('worktree', ['docs', 'e2e/specs'])).toBe('Git worktree · 2 folders');
    expect(accessSummary('folder', ['mocks'])).toBe('Workspace folder · 1 folder');
    expect(accessSummary('folder', [])).toBe('Workspace folder');
    expect(accessSummary('read', ['docs'])).toBe('Read-only');
    expect(accessSummary('full', ['docs'])).toBe('Full access');
  });

  it('marks the tiers whose changes land at once', () => {
    expect(DELEGATION_ACCESS.filter(accessLandsAtOnce)).toEqual(['folder', 'full']);
  });
});
