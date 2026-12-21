/**
 * Integration tests for claudeBinary.ts
 *
 * Uses node:test (Node 22+) + ts-node.
 * Run:
 *   cd runtime && node --require ts-node/register --test test/claudeBinary.test.ts
 */

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as claudeBinary from '../src/adapters/claude/claudeBinary';
import ts from 'typescript';

// ─── env save/restore helpers ────────────────────────────────────────────────

const AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'AWS_ACCESS_KEY_ID',
  'AWS_PROFILE',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GCP_PROJECT',
  'CLAUDE_CLI_BIN',
  'CLAUDE_CONFIG_DIR',
];

let savedEnv: Record<string, string | undefined> = {};

function saveEnv(): void {
  savedEnv = {};
  for (const k of AUTH_ENV_KEYS) {
    savedEnv[k] = process.env[k];
  }
}

function restoreEnv(): void {
  for (const k of AUTH_ENV_KEYS) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
}

function clearAuthEnv(): void {
  for (const k of AUTH_ENV_KEYS) {
    delete process.env[k];
  }
}

// ─── binary cache reset helper ────────────────────────────────────────────────

/** The module with findClaudeBinary's cached path cleared. */
function freshModule(): typeof claudeBinary {
  claudeBinary.resetClaudeBinaryCacheForTest();
  return claudeBinary;
}

// ─── suite ───────────────────────────────────────────────────────────────────

describe('claudeBinary', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-claude-bin-'));
    saveEnv();
    clearAuthEnv();
    mock.restoreAll(); // reset any stubs from previous test
  });

  afterEach(() => {
    restoreEnv();
    mock.restoreAll();
    // Clean up tmp dir
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── Case 2: throws ClaudeBinaryNotFoundError when nothing exists ─────────────

  test('findClaudeBinary throws ClaudeBinaryNotFoundError when CLAUDE_CLI_BIN points to nonexistent file and PATH has no claude', () => {
    process.env.CLAUDE_CLI_BIN = '/nonexistent/path/to/claude-does-not-exist-abc123';
    // Override PATH to an empty dir so PATH lookup cannot find a real claude
    const emptyBinDir = path.join(tmpDir, 'emptybin');
    fs.mkdirSync(emptyBinDir);
    const origPath = process.env.PATH;
    process.env.PATH = emptyBinDir;

    // Also mock fs.existsSync to return false for ALL paths so the standard-paths
    // fallback (including ~/.toolbox/bin/claude which exists on this machine) is blocked.
    const origExistsSync = fs.existsSync;
    (fs as typeof fs & { existsSync: typeof fs.existsSync }).existsSync = (_p: fs.PathLike) => false;

    try {
      const { findClaudeBinary, ClaudeBinaryNotFoundError } = freshModule();
      assert.throws(
        () => findClaudeBinary(process.env.CLAUDE_CLI_BIN),
        (err: unknown) => {
          assert.ok(err instanceof ClaudeBinaryNotFoundError, `expected ClaudeBinaryNotFoundError, got ${err}`);
          return true;
        },
      );
    } finally {
      process.env.PATH = origPath;
      fs.existsSync = origExistsSync;
    }
  });

  // ── The found path is cached until the reset export clears it ───────────────

  test('findClaudeBinary caches the found path until resetClaudeBinaryCacheForTest', () => {
    const first = path.join(tmpDir, 'claude-first');
    const second = path.join(tmpDir, 'claude-second');
    for (const bin of [first, second]) fs.writeFileSync(bin, '#!/bin/sh\necho ok', { mode: 0o755 });

    const { findClaudeBinary, resetClaudeBinaryCacheForTest } = freshModule();
    assert.equal(findClaudeBinary(first), first);
    assert.equal(findClaudeBinary(second), first);
    resetClaudeBinaryCacheForTest();
    assert.equal(findClaudeBinary(second), second);
  });

  // ── A cached path whose file is gone is looked up again ─────────────────────

  test('findClaudeBinary looks again once the cached claude is moved or removed', { skip: process.platform === 'win32' }, () => {
    const oldDir = path.join(tmpDir, 'old');
    const newDir = path.join(tmpDir, 'new');
    for (const dir of [oldDir, newDir]) {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
    }
    const origPath = process.env.PATH;
    process.env.PATH = `${oldDir}${path.delimiter}${newDir}`;
    try {
      const { findClaudeBinary } = freshModule();
      assert.equal(findClaudeBinary(), path.join(oldDir, 'claude'));
      fs.rmSync(path.join(oldDir, 'claude'));
      assert.equal(findClaudeBinary(), path.join(newDir, 'claude'));
    } finally {
      process.env.PATH = origPath;
    }
  });

  // ── A claude that exists but cannot run does not shadow a working one ──────

  test('findClaudeBinary skips a claude on PATH whose --version fails', { skip: process.platform === 'win32' }, () => {
    const staleDir = path.join(tmpDir, 'stale');
    const workingDir = path.join(tmpDir, 'working');
    for (const dir of [staleDir, workingDir]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(staleDir, 'claude'), '#!/bin/sh\necho "toolbox: Unable to run claude" >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(workingDir, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
    const origPath = process.env.PATH;
    process.env.PATH = `${staleDir}${path.delimiter}${workingDir}`;
    try {
      assert.equal(freshModule().findClaudeBinary(), path.join(workingDir, 'claude'));
    } finally {
      process.env.PATH = origPath;
    }
  });

  test('Bedrock can resolve credentials outside the process environment', () => {
    assert.doesNotThrow(() => claudeBinary.preflightClaudeAuth(tmpDir, { CLAUDE_CODE_USE_BEDROCK: '1' }));
  });

  // ── Case 6: preflightClaudeAuth accepts Bedrock with AWS_PROFILE ─────────────

  test('preflightClaudeAuth accepts Bedrock when AWS_PROFILE is set', () => {
    process.env.CLAUDE_CODE_USE_BEDROCK = '1';
    process.env.AWS_PROFILE = 'my-profile';
    const { preflightClaudeAuth } = freshModule();
    assert.doesNotThrow(() => preflightClaudeAuth(undefined, process.env));
  });

  // ── Case 8: preflightClaudeAuth throws for Vertex without GCP creds ──────────

  test('preflightClaudeAuth throws ClaudeAuthMissingError for Vertex without GCP creds', () => {
    process.env.CLAUDE_CODE_USE_VERTEX = '1';
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.GCP_PROJECT;

    const { preflightClaudeAuth, ClaudeAuthMissingError } = freshModule();
    assert.throws(
      () => preflightClaudeAuth(undefined, process.env),
      (err: unknown) => {
        assert.ok(err instanceof ClaudeAuthMissingError, `expected ClaudeAuthMissingError, got ${err}`);
        return true;
      },
    );
  });

  // ── Config-dir override: preflight must check the SAME dir the child uses ────

  test('preflightClaudeAuth accepts OAuth creds in an explicit configDir', () => {
    const altDir = path.join(tmpDir, 'claude-alt');
    fs.mkdirSync(altDir);
    fs.writeFileSync(path.join(altDir, 'settings.json'), '{}');

    const { preflightClaudeAuth } = freshModule();
    assert.doesNotThrow(() => preflightClaudeAuth(altDir, process.env));
  });
});

describe('Claude config directory', () => {
  const home = path.join(os.homedir(), '.claude');

  test('the profile wins, then CLAUDE_CONFIG_DIR, then ~/.claude; an empty value counts as unset', () => {
    assert.equal(claudeBinary.claudeConfigRoot('/profile', { CLAUDE_CONFIG_DIR: '/env' }), '/profile');
    assert.equal(claudeBinary.claudeConfigRoot(undefined, { CLAUDE_CONFIG_DIR: '/env' }), '/env');
    assert.equal(claudeBinary.claudeConfigRoot('', { CLAUDE_CONFIG_DIR: '/env' }), '/env');
    assert.equal(claudeBinary.claudeConfigRoot(undefined, {}), home);
    assert.equal(claudeBinary.claudeConfigRoot(undefined, { CLAUDE_CONFIG_DIR: '' }), home);
    assert.equal(claudeBinary.claudeConfigRoot('', { CLAUDE_CONFIG_DIR: '' }), home);
  });

  test("a child's environment names the same directory, and never an empty one", () => {
    const off = { CC_NO_RECOMMENDATIONS: '1' };
    assert.deepEqual(claudeBinary.claudeChildEnv({ A: '1', CLAUDE_CONFIG_DIR: '/env' }, '/profile'), { A: '1', CLAUDE_CONFIG_DIR: '/profile', ...off });
    assert.deepEqual(claudeBinary.claudeChildEnv({ A: '1', CLAUDE_CONFIG_DIR: '/env' }, undefined), { A: '1', CLAUDE_CONFIG_DIR: '/env', ...off });
    assert.deepEqual(claudeBinary.claudeChildEnv({ A: '1', CLAUDE_CONFIG_DIR: '' }, undefined), { A: '1', ...off });
    assert.deepEqual(claudeBinary.claudeChildEnv({ A: '1', CLAUDE_CONFIG_DIR: '' }, ''), { A: '1', ...off });
    // Explicit per-spawn entries come last.
    assert.deepEqual(claudeBinary.claudeChildEnv({ A: '1' }, '/profile', { A: '2', CLAUDE_CONFIG_DIR: '/spawn' }), { A: '2', CLAUDE_CONFIG_DIR: '/spawn', ...off });
  });

  test("a child never lets the Toolbox wrapper rewrite settings.json, whatever the backend's environment says", () => {
    assert.equal(claudeBinary.claudeChildEnv({}, undefined).CC_NO_RECOMMENDATIONS, '1');
    assert.equal(claudeBinary.claudeChildEnv({ CC_NO_RECOMMENDATIONS: '' }, undefined, { CC_NO_RECOMMENDATIONS: '0' }).CC_NO_RECOMMENDATIONS, '1');
  });
});

describe('Every Claude launch', () => {
  /** Object literals in runtime/src that hand the Agent SDK a claude executable. */
  function launchOptions(): { file: string; line: number; env: ts.Expression | undefined }[] {
    const src = path.join(__dirname, '..', 'src');
    const found: { file: string; line: number; env: ts.Expression | undefined }[] = [];
    const files = (fs.readdirSync(src, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.ts') && !file.split(path.sep).includes('generated'));
    for (const file of files) {
      const text = fs.readFileSync(path.join(src, file), 'utf8');
      if (!text.includes('pathToClaudeCodeExecutable')) continue;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const props = node.properties.filter(ts.isPropertyAssignment);
          const named = (name: string) => props.find((prop) => ts.isIdentifier(prop.name) && prop.name.text === name);
          if (named('pathToClaudeCodeExecutable')) {
            found.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, env: named('env')?.initializer });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return found;
  }
  const callsChildEnv = (node: ts.Node): boolean => (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
    && node.expression.text === 'claudeChildEnv') || (ts.forEachChild(node, callsChildEnv) ?? false);

  test('takes its environment from claudeChildEnv', () => {
    const launches = launchOptions();
    assert.ok(launches.length >= 5, `found ${launches.length} launches`);
    const own = launches.filter((launch) => !launch.env || !callsChildEnv(launch.env)).map((launch) => `${launch.file}:${launch.line}`);
    assert.deepEqual(own, [], 'build the env with claudeChildEnv (runtime/src/adapters/claude/claudeBinary.ts)');
  });
});
