// backend/test/runtimeDeps.test.ts
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getRuntimeDeps, __resetRuntimeDeps } from "../src/agents/runtimeDeps";

describe("runtimeDeps", () => {
  afterEach(() => __resetRuntimeDeps());

  test("getRuntimeDeps throws before configuration", () => {
    assert.throws(() => getRuntimeDeps(), /not configured/);
  });
});
