import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import type { Feature } from '../src/brain/features';
import type { CalendarEvent } from '../src/google/types';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { eligibility, isUnplaceable } from '../src/travel/eligibility';
import { travelSummaryFor, type TravelSummary } from '../src/travel/summary';
import { TRAVEL_JOBS } from '../src/travel/run';
import { b64urlEncode } from '../src/util/encoding';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, send, signIn } from './flows';

const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office Tower, Berlin';
const GYM = 'Gym Hall, Berlin';
const CAFE = 'Cafe Corner, Berlin';
const HOTEL = 'Hotel Harbour, Hamburg';
const NEXT_DOOR = 'Home Street 3, Berlin';

// Now: Mon 2026-12-21 12:00 UTC (13:00 Berlin). Events are on Tue 22 and later.
const T = (day: number, hhmm: string) => `2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+01:00`;
const ms = (iso: string) => Date.parse(iso);

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
let probeResult: TravelSummary | null;
let probeEvent: CalendarEvent | null;
const cookie = () => `__Host-ch_session=${session}`;

/** Lets the invitations feature's future call be tested: a job that calls travelSummaryFor. */
const probe: Feature = {
  name: 'probe',
  jobs: {
    'probe.summary': async (ctx) => {
      probeResult = await travelSummaryFor(ctx, probeEvent!);
    },
  },
};

async function settle(max = 60): Promise<void> {
  for (let i = 0; i < max; i++) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > clock.t) return;
    await core.alarm();
  }
  throw new Error('queue did not settle');
}

/** Moves the clock, running every job that falls due on the way (in order). */
async function advanceTo(t: number): Promise<void> {
  for (;;) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > t) break;
    clock.t = Math.max(clock.t, due);
    await settle();
  }
  clock.t = t;
  await settle();
}

function put(id: string, start: string, end: string, location: string | undefined, extra: Partial<CalendarEvent> = {}): void {
  g.put('primary', { id, summary: id, start: { dateTime: start }, end: { dateTime: end }, ...(location ? { location } : {}), ...extra });
}

function travelCal(summary = 'Travel (🤖)'): string | undefined {
  return [...g.createdCalendars].find(([, s]) => s === summary)?.[0];
}

function blocks(summary = 'Travel (🤖)'): CalendarEvent[] {
  const id = travelCal(summary);
  if (!id) return [];
  return [...g.calendar(id).events.values()].map((e) => e.event).filter((e) => e.status !== 'cancelled')
    .sort((a, b) => ms(a.start.dateTime!) - ms(b.start.dateTime!));
}

const titles = (summary?: string) => blocks(summary).map((b) => b.summary);

async function patchTravel(body: unknown) {
  return send(core, 'PATCH', '/api/v1/travel', cookie(), body);
}

async function replan(): Promise<void> {
  core.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: 'travel:replan' });
  await settle();
}

async function subscribe(): Promise<void> {
  const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer);
  await send(core, 'POST', '/api/v1/push/subscriptions', cookie(), {
    endpoint: 'https://fcm.googleapis.com/fcm/send/device1',
    keys: { p256dh: b64urlEncode(raw), auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) },
  });
}

const pushes = () => g.count((r) => r.url.startsWith('https://fcm.googleapis.com/'));

beforeEach(async () => {
  g = new FakeGoogle();
  g.maps.place(HOME, 52.5200, 13.4050);
  g.maps.place(NEXT_DOOR, 52.5201, 13.4050);
  g.maps.place(OFFICE, 52.5000, 13.3000);
  g.maps.place(GYM, 52.5100, 13.3200);
  g.maps.place(CAFE, 52.5600, 13.4500);
  g.maps.place(HOTEL, 53.5400, 9.9900);
  probeResult = null;
  probeEvent = null;
  ({ core, clock } = await makeCore({
    fetch: g.fetch, features: [notificationsFeature, travelFeature, probe], env: { GOOGLE_MAPS_API_KEY: 'maps-key' },
    clock: new Clock(), budgetPerTick: 15,
  }));
  g.now = clock.now;
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  expect((await patchTravel({ home_address: HOME, buffer_minutes: 5 })).status).toBe(200);
});

describe('which events get travel blocks', () => {
  const ev = (extra: Partial<CalendarEvent>): CalendarEvent => ({
    id: 'e', summary: 'x', location: OFFICE, start: { dateTime: T(22, '10:00') }, end: { dateTime: T(22, '11:00') }, ...extra,
  });
  const self = (responseStatus: 'accepted' | 'tentative' | 'declined' | 'needsAction') =>
    ({ attendees: [{ email: 'me@x', self: true, responseStatus }, { email: 'o@x', organizer: true, responseStatus: 'accepted' as const }] });

  it('follows the "only events you are going to" rules', () => {
    expect(eligibility(ev({}), 'marked')).toEqual({ ok: true, maybe: false });
    expect(eligibility(ev(self('accepted')), 'marked')).toEqual({ ok: true, maybe: false });
    expect(eligibility(ev(self('tentative')), 'marked')).toEqual({ ok: true, maybe: true });
    expect(eligibility(ev(self('tentative')), 'same_as_yes')).toEqual({ ok: true, maybe: false });
    expect(eligibility(ev(self('tentative')), 'off')).toMatchObject({ ok: false, reason: 'not_going' });
    expect(eligibility(ev(self('needsAction')), 'marked')).toMatchObject({ ok: false, reason: 'not_going' });
    expect(eligibility(ev(self('declined')), 'marked')).toMatchObject({ ok: false, reason: 'not_going' });
    expect(eligibility(ev({ attendees: [{ self: true, organizer: true }] }), 'marked')).toEqual({ ok: true, maybe: false });
    expect(eligibility(ev({ eventType: 'focusTime' }), 'marked')).toMatchObject({ ok: false, reason: 'not_busy' });
    expect(eligibility(ev({ eventType: 'outOfOffice' }), 'marked')).toMatchObject({ ok: false, reason: 'not_busy' });
    expect(eligibility(ev({ transparency: 'transparent' }), 'marked')).toMatchObject({ ok: false, reason: 'not_busy' });
    expect(eligibility(ev({ status: 'cancelled' }), 'marked')).toMatchObject({ ok: false });
    expect(eligibility(ev({ start: { date: '2026-12-22' }, end: { date: '2026-12-23' } }), 'marked')).toMatchObject({ ok: false, reason: 'all_day' });
    expect(eligibility(ev({ extendedProperties: { private: { ch_feature: 'travel' } } }), 'marked')).toMatchObject({ ok: false, reason: 'own_block' });
    // A real event named like a block is still a real event.
    expect(eligibility(ev({ summary: 'Leave for Paris' }), 'marked')).toEqual({ ok: true, maybe: false });
  });

  it('skips places no lookup can find, before paying for one', () => {
    for (const l of ['https://zoom.us/j/1', 'www.example.com/event', 'Online', 'TBD', 'tba', 'Microsoft Teams Meeting', '?']) {
      expect(isUnplaceable(l)).toBe(true);
    }
    for (const l of [OFFICE, 'Onlinestraße 1, Berlin', 'Remoter Str. 3']) expect(isUnplaceable(l)).toBe(false);
  });

  it('end to end: only eligible events get blocks; worker-made and online events cost no lookups', async () => {
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Accepted party', T(23, '19:00'), T(23, '22:00'), CAFE, self('accepted'));
    put('Unanswered', T(24, '19:00'), T(24, '20:00'), GYM, self('needsAction'));
    put('Declined', T(25, '19:00'), T(25, '20:00'), GYM, self('declined'));
    put('Free', T(26, '19:00'), T(26, '20:00'), GYM, { transparency: 'transparent' });
    put('Focus', T(27, '09:00'), T(27, '10:00'), GYM, { eventType: 'focusTime' });
    put('Webinar', T(28, '09:00'), T(28, '10:00'), 'https://zoom.us/j/123');
    put('Leave for Paris', T(29, '09:00'), T(29, '10:00'), OFFICE);
    put('Old block', T(30, '09:00'), T(30, '10:00'), GYM, { extendedProperties: { private: { ch_feature: 'travel', ch_ref: 'x' } } });
    put('No place', T(30, '12:00'), T(30, '13:00'), undefined);
    await settle();

    expect(titles()).toEqual([
      '🚋 Leave for Standup', '🚋 Return home from Standup',
      '🚋 Leave for Accepted party', '🚋 Return home from Accepted party',
      '🚋 Leave for Leave for Paris', '🚋 Return home from Leave for Paris',
    ]);
    const looked = g.maps.calls.filter((c) => c.api === 'geocode').map((c) => c.address);
    expect(looked).not.toContain('https://zoom.us/j/123');
    expect(looked).not.toContain(GYM);
    const block = blocks()[0]!;
    expect(block.extendedProperties?.private?.ch_feature).toBe('travel');
    expect(block.transparency).toBe('opaque');
    expect(block.id).toMatch(/^ch[0-9a-v]{32}$/);
  });
});

describe('Routes API', () => {
  it('asks for the duration only, transit with an arrival time, driving traffic-unaware as a fallback ×1.33', async () => {
    g.maps.noTransit = true;
    g.maps.driveMinutes.set(`${HOME}→${OFFICE}`, 30);
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();

    const routes = g.maps.calls.filter((c) => c.api === 'routes');
    expect(routes.every((c) => c.headers['X-Goog-FieldMask'] === 'routes.duration' && c.headers['X-Goog-Api-Key'] === 'maps-key')).toBe(true);
    const transit = routes.find((c) => c.body!.travelMode === 'TRANSIT' && c.body!.arrivalTime)!;
    expect(transit.body).toMatchObject({
      origin: { location: { latLng: { latitude: 52.52, longitude: 13.405 } } },
      arrivalTime: new Date(ms(T(22, '10:00'))).toISOString(),
    });
    expect(transit.body!.routingPreference).toBeUndefined();
    const drive = routes.find((c) => c.body!.travelMode === 'DRIVE')!;
    expect(drive.body).toMatchObject({ routingPreference: 'TRAFFIC_UNAWARE' });
    expect(drive.body!.departureTime).toBeUndefined();

    const out = blocks()[0]!;
    expect(out.summary).toBe('🚕 FALLBACK: Travel to Standup');
    // 30 min × 1.33 = 40 min (rounded from 2394 s), + 5 min buffer
    expect(ms(T(22, '10:00')) - ms(out.start.dateTime!)).toBe((2394 + 300) * 1000);
  });

  it('says so when the Maps key is missing', async () => {
    ({ core, clock } = await makeCore({ fetch: g.fetch, features: [notificationsFeature, travelFeature] }));
    session = await signIn(core, g);
    await link(core, g, session, 'main', NEW_ACCOUNT);
    await patchTravel({ home_address: HOME });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const view = await jsonOf(get(core, '/api/v1/travel', cookie()));
    expect(view.problems).toContain('maps_key_missing');
    const status = await jsonOf(get(core, '/api/v1/status', cookie()));
    expect(status.needs_you.some((n: { kind: string; params: { code: string } }) => n.kind === 'job_failed' && n.params.code === 'maps_key_missing')).toBe(true);
  });

  it('reports no problems while travel blocks are off (invitations-only setups need no Maps key)', async () => {
    ({ core, clock } = await makeCore({ fetch: g.fetch, features: [notificationsFeature, travelFeature] }));
    session = await signIn(core, g);
    await patchTravel({ enabled: false });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const view = await jsonOf(get(core, '/api/v1/travel', cookie()));
    expect(view.problems).toEqual([]);
    const status = await jsonOf(get(core, '/api/v1/status', cookie()));
    expect(status.needs_you.some((n: { kind: string }) => n.kind === 'job_failed')).toBe(false);
  });
});

describe('chaining, end to end through the feature', () => {
  it('stays out between close events and goes home after the last', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Gym', T(22, '11:30'), T(22, '12:30'), GYM);
    put('Cafe', T(22, '20:00'), T(22, '21:00'), CAFE);
    await settle();
    expect(titles()).toEqual([
      '🚋 Leave for Office',
      '🚋 Leave for Gym',
      '🚋 Return home from Gym',
      '🚋 Leave for Cafe',
      '🚋 Return home from Cafe',
    ]);
    const gym = blocks().find((b) => b.summary === '🚋 Leave for Gym')!;
    expect(gym.description).toContain(`From: ${OFFICE} (after "Office")`);
    expect(ms(gym.start.dateTime!)).toBeGreaterThanOrEqual(ms(T(22, '11:00')));
  });

  it('runs to the end across ticks when one tick\'s budget is too small, without duplicates', async () => {
    for (let d = 22; d <= 31; d++) put(`Day ${d}`, T(d, '18:00'), T(d, '19:00'), d % 2 ? CAFE : OFFICE);
    await settle();
    expect(blocks()).toHaveLength(20);
    const runs = core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM runs')!.n;
    expect(runs).toBeGreaterThan(3); // needed several ticks
  });
});

describe('idempotency and cleanup', () => {
  it('a second run writes nothing and leaves no duplicates', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE);
    await settle();
    const cal = travelCal()!;
    const writes = () => g.count((r) => r.method !== 'GET' && r.url.includes(encodeURIComponent(cal)));
    const before = writes();
    const routesBefore = g.maps.count('routes');
    await replan();
    await replan();
    expect(writes()).toBe(before);
    expect(g.maps.count('routes')).toBe(routesBefore); // all cached
    expect(blocks()).toHaveLength(4);
    expect(g.createdCalendars.size).toBe(1);
  });

  it('removes blocks when the event vanishes or stops qualifying, but keeps past blocks as history', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE, { attendees: [{ self: true, responseStatus: 'accepted' }, { organizer: true }] });
    put('Gym', T(24, '20:00'), T(24, '21:00'), GYM);
    await settle();
    expect(blocks()).toHaveLength(6);

    g.calendar('primary').events.get('Gym')!.event.status = 'cancelled';
    g.put('primary', { ...g.calendar('primary').events.get('Gym')!.event }); // bump version
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE, { attendees: [{ self: true, responseStatus: 'declined' }, { organizer: true }] });
    await advanceTo(clock.t + 16 * 60_000); // next change check
    expect(titles()).toEqual(['🚋 Leave for Office', '🚋 Return home from Office']);

    // Two days later the Office event is history; deleting it doesn't touch its blocks.
    clock.t = ms(T(23, '12:00')) + 24 * 3600_000;
    g.calendar('primary').events.delete('Office');
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Office', '🚋 Return home from Office']);
  });

  it('activity names the event when blocks of one event changed; counts only for several', async () => {
    type Entry = { kind: string; counts: Record<string, number>; params: Record<string, unknown> };
    const latest = async (): Promise<Entry> =>
      (await jsonOf(get(core, '/api/v1/activity', cookie()))).entries.find((e: Entry) => e.kind === 'travel_blocks');
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE);
    await settle();
    const both = await latest();
    expect(both.counts.created).toBe(4);
    expect(both.params.event_start).toBeUndefined();

    g.calendar('primary').events.get('Cafe')!.event.status = 'cancelled';
    g.put('primary', { ...g.calendar('primary').events.get('Cafe')!.event });
    await advanceTo(clock.t + 16 * 60_000);
    const removed = await latest();
    expect(removed.counts.removed).toBe(2);
    expect(removed.params.event_start).toBe(T(23, '20:00'));

    put('Gym', T(24, '18:00'), T(24, '19:00'), GYM);
    await advanceTo(clock.t + 16 * 60_000);
    const created = await latest();
    expect(created.counts.created).toBe(2);
    expect(created.params.event_start).toBe(T(24, '18:00'));
  });

  it('recreates the travel calendar if someone deleted it', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const first = travelCal()!;
    g.deletedCalendars.add(first);
    g.createdCalendars.delete(first);
    put('Office', T(22, '10:00'), T(22, '11:30'), OFFICE); // changes the return block
    await advanceTo(clock.t + 16 * 60_000);
    await advanceTo(clock.t + 2 * 60_000); // retry after the 1-minute backoff
    expect(travelCal()).not.toBe(first);
    expect(titles()).toEqual(['🚋 Leave for Office', '🚋 Return home from Office']);
  });
});

describe('Maybe answers', () => {
  const maybe = { attendees: [{ self: true, responseStatus: 'tentative' as const }, { organizer: true }] };

  it('marked (default): free, prefixed, optionally in its own calendar; off removes; same_as_yes is plain', async () => {
    put('Party', T(23, '19:00'), T(23, '22:00'), CAFE, maybe);
    await settle();
    expect(titles()).toEqual(['🚋 Maybe · Leave for Party', '🚋 Maybe · Return home from Party']);
    expect(blocks().every((b) => b.transparency === 'transparent')).toBe(true);

    await patchTravel({ maybe_calendar: 'separate', maybe_colour: '#AABBCC' });
    await settle();
    expect(titles()).toEqual([]);
    expect(titles('Travel (maybe)')).toEqual(['🚋 Maybe · Leave for Party', '🚋 Maybe · Return home from Party']);
    expect(g.calendarColours.get(travelCal('Travel (maybe)')!)).toEqual({ backgroundColor: '#aabbcc', foregroundColor: '#000000' });

    await patchTravel({ maybe_mode: 'same_as_yes' });
    await settle();
    expect(titles('Travel (maybe)')).toEqual([]);
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Return home from Party']);
    expect(blocks().every((b) => b.transparency === 'opaque')).toBe(true);

    await patchTravel({ maybe_mode: 'off' });
    await settle();
    expect(titles()).toEqual([]);
  });
});

describe('day-of re-checks', () => {
  it('re-checks 180 and 90 minutes before, the 90-minute one on transit data at most 30 minutes old, and pushes a big change', async () => {
    await subscribe();
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const start = ms(T(22, '10:00'));
    const jobs = core.sql.all<{ kind: string; due_at: number }>(`SELECT kind, due_at FROM jobs WHERE kind = 'travel.recheck' ORDER BY due_at`);
    expect(jobs.map((j) => (start - j.due_at) / 60_000)).toEqual([180, 90]);

    const leave = () => ms(blocks()[0]!.start.dateTime!);
    const before = leave();
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, 25 + 40); // the line is down today

    await advanceTo(start - 180 * 60_000);
    expect(leave()).toBe(before); // normal cache: nothing new

    const routes = g.maps.count('routes');
    await advanceTo(start - 90 * 60_000);
    expect(g.maps.count('routes')).toBeGreaterThan(routes); // asked again
    expect(before - leave()).toBeGreaterThan(10 * 60_000);
    expect(pushes()).toBe(1);
    const row = core.sql.one<{ fresh_at: number | null }>('SELECT fresh_at FROM travel_blocks');
    expect(row!.fresh_at).toBe(clock.t);
  });
});

describe('leave-time push', () => {
  async function shiftTransit(minutes: number) {
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, minutes);
    core.sql.run(`DELETE FROM travel_geo_cache WHERE kind = 'route'`);
    await replan();
  }

  it('pushes only past the threshold, only for changes in the world, and holds it in quiet hours', async () => {
    await subscribe();
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, 30);
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(pushes()).toBe(0); // first blocks: nothing changed

    await shiftTransit(35);
    expect(pushes()).toBe(0); // 5 min < 10
    await shiftTransit(50);
    expect(pushes()).toBe(1);

    await patchTravel({ buffer_minutes: 30 }); // a settings change moves every block: no push
    await settle();
    expect(pushes()).toBe(1);

    // Quiet 13:00–15:00 Berlin (it's 13:00 now): held until 15:00.
    await send(core, 'PATCH', '/api/v1/notifications', cookie(), { quiet_hours: { from: '13:00', to: '15:00' }, leave_threshold_minutes: 10 });
    await shiftTransit(70);
    expect(pushes()).toBe(1);
    expect(core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM push_outbox')!.n).toBe(1);
    await advanceTo(clock.t + 2 * 3600_000);
    expect(pushes()).toBe(2);
    expect(core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM push_outbox')!.n).toBe(0);
  });

  it('respects the kind switch', async () => {
    await subscribe();
    await send(core, 'PATCH', '/api/v1/notifications', cookie(), { kinds: { leave_time_changed: false } });
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, 30);
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    await shiftTransit(80);
    expect(pushes()).toBe(0);
  });
});

describe('accepted invitations that change (PLAN 6.4)', () => {
  it('pushes when an accepted event moves or is cancelled, not for your own events', async () => {
    await subscribe();
    const accepted = { attendees: [{ self: true, responseStatus: 'accepted' as const }, { email: 'o@x', organizer: true }] };
    put('Talk', T(23, '19:00'), T(23, '20:00'), CAFE, accepted);
    put('Mine', T(24, '19:00'), T(24, '20:00'), CAFE);
    await settle();
    expect(pushes()).toBe(0);

    put('Talk', T(23, '20:00'), T(23, '21:00'), CAFE, accepted);
    put('Mine', T(24, '20:00'), T(24, '21:00'), CAFE);
    await advanceTo(clock.t + 16 * 60_000);
    expect(pushes()).toBe(1);

    put('Talk', T(23, '20:00'), T(23, '21:00'), CAFE, { ...accepted, status: 'cancelled' });
    await advanceTo(clock.t + 16 * 60_000);
    expect(pushes()).toBe(2);
  });
});

describe('trips, pauses and markers', () => {
  it('a trip changes where home is; a pause removes blocks; undo brings them back', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE);
    await settle();

    const trip = await jsonOf(send(core, 'POST', '/api/v1/periods', cookie(), {
      kind: 'trip', start_date: '2026-12-23', end_date: '2026-12-24', address: HOTEL, label: 'Hamburg',
    }));
    expect(trip).toMatchObject({ kind: 'trip', address: HOTEL, label: 'Hamburg' });
    await settle();
    const cafe = blocks().find((b) => b.summary === '🚋 Leave for Cafe')!;
    expect(cafe.description).toContain(`From: ${HOTEL}`);

    const pause = await jsonOf(send(core, 'POST', '/api/v1/periods', cookie(), { kind: 'pause', start_date: '2026-12-22', end_date: '2026-12-22' }));
    await settle();
    expect(titles().some((t) => t?.includes('Office'))).toBe(false);

    expect((await send(core, 'DELETE', `/api/v1/periods/${pause.id}`, cookie())).status).toBe(200);
    expect((await jsonOf(get(core, '/api/v1/periods', cookie()))).periods).toHaveLength(1);
    expect((await send(core, 'POST', `/api/v1/periods/${pause.id}/restore`, cookie())).status).toBe(200);
    await advanceTo(clock.t + 2 * 60_000);
    expect(titles().some((t) => t?.includes('Office'))).toBe(false); // still paused

    await send(core, 'DELETE', `/api/v1/periods/${pause.id}`, cookie());
    await advanceTo(clock.t + 2 * 60_000);
    expect(titles().filter((t) => t?.includes('Office'))).toHaveLength(2);
  });

  it('validates periods field by field', async () => {
    const bad = async (body: unknown) => (await jsonOf(send(core, 'POST', '/api/v1/periods', cookie(), body))).error.field;
    expect(await bad({ kind: 'trip', start_date: '2026-12-23', end_date: '2026-12-24' })).toBe('address');
    expect(await bad({ kind: 'pause', start_date: '2026-12-23', end_date: '2026-12-20' })).toBe('end_date');
    expect(await bad({ kind: 'pause', start_date: '2026-02-30', end_date: '2026-03-01' })).toBe('start_date');
    expect(await bad({ kind: 'pause', start_date: '2026-12-23', end_date: '2026-12-24', start_time: '25:00' })).toBe('start_time');
    expect(await bad({ kind: 'holiday', start_date: '2026-12-23', end_date: '2026-12-24' })).toBe('kind');
  });

  it('"Travel:" all-day marker events still set a temporary home', async () => {
    g.put('primary', { id: 'marker', summary: 'Travel: Hamburg', location: HOTEL, start: { date: '2026-12-23' }, end: { date: '2026-12-25' } });
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE);
    await settle();
    expect(blocks().find((b) => b.summary === '🚋 Leave for Cafe')!.description).toContain(`From: ${HOTEL}`);
  });
});

describe('settings', () => {
  it('validates, bumps the revision, and reports the colour honestly', async () => {
    expect((await jsonOf(patchTravel({ buffer_minutes: -1 }))).error.field).toBe('buffer_minutes');
    expect((await jsonOf(patchTravel({ maybe_mode: 'sometimes' }))).error.field).toBe('maybe_mode');
    expect((await jsonOf(patchTravel({ colour: 'red' }))).error.field).toBe('colour');
    expect((await jsonOf(patchTravel({ timezone: 'Mars/Olympus' }))).error.field).toBe('timezone');

    g.denyCalendarListWrite = true;
    const view = await jsonOf(patchTravel({ colour: '#123456', timezone: 'Europe/Berlin' }));
    expect(view.colour).toEqual({ value: '#123456', status: 'pending' });
    await settle();
    expect((await jsonOf(get(core, '/api/v1/travel', cookie()))).colour).toEqual({ value: '#123456', status: 'missing_scope' });

    g.denyCalendarListWrite = false;
    await patchTravel({ colour: '#ffeeaa' });
    await settle();
    expect((await jsonOf(get(core, '/api/v1/travel', cookie()))).colour.status).toBe('applied');
    expect(g.calendarColours.get(travelCal()!)).toEqual({ backgroundColor: '#ffeeaa', foregroundColor: '#000000' });
  });

  it('takes any custom #rrggbb for both colours, not only Google\'s palette', async () => {
    expect((await jsonOf(patchTravel({ maybe_colour: '#abc' }))).error.field).toBe('maybe_colour');
    const view = await jsonOf(patchTravel({ colour: '#7A1F5C', maybe_colour: '#0bd4e7' }));
    expect(view.colour).toEqual({ value: '#7a1f5c', status: 'pending' });
    expect(view.maybe_colour).toEqual({ value: '#0bd4e7', status: 'pending' });
    await settle();
    expect(g.calendarColours.get(travelCal()!)).toEqual({ backgroundColor: '#7a1f5c', foregroundColor: '#ffffff' });
  });

  it('switching travel blocks off removes upcoming ones', async () => {
    put('Office', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(blocks()).toHaveLength(2);
    await patchTravel({ enabled: false });
    await settle();
    expect(blocks()).toHaveLength(0);
  });
});

describe('privacy', () => {
  it('keeps no plain addresses, titles or calendar IDs in the database', async () => {
    put('Secret meeting', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('Party', T(23, '19:00'), T(23, '22:00'), CAFE, { attendees: [{ self: true, responseStatus: 'accepted' }, { organizer: true }] });
    await send(core, 'POST', '/api/v1/periods', cookie(), { kind: 'trip', start_date: '2026-12-28', end_date: '2026-12-29', address: HOTEL, label: 'Hamburg' });
    await patchTravel({ calendars: ['primary', 'events@group.calendar.google.com'] });
    await settle();
    expect(blocks().length).toBeGreaterThan(0);

    const tables = core.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((t) => t.name);
    const dump = JSON.stringify(tables.map((t) => core.sql.all(`SELECT * FROM ${t}`)));
    for (const secret of ['Home Street', 'Office Tower', 'Cafe Corner', 'Hotel Harbour', 'Hamburg', 'Secret meeting', 'Party', 'events@group', 'app1@group']) {
      expect(dump).not.toContain(secret);
    }
  });
});

describe('travelSummaryFor (for invitations)', () => {
  it('gives minutes from the effective home and the clashes', async () => {
    put('Work', T(23, '18:00'), T(23, '20:00'), OFFICE);
    put('Declined thing', T(23, '19:00'), T(23, '20:00'), GYM, { attendees: [{ self: true, responseStatus: 'declined' }, { organizer: true }] });
    g.maps.transitMinutes.set(`${HOME}→${CAFE}`, 32);
    probeEvent = { id: 'inv1', summary: 'Invite', location: CAFE, start: { dateTime: T(23, '19:00') }, end: { dateTime: T(23, '21:00') } };
    core.jobs.enqueue('probe.summary', {});
    await settle();
    expect(probeResult).toEqual({
      minutes: 32, mode: 'transit', fallback: false, reason: null,
      clashes: [{ summary: 'Work', start: T(23, '18:00'), end: T(23, '20:00') }],
    });

    probeEvent = { id: 'inv2', summary: 'Webinar', location: 'Online', start: { dateTime: T(26, '19:00') }, end: { dateTime: T(26, '20:00') } };
    core.jobs.enqueue('probe.summary', {});
    await settle();
    expect(probeResult).toMatchObject({ minutes: null, reason: 'online', clashes: [] });
  });
});

describe('review fixes', () => {
  it('plans the gap after an event that just ended (no past times sent to the Routes API)', async () => {
    put('Morning', T(21, '12:00'), T(21, '12:30'), OFFICE); // ended 30 minutes ago
    put('Afternoon', T(21, '14:00'), T(21, '15:00'), CAFE);
    await settle();
    expect(core.needsYou.open()).toEqual([]);
    expect(titles()).toContain('🚋 Leave for Afternoon');
  });

  it('an unanswered "Travel:" invitation does not move home', async () => {
    g.put('primary', {
      id: 'marker', summary: 'Travel: Hamburg', location: HOTEL, start: { date: '2026-12-23' }, end: { date: '2026-12-25' },
      attendees: [{ email: 'new@example.com', self: true, responseStatus: 'needsAction' }, { email: 'x@example.net', organizer: true }],
    });
    put('Cafe', T(23, '20:00'), T(23, '21:00'), CAFE);
    await settle();
    expect(blocks().find((b) => b.summary === '🚋 Leave for Cafe')!.description).toContain(`From: ${HOME}`);
  });

  it('"no travel time" names a reason code and the event start with its offset', async () => {
    put('Nowhere', T(22, '10:00'), T(22, '11:00'), 'Unknown Place 99');
    await settle();
    const item = core.needsYou.open().find((n) => n.kind === 'travel_time_not_found')!;
    expect(item.params).toMatchObject({ reason: 'geocode_failed', which: 'destination', event_start: '2026-12-22T10:00:00+01:00' });
  });

  it('lists the main account\'s calendars from a cache a job keeps', async () => {
    g.calendarLists.set(NEW_ACCOUNT.sub, [
      { id: 'new@example.com', summary: 'Me', accessRole: 'owner', primary: true },
      { id: 'family@group.calendar.google.com', summary: 'Family', accessRole: 'writer' },
    ]);
    const calls = () => g.count((r) => r.url.includes('/users/me/calendarList'));
    const before = calls();
    const first = await jsonOf(get(core, '/api/v1/connections/main/calendars', cookie()));
    expect(first).toMatchObject({ calendars: [], pending: { kind: 'refresh' } });
    expect(calls()).toBe(before); // the request itself never calls Google
    await settle();
    const second = await jsonOf(get(core, '/api/v1/connections/main/calendars', cookie()));
    expect(second.pending).toBeNull();
    expect(second.calendars).toEqual([
      { id: 'primary', name: 'Me', primary: true },
      { id: 'family@group.calendar.google.com', name: 'Family', primary: false },
    ]);
    expect(JSON.stringify(core.sql.all('SELECT * FROM travel_main_calendars'))).not.toContain('Family');
  });

  it('allows at most 8 travel calendars', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => `c${i}@group.calendar.google.com`);
    expect((await jsonOf(patchTravel({ calendars: ids }))).error.field).toBe('calendars');
    expect((await patchTravel({ calendars: ids.slice(0, 8) })).status).toBe(200);
  });
});
