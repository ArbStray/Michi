export type BackendConnectionTransport = 'direct' | 'ssh';

export interface BackendConnectionSummary {
  id: string;
  name: string;
  transport: BackendConnectionTransport;
  /** Empty for SSH connections. */
  apiUrl: string;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number;
  remotePort?: number;
  tunnelStatus?: 'disconnected' | 'connecting' | 'connected' | 'error';
  tunnelError?: string;
  hasToken: boolean;
  /** This machine and the remote share their settings. Off when absent. */
  syncSettings?: boolean;
  createdAt: number;
  updatedAt: number;
}
