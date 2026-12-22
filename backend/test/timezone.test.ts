import { describe, it, expect } from 'vitest';
import { endOfDayInTimezone, localDateStr, localMinutesSinceMidnight, isTravelPeriodActiveNow, subtractOneDay, parseTimeStr } from '../src/travel/timezone';

describe('endOfDayInTimezone', () => {
  it('returns 23:59:59 local time of the target day', () => {
    // 2026-09-18 14:00 UTC is 16:00 in Berlin (CEST, UTC+2)
    const base = new Date('2026-09-18T14:00:00Z');
    const end = endOfDayInTimezone(base, 3, 'Europe/Berlin');
    expect(end.toISOString()).toBe('2026-09-21T21:59:59.000Z');
  });
  it('falls back to UTC for an unknown timezone', () => {
    const end = endOfDayInTimezone(new Date('2026-09-18T14:00:00Z'), 0, 'Not/AZone');
    expect(end.toISOString()).toBe('2026-09-18T23:59:59.999Z');
  });
});

describe('local date helpers', () => {
  it('convert to the given timezone', () => {
    const d = new Date('2026-09-18T23:30:00Z'); // 01:30 next day in Berlin
    expect(localDateStr(d, 'Europe/Berlin')).toBe('2026-09-19');
    expect(localMinutesSinceMidnight(d, 'Europe/Berlin')).toBe(90);
    expect(localDateStr(d, 'UTC')).toBe('2026-09-18');
  });
  it('subtractOneDay and parseTimeStr', () => {
    expect(subtractOneDay('2026-03-01')).toBe('2026-02-28');
    expect(parseTimeStr('09:05')).toBe(545);
    expect(parseTimeStr('9:5')).toBeNull();
    expect(parseTimeStr(null)).toBeNull();
  });
});

describe('isTravelPeriodActiveNow', () => {
  it('is inclusive on both dates without custom times', () => {
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', null, null, '2026-09-20', 0)).toBe(true);
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', null, null, '2026-09-22', 1439)).toBe(true);
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', null, null, '2026-09-23', 0)).toBe(false);
  });
  it('respects custom start and end times on the edge days', () => {
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', '14:00', '10:00', '2026-09-20', 13 * 60)).toBe(false);
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', '14:00', '10:00', '2026-09-20', 14 * 60)).toBe(true);
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', '14:00', '10:00', '2026-09-22', 9 * 60 + 59)).toBe(true);
    expect(isTravelPeriodActiveNow('2026-09-20', '2026-09-22', '14:00', '10:00', '2026-09-22', 10 * 60)).toBe(false);
  });
});
