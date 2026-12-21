import { BOT_LIMITS } from 'michi-shared';
import { describe, expect, it } from 'vitest';
import {
  createInputFromDraft, draftFromBot, liveErrors, newBotDraft, updateInputFromDraft, validateBotDraft, workspaceOptionsFor,
} from './botDraft';
import { botDto, RUNTIME_PROFILES, WORKSPACES } from './botTestFixtures';

const context = { takenNames: ['Michi', 'Reviewer'] };
const draft = (patch = {}) => ({ ...newBotDraft(RUNTIME_PROFILES[0], WORKSPACES, 'ws-notes'), name: 'Planner', ...patch });

describe('a new Bot’s draft', () => {
  it('starts as a circle in c5 on the default runtime and the workspace in view', () => {
    expect(newBotDraft(RUNTIME_PROFILES[0], WORKSPACES, 'ws-notes')).toEqual({
      name: '', role: '', shape: 'circle', color: 'c5', runtime: RUNTIME_PROFILES[0], defaultWorkspaceId: 'ws-notes',
    });
  });

  it('falls back to the first workspace when the one in view is not on offer', () => {
    expect(newBotDraft(RUNTIME_PROFILES[0], WORKSPACES, 'gone').defaultWorkspaceId).toBe('ws-remote');
    expect(newBotDraft(RUNTIME_PROFILES[0], WORKSPACES, null).defaultWorkspaceId).toBe('ws-remote');
    expect(newBotDraft({ runtimeId: '', modelId: '' }, [], null)).toMatchObject({ runtime: { runtimeId: '', modelId: '' }, defaultWorkspaceId: '' });
  });
});

describe('validateBotDraft', () => {
  it('needs a name once trimmed', () => {
    expect(validateBotDraft(draft({ name: '   ' }), context).name).toBe('Name it first');
    expect(validateBotDraft(draft({ name: '  Planner ' }), context)).toEqual({});
  });

  it('counts a name in code points: 40 CJK characters or 40 emoji fit, 41 do not', () => {
    const cjk = '统'.repeat(BOT_LIMITS.name);
    const emoji = '🤖'.repeat(BOT_LIMITS.name);
    expect(emoji.length).toBe(BOT_LIMITS.name * 2);
    expect(validateBotDraft(draft({ name: cjk }), context)).toEqual({});
    expect(validateBotDraft(draft({ name: emoji }), context)).toEqual({});
    expect(validateBotDraft(draft({ name: `${cjk}筹` }), context).name).toBe('40 characters at most');
    expect(validateBotDraft(draft({ name: `${emoji}🤖` }), context).name).toBe('40 characters at most');
  });

  it('refuses another Bot’s name, whatever the case', () => {
    expect(validateBotDraft(draft({ name: ' reviewer' }), context).name).toBe('Another Bot has this name');
  });

  it('caps the role in code points', () => {
    expect(validateBotDraft(draft({ role: '职'.repeat(BOT_LIMITS.role) }), context)).toEqual({});
    expect(validateBotDraft(draft({ role: '职'.repeat(BOT_LIMITS.role + 1) }), context).role).toBe('2,000 characters at most');
  });

  it('needs a model and a workspace', () => {
    expect(validateBotDraft(draft({ runtime: { runtimeId: '', modelId: '' } }), context).model).toBe('Pick a model');
    expect(validateBotDraft(draft({ defaultWorkspaceId: '' }), context).workspace).toBe('Pick a workspace');
  });

  it('does not check the built-in Bot’s fixed name', () => {
    expect(validateBotDraft(draft({ name: 'Michi' }), { ...context, builtin: true })).toEqual({});
  });

  it('shows only a text over its limit while typing', () => {
    const blank = draft({ name: '', runtime: { runtimeId: '', modelId: '' } });
    expect(liveErrors(validateBotDraft(blank, context), blank)).toEqual({});
    const long = draft({ name: 'x'.repeat(41) });
    expect(liveErrors(validateBotDraft(long, context), long)).toEqual({ name: '40 characters at most' });
  });
});

describe('createInputFromDraft', () => {
  it('trims the name and role; every new Bot has Trust, Michi Memory and every ledger to read', () => {
    expect(createInputFromDraft(draft({ name: ' Planner ', role: ' Plans. ' }))).toEqual({
      name: 'Planner', role: 'Plans.', shape: 'circle', color: 'c5', runtime: RUNTIME_PROFILES[0], permissionTier: 'trust',
      memoryMode: 'shared', defaultWorkspaceId: 'ws-notes', readExclusions: [],
    });
  });

  it('is nothing until a model is chosen', () => {
    expect(createInputFromDraft(draft({ runtime: { runtimeId: 'pi', modelId: '' } }))).toBeNull();
  });
});

describe('updateInputFromDraft', () => {
  const bot = botDto({ permissionTier: 'approve_for_me', memoryMode: 'own', memory: 'Prefers small diffs.', readExclusions: ['scout'] });

  it('is nothing while the draft is the Bot', () => {
    expect(updateInputFromDraft(bot, draftFromBot(bot))).toBeNull();
    expect(updateInputFromDraft(bot, { ...draftFromBot(bot), name: ' Builder ' })).toBeNull();
  });

  it('sends only what changed, with the revision the draft started from', () => {
    const changed = { ...draftFromBot(bot), runtime: RUNTIME_PROFILES[1] };
    expect(updateInputFromDraft(bot, changed)).toEqual({ expectRevision: 7, runtime: RUNTIME_PROFILES[1] });
  });

  it('never sends the built-in Bot’s name, shape or color', () => {
    const michi = botDto({ id: 'michi', name: 'Michi', shape: 'michi', color: null, builtin: true });
    const changed = { ...draftFromBot(michi), name: 'Other', shape: 'hex' as const, color: 'c1' as const, role: 'New role' };
    expect(updateInputFromDraft(michi, changed)).toEqual({ expectRevision: 7, role: 'New role' });
  });
});

describe('options that keep what a Bot has', () => {
  it('keeps a missing current model and treats absent provider/reasoning as null', () => {
    const retired = botDto({ runtime: { runtimeId: 'pi', providerId: 'openai', modelId: 'gpt-old', reasoning: 'high' } });
    const opened = draftFromBot(retired);
    expect(opened.runtime).toEqual(retired.runtime);
    expect(validateBotDraft(opened, { takenNames: [] })).toEqual({});
    expect(updateInputFromDraft(retired, opened)).toBeNull();
    const bot = botDto({ runtime: { runtimeId: 'pi', modelId: 'm' } });
    expect(updateInputFromDraft(bot, { ...draftFromBot(bot), runtime: { ...bot.runtime, providerId: null, reasoning: null } })).toBeNull();
    expect(updateInputFromDraft(bot, { ...draftFromBot(bot), runtime: { ...bot.runtime, reasoning: 'high' } })).toEqual({
      expectRevision: 7, runtime: { ...bot.runtime, reasoning: 'high' },
    });
  });

  it('lists a workspace that is no longer on offer as unavailable', () => {
    expect(workspaceOptionsFor(WORKSPACES, 'gone')[0]).toEqual({ id: 'gone', name: 'Unavailable workspace' });
    expect(workspaceOptionsFor(WORKSPACES, 'ws-notes')).toEqual(WORKSPACES);
  });
});
