import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { REMOTE_CREDENTIALS, type RemoteCredentialProvider } from '../src/remoteCredentials';
import { remoteSignInCommand } from '../src/remoteSignIn';

const provider: RemoteCredentialProvider = {
  ...REMOTE_CREDENTIALS,
  remoteCommand: ['example-login', '--remote'],
  remoteMint: { command: ['example-mint'], agentSocket: '/tmp/example.sock', sshOptions: ['-A', '-o', 'IdentityAgent=/tmp/example.sock', '-o', 'HostKeyAlgorithms=^ssh-ed25519'] },
};

test('the copyable remote sign-in forwards the agent for the mint and falls back to the remote command', () => {
  assert.equal(remoteSignInCommand({ scope: 'remote', host: 'box.example.com', user: 'u', port: 2222 }, provider),
    "ssh -tt -A -o IdentityAgent=/tmp/example.sock -o 'HostKeyAlgorithms=^ssh-ed25519' -p 2222 u@box.example.com 'example-mint || example-login --remote'");
});

test('without a mint the copyable remote sign-in is the remote command alone', () => {
  assert.equal(remoteSignInCommand({ scope: 'remote', host: 'box' }, { ...provider, remoteMint: null }), "ssh -tt box 'example-login --remote'");
});

test('the copyable command survives zsh with extended globbing, where a bare ^ is a pattern', () => {
  const command = remoteSignInCommand({ scope: 'remote', host: 'box' }, provider)!;
  // Ask zsh to print the words it would pass to ssh; an unquoted ^ would fail with "no matches found".
  let words: string[];
  try { words = execFileSync('zsh', ['-f', '-o', 'extendedglob', '-c', `print -rl -- ${command.replace(/^ssh /, '')}`], { encoding: 'utf8' }).trim().split('\n'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  assert.ok(words.includes('HostKeyAlgorithms=^ssh-ed25519'), words.join(' | '));
  assert.equal(words[words.length - 1], 'example-mint || example-login --remote');
});
