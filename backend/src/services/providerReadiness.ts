import type { AgentProviderInfo } from '../agents/types';
import { providerHasNoChatModels, providerUsesAwsCredentials } from '../agents/pi/piProviders';

interface ProviderReadinessOptions {
  keyPresence: Readonly<Record<string, boolean>>;
  resolveOperatorKey: (providerId: string) => string | null;
  hasAwsCredentials: boolean;
}

export interface ProviderReadiness {
  providers: Array<AgentProviderInfo & { hasKey: boolean }>;
  hasRequiredKey: boolean;
}

export function evaluateProviderReadiness(
  providers: readonly AgentProviderInfo[],
  options: ProviderReadinessOptions,
): ProviderReadiness {
  const hasUsableCredentials = (provider: AgentProviderInfo): boolean => {
    if (providerUsesAwsCredentials(provider.id)) {
      return options.hasAwsCredentials;
    }
    if (provider.requiresUserKey === false) {
      return !!options.resolveOperatorKey(provider.id);
    }
    return !!options.keyPresence[provider.id];
  };

  const providersWithStatus = providers.map((provider) => ({
    ...provider,
    hasKey: hasUsableCredentials(provider),
  }));

  return {
    providers: providersWithStatus,
    // A configured OpenAI-compatible URL can be keyless (local gateways and
    // network-authenticated proxies). It is ready when the endpoint exists,
    // even though `hasKey` remains false so the UI can accurately say that no
    // credential is stored.
    hasRequiredKey: providersWithStatus.some((provider) =>
      (provider.hasKey || !!provider.customEndpoint?.baseUrl) && !providerHasNoChatModels(provider.id)),
  };
}
