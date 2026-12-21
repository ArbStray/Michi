import * as fs from 'node:fs';
import type { RemoteAuthenticationTarget } from 'michi-shared';

export interface SignInCommands {
  local: readonly string[];
  remote: readonly string[] | null;
  mint?: { command: readonly string[]; agentSocket: string; sshOptions: readonly string[] } | null;
}

/** A local agent socket that answers: a stale path from a stopped agent is not one. */
function socketExists(path: string): boolean {
  try { return fs.statSync(path).isSocket(); } catch { return false; }
}

export function remoteAuthenticationProcess(value: unknown, commands: SignInCommands, agentReady: (socket: string) => boolean = socketExists): { binary: string; args: string[] } {
  const target = value as RemoteAuthenticationTarget | null;
  if (!target || typeof target.host !== 'string' || !/^[a-zA-Z0-9_.+:\[\]-]{1,255}$/.test(target.host) || target.host.startsWith('-')
    || (target.user !== undefined && (typeof target.user !== 'string' || !/^[a-zA-Z0-9_.+-]+$/.test(target.user) || target.user.startsWith('-')))
    || (target.port !== undefined && (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535))
    || (target.scope !== 'local' && target.scope !== 'remote')) throw new Error('Invalid remote authentication target');
  // Local refresh fixes the SSH identity. Remote refresh fixes credentials used
  // by agents on that host; those are different credential stores.
  if (target.scope === 'local') return { binary: commands.local[0], args: commands.local.slice(1) };
  if (!commands.remote) throw new Error('Remote sign-in is not available in this build');
  // The mint needs this computer's sign-in agent, forwarded for this one
  // connection only (Machines tunnels never forward it). Without the agent, or
  // when the mint fails, the remote command runs as before.
  const mint = commands.mint && agentReady(commands.mint.agentSocket) ? commands.mint : null;
  return { binary: 'ssh', args: [
    // Host key checks follow ssh_config, as for Machines (backend/src/services/sshTunnelManager.ts).
    '-tt', '-o', 'ConnectTimeout=30',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    ...(mint ? mint.sshOptions : []),
    ...(target.port ? ['-p', String(target.port)] : []),
    target.user ? `${target.user}@${target.host}` : target.host,
    `export PATH="$HOME/.local/bin:$HOME/bin:/usr/local/bin:$PATH"; ${mint ? `${mint.command.join(' ')} || ` : ''}exec ${commands.remote.join(' ')}`,
  ] };
}
