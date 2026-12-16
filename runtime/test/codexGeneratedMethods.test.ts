import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type {
  NotificationParamsOf, ParamsOf, ResultOf, ServerRequestParamsOf, ServerRequestResultOf, v2,
} from '../src/adapters/codex/codexProtocol';

const runtime = path.resolve(__dirname, '..');
const script = path.join(runtime, 'scripts/codex-generated-methods.mjs');
const methodsFile = path.join(runtime, 'src/adapters/codex/generated-methods.gen.ts');

test('generated-methods.gen.ts is what the generator writes from ./generated now', () => {
  const fresh = execFileSync(process.execPath, [script, '--stdout'], { encoding: 'utf8' });
  assert.equal(readFileSync(methodsFile, 'utf8'), fresh, 'run node runtime/scripts/codex-generated-methods.mjs and commit the result');
});

// Compile-time: one method of each map resolves to the generated types (runtime typecheck).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const pinned: [
  Same<ParamsOf<'thread/start'>, v2.ThreadStartParams>,
  Same<ResultOf<'thread/start'>, v2.ThreadStartResponse>,
  Same<ServerRequestParamsOf<'item/tool/requestUserInput'>, v2.ToolRequestUserInputParams>,
  Same<ServerRequestResultOf<'item/tool/requestUserInput'>, v2.ToolRequestUserInputResponse>,
  Same<NotificationParamsOf<'turn/completed'>, v2.TurnCompletedNotification>,
] = [true, true, true, true, true];
void pinned;
