import type { CalendarEvent } from './types';
import type { TravelUser as User, TravelPeriod } from './types';
import { localDateStr, localMinutesSinceMidnight } from './timezone';
import { DEFAULT_STAY_GAP_MINUTES } from './work';
import {
  resolveEffectiveAddress,
  getPhysicalEvents,
  eventEndMs,
  type EventProcessContext,
} from './context';

/**
 * Gap-based chaining ("successive events").
 *
 * The old model asked two independent questions — "does A need a return trip?"
 * and "where does B start from?" — using one fixed time window, so the answers
 * could disagree and a 90-minute gap across town produced a pointless
 * home → out → home round trip.
 *
 * Now every *gap* between two consecutive physical events is decided once:
 *
 *   chain  → the user stays out: A gets no return block and B departs from A.
 *   home   → the user goes home in between: A gets a return block and B
 *            departs from the effective home address — but only when the stay
 *            at home clears both an absolute minimum and the detour it costs.
 *
 * Both A.needsReturnHome (= !chain) and B.originAddress derive from that single
 * decision, so they can never contradict each other.
 *
 * The rule (see decideGap) needs travel times, which cost subrequests, so the
 * work is split into three pieces:
 *
 *   buildGapPlan()      pure, cheap   — base contexts + gap descriptors
 *   resolveGap(s)()     async, costly — travel lookups, one verdict per gap
 *   applyGapVerdicts()  pure, cheap   — folds verdicts back into the contexts
 *
 * The main scheduled invocation only runs the pure halves and fans the costly
 * middle out over the SELF service binding (see gap-fanout.ts), which keeps it
 * well inside the ~50 subrequest budget. planEventContexts() glues all three
 * together for tests and the local-dev path.
 */

export type PlannerUser = Pick<User,
  'home_address' | 'return_home_window' | 'buffer_time'
  | 'min_home_dwell_minutes' | 'home_worth_ratio' | 'trip_arrival_hours' | 'stay_gap_minutes'
>;

export const DEFAULT_RETURN_HOME_WINDOW_SECONDS = 2700; // 45 min
export const DEFAULT_MIN_HOME_DWELL_MINUTES = 30;
export const DEFAULT_HOME_WORTH_RATIO = 1.0;
export const DEFAULT_TRIP_ARRIVAL_HOURS = 12;

/** Everything resolveGap() needs about one A → B gap, serialisable for the fan-out. */
export interface GapDescriptor {
  aEventId: string;
  bEventId: string;
  aSummary: string;
  aLocation: string;
  bLocation: string;
  homeAtAEnd: string;    // effective home address when A ends
  homeAtBStart: string;  // effective home address when B starts
  aEndMs: number;
  bStartMs: number;
  /** A ends and B starts on the same local day (staying at one place spans a gap within a day only). */
  sameDay?: boolean;
  /** A is a trip or one-way: no way home after it, and B starts from here when it can be found. */
  aArrival?: string | null;
}

/** Per-event facts the planner can't read itself (it sees events under their keys only). */
export interface PlannerKind {
  /** No "return home" after this event (a trip, or one-way). */
  noReturn: boolean;
  /** Where you are after it; null = unknown (then the gap is decided as usual). */
  arrival: string | null;
}

export type GapReason =
  | 'same-place'            // A and B are at (effectively) the same address, the same day, at most stay_gap_minutes apart
  | 'overlap'               // B starts at or before A ends
  | 'no-time-at-home'       // the stay at home would be shorter than the absolute minimum
  | 'not-worth-detour'      // long enough in absolute terms, but not for the detour it costs
  | 'enough-time-at-home'   // worth it on both counts
  | 'trip-continues'        // A is a trip (or one-way): B starts where A arrives
  | 'trip-arrives-home'     // A is a trip that arrives at the effective home: B starts from home
  | 'trip-arrival-expired'  // A is a trip, but B is too long after it: B starts from the effective home
  | 'fallback-within-window'    // travel times unknown → legacy window said "chain"
  | 'fallback-outside-window';  // travel times unknown → legacy window said "home"

export interface GapVerdict {
  aEventId: string;
  bEventId: string;
  chain: boolean;
  overlap: boolean;
  reason: GapReason;
  /** Where B starts from when chained and it isn't A's location (a trip's arrival place). */
  from?: string;
}

export interface GapInput {
  gapMs: number;
  /** T(A→home) + T(home→B) + 2×buffer, or null when it could not be determined. */
  viaHomeMs: number | null;
  /** T(A→B), or null when unknown — then the whole via-home trip counts as the detour. */
  directMs: number | null;
  minHomeDwellMs: number;
  /** Minutes at home demanded per minute of extra travel caused by going home. */
  homeWorthRatio: number;
  samePlace: boolean;
  /** A ends and B starts on the same local day. Default true. */
  sameDay?: boolean;
  /** stay_gap_minutes in ms: a same-place gap at most this long (same day) means you stay. */
  stayGapMs?: number;
  overlap: boolean;
  /** return_home_window in ms — the legacy fixed window, used only as a fallback. */
  fallbackWindowMs: number;
}

/**
 * The whole chaining rule, pure and synchronous.
 *
 * Going home has to clear two bars, because neither one alone matches how it
 * actually feels:
 *
 *   absolute — nobody goes home for five minutes, however close home is:
 *              timeAtHome ≥ min_home_dwell_minutes.
 *   relative — 1 h 20 at home is not worth it when home is three hours away in
 *              each direction, while 30 min is fine when the detour is tiny:
 *              timeAtHome ≥ home_worth_ratio × detour, the detour being the
 *              extra travel going home costs over travelling A → B directly.
 *
 * With the ratio at 0 the detour is ignored and only the absolute minimum
 * applies. When the direct time is unknown the whole via-home trip counts as
 * the detour, which can only favour staying out.
 *
 * Order matters: same place and overlap are decided without any travel time at
 * all, which is also what keeps the common cases cheap.
 *
 * Same place means staying there only for a gap within a day of at most stay_gap_minutes
 * (a lunch break between two work events). A longer gap at the same place, or one over
 * night, goes through the usual rules: home when the stay there is worth the trip.
 */
export function decideGap(input: GapInput): { chain: boolean; reason: GapReason } {
  if (staysAtPlace(input)) return { chain: true, reason: 'same-place' };
  if (input.overlap) return { chain: true, reason: 'overlap' };

  if (input.viaHomeMs === null) {
    // Travel times unavailable (geocode failure, no route, …) — fall back to the
    // old fixed-window behaviour so we still produce a sane answer.
    return input.gapMs <= input.fallbackWindowMs
      ? { chain: true, reason: 'fallback-within-window' }
      : { chain: false, reason: 'fallback-outside-window' };
  }

  const timeAtHomeMs = input.gapMs - input.viaHomeMs;
  const detourMs = input.directMs === null
    ? input.viaHomeMs
    : Math.max(0, input.viaHomeMs - input.directMs);

  if (timeAtHomeMs < input.minHomeDwellMs) return { chain: true, reason: 'no-time-at-home' };
  if (timeAtHomeMs < input.homeWorthRatio * detourMs) return { chain: true, reason: 'not-worth-detour' };
  return { chain: false, reason: 'enough-time-at-home' };
}

function staysAtPlace(input: Pick<GapInput, 'samePlace' | 'sameDay' | 'stayGapMs' | 'gapMs'>): boolean {
  const stayMs = input.stayGapMs ?? DEFAULT_STAY_GAP_MINUTES * 60_000;
  return input.samePlace && (input.sameDay ?? true) && input.gapMs <= stayMs;
}

/** Async lookups the orchestrator needs; injected so tests can use fakes. */
export interface PlannerDeps {
  /** One-way travel time in seconds, or null when it cannot be determined. */
  travelSeconds(
    from: string,
    to: string,
    at: Date,
    timeType: 'arrival' | 'departure'
  ): Promise<number | null>;
  /** True when the two addresses are the same place (lexical match or within the radius). */
  samePlace(a: string, b: string): Promise<boolean>;
  /** True when the address can be found (geocoded). Absent = assume it can. */
  placeKnown?(address: string): Promise<boolean>;
}

export interface GapPlan {
  /** Base context per physical event id; chaining is folded in by applyGapVerdicts. */
  contexts: Map<string, EventProcessContext>;
  gaps: GapDescriptor[];
}

function returnHomeWindowMs(user: PlannerUser): number {
  return (user.return_home_window ?? DEFAULT_RETURN_HOME_WINDOW_SECONDS) * 1000;
}

function stayGapMs(user: PlannerUser): number {
  const m = user.stay_gap_minutes;
  return (typeof m === 'number' && Number.isFinite(m) && m >= 0 ? m : DEFAULT_STAY_GAP_MINUTES) * 60_000;
}

function minHomeDwellMs(user: PlannerUser): number {
  return (user.min_home_dwell_minutes ?? DEFAULT_MIN_HOME_DWELL_MINUTES) * 60 * 1000;
}

function homeWorthRatio(user: PlannerUser): number {
  const ratio = user.home_worth_ratio;
  return typeof ratio === 'number' && Number.isFinite(ratio) && ratio >= 0
    ? ratio
    : DEFAULT_HOME_WORTH_RATIO;
}

/**
 * Context for a standalone event: start from the effective home address, no
 * chaining, return home unless return_home_window disables travel chaining entirely.
 */
export function baseEventContext(
  event: CalendarEvent,
  user: PlannerUser,
  travelPeriods: TravelPeriod[],
  travelCalEvents: CalendarEvent[],
  timezone: string,
  kind?: PlannerKind
): EventProcessContext {
  const start = new Date(event.start.dateTime!);
  const end = new Date(eventEndMs(event));
  return {
    originAddress: resolveEffectiveAddress(
      user.home_address, travelPeriods, travelCalEvents,
      localDateStr(start, timezone), localMinutesSinceMidnight(start, timezone)
    ),
    minDepartureMs: null,
    needsReturnHome: returnHomeWindowMs(user) > 0 && !kind?.noReturn,
    returnHomeDest: resolveEffectiveAddress(
      user.home_address, travelPeriods, travelCalEvents,
      localDateStr(end, timezone), localMinutesSinceMidnight(end, timezone)
    ),
  };
}

/**
 * Pure first half: base contexts for every physical event plus one descriptor
 * per consecutive pair. No network, no D1.
 *
 * return_home_window = 0 is the master switch: no chaining and no return blocks,
 * so no gaps are produced at all.
 */
export function buildGapPlan(
  events: CalendarEvent[],
  user: PlannerUser,
  travelPeriods: TravelPeriod[],
  travelCalEvents: CalendarEvent[],
  timezone: string,
  kinds?: Map<string, PlannerKind>
): GapPlan {
  const sorted = getPhysicalEvents(events).slice().sort((a, b) => {
    const byStart = new Date(a.start.dateTime!).getTime() - new Date(b.start.dateTime!).getTime();
    return byStart !== 0 ? byStart : eventEndMs(a) - eventEndMs(b);
  });

  const contexts = new Map<string, EventProcessContext>();
  for (const event of sorted) {
    contexts.set(event.id, baseEventContext(event, user, travelPeriods, travelCalEvents, timezone, kinds?.get(event.id)));
  }

  const gaps: GapDescriptor[] = [];
  if (returnHomeWindowMs(user) <= 0) return { contexts, gaps };

  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    gaps.push({
      aEventId: a.id,
      bEventId: b.id,
      aSummary: a.summary ?? '(no title)',
      aLocation: a.location!,
      bLocation: b.location!,
      homeAtAEnd: contexts.get(a.id)!.returnHomeDest,
      homeAtBStart: contexts.get(b.id)!.originAddress,
      aEndMs: eventEndMs(a),
      bStartMs: new Date(b.start.dateTime!).getTime(),
      // An event ending at midnight belongs to the day it ran on.
      sameDay: localDateStr(new Date(eventEndMs(a) - 1), timezone) === localDateStr(new Date(b.start.dateTime!), timezone),
      ...(kinds?.get(a.id)?.noReturn ? { aArrival: kinds.get(a.id)!.arrival } : {}),
    });
  }

  return { contexts, gaps };
}

/** Costly middle: one verdict per gap. Runs inside a fanned-out invocation. */
export async function resolveGap(
  gap: GapDescriptor,
  user: PlannerUser,
  deps: PlannerDeps
): Promise<GapVerdict> {
  const gapMs = gap.bStartMs - gap.aEndMs;
  const overlap = gapMs <= 0;

  // A trip (or one-way event) never has you go home in between: B starts where A
  // arrives, unless that is home. An arrival nobody can find falls back to the usual rule.
  // Only while it plausibly still applies: days later you're back home, or somewhere a
  // "Travel:" marker or time-away period says (the effective home covers both).
  const arrivalHours = user.trip_arrival_hours ?? DEFAULT_TRIP_ARRIVAL_HOURS;
  if (gap.aArrival && gapMs > arrivalHours * 3600_000) {
    return { aEventId: gap.aEventId, bEventId: gap.bEventId, chain: false, overlap, reason: 'trip-arrival-expired' };
  }
  if (gap.aArrival) {
    const arrival = gap.aArrival;
    let known = true;
    try {
      if (deps.placeKnown) known = await deps.placeKnown(arrival);
    } catch {
      known = false;
    }
    if (known) {
      let home = false;
      try {
        home = await deps.samePlace(arrival, gap.homeAtBStart);
      } catch {
        home = false;
      }
      return home
        ? { aEventId: gap.aEventId, bEventId: gap.bEventId, chain: false, overlap, reason: 'trip-arrives-home' }
        : { aEventId: gap.aEventId, bEventId: gap.bEventId, chain: true, overlap, reason: 'trip-continues', from: arrival };
    }
  }

  let samePlace = false;
  try {
    samePlace = await deps.samePlace(gap.aLocation, gap.bLocation);
  } catch {
    samePlace = false;
  }

  const sameDay = gap.sameDay ?? true;
  const stays = staysAtPlace({ samePlace, sameDay, stayGapMs: stayGapMs(user), gapMs });
  let viaHomeMs: number | null = null;
  let directMs: number | null = null;
  if (!stays && !overlap) {
    const bufferMs = (user.buffer_time ?? 0) * 1000;
    const out = await safeTravel(deps, gap.aLocation, gap.homeAtAEnd, new Date(gap.aEndMs), 'departure');
    const back = out === null
      ? null
      : await safeTravel(deps, gap.homeAtBStart, gap.bLocation, new Date(gap.bStartMs), 'arrival');
    if (out !== null && back !== null) {
      viaHomeMs = (out + back) * 1000 + 2 * bufferMs;
      // Only worth asking for once via-home is known — and it is not an extra
      // paid call: A → B arriving at B.start is exactly the lookup decideLeg()
      // makes when B ends up chained, so one of the two fills the other's cache.
      // At the same place, staying costs no travel at all.
      const direct = samePlace ? 0 : await safeTravel(deps, gap.aLocation, gap.bLocation, new Date(gap.bStartMs), 'arrival');
      if (direct !== null) directMs = direct * 1000;
    }
  }

  const { chain, reason } = decideGap({
    gapMs,
    viaHomeMs,
    directMs,
    minHomeDwellMs: minHomeDwellMs(user),
    homeWorthRatio: homeWorthRatio(user),
    samePlace,
    sameDay,
    stayGapMs: stayGapMs(user),
    overlap,
    fallbackWindowMs: returnHomeWindowMs(user),
  });

  return { aEventId: gap.aEventId, bEventId: gap.bEventId, chain, overlap, reason };
}

async function safeTravel(
  deps: PlannerDeps,
  from: string,
  to: string,
  at: Date,
  timeType: 'arrival' | 'departure'
): Promise<number | null> {
  try {
    return await deps.travelSeconds(from, to, at, timeType);
  } catch {
    return null;
  }
}

export async function resolveGaps(
  gaps: GapDescriptor[],
  user: PlannerUser,
  deps: PlannerDeps
): Promise<GapVerdict[]> {
  const verdicts: GapVerdict[] = [];
  for (const gap of gaps) {
    verdicts.push(await resolveGap(gap, user, deps));
  }
  return verdicts;
}

/**
 * Pure second half: fold the verdicts back into the contexts. Verdicts are
 * matched by event id, so a reordered fan-out response cannot corrupt the plan.
 */
export function applyGapVerdicts(plan: GapPlan, verdicts: GapVerdict[]): Map<string, EventProcessContext> {
  const byGap = new Map(verdicts.map((v) => [`${v.aEventId} ${v.bEventId}`, v]));

  for (const gap of plan.gaps) {
    const verdict = byGap.get(`${gap.aEventId} ${gap.bEventId}`);
    if (!verdict || !verdict.chain) continue;

    const a = plan.contexts.get(gap.aEventId);
    const b = plan.contexts.get(gap.bEventId);
    if (!a || !b) continue;

    // Chained: A stays out, B travels straight on from A (or from where A arrives).
    const from = verdict.from ?? gap.aLocation;
    a.needsReturnHome = false;
    b.originAddress = from;
    b.chainedFrom = { summary: gap.aSummary, location: from };
    // Overlapping/back-to-back: the trip has to eat into A, so there is no
    // "not before A ends" constraint — the user leaves A early instead.
    b.minDepartureMs = verdict.overlap ? null : gap.aEndMs;
    b.leavesPreviousEarly = verdict.overlap;
    if (verdict.reason === 'same-place') a.staysForNext = true;
  }

  return plan.contexts;
}

/**
 * Plan every event's context in one go. Used by tests and the local-dev path;
 * production splits this into buildGapPlan → fanned-out resolveGaps →
 * applyGapVerdicts so the travel lookups do not run in the main invocation.
 */
export async function planEventContexts(
  events: CalendarEvent[],
  user: PlannerUser,
  travelPeriods: TravelPeriod[],
  travelCalEvents: CalendarEvent[],
  timezone: string,
  deps: PlannerDeps,
  kinds?: Map<string, PlannerKind>
): Promise<Map<string, EventProcessContext>> {
  const plan = buildGapPlan(events, user, travelPeriods, travelCalEvents, timezone, kinds);
  const verdicts = await resolveGaps(plan.gaps, user, deps);
  return applyGapVerdicts(plan, verdicts);
}
