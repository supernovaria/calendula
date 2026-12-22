import { describe, it, expect } from 'vitest';
import type { CalendarEvent } from '../src/travel/types';
import type { TravelPeriod } from '../src/travel/types';
import {
  planEventContexts,
  buildGapPlan,
  decideGap,
  type PlannerDeps,
  type PlannerUser,
} from '../src/travel/planner';

const TZ = 'Europe/Berlin';
const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office, Berlin';
const GYM = 'Gym, Berlin';

// buffer 10 min, absolute minimum at home 60 min, ratio 1, fallback window 45 min
const user: PlannerUser = {
  home_address: HOME,
  return_home_window: 45 * 60,
  buffer_time: 600,
  min_home_dwell_minutes: 60,
  home_worth_ratio: 1,
};

function ev(id: string, start: string, end: string, location: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id, summary: id, location, start: { dateTime: start }, end: { dateTime: end }, ...extra };
}

/** "2026-09-21T10:00+02:00" from "10:00". */
const t = (hhmm: string) => `2026-09-21T${hhmm}:00+02:00`;
const ms = (hhmm: string) => new Date(t(hhmm)).getTime();

interface FakeOpts {
  /** "From→To" → one-way minutes, or null for "cannot be determined". */
  travel?: Record<string, number | null>;
  defaultMinutes?: number | null;
  same?: Array<[string, string]>;
}

function fakeDeps(opts: FakeOpts = {}) {
  const travelCalls: string[] = [];
  const sameCalls: string[] = [];
  const deps: PlannerDeps = {
    async travelSeconds(from, to) {
      travelCalls.push(`${from}→${to}`);
      const configured = opts.travel?.[`${from}→${to}`];
      const fallback = 'defaultMinutes' in opts ? opts.defaultMinutes! : 20;
      const minutes = configured === undefined ? fallback : configured;
      return minutes === null ? null : minutes * 60;
    },
    async samePlace(a, b) {
      sameCalls.push(`${a}→${b}`);
      if (a === b) return true;
      return (opts.same ?? []).some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    },
  };
  return { deps, travelCalls, sameCalls };
}

const plan = (events: CalendarEvent[], deps: PlannerDeps, u: PlannerUser = user, periods: TravelPeriod[] = []) =>
  planEventContexts(events, u, periods, [], TZ, deps);

const min = (n: number) => n * 60_000;

describe('decideGap', () => {
  const base = {
    minHomeDwellMs: min(30),
    homeWorthRatio: 1,
    samePlace: false,
    overlap: false,
    fallbackWindowMs: min(45),
  };

  it('chains when the stay at home is under the absolute minimum', () => {
    // 20 min at home, detour only 5 min — still not worth walking in the door.
    expect(decideGap({ ...base, gapMs: min(60), viaHomeMs: min(40), directMs: min(35) }))
      .toEqual({ chain: true, reason: 'no-time-at-home' });
  });

  it('goes home when a short stay costs almost no detour', () => {
    // 35 min at home for 5 min of extra travel.
    expect(decideGap({ ...base, gapMs: min(75), viaHomeMs: min(40), directMs: min(35) }))
      .toEqual({ chain: false, reason: 'enough-time-at-home' });
  });

  it('chains when the stay is long enough in absolute terms but not for the detour', () => {
    // 3 h home, 3 h back, 1 h 20 at home: over the minimum, nowhere near the detour.
    expect(decideGap({ ...base, gapMs: min(460), viaHomeMs: min(380), directMs: min(60) }))
      .toEqual({ chain: true, reason: 'not-worth-detour' });
  });

  it('ratio 0 ignores the detour entirely', () => {
    expect(decideGap({ ...base, homeWorthRatio: 0, gapMs: min(460), viaHomeMs: min(380), directMs: min(60) }))
      .toEqual({ chain: false, reason: 'enough-time-at-home' });
  });

  it('treats the whole via-home trip as the detour when the direct time is unknown', () => {
    expect(decideGap({ ...base, gapMs: min(100), viaHomeMs: min(60), directMs: null }))
      .toEqual({ chain: true, reason: 'not-worth-detour' }); // 40 min at home < 60 min "detour"
    expect(decideGap({ ...base, gapMs: min(180), viaHomeMs: min(60), directMs: null }))
      .toEqual({ chain: false, reason: 'enough-time-at-home' });
  });

  it('same place and overlap short-circuit before any travel time is needed', () => {
    expect(decideGap({ ...base, gapMs: min(120), viaHomeMs: null, directMs: null, samePlace: true }))
      .toEqual({ chain: true, reason: 'same-place' });
    expect(decideGap({ ...base, gapMs: min(-30), viaHomeMs: null, directMs: null, overlap: true }))
      .toEqual({ chain: true, reason: 'overlap' });
  });

  it('same place means staying only for a gap within a day of at most stay_gap_minutes', () => {
    const same = { ...base, samePlace: true, viaHomeMs: min(40), directMs: 0 };
    expect(decideGap({ ...same, gapMs: min(90), stayGapMs: min(90) })).toEqual({ chain: true, reason: 'same-place' });
    // Longer: the usual rules. 2 h at home for 40 min of travel is worth it.
    expect(decideGap({ ...same, gapMs: min(160), stayGapMs: min(90) })).toEqual({ chain: false, reason: 'enough-time-at-home' });
    // Over night: never "stay", whatever the setting says.
    expect(decideGap({ ...same, gapMs: min(80), stayGapMs: min(90), sameDay: false })).toEqual({ chain: false, reason: 'enough-time-at-home' });
    expect(decideGap({ ...same, gapMs: min(80), stayGapMs: min(90) })).toEqual({ chain: true, reason: 'same-place' });
    // 0: the usual rules only (here too short a stay at home to bother).
    expect(decideGap({ ...same, gapMs: min(60), stayGapMs: 0 })).toEqual({ chain: true, reason: 'no-time-at-home' });
  });

  it('falls back to the fixed window when the via-home time is unknown', () => {
    expect(decideGap({ ...base, gapMs: min(30), viaHomeMs: null, directMs: null }))
      .toEqual({ chain: true, reason: 'fallback-within-window' });
    expect(decideGap({ ...base, gapMs: min(60), viaHomeMs: null, directMs: null }))
      .toEqual({ chain: false, reason: 'fallback-outside-window' });
  });
});

describe('planEventContexts', () => {
  it('starts from home and returns home when the event stands alone', async () => {
    const a = ev('meeting', t('10:00'), t('11:00'), OFFICE);
    const ctx = (await plan([a], fakeDeps().deps)).get('meeting')!;
    expect(ctx).toEqual({
      originAddress: HOME, minDepartureMs: null, needsReturnHome: true, returnHomeDest: HOME,
    });
  });

  it('goes home across a long gap', async () => {
    // round trip = 20 + 20 min + 2×10 min buffer = 60 min; + 60 min dwell = 120 min threshold
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('15:00'), t('16:00'), GYM);
    const contexts = await plan([a, b], fakeDeps().deps);

    expect(contexts.get('office')!.needsReturnHome).toBe(true);
    expect(contexts.get('gym')!.originAddress).toBe(HOME);
    expect(contexts.get('gym')!.chainedFrom).toBeUndefined();
    expect(contexts.get('gym')!.minDepartureMs).toBeNull();
  });

  it('chains across a gap too short to be at home', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('12:30'), t('13:30'), GYM); // 90 min gap < 120 min threshold
    const contexts = await plan([a, b], fakeDeps().deps);

    expect(contexts.get('office')!.needsReturnHome).toBe(false);
    const gym = contexts.get('gym')!;
    expect(gym.originAddress).toBe(OFFICE);
    expect(gym.chainedFrom).toEqual({ summary: 'office', location: OFFICE });
    expect(gym.minDepartureMs).toBe(ms('11:00'));
    expect(gym.leavesPreviousEarly).toBe(false);
  });

  it('is decided at the absolute-minimum boundary', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const justBelow = ev('gym', t('12:59'), t('13:30'), GYM); // 119 min gap
    const justAbove = ev('gym', t('13:00'), t('13:30'), GYM); // 120 min gap

    expect((await plan([a, justBelow], fakeDeps().deps)).get('gym')!.originAddress).toBe(OFFICE);
    expect((await plan([a, justAbove], fakeDeps().deps)).get('gym')!.originAddress).toBe(HOME);
  });

  it('chains overlapping events and flags leaving the first one early', async () => {
    const a = ev('long-workshop', t('10:00'), t('13:00'), OFFICE);
    const b = ev('gym', t('12:00'), t('13:00'), GYM);
    const { deps, travelCalls } = fakeDeps();
    const contexts = await plan([a, b], deps);

    expect(contexts.get('long-workshop')!.needsReturnHome).toBe(false);
    const gym = contexts.get('gym')!;
    expect(gym.originAddress).toBe(OFFICE);
    expect(gym.leavesPreviousEarly).toBe(true);
    expect(gym.minDepartureMs).toBeNull(); // departure is free to cut into the workshop
    expect(gym.chainedFrom).toEqual({ summary: 'long-workshop', location: OFFICE });
    expect(travelCalls).toEqual([]); // no lookups needed to decide an overlap
  });

  it('stays at one place for a lunch break without looking up any travel time', async () => {
    const a = ev('standup', t('09:00'), t('12:00'), OFFICE);
    const b = ev('review', t('13:30'), t('17:00'), 'office, berlin');
    const { deps, travelCalls } = fakeDeps({ same: [[OFFICE, 'office, berlin']], defaultMinutes: 5 });
    const contexts = await plan([a, b], deps);

    expect(contexts.get('standup')!.needsReturnHome).toBe(false);
    expect(contexts.get('standup')!.staysForNext).toBe(true);
    expect(contexts.get('review')!.originAddress).toBe(OFFICE);
    expect(travelCalls).toEqual([]);
  });

  it('a same-place gap longer than stay_gap_minutes goes home when that is worth it', async () => {
    const a = ev('standup', t('09:00'), t('11:00'), OFFICE);
    const b = ev('review', t('16:00'), t('17:00'), OFFICE);
    const { deps, travelCalls } = fakeDeps({ defaultMinutes: 20 });
    const contexts = await plan([a, b], deps, { ...user, stay_gap_minutes: 120 });

    expect(contexts.get('standup')!.needsReturnHome).toBe(true);
    expect(contexts.get('review')!.originAddress).toBe(HOME);
    // Home and back are looked up; the direct way is no way at all.
    expect(travelCalls).toEqual([`${OFFICE}→${HOME}`, `${HOME}→${OFFICE}`]);
  });

  it('the same place on two days is two trips, not one long stay', async () => {
    const mon = ev('mon', t('09:00'), t('17:00'), OFFICE);
    const tue = ev('tue', '2026-09-22T09:00:00+02:00', '2026-09-22T17:00:00+02:00', OFFICE);
    const contexts = await plan([mon, tue], fakeDeps().deps, { ...user, stay_gap_minutes: 480 });
    expect(contexts.get('mon')!.needsReturnHome).toBe(true);
    expect(contexts.get('tue')!.originAddress).toBe(HOME);
  });

  it('decides each gap of a three-event day on its own', async () => {
    const a = ev('office', t('09:00'), t('10:00'), OFFICE);
    const b = ev('gym', t('11:00'), t('12:00'), GYM);          // 60 min gap → chain
    const c = ev('dinner', t('19:00'), t('21:00'), 'Restaurant, Berlin'); // 7 h gap → home
    const contexts = await plan([c, a, b], fakeDeps().deps);   // unsorted input on purpose

    expect(contexts.get('office')!.needsReturnHome).toBe(false);
    expect(contexts.get('gym')!.originAddress).toBe(OFFICE);
    expect(contexts.get('gym')!.needsReturnHome).toBe(true);
    expect(contexts.get('dinner')!.originAddress).toBe(HOME);
    expect(contexts.get('dinner')!.needsReturnHome).toBe(true);
  });

  it('never lets the return decision and the next origin disagree', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('12:30'), t('13:30'), GYM);
    const contexts = await plan([a, b], fakeDeps().deps);
    const chained = contexts.get('gym')!.originAddress !== HOME;
    expect(contexts.get('office')!.needsReturnHome).toBe(!chained);
  });

  it('falls back to the fixed window when travel times cannot be determined', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const within = ev('gym', t('11:30'), t('12:30'), GYM);  // 30 min ≤ 45 min window
    const beyond = ev('gym', t('12:30'), t('13:30'), GYM);  // 90 min > 45 min window
    const opts: FakeOpts = { defaultMinutes: null };

    expect((await plan([a, within], fakeDeps(opts).deps)).get('gym')!.originAddress).toBe(OFFICE);
    const beyondContexts = await plan([a, beyond], fakeDeps(opts).deps);
    expect(beyondContexts.get('gym')!.originAddress).toBe(HOME);
    expect(beyondContexts.get('office')!.needsReturnHome).toBe(true);
  });

  it('window 0 disables chaining and return trips entirely', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('11:15'), t('12:00'), GYM);
    const { deps, travelCalls, sameCalls } = fakeDeps();
    const contexts = await plan([a, b], deps, { ...user, return_home_window: 0 });

    expect(contexts.get('office')!.needsReturnHome).toBe(false);
    expect(contexts.get('gym')!.needsReturnHome).toBe(false);
    expect(contexts.get('gym')!.originAddress).toBe(HOME);
    expect([...travelCalls, ...sameCalls]).toEqual([]);
  });

  it('measures the trip home against the effective address of a travel period', async () => {
    const period: TravelPeriod = {
      id: 1, user_id: 'u', start_date: '2026-09-20', end_date: '2026-09-22',
      address: 'Hotel, Paris', label: null, custom_start: null, custom_end: null,
    };
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('15:00'), t('16:00'), GYM);
    const { deps, travelCalls } = fakeDeps();
    const contexts = await plan([a, b], deps, user, [period]);

    // Out to the hotel, back to B, then the direct leg used for the detour.
    expect(travelCalls).toEqual([`${OFFICE}→Hotel, Paris`, `Hotel, Paris→${GYM}`, `${OFFICE}→${GYM}`]);
    expect(contexts.get('office')!.returnHomeDest).toBe('Hotel, Paris');
    expect(contexts.get('gym')!.originAddress).toBe('Hotel, Paris');
  });

  it('does not ask for the direct leg when the trip home is unknown anyway', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('15:00'), t('16:00'), GYM);
    const { deps, travelCalls } = fakeDeps({ defaultMinutes: null });
    await plan([a, b], deps);

    expect(travelCalls).toEqual([`${OFFICE}→${HOME}`]); // gave up after the first failure
  });

  it('ignores non-physical events when pairing up gaps', async () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const call = ev('zoom', t('11:30'), t('12:00'), 'https://zoom.us/j/1');
    const block = ev('block', t('11:30'), t('12:00'), GYM, { summary: 'Leave for gym' });
    const b = ev('gym', t('15:00'), t('16:00'), GYM);
    const contexts = await plan([a, call, block, b], fakeDeps().deps);

    expect(contexts.has('zoom')).toBe(false);
    expect(contexts.has('block')).toBe(false);
    expect(contexts.get('gym')!.originAddress).toBe(HOME); // gap measured against `office`, not `zoom`
  });
});

describe('planEventContexts — is going home worth it', () => {
  // Default settings: 30 min minimum at home, one minute at home per minute of detour.
  const worthUser: PlannerUser = { ...user, min_home_dwell_minutes: 30, home_worth_ratio: 1 };
  const a = ev('office', t('10:00'), t('11:00'), OFFICE);
  const near = { [`${OFFICE}→${HOME}`]: 10, [`${HOME}→${GYM}`]: 10 };
  // via home = 10 + 10 min + 2×10 min buffer = 40 min
  const far = { [`${OFFICE}→${HOME}`]: 180, [`${HOME}→${GYM}`]: 180, [`${OFFICE}→${GYM}`]: 60 };
  // via home = 180 + 180 min + 20 min buffer = 380 min

  const decide = async (b: CalendarEvent, travel: Record<string, number>, u = worthUser) =>
    (await plan([a, b], fakeDeps({ travel }).deps, u)).get(b.id)!.originAddress;

  it('goes home for 30 min when home is 10 min away and the detour is 25 min', async () => {
    const b = ev('gym', t('12:10'), t('13:00'), GYM); // 70 min gap → 30 min at home
    expect(await decide(b, { ...near, [`${OFFICE}→${GYM}`]: 15 })).toBe(HOME);
  });

  it('stays out for 1 h 20 at home when home is 3 h away in each direction', async () => {
    const b = ev('gym', t('18:40'), t('20:00'), GYM); // 460 min gap → 80 min at home
    expect(await decide(b, far)).toBe(OFFICE);
  });

  it('goes home for a short stay when the detour is tiny', async () => {
    const b = ev('gym', t('12:15'), t('13:00'), GYM); // 75 min gap → 35 min at home
    expect(await decide(b, { ...near, [`${OFFICE}→${GYM}`]: 35 })).toBe(HOME); // 5 min detour
  });

  it('ratio 0 ignores the detour and only keeps the absolute minimum', async () => {
    const b = ev('gym', t('18:40'), t('20:00'), GYM);
    expect(await decide(b, far, { ...worthUser, home_worth_ratio: 0 })).toBe(HOME);
  });

  it('still enforces the absolute minimum however small the detour is', async () => {
    const b = ev('gym', t('12:00'), t('13:00'), GYM); // 60 min gap → 20 min at home
    expect(await decide(b, { ...near, [`${OFFICE}→${GYM}`]: 35 })).toBe(OFFICE);
  });
});

describe('buildGapPlan', () => {
  it('produces one descriptor per consecutive pair and no network work', () => {
    const a = ev('office', t('10:00'), t('11:00'), OFFICE);
    const b = ev('gym', t('12:30'), t('13:30'), GYM);
    const { gaps, contexts } = buildGapPlan([b, a], user, [], [], TZ);

    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      aEventId: 'office', bEventId: 'gym', aSummary: 'office',
      aLocation: OFFICE, bLocation: GYM,
      homeAtAEnd: HOME, homeAtBStart: HOME,
      aEndMs: ms('11:00'), bStartMs: ms('12:30'),
    });
    // Until verdicts are applied every event is a standalone home → event → home trip.
    expect(contexts.get('gym')!.originAddress).toBe(HOME);
  });
});
