/**
 * Runs `fn` once the browser has painted the current frame: a frame callback
 * runs just before the paint, and a task it queues runs after it. Lets a cheap
 * visible change (the phone drawer leaving) reach the screen before the heavy
 * work it led to (rendering the conversation it chose). Returns a cancel.
 */
export function afterNextPaint(fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => { timer = setTimeout(fn, 0); });
  return () => {
    cancelAnimationFrame(frame);
    if (timer !== undefined) clearTimeout(timer);
  };
}
