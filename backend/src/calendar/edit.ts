import { AppError, BudgetExhausted } from '../brain/errors';
import { httpStatusOf, type GoogleClient, type SendUpdates } from '../google/client';
import type { CalendarEvent, ConnectionRole, EventDateTime } from '../google/types';
import { isoWithOffset } from '../travel/timezone';
import { sameField, type Change, type Fields } from './history';
import { GOOGLE_ANSWER, type Answer } from './view';

/** What the page sends for an event's fields (the wire shape of EventView, only what changed). */
export interface WireFields {
  title?: string;
  place?: string;
  note?: string;
  time?: { start_ms: number; end_ms: number } | { start_date: string; end_date: string };
  color?: string | null;
  reminders?: Array<{ method: string; minutes: number }> | null;
  busy?: boolean;
  answer?: Answer;
}

/** A time change for a whole series, relative to the week you changed. */
export interface Shift { days: number; minutes: number; length_minutes: number }

export type Op =
  | { op: 'patch'; cal: string; id: string; at: number; etag?: string; set: WireFields; before: WireFields }
  | { op: 'series'; cal: string; id: string; at: number; set: WireFields; shift?: Shift }
  | { op: 'move'; cal: string; id: string; at: number; to: string }
  | { op: 'delete'; cal: string; id: string; at: number; etag?: string }
  | { op: 'create'; cal: string; key: string; at: number; set: WireFields; invite?: boolean; draft?: string };

/** Why one edit didn't happen; the page writes the sentence. */
export type EditError = 'changed' | 'gone' | 'series_days' | 'unsupported' | 'refused' | 'try_again';
export class EditRefused extends Error {
  constructor(public readonly code: EditError) { super(code); }
}

export function editError(err: unknown): EditError {
  if (err instanceof EditRefused) return err.code;
  if (err instanceof BudgetExhausted) return 'try_again';
  const http = httpStatusOf(err);
  if (http === 412) return 'changed';
  if (http === 404 || http === 410) return 'gone';
  if (err instanceof AppError && err.code === 'google_error') return err.retryable ? 'try_again' : 'refused';
  throw err;
}

export function toFields(w: WireFields, tz?: string): Fields {
  const f: Fields = {};
  if (w.title !== undefined) f.summary = w.title;
  if (w.place !== undefined) f.location = w.place;
  if (w.note !== undefined) f.description = w.note;
  if (w.time) {
    const at = (ms: number): EventDateTime => ({ dateTime: new Date(ms).toISOString(), ...(tz ? { timeZone: tz } : {}) });
    if ('start_ms' in w.time) { f.start = at(w.time.start_ms); f.end = at(w.time.end_ms); }
    else { f.start = { date: w.time.start_date }; f.end = { date: w.time.end_date }; }
  }
  if (w.color !== undefined) f.colorId = w.color;
  if (w.reminders !== undefined) f.reminders = w.reminders === null ? { useDefault: true } : { useDefault: false, overrides: w.reminders };
  if (w.busy !== undefined) f.transparency = w.busy ? 'opaque' : 'transparent';
  if (w.answer !== undefined) f.answer = GOOGLE_ANSWER[w.answer];
  return f;
}

/** Google keeps `date` when only `dateTime` is patched, and the other way round: clear the other one. */
export function body(f: Fields): Partial<CalendarEvent> {
  const { answer: _answer, start, end, reminders, ...rest } = f;
  const whole = (t: EventDateTime) => (t.date ? { date: t.date, dateTime: null, timeZone: null } : { ...t, date: null });
  // Google refuses "use the default" while the event's own reminders are still there.
  const own = reminders?.useDefault ? { useDefault: true, overrides: null } : reminders;
  return { ...rest, ...(own ? { reminders: own } : {}), ...(start ? { start: whole(start) } : {}), ...(end ? { end: whole(end) } : {}) } as unknown as Partial<CalendarEvent>;
}

function withAnswer(ev: CalendarEvent, answer: string): Partial<CalendarEvent> {
  if (!ev.attendees?.some((a) => a.self)) throw new EditRefused('unsupported');
  return { attendees: ev.attendees.map((a) => (a.self ? { ...a, responseStatus: answer as 'accepted' } : a)) };
}

/** An answer goes to the organiser even outside Google; everything else only when you say so. */
const updatesFor = (f: Fields, notify: boolean): SendUpdates => (notify ? 'all' : f.answer !== undefined ? 'externalOnly' : 'none');

export async function patchFields(
  g: GoogleClient, role: ConnectionRole, cal: string, id: string, f: Fields, opts: { etag?: string; notify?: boolean; current?: CalendarEvent } = {}
): Promise<CalendarEvent> {
  const patch = body(f);
  if (f.answer !== undefined) Object.assign(patch, withAnswer(opts.current ?? await g.getEvent(role, cal, id), f.answer));
  return g.patchEvent(role, cal, id, patch, updatesFor(f, opts.notify === true), opts.etag);
}

const WEEK = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** "20270104T100000Z" or "20270104", moved. A date without a time moves by days only. */
function shiftStamp(v: string, days: number, minutes: number): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(v);
  if (!m) return null;
  const t = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]! + days, +(m[4] ?? 0), +(m[5] ?? 0) + (m[4] ? minutes : 0), +(m[6] ?? 0)));
  const s = t.toISOString().replace(/[-:]/g, '');
  return m[4] ? s.slice(0, 15) + m[7] : s.slice(0, 8);
}

/**
 * The series' rule moved with its events: the weekdays, the end and the left-out dates. Null
 * when it can't be done simply (e.g. "last Friday of the month" by a day).
 */
export function shiftRule(rules: string[], days: number, minutes = 0): string[] | null {
  if (days === 0 && minutes === 0) return rules;
  const out: string[] = [];
  for (const line of rules) {
    if (!line.startsWith('RRULE:')) {
      const at = line.indexOf(':');
      const moved = line.slice(at + 1).split(',').map((v) => shiftStamp(v, days, minutes));
      if (moved.includes(null)) return null;
      out.push(line.slice(0, at + 1) + moved.join(','));
      continue;
    }
    const parts = line.slice(6).split(';');
    const freq = parts.find((p) => p.startsWith('FREQ='))?.slice(5);
    if (days !== 0 && parts.some((p) => /^BY(MONTHDAY|SETPOS|MONTH|YEARDAY|WEEKNO)=/.test(p))) return null;
    const moved: string[] = [];
    for (const p of parts) {
      if (days !== 0 && p.startsWith('BYDAY=')) {
        const d = p.slice(6).split(',');
        if (freq !== 'WEEKLY' || d.some((x) => !WEEK.includes(x))) return null;
        moved.push(`BYDAY=${d.map((x) => WEEK[(((WEEK.indexOf(x) + days) % 7) + 7) % 7]).join(',')}`);
      } else if (p.startsWith('UNTIL=')) {
        const until = shiftStamp(p.slice(6), days, minutes);
        if (!until) return null;
        moved.push(`UNTIL=${until}`);
      } else moved.push(p);
    }
    out.push(`RRULE:${moved.join(';')}`);
  }
  return out;
}

/** A series' new start and end: the same wall-clock change you made to one week, in the series' own time zone. */
export function shiftSeries(master: CalendarEvent, s: Shift, tz: string): Pick<Fields, 'start' | 'end' | 'recurrence'> {
  const recurrence = shiftRule(master.recurrence ?? [], s.days, s.minutes);
  if (!recurrence) throw new EditRefused('series_days');
  const rule = (s.days !== 0 || s.minutes !== 0) && master.recurrence ? { recurrence } : {};
  if (master.start.date) {
    if (s.minutes !== 0) throw new EditRefused('unsupported');
    const move = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const longer = Math.round(s.length_minutes / 1440);
    return { start: { date: move(master.start.date, s.days) }, end: { date: move(master.end.date!, s.days + longer) }, ...rule };
  }
  const zone = master.start.timeZone ?? tz;
  const wall = (iso: string, minutes: number) => {
    const local = isoWithOffset(Date.parse(iso), zone).slice(0, 19);
    return { dateTime: new Date(Date.parse(`${local}Z`) + minutes * 60_000).toISOString().slice(0, 19), timeZone: zone };
  };
  const by = s.days * 1440 + s.minutes;
  return { start: wall(master.start.dateTime!, by), end: wall(master.end.dateTime!, by + s.length_minutes), ...rule };
}

/** The current value of a field, in the shape history keeps. */
export function currentField(ev: CalendarEvent, key: keyof Fields): unknown {
  return key === 'answer' ? ev.attendees?.find((a) => a.self)?.responseStatus : ev[key as keyof CalendarEvent];
}

/**
 * A wall-clock time from a series edit ("2027-01-04T10:00:00" + zone) as a moment, so it
 * compares with what Google sends back.
 */
export function settle(f: Fields, saved: CalendarEvent): Fields {
  return { ...f, ...(f.start ? { start: saved.start } : {}), ...(f.end ? { end: saved.end } : {}) };
}

/** What "nothing" is for a field, where '' won't do. */
const EMPTY: Partial<Record<keyof Fields, unknown>> = { recurrence: [], transparency: 'opaque', reminders: { useDefault: true }, answer: 'needsAction' };

/** patchFields for a series that moves: keeps its changed weeks (routes.ts moveSeries). */
export type SeriesPatch = typeof patchFields;

/**
 * Undoes or redoes one change. Fields that were changed since are left alone; an event that is
 * gone is skipped. Returns whether it did everything.
 */
export async function revert(g: GoogleClient, c: Change, dir: 'undo' | 'redo', patch: SeriesPatch): Promise<boolean> {
  const remove = async () => { await g.deleteEvent(c.role, c.cal, c.id, 'none'); return true; };
  // Google keeps deleted events for a while under their ID: confirming one brings it back.
  const bring = async () => (await g.patchEvent(c.role, c.cal, c.id, { status: 'confirmed' }, 'none')).status !== 'cancelled';
  try {
    if (c.t === 'create') return dir === 'undo' ? await remove() : await bring();
    if (c.t === 'delete') return dir === 'undo' ? await bring() : await remove();
    if (c.t === 'move') {
      await (dir === 'undo' ? g.moveEvent(c.role, c.to, c.id, c.cal) : g.moveEvent(c.role, c.cal, c.id, c.to));
      return true;
    }
    const current = await g.getEvent(c.role, c.cal, c.id);
    if (current.status === 'cancelled') return false;
    const [from, to] = dir === 'undo' ? [c.b, c.a] : [c.a, c.b];
    const back: Fields = {};
    let all = true;
    for (const k of Object.keys(to) as Array<keyof Fields>) {
      if (sameField(k, currentField(current, k), from[k])) (back as Record<string, unknown>)[k] = to[k] ?? EMPTY[k] ?? (k === 'colorId' ? null : '');
      else if (!sameField(k, currentField(current, k), to[k])) all = false;
    }
    // Half a time would be nonsense: start and end go back together or not at all.
    if ((back.start === undefined) !== (back.end === undefined) && to.start && to.end) { delete back.start; delete back.end; all = false; }
    if (Object.keys(back).length) await (current.recurrence && back.start ? patch : patchFields)(g, c.role, c.cal, c.id, back, { current, ...(current.etag ? { etag: current.etag } : {}) });
    return all;
  } catch (err) {
    const code = editError(err);
    if (code === 'try_again') throw err;
    return false;
  }
}
