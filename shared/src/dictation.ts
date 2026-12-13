/**
 * Composer dictation: speech to text through Kiro Voice (KRS TranscribeVoice),
 * relayed by the backend so every runtime's chat can use it. The microphone is
 * on the client; the Kiro access token never leaves the backend.
 *
 * Wire: POST /api/dictation { language } -> { id }; GET /api/dictation/:id/stream (SSE of
 * DictationEvent); POST /api/dictation/:id/audio (DictationAudioChunk);
 * POST /api/dictation/:id/end; DELETE /api/dictation/:id; GET /api/dictation/status.
 * Probe: docs/validation/2026-12-02-kiro-voice-3.8.1-probe.md.
 */

/** 16-bit signed little-endian mono PCM at this rate, end to end. */
export const DICTATION_SAMPLE_RATE = 16000;
/** The client sends one chunk per frame. */
export const DICTATION_FRAME_MS = 200;
/** Bytes of PCM in one full frame. */
export const DICTATION_FRAME_BYTES = (DICTATION_SAMPLE_RATE * 2 * DICTATION_FRAME_MS) / 1000;
/** One chunk may carry at most this many PCM bytes (before base64). */
export const DICTATION_CHUNK_MAX_BYTES = 64 * 1024;
/** A session ends with too_long after this much audio. */
export const DICTATION_MAX_SECONDS = 120;
/** The client stops listening after this much silence. */
export const DICTATION_SILENCE_STOP_MS = 30_000;
/**
 * A lone-modifier hold starts dictation at once; another key or a click within
 * this long (⌥↩ Steer, ⌥-click), or a release within it, was an ordinary press
 * of the modifier, and the dictation it began is cancelled.
 */
export const DICTATION_CHORD_WINDOW_MS = 300;
/**
 * The languages Settings › Runtime & model › Chats offers to fix dictation to.
 * One fixed language is fastest (final ~0.25 s after the audio); Mandarin also
 * takes English and mixed Mandarin and English (probe 2026-12-03).
 */
export const DICTATION_LANGUAGES = [
  { code: 'zh-CN', label: 'Mandarin', note: 'also takes English' },
  { code: 'en-US', label: 'English' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
  { code: 'es-US', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'hi-IN', label: 'Hindi' },
] as const;
export type DictationLanguageCode = typeof DICTATION_LANGUAGES[number]['code'];
/** 'auto' identifies the language among DICTATION_AUTO_LANGUAGES as you speak. */
export type DictationLanguage = 'auto' | DictationLanguageCode;
/**
 * Automatic: Transcribe identifies among at most five named languages, one
 * dialect each. These five were all identified right in the probe; final ~0.6-1.15 s.
 */
export const DICTATION_AUTO_LANGUAGES: readonly DictationLanguageCode[] = ['zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'es-US'];
/** Owner 2026-12-03: automatic by default, fixed to one language only to go faster. */
export const DICTATION_DEFAULT_LANGUAGE: DictationLanguage = 'auto';

export function isDictationLanguage(value: unknown): value is DictationLanguage {
  return value === 'auto' || DICTATION_LANGUAGES.some((language) => language.code === value);
}

/**
 * Why dictation failed or is unavailable. Branch on these, never on text.
 * mic_blocked is client-only (getUserMedia refused).
 */
export const DICTATION_ERROR_CODES = [
  'not_enabled',      // KRS: voice is not enabled for this Kiro account
  'sign_in',          // no usable Kiro sign-in in kiro-cli (missing, expired, refused)
  'mic_blocked',      // the browser or OS refused the microphone
  'connection_lost',  // network or upstream failure mid-session
  'busy',             // KRS throttled (429) or quota (402)
  'too_long',         // DICTATION_MAX_SECONDS reached
  'unavailable',      // anything else: unsupported region, kiro-cli store unreadable, server error
] as const;
export type DictationErrorCode = typeof DICTATION_ERROR_CODES[number];

export function isDictationErrorCode(value: unknown): value is DictationErrorCode {
  return typeof value === 'string' && (DICTATION_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * One SSE event of GET /api/dictation/:id/stream. A partial is replaced by the
 * next partial or final with the same resultId; a final is committed text.
 * done ends the stream after the last final; error ends it early.
 */
export type DictationEvent =
  | { type: 'partial'; resultId: string; text: string }
  | { type: 'final'; resultId: string; text: string }
  | { type: 'error'; code: DictationErrorCode }
  | { type: 'done' };

/** POST /api/dictation/:id/audio body. seq starts at 0 and increases by 1. */
export interface DictationAudioChunk {
  seq: number;
  /** base64 of 16 kHz s16le mono PCM, at most DICTATION_CHUNK_MAX_BYTES decoded. */
  pcm: string;
}

/** GET /api/dictation/status. available false carries why. */
export interface DictationStatus {
  available: boolean;
  code?: DictationErrorCode;
}

/** POST /api/dictation body; a missing language is DICTATION_DEFAULT_LANGUAGE. */
export interface DictationStartRequest {
  language?: DictationLanguage;
}

/** POST /api/dictation response. */
export interface DictationStartResponse {
  id: string;
}

/** Error responses of the dictation routes: { error, code }. */
export interface DictationErrorResponse {
  error: string;
  code: DictationErrorCode;
}

/**
 * Window CustomEvent the dictation shortcut dispatches; the composer's
 * dictation controller listens for it. detail: DictationShortcutDetail.
 */
export const DICTATION_SHORTCUT_EVENT = 'michi:dictation-shortcut';
export interface DictationShortcutDetail {
  /** hold: press starts, release ends. toggle: each press flips. cancel: Esc. */
  action: 'start' | 'stop' | 'toggle' | 'cancel';
}
