import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Every SSH call Michi makes (Machines tunnel and setup, remote git, Electron sign-in) leaves host key
// checking to ssh_config. DevSpaces hosts set StrictHostKeyChecking no with UserKnownHostsFile /dev/null,
// so a StrictHostKeyChecking option on the command line rejects all of them. Tests may name the option.
const repo = path.resolve(__dirname, '..', '..');
const roots = ['backend/src', 'runtime/src', 'shared/src', 'electron', 'scripts', 'bin'];
const skipDirs = new Set(['node_modules', 'dist', 'build']);

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return skipDirs.has(entry.name) ? [] : sourceFiles(file);
    return /\.test\.[cm]?[jt]sx?$/.test(entry.name) ? [] : [file];
  });
}

test('no source sets StrictHostKeyChecking on the SSH command line', () => {
  const offenders = roots.flatMap(root => sourceFiles(path.join(repo, root)))
    .filter(file => /StrictHostKeyChecking/i.test(fs.readFileSync(file, 'utf8')))
    .map(file => path.relative(repo, file));
  assert.deepEqual(offenders, [],
    'Leave host key checks to ssh_config (see buildSshTunnelArgs in backend/src/services/sshTunnelManager.ts).');
});
