import fs from 'node:fs';
import path from 'node:path';
import type { AcpAuthMethod } from '../acp/types';

// An installed registry agent is `<root>/<id>/<version>/` plus
// `<root>/<id>/receipt.json`, written last: without a receipt nothing is
// installed, whatever else is on disk. `<root>` is `<MICHI_DATA_DIR>/acp-agents`.

export type InstallKind = 'binary' | 'npx';

/** What the agent declared in its ACP initialize response when it was installed. */
export interface ReceiptInitialize {
    readonly protocolVersion: number;
    readonly agentCapabilities: Record<string, unknown>;
    readonly authMethods: readonly AcpAuthMethod[];
    readonly agentInfo?: { readonly name?: string; readonly version?: string };
}

export interface AcpAgentReceipt {
    readonly receiptVersion: 1;
    /** The registry id. */
    readonly id: string;
    /** Display name from the registry. */
    readonly name: string;
    /** The registry version this install is of. */
    readonly version: string;
    readonly kind: InstallKind;
    /** The archive URL, or the npm package spec `name@version`. */
    readonly source: string;
    /** Binary: the archive's sha256, checked before extraction. */
    readonly sha256?: string;
    /** npx: what npm resolved, from its lockfile. */
    readonly resolvedVersion?: string;
    readonly integrity?: string;
    /**
     * Binary: the executable, relative to the install dir. npx: the package's
     * bin script, relative to the install dir, run with Node.
     */
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    /** Epoch ms. */
    readonly installedAt: number;
    /** The download host and kind the user confirmed; a change asks again. */
    readonly confirmedHost: string;
    readonly confirmedKind: InstallKind;
    readonly initialize: ReceiptInitialize;
}

/** Where a receipt's files are. */
export interface ReceiptPaths {
    readonly agentDir: string;
    readonly installDir: string;
    readonly receiptFile: string;
    /** The absolute command. */
    readonly command: string;
}

export function acpAgentsRoot(dataDir: string): string {
    return path.join(dataDir, 'acp-agents');
}

export function agentDir(root: string, id: string): string {
    return path.join(root, id);
}

export function versionDir(root: string, id: string, version: string): string {
    return path.join(root, id, version);
}

export function receiptFile(root: string, id: string): string {
    return path.join(root, id, 'receipt.json');
}

/** Install work in progress; never a registry id (ids start with a letter or digit). */
export function stagingRoot(root: string): string {
    return path.join(root, '.staging');
}

export function receiptPaths(root: string, receipt: Pick<AcpAgentReceipt, 'id' | 'version' | 'command'>): ReceiptPaths {
    const installDir = versionDir(root, receipt.id, receipt.version);
    return {
        agentDir: agentDir(root, receipt.id),
        installDir,
        receiptFile: receiptFile(root, receipt.id),
        command: path.join(installDir, receipt.command),
    };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function isReceipt(value: unknown, id: string): value is AcpAgentReceipt {
    if (!isObject(value) || value.receiptVersion !== 1 || value.id !== id) return false;
    if (!isString(value.name) || !isString(value.version) || !isString(value.source) || !isString(value.command)) return false;
    if (value.kind !== 'binary' && value.kind !== 'npx') return false;
    if (value.confirmedKind !== 'binary' && value.confirmedKind !== 'npx') return false;
    if (!isString(value.confirmedHost) || typeof value.installedAt !== 'number') return false;
    if (!Array.isArray(value.args) || !value.args.every((arg) => typeof arg === 'string')) return false;
    if (!isObject(value.env) || !Object.values(value.env).every((entry) => typeof entry === 'string')) return false;
    if (value.kind === 'binary' && !isString(value.sha256)) return false;
    if (path.isAbsolute(value.command) || value.command.split(/[\\/]/).includes('..')) return false;
    const init = value.initialize;
    return isObject(init) && typeof init.protocolVersion === 'number' && isObject(init.agentCapabilities)
        && Array.isArray(init.authMethods);
}

/** The receipt of `id`, or null when it is absent or unreadable. */
export function readReceipt(root: string, id: string): AcpAgentReceipt | null {
    try {
        const value = JSON.parse(fs.readFileSync(receiptFile(root, id), 'utf8'));
        return isReceipt(value, id) ? value : null;
    } catch {
        return null;
    }
}

/** Every readable receipt under `root`, by id. */
export function listReceipts(root: string): AcpAgentReceipt[] {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => readReceipt(root, entry.name))
        .filter((receipt): receipt is AcpAgentReceipt => receipt !== null)
        .sort((a, b) => a.id.localeCompare(b.id));
}

/** Replaces the receipt in one rename: a reader sees the old one or the new one. */
export function writeReceipt(root: string, receipt: AcpAgentReceipt): void {
    const file = receiptFile(root, receipt.id);
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
}

/**
 * What an interrupted install or an update left: the staging area, version
 * dirs the receipt does not name, and agent dirs with no receipt. Only for a
 * time when no agent process runs (the backend's start).
 */
export function sweepAgentsRoot(root: string): string[] {
    const removed: string[] = [];
    const remove = (target: string) => {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
    };
    if (fs.existsSync(stagingRoot(root))) remove(stagingRoot(root));
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return removed;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const receipt = readReceipt(root, entry.name);
        const dir = agentDir(root, entry.name);
        if (!receipt) {
            remove(dir);
            continue;
        }
        for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
            if (child.isDirectory() && child.name !== receipt.version) remove(path.join(dir, child.name));
            else if (child.isFile() && child.name.endsWith('.tmp')) remove(path.join(dir, child.name));
        }
    }
    return removed;
}
