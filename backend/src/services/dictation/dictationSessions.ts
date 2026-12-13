import { randomUUID } from 'node:crypto';
import { DICTATION_DEFAULT_LANGUAGE, DICTATION_MAX_SECONDS, DICTATION_SAMPLE_RATE, type DictationEvent, type DictationLanguage, type DictationStatus } from 'michi-shared';
import { readDictationCredential } from '../../agents/kiro/kiroAuth';
import { KrsVoice } from './krsVoice';

const GRACE_MS = 10_000;
type Subscriber = { send(event: DictationEvent): void; close(): void };

class DictationSession {
  readonly id = randomUUID();
  upstream?: ReturnType<KrsVoice['open']>;
  disposed = false;
  private nextSeq = 0;
  private bytes = 0;
  private ended = false;
  private overLimit = false;
  private terminal = false;
  private subscriber?: Subscriber;
  private pending: DictationEvent[] = [];
  private idle?: NodeJS.Timeout;
  private grace?: NodeJS.Timeout;

  constructor(private readonly remove: () => void) { this.resetIdle(); }

  private resetIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.cancel(), GRACE_MS).unref();
  }

  event(event: DictationEvent) {
    if (this.terminal) return;
    // Past the limit the upstream was ended, so its last finals still arrive;
    // too_long takes the place of done once they have.
    if (event.type === 'done' && this.overLimit) event = { type: 'error', code: 'too_long' };
    this.terminal = event.type === 'done' || event.type === 'error';
    if (this.subscriber) this.subscriber.send(event);
    else this.pending.push(event);
    if (this.terminal) {
      clearTimeout(this.idle);
      if (this.subscriber) this.dispose();
      // KRS can reject before the browser has opened its SSE subscription.
      else this.grace ??= setTimeout(() => this.cancel(), GRACE_MS).unref();
    }
  }

  attach(subscriber: Subscriber) {
    clearTimeout(this.grace);
    this.grace = undefined;
    const previous = this.subscriber;
    this.subscriber = subscriber;
    previous?.close();
    for (const event of this.pending) subscriber.send(event);
    this.pending = [];
    if (this.terminal) this.dispose();
    return () => {
      if (this.subscriber !== subscriber) return;
      this.subscriber = undefined;
      this.grace = setTimeout(() => this.cancel(), GRACE_MS).unref();
    };
  }

  audio(seq: number, pcm: Buffer) {
    if (this.ended || this.terminal || seq !== this.nextSeq) return 'conflict';
    if (this.bytes + pcm.length > DICTATION_SAMPLE_RATE * 2 * DICTATION_MAX_SECONDS) {
      this.overLimit = true;
      this.end();
      return 'too_long';
    }
    this.bytes += pcm.length;
    this.nextSeq++;
    this.upstream!.write(pcm);
    this.resetIdle();
  }

  end() {
    if (this.ended || this.terminal) return;
    this.ended = true;
    clearTimeout(this.idle);
    this.upstream!.end();
  }

  cancel() {
    this.terminal = true;
    this.upstream?.abort();
    this.upstream = undefined;
    this.dispose();
  }

  private dispose() {
    clearTimeout(this.idle);
    clearTimeout(this.grace);
    const subscriber = this.subscriber;
    this.subscriber = undefined;
    this.pending = [];
    this.disposed = true;
    if (!this.upstream) this.remove();
    subscriber?.close();
  }
}

export class DictationSessions {
  private current?: DictationSession;
  private disabledUntil = 0;

  constructor(private readonly voice = new KrsVoice(), private readonly credentials = readDictationCredential) {}

  status(): DictationStatus {
    const code = this.credentials() ?? (Date.now() < this.disabledUntil ? 'not_enabled' : undefined);
    return code ? { available: false, code } : { available: true };
  }

  start(language: DictationLanguage = DICTATION_DEFAULT_LANGUAGE) {
    this.current?.cancel();
    if (Date.now() < this.disabledUntil) return { code: 'not_enabled' as const };
    const session = new DictationSession(() => {
      if (this.current === session) this.current = undefined;
    });
    this.current = session;
    const code = this.credentials((token, arn, region) => {
      session.upstream = this.voice.open(token, arn, region, language, event => {
        if (this.current !== session) return;
        if (event.type === 'error' || event.type === 'done') {
          session.upstream = undefined;
          if (session.disposed) { this.current = undefined; return; }
          if (event.type === 'error' && event.code === 'not_enabled') this.disabledUntil = Date.now() + 600_000;
        }
        session.event(event);
      });
    });
    if (code) { session.cancel(); return { code }; }
    return { id: session.id };
  }

  get(id: string) { return this.current?.id === id && !this.current.disposed ? this.current : undefined; }
}
