import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import type { CalendarEvent } from '../src/google/types';
import { migrate } from '../src/brain/schema';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { TRAVEL_JOBS } from '../src/travel/run';
import { TRAVEL_MIGRATIONS } from '../src/travel/schema';
import { cleanKeywords, isWorkEvent, readCalendars, titleStartsWith } from '../src/travel/work';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, send, signIn } from './flows';

const HOME = 'Musterstraße 1, Berlin';
const WORK = 'Beispielweg 7, Berlin'; // ~7 km from home: ~32 min each way
const CAFE = 'Café Muster, Berlin';
const ROOM = 'Raum 3.14 (Konferenz)'; // a meeting room's name: no map finds it
const WORK_CAL = 'work-cal@group.calendar.google.com';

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

function put(id: string, start: string, end: string, location: string | undefined, extra: Partial<CalendarEvent> & { cal?: string } = {}): void {
  const { cal = 'primary', ...rest } = extra;
  g.put(cal, { id, summary: id, start: { dateTime: start }, end: { dateTime: end }, ...(location ? { location } : {}), ...rest });
}

const travelCalId = () => [...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')?.[0];
const blocks = () => {
  const id = travelCalId();
  return (id ? [...g.calendar(id).events.values()].map((e) => e.event) : [])
    .filter((e) => e.status !== 'cancelled').sort((a, b) => ms(a.start.dateTime!) - ms(b.start.dateTime!));
};
const titles = () => blocks().map((b) => b.summary);
const patchTravel = (body: unknown) => send(core, 'PATCH', '/api/v1/travel', cookie(), body);
const travel = async () => jsonOf(get(core, '/api/v1/travel', cookie()));
const upcoming = async () => (await jsonOf(get(core, '/api/v1/travel/upcoming', cookie()))).events as any[];
const rev = () => core.sql.one<{ rev: number }>('SELECT rev FROM travel_settings')!.rev;

async function replan(): Promise<void> {
  core.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: 'travel:replan' });
  await settle();
}

beforeEach(async () => {
  g = new FakeGoogle();
  g.maps.place(HOME, 52.5200, 13.4050);
  g.maps.place(WORK, 52.5000, 13.3000);
  g.maps.place(CAFE, 52.5300, 13.3500);
  ({ core, clock } = await makeCore({
    fetch: g.fetch, features: [notificationsFeature, travelFeature], env: { GOOGLE_MAPS_API_KEY: 'maps-key' },
    clock: new Clock(), budgetPerTick: 15,
  }));
  g.now = clock.now;
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  expect((await patchTravel({ home_address: HOME, buffer_minutes: 5 })).status).toBe(200);
});

describe('which events are work', () => {
  const rules = { work_calendars: [WORK_CAL], work_keywords: ['Work', '💼', 'Büro'] };

  it('by calendar, or by a keyword at the start of the title (any case, emoji and spaces skipped)', () => {
    expect(isWorkEvent({ calendarId: WORK_CAL, summary: 'Lunch' }, rules)).toBe(true);
    expect(isWorkEvent({ calendarId: 'primary', summary: 'work: planning' }, rules)).toBe(true);
    expect(isWorkEvent({ calendarId: 'primary', summary: '  🗓️ Work planning' }, rules)).toBe(true);
    expect(isWorkEvent({ calendarId: 'primary', summary: '💼 Planning' }, rules)).toBe(true);
    expect(isWorkEvent({ calendarId: 'primary', summary: '💼️Planning' }, rules)).toBe(true); // with a variation selector
    expect(isWorkEvent({ calendarId: 'primary', summary: 'BÜRO-Tag' }, rules)).toBe(true);
    expect(isWorkEvent({ calendarId: 'primary', summary: 'Dinner after work' }, rules)).toBe(false);
    expect(isWorkEvent({ calendarId: 'primary', summary: 'Workshop: pottery' }, rules)).toBe(false);
    expect(isWorkEvent({ calendarId: 'primary', summary: null }, rules)).toBe(false);
    expect(isWorkEvent({ calendarId: 'primary', summary: 'Work' }, { work_calendars: [], work_keywords: [] })).toBe(false);
  });

  it('a keyword ending in a symbol needs no word boundary', () => {
    expect(titleStartsWith('[W] standup', '[W]')).toBe(true);
    expect(titleStartsWith('[W]standup', '[W]')).toBe(true);
  });

  it('keywords are stored trimmed, without empty ones or duplicates; too long or too many is refused', () => {
    expect(cleanKeywords([' Work ', 'work', '', '💼', '💼️'])).toEqual(['Work', '💼']);
    expect(cleanKeywords(['x'.repeat(41)])).toBeNull();
    expect(cleanKeywords(Array.from({ length: 21 }, (_, i) => `k${i}`))).toBeNull();
  });

  it('travel reads the work calendars too, each calendar once', () => {
    expect(readCalendars({ calendars: ['primary', WORK_CAL], work_calendars: [WORK_CAL, 'other'] })).toEqual(['primary', WORK_CAL, 'other']);
  });
});

describe('settings', () => {
  it('off by default: no work address, calendars or keywords; stay up to 120 min', async () => {
    const t = await travel();
    expect(t).toMatchObject({ work_address: null, work_calendars: [], work_keywords: [], stay_gap_minutes: 120 });
  });

  it('takes valid values, bumps rev and queues a replan; anything else is 400 for that field', async () => {
    const before = rev();
    const res = await patchTravel({ work_address: `  ${WORK} `, work_calendars: [WORK_CAL, WORK_CAL], work_keywords: [' Work', '💼'], stay_gap_minutes: 90 });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ work_address: WORK, work_calendars: [WORK_CAL], work_keywords: ['Work', '💼'], stay_gap_minutes: 90 });
    expect(rev()).toBe(before + 1);
    expect(core.sql.one(`SELECT 1 AS x FROM jobs WHERE dedupe_key = 'travel:replan' AND status = 'queued'`)).toBeTruthy();

    const bad: Array<[string, unknown]> = [
      ['work_address', 3], ['work_address', 'x'.repeat(301)], ['work_address', ['a']],
      ['work_calendars', 'primary'], ['work_calendars', [''], ], ['work_calendars', [1]],
      ['work_keywords', 'Work'], ['work_keywords', [1]], ['work_keywords', ['x'.repeat(41)]], ['work_keywords', Array.from({ length: 21 }, (_, i) => `k${i}`)],
      ['stay_gap_minutes', -1], ['stay_gap_minutes', 481], ['stay_gap_minutes', 1.5], ['stay_gap_minutes', '60'], ['stay_gap_minutes', null],
    ];
    for (const [field, value] of bad) {
      const r = await patchTravel({ [field]: value });
      expect(r.status, `${field} ${JSON.stringify(value)}`).toBe(400);
      expect((await jsonOf(r)).error.field).toBe(field);
    }
    for (const ok of [0, 480]) expect((await patchTravel({ stay_gap_minutes: ok })).status).toBe(200);
  });

  it('the travel and work calendars together are at most 8: each one is read on every run', async () => {
    await patchTravel({ calendars: ['primary', 'a', 'b', 'c', 'd', 'e'] });
    expect((await patchTravel({ work_calendars: ['primary', 'f', 'g'] })).status).toBe(200); // primary counts once
    const r = await patchTravel({ work_calendars: ['f', 'g', 'h'] });
    expect(r.status).toBe(400);
    expect((await jsonOf(r)).error.field).toBe('work_calendars');
    const r2 = await patchTravel({ calendars: ['primary', 'a', 'b', 'c', 'd', 'e', 'x'] });
    expect((await jsonOf(r2)).error.field).toBe('calendars');
  });

  it('an empty work address or null clears it; empty lists clear the calendars and keywords', async () => {
    await patchTravel({ work_address: WORK, work_calendars: [WORK_CAL], work_keywords: ['Work'] });
    expect(await jsonOf(await patchTravel({ work_address: '  ', work_calendars: [], work_keywords: [] })))
      .toMatchObject({ work_address: null, work_calendars: [], work_keywords: [] });
    await patchTravel({ work_address: WORK });
    expect((await jsonOf(await patchTravel({ work_address: null }))).work_address).toBeNull();
    expect(core.sql.one('SELECT work_sealed, work_calendars_sealed, work_keywords_sealed FROM travel_settings'))
      .toEqual({ work_sealed: null, work_calendars_sealed: null, work_keywords_sealed: null });
  });

  it('the work address, calendars and keywords are sealed at rest', async () => {
    await patchTravel({ work_address: WORK, work_calendars: [WORK_CAL], work_keywords: ['Geheimwort'] });
    const row = core.sql.one<Record<string, string>>('SELECT work_sealed, work_calendars_sealed, work_keywords_sealed FROM travel_settings')!;
    const raw = JSON.stringify(row);
    for (const plain of ['Beispielweg', WORK_CAL, 'work-cal', 'Geheimwort']) expect(raw).not.toContain(plain);
    expect(row.work_sealed).not.toBe(row.work_keywords_sealed);
  });

  it('watches the work calendars too', async () => {
    await patchTravel({ work_calendars: [WORK_CAL] });
    const watches = await travelFeature.watches!((core as any).featureContext(null)); // private: watches read only settings
    expect(watches.map((w) => w.calendarId)).toEqual(['primary', WORK_CAL]);
  });
});

describe('upgrading a live database', () => {
  it('a database at travel/0005 gains the work settings (off) and stay_gap_minutes 120, bumps rev, and replans', async () => {
    for (const c of ['work_sealed', 'work_calendars_sealed', 'work_keywords_sealed', 'stay_gap_minutes']) {
      core.sql.run(`ALTER TABLE travel_settings DROP COLUMN ${c}`);
    }
    core.sql.run(`DELETE FROM schema_migrations WHERE id = 'travel/0006'`);
    const before = rev();
    migrate(core.sql, TRAVEL_MIGRATIONS);
    expect(core.sql.one('SELECT work_sealed, work_calendars_sealed, work_keywords_sealed, stay_gap_minutes FROM travel_settings'))
      .toEqual({ work_sealed: null, work_calendars_sealed: null, work_keywords_sealed: null, stay_gap_minutes: 120 });
    expect(rev()).toBe(before + 1);
    put('Standup', T(22, '10:00'), T(22, '11:00'), WORK);
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Standup', '🚋 Return home from Standup']);
    expect(core.sql.all(`SELECT * FROM jobs WHERE status = 'dead'`)).toEqual([]);
  });
});

describe('work events get the work address', () => {
  beforeEach(async () => {
    await patchTravel({ work_address: WORK, work_keywords: ['Work', '💼'], work_calendars: [WORK_CAL] });
  });

  it('a keyword event without a place goes to work; other events without a place get nothing', async () => {
    put('💼 Planning', T(22, '10:00'), T(22, '11:00'), undefined);
    put('Workshop', T(23, '10:00'), T(23, '11:00'), undefined);
    await replan();
    expect(titles()).toEqual(['🚋 Leave for 💼 Planning', '🚋 Return home from 💼 Planning']);
    expect(blocks()[0]!.location).toBe(WORK);
    const up = await upcoming();
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject({ title: '💼 Planning', work: true, at_work_address: true });
  });

  it('an event in a work calendar counts, though travel did not read that calendar before', async () => {
    put('Team day', T(22, '10:00'), T(22, '16:00'), undefined, { cal: WORK_CAL });
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Team day', '🚋 Return home from Team day']);
    expect(blocks()[0]!.location).toBe(WORK);
  });

  it('a work event with its own place goes there', async () => {
    put('Work: client visit', T(22, '10:00'), T(22, '11:00'), CAFE);
    await replan();
    expect(blocks()[0]!.location).toBe(CAFE);
    expect((await upcoming())[0]).toMatchObject({ work: true, at_work_address: false });
  });

  it('a work event whose place no map finds (a meeting room) is at work', async () => {
    put('Work: review', T(22, '10:00'), T(22, '11:00'), ROOM);
    await replan();
    expect(blocks()[0]!.location).toBe(WORK);
    expect((await upcoming())[0]).toMatchObject({ work: true, at_work_address: true });
    expect(core.sql.all(`SELECT * FROM needs_you`)).toEqual([]);
  });

  it('a work event with no place but a video call is an online meeting: no travel', async () => {
    put('Work: standup', T(22, '10:00'), T(22, '10:30'), undefined, { hangoutLink: 'https://meet.example.invalid/abc' });
    put('💼 Sync', T(23, '10:00'), T(23, '10:30'), undefined,
      { conferenceData: { entryPoints: [{ entryPointType: 'phone' }, { entryPointType: 'video', uri: 'https://call.example.invalid/x' }] } });
    await replan();
    expect(titles()).toEqual([]);
  });

  it('a work event with its own place keeps it even with a video call attached', async () => {
    put('Work: hybrid review', T(22, '10:00'), T(22, '11:00'), CAFE, { hangoutLink: 'https://meet.example.invalid/abc' });
    await replan();
    expect(blocks()[0]!.location).toBe(CAFE);
  });

  it('a work event whose place is a placeholder ("TBD") is at work', async () => {
    put('Work: offsite prep', T(22, '10:00'), T(22, '11:00'), 'TBD');
    await replan();
    expect(blocks()[0]!.location).toBe(WORK);
  });

  it('an event ending at midnight and one the next morning at the same place are two days', async () => {
    await patchTravel({ stay_gap_minutes: 480 });
    put('Work late', T(22, '21:00'), T(23, '00:00'), undefined);
    put('Work early', T(23, '06:00'), T(23, '08:00'), undefined);
    await settle();
    expect(titles()).toContain('🚋 Return home from Work late');
  });

  it('without a work address, work events without a place get nothing (as before)', async () => {
    await patchTravel({ work_address: null });
    put('💼 Planning', T(22, '10:00'), T(22, '11:00'), undefined);
    await replan();
    expect(titles()).toEqual([]);
  });

  it('the lunch break between two work events: no trip home and back', async () => {
    put('Work AM', T(22, '09:00'), T(22, '12:00'), undefined);
    put('Work PM', T(22, '13:00'), T(22, '17:00'), undefined);
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Work AM', '🚋 Return home from Work PM']);
    const [am, pm] = await upcoming();
    expect(am.reasons.return).toBe('stay');
    expect(pm.reasons.outbound).toBe('same_place');
  });

  it('a gap longer than stay_gap_minutes goes home when it is worth it', async () => {
    put('Work AM', T(22, '09:00'), T(22, '11:00'), undefined);
    put('Work PM', T(22, '15:00'), T(22, '17:00'), undefined); // 4 h: about 3 h at home
    await replan();
    expect(titles()).toEqual(['🚋 Leave for Work AM', '🚋 Return home from Work AM', '🚋 Leave for Work PM', '🚋 Return home from Work PM']);
    // Raised to 240 min, the same gap is a stay.
    await patchTravel({ stay_gap_minutes: 240 });
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Work AM', '🚋 Return home from Work PM']);
  });

  it('two work days: home in between, every day', async () => {
    put('Work Tue', T(22, '09:00'), T(22, '17:00'), undefined);
    put('Work Wed', T(23, '09:00'), T(23, '17:00'), undefined);
    await patchTravel({ stay_gap_minutes: 480 });
    await settle();
    expect(titles()).toEqual(['🚋 Leave for Work Tue', '🚋 Return home from Work Tue', '🚋 Leave for Work Wed', '🚋 Return home from Work Wed']);
  });
});
