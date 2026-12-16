import { parsePackageSpec, type RegistryAgent, type RegistryBinaryTarget, type RegistryPackageDistribution, type RegistryPlatform } from './schema';

/** How an installable agent is installed on this machine. */
export type InstallPlan =
    | { readonly kind: 'binary'; readonly platform: RegistryPlatform; readonly target: RegistryBinaryTarget & { readonly sha256: string } }
    | { readonly kind: 'npx'; readonly distribution: RegistryPackageDistribution; readonly name: string; readonly version: string };

/**
 * Why an agent is listed but cannot be installed here (owner 2026-12-10):
 * - `no_sha256`: this platform's build has no checksum in the registry;
 * - `no_build_for_platform`: no build for this platform and no npx package;
 * - `uvx_unsupported`: only a Python (uvx) package, which Michi does not install;
 * - `npx_unpinned`: the npx package does not pin the registry's exact version.
 */
export type NotInstallableReason = 'no_sha256' | 'no_build_for_platform' | 'uvx_unsupported' | 'npx_unpinned';

export type Installability =
    | { readonly installable: true; readonly plan: InstallPlan }
    | { readonly installable: false; readonly reason: NotInstallableReason };

/** An exact semver version: no range, tag or wildcard. */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * A binary for this platform with a sha256 comes first; then an npx package
 * pinned to exactly the registry's version. Nothing else installs.
 */
export function installabilityFor(agent: RegistryAgent, platform: RegistryPlatform | null): Installability {
    const { binary, npx, uvx } = agent.distribution;
    const target = platform ? binary?.[platform] : undefined;
    if (target?.sha256) return { installable: true, plan: { kind: 'binary', platform: platform!, target: { ...target, sha256: target.sha256 } } };
    const spec = npx ? parsePackageSpec(npx.package) : null;
    if (npx && spec && EXACT_VERSION.test(spec.version) && spec.version === agent.version) {
        return { installable: true, plan: { kind: 'npx', distribution: npx, name: spec.name, version: spec.version } };
    }
    if (target) return { installable: false, reason: 'no_sha256' };
    if (npx) return { installable: false, reason: 'npx_unpinned' };
    if (binary && Object.keys(binary).length > 0) return { installable: false, reason: 'no_build_for_platform' };
    if (uvx) return { installable: false, reason: 'uvx_unsupported' };
    return { installable: false, reason: 'no_build_for_platform' };
}

/**
 * Where a plan downloads from, as the confirmation names it: the archive's
 * host, or the npm registry for a package.
 */
export function planHost(plan: InstallPlan): string {
    return plan.kind === 'binary' ? new URL(plan.target.archive).hostname : NPM_HOST;
}

/** npm's public registry: `npm install` resolves packages there unless the user's npm config says otherwise. */
export const NPM_HOST = 'registry.npmjs.org';

/** This process's registry platform, or null where the registry has no builds. */
export function currentRegistryPlatform(
    platform: NodeJS.Platform = process.platform,
    arch: string = process.arch,
    musl: boolean = isMuslLibc(),
): RegistryPlatform | null {
    const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
    if (!cpu) return null;
    if (platform === 'darwin') return `darwin-${cpu}`;
    if (platform === 'win32') return `windows-${cpu}`;
    if (platform === 'linux') return musl ? `linux-${cpu}-musl` : `linux-${cpu}`;
    return null;
}

/** glibc reports its runtime version in the process report; musl does not. */
function isMuslLibc(): boolean {
    if (process.platform !== 'linux') return false;
    try {
        const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
        return !header?.glibcVersionRuntime;
    } catch {
        return false;
    }
}
