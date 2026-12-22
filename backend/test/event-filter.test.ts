import { describe, it, expect } from 'vitest';
import type { CalendarEvent } from '../src/travel/types';
import { shouldProcess, isVirtualLocation, isWorkerCreatedEvent } from '../src/travel/event-filter';

const future = new Date(Date.now() + 86400000).toISOString();
const past = new Date(Date.now() - 86400000).toISOString();

function ev(extra: Partial<CalendarEvent>): CalendarEvent {
  return { id: 'x', summary: 'Meeting', location: 'Office, Berlin', start: { dateTime: future }, end: { dateTime: future }, ...extra };
}

describe('isVirtualLocation', () => {
  it('matches meeting links and whole words only', () => {
    expect(isVirtualLocation('https://meet.google.com/abc')).toBe(true);
    expect(isVirtualLocation('Online')).toBe(true);
    expect(isVirtualLocation('Remoter Str. 3')).toBe(false);
    expect(isVirtualLocation('Onlinestraße 1')).toBe(false);
  });
});

describe('isWorkerCreatedEvent', () => {
  it('recognises all three block titles', () => {
    expect(isWorkerCreatedEvent(ev({ summary: 'Leave for Meeting' }))).toBe(true);
    expect(isWorkerCreatedEvent(ev({ summary: 'Return home from Meeting' }))).toBe(true);
    expect(isWorkerCreatedEvent(ev({ summary: 'FALLBACK: Travel to Meeting' }))).toBe(true);
    expect(isWorkerCreatedEvent(ev({ summary: 'Meeting' }))).toBe(false);
  });
});

describe('shouldProcess', () => {
  it('accepts an upcoming timed event with a physical location', () => {
    expect(shouldProcess(ev({}))).toBe(true);
  });
  it('rejects events without location, virtual, all-day, past, cancelled, or worker-created', () => {
    const { location: _omit, ...noLocation } = ev({});
    void _omit;
    expect(shouldProcess(noLocation)).toBe(false);
    expect(shouldProcess(ev({ location: 'zoom.us/j/1' }))).toBe(false);
    expect(shouldProcess(ev({ start: { date: '2026-09-21' } }))).toBe(false);
    expect(shouldProcess(ev({ start: { dateTime: past } }))).toBe(false);
    expect(shouldProcess(ev({ status: 'cancelled' }))).toBe(false);
    expect(shouldProcess(ev({ summary: 'Leave for Meeting' }))).toBe(false);
  });
});
