const pad = (value: number) => String(value).padStart(2, '0');

/** Start a time group at the first dated message, a 15-minute gap or a new local day. */
export function shouldShowMessageTime(createdAt: number | undefined, previousCreatedAt?: number): boolean {
  if (!createdAt) return false;
  if (!previousCreatedAt || createdAt - previousCreatedAt >= 15 * 60_000) return true;
  const current = new Date(createdAt);
  const previous = new Date(previousCreatedAt);
  return current.getFullYear() !== previous.getFullYear()
    || current.getMonth() !== previous.getMonth()
    || current.getDate() !== previous.getDate();
}

/** A message's time as shown beside it: `HH:MM` today, `M/D HH:MM` on other days. */
export function formatMessageTime(ms: number | undefined, now: Date = new Date()): string {
  if (!ms) return '';
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

/** A log entry's clock time, `HH:MM:SS`, in the same 24-hour form. */
export function formatClockTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
