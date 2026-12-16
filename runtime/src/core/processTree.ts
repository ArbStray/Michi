/**
 * Cross-platform child-process helpers for agent CLIs.
 *
 * POSIX: `detached: true` + `kill(-pid)` owns a process group.
 * Windows: negative PIDs are invalid, and `detached: true` opens a new
 * console window — use `taskkill /T` and keep the child attached + hidden.
 */

import {
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { debuglog } from "node:util";
import { withDeadline } from "./runtimeLifecycle";

export interface ProcessTreeDeps {
  platform?: NodeJS.Platform;
  execFileSync?: typeof execFileSync;
  kill?: (pid: number, signal?: NodeJS.Signals | number) => true;
}

interface AgentSpawnDeps {
  platform?: NodeJS.Platform;
  readFileSync?: (file: string, encoding: "utf8") => string;
  writeFileSync?: (file: string, value: string) => void;
  debug?: (message: string, error: unknown) => void;
}

const debug = debuglog("michi:processTree");
let oomAdjustmentFailureLogged = false;

export function agentSpawnOptions(
  overrides: SpawnOptions = {},
  platform: NodeJS.Platform = process.platform,
): SpawnOptions {
  return {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: platform !== "win32",
    ...overrides,
  };
}

export function spawnAgentProcess(
  command: string,
  args: string[],
  options: SpawnOptions = {},
  deps: AgentSpawnDeps = {},
): ChildProcessWithoutNullStreams {
  const platform = deps.platform ?? process.platform;
  const opts = agentSpawnOptions(options, platform);
  if (platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    return spawn(comspec, ["/d", "/s", "/c", command, ...args], opts) as ChildProcessWithoutNullStreams;
  }
  const child = spawn(command, args, opts) as ChildProcessWithoutNullStreams;
  if (platform === "linux" && child.pid !== undefined) {
    try {
      // Descendants inherit this on fork. Do it synchronously right after spawn
      // to minimize the small race with a child that forks before this write.
      const file = `/proc/${child.pid}/oom_score_adj`;
      const inherited = Number((deps.readFileSync ?? readFileSync)(file, "utf8"));
      (deps.writeFileSync ?? writeFileSync)(file, String(Math.min(1000, inherited + 300)));
    } catch (error) {
      if (!oomAdjustmentFailureLogged) {
        oomAdjustmentFailureLogged = true;
        (deps.debug ?? debug)("Could not raise agent oom_score_adj", error);
      }
    }
  }
  return child;
}

function isKillSignal(signal: NodeJS.Signals | number): boolean {
  return signal === "SIGKILL" || signal === 9;
}

/**
 * Best-effort teardown of `pid` and every descendant.
 * SIGTERM → Windows `taskkill /T`; SIGKILL → `taskkill /F /T`.
 * POSIX keeps the historical `kill(-pid)` process-group signal.
 */
export function killProcessTree(
  pid: number,
  signal: NodeJS.Signals | number = "SIGTERM",
  deps: ProcessTreeDeps = {},
): void {
  // kill(-1) signals every process the user may signal, and this process's
  // own group or its parent's would take Michi down with the tree.
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) return;
  const platform = deps.platform ?? process.platform;
  const run = deps.execFileSync ?? execFileSync;
  const kill = deps.kill ?? ((target, sig) => process.kill(target, sig));

  if (platform === "win32") {
    const args = isKillSignal(signal)
      ? ["/F", "/T", "/PID", String(pid)]
      : ["/T", "/PID", String(pid)];
    try {
      run("taskkill", args, { stdio: "ignore", windowsHide: true });
      return;
    } catch {
      try {
        kill(pid, isKillSignal(signal) ? "SIGKILL" : "SIGTERM");
      } catch {
        /* already gone */
      }
    }
    return;
  }

  try {
    kill(-pid, signal);
  } catch {
    try {
      kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

type StoppableChild = Pick<ChildProcessWithoutNullStreams, "pid" | "kill">;

/**
 * Signal `child` and its descendants; a child that never got a pid (a failed
 * spawn) only itself. `kill` is the caller's imported killProcessTree, so a
 * replaced module export (tests) reaches this call too.
 */
export function signalProcessTree(child: StoppableChild, signal: NodeJS.Signals, kill: typeof killProcessTree = killProcessTree): void {
  if (child.pid) kill(child.pid, signal);
  else { try { child.kill(signal); } catch { /* never started */ } }
}

export interface ProcessTreeStop {
  /** Asks the agent to exit cleanly first: SIGINT (Claude CLI) or SIGTERM. */
  softSignal: NodeJS.Signals;
  softTimeoutMs: number;
  killTimeoutMs: number;
  /** Thrown when no exit is seen after SIGKILL: the process may still run, so its session must not be reused. */
  unconfirmedMessage: string;
}

/**
 * Stops an agent process tree: the soft signal, a bounded wait, then SIGKILL
 * to the whole tree even when the parent already exited (its descendants
 * may not have), and a confirmed exit or an error.
 */
export async function stopProcessTree(
  child: StoppableChild, exited: Promise<unknown>, stop: ProcessTreeStop, kill: typeof killProcessTree = killProcessTree,
): Promise<void> {
  signalProcessTree(child, stop.softSignal, kill);
  const soft = await withDeadline(exited.then(() => true), stop.softTimeoutMs, "exit timeout").catch(() => false);
  signalProcessTree(child, "SIGKILL", kill);
  if (!soft) await withDeadline(exited, stop.killTimeoutMs, stop.unconfirmedMessage);
}
