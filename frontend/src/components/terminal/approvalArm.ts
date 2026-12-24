import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * How long an approval's buttons ignore clicks after they take their place: a
 * click meant for what was under the pointer must not land on a button that
 * just arrived there (Chromium's InputEventActivationProtector does the same
 * for dialogs).
 */
export const APPROVAL_ARM_MS = 400;

/** The wait in force. Unit tests answer at once (setupTests.ts); approvalArm.test.tsx keeps the real wait. */
export const approvalArm = { ms: APPROVAL_ARM_MS };

/**
 * The guard of one approval's buttons, on every surface that answers one. The
 * function it returns says whether a click may answer: only a single click (or
 * a key press), and only once the request has held its place for
 * APPROVAL_ARM_MS. The wait starts when the buttons mount and again whenever
 * `requestKey` changes, so neither the second click of a double click nor a
 * click aimed at the request before answers the next one.
 *
 * `arrived: false` is for a request that was already there when its card
 * mounted (hydrated history): it answers at once.
 */
export function useApprovalArm(requestKey: string | number | undefined, arrived = true): (event: { detail: number }) => boolean {
  const arm = useRef<{ key: string | number | undefined; at: number } | null>(null);
  useLayoutEffect(() => {
    const before = arm.current;
    if (before && before.key === requestKey) return;
    arm.current = { key: requestKey, at: before || arrived ? Date.now() + approvalArm.ms : 0 };
  }, [requestKey, arrived]);
  return useCallback((event) => event.detail <= 1 && arm.current !== null && Date.now() >= arm.current.at, []);
}
