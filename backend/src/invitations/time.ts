import type { EventDateTime } from '../google/types';
import type { Weekday } from './rules';

/**
 * Small time helpers for the invitations feature: wall-clock time in a zone, and
 * Google's event times as epoch ms. (The travel feature has its own; kept separate so
 * the two features don't share a file.)
 */
const DAY_NAMES: Record<string, Weekday> = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export interface Wall {
  year: number; month: number; day: number; hour: number; minuteOfHour: number; second: number;
  weekday: Weekday;
  /** Minutes since local midnight. */
  minute: number;
}

export function wallClock(epoch: number, timeZone: string): Wall {
  let tz = timeZone;
  if (!isValidTimeZone(tz)) tz = 'UTC';
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(epoch))) parts[p.type] = p.value;
  const hour = Number(parts.hour);
  const minuteOfHour = Number(parts.minute);
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour, minuteOfHour, second: Number(parts.second),
    weekday: DAY_NAMES[parts.weekday!] ?? 'mon',
    minute: hour * 60 + minuteOfHour,
  };
}

/** Epoch ms of a wall-clock time in a zone (two passes handle DST edges well enough). */
export function zonedToEpoch(y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  if (timeZone === 'UTC' || !isValidTimeZone(timeZone)) return guess;
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const w = wallClock(t, timeZone);
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minuteOfHour, w.second);
    t += guess - asUtc;
  }
  return t;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A Google start/end as epoch ms. All-day dates count from midnight in `fallbackZone`. */
export function epochOf(t: EventDateTime, fallbackZone: string): number {
  if (t.dateTime) {
    const local = LOCAL.exec(t.dateTime);
    if (local) {
      const [, y, mo, d, h, mi, s] = local;
      return zonedToEpoch(+y!, +mo!, +d!, +h!, +mi!, +(s ?? 0), t.timeZone ?? fallbackZone);
    }
    return Date.parse(t.dateTime);
  }
  if (t.date) {
    const [y, mo, d] = t.date.split('-').map(Number);
    return zonedToEpoch(y!, mo!, d!, 0, 0, 0, fallbackZone);
  }
  return NaN;
}

/** The instance-ID suffix Google uses for one occurrence of a series. */
export function instanceSuffix(original: EventDateTime, fallbackZone: string): string {
  if (original.date) return original.date.replace(/-/g, '');
  const iso = new Date(epochOf(original, fallbackZone)).toISOString(); // 2026-12-22T19:00:00.000Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

export const DAY_MS = 86_400_000;
