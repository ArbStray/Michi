import { DICTATION_CHUNK_MAX_BYTES, DICTATION_DEFAULT_LANGUAGE, DICTATION_SILENCE_STOP_MS, type DictationLanguage, isDictationErrorCode, type DictationErrorCode, type DictationEvent } from 'michi-shared';
import { prepareMicrophone } from '../lib/dictation/capture';
import * as relay from '../services/api/dictation';

export type DictationPhase = 'idle' | 'listening' | 'finishing';
export interface DictationTarget {
  phase(value: DictationPhase): void;
  error(code: DictationErrorCode | null): void;
  transcript(id: string, text: string, final: boolean): void;
  clear(): void;
  send(): void;
}

/** One microphone owner per window. Each async continuation belongs to this
 * session, including a late permission grant or session creation response. */
export class DictationSession {
  static current: DictationSession | null = null;
  private abort = new AbortController();
  private url?: string;
  /** The backend relaying this session: this machine's in the desktop app (dictationRelay). */
  private relayBase?: string;
  private stopAudio?: () => Promise<void>;
  private uploads = Promise.resolve();
  private seq = 0;
  /** Frames captured while an upload is in flight; the next upload takes them all. */
  private queued: ArrayBuffer[] = [];
  private sending = false;
  private silence?: ReturnType<typeof setTimeout>;
  private sendDeadline?: ReturnType<typeof setTimeout>;
  private endDeadline?: ReturnType<typeof setTimeout>;
  private finishing = false;
  private finalIds = new Set<string>();
  private pendingIds = new Set<string>();

  constructor(private base: string, private target: DictationTarget, private language: DictationLanguage = DICTATION_DEFAULT_LANGUAGE) {}

  async start() {
    DictationSession.current?.cancelSend();
    void DictationSession.current?.finish();
    DictationSession.current = this;
    this.target.phase('listening');
    document.documentElement.dataset.dictating = 'on';
    const signal = this.abort.signal;
    try {
      const captureAudio = prepareMicrophone(signal);
      const { base, status } = await relay.dictationRelay(this.base);
      this.relayBase = base;
      if (signal.aborted) return;
      if (!status.available) { this.dispose(status.code ?? 'unavailable'); return; }
      const url = await relay.startDictation(base, this.language);
      if (signal.aborted) { void relay.cancelDictation(url).catch(() => {}); return; }
      this.url = url;
      this.stopAudio = await captureAudio((pcm, rms) => {
        if (signal.aborted) return;
        if (!this.finishing && rms > 0.012) this.armSilence();
        this.queued.push(pcm);
        if (!this.sending) this.uploads = this.send(url, signal).catch(error => this.fail(error));
      });
      if (signal.aborted) return;
      this.armSilence();
      this.target.error(null);
      await relay.readDictation(url, signal, event => this.receive(event));
      if (!signal.aborted) this.dispose('connection_lost');
    } catch (error) { this.fail(error); }
  }

  /**
   * One upload at a time, each carrying every frame captured since the last
   * one started: on a slow link (a remote backend through the desktop's
   * proxy took 370 ms a round trip for 200 ms frames) a request per frame fell
   * further behind with every frame, so the words came out seconds late.
   * Batching keeps the upload at the speech's pace, at most about one round
   * trip behind, and keeps the order without the backend reordering.
   */
  private async send(url: string, signal: AbortSignal) {
    this.sending = true;
    try {
      while (this.queued.length && !signal.aborted) {
        let bytes = 0;
        let count = 0;
        while (count < this.queued.length && bytes + this.queued[count].byteLength <= DICTATION_CHUNK_MAX_BYTES) {
          bytes += this.queued[count++].byteLength;
        }
        const batch = new Uint8Array(bytes);
        let at = 0;
        for (const frame of this.queued.splice(0, Math.max(count, 1))) { batch.set(new Uint8Array(frame), at); at += frame.byteLength; }
        await relay.uploadAudio(url, this.seq++, batch.buffer, signal);
      }
    } finally { this.sending = false; }
  }

  private armSilence() {
    clearTimeout(this.silence);
    this.silence = setTimeout(() => void this.finish(), DICTATION_SILENCE_STOP_MS);
  }

  private receive(event: DictationEvent) {
    if (this.abort.signal.aborted) return;
    if (event.type === 'error') { this.dispose(event.code); return; }
    if (event.type === 'done') {
      const send = this.sendDeadline !== undefined && this.finalIds.size > 0 && !this.pendingIds.size;
      this.dispose();
      if (send) this.target.send();
      return;
    }
    if (this.finalIds.has(event.resultId)) return;
    const final = event.type === 'final';
    this.target.transcript(event.resultId, event.text, final);
    if (final) {
      this.finalIds.add(event.resultId);
      this.pendingIds.delete(event.resultId);
      if (this.sendDeadline !== undefined && !this.pendingIds.size && event.text.trim()) {
        this.cancel();
        this.target.send();
      }
    } else this.pendingIds.add(event.resultId);
  }

  async finish(send = false) {
    if (this.abort.signal.aborted || this.finishing) return;
    this.finishing = true;
    delete document.documentElement.dataset.dictating;
    this.target.phase('finishing');
    clearTimeout(this.silence);
    if (!this.stopAudio || !this.url) { this.cancel(); return; }
    this.endDeadline = setTimeout(() => this.dispose('connection_lost'), DICTATION_SILENCE_STOP_MS);
    if (send) this.sendDeadline = setTimeout(() => { this.sendDeadline = undefined; }, 3000);
    try {
      await this.stopAudio();
      await this.uploads;
      if (!this.abort.signal.aborted) await relay.endDictation(this.url, this.abort.signal);
    } catch (error) { this.fail(error); }
  }

  cancelSend() { clearTimeout(this.sendDeadline); this.sendDeadline = undefined; }
  cancel() { this.dispose(undefined, true); }
  private fail(error: unknown) {
    const code = (error as { code?: unknown } | null)?.code;
    this.dispose(isDictationErrorCode(code) ? code : 'connection_lost');
  }
  private dispose(error?: DictationErrorCode, cancel = false) {
    if (this.abort.signal.aborted) return;
    clearTimeout(this.endDeadline);
    this.abort.abort();
    this.cancelSend();
    clearTimeout(this.silence);
    if (this.url && (cancel || error)) void relay.cancelDictation(this.url).catch(() => {});
    if (error) {
      relay.forgetDictationStatus(this.base);
      if (this.relayBase) relay.forgetDictationStatus(this.relayBase);
      this.target.error(error);
    }
    this.target.clear();
    this.target.phase('idle');
    if (DictationSession.current === this) {
      DictationSession.current = null;
      delete document.documentElement.dataset.dictating;
    }
  }
}
