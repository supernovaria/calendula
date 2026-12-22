import type { CalendarClient } from './google';
import { keyHash, MARK, MARK_FLAG, oldKey } from './hash';
import { toInstant } from './time';
import type { CalendarEvent, SourceCalendar } from './types';

export type WriteMode = 'insert' | 'import';

export type SkipReason =
  | 'outsideWindow' // Daily Agenda: not in the copied month
  | 'notEnded' // Travel: still ahead (the app regenerates it)
  | 'seriesEnded' // recurring series whose last occurrence is past
  | 'excluded' // on the exclude list (goes to another source later)
  | 'unsupportedType' // birthdays, working location, out of office, focus time
  | 'noTime' // no usable start/end
  | 'exceptionOfSkippedSeries';

export interface ExceptionItem {
  key: string;
  oldId: string;
  action: 'patch' | 'cancel';
  event: CalendarEvent;
}

export interface PlanItem {
  key: string;
  oldId: string;
  kind: 'single' | 'series';
  mode: WriteMode;
  event: CalendarEvent;
  exceptions: ExceptionItem[];
}

export interface Note {
  kind: string;
  oldId: string;
  summary: string;
  detail?: string;
}

export interface SourcePlan {
  source: SourceCalendar;
  items: PlanItem[];
  skipped: { reason: SkipReason; oldId: string; summary: string; series: boolean }[];
  /** Deleted one-off events seen in the old calendar (ignored). */
  deletedSeen: number;
  notes: Note[];
}

export interface PlanContext {
  old: CalendarClient;
  oldEmail: string;
  newEmail: string;
  now: number;
  excludeSeriesTitles: string[];
  hugeDescriptionChars: number;
}

const SKIP_TYPES = new Set(['birthday', 'workingLocation', 'outOfOffice', 'focusTime']);

/** Case-insensitive "title contains", with `/regex/` entries allowed. */
export function matchesExclude(summary: string | undefined, patterns: string[]): boolean {
  const title = (summary ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!title) return false;
  return patterns.some((p) => {
    const re = /^\/(.+)\/([a-z]*)$/.exec(p);
    if (re) return new RegExp(re[1]!, re[2]!.includes('i') ? re[2] : `${re[2]}i`).test(title);
    return title.includes(p.toLowerCase().replace(/\s+/g, ' ').trim());
  });
}

export function isOwned(ev: CalendarEvent, sourceCalendarId: string, oldEmail: string): boolean {
  const org = ev.organizer;
  if (!org || org.self) return true;
  const email = (org.email ?? '').toLowerCase();
  return email === '' || email === oldEmail.toLowerCase() || email === sourceCalendarId.toLowerCase();
}

export async function planSource(ctx: PlanContext, source: SourceCalendar): Promise<SourcePlan> {
  const all = await ctx.old.listAll(source.oldId);
  const calendarId = source.oldId === 'primary' ? ctx.oldEmail : source.oldId;
  const out: SourcePlan = { source, items: [], skipped: [], deletedSeen: 0, notes: [] };
  const title = (e: CalendarEvent) => e.summary ?? '(no title)';

  const masters = new Map<string, CalendarEvent>();
  const exceptionsOf = new Map<string, CalendarEvent[]>();
  const singles: CalendarEvent[] = [];
  for (const ev of all) {
    if (!ev.id) continue;
    if (ev.recurringEventId) {
      const list = exceptionsOf.get(ev.recurringEventId) ?? [];
      list.push(ev);
      exceptionsOf.set(ev.recurringEventId, list);
    } else if (ev.recurrence?.length) {
      if (ev.status === 'cancelled') out.deletedSeen++;
      else masters.set(ev.id, ev);
    } else if (ev.status === 'cancelled') {
      out.deletedSeen++;
    } else {
      singles.push(ev);
    }
  }

  // Exceptions whose series isn't in this calendar: copy the changed ones as one-offs.
  for (const [masterId, list] of exceptionsOf) {
    if (masters.has(masterId)) continue;
    // The series itself was deleted: its weeks go with it.
    if (all.some((e) => e.id === masterId)) continue;
    for (const ex of list) {
      if (ex.status === 'cancelled') continue;
      out.notes.push({ kind: 'orphanException', oldId: ex.id!, summary: title(ex), detail: 'changed week of a series not in this calendar; copied as a one-off' });
      const { recurringEventId: _r, originalStartTime: _o, ...rest } = ex;
      singles.push(rest);
    }
  }

  const mode = (ev: CalendarEvent): WriteMode => (isOwned(ev, calendarId, ctx.oldEmail) ? 'insert' : 'import');

  const checkKind = (ev: CalendarEvent, series: boolean): boolean => {
    const type = ev.eventType ?? 'default';
    if (SKIP_TYPES.has(type)) {
      out.skipped.push({ reason: 'unsupportedType', oldId: ev.id!, summary: `${title(ev)} [${type}]`, series });
      return false;
    }
    if (toInstant(ev.start) === undefined || toInstant(ev.end) === undefined) {
      out.skipped.push({ reason: 'noTime', oldId: ev.id!, summary: title(ev), series });
      out.notes.push({ kind: 'noTime', oldId: ev.id!, summary: title(ev), detail: 'no usable start or end; not copied' });
      return false;
    }
    return true;
  };

  const noteOdd = (ev: CalendarEvent, _m: WriteMode) => {
    const others = (ev.attendees ?? []).filter((a) => !isSelf(a.email, ctx, calendarId) && !a.self && !a.resource);
    if (others.length) out.notes.push({ kind: 'attendees', oldId: ev.id!, summary: title(ev), detail: `${others.length} other guest(s); removed from the copy (count noted in its description)` });
    if ((ev.description ?? '').length > ctx.hugeDescriptionChars) out.notes.push({ kind: 'hugeDescription', oldId: ev.id!, summary: title(ev), detail: `${ev.description!.length} characters` });
    if (ev.attachments?.length) out.notes.push({ kind: 'attachmentsNotCopied', oldId: ev.id!, summary: title(ev), detail: `${ev.attachments.length} attachment(s)` });
    if (ev.conferenceData || ev.hangoutLink) out.notes.push({ kind: 'videoLinkNotCopied', oldId: ev.id!, summary: title(ev) });
    if (ev.eventType === 'fromGmail') out.notes.push({ kind: 'fromGmail', oldId: ev.id!, summary: title(ev), detail: 'created from Gmail; copied as a normal event' });
  };

  // ---- one-offs ----
  for (const ev of singles) {
    if (!checkKind(ev, false)) continue;
    const start = toInstant(ev.start)!;
    const end = toInstant(ev.end)!;
    if (source.rule === 'window') {
      const w = source.window!;
      if (!(start < Date.parse(w.end) && end > Date.parse(w.start))) {
        out.skipped.push({ reason: 'outsideWindow', oldId: ev.id!, summary: title(ev), series: false });
        continue;
      }
    } else if (source.rule === 'endedOnly' && end > ctx.now) {
      out.skipped.push({ reason: 'notEnded', oldId: ev.id!, summary: title(ev), series: false });
      continue;
    }
    if (matchesExclude(ev.summary, ctx.excludeSeriesTitles)) {
      out.notes.push({ kind: 'oneOffMatchesExcludeList', oldId: ev.id!, summary: title(ev), detail: 'one-off event, so copied anyway' });
    }
    const m = mode(ev);
    noteOdd(ev, m);
    out.items.push({ key: oldKey(source.key, ev.id!), oldId: ev.id!, kind: 'single', mode: m, event: ev, exceptions: [] });
  }

  // ---- series ----
  const nowIso = new Date(ctx.now).toISOString();
  for (const [id, ev] of masters) {
    const exs = exceptionsOf.get(id) ?? [];
    const skip = (reason: SkipReason) => {
      out.skipped.push({ reason, oldId: id, summary: title(ev), series: true });
      for (const ex of exs) out.skipped.push({ reason: 'exceptionOfSkippedSeries', oldId: ex.id!, summary: title(ex), series: false });
    };
    if (matchesExclude(ev.summary, ctx.excludeSeriesTitles)) {
      skip('excluded');
      continue;
    }
    if (!checkKind(ev, true)) {
      for (const ex of exs) out.skipped.push({ reason: 'exceptionOfSkippedSeries', oldId: ex.id!, summary: title(ex), series: false });
      continue;
    }
    const upcoming = await ctx.old.instances(source.oldId, id, { timeMin: nowIso, maxResults: 1 });
    if (upcoming.length === 0) {
      skip('seriesEnded');
      continue;
    }
    if (source.rule === 'endedOnly') {
      skip('notEnded');
      continue;
    }
    if (source.rule === 'window') {
      const w = source.window!;
      const inWindow = await ctx.old.instances(source.oldId, id, { timeMin: w.start, timeMax: w.end, maxResults: 1 });
      if (inWindow.length === 0) {
        skip('outsideWindow');
        continue;
      }
    }
    const m = mode(ev);
    noteOdd(ev, m);
    const exceptions: ExceptionItem[] = exs
      .filter((ex) => ex.originalStartTime)
      .map((ex) => ({ key: oldKey(source.key, ex.id!), oldId: ex.id!, action: ex.status === 'cancelled' ? 'cancel' : 'patch', event: ex }));
    for (const ex of exs) {
      if (!ex.originalStartTime) out.notes.push({ kind: 'exceptionWithoutOriginalTime', oldId: ex.id!, summary: title(ex), detail: 'not applied' });
    }
    out.items.push({ key: oldKey(source.key, id), oldId: id, kind: 'series', mode: m, event: ev, exceptions });
  }

  return out;
}

function isSelf(email: string | undefined, ctx: PlanContext, calendarId: string): boolean {
  const e = (email ?? '').toLowerCase();
  return e === ctx.oldEmail.toLowerCase() || e === ctx.newEmail.toLowerCase() || e === calendarId.toLowerCase();
}

export const GUEST_LINE = 'Guests on the original: ';
export const ORGANIZER_LINE = 'Organized by: ';
export const guestLine = (n: number) => `${GUEST_LINE}${n}`;

/** Fields copied onto the new event. Old private/shared extended properties are dropped on purpose. */
export function buildNewEvent(ev: CalendarEvent, m: WriteMode, key: string, selfEmails: string[]): CalendarEvent {
  const self = new Set(selfEmails.map((e) => e.toLowerCase()));
  const out: CalendarEvent = {};
  const copy = <K extends keyof CalendarEvent>(k: K) => {
    if (ev[k] !== undefined) out[k] = ev[k];
  };
  (['summary', 'description', 'location', 'start', 'end', 'colorId', 'transparency', 'visibility', 'source', 'guestsCanInviteOthers', 'guestsCanModify', 'guestsCanSeeOtherGuests'] as const).forEach(copy);
  if (ev.status === 'tentative') out.status = 'tentative';
  if (ev.recurrence?.length) out.recurrence = [...ev.recurrence];
  if (ev.reminders) out.reminders = ev.reminders.useDefault ? { useDefault: true } : { useDefault: false, overrides: ev.reminders.overrides ?? [] };
  // Guests are never copied: a copy must not land in anyone else's calendar. Only their number is kept.
  const others = (ev.attendees ?? []).filter((a) => !a.self && !a.resource && !self.has((a.email ?? '').toLowerCase())).length;
  if (others) out.description = `${ev.description ? `${ev.description}\n\n` : ''}${guestLine(others)}`;
  if (m === 'import') {
    // Someone else's event: Google refuses to import it into a calendar that isn't organizer or guest
    // (participantIsNeitherOrganizerNorAttendee), so it is created as the new account's own event instead,
    // with a note naming the original organizer. Like any copy, it won't follow the organizer's later changes.
    const who = ev.organizer?.displayName || ev.organizer?.email;
    if (who) out.description = `${out.description ? `${out.description}\n\n` : ''}${ORGANIZER_LINE}${who}`;
  }
  out.extendedProperties = { private: { [MARK_FLAG]: '1', [MARK]: keyHash(key) } };
  return out;
}

/** Fields applied to one week of a copied series. */
export function buildExceptionPatch(ex: CalendarEvent, key: string): CalendarEvent {
  const out: CalendarEvent = {};
  for (const k of ['summary', 'description', 'location', 'start', 'end', 'colorId', 'transparency', 'visibility'] as const) {
    if (ex[k] !== undefined) (out as Record<string, unknown>)[k] = ex[k];
  }
  if (ex.status === 'tentative') out.status = 'tentative';
  if (ex.reminders) out.reminders = ex.reminders.useDefault ? { useDefault: true } : { useDefault: false, overrides: ex.reminders.overrides ?? [] };
  out.extendedProperties = { private: { [MARK_FLAG]: '1', [MARK]: keyHash(key) } };
  return out;
}
