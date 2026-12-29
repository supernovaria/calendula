import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { httpStatusOf, type GoogleClient } from '../google/client';
import type { CalendarEvent, EventDateTime } from '../google/types';
import { eventKey } from '../travel/run';
import { isoWithOffset } from '../travel/timezone';
import { body } from './edit';
import { sameField, type Fields } from './history';

/**
 * Moving a whole series makes Google forget the weeks you changed or deleted on their own. This
 * keeps them: they're read before the move and put back after it, under the names Google gives
 * them then ("<series>_20270104T090000Z", by when each was due). An undo is a move as well.
 */
export interface Week {
  id: string;
  /** What differed from the series; null = this week was deleted. */
  set: Partial<CalendarEvent> | null;
}

const MINUTE = 60_000;
const KEPT = ['summary', 'location', 'description', 'colorId', 'reminders', 'transparency', 'attendees'] as const;
const NOTHING: Partial<Record<(typeof KEPT)[number], unknown>> = { colorId: null, reminders: { useDefault: true, overrides: null }, transparency: 'opaque', attendees: [] };

/** The clock of the series: minutes since 1970 as its wall shows them. */
const wall = (t: EventDateTime, zone: string) =>
  (t.date ? Date.parse(`${t.date}T00:00:00Z`) : Date.parse(`${isoWithOffset(Date.parse(t.dateTime!), zone).slice(0, 19)}Z`)) / MINUTE;
function moment(minutes: number, zone: string): number {
  const at = minutes * MINUTE;
  const off = (ms: number) => Date.parse(`${isoWithOffset(ms, zone).slice(0, 19)}Z`) - ms;
  const first = at - off(at);
  return at - off(first);
}
const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;

/** How a move from one state of the series to another shifts and renames its weeks. */
export interface Renaming { series: string; zone: string; by: number; allDay: boolean }
export function renaming(before: CalendarEvent, after: CalendarEvent, tz: string): Renaming {
  const zone = before.start.timeZone ?? tz;
  return { series: before.id, zone, by: wall(after.start, zone) - wall(before.start, zone), allDay: !!before.start.date };
}
const movedTo = (r: Renaming, ms: number) => (r.by ? moment(wall({ dateTime: new Date(ms).toISOString() }, r.zone) + r.by, r.zone) : ms);
export function newName(r: Renaming, due: EventDateTime): string {
  if (due.date) return `${r.series}_${new Date(Date.parse(`${due.date}T00:00:00Z`) + r.by * MINUTE).toISOString().slice(0, 10).replace(/-/g, '')}`;
  return `${r.series}_${stamp(movedTo(r, Date.parse(due.dateTime!)))}`;
}

/** The weeks of a series that are different from it. */
export async function changedWeeks(g: GoogleClient, cal: string, master: CalendarEvent): Promise<CalendarEvent[]> {
  const out: CalendarEvent[] = [];
  let pageToken: string | undefined;
  do {
    const page = await g.listEvents('main', cal, {
      singleEvents: 'false', showDeleted: 'true', maxResults: '2500', ...(master.iCalUID ? { iCalUID: master.iCalUID } : {}), ...(pageToken ? { pageToken } : {}),
    });
    out.push(...page.items.filter((ev) => ev.recurringEventId === master.id && ev.originalStartTime));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}

/** What to put back once the series is `after`. A week you gave a time of its own keeps that time. */
export function toPutBack(list: CalendarEvent[], before: CalendarEvent, r: Renaming): Week[] {
  const length = (e: CalendarEvent) => wall(e.end, r.zone) - wall(e.start, r.zone);
  return list.flatMap((ev): Week[] => {
    const id = newName(r, ev.originalStartTime!);
    if (ev.status === 'cancelled') return [{ id, set: null }];
    const set: Record<string, unknown> = {};
    for (const k of KEPT) if (!sameField(k, ev[k], before[k])) set[k] = ev[k] ?? NOTHING[k] ?? '';
    if (!sameField('start', ev.start, ev.originalStartTime) || length(ev) !== length(before)) Object.assign(set, { start: ev.start, end: ev.end });
    return Object.keys(set).length ? [{ id, set: set as Partial<CalendarEvent> }] : [];
  });
}

/** Puts weeks back until done or something fails; returns what's left. Nobody gets an email. */
export async function putBack(g: GoogleClient, cal: string, weeks: Week[], most = Infinity): Promise<{ left: Week[]; error: unknown }> {
  for (let n = 0; n < weeks.length; n++) {
    if (n >= most) return { left: weeks.slice(n), error: null };
    const w = weeks[n]!;
    try {
      if (w.set) await g.patchEvent('main', cal, w.id, body(w.set as Fields), 'none');
      else await g.deleteEvent('main', cal, w.id, 'none');
    } catch (error) {
      const http = httpStatusOf(error);
      // The series no longer has this week, or Google won't take it: go on with the others.
      if (http === undefined || http === 401 || http === 403 || http === 429 || http >= 500) return { left: weeks.slice(n), error };
    }
  }
  return { left: [], error: null };
}

const CHOICES = ['travel_overrides', 'travel_trip_buffers'] as const;

/**
 * Travel choices are kept under a hash of calendar and event, so they're renamed with the
 * event. For a series the weeks are recognised by when they start; `changed` are those that may
 * have a time of their own, which they keep.
 */
export async function moveTravelChoices(s: { sql: Sql; keys: KeyRing }, id: string, from: string, to: string, r?: Renaming, changed: CalendarEvent[] = []): Promise<void> {
  const single = [await eventKey(s, from, id), await eventKey(s, to, id)] as const;
  if (single[0] !== single[1]) for (const t of [...CHOICES, 'travel_quiet']) s.sql.run(`UPDATE OR REPLACE ${t} SET event_key = ? WHERE event_key = ?`, single[1], single[0]);
  const rows = new Map(CHOICES.flatMap((t) => s.sql.all<{ event_key: string; start_ms: number }>(`SELECT event_key, start_ms FROM ${t}`)).map((x) => [x.event_key, x.start_ms]));
  const moves: Array<{ was: string; is: string; by: number }> = [];
  for (const [key, start] of rows) {
    if (await eventKey(s, from, `${id}_${stamp(start)}`) !== key) continue;
    const at = r ? movedTo(r, start) : start;
    moves.push({ was: key, is: await eventKey(s, to, `${id}_${stamp(at)}`), by: at - start });
  }
  for (const ev of r ? changed : []) {
    const was = await eventKey(s, from, ev.id);
    if (!rows.has(was) || moves.some((m) => m.was === was)) continue;
    moves.push({ was, is: await eventKey(s, to, newName(r!, ev.originalStartTime!)), by: 0 });
  }
  // Two steps, so a week never lands on one that hasn't moved yet.
  for (const t of CHOICES) {
    for (const m of moves) s.sql.run(`UPDATE ${t} SET event_key = ?, start_ms = start_ms + ?, end_ms = end_ms + ? WHERE event_key = ?`, `new:${m.is}`, m.by, m.by, m.was);
    for (const m of moves) s.sql.run(`UPDATE OR REPLACE ${t} SET event_key = ? WHERE event_key = ?`, m.is, `new:${m.is}`);
  }
}

/** A week's name after its series moved; null when `id` isn't one of its weeks. */
export function renamedWeek(r: Renaming, id: string): string | null {
  const m = id.startsWith(`${r.series}_`) ? /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(id.slice(r.series.length + 1)) : null;
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  return newName(r, m[4] ? { dateTime: `${date}T${m[4]}:${m[5]}:${m[6]}Z` } : { date });
}
