import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnAgentProcess } from '../../core/processTree';
import { ArchiveRejectedError, archiveFormatOf, extractArchive } from './archive';
import { InitializeFailedError, probeInitialize, type AgentCommandLine } from './initializeProbe';
import { planHost, type InstallPlan } from './installability';
import {
    agentDir, readReceipt, receiptFile, receiptPaths, stagingRoot, versionDir, writeReceipt,
    type AcpAgentReceipt, type InstallKind,
} from './receipts';
import { REGISTRY_USER_AGENT, type FetchLike } from './registryClient';
import type { RegistryAgent } from './schema';

/** What a client sees of an install while it runs (owner 2026-12-10). */
export type InstallPhase = 'downloading' | 'verifying' | 'starting' | 'installed' | 'failed';
export type InstallFailureReason = 'sha256_mismatch' | 'download_failed' | 'extract_rejected' | 'initialize_failed';

export interface InstallProgress {
    readonly phase: Exclude<InstallPhase, 'installed' | 'failed'>;
    readonly receivedBytes?: number;
    readonly totalBytes?: number;
}

export class InstallError extends Error {
    constructor(readonly reason: InstallFailureReason, message: string) {
        super(message);
    }
}

export interface InstallerOptions {
    /** `<MICHI_DATA_DIR>/acp-agents`. */
    readonly root: string;
    /** The environment npm, bzip2 and the agent start with (the host's agent environment). */
    readonly spawnEnv: () => NodeJS.ProcessEnv;
    /** Runs an npx agent's bin script. */
    readonly nodeBin: string;
    readonly fetch?: FetchLike;
    /** Default `npm` (`npm.cmd` on Windows). */
    readonly npmBin?: string;
    readonly downloadTimeoutMs?: number;
    readonly maxDownloadBytes?: number;
    readonly npmTimeoutMs?: number;
    readonly probeTimeoutMs?: number;
    readonly now?: () => number;
}

/** The download host and kind the user confirmed for this install. */
export interface InstallConfirmation {
    readonly host: string;
    readonly kind: InstallKind;
}

const DEFAULT_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 1024 ** 3;
const DEFAULT_NPM_TIMEOUT_MS = 10 * 60_000;

function inside(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The command's real path, which must be a file inside `dir` (after every
 * symlink on the way). Throws extract_rejected otherwise.
 */
export function containedCommand(dir: string, command: string): string {
    const root = fs.realpathSync(dir);
    const candidate = path.resolve(root, command);
    if (!inside(root, candidate)) throw new InstallError('extract_rejected', `The command ${command} is outside the install directory`);
    let real: string;
    try {
        real = fs.realpathSync(candidate);
    } catch {
        throw new InstallError('extract_rejected', `The command ${command} is not in the download`);
    }
    if (!inside(root, real)) throw new InstallError('extract_rejected', `The command ${command} resolves outside the install directory`);
    if (!fs.statSync(real).isFile()) throw new InstallError('extract_rejected', `The command ${command} is not a file`);
    return real;
}

/** Streams `url` to `file`, hashing as it goes; a plain GET with Michi's User-Agent only. */
async function download(url: string, file: string, options: InstallerOptions, onProgress: (progress: InstallProgress) => void): Promise<string> {
    const fetchImpl: FetchLike = options.fetch ?? ((target, init) => fetch(target, init));
    const max = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: 'GET',
            headers: { 'User-Agent': REGISTRY_USER_AGENT },
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'follow',
            signal: AbortSignal.timeout(options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS),
        });
    } catch (error) {
        throw new InstallError('download_failed', `The download did not start: ${(error as Error).message}`);
    }
    if (!response.ok || !response.body) throw new InstallError('download_failed', `The download answered HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length'));
    const totalBytes = Number.isFinite(total) && total > 0 ? total : undefined;
    if (totalBytes !== undefined && totalBytes > max) throw new InstallError('download_failed', 'The download is larger than Michi accepts');
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'w', 0o600);
    let receivedBytes = 0;
    let lastReport = 0;
    try {
        const reader = response.body.getReader();
        for (;;) {
            let chunk: Awaited<ReturnType<typeof reader.read>>;
            try {
                chunk = await reader.read();
            } catch (error) {
                throw new InstallError('download_failed', `The download stopped: ${(error as Error).message}`);
            }
            if (chunk.done) break;
            receivedBytes += chunk.value.length;
            if (receivedBytes > max) throw new InstallError('download_failed', 'The download is larger than Michi accepts');
            hash.update(chunk.value);
            fs.writeSync(fd, chunk.value);
            if (receivedBytes - lastReport >= 256 * 1024) {
                lastReport = receivedBytes;
                onProgress({ phase: 'downloading', receivedBytes, ...(totalBytes ? { totalBytes } : {}) });
            }
        }
    } finally {
        fs.closeSync(fd);
    }
    onProgress({ phase: 'downloading', receivedBytes, ...(totalBytes ? { totalBytes } : {}) });
    return hash.digest('hex');
}

function runNpm(args: string[], cwd: string, options: InstallerOptions): Promise<void> {
    const npm = options.npmBin ?? (process.platform === 'win32' ? 'npm.cmd' : 'npm');
    return new Promise((resolve, reject) => {
        let output = '';
        const child = spawnAgentProcess(npm, args, { cwd, env: options.spawnEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        const keep = (chunk: Buffer) => { output = `${output}${chunk.toString('utf8')}`.slice(-2_000); };
        child.stdout.on('data', keep);
        child.stderr.on('data', keep);
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new InstallError('download_failed', 'npm install did not finish in time'));
        }, options.npmTimeoutMs ?? DEFAULT_NPM_TIMEOUT_MS);
        child.once('error', (error) => { clearTimeout(timer); reject(new InstallError('download_failed', `npm could not run: ${error.message}`)); });
        child.once('exit', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new InstallError('download_failed', `npm install failed (exit ${code}): ${output.trim().slice(-500)}`));
        });
    });
}

/** The package's bin script: its only bin, else the one named after the package. */
function packageBin(prefix: string, name: string): string {
    const manifestFile = path.join(prefix, 'node_modules', name, 'package.json');
    let manifest: { bin?: unknown; name?: unknown };
    try {
        manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    } catch {
        throw new InstallError('download_failed', `npm did not install ${name}`);
    }
    const bins: Record<string, unknown> = typeof manifest.bin === 'string'
        ? { [name.split('/').pop()!]: manifest.bin }
        : manifest.bin && typeof manifest.bin === 'object' ? manifest.bin as Record<string, unknown> : {};
    const entries = Object.entries(bins).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    const chosen = entries.length === 1 ? entries[0] : entries.find(([bin]) => bin === name.split('/').pop());
    if (!chosen) throw new InstallError('extract_rejected', `${name} has no single command to run`);
    return path.join('node_modules', name, chosen[1]);
}

/** What npm resolved for `name`, from the lockfile it wrote. */
function lockedPackage(prefix: string, name: string): { version: string; integrity: string } {
    for (const file of [path.join(prefix, 'node_modules', '.package-lock.json'), path.join(prefix, 'package-lock.json')]) {
        let lock: { packages?: Record<string, { version?: unknown; integrity?: unknown }> };
        try {
            lock = JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            continue;
        }
        const entry = lock.packages?.[`node_modules/${name}`];
        if (typeof entry?.version === 'string' && typeof entry.integrity === 'string') return { version: entry.version, integrity: entry.integrity };
    }
    throw new InstallError('download_failed', `npm's lockfile does not record ${name} with an integrity`);
}

/** How a receipt's agent is started. */
export function receiptCommandLine(root: string, receipt: AcpAgentReceipt, nodeBin: string): AgentCommandLine {
    const command = receiptPaths(root, receipt).command;
    return receipt.kind === 'npx' ? { bin: nodeBin, args: [command, ...receipt.args] } : { bin: command, args: [...receipt.args] };
}

/**
 * Installs `agent` by `plan` into `<root>/<id>/<version>/` and writes its
 * receipt last. The receipt is the only thing that makes it installed: any
 * failure (or a crash) before it leaves none, and what was staged is removed
 * here or by sweepAgentsRoot at the next start. An existing receipt is
 * replaced only once the new version passed initialize; its files stay for
 * a process still running them.
 */
export async function installAgent(
    agent: RegistryAgent,
    plan: InstallPlan,
    confirmation: InstallConfirmation,
    options: InstallerOptions,
    onProgress: (progress: InstallProgress) => void = () => {},
): Promise<AcpAgentReceipt> {
    const { root } = options;
    const previous = readReceipt(root, agent.id);
    if (previous?.version === agent.version) throw new Error(`${agent.name} ${agent.version} is already installed`);
    fs.mkdirSync(stagingRoot(root), { recursive: true });
    const staging = fs.mkdtempSync(path.join(stagingRoot(root), `${agent.id}-`));
    const staged = path.join(staging, 'root');
    fs.mkdirSync(staged);
    const target = versionDir(root, agent.id, agent.version);
    let moved = false;
    try {
        let fields: Pick<AcpAgentReceipt, 'kind' | 'source' | 'sha256' | 'resolvedVersion' | 'integrity' | 'command' | 'args' | 'env'>;
        if (plan.kind === 'binary') {
            onProgress({ phase: 'downloading' });
            const format = (() => {
                try { return archiveFormatOf(plan.target.archive); } catch (error) { throw new InstallError('extract_rejected', (error as Error).message); }
            })();
            const file = path.join(staging, 'download');
            const sha256 = await download(plan.target.archive, file, options, onProgress);
            onProgress({ phase: 'verifying' });
            // Nothing is extracted or made executable before this.
            if (sha256 !== plan.target.sha256) {
                throw new InstallError('sha256_mismatch', `The download's sha256 ${sha256} is not the registry's ${plan.target.sha256}`);
            }
            try {
                await extractArchive(file, format, staged, { spawnEnv: options.spawnEnv, rawName: plan.target.cmd });
            } catch (error) {
                if (error instanceof ArchiveRejectedError) throw new InstallError('extract_rejected', error.message);
                throw error;
            }
            const command = containedCommand(staged, plan.target.cmd);
            fs.chmodSync(command, fs.statSync(command).mode | 0o500);
            fields = {
                // The registry's path (a symlink in the archive stays one: argv[0] can matter), checked above.
                kind: 'binary', source: plan.target.archive, sha256,
                command: path.normalize(plan.target.cmd), args: [...plan.target.args], env: { ...plan.target.env },
            };
        } else {
            onProgress({ phase: 'downloading' });
            // Installed once, pinned; the agent later runs from here with no resolve.
            await runNpm(['install', '--prefix', staged, '--no-save', '--no-audit', '--no-fund', `${plan.name}@${plan.version}`], staged, options);
            onProgress({ phase: 'verifying' });
            const locked = lockedPackage(staged, plan.name);
            if (locked.version !== plan.version) {
                throw new InstallError('download_failed', `npm resolved ${plan.name}@${locked.version}, not ${plan.version}`);
            }
            const bin = packageBin(staged, plan.name);
            containedCommand(staged, bin);
            fields = {
                kind: 'npx', source: `${plan.name}@${plan.version}`, resolvedVersion: locked.version, integrity: locked.integrity,
                command: path.normalize(bin), args: [...plan.distribution.args], env: { ...plan.distribution.env },
            };
        }
        fs.mkdirSync(agentDir(root, agent.id), { recursive: true });
        fs.rmSync(target, { recursive: true, force: true });
        fs.renameSync(staged, target);
        moved = true;
        containedCommand(target, fields.command);
        onProgress({ phase: 'starting' });
        const draft = {
            receiptVersion: 1 as const, id: agent.id, name: agent.name, version: agent.version, ...fields,
            installedAt: (options.now ?? Date.now)(), confirmedHost: confirmation.host, confirmedKind: confirmation.kind,
        };
        let initialize: AcpAgentReceipt['initialize'];
        try {
            initialize = await probeInitialize(receiptCommandLine(root, { ...draft, initialize: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } }, options.nodeBin), {
                cwd: target,
                env: { ...options.spawnEnv(), ...fields.env },
                timeoutMs: options.probeTimeoutMs,
            });
        } catch (error) {
            if (error instanceof InitializeFailedError) throw new InstallError('initialize_failed', error.message);
            throw error;
        }
        const receipt: AcpAgentReceipt = { ...draft, initialize };
        // Last: from here on the agent is installed.
        writeReceipt(root, receipt);
        return receipt;
    } catch (error) {
        if (moved && readReceipt(root, agent.id)?.version !== agent.version) fs.rmSync(target, { recursive: true, force: true });
        if (!previous && !readReceipt(root, agent.id)) fs.rmSync(agentDir(root, agent.id), { recursive: true, force: true });
        throw error;
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}

/**
 * Removes an installed agent: its receipt first (so it is no longer
 * installed even if the files cannot all go), then its directory.
 */
export function removeAgent(root: string, id: string): boolean {
    const file = receiptFile(root, id);
    const existed = fs.existsSync(file);
    fs.rmSync(file, { force: true });
    fs.rmSync(agentDir(root, id), { recursive: true, force: true });
    return existed;
}

/** The download host and kind a plan asks the user to confirm. */
export function confirmationFor(plan: InstallPlan): InstallConfirmation {
    return { host: planHost(plan), kind: plan.kind };
}
