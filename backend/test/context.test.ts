import { describe, it, expect } from 'vitest';
import type { CalendarEvent } from '../src/travel/types';
import { getPhysicalEvents, resolveEffectiveAddress, eventEndMs } from '../src/travel/context';

const HOME = 'Home Street 1, Berlin';

function ev(id: string, start: string, end: string, location: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id, summary: id, location, start: { dateTime: start }, end: { dateTime: end }, ...extra };
}

const target = ev('meeting', '2026-09-21T10:00:00+02:00', '2026-09-21T11:00:00+02:00', 'Office, Berlin');

// Chaining/return-home decisions now live in planner.ts (see planner.test.ts);
// this file covers the surroundings helpers those decisions are built from.

describe('eventEndMs', () => {
  it('reads the timed end, falls back to an all-day end, then to the start', () => {
    expect(eventEndMs(target)).toBe(new Date('2026-09-21T11:00:00+02:00').getTime());
    expect(eventEndMs({ id: 'a', start: { date: '2026-09-21' }, end: { date: '2026-09-22' } }))
      .toBe(new Date('2026-09-22').getTime());
    expect(eventEndMs({ id: 'z', start: { dateTime: '2026-09-21T10:00:00Z' }, end: {} }))
      .toBe(new Date('2026-09-21T10:00:00Z').getTime());
  });
});

describe('resolveEffectiveAddress', () => {
  it('honours custom start/end times on Travel: calendar events', () => {
    const marker: CalendarEvent = {
      id: 't', summary: 'travel: Paris', location: 'Hotel, Paris',
      description: 'custom-start: 14:00\ncustom-end: 10:00',
      start: { date: '2026-09-21' }, end: { date: '2026-09-23' }, // all-day, end exclusive → last day 22nd
    };
    expect(resolveEffectiveAddress(HOME, [], [marker], '2026-09-21', 13 * 60)).toBe(HOME);
    expect(resolveEffectiveAddress(HOME, [], [marker], '2026-09-21', 15 * 60)).toBe('Hotel, Paris');
    expect(resolveEffectiveAddress(HOME, [], [marker], '2026-09-22', 9 * 60)).toBe('Hotel, Paris');
    expect(resolveEffectiveAddress(HOME, [], [marker], '2026-09-22', 11 * 60)).toBe(HOME);
    expect(resolveEffectiveAddress(HOME, [], [marker], '2026-09-23', 9 * 60)).toBe(HOME);
  });
});

describe('getPhysicalEvents', () => {
  it('excludes worker-created blocks regardless of which calendar they live in', () => {
    const block = ev('b', '2026-09-21T09:00:00+02:00', '2026-09-21T10:00:00+02:00', 'Office, Berlin', {
      summary: 'Leave for meeting', calendarId: 'some-other-calendar',
    });
    const virtual = ev('v', '2026-09-21T09:00:00+02:00', '2026-09-21T10:00:00+02:00', 'https://zoom.us/j/1');
    const allDay: CalendarEvent = { id: 'a', location: 'Somewhere', start: { date: '2026-09-21' }, end: { date: '2026-09-22' } };
    expect(getPhysicalEvents([block, virtual, allDay, target]).map((e) => e.id)).toEqual(['meeting']);
  });
});
