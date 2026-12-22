import { AppError, type Budget } from '../brain/errors';
import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { lookupHash } from '../crypto/lookup';
import { openJson, sealJson } from '../crypto/seal';
import { isRetryable } from '../google/client';
import { log } from '../log';
import {
  DEFAULT_ROUTING, distanceMeters, NoRouteError, ROUTE_MODES,
  type GeoService, type LatLng, type RouteMode, type RoutingPrefs, type TravelTimeResult,
} from './geo';
import { normalizeAddress } from './needs-travel';

/**
 * The real GeoService: Google Geocoding API and the Routes API (computeRoutes), with
 * per-installation caches. Only used inside an alarm tick: every call takes one unit of
 * the tick's budget, and BudgetExhausted propagates so the job resumes next tick with
 * whatever was cached so far.
 *
 * Routes API request shape (checked against Google's reference, 2026-12):
 *   POST https://routes.googleapis.com/directions/v2:computeRoutes
 *   X-Goog-Api-Key, X-Goog-FieldMask: routes.duration (duration only keeps it in the
 *   cheapest "Essentials" tier; TRAFFIC_AWARE routing would move it up, so DRIVE asks
 *   for TRAFFIC_UNAWARE; routingPreference is refused for any other mode).
 *   arrivalTime only works for TRANSIT (ignored otherwise), and only TRANSIT accepts a
 *   departureTime in the past: DRIVE, BICYCLE and WALK get no time at all, so their
 *   times don't depend on the hour and are cached per place pair. BICYCLE and WALK are
 *   "beta" at Google (covered in Germany); TWO_WHEELER isn't offered (not available in
 *   Germany, and billed as Enterprise). An empty `routes` means no route. Durations
 *   come back as "123s".
 *
 * Travel mode (settings `travel_mode`): one mode, or 'fastest', which compares all four per
 * journey (see fastest()). A fixed mode that finds no route falls back to a driving estimate
 * (×FALLBACK_INFLATION, "FALLBACK:" blocks), as transit always did.
 */
export const GEOCODE_TTL_MS = 30 * 24 * 3600_000;
export const GEOCODE_MISS_TTL_MS = 7 * 24 * 3600_000;
export const ROUTE_TTL_MS = 7 * 24 * 3600_000;
/** "No transit route" is remembered for a day, then asked again. */
export const ROUTE_MISS_TTL_MS = 24 * 3600_000;

export const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

export interface MapsDeps {
  sql: Sql;
  keys: KeyRing;
  fetch: typeof fetch;
  budget: Budget;
  apiKey: string;
  now(): number;
  countApi(api: string): void;
}

interface CachedRoute {
  seconds: number | null; // null = no route
}

const API_MODE: Record<RouteMode, 'TRANSIT' | 'DRIVE' | 'BICYCLE' | 'WALK'> = {
  transit: 'TRANSIT', drive: 'DRIVE', bicycle: 'BICYCLE', walk: 'WALK',
};

/**
 * Speeds no route of that mode beats on average, door to door (m/s, over the straight-line
 * distance). Only used to skip lookups that can't change the 'fastest' pick, so they're
 * generous: Google routes walking at about 1.3 m/s and cycling at about 4–5 m/s.
 */
const MAX_SPEED: Record<RouteMode, number> = { transit: 70, drive: 70, bicycle: 8, walk: 2 };
/** Walking pace for "is this short enough to ask for walking first". */
const BRISK_WALK = 1.4;

/**
 * The 'fastest' pick: the quickest mode that found a route, except that walking wins when it is
 * at most `walkSlackSeconds` slower than that. null when no mode found a route. Ties go to
 * the earlier mode in ROUTE_MODES.
 */
export function pickFastest(times: Partial<Record<RouteMode, number | null>>, walkSlackSeconds: number): { mode: RouteMode; seconds: number } | null {
  let best: { mode: RouteMode; seconds: number } | null = null;
  for (const mode of ROUTE_MODES) {
    const t = times[mode];
    if (t === null || t === undefined) continue;
    if (!best || t < best.seconds) best = { mode, seconds: t };
  }
  const walk = times.walk;
  if (best && walk !== null && walk !== undefined && walk <= best.seconds + Math.max(0, walkSlackSeconds)) {
    return { mode: 'walk', seconds: walk };
  }
  return best;
}

export class MapsGeo implements GeoService {
  /** Per-run memo so one replan doesn't open the same sealed cache row over and over. */
  private readonly memo = new Map<string, LatLng | null>();

  constructor(private readonly d: MapsDeps, private readonly prefs: RoutingPrefs = DEFAULT_ROUTING) {}

  async geocode(address: string): Promise<LatLng | null> {
    const norm = normalizeAddress(address);
    if (this.memo.has(norm)) return this.memo.get(norm)!;
    const key = await lookupHash(this.d.keys, 'geocode', norm);
    const cached = await this.read<{ ll: LatLng | null }>(key, undefined);
    if (cached) {
      this.memo.set(norm, cached.ll);
      return cached.ll;
    }

    this.d.budget.take();
    this.d.countApi('geocoding');
    const url = `${GEOCODE_URL}?${new URLSearchParams({ address, key: this.d.apiKey })}`;
    let res: Response;
    try {
      res = await this.d.fetch(url);
    } catch {
      throw new AppError('google_error', true, { http: 0, api: 'geocoding' });
    }
    if (!res.ok) throw new AppError('google_error', isRetryable(res.status), { http: res.status, api: 'geocoding' });
    const data = await jsonBody<{ status?: string; results?: Array<{ geometry?: { location?: { lat: number; lng: number } } }> }>(res, 'geocoding');
    let ll: LatLng | null = null;
    if (data.status === 'OK') {
      const loc = data.results?.[0]?.geometry?.location;
      if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) ll = { lat: loc.lat, lng: loc.lng };
    } else if (data.status !== 'ZERO_RESULTS') {
      const status = /^[A-Z_]{1,40}$/.test(data.status ?? '') ? data.status! : 'unknown';
      throw new AppError('google_error', status === 'OVER_QUERY_LIMIT' || status === 'UNKNOWN_ERROR', { http: 200, api: 'geocoding', reason: status });
    }
    await this.write(key, 'geocode', { ll }, ll ? GEOCODE_TTL_MS : GEOCODE_MISS_TTL_MS);
    this.memo.set(norm, ll);
    return ll;
  }

  async travelTime(
    origin: LatLng, destination: LatLng, time: Date, timeType: 'arrival' | 'departure', maxAgeSeconds?: number
  ): Promise<TravelTimeResult> {
    const mode = this.prefs.mode;
    if (mode === 'fastest') return this.fastest(origin, destination, time, timeType, maxAgeSeconds);
    const seconds = await this.route(mode, origin, destination, time, timeType, maxAgeSeconds);
    if (seconds !== null) return { durationSeconds: seconds, mode, fallback: false };
    if (mode !== 'drive') {
      const driving = await this.route('drive', origin, destination, time, 'departure', maxAgeSeconds);
      if (driving !== null) return { durationSeconds: driving, mode: 'drive', fallback: true, wanted: mode };
    }
    throw new NoRouteError();
  }

  /**
   * Fastest of transit, driving, cycling and walking for this journey (walking within the slack
   * wins). Up to four lookups, fewer when one can't change the outcome: a mode whose best
   * possible time (straight-line distance at MAX_SPEED) can't beat what's known is skipped, and
   * a walk short enough to be within the slack is asked first and then wins outright.
   * A mode Google can't route is left out; none at all is NoRouteError.
   */
  private async fastest(
    o: LatLng, dst: LatLng, time: Date, timeType: 'arrival' | 'departure', maxAgeSeconds?: number
  ): Promise<TravelTimeResult> {
    const slack = Math.max(0, this.prefs.walkSlackMinutes) * 60;
    const crow = distanceMeters(o, dst);
    const order: RouteMode[] = crow / BRISK_WALK <= slack
      ? ['walk', 'drive', 'transit', 'bicycle']
      : ['drive', 'transit', 'bicycle', 'walk'];
    const times: Partial<Record<RouteMode, number | null>> = {};
    for (const mode of order) {
      const lowest = crow / MAX_SPEED[mode];
      const lead = pickFastest(times, slack);
      if (lead) {
        if (mode === 'walk') {
          // Walking matters only if it can come within the slack of the fastest.
          if (lowest > lead.seconds + slack) continue;
        } else {
          // Another mode matters only if it can beat the fastest, or (while walking wins)
          // beat walking by more than the slack.
          const bar = lead.mode === 'walk' ? lead.seconds - slack : lead.seconds;
          if (lowest >= bar) continue;
        }
      }
      times[mode] = await this.route(mode, o, dst, time, timeType, maxAgeSeconds);
    }
    const pick = pickFastest(times, slack);
    if (!pick) throw new NoRouteError();
    return { durationSeconds: pick.seconds, mode: pick.mode, fallback: false };
  }

  private async route(
    mode: RouteMode, o: LatLng, dst: LatLng, time: Date, timeType: 'arrival' | 'departure', maxAgeSeconds?: number
  ): Promise<number | null> {
    const api = API_MODE[mode];
    // Same bucketing as the old worker: ~110 m, plus weekday and hour for transit schedules.
    // Only transit depends on the time (and only it is re-asked for the day-of fresh check):
    // the others are asked without one, so a cached time serves every journey between the two places.
    const coords = `${o.lat.toFixed(3)},${o.lng.toFixed(3)}|${dst.lat.toFixed(3)},${dst.lng.toFixed(3)}`;
    const when = api === 'TRANSIT' ? `|${timeType}|${time.getUTCDay()}|${time.getUTCHours()}` : '';
    const key = await lookupHash(this.d.keys, 'route', `${api}|${coords}${when}`);
    const cached = await this.read<CachedRoute>(key, api === 'TRANSIT' ? maxAgeSeconds : undefined);
    if (cached) return cached.seconds;

    const body: Record<string, unknown> = {
      origin: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
      destination: { location: { latLng: { latitude: dst.lat, longitude: dst.lng } } },
      travelMode: api,
    };
    if (api === 'TRANSIT') {
      // The Routes API refuses times in the past (a gap after an event that just ended):
      // ask for a minute from now instead.
      const at = Math.max(time.getTime(), this.d.now() + 60_000);
      body[timeType === 'arrival' ? 'arrivalTime' : 'departureTime'] = new Date(at).toISOString();
    } else if (api === 'DRIVE') {
      body.routingPreference = 'TRAFFIC_UNAWARE';
    }

    this.d.budget.take();
    this.d.countApi('routes');
    let res: Response;
    try {
      res = await this.d.fetch(ROUTES_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.d.apiKey,
          'X-Goog-FieldMask': 'routes.duration',
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new AppError('google_error', true, { http: 0, api: 'routes' });
    }
    let seconds: number | null;
    // A bad or restricted key also answers 400: never mistake it for "no route" (and cache it).
    const refusal = res.status === 400 && (api === 'BICYCLE' || api === 'WALK') ? await res.text().catch(() => '') : '';
    if (res.status === 400 && /API[_ ]KEY/i.test(refusal)) {
      throw new AppError('google_error', false, { http: 400, api: 'routes' });
    }
    if (res.status === 400 && (api === 'BICYCLE' || api === 'WALK')) {
      // Cycling and walking are beta at Google and refuse some journeys outright (too long, a
      // ferry in between) instead of answering "no route". Treated as no route, but logged in
      // case it is our request that's wrong (that would show as FALLBACK blocks everywhere).
      log.warn('travel_route_refused', { mode, http: 400 });
      seconds = null;
    } else {
      if (!res.ok) throw new AppError('google_error', isRetryable(res.status), { http: res.status, api: 'routes' });
      const data = await jsonBody<{ routes?: Array<{ duration?: string }> }>(res, 'routes');
      seconds = parseDuration(data.routes?.[0]?.duration);
    }
    await this.write(key, 'route', { seconds }, seconds === null ? ROUTE_MISS_TTL_MS : ROUTE_TTL_MS);
    return seconds;
  }

  private async read<T>(key: string, maxAgeSeconds: number | undefined): Promise<T | null> {
    const row = this.d.sql.one<{ value_sealed: string; fetched_at: number; expires_at: number }>(
      'SELECT value_sealed, fetched_at, expires_at FROM travel_geo_cache WHERE key = ?', key
    );
    if (!row) return null;
    const now = this.d.now();
    if (row.expires_at <= now) return null;
    if (maxAgeSeconds !== undefined && now - row.fetched_at > maxAgeSeconds * 1000) return null;
    return openJson<T>(this.d.keys, row.value_sealed, `travel_geo_cache/${key}`);
  }

  private async write(key: string, kind: 'geocode' | 'route', value: unknown, ttl: number): Promise<void> {
    const now = this.d.now();
    this.d.sql.run(
      `INSERT INTO travel_geo_cache (key, kind, value_sealed, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_sealed = excluded.value_sealed, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
      key, kind, await sealJson(this.d.keys, value, `travel_geo_cache/${key}`), now, now + ttl
    );
  }
}

/** "123s" / "3.5s" → whole seconds; null for anything else. */
export function parseDuration(d: string | undefined): number | null {
  if (!d) return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(d);
  return m ? Math.round(Number(m[1])) : null;
}

export function purgeGeoCache(sql: Sql, now: number): number {
  return sql.run('DELETE FROM travel_geo_cache WHERE expires_at <= ?', now);
}

/** A 200 whose body can't be read or isn't JSON: retry later, like a 5xx. */
async function jsonBody<T>(res: Response, api: string): Promise<T> {
  try {
    const data = (await res.json()) as T | null;
    if (!data || typeof data !== 'object') throw new Error('not an object');
    return data;
  } catch {
    throw new AppError('google_error', true, { http: res.status, api, reason: 'bad_body' });
  }
}
