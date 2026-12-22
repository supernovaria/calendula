import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import type { CalendarEvent } from '../src/google/types';
import { migrate } from '../src/brain/schema';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { eligibility } from '../src/travel/eligibility';
import { pickFastest } from '../src/travel/maps';
import { TRAVEL_JOBS } from '../src/travel/run';
import { TRAVEL_MIGRATIONS } from '../src/travel/schema';
import { formatTravelLine, type TravelSummary } from '../src/travel/summary';
import { classifyEvent } from '../src/travel/trip';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, send, signIn } from './flows';

const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office Tower, Berlin';
const SHOP = 'Corner Shop, Berlin'; // ~450 m from home
const PARK = 'Park Cafe, Berlin'; // ~1.5 km from home: walking can compete
const HOTEL = 'Hotel Harbour, Hamburg';

// Now: Mon 2026-12-21 12:00 UTC. Events are on Tue 22 and later (Berlin, +01:00).
const T = (day: number, hhmm: string) => `2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+01:00`;
const ms = (iso: string) => Date.parse(iso);

let g: FakeGoogle;
let core: BrainCore;
let session: string;
let clock: Clock;
const cookie = () => `__Host-ch_session=${session}`;

async function settle(max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > clock.t) return;
    await core.alarm();
  }
  throw new Error('queue did not settle');
}

function put(id: string, start: string, end: string, location: string, extra: Partial<CalendarEvent> = {}): void {
  g.put('primary', { id, summary: id, start: { dateTime: start }, end: { dateTime: end }, location, ...extra });
}

const travelCalId = () => [...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')?.[0];
/** Every event in the travel calendar, deleted ones included. */
function allInTravelCal(): CalendarEvent[] {
  const id = travelCalId();
  return id ? [...g.calendar(id).events.values()].map((e) => e.event) : [];
}
const blocks = () => allInTravelCal().filter((e) => e.status !== 'cancelled').sort((a, b) => ms(a.start.dateTime!) - ms(b.start.dateTime!));
const titles = () => blocks().map((b) => b.summary);
const patchTravel = (body: unknown) => send(core, 'PATCH', '/api/v1/travel', cookie(), body);
const travel = async () => jsonOf(get(core, '/api/v1/travel', cookie()));
const upcoming = async () => (await jsonOf(get(core, '/api/v1/travel/upcoming', cookie()))).events as any[];
const routeModes = () => g.maps.calls.filter((c) => c.api === 'routes').map((c) => c.body!.travelMode as string);

async function replan(): Promise<void> {
  core.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: 'travel:replan' });
  await settle();
}

/** Same minutes both ways, per mode. */
function times(to: string, t: { transit?: number | null; drive?: number | null; bike?: number | null; walk?: number | null }): void {
  for (const pair of [`${HOME}→${to}`, `${to}→${HOME}`]) {
    if (t.transit !== undefined) g.maps.transitMinutes.set(pair, t.transit);
    if (t.drive !== undefined) g.maps.driveMinutes.set(pair, t.drive);
    if (t.bike !== undefined) g.maps.bikeMinutes.set(pair, t.bike);
    if (t.walk !== undefined) g.maps.walkMinutes.set(pair, t.walk);
  }
}

beforeEach(async () => {
  g = new FakeGoogle();
  g.maps.place(HOME, 52.5200, 13.4050);
  g.maps.place(OFFICE, 52.5000, 13.3000);
  g.maps.place(SHOP, 52.5240, 13.4050);
  g.maps.place(PARK, 52.5335, 13.4050);
  g.maps.place(HOTEL, 53.5400, 9.9900);
  ({ core, clock } = await makeCore({
    fetch: g.fetch, features: [notificationsFeature, travelFeature], env: { GOOGLE_MAPS_API_KEY: 'maps-key' },
    clock: new Clock(), budgetPerTick: 15,
  }));
  g.now = clock.now;
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  expect((await patchTravel({ home_address: HOME, buffer_minutes: 5 })).status).toBe(200);
});

describe('pickFastest', () => {
  it('takes the quickest mode that found a route', () => {
    expect(pickFastest({ transit: 1200, drive: 900, bicycle: 1000, walk: 2400 }, 600)).toEqual({ mode: 'drive', seconds: 900 });
    expect(pickFastest({ transit: null, drive: 900, bicycle: null, walk: null }, 600)).toEqual({ mode: 'drive', seconds: 900 });
    expect(pickFastest({ transit: null, drive: null }, 600)).toBeNull();
    expect(pickFastest({}, 600)).toBeNull();
  });

  it('prefers walking when it is at most the slack slower', () => {
    expect(pickFastest({ transit: 1200, drive: 900, bicycle: 1000, walk: 1500 }, 600)).toEqual({ mode: 'walk', seconds: 1500 });
    expect(pickFastest({ transit: 1200, drive: 900, bicycle: 1000, walk: 1501 }, 600)).toEqual({ mode: 'drive', seconds: 900 });
    expect(pickFastest({ transit: 1200, drive: 900, walk: 900 }, 0)).toEqual({ mode: 'walk', seconds: 900 });
    expect(pickFastest({ transit: 1200, drive: 900, walk: 901 }, 0)).toEqual({ mode: 'drive', seconds: 900 });
    expect(pickFastest({ walk: 3000, drive: null }, 600)).toEqual({ mode: 'walk', seconds: 3000 });
  });
});

describe('settings', () => {
  it('defaults to transit with a 10-minute walking slack, and says which emoji goes with which mode', async () => {
    const t = await travel();
    expect(t.travel_mode).toBe('transit');
    expect(t.walk_slack_minutes).toBe(10);
    expect(t.mode_emoji).toEqual({ transit: '🚋', drive: '🚕', bicycle: '🚲', walk: '🚶' });
  });

  it('takes the five modes and a slack of 0–60 whole minutes; anything else is 400 for that field', async () => {
    for (const mode of ['drive', 'bicycle', 'walk', 'fastest', 'transit']) {
      const res = await patchTravel({ travel_mode: mode });
      expect(res.status).toBe(200);
      expect((await jsonOf(res)).travel_mode).toBe(mode);
    }
    for (const bad of ['car', 'TRANSIT', 'two_wheeler', '', null, 3, ['walk'], {}]) {
      const res = await patchTravel({ travel_mode: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await jsonOf(res)).error.field).toBe('travel_mode');
    }
    for (const ok of [0, 25, 60]) expect((await patchTravel({ walk_slack_minutes: ok })).status).toBe(200);
    for (const bad of [-1, 61, 2.5, '10', null, true, 1e309]) {
      const res = await patchTravel({ walk_slack_minutes: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect((await jsonOf(res)).error.field).toBe('walk_slack_minutes');
    }
    expect((await travel()).walk_slack_minutes).toBe(60);
  });

  it('changing the mode bumps rev and queues a replan', async () => {
    const before = core.sql.one<{ rev: number }>('SELECT rev FROM travel_settings')!.rev;
    await patchTravel({ travel_mode: 'walk' });
    expect(core.sql.one<{ rev: number }>('SELECT rev FROM travel_settings')!.rev).toBe(before + 1);
    expect(core.sql.one(`SELECT 1 AS x FROM jobs WHERE dedupe_key = 'travel:replan' AND status = 'queued'`)).toBeTruthy();
  });

  it('a value the engine does not know (written by hand or a bad migration) is read as the default', async () => {
    core.sql.run(`UPDATE travel_settings SET travel_mode = 'hovercraft', walk_slack_minutes = 'lots'`);
    const t = await travel();
    expect(t.travel_mode).toBe('transit');
    expect(t.walk_slack_minutes).toBe(10);
    core.sql.run('UPDATE travel_settings SET walk_slack_minutes = 999');
    expect((await travel()).walk_slack_minutes).toBe(60);
  });
});

describe('upgrading a live database', () => {
  it('a database at travel/0004 gains travel_mode (transit) and walk_slack_minutes (10), bumps rev, and replans', async () => {
    core.sql.run('ALTER TABLE travel_settings DROP COLUMN travel_mode');
    core.sql.run('ALTER TABLE travel_settings DROP COLUMN walk_slack_minutes');
    core.sql.run(`DELETE FROM schema_migrations WHERE id = 'travel/0005'`);
    const rev = core.sql.one<{ rev: number }>('SELECT rev FROM travel_settings')!.rev;
    migrate(core.sql, TRAVEL_MIGRATIONS);
    expect(core.sql.one('SELECT travel_mode, walk_slack_minutes FROM travel_settings')).toEqual({ travel_mode: 'transit', walk_slack_minutes: 10 });
    expect(core.sql.one<{ rev: number }>('SELECT rev FROM travel_settings')!.rev).toBe(rev + 1);
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Standup', '🚋 Return home from Standup']);
    expect(core.sql.all(`SELECT * FROM jobs WHERE status = 'dead'`)).toEqual([]);
  });
});

describe('fixed modes', () => {
  it('each mode asks Google for that mode only and puts its emoji first in the title', async () => {
    times(OFFICE, { transit: 30, drive: 20, bike: 25, walk: 90 });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    const cases = [
      ['transit', '🚋', 'TRANSIT', 30, 'transit'],
      ['drive', '🚕', 'DRIVE', 20, 'driving'],
      ['bicycle', '🚲', 'BICYCLE', 25, 'cycling'],
      ['walk', '🚶', 'WALK', 90, 'walking'],
    ] as const;
    for (const [mode, emoji, api, minutes, word] of cases) {
      g.maps.calls.length = 0;
      expect((await patchTravel({ travel_mode: mode })).status).toBe(200);
      await settle();
      expect(titles()).toEqual([`${emoji} Leave for Standup`, `${emoji} Return home from Standup`]);
      expect(new Set(routeModes())).toEqual(new Set([api]));
      const out = blocks()[0]!;
      expect(out.description).toContain(`Travel time: ${minutes} min (${word})`);
      expect(ms(T(22, '10:00')) - ms(out.start.dateTime!)).toBe((minutes + 5) * 60_000);
      const ev = (await upcoming())[0];
      expect(ev.mode).toBe(mode);
      expect(ev.modes).toEqual({ outbound: mode, return: mode });
    }
  });

  it('cycling and walking: no time and no routing preference in the request, and Google\'s beta warning in the block', async () => {
    await patchTravel({ travel_mode: 'bicycle' });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const bike = g.maps.calls.filter((c) => c.api === 'routes' && c.body!.travelMode === 'BICYCLE');
    expect(bike.length).toBeGreaterThan(0);
    for (const c of bike) {
      expect(c.body!.routingPreference).toBeUndefined();
      expect(c.body!.arrivalTime).toBeUndefined();
      expect(c.body!.departureTime).toBeUndefined();
    }
    expect(blocks()[0]!.description).toContain('Cycling directions are in beta');
    await patchTravel({ travel_mode: 'walk' });
    await settle();
    expect(blocks()[0]!.description).toContain('Walking directions are in beta');
  });

  it('a mode Google cannot route falls back to a driving estimate ×1.33, as transit always did', async () => {
    g.maps.refuse.add('BICYCLE'); // Google answers 400 for some rides instead of "no route"
    times(OFFICE, { drive: 30 });
    await patchTravel({ travel_mode: 'bicycle' });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual(['🚕 FALLBACK: Travel to Standup', '🚕 FALLBACK: Return home from Standup']);
    expect(blocks()[0]!.description).toContain('No cycling route found');
    expect((await upcoming())[0].mode).toBe('drive');

    await patchTravel({ travel_mode: 'walk' });
    times(OFFICE, { walk: null });
    await settle();
    expect(titles()).toEqual(['🚕 FALLBACK: Travel to Standup', '🚕 FALLBACK: Return home from Standup']);
    expect(blocks()[0]!.description).toContain('No walking route found');
  });

  it('a bad Maps key is an error, never a cached "no route" that outlives the fix', async () => {
    times(OFFICE, { bicycle: 20, drive: 15 });
    g.maps.badKey = true;
    await patchTravel({ travel_mode: 'bicycle' });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual([]);
    g.maps.badKey = false;
    await patchTravel({ walk_slack_minutes: 11 }); // any change re-plans
    await settle();
    expect(titles()).toEqual(['🚲 Leave for Standup', '🚲 Return home from Standup']);
  });

  it('driving that finds nothing is no route (as before)', async () => {
    await patchTravel({ travel_mode: 'drive' });
    times(OFFICE, { drive: null });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual([]);
    expect((await upcoming())[0]).toMatchObject({ mode: null, reasons: { outbound: 'no_route' } });
  });
});

describe('fastest', () => {
  beforeEach(async () => {
    expect((await patchTravel({ travel_mode: 'fastest' })).status).toBe(200);
  });

  it('walks when walking is at most the slack slower than the fastest', async () => {
    times(PARK, { transit: 20, drive: 15, bike: 18, walk: 24 });
    put('Standup', T(22, '10:00'), T(22, '11:00'), PARK);
    await settle();
    expect(new Set(routeModes())).toEqual(new Set(['TRANSIT', 'DRIVE', 'BICYCLE', 'WALK']));
    expect(titles()).toEqual(['🚶 Leave for Standup', '🚶 Return home from Standup']);
    expect(blocks()[0]!.description).toContain('Travel time: 24 min (walking)');
    expect((await upcoming())[0]).toMatchObject({ mode: 'walk', modes: { outbound: 'walk', return: 'walk' } });
  });

  it('otherwise takes the fastest, with its emoji', async () => {
    times(PARK, { transit: 20, drive: 15, bike: 18, walk: 24 });
    await patchTravel({ walk_slack_minutes: 5 });
    put('Standup', T(22, '10:00'), T(22, '11:00'), PARK);
    await settle();
    expect(titles()).toEqual(['🚕 Leave for Standup', '🚕 Return home from Standup']);
    expect(blocks()[0]!.description).toContain('Travel time: 15 min (driving)');
    expect((await upcoming())[0].mode).toBe('drive');

    times(PARK, { drive: 25 });
    core.sql.run('DELETE FROM travel_geo_cache');
    await replan();
    expect(titles()).toEqual(['🚲 Leave for Standup', '🚲 Return home from Standup']);
  });

  it('each leg picks on its own', async () => {
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, 12);
    g.maps.driveMinutes.set(`${HOME}→${OFFICE}`, 30);
    g.maps.bikeMinutes.set(`${HOME}→${OFFICE}`, 30);
    g.maps.walkMinutes.set(`${HOME}→${OFFICE}`, 60);
    g.maps.transitMinutes.set(`${OFFICE}→${HOME}`, 40);
    g.maps.driveMinutes.set(`${OFFICE}→${HOME}`, 30);
    g.maps.bikeMinutes.set(`${OFFICE}→${HOME}`, 20);
    g.maps.walkMinutes.set(`${OFFICE}→${HOME}`, 60);
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Standup', '🚲 Return home from Standup']);
    expect((await upcoming())[0]).toMatchObject({ mode: 'transit', modes: { outbound: 'transit', return: 'bicycle' } });
  });

  it('leaves out a mode Google cannot route', async () => {
    g.maps.refuse.add('BICYCLE');
    times(OFFICE, { transit: null, drive: 25, walk: null });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual(['🚕 Leave for Standup', '🚕 Return home from Standup']);
    expect(blocks()[0]!.description).not.toContain('FALLBACK');
  });

  it('no mode finds a route: no route, as before', async () => {
    g.maps.refuse.add('BICYCLE');
    times(PARK, { transit: null, drive: null, walk: null });
    put('Standup', T(22, '10:00'), T(22, '11:00'), PARK);
    await settle();
    expect(titles()).toEqual([]);
    expect((await upcoming())[0]).toMatchObject({ mode: null, reasons: { outbound: 'no_route' } });
  });

  it('a short walk within the slack is asked first and wins: one lookup per leg instead of four', async () => {
    put('Milk', T(22, '10:00'), T(22, '10:30'), SHOP); // ~450 m, the fake says 6 min on foot
    await settle();
    expect(titles()).toEqual(['🚶 Leave for Milk', '🚶 Return home from Milk']);
    expect(routeModes()).toEqual(['WALK', 'WALK']);
  });

  it('a long journey skips the lookups that cannot win (no walking or cycling to Hamburg)', async () => {
    times(HOTEL, { transit: 200, drive: 180 });
    put('Conference', T(22, '18:00'), T(22, '19:00'), HOTEL);
    await settle();
    expect(new Set(routeModes())).toEqual(new Set(['DRIVE', 'TRANSIT']));
  });

  it('cached times are reused: a second replan with nothing changed asks Google nothing', async () => {
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const n = g.maps.count('routes');
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(8);
    await replan();
    expect(g.maps.count('routes')).toBe(n);
  });
});

describe('Calendula\'s own blocks', () => {
  it('a block title starting with 🚋 (also a train emoji) would read as a trip, so blocks are recognised by their hidden marker first', () => {
    const block: CalendarEvent = {
      id: 'b', summary: '🚋 Leave for Standup', location: OFFICE,
      start: { dateTime: T(22, '09:00') }, end: { dateTime: T(22, '10:00') },
      extendedProperties: { private: { ch_feature: 'travel', ch_ref: 'x|out' } },
    };
    expect(classifyEvent(block).trip).not.toBeNull(); // why the marker check must come first
    for (const e of ['🚋', '🚕', '🚲', '🚶']) {
      expect(eligibility({ ...block, summary: `${e} Return home from X` }, 'marked')).toMatchObject({ ok: false, reason: 'own_block' });
      expect(eligibility({ ...block, summary: `${e} Maybe · Leave for X` }, 'marked')).toMatchObject({ ok: false, reason: 'own_block' });
    }
  });

  it('reading the travel calendar back (picked as a source) makes no blocks for blocks and no trips, in every mode', async () => {
    times(OFFICE, { transit: 30, drive: 20, bike: 25, walk: 90 });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect((await patchTravel({ calendars: ['primary', travelCalId()!] })).status).toBe(200);
    for (const mode of ['transit', 'drive', 'bicycle', 'walk', 'fastest']) {
      await patchTravel({ travel_mode: mode });
      await settle();
      expect(blocks()).toHaveLength(2);
      const list = await upcoming();
      expect(list.map((e) => e.title)).toEqual(['Standup']);
      expect(list[0].category).toBeNull();
    }
  });

  it('switching modes retitles the same events in place: same IDs, no duplicates', async () => {
    times(OFFICE, { transit: 30, drive: 20, bike: 25, walk: 90 });
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const ids = allInTravelCal().map((e) => e.id).sort();
    expect(ids).toHaveLength(2);
    for (const [mode, emoji] of [['walk', '🚶'], ['bicycle', '🚲'], ['drive', '🚕'], ['transit', '🚋']] as const) {
      await patchTravel({ travel_mode: mode });
      await settle();
      expect(titles()).toEqual([`${emoji} Leave for Standup`, `${emoji} Return home from Standup`]);
      expect(allInTravelCal().map((e) => e.id).sort()).toEqual(ids);
      expect(allInTravelCal().every((e) => e.status !== 'cancelled')).toBe(true);
    }
    expect(allInTravelCal()).toHaveLength(2);
  });

  it('blocks written before travel modes (no emoji) are retitled in place on the first replan', async () => {
    put('Standup', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    // Make them look like the old build's blocks: old titles, and fingerprints that no longer match.
    const calId = travelCalId()!;
    for (const e of allInTravelCal()) g.calendar(calId).events.get(e.id)!.event.summary = e.summary!.replace(/^🚋 /, '');
    core.sql.run(`UPDATE travel_blocks SET out_fp = 'old', ret_fp = 'old'`);
    expect(titles()).toEqual(['Leave for Standup', 'Return home from Standup']);
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Standup', '🚋 Return home from Standup']);
    expect(allInTravelCal()).toHaveLength(2);
  });
});

describe('the travel line in invitations', () => {
  const sum = (s: Partial<TravelSummary>): TravelSummary => ({ minutes: 20, mode: 'transit', fallback: false, reason: null, clashes: [], ...s });
  it('names the mode', () => {
    expect(formatTravelLine(sum({}))).toBe('≈ 20 min by transit from home');
    expect(formatTravelLine(sum({ mode: 'drive' }))).toBe('≈ 20 min by car from home');
    expect(formatTravelLine(sum({ mode: 'bicycle' }))).toBe('≈ 20 min by bike from home');
    expect(formatTravelLine(sum({ mode: 'walk' }))).toBe('≈ 20 min on foot from home');
    expect(formatTravelLine(sum({ mode: 'drive', fallback: true, wanted: 'bicycle' }))).toBe('≈ 20 min by bike (estimated from driving) from home');
    expect(formatTravelLine(sum({ mode: 'drive', fallback: true }))).toBe('≈ 20 min by transit (estimated from driving) from home');
  });
});
