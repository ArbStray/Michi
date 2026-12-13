import { connect, type ClientHttp2Stream } from 'node:http2';
import { DICTATION_AUTO_LANGUAGES, DICTATION_SAMPLE_RATE, type DictationErrorCode, type DictationEvent, type DictationLanguage } from 'michi-shared';

const MAX_LINE_BYTES = 64 * 1024;

function responseError(status: number, body: Buffer): DictationErrorCode {
  if (status === 403) {
    // External protocol exception: KRS supplies only VOICE_DISABLED_MESSAGE
    // (the Kiro voice service), with no machine-readable code.
    try {
      const message = JSON.parse(body.toString()).message;
      if (typeof message === 'string' && /voice mode is not enabled/i.test(message)) return 'not_enabled';
    } catch { /* Other 403 bodies still mean sign-in failed. */ }
    return 'sign_in';
  }
  if (status === 401) return 'sign_in';
  if (status === 402 || status === 429) return 'busy';
  return 'connection_lost';
}

/**
 * Automatic asks Transcribe to identify the language among DICTATION_AUTO_LANGUAGES,
 * segment by segment, so one dictation can switch; a fixed language is faster.
 */
export function languageHeaders(language: DictationLanguage): Record<string, string> {
  return language === 'auto'
    ? { 'language-options': DICTATION_AUTO_LANGUAGES.join(','), 'language-identification': 'MULTIPLE' }
    : { 'language-code': language };
}

function transcript(line: Buffer): DictationEvent | undefined {
  let row;
  try { row = JSON.parse(line.toString()); } catch { return; }
  if ((row?.type !== 'partial' && row?.type !== 'final') || typeof row.text !== 'string' || typeof row.resultId !== 'string') return;
  const text = row.type === 'final' && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(row.text)
    ? row.text.replace(/。$/, '.') : row.text;
  return { type: row.type, resultId: row.resultId, text };
}

export class KrsVoice {
  constructor(private readonly options: { origin?: string } = {}) {}

  open(token: string, arn: string, region: string, language: DictationLanguage, emit: (event: DictationEvent) => void) {
    const client = connect(this.options.origin ?? `https://runtime.${region}.kiro.dev`);
    let finished = false;
    const finish = (event?: DictationEvent) => {
      if (finished) return;
      finished = true;
      client.destroy();
      if (event) emit(event);
    };
    const lost = () => finish({ type: 'error', code: 'connection_lost' });
    client.on('error', lost);
    client.on('close', lost);
    client.setTimeout(30_000, lost);
    let stream: ClientHttp2Stream;
    try {
      stream = client.request({
        ':method': 'POST', ':path': '/voice/transcribe', authorization: `Bearer ${token}`,
        'user-agent': 'kiro', 'x-amzn-kiro-profile-arn': arn, 'content-type': 'audio/pcm',
        'media-encoding': 'pcm', 'sample-rate': String(DICTATION_SAMPLE_RATE),
        'enable-partials': 'true', ...languageHeaders(language),
      });
    } catch {
      finish();
      throw new Error('KRS request could not start');
    }
    let status = 0;
    let pending = Buffer.alloc(0);
    let skipping = false;
    let ended = false;
    const sendLine = () => {
      if (!skipping && pending.length) {
        const event = transcript(pending);
        if (event) emit(event);
      }
      pending = Buffer.alloc(0);
      skipping = false;
    };
    stream.on('response', headers => { status = Number(headers[':status']); });
    stream.on('data', (chunk: Buffer) => {
      if (finished) return;
      if (status < 200 || status >= 300) {
        pending = Buffer.concat([pending, chunk.subarray(0, MAX_LINE_BYTES - pending.length)]);
        if (pending.length === MAX_LINE_BYTES) finish({ type: 'error', code: responseError(status, pending) });
        return;
      }
      let start = 0;
      while (start < chunk.length && !finished) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        skipping ||= pending.length + end - start > MAX_LINE_BYTES;
        if (!skipping) pending = Buffer.concat([pending, chunk.subarray(start, end)]);
        if (newline < 0) break;
        sendLine();
        start = newline + 1;
      }
    });
    stream.on('error', lost);
    stream.on('aborted', lost);
    stream.on('close', lost);
    stream.on('end', () => {
      if (finished) return;
      if (stream.rstCode || stream.readableAborted) return lost();
      if (status < 200 || status >= 300) return finish({ type: 'error', code: responseError(status, pending) });
      sendLine();
      if (ended) finish({ type: 'done' }); else lost();
    });
    return {
      write: (bytes: Buffer) => { stream.write(bytes); },
      end: () => { ended = true; stream.end(); },
      abort: () => finish(),
    };
  }
}
