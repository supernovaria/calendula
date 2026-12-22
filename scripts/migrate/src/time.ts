import type { EventDateTime } from './types';

export const DEFAULT_TZ = 'Europe/Berlin';

/** Offset of `tz` from UTC in minutes at the given instant. */
export function tzOffsetMinutes(instant: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / 60000);
}

/** Midnight at the start of `date` (YYYY-MM-DD) in `tz`, as epoch ms. */
export function zonedMidnight(date: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMinutes(guess, tz) * 60000;
  // One correction step covers DST changes between the guess and the answer.
  t = guess - tzOffsetMinutes(t, tz) * 60000;
  return t;
}

/** Epoch ms of an event boundary; all-day dates are read in `tz`. Undefined when there is no time at all. */
export function toInstant(t: EventDateTime | undefined, tz = DEFAULT_TZ): number | undefined {
  if (!t) return undefined;
  if (t.dateTime) {
    const ms = Date.parse(t.dateTime);
    return Number.isNaN(ms) ? undefined : ms;
  }
  if (t.date) return zonedMidnight(t.date, t.timeZone ?? tz);
  return undefined;
}

/** The [start, end) window of a calendar month in `tz`, as ISO instants. */
export function monthWindow(year: number, month: number, tz = DEFAULT_TZ): { start: string; end: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return {
    start: new Date(zonedMidnight(`${year}-${pad(month)}-01`, tz)).toISOString(),
    end: new Date(zonedMidnight(`${next.y}-${pad(next.m)}-01`, tz)).toISOString(),
  };
}

/** Same moment? Compares dates as dates and date-times as instants. */
export function sameTime(a: EventDateTime | undefined, b: EventDateTime | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.date || b.date) return a.date === b.date;
  return toInstant(a) === toInstant(b);
}
