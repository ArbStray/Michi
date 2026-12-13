import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CREW_APP_VERSION } from '../src/adapters/crew/crewAppVersion';

test('CREW_APP_VERSION is the version of crew-app/app.json', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../crew-app/app.json'), 'utf8'));
  assert.equal(CREW_APP_VERSION, manifest.version,
    'bump CREW_APP_VERSION in runtime/src/adapters/crew/crewAppVersion.ts together with crew-app/app.json');
});

// Kiro Crew 0.14 shares an App's MCP server only when it decides the server does
// not read the chat folder. Its rule (kiro_crew/change_card_mcp_server.py
// `_names_the_chat_folder`, 0.14.1.1 lines 99-119) counts any argument or env value
// with a `/` that does not start with `-`, `@`, `/`, `~/` or `$`, or that ends in a
// script extension, as a path into the folder. Michi's server then runs per chat and
// never receives the caller identity its tools need.
test('the Michi MCP launch names nothing Kiro Crew reads as the chat folder', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../crew-app/app.json'), 'utf8'));
  const server = manifest.mcpServers.michi;
  const values: string[] = [...server.args, ...Object.values(server.env ?? {}) as string[]].map((value: string) => value.trim());
  for (const value of values) {
    const absoluteOrFlag = /^(-|@|\/|~\/|\$)/.test(value) || value.includes('://');
    assert.ok(absoluteOrFlag || !(value.includes('/') || /\.(js|mjs|cjs|ts|py)$/i.test(value)),
      `Kiro Crew would read this launch value as a path into the chat folder: ${value}`);
  }
});
