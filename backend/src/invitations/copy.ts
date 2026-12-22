import type { CalendarEvent } from '../google/types';
import type { ItemCache } from './store';

/**
 * What the relay copy of a source event looks like. Each field is compared by keyed
 * hash, so an update sends only what changed: a series' start, end and recurrence are
 * never rewritten when unchanged, which keeps the answers given to single weeks.
 */
export const COPY_FEATURE = 'invitations';

/** The description: the event's own page, plus travel info once that exists (PLAN 6.1). */
export function buildDescription(link: string | null, travelInfo: string | null): string {
  return [link, travelInfo].filter((x): x is string => !!x).join('\n\n');
}

export type CopyFields = Partial<Pick<CalendarEvent, 'summary' | 'location' | 'description' | 'start' | 'end' | 'recurrence' | 'transparency' | 'status'>> & {
  attendees?: Array<{ email: string }>;
};

export function seriesFields(cache: ItemCache, inviteAddress: string, zone: string): CopyFields {
  const withZone = (t: ItemCache['start']) =>
    cache.recurrence && t.dateTime && !t.timeZone ? { ...t, timeZone: zone } : t;
  return {
    summary: cache.title,
    location: cache.place,
    description: cache.description ?? buildDescription(cache.link, null),
    start: withZone(cache.start),
    end: withZone(cache.end),
    ...(cache.recurrence ? { recurrence: cache.recurrence } : {}),
    transparency: cache.transparency ?? 'opaque',
    attendees: [{ email: inviteAddress }],
  };
}

/** One changed or cancelled week of a series. */
export function instanceFields(cache: ItemCache): CopyFields {
  if (cache.cancelled) return { status: 'cancelled' };
  return {
    status: 'confirmed', // brings back a week that was cancelled before
    summary: cache.title,
    location: cache.place,
    description: cache.description ?? buildDescription(cache.link, null),
    start: cache.start,
    end: cache.end,
  };
}

export function changedKeys(desired: Record<string, string>, sent: Record<string, string> | null): string[] {
  if (!sent) return Object.keys(desired);
  return Object.keys(desired).filter((k) => desired[k] !== sent[k]);
}
