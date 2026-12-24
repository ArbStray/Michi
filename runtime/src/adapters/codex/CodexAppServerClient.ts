import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createKeyedListenerSets } from 'michi-shared';
import { spawnAgentProcess, killProcessTree, signalProcessTree, stopProcessTree } from '../../core/processTree';
import { ProcessRetirement } from '../../core/sessionLifecycle';
import { utf8LineReader } from '../../core/lineReader';
import { codexBinaryIdentity, findCodexBinary, invalidateCodexBinaryCache, warnIfCodexVersionBelowMinimum } from './codexBinary';
import type {
  CodexClientMethod, CodexIncoming, CodexRpcId, InitializeParams, ParamsOf, ResultOf, ServerNotification,
} from './codexProtocol';

export class CodexRpcTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexRpcTimeoutError';
  }
}

export class CodexDaemonExitedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexDaemonExitedError';
  }
}

export class CodexRpcError extends Error {
  constructor(readonly method: string, readonly code: number, readonly rpcMessage: string) {
    super(`codex ${method} failed: ${rpcMessage} (code ${code})`);
  }
}

const RPC_TIMEOUT_MS = 30_000;
const INIT_TIMEOUT_MS = 30_000;

export type NotificationHandler = (method: string, params: Record<string, unknown>) => void;
export interface ServerRequestContext {
  requestId: CodexRpcId;
  signal: AbortSignal;
  reject: (code: number, message: string) => void;
}
export type ServerRequestHandler = (
  method: string,
  params: Record<string, unknown>,
  respond: (result: unknown) => void,
  context: ServerRequestContext,
) => void;

export interface CodexAppServerClientDeps {
  /** Test seam: returns a ChildProcess-like. Default spawns the real binary. */
  spawnFn?: () => ChildProcessWithoutNullStreams;
  /** The app-server child's environment. A function is read on every start. Default: none inherited. */
  spawnEnv?: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv);
  rpcTimeoutMs?: number;
  initTimeoutMs?: number;
  /** The host's Codex CLI override (findCodexBinary). */
  binaryPath?: string;
  /** More `app-server` arguments after `-c mcp_servers={}` (an ephemeral session's config overrides). */
  extraArgs?: readonly string[];
  /**
   * Test seam: the identity of the CLI a new app-server would run now, null
   * when unknown. Default: codexBinaryIdentity of findCodexBinary's answer;
   * none with a custom spawnFn.
   */
  binaryIdentity?: () => string | null;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
  threadId?: string;
}

/**
 * Singleton owner of the `codex app-server` daemon. JSONL JSON-RPC over
 * stdio. Spawned with `-c 'mcp_servers={}'`, meant to keep the user's
 * personal MCP fleet out of Michi threads (spec §2); codex 0.165 merges that
 * empty table into the user's config instead of replacing it, so
 * CodexRuntime disables their servers by name in every thread. Everything
 * else (auth, custom model providers) loads from ~/.codex, and the child gets
 * the environment the host hands over (Michi: the backend's whole
 * environment, for provider env_keys). Auth is not checked here: a provider
 * may manage its own credentials, so CodexRuntime asks app-server.
 */
export class CodexAppServerClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  // A handler's throw would otherwise escape the stdout listener and end the process.
  private readonly threadHandlers = createKeyedListenerSets<string, Parameters<NotificationHandler>>({
    onError: (err) => console.warn('[CodexAppServerClient] notification handler failed:', err),
  });
  private readonly globalNotificationHandlers = new Set<NotificationHandler>();
  private serverRequestHandler: ServerRequestHandler | null = null;
  private readonly serverRequests = new Map<CodexRpcId, { threadId?: string; cancel: () => void }>();
  private readonly exitHandlers = new Set<(error: CodexDaemonExitedError) => void>();
  private readonly startHandlers = new Set<() => Promise<void>>();
  private readonly rpcTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private readonly spawnFn: () => ChildProcessWithoutNullStreams;
  private shuttingDown = false;
  /** The app-server stop in flight; a start waits for it (SessionLifecycleOwner's retirement rule). */
  private readonly retirement = new ProcessRetirement();
  private get stopping(): Promise<void> | null { return this.retirement.pending; }
  private unsafeChild: ChildProcessWithoutNullStreams | null = null;
  private readonly failedSpawns = new WeakSet<ChildProcessWithoutNullStreams>();
  private readonly binaryIdentity: () => string | null;
  private readonly spawnEnv: () => NodeJS.ProcessEnv;
  /** The identity of the CLI the running app-server was started from. */
  private startedBinaryIdentity: string | null = null;

  constructor(deps: CodexAppServerClientDeps = {}) {
    this.rpcTimeoutMs = deps.rpcTimeoutMs ?? RPC_TIMEOUT_MS;
    this.initTimeoutMs = deps.initTimeoutMs ?? INIT_TIMEOUT_MS;
    this.spawnEnv = typeof deps.spawnEnv === 'function'
      ? deps.spawnEnv
      : () => ({ ...deps.spawnEnv });
    const args = ['app-server', '-c', 'mcp_servers={}', ...(deps.extraArgs ?? [])];
    this.binaryIdentity = deps.binaryIdentity
      ?? (deps.spawnFn ? () => null : () => codexBinaryIdentity(findCodexBinary(deps.binaryPath)));
    this.spawnFn =
      deps.spawnFn ??
      (() => {
        warnIfCodexVersionBelowMinimum(deps.binaryPath);
        return spawnAgentProcess(findCodexBinary(deps.binaryPath), args, {
          env: { ...this.spawnEnv() },
        });
      });
  }

  isRunning(): boolean {
    return this.child !== null && this.child !== this.unsafeChild;
  }

  async ensureStarted(timeoutMs = this.initTimeoutMs): Promise<void> {
    if (this.stopping) await this.stopping;
    if (this.unsafeChild) throw new Error('Codex process exit is unconfirmed. Original sessions retained; retry after it stops.');
    if (this.starting) return this.starting;
    if (this.child) return;
    this.shuttingDown = false;
    this.starting = this.start(timeoutMs).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /**
   * Whether the Codex CLI the running app-server was started from has since
   * been replaced at its path (an update): a new app-server would run another
   * install, and the old one may have been deleted under this one (toolbox
   * keeps two). False when either identity is unknown.
   */
  binaryReplaced(): boolean {
    if (!this.isRunning() || this.startedBinaryIdentity === null) return false;
    const current = this.readBinaryIdentity();
    return current !== null && current !== this.startedBinaryIdentity;
  }

  private readBinaryIdentity(): string | null {
    try { return this.binaryIdentity(); } catch { return null; }
  }

  private async start(timeoutMs: number): Promise<void> {
    this.startedBinaryIdentity = this.readBinaryIdentity();
    const child = this.spawnFn();
    this.child = child;

    child.stdout.on('data', utf8LineReader((line) => { if (this.child === child) this.onStdoutLine(line); }));
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) console.warn('[codex app-server stderr]', text.slice(0, 500));
    });
    child.on('exit', (code, signal) => {
      if (child.pid) killProcessTree(child.pid, 'SIGKILL');
      if (this.unsafeChild === child) this.unsafeChild = null;
      if (this.child === child) this.onExited(code, signal);
    });
    const broken = () => {
      this.onTransportClosed(child);
    };
    child.stdout.on('end', broken);
    child.stdout.on('close', broken);
    child.stdin.on('error', broken);
    child.stdout.on('error', broken);
    child.stderr.on('error', broken);
    child.on('error', (err) => {
      if (!child.pid) {
        this.failedSpawns.add(child);
        if (this.child === child) this.onExited(null);
        invalidateCodexBinaryCache();
      }
      console.error('[CodexAppServerClient] spawn error:', err);
      broken();
    });

    const initialize = {
      clientInfo: { name: 'michi', title: 'Michi', version: '1.0.0' },
      // schema: InitializeCapabilities.requestAttestation is required in the TS types but
      // defaults to false in protocol.schema.json; Michi omits it (contract: initializeCapabilities).
      capabilities: { experimentalApi: true } as InitializeParams['capabilities'],
    } satisfies InitializeParams;
    await this.requestWithTimeout('initialize', initialize, timeoutMs).catch(async (err) => {
      if (this.child === child && this.unsafeChild !== child) this.onExited(null);
      await this.stopChild(child);
      throw err;
    });

    // Send 'initialized' notification (no id) per protocol handshake
    this.writeLine({ jsonrpc: '2.0', method: 'initialized' });
    for (const handler of [...this.startHandlers]) {
      if (this.child !== child) return;
      try {
        await handler();
      } catch (err) {
        console.warn('[CodexAppServerClient] start handler failed:', err);
      }
    }
  }

  private onStdoutLine(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    let obj: CodexIncoming;
    try {
      obj = JSON.parse(line) as CodexIncoming;
    } catch {
      return; // tolerate non-JSON noise (e.g. banner lines)
    }
    this.dispatch(obj);
  }

  private dispatch(obj: CodexIncoming): void {
    // Response to one of our requests (numeric ids we minted)
    if (obj.id !== undefined && obj.method === undefined) {
      const entry = typeof obj.id === 'number' ? this.pending.get(obj.id) : undefined;
      if (!entry) return;
      this.pending.delete(obj.id as number);
      clearTimeout(entry.timer);
      if (obj.error) {
        entry.reject(
          new CodexRpcError(entry.method, obj.error.code, obj.error.message),
        );
      } else {
        entry.resolve(obj.result);
      }
      return;
    }

    // Server→client REQUEST (has both id and method) — approval flow
    if (obj.id !== undefined && typeof obj.method === 'string') {
      const rpcId = obj.id as CodexRpcId;
      const child = this.child;
      if (this.serverRequests.has(rpcId)) return;
      let settled = false;
      const controller = new AbortController();
      const cancel = () => {
        settled = true;
        this.serverRequests.delete(rpcId);
        controller.abort();
      };
      const reply = (payload: { result: unknown } | { error: { code: number; message: string } }) => {
        if (settled || this.child !== child) return;
        cancel();
        this.writeLine({ jsonrpc: '2.0', id: rpcId, ...payload });
      };
      const params = (obj.params as Record<string, unknown>) ?? {};
      this.serverRequests.set(rpcId, { threadId: typeof params.threadId === 'string' ? params.threadId : undefined, cancel });
      const respond = (result: unknown) => reply({ result });
      const context: ServerRequestContext = {
        requestId: rpcId,
        signal: controller.signal,
        reject: (code, message) => reply({ error: { code, message } }),
      };
      if (this.serverRequestHandler) {
        try {
          this.serverRequestHandler(obj.method, params, respond, context);
        } catch {
          context.reject(-32603, 'Codex client request handler failed');
        }
      } else {
        context.reject(-32601, 'Server request is not supported by this client');
      }
      return;
    }

    // Notification (has method, no id)
    if (typeof obj.method === 'string') {
      const params = (obj.params as Record<string, unknown>) ?? {};
      // Handlers get the unvalidated wire params; the one this client reads is narrowed by method.
      const notification = { method: obj.method, params } as ServerNotification;
      if (notification.method === 'serverRequest/resolved') {
        const id = notification.params.requestId;
        if (typeof id === 'string' || typeof id === 'number') {
          const pending = this.serverRequests.get(id);
          if (pending && pending.threadId === notification.params.threadId) pending.cancel();
        }
      }

      // Global handlers receive every notification — used by CodexSession to
      // discover child subagent threads whose threadId is not yet registered.
      for (const h of this.globalNotificationHandlers) {
        try {
          h(obj.method, params);
        } catch {
          /* global handler must not break dispatch */
        }
      }

      const threadId =
        typeof params['threadId'] === 'string' ? (params['threadId'] as string) : null;
      if (threadId) {
        this.threadHandlers.emit(threadId, obj.method, params);
      }
      // Notifications without threadId (account/*, warnings) are intentionally dropped.
    }
  }

  /** Params and result are the generated ClientRequest types of `method` (codexProtocol ParamsOf/ResultOf). */
  request<M extends CodexClientMethod>(method: M, params: ParamsOf<M>, timeoutMs = this.rpcTimeoutMs): Promise<ResultOf<M>> {
    return this.requestWithTimeout(method, params, timeoutMs) as Promise<ResultOf<M>>;
  }

  hasPendingRequests(ignoredThreads: ReadonlySet<string> = new Set()): boolean {
    return [...this.pending.values()].some((entry) => !entry.threadId || !ignoredThreads.has(entry.threadId));
  }

  private requestWithTimeout(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    const child = this.child;
    if (!child || child === this.unsafeChild) {
      return Promise.reject(
        new CodexDaemonExitedError('codex app-server is not running'),
      );
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CodexRpcTimeoutError(
            `codex ${method} got no response within ${timeoutMs}ms — check provider env vars / daemon stderr`,
          ),
        );
      }, timeoutMs);
      const threadId = (params as { threadId?: string } | null)?.threadId;
      this.pending.set(id, { resolve, reject, timer, method, threadId });
      this.writeLine({ jsonrpc: '2.0', id, method, params });
    });
  }

  private writeLine(obj: unknown): void {
    const child = this.child;
    try {
      child?.stdin.write(JSON.stringify(obj) + '\n', (error) => {
        if (error && child) this.onTransportClosed(child);
      });
    } catch (err) {
      console.warn('[CodexAppServerClient] stdin write failed:', err);
      if (child) this.onTransportClosed(child);
    }
  }

  onNotification(threadId: string, handler: NotificationHandler): () => void {
    return this.threadHandlers.subscribe(threadId, handler);
  }

  /**
   * Register a handler that receives ALL notifications regardless of threadId.
   * Used by CodexSession to discover child subagent threads (thread/started
   * notifications arrive with the *child* threadId, which has no registered
   * per-thread handler yet).
   */
  onGlobalNotification(handler: NotificationHandler): () => void {
    this.globalNotificationHandlers.add(handler);
    return () => {
      this.globalNotificationHandlers.delete(handler);
    };
  }

  onServerRequest(handler: ServerRequestHandler): void {
    this.serverRequestHandler = handler;
  }

  onExit(cb: (error: CodexDaemonExitedError) => void): () => void {
    this.exitHandlers.add(cb);
    return () => this.exitHandlers.delete(cb);
  }

  /**
   * Runs `handler` after each app-server's initialize handshake, before
   * ensureStarted resolves, for process-wide settings a new app-server
   * starts without (CodexRuntime's skill roots): they are in place before
   * any thread opens. A handler that fails is logged; the start succeeds.
   */
  onStarted(handler: () => Promise<void>): () => void {
    this.startHandlers.add(handler);
    return () => { this.startHandlers.delete(handler); };
  }

  private onTransportClosed(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child || this.unsafeChild === child) return;
    this.rejectPending(new CodexDaemonExitedError('codex app-server transport closed before process exited'));
    void this.stopChild(child).catch(() => {});
  }

  private rejectPending(err: CodexDaemonExitedError): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    for (const request of this.serverRequests.values()) request.cancel();
  }

  private onExited(code: number | null, signal?: NodeJS.Signals | null): void {
    if (!this.child) return;
    code ??= this.child.exitCode;
    signal ??= this.child.signalCode;
    this.child = null;
    const err = new CodexDaemonExitedError(
      `codex app-server exited (${signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`})`,
    );
    this.rejectPending(err);
    if (!this.shuttingDown) {
      for (const cb of this.exitHandlers) {
        try {
          cb(err);
        } catch (cbErr) {
          console.warn('[CodexAppServerClient] exit handler threw:', cbErr);
        }
      }
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const child = this.child;
    if (!child) { if (this.stopping) await this.stopping; return; }
    this.onExited(null);
    await this.stopChild(child);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new CodexDaemonExitedError('shutdown'));
    }
    this.pending.clear();
  }

  private stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (this.retirement.pending) return this.retirement.pending;
    this.unsafeChild = child;
    // Listen before the first signal: the exit can arrive right after it.
    if (this.failedSpawns.has(child) || child.exitCode != null || child.signalCode != null) {
      return this.retirement.run(async () => {
        if (child.pid) signalProcessTree(child, 'SIGKILL', killProcessTree);
        this.unsafeChild = null;
      });
    }
    let exited!: () => void;
    const exit = new Promise<void>((resolve) => { exited = resolve; child.once('exit', resolve); });
    return this.retirement.run(async () => {
      try {
        await stopProcessTree(child, exit, {
          softSignal: 'SIGTERM', softTimeoutMs: 2_000, killTimeoutMs: 2_000,
          unconfirmedMessage: 'Codex process exit could not be confirmed. Original sessions retained.',
        }, killProcessTree);
        this.unsafeChild = null;
      } finally { child.removeListener('exit', exited); }
    });
  }
}
