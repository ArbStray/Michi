// Gives the Node.js that Michi installed on an older Linux machine a C library
// of its own.
//
// Where the system glibc is too old for Node, setup runs Node through the
// glibc 2.28 in /opt/vsc-sysroot (buildRemoteInstallScript writes that wrapper).
// Before 2.30, a pthread_rwlock can lose a wakeup when tryrdlock/trywrlock are
// mixed with waiting lockers (sourceware bug 23844), and V8 takes its shared
// locks that way: every thread ends up waiting, and the backend stops answering
// without exiting. So this downloads Amazon Linux 2023's glibc 2.34 beside that
// Node and points the wrapper at it. System files stay as they are, and other
// programs do not see it.
//
// remote-setup.mjs calls it, so installs, desktop updates and `michi update` all
// pass here. A machine that cannot download it keeps the wrapper it has.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const SYSROOT = '/opt/vsc-sysroot/';
const NAME = 'glibc-2.34';
// The CDN keeps each package under its SHA-256, so these URLs do not change.
const CDN = 'https://cdn.amazonlinux.com/al2023/blobstore';
const PACKAGES = {
  x64: [
    ['glibc-2.34-231.amzn2023.0.8.x86_64.rpm',
      '9e97afa2099a1a19bf161bac3c483a893e4dc1e0742e431cddd30c3994609fde'],
    ['libgcc-14.2.1-7.amzn2023.0.3.x86_64.rpm',
      '2b5c8835f23962be9a605ae5216e4b74e804aedd3d4f8d9140a08ae5becea3b8'],
    ['libstdc++-14.2.1-7.amzn2023.0.3.x86_64.rpm',
      '766dd4b7019a3d72727c8d46f4ce57b0d2c41ae678e1e706c4ea8f23d7bae15e'],
  ],
  arm64: [
    ['glibc-2.34-231.amzn2023.0.8.aarch64.rpm',
      '644cda615e4d3d83fb02d62d532228b96fd9000d2fbdd8528b4dc39b31c6ccbb'],
    ['libgcc-14.2.1-7.amzn2023.0.3.aarch64.rpm',
      '1ce84a2669338048f9f6f144a8bb762aade55f407e3e871ff0fcc334a4850474'],
    ['libstdc++-14.2.1-7.amzn2023.0.3.aarch64.rpm',
      '821580a0b0d244e5359abac3463240dd44e10326b93257f1aba360365f07155c'],
  ],
};
const LOADERS = {
  x64: ['usr/lib64/ld-linux-x86-64.so.2', 'lib64/ld-linux-x86-64.so.2'],
  arm64: ['usr/lib/ld-linux-aarch64.so.1', 'lib/ld-linux-aarch64.so.1'],
};

/** The cpio archive inside an RPM: a 96-byte lead, the signature header padded
 *  to 8 bytes, the package header, then the compressed payload. */
export function rpmPayload(rpm) {
  const headerEnd = (start) => {
    if (rpm.readUInt32BE(start) !== 0x8eade801) throw new Error('not an RPM package');
    return start + 16 + 16 * rpm.readUInt32BE(start + 8) + rpm.readUInt32BE(start + 12);
  };
  const signatureEnd = headerEnd(96);
  return zstdDecompressSync(rpm.subarray(headerEnd(Math.ceil(signatureEnd / 8) * 8)));
}

async function download(file, sha256, fetchFile) {
  const response = await fetchFile(`${CDN}/${sha256}/${encodeURIComponent(file)}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(body).digest('hex') !== sha256) throw new Error(`${file}: checksum mismatch`);
  return body;
}

/**
 * Points the wrapper `node` at a private glibc when it runs through the
 * sysroot's. Returns whether it changed the wrapper. A running backend keeps
 * the library it started with until it restarts.
 */
export async function usePrivateGlibc({
  node = process.execPath, arch = process.arch, packages = PACKAGES[arch], fetchFile = fetch, log = console.log,
} = {}) {
  const bin = dirname(node);
  const elf = join(bin, 'node.elf');
  if (!packages || !existsSync(elf) || statSync(node).size > 4096 || !readFileSync(node, 'utf8').includes(SYSROOT)) return false;
  const home = dirname(bin);
  const target = join(home, NAME);
  let staging = null;
  try {
    if (!existsSync(target)) {
      staging = mkdtempSync(join(home, `${NAME}.`));
      const tree = join(staging, 'tree');
      mkdirSync(tree);
      for (const [file, sha256] of packages) {
        const archive = rpmPayload(await download(file, sha256, fetchFile));
        execFileSync('cpio', ['-idm', '--quiet'], { cwd: tree, input: archive, stdio: ['pipe', 'ignore', 'pipe'] });
      }
      renameSync(tree, target);
    }
    const loader = LOADERS[arch].map((path) => join(target, path)).find((path) => existsSync(path));
    if (!loader) throw new Error('the packages hold no loader');
    const libraries = `${join(target, 'usr/lib64')}:${join(target, 'lib64')}`;
    execFileSync(loader, ['--library-path', libraries, elf, '--version'], { stdio: 'pipe' });
    const next = `${node}.next`;
    writeFileSync(next, `#!/bin/sh\nexec "${loader}" --library-path "${libraries}" "${elf}" --require "${join(home, 'compat.cjs')}" "$@"\n`, { mode: 0o700 });
    renameSync(next, node);
    log(`remote-setup: Node now runs on its own ${NAME}`);
    return true;
  } catch (error) {
    // Unusable or half-made: the next setup downloads it again.
    rmSync(target, { recursive: true, force: true });
    log(`remote-setup: Node keeps the glibc in ${SYSROOT}, which can deadlock: ${error instanceof Error ? error.message : error}`);
    return false;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}
