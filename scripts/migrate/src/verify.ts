import type { CalendarClient } from './google';
import { keyHash, MARK } from './hash';
import { markerIndex, type TargetResolution } from './execute';
import { GUEST_LINE, ORGANIZER_LINE } from './plan';
import type { SourcePlan } from './plan';
import type { State } from './state';
import { sameTime } from './time';
import type { CalendarEvent } from './types';

export interface CalendarCheck {
  key: string;
  planned: number; // events and series the plan says to copy
  inState: number;
  inNewCalendar: number; // events and series carrying our marker
  missing: { oldId: string; summary: string }[];
  extra: number; // marked events no planned item accounts for
}

export interface Mismatch {
  sourceKey: string;
  oldId: string;
  summary: string;
  fields: string[];
}

export interface VerifyResult {
  calendars: CalendarCheck[];
  sampled: number;
  mismatches: Mismatch[];
}

const norm = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : v);

/** Field-by-field comparison of an old event and its copy; returns the names of fields that differ. */
export function compareEvents(oldEv: CalendarEvent, newEv: CalendarEvent): string[] {
  const diff: string[] = [];
  for (const f of ['summary', 'location', 'colorId'] as const) {
    if (norm(oldEv[f]) !== norm(newEv[f])) diff.push(f);
  }
  // The copy may end with the guest-count and/or organizer lines the script added, in either order.
  const desc = (newEv.description ?? '').replace(new RegExp(`(?:(?:\\n\\n)?(?:${GUEST_LINE}\\d+|${ORGANIZER_LINE}[^\\n]+))+$`), '');
  if (norm(oldEv.description) !== norm(desc)) diff.push('description');
  if ((oldEv.transparency ?? 'opaque') !== (newEv.transparency ?? 'opaque')) diff.push('transparency');
  if ((oldEv.visibility ?? 'default') !== (newEv.visibility ?? 'default')) diff.push('visibility');
  for (const f of ['start', 'end'] as const) {
    const a = oldEv[f];
    const b = newEv[f];
    if (!!a?.date !== !!b?.date) diff.push(`${f} (all-day vs timed)`);
    else if (!sameTime(a, b)) diff.push(f);
    else if (a?.dateTime && (a.timeZone ?? '') !== (b?.timeZone ?? '') && a.timeZone && b?.timeZone) diff.push(`${f}.timeZone`);
  }
  if (JSON.stringify(oldEv.recurrence ?? []) !== JSON.stringify(newEv.recurrence ?? [])) diff.push('recurrence');
  const r = (e: CalendarEvent) =>
    e.reminders?.useDefault !== false
      ? 'default'
      : JSON.stringify([...(e.reminders.overrides ?? [])].sort((x, y) => x.minutes - y.minutes || x.method.localeCompare(y.method)));
  if (r(oldEv) !== r(newEv)) diff.push('reminders');
  return diff;
}

export async function verify(
  oldClient: CalendarClient,
  newClient: CalendarClient,
  plans: SourcePlan[],
  targets: TargetResolution[],
  state: State,
  sampleSize: number,
  random: () => number
): Promise<VerifyResult> {
  const out: VerifyResult = { calendars: [], sampled: 0, mismatches: [] };
  const pool: { sourceKey: string; oldCalendar: string; newCalendar: string; oldId: string; newId: string; summary: string }[] = [];

  for (const plan of plans) {
    const key = plan.source.key;
    const calendarId = targets.find((t) => t.key === key)?.calendarId;
    const check: CalendarCheck = { key, planned: plan.items.length, inState: 0, inNewCalendar: 0, missing: [], extra: 0 };
    out.calendars.push(check);
    if (!calendarId) {
      check.missing = plan.items.map((i) => ({ oldId: i.oldId, summary: i.event.summary ?? '(no title)' }));
      continue;
    }
    const index = await markerIndex(newClient, calendarId);
    const masters = new Set<string>();
    for (const ev of await newClient.listAll(calendarId, { privateExtendedProperty: 'migrated=1' })) {
      if (ev.status !== 'cancelled' && !ev.recurringEventId && ev.extendedProperties?.private?.[MARK]) masters.add(ev.extendedProperties.private[MARK]!);
    }
    check.inNewCalendar = masters.size;
    const expected = new Set<string>();
    for (const item of plan.items) {
      const h = keyHash(item.key);
      expected.add(h);
      if (state.done[item.key]) check.inState++;
      const newId = index.get(h) ?? state.done[item.key]?.newId;
      if (!index.has(h)) check.missing.push({ oldId: item.oldId, summary: item.event.summary ?? '(no title)' });
      else pool.push({ sourceKey: key, oldCalendar: plan.source.oldId, newCalendar: calendarId, oldId: item.oldId, newId: newId!, summary: item.event.summary ?? '(no title)' });
      for (const ex of item.exceptions) {
        const d = state.done[ex.key];
        if (ex.action === 'patch' && d) pool.push({ sourceKey: key, oldCalendar: plan.source.oldId, newCalendar: calendarId, oldId: ex.oldId, newId: d.newId, summary: ex.event.summary ?? '(no title)' });
      }
    }
    check.extra = [...masters].filter((h) => !expected.has(h)).length;
  }

  // Random sample without replacement.
  const sample: typeof pool = [];
  const rest = [...pool];
  while (sample.length < sampleSize && rest.length) sample.push(rest.splice(Math.floor(random() * rest.length), 1)[0]!);
  out.sampled = sample.length;
  for (const s of sample) {
    const [a, b] = await Promise.all([oldClient.getEvent(s.oldCalendar, s.oldId), newClient.getEvent(s.newCalendar, s.newId)]);
    const fields = compareEvents(a, b);
    if (fields.length) out.mismatches.push({ sourceKey: s.sourceKey, oldId: s.oldId, summary: s.summary, fields });
  }
  return out;
}
