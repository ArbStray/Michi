import type { BotDto, BotLedgerLine, BotListItem, BotRuntimeProfile, AgentCapabilities, AgentStatus, RuntimeCatalogResponse } from 'michi-shared';
import type { BotWorkspaceOption } from './botDraft';

/** In-memory Bots for this folder's tests: no API stands behind them. */
export const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

export const RUNTIME_PROFILES: BotRuntimeProfile[] = [
  { runtimeId: 'claude', modelId: 'opus-5.5', reasoning: 'high' },
  { runtimeId: 'codex', providerId: 'openai', modelId: 'gpt-6.1-sol', reasoning: null },
];

const CAPABILITIES: AgentCapabilities = {
  modes: true, permissions: true, models: true, providerModels: true, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, warmSessions: false,
  saveContext: false, spawnBranches: false, nativeResume: false,
};

export const BOT_AGENT_STATUS: AgentStatus = {
  runtime: 'claude', label: 'Claude', model: 'opus-5.5', capabilities: CAPABILITIES, hasRequiredKey: true,
  availableRuntimes: ['claude', 'codex', 'pi'].map((id) => ({ id, label: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : 'Pi', available: true })),
  modelByRuntime: { claude: 'opus-5.5', codex: 'gpt-6.1-sol' },
  providerByRuntime: { codex: 'openai' },
};

export const NEW_BOT_RUNTIME: BotRuntimeProfile = { runtimeId: 'claude', providerId: null, modelId: 'opus-5.5', reasoning: null };

/** Distinct catalogs make a stale runtime or provider model visible in tests. */
export function botCatalog(runtime?: string | null, provider?: string | null): RuntimeCatalogResponse {
  const levels = CAPABILITIES.supportedReasoningLevels;
  const models = runtime === 'claude'
    ? [
      { id: 'opus-5.5', label: 'Opus 5.5', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels },
      { id: 'haiku', label: 'Haiku', supportsReasoning: false },
    ]
    : runtime === 'codex'
      ? [{ id: 'gpt-6.1-sol', label: 'GPT 6.1 Sol', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels }]
      : [
        { id: `${provider ?? 'pi'}-first`, label: 'First model', supportsReasoning: false },
        { id: `${provider ?? 'pi'}-default`, label: 'Default model', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels },
      ];
  return { models, capabilities: CAPABILITIES, providers: [
    { id: 'openai', label: 'OpenAI', keyLabel: 'API key', envVars: [], defaultModel: 'openai-default', supportsReasoning: true, hasKey: true },
    { id: 'anthropic', label: 'Anthropic', keyLabel: 'API key', envVars: [], defaultModel: 'anthropic-default', supportsReasoning: true, hasKey: true },
  ] };
}

export const WORKSPACES: BotWorkspaceOption[] = [
  { id: 'ws-remote', name: 'Michi-Remote' },
  { id: 'ws-notes', name: 'Notes' },
];

export function botDto(patch: Partial<BotDto> = {}): BotDto {
  return {
    id: 'builder',
    name: 'Builder',
    role: 'Builds what was agreed.',
    shape: 'hex',
    color: 'c2',
    builtin: false,
    mainNodeId: 'builder-main',
    defaultWorkspaceId: 'ws-remote',
    runtime: RUNTIME_PROFILES[0],
    permissionTier: 'ask',
    memoryMode: 'own',
    memory: '',
    readExclusions: [],
    position: 1,
    revision: 7,
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 3_600_000,
    archivedAt: null,
    ...patch,
  };
}

export function botItem(patch: Partial<BotListItem> = {}): BotListItem {
  const dto = botDto(patch);
  return { ...dto, preview: null, lastActivityAt: patch.preview?.at ?? dto.createdAt, pendingCount: 0, running: false, unread: false, ...patch };
}

export const MICHI = botItem({ id: 'michi', name: 'Michi', shape: 'michi', color: null, builtin: true, position: 0, role: 'Keeps the whole picture.' });
export const BUILDER = botItem();
export const REVIEWER = botItem({ id: 'reviewer', name: 'Reviewer', shape: 'diamond', color: 'c1', position: 2, role: 'Reviews changes.' });
export const SCOUT = botItem({ id: 'scout', name: 'Scout', shape: 'triangle', color: 'c3', position: 3, role: 'Reads the channels.' });

export function ledgerLine(seq: number, patch: Partial<BotLedgerLine> = {}): BotLedgerLine {
  return {
    seq,
    id: `L${seq}`,
    botId: 'builder',
    workspaceId: 'ws-remote',
    kind: 'done',
    text: `Line ${seq}`,
    nodeId: `node-${seq}`,
    task: null,
    messageId: null,
    requestId: null,
    at: NOW - (100 - seq) * 60_000,
    ...patch,
  };
}
