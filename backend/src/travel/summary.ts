import { BudgetExhausted } from '../brain/errors';
import type { FeatureContext } from '../brain/features';
import type { CalendarEvent } from '../google/types';
import { isOwnedBy } from '../google/upsert';
import { invitationsOwnMainCalendars } from '../invitations/store';
import { log } from '../log';
import { attendance, isUnplaceable } from './eligibility';
import { getTravelCalEvents, resolveEffectiveAddress } from './context';
import { NoRouteError, type RouteMode } from './geo';
import { FALLBACK_INFLATION } from './needs-travel';
import { listWindow, mapsFor, type Listed, type TravelCtx } from './run';
import { activePeriods, loadSettings } from './settings';
import { localDateStr, localMinutesSinceMidnight } from './timezone';
import { readCalendars } from './work';

/**
 * Travel info for an invitation (PLAN 6.1): "32 min by transit from home · clashes with
 * Work". For the invitations feature to call from its own job handler (inside a tick:
 * it costs a few budgeted requests, and BudgetExhausted propagates like any lookup).
 *
 * Home is the effective home at the event's start (trips and "Travel:" markers count).
 * Clashes are events you're going to in the main account's travel calendars that
 * overlap it. Titles are returned for the invitation's description, which lives in
 * Google only; don't store them.
 */
export interface TravelSummary {
  minutes: number | null;
  mode: RouteMode | null;
  /** Driving estimate ×1.33 because the chosen mode found no route. */
  fallback: boolean;
  /** With a fallback: the mode that found no route. */
  wanted?: RouteMode;
  /** Why minutes is null. */
  reason: 'no_location' | 'online' | 'home_missing' | 'geocode_failed' | 'no_route' | 'all_day' | null;
  clashes: Array<{ summary: string | null; start: string; end: string }>;
}

/** The main account's travel calendars, without the invitations' own Maybe calendar (as in a replan). */
async function travelCalendars(ctx: FeatureContext, calendars: string[]): Promise<string[]> {
  const skip = new Set(await invitationsOwnMainCalendars(ctx));
  return calendars.filter((c) => !skip.has(c));
}

/**
 * `around`: the travel calendars already read over a window covering the event (from
 * goingWindow), so many summaries can share one read. Without it, the event's own span is read.
 */
export async function travelSummaryFor(ctx: TravelCtx, event: CalendarEvent, around?: Listed[]): Promise<TravelSummary> {
  const out: TravelSummary = { minutes: null, mode: null, fallback: false, reason: null, clashes: [] };
  const startStr = event.start.dateTime;
  const endStr = event.end.dateTime;
  if (!startStr || !endStr) return { ...out, reason: 'all_day' };
  const startMs = Date.parse(startStr);
  const endMs = Date.parse(endStr);
  const s = await loadSettings(ctx.sql, ctx.keys);

  if (!around) {
    around = ctx.connections.isUsable('main') ? await listWindow(ctx, await travelCalendars(ctx, readCalendars(s)), startMs, endMs) : [];
  }
  for (const { ev } of around) {
    if (ev.status === 'cancelled' || isOwnedBy(ev) || ev.transparency === 'transparent') continue;
    if (ev.eventType && ev.eventType !== 'default') continue;
    if (!ev.start.dateTime || !ev.end.dateTime) continue;
    if (ev.id === event.id || (event.iCalUID && ev.iCalUID === event.iCalUID)) continue;
    if (attendance(ev) !== 'yes') continue;
    if (Date.parse(ev.start.dateTime) < endMs && Date.parse(ev.end.dateTime) > startMs) {
      out.clashes.push({ summary: ev.summary ?? null, start: ev.start.dateTime, end: ev.end.dateTime });
    }
  }

  if (!event.location?.trim()) return { ...out, reason: 'no_location' };
  if (isUnplaceable(event.location)) return { ...out, reason: 'online' };
  if (!s.home_address) return { ...out, reason: 'home_missing' };

  const { trips } = await activePeriods(ctx.sql, ctx.keys);
  // As in a replan: "Travel:" markers only from your own events or ones you accepted.
  const markers = getTravelCalEvents(around.map((l) => l.ev).filter((e) => e.status !== 'cancelled' && attendance(e) === 'yes'));
  const start = new Date(startMs);
  const home = resolveEffectiveAddress(s.home_address, trips, markers, localDateStr(start, s.timezone), localMinutesSinceMidnight(start, s.timezone));

  const geo = mapsFor(ctx, s);
  const [from, to] = [await geo.geocode(home), await geo.geocode(event.location)];
  if (!from || !to) return { ...out, reason: 'geocode_failed' };
  try {
    const t = await geo.travelTime(from, to, start, 'arrival');
    const seconds = t.fallback ? Math.round(t.durationSeconds * FALLBACK_INFLATION) : t.durationSeconds;
    return { ...out, minutes: Math.round(seconds / 60), mode: t.mode, fallback: t.fallback, ...(t.wanted ? { wanted: t.wanted } : {}) };
  } catch (err) {
    if (err instanceof NoRouteError) return { ...out, reason: 'no_route' };
    throw err;
  }
}

// ---- The line in an invitation's description (PLAN 6.1) ----------------------------

/** Whether travel info can be computed at all: travel feature installed and on, home set, main usable. */
async function travelInfoAvailable(ctx: FeatureContext): Promise<boolean> {
  if (!ctx.sql.one("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'travel_settings'")) return false;
  if (!ctx.connections.isUsable('main') || !ctx.env.GOOGLE_MAPS_API_KEY) return false;
  const s = await loadSettings(ctx.sql, ctx.keys);
  return s.enabled && !!s.home_address;
}

/** The travel calendars a change in which can change the lines (clashes). Empty when travel info is off. */
export async function travelInfoCalendars(ctx: FeatureContext): Promise<string[]> {
  if (!(await travelInfoAvailable(ctx))) return [];
  return travelCalendars(ctx, readCalendars(await loadSettings(ctx.sql, ctx.keys)));
}

/**
 * Reads the travel calendars once over [fromMs, toMs], for many lines at a time.
 * null when travel info is off (no line for anyone).
 */
export async function goingWindow(ctx: TravelCtx, fromMs: number, toMs: number): Promise<Listed[] | null> {
  if (!(await travelInfoAvailable(ctx))) return null;
  const s = await loadSettings(ctx.sql, ctx.keys);
  return listWindow(ctx, await travelCalendars(ctx, readCalendars(s)), fromMs, toMs);
}

const MAX_CLASH_TITLES = 2;
const HOW: Record<RouteMode, string> = { transit: 'by transit', drive: 'by car', bicycle: 'by bike', walk: 'on foot' };

/** "≈ 32 min by transit from home · clashes with: Work". null when there's nothing to say. */
export function formatTravelLine(sum: TravelSummary): string | null {
  const parts: string[] = [];
  if (sum.minutes !== null) {
    const how = sum.fallback ? `${HOW[sum.wanted ?? 'transit']} (estimated from driving)` : HOW[sum.mode ?? 'transit'];
    parts.push(`≈ ${sum.minutes} min ${how} from home`);
  } else if (sum.reason !== 'no_location' && sum.reason !== 'online') {
    return null; // travel off, no home, or the lookup failed: say nothing
  }
  if (sum.clashes.length) {
    const titles = sum.clashes.slice(0, MAX_CLASH_TITLES).map((c) => c.summary?.trim() || '(no title)');
    const more = sum.clashes.length - titles.length;
    parts.push(`clashes with: ${titles.join(', ')}${more > 0 ? ` +${more} more` : ''}`);
  }
  return parts.length ? parts.join(' · ') : null;
}

export type TravelLineResult = { ok: true; line: string | null } | { ok: false };

/**
 * The line for one invitation (the copy's ID in the main account, so it doesn't clash
 * with itself). `around` from goingWindow; undefined reads the event's span; null means
 * travel info is off. A failed lookup is { ok: false }, so a line already in the copy can
 * stay; running out of budget propagates (the job continues next tick).
 */
export async function travelLineFor(ctx: TravelCtx, event: CalendarEvent, around?: Listed[] | null): Promise<TravelLineResult> {
  try {
    if (around === null) return { ok: true, line: null };
    if (around === undefined && !(await travelInfoAvailable(ctx))) return { ok: true, line: null };
    return { ok: true, line: formatTravelLine(await travelSummaryFor(ctx, event, around)) };
  } catch (err) {
    if (err instanceof BudgetExhausted) throw err;
    log.warn('travel_info_failed', { name: err instanceof Error ? err.name : 'unknown', code: (err as { code?: string }).code ?? null });
    return { ok: false };
  }
}
