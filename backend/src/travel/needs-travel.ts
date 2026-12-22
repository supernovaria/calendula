import type { GeoService } from './geo';
import type { TravelUser as User } from './types';
import { geocodeAddress, distanceMeters } from './geo';
import { getTravelTime, type TravelTimeResult, type TravelFreshness } from './geo';

/**
 * Bump whenever the rules in this file (or the thresholds they read) change in a
 * way that should re-evaluate already-tracked events. Mappings whose stored
 * decision_version differs are reprocessed even if the event itself is unchanged.
 *
 *  1: legacy (150 m radius, no minimum travel time, cleanup unreachable)
 *  2: normalized-address match, configurable radius (default 300 m),
 *     configurable minimum travel time (default 5 min), same rules for both legs
 *  3: gap-based chaining (planner.ts) — each gap between two consecutive physical
 *     events is decided once from the real round-trip-home travel time and the new
 *     min_home_dwell_minutes setting instead of one fixed window, overlapping events
 *     chain instead of being ignored, and mappings gain last_known_start_ms.
 *  4: going home must also be worth the detour it causes (home_worth_ratio), and
 *     the absolute minimum stay at home defaults to 30 min instead of 60.
 *  5: trips (an event that is itself a journey, trip.ts) get no return block, arrive a
 *     per-category buffer early (optionally a "Buffer · " event), and what follows starts
 *     from where they arrive; "one-way" / "no travel" in the notes and per-event overrides.
 *     The backend itself re-plans every run; migration travel/0003 bumps `rev` so the
 *     shifted blocks don't send "leave time changed" pushes.
 *  6: travel modes (settings `travel_mode`, `walk_slack_minutes`): times by transit, car, bike,
 *     on foot or the fastest of the four, and every block title starts with the mode's emoji
 *     (🚋 🚕 🚲 🚶). Migration travel/0005 bumps `rev`, so the rewritten blocks send no push.
 *  7: work (work_address, work_calendars, work_keywords): a work event without a place is at the
 *     work address. Same place only means staying there for a gap within a day of at most
 *     stay_gap_minutes (default 120); longer or overnight gaps follow the usual going-home rules
 *     (before, two events at one place chained whatever the gap, even days apart). Migration
 *     travel/0006 bumps `rev`.
 */
export const DECISION_VERSION = 7;

/** Driving estimates are inflated by this factor when the chosen mode finds no route. */
export const FALLBACK_INFLATION = 1.33;

export type SkipReason = 'same-address' | 'same-place' | 'too-short';

export type LegDecision =
  | { skip: true; reason: SkipReason }
  | { skip: false; travel: TravelTimeResult; effectiveSeconds: number };

/** Names the side only: messages end up in logs, and the origin is often the home address. */
export class GeocodeFailedError extends Error {
  constructor(public readonly which: 'origin' | 'destination') {
    super(`geocode_failed: ${which}`);
    this.name = 'GeocodeFailedError';
  }
}

const TRAILING_COUNTRY_RE =
  /\s(germany|deutschland|united kingdom|uk|usa|united states|france|austria|österreich|switzerland|schweiz|netherlands|nederland)$/i;

/**
 * Collapses the formatting differences Google Calendar and users introduce so
 * "Musterstraße 5, 10115 Berlin, Germany" and "musterstrasse 5 10115 berlin"
 * compare equal. Purely lexical; the geocoded check below handles the rest.
 */
export function normalizeAddress(address: string): string {
  return address
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/str\.(?=\s|$)/g, 'strasse')
    .replace(/[.,;:()'"\-/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_COUNTRY_RE, '')
    .trim();
}

export function humanSkipReason(reason: SkipReason): string {
  switch (reason) {
    case 'same-address': return 'same address as the origin';
    case 'same-place': return 'within the same-place radius of the origin';
    case 'too-short': return 'travel time below the minimum';
  }
}

/**
 * Single source of truth for "does this leg need a travel block".
 * Used for both the outbound leg (origin → event) and the return leg (event → home).
 *
 * Order: cheap lexical match → geocoded distance → actual travel time.
 * Throws GeocodeFailedError when either address cannot be geocoded.
 *
 * `opts.maxTravelAgeSeconds` forces a fresher travel time than the 7-day cache
 * TTL — used by the day-of pre-event check.
 */
export async function decideLeg(
  originAddress: string,
  destAddress: string,
  time: Date,
  timeType: 'arrival' | 'departure',
  user: Pick<User, 'same_place_radius_m' | 'min_travel_minutes'>,
  env: GeoService,
  opts?: TravelFreshness
): Promise<LegDecision> {
  if (normalizeAddress(originAddress) === normalizeAddress(destAddress)) {
    return { skip: true, reason: 'same-address' };
  }

  const originCoords = await geocodeAddress(originAddress, env);
  if (!originCoords) throw new GeocodeFailedError('origin');
  const destCoords = await geocodeAddress(destAddress, env);
  if (!destCoords) throw new GeocodeFailedError('destination');

  const radius = user.same_place_radius_m ?? 300;
  if (radius > 0 && distanceMeters(originCoords, destCoords) <= radius) {
    return { skip: true, reason: 'same-place' };
  }

  const travel = await getTravelTime(originCoords, destCoords, time, env, timeType, opts?.maxTravelAgeSeconds);
  const effectiveSeconds = travel.fallback
    ? Math.round(travel.durationSeconds * FALLBACK_INFLATION)
    : travel.durationSeconds;

  const minMinutes = user.min_travel_minutes ?? 5;
  if (minMinutes > 0 && effectiveSeconds < minMinutes * 60) {
    return { skip: true, reason: 'too-short' };
  }

  return { skip: false, travel, effectiveSeconds };
}
