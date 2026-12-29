import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import type { CalendarEvent } from '../src/google/types';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { TRAVEL_JOBS } from '../src/travel/run';
import { classifyEvent, detectTrip, notesKeyword } from '../src/travel/trip';
import { createHash } from 'node:crypto';
import { migrate } from '../src/brain/schema';
import { TRAVEL_MIGRATIONS } from '../src/travel/schema';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, send, signIn } from './flows';

const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office Tower, Berlin';
const CAFE = 'Cafe Corner, Berlin';
const SUEDKREUZ = 'Berlin Südkreuz';
const HAMBURG_HBF = 'Hamburg Hbf';
const HOTEL = 'Hotel Harbour, Hamburg';
const BER = 'BER Airport';
const FLIX = '🚆 FlixTrain Berlin Südkreuz → Hamburg Hbf';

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

function put(id: string, summary: string, start: string, end: string, location: string, extra: Partial<CalendarEvent> = {}): void {
  g.put('primary', { id, summary, start: { dateTime: start }, end: { dateTime: end }, location, ...extra });
}

function blocks(): CalendarEvent[] {
  const id = [...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')?.[0];
  if (!id) return [];
  return [...g.calendar(id).events.values()].map((e) => e.event).filter((e) => e.status !== 'cancelled')
    .sort((a, b) => ms(a.start.dateTime!) - ms(b.start.dateTime!));
}
const titles = () => blocks().map((b) => b.summary);
const block = (summary: string) => blocks().find((b) => b.summary === summary)!;

const patchTravel = (body: unknown) => send(core, 'PATCH', '/api/v1/travel', cookie(), body);
const upcoming = async () => (await jsonOf(get(core, '/api/v1/travel/upcoming', cookie()))).events as any[];

async function replan(): Promise<void> {
  core.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: 'travel:replan' });
  await settle();
}

beforeEach(async () => {
  g = new FakeGoogle();
  g.maps.place(HOME, 52.5200, 13.4050);
  g.maps.place(OFFICE, 52.5000, 13.3000);
  g.maps.place(CAFE, 52.5600, 13.4500);
  g.maps.place(SUEDKREUZ, 52.4757, 13.3655);
  g.maps.place(HAMBURG_HBF, 53.5530, 10.0069);
  g.maps.place(HOTEL, 53.5400, 9.9900);
  g.maps.place(BER, 52.3667, 13.5033);
  ({ core, clock } = await makeCore({
    fetch: g.fetch, features: [notificationsFeature, travelFeature], env: { GOOGLE_MAPS_API_KEY: 'maps-key' },
    clock: new Clock(), budgetPerTick: 15,
  }));
  g.now = clock.now;
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  expect((await patchTravel({ home_address: HOME, buffer_minutes: 5 })).status).toBe(200);
});

describe('recognising trips', () => {
  it('a leading transport emoji or an arrow between two places', () => {
    expect(detectTrip(FLIX)).toEqual({ category: 'train', arrival: 'Hamburg Hbf' });
    expect(detectTrip('✈️ BER → LIS (TP 123)')).toEqual({ category: 'plane', arrival: 'LIS' });
    expect(detectTrip('🛫 Flight to Lisbon')).toEqual({ category: 'plane', arrival: null });
    expect(detectTrip('🚌 Berlin -> Leipzig | seat 12')).toEqual({ category: 'bus', arrival: 'Leipzig' });
    expect(detectTrip('⛴️ Ferry Rostock ⇒ Gedser')).toEqual({ category: 'ferry', arrival: 'Gedser' });
    expect(detectTrip('Berlin ➔ Potsdam - Wagen 5')).toEqual({ category: 'other', arrival: 'Potsdam' });
    expect(detectTrip('Berlin ⟶ Potsdam 🚆')).toEqual({ category: 'other', arrival: 'Potsdam' });
    // Not trips
    expect(detectTrip('Dinner with Sam')).toBeNull();
    expect(detectTrip('→ Hamburg')).toBeNull();
    expect(detectTrip('Berlin →')).toBeNull();
    expect(detectTrip('Talk 🚆 trains')).toBeNull();
  });

  it('keywords in the notes: any case, with or without #, anywhere', () => {
    for (const d of ['one-way', 'ONEWAY', 'One way please', 'see you #one-way', 'no return', 'No way back.', '<b>#oneway</b>']) {
      expect(notesKeyword(d)).toBe('one_way');
    }
    for (const d of ['no travel', '#NoTravel', 'skip travel', 'pls skip-travel', 'notravel']) {
      expect(notesKeyword(d)).toBe('skip');
    }
    for (const d of ['', 'someway', 'anyone way', 'no returns policy', 'travel notes']) {
      expect(notesKeyword(d)).toBeNull();
    }
  });

  it('override → keyword → detection', () => {
    const flix = { summary: FLIX, location: SUEDKREUZ };
    expect(classifyEvent(flix)).toMatchObject({ noReturn: true, arrival: HAMBURG_HBF, skip: false, source: 'detected' });
    expect(classifyEvent({ ...flix, description: 'no travel' })).toMatchObject({ skip: true, source: 'keyword' });
    expect(classifyEvent({ ...flix, description: 'no travel' }, 'auto')).toMatchObject({ skip: true, source: 'keyword' });
    expect(classifyEvent({ ...flix, description: 'no travel' }, 'one_way')).toMatchObject({ skip: false, noReturn: true, source: 'override' });
    expect(classifyEvent({ summary: 'Party', location: CAFE, description: 'one way' }))
      .toMatchObject({ trip: null, noReturn: true, arrival: CAFE, source: 'keyword' });
    expect(classifyEvent({ summary: 'Party', location: CAFE }, 'skip')).toMatchObject({ skip: true, source: 'override' });
    expect(classifyEvent({ summary: 'Party', location: CAFE })).toEqual({ trip: null, noReturn: false, arrival: null, skip: false, source: null });
  });
});

describe('trip events end to end', () => {
  it('FlixTrain: a block to the station, a 25-minute buffer, no way home; the next event starts in Hamburg', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    put('meet', 'Meeting', T(22, '14:00'), T(22, '15:00'), HOTEL);
    await settle();
    expect(titles()).toEqual([
      `🚋 Leave for ${FLIX}`,
      `Buffer · ${FLIX}`,
      '🚋 Leave for Meeting',
      '🚋 Return home from Meeting',
    ]);
    const out = block(`🚋 Leave for ${FLIX}`);
    const buf = block(`Buffer · ${FLIX}`);
    expect(ms(out.end.dateTime!)).toBe(ms(T(22, '09:35')));
    expect(ms(buf.start.dateTime!)).toBe(ms(T(22, '09:35')));
    expect(ms(buf.end.dateTime!)).toBe(ms(T(22, '10:00')));
    expect(buf.transparency).toBe('opaque');
    expect(buf.description).toBe('Time to spare before the train: 25 min');
    expect(out.description).toContain('Arrive 25 min before the train');
    expect(out.description).not.toContain('Buffer: 5 min');
    const meet = block('🚋 Leave for Meeting');
    expect(meet.description).toContain(`From: ${HAMBURG_HBF} (after "${FLIX}")`);
    expect(ms(meet.start.dateTime!)).toBeGreaterThanOrEqual(ms(T(22, '12:00')));

    // The UI's list
    const list = await upcoming();
    const flix = list.find((e) => e.title === FLIX);
    expect(flix).toMatchObject({
      category: 'train', arrival: HAMBURG_HBF, override: 'auto', decided_by: 'detected', start: T(22, '10:00'),
      blocks: { buffer: { start: T(22, '09:35'), end: T(22, '10:00') }, return: null },
      reasons: { outbound: null, return: 'trip' },
    });
    expect(flix.blocks.outbound.end).toBe(T(22, '09:35'));
    expect(list.find((e) => e.title === 'Meeting')).toMatchObject({ category: null, reasons: { outbound: null, return: null } });

    // A second run writes nothing.
    const writes = g.count((r) => r.method !== 'GET');
    await replan();
    expect(g.count((r) => r.method !== 'GET')).toBe(writes);
  });

  it('a plane arrives 100 minutes early; buffers are a setting per kind', async () => {
    put('fly', '✈️ BER → LIS', T(22, '10:00'), T(22, '13:00'), BER);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for ✈️ BER → LIS', 'Buffer · ✈️ BER → LIS']);
    expect(ms(block('🚋 Leave for ✈️ BER → LIS').end.dateTime!)).toBe(ms(T(22, '08:20')));
    expect(block('Buffer · ✈️ BER → LIS').description).toBe('Time to spare before the flight: 100 min');

    expect((await patchTravel({ trip_buffers: { plane: 120 } })).status).toBe(200);
    await settle();
    expect(ms(block('🚋 Leave for ✈️ BER → LIS').end.dateTime!)).toBe(ms(T(22, '08:00')));
    expect(ms(block('Buffer · ✈️ BER → LIS').start.dateTime!)).toBe(ms(T(22, '08:00')));
  });

  it('with the buffer block off, the travel block simply ends the buffer before departure', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    await settle();
    expect(titles()).toHaveLength(2);
    expect((await patchTravel({ trip_buffer_block: false })).status).toBe(200);
    await settle();
    expect(titles()).toEqual([`🚋 Leave for ${FLIX}`]);
    expect(ms(block(`🚋 Leave for ${FLIX}`).end.dateTime!)).toBe(ms(T(22, '09:35')));
    expect((await upcoming())[0].blocks.buffer).toBeNull();
  });

  it('an arrow without an emoji is a trip of kind "other"', async () => {
    put('t', 'Berlin Südkreuz -> Hamburg Hbf', T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Berlin Südkreuz -> Hamburg Hbf', 'Buffer · Berlin Südkreuz -> Hamburg Hbf']);
    expect(block('Buffer · Berlin Südkreuz -> Hamburg Hbf').description).toBe('Time to spare before departure: 25 min');
    expect((await upcoming())[0].category).toBe('other');
  });

  it('a trip home: what follows starts from home as usual', async () => {
    put('back', `🚆 Hamburg Hbf → ${HOME}`, T(22, '10:00'), T(22, '12:00'), HAMBURG_HBF);
    put('cafe', 'Cafe', T(22, '18:00'), T(22, '19:00'), CAFE);
    await settle();
    expect(titles()).toContain('🚋 Leave for Cafe');
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${HOME}`);
    expect(titles()).not.toContain(`🚋 Return home from 🚆 Hamburg Hbf → ${HOME}`);
  });

  it('an arrival nobody can find: no return block, the next event is decided as usual, no extra needs-you', async () => {
    put('t', '🚆 Südkreuz → Nowhereville', T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    put('cafe', 'Cafe', T(22, '20:00'), T(22, '21:00'), CAFE);
    await settle();
    expect(titles()).toEqual([
      '🚋 Leave for 🚆 Südkreuz → Nowhereville', 'Buffer · 🚆 Südkreuz → Nowhereville', '🚋 Leave for Cafe', '🚋 Return home from Cafe',
    ]);
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${HOME}`);
    expect(core.needsYou.open().filter((n) => n.kind.startsWith('travel'))).toEqual([]);
  });

  it('"one-way" in the notes: no way home, the next event starts there', async () => {
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE, { description: 'Bring snacks. #OneWay' });
    put('cafe', 'Cafe', T(22, '20:00'), T(22, '21:00'), CAFE);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Leave for Cafe', '🚋 Return home from Cafe']);
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${OFFICE} (after "Party")`);
    expect((await upcoming())[0]).toMatchObject({ decided_by: 'keyword', reasons: { return: 'one_way' } });
  });

  it('"no travel" in the notes: no blocks at all, and removes ones already made', async () => {
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Return home from Party']);
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE, { description: 'no travel' });
    await replan();
    expect(titles()).toEqual([]);
    expect((await upcoming())[0]).toMatchObject({
      title: 'Party', blocks: { outbound: null, buffer: null, return: null },
      reasons: { outbound: 'no_travel_keyword', return: 'no_travel_keyword' },
    });
  });
});

describe('per-event overrides from the app', () => {
  it('skip, one-way and back to auto; each change queues a replan', async () => {
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE);
    put('cafe', 'Cafe', T(22, '20:00'), T(22, '21:00'), CAFE);
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Return home from Party', '🚋 Leave for Cafe', '🚋 Return home from Cafe']);
    const key = (await upcoming()).find((e) => e.title === 'Party').key as string;
    const override = (mode: unknown) => send(core, 'PUT', `/api/v1/travel/upcoming/${key}/override`, cookie(), { mode });

    const res = await jsonOf(override('skip'));
    expect(res).toMatchObject({ key, override: 'skip', pending: { kind: 'replan' } });
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Cafe', '🚋 Return home from Cafe']);
    expect((await upcoming()).find((e) => e.key === key))
      .toMatchObject({ override: 'skip', decided_by: 'override', reasons: { outbound: 'skipped_by_you' } });

    await override('one_way');
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Leave for Cafe', '🚋 Return home from Cafe']);
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${OFFICE}`);

    // Overrides win over keywords.
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE, { description: 'no travel' });
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Party', '🚋 Leave for Cafe', '🚋 Return home from Cafe']);

    await override('auto');
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Cafe', '🚋 Return home from Cafe']); // the keyword again
    expect(core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM travel_overrides')!.n).toBe(0);

    expect((await override('sometimes')).status).toBe(400);
    expect((await send(core, 'PUT', '/api/v1/travel/upcoming/nope/override', cookie(), { mode: 'skip' })).status).toBe(404);
  });

  it('forgets list entries and overrides once the event has passed', async () => {
    put('party', 'Party', T(22, '10:00'), T(22, '11:00'), OFFICE);
    await settle();
    const key = (await upcoming())[0].key as string;
    await send(core, 'PUT', `/api/v1/travel/upcoming/${key}/override`, cookie(), { mode: 'one_way' });
    await settle();
    clock.t = ms(T(22, '12:00'));
    await replan();
    expect(await upcoming()).toEqual([]);
    expect(core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM travel_upcoming')!.n).toBe(0);
    expect(core.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM travel_overrides')!.n).toBe(0);
  });
});

describe('trip settings', () => {
  it('shows defaults and validates', async () => {
    const t = await jsonOf(get(core, '/api/v1/travel', cookie()));
    expect(t.trip_buffers).toEqual({ train: 25, plane: 100, bus: 25, ferry: 25, other: 25 });
    expect(t.trip_buffer_block).toBe(true);
    expect(t.trip_emoji.plane).toContain('✈️');
    for (const body of [
      { trip_buffers: { car: 5 } }, { trip_buffers: { train: 601 } }, { trip_buffers: { bus: 1.5 } },
      { trip_buffers: [] }, { trip_buffers: null }, { trip_buffer_block: 'yes' },
    ]) {
      const res = await jsonOf(patchTravel(body));
      expect(res.error.field).toBe(Object.keys(body)[0]);
    }
    const ok = await jsonOf(patchTravel({ trip_buffers: { train: 0, ferry: 600 }, trip_buffer_block: false }));
    expect(ok.trip_buffers).toEqual({ train: 0, plane: 100, bus: 25, ferry: 600, other: 25 });
    expect(ok.trip_buffer_block).toBe(false);
  });

  it('keeps no plain titles or places in the database (the list is sealed)', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    await settle();
    expect((await upcoming()).length).toBe(1);
    const tables = core.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((x) => x.name);
    const dump = JSON.stringify(tables.map((x) => core.sql.all(`SELECT * FROM ${x}`)));
    for (const secret of ['FlixTrain', 'Südkreuz', 'Hamburg']) expect(dump).not.toContain(secret);
  });
});

describe('how long a trip\'s arrival place counts', () => {
  it('2 hours after arrival: from the arrival place; 3 days later: from home', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    put('meet', 'Meeting', T(22, '14:00'), T(22, '15:00'), HOTEL);
    put('cafe', 'Cafe', T(25, '18:00'), T(25, '19:00'), CAFE);
    await settle();
    expect(block('🚋 Leave for Meeting').description).toContain(`From: ${HAMBURG_HBF} (after "${FLIX}")`);
    // Meeting → Cafe is an ordinary gap (home in between); Cafe starts from home.
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${HOME}`);
  });

  it('a trip followed only by an event 3 days later: that event starts from home; 0 = never', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    put('cafe', 'Cafe', T(25, '18:00'), T(25, '19:00'), CAFE);
    await settle();
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${HOME}`);
    expect(titles()).not.toContain(`🚋 Return home from ${FLIX}`);

    put('meet', 'Meeting', T(22, '14:00'), T(22, '15:00'), HOTEL);
    expect((await jsonOf(patchTravel({ trip_arrival_hours: 0 }))).trip_arrival_hours).toBe(0);
    await settle();
    expect(block('🚋 Leave for Meeting').description).toContain(`From: ${HOME}`);
    expect((await patchTravel({ trip_arrival_hours: 169 })).status).toBe(400);
  });
});

describe('round trips', () => {
  const BACK = '🚆 FlixTrain Hamburg Hbf → Berlin Südkreuz';
  const J = (hhmm: string) => `2027-01-02T${hhmm}:00+01:00`;

  beforeEach(() => {
    put('out', FLIX, T(26, '10:00'), T(26, '12:00'), SUEDKREUZ);
    put('dinner', 'Dinner', T(28, '19:00'), T(28, '21:00'), HOTEL);
    put('back', BACK, T(31, '10:00'), T(31, '12:00'), HAMBURG_HBF);
    put('cafe', 'Cafe', T(31, '15:00'), T(31, '16:00'), CAFE);
    g.put('primary', { id: 'office', summary: 'Office', start: { dateTime: J('10:00') }, end: { dateTime: J('11:00') }, location: OFFICE });
  });
  const confirm = (place = HAMBURG_HBF) => g.put('primary', {
    id: 'marker', summary: 'Travel: Hamburg', location: place, start: { date: '2026-12-26' }, end: { date: '2027-01-01' },
  });
  const asks = () => core.needsYou.open().filter((n) => n.kind === 'trip_away_unconfirmed');

  it('being away in between is only suggested; the trip back still needs no block', async () => {
    await settle();
    expect(block('🚋 Leave for Dinner').description).toContain(`From: ${HOME}`);
    expect(titles()).not.toContain(`🚋 Leave for ${BACK}`);
    expect(asks()).toHaveLength(1);
    expect(asks()[0]!.params).toMatchObject({ event_start: T(26, '10:00'), event_back: T(31, '10:00') });
    // Dismissed stays dismissed.
    core.needsYou.resolve(asks()[0]!.id);
    await replan();
    expect(asks()).toHaveLength(0);
  });

  it('confirming it with a "Travel:" event clears the question; deleting that asks again', async () => {
    await settle();
    confirm();
    await replan();
    expect(asks()).toHaveLength(0);
    expect(block('🚋 Leave for Dinner').description).toContain(`From: ${HAMBURG_HBF}`);
    g.put('primary', { id: 'marker', summary: 'Travel: Hamburg', status: 'cancelled', start: { date: '2026-12-26' }, end: { date: '2027-01-01' } });
    await replan();
    expect(asks()).toHaveLength(1);
  });

  it('a Buffer event changed or deleted in Google Calendar is how early to be for that trip', async () => {
    confirm();
    await settle();
    const cal = [...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')![0];
    const buf = block(`Buffer · ${FLIX}`);
    g.put(cal, { ...buf, start: { dateTime: new Date(ms(T(26, '09:00'))).toISOString() } });
    await replan();
    expect(ms(block(`Buffer · ${FLIX}`).start.dateTime!)).toBe(ms(T(26, '09:00')));
    expect(ms(block(`🚋 Leave for ${FLIX}`).end.dateTime!)).toBe(ms(T(26, '09:00')));
    // It stays when the usual time for trains changes.
    await patchTravel({ trip_buffers: { train: 15 } });
    await replan();
    expect(ms(block(`Buffer · ${FLIX}`).start.dateTime!)).toBe(ms(T(26, '09:00')));
    expect(ms(block(`Buffer · ${BACK}`).start.dateTime!)).toBe(ms(T(31, '09:45')));
    g.put(cal, { ...block(`Buffer · ${BACK}`), status: 'cancelled' });
    await replan();
    expect(titles()).not.toContain(`Buffer · ${BACK}`);
  });

  it('the trip back gets only its buffer; the days between are away at the confirmed place', async () => {
    confirm();
    await settle();
    expect(titles()).toEqual([
      `🚋 Leave for ${FLIX}`, `Buffer · ${FLIX}`,
      '🚋 Leave for Dinner', '🚋 Return home from Dinner',
      `Buffer · ${BACK}`,
      '🚋 Leave for Cafe', '🚋 Return home from Cafe',
      '🚋 Leave for Office', '🚋 Return home from Office',
    ]);
    expect(block('🚋 Leave for Dinner').description).toContain(`From: ${HAMBURG_HBF}`);
    expect(block('🚋 Return home from Dinner').location).toBe(HAMBURG_HBF);
    // After the trip back: from where it arrives within 12 hours, from home after that.
    expect(block('🚋 Leave for Cafe').description).toContain(`From: ${SUEDKREUZ} (after "${BACK}")`);
    expect(block('🚋 Leave for Office').description).toContain(`From: ${HOME}`);
    expect((await upcoming()).find((e) => e.title === BACK))
      .toMatchObject({ blocks: { outbound: null, return: null }, reasons: { outbound: 'round_trip', return: 'trip' } });
  });

  it('still knows while you are away (the trip out is days in the past), also on the day-of re-check', async () => {
    await settle();
    clock.t = ms(T(29, '08:00'));
    await replan();
    expect(titles()).toContain(`Buffer · ${BACK}`);
    expect(titles()).not.toContain(`🚋 Leave for ${BACK}`);
    clock.t = ms(T(31, '07:00'));
    await settle(); // the 180-minute re-check
    expect(titles()).not.toContain(`🚋 Leave for ${BACK}`);
  });

  it('trip_pair_days 0 = never; the trip back then needs a block like any trip', async () => {
    expect((await patchTravel({ trip_pair_days: 0 })).status).toBe(200);
    await settle();
    expect(titles()).toContain(`🚋 Leave for ${BACK}`);
    expect((await patchTravel({ trip_pair_days: 61 })).status).toBe(400);
  });
});

describe('one trip’s own buffer', () => {
  const buffers = () => core.sql.all<{ minutes: number; end_ms: number }>('SELECT minutes, end_ms FROM travel_trip_buffers');
  const travelCal = () => g.calendar([...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')![0]);
  it('moving the trip together with its Buffer event keeps the buffer', async () => {
    put('flix', FLIX, T(26, '10:00'), T(26, '12:00'), SUEDKREUZ);
    await settle();
    const b = block(`Buffer · ${FLIX}`);
    travelCal().events.get(b.id)!.event = { ...b, start: { dateTime: T(26, '08:35') }, end: { dateTime: T(26, '09:00') } };
    put('flix', FLIX, T(26, '09:00'), T(26, '11:00'), SUEDKREUZ);
    await replan();
    expect(buffers()).toEqual([]);
  });
  it('follows the trip when it moves later, so it isn’t forgotten before the trip', async () => {
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    await settle();
    const b = block(`Buffer · ${FLIX}`);
    travelCal().events.get(b.id)!.event = { ...b, start: { dateTime: T(22, '09:00') } };
    await replan();
    put('flix', FLIX, T(28, '10:00'), T(28, '12:00'), SUEDKREUZ);
    await replan();
    expect(buffers()).toEqual([{ minutes: 60, end_ms: ms(T(28, '12:00')) }]);
  });
});

describe('not a round trip', () => {
  it('the trip home of an earlier journey and the next trip out do not pair', async () => {
    put('home', '🚆 Hamburg Hbf → Berlin Südkreuz', T(22, '10:00'), T(22, '12:00'), HAMBURG_HBF);
    put('away', FLIX, T(24, '10:00'), T(24, '12:00'), SUEDKREUZ);
    await settle();
    expect(titles()).toContain(`🚋 Leave for ${FLIX}`);
    expect(titles()).toContain('🚋 Leave for 🚆 Hamburg Hbf → Berlin Südkreuz');
  });
});

describe('upgrading a live database', () => {
  it('deployed migrations are never edited (the live DB does not rerun them)', () => {
    const deployed: Record<string, string> = {
      'travel/0001': 'eeffc8477c6a66021948410e5f3f093ef153e68046695a7f372cdcdbc181f757',
      'travel/0002': '341c7f83a020ac8c2fa07424e54b0c726dcf0d4b6eec28b2a71dcd6d40d1e5c3',
      'travel/0003': '2d8bcd93626f21113830d651050553d3a1554fee7c7d390a6a32be4d5d1d18cc',
      'travel/0004': '1fc3cfe821e1f82fe4558d4f5461c38d5f3b856e35d1342f9853fb80525f19fa',
      'travel/0005': '7c0b745853e6167f709192a8559eef1ccfbf8c857d287645d5253c1410380bba',
    };
    for (const m of TRAVEL_MIGRATIONS) {
      if (deployed[m.id]) expect(createHash('sha256').update(m.sql).digest('hex'), m.id).toBe(deployed[m.id]);
    }
  });

  it('a database at travel/0003 (build 7e734bf) gains trip_pair_days and replans without crashing', async () => {
    core.sql.run('ALTER TABLE travel_settings DROP COLUMN trip_pair_days');
    core.sql.run(`DELETE FROM schema_migrations WHERE id = 'travel/0004'`);
    migrate(core.sql, TRAVEL_MIGRATIONS);
    put('flix', FLIX, T(22, '10:00'), T(22, '12:00'), SUEDKREUZ);
    await replan();
    expect(titles()).toEqual([`🚋 Leave for ${FLIX}`, `Buffer · ${FLIX}`]);
    expect(core.sql.all(`SELECT * FROM jobs WHERE status = 'dead'`)).toEqual([]);
    expect((await jsonOf(get(core, '/api/v1/travel', cookie()))).trip_pair_days).toBe(21);
  });
});
