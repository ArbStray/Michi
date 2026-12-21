import type { BotRuntimeProfile } from 'michi-shared';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import { useOptionalChatProjects } from '../../../state/chatStore';

/** Bots run on the local backend, even while a remote workspace is in view. */
export function useBotRuntime() {
  const projects = useOptionalChatProjects();
  const local = !projects?.agentStatusConnectionId || projects.agentStatusConnectionId === LOCAL_BACKEND_CONNECTION_ID;
  const status = local ? projects?.agentStatus ?? null : null;
  const runtimeId = status?.runtime ?? '';
  const defaultRuntime: BotRuntimeProfile = {
    runtimeId,
    providerId: status?.providerByRuntime?.[runtimeId] ?? status?.provider ?? null,
    modelId: status?.modelByRuntime?.[runtimeId] ?? status?.model ?? '',
    reasoning: null,
  };
  return { status, defaultRuntime };
}
