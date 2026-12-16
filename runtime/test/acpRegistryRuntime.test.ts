import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createDefaultHost } from '../src';
import {
    ACP_AUTH_REQUIRED, ACP_REGISTRY_ALLOW_TOKEN, UPDATE_CHECK_INTERVAL_MS, checkForUpdates, confirmationReason, createAcpRegistryRuntime,
    installabilityFor, parseRegistryIndex, registryAgentFlavor, registryCapabilities, registryDescriptorOverride, registryIdOfRuntime,
    registryRuntimeId, updateCheckDue, type AcpAgentReceipt, type InstallPlan,
} from '../src/adapters/acpRegistry/index';
import { binaryTarget, registryEntry, tempDir } from './helpers/acpRegistryFixtures';

function receipt(overrides: Partial<AcpAgentReceipt> = {}): AcpAgentReceipt {
    return {
        receiptVersion: 1, id: 'goose', name: 'goose', version: '1.0.0', kind: 'binary',
        source: 'https://github.com/block/goose/releases/download/v1.0.0/goose.tar.bz2', sha256: 'a'.repeat(64),
        command: 'goose', args: ['acp'], env: {}, installedAt: 1, confirmedHost: 'github.com', confirmedKind: 'binary',
        initialize: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] },
        ...overrides,
    };
}

function index(distribution: Record<string, unknown>, version = '2.0.0') {
    return parseRegistryIndex({ version: '1.0.0', agents: [registryEntry('goose', distribution, { version })] });
}

const githubBuild = (version: string) => ({ 'linux-x86_64': binaryTarget(`https://github.com/block/goose/releases/download/v${version}/goose.tar.bz2`, Buffer.from(version)) });

function planOf(distribution: Record<string, unknown>, version = '2.0.0'): InstallPlan {
    const result = installabilityFor(index(distribution, version).agents[0], 'linux-x86_64');
    assert.ok(result.installable);
    return result.plan;
}

describe('confirmation', () => {
    test('a first install always asks', () => {
        assert.equal(confirmationReason(null, planOf({ binary: githubBuild('2.0.0') })), 'first_install');
    });

    test('an update from the same host and kind does not ask again', () => {
        assert.equal(confirmationReason(receipt(), planOf({ binary: githubBuild('2.0.0') })), null);
    });

    test('an update from another download host asks again', () => {
        assert.equal(confirmationReason(receipt(), planOf({ binary: { 'linux-x86_64': binaryTarget('https://cdn.goose.example/goose.tar.gz', Buffer.from('x')) } })), 'host_changed');
    });

    test('an update as another distribution kind asks again', () => {
        assert.equal(confirmationReason(receipt(), planOf({ npx: { package: 'goose@2.0.0' } })), 'kind_changed');
    });
});

describe('update check', () => {
    test('flags a newer registry version that installs here, with whether it needs a new confirmation; installs nothing', () => {
        const states = checkForUpdates([
            receipt(),
            receipt({ id: 'gone' }),
        ], parseRegistryIndex({ version: '1.0.0', agents: [registryEntry('goose', { binary: githubBuild('2.0.0') }, { version: '2.0.0' })] }), 'linux-x86_64');
        assert.deepEqual(Object.fromEntries(states), {
            goose: { updateAvailable: true, latestVersion: '2.0.0' },
            gone: { updateAvailable: false },
        });
    });

    test('the same version, or a new one that does not install here, is not an update', () => {
        assert.deepEqual(checkForUpdates([receipt()], index({ binary: githubBuild('1.0.0') }, '1.0.0'), 'linux-x86_64').get('goose'),
            { updateAvailable: false, latestVersion: '1.0.0' });
        assert.deepEqual(checkForUpdates([receipt()], index({ binary: { 'linux-x86_64': binaryTarget('https://github.com/x.tar.gz', null) } }), 'linux-x86_64').get('goose'),
            { updateAvailable: false, latestVersion: '2.0.0' });
    });

    test('an update that changes the kind carries the reconfirmation', () => {
        assert.deepEqual(checkForUpdates([receipt()], index({ npx: { package: 'goose@2.0.0' } }), 'linux-x86_64').get('goose'),
            { updateAvailable: true, latestVersion: '2.0.0', reconfirm: 'kind_changed' });
    });

    test('runs at most once a day', () => {
        assert.equal(updateCheckDue(null, 0), true);
        assert.equal(updateCheckDue(1_000, 1_000 + UPDATE_CHECK_INTERVAL_MS - 1), false);
        assert.equal(updateCheckDue(1_000, 1_000 + UPDATE_CHECK_INTERVAL_MS), true);
    });
});

describe('runtime ids', () => {
    test('acp-<registryId>, and the allow token is not one', () => {
        assert.equal(registryRuntimeId('goose'), 'acp-goose');
        assert.equal(registryIdOfRuntime('acp-goose'), 'goose');
        assert.equal(registryIdOfRuntime(ACP_REGISTRY_ALLOW_TOKEN), null);
        assert.equal(registryIdOfRuntime('kiro'), null);
        assert.equal(registryIdOfRuntime('acp-../x'), null);
    });
});

describe('registry runtime', () => {
    const declared = receipt({
        name: 'Goose',
        initialize: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: true } },
            authMethods: [{ id: 'oauth', name: 'Goose Login' }],
        },
    });

    test('takes what initialize declares: loadSession, image prompts, HTTP MCP', () => {
        assert.equal(registryDescriptorOverride(declared).harness?.nativeResume?.availability, 'native');
        assert.equal(registryDescriptorOverride(receipt()).harness?.nativeResume?.availability, 'invisible');
        assert.deepEqual(
            [registryCapabilities(declared).nativeResume, registryCapabilities(declared).saveContext, registryCapabilities(declared).spawnBranches],
            [true, true, true]);
        assert.deepEqual(
            [registryCapabilities(receipt()).nativeResume, registryCapabilities(receipt()).saveContext, registryCapabilities(receipt()).spawnBranches],
            [false, false, false]);
        const state = { signedOut: false };
        assert.equal(registryAgentFlavor(declared, state).promptImages, 'always');
        assert.equal(registryAgentFlavor(receipt(), state).promptImages, 'resourceLink');
        assert.equal(registryDescriptorOverride(declared).run, null, 'no Agent Runs');
    });

    test('reads sign-in from the ACP auth_required code, not from text', () => {
        const state = { signedOut: false };
        const flavor = registryAgentFlavor(declared, state);
        assert.equal(flavor.signIn?.matches('Authentication required'), false);
        assert.equal(flavor.signIn?.matches({ code: -32603, message: 'auth required' }), false);
        assert.equal(state.signedOut, false);
        assert.equal(flavor.signIn?.matches({ code: ACP_AUTH_REQUIRED, message: 'whatever' }), true);
        assert.equal(state.signedOut, true);
        assert.match(flavor.signIn!.message, /Goose is not signed in\. Sign in with Goose Login/);
        flavor.sessionMetadata?.({} as never, {} as never);
        assert.equal(state.signedOut, false, 'cleared when the next session opens');
    });

    test('names tool requests by ACP tool kind, and none by Kiro metadata', () => {
        const tools = registryAgentFlavor(declared, { signedOut: false }).tools!;
        assert.equal(tools.name?.({ kind: 'execute' }), 'bash');
        assert.equal(tools.name?.({ kind: 'other' }), undefined);
        assert.equal(tools.name?.({ _meta: { kiro: { toolId: 'run_command' } } }), undefined);
        assert.equal(tools.mcpName?.('@michi/save_artifact'), undefined);
    });

    test('is acp-<id>, user-installed, YOLO as Trust, and unavailable once its files are gone', (t) => {
        const root = tempDir(t);
        const dir = path.join(root, 'goose', '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'goose'), '#!/bin/sh\n', { mode: 0o755 });
        const runtime = createAcpRegistryRuntime({
            root, receipt: declared, nodeBin: process.execPath, spawnEnv: () => ({ PATH: '/usr/bin' }),
            host: createDefaultHost({ dataDir: root, logLevel: 'silent' }),
            bridge: { spawnBranches: async () => [] } as never,
        });
        assert.equal(runtime.id, 'acp-goose');
        assert.equal(runtime.label, 'Goose');
        assert.equal(runtime.fullAccess, false);
        assert.equal(runtime.userInstalled, true);
        assert.equal(runtime.standardAcp, true);
        assert.equal(runtime.approveForMe, false);
        assert.equal(runtime.capabilities.nativeResume, true);
        assert.equal(runtime.descriptor.harness.permissions.availability, 'native');
        assert.equal(runtime.descriptor.topology.cancel, 'native-ack');
        assert.deepEqual(runtime.checkAvailability(), { available: true });
        fs.rmSync(path.join(root, 'goose'), { recursive: true });
        assert.equal(runtime.checkAvailability().available, false);
    });
});
