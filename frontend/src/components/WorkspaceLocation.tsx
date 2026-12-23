import type { ComponentProps } from 'react';
import { CloudIcon, MonitorIcon, ServerIcon } from './terminal/icons';
import { LOCAL_BACKEND_CONNECTION_ID, type BackendConnectionSummary } from '../config/backendConnections';
import { useBackendConnections } from '../state/useBackendConnections';
import { HoverTip } from './ui/Popover';
import './WorkspaceLocation.css';

/** The remote machine a workspace lives on, by its connection's name; null for a local workspace. */
export function remoteMachineName(connectionId: string | undefined, connections: BackendConnectionSummary[]): string | null {
  if (!connectionId || connectionId === LOCAL_BACKEND_CONNECTION_ID) return null;
  const connection = connections.find(item => item.id === connectionId);
  return connection?.name || connection?.sshHost || 'Unavailable connection';
}

export function workspaceMachineLabel(connectionId: string | undefined, connections: BackendConnectionSummary[], separator = ' · '): string {
  const remote = remoteMachineName(connectionId, connections);
  return remote === null ? 'Local' : `Remote${separator}${remote}`;
}

/** The note a workspace picker shows after a remote workspace's name; none for a local one. */
export function workspaceRemoteNote(connectionId: string | undefined, connections: BackendConnectionSummary[]): string | undefined {
  if (!connectionId || connectionId === LOCAL_BACKEND_CONNECTION_ID) return undefined;
  return workspaceMachineLabel(connectionId, connections);
}

export function WorkspaceLocation({ connectionId, separator }: { connectionId?: string; separator?: string }) {
  const connections = useBackendConnections();
  const remote = !!connectionId && connectionId !== LOCAL_BACKEND_CONNECTION_ID;
  const connection = connections.find(item => item.id === connectionId);
  const label = workspaceMachineLabel(connectionId, connections, separator);
  const address = connection?.transport === 'ssh' ? connection.sshHost : connection?.apiUrl;
  const Icon = remote ? ServerIcon : MonitorIcon;
  return <span className="workspace-location" data-remote={remote || undefined} title={remote ? `${label} · ${address || connectionId}` : 'Workspace on this computer'}>
    <Icon size="sm" aria-hidden="true" />
    <span>{label}</span>
  </span>;
}

/** "Remote · <machine>" for a remote workspace, kept current as connections change; null for a local one. */
export function useWorkspaceRemoteLabel(connectionId: string | undefined): string | null {
  const connections = useBackendConnections();
  return remoteMachineName(connectionId, connections) === null ? null : workspaceMachineLabel(connectionId, connections);
}

/**
 * The remote cloud, its flat bottom on the baseline of the text it follows at
 * any size or face. The rows centre their items, and where the baseline falls
 * in a centred line moves with the font size: a centred 12px box put the
 * bottom on a 14px name's baseline but 1px under a 12px one's. So the icon
 * hangs from a zero-height anchor on the line's own baseline instead
 * (WorkspaceLocation.css). It takes its font size from its parent, so it must
 * sit beside text of that same size.
 */
export function BaselineCloud(props: ComponentProps<'span'>) {
  return <span aria-hidden="true" className="baseline-cloud" {...props}>
    <span className="baseline-cloud__anchor"><CloudIcon size="sm" /></span>
  </span>;
}

/** The faint cloud a remote workspace's row shows after its name, the machine in its tip. The row's name carries the label. */
export function RemoteWorkspaceMark({ label }: { label: string }) {
  return <HoverTip label={label}>
    <BaselineCloud data-testid="workspace-remote-mark" style={{ color: 'var(--term-faint)' }} />
  </HoverTip>;
}
