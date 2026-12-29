/**
 * What seems to be missing around trips and time away: a way back, a time away between two
 * trips. Only ever suggested; you add it or say it isn't needed. The backend pairs trips by
 * where places are on the map; here, the first word of a place has to do.
 */
import { awayPlace, byTime, endDay, isAway, tripOf, type Ev } from './model';

const PAIR_DAYS = 21;
const word = (s: string) => s.toLowerCase().split(/[\s,(]+/)[0] ?? '';
export const samePlace = (a: string, b: string) => !!word(a) && word(a) === word(b);
export const isHome = (place: string, home: string | null) => !!home && !!word(place) && home.toLowerCase().split(/[\s,]+/).includes(word(place));

export interface Around { trips: Ev[]; aways: Ev[]; pairs: Array<[Ev, Ev]>; home: string | null; today: number }

export function look(all: Ev[], home: string | null, today: number): Around {
  const real = all.filter((e) => !e.gone && !e.draft && e.answer !== 'no' && e.answer !== 'none');
  const trips = real.filter((e) => e.mode !== 'skip' && tripOf(e)?.to).sort(byTime);
  const aways = real.filter(isAway);
  const pairs: Array<[Ev, Ev]> = [];
  if (home) {
    for (let i = 0; i + 1 < trips.length; i++) {
      const [a, b] = [trips[i]!, trips[i + 1]!];
      if (!isHome(tripOf(a)!.to, home) && samePlace(tripOf(b)!.from, tripOf(a)!.to) && b.day - a.day <= PAIR_DAYS) { pairs.push([a, b]); i++; }
    }
  }
  return { trips, aways, pairs, home, today };
}

export type Offer =
  | { do: 'away'; label: string; day: number; days: number; place: string }
  | { do: 'trip'; label: string; from: string; to: string; day: number; noDate: boolean; like: Ev | null };
export interface Tip { title: string; text: string; offers: Offer[]; /** Two trips that explain each other: nothing looks wrong. */ pair: [Ev, Ev] | null }

export function tipFor(e: Ev, a: Around): Tip | null {
  if (!a.home || e.quiet || e.draft || e.gone || e.mode === 'skip' || e.answer === 'no' || e.answer === 'none') return null;
  const t = tripOf(e);
  if (t) {
    if (!t.to) return null;
    const out = a.pairs.find((p) => p[0].uid === e.uid);
    const last = out ? out[1].day : e.day + PAIR_DAYS;
    if (last < a.today) return null;
    const away = a.aways.find((x) => x.day <= last && endDay(x) > e.day && (out !== undefined || samePlace(awayPlace(x), t.to)));
    if (out) {
      return away ? null : {
        title: `Are you away in ${t.to} until ${short(out[1].day)}?`, pair: out,
        text: 'Your two trips look like it. Until you add it, travel blocks in between start from home.',
        offers: [{ do: 'away', label: 'Add time away', day: e.day, days: out[1].day - e.day + 1, place: t.to }],
      };
    }
    if (a.pairs.some((p) => p[1].uid === e.uid) || isHome(t.to, a.home)) return null;
    const back: Offer = {
      do: 'trip', label: 'Add the trip back', from: t.to, to: t.from, like: e, noDate: !away,
      day: away ? endDay(away) - 1 : endDay(e), // the day after
    };
    return { title: `Nothing brings you back from ${t.to}`, text: '', pair: null, offers: [back, ...(away ? [] : [{ do: 'away', label: 'Add time away', day: e.day, days: 0, place: t.to } as Offer])] };
  }
  if (!isAway(e) || endDay(e) <= a.today) return null;
  const p = awayPlace(e);
  if (!p) return null;
  const last = endDay(e) - 1;
  const near = (x: Ev, day: number) => Math.abs(x.day - day) < 3;
  const there = a.trips.some((x) => samePlace(tripOf(x)!.to, p) && near(x, e.day));
  const back = a.trips.some((x) => samePlace(tripOf(x)!.from, p) && near(x, last));
  if (there && back) return null;
  const offers: Offer[] = [];
  if (!there) offers.push({ do: 'trip', label: 'Add the trip there', from: '', to: p, day: e.day, noDate: false, like: null });
  if (!back) offers.push({ do: 'trip', label: 'Add the trip back', from: p, to: '', day: last, noDate: false, like: null });
  return { title: !there && !back ? `No trip to or from ${p} yet` : !there ? `Nothing gets you to ${p}` : `Nothing brings you back from ${p}`, text: '', offers, pair: null };
}
const short = (day: number) => new Date((day + 4) * 86_400_000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
