import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { TestContext } from 'node:test';

// A fake ACP Registry for the acpRegistry tests: index documents shaped like
// registry/v1 (2026-12-10), archives built here byte by byte (so an entry can
// be anything a hostile archive could hold), a scripted ACP agent, and a
// fetch stub. Nothing listens on a port.

export function tempDir(t: TestContext, prefix = 'michi-acp-registry-'): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

export const sha256 = (data: Buffer): string => crypto.createHash('sha256').update(data).digest('hex');

/**
 * An ACP agent as a Node script: answers initialize with what it is given,
 * then a session/new and a prompt with one chunk; exits on stdin end.
 */
export function fakeAgentScript(initialize: Record<string, unknown> = {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: true } },
    authMethods: [{ id: 'oauth', name: 'Fake Login', description: 'Sign in with Fake' }],
    agentInfo: { name: 'fake-agent', version: '1.0.0' },
}): string {
    return `#!${process.execPath}
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: ${JSON.stringify(initialize)} });
  else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'fake-session' } });
  else if (m.id !== undefined && m.method) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not here' } });
});
rl.on('close', () => process.exit(0));
`;
}

export interface TarEntry {
    name: string;
    /** '0' file, '5' directory, '2' symlink, '1' hard link, or any other type flag. */
    type?: string;
    data?: Buffer | string;
    linkName?: string;
    mode?: number;
}

function octal(value: number, length: number): string {
    return value.toString(8).padStart(length - 1, '0') + '\0';
}

/** A ustar archive; names over 100 bytes get a pax header. */
export function tar(entries: TarEntry[]): Buffer {
    const blocks: Buffer[] = [];
    const header = (name: string, type: string, size: number, mode: number, linkName = '') => {
        const block = Buffer.alloc(512);
        block.write(name.slice(0, 100), 0, 'utf8');
        block.write(octal(mode, 8), 100, 'ascii');
        block.write(octal(0, 8), 108, 'ascii');
        block.write(octal(0, 8), 116, 'ascii');
        block.write(octal(size, 12), 124, 'ascii');
        block.write(octal(0, 12), 136, 'ascii');
        block.write('        ', 148, 'ascii');
        block.write(type, 156, 'ascii');
        block.write(linkName.slice(0, 100), 157, 'utf8');
        block.write('ustar\u000000', 257, 'binary');
        let sum = 0;
        for (const byte of block) sum += byte;
        block.write(octal(sum, 7) + ' ', 148, 'ascii');
        return block;
    };
    const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
    for (const entry of entries) {
        const data = Buffer.from(entry.data ?? '');
        const type = entry.type ?? '0';
        if (Buffer.byteLength(entry.name) > 100) {
            const record = (key: string, value: string) => {
                const body = ` ${key}=${value}\n`;
                let length = body.length;
                while (`${length}${body}`.length !== length) length = `${length}${body}`.length;
                return `${length}${body}`;
            };
            const pax = Buffer.from(record('path', entry.name));
            blocks.push(header('PaxHeader', 'x', pax.length, 0o644), pad(pax));
        }
        blocks.push(header(entry.name, type, type === '0' ? data.length : 0, entry.mode ?? (type === '5' ? 0o755 : 0o644), entry.linkName));
        if (type === '0') blocks.push(pad(data));
    }
    blocks.push(Buffer.alloc(1024));
    return Buffer.concat(blocks);
}

export const tarGz = (entries: TarEntry[]): Buffer => zlib.gzipSync(tar(entries));

export interface ZipEntry {
    name: string;
    data?: Buffer | string;
    /** Unix mode with its file type bits, e.g. 0o100755 or 0o120777 for a symlink. */
    mode?: number;
}

/** A zip with deflated entries and Unix modes. */
export function zip(entries: ZipEntry[]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const data = Buffer.from(entry.data ?? '');
        const compressed = zlib.deflateRawSync(data);
        const crc = zlib.crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE((3 << 8) | 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);
        offset += 30 + name.length + compressed.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

/** A registry/v1 entry, as the live index shapes them. */
export function registryEntry(id: string, distribution: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id, name: extra.name ?? id, version: extra.version ?? '1.2.3', description: `${id} agent`,
        icon: 'https://cdn.example.test/icon.svg', authors: ['Example'], license: 'Apache-2.0',
        license_url: 'https://example.test/LICENSE', repository: 'https://github.com/example/agent',
        website: 'https://example.test', distribution, ...extra,
    };
}

export function binaryTarget(archive: string, data: Buffer | null, cmd = './agent', args: string[] = ['acp']): Record<string, unknown> {
    return { archive, cmd, args, ...(data ? { sha256: sha256(data) } : {}) };
}

export interface FetchCall {
    url: string;
    init: RequestInit;
}

/** A fetch that serves `routes` by URL and records each request. */
export function fetchStub(routes: Record<string, Buffer | string | { status: number }>): { fetch: (url: string, init: RequestInit) => Promise<Response>; calls: FetchCall[] } {
    const calls: FetchCall[] = [];
    return {
        calls,
        async fetch(url, init) {
            calls.push({ url, init });
            const route = routes[url];
            if (route === undefined) return new Response('not found', { status: 404 });
            if (typeof route === 'object' && !Buffer.isBuffer(route)) return new Response('error', { status: route.status });
            return new Response(new Uint8Array(Buffer.from(route)), { status: 200 });
        },
    };
}

/** Everything below `dir`, as sorted relative paths. */
export function listTree(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    const walk = (current: string) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            out.push(path.relative(dir, full));
            if (entry.isDirectory()) walk(full);
        }
    };
    walk(dir);
    return out.sort();
}
