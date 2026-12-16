import fs from 'node:fs';
import path from 'node:path';
import { installabilityFor, type Installability } from './installability';
import { registryIdOfRuntime, registryRuntimeId } from './runtimeIds';
import { parseRegistryIndex, type RegistryAgent, type RegistryIndex, type RegistryPlatform } from './schema';

/** The index the owner chose (2026-12-10). */
export const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

/**
 * Registry ids of agents Michi runs with its own adapter: never listed.
 * The live index names Antigravity `antigravity-acp`; both are kept.
 */
export const BUILT_IN_REGISTRY_IDS: ReadonlySet<string> = new Set([
    'kiro', 'antigravity', 'antigravity-acp', 'claude-acp', 'codex-acp', 'pi-acp',
]);

/** Sent with every registry and download request; it names no user, machine or version. */
export const REGISTRY_USER_AGENT = 'michi-acp-registry';

const DEFAULT_TIMEOUT_MS = 15_000;
/** The v1 index is ~60 KB; anything near this is not an index. */
const MAX_INDEX_BYTES = 4 * 1024 * 1024;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface RegistryClientOptions {
    /** Where the index is cached: `<cacheFile>` holds `{ fetchedAt, document }`. */
    cacheFile: string;
    url?: string;
    fetch?: FetchLike;
    timeoutMs?: number;
    now?: () => number;
}

export interface RegistrySnapshot {
    readonly index: RegistryIndex;
    /** When this index was fetched (epoch ms). */
    readonly fetchedAt: number;
    /** The fetch this read asked for failed; the index is the cached one. */
    readonly fetchError?: string;
}

export interface RegistryListing {
    readonly agent: RegistryAgent;
    readonly installability: Installability;
}

export class RegistryFetchError extends Error {
    readonly code = 'registry_fetch_failed';
}

/**
 * A plain GET: no cookies, credentials or referrer, and a User-Agent that
 * names only Michi. The body is read up to MAX_INDEX_BYTES.
 */
export async function fetchRegistryDocument(url: string, fetchImpl: FetchLike, timeoutMs: number): Promise<unknown> {
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: 'GET',
            headers: { 'User-Agent': REGISTRY_USER_AGENT, Accept: 'application/json' },
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            redirect: 'follow',
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        throw new RegistryFetchError(`The ACP Registry did not answer: ${(error as Error).message}`);
    }
    if (!response.ok) throw new RegistryFetchError(`The ACP Registry answered HTTP ${response.status}`);
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_INDEX_BYTES) throw new RegistryFetchError('The ACP Registry index is too large');
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > MAX_INDEX_BYTES) throw new RegistryFetchError('The ACP Registry index is too large');
    try {
        return JSON.parse(body.toString('utf8'));
    } catch {
        throw new RegistryFetchError('The ACP Registry index is not JSON');
    }
}

function writeFileAtomic(file: string, contents: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, contents, { mode: 0o600 });
    fs.renameSync(temp, file);
}

export interface RegistryClient {
    /** The cached index, or null when none was saved or it no longer parses. */
    cached(): RegistrySnapshot | null;
    /**
     * Fetches and caches the index. When the fetch or the index fails and a
     * cached one exists, that one comes back with `fetchError`; otherwise it throws.
     */
    refresh(): Promise<RegistrySnapshot>;
    /** The cached index when it is younger than `maxAgeMs`, else a refresh. */
    load(maxAgeMs: number): Promise<RegistrySnapshot>;
}

export function createRegistryClient(options: RegistryClientOptions): RegistryClient {
    const url = options.url ?? ACP_REGISTRY_URL;
    const fetchImpl: FetchLike = options.fetch ?? ((target, init) => fetch(target, init));
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const now = options.now ?? Date.now;

    const cached = (): RegistrySnapshot | null => {
        try {
            const raw = JSON.parse(fs.readFileSync(options.cacheFile, 'utf8')) as { fetchedAt?: unknown; document?: unknown };
            if (typeof raw.fetchedAt !== 'number') return null;
            return { index: parseRegistryIndex(raw.document), fetchedAt: raw.fetchedAt };
        } catch {
            return null;
        }
    };

    const refresh = async (): Promise<RegistrySnapshot> => {
        try {
            const document = await fetchRegistryDocument(url, fetchImpl, timeoutMs);
            const index = parseRegistryIndex(document);
            const fetchedAt = now();
            writeFileAtomic(options.cacheFile, JSON.stringify({ fetchedAt, document }));
            return { index, fetchedAt };
        } catch (error) {
            const previous = cached();
            if (!previous) throw error;
            return { ...previous, fetchError: (error as Error).message };
        }
    };

    return {
        cached,
        refresh,
        async load(maxAgeMs) {
            const previous = cached();
            if (previous && now() - previous.fetchedAt < maxAgeMs) return previous;
            return refresh();
        },
    };
}

/** Whether a registry agent can be listed: not built in, and its runtime id is not the allow token. */
export function isListedRegistryId(id: string): boolean {
    return !BUILT_IN_REGISTRY_IDS.has(id) && registryIdOfRuntime(registryRuntimeId(id)) === id;
}

/** The agents a user can see: built-ins left out, each with whether it installs on `platform`. */
export function registryListings(index: RegistryIndex, platform: RegistryPlatform | null): RegistryListing[] {
    return index.agents
        .filter((agent) => isListedRegistryId(agent.id))
        .map((agent) => ({ agent, installability: installabilityFor(agent, platform) }));
}
