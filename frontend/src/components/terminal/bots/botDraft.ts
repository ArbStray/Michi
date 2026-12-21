import {
  BOT_DEFAULT_MEMORY_MODE, BOT_DEFAULT_PERMISSION_TIER, BOT_LIMITS, codePoints,
  type BotColor, type BotCreateInput, type BotDto, type BotRuntimeProfile, type BotShape, type BotUpdateInput,
} from 'michi-shared';

export interface BotWorkspaceOption {
  id: string;
  name: string;
}

/** Another Bot, whose name a new or renamed Bot must not take. */
export type BotReadable = Pick<BotDto, 'id' | 'name' | 'shape' | 'color'>;

/** What the form edits until Save or Create. */
export interface BotDraft {
  name: string;
  role: string;
  shape: BotShape;
  color: BotColor;
  /** modelId is empty until the selected runtime's catalog supplies a model. */
  runtime: BotRuntimeProfile;
  defaultWorkspaceId: string;
}

type BotDraftField = 'name' | 'role' | 'model' | 'workspace';
export type BotDraftErrors = Partial<Record<BotDraftField, string>>;

/** A new Bot's start (UI11): a circle in c5, the default runtime, the workspace in view. */
const NEW_BOT_DEFAULTS = { shape: 'circle', color: 'c5' } as const satisfies Partial<BotDraft>;

export function newBotDraft(runtime: BotRuntimeProfile, workspaces: readonly BotWorkspaceOption[], currentWorkspaceId: string | null): BotDraft {
  const workspace = workspaces.find((option) => option.id === currentWorkspaceId) ?? workspaces[0];
  return {
    ...NEW_BOT_DEFAULTS,
    name: '',
    role: '',
    runtime: { ...runtime },
    defaultWorkspaceId: workspace?.id ?? '',
  };
}

export function draftFromBot(bot: BotDto): BotDraft {
  return {
    name: bot.name,
    role: bot.role,
    shape: bot.shape,
    color: bot.color ?? NEW_BOT_DEFAULTS.color,
    runtime: { ...bot.runtime },
    defaultWorkspaceId: bot.defaultWorkspaceId,
  };
}

/** Likewise for the default workspace: one that is not on offer stays, named as unavailable. */
export function workspaceOptionsFor(workspaces: readonly BotWorkspaceOption[], currentId?: string): BotWorkspaceOption[] {
  if (!currentId || workspaces.some((option) => option.id === currentId)) return [...workspaces];
  return [{ id: currentId, name: 'Unavailable workspace' }, ...workspaces];
}

const over = (text: string, limit: number): string | undefined =>
  codePoints(text) > limit ? `${limit.toLocaleString('en-US')} characters at most` : undefined;

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * What stops a Save or Create, per field. Lengths count Unicode code points
 * (BOT_LIMITS), so a CJK character or an emoji is one. A name is trimmed,
 * non-empty and not another Bot's, whatever the case; the built-in Bot's name
 * is fixed and not checked.
 */
export function validateBotDraft(draft: BotDraft, context: { takenNames: readonly string[]; builtin?: boolean }): BotDraftErrors {
  const errors: BotDraftErrors = {};
  if (!context.builtin) {
    const name = draft.name.trim();
    const tooLong = over(name, BOT_LIMITS.name);
    if (!name) errors.name = 'Name it first';
    else if (tooLong) errors.name = tooLong;
    else if (context.takenNames.some((taken) => sameName(taken, name))) errors.name = 'Another Bot has this name';
  }
  const role = over(draft.role.trim(), BOT_LIMITS.role);
  if (role) errors.role = role;
  if (!draft.runtime.runtimeId || !draft.runtime.modelId) errors.model = 'Pick a model';
  if (!draft.defaultWorkspaceId) errors.workspace = 'Pick a workspace';
  return errors;
}

/** Errors that show while typing: a text over its limit. The rest wait for Save or Create. */
export function liveErrors(errors: BotDraftErrors, draft: BotDraft): BotDraftErrors {
  const live: BotDraftErrors = {};
  if (errors.name && draft.name.trim()) live.name = errors.name;
  if (errors.role) live.role = errors.role;
  return live;
}

/**
 * A valid draft as the create request. Permissions and memory are not
 * settings (owner 2026-12-18): a new Bot starts at Trust, reads Michi Memory
 * and reads every other Bot's ledger (D17).
 */
export function createInputFromDraft(draft: BotDraft): BotCreateInput | null {
  const { runtime } = draft;
  if (!runtime.runtimeId || !runtime.modelId || draft.shape === 'michi') return null;
  return {
    name: draft.name.trim(),
    role: draft.role.trim(),
    shape: draft.shape,
    color: draft.color,
    runtime,
    permissionTier: BOT_DEFAULT_PERMISSION_TIER,
    memoryMode: BOT_DEFAULT_MEMORY_MODE,
    defaultWorkspaceId: draft.defaultWorkspaceId,
    readExclusions: [],
  };
}

/**
 * What a draft changes on its Bot: only the fields that differ, with the
 * revision the draft started from. Null when nothing differs. The built-in
 * Bot's name, shape and color are never sent.
 */
export function updateInputFromDraft(bot: BotDto, draft: BotDraft): BotUpdateInput | null {
  const input: BotUpdateInput = { expectRevision: bot.revision };
  if (!bot.builtin) {
    const name = draft.name.trim();
    if (name !== bot.name) input.name = name;
    if (draft.shape !== bot.shape && draft.shape !== 'michi') input.shape = draft.shape;
    if (draft.color !== bot.color) input.color = draft.color;
  }
  const role = draft.role.trim();
  if (role !== bot.role) input.role = role;
  const { runtime } = draft;
  if (runtime.runtimeId !== bot.runtime.runtimeId
    || (runtime.providerId ?? null) !== (bot.runtime.providerId ?? null)
    || runtime.modelId !== bot.runtime.modelId
    || (runtime.reasoning ?? null) !== (bot.runtime.reasoning ?? null)) input.runtime = runtime;
  if (draft.defaultWorkspaceId !== bot.defaultWorkspaceId) input.defaultWorkspaceId = draft.defaultWorkspaceId;
  return Object.keys(input).length > 1 ? input : null;
}
