import type { CalendarEvent, CalendarListEntry } from '../google/types';

/** One event as the calendar page gets it: only what it shows or edits. */
export interface EventView {
  cal: string;
  id: string;
  etag: string | null;
  title: string;
  place: string;
  note: string;
  /** Timed: epoch ms. All-day: null, and the dates (`end_date` is the day after the last). */
  start_ms: number | null;
  end_ms: number | null;
  start_date: string | null;
  end_date: string | null;
  /** The series it belongs to. */
  series: string | null;
  color: string | null;
  /** null = the calendar's own reminders. */
  reminders: Array<{ method: string; minutes: number }> | null;
  busy: boolean;
  /** Your answer when you're a guest. */
  answer: 'yes' | 'maybe' | 'no' | 'none' | null;
  /** Other people on it. */
  guests: number;
  /** Someone else's: only your answer, colour, reminders and busy/free are yours to change. */
  locked: boolean;
  /** Nothing can change (a calendar you only read, a birthday). */
  read_only: boolean;
  link: string | null;
  /** A block Calendula made: which event it belongs to (`key`) and which leg. */
  block: { of: string; leg: string } | null;
  key?: string;
  travel?: { mode: string; /** Minutes to be early for this trip; null = the usual. */ buffer: number | null; quiet: boolean };
}

const ANSWERS = { accepted: 'yes', tentative: 'maybe', declined: 'no', needsAction: 'none' } as const;
export const GOOGLE_ANSWER = { yes: 'accepted', maybe: 'tentative', no: 'declined', none: 'needsAction' } as const;
export type Answer = keyof typeof GOOGLE_ANSWER;

export const EVENT_FIELDS = 'nextPageToken,items(id,etag,status,summary,location,description,start,end,recurringEventId,colorId,'
  + 'reminders,transparency,attendees(self,resource,responseStatus,organizer),guestsCanModify,organizer(self),eventType,htmlLink,'
  + 'extendedProperties/private)';

export function eventView(ev: CalendarEvent, cal: CalendarListEntry | { id: string; accessRole: string }): EventView {
  const me = ev.attendees?.find((a) => a.self);
  const p = ev.extendedProperties?.private;
  const [of, leg] = p?.ch_feature === 'travel' ? (p.ch_ref ?? '').split('|') : [];
  const writable = cal.accessRole === 'owner' || cal.accessRole === 'writer';
  const answer = me && !ev.organizer?.self ? ANSWERS[me.responseStatus ?? 'needsAction'] : null;
  return {
    cal: cal.id, id: ev.id, etag: ev.etag ?? null,
    title: ev.summary ?? '', place: ev.location ?? '', note: ev.description ?? '',
    start_ms: ev.start.dateTime ? Date.parse(ev.start.dateTime) : null,
    end_ms: ev.start.dateTime ? Date.parse(ev.end.dateTime ?? ev.start.dateTime) : null,
    start_date: ev.start.date ?? null, end_date: ev.start.date ? ev.end.date ?? null : null,
    series: ev.recurringEventId ?? null,
    color: ev.colorId ?? null,
    reminders: !ev.reminders || ev.reminders.useDefault ? null : (ev.reminders.overrides ?? []).map(({ method, minutes }) => ({ method, minutes })),
    busy: ev.transparency !== 'transparent',
    answer,
    guests: (ev.attendees ?? []).filter((a) => !a.self && !a.resource).length,
    locked: answer !== null && ev.guestsCanModify !== true,
    read_only: !writable || (ev.eventType !== undefined && ev.eventType !== 'default'),
    link: ev.htmlLink ?? null,
    block: of && leg ? { of, leg } : null,
  };
}
