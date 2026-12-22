import { describe, it, expect } from 'vitest';
import type { CalendarEvent } from '../src/travel/types';
import { isTravelMarkerEvent, travelMarkerLabel, parseCustomTime, applyCustomTimesToDescription } from '../src/travel/travel-markers';

const marker: CalendarEvent = {
  id: 't', summary: 'TRAVEL:  Paris trip', location: 'Hotel, Paris',
  start: { date: '2026-09-21' }, end: { date: '2026-09-23' },
};

describe('isTravelMarkerEvent', () => {
  it('is case-insensitive and requires location + all-day dates', () => {
    expect(isTravelMarkerEvent(marker)).toBe(true);
    expect(isTravelMarkerEvent({ ...marker, summary: 'travel: x' })).toBe(true);
    const { location: _omit, ...noLocation } = marker;
    void _omit;
    expect(isTravelMarkerEvent(noLocation)).toBe(false);
    expect(isTravelMarkerEvent({ ...marker, start: { dateTime: '2026-09-21T10:00:00Z' } })).toBe(false);
    expect(isTravelMarkerEvent({ ...marker, summary: 'Travelling to Paris' })).toBe(false);
  });
  it('strips the prefix for the label', () => {
    expect(travelMarkerLabel(marker.summary!)).toBe('Paris trip');
  });
});

describe('custom times in descriptions', () => {
  it('parses and rewrites custom-start / custom-end lines', () => {
    const desc = 'Some notes\ncustom-start: 14:00\nCustom-End: 9:30';
    expect(parseCustomTime(desc, 'start')).toBe('14:00');
    expect(parseCustomTime(desc, 'end')).toBe('9:30');
    expect(parseCustomTime(undefined, 'end')).toBeNull();

    expect(applyCustomTimesToDescription(desc, '15:00', null)).toBe('Some notes\ncustom-start: 15:00');
    expect(applyCustomTimesToDescription(desc, null, null)).toBe('Some notes');
    expect(applyCustomTimesToDescription('', '08:00', '18:00')).toBe('custom-start: 08:00\ncustom-end: 18:00');
  });
});
