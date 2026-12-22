import type { CalendarClient } from './google';
import { keyHash, MARK, MARK_FLAG } from './hash';
import { HttpError, isRetryable } from './pacing';
import { buildExceptionPatch, buildNewEvent, type ExceptionItem, type PlanItem, type SourcePlan } from './plan';
import type { State, StateFile } from './state';
import { DEFAULT_TZ, sameTime, toInstant } from './time';
import type { CalendarEvent, SourceCalendar } from './types';

export const CALENDAR_MARKER = 'Created by the calendar migration script.';

export interface TargetResolution {
  key: string;
  calendarId?: string;
  action: 'primary' | 'state' | 'reuseMarked' | 'reuseSameName' | 'create';
}

/** Where each source goes in the new account. Creates calendars only when `create` is set. */
export async function resolveTargets(
  client: CalendarClient,
  sources: SourceCalendar[],
  state: State,
  create: boolean,
  save: () => void
): Promise<TargetResolution[]> {
  const out: TargetResolution[] = [];
  let list: Awaited<ReturnType<CalendarClient['calendarList']>> | undefined;
  for (const s of sources) {
    if ('primary' in s.target) {
      out.push({ key: s.key, calendarId: 'primary', action: 'primary' });
      continue;
    }
    const known = state.calendars[s.key];
    list ??= await client.calendarList();
    if (known && list.some((c) => c.id === known)) {
      out.push({ key: s.key, calendarId: known, action: 'state' });
      continue;
    }
    const name = s.target.name;
    const marked = list.find((c) => c.summary === name && (c.description ?? '').includes(CALENDAR_MARKER));
    const sameName = list.find((c) => c.summary === name);
    const found = marked ?? sameName;
    if (found) {
      state.calendars[s.key] = found.id;
      if (create) save();
      out.push({ key: s.key, calendarId: found.id, action: marked ? 'reuseMarked' : 'reuseSameName' });
      continue;
    }
    if (!create) {
      out.push({ key: s.key, action: 'create' });
      continue;
    }
    const made = await client.insertCalendar(name, CALENDAR_MARKER, DEFAULT_TZ);
    state.calendars[s.key] = made.id;
    save();
    list.push(made);
    out.push({ key: s.key, calendarId: made.id, action: 'create' });
  }
  return out;
}

export interface Failure {
  sourceKey: string;
  oldId: string;
  summary: string;
  what: string;
  error: string;
}

export interface RunResult {
  written: Record<string, { insert: number; import: number; patch: number; cancel: number; alreadyDone: number; recovered: number }>;
  failures: Failure[];
  imported: { sourceKey: string; summary: string; organizer: string }[];
}

/** Hash -> new event id for everything this script already wrote to a calendar (survives a lost state file). */
export async function markerIndex(client: CalendarClient, calendarId: string): Promise<Map<string, string>> {
  const items = await client.listAll(calendarId, { privateExtendedProperty: `${MARK_FLAG}=1` });
  const map = new Map<string, string>();
  for (const ev of items) {
    const h = ev.extendedProperties?.private?.[MARK];
    if (h && ev.id && ev.status !== 'cancelled') map.set(h, ev.id);
  }
  return map;
}

export interface RunOptions {
  newClient: CalendarClient;
  plans: SourcePlan[];
  targets: TargetResolution[];
  state: State;
  stateFile: StateFile;
  selfEmails: string[];
  log?: (line: string) => void;
}

export async function runMigration(o: RunOptions): Promise<RunResult> {
  const result: RunResult = { written: {}, failures: [], imported: [] };
  const save = () => o.stateFile.save(o.state);
  const log = o.log ?? (() => {});

  for (const plan of o.plans) {
    const key = plan.source.key;
    const calendarId = o.targets.find((t) => t.key === key)?.calendarId;
    if (!calendarId) throw new Error(`No target calendar for ${key}`);
    const counts = { insert: 0, import: 0, patch: 0, cancel: 0, alreadyDone: 0, recovered: 0 };
    result.written[key] = counts;
    const index = await markerIndex(o.newClient, calendarId);
    const total = plan.items.length;
    let n = 0;

    const fail = (oldId: string, ev: CalendarEvent, what: string, err: unknown) => {
      // Rate limits that outlast every retry, crashes and network trouble stop the run; it can be resumed.
      if (!(err instanceof HttpError) || isRetryable(err)) throw err;
      result.failures.push({ sourceKey: key, oldId, summary: ev.summary ?? '(no title)', what, error: err.message });
    };

    for (const item of plan.items) {
      n++;
      if (n % 25 === 0) log(`  ${key}: ${n}/${total}`);
      if (item.mode === 'import') {
        result.imported.push({ sourceKey: key, summary: item.event.summary ?? '(no title)', organizer: item.event.organizer?.email ?? '?' });
      }
      const newId = await writeMain(item);
      if (newId === undefined || item.kind !== 'series') continue;
      for (const ex of item.exceptions) await writeException(item, newId, ex);
    }

    async function writeMain(item: PlanItem): Promise<string | undefined> {
      const done = o.state.done[item.key];
      if (done) {
        counts.alreadyDone++;
        return done.newId;
      }
      const found = index.get(keyHash(item.key));
      if (found) {
        o.state.done[item.key] = { newId: found, how: 'found', calendar: calendarId! };
        save();
        counts.recovered++;
        return found;
      }
      const body = buildNewEvent(item.event, item.mode, item.key, o.selfEmails);
      try {
        const made = await o.newClient.insertEvent(calendarId!, body);
        o.state.done[item.key] = { newId: made.id!, how: item.mode, calendar: calendarId! };
        save();
        counts[item.mode]++;
        return made.id!;
      } catch (err) {
        fail(item.oldId, item.event, item.mode, err);
        return undefined;
      }
    }

    async function writeException(master: PlanItem, newMasterId: string, ex: ExceptionItem): Promise<void> {
      if (o.state.done[ex.key]) {
        counts.alreadyDone++;
        return;
      }
      const orig = ex.event.originalStartTime!;
      const at = toInstant(orig)!;
      const day = 86400000;
      try {
        const candidates = await o.newClient.instances(calendarId!, newMasterId, {
          timeMin: new Date(at - day).toISOString(),
          timeMax: new Date(at + day + 1).toISOString(),
          showDeleted: true,
        });
        const inst = candidates.find((c) => sameTime(c.originalStartTime, orig));
        if (!inst?.id) {
          result.failures.push({ sourceKey: key, oldId: ex.oldId, summary: master.event.summary ?? '(no title)', what: `${ex.action} one week`, error: 'that week is not in the copied series' });
          return;
        }
        if (ex.action === 'cancel') {
          if (inst.status !== 'cancelled') await o.newClient.deleteEvent(calendarId!, inst.id);
          counts.cancel++;
        } else {
          await o.newClient.patchEvent(calendarId!, inst.id, buildExceptionPatch(ex.event, ex.key));
          counts.patch++;
        }
        o.state.done[ex.key] = { newId: inst.id, how: ex.action, calendar: calendarId! };
        save();
      } catch (err) {
        fail(ex.oldId, ex.event, `${ex.action} one week`, err);
      }
    }
  }
  return result;
}
