import { apiError, json, readBody } from '../api/http';
import type { ApiContext, ApiServices } from '../api/routes';
import type { Router } from '../api/router';
import { AppError, Budget, BudgetExhausted } from '../brain/errors';
import type { Feature } from '../brain/features';
import { deriveEventId } from '../crypto/lookup';
import { openJson, sealJson } from '../crypto/seal';
import { httpStatusOf, type GoogleClient } from '../google/client';
import type { CalendarEvent, CalendarListEntry } from '../google/types';
import { putInOptional } from '../invitations/scan';
import { log } from '../log';
import { installationTimezone } from '../push/notify';
import { bumpRev, queueReplan } from '../travel/feature';
import { eventKey, MAX_TRIP_BUFFER_MINUTES, REPLAN_KEY, setTripBuffer, TRAVEL_JOBS } from '../travel/run';
import { travelCalendarId } from '../travel/settings';
import { OVERRIDE_MODES } from '../travel/trip';
import { currentField, editError, EditRefused, patchFields, revert, settle, shiftSeries, toFields, type Op, type SeriesPatch, type WireFields } from './edit';
import { getEntry, listEntries, mergeChanges, purgeHistory, renameInHistory, saveEntry, type Change, type Entry, type Fields } from './history';
import { CALENDAR_MIGRATIONS } from './schema';
import { changedWeeks, moveTravelChoices, putBack, renamedWeek, renaming, toPutBack, type Week } from './weeks';
import { EVENT_FIELDS, eventView, GOOGLE_ANSWER, type EventView } from './view';

/**
 * The calendar page: your main account's events, live. Unlike everything else in the API these
 * requests talk to Google themselves, because you're looking at the answer: each gets its own
 * small budget (the free plan allows 50 outbound requests), and the page splits bigger edits.
 * Nothing about events is stored except the 7-day undo history, unfinished events and view
 * settings, all sealed.
 */
const REQUEST_BUDGET = 45;
/** One edit costs up to 4 requests (moving a series), mostly 1. */
export const MAX_OPS = 12;
/** An undo reads each event first. */
const MAX_REVERTS = 15;
const MAX_CALENDARS = 30;
const MAX_RANGE_MS = 550 * 86_400_000;
/** For a longer view (search), travel choices are looked up only for trips and time away: each event costs a hash. */
const TRAVEL_RANGE_MS = 60 * 86_400_000;
const LOOKS_LIKE_TRAVEL = /→|->|^\W*travel:|^(?:✓ )?\p{Extended_Pictographic}/iu;
const LIST_TTL_MS = 10 * 60_000;
const PURGE_JOB = 'calendar.purge';
const PURGE_KEY = 'calendar:purge';
/** Puts back the changed weeks of a moved series that didn't fit in the request. */
const WEEKS_JOB = 'calendar.weeks';
const WEEKS_CTX = 'calendar_weeks';
/** Weeks put back while you wait. */
const WEEKS_NOW = 20;
const DRAFT_CTX = (id: string) => `calendar_drafts/${id}`;
const PREFS_CTX = 'calendar_prefs/1';
const ID = /^[A-Za-z0-9_-]{4,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What went wrong as an API error; anything unknown is thrown on. */
function failed(err: unknown): Response {
  if (err instanceof BudgetExhausted) return apiError('rate_limited', 429);
  if (err instanceof AppError && err.code === 'token_revoked') return apiError('not_connected', 409);
  if (err instanceof AppError && err.code === 'google_error') return apiError('google_error', 502, { params: err.params });
  if (err instanceof EditRefused) return apiError('google_error', 502);
  throw err;
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function validFields(v: unknown): v is WireFields {
  if (!obj(v)) return false;
  for (const [k, x] of Object.entries(v)) {
    switch (k) {
      case 'title': case 'place': if (!str(x, 1024)) return false; break;
      case 'note': if (!str(x, 8192)) return false; break;
      case 'color': if (x !== null && !(str(x, 2) && /^\d{1,2}$/.test(x))) return false; break;
      case 'busy': if (typeof x !== 'boolean') return false; break;
      case 'answer': if (!(typeof x === 'string' && x in GOOGLE_ANSWER)) return false; break;
      case 'reminders':
        if (x !== null && !(Array.isArray(x) && x.length <= 5 && x.every((r) => obj(r) && (r.method === 'popup' || r.method === 'email')
          && Number.isInteger(r.minutes) && (r.minutes as number) >= 0 && (r.minutes as number) <= 40_320))) return false;
        break;
      case 'time':
        if (!obj(x)) return false;
        if (num(x.start_ms) && num(x.end_ms)) { if (x.end_ms < x.start_ms) return false; }
        else if (!(str(x.start_date, 10) && DATE.test(x.start_date) && str(x.end_date, 10) && DATE.test(x.end_date) && x.end_date > x.start_date)) return false;
        break;
      default: return false;
    }
  }
  return true;
}

function validOp(v: unknown): v is Op {
  if (!obj(v) || !str(v.cal, 256) || !v.cal || !num(v.at)) return false;
  if (v.etag !== undefined && !str(v.etag, 128)) return false;
  if (v.op === 'create') return str(v.key, 64) && ID.test(v.key) && validFields(v.set) && !!v.set.time && (v.draft === undefined || (str(v.draft, 64) && ID.test(v.draft)));
  if (!str(v.id, 1024) || !v.id) return false;
  switch (v.op) {
    case 'patch': return validFields(v.set) && validFields(v.before);
    case 'series': return validFields(v.set) && v.set.time === undefined && (v.shift === undefined
      || (obj(v.shift) && [v.shift.days, v.shift.minutes, v.shift.length_minutes].every((n) => Number.isInteger(n))));
    case 'move': return str(v.to, 256) && !!v.to;
    case 'delete': return true;
    default: return false;
  }
}

/** Edits that can change travel blocks: anything but looks. */
function affectsTravel(op: Op): boolean {
  if (op.op !== 'patch' && op.op !== 'series') return true;
  return (op.op === 'series' && !!op.shift) || Object.keys(op.set).some((k) => k !== 'color' && k !== 'reminders');
}

export function calendarFeature(): Feature {
  /** The account's calendar list, kept a few minutes: every view needs it. */
  let list: { at: number; items: CalendarListEntry[] } | null = null;

  async function calendars(s: ApiServices, g: GoogleClient, fresh = false): Promise<CalendarListEntry[]> {
    if (list && !fresh && s.now() - list.at < LIST_TTL_MS) return list.items;
    const items: CalendarListEntry[] = [];
    let token: string | undefined;
    do {
      const page = await g.listCalendarsPage('main', token);
      items.push(...(page.items ?? []));
      token = page.nextPageToken;
    } while (token);
    // The rest of Calendula calls the primary calendar "primary"; so does the travel key of its events.
    list = { at: s.now(), items: items.map((c) => (c.primary ? { ...c, id: 'primary' } : c)) };
    return list.items;
  }
  const entryOf = async (s: ApiServices, g: GoogleClient, id: string) =>
    (await calendars(s, g)).find((c) => c.id === id) ?? { id, accessRole: 'owner' };

  /** Changes a series' times without losing the weeks you changed or deleted on their own. */
  const moveSeries = (s: ApiServices): SeriesPatch => async (g, role, cal, id, f, opts = {}) => {
    const key = `calendar:weeks:${await eventKey(s, cal, id)}`;
    // The last move isn't finished: its weeks aren't all back yet.
    if (s.jobs.isUnfinished(key)) throw new EditRefused('try_again');
    const before = opts.current ?? await g.getEvent(role, cal, id);
    const list = await changedWeeks(g, cal, before);
    const after = await patchFields(g, role, cal, id, f, { ...opts, current: before });
    const r = renaming(before, after, installationTimezone(s.sql));
    const weeks = toPutBack(list, before, r);
    const later = async (left: Week[], dueAt: number) => s.jobs.enqueue(WEEKS_JOB, { key, sealed: await sealJson(s.keys, { cal, weeks: left }, WEEKS_CTX) }, { key, dueAt });
    // Noted down first, so they come back even if this request breaks off.
    if (weeks.length) await later(weeks, s.now() + 120_000);
    await moveTravelChoices(s, id, cal, cal, r, list);
    if (r.by) await renameInHistory(s, (week) => renamedWeek(r, week));
    const { left } = await putBack(g, cal, weeks, WEEKS_NOW);
    if (weeks.length) s.jobs.cancel(key);
    if (left.length) await later(left, s.now() + 2000);
    return after;
  };

  async function applyOp(s: ApiServices, g: GoogleClient, op: Op, notify: boolean): Promise<{ change: Change; event: CalendarEvent | null }> {
    const base = { role: 'main' as const, cal: op.cal, at: op.at };
    const updates = notify ? 'all' as const : 'none' as const;
    switch (op.op) {
      case 'patch': {
        const b = toFields(op.set);
        const event = await patchFields(g, 'main', op.cal, op.id, b, { notify, ...(op.etag && b.answer === undefined ? { etag: op.etag } : {}) });
        return { change: { ...base, id: op.id, t: 'patch', a: toFields(op.before), b }, event };
      }
      case 'series': {
        const master = await g.getEvent('main', op.cal, op.id);
        if (master.status === 'cancelled') throw new EditRefused('gone');
        const b: Fields = { ...toFields(op.set), ...(op.shift ? shiftSeries(master, op.shift, installationTimezone(s.sql)) : {}) };
        const a: Fields = {};
        for (const k of Object.keys(b) as Array<keyof Fields>) (a as Record<string, unknown>)[k] = currentField(master, k) ?? null;
        const saved = await (b.start ? moveSeries(s) : patchFields)(g, 'main', op.cal, op.id, b, { notify, current: master, ...(master.etag ? { etag: master.etag } : {}) });
        return { change: { ...base, id: op.id, t: 'patch', a, b: settle(b, saved) }, event: null };
      }
      case 'move': {
        const event = await g.moveEvent('main', op.cal, op.id, op.to, updates);
        await moveTravelChoices(s, op.id, op.cal, op.to);
        return { change: { ...base, id: op.id, t: 'move', to: op.to }, event };
      }
      case 'delete':
        await g.deleteEvent('main', op.cal, op.id, updates);
        return { change: { ...base, id: op.id, t: 'delete' }, event: null };
      case 'create': {
        // The ID comes from the page's own key, so a request sent twice makes one event.
        const id = await deriveEventId(s.keys, 'calendar-page', op.key);
        const { start, end, ...rest } = toFields(op.set, installationTimezone(s.sql));
        const event = { ...rest, colorId: rest.colorId ?? undefined, start: start!, end: end! } as Partial<CalendarEvent>;
        if (op.invite) {
          const cal = await putInOptional({ ...s, google: g, budget: null }, id, event, `page:${op.key}`);
          return { change: { ...base, role: 'sender', cal, id, t: 'create' }, event: null };
        }
        let made: CalendarEvent;
        try {
          made = await g.insertEvent('main', op.cal, { ...event, id }, updates);
        } catch (err) {
          if (httpStatusOf(err) !== 409) throw err;
          // An earlier try did arrive. It may have been corrected since: this is what counts.
          made = await patchFields(g, 'main', op.cal, id, toFields(op.set, installationTimezone(s.sql)));
          if (made.status === 'cancelled') made = await g.patchEvent('main', op.cal, id, { status: 'confirmed' }, updates);
        }
        return { change: { ...base, id, t: 'create' }, event: made };
      }
    }
  }

  function schedulePurge(s: ApiServices): void {
    if (!s.jobs.hasQueued(PURGE_KEY)) s.jobs.enqueue(PURGE_JOB, {}, { key: PURGE_KEY, dueAt: s.now() + 86_400_000 });
  }
  const replanSoon = (s: ApiServices) => s.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY, dueAt: s.now() + 4000 });

  const entryView = (e: Entry) => ({
    id: e.id, session: e.session, at: e.at, label: e.label, undone: e.undone,
    count: new Set(e.changes.map((c) => c.id)).size,
    skipped: e.changes.filter((c) => c.skipped).length,
    events: e.changes.map((c) => ({ cal: c.t === 'move' && !e.undone ? c.to : c.cal, id: c.id, at: c.at })),
  });

  return {
    name: 'calendar',
    migrations: CALENDAR_MIGRATIONS,

    onAccountSwitched(ctx, role) {
      if (role !== 'main') return;
      list = null;
      // The history points into the old account.
      ctx.sql.run('DELETE FROM calendar_history');
    },

    jobs: {
      [WEEKS_JOB]: async (ctx, payload) => {
        const p = payload as { key: string; sealed: string };
        const { cal, weeks } = await openJson<{ cal: string; weeks: Week[] }>(ctx.keys, p.sealed, WEEKS_CTX);
        const { left, error } = await putBack(ctx.google, cal, weeks);
        if (left.length === weeks.length && error) throw error; // nothing worked: the queue waits and tries again
        if (left.length) ctx.jobs.enqueue(WEEKS_JOB, { key: p.key, sealed: await sealJson(ctx.keys, { cal, weeks: left }, WEEKS_CTX) }, { key: p.key, dueAt: ctx.now() + 5000 });
      },
      // History is deleted after 7 days even if nobody opens the page.
      [PURGE_JOB]: (ctx) => {
        purgeHistory(ctx);
        if (ctx.sql.one('SELECT 1 AS x FROM calendar_history LIMIT 1')) {
          ctx.jobs.enqueue(PURGE_JOB, {}, { key: PURGE_KEY, dueAt: ctx.now() + 86_400_000 });
        }
        return Promise.resolve();
      },
    },

    routes(r: Router<ApiContext>) {
      r.on('GET', '/api/v1/calendar/range', async (req, _p, { s }) => {
        const q = new URL(req.url).searchParams;
        const [from, to] = [Number(q.get('from')), Number(q.get('to'))];
        if (!(from > 0) || !(to > from) || to - from > MAX_RANGE_MS) return apiError('invalid', 400, { field: 'from' });
        if (!s.connections.isUsable('main')) return apiError('not_connected', 409);
        try {
          const budget = new Budget(REQUEST_BUDGET);
          const g = s.google(budget);
          await s.connections.accessToken('main', budget); // once, before many requests at the same time
          const prefs = await readPrefs(s);
          const all = await calendars(s, g, q.get('fresh') === '1');
          const hidden = new Set(prefs.hidden_calendars ?? []);
          const shown = new Set(prefs.shown_calendars ?? []);
          const own = await Promise.all([travelCalendarId(s.sql, s.keys, 'main'), travelCalendarId(s.sql, s.keys, 'maybe')]);
          // What's ticked in Google Calendar, unless you chose otherwise here. Travel blocks have their own switch.
          const visible = all.filter((c) => !hidden.has(c.id) && (shown.has(c.id) || own.includes(c.id) || c.primary || c.selected === true)).slice(0, MAX_CALENDARS);
          const errors: Array<{ cal: string; http: number }> = [];
          const pages = await Promise.all(visible.map(async (c) => {
            const out: EventView[] = [];
            try {
              let pageToken: string | undefined;
              do {
                const page = await g.listEvents('main', c.id, {
                  timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true',
                  maxResults: '2500', fields: EVENT_FIELDS, ...(pageToken ? { pageToken } : {}),
                });
                for (const ev of page.items) if (ev.status !== 'cancelled' && ev.start) out.push(eventView(ev, c));
                pageToken = page.nextPageToken;
              } while (pageToken);
            } catch (err) {
              // One calendar that can't be read doesn't hide the others; the page says which.
              const http = httpStatusOf(err);
              if (http === undefined || http === 401) throw err;
              errors.push({ cal: c.id, http });
            }
            return out;
          }));
          const events = pages.flat();
          await addTravel(s, to - from <= TRAVEL_RANGE_MS ? events : events.filter((e) => LOOKS_LIKE_TRAVEL.test(e.title)));
          return json({
            events, errors, sender: s.connections.isUsable('sender'),
            calendars: all.map((c) => ({
              id: c.id, name: c.summary ?? '', primary: c.primary === true, color: c.backgroundColor ?? null,
              writable: c.accessRole === 'owner' || c.accessRole === 'writer', shown: visible.includes(c),
              // Calendula's own Travel calendars: shown, never offered for your events.
              own: own.includes(c.id),
              reminders: (c.defaultReminders ?? []).map(({ method, minutes }) => ({ method, minutes })),
            })),
          });
        } catch (err) {
          return failed(err);
        }
      });

      r.on('POST', '/api/v1/calendar/edits', async (req, _p, { s }) => {
        const b = await readBody<Record<string, unknown>>(req);
        if (!b || !str(b.entry, 64) || !ID.test(b.entry)) return apiError('invalid', 400, { field: 'entry' });
        if (!str(b.session, 64) || !ID.test(b.session)) return apiError('invalid', 400, { field: 'session' });
        if (!str(b.label, 300)) return apiError('invalid', 400, { field: 'label' });
        if (!Array.isArray(b.ops) || b.ops.length === 0 || b.ops.length > MAX_OPS || !b.ops.every(validOp)) return apiError('invalid', 400, { field: 'ops' });
        const ops = b.ops as Op[];
        if (!s.connections.isUsable('main')) return apiError('not_connected', 409);
        if (ops.some((o) => o.op === 'create' && o.invite) && !s.connections.isUsable('sender')) return apiError('not_connected', 409, { params: { role: 'sender' } });
        const g = s.google(new Budget(REQUEST_BUDGET));
        const results: Array<{ ok: true; event: EventView | null; id: string } | { ok: false; code: string }> = [];
        // Before anything changes: failing to read the list afterwards would report a done edit as failed.
        try {
          await calendars(s, g);
        } catch (err) {
          return failed(err);
        }
        const changes: Change[] = [];
        let fatal: unknown = null;
        for (const op of ops) {
          if (fatal) { results.push({ ok: false, code: 'try_again' }); continue; }
          try {
            const { change, event } = await applyOp(s, g, op, b.notify === true);
            changes.push(change);
            if (op.op === 'create' && op.draft) s.sql.run('DELETE FROM calendar_drafts WHERE id = ?', op.draft);
            results.push({ ok: true, id: change.id, event: event ? eventView(event, await entryOf(s, g, op.op === 'move' ? op.to : op.cal)) : null });
          } catch (err) {
            try {
              results.push({ ok: false, code: editError(err) });
            } catch (e) {
              fatal = e; // e.g. the account needs reconnecting: keep what was done so far, then say so
              results.push({ ok: false, code: 'try_again' });
            }
          }
        }
        let entry: Entry | null = null;
        if (changes.length) {
          const old = await getEntry(s, b.entry);
          const merged = mergeChanges(old?.changes ?? [], changes);
          entry = { id: b.entry, session: b.session, at: s.now(), undone: false, label: b.label, changes: merged };
          await saveEntry(s, entry);
          schedulePurge(s);
          if (ops.some((o, i) => results[i]!.ok && affectsTravel(o))) replanSoon(s);
        }
        await addTravel(s, results.flatMap((x) => (x.ok && x.event ? [x.event] : [])));
        const bad = results.filter((x) => !x.ok).length;
        log.info('calendar_edit', { ops: ops.length, failed: bad });
        if (fatal && !changes.length) return failed(fatal);
        return json({ results, entry: entry && entry.changes.length ? entryView(entry) : null });
      });

      r.on('GET', '/api/v1/calendar/history', async (_req, _p, { s }) => json({ entries: (await listEntries(s)).map(entryView) }));

      // Undo or redo. Long ones need several calls: `remaining` says how many events are left.
      for (const dir of ['undo', 'redo'] as const) {
        r.on('POST', `/api/v1/calendar/history/:id/${dir}`, async (_req, { id }, { s }) => {
          const e = await getEntry(s, id!);
          if (!e) return apiError('not_found', 404);
          if (!s.connections.isUsable('main')) return apiError('not_connected', 409);
          const want = dir === 'undo';
          const g = s.google(new Budget(REQUEST_BUDGET));
          // Redo in order, undo backwards, so an event changed twice ends where it began.
          const todo = e.changes.filter((c) => (c.undone === true) !== want);
          if (want) todo.reverse();
          let stopped: unknown = null;
          for (const c of todo.slice(0, MAX_REVERTS)) {
            try {
              const done = await revert(g, c, dir, moveSeries(s));
              if (done && c.t === 'move') await (want ? moveTravelChoices(s, c.id, c.to, c.cal) : moveTravelChoices(s, c.id, c.cal, c.to));
              c.undone = want;
              if (done) delete c.skipped; else c.skipped = true;
            } catch (err) {
              stopped = err;
              break;
            }
          }
          const remaining = e.changes.filter((c) => (c.undone === true) !== want).length;
          if (remaining === 0) e.undone = want;
          await saveEntry(s, e);
          replanSoon(s);
          log.info('calendar_revert', { undo: want, events: e.changes.length, remaining });
          if (stopped && remaining === e.changes.length) return failed(stopped);
          return json({ entry: entryView(e), remaining, stopped: stopped !== null });
        });
      }

      // ---- Unfinished events ----
      r.on('GET', '/api/v1/calendar/drafts', async (_req, _p, { s }) => {
        const rows = s.sql.all<{ id: string; sealed: string }>('SELECT id, sealed FROM calendar_drafts ORDER BY updated_at');
        return json({ drafts: await Promise.all(rows.map(async (d) => ({ id: d.id, draft: await openJson<unknown>(s.keys, d.sealed, DRAFT_CTX(d.id)) }))) });
      });
      r.on('PUT', '/api/v1/calendar/drafts/:id', async (req, { id }, { s }) => {
        const b = await readBody<unknown>(req);
        if (!ID.test(id!) || !obj(b) || JSON.stringify(b).length > 12_000) return apiError('invalid', 400, { field: 'draft' });
        const exists = s.sql.one('SELECT 1 AS x FROM calendar_drafts WHERE id = ?', id!);
        if (!exists && s.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM calendar_drafts')!.n >= 200) return apiError('invalid', 400, { field: 'draft', params: { reason: 'too_many' } });
        s.sql.run('INSERT INTO calendar_drafts (id, sealed, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at',
          id!, await sealJson(s.keys, b, DRAFT_CTX(id!)), s.now());
        return json({ ok: true });
      });
      r.on('DELETE', '/api/v1/calendar/drafts/:id', (_req, { id }, { s }) => {
        s.sql.run('DELETE FROM calendar_drafts WHERE id = ?', id!);
        return json({ ok: true });
      });

      // ---- View settings ----
      r.on('GET', '/api/v1/calendar/prefs', async (_req, _p, { s }) => json(await readPrefs(s)));
      r.on('PATCH', '/api/v1/calendar/prefs', async (req, _p, { s }) => {
        const b = await readBody<unknown>(req);
        if (!obj(b)) return apiError('invalid', 400, { field: 'body' });
        for (const [k, v] of Object.entries(b)) if (!validPref(k, v)) return apiError('invalid', 400, { field: PREF_KEYS.includes(k) ? k : 'body' });
        const next = { ...(await readPrefs(s)), ...b };
        s.sql.run('INSERT INTO calendar_prefs (id, sealed) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET sealed = excluded.sealed',
          await sealJson(s.keys, next, PREFS_CTX));
        return json(next);
      });

      // ---- Travel choices for one event ----
      r.on('PUT', '/api/v1/calendar/travel/:key', async (req, { key }, { s }) => {
        const b = await readBody<Record<string, unknown>>(req);
        if (!/^[0-9a-f]{64}$/.test(key!) || !b || !num(b.start_ms) || !num(b.end_ms)) return apiError('invalid', 400, { field: 'body' });
        if (b.mode !== undefined && !(OVERRIDE_MODES as readonly string[]).includes(String(b.mode))) return apiError('invalid', 400, { field: 'mode' });
        if (b.buffer !== undefined && b.buffer !== null && !(Number.isInteger(b.buffer) && (b.buffer as number) >= 0 && (b.buffer as number) <= MAX_TRIP_BUFFER_MINUTES)) {
          return apiError('invalid', 400, { field: 'buffer' });
        }
        if (b.mode === 'auto') s.sql.run('DELETE FROM travel_overrides WHERE event_key = ?', key!);
        else if (b.mode !== undefined) {
          s.sql.run(
            `INSERT INTO travel_overrides (event_key, mode, start_ms, end_ms, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(event_key) DO UPDATE SET mode = excluded.mode, start_ms = excluded.start_ms, end_ms = excluded.end_ms, updated_at = excluded.updated_at`,
            key!, String(b.mode), b.start_ms, b.end_ms, s.now());
        }
        if (b.buffer !== undefined) setTripBuffer(s, key!, b.buffer as number | null, b.start_ms, b.end_ms);
        if (b.quiet === false) s.sql.run('DELETE FROM travel_quiet WHERE event_key = ?', key!);
        if (b.quiet === true) {
          s.sql.run('INSERT INTO travel_quiet (event_key, end_ms) VALUES (?, ?) ON CONFLICT(event_key) DO UPDATE SET end_ms = excluded.end_ms',
            key!, b.end_ms + 60 * 86_400_000);
        }
        bumpRev(s);
        queueReplan(s);
        return json({ ok: true });
      });
    },
  };
}

/** Each event's travel key and what was chosen for it. */
async function addTravel(s: ApiServices, events: EventView[]): Promise<void> {
  if (events.length === 0) return;
  const modes = new Map(s.sql.all<{ event_key: string; mode: string }>('SELECT event_key, mode FROM travel_overrides').map((r) => [r.event_key, r.mode]));
  const buffers = new Map(s.sql.all<{ event_key: string; minutes: number }>('SELECT event_key, minutes FROM travel_trip_buffers').map((r) => [r.event_key, r.minutes]));
  const quiet = new Set(s.sql.all<{ event_key: string }>('SELECT event_key FROM travel_quiet').map((r) => r.event_key));
  await Promise.all(events.map(async (e) => {
    if (e.block) return;
    e.key = await eventKey(s, e.cal, e.id);
    e.travel = { mode: modes.get(e.key) ?? 'auto', buffer: buffers.get(e.key) ?? null, quiet: quiet.has(e.key) };
  }));
}

interface Prefs {
  declined?: string;
  maybe?: string;
  travel_blocks?: boolean;
  /** The page's left and right drag trade places. */
  swap_drag?: boolean;
  /** The small calendar beside the week is folded away. */
  small_closed?: boolean;
  /** Warnings switched off for good. */
  no_warning?: string[];
  hidden_calendars?: string[];
  shown_calendars?: string[];
}
const PREF_KEYS = ['declined', 'maybe', 'travel_blocks', 'swap_drag', 'small_closed', 'no_warning', 'hidden_calendars', 'shown_calendars'];
const LOOKS = ['full', 'faded', 'struck', 'striped', 'strip_l', 'strip_r', 'hidden'];

function validPref(k: string, v: unknown): boolean {
  if (k === 'declined' || k === 'maybe') return typeof v === 'string' && LOOKS.includes(v);
  if (k === 'travel_blocks' || k === 'swap_drag' || k === 'small_closed') return typeof v === 'boolean';
  if (k === 'no_warning') return Array.isArray(v) && v.length <= 10 && v.every((x) => str(x, 20));
  return PREF_KEYS.includes(k) && Array.isArray(v) && v.length <= 200 && v.every((x) => str(x, 256));
}

async function readPrefs(s: ApiServices): Promise<Prefs> {
  const row = s.sql.one<{ sealed: string }>('SELECT sealed FROM calendar_prefs WHERE id = 1');
  return row ? openJson<Prefs>(s.keys, row.sealed, PREFS_CTX) : {};
}
