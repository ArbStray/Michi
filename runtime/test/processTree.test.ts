import { describe, test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { killProcessTree, spawnAgentProcess } from "../src/core/processTree";

describe("processTree", () => {
  test("Linux agent spawns raise the child's inherited OOM adjustment by 300, capped at 1000", (t) => {
    const child = { pid: 4242 } as childProcess.ChildProcessWithoutNullStreams;
    const spawn = t.mock.method(childProcess, "spawn", () => child);
    for (const [inherited, expected] of [["200\n", "500"], ["900\n", "1000"], ["-500\n", "-200"]]) {
      const calls: string[][] = [];
      assert.equal(spawnAgentProcess("agent", ["acp"], { env: {} }, {
        platform: "linux",
        readFileSync: (file, encoding) => { calls.push(["read", file, encoding]); return inherited; },
        writeFileSync: (file, value) => { calls.push(["write", file, value]); },
      }), child);
      assert.deepEqual(calls, [
        ["read", "/proc/4242/oom_score_adj", "utf8"],
        ["write", "/proc/4242/oom_score_adj", expected],
      ]);
    }
    assert.deepEqual(spawn.mock.calls[0].arguments, ["agent", ["acp"], {
      env: {}, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: true,
    }]);
  });

  test("macOS and Windows agent spawns do not access procfs", (t) => {
    const child = { pid: 4242 } as childProcess.ChildProcessWithoutNullStreams;
    t.mock.method(childProcess, "spawn", () => child);
    for (const platform of ["darwin", "win32"] as const) {
      const accesses: string[] = [];
      assert.equal(spawnAgentProcess("agent", [], {}, {
        platform,
        readFileSync: () => { accesses.push("read"); return "0\n"; },
        writeFileSync: () => { accesses.push("write"); },
      }), child);
      assert.deepEqual(accesses, [], platform);
    }
  });

  test("a failed spawn without a pid does not access procfs", (t) => {
    const child = {} as childProcess.ChildProcessWithoutNullStreams;
    t.mock.method(childProcess, "spawn", () => child);
    const accesses: string[] = [];
    assert.equal(spawnAgentProcess("missing-agent", [], {}, {
      platform: "linux",
      readFileSync: () => { accesses.push("read"); return "0\n"; },
      writeFileSync: () => { accesses.push("write"); },
    }), child);
    assert.deepEqual(accesses, []);
  });

  test("OOM read and write failures leave spawn successful and log only once at debug level", (t) => {
    const child = { pid: 4242 } as childProcess.ChildProcessWithoutNullStreams;
    t.mock.method(childProcess, "spawn", () => child);
    const error = new Error("procfs unavailable");
    const logs: Array<[string, unknown]> = [];
    let writeAttempts = 0;
    for (const failRead of [true, false]) {
      assert.equal(spawnAgentProcess("agent", [], {}, {
        platform: "linux",
        readFileSync: () => { if (failRead) throw error; return "0\n"; },
        writeFileSync: () => { writeAttempts += 1; throw error; },
        debug: (message, cause) => { logs.push([message, cause]); },
      }), child);
    }
    assert.equal(writeAttempts, 1, "later spawns still attempt the adjustment");
    assert.deepEqual(logs, [["Could not raise agent oom_score_adj", error]]);
  });

  test("a Linux sleep child has a higher OOM adjustment than its parent", {
    skip: process.platform !== "linux",
  }, async (t) => {
    const parentBefore = readFileSync("/proc/self/oom_score_adj", "utf8");
    const child = spawnAgentProcess("sleep", ["30"], { env: { PATH: process.env.PATH } });
    t.after(async () => {
      const exited = once(child, "close");
      child.kill("SIGKILL");
      await exited;
    });
    await once(child, "spawn");
    assert.equal(
      Number(readFileSync(`/proc/${child.pid}/oom_score_adj`, "utf8")),
      Math.min(1000, Number(parentBefore) + 300),
    );
    assert.equal(readFileSync("/proc/self/oom_score_adj", "utf8"), parentBefore);
  });

  test("killProcessTree is a no-op for invalid pids", () => {
    const killed: Array<[number, NodeJS.Signals | number | undefined]> = [];
    killProcessTree(0, "SIGTERM", { kill: (pid, signal) => { killed.push([pid, signal]); return true; } });
    killProcessTree(-3, "SIGTERM", { kill: (pid, signal) => { killed.push([pid, signal]); return true; } });
    assert.deepEqual(killed, []);
  });

  test("killProcessTree refuses init, this process and its parent on every platform", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const killed: number[] = [];
      const ran: Array<readonly string[]> = [];
      for (const pid of [1, process.pid, process.ppid]) {
        killProcessTree(pid, "SIGKILL", {
          platform,
          execFileSync: ((_cmd: string, args: readonly string[]) => {
            ran.push(args);
            return Buffer.alloc(0);
          }) as typeof import("node:child_process").execFileSync,
          kill: (target) => { killed.push(target); return true; },
        });
      }
      assert.deepEqual([killed, ran], [[], []], platform);
    }
    const killed: number[] = [];
    killProcessTree(4242, "SIGTERM", { platform: "linux", kill: (target) => { killed.push(target); return true; } });
    assert.deepEqual(killed, [-4242], "a child's own group is still signalled");
  });

  test("Windows SIGTERM uses taskkill /T /PID", () => {
    const calls: Array<[string, readonly string[]]> = [];
    killProcessTree(4242, "SIGTERM", {
      platform: "win32",
      execFileSync: ((cmd: string, args: readonly string[]) => {
        calls.push([cmd, args]);
        return Buffer.alloc(0);
      }) as typeof import("node:child_process").execFileSync,
    });
    assert.deepEqual(calls, [["taskkill", ["/T", "/PID", "4242"]]]);
  });

  test("Windows falls back to process.kill when taskkill fails", () => {
    const killed: Array<[number, NodeJS.Signals | number | undefined]> = [];
    killProcessTree(5, "SIGKILL", {
      platform: "win32",
      execFileSync: () => {
        throw new Error("taskkill missing");
      },
      kill: (pid, signal) => {
        killed.push([pid, signal]);
        return true;
      },
    });
    assert.deepEqual(killed, [[5, "SIGKILL"]]);
  });
});
