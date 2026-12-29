import { distanceMeters, type LatLng } from './geo';
import { normalizeAddress } from './needs-travel';

/**
 * Round trips: "🚆 Berlin Südkreuz → Hamburg Hbf" on the 26th and "🚆 Hamburg Hbf → Berlin Südkreuz"
 * on the 31st mean you're away in between. The second trip leaves from where the first one
 * arrived, so it needs no block from home. That you're away in between is only suggested
 * (run.ts suggestAway) until you confirm it with a time away.
 *
 * Two trips pair when, with no other trip between them:
 *  - the second departs (its location) from roughly where the first arrives: the same name
 *    once normalised, or geocoded points within the same-place radius (at least 1 km, as two
 *    names for one station rarely geocode to the same point);
 *  - the second starts within `pairDays` days of the first ending (0 = never pair);
 *  - the first takes you away: it arrives farther from home than it departs. That keeps the
 *    trip home from one journey and the trip out on the next from pairing up when the
 *    first journey's outbound trip is already out of the window.
 * A trip that ends one pair doesn't start another.
 */
export interface TripRef {
  key: string;
  startMs: number;
  endMs: number;
  /** Where it departs: the event's location. */
  location: string;
  /** Where it arrives (text after the arrow); null = unknown, never pairs. */
  arrival: string | null;
}

export interface TripPair {
  out: TripRef;
  back: TripRef;
  /** Where you're staying in between. */
  place: string;
}

export type Locate = (address: string) => Promise<LatLng | null>;

const MIN_PAIR_RADIUS_M = 1000;

export async function pairTrips(
  trips: TripRef[], home: string, locate: Locate, radiusM: number, pairDays: number
): Promise<TripPair[]> {
  if (pairDays <= 0) return [];
  const sorted = trips.slice().sort((a, b) => a.startMs - b.startMs);
  const safe = async (a: string) => {
    try {
      return await locate(a);
    } catch {
      return null;
    }
  };
  const pairs: TripPair[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const out = sorted[i]!;
    const back = sorted[i + 1]!;
    if (!out.arrival || back.startMs < out.endMs || back.startMs - out.endMs > pairDays * 86_400_000) continue;
    let same = normalizeAddress(out.arrival) === normalizeAddress(back.location);
    const [arr, dep, from, h] = [await safe(out.arrival), await safe(back.location), await safe(out.location), await safe(home)];
    if (!same && arr && dep) same = distanceMeters(arr, dep) <= Math.max(radiusM, MIN_PAIR_RADIUS_M);
    if (!same) continue;
    // Only a trip that takes you away from home starts a round trip.
    if (!arr || !from || !h || distanceMeters(h, arr) <= distanceMeters(h, from)) continue;
    pairs.push({ out, back, place: out.arrival });
    i++; // the return trip doesn't start another pair
  }
  return pairs;
}
