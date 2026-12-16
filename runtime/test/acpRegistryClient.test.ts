import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
    ACP_REGISTRY_URL, BUILT_IN_REGISTRY_IDS, REGISTRY_USER_AGENT, RegistryFormatError,
    createRegistryClient, currentRegistryPlatform, installabilityFor, parseRegistryIndex, registryListings,
} from '../src/adapters/acpRegistry/index';
import { binaryTarget, fetchStub, registryEntry, tempDir } from './helpers/acpRegistryFixtures';

const ARCHIVE = 'https://github.com/example/agent/releases/download/v1.2.3/agent-linux-x86_64.tar.gz';
const sha = 'a'.repeat(64);

function index(agents: unknown[]): Record<string, unknown> {
    return { version: '1.0.0', agents, extensions: [] };
}

describe('registry index schema', () => {
    test('reads the live v1 shape: binary by platform with archive, cmd, args and sha256; npx and uvx packages', () => {
        const parsed = parseRegistryIndex(index([
            registryEntry('goose', { binary: {
                'linux-x86_64': { archive: ARCHIVE.replace('.tar.gz', '.tar.bz2'), cmd: './goose', args: ['acp'], sha256: sha },
                'darwin-aarch64': { archive: ARCHIVE, cmd: './goose', args: ['acp'], sha256: sha },
            } }),
            registryEntry('agoragentic-acp', { npx: { package: 'agoragentic-mcp@1.2.3', args: ['--acp'] } }),
            registryEntry('minion-code', { uvx: { package: 'minion-code@1.2.3', args: ['acp'] } }),
            registryEntry('scoped', { npx: { package: '@scope/agent-acp@1.2.3', env: { AGENT_MODE: 'acp' } } }),
        ]));
        assert.deepEqual(parsed.skipped, []);
        assert.deepEqual(parsed.agents.map((agent) => agent.id), ['goose', 'agoragentic-acp', 'minion-code', 'scoped']);
        const goose = parsed.agents[0];
        assert.deepEqual(goose.distribution.binary?.['linux-x86_64'], {
            archive: ARCHIVE.replace('.tar.gz', '.tar.bz2'), cmd: './goose', args: ['acp'], env: {}, sha256: sha,
        });
        assert.equal(goose.licenseUrl, 'https://example.test/LICENSE');
        assert.deepEqual(parsed.agents[3].distribution.npx, { package: '@scope/agent-acp@1.2.3', args: [], env: { AGENT_MODE: 'acp' } });
    });

    test('rejects a document that is not an index, and a major version it does not know', () => {
        for (const document of [null, [], { agents: [] }, { version: '1.0.0' }, { version: '1.0.0', agents: {} }]) {
            assert.throws(() => parseRegistryIndex(document), RegistryFormatError);
        }
        assert.throws(() => parseRegistryIndex({ version: '2.0.0', agents: [] }), /not 1\.x/);
    });

    test('skips each entry of an unknown shape and keeps the others', () => {
        const parsed = parseRegistryIndex(index([
            registryEntry('ok', { npx: { package: 'ok@1.2.3' } }),
            registryEntry('../escape', { npx: { package: 'x@1.2.3' } }),
            registryEntry('no-dist', {}),
            registryEntry('only-unknown-kind', { docker: { image: 'x' } }),
            registryEntry('http-archive', { binary: { 'linux-x86_64': { archive: 'http://example.test/a.tar.gz', cmd: './a' } } }),
            registryEntry('abs-cmd', { binary: { 'linux-x86_64': { archive: ARCHIVE, cmd: '/bin/sh' } } }),
            registryEntry('dotdot-cmd', { binary: { 'linux-x86_64': { archive: ARCHIVE, cmd: '../../bin/sh' } } }),
            registryEntry('bad-sha', { binary: { 'linux-x86_64': { archive: ARCHIVE, cmd: './a', sha256: 'abc' } } }),
            registryEntry('bad-args', { npx: { package: 'x@1.2.3', args: [1] } }),
            registryEntry('bad-env', { npx: { package: 'x@1.2.3', env: { 'BAD NAME': 'x' } } }),
            registryEntry('no-version-pkg', { npx: { package: 'x' } }),
            registryEntry('creds-url', { binary: { 'linux-x86_64': { archive: 'https://user:pw@example.test/a.zip', cmd: './a', sha256: sha } } }),
            'not an object',
            registryEntry('ok', { npx: { package: 'ok@1.2.3' } }),
        ]));
        assert.deepEqual(parsed.agents.map((agent) => agent.id), ['ok']);
        assert.deepEqual(parsed.skipped.map((line) => line.split(':')[0]), [
            '../escape', 'no-dist', 'only-unknown-kind', 'http-archive', 'abs-cmd', 'dotdot-cmd', 'bad-sha',
            'bad-args', 'bad-env', 'no-version-pkg', 'creds-url', '#12', 'ok',
        ]);
    });

    test('ignores platforms it does not know without dropping the entry', () => {
        const parsed = parseRegistryIndex(index([registryEntry('a', { binary: {
            'freebsd-x86_64': { whatever: true }, 'linux-x86_64': { archive: ARCHIVE, cmd: './a', sha256: sha },
        } })]));
        assert.deepEqual(Object.keys(parsed.agents[0].distribution.binary ?? {}), ['linux-x86_64']);
    });
});

describe('installability', () => {
    const agent = (distribution: Record<string, unknown>, version = '1.2.3') =>
        parseRegistryIndex(index([registryEntry('a', distribution, { version })])).agents[0];

    test('a binary for this platform with a sha256 installs as binary', () => {
        const result = installabilityFor(agent({ binary: { 'linux-x86_64': binaryTarget(ARCHIVE, Buffer.from('x')) } }), 'linux-x86_64');
        assert.equal(result.installable && result.plan.kind, 'binary');
    });

    test('no_sha256: the build for this platform has no checksum', () => {
        assert.deepEqual(installabilityFor(agent({ binary: { 'linux-x86_64': binaryTarget(ARCHIVE, null) } }), 'linux-x86_64'),
            { installable: false, reason: 'no_sha256' });
    });

    test('no_build_for_platform: builds only for other platforms', () => {
        assert.deepEqual(installabilityFor(agent({ binary: { 'darwin-aarch64': binaryTarget(ARCHIVE, Buffer.from('x')) } }), 'linux-x86_64'),
            { installable: false, reason: 'no_build_for_platform' });
        assert.deepEqual(installabilityFor(agent({ binary: { 'linux-x86_64': binaryTarget(ARCHIVE, Buffer.from('x')) } }), null),
            { installable: false, reason: 'no_build_for_platform' });
    });

    test('uvx_unsupported: only a Python package', () => {
        assert.deepEqual(installabilityFor(agent({ uvx: { package: 'a@1.2.3' } }), 'linux-x86_64'), { installable: false, reason: 'uvx_unsupported' });
    });

    test('npx installs only pinned to exactly the registry version', () => {
        const pinned = installabilityFor(agent({ npx: { package: '@scope/a@1.2.3' } }), 'linux-x86_64');
        assert.deepEqual(pinned.installable && pinned.plan.kind === 'npx' ? [pinned.plan.name, pinned.plan.version] : null, ['@scope/a', '1.2.3']);
        for (const spec of ['a@^1.2.3', 'a@latest', 'a@1.2', 'a@1.2.4', 'a@1.2.x']) {
            assert.deepEqual(installabilityFor(agent({ npx: { package: spec } }), 'linux-x86_64'), { installable: false, reason: 'npx_unpinned' }, spec);
        }
    });

    test('a binary without a sha256 falls back to a pinned npx package', () => {
        const result = installabilityFor(agent({ binary: { 'linux-x86_64': binaryTarget(ARCHIVE, null) }, npx: { package: 'a@1.2.3' } }), 'linux-x86_64');
        assert.equal(result.installable && result.plan.kind, 'npx');
    });

    test('this machine maps to a registry platform', () => {
        assert.equal(currentRegistryPlatform('linux', 'x64', false), 'linux-x86_64');
        assert.equal(currentRegistryPlatform('linux', 'arm64', true), 'linux-aarch64-musl');
        assert.equal(currentRegistryPlatform('darwin', 'arm64', false), 'darwin-aarch64');
        assert.equal(currentRegistryPlatform('win32', 'x64', false), 'windows-x86_64');
        assert.equal(currentRegistryPlatform('linux', 'ia32', false), null);
        assert.equal(currentRegistryPlatform('freebsd', 'x64', false), null);
    });
});

describe('registry listings', () => {
    test('never lists the agents Michi has built in, nor an id that would be the allow token', () => {
        const parsed = parseRegistryIndex(index([...BUILT_IN_REGISTRY_IDS, 'goose', 'registry'].map((id) => registryEntry(id, { npx: { package: `${id}@1.2.3` } }))));
        assert.deepEqual(registryListings(parsed, 'linux-x86_64').map((listing) => listing.agent.id), ['goose']);
        for (const id of ['kiro', 'antigravity', 'claude-acp', 'codex-acp', 'pi-acp']) assert.ok(BUILT_IN_REGISTRY_IDS.has(id), id);
    });
});

describe('registry client', () => {
    const document = index([registryEntry('goose', { npx: { package: 'goose@1.2.3' } })]);

    test('fetches with a plain GET that carries no user data, and caches with fetchedAt', async (t) => {
        const dir = tempDir(t);
        const stub = fetchStub({ [ACP_REGISTRY_URL]: JSON.stringify(document) });
        const client = createRegistryClient({ cacheFile: path.join(dir, 'registry.json'), fetch: stub.fetch, now: () => 1_000 });
        const snapshot = await client.refresh();
        assert.equal(snapshot.fetchedAt, 1_000);
        assert.deepEqual(snapshot.index.agents.map((agent) => agent.id), ['goose']);
        assert.equal(stub.calls.length, 1);
        const { init } = stub.calls[0];
        assert.equal(init.method, 'GET');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.body, undefined);
        assert.deepEqual(init.headers, { 'User-Agent': REGISTRY_USER_AGENT, Accept: 'application/json' });
        assert.equal(REGISTRY_USER_AGENT, 'michi-acp-registry');
        assert.ok(init.signal, 'a timeout signal');
        const cached = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
        assert.equal(cached.fetchedAt, 1_000);
        assert.deepEqual(client.cached()?.index.agents.map((agent) => agent.id), ['goose']);
    });

    test('load uses a fresh cache and refetches a stale one', async (t) => {
        const dir = tempDir(t);
        let now = 0;
        const stub = fetchStub({ [ACP_REGISTRY_URL]: JSON.stringify(document) });
        const client = createRegistryClient({ cacheFile: path.join(dir, 'registry.json'), fetch: stub.fetch, now: () => now });
        await client.load(1_000);
        now = 500;
        await client.load(1_000);
        assert.equal(stub.calls.length, 1, 'fresh cache: no fetch');
        now = 1_500;
        await client.load(1_000);
        assert.equal(stub.calls.length, 2, 'stale cache: one fetch');
    });

    test('a failed fetch or a bad index falls back to the cache with the error, and throws without one', async (t) => {
        const dir = tempDir(t);
        const cacheFile = path.join(dir, 'registry.json');
        const good = fetchStub({ [ACP_REGISTRY_URL]: JSON.stringify(document) });
        await createRegistryClient({ cacheFile, fetch: good.fetch, now: () => 1 }).refresh();
        for (const route of [{ status: 503 }, 'not json', JSON.stringify({ version: '1.0.0' })]) {
            const bad = fetchStub({ [ACP_REGISTRY_URL]: route });
            const snapshot = await createRegistryClient({ cacheFile, fetch: bad.fetch, now: () => 2 }).refresh();
            assert.equal(snapshot.fetchedAt, 1);
            assert.ok(snapshot.fetchError, JSON.stringify(route));
        }
        const timeout = createRegistryClient({ cacheFile: path.join(dir, 'none.json'), fetch: async () => { throw new Error('timed out'); } });
        await assert.rejects(timeout.refresh(), /did not answer: timed out/);
        assert.equal(fs.existsSync(path.join(dir, 'none.json')), false);
    });

    test('a cache that no longer parses reads as none', (t) => {
        const dir = tempDir(t);
        fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify({ fetchedAt: 1, document: { nope: true } }));
        assert.equal(createRegistryClient({ cacheFile: path.join(dir, 'registry.json') }).cached(), null);
    });
});
