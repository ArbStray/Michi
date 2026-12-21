import { REMOTE_CREDENTIALS, type RemoteCredentialProvider } from './remoteCredentials';
import type { RemoteAuthenticationTarget } from './remoteDiagnostics';

/** Dialog title and button label for the sign-in terminal. */
export function remoteSignInLabel(provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): string {
  return `Refresh ${provider.name} sign-in`;
}

/** Warning the remote inspection reports for an expired session; null when nothing is checked. */
export function remoteCredentialExpiredWarning(provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): string | null {
  if (!provider.remoteCheckCommand || !provider.remoteCommand) return null;
  return `${provider.name} credentials on this remote machine have expired. Run ${provider.remoteCommand.join(' ')} before starting a chat.`;
}

export function isRemoteCredentialWarning(warning: string, provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): boolean {
  const expired = remoteCredentialExpiredWarning(provider);
  return expired !== null && warning === expired;
}

/** Only a provider with a remote sign-in command can act on remote credential errors. */
export function isRemoteCredentialError(message: string, provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): boolean {
  return provider.remoteCommand !== null && !!provider.remoteCredentialError?.test(message);
}

export function isLocalCredentialError(message: string, provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): boolean {
  return !!provider.localCredentialError?.test(message);
}

/** The remote shell line: the mint first when there is one, and remoteCommand when it fails. */
function remoteSignInScript(provider: RemoteCredentialProvider): string | null {
  if (!provider.remoteCommand) return null;
  const fallback = provider.remoteCommand.join(' ');
  return provider.remoteMint ? `${provider.remoteMint.command.join(' ')} || ${fallback}` : fallback;
}

const shellWord = (word: string) => /^[\w./=:@%+-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;

/** Command a user can run in their own terminal; null when the target has no sign-in command. */
export function remoteSignInCommand(target: RemoteAuthenticationTarget, provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): string | null {
  if (target.scope === 'local') return provider.localCommand.join(' ');
  const script = remoteSignInScript(provider);
  if (!script) return null;
  const destination = (target.user ? target.user + '@' : '') + target.host;
  const forward = provider.remoteMint ? provider.remoteMint.sshOptions.map(shellWord).join(' ') + ' ' : '';
  return `ssh -tt ${forward}${target.port ? `-p ${target.port} ` : ''}${destination} '${script}'`;
}

/**
 * Python for the remote inspection script. Runs remoteCheckCommand, reads only
 * its validity and expiry, and appends remoteCredentialExpiredWarning() to
 * result['runtimeWarnings']. A missing command or unreadable answer warns nothing.
 */
export function remoteCredentialCheckPython(provider: RemoteCredentialProvider = REMOTE_CREDENTIALS): string {
  const warning = remoteCredentialExpiredWarning(provider);
  if (!provider.remoteCheckCommand || !warning) return '';
  return `session_check = ${JSON.stringify(provider.remoteCheckCommand)}
session_binary = shutil.which(session_check[0], path=os.pathsep.join([str(home / '.toolbox/bin'), os.environ.get('PATH', ''), '/usr/local/bin', '/opt/homebrew/bin']))
if session_binary:
    try:
        output = subprocess.run([session_binary] + session_check[1:], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5).stdout.decode('utf-8', 'replace').strip()
        session = json.loads(output)
        if isinstance(session, dict) and isinstance(session.get('is_valid'), bool):
            expires = session.get('expiration_time')
            if not session['is_valid'] or (isinstance(expires, (int, float)) and not isinstance(expires, bool) and 0 < expires <= time.time()):
                result['runtimeWarnings'].append(${JSON.stringify(warning)})
    except Exception: pass
`;
}
