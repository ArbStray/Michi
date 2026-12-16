/**
 * Shell commands a person runs in place from a code block in a reply
 * (backend/src/services/commandRunHost.ts). A run is one `$SHELL -lc
 * <command>` in the workspace folder on the workspace's backend, with stdin
 * closed. Only a person's click starts one; agents have no route to it.
 *
 * A run is keyed by a stable id the client derives from the block, so every
 * window showing that block (desktop, phone) shows the same run. Running it
 * again replaces its output: a new `instance` starts from seq 0.
 *
 * Output is numbered by `seq`, the count of UTF-16 code units the run has
 * written since this instance started. A client that reconnects with the
 * last seq it saw receives only what it missed, or a `reset` when that output
 * is no longer in the backend's buffer. Output stays in the backend's memory:
 * it is never written to data.db and never reaches a model on its own.
 */

import type { TerminalUnavailableReason } from './terminals';

export const COMMAND_RUN_ID_PATTERN = /^run-[a-f0-9]{16,64}$/;

/** Longest command a run accepts. */
export const COMMAND_RUN_MAX_COMMAND_CHARS = 64 * 1024;

/** Fence languages whose blocks offer ▷. */
export const COMMAND_RUN_LANGUAGES: readonly string[] = ['bash', 'sh', 'zsh', 'shell', 'console'];

export function isCommandRunLanguage(language: string | undefined): boolean {
  return !!language && COMMAND_RUN_LANGUAGES.includes(language.toLowerCase());
}

export const COMMAND_RUN_ERROR_CODES = {
  'phone-off': 'command_run_phone_off',
  hosted: 'command_run_hosted',
  notFound: 'command_run_not_found',
  limit: 'command_run_limit',
  invalid: 'command_run_invalid',
} as const;

/** Why this backend runs no commands for the caller: the Terminal gate, which decides both. */
export type CommandRunUnavailableReason = Exclude<TerminalUnavailableReason, 'unsupported'>;

export type CommandRunState =
  | 'running'
  /** The command ended by itself; `exitCode` says how. */
  | 'exited'
  /** A person pressed ■. Not a failure. */
  | 'stopped';

export interface CommandRunSummary {
  runId: string;
  /** Names this instance; seq values of another instance do not apply. */
  instance: string;
  command: string;
  cwd: string;
  state: CommandRunState;
  /** With state exited, and with stopped once the process is gone. */
  exitCode?: number;
  startedAt: number;
  /** Set once state is not running. */
  endedAt?: number;
  /** The oldest output no longer fits the buffer: the first `droppedChars` are gone. */
  droppedChars: number;
}

/** GET /command-runs. A phone with Terminal off gets available: false, not an error. */
export interface CommandRunListResponse {
  available: boolean;
  reason?: CommandRunUnavailableReason;
  message?: string;
  runs: CommandRunSummary[];
}

/**
 * POST /command-runs. A running run with this id is returned as it is (a
 * second click or a second window never starts it twice); an ended one
 * starts again with a new instance.
 */
export interface CommandRunStartRequest {
  runId: string;
  command: string;
  /** The workspace folder; the backend falls back to home when it is not a directory. */
  cwd: string;
  clientId: string;
}

/**
 * GET /command-runs/:id/stream?after=<seq>&instance=<instance>&clientId=<id>
 * (SSE; the event name is the type, the data is this JSON). after=-1, or an
 * instance other than the run's, asks for the whole buffer.
 */
export type CommandRunStreamEvent =
  /** Replace the output with `data` (the whole buffer) and the state with `run`. Also sent when the run starts again. */
  | { type: 'reset'; seq: number; data: string; run: CommandRunSummary }
  | { type: 'data'; seq: number; data: string }
  /** The run ended (exited or stopped). */
  | { type: 'end'; seq: number; run: CommandRunSummary }
  /** The run was cleared or dropped, or this phone's access was turned off. */
  | { type: 'closed'; reason?: 'closed' | 'phone-off' };

function parseSummary(value: unknown): CommandRunSummary | null {
  if (!value || typeof value !== 'object') return null;
  const run = value as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (typeof run.runId !== 'string' || typeof run.instance !== 'string' || typeof run.command !== 'string'
    || typeof run.cwd !== 'string' || !num(run.startedAt) || !num(run.droppedChars)) return null;
  if (run.state !== 'running' && run.state !== 'exited' && run.state !== 'stopped') return null;
  return {
    runId: run.runId,
    instance: run.instance,
    command: run.command,
    cwd: run.cwd,
    state: run.state,
    ...(num(run.exitCode) ? { exitCode: run.exitCode as number } : {}),
    startedAt: run.startedAt as number,
    ...(num(run.endedAt) ? { endedAt: run.endedAt as number } : {}),
    droppedChars: run.droppedChars as number,
  };
}

export function parseCommandRunStreamEvent(event: string, data: string): CommandRunStreamEvent | null {
  let value: unknown;
  try { value = JSON.parse(data); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  const seq = typeof body.seq === 'number' && Number.isFinite(body.seq) ? body.seq : null;
  switch (event) {
    case 'reset': {
      const run = parseSummary(body.run);
      return seq !== null && typeof body.data === 'string' && run ? { type: 'reset', seq, data: body.data, run } : null;
    }
    case 'data':
      return seq !== null && typeof body.data === 'string' ? { type: 'data', seq, data: body.data } : null;
    case 'end': {
      const run = parseSummary(body.run);
      return seq !== null && run ? { type: 'end', seq, run } : null;
    }
    case 'closed':
      return { type: 'closed', ...(body.reason === 'phone-off' || body.reason === 'closed' ? { reason: body.reason } : {}) };
    default:
      return null;
  }
}
