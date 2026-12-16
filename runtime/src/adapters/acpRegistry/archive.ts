import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { spawn } from 'node:child_process';
import { isContainedRelativePath } from './schema';

// Extraction of a downloaded (and already sha256-checked) archive into an
// empty directory. Nothing is written outside it: an entry with an absolute
// path, a `..` segment, a link that resolves outside, or a type other than
// file, directory, symlink and hard link rejects the whole archive. Symlinks
// are made last, so no file is ever written through one; a hard link becomes
// a copy of a file the archive already wrote. Modes keep only rwx bits.

export type ArchiveFormat = 'tar.gz' | 'tar.bz2' | 'zip' | 'raw';

export class ArchiveRejectedError extends Error {
    readonly code = 'extract_rejected';
}

const reject = (reason: string): never => { throw new ArchiveRejectedError(reason); };

/** Archive formats by the URL's path; anything else is the executable itself. */
export function archiveFormatOf(url: string): ArchiveFormat {
    const name = new URL(url).pathname.toLowerCase();
    if (name.endsWith('.tar.gz') || name.endsWith('.tgz')) return 'tar.gz';
    if (name.endsWith('.tar.bz2') || name.endsWith('.tbz2')) return 'tar.bz2';
    if (name.endsWith('.zip')) return 'zip';
    if (/\.(?:tar(?:\.[a-z0-9]+)?|t[a-z]z|7z|rar|gz|xz|zst|bz2)$/.test(name)) return reject(`Archive format of ${path.posix.basename(name)} is not supported`);
    return 'raw';
}

export interface ExtractLimits {
    /** Sum of the entries' sizes. Default 4 GiB. */
    readonly maxBytes: number;
    /** Default 100 000. */
    readonly maxEntries: number;
}

const DEFAULT_LIMITS: ExtractLimits = { maxBytes: 4 * 1024 ** 3, maxEntries: 100_000 };

export interface ExtractOptions {
    readonly limits?: Partial<ExtractLimits>;
    /** tar.bz2 is decompressed by `bzip2 -dc`, which gets this environment. */
    readonly spawnEnv: () => NodeJS.ProcessEnv;
    /** Raw format: the file name the executable gets (the registry's cmd). */
    readonly rawName?: string;
}

/** An archive path as a relative path inside the target, or null for the target itself. */
export function containedEntryPath(name: string): string | null {
    if (name.includes('\0') || name.includes('\\')) reject(`Entry ${JSON.stringify(name.slice(0, 200))} has a NUL or backslash`);
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) reject(`Entry ${JSON.stringify(name.slice(0, 200))} has an absolute path`);
    const segments = name.split('/').filter((segment) => segment !== '' && segment !== '.');
    if (segments.includes('..')) reject(`Entry ${JSON.stringify(name.slice(0, 200))} leaves the archive with ..`);
    return segments.length ? segments.join('/') : null;
}

function inside(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** A symlink's target, resolved from the link's own directory, stays inside `root`. */
function checkSymlink(root: string, rel: string, link: string): void {
    if (!link || link.includes('\0') || path.isAbsolute(link) || /^[A-Za-z]:/.test(link) || link.startsWith('\\')) {
        reject(`Symlink ${rel} points to an absolute path`);
    }
    const resolved = path.resolve(path.dirname(path.join(root, rel)), link);
    if (!inside(root, resolved)) reject(`Symlink ${rel} points outside the archive`);
}

class Writer {
    private readonly files = new Set<string>();
    private readonly links: Array<{ rel: string; link: string }> = [];
    private bytes = 0;
    private entries = 0;
    constructor(readonly root: string, private readonly limits: ExtractLimits) {}

    private count(size: number): void {
        this.entries += 1;
        this.bytes += size;
        if (this.entries > this.limits.maxEntries) reject('The archive has too many entries');
        if (this.bytes > this.limits.maxBytes) reject('The archive is too large once extracted');
    }

    /** The absolute path of `rel`, its parents made as plain directories. */
    private parents(rel: string): string {
        const target = path.join(this.root, rel);
        if (!inside(this.root, target)) reject(`Entry ${rel} leaves the archive`);
        let current = this.root;
        for (const segment of path.relative(this.root, path.dirname(target)).split(path.sep).filter(Boolean)) {
            current = path.join(current, segment);
            const stat = fs.lstatSync(current, { throwIfNoEntry: false });
            if (!stat) fs.mkdirSync(current, { mode: 0o755 });
            else if (!stat.isDirectory()) reject(`Entry ${rel} goes through ${path.relative(this.root, current)}, which is not a directory`);
        }
        return target;
    }

    /** Where a file or link entry goes: never onto a directory. */
    private place(rel: string): string {
        const target = this.parents(rel);
        const existing = fs.lstatSync(target, { throwIfNoEntry: false });
        if (existing?.isDirectory()) reject(`Entry ${rel} replaces a directory`);
        return target;
    }

    directory(rel: string | null): void {
        this.count(0);
        if (rel === null) return;
        const target = this.parents(rel);
        const stat = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!stat) fs.mkdirSync(target, { mode: 0o755 });
        else if (!stat.isDirectory()) reject(`Directory ${rel} replaces a file`);
    }

    /** Opens a file to write; `size` counts against the limits up front. */
    openFile(rel: string | null, size: number, mode: number): { file: string; fd: number } {
        if (rel === null) return reject('A file entry has no name');
        this.count(size);
        const file = this.place(rel);
        const fd = fs.openSync(file, 'w', (mode & 0o755) | 0o600);
        this.files.add(rel);
        return { file, fd };
    }

    closeFile(entry: { file: string; fd: number }, mode: number): void {
        fs.closeSync(entry.fd);
        fs.chmodSync(entry.file, (mode & 0o755) | 0o600);
    }

    symlink(rel: string | null, link: string): void {
        if (rel === null) return reject('A symlink entry has no name');
        this.count(0);
        checkSymlink(this.root, rel, link);
        this.links.push({ rel, link });
    }

    /** A hard link to a file this archive already wrote, made as a copy. */
    hardLink(rel: string | null, linkName: string): void {
        if (rel === null) return reject('A hard link entry has no name');
        const source = containedEntryPath(linkName);
        if (source === null || !this.files.has(source)) reject(`Hard link ${rel} points to ${linkName}, which is not a file in the archive`);
        this.count(0);
        const target = this.place(rel);
        const from = path.join(this.root, source!);
        fs.copyFileSync(from, target);
        fs.chmodSync(target, fs.statSync(from).mode & 0o755);
        this.files.add(rel);
    }

    /** Symlinks, once every file is written. */
    finish(): void {
        for (const { rel, link } of this.links) {
            const target = this.place(rel);
            if (fs.lstatSync(target, { throwIfNoEntry: false })) fs.rmSync(target);
            fs.symlinkSync(link, target);
        }
    }
}

// ---------------------------------------------------------------- tar

const BLOCK = 512;

function cString(block: Buffer, start: number, length: number): string {
    const slice = block.subarray(start, start + length);
    const end = slice.indexOf(0);
    return slice.subarray(0, end < 0 ? slice.length : end).toString('utf8');
}

/** An octal field, or GNU base-256 when the high bit of its first byte is set. */
function numeric(block: Buffer, start: number, length: number): number {
    const field = block.subarray(start, start + length);
    if (field[0] & 0x80) {
        let value = field[0] & 0x7f;
        for (let i = 1; i < field.length; i++) value = value * 256 + field[i];
        if (!Number.isSafeInteger(value)) reject('A tar entry size is too large');
        return value;
    }
    const digits = cString(block, start, length).trim();
    if (!digits) return 0;
    if (!/^[0-7]+$/.test(digits)) reject('A tar header field is not octal');
    return parseInt(digits, 8);
}

function checksumOk(block: Buffer): boolean {
    const stored = numeric(block, 148, 8);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i];
    return sum === stored;
}

/** `<length> <key>=<value>\n` records of a pax header. */
function paxRecords(data: Buffer): Record<string, string> {
    const out: Record<string, string> = {};
    let offset = 0;
    while (offset < data.length) {
        const space = data.indexOf(0x20, offset);
        if (space < 0) break;
        const length = parseInt(data.subarray(offset, space).toString('ascii'), 10);
        if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) reject('A pax header is malformed');
        const record = data.subarray(space + 1, offset + length - 1).toString('utf8');
        const equals = record.indexOf('=');
        if (equals > 0) out[record.slice(0, equals)] = record.slice(equals + 1);
        offset += length;
    }
    return out;
}

function readExact(fd: number, length: number, position: number): Buffer {
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
        const n = fs.readSync(fd, buffer, read, length - read, position + read);
        if (n === 0) reject('The tar archive ends inside an entry');
        read += n;
    }
    return buffer;
}

const MAX_META_BYTES = 1024 * 1024;

/** Extracts an uncompressed tar file into `writer.root`. */
function extractTarFile(tarFile: string, writer: Writer): void {
    const fd = fs.openSync(tarFile, 'r');
    try {
        const total = fs.fstatSync(fd).size;
        let position = 0;
        let pax: Record<string, string> = {};
        let longName: string | undefined;
        let longLink: string | undefined;
        while (position + BLOCK <= total) {
            const header = readExact(fd, BLOCK, position);
            if (header.every((byte) => byte === 0)) break;
            if (!checksumOk(header)) reject('A tar header checksum does not match');
            position += BLOCK;
            const type = String.fromCharCode(header[156] || 0x30);
            const size = pax.size !== undefined ? Number(pax.size) : numeric(header, 124, 12);
            if (!Number.isSafeInteger(size) || size < 0) reject('A tar entry size is invalid');
            const dataStart = position;
            position += Math.ceil(size / BLOCK) * BLOCK;
            if (position > total) reject('The tar archive ends inside an entry');
            const meta = () => {
                if (size > MAX_META_BYTES) reject('A tar metadata entry is too large');
                return readExact(fd, size, dataStart);
            };
            if (type === 'x') { pax = paxRecords(meta()); continue; }
            if (type === 'g') { meta(); continue; }
            if (type === 'L') { longName = cString(meta(), 0, size); continue; }
            if (type === 'K') { longLink = cString(meta(), 0, size); continue; }
            const prefix = header.subarray(257, 262).toString('ascii') === 'ustar' ? cString(header, 345, 155) : '';
            const rawName = pax.path ?? longName ?? (prefix ? `${prefix}/${cString(header, 0, 100)}` : cString(header, 0, 100));
            const linkName = pax.linkpath ?? longLink ?? cString(header, 157, 100);
            const mode = numeric(header, 100, 8);
            pax = {};
            longName = undefined;
            longLink = undefined;
            const rel = containedEntryPath(rawName);
            if (type === '0' || type === '7') {
                const entry = writer.openFile(rel, size, mode);
                try {
                    const chunk = Buffer.alloc(Math.min(size, 1024 * 1024) || 1);
                    for (let done = 0; done < size;) {
                        const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - done), dataStart + done);
                        if (n === 0) reject('The tar archive ends inside a file');
                        fs.writeSync(entry.fd, chunk, 0, n);
                        done += n;
                    }
                } finally {
                    writer.closeFile(entry, mode);
                }
            } else if (type === '5') {
                writer.directory(rel);
            } else if (type === '2') {
                writer.symlink(rel, linkName);
            } else if (type === '1') {
                writer.hardLink(rel, linkName);
            } else {
                reject(`Tar entry ${rawName.slice(0, 200)} has type ${JSON.stringify(type)}, which is not a file, directory or link`);
            }
        }
    } finally {
        fs.closeSync(fd);
    }
}

async function decompressTo(source: string, target: string, format: 'tar.gz' | 'tar.bz2', spawnEnv: () => NodeJS.ProcessEnv): Promise<void> {
    if (format === 'tar.gz') {
        try {
            await pipeline(fs.createReadStream(source), zlib.createGunzip(), fs.createWriteStream(target));
        } catch (error) {
            reject(`The gzip stream is damaged: ${(error as Error).message}`);
        }
        return;
    }
    // Node has no bzip2; the system's decompresses, and Michi reads the tar itself.
    await new Promise<void>((resolve, rejectPromise) => {
        const child = spawn('bzip2', ['-dc'], { env: spawnEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
        let failed: Error | undefined;
        child.on('error', (error) => { failed = new ArchiveRejectedError(`bzip2 could not run (${(error as NodeJS.ErrnoException).code ?? error.message}); install bzip2 to extract .tar.bz2`); });
        const output = fs.createWriteStream(target);
        child.stdout.pipe(output);
        fs.createReadStream(source).pipe(child.stdin).on('error', () => {});
        child.on('close', (code) => {
            output.end(() => {
                if (failed) rejectPromise(failed);
                else if (code !== 0) rejectPromise(new ArchiveRejectedError(`bzip2 could not decompress the archive (exit ${code})`));
                else resolve();
            });
        });
    });
}

// ---------------------------------------------------------------- zip

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;

interface ZipEntry {
    name: string;
    method: number;
    flags: number;
    crc: number;
    compressedSize: number;
    size: number;
    localOffset: number;
    unixMode?: number;
}

function zipEntries(fd: number, fileSize: number): ZipEntry[] {
    const tailLength = Math.min(fileSize, 65_557);
    const tail = readExact(fd, tailLength, fileSize - tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === EOCD) { eocd = i; break; }
    }
    if (eocd < 0) reject('The zip archive has no central directory');
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
        const locator = eocd - 20;
        if (locator < 0 || tail.readUInt32LE(locator) !== ZIP64_LOCATOR) reject('The zip64 archive has no locator');
        const record = readExact(fd, 56, Number(tail.readBigUInt64LE(locator + 8)));
        if (record.readUInt32LE(0) !== ZIP64_EOCD) reject('The zip64 end record is missing');
        count = Number(record.readBigUInt64LE(32));
        cdSize = Number(record.readBigUInt64LE(40));
        cdOffset = Number(record.readBigUInt64LE(48));
    }
    if (cdOffset + cdSize > fileSize) reject('The zip central directory is outside the file');
    const cd = readExact(fd, cdSize, cdOffset);
    const entries: ZipEntry[] = [];
    let offset = 0;
    for (let i = 0; i < count; i++) {
        if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== CENTRAL) reject('The zip central directory is damaged');
        const madeBy = cd.readUInt16LE(offset + 4);
        const flags = cd.readUInt16LE(offset + 8);
        const method = cd.readUInt16LE(offset + 10);
        const crc = cd.readUInt32LE(offset + 16);
        let compressedSize = cd.readUInt32LE(offset + 20);
        let size = cd.readUInt32LE(offset + 24);
        const nameLength = cd.readUInt16LE(offset + 28);
        const extraLength = cd.readUInt16LE(offset + 30);
        const commentLength = cd.readUInt16LE(offset + 32);
        const external = cd.readUInt32LE(offset + 38);
        let localOffset = cd.readUInt32LE(offset + 42);
        const name = cd.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        const extra = cd.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
        for (let e = 0; e + 4 <= extra.length;) {
            const id = extra.readUInt16LE(e);
            const length = extra.readUInt16LE(e + 2);
            if (id === 0x0001) {
                let cursor = e + 4;
                const next = () => { const value = Number(extra.readBigUInt64LE(cursor)); cursor += 8; return value; };
                if (size === 0xffffffff) size = next();
                if (compressedSize === 0xffffffff) compressedSize = next();
                if (localOffset === 0xffffffff) localOffset = next();
            }
            e += 4 + length;
        }
        entries.push({
            name, method, flags, crc, compressedSize, size, localOffset,
            ...((madeBy >> 8) === 3 ? { unixMode: external >>> 16 } : {}),
        });
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

/** Counts bytes and the CRC of what passes, failing once more than `limit` passed. */
function measure(limit: number): Transform & { bytes: number; crc: number } {
    const stream = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            stream.bytes += chunk.length;
            if (stream.bytes > limit) { callback(new ArchiveRejectedError('A zip entry is larger than it says')); return; }
            stream.crc = zlib.crc32(chunk, stream.crc);
            callback(null, chunk);
        },
    }) as Transform & { bytes: number; crc: number };
    stream.bytes = 0;
    stream.crc = 0;
    return stream;
}

async function extractZipFile(zipFile: string, writer: Writer): Promise<void> {
    const fd = fs.openSync(zipFile, 'r');
    let entries: ZipEntry[];
    const dataStart: number[] = [];
    try {
        const fileSize = fs.fstatSync(fd).size;
        entries = zipEntries(fd, fileSize);
        for (const entry of entries) {
            const local = readExact(fd, 30, entry.localOffset);
            if (local.readUInt32LE(0) !== LOCAL) reject(`Zip entry ${entry.name.slice(0, 200)} has no local header`);
            const start = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
            if (start + entry.compressedSize > fileSize) reject(`Zip entry ${entry.name.slice(0, 200)} is outside the file`);
            dataStart.push(start);
        }
    } finally {
        fs.closeSync(fd);
    }
    for (const [i, entry] of entries.entries()) {
        if (entry.flags & 0x1) reject(`Zip entry ${entry.name.slice(0, 200)} is encrypted`);
        if (entry.method !== 0 && entry.method !== 8) reject(`Zip entry ${entry.name.slice(0, 200)} uses compression method ${entry.method}`);
        const rel = containedEntryPath(entry.name);
        const type = entry.unixMode !== undefined && (entry.unixMode & S_IFMT) !== 0 ? entry.unixMode & S_IFMT
            : entry.name.endsWith('/') ? S_IFDIR : S_IFREG;
        const read = () => {
            const source = entry.compressedSize === 0
                ? Readable.from([])
                : fs.createReadStream(zipFile, { start: dataStart[i], end: dataStart[i] + entry.compressedSize - 1 });
            return entry.method === 8 ? [source, zlib.createInflateRaw()] as const : [source] as const;
        };
        if (type === S_IFDIR) {
            writer.directory(rel);
        } else if (type === S_IFLNK) {
            if (entry.size > 4096) reject(`Symlink ${entry.name.slice(0, 200)} has a target too long`);
            const chunks: Buffer[] = [];
            const counter = measure(entry.size);
            await pipeline([...read(), counter, new Transform({ transform(chunk, _e, callback) { chunks.push(chunk); callback(); } })]);
            writer.symlink(rel, Buffer.concat(chunks).toString('utf8'));
        } else if (type === S_IFREG) {
            const mode = entry.unixMode !== undefined ? entry.unixMode & 0o777 : 0o644;
            const out = writer.openFile(rel, entry.size, mode);
            const counter = measure(entry.size);
            try {
                await pipeline([...read(), counter, fs.createWriteStream('', { fd: out.fd, autoClose: false })]);
            } catch (error) {
                if (error instanceof ArchiveRejectedError) throw error;
                reject(`Zip entry ${entry.name.slice(0, 200)} is damaged: ${(error as Error).message}`);
            } finally {
                writer.closeFile(out, mode);
            }
            if (counter.bytes !== entry.size || (counter.crc >>> 0) !== entry.crc) reject(`Zip entry ${entry.name.slice(0, 200)} does not match its size or CRC`);
        } else {
            reject(`Zip entry ${entry.name.slice(0, 200)} is not a file, directory or symlink`);
        }
    }
}

// ---------------------------------------------------------------- entry

/**
 * Extracts `archive` into `targetDir`, which must exist and be empty. A
 * rejected archive throws ArchiveRejectedError and leaves the directory for
 * the caller to remove.
 */
export async function extractArchive(archive: string, format: ArchiveFormat, targetDir: string, options: ExtractOptions): Promise<void> {
    const root = fs.realpathSync(targetDir);
    if (fs.readdirSync(root).length > 0) throw new Error(`${targetDir} is not empty`);
    const writer = new Writer(root, { ...DEFAULT_LIMITS, ...options.limits });
    if (format === 'raw') {
        const rel = containedEntryPath(options.rawName ?? '');
        if (rel === null || !isContainedRelativePath(rel)) reject('A raw download needs the command name');
        const size = fs.statSync(archive).size;
        const out = writer.openFile(rel, size, 0o755);
        fs.closeSync(out.fd);
        fs.copyFileSync(archive, out.file);
        fs.chmodSync(out.file, 0o755);
        return;
    }
    if (format === 'zip') {
        await extractZipFile(archive, writer);
    } else {
        const tar = path.join(path.dirname(archive), `${path.basename(archive)}.tar`);
        try {
            await decompressTo(archive, tar, format, options.spawnEnv);
            extractTarFile(tar, writer);
        } finally {
            fs.rmSync(tar, { force: true });
        }
    }
    writer.finish();
}
