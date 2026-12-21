import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteAuthenticationProcess } from '../electron/remoteAuthentication.ts';
import { SIGN_IN_COMMANDS } from '../electron/remoteCredentials.ts';
import { REMOTE_CREDENTIALS } from '../shared/src/remoteCredentials.ts';

const commands = { local: ['example-login', '--refresh'], remote: ['example-login', '--remote'] };

test('authentication uses fixed argv for local sign-in or remote SSH under the ssh_config host key policy', () => {
  assert.deepEqual(remoteAuthenticationProcess({ scope: 'local', host: 'build+' }, commands), { binary: 'example-login', args: ['--refresh'] });
  const remote = remoteAuthenticationProcess({ scope: 'remote', host: 'build+', user: 'builder', port: 2222 }, commands);
  assert.equal(remote.binary, 'ssh');
  assert.deepEqual(remote.args.slice(-4, -1), ['-p', '2222', 'builder@build+']);
  assert.deepEqual(remote.args.filter(arg => /StrictHostKeyChecking/i.test(arg)), [], 'DevSpaces hosts disable host key checks in ssh_config');
  assert.ok(remote.args.includes('ConnectTimeout=30'), 'remote sign-in also allows a cold SSH proxy');
  assert.match(remote.args.at(-1), /exec example-login --remote$/);
});
test('remote sign-in is refused when the build has no remote command', () => {
  assert.throws(() => remoteAuthenticationProcess({ scope: 'remote', host: 'build+' }, { ...commands, remote: null }), /not available/);
});
test('native terminal commands match the shared remote credential provider', () => {
  assert.deepEqual(SIGN_IN_COMMANDS, { local: REMOTE_CREDENTIALS.localCommand, remote: REMOTE_CREDENTIALS.remoteCommand, mint: REMOTE_CREDENTIALS.remoteMint });
});
const mint = { command: ['example-mint'], agentSocket: '/tmp/example.sock', sshOptions: ['-A', '-o', 'IdentityAgent=/tmp/example.sock'] };
test('with this computer\'s sign-in agent running, remote sign-in forwards it once and mints before the remote command', () => {
  const asked = [];
  const remote = remoteAuthenticationProcess({ scope: 'remote', host: 'box', port: 2222 }, { ...commands, mint }, (socket) => { asked.push(socket); return true; });
  assert.deepEqual(asked, ['/tmp/example.sock']);
  assert.deepEqual(remote.args.slice(-7, -1), ['-A', '-o', 'IdentityAgent=/tmp/example.sock', '-p', '2222', 'box']);
  assert.match(remote.args.at(-1), /; example-mint \|\| exec example-login --remote$/);
});
test('without the agent, remote sign-in forwards nothing and runs the remote command alone', () => {
  const remote = remoteAuthenticationProcess({ scope: 'remote', host: 'box' }, { ...commands, mint }, () => false);
  assert.deepEqual(remote.args.filter((arg) => arg === '-A' || /IdentityAgent/.test(arg)), []);
  assert.match(remote.args.at(-1), /; exec example-login --remote$/);
});
test('the agent check is a socket check: a missing path or a plain file is no agent', () => {
  const remote = remoteAuthenticationProcess({ scope: 'remote', host: 'box' }, { ...commands, mint: { ...mint, agentSocket: new URL(import.meta.url).pathname } });
  assert.ok(!remote.args.includes('-A'));
});
test('authentication rejects shell injection, SSH options and invalid ports', () => {
  for (const bad of [null, {}, { scope: 'other', host: 'host' }, { scope: 'local', host: '-oProxyCommand=x' },
    { scope: 'remote', host: 'host;id' }, { scope: 'remote', host: 'host', user: 'u;id' }, { scope: 'remote', host: 'host', user: '-F' },
    { scope: 'remote', host: 'host', port: 0 }, { scope: 'remote', host: 'host', port: 65536 }]) assert.throws(() => remoteAuthenticationProcess(bad, commands));
});
