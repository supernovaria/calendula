import type { CalendarEvent } from './types';
import type { TravelPeriod, PausePeriod } from './types';
import { isTravelPeriodActiveNow, subtractOneDay } from './timezone';
import { isVirtualLocation, isWorkerCreatedEvent } from './event-filter';
import { isTravelMarkerEvent, parseCustomTime } from './travel-markers';

/**
 * Everything processEvent needs to know about an event's surroundings:
 * where the user is coming from, whether the travel block is time-constrained
 * by a preceding event, and whether/where a return trip should be considered.
 *
 * Produced by planner.ts, which decides each gap between two consecutive
 * physical events once, so `needsReturnHome` on the earlier event and
 * `originAddress` on the later one can never disagree.
 *
 * Note: whether the event is *at* the origin or *at* home is NOT decided here.
 * That is the job of decideLeg() in needs-travel.ts, which applies the same
 * rules to both legs.
 */
export interface EventProcessContext {
  originAddress: string;         // chained previous-event location, or effective home at event start
  minDepartureMs: number | null; // travel block must not start before this (previous event's end)
  needsReturnHome: boolean;      // the user goes home after this event (no chain to a following one)
  returnHomeDest: string;        // effective home at event end
  /** Set when the origin is a preceding event rather than home. */
  chainedFrom?: { summary: string; location: string };
  /** The previous event overlaps this trip — the user has to leave it early. */
  leavesPreviousEarly?: boolean;
  /** No return home because the next event is at the same place soon after: you stay there. */
  staysForNext?: boolean;
}

/** "Travel:" all-day calendar events that define a temporary home address. */
export function getTravelCalEvents(allEvents: CalendarEvent[]): CalendarEvent[] {
  return allEvents.filter(isTravelMarkerEvent);
}

/** Timed events with a physical location — candidates for chaining and return-home suppression. */
export function getPhysicalEvents(allEvents: CalendarEvent[]): CalendarEvent[] {
  return allEvents.filter((e) =>
    e.location &&
    !isVirtualLocation(e.location) &&
    e.status !== 'cancelled' &&
    e.start.dateTime &&
    !isWorkerCreatedEvent(e)
  );
}

/** End of an event in epoch ms, tolerating all-day and zero-length events. */
export function eventEndMs(e: CalendarEvent): number {
  return new Date(e.end.dateTime || e.end.date || e.start.dateTime!).getTime();
}

/**
 * Resolves the effective origin address for a given date/time.
 * Checks manual travel periods first, then "Travel:" calendar events, falls back to home.
 */
export function resolveEffectiveAddress(
  homeAddress: string,
  travelPeriods: TravelPeriod[],
  travelCalEvents: CalendarEvent[],
  dateStr: string,
  minutesSinceMidnight: number
): string {
  for (const period of travelPeriods) {
    if (isTravelPeriodActiveNow(
      period.start_date, period.end_date,
      period.custom_start, period.custom_end,
      dateStr, minutesSinceMidnight
    )) {
      return period.address;
    }
  }

  for (const e of travelCalEvents) {
    const lastDay = subtractOneDay(e.end.date!);
    const customStart = parseCustomTime(e.description, 'start');
    const customEnd = parseCustomTime(e.description, 'end');
    if (isTravelPeriodActiveNow(e.start.date!, lastDay, customStart, customEnd, dateStr, minutesSinceMidnight)) {
      return e.location!;
    }
  }

  return homeAddress;
}

export function isEventPaused(
  pausePeriods: PausePeriod[],
  dateStr: string,
  minutesSinceMidnight: number
): boolean {
  return pausePeriods.some((period) => isTravelPeriodActiveNow(
    period.start_date, period.end_date,
    period.custom_start, period.custom_end,
    dateStr, minutesSinceMidnight
  ));
}
