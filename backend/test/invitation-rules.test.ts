import { describe, it, expect } from 'vitest';
import { durationMs, fetchIcal, normalizeIcalUrl, parseIcal } from '../src/invitations/ical';
import { Budget } from '../src/brain/errors';
import { applyOverrides, DEFAULT_RULES, effectiveRules, isOnlinePlace, ruleVerdict, timeVerdict, type RuleInput } from '../src/invitations/rules';
import { epochOf, instanceSuffix } from '../src/invitations/time';

const NOW = Date.UTC(2026, 11, 21, 12);

function input(iso: string, extra: Partial<RuleInput> = {}): RuleInput {
  const start = Date.parse(iso);
  return { title: 'Event', place: '', start, end: start + 7200_000, allDay: false, isSeries: false, timeZone: 'Europe/Berlin', ...extra };
}

describe('rules', () => {
  it('reads the time window in the event\'s zone, including windows past midnight', () => {
    const rules = { ...DEFAULT_RULES, time_window: { weekday: { from: '22:00', to: '02:00' }, weekend: null } };
    expect(ruleVerdict(input('2026-12-22T22:30:00Z'), rules)).toBeNull();           // 23:30 Berlin
    expect(ruleVerdict(input('2026-12-22T00:30:00Z'), rules)).toBeNull();           // 01:30 Berlin
    expect(ruleVerdict(input('2026-12-22T12:00:00Z'), rules)).toEqual({ code: 'outside_hours' });
    expect(ruleVerdict(input('2026-12-26T12:00:00Z'), rules)).toBeNull();           // Saturday: no weekend window
  });

  it('knows online places without catching map links', () => {
    expect(isOnlinePlace('https://zoom.us/j/1')).toBe(true);
    expect(isOnlinePlace('Online')).toBe(true);
    expect(isOnlinePlace('https://lu.ma/abc')).toBe(true);
    expect(isOnlinePlace('https://maps.google.com/?q=C-Base')).toBe(false);
    expect(isOnlinePlace('Rungestraße 20, Berlin')).toBe(false);
  });

  it('past and beyond the horizon come before other rules', () => {
    expect(timeVerdict(input('2026-12-20T10:00:00Z'), DEFAULT_RULES, NOW)).toEqual({ code: 'past' });
    expect(timeVerdict(input('2027-03-01T10:00:00Z'), DEFAULT_RULES, NOW)).toEqual({ code: 'beyond_horizon' });
    expect(timeVerdict(input('2026-01-01T10:00:00Z', { isSeries: true, ended: false }), DEFAULT_RULES, NOW)).toBeNull();
  });

  it('inherits per field and says where each value comes from; null returns to inheriting', () => {
    const o = applyOverrides({ skip_online: true }, { mute_words: ['Webinar', 'webinar'], skip_online: null });
    expect(o).toEqual({ mute_words: ['Webinar'] });
    const eff = effectiveRules('t1', { ...DEFAULT_RULES, horizon_days: 30 }, o as object);
    expect(eff.mute_words).toEqual({ value: ['Webinar'], from: 'source' });
    expect(eff.horizon_days).toEqual({ value: 30, from: 'template:t1' });
    expect(applyOverrides({}, { horizon_days: 500 })).toEqual({ field: 'overrides.horizon_days' });
  });
});

describe('iCal', () => {
  it('unfolds lines, unescapes text, reads TZID, DURATION and changed weeks', () => {
    const text = [
      'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'DTSTART;TZID=Europe/Berlin:20261228T190000', 'DURATION:PT1H30M',
      'SUMMARY:Long title that is fol', ' ded\\; with escapes\\nand lines', 'RRULE:FREQ=WEEKLY', 'EXDATE;TZID=Europe/Berlin:20270104T190000',
      'END:VEVENT',
      'BEGIN:VEVENT', 'UID:a', 'RECURRENCE-ID;TZID=Europe/Berlin:20270111T190000', 'DTSTART;TZID=Europe/Berlin:20270111T200000',
      'DTEND;TZID=Europe/Berlin:20270111T220000', 'SUMMARY:Moved week', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:b', 'DTSTART;VALUE=DATE:20261231', 'SUMMARY:All day', 'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const { items } = parseIcal(text, 'UTC');
    expect(items[0]).toMatchObject({
      key: 'a', title: 'Long title that is folded; with escapes\nand lines',
      start: { dateTime: '2026-12-28T19:00:00', timeZone: 'Europe/Berlin' },
      end: { dateTime: '2026-12-28T20:30:00', timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY', 'EXDATE;TZID=Europe/Berlin:20270104T190000'],
    });
    expect(items[1]).toMatchObject({ key: 'a@20270111T180000Z', masterKey: 'a', title: 'Moved week' });
    expect(items[2]).toMatchObject({ start: { date: '2026-12-31' }, end: { date: '2027-01-01' } });
  });

  it('accepts https and webcal links only', () => {
    expect(normalizeIcalUrl('webcal://example.org/a.ics')).toBe('https://example.org/a.ics');
    expect(normalizeIcalUrl('http://example.org/a.ics')).toBeNull();
    expect(normalizeIcalUrl('https://user:pw@example.org/a.ics')).toBeNull();
    expect(normalizeIcalUrl('https://127.0.0.1/a.ics')).toBeNull();
    expect(durationMs('P1DT2H')).toBe(26 * 3600_000);
  });

  it('follows iCal redirects only to links it would accept itself', async () => {
    const hops: Record<string, Response | (() => Response)> = {};
    const fetcher: typeof fetch = async (u) => {
      const h = hops[String(u)];
      return typeof h === 'function' ? h() : h ?? new Response('nope', { status: 404 });
    };
    const to = (location: string) => () => new Response(null, { status: 302, headers: { Location: location } });
    hops['https://a.example/cal.ics'] = to('/moved.ics');
    hops['https://a.example/moved.ics'] = () => new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR');
    expect(await fetchIcal(fetcher, 'https://a.example/cal.ics', new Budget(10), () => {})).toContain('VCALENDAR');
    hops['https://b.example/cal.ics'] = to('http://127.0.0.1/admin');
    await expect(fetchIcal(fetcher, 'https://b.example/cal.ics', new Budget(10), () => {}))
      .rejects.toMatchObject({ code: 'ical_fetch_failed', retryable: false, params: { http: 302 } });
    hops['https://c.example/loop.ics'] = to('https://c.example/loop.ics');
    await expect(fetchIcal(fetcher, 'https://c.example/loop.ics', new Budget(10), () => {})).rejects.toMatchObject({ code: 'ical_fetch_failed' });
  });

  it('builds Google instance IDs in UTC', () => {
    expect(instanceSuffix({ dateTime: '2026-12-28T19:00:00', timeZone: 'Europe/Berlin' }, 'UTC')).toBe('20261228T180000Z');
    expect(instanceSuffix({ date: '2026-12-28' }, 'UTC')).toBe('20261228');
    expect(epochOf({ dateTime: '2026-07-01T12:00:00', timeZone: 'Europe/Berlin' }, 'UTC')).toBe(Date.UTC(2026, 6, 1, 10));
  });
});
