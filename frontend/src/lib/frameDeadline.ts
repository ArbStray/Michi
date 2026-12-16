/**
 * How long a wait that retries on animation frames may go on. A wait counts
 * time, not frames: a ProMotion display draws 120 frames a second, so "90
 * frames" is 1.5s at 60Hz and 0.75s there. Start it when the wait starts and
 * ask it before each retry.
 */
export function frameDeadline(ms: number): () => boolean {
  const end = performance.now() + ms;
  return () => performance.now() < end;
}
