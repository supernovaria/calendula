import { describe, it, expect } from 'vitest';
import { MAX_FULL_TICKS } from '../src/brain/brain-core';
import type { Feature } from '../src/brain/features';
import { MAX_PUSH_SUBSCRIPTIONS } from '../src/api/routes';
import { notificationsFeature, notify, quietRemainingMs, notificationSettings } from '../src/push/notify';
import { endOfDayInTimezone, localMinutesSinceMidnight } from '../src/travel/timezone';
import { b64urlEncode } from '../src/util/encoding';
import { normalizeIcalUrl, parseIcal } from '../src/invitations/ical';
import { itemFromGoogle, ruleInput, seriesEnded } from '../src/invitations/items';
import { DEFAULT_RULES, ruleVerdict } from '../src/invitations/rules';
import { parseRegular } from '../src/invitations/routes';
import type { InvitationsConfig } from '../src/invitations/store';
import { FakeGoogle } from './fake-google';
import { makeCore } from './helpers';
import { send, signIn } from './flows';

/** Regression tests for the second independent review's findings. */

const hog: Feature = {
  name: 'hog',
  jobs: {
    // Needs more requests than any tick allows, and never saves progress.
    'hog.big': async (ctx) => { ctx.budget!.take(1000); },
  },
};

async function subscribe(core: Parameters<typeof send>[0], cookie: string, n: number) {
  const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer);
  return send(core, 'POST', '/api/v1/push/subscriptions', cookie, {
    endpoint: `https://fcm.googleapis.com/fcm/send/device${n}`,
    keys: { p256dh: b64urlEncode(raw), auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) },
  });
}

describe('budget', () => {
  it('a job that can never finish within a tick dies after a while instead of looping', async () => {
    const g = new FakeGoogle();
    const { core } = await makeCore({ fetch: g.fetch, features: [hog], budgetPerTick: 5 });
    core.jobs.enqueue('hog.big', {});
    for (let i = 0; i < MAX_FULL_TICKS - 1; i++) {
      await core.alarm();
      expect(core.jobs.depth()).toBe(1);
    }
    await core.alarm();
    expect(core.jobs.depth()).toBe(0);
    expect(core.needsYou.open()).toMatchObject([{ kind: 'job_failed', params: { job_kind: 'hog.big', code: 'budget_exhausted' } }]);
  });
});

describe('push', () => {
  it(`keeps at most ${MAX_PUSH_SUBSCRIPTIONS} devices, dropping the oldest`, async () => {
    const g = new FakeGoogle();
    const { core, clock } = await makeCore({ fetch: g.fetch, features: [notificationsFeature] });
    const cookie = `__Host-ch_session=${await signIn(core, g)}`;
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS + 3; i++) {
      expect((await subscribe(core, cookie, i)).status).toBe(201);
      clock.advance(1000);
    }
    expect(core.sql.all('SELECT id FROM push_subscriptions')).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
  });

  it('an unreadable outbox entry is dropped and does not hold back the others', async () => {
    const g = new FakeGoogle();
    const { core } = await makeCore({ fetch: g.fetch, features: [notificationsFeature] });
    const cookie = `__Host-ch_session=${await signIn(core, g)}`;
    await subscribe(core, cookie, 1);
    core.sql.run(`INSERT INTO push_outbox (kind, payload_sealed, expires_at, created_at) VALUES ('health', 'pending', NULL, 0)`);
    await notify({ sql: core.sql, keys: core.keys, jobs: core.jobs, now: core.now }, 'health', { code: 'x' });
    await core.alarm();
    expect(core.sql.all('SELECT id FROM push_outbox')).toHaveLength(0);
    expect(g.count((r) => r.url.startsWith('https://fcm.googleapis.com/'))).toBe(1);
  });
});

describe('time zones', () => {
  it('quiet hours from midnight hold during the first hour', () => {
    const settings = { ...notificationSettings({ one: () => null } as never), quiet_hours: { from: '00:00', to: '07:00' } };
    const at = Date.UTC(2026, 11, 21, 0, 30);
    expect(localMinutesSinceMidnight(new Date(at), 'UTC')).toBe(30);
    expect(quietRemainingMs(settings, at, 'UTC')).toBe(390 * 60_000);
  });

  it('end of day is right in zones more than 12 hours from UTC', () => {
    // 2026-12-21 12:00 UTC is 01:00 on the 22nd in Auckland (UTC+13 in summer).
    const end = endOfDayInTimezone(new Date(Date.UTC(2026, 11, 21, 12)), 0, 'Pacific/Auckland');
    expect(end.toISOString()).toBe('2026-12-22T10:59:59.000Z');
    const kiri = endOfDayInTimezone(new Date(Date.UTC(2026, 11, 21, 12)), 1, 'Pacific/Kiritimati'); // UTC+14
    expect(kiri.toISOString()).toBe('2026-12-23T09:59:59.000Z');
  });
});

describe('invitations', () => {
  const NOW = Date.UTC(2026, 11, 21, 12);
  const cal = (...ev: string[]) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', ...ev, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

  it('iCal: only http(s) links, IANA zones only, no end before the start', () => {
    const [a] = parseIcal(cal('UID:a', 'DTSTART;TZID=W. Europe Standard Time:20261228T190000', 'DTEND;TZID=W. Europe Standard Time:20261228T180000',
      'URL:javascript:alert(1)', 'DESCRIPTION:see https://ok.example/x'), 'Europe/Berlin').items;
    expect(a!.link).toBe('https://ok.example/x');
    expect(a!.start).toEqual({ dateTime: '2026-12-28T19:00:00', timeZone: 'Europe/Berlin' });
    expect(a!.end).toEqual(a!.start);
    const [b] = parseIcal(cal('UID:b', 'DTSTART:20261228T190000Z', 'DURATION:-PT1H', 'URL:data:text/html,x'), 'UTC').items;
    expect(b!.link).toBeNull();
    expect(b!.end).toEqual(b!.start);
  });

  it('iCal links: standard port only, no local names', () => {
    expect(normalizeIcalUrl('https://cal.example.org/feed.ics')).toBe('https://cal.example.org/feed.ics');
    expect(normalizeIcalUrl('https://cal.example.org:443/feed.ics')).toBe('https://cal.example.org/feed.ics');
    for (const bad of ['https://cal.example.org:8443/x', 'https://localhost./x', 'https://foo.localhost/x', 'https://printer.local./x', 'https://intranet/x']) {
      expect(normalizeIcalUrl(bad)).toBeNull();
    }
  });

  it('a COUNT series long over counts as ended', () => {
    const start = Date.UTC(2020, 0, 6, 18);
    expect(seriesEnded(['RRULE:FREQ=WEEKLY;COUNT=4'], NOW, start)).toBe(true);
    expect(seriesEnded(['RRULE:FREQ=WEEKLY;COUNT=4'], NOW, NOW - 86_400_000)).toBe(false);
    expect(seriesEnded(['RRULE:FREQ=WEEKLY;COUNT=4'], NOW)).toBe(false); // start unknown: not ended
    expect(seriesEnded(['RRULE:FREQ=WEEKLY'], NOW, start)).toBe(false);
  });

  it('all-day events are judged on their own weekday, east of UTC too', () => {
    const weekends = { ...DEFAULT_RULES, weekdays: ['sat', 'sun'] as typeof DEFAULT_RULES.weekdays };
    const item = (date: string, next: string) => itemFromGoogle({ id: 'x', summary: 'Fair', start: { date }, end: { date: next } }, 'Europe/Berlin')!;
    expect(ruleVerdict(ruleInput(item('2026-12-26', '2026-12-27'), 'Europe/Berlin', NOW), weekends)).toBeNull(); // Saturday
    expect(ruleVerdict(ruleInput(item('2026-12-28', '2026-12-29'), 'Europe/Berlin', NOW), weekends)).toEqual({ code: 'outside_days' }); // Monday
  });

  it('our own relay copies are never read as source events', () => {
    expect(itemFromGoogle({ id: 'c', start: { date: '2026-12-26' }, end: { date: '2026-12-27' }, extendedProperties: { shared: { ch_inv: '1' } } }, 'UTC')).toBeNull();
  });

  it('regular events: dates must exist', () => {
    const cfg = { timezone: 'Europe/Berlin' } as InvitationsConfig;
    const base = { title: 'x', start_time: '20:00', duration_minutes: 60, repeat: { kind: 'weekly' } };
    expect(parseRegular({ ...base, first_date: '2027-02-31' }, cfg)).toEqual({ field: 'first_date' });
    expect(parseRegular({ ...base, first_date: '2027-02-01', end_date: '2027-99-99' }, cfg)).toEqual({ field: 'end_date' });
    expect('rrule' in parseRegular({ ...base, first_date: '2027-02-01', end_date: '2027-03-01' }, cfg)).toBe(true);
  });
});
