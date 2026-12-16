/**
 * What a Claude spawn passes besides the session's own state: the CLI's
 * environment additions, the --effort, the prompt cache TTL and Code Mode
 * of a plain chat.
 */
import { resolveReasoningOptions } from 'michi-shared';
import type { AgentReasoning } from '../../contract/types';
import { ownerMode } from '../../contract/host';
import type { ClaudePromptCacheTtl } from './claudeAdapterOptions';
import { getClaudeReasoningCapabilities } from './claudeModelCatalog';
import { findClaudeTranscript } from './claudeProjectsPath';
import { claudeTranscriptCodeMode } from './claudeCodeMode';
import { reasoningToClaudeEffort, type ClaudeEffort } from './claudeSessionTypes';
import type { ClaudeSessionCore } from './claudeSessionCore';

type SpawnOptionsCore = Pick<ClaudeSessionCore, 'host' | 'options' | 'owner' | 'ephemeral' | 'toolProfile' | 'runtimeProfileHash'
  | 'permissionBroker' | 'model' | 'cwd' | 'ownerUserId'>;

/**
 * Turns off Claude Code's auto memory (the project's memory directory, read
 * into each session and written from it, and its background consolidation)
 * whatever the settings files say; CLAUDE.md and rules still load. For a host
 * whose RuntimeConfigPort.features.nativeMemory is false.
 */
const AUTO_MEMORY_OFF_ENV: Readonly<NodeJS.ProcessEnv> = Object.freeze({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });

/**
 * The CLI's variables a spawn adds. CLAUDE_CODE_RESUME_SOURCE_ALIVE holds a
 * fork boundary: on start the CLI reports, as stopped, each background task
 * launched in the transcript with no completion record ("didn't finish
 * before the previous session ended"), except those launched before it.
 */
export function claudeSpawnEnvOverrides(input: { autoMemoryOff: boolean; forkBoundaryAt?: string | null }): { env?: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {
    ...(input.autoMemoryOff ? AUTO_MEMORY_OFF_ENV : {}),
    ...(input.forkBoundaryAt ? { CLAUDE_CODE_RESUME_SOURCE_ALIVE: input.forkBoundaryAt } : {}),
  };
  return Object.keys(env).length > 0 ? { env } : {};
}

export function effortFor(s: SpawnOptionsCore, reasoning: AgentReasoning | null, ownerUserId: string | null): ClaudeEffort | undefined {
  return reasoningToClaudeEffort(resolveReasoningOptions(
    { reasoning: true }, getClaudeReasoningCapabilities(s.model ?? 'sonnet'), undefined,
    reasoning ?? s.host.config.defaultReasoning('claude', ownerUserId ?? undefined),
  ).value);
}

/** A plain chat, or a warm process (which serves only those): what the chat* adapter options apply to. */
export function isPlainChat(s: SpawnOptionsCore): boolean {
  return ownerMode(s.owner) === 'interactive' && !s.ephemeral
    && !s.toolProfile && !s.runtimeProfileHash && !s.permissionBroker;
}

/** ClaudeAdapterOptions.chatPromptCacheTtl, for a plain chat or a warm process (which serves only those). */
export function chatPromptCacheTtl(s: SpawnOptionsCore): ClaudePromptCacheTtl | null {
  return isPlainChat(s) ? s.options.chatPromptCacheTtl?.() ?? null : null;
}

/**
 * Code Mode follows the session (claudeCodeMode.ts): a resume or fork
 * passes what the transcript it resumes records, since the CLI refuses a
 * Code Mode session without it; a new plain chat takes
 * ClaudeAdapterOptions.chatCodeMode. Undefined, for other sessions that
 * recorded none, leaves the CLI's own choice.
 */
export async function spawnCodeMode(s: SpawnOptionsCore, resumeSessionId: string | undefined): Promise<boolean | undefined> {
  if (resumeSessionId) {
    const file = await findClaudeTranscript(s.options, s.cwd, resumeSessionId, s.ownerUserId);
    if (file && await claudeTranscriptCodeMode(file)) return true;
    return isPlainChat(s) ? false : undefined;
  }
  return isPlainChat(s) ? s.options.chatCodeMode?.() === true : undefined;
}
