import { AppError, BudgetExhausted } from '../brain/errors';
import type { FeatureContext } from '../brain/features';
import { deriveEventId, lookupHash } from '../crypto/lookup';
import { seal, sealJson } from '../crypto/seal';
import { httpStatusOf, type GoogleClient } from '../google/client';
import type { CalendarEvent } from '../google/types';
import { upsertDerived } from '../google/upsert';
import { invitationsOwnMainCalendars } from '../invitations/store';
import { log } from '../log';
import { notificationSettings, notify, oneEventStart } from '../push/notify';
import { bufferBlock, outboundBlock, returnBlock } from './blocks';
import { getTravelCalEvents, isEventPaused, type EventProcessContext } from './context';
import { attendance, eligibility, isAcceptedInvitation, isPlaceholderPlace } from './eligibility';
import { distanceMeters, NoRouteError, type GeoService, type LatLng, type TravelFreshness } from './geo';
import { MapsGeo, purgeGeoCache } from './maps';
import { decideLeg, FALLBACK_INFLATION, GeocodeFailedError, normalizeAddress } from './needs-travel';
import { applyGapVerdicts, baseEventContext, buildGapPlan, resolveGaps, type GapDescriptor, type PlannerDeps, type PlannerKind } from './planner';
import { classifyEvent, type EventKind, type OverrideMode } from './trip';
import { upcomingCtx, type UpcomingView } from './upcoming';
import { pairTrips, type TripPair } from './trip-pairs';
import { activePeriods, calCtx, loadSettings, plannerUser, routingPrefs, travelCalendarId, type TravelSettings } from './settings';
import { endOfDayInTimezone, isoWithOffset, localDateStr, localMinutesSinceMidnight, subtractOneDay } from './timezone';
import type { TravelUser } from './types';
import type { ReasonCode } from '../api/reasons';
import { hasVideoLink, isWorkEvent, readCalendars } from './work';

/**
 * The travel engine (PLAN 2.4, step 5). Runs only inside job handlers, so only the
 * alarm talks to Google and Maps, within the tick's budget.
 *
 * A run reads the window it cares about with singleEvents=true (no copy of the calendar
 * is kept), filters to events you're going to, plans every gap with the ported planner,
 * and writes outbound and return blocks under derived IDs into the app's "Travel (🤖)"
 * calendar. What was written is remembered only as a fingerprint per block, so a run
 * that changes nothing writes nothing, and a run cut short by the budget picks up where
 * it left off (lookups are cached, finished blocks are skipped).
 */
export type TravelCtx = FeatureContext & { google: GoogleClient };

export const TRAVEL_JOBS = {
  replan: 'travel.replan',
  recheck: 'travel.recheck',
  colour: 'travel.colour',
} as const;
export const REPLAN_KEY = 'travel:replan';
export const HORIZON_DAYS = 14;
export const LOOKBACK_MS = 24 * 3600_000;
/** Even without changes, the window moves on; replan this often. */
export const REPLAN_INTERVAL_MS = 6 * 3600_000;
/** Day-of re-checks, minutes before the event; the 90-minute one insists on fresh transit data. */
export const RECHECK_MINUTES = [180, 90] as const;
export const FRESH_MAX_AGE_S = 30 * 60;
const NEIGHBOURHOOD_MS = 6 * 3600_000;

export const recheckKey = (eventKey: string, m: number) => `travel:recheck:${eventKey}:${m}`;

export interface Listed {
  ev: CalendarEvent;
  key: string;
}

export interface BlockRow {
  event_key: string;
  start_ms: number;
  end_ms: number;
  slot: 'main' | 'maybe' | null;
  out_fp: string | null;
  ret_fp: string | null;
  buf_fp: string | null;
  /** Length of the buffer block as written. */
  buf_minutes: number | null;
  departure_ms: number | null;
  rev: number;
  error_code: string | null;
  checked_at: number;
  fresh_at: number | null;
}

export interface RunOptions {
  fromMs: number;
  toMs: number;
  /** Only (re)process these events (day-of re-check); the rest only inform chaining. */
  targets?: Set<string>;
  /** Events whose legs need transit data at most 30 minutes old. */
  fresh?: Set<string>;
  /** Full replan: also remove blocks of vanished events and watch accepted invitations. */
  full: boolean;
}

export interface RunResult {
  /** Eligible, upcoming events that were processed. */
  processed: Set<string>;
  counts: Record<string, number>;
  /** Events whose blocks were written or removed: key → start, for `event_start` on one-event activity entries. */
  touched: Map<string, number>;
}

export function eventKey(ctx: Pick<FeatureContext, 'keys'>, calendarId: string, eventId: string): Promise<string> {
  return lookupHash(ctx.keys, 'travel-event', `${calendarId}|${eventId}`);
}

/** The maps lookups, picking a mode as the settings say (`travel_mode`, `walk_slack_minutes`). */
export function mapsFor(ctx: FeatureContext, s?: Pick<TravelSettings, 'travel_mode' | 'walk_slack_minutes'>): MapsGeo {
  if (!ctx.env.GOOGLE_MAPS_API_KEY) throw new AppError('maps_key_missing', false);
  if (!ctx.budget) throw new AppError('internal_error', false, { reason: 'no_budget' });
  return new MapsGeo({
    sql: ctx.sql, keys: ctx.keys, fetch: ctx.fetch, budget: ctx.budget, apiKey: ctx.env.GOOGLE_MAPS_API_KEY,
    now: ctx.now, countApi: ctx.countApi,
  }, s ? routingPrefs(s) : undefined);
}

/** Reads the main account's chosen calendars over a window, recurring events expanded. */
export async function listWindow(ctx: TravelCtx, calendars: string[], fromMs: number, toMs: number): Promise<Listed[]> {
  const out: Listed[] = [];
  for (const calendarId of calendars) {
    let pageToken: string | undefined;
    do {
      const query: Record<string, string> = {
        timeMin: new Date(fromMs).toISOString(),
        timeMax: new Date(toMs).toISOString(),
        singleEvents: 'true',
        showDeleted: 'true',
        orderBy: 'startTime',
        maxResults: '2500',
      };
      if (pageToken) query.pageToken = pageToken;
      let page;
      try {
        page = await ctx.google.listEvents('main', calendarId, query);
      } catch (err) {
        const http = httpStatusOf(err);
        // 403 for good (sharing revoked) is like 404; a rate-limit 403 is retryable and rethrown.
        if (http === 404 || (http === 403 && err instanceof AppError && !err.retryable)) {
          // A chosen calendar is gone or unreadable: say so, keep going with the others.
          ctx.needsYou.add('travel_calendar_unreadable', { http });
          break;
        }
        throw err;
      }
      for (const ev of page.items) out.push({ ev: { ...ev, calendarId }, key: await eventKey(ctx, calendarId, ev.id) });
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  return out;
}

export function getRow(ctx: Pick<FeatureContext, 'sql'>, key: string): BlockRow | null {
  return ctx.sql.one<BlockRow>('SELECT * FROM travel_blocks WHERE event_key = ?', key);
}

function blockIds(ctx: FeatureContext, key: string): Promise<[string, string, string]> {
  return Promise.all([
    deriveEventId(ctx.keys, 'travel', `${key}|out`),
    deriveEventId(ctx.keys, 'travel', `${key}|ret`),
    deriveEventId(ctx.keys, 'travel', `${key}|buf`),
  ]);
}

/** The app-made calendar for a slot, created on first use. */
export async function ensureCalendar(ctx: TravelCtx, s: TravelSettings, slot: 'main' | 'maybe'): Promise<string> {
  const existing = await travelCalendarId(ctx.sql, ctx.keys, slot);
  if (existing) return existing;
  const cal = await ctx.google.insertCalendar('main', { summary: slot === 'main' ? 'Travel (🤖)' : 'Travel (maybe)', timeZone: s.timezone });
  const col = slot === 'main' ? 'travel_cal_sealed' : 'maybe_cal_sealed';
  ctx.sql.run(`UPDATE travel_settings SET ${col} = ? WHERE id = 1`, await seal(ctx.keys, cal.id, calCtx(slot)));
  ctx.activity.add('travel_calendar_created', { params: { slot } });
  const colour = slot === 'main' ? s.colour : s.maybe_colour;
  if (colour) {
    ctx.sql.run(`UPDATE travel_settings SET ${slot === 'main' ? 'colour_status' : 'maybe_colour_status'} = 'pending' WHERE id = 1`);
    ctx.jobs.enqueue(TRAVEL_JOBS.colour, {}, { key: 'travel:colour' });
  }
  return cal.id;
}

/** Someone deleted the app's calendar: forget it and every fingerprint in it, then retry. */
function calendarGone(ctx: TravelCtx, slot: 'main' | 'maybe'): never {
  const col = slot === 'main' ? 'travel_cal_sealed' : 'maybe_cal_sealed';
  ctx.sql.run(`UPDATE travel_settings SET ${col} = NULL WHERE id = 1`);
  ctx.sql.run('UPDATE travel_blocks SET out_fp = NULL, ret_fp = NULL, buf_fp = NULL WHERE slot = ?', slot);
  throw new AppError('google_error', true, { http: 404, reason: 'calendar_gone' });
}

async function removeBlocks(ctx: TravelCtx, row: BlockRow): Promise<boolean> {
  if (!row.slot || (!row.out_fp && !row.ret_fp && !row.buf_fp)) return false;
  const calId = await travelCalendarId(ctx.sql, ctx.keys, row.slot);
  if (!calId) return false;
  const [outId, retId, bufId] = await blockIds(ctx, row.event_key);
  if (row.out_fp) await ctx.google.deleteEvent('main', calId, outId);
  if (row.ret_fp) await ctx.google.deleteEvent('main', calId, retId);
  if (row.buf_fp) await ctx.google.deleteEvent('main', calId, bufId);
  return true;
}

function cancelRechecks(ctx: FeatureContext, key: string): void {
  for (const m of RECHECK_MINUTES) ctx.jobs.cancel(recheckKey(key, m));
}

function scheduleRechecks(ctx: FeatureContext, key: string, startMs: number): void {
  const now = ctx.now();
  for (const m of RECHECK_MINUTES) {
    ctx.jobs.cancel(recheckKey(key, m));
    const due = startMs - m * 60_000;
    if (due > now) {
      ctx.jobs.enqueue(TRAVEL_JOBS.recheck, { event_key: key, start_ms: startMs, fresh: m === 90 }, { key: recheckKey(key, m), dueAt: due });
    }
  }
}

/**
 * Planner lookups backed by the GeoService. The planner swallows lookup errors (they
 * mean "unknown, use the fallback window"), which must not hide a spent budget or a
 * broken API key: those are remembered here and rethrown after the planner is done.
 */
class Guard {
  err: unknown = null;
  check(): void {
    if (this.err) throw this.err;
  }
}

function plannerDeps(geo: GeoService, user: TravelUser, guard: Guard, freshness?: TravelFreshness): PlannerDeps {
  const watch = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof BudgetExhausted || err instanceof AppError) guard.err ??= err;
      throw err;
    }
  };
  const coords = (a: string): Promise<LatLng | null> => watch(() => geo.geocode(a));
  return {
    async placeKnown(a) {
      return (await coords(a)) !== null;
    },
    async samePlace(a, b) {
      if (normalizeAddress(a) === normalizeAddress(b)) return true;
      const radius = user.same_place_radius_m ?? 300;
      if (radius <= 0) return false;
      const [ca, cb] = [await coords(a), await coords(b)];
      if (!ca || !cb) return false;
      return distanceMeters(ca, cb) <= radius;
    },
    async travelSeconds(from, to, at, timeType) {
      if (normalizeAddress(from) === normalizeAddress(to)) return 0;
      const [cf, ct] = [await coords(from), await coords(to)];
      if (!cf || !ct) return null;
      try {
        const t = await watch(() => geo.travelTime(cf, ct, at, timeType, freshness?.maxTravelAgeSeconds));
        return t.fallback ? Math.round(t.durationSeconds * FALLBACK_INFLATION) : t.durationSeconds;
      } catch (err) {
        if (err instanceof NoRouteError) return null;
        throw err;
      }
    },
  };
}

function bump(counts: Record<string, number>, k: string, n = 1): void {
  counts[k] = (counts[k] ?? 0) + n;
}

export async function runPlan(ctx: TravelCtx, opts: RunOptions): Promise<RunResult> {
  const result: RunResult = { processed: new Set(), counts: {}, touched: new Map() };
  const now = ctx.now();
  const s = await loadSettings(ctx.sql, ctx.keys);
  if (!ctx.connections.isUsable('main')) return result;

  const active = s.enabled && !!s.home_address;
  if (!active) {
    // Travel blocks switched off (or no home yet): upcoming blocks go, past ones stay as history.
    if (opts.full) {
      await cleanup(ctx, opts, new Set(), null, result);
      ctx.sql.run('DELETE FROM travel_upcoming');
    }
    return result;
  }
  const geo = mapsFor(ctx, s);
  // The invitations' "Maybe" calendar is never read: its events arrive as invitations in the
  // main calendar, where the Yes/Maybe/unanswered rules apply (no double blocks).
  const skip = new Set(await invitationsOwnMainCalendars(ctx));
  const listed = await listWindow(ctx, readCalendars(s).filter((c) => !skip.has(c)), opts.fromMs, opts.toMs);
  const user = plannerUser(s);
  const tz = s.timezone;
  const { trips, pauses } = await activePeriods(ctx.sql, ctx.keys);
  // "Travel:" markers only from your own events or ones you accepted: an unanswered
  // invitation must not move your home for a week.
  const markers = getTravelCalEvents(listed.filter((l) => l.ev.status !== 'cancelled' && attendance(l.ev) === 'yes').map((l) => l.ev));

  const overrides = new Map(ctx.sql.all<{ event_key: string; mode: OverrideMode }>(
    'SELECT event_key, mode FROM travel_overrides').map((r) => [r.event_key, r.mode]));
  if (opts.full) await adoptBufferEdits(ctx, opts.toMs, new Map(listed.map((l) => [l.key, Date.parse(l.ev.start?.dateTime ?? '')])));
  const tripBuffers = new Map(ctx.sql.all<{ event_key: string; minutes: number }>(
    'SELECT event_key, minutes FROM travel_trip_buffers').map((r) => [r.event_key, r.minutes]));
  const seen = new Set<string>();
  /** Work events, and whether they're at the work address (no place of their own, or one no map finds). */
  const work = new Map<string, { atWorkAddress: boolean }>();
  const upcoming = async (l: Listed, view: Omit<UpcomingView, 'title'>) => {
    if (opts.targets && !opts.targets.has(l.key)) return;
    seen.add(l.key);
    const w = work.get(l.key);
    await saveUpcoming(ctx, l, { title: l.ev.summary ?? '(no title)', ...view, work: !!w, at_work_address: w?.atWorkAddress ?? false });
  };
  const atWork = (l: Listed): Listed => ({ ev: { ...l.ev, location: s.work_address! }, key: l.key });
  const without = (kind: EventKind, maybe: boolean, reason: ReasonCode): Omit<UpcomingView, 'title'> => ({
    category: kind.trip?.category ?? null, arrival: kind.trip?.arrival ?? null, decided_by: kind.source, maybe,
    blocks: { outbound: null, buffer: null, return: null }, reasons: { outbound: reason, return: reason },
    modes: { outbound: null, return: null },
  });

  const eligible: Array<{ l: Listed; maybe: boolean; kind: EventKind }> = [];
  const workGuard = new Guard();
  for (const listedOne of listed) {
    let l = listedOne;
    if (isWorkEvent(l.ev, s)) {
      // A work event without a place (or with "TBD" and the like) is at work; one with its own
      // place keeps it. One with no place but a video call is an online meeting: no travel.
      const own = !!l.ev.location?.trim() && !isPlaceholderPlace(l.ev.location);
      const atWorkAddress = !own && !!s.work_address && !hasVideoLink(l.ev);
      work.set(l.key, { atWorkAddress });
      if (atWorkAddress) l = atWork(l);
    }
    const e = eligibility(l.ev, s.maybe_mode);
    if (!e.ok) {
      if (e.reason === 'online' && Date.parse(l.ev.start.dateTime ?? '') > now) bump(result.counts, 'skipped_online');
      continue;
    }
    const start = new Date(l.ev.start.dateTime!);
    const future = start.getTime() > now;
    const kind = classifyEvent(l.ev, overrides.get(l.key) ?? null);
    if (isEventPaused(pauses, localDateStr(start, tz), localMinutesSinceMidnight(start, tz))) {
      if (future) {
        bump(result.counts, 'skipped_paused');
        await upcoming(l, without(kind, e.maybe, 'paused'));
      }
      continue;
    }
    if (kind.skip) {
      // "no travel" in the notes, or "skip" chosen in the app: no blocks, and it doesn't chain.
      if (future) {
        bump(result.counts, 'skipped_by_you');
        await upcoming(l, without(kind, e.maybe, kind.source === 'override' ? 'skipped_by_you' : 'no_travel_keyword'));
      }
      continue;
    }
    if (work.has(l.key) && !work.get(l.key)!.atWorkAddress && s.work_address) {
      // Its own place, but one no map finds (a meeting room's name): at work after all.
      // Geocodes are cached, so this costs little after the first run.
      let found = true;
      try {
        found = (await geo.geocode(l.ev.location!)) !== null;
      } catch (err) {
        if (err instanceof BudgetExhausted || err instanceof AppError) workGuard.err ??= err;
      }
      workGuard.check();
      if (!found) {
        work.set(l.key, { atWorkAddress: true });
        l = atWork(l);
      }
    }
    eligible.push({ l, maybe: e.maybe, kind });
  }

  // The planner sees events under their keys, titles replaced by the key too: it knows
  // the old worker's block titles and would otherwise drop a real event called "Leave for …".
  const titles = new Map(eligible.map(({ l }) => [l.key, l.ev.summary ?? '(no title)']));
  const plannerEvents = eligible.map(({ l }) => ({ ...l.ev, id: l.key, summary: l.key }));
  const kinds = new Map<string, PlannerKind>(eligible.map(({ l, kind }) => [l.key, { noReturn: kind.noReturn, arrival: kind.arrival }]));

  // Round trips: the trip back needs no block from home. Being away in between is only
  // suggested (needs you, and a "?" on the calendar page): nothing counts until there is a
  // "Travel:" event or a time away. Geocodes are cached, so this costs little after the first run.
  const pairGuard = new Guard();
  const pairs = await pairTrips(
    eligible.filter(({ kind }) => kind.trip).map(({ l, kind }) => ({
      key: l.key, startMs: Date.parse(l.ev.start.dateTime!), endMs: Date.parse(l.ev.end.dateTime!),
      location: l.ev.location!, arrival: kind.trip!.arrival,
    })),
    user.home_address,
    async (a) => {
      try {
        return await geo.geocode(a);
      } catch (err) {
        if (err instanceof BudgetExhausted || err instanceof AppError) pairGuard.err ??= err;
        throw err;
      }
    },
    user.same_place_radius_m, s.trip_pair_days
  );
  pairGuard.check();
  const awayBack = new Set(pairs.map((p) => p.back.key));
  const periods = trips;
  if (opts.full) suggestAway(ctx, pairs, tz, [
    ...trips.map((t) => [t.start_date, t.end_date] as [string, string]),
    ...markers.map((m) => [m.start.date!, subtractOneDay(m.end.date!)] as [string, string]),
  ]);
  const plan = buildGapPlan(plannerEvents, user, periods, markers, tz, kinds);

  const toProcess = eligible.filter(({ l }) =>
    Date.parse(l.ev.start.dateTime!) > now && (!opts.targets || opts.targets.has(l.key)));
  const procKeys = new Set(toProcess.map(({ l }) => l.key));
  const fresh = opts.fresh ?? new Set<string>();
  const touches = (g: GapDescriptor, set: Set<string>) => set.has(g.aEventId) || set.has(g.bEventId);
  const relevant = plan.gaps.filter((g) => touches(g, procKeys));
  const guard = new Guard();
  const verdicts = [
    ...await resolveGaps(relevant.filter((g) => touches(g, fresh)), user, plannerDeps(geo, user, guard, { maxTravelAgeSeconds: FRESH_MAX_AGE_S })),
    ...await resolveGaps(relevant.filter((g) => !touches(g, fresh)), user, plannerDeps(geo, user, guard)),
  ];
  guard.check();
  const contexts = applyGapVerdicts(plan, verdicts);
  const threshold = notificationSettings(ctx.sql).leave_threshold_minutes;

  for (const { l, maybe, kind } of toProcess) {
    const planned = plannerEvents.find((e) => e.id === l.key)!;
    const context = contexts.get(l.key) ?? baseEventContext(planned, user, periods, markers, tz, kinds.get(l.key));
    try {
      const view = await processOne(ctx, s, geo, {
        l, maybe, kind, context, titles, fresh: fresh.has(l.key), threshold, awayBack: awayBack.has(l.key),
        tripBuffer: tripBuffers.get(l.key) ?? null,
      }, result);
      result.processed.add(l.key);
      await upcoming(l, view);
    } catch (err) {
      // Lookups that found nothing, or a permanent refusal for this one event, stay with
      // that event; a spent budget or a temporary failure stops the run to retry later.
      const perEvent = err instanceof GeocodeFailedError || err instanceof NoRouteError || (err instanceof AppError && !err.retryable);
      if (!perEvent) throw err;
      result.processed.add(l.key); // eligible: keep whatever blocks it has
      const code: ReasonCode = err instanceof AppError ? err.code as ReasonCode
        : err instanceof GeocodeFailedError ? 'geocode_failed' : 'no_route';
      if (err instanceof AppError) recordError(ctx, l, tz, code, null, err.params);
      else recordError(ctx, l, tz, code, err instanceof GeocodeFailedError ? err.which : null);
      bump(result.counts, 'errors');
      await upcoming(l, without(kind, maybe, code));
    }
  }

  if (opts.full) {
    await cleanup(ctx, opts, result.processed, listed, result);
    await watchGoing(ctx, listed, opts);
    // The UI's list: only what this run saw; overrides go once their event has passed.
    for (const r of ctx.sql.all<{ event_key: string }>('SELECT event_key FROM travel_upcoming')) {
      if (!seen.has(r.event_key)) ctx.sql.run('DELETE FROM travel_upcoming WHERE event_key = ?', r.event_key);
    }
  }
  ctx.sql.run('DELETE FROM travel_upcoming WHERE end_ms <= ?', now);
  ctx.sql.run('DELETE FROM travel_overrides WHERE end_ms <= ?', now);
  ctx.sql.run('DELETE FROM travel_trip_buffers WHERE end_ms <= ?', now);
  ctx.sql.run('DELETE FROM travel_quiet WHERE end_ms <= ?', now);
  return result;
}

/**
 * You changed a trip's Buffer event in Google Calendar (longer, shorter, or deleted): that
 * becomes how early to be for this trip, instead of being written over. Compared with the
 * length we last wrote, so our own changes never count as yours; a trip that moved, with its
 * Buffer event or without, hasn't changed how early you want to be.
 */
async function adoptBufferEdits(ctx: TravelCtx, toMs: number, starts: Map<string, number>): Promise<void> {
  const now = ctx.now();
  const rows = ctx.sql.all<BlockRow>(
    'SELECT * FROM travel_blocks WHERE buf_fp IS NOT NULL AND buf_minutes IS NOT NULL AND start_ms > ? AND start_ms <= ?', now, toMs);
  for (const slot of ['main', 'maybe'] as const) {
    const byId = new Map<string, BlockRow>();
    for (const row of rows) if (row.slot === slot) byId.set((await blockIds(ctx, row.event_key))[2], row);
    const calId = byId.size ? await travelCalendarId(ctx.sql, ctx.keys, slot) : null;
    if (!calId) continue;
    let pageToken: string | undefined;
    do {
      const page = await ctx.google.listEvents('main', calId, {
        timeMin: new Date(now).toISOString(), timeMax: new Date(toMs + LOOKBACK_MS).toISOString(),
        singleEvents: 'true', showDeleted: 'true', maxResults: '2500', ...(pageToken ? { pageToken } : {}),
      }).catch((err: unknown) => {
        if (httpStatusOf(err) === 404) return null; // the calendar was deleted: the next write notices and starts over
        throw err;
      });
      for (const ev of page?.items ?? []) {
        const row = byId.get(ev.id);
        if (!row) continue;
        let minutes: number;
        if (ev.status === 'cancelled') minutes = 0;
        else if (ev.start?.dateTime) {
          const before = (start: number) => Math.round((start - Date.parse(ev.start.dateTime!)) / 60_000);
          if (before(row.start_ms) === row.buf_minutes) continue;
          minutes = before(starts.get(row.event_key) || row.start_ms);
        } else continue;
        if (minutes === row.buf_minutes || minutes < 0 || minutes > MAX_TRIP_BUFFER_MINUTES) continue;
        setTripBuffer(ctx, row.event_key, minutes, row.start_ms, row.end_ms);
        log.info('travel_buffer_adopted', { event_ref: row.event_key.slice(0, 16), minutes });
      }
      pageToken = page?.nextPageToken;
    } while (pageToken);
  }
}

export const MAX_TRIP_BUFFER_MINUTES = 600;

/** How early to be for one trip; null = the usual for its kind. */
export function setTripBuffer(s: Pick<FeatureContext, 'sql'>, key: string, minutes: number | null, startMs: number, endMs: number): void {
  if (minutes === null) s.sql.run('DELETE FROM travel_trip_buffers WHERE event_key = ?', key);
  else s.sql.run(
    `INSERT INTO travel_trip_buffers (event_key, minutes, start_ms, end_ms) VALUES (?, ?, ?, ?)
     ON CONFLICT(event_key) DO UPDATE SET minutes = excluded.minutes, start_ms = excluded.start_ms, end_ms = excluded.end_ms`,
    key, minutes, startMs, endMs);
}

/**
 * Two trips that make you away in between, and nothing that says so: ask, once per pair.
 * An item whose trips changed, or that you confirmed, goes away by itself.
 */
function suggestAway(ctx: TravelCtx, pairs: TripPair[], tz: string, known: Array<[string, string]>): void {
  const wanted = new Map<string, Record<string, string | number>>();
  for (const p of pairs) {
    if (p.back.startMs <= ctx.now()) continue;
    const [from, to] = [localDateStr(new Date(p.out.endMs), tz), localDateStr(new Date(p.back.startMs), tz)];
    if (known.some(([a, b]) => a <= to && b >= from)) continue;
    if (ctx.sql.one('SELECT 1 AS x FROM travel_quiet WHERE event_key = ?', p.out.key)) continue;
    const params = {
      event_start: isoWithOffset(p.out.startMs, tz), event_back: isoWithOffset(p.back.startMs, tz), event_ref: p.out.key.slice(0, 16),
    };
    wanted.set(JSON.stringify(params), params);
  }
  // Deleted rather than resolved: "resolved" means you dismissed it, which must stick.
  for (const item of ctx.needsYou.open()) {
    if (item.kind === AWAY_KIND && !wanted.has(JSON.stringify(item.params))) ctx.sql.run('DELETE FROM needs_you WHERE id = ?', item.id);
  }
  for (const params of wanted.values()) if (!ctx.needsYou.raisedSince(AWAY_KIND, params, 0)) ctx.needsYou.add(AWAY_KIND, params);
}
export const AWAY_KIND = 'trip_away_unconfirmed';

async function saveUpcoming(ctx: FeatureContext, l: Listed, view: UpcomingView): Promise<void> {
  ctx.sql.run(
    `INSERT INTO travel_upcoming (event_key, start_ms, end_ms, view_sealed, seen_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(event_key) DO UPDATE SET start_ms = excluded.start_ms, end_ms = excluded.end_ms,
       view_sealed = excluded.view_sealed, seen_at = excluded.seen_at`,
    l.key, Date.parse(l.ev.start.dateTime!), Date.parse(l.ev.end.dateTime!),
    await sealJson(ctx.keys, view, upcomingCtx(l.key)), ctx.now()
  );
  // What you chose for an event follows it when it moves, so it's purged when the event has passed.
  const [start, end] = [Date.parse(l.ev.start.dateTime!), Date.parse(l.ev.end.dateTime!)];
  for (const table of ['travel_overrides', 'travel_trip_buffers']) {
    ctx.sql.run(`UPDATE ${table} SET start_ms = ?, end_ms = ? WHERE event_key = ?`, start, end, l.key);
  }
  ctx.sql.run('UPDATE travel_quiet SET end_ms = MAX(end_ms, ?) WHERE event_key = ?', end, l.key);
}

interface ProcessInput {
  l: Listed;
  maybe: boolean;
  kind: EventKind;
  /** The trip back of a round trip: you're already at its start, so no outbound block. */
  awayBack: boolean;
  /** How early to be for this one trip, when you set it; null = the usual for its kind. */
  tripBuffer: number | null;
  context: EventProcessContext;
  titles: Map<string, string>;
  fresh: boolean;
  threshold: number;
}

type Leg = 'out' | 'ret' | 'buf';
type Fps = Record<Leg, string | null>;

async function processOne(ctx: TravelCtx, s: TravelSettings, geo: GeoService, i: ProcessInput, result: RunResult): Promise<Omit<UpcomingView, 'title'>> {
  const { l, maybe, context, kind } = i;
  const key = l.key;
  const now = ctx.now();
  const user = plannerUser(s);
  const startMs = Date.parse(l.ev.start.dateTime!);
  const endMs = Date.parse(l.ev.end.dateTime!);
  const location = l.ev.location!;
  const title = i.titles.get(key) ?? '(no title)';
  const freshness = i.fresh ? { maxTravelAgeSeconds: FRESH_MAX_AGE_S } : undefined;
  const row = getRow(ctx, key);
  // A trip: arrive its buffer early (instead of the normal buffer), optionally shown as its own event.
  const trip = kind.trip ? { category: kind.trip.category, bufferSeconds: (i.tripBuffer ?? s.trip_buffers[kind.trip.category]) * 60 } : undefined;
  const reasons: UpcomingView['reasons'] = { outbound: null, return: null };
  const modes: NonNullable<UpcomingView['modes']> = { outbound: null, return: null };

  const bodies: Record<Leg, Partial<CalendarEvent> | null> = { out: null, ret: null, buf: null };
  let departureMs: number | null = null;
  const out = i.awayBack ? null : await decideLeg(context.originAddress, location, new Date(startMs), 'arrival', user, geo, freshness);
  if (!out) {
    reasons.outbound = 'round_trip';
  } else if (!out.skip) {
    const chainedFromTitle = context.chainedFrom ? (i.titles.get(context.chainedFrom.summary) ?? '(no title)') : null;
    const built = outboundBlock({
      eventKey: key, title, location, startMs, origin: context.originAddress, context, chainedFromTitle,
      travel: out.travel, effectiveSeconds: out.effectiveSeconds, bufferSeconds: user.buffer_time, maybe, ...(trip ? { trip } : {}),
    });
    bodies.out = built.body;
    modes.outbound = out.travel.mode;
    departureMs = built.departureMs;
  } else {
    reasons.outbound = out.reason === 'too-short' ? 'too_short' : 'same_place';
    bump(result.counts, `skipped_${reasons.outbound}`);
  }
  if (trip && s.trip_buffer_block && trip.bufferSeconds > 0) {
    bodies.buf = bufferBlock({ eventKey: key, title, location, startMs, category: trip.category, bufferSeconds: trip.bufferSeconds, maybe });
  }

  // The return leg is decided even when the outbound one isn't needed (an event next to
  // the previous one can still need a way home). The old worker skipped it then.
  if (context.needsReturnHome) {
    const ret = await decideLeg(location, context.returnHomeDest, new Date(endMs), 'departure', user, geo, freshness);
    if (!ret.skip) {
      bodies.ret = returnBlock({
        eventKey: key, title, from: location, to: context.returnHomeDest, endMs,
        travel: ret.travel, effectiveSeconds: ret.effectiveSeconds, bufferSeconds: user.buffer_time, maybe,
      });
      modes.return = ret.travel.mode;
    } else {
      reasons.return = ret.reason === 'too-short' ? 'too_short' : 'same_place';
    }
  } else {
    reasons.return = kind.trip ? 'trip' : kind.noReturn ? 'one_way' : user.return_home_window <= 0 ? 'return_off'
      : context.staysForNext ? 'stay' : 'chained';
  }

  const slot: 'main' | 'maybe' = maybe && s.maybe_calendar === 'separate' ? 'maybe' : 'main';
  const fp = async (b: Partial<CalendarEvent> | null) => b ? lookupHash(ctx.keys, 'travel-fp', `${slot}\u0000${JSON.stringify(b)}`) : null;
  const next: Fps = { out: await fp(bodies.out), ret: await fp(bodies.ret), buf: await fp(bodies.buf) };

  const cur: Fps = { out: row?.out_fp ?? null, ret: row?.ret_fp ?? null, buf: row?.buf_fp ?? null };
  if (row && row.slot && row.slot !== slot && (cur.out || cur.ret || cur.buf)) {
    // Moved between "Travel (🤖)" and "Travel (maybe)": take the old ones out first.
    await removeBlocks(ctx, row);
    cur.out = cur.ret = cur.buf = null;
  }

  // Decided from the row as it was before this run touched it (the saves between the
  // legs keep the old start, departure and revision, so a restart decides the same).
  if (!row || row.start_ms !== startMs) scheduleRechecks(ctx, key, startMs);

  const legs: Leg[] = ['out', 'ret', 'buf'];
  const bufMinutes = bodies.buf && trip ? Math.round(trip.bufferSeconds / 60) : null;
  // Only what the Buffer event really shows: anything else would later look like your edit.
  let shownBuffer = row?.buf_minutes ?? null;
  if (legs.some((leg) => next[leg] !== cur[leg])) {
    const [outId, retId, bufId] = await blockIds(ctx, key);
    const ids: Record<Leg, string> = { out: outId, ret: retId, buf: bufId };
    const calId = await ensureCalendar(ctx, s, slot);
    for (const leg of legs) {
      const prev = cur[leg];
      if (next[leg] === prev) continue;
      const body = bodies[leg];
      try {
        if (body) {
          const { action } = await upsertDerived(ctx.google, 'main', calId, ids[leg], body);
          bump(result.counts, prev ? 'updated' : action === 'updated' ? 'updated' : 'created');
          result.touched.set(key, startMs);
        } else if (prev) {
          await ctx.google.deleteEvent('main', calId, ids[leg]);
          bump(result.counts, 'removed');
          result.touched.set(key, startMs);
        }
      } catch (err) {
        if (httpStatusOf(err) === 404) calendarGone(ctx, slot);
        throw err;
      }
      cur[leg] = next[leg];
      if (leg === 'buf') shownBuffer = bufMinutes;
      // Save after each write, so a budget cut between the legs doesn't redo the earlier ones.
      saveRow(ctx, {
        key, startMs: row?.start_ms ?? startMs, endMs: row?.end_ms ?? endMs, slot, fps: cur,
        departureMs: row ? row.departure_ms : null, rev: row?.rev ?? s.rev, fresh: false, row, bufMinutes: shownBuffer,
      });
    }
  }
  saveRow(ctx, {
    key, startMs, endMs, slot, fps: next, departureMs, rev: s.rev, fresh: i.fresh, row,
    bufMinutes,
  });

  // "Leave time changed by more than X min", for changes in the world (transit, a trip
  // before it), not for a settings change that shifts every block at once, nor for an
  // event that itself moved (you moved it, or the "going" push covers it).
  if (row && row.departure_ms !== null && departureMs !== null && row.rev === s.rev && row.start_ms === startMs
      && Math.abs(departureMs - row.departure_ms) > i.threshold * 60_000 && departureMs > now) {
    await notify(ctx, 'leave_time_changed', {
      event_start: new Date(startMs).toISOString(),
      old_leave: new Date(row.departure_ms).toISOString(),
      new_leave: new Date(departureMs).toISOString(),
    }, { expiresAt: departureMs });
    bump(result.counts, 'pushed');
  }

  const span = (b: Partial<CalendarEvent> | null) => b ? { start: Date.parse(b.start!.dateTime!), end: Date.parse(b.end!.dateTime!) } : null;
  return {
    category: kind.trip?.category ?? null, arrival: kind.trip?.arrival ?? null, decided_by: kind.source, maybe,
    blocks: { outbound: span(bodies.out), buffer: span(bodies.buf), return: span(bodies.ret) },
    reasons,
    modes,
  };
}

function saveRow(ctx: FeatureContext, r: {
  key: string; startMs: number; endMs: number; slot: 'main' | 'maybe'; fps: Fps;
  departureMs: number | null; rev: number; fresh: boolean; row: BlockRow | null; bufMinutes: number | null;
}): void {
  const now = ctx.now();
  ctx.sql.run(
    `INSERT INTO travel_blocks (event_key, start_ms, end_ms, slot, out_fp, ret_fp, buf_fp, departure_ms, rev, error_code, checked_at, fresh_at, buf_minutes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
     ON CONFLICT(event_key) DO UPDATE SET start_ms = excluded.start_ms, end_ms = excluded.end_ms, slot = excluded.slot,
       out_fp = excluded.out_fp, ret_fp = excluded.ret_fp, buf_fp = excluded.buf_fp, departure_ms = excluded.departure_ms, rev = excluded.rev,
       error_code = NULL, checked_at = excluded.checked_at, fresh_at = COALESCE(excluded.fresh_at, travel_blocks.fresh_at),
       buf_minutes = excluded.buf_minutes`,
    r.key, r.startMs, r.endMs, r.slot, r.fps.out, r.fps.ret, r.fps.buf, r.departureMs, r.rev, now, r.fresh ? now : null, r.bufMinutes
  );
}

function recordError(
  ctx: FeatureContext, l: Listed, tz: string, reason: ReasonCode, which: string | null, errParams?: Record<string, string | number>
): void {
  const startMs = Date.parse(l.ev.start.dateTime!);
  const endMs = Date.parse(l.ev.end.dateTime!);
  const now = ctx.now();
  ctx.sql.run(
    `INSERT INTO travel_blocks (event_key, start_ms, end_ms, slot, out_fp, ret_fp, departure_ms, rev, error_code, checked_at)
     VALUES (?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, ?)
     ON CONFLICT(event_key) DO UPDATE SET error_code = excluded.error_code, checked_at = excluded.checked_at`,
    l.key, startMs, endMs, reason, now
  );
  // An origin that can't be found is usually home or a trip address: one item, not one per event.
  if (errParams) {
    // A refusal from Google (bad request, API not enabled, …): one item per kind of refusal.
    ctx.needsYou.add('travel_failed', { reason, ...pickCodes(errParams) });
    log.warn('travel_event_failed', { reason, http: errParams.http, api: String(errParams.api ?? ''), event_ref: l.key.slice(0, 16) });
    return;
  }
  ctx.needsYou.add('travel_time_not_found', which === 'origin'
    ? { reason, which }
    : { reason, ...(which ? { which } : {}), event_start: isoWithOffset(startMs, tz), event_ref: l.key.slice(0, 16) });
  log.warn('travel_lookup_failed', { reason, which: which ?? undefined, event_ref: l.key.slice(0, 16) });
}

function pickCodes(p: Record<string, string | number>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of ['http', 'api', 'reason'] as const) if (p[k] !== undefined) out[k === 'reason' ? 'detail' : k] = p[k]!;
  return out;
}

/**
 * Removes blocks whose event vanished or stopped qualifying. Upcoming events must still
 * be eligible; events that started within the last day lose their blocks only when the
 * event is gone altogether; older ones are history: the row goes, the blocks stay.
 */
async function cleanup(ctx: TravelCtx, opts: RunOptions, eligibleKeys: Set<string>, listed: Listed[] | null, result: RunResult): Promise<void> {
  const now = ctx.now();
  const present = new Set((listed ?? []).filter((l) => l.ev.status !== 'cancelled').map((l) => l.key));
  for (const row of ctx.sql.all<BlockRow>('SELECT * FROM travel_blocks ORDER BY start_ms')) {
    if (row.start_ms > opts.toMs) continue;
    let remove: boolean;
    if (row.start_ms > now) remove = !eligibleKeys.has(row.event_key);
    else if (row.start_ms >= now - LOOKBACK_MS) remove = listed !== null && !present.has(row.event_key);
    else {
      ctx.sql.run('DELETE FROM travel_blocks WHERE event_key = ?', row.event_key);
      continue;
    }
    if (!remove) continue;
    if (await removeBlocks(ctx, row)) {
      bump(result.counts, 'removed', (row.out_fp ? 1 : 0) + (row.ret_fp ? 1 : 0) + (row.buf_fp ? 1 : 0));
      result.touched.set(row.event_key, row.start_ms);
    }
    ctx.sql.run('DELETE FROM travel_blocks WHERE event_key = ?', row.event_key);
    cancelRechecks(ctx, row.event_key);
  }
}

/** Accepted invitations: push when one moves or is cancelled (PLAN 6.4). */
async function watchGoing(ctx: TravelCtx, listed: Listed[], opts: RunOptions): Promise<void> {
  const now = ctx.now();
  const rows = new Map(ctx.sql.all<{ event_key: string; start_ms: number; end_ms: number; place_hash: string | null }>(
    'SELECT * FROM travel_going').map((r) => [r.event_key, r]));
  const seen = new Set<string>();
  for (const { ev, key } of listed) {
    const row = rows.get(key);
    if (ev.status === 'cancelled') {
      if (row && row.start_ms > now) {
        await notify(ctx, 'going_changed', { change: 'cancelled', event_start: new Date(row.start_ms).toISOString() }, { expiresAt: row.end_ms });
        ctx.sql.run('DELETE FROM travel_going WHERE event_key = ?', key);
      }
      continue;
    }
    if (!ev.start.dateTime && !ev.start.date) continue;
    if (!isAcceptedInvitation(ev)) {
      if (row) ctx.sql.run('DELETE FROM travel_going WHERE event_key = ?', key); // you changed your answer
      continue;
    }
    const startMs = Date.parse(ev.start.dateTime ?? ev.start.date!);
    const endMs = Date.parse(ev.end.dateTime ?? ev.end.date ?? ev.start.dateTime ?? ev.start.date!);
    if (startMs <= now) continue;
    seen.add(key);
    const place = ev.location ? await lookupHash(ctx.keys, 'travel-place', normalizeAddress(ev.location)) : null;
    if (row) {
      const moved = row.start_ms !== startMs || row.end_ms !== endMs;
      const placeChanged = row.place_hash !== place;
      if (moved || placeChanged) {
        await notify(ctx, 'going_changed', {
          change: moved ? 'moved' : 'place_changed',
          event_start: new Date(startMs).toISOString(),
          old_start: new Date(row.start_ms).toISOString(),
          place_changed: placeChanged,
        }, { expiresAt: endMs });
      }
    }
    ctx.sql.run(
      `INSERT INTO travel_going (event_key, start_ms, end_ms, place_hash) VALUES (?, ?, ?, ?)
       ON CONFLICT(event_key) DO UPDATE SET start_ms = excluded.start_ms, end_ms = excluded.end_ms, place_hash = excluded.place_hash`,
      key, startMs, endMs, place
    );
  }
  // Past, or no longer in the window and not reported cancelled: forget quietly.
  for (const r of rows.values()) {
    if (!seen.has(r.event_key) && (r.start_ms <= now || r.start_ms <= opts.toMs)) {
      ctx.sql.run('DELETE FROM travel_going WHERE event_key = ?', r.event_key);
    }
  }
}

// ---- Jobs -------------------------------------------------------------------------

/** How far back a run reads: a day, or far enough to see the trip out of a round trip you're on. */
export function readBackMs(s: Pick<TravelSettings, 'trip_pair_days'>): number {
  const days = Number.isFinite(s.trip_pair_days) ? s.trip_pair_days : 0;
  return Math.max(LOOKBACK_MS, days * 86_400_000);
}

export async function replanJob(ctx: TravelCtx): Promise<void> {
  const now = ctx.now();
  const s = await loadSettings(ctx.sql, ctx.keys);
  const toMs = endOfDayInTimezone(new Date(now), HORIZON_DAYS, s.timezone).getTime();
  // The next regular replan is queued first, so a failing run can't end the cycle
  // (if this one is retried, the queue merges the two and keeps the earlier time).
  ctx.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY, dueAt: now + REPLAN_INTERVAL_MS });
  purgeGeoCache(ctx.sql, now);
  const result = await runPlan(ctx, { fromMs: now - readBackMs(s), toMs, full: true });
  ctx.sql.run('UPDATE travel_settings SET last_run_at = ? WHERE id = 1', now);
  const c = result.counts;
  if ((c.created ?? 0) + (c.updated ?? 0) + (c.removed ?? 0) + (c.errors ?? 0) > 0) {
    ctx.activity.add('travel_blocks', { counts: c, params: oneEventParams(ctx, result) });
  }
  log.info('travel_replan', { processed: result.processed.size, ...c });
}

export async function recheckJob(ctx: TravelCtx, payload: { event_key?: unknown; start_ms?: unknown; fresh?: unknown }): Promise<void> {
  const key = String(payload.event_key ?? '');
  const row = getRow(ctx, key);
  if (!row || row.start_ms !== Number(payload.start_ms)) return; // moved or gone: the replan rescheduled it
  const fresh = payload.fresh === true;
  const s = await loadSettings(ctx.sql, ctx.keys);
  const result = await runPlan(ctx, {
    fromMs: Math.min(row.start_ms - NEIGHBOURHOOD_MS, ctx.now() - readBackMs(s)),
    toMs: row.end_ms + NEIGHBOURHOOD_MS,
    targets: new Set([key]),
    fresh: fresh ? new Set([key]) : new Set(),
    full: false,
  });
  if (!result.processed.has(key)) ctx.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY });
  const c = result.counts;
  if ((c.updated ?? 0) + (c.created ?? 0) + (c.removed ?? 0) > 0) {
    ctx.activity.add('travel_blocks', { counts: c, params: { recheck: fresh ? 'fresh' : 'normal', ...oneEventParams(ctx, result) } });
  }
}

/** `event_start` when the entry is about one event (blocks of one event changed, no errors elsewhere). */
function oneEventParams(ctx: TravelCtx, result: RunResult): { event_start?: string } {
  return result.counts.errors ? {} : oneEventStart(ctx.sql, result.touched.values());
}

/** Sets the travel calendars' colours (calendarList.patch, any hex). */
export async function colourJob(ctx: TravelCtx): Promise<void> {
  const s = await loadSettings(ctx.sql, ctx.keys);
  for (const slot of ['main', 'maybe'] as const) {
    const colour = slot === 'main' ? s.colour : s.maybe_colour;
    const status = slot === 'main' ? s.colour_status : s.maybe_colour_status;
    const col = slot === 'main' ? 'colour_status' : 'maybe_colour_status';
    if (!colour || status !== 'pending') continue;
    let calId = await travelCalendarId(ctx.sql, ctx.keys, slot);
    if (!calId) {
      // Applied when the calendar is first made; never makes one while travel is off.
      if (slot === 'maybe' || !s.enabled || !s.home_address) continue;
      calId = await ensureCalendar(ctx, s, 'main');
    }
    try {
      await ctx.google.patchCalendarListColour('main', calId, colour, readableOn(colour));
      ctx.sql.run(`UPDATE travel_settings SET ${col} = 'applied' WHERE id = 1`);
    } catch (err) {
      if (!(err instanceof AppError) || err.retryable) throw err;
      const missingScope = err.params.http === 403;
      ctx.sql.run(`UPDATE travel_settings SET ${col} = ? WHERE id = 1`, missingScope ? 'missing_scope' : 'error');
      log.warn('travel_colour_failed', { http: err.params.http, reason: String(err.params.reason ?? '') });
    }
  }
}

/** Black or white text, whichever reads better on the colour. */
export function readableOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000000' : '#ffffff';
}
