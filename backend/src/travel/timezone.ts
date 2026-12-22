/**
 * Returns the UTC time corresponding to 23:59:59 on the date that is
 * `daysAhead` calendar days from `baseDate`, measured in `timezone`.
 *
 * Example: if it's 14:00 UTC in Europe/Berlin (UTC+2), daysAhead=3:
 *   - "today" in Berlin is e.g. 2026-04-10
 *   - target date is 2026-04-13
 *   - 23:59:59 Berlin = 21:59:59 UTC → returned
 */
export function endOfDayInTimezone(baseDate: Date, daysAhead: number, timezone: string): Date {
  try {
    // The local date daysAhead days on ('sv' formats as YYYY-MM-DD).
    const approx = new Date(baseDate.getTime() + daysAhead * 86_400_000);
    const localDate = new Intl.DateTimeFormat('sv', { timeZone: timezone }).format(approx);
    const [y, mo, d] = localDate.split('-').map(Number);
    // 23:59:59 that day as if it were UTC, corrected by the zone's offset at that moment
    // (two passes settle DST edges). The offset comes from full date parts, so zones
    // beyond ±12 h (Pacific/Auckland in summer, Pacific/Kiritimati) come out right.
    const target = Date.UTC(y!, mo! - 1, d!, 23, 59, 59);
    let t = target;
    for (let i = 0; i < 2; i++) t += target - wallAsUtc(t, timezone);
    return new Date(t);
  } catch {
    // Fallback: UTC end of day
    const d = new Date(baseDate);
    d.setDate(d.getDate() + daysAhead);
    d.setUTCHours(23, 59, 59, 999);
    return d;
  }
}

/** The wall-clock time in `timezone` at `epoch`, read as if it were UTC. */
function wallAsUtc(epoch: number, timezone: string): number {
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(epoch))) parts[p.type] = p.value;
  return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour! % 24, +parts.minute!, +parts.second!);
}

/** ISO 8601 with the zone's offset, e.g. "2026-12-22T19:00:00+01:00" (UTC: "+00:00"). */
export function isoWithOffset(epoch: number, timezone: string): string {
  const whole = Math.floor(epoch / 1000) * 1000;
  let local: number;
  try {
    local = wallAsUtc(whole, timezone);
  } catch {
    local = whole;
  }
  const offsetMin = Math.round((local - whole) / 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${new Date(local).toISOString().slice(0, 19)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** Returns "YYYY-MM-DD" for the given date in the given timezone. */
export function localDateStr(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('sv', { timeZone: timezone }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Returns minutes since midnight (0–1439) for the given date in the given timezone. */
export function localMinutesSinceMidnight(date: Date, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')!.value) % 24;
    const m = Number(parts.find((p) => p.type === 'minute')!.value);
    return h * 60 + m;
  } catch {
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

/** Parses "HH:MM" into total minutes since midnight. Returns null if invalid. */
export function parseTimeStr(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Subtracts one calendar day from a YYYY-MM-DD string. */
export function subtractOneDay(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Checks whether a travel period is active right now, considering custom start/end times.
 * @param startDate  YYYY-MM-DD inclusive
 * @param endDate    YYYY-MM-DD inclusive
 * @param customStart  HH:MM on startDate, before which travel hasn't started yet
 * @param customEnd    HH:MM on endDate, at-or-after which travel is over
 */
export function isTravelPeriodActiveNow(
  startDate: string,
  endDate: string,
  customStart: string | null,
  customEnd: string | null,
  todayStr: string,
  nowMinutes: number
): boolean {
  if (todayStr < startDate || todayStr > endDate) return false;
  if (todayStr === startDate && customStart !== null) {
    const mins = parseTimeStr(customStart);
    if (mins !== null && nowMinutes < mins) return false;
  }
  if (todayStr === endDate && customEnd !== null) {
    const mins = parseTimeStr(customEnd);
    if (mins !== null && nowMinutes >= mins) return false;
  }
  return true;
}
