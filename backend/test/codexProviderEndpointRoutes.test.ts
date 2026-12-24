import './isolatedConfigDir';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { setupAgentRoutes } from '../src/routes/agent';
import { registerRuntime, unregisterRuntime } from '../src/agents/registry';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';
import {
  CODEX_CUSTOM_PROVIDER_KEY_ID,
  readCodexProviderKeyEnvFallback,
  writeCodexProviderKeyEnvFallback,
} from '../src/services/codexProviderSettings';
import { storeProviderApiKey } from '../src/services/secrets';
import { CODEX_CUSTOM_PROVIDER_KEY_ENV } from 'michi-runtime/internal/adapters/codex/CodexRuntime';
import type { AgentRuntime } from '../src/agents/types';

test('Codex provider endpoint route saves a custom address and keeps API key contents private', async (t) => {
  const saved: Array<{ name: string; baseUrl: string; useMichiApiKey: boolean; fallbackEnvKey?: string | null }> = [];
  let settings = { providerId: 'custom', name: 'Local gateway', baseUrl: 'https://old.example/v1',
    envKey: 'TEAM_API_KEY', keyFromEnvironment: true };
  const previousTeamKey = process.env.TEAM_API_KEY;
  const previousMichiKey = process.env[CODEX_CUSTOM_PROVIDER_KEY_ENV];
  process.env.TEAM_API_KEY = 'synthetic-environment-key';
  delete process.env[CODEX_CUSTOM_PROVIDER_KEY_ENV];
  const runtime = {
    id: 'codex', label: 'Codex', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
    capabilities: { modes: false, permissions: false, models: true, providerModels: false, reasoning: true,
      supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false,
      spawnBranches: false, nativeResume: false },
    async warm() {}, async releaseSession() {}, async shutdown() {},
    async newSession() { throw new Error('Not used'); },
    async listModels() { return []; },
    async readProviderEndpoint() { return settings; },
    async saveProviderEndpoint(input: { name: string; baseUrl: string; useMichiApiKey: boolean; fallbackEnvKey?: string | null }) {
      saved.push(input);
      settings = { ...settings, name: input.name, baseUrl: input.baseUrl,
        envKey: input.useMichiApiKey ? CODEX_CUSTOM_PROVIDER_KEY_ENV : input.fallbackEnvKey ?? settings.envKey };
      return { keyRestartPending: false };
    },
  } as unknown as AgentRuntime;
  registerRuntime(runtime);
  t.after(() => {
    unregisterRuntime('codex');
    storeProviderApiKey(CODEX_CUSTOM_PROVIDER_KEY_ID, null);
    writeCodexProviderKeyEnvFallback(null);
    if (previousTeamKey === undefined) delete process.env.TEAM_API_KEY;
    else process.env.TEAM_API_KEY = previousTeamKey;
    if (previousMichiKey === undefined) delete process.env[CODEX_CUSTOM_PROVIDER_KEY_ENV];
    else process.env[CODEX_CUSTOM_PROVIDER_KEY_ENV] = previousMichiKey;
  });

  const app = express();
  app.use(express.json());
  app.use('/api', setupAgentRoutes());
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const response = await fetch(`${base}/agent/codex-provider-endpoint`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Local gateway', baseUrl: 'https://models.example/v1', apiKey: 'synthetic-secret-key' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { ok: boolean; settings: { hasApiKey: boolean; hasSavedApiKey: boolean; baseUrl: string }; apiKey?: string };
  assert.equal(body.ok, true);
  assert.equal(body.settings.hasApiKey, true);
  assert.equal(body.settings.hasSavedApiKey, true);
  assert.equal(body.settings.baseUrl, 'https://models.example/v1');
  assert.equal('apiKey' in body, false);
  assert.equal(saved[0]?.useMichiApiKey, true);
  assert.equal(saved[0]?.fallbackEnvKey, 'TEAM_API_KEY');
  assert.equal(readCodexProviderKeyEnvFallback(), 'TEAM_API_KEY');

  const loaded = await fetch(`${base}/agent/codex-provider-endpoint`);
  const loadedBody = await loaded.json() as { hasApiKey: boolean; hasSavedApiKey: boolean; baseUrl: string; keyFromEnvironment: boolean };
  assert.equal(loaded.status, 200);
  assert.equal(loadedBody.hasApiKey, true);
  assert.equal(loadedBody.hasSavedApiKey, true);
  assert.equal(loadedBody.keyFromEnvironment, false);
  assert.equal(loadedBody.baseUrl, 'https://models.example/v1');

  const clear = await fetch(`${base}/agent/codex-provider-endpoint`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Local gateway', baseUrl: 'https://models.example/v1', apiKey: null }),
  });
  const clearBody = await clear.json() as { settings: { envKey: string; hasSavedApiKey: boolean; keyFromEnvironment: boolean } };
  assert.equal(clear.status, 200);
  assert.equal(saved[1]?.useMichiApiKey, false);
  assert.equal(saved[1]?.fallbackEnvKey, 'TEAM_API_KEY');
  assert.equal(clearBody.settings.envKey, 'TEAM_API_KEY');
  assert.equal(clearBody.settings.hasSavedApiKey, false);
  assert.equal(clearBody.settings.keyFromEnvironment, true);
  assert.equal(readCodexProviderKeyEnvFallback(), null);
});
