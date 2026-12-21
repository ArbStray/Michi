/**
 * pi.dev's model catalog: the overlay pi-coding-agent layers over every
 * built-in provider (`withRemoteCatalog` in its remote-catalog-provider.js),
 * so a model published after the installed pi-ai version is still listed.
 *
 * Unlike a provider's own `/models`, each row is a complete pi-ai descriptor
 * (API family, base URL, compat flags, limits, cost), so a listed model needs
 * no template. Rows only ever add ids the static catalog lacks. Caching,
 * single-flight, the failure back-off and MICHI_MODEL_DISCOVERY=0 come from
 * `discoverCatalog`; only the provider id leaves the machine.
 */
import { cachedCatalog, discoverCatalog } from "./providerModelDiscovery";

const PI_CATALOG_BASE_URL = "https://pi.dev";

export type PiCatalogModel = Record<string, unknown> & { id: string; provider: string; api: string; baseUrl: string };

const catalogKey = (provider: string) => `pi.dev:${provider}`;

export function piCatalogUrl(provider: string): string {
    return `${PI_CATALOG_BASE_URL}/api/models/providers/${encodeURIComponent(provider)}?types=chat`;
}

/** The body is an array, `{ models }` or an id-keyed object, as pi accepts it. */
function parseCatalog(provider: string, body: unknown): PiCatalogModel[] {
    const rows = Array.isArray(body)
        ? body
        : Array.isArray((body as any)?.models)
            ? (body as any).models
            : body && typeof body === "object" ? Object.values(body) : [];
    return rows
        .filter((row: any) => row && typeof row === "object"
            && typeof row.id === "string" && row.id
            && typeof row.api === "string" && typeof row.baseUrl === "string"
            && (row.type === undefined || row.type === "chat"))
        .map((row: any) => ({ ...row, provider }));
}

async function fetchCatalog(provider: string, signal: AbortSignal): Promise<PiCatalogModel[] | null> {
    const res = await fetch(piCatalogUrl(provider), { headers: { accept: "application/json" }, signal });
    if (!res.ok) {
        if (res.status !== 404) console.warn(`[piRemoteCatalog] ${provider} catalog returned ${res.status}`);
        return null;
    }
    const models = parseCatalog(provider, await res.json());
    return models.length > 0 ? models : null;
}

/** pi.dev's rows for a pi-ai provider id, or null when it has none or is unreachable. */
export function discoverPiCatalog(provider: string): Promise<PiCatalogModel[] | null> {
    return discoverCatalog(catalogKey(provider), (signal) => fetchCatalog(provider, signal));
}

/** Last good pi.dev rows for a provider, without touching the network. */
export function cachedPiCatalog(provider: string): PiCatalogModel[] | null {
    return cachedCatalog<PiCatalogModel>(catalogKey(provider));
}
