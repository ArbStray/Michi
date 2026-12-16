// The ACP Registry index (registry/v1, https://agentclientprotocol.com/registry):
// `{ version, agents: [...] }`, each agent with one or more distributions.
// Read by shape, never trusted: an entry whose shape is not one of these is
// left out of the index and named in `skipped`, so one bad entry cannot hide
// the others or reach the installer.

/** The platforms a binary distribution is keyed by. */
export const REGISTRY_PLATFORMS = [
    'darwin-aarch64', 'darwin-x86_64',
    'linux-aarch64', 'linux-aarch64-musl', 'linux-x86_64', 'linux-x86_64-musl',
    'windows-aarch64', 'windows-x86_64',
] as const;
export type RegistryPlatform = typeof REGISTRY_PLATFORMS[number];

/** One platform's build: an archive (or a raw executable) and the command inside it. */
export interface RegistryBinaryTarget {
    readonly archive: string;
    /** Relative to the extracted archive (`./goose`). */
    readonly cmd: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    /** Lowercase hex; absent when the registry gives none. */
    readonly sha256?: string;
}

/** An npm (`npx`) or PyPI (`uvx`) package, `name@version`. */
export interface RegistryPackageDistribution {
    readonly package: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
}

export interface RegistryDistribution {
    readonly binary?: Readonly<Partial<Record<RegistryPlatform, RegistryBinaryTarget>>>;
    readonly npx?: RegistryPackageDistribution;
    readonly uvx?: RegistryPackageDistribution;
}

export interface RegistryAgent {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly description?: string;
    readonly icon?: string;
    readonly authors: readonly string[];
    readonly license?: string;
    readonly licenseUrl?: string;
    readonly repository?: string;
    readonly website?: string;
    readonly distribution: RegistryDistribution;
}

export interface RegistryIndex {
    readonly version: string;
    readonly agents: readonly RegistryAgent[];
    /** Entries left out, with why (`<id or #index>: <reason>`). */
    readonly skipped: readonly string[];
}

export class RegistryFormatError extends Error {
    readonly code = 'registry_format';
}

/** A registry id: also a directory name and the tail of a runtime id. */
const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const MAX_TEXT = 4_000;
const MAX_ARGS = 64;

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Raw : undefined;
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;

class EntryError extends Error {}
const reject = (reason: string): never => { throw new EntryError(reason); };

function optionalText(raw: Raw, key: string): string | undefined {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    return text(value) ? value : reject(`${key} is not a string`);
}

function https(value: unknown, key: string): string {
    if (!text(value)) return reject(`${key} is not a string`);
    let url: URL;
    try { url = new URL(value); } catch { return reject(`${key} is not a URL`); }
    return url.protocol === 'https:' && !url.username && !url.password ? value : reject(`${key} is not a plain https URL`);
}

function args(value: unknown, key: string): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_ARGS || !value.every((arg) => typeof arg === 'string' && arg.length <= MAX_TEXT)) {
        return reject(`${key} is not a list of strings`);
    }
    return [...value];
}

/** Variable names a POSIX shell would accept; values are strings. */
function env(value: unknown, key: string): Record<string, string> {
    if (value === undefined) return {};
    const raw = object(value) ?? reject(`${key} is not an object`);
    const out: Record<string, string> = {};
    for (const [name, entry] of Object.entries(raw)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || typeof entry !== 'string' || entry.length > MAX_TEXT) reject(`${key}.${name} is not a variable`);
        out[name] = entry as string;
    }
    return out;
}

/** A relative path inside the archive: no root, drive or `..`. */
export function isContainedRelativePath(value: string): boolean {
    if (!value || value.includes('\0') || value.includes('\\')) return false;
    if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
    return value.split('/').every((segment) => segment !== '..');
}

function binaryTarget(value: unknown, key: string): RegistryBinaryTarget {
    const raw = object(value) ?? reject(`${key} is not an object`);
    const cmd = raw.cmd;
    if (!text(cmd) || !isContainedRelativePath(cmd)) reject(`${key}.cmd is not a relative path`);
    const sha256 = raw.sha256;
    if (sha256 !== undefined && (typeof sha256 !== 'string' || !SHA256.test(sha256))) reject(`${key}.sha256 is not a sha256`);
    return {
        archive: https(raw.archive, `${key}.archive`),
        cmd: cmd as string,
        args: args(raw.args, `${key}.args`),
        env: env(raw.env, `${key}.env`),
        ...(typeof sha256 === 'string' ? { sha256: sha256.toLowerCase() } : {}),
    };
}

function packageDistribution(value: unknown, key: string): RegistryPackageDistribution {
    const raw = object(value) ?? reject(`${key} is not an object`);
    const spec = raw.package;
    if (!text(spec) || parsePackageSpec(spec) === null) reject(`${key}.package is not name@version`);
    return { package: spec as string, args: args(raw.args, `${key}.args`), env: env(raw.env, `${key}.env`) };
}

/**
 * `name@version` with an optional npm scope. The version is whatever follows
 * the last `@`; exactness is the installability check's question.
 */
export function parsePackageSpec(spec: string): { name: string; version: string } | null {
    const at = spec.lastIndexOf('@');
    if (at <= 0) return null;
    const name = spec.slice(0, at);
    const version = spec.slice(at + 1);
    if (!/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i.test(name) || !version || /\s/.test(version)) return null;
    return { name, version };
}

function distribution(value: unknown): RegistryDistribution {
    const raw = object(value) ?? reject('distribution is not an object');
    const out: { binary?: Partial<Record<RegistryPlatform, RegistryBinaryTarget>>; npx?: RegistryPackageDistribution; uvx?: RegistryPackageDistribution } = {};
    if (raw.binary !== undefined) {
        const targets = object(raw.binary) ?? reject('distribution.binary is not an object');
        const binary: Partial<Record<RegistryPlatform, RegistryBinaryTarget>> = {};
        // A platform this list does not name is not one Michi runs on: left out.
        for (const platform of REGISTRY_PLATFORMS) {
            if (targets[platform] !== undefined) binary[platform] = binaryTarget(targets[platform], `distribution.binary.${platform}`);
        }
        out.binary = binary;
    }
    if (raw.npx !== undefined) out.npx = packageDistribution(raw.npx, 'distribution.npx');
    if (raw.uvx !== undefined) out.uvx = packageDistribution(raw.uvx, 'distribution.uvx');
    if (!out.binary && !out.npx && !out.uvx) reject('distribution has no binary, npx or uvx');
    return out;
}

function agent(value: unknown): RegistryAgent {
    const raw = object(value) ?? reject('not an object');
    const id = raw.id;
    if (typeof id !== 'string' || !AGENT_ID.test(id)) reject('id is not a registry id');
    if (!text(raw.name)) reject('name is not a string');
    if (!text(raw.version) || !/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(raw.version as string)) reject('version is not a version');
    const authors = raw.authors === undefined ? [] : raw.authors;
    if (!Array.isArray(authors) || !authors.every(text)) reject('authors is not a list of strings');
    return {
        id: id as string,
        name: raw.name as string,
        version: raw.version as string,
        description: optionalText(raw, 'description'),
        icon: raw.icon === undefined ? undefined : https(raw.icon, 'icon'),
        authors: [...(authors as string[])],
        license: optionalText(raw, 'license'),
        licenseUrl: optionalText(raw, 'license_url'),
        repository: optionalText(raw, 'repository'),
        website: optionalText(raw, 'website'),
        distribution: distribution(raw.distribution),
    };
}

/**
 * The index from parsed JSON. Throws RegistryFormatError when the document
 * itself is not an index; an entry that does not parse is skipped.
 */
export function parseRegistryIndex(value: unknown): RegistryIndex {
    const raw = object(value);
    if (!raw || typeof raw.version !== 'string' || !Array.isArray(raw.agents)) {
        throw new RegistryFormatError('The ACP Registry index is not { version, agents }');
    }
    if (!/^1\./.test(raw.version)) throw new RegistryFormatError(`ACP Registry index version ${raw.version.slice(0, 32)} is not 1.x`);
    const agents: RegistryAgent[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();
    raw.agents.forEach((entry, index) => {
        const label = typeof object(entry)?.id === 'string' ? String(object(entry)!.id).slice(0, 64) : `#${index}`;
        try {
            const parsed = agent(entry);
            if (seen.has(parsed.id)) reject('duplicate id');
            seen.add(parsed.id);
            agents.push(parsed);
        } catch (error) {
            if (!(error instanceof EntryError)) throw error;
            skipped.push(`${label}: ${error.message}`);
        }
    });
    return { version: raw.version, agents, skipped };
}
