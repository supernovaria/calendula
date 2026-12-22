import type { CalendarEvent } from '../google/types';
import { markOwned } from '../google/upsert';
import type { EventProcessContext } from './context';
import { MODE_EMOJI, type RouteMode, type TravelTimeResult } from './geo';
import type { TripCategory } from './trip';

/**
 * The travel block events, worded as the old worker did. Titles and descriptions live
 * only in Google; the brain keeps a fingerprint of them to notice when to rewrite.
 * Marked Maybe blocks start with "Maybe · " and show as free (UI-SPEC 4.2).
 */
export const MAYBE_PREFIX = 'Maybe · ';

/** How the descriptions name a mode: "Travel time: 12 min (cycling)". */
const MODE_WORD: Record<RouteMode, string> = { transit: 'transit', drive: 'driving', bicycle: 'cycling', walk: 'walking' };

/**
 * A travel block's title: the emoji of the mode its time is for (a fallback is a driving
 * estimate: 🚕), then "Maybe · " for a marked Maybe, then the rest. The buffer block has no mode.
 */
export function travelTitle(travel: TravelTimeResult, maybe: boolean, rest: string): string {
  return `${MODE_EMOJI[travel.mode]} ${maybe ? MAYBE_PREFIX : ''}${rest}`;
}

/** The lines on top of a block's description that say how much to trust its time. */
function caveats(travel: TravelTimeResult, checkLine: string): string[] {
  if (travel.fallback) {
    return [
      `⚠️ No ${MODE_WORD[travel.wanted ?? 'transit']} route found — driving estimate inflated by 33% as a rough guide.`,
      checkLine,
      '',
    ];
  }
  // Google asks that walking and cycling routes carry this warning (they're beta).
  if (travel.mode === 'walk') return ['⚠️ Walking directions are in beta: sidewalks or pedestrian paths may be missing.', ''];
  if (travel.mode === 'bicycle') return ['⚠️ Cycling directions are in beta: bike paths may be missing.', ''];
  return [];
}

function timeLine(travel: TravelTimeResult, minutes: number): string {
  return travel.fallback
    ? `Estimated travel time: ${minutes} min (driving ×1.33)`
    : `Travel time: ${minutes} min (${MODE_WORD[travel.mode]})`;
}

export interface OutboundInput {
  eventKey: string;
  title: string;
  location: string;
  startMs: number;
  origin: string;
  context: EventProcessContext;
  /** Title of the event this trip continues from, when chained. */
  chainedFromTitle: string | null;
  travel: TravelTimeResult;
  effectiveSeconds: number;
  bufferSeconds: number;
  maybe: boolean;
  /** The event is a trip: arrive this long before it starts, instead of the normal buffer. */
  trip?: { category: TripCategory; bufferSeconds: number };
}

const TRIP_NOUN: Record<TripCategory, string> = { train: 'the train', plane: 'the flight', bus: 'the bus', ferry: 'the ferry', other: 'departure' };

export function outboundBlock(i: OutboundInput): { body: Partial<CalendarEvent>; departureMs: number } {
  // A trip's block ends where its buffer starts; the buffer replaces the normal one.
  const arriveMs = i.trip ? i.startMs - i.trip.bufferSeconds * 1000 : i.startMs;
  const bufferSeconds = i.trip ? 0 : i.bufferSeconds;
  let departureMs = arriveMs - i.effectiveSeconds * 1000 - bufferSeconds * 1000;
  const min = i.context.minDepartureMs;
  const tight = min !== null && departureMs < min;
  if (tight) departureMs = Math.min(min, arriveMs - 60_000);
  const minutes = Math.round(i.effectiveSeconds / 60);
  const description = [
    ...caveats(i.travel, 'Please check manually how to get there (e.g. bus, train, taxi).'),
    ...(tight ? ['⚠️ Tight connection: less time available than the estimated travel time.', ''] : []),
    ...(i.context.leavesPreviousEarly && i.chainedFromTitle !== null
      ? [`⚠️ Leaves "${i.chainedFromTitle}" early — it overlaps this trip.`, ''] : []),
    i.context.chainedFrom && i.chainedFromTitle !== null
      ? `From: ${i.context.chainedFrom.location} (after "${i.chainedFromTitle}")`
      : `From: ${i.origin}`,
    `Travel to: ${i.location}`,
    timeLine(i.travel, minutes),
    i.trip
      ? `Arrive ${Math.round(i.trip.bufferSeconds / 60)} min before ${TRIP_NOUN[i.trip.category]}`
      : `Buffer: ${Math.round(i.bufferSeconds / 60)} min`,
  ].join('\n');
  const title = i.travel.fallback ? `FALLBACK: Travel to ${i.title}` : `Leave for ${i.title}`;
  return {
    departureMs,
    body: finish({
      summary: travelTitle(i.travel, i.maybe, title),
      description,
      location: i.location,
      start: { dateTime: new Date(departureMs).toISOString() },
      end: { dateTime: new Date(arriveMs).toISOString() },
    }, i.eventKey, 'out', i.maybe),
  };
}

export interface ReturnInput {
  eventKey: string;
  title: string;
  from: string;
  to: string;
  endMs: number;
  travel: TravelTimeResult;
  effectiveSeconds: number;
  bufferSeconds: number;
  maybe: boolean;
}

export function returnBlock(i: ReturnInput): Partial<CalendarEvent> {
  const arrival = i.endMs + i.effectiveSeconds * 1000 + i.bufferSeconds * 1000;
  const minutes = Math.round(i.effectiveSeconds / 60);
  const description = [
    ...caveats(i.travel, 'Please check manually how to get home.'),
    `Returning from: ${i.from}`,
    `To: ${i.to}`,
    timeLine(i.travel, minutes),
    `Buffer: ${Math.round(i.bufferSeconds / 60)} min`,
  ].join('\n');
  const title = i.travel.fallback ? `FALLBACK: Return home from ${i.title}` : `Return home from ${i.title}`;
  return finish({
    summary: travelTitle(i.travel, i.maybe, title),
    description,
    location: i.to,
    start: { dateTime: new Date(i.endMs).toISOString() },
    end: { dateTime: new Date(arrival).toISOString() },
  }, i.eventKey, 'ret', i.maybe);
}

export const BUFFER_PREFIX = 'Buffer · ';

export interface BufferInput {
  eventKey: string;
  title: string;
  location: string;
  startMs: number;
  category: TripCategory;
  bufferSeconds: number;
  maybe: boolean;
}

/** The time to spare before a trip, as its own small event right before it. */
export function bufferBlock(i: BufferInput): Partial<CalendarEvent> {
  const minutes = Math.round(i.bufferSeconds / 60);
  return finish({
    summary: (i.maybe ? MAYBE_PREFIX : '') + BUFFER_PREFIX + i.title,
    description: `Time to spare before ${TRIP_NOUN[i.category]}: ${minutes} min`,
    location: i.location,
    start: { dateTime: new Date(i.startMs - i.bufferSeconds * 1000).toISOString() },
    end: { dateTime: new Date(i.startMs).toISOString() },
  }, i.eventKey, 'buf', i.maybe);
}

function finish(body: Partial<CalendarEvent>, eventKey: string, leg: 'out' | 'ret' | 'buf', maybe: boolean): Partial<CalendarEvent> {
  return markOwned({ ...body, transparency: maybe ? 'transparent' : 'opaque' }, 'travel', `${eventKey}|${leg}`);
}
