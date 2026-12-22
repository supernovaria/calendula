import type { CalendarEvent, EventDateTime } from '../google/types';
import { epochOf, instanceSuffix } from './time';
import type { RuleInput } from './rules';
import { findEventLink } from './dup';

/**
 * One event from a source, whatever the source kind: a single event, a series (with
 * `recurrence`), or one changed or cancelled week of a series (`masterKey` set).
 * Lives only in memory, except inside the sealed cache.
 */
export interface SourceItem {
  /** Stable within its source: the event ID or iCal UID; "<master>@<suffix>" for one week of a series. */
  key: string;
  masterKey?: string;
  instanceSuffix?: string;
  originalStart?: EventDateTime;
  cancelled: boolean;
  title: string;
  place: string;
  /** The event's page (Luma, Partiful, …): iCal URL, or the first link in the description. */
  link: string | null;
  start: EventDateTime;
  end: EventDateTime;
  recurrence?: string[];
  transparency?: 'opaque' | 'transparent';
  /** Other people on the event (only matters for the Maybe calendar). */
  otherGuests: boolean;
  /** For the Maybe calendar's 5-minute rule: Google's `updated`. */
  updated?: string;
  /** The source's own event ID, for deleting a converted Maybe original. */
  sourceEventId?: string;
  /** Changes when the source event changes (iCal SEQUENCE/LAST-MODIFIED, Google `updated`). */
  version?: string;
  /** Normalized Luma/Partiful event link from the place or description (duplicate guard, dup.ts). */
  eventLink?: string;
}

const FIRST_URL = /https?:\/\/[^\s<>"')]+/;

export function eventLinkOf(...texts: Array<string | null | undefined>): { eventLink?: string } {
  const key = findEventLink(...texts);
  return key ? { eventLink: key } : {};
}

export function itemFromGoogle(e: CalendarEvent, zone: string): SourceItem | null {
  if (!e.id || (!e.start && e.status !== 'cancelled')) return null;
  // Our own relay copies are never a source (a source that is also the relay calendar
  // would otherwise copy its copies, again and again).
  if (e.extendedProperties?.shared?.ch_inv === '1') return null;
  const otherGuests = (e.attendees ?? []).some((a) => !a.self && !(a as { resource?: boolean }).resource);
  const base: SourceItem = {
    key: e.id,
    cancelled: e.status === 'cancelled',
    title: (e.summary ?? '').slice(0, 500),
    place: (e.location ?? '').slice(0, 500),
    link: (FIRST_URL.exec(e.description ?? '')?.[0] ?? null)?.slice(0, 1000) ?? null,
    start: e.start ?? {},
    end: e.end ?? e.start ?? {},
    otherGuests,
    sourceEventId: e.id,
    ...eventLinkOf(e.location, e.description),
    ...(e.updated ? { updated: e.updated, version: e.updated } : {}),
    ...(e.transparency === 'transparent' ? { transparency: 'transparent' as const } : {}),
  };
  if (e.recurringEventId && e.originalStartTime) {
    const suffix = instanceSuffix(e.originalStartTime, zone);
    return { ...base, key: `${e.recurringEventId}@${suffix}`, masterKey: e.recurringEventId, instanceSuffix: suffix, originalStart: e.originalStartTime };
  }
  if (e.recurrence?.length) return { ...base, recurrence: e.recurrence };
  return base;
}

/** Generous upper bounds of one period, so a COUNT series is never called ended too early. */
const PERIOD_MS: Record<string, number> = {
  SECONDLY: 1000, MINUTELY: 60_000, HOURLY: 3600_000, DAILY: 86_400_000, WEEKLY: 7 * 86_400_000,
  MONTHLY: 62 * 86_400_000, YEARLY: 4 * 366 * 86_400_000,
};

/**
 * Whether a series can't have any more occurrences after `now`: UNTIL in the past, or
 * (with the series' first start) COUNT occurrences surely over.
 */
export function seriesEnded(recurrence: string[], now: number, start?: number): boolean {
  for (const line of recurrence) {
    if (!line.startsWith('RRULE')) continue;
    const until = /UNTIL=(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?/.exec(line);
    if (until) {
      const t = Date.UTC(+until[1]!, +until[2]! - 1, +until[3]!, +(until[4] ?? 23), +(until[5] ?? 59), +(until[6] ?? 59));
      if (t >= now) return false;
      continue;
    }
    const count = /COUNT=(\d+)/.exec(line);
    const freq = /FREQ=([A-Z]+)/.exec(line)?.[1] ?? '';
    const interval = Number(/INTERVAL=(\d+)/.exec(line)?.[1] ?? '1') || 1;
    if (!count || start === undefined || !Number.isFinite(start) || !PERIOD_MS[freq]) return false;
    if (start + Number(count[1]) * interval * PERIOD_MS[freq]! >= now) return false;
  }
  return recurrence.some((l) => l.startsWith('RRULE'));
}

export function ruleInput(item: SourceItem, zone: string, now: number): RuleInput {
  const start = epochOf(item.start, zone);
  const end = epochOf(item.end, zone);
  return {
    title: item.title,
    place: item.place,
    start,
    end: Number.isFinite(end) ? end : start,
    allDay: !!item.start.date,
    isSeries: !!item.recurrence,
    ...(item.recurrence ? { ended: seriesEnded(item.recurrence, now, start) } : {}),
    timeZone: item.start.timeZone ?? zone,
  };
}
