import { spawn, type SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:os';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import {
  COMMAND_RUN_ERROR_CODES,
  COMMAND_RUN_ID_PATTERN,
  COMMAND_RUN_MAX_COMMAND_CHARS,
  type CommandRunStreamEvent,
  type CommandRunSummary,
} from 'michi-shared';
import { defaultShell, terminalEnvironment, usableCwd } from './terminalHost';

/** The part of a ChildProcess this host uses. */
export interface CommandProcess {
  pid?: number;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}
export type SpawnCommand = (file: string, args: string[], options: SpawnOptions & {
  stdio: ['ignore', 'pipe', 'pipe'];
}) => CommandProcess;

export interface CommandRunHostOptions {
  spawnCommand?: SpawnCommand;
  shell?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  maxRunning?: number;
  replayChars?: number;
  endedRetentionMs?: number;
  maxEnded?: number;
  flushMs?: number;
  stopGraceMs?: number;
  sweepMs?: number;
}

export class CommandRunError extends Error {
  constructor(readonly code: (typeof COMMAND_RUN_ERROR_CODES)[keyof typeof COMMAND_RUN_ERROR_CODES], readonly status: number, message: string) {
    super(message);
  }
}

export interface CommandRunSubscriber {
  clientId: string;
  phone: boolean;
  send(event: CommandRunStreamEvent): boolean;
  close(): void;
}

interface Subscription extends CommandRunSubscriber {
  seq: number;
}

interface Run {
  summary: CommandRunSummary;
  child: CommandProcess | null;
  replay: string;
  total: number;
  stopRequested: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  exitTimer: ReturnType<typeof setTimeout> | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  finishOutput?: () => void;
  subscribers: Set<Subscription>;
}

/** Commands and their replay buffers live only in this backend's memory. */
export class CommandRunHost {
  private readonly runs = new Map<string, Run>();
  // A shell can exit before its descendants. Keep escalation alive across
  // completion, reruns and retention eviction until the process group is gone.
  private readonly stopping = new Set<Run>();
  private readonly options: Required<CommandRunHostOptions>;
  private readonly sweeper: ReturnType<typeof setInterval>;

  constructor(options: CommandRunHostOptions = {}) {
    const env = options.env ?? process.env;
    this.options = {
      spawnCommand: spawn,
      shell: defaultShell(env),
      env,
      now: Date.now,
      maxRunning: 8,
      replayChars: 256 * 1024,
      endedRetentionMs: 24 * 60 * 60_000,
      maxEnded: 64,
      flushMs: 8,
      stopGraceMs: 3000,
      sweepMs: 60_000,
      ...options,
    };
    this.sweeper = setInterval(() => this.sweep(), this.options.sweepMs);
    this.sweeper.unref();
  }

  start(request: { runId: unknown; command: unknown; cwd: unknown; clientId: string }): CommandRunSummary {
    const { runId, command } = request;
    if (typeof runId !== 'string' || !COMMAND_RUN_ID_PATTERN.test(runId)) {
      throw new CommandRunError(COMMAND_RUN_ERROR_CODES.invalid, 400, 'Invalid command run id');
    }
    if (typeof command !== 'string' || !command.trim() || command.length > COMMAND_RUN_MAX_COMMAND_CHARS) {
      throw new CommandRunError(COMMAND_RUN_ERROR_CODES.invalid, 400,
        `Command must be non-empty and at most ${COMMAND_RUN_MAX_COMMAND_CHARS} characters`);
    }
    const existing = this.runs.get(runId);
    if (existing?.summary.state === 'running') return this.summary(existing);
    if ([...this.runs.values()].filter(run => run.summary.state === 'running').length >= this.options.maxRunning) {
      throw new CommandRunError(COMMAND_RUN_ERROR_CODES.limit, 429,
        `This machine is already running ${this.options.maxRunning} commands. Stop one to run another.`);
    }
    const run: Run = {
      summary: {
        runId, command, cwd: usableCwd(request.cwd), instance: randomBytes(8).toString('hex'),
        state: 'running', startedAt: this.options.now(), droppedChars: 0,
      },
      child: null, replay: '', total: 0, stopRequested: false,
      flushTimer: null, exitTimer: null, stopTimer: null,
      subscribers: existing?.subscribers ?? new Set(),
    };
    this.runs.delete(runId);
    this.runs.set(runId, run);
    for (const sub of run.subscribers) {
      sub.seq = 0;
      if (!sub.send({ type: 'reset', seq: 0, data: '', run: this.summary(run) })) run.subscribers.delete(sub);
    }
    this.spawn(run);
    return this.summary(run);
  }

  list(): CommandRunSummary[] {
    return [...this.runs.values()].reverse().sort((a, b) => b.summary.startedAt - a.summary.startedAt).map(run => this.summary(run));
  }

  get(runId: string): CommandRunSummary | null {
    const run = this.runs.get(runId);
    return run ? this.summary(run) : null;
  }

  attach(runId: string, subscriber: CommandRunSubscriber, after: number, instance?: string): () => void {
    const run = this.require(runId);
    const sub: Subscription = { ...subscriber,
      seq: instance === run.summary.instance && Number.isInteger(after) && after >= 0 && after <= run.total ? after : -1,
    };
    run.subscribers.add(sub);
    this.catchUp(run, sub);
    if (run.subscribers.has(sub) && run.summary.state !== 'running') {
      if (!sub.send({ type: 'end', seq: run.total, run: this.summary(run) })) run.subscribers.delete(sub);
    }
    // Reruns share this set, so a previously returned detach still works.
    return () => { run.subscribers.delete(sub); };
  }

  stop(runId: string): void {
    const run = this.require(runId);
    if (run.summary.state !== 'running' || run.stopRequested) return;
    run.stopRequested = true;
    this.signal(run, 'SIGTERM');
    this.stopping.add(run);
    run.stopTimer = setTimeout(() => {
      this.signal(run, 'SIGKILL');
      this.cancelStop(run);
    }, this.options.stopGraceMs);
    run.stopTimer.unref();
  }

  clear(runId: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    if (run.summary.state === 'running' || this.stopping.has(run)) this.signal(run, 'SIGKILL');
    this.cancelStop(run);
    this.runs.delete(runId);
    if (run.flushTimer) clearTimeout(run.flushTimer);
    if (run.exitTimer) clearTimeout(run.exitTimer);
    run.child?.stdout?.destroy();
    run.child?.stderr?.destroy();
    this.closeSubscribers(run, 'closed');
  }

  disconnectPhones(): void {
    for (const run of this.runs.values()) {
      for (const sub of [...run.subscribers]) {
        if (!sub.phone) continue;
        run.subscribers.delete(sub);
        sub.send({ type: 'closed', reason: 'phone-off' });
        sub.close();
      }
    }
  }

  sweep(): void {
    const ended = [...this.runs.values()].filter(run => run.summary.state !== 'running')
      .sort((a, b) => a.summary.endedAt! - b.summary.endedAt!);
    const excess = ended.length - this.options.maxEnded;
    ended.forEach((run, index) => {
      if (index < excess || this.options.now() - run.summary.endedAt! >= this.options.endedRetentionMs) {
        this.clear(run.summary.runId);
      }
    });
  }

  dispose(): void {
    clearInterval(this.sweeper);
    for (const runId of this.runs.keys()) this.clear(runId);
    for (const run of this.stopping) {
      this.signal(run, 'SIGKILL');
      this.cancelStop(run);
    }
  }

  private require(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new CommandRunError(COMMAND_RUN_ERROR_CODES.notFound, 404, 'This command run is no longer available');
    return run;
  }

  private active(run: Run): boolean {
    return this.runs.get(run.summary.runId) === run && run.summary.state === 'running';
  }

  private spawn(run: Run): void {
    try {
      const child = this.options.spawnCommand(this.options.shell,
        process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-Command', run.summary.command] : ['-lc', run.summary.command], {
          cwd: run.summary.cwd, env: terminalEnvironment(this.options.env),
          stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
        });
      run.child = child;
      let exited = false;
      let exitCode: number | undefined;
      const pipes = [child.stdout, child.stderr].map(stream => ({ stream, decoder: new StringDecoder('utf8'), done: !stream }));
      const drain = (pipe: typeof pipes[number]) => {
        if (pipe.done) return;
        pipe.done = true;
        this.append(run, pipe.decoder.end());
      };
      run.finishOutput = () => { for (const pipe of pipes) drain(pipe); };
      for (const pipe of pipes) {
        pipe.stream?.on('data', (data: Buffer) => { if (!pipe.done) this.append(run, pipe.decoder.write(data)); });
        const closed = () => {
          drain(pipe);
          if (exited && pipes.every(p => p.done)) this.finish(run, exitCode);
        };
        pipe.stream?.once('end', closed);
        pipe.stream?.once('close', closed);
        pipe.stream?.once('error', closed);
      }
      child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
        if (!this.active(run) || exited) return;
        exited = true;
        exitCode = code ?? (signal ? 128 + constants.signals[signal] : undefined);
        if (pipes.every(pipe => pipe.done)) this.finish(run, exitCode);
        else run.exitTimer = setTimeout(() => this.finish(run, exitCode), 200);
      });
      child.on('error', (error: Error) => {
        if (!this.active(run)) return;
        this.append(run, `${error.message}\n`);
        this.finish(run, 127);
      });
    } catch (error) {
      this.append(run, `${(error as Error).message}\n`);
      this.finish(run, 127);
    }
  }

  private append(run: Run, data: string): void {
    if (!this.active(run) || !data) return;
    run.total += data.length;
    run.replay += data;
    if (run.replay.length > this.options.replayChars) run.replay = run.replay.slice(run.replay.length - this.options.replayChars);
    run.summary.droppedChars = run.total - run.replay.length;
    if (!run.flushTimer) run.flushTimer = setTimeout(() => this.flush(run), this.options.flushMs);
  }

  private flush(run: Run): void {
    if (run.flushTimer) { clearTimeout(run.flushTimer); run.flushTimer = null; }
    for (const sub of run.subscribers) this.catchUp(run, sub);
  }

  private catchUp(run: Run, sub: Subscription): void {
    if (sub.seq === run.total) return;
    const start = run.total - run.replay.length;
    const event: CommandRunStreamEvent = sub.seq < start || sub.seq < 0
      ? { type: 'reset', seq: run.total, data: run.replay, run: this.summary(run) }
      : { type: 'data', seq: run.total, data: run.replay.slice(sub.seq - start) };
    if (sub.send(event)) sub.seq = run.total;
    else run.subscribers.delete(sub);
  }

  private finish(run: Run, exitCode?: number): void {
    if (!this.active(run)) return;
    if (run.exitTimer) { clearTimeout(run.exitTimer); run.exitTimer = null; }
    run.finishOutput?.();
    this.flush(run);
    run.summary.state = run.stopRequested ? 'stopped' : 'exited';
    if (exitCode !== undefined) run.summary.exitCode = exitCode;
    run.summary.endedAt = this.options.now();
    run.child?.stdout?.destroy();
    run.child?.stderr?.destroy();
    for (const sub of run.subscribers) {
      if (!sub.send({ type: 'end', seq: run.total, run: this.summary(run) })) run.subscribers.delete(sub);
    }
    this.sweep();
  }

  private signal(run: Run, signal: NodeJS.Signals): void {
    if (!run.child) return;
    if (process.platform !== 'win32' && run.child.pid) {
      try { process.kill(-run.child.pid, signal); return; } catch { /* The leader may have already exited. */ }
    }
    try { run.child.kill(signal); } catch { /* Already gone. */ }
  }

  private cancelStop(run: Run): void {
    if (run.stopTimer) { clearTimeout(run.stopTimer); run.stopTimer = null; }
    this.stopping.delete(run);
  }

  private closeSubscribers(run: Run, reason: 'closed'): void {
    const subscribers = [...run.subscribers];
    run.subscribers.clear();
    for (const sub of subscribers) {
      sub.send({ type: 'closed', reason });
      sub.close();
    }
  }

  private summary(run: Run): CommandRunSummary { return { ...run.summary }; }
}
