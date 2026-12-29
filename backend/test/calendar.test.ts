import { beforeEach, describe, expect, it } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import type { CalendarEvent } from '../src/google/types';
import { calendarFeature } from '../src/calendar/routes';
import { shiftRule, shiftSeries } from '../src/calendar/edit';
import { invitationsFeature } from '../src/invitations';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn } from './flows';

const MAIN = NEW_ACCOUNT.email;
const T = (day: number, hhmm: string) => Date.parse(`2026-12-${day}T${hhmm}:00+01:00`);
const iso = (ms: number) => new Date(ms).toISOString();

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
const cookie = () => `__Host-ch_session=${session}`;
const ev = (id: string, cal = MAIN): CalendarEvent => g.calendar(cal).events.get(id)!.event;
const put = (id: string, title: string, day: number, from: string, to: string, extra: Partial<CalendarEvent> = {}) =>
  g.put(MAIN, { id, summary: title, start: { dateTime: iso(T(day, from)) }, end: { dateTime: iso(T(day, to)) }, ...extra });
const view = async (from = T(21, '00:00'), to = T(28, '00:00')) => jsonOf(get(core, `/api/v1/calendar/range?from=${from}&to=${to}`, cookie()));
const edit = (ops: unknown[], extra: Record<string, unknown> = {}) =>
  send(core, 'POST', '/api/v1/calendar/edits', cookie(), { entry: 'entry1', session: 'sess1', label: 'Edit', ops, ...extra });
const history = async () => (await jsonOf(get(core, '/api/v1/calendar/history', cookie()))).entries as any[];
const revert = (dir: string, id = 'entry1') => jsonOf(send(core, 'POST', `/api/v1/calendar/history/${id}/${dir}`, cookie(), {}));
const patch = (id: string, set: object, before: object) => ({ op: 'patch', cal: 'primary', id, at: T(22, '10:00'), set, before });
async function settle(max = 80): Promise<void> {
  for (let i = 0; i < max; i++) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > clock.t) return;
    await core.alarm();
  }
}

beforeEach(async () => {
  g = new FakeGoogle();
  g.primaryOf.set(NEW_ACCOUNT.sub, MAIN);
  g.primaryOf.set(OLD_ACCOUNT.sub, OLD_ACCOUNT.email);
  g.calendarLists.set(NEW_ACCOUNT.sub, [
    { id: MAIN, summary: 'Me', accessRole: 'owner', primary: true }, { id: 'garden', summary: 'Garden', accessRole: 'owner', selected: true },
    { id: 'read', summary: 'Holidays', accessRole: 'reader', selected: true }, { id: 'off', summary: 'Unticked', accessRole: 'owner' },
  ]);
  g.calendarLists.set(OLD_ACCOUNT.sub, [{ id: OLD_ACCOUNT.email, accessRole: 'owner', primary: true }]);
  ({ core, clock } = await makeCore({ fetch: g.fetch, features: [notificationsFeature, travelFeature, invitationsFeature(), calendarFeature()], clock: new Clock() }));
  g.now = clock.now;
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  put('a', 'Picnic', 22, '10:00', '11:00', { location: 'Garden' });
  put('b', 'Seeds', 23, '10:00', '11:00');
});

describe('reading', () => {
  it('gives events of the visible calendars, with what may change', async () => {
    g.put('read', { id: 'h', summary: 'Holiday', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } });
    put('inv', 'Dinner', 24, '19:00', '21:00', { attendees: [{ self: true, responseStatus: 'tentative' }, { email: 'x@example.com' }], organizer: { self: false } });
    const v = await view();
    expect(v.events.map((e: any) => [e.title, e.cal, e.locked, e.read_only, e.answer])).toEqual([
      ['Picnic', 'primary', false, false, null], ['Seeds', 'primary', false, false, null], ['Dinner', 'primary', true, false, 'maybe'],
      ['Holiday', 'read', false, true, null],
    ]);
    expect(v.events[0].key).toMatch(/^[0-9a-f]{64}$/);
  });
  it('keeps which drag creates, and only as yes or no', async () => {
    expect((await send(core, 'PATCH', '/api/v1/calendar/prefs', cookie(), { swap_drag: 'left' })).status).toBe(400);
    await send(core, 'PATCH', '/api/v1/calendar/prefs', cookie(), { swap_drag: true });
    expect((await jsonOf(get(core, '/api/v1/calendar/prefs', cookie()))).swap_drag).toBe(true);
  });
  it('a hidden calendar stays out, and one that fails is named', async () => {
    g.put('garden', { id: 'x', summary: 'Weeding', start: { dateTime: iso(T(22, '12:00')) }, end: { dateTime: iso(T(22, '13:00')) } });
    await send(core, 'PATCH', '/api/v1/calendar/prefs', cookie(), { hidden_calendars: ['garden'] });
    expect((await view()).events.map((e: any) => e.title)).not.toContain('Weeding');
    await send(core, 'PATCH', '/api/v1/calendar/prefs', cookie(), { hidden_calendars: [] });
    g.deletedCalendars.add('garden');
    const v = await view();
    expect(v.errors).toEqual([{ cal: 'garden', http: 404 }]);
    expect(v.events).toHaveLength(2);
  });
  it('needs a session and a linked account', async () => {
    expect((await get(core, '/api/v1/calendar/range?from=1&to=2')).status).toBe(401);
    expect((await get(core, '/api/v1/calendar/range?from=5&to=2', cookie())).status).toBe(400);
  });
});

describe('editing and undo', () => {
  it('changes several events as one entry; undo and redo put them back', async () => {
    const res = await jsonOf(edit([patch('a', { place: 'Library' }, { place: 'Garden' }), patch('b', { place: 'Library' }, { place: '' })]));
    expect(res.results.every((r: any) => r.ok)).toBe(true);
    expect(res.entry.count).toBe(2);
    expect([ev('a').location, ev('b').location]).toEqual(['Library', 'Library']);
    expect((await revert('undo')).entry.undone).toBe(true);
    expect([ev('a').location, ev('b').location]).toEqual(['Garden', '']);
    await revert('redo');
    expect(ev('b').location).toBe('Library');
  });
  it('+15 then -30 under one entry is one step of -15; back to the start leaves no entry', async () => {
    const t = (m: number) => ({ time: { start_ms: T(22, '10:00') + m * 60_000, end_ms: T(22, '11:00') + m * 60_000 } });
    await edit([patch('a', t(15), t(0))]);
    await edit([patch('a', t(-15), t(15))]);
    expect((await history())).toHaveLength(1);
    await revert('undo');
    expect(Date.parse(ev('a').start.dateTime!)).toBe(T(22, '10:00'));
    await revert('redo');
    await edit([patch('a', t(0), t(-15))]);
    expect(await history()).toHaveLength(0);
  });
  it('undo leaves alone what was changed since in Google Calendar', async () => {
    await edit([patch('a', { place: 'Library', title: 'Reading' }, { place: 'Garden', title: 'Picnic' })]);
    g.put(MAIN, { ...ev('a'), location: 'Lake' });
    const r = await revert('undo');
    expect(r.entry.skipped).toBe(1);
    expect([ev('a').location, ev('a').summary]).toEqual(['Lake', 'Picnic']);
  });
  it('an event changed meanwhile is not overwritten; the others are', async () => {
    const etag = (await view()).events[0].etag;
    g.put(MAIN, { ...ev('a'), location: 'Lake' });
    const res = await jsonOf(edit([{ ...patch('a', { place: 'X' }, { place: 'Garden' }), etag }, patch('b', { place: 'X' }, { place: '' })]));
    expect(res.results).toMatchObject([{ ok: false, code: 'changed' }, { ok: true }]);
    expect(ev('a').location).toBe('Lake');
    expect(res.entry.count).toBe(1);
  });
  it('deletes, moves to another calendar and makes all-day, and undoes each', async () => {
    await edit([{ op: 'delete', cal: 'primary', id: 'a', at: 1 }]);
    expect(ev('a').status).toBe('cancelled');
    await revert('undo');
    expect(ev('a').status).toBe('confirmed');
    await edit([{ op: 'move', cal: 'primary', id: 'b', at: 1, to: 'garden' }], { entry: 'entry2' });
    expect(ev('b', 'garden').summary).toBe('Seeds');
    await revert('undo', 'entry2');
    expect(ev('b').summary).toBe('Seeds');
    await edit([patch('a', { time: { start_date: '2026-12-22', end_date: '2026-12-24' } }, { time: { start_ms: T(22, '10:00'), end_ms: T(22, '11:00') } })], { entry: 'entry3' });
    expect(ev('a').start).toEqual({ date: '2026-12-22' });
    await revert('undo', 'entry3');
    expect(ev('a').start.date).toBeUndefined();
    expect(Date.parse(ev('a').start.dateTime!)).toBe(T(22, '10:00'));
  });
  it('creates once even when sent twice, and undo takes it away', async () => {
    const op = { op: 'create', cal: 'garden', key: 'draft-1', at: 1, set: { title: 'Harvest', time: { start_ms: T(22, '12:00'), end_ms: T(22, '13:00') } } };
    const first = await jsonOf(edit([op]));
    await edit([op]);
    expect([...g.calendar('garden').events.values()]).toHaveLength(1);
    expect(first.results[0].event).toMatchObject({ title: 'Harvest', cal: 'garden' });
    await revert('undo');
    expect([...g.calendar('garden').events.values()][0]!.event.status).toBe('cancelled');
  });
  it('an invite goes through the sender account and arrives as an invitation', async () => {
    await link(core, g, session, 'sender', OLD_ACCOUNT);
    await settle();
    const res = await jsonOf(edit([{ op: 'create', invite: true, cal: 'primary', key: 'draft-2', at: 1, set: { title: 'Apple day', time: { start_ms: T(23, '15:00'), end_ms: T(23, '16:00') } } }]));
    expect(res.results[0]).toMatchObject({ ok: true, event: null });
    await settle();
    expect((await view()).events.find((e: any) => e.title === 'Apple day')).toMatchObject({ answer: 'none' });
  });
  it('answers an invitation', async () => {
    put('inv', 'Dinner', 24, '19:00', '21:00', { attendees: [{ self: true, responseStatus: 'needsAction' }], organizer: { self: false } });
    await edit([patch('inv', { answer: 'yes' }, { answer: 'none' })]);
    expect(ev('inv').attendees![0]!.responseStatus).toBe('accepted');
    await revert('undo');
    expect(ev('inv').attendees![0]!.responseStatus).toBe('needsAction');
  });
  it('refuses nonsense', async () => {
    expect((await edit([])).status).toBe(400);
    expect((await edit([patch('a', { time: { start_ms: 5, end_ms: 1 } }, {})])).status).toBe(400);
    expect((await edit([patch('a', { nope: 1 }, {})])).status).toBe(400);
  });
  it('keeps no titles or places readable, and forgets after 7 days', async () => {
    await edit([patch('a', { place: 'Secret pond' }, { place: 'Garden' })]);
    await send(core, 'PUT', '/api/v1/calendar/drafts/draft-9', cookie(), { title: 'Secret pond' });
    const dump = JSON.stringify([core.sql.all('SELECT * FROM calendar_history'), core.sql.all('SELECT * FROM calendar_drafts')]);
    expect(dump).not.toContain('Secret pond');
    expect((await jsonOf(get(core, '/api/v1/calendar/drafts', cookie()))).drafts).toEqual([{ id: 'draft-9', draft: { title: 'Secret pond' } }]);
    clock.advance(8 * 86_400_000);
    await settle();
    expect(core.sql.all('SELECT * FROM calendar_history')).toHaveLength(0);
  });
});

describe('a whole series', () => {
  const master = (rule: string): CalendarEvent => ({
    id: 's', recurrence: [rule], start: { dateTime: '2026-10-20T10:00:00+02:00', timeZone: 'Europe/Berlin' }, end: { dateTime: '2026-10-20T11:00:00+02:00', timeZone: 'Europe/Berlin' },
  });
  it('moves by the clock, with its weekdays and end date', () => {
    expect(shiftSeries(master('RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270101T100000Z'), { days: 1, minutes: 30, length_minutes: 15 }, 'UTC')).toEqual({
      start: { dateTime: '2026-10-21T10:30:00', timeZone: 'Europe/Berlin' }, end: { dateTime: '2026-10-21T11:45:00', timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270102T103000Z'],
    });
    expect(shiftRule(['RRULE:FREQ=WEEKLY;BYDAY=SU,MO'], 1)).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,TU']);
    expect(shiftRule(['RRULE:FREQ=MONTHLY;BYDAY=-1FR'], 1)).toBeNull();
  });
  it('changes through the API and undoes', async () => {
    g.put(MAIN, { id: 's', summary: 'Choir', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'], start: { dateTime: iso(T(22, '18:00')), timeZone: 'Europe/Berlin' }, end: { dateTime: iso(T(22, '19:00')), timeZone: 'Europe/Berlin' } });
    const op = { op: 'series', cal: 'primary', id: 's', at: 1, set: { title: 'Garden choir' }, shift: { days: 1, minutes: 0, length_minutes: 0 } };
    expect((await jsonOf(edit([op]))).results[0].ok).toBe(true);
    expect(ev('s')).toMatchObject({ summary: 'Garden choir', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE'], start: { dateTime: '2026-12-23T17:00:00Z' } });
    await revert('undo');
    expect(ev('s')).toMatchObject({ summary: 'Choir', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] });
  });
});

describe('what the review found', () => {
  const weekly = () => g.put(MAIN, {
    id: 'w', summary: 'Choir', recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'],
    start: { dateTime: '2026-12-21T19:00:00+01:00', timeZone: 'Europe/Berlin' }, end: { dateTime: '2026-12-21T20:00:00+01:00', timeZone: 'Europe/Berlin' },
  });
  const weeks = async () => (await view(T(21, '00:00'), T(21, '00:00') + 35 * 86_400_000)).events.filter((e: any) => e.series === 'w');

  const at = (n: number, hhmm: string) => T(21, hhmm) + n * 7 * 86_400_000;
  const list = async () => (await weeks()).map((e: any) => [e.title, e.start_ms]);
  const shift = (minutes: number, entry = 'entry1') => edit([{ op: 'series', cal: 'primary', id: 'w', at: T(21, '19:00'), set: {}, shift: { days: 0, minutes, length_minutes: 0 } }], { entry });

  it('a moved series keeps the weeks changed or deleted on their own, there and back', async () => {
    weekly();
    const [, second, third, fourth] = await weeks();
    await edit([{ op: 'delete', cal: 'primary', id: second.id, at: second.start_ms }], { entry: 'entryA' });
    await edit([{ op: 'patch', cal: 'primary', id: third.id, at: third.start_ms, set: { title: 'Concert', time: { start_ms: at(2, '15:00'), end_ms: at(2, '17:00') } }, before: { title: 'Choir' } }], { entry: 'entryB' });
    await shift(30);
    expect(await list()).toEqual([['Choir', at(0, '19:30')], ['Concert', at(2, '15:00')], ['Choir', at(3, '19:30')]]);
    // Changed after the move, and still there once the move is undone.
    const last = (await weeks())[2];
    expect(last.id).not.toBe(fourth.id);
    await edit([{ op: 'patch', cal: 'primary', id: last.id, at: last.start_ms, set: { title: 'Party' }, before: { title: 'Choir' } }], { entry: 'entryC' });
    expect((await revert('undo')).entry).toMatchObject({ undone: true, skipped: 0 });
    expect(await list()).toEqual([['Choir', at(0, '19:00')], ['Concert', at(2, '15:00')], ['Party', at(3, '19:00')]]);
    await revert('redo');
    expect(await list()).toEqual([['Choir', at(0, '19:30')], ['Concert', at(2, '15:00')], ['Party', at(3, '19:30')]]);
  });

  it('a week made all-day, and one with the default reminders, survive a move of their series', async () => {
    weekly();
    await edit([{ op: 'series', cal: 'primary', id: 'w', at: T(21, '19:00'), set: { reminders: [{ method: 'popup', minutes: 5 }] } }], { entry: 'entryR' });
    const [, second, third] = await weeks();
    await edit([{ op: 'patch', cal: 'primary', id: second.id, at: second.start_ms, set: { title: 'Trip', time: { start_date: '2026-12-28', end_date: '2026-12-29' } }, before: { title: 'Choir' } }], { entry: 'entryA' });
    await edit([{ op: 'patch', cal: 'primary', id: third.id, at: third.start_ms, set: { title: 'Concert', reminders: null }, before: { title: 'Choir' } }], { entry: 'entryB' });
    await shift(30);
    const now = await weeks();
    expect(now.map((e: any) => e.title).sort()).toEqual(['Choir', 'Choir', 'Concert', 'Trip']);
    expect(now.find((e: any) => e.title === 'Trip').start_date).toBe('2026-12-28');
  });

  it('a week edited before its series moved can still be undone after', async () => {
    weekly();
    const [, second, third] = await weeks();
    await edit([{ op: 'delete', cal: 'primary', id: second.id, at: second.start_ms }], { entry: 'entryA' });
    await edit([{ op: 'patch', cal: 'primary', id: third.id, at: third.start_ms, set: { title: 'Concert' }, before: { title: 'Choir' } }], { entry: 'entryB' });
    await shift(30);
    expect((await revert('undo', 'entryB')).entry.skipped).toBe(0);
    expect((await revert('undo', 'entryA')).entry.skipped).toBe(0);
    expect(await list()).toEqual([0, 1, 2, 3].map((n) => ['Choir', at(n, '19:30')]));
  });

  it('a travel choice stays with a week that has a time of its own', async () => {
    weekly();
    const second = (await weeks())[1];
    await edit([{ op: 'patch', cal: 'primary', id: second.id, at: second.start_ms, set: { time: { start_ms: at(1, '15:00'), end_ms: at(1, '16:00') } }, before: {} }], { entry: 'entryA' });
    const moved = (await weeks())[1];
    await send(core, 'PUT', `/api/v1/calendar/travel/${moved.key}`, cookie(), { mode: 'skip', start_ms: moved.start_ms, end_ms: moved.end_ms });
    await shift(15);
    expect((await weeks()).map((e: any) => e.travel.mode)).toEqual(['auto', 'skip', 'auto', 'auto']);
  });

  it('puts many changed weeks back in the background', async () => {
    g.put(MAIN, { ...ev('a'), id: 'w', summary: 'Choir', recurrence: ['RRULE:FREQ=DAILY;COUNT=40'], start: { dateTime: iso(T(21, '19:00')), timeZone: 'Europe/Berlin' }, end: { dateTime: iso(T(21, '20:00')), timeZone: 'Europe/Berlin' } });
    const all = async () => (await view(T(21, '00:00'), T(21, '00:00') + 45 * 86_400_000)).events.filter((e: any) => e.series === 'w');
    const days = await all();
    for (let n = 0; n < 36; n += 12) await edit(days.slice(n, n + 12).map((e: any) => ({ op: 'delete', cal: 'primary', id: e.id, at: e.start_ms })), { entry: 'entryA' });
    expect(await all()).toHaveLength(4);
    await shift(15);
    clock.advance(3000);
    await settle();
    clock.advance(6000);
    await settle();
    expect(await all()).toHaveLength(4);
  });

  it('a week’s travel choice follows its series in time and into another calendar', async () => {
    weekly();
    const second = (await weeks())[1];
    await send(core, 'PUT', `/api/v1/calendar/travel/${second.key}`, cookie(), { mode: 'skip', start_ms: second.start_ms, end_ms: second.end_ms });
    const modes = async () => (await weeks()).map((e: any) => e.travel.mode);
    await shift(15);
    expect(await modes()).toEqual(['auto', 'skip', 'auto', 'auto']);
    await edit([{ op: 'move', cal: 'primary', id: 'w', at: 1, to: 'garden' }], { entry: 'entryM' });
    expect(await modes()).toEqual(['auto', 'skip', 'auto', 'auto']);
    await revert('undo', 'entryM');
    await revert('undo');
    expect(await modes()).toEqual(['auto', 'skip', 'auto', 'auto']);
  });

  it('a failing calendar list stops an edit before it happens', async () => {
    clock.advance(11 * 60_000);
    g.failNext = 503;
    expect((await edit([patch('a', { place: 'Lake' }, { place: 'Garden' })])).status).toBe(502);
    expect(ev('a').location).toBe('Garden');
  });

  it('a new event sent again with a correction gets the correction', async () => {
    const make = (title: string) => jsonOf(edit([{ op: 'create', cal: 'primary', key: 'key1', at: T(24, '10:00'), set: { title, time: { start_ms: T(24, '10:00'), end_ms: T(24, '11:00') } } }]));
    const { id } = (await make('First')).results[0];
    expect((await make('Corrected')).results[0].event.title).toBe('Corrected');
    expect(ev(id).summary).toBe('Corrected');
  });

  it('travel choices follow an event into another calendar and back', async () => {
    const { key } = (await view()).events.find((e: any) => e.id === 'a');
    await send(core, 'PUT', `/api/v1/calendar/travel/${key}`, cookie(), { mode: 'skip', start_ms: T(22, '10:00'), end_ms: T(22, '11:00') });
    const mode = async () => (await view()).events.find((e: any) => e.id === 'a').travel.mode;
    await edit([{ op: 'move', cal: 'primary', id: 'a', at: T(22, '10:00'), to: 'garden' }]);
    expect(await mode()).toBe('skip');
    await revert('undo');
    expect(await mode()).toBe('skip');
  });

  it('own reminders go back to the default', async () => {
    put('r', 'Weeding', 24, '10:00', '11:00', { reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 5 }] } });
    expect((await jsonOf(edit([patch('r', { reminders: null }, { reminders: [{ method: 'popup', minutes: 5 }] })]))).results[0].ok).toBe(true);
    expect(ev('r').reminders).toEqual({ useDefault: true });
  });

  it('hides calendars that are unticked in Google Calendar', async () => {
    expect((await view()).calendars.find((c: any) => c.id === 'off').shown).toBe(false);
  });

  it('a series keeps its end and its left-out dates when it moves', () => {
    expect(shiftRule(['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270104T090000Z', 'EXDATE;TZID=Europe/Berlin:20261228T100000,20270111T100000'], 1, 30))
      .toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270105T093000Z', 'EXDATE;TZID=Europe/Berlin:20261229T103000,20270112T103000']);
    expect(shiftRule(['RRULE:FREQ=MONTHLY;BYMONTHDAY=3;UNTIL=20270104'], 0, 30)).toEqual(['RRULE:FREQ=MONTHLY;BYMONTHDAY=3;UNTIL=20270104']);
  });
});
