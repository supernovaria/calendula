/**
 * Times the way the UI writes them (UI-DESIGN 5): "14:05", "Yesterday", "Dec 19".
 * Always 24-hour, English month and weekday names, the browser's time zone.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY = 24 * 3600_000;

const pad = (n: number) => String(n).padStart(2, '0');

export function hhmm(ms: number | Date): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Whole calendar days from `now`'s day to `ms`'s day (negative = past). */
export function dayDiff(ms: number, now: number): number {
  return Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
}

export function monthDay(ms: number, now: number = Date.now()): string {
  const d = new Date(ms);
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

/** For past moments in lists (the log): today "14:05", "Yesterday", else "Dec 19". */
export function whenPast(ms: number, now: number = Date.now()): string {
  const diff = dayDiff(ms, now);
  if (diff === 0) return hhmm(ms);
  if (diff === -1) return 'Yesterday';
  return monthDay(ms, now);
}

/** For an event time: "today 19:00", "tomorrow 19:00", "Sat 14:00" within a week, else "Dec 28 19:00". */
export function whenEvent(ms: number, now: number = Date.now()): string {
  const diff = dayDiff(ms, now);
  if (diff === 0) return `today ${hhmm(ms)}`;
  if (diff === 1) return `tomorrow ${hhmm(ms)}`;
  if (diff > 1 && diff < 7) return `${WEEKDAYS[new Date(ms).getDay()]} ${hhmm(ms)}`;
  return `${monthDay(ms, now)} ${hhmm(ms)}`;
}

/** "since Dec 18" / "since 09:12" / "since yesterday". */
export function since(ms: number, now: number = Date.now()): string {
  const diff = dayDiff(ms, now);
  if (diff === 0) return `since ${hhmm(ms)}`;
  if (diff === -1) return 'since yesterday';
  return `since ${monthDay(ms, now)}`;
}

/** Whole days between two moments, rounded down. */
export function daysBetween(from: number, to: number): number {
  return Math.max(0, Math.floor((to - from) / DAY));
}
