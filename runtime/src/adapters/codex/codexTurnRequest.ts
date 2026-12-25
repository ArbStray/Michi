// The `turn/start` request CodexSession.send builds for a turn, and what it
// reads from the result. Pure; the session decides the policy, the text and
// when the request goes out.
import type { SkillTurnInvocation } from '../../contract/types';
import { buildCodexCollaborationMode, codexTextInput, isCodexModeKind, type v2 } from './codexProtocol';
import type { CodexSkillInput } from './codexSkills';
import { strictOutputSchema } from './codexStructured';

/** `turn/start` input: the model's text, the skill Codex runs natively, then the images. */
export function codexTurnInput(
  text: string,
  skill: CodexSkillInput | null | undefined,
  images: ReadonlyArray<{ absPath: string }>,
): v2.UserInput[] {
  return [
    codexTextInput(text),
    ...(skill ? [{ type: 'skill' as const, name: skill.name, path: skill.path }] : []),
    ...images.map((img) => ({ type: 'localImage' as const, path: img.absPath })),
  ];
}

/**
 * The `serviceTier` a turn asks for: its owner's tier (a chat's, an Agent
 * Run's) when its model lists it, else standard (`default`), so a tier in the
 * user's Codex config cannot apply unseen. An unavailable requested tier
 * explicitly falls back to standard. Without a choice, or on a model with no
 * tiers and no requested upgrade, leave Codex's config in charge.
 */
export function codexTurnServiceTier(chosen: string | null | undefined, offered: readonly string[]): string | undefined {
  if (chosen === undefined || (chosen === null && offered.length === 0)) return undefined;
  return chosen !== null && offered.includes(chosen) ? chosen : 'default';
}

/**
 * `turn/start` params: the turn's approval and sandbox policy, then the thread,
 * input, effort, speed tier and, once the session chose one, its collaboration mode.
 */
export function codexTurnStartParams(turn: {
  policy: object;
  threadId: string;
  input: v2.UserInput[];
  effort: string | null;
  serviceTier?: string;
  modeId: string | null;
  modelId: string | null;
  /** Per-turn reasoning summary; the default keeps Codex's detailed summaries. */
  summary?: Extract<v2.ReasoningSummary, 'none' | 'detailed'>;
  /** An Agent Run's outputSchema: the turn's final message is that JSON (strictOutputSchema). */
  outputSchema?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    ...turn.policy,
    threadId: turn.threadId,
    input: turn.input,
    // Keep every turn on the model selected for its session. A resumed thread
    // can retain an older model unless the turn overrides it explicitly.
    ...(turn.modelId ? { model: turn.modelId } : {}),
    ...(turn.effort ? { effort: turn.effort } : {}),
    // Codex keeps it for the thread's later turns too; every turn sends its own.
    ...(turn.serviceTier ? { serviceTier: turn.serviceTier } : {}),
    ...(isCodexModeKind(turn.modeId) && turn.modelId
      ? { collaborationMode: buildCodexCollaborationMode(turn.modeId, turn.modelId, turn.effort) }
      : {}),
    ...(turn.outputSchema ? { outputSchema: strictOutputSchema(turn.outputSchema) } : {}),
    summary: turn.summary ?? 'detailed',
  };
}

/** The native turn id a `turn/start` result names, if any. */
export function codexStartedTurnId(result: unknown): string | undefined {
  const payload = result as { turn?: { id?: string }; turnId?: string } | null;
  return payload?.turn?.id ?? payload?.turnId;
}

/** The user text the pre-turn title thread gets. */
export function codexTitleText(skill: SkillTurnInvocation | undefined, text: string): string {
  // A skill turn is titled from the command the user typed; `$name` would run the skill in the title thread.
  return skill ? `/${skill.nativeName ?? skill.name}${text ? ` ${text}` : ''}` : text;
}
