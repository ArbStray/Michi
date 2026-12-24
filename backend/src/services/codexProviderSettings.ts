import { getMichiCredentialConfigPaths } from './configPaths';
import { readJsonConfig, updateJsonConfig } from './jsonConfigStore';

/** A Michi-owned local credential slot used by Codex's custom gateway provider. */
export const CODEX_CUSTOM_PROVIDER_KEY_ID = 'codex-custom-gateway';

const CODEX_PROVIDER_KEY_ENV_FALLBACK = 'codexProviderApiKeyEnvFallback';
const CONFIG_PATH = getMichiCredentialConfigPaths().configPath;

function validEnvironmentVariableName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value);
}

/** Keep the selected provider's env key so clearing a Michi-saved key can restore it. */
export function readCodexProviderKeyEnvFallback(): string | null {
  const value = readJsonConfig(CONFIG_PATH)?.[CODEX_PROVIDER_KEY_ENV_FALLBACK];
  return validEnvironmentVariableName(value) ? value : null;
}

export function writeCodexProviderKeyEnvFallback(value: string | null): void {
  updateJsonConfig(CONFIG_PATH, (disk) => {
    const next = { ...disk };
    if (validEnvironmentVariableName(value)) next[CODEX_PROVIDER_KEY_ENV_FALLBACK] = value;
    else delete next[CODEX_PROVIDER_KEY_ENV_FALLBACK];
    return next;
  });
}
