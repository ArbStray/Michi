export interface AuthConfig {
    requireAuth: boolean;
}

const authConfigUrl = () => `${import.meta.env.VITE_API_URL || "/api"}/auth-config`;
let bootConfig: { url: string; startedAt: number; promise: Promise<AuthConfig> } | undefined;

/** Start the probe before React loads; only its first matching caller reuses it. */
export function prefetchAuthConfig(): Promise<AuthConfig> {
    const url = authConfigUrl();
    const promise = readAuthConfig(url);
    bootConfig = { url, startedAt: Date.now(), promise };
    return promise;
}

/** Probe the backend to decide whether to mount the sign-in UI. */
export function fetchAuthConfig(): Promise<AuthConfig> {
    const url = authConfigUrl();
    const early = bootConfig;
    if (early && early.url === url) {
        bootConfig = undefined;
        if (Date.now() - early.startedAt < 5000) return early.promise;
    }
    return readAuthConfig(url);
}

async function readAuthConfig(url: string): Promise<AuthConfig> {
    try {
        const res = await fetch(url, {
            // Phone ingress needs its paired session even for this public API
            // probe. Keep cross-origin development probes credential-free.
            credentials: "same-origin",
        });
        if (!res.ok) return { requireAuth: false };
        const body = await res.json();
        return { requireAuth: !!body.requireAuth };
    } catch {
        // Pre-auth backend (or unreachable) — render shell as before.
        return { requireAuth: false };
    }
}
