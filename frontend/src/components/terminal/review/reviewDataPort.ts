import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReviewFileDiff, ReviewSource, ReviewSourceRef } from 'michi-shared';
import type { ReviewPaneSource } from '../../../state/paneItems';
import { HttpResponseError } from '../../../services/api/httpError';
import { fetchReviewFile, fetchReviewSource, ReviewApiError } from '../../../services/api/review';

/**
 * How the Review pane reads a source: the review client (services/api/review.ts)
 * as DEFAULT_REVIEW_DATA_PORT, or a `ReviewDataContext` provider. The pane makes
 * no requests of its own.
 */
export interface ReviewDataPort {
  /** Files, threads and CR metadata. A CR given without a pair reads base..latest; the answer's `ref` carries the pair. */
  loadSource(source: ReviewPaneSource, signal: AbortSignal): Promise<ReviewSource>;
  /** One file with full context; whitespace is DiffView's to fold, so one read serves both. */
  loadFileDiff(ref: ReviewSourceRef, path: string, signal: AbortSignal): Promise<ReviewFileDiff>;
  /**
   * The answer already held for this source, if any: a remount or a return to it renders loaded in its
   * first frame, with no Loading one between two loaded states (MO-01, ST-14).
   */
  peekSource?(source: ReviewPaneSource): ReviewSource | undefined;
  /** The diff already held for this file, if any; see `peekSource`. */
  peekFileDiff?(ref: ReviewSourceRef, path: string): ReviewFileDiff | undefined;
}

/** How long an answer is reused: long enough that crossing the sheet breakpoint or reopening a file costs nothing. */
export const REVIEW_DATA_TTL_MS = 60_000;
const answers = new Map<string, { at: number; value: Promise<unknown>; settled?: unknown }>();

/** One answer per key for REVIEW_DATA_TTL_MS; a failed read is not kept, and an aborted caller doesn't abort the shared read. */
function cached<T>(key: string, signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  const hit = answers.get(key);
  const now = Date.now();
  let value: Promise<T>;
  if (hit && now - hit.at < REVIEW_DATA_TTL_MS) value = hit.value as Promise<T>;
  else {
    value = read();
    const entry: { at: number; value: Promise<unknown>; settled?: unknown } = { at: now, value };
    answers.set(key, entry);
    value.then(
      (settled) => { if (answers.get(key) === entry) entry.settled = settled; },
      () => { if (answers.get(key) === entry) answers.delete(key); },
    );
  }
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    value.then(resolve, reject);
  });
}

/** The settled answer under `key`, while it is still reused. */
function peek<T>(key: string): T | undefined {
  const hit = answers.get(key);
  return hit && 'settled' in hit && Date.now() - hit.at < REVIEW_DATA_TTL_MS ? hit.settled as T : undefined;
}

/** Drops cached answers: a CR's after Send wrote to it, or all of them. */
export function invalidateReviewData(crId?: string): void {
  for (const key of [...answers.keys()]) if (!crId || key.includes(`"crId":"${crId}"`)) answers.delete(key);
}

const sourceKey = (source: ReviewPaneSource) => `source:${JSON.stringify(source)}`;
const fileKey = (ref: ReviewSourceRef, path: string) => `file:${JSON.stringify(ref)}:${path}`;

/**
 * The review client's reads. A CR's answers are shared between the pane's mounts (the sheet and the
 * side-by-side pair remount it) because review service is slow; local sources are fast and change under an agent,
 * so they are read each time.
 */
const DEFAULT_REVIEW_DATA_PORT: ReviewDataPort = {
  loadSource: (source, signal) => (source.kind === 'cr'
    ? cached(sourceKey(source), signal, () => fetchReviewSource(source))
    : fetchReviewSource(source, signal)),
  loadFileDiff: (ref, path, signal) => (ref.kind === 'cr'
    ? cached(fileKey(ref, path), signal, () => fetchReviewFile(ref, path))
    : fetchReviewFile(ref, path, signal)),
  peekSource: (source) => (source.kind === 'cr' ? peek<ReviewSource>(sourceKey(source)) : undefined),
  peekFileDiff: (ref, path) => (ref.kind === 'cr' ? peek<ReviewFileDiff>(fileKey(ref, path)) : undefined),
};

export const ReviewDataContext = createContext<ReviewDataPort | null>(null);

export function useReviewDataPort(): ReviewDataPort {
  return useContext(ReviewDataContext) ?? DEFAULT_REVIEW_DATA_PORT;
}

export type ReviewLoad<T> =
  | { phase: 'loading' }
  | { phase: 'loaded'; value: T }
  /** No answer: no client, the backend could not be reached or has no review routes, or review provider is not there. Never shown as an empty review. */
  | { phase: 'unavailable'; retry: () => void }
  /** `code`: the review route's (auth_expired: the user's Authentication session is gone). */
  | { phase: 'failed'; status: number; message: string; code?: string; retry: () => void };

/** A failed read as the pane shows it: an answer that says why is failed; no answer, or no way to read here, is not loaded. */
function loadOfError<T>(error: unknown, retry: () => void): ReviewLoad<T> {
  if (error instanceof ReviewApiError) {
    if (error.code === 'unavailable' || error.code === 'unsupported') return { phase: 'unavailable', retry };
    return { phase: 'failed', status: error.status, message: error.message, code: error.code, retry };
  }
  if (error instanceof HttpResponseError) return { phase: 'failed', status: error.status, message: error.message, ...(error.code ? { code: error.code } : {}), retry };
  return { phase: 'unavailable', retry };
}

/**
 * One request per `key`, dropped when the key changes or the pane unmounts.
 * A null key or a missing client is unavailable. An answer `peek` already
 * holds is loaded from the first render, with no request.
 */
function useReviewRequest<T>(key: string | null, run: ((signal: AbortSignal) => Promise<T>) | null, peekHeld: (() => T | undefined) | null): ReviewLoad<T> {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string | null; attempt: number; load: ReviewLoad<T> }>({ key: null, attempt: -1, load: { phase: 'loading' } });
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const live = key !== null && run !== null;

  useEffect(() => {
    if (!live || !run) return undefined;
    const held = peekHeld?.();
    if (held !== undefined) {
      setState({ key, attempt, load: { phase: 'loaded', value: held } });
      return undefined;
    }
    const controller = new AbortController();
    setState({ key, attempt, load: { phase: 'loading' } });
    run(controller.signal).then(
      (value) => { if (!controller.signal.aborted) setState({ key, attempt, load: { phase: 'loaded', value } }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ key, attempt, load: loadOfError<T>(error, retry) });
      },
    );
    return () => controller.abort();
    // `run` and `peekHeld` are rebuilt every render; the key names what they read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, live, retry]);

  if (!live) return { phase: 'unavailable', retry };
  if (state.key === key && state.attempt === attempt) return state.load;
  // Until the effect for this key and attempt runs, the old answer is not this one's; a held one is.
  const held = peekHeld?.();
  return held !== undefined ? { phase: 'loaded', value: held } : { phase: 'loading' };
}

export function useReviewSource(port: ReviewDataPort | null, source: ReviewPaneSource, sourceKey: string): ReviewLoad<ReviewSource> {
  return useReviewRequest(
    port ? sourceKey : null,
    port ? (signal) => port.loadSource(source, signal) : null,
    port?.peekSource ? () => port.peekSource!(source) : null,
  );
}

export function useReviewFileDiff(
  port: ReviewDataPort | null,
  ref: ReviewSourceRef | null,
  refKey: string | null,
  path: string | null,
): ReviewLoad<ReviewFileDiff> | null {
  const key = port && ref && refKey && path ? `${refKey}\0${path}` : null;
  const load = useReviewRequest(
    key,
    port && ref && path ? (signal) => port.loadFileDiff(ref, path, signal) : null,
    port?.peekFileDiff && ref && path ? () => port.peekFileDiff!(ref, path) : null,
  );
  return path ? load : null;
}
