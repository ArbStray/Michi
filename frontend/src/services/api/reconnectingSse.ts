import { readSseStream } from './sseParser';
import { fetchStream } from './streamTransport';

export type StreamLinkStatus = 'connecting' | 'open' | 'reconnecting';

interface Options<Event, Failure extends Error> {
  url(cursor: { seq: number; instance?: string }): string;
  parse(name: string, data: string): Event | null;
  cursor(event: Event): { seq?: number; instance?: string };
  closed(event: Event): Failure | null;
  failure(response: Response): Promise<Failure>;
  ends(error: Failure): boolean;
  onEvent(event: Event): void;
  onStatus(status: StreamLinkStatus): void;
  onEnd(error: Failure): void;
  onOpen?(): void;
  onDisconnect?(): void;
}

/** A mounted viewer's resumable SSE connection. Disposing only detaches the viewer. */
export class ReconnectingSse<Event, Failure extends Error> {
  private seq = -1;
  private instance: string | undefined;
  private stopped = false;
  private open = false;
  private attempt = 0;
  private abort: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: Options<Event, Failure>) {}

  get connected(): boolean { return this.open; }
  start(): void {
    if (!this.stopped && !this.abort && !this.retryTimer) void this.connect();
  }
  interrupt(): void { this.abort?.abort(); }
  dispose(): void {
    this.stopped = true;
    this.open = false;
    this.abort?.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
  }

  private async connect(): Promise<void> {
    const options = this.options;
    options.onStatus(this.seq < 0 ? 'connecting' : 'reconnecting');
    const controller = new AbortController();
    this.abort = controller;
    let closed: Failure | null = null;
    let stall: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      if (stall) clearTimeout(stall);
      // The backend sends a keepalive every 15 seconds.
      stall = setTimeout(() => controller.abort(), 45_000);
    };
    try {
      const response = await fetchStream(options.url({ seq: this.seq, instance: this.instance }), { signal: controller.signal });
      if (this.stopped) { await response.body?.cancel().catch(() => {}); return; }
      if (!response.ok) {
        const error = await options.failure(response);
        if (options.ends(error) || response.status === 404) closed = error;
        else throw error;
      } else if (response.body) {
        this.open = true;
        this.attempt = 0;
        options.onStatus('open');
        options.onOpen?.();
        arm();
        await readSseStream(response.body.getReader(), (name, data) => {
          const event = options.parse(name, data);
          if (!event || this.stopped) return;
          const cursor = options.cursor(event);
          if (cursor.seq !== undefined) this.seq = cursor.seq;
          if (cursor.instance !== undefined) this.instance = cursor.instance;
          closed = options.closed(event) ?? closed;
          options.onEvent(event);
        }, { onRead: arm, shouldStop: () => this.stopped });
      }
    } catch {
      // A dropped connection resumes from the last sequence, without repeating input.
    } finally {
      if (stall) clearTimeout(stall);
      this.open = false;
      options.onDisconnect?.();
      if (this.abort === controller) this.abort = null;
    }
    if (this.stopped) return;
    if (closed) { this.stopped = true; options.onEnd(closed); return; }
    options.onStatus('reconnecting');
    const delay = Math.min(5_000, 500 * 2 ** this.attempt++);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) void this.connect();
    }, delay);
  }
}
