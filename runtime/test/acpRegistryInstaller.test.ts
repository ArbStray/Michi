import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import {
    InstallError, confirmationFor, installAgent, installabilityFor, listReceipts, parseRegistryIndex, readReceipt,
    receiptCommandLine, removeAgent, sweepAgentsRoot, type InstallPlan, type InstallerOptions, type RegistryAgent,
} from '../src/adapters/acpRegistry/index';
import { binaryTarget, fakeAgentScript, fetchStub, listTree, registryEntry, sha256, tar, tarGz, tempDir, zip, type TarEntry } from './helpers/acpRegistryFixtures';

const PLATFORM = 'linux-x86_64' as const;
const BASE = 'https://downloads.example.test/agent/v1.2.3';

function agentFor(distribution: Record<string, unknown>, version = '1.2.3', id = 'fake'): RegistryAgent {
    const parsed = parseRegistryIndex({ version: '1.0.0', agents: [registryEntry(id, distribution, { version, name: 'Fake Agent' })] });
    assert.deepEqual(parsed.skipped, []);
    return parsed.agents[0];
}

function planOf(agent: RegistryAgent): InstallPlan {
    const result = installabilityFor(agent, PLATFORM);
    assert.ok(result.installable, `installable: ${JSON.stringify(result)}`);
    return result.plan;
}

interface Setup {
    root: string;
    outside: string;
    options: (routes: Record<string, Buffer | string | { status: number }>, extra?: Partial<InstallerOptions>) => InstallerOptions;
}

function setup(t: TestContext): Setup {
    const base = tempDir(t);
    const root = path.join(base, 'data', 'acp-agents');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outside);
    return {
        root, outside,
        options: (routes, extra = {}) => ({
            root, nodeBin: process.execPath, fetch: fetchStub(routes).fetch,
            spawnEnv: () => ({ PATH: process.env.PATH ?? '' }), probeTimeoutMs: 10_000, now: () => 42, ...extra,
        }),
    };
}

/** Installs a binary agent whose archive is `archive`, as `name` under BASE. */
async function installArchive(s: Setup, name: string, archive: Buffer, cmd = './agent', checksumOf: Buffer = archive) {
    const url = `${BASE}/${name}`;
    const agent = agentFor({ binary: { [PLATFORM]: binaryTarget(url, checksumOf, cmd) } });
    const plan = planOf(agent);
    return installAgent(agent, plan, confirmationFor(plan), s.options({ [url]: archive }));
}

/** Nothing installed: no receipt, no agent directory, an empty staging area. */
function assertNothingInstalled(s: Setup, id = 'fake'): void {
    assert.equal(readReceipt(s.root, id), null, 'no receipt');
    assert.deepEqual(listTree(s.root).filter((entry) => !entry.startsWith('.staging')), [], 'no agent files');
    assert.deepEqual(listTree(path.join(s.root, '.staging')), [], 'staging cleaned');
    assert.deepEqual(listTree(s.outside), [], 'nothing written outside');
}

const agentEntries = (extra: TarEntry[] = []): TarEntry[] => [
    { name: 'agent', data: fakeAgentScript(), mode: 0o755 },
    { name: 'lib/', type: '5' },
    { name: 'lib/data.txt', data: 'data' },
    ...extra,
];

describe('binary install', () => {
    test('downloads, checks the sha256, extracts, starts initialize and writes the receipt last', async (t) => {
        const s = setup(t);
        const archive = tarGz(agentEntries([{ name: 'bin/agent', type: '2', linkName: '../agent' }]));
        const phases: string[] = [];
        const url = `${BASE}/agent.tar.gz`;
        const agent = agentFor({ binary: { [PLATFORM]: binaryTarget(url, archive) } });
        const plan = planOf(agent);
        const receipt = await installAgent(agent, plan, confirmationFor(plan), s.options({ [url]: archive }), (progress) => {
            if (phases.at(-1) !== progress.phase) phases.push(progress.phase);
        });
        assert.deepEqual(phases, ['downloading', 'verifying', 'starting']);
        assert.deepEqual({ ...receipt, initialize: undefined }, {
            receiptVersion: 1, id: 'fake', name: 'Fake Agent', version: '1.2.3', kind: 'binary', source: url, sha256: sha256(archive),
            command: 'agent', args: ['acp'], env: {}, installedAt: 42, confirmedHost: 'downloads.example.test', confirmedKind: 'binary',
            initialize: undefined,
        });
        assert.deepEqual(receipt.initialize.authMethods, [{ id: 'oauth', name: 'Fake Login', description: 'Sign in with Fake' }]);
        assert.equal(receipt.initialize.agentCapabilities.loadSession, true);
        assert.deepEqual(readReceipt(s.root, 'fake'), receipt);
        assert.deepEqual(listTree(path.join(s.root, 'fake')), ['1.2.3', '1.2.3/agent', '1.2.3/bin', '1.2.3/bin/agent', '1.2.3/lib', '1.2.3/lib/data.txt', 'receipt.json']);
        assert.equal(fs.readlinkSync(path.join(s.root, 'fake', '1.2.3', 'bin', 'agent')), '../agent');
        assert.deepEqual(receiptCommandLine(s.root, receipt, process.execPath), { bin: path.join(s.root, 'fake', '1.2.3', 'agent'), args: ['acp'] });
    });

    test('a sha256 mismatch installs nothing', async (t) => {
        const s = setup(t);
        const archive = tarGz(agentEntries());
        await assert.rejects(installArchive(s, 'agent.tar.gz', archive, './agent', Buffer.from('another file')),
            (error: unknown) => error instanceof InstallError && error.reason === 'sha256_mismatch');
        assertNothingInstalled(s);
    });

    test('a failed download installs nothing', async (t) => {
        const s = setup(t);
        const url = `${BASE}/agent.tar.gz`;
        const agent = agentFor({ binary: { [PLATFORM]: binaryTarget(url, Buffer.from('x')) } });
        const plan = planOf(agent);
        await assert.rejects(installAgent(agent, plan, confirmationFor(plan), s.options({ [url]: { status: 500 } })),
            (error: unknown) => error instanceof InstallError && error.reason === 'download_failed');
        assertNothingInstalled(s);
    });

    test('a raw executable download installs as the command', async (t) => {
        const s = setup(t);
        const script = Buffer.from(fakeAgentScript());
        const receipt = await installArchive(s, 'agent-linux-x64?download=1', script, 'fake-agent');
        assert.equal(receipt.command, 'fake-agent');
        assert.equal(fs.statSync(path.join(s.root, 'fake', '1.2.3', 'fake-agent')).mode & 0o111, 0o111);
    });

    test('a zip installs with its modes and an inside symlink', async (t) => {
        const s = setup(t);
        const archive = zip([
            { name: 'dist/', mode: 0o040755 },
            { name: 'dist/agent', data: fakeAgentScript(), mode: 0o100755 },
            { name: 'agent', data: 'dist/agent', mode: 0o120777 },
        ]);
        const receipt = await installArchive(s, 'agent.zip', archive);
        assert.equal(receipt.command, 'agent');
        assert.equal(fs.readlinkSync(path.join(s.root, 'fake', '1.2.3', 'agent')), 'dist/agent');
    });
});

describe('archive entries that leave the target are rejected', () => {
    const rejected = (error: unknown) => error instanceof InstallError && error.reason === 'extract_rejected';
    const cases: Record<string, TarEntry[]> = {
        'a .. path': [{ name: '../outside/evil', data: 'x' }],
        'a nested .. path': [{ name: 'lib/../../outside/evil', data: 'x' }],
        'an absolute path': [{ name: '/tmp/michi-acp-evil', data: 'x' }],
        'a symlink pointing outside': [{ name: 'escape', type: '2', linkName: '../../outside' }],
        'an absolute symlink': [{ name: 'escape', type: '2', linkName: '/etc' }],
        'a hard link to a file outside': [{ name: 'hard', type: '1', linkName: '../outside/secret' }],
        'a hard link to an absolute path': [{ name: 'hard', type: '1', linkName: '/etc/passwd' }],
        'a file written through a symlinked directory': [{ name: 'sub', type: '2', linkName: 'lib' }, { name: 'sub/evil', data: 'x' }],
        'a device entry': [{ name: 'dev', type: '3' }],
        'a long pax path with ..': [{ name: `${'deep/'.repeat(25)}../../../../../../../../../../../../../../../../../../../../../../../../../../outside/evil`, data: 'x' }],
    };
    for (const [name, extra] of Object.entries(cases)) {
        test(`tar: ${name}`, async (t) => {
            const s = setup(t);
            await assert.rejects(installArchive(s, 'agent.tar.gz', tarGz(agentEntries(extra))), rejected);
            assertNothingInstalled(s);
            assert.equal(fs.existsSync('/tmp/michi-acp-evil'), false);
        });
    }

    test('zip: a .. path', async (t) => {
        const s = setup(t);
        await assert.rejects(installArchive(s, 'agent.zip', zip([{ name: '../outside/evil', data: 'x' }])), rejected);
        assertNothingInstalled(s);
    });

    test('zip: a symlink pointing outside', async (t) => {
        const s = setup(t);
        await assert.rejects(installArchive(s, 'agent.zip', zip([
            { name: 'agent', data: fakeAgentScript(), mode: 0o100755 },
            { name: 'escape', data: '../../outside', mode: 0o120777 },
        ])), rejected);
        assertNothingInstalled(s);
    });

    test('a command that is not in the archive', async (t) => {
        const s = setup(t);
        await assert.rejects(installArchive(s, 'agent.tar.gz', tarGz(agentEntries()), './missing'), rejected);
        assertNothingInstalled(s);
    });

    test('an archive format Michi does not extract', async (t) => {
        const s = setup(t);
        await assert.rejects(installArchive(s, 'agent.tar.xz', tar(agentEntries())), rejected);
        assertNothingInstalled(s);
    });
});

describe('an interrupted install leaves no receipt', () => {
    test('an agent that fails initialize is not installed', async (t) => {
        const s = setup(t);
        const archive = tarGz([{ name: 'agent', data: `#!${process.execPath}\nprocess.exit(3)\n`, mode: 0o755 }]);
        await assert.rejects(installArchive(s, 'agent.tar.gz', archive),
            (error: unknown) => error instanceof InstallError && error.reason === 'initialize_failed');
        assertNothingInstalled(s);
    });

    test('an agent that answers initialize with another protocol is not installed', async (t) => {
        const s = setup(t);
        const archive = tarGz([{ name: 'agent', data: fakeAgentScript({ protocolVersion: 2 }), mode: 0o755 }]);
        await assert.rejects(installArchive(s, 'agent.tar.gz', archive),
            (error: unknown) => error instanceof InstallError && error.reason === 'initialize_failed');
        assertNothingInstalled(s);
    });

    test('what a crash left (staging, a version dir with no receipt) is swept at start', (t) => {
        const s = setup(t);
        fs.mkdirSync(path.join(s.root, '.staging', 'fake-abc', 'root'), { recursive: true });
        fs.mkdirSync(path.join(s.root, 'fake', '1.2.3'), { recursive: true });
        fs.writeFileSync(path.join(s.root, 'fake', '1.2.3', 'agent'), 'x');
        fs.writeFileSync(path.join(s.root, 'fake', 'receipt.json.1.tmp'), '{');
        assert.deepEqual(listReceipts(s.root), []);
        sweepAgentsRoot(s.root);
        assert.deepEqual(listTree(s.root), []);
    });

    test('a failed update keeps the installed version and its receipt', async (t) => {
        const s = setup(t);
        const installed = await installArchive(s, 'agent.tar.gz', tarGz(agentEntries()));
        const url = `${BASE}/agent-2.tar.gz`;
        const broken = tarGz([{ name: 'agent', data: `#!${process.execPath}\nprocess.exit(3)\n`, mode: 0o755 }]);
        const next = agentFor({ binary: { [PLATFORM]: binaryTarget(url, broken) } }, '2.0.0');
        const plan = planOf(next);
        await assert.rejects(installAgent(next, plan, confirmationFor(plan), s.options({ [url]: broken })),
            (error: unknown) => error instanceof InstallError && error.reason === 'initialize_failed');
        assert.deepEqual(readReceipt(s.root, 'fake'), installed);
        assert.deepEqual(fs.readdirSync(path.join(s.root, 'fake')).sort(), ['1.2.3', 'receipt.json']);
    });

    test('an update keeps the old version for a running process until the next start sweeps it', async (t) => {
        const s = setup(t);
        await installArchive(s, 'agent.tar.gz', tarGz(agentEntries()));
        const url = `${BASE}/agent-2.tar.gz`;
        const archive = tarGz(agentEntries());
        const next = agentFor({ binary: { [PLATFORM]: binaryTarget(url, archive) } }, '2.0.0');
        const plan = planOf(next);
        const updated = await installAgent(next, plan, confirmationFor(plan), s.options({ [url]: archive }));
        assert.equal(readReceipt(s.root, 'fake')?.version, '2.0.0');
        assert.equal(updated.version, '2.0.0');
        assert.deepEqual(fs.readdirSync(path.join(s.root, 'fake')).sort(), ['1.2.3', '2.0.0', 'receipt.json']);
        sweepAgentsRoot(s.root);
        assert.deepEqual(fs.readdirSync(path.join(s.root, 'fake')).sort(), ['2.0.0', 'receipt.json']);
    });

    test('remove deletes the directory and the receipt', async (t) => {
        const s = setup(t);
        await installArchive(s, 'agent.tar.gz', tarGz(agentEntries()));
        assert.equal(removeAgent(s.root, 'fake'), true);
        assert.equal(readReceipt(s.root, 'fake'), null);
        assert.equal(fs.existsSync(path.join(s.root, 'fake')), false);
        assert.equal(removeAgent(s.root, 'fake'), false);
    });
});

describe('npx install', () => {
    /** An `npm` that records its argv and installs a package with a bin, as npm 10 lays it out. */
    function fakeNpm(dir: string, resolved = '1.2.3'): { bin: string; argv: string } {
        const argv = path.join(dir, 'npm-argv.json');
        const bin = path.join(dir, 'npm');
        const agent = fakeAgentScript().split('\n').slice(1).join('\n');
        fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argv)}, JSON.stringify(args));
const prefix = args[args.indexOf('--prefix') + 1];
const spec = args.at(-1); const name = spec.slice(0, spec.lastIndexOf('@'));
const pkg = path.join(prefix, 'node_modules', name);
fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version: ${JSON.stringify(resolved)}, bin: { 'fake-agent': 'bin/agent.js' } }));
fs.writeFileSync(path.join(pkg, 'bin', 'agent.js'), ${JSON.stringify(agent)});
fs.writeFileSync(path.join(prefix, 'node_modules', '.package-lock.json'), JSON.stringify({
  lockfileVersion: 3, packages: { ['node_modules/' + name]: { version: ${JSON.stringify(resolved)}, integrity: 'sha512-fake' } },
}));
`, { mode: 0o755 });
        return { bin, argv };
    }

    test('installs once with npm pinned to the exact version, records the lockfile, and launches the bin with Node, not npx', async (t) => {
        const s = setup(t);
        const npm = fakeNpm(tempDir(t));
        const agent = agentFor({ npx: { package: 'fake-agent@1.2.3', args: ['--acp'] } });
        const plan = planOf(agent);
        const receipt = await installAgent(agent, plan, confirmationFor(plan), s.options({}, { npmBin: npm.bin }));
        const argv = JSON.parse(fs.readFileSync(npm.argv, 'utf8')) as string[];
        assert.deepEqual([...argv.slice(0, 2), ...argv.slice(3)], ['install', '--prefix', '--no-save', '--no-audit', '--no-fund', 'fake-agent@1.2.3']);
        assert.match(argv[2], /acp-agents[\\/]\.staging[\\/]fake-/, 'npm installs into the staging dir, renamed into place after');
        assert.deepEqual({ ...receipt, initialize: undefined }, {
            receiptVersion: 1, id: 'fake', name: 'Fake Agent', version: '1.2.3', kind: 'npx', source: 'fake-agent@1.2.3',
            resolvedVersion: '1.2.3', integrity: 'sha512-fake', command: path.join('node_modules', 'fake-agent', 'bin', 'agent.js'),
            args: ['--acp'], env: {}, installedAt: 42, confirmedHost: 'registry.npmjs.org', confirmedKind: 'npx', initialize: undefined,
        });
        const line = receiptCommandLine(s.root, receipt, process.execPath);
        assert.deepEqual(line, { bin: process.execPath, args: [path.join(s.root, 'fake', '1.2.3', 'node_modules', 'fake-agent', 'bin', 'agent.js'), '--acp'] });
        assert.ok(![line.bin, ...line.args].some((part) => /\bnpx\b/.test(part)), 'no npx at launch');
    });

    test('npm resolving another version installs nothing', async (t) => {
        const s = setup(t);
        const npm = fakeNpm(tempDir(t), '1.2.4');
        const agent = agentFor({ npx: { package: 'fake-agent@1.2.3' } });
        const plan = planOf(agent);
        await assert.rejects(installAgent(agent, plan, confirmationFor(plan), s.options({}, { npmBin: npm.bin })),
            (error: unknown) => error instanceof InstallError && error.reason === 'download_failed');
        assertNothingInstalled(s);
    });

    test('npm failing installs nothing', async (t) => {
        const s = setup(t);
        const dir = tempDir(t);
        const npm = path.join(dir, 'npm');
        fs.writeFileSync(npm, `#!${process.execPath}\nprocess.stderr.write('E404'); process.exit(1)\n`, { mode: 0o755 });
        const agent = agentFor({ npx: { package: 'fake-agent@1.2.3' } });
        const plan = planOf(agent);
        await assert.rejects(installAgent(agent, plan, confirmationFor(plan), s.options({}, { npmBin: npm })),
            (error: unknown) => error instanceof InstallError && error.reason === 'download_failed' && /E404/.test(error.message));
        assertNothingInstalled(s);
    });
});
