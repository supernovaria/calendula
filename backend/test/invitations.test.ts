import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import { SYNC_INTERVAL_MS } from '../src/brain/brain-core';
import { invitationsFeature } from '../src/invitations';
import type { CalendarEvent } from '../src/google/types';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn } from './flows';

const MAIN = NEW_ACCOUNT.email;   // the main account's primary calendar
const SENDER = OLD_ACCOUNT.email; // the sender's primary = relay calendar
const LUMA = 'luma@import.calendar.google.com';
const OPTIONAL = 'optional@group.calendar.google.com';
const HOUR = 3600_000;

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
const cookie = () => `__Host-ch_session=${session}`;
const api = (path: string) => jsonOf(get(core, `/api/v1${path}`, cookie()));
const call = (method: string, path: string, body?: unknown) => send(core, method, `/api/v1${path}`, cookie(), body);

/** Runs alarm ticks until nothing is due now. */
async function settle(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > clock.t) return;
    await core.alarm();
  }
  throw new Error('queue did not settle');
}

async function later(ms: number): Promise<void> {
  clock.advance(ms);
  await settle();
}

/** Lets the 15-minute change check notice source edits. */
const nextCheck = () => later(SYNC_INTERVAL_MS);

function events(calendarId: string): CalendarEvent[] {
  return [...g.calendar(calendarId).events.values()].map((e) => e.event);
}
const copies = () => events(SENDER).filter((e) => e.id.startsWith('ch') && !e.recurringEventId);
const live = (list: CalendarEvent[]) => list.filter((e) => e.status !== 'cancelled');

function at(day: number, hour: number, minutes = 0): string {
  return new Date(Date.UTC(2026, 11, day, hour, minutes)).toISOString().replace('.000', '');
}
function ev(id: string, summary: string, day: number, hour: number, extra: Partial<CalendarEvent> = {}): Partial<CalendarEvent> & { id: string } {
  return { id, summary, start: { dateTime: at(day, hour) }, end: { dateTime: at(day, hour + 2) }, updated: new Date(clock.t - HOUR).toISOString(), ...extra };
}

async function sourceByKind(kind: string, name?: string) {
  const { sources } = await api('/sources');
  return sources.find((s: { kind: string; name: string }) => s.kind === kind && (name === undefined || s.name === name));
}

beforeEach(async () => {
  g = new FakeGoogle();
  clock = new Clock(); // 2026-12-21 12:00 UTC, a Monday
  g.now = clock.now;
  g.primaryOf.set(NEW_ACCOUNT.sub, MAIN);
  g.primaryOf.set(OLD_ACCOUNT.sub, SENDER);
  g.calendarLists.set(OLD_ACCOUNT.sub, [
    { id: SENDER, summary: SENDER, accessRole: 'owner', primary: true },
    { id: LUMA, summary: 'Luma', accessRole: 'reader' },
    { id: 'agenda@group.calendar.google.com', summary: 'Daily Agenda', accessRole: 'owner' },
    { id: OPTIONAL, summary: 'Optional', accessRole: 'owner' },
    { id: 'en.german#holiday@group.v.calendar.google.com', summary: 'Holidays', accessRole: 'reader' },
  ]);
  g.calendarLists.set(NEW_ACCOUNT.sub, [{ id: MAIN, summary: MAIN, accessRole: 'owner', primary: true }]);
  ({ core } = await makeCore({ fetch: g.fetch, clock, features: [invitationsFeature()] }));
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  await link(core, g, session, 'sender', OLD_ACCOUNT);
  await settle();
});

describe('connections', () => {
  it('reports where invitations land: the configured landing calendar', async () => {
    const body = await api('/connections');
    expect(body.invitations_land).toBe('primary');
    expect(body.connections.map((c: { role: string; connected: boolean }) => `${c.role}:${c.connected}`).sort()).toEqual(['main:true', 'sender:true']);
    await call('PATCH', '/invitations/config', { landing_calendar: 'other@group.calendar.google.com' });
    expect((await api('/connections')).invitations_land).toBe('other@group.calendar.google.com');
  });
});

describe('sources', () => {
  it('auto-adds subscribed calendars, Optional and the Maybe calendar; never the relay calendar or owned ones on the first read', async () => {
    const { sources } = await api('/sources');
    const names = sources.map((s: { kind: string; name: string }) => `${s.kind}:${s.name}`).sort();
    expect(names).toEqual(['calendar:Luma', 'calendar:Optional', 'maybe:Maybe']);
    expect(sources.every((s: { auto_added: boolean; enabled: boolean; seen_at: null }) => s.auto_added && s.enabled && s.seen_at === null)).toBe(true);
    const activity = await api('/activity');
    expect(activity.entries.filter((e: { kind: string; params: { auto: boolean } }) => e.kind === 'source_added' && e.params.auto)).toHaveLength(3);

    // The Maybe calendar was created in the main account.
    expect(g.calendarLists.get(NEW_ACCOUNT.sub)!.map((c) => c.summary)).toContain('Maybe');

    // The rest can be added by hand.
    const { calendars } = await api('/sender/calendars');
    expect(calendars.map((c: { name: string }) => c.name).sort()).toEqual(['Daily Agenda', 'Holidays', 'Luma', 'Optional']);

    // "Seen" clears the New marker.
    const luma = await sourceByKind('calendar', 'Luma');
    const seen = await jsonOf(call('PATCH', `/sources/${luma.id}`, { seen: true }));
    expect(seen.seen_at).toBe(clock.t);
  });

  it('auto-adds a calendar subscribed later, but never brings back one the user deleted', async () => {
    g.calendarLists.get(OLD_ACCOUNT.sub)!.push({ id: 'book-club@group.calendar.google.com', summary: 'Book Club', accessRole: 'reader' });
    await later(6 * HOUR);
    expect(await sourceByKind('calendar', 'Book Club')).toBeTruthy();

    const luma = await sourceByKind('calendar', 'Luma');
    expect((await call('DELETE', `/sources/${luma.id}`)).status).toBe(200);
    // Unsubscribed and subscribed again in the old account.
    const list = g.calendarLists.get(OLD_ACCOUNT.sub)!;
    g.calendarLists.set(OLD_ACCOUNT.sub, list.filter((c) => c.id !== LUMA));
    await later(6 * HOUR);
    g.calendarLists.set(OLD_ACCOUNT.sub, list);
    await later(6 * HOUR);
    expect(await sourceByKind('calendar', 'Luma')).toBeUndefined();
  });

  it('adds a sender calendar by hand and refuses a duplicate', async () => {
    const res = await call('POST', '/sources', { kind: 'calendar', calendar_id: 'agenda@group.calendar.google.com' });
    expect(res.status).toBe(201);
    const body = await jsonOf(res);
    expect(body).toMatchObject({ kind: 'calendar', name: 'Daily Agenda', auto_added: false, pending: { kind: 'backfill' } });
    expect((await call('POST', '/sources', { kind: 'calendar', calendar_id: 'agenda@group.calendar.google.com' })).status).toBe(409);
    expect((await call('POST', '/sources', { kind: 'calendar', calendar_id: SENDER })).status).toBe(400); // the relay calendar
    expect((await call('POST', '/sources', { kind: 'ical', url: 'http://insecure.example/x.ics' })).status).toBe(400);
  });

  it('requests never call Google: they only enqueue', async () => {
    const before = g.requests.length;
    const luma = await sourceByKind('calendar', 'Luma');
    await api('/sources');
    await api(`/sources/${luma.id}`);
    await api(`/sources/${luma.id}/events`);
    await api('/sender/calendars');
    await api('/templates');
    await call('PATCH', `/sources/${luma.id}`, { overrides: { skip_online: true } });
    await call('POST', '/regular-events', { title: 'Bar night', first_date: '2027-01-08', start_time: '20:00', duration_minutes: 180, repeat: { kind: 'weekly' } });
    expect(g.requests.length).toBe(before);
  });
});

describe('relay', () => {
  it('creates, updates only what changed, cancels, and restores a deleted copy (409)', async () => {
    g.put(LUMA, ev('e1', 'Rust meetup', 23, 18, { location: 'C-Base' }));
    await nextCheck();
    let [copy] = copies();
    expect(copy).toMatchObject({ summary: 'Rust meetup', location: 'C-Base', attendees: [{ email: MAIN }] });
    expect(copy!.extendedProperties?.private).toMatchObject({ ch_feature: 'invitations' });
    expect(events(MAIN).find((e) => e.id === copy!.id)).toBeTruthy(); // the invitation landed

    // Running again changes nothing and never duplicates.
    const inserts = () => g.count((r) => r.method === 'POST' && r.url.includes(`/calendars/${encodeURIComponent(SENDER)}/events`));
    const patches = () => g.count((r) => r.method === 'PATCH');
    const [i0, p0] = [inserts(), patches()];
    await later(24 * HOUR); // daily re-read
    expect(copies()).toHaveLength(1);
    expect([inserts(), patches()]).toEqual([i0, p0]);

    g.put(LUMA, ev('e1', 'Rust meetup (moved)', 23, 19, { location: 'C-Base' }));
    await nextCheck();
    [copy] = copies();
    expect(copy).toMatchObject({ summary: 'Rust meetup (moved)', start: { dateTime: at(23, 19) } });
    expect(patches()).toBe(p0 + 1);

    g.put(LUMA, ev('e1', 'Rust meetup (moved)', 23, 19, { status: 'cancelled' }));
    await nextCheck();
    expect(copies()[0]!.status).toBe('cancelled');
    expect(events(MAIN).find((e) => e.id === copy!.id)!.status).toBe('cancelled');

    // Back again: the derived ID is reserved by the cancelled copy, so it's restored.
    g.put(LUMA, ev('e1', 'Rust meetup (moved)', 23, 19));
    await nextCheck();
    expect(copies()).toHaveLength(1);
    expect(copies()[0]!.status).toBe('confirmed');
  });

  it('keeps a series a series and keeps per-week answers when the series is renamed', async () => {
    g.put(LUMA, ev('s1', 'Weekly social', 24, 19, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] }));
    await nextCheck();
    const [copy] = copies();
    expect(copy!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=4']);

    await later(3 * 60_000); // read-back
    const luma = await sourceByKind('calendar', 'Luma');
    let list = await api(`/sources/${luma.id}/events`);
    expect(list.events).toHaveLength(4);
    expect(list.events.every((e: { state: string }) => e.state === 'invited')).toBe(true);

    const weeks = list.events.map((e: { id: string }) => e.id);
    g.respond(MAIN, weeks[1], 'accepted');
    g.respond(MAIN, weeks[2], 'declined');
    g.put(LUMA, ev('s1', 'Weekly social (new venue)', 24, 19, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'], location: 'Elsewhere' }));
    await nextCheck();
    await later(3 * 60_000);

    expect(copies()[0]!.summary).toBe('Weekly social (new venue)');
    list = await api(`/sources/${luma.id}/events`);
    expect(list.events.map((e: { state: string }) => e.state)).toEqual(['invited', 'going', 'declined', 'invited']);
    expect(list.events[1].title).toBe('Weekly social (new venue)');

    // Undo a decline: the main account resets its own answer.
    expect((await call('POST', `/sources/${luma.id}/events/${weeks[2]}/undo-decline`)).status).toBe(202);
    await settle();
    list = await api(`/sources/${luma.id}/events?state=declined`);
    expect(list.events).toHaveLength(0);
  });

  it('a changed or cancelled week of a source series changes that week of the copy', async () => {
    g.put(LUMA, ev('s2', 'Choir', 22, 18, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] }));
    await nextCheck();
    g.put(LUMA, { ...ev('s2_20261229T180000Z', 'Choir', 29, 18), status: 'cancelled', recurringEventId: 's2', originalStartTime: { dateTime: at(29, 18) } });
    await nextCheck();
    const copyId = copies()[0]!.id;
    expect(g.calendar(SENDER).events.get(`${copyId}_20261229T180000Z`)?.event.status).toBe('cancelled');
  });

  it('paces the first fill: at most N new invitations an hour, the rest wait', async () => {
    expect((await call('PATCH', '/invitations/config', { pace_per_hour: 3 })).status).toBe(200);
    for (let i = 0; i < 5; i++) g.put(LUMA, ev(`p${i}`, `Event ${i}`, 23 + i, 18));
    await nextCheck();
    expect(copies()).toHaveLength(3);
    const luma = await sourceByKind('calendar', 'Luma');
    const list = await api(`/sources/${luma.id}/events`);
    expect(list.events.map((e: { state: string }) => e.state)).toEqual(['invited', 'invited', 'invited', 'waiting', 'waiting']);
    expect((await api(`/sources/${luma.id}`)).pending).toMatchObject({ kind: 'backfill' });

    await later(HOUR + 2000);
    expect(copies()).toHaveLength(5);
    expect((await api(`/sources/${luma.id}`)).pending).toBeNull();
  });

  it('filters by rules with reasons, cancels a sent copy that becomes filtered, and invites anyway', async () => {
    const luma = await sourceByKind('calendar', 'Luma');
    g.put(LUMA, ev('ok', 'Party', 23, 19));                                         // Wed 19:00
    g.put(LUMA, ev('web', 'AI Webinar', 23, 19));
    g.put(LUMA, ev('zoom', 'Talk', 24, 19, { location: 'https://zoom.us/j/123' }));
    g.put(LUMA, ev('sun', 'Brunch', 27, 11));                                       // Sunday
    g.put(LUMA, ev('morning', 'Standup', 28, 8));                                   // Monday 08:00 UTC = 09:00 Berlin
    g.put(LUMA, ev('far', 'Far away', 21 + 70, 19));                                 // beyond 60 days
    await nextCheck();
    expect(copies()).toHaveLength(5); // all but the far one: no rules yet

    const res = await jsonOf(call('PATCH', `/sources/${luma.id}`, { overrides: {
      mute_words: ['webinar'], skip_online: true,
      weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
      time_window: { weekday: { from: '17:00', to: '23:30' }, weekend: null },
    } }));
    expect(res.rules.mute_words).toEqual({ value: ['webinar'], from: 'source' });
    expect(res.rules.horizon_days).toEqual({ value: 60, from: `template:${res.template_id}` });
    await settle();

    expect(live(copies()).map((c) => c.summary)).toEqual(['Party']);
    const list = await api(`/sources/${luma.id}/events?state=filtered`);
    const reasons = Object.fromEntries(list.events.map((e: { title: string; reason: unknown }) => [e.title, e.reason]));
    expect(reasons).toEqual({
      'AI Webinar': { code: 'muted_word', params: { word: 'webinar' } },
      Talk: { code: 'online', params: {} },
      Brunch: { code: 'outside_days', params: {} },
      Standup: { code: 'outside_hours', params: {} },
    });

    const web = list.events.find((e: { title: string }) => e.title === 'AI Webinar');
    expect((await call('POST', `/sources/${luma.id}/events/${web.id}/invite-anyway`)).status).toBe(202);
    await settle();
    expect(live(copies()).map((c) => c.summary).sort()).toEqual(['AI Webinar', 'Party']);
  });

  it('soft delete: copies are withdrawn only after the undo window; restore keeps them', async () => {
    g.put(LUMA, ev('d1', 'Dinner', 23, 19));
    await nextCheck();
    const luma = await sourceByKind('calendar', 'Luma');

    expect((await call('DELETE', `/sources/${luma.id}`)).status).toBe(200);
    await later(30_000);
    expect(live(copies())).toHaveLength(1);
    expect((await call('POST', `/sources/${luma.id}/restore`)).status).toBe(200);
    await later(60_000);
    expect(live(copies())).toHaveLength(1);

    await call('DELETE', `/sources/${luma.id}`);
    await later(61_000);
    expect(live(copies())).toHaveLength(0);
    expect(core.sql.all('SELECT * FROM inv_items')).toHaveLength(0);
  });

  it('turning a source off withdraws its invitations; on again brings them back', async () => {
    g.put(LUMA, ev('o1', 'Open mic', 23, 19));
    await nextCheck();
    const luma = await sourceByKind('calendar', 'Luma');
    await call('PATCH', `/sources/${luma.id}`, { enabled: false });
    await settle();
    expect(live(copies())).toHaveLength(0);
    await call('PATCH', `/sources/${luma.id}`, { enabled: true });
    await settle();
    expect(live(copies())).toHaveLength(1);
  });
});

describe('templates', () => {
  it('refuses to delete a template in use (409 with count), soft-deletes an unused one with undo', async () => {
    const created = await jsonOf(call('POST', '/templates', { name: 'Evenings only', rules: { time_window: { weekday: { from: '18:00', to: '23:59' }, weekend: null } } }));
    expect(created.rules.horizon_days).toBe(60);
    const luma = await sourceByKind('calendar', 'Luma');
    await call('PATCH', `/sources/${luma.id}`, { template_id: created.id });

    const refused = await call('DELETE', `/templates/${created.id}`);
    expect(refused.status).toBe(409);
    expect(await jsonOf(refused)).toEqual({ error: { code: 'conflict', params: { count: 1 } } });

    const { default_id } = await api('/templates');
    await call('PATCH', `/sources/${luma.id}`, { template_id: default_id });
    expect((await call('DELETE', `/templates/${created.id}`)).status).toBe(200);
    expect((await api('/templates')).templates).toHaveLength(1);
    expect((await call('POST', `/templates/${created.id}/restore`)).status).toBe(200);
    expect((await api('/templates')).templates).toHaveLength(2);
    expect((await call('DELETE', `/templates/${default_id}`)).status).toBe(409); // still used by the others
  });

  it('a template change reaches every source that inherits the field', async () => {
    g.put(LUMA, ev('t1', 'Webinar night', 23, 19));
    await nextCheck();
    const { default_id } = await api('/templates');
    await call('PATCH', `/templates/${default_id}`, { rules: { mute_words: ['webinar'] } });
    await settle();
    expect(live(copies())).toHaveLength(0);
  });
});

describe('the Maybe calendar', () => {
  async function maybeCalendar(): Promise<string> {
    return (await api('/invitations/config')).maybe_calendar;
  }

  it('converts an event only after 5 quiet minutes, and only once the invitation is in the main calendar', async () => {
    const cal = await maybeCalendar();
    await later(SYNC_INTERVAL_MS - 60_000);
    g.put(cal, ev('m1', 'Maybe concert', 23, 20, { updated: new Date(clock.t).toISOString() }));
    await later(60_000); // the change check sees it one minute after the edit
    expect(copies()).toHaveLength(0); // still being edited
    expect(g.calendar(cal).events.get('m1')!.event.status).toBe('confirmed');

    await later(5 * 60_000 + 2000);
    await later(2 * 60_000);
    const [copy] = live(copies());
    expect(copy!.summary).toBe('Maybe concert');
    expect(events(MAIN).find((e) => e.id === copy!.id)?.status).toBe('confirmed');
    expect(g.calendar(cal).events.get('m1')!.event.status).toBe('cancelled'); // original removed

    // Deleting the original never cancels the invitation, even after later checks.
    await nextCheck();
    await later(24 * HOUR);
    expect(live(copies())).toHaveLength(1);
    expect(events(MAIN).find((e) => e.id === copy!.id)?.status).toBe('confirmed');
    const entries: Array<{ kind: string; params: Record<string, unknown> }> = (await api('/activity')).entries;
    // One event each: the entries name its start (20:00 UTC, Berlin offset).
    expect(entries.find((e) => e.kind === 'maybe_converted')!.params.event_start).toBe('2026-12-23T21:00:00+01:00');
    expect(entries.find((e) => e.kind === 'invitations_sent')!.params.event_start).toBe('2026-12-23T21:00:00+01:00');
  });

  it('shows an event whose original is still being removed as "deleting"', async () => {
    const cal = await maybeCalendar();
    g.put(cal, ev('m1', 'Maybe concert', 23, 20));
    await nextCheck();
    await later(6 * 60_000);
    await later(2 * 60_000);
    const maybe = await sourceByKind('maybe', 'Maybe');
    const { events: before } = await api(`/sources/${maybe.id}/events`);
    expect(before).toHaveLength(1);
    expect(before[0].state).not.toBe('deleting');
    // A deletion cut short (Google didn't confirm yet) leaves the item in "deleting".
    core.sql.run(`UPDATE inv_items SET maybe_state = 'deleting' WHERE id = ?`, before[0].id);
    const { events: rows } = await api(`/sources/${maybe.id}/events`);
    expect(rows).toEqual([expect.objectContaining({ id: before[0].id, title: 'Maybe concert', state: 'deleting', reason: null, actions: [] })]);
    expect((await api(`/sources/${maybe.id}/events?state=deleting`)).events).toHaveLength(1);
  });

  it('keeps the original while the invitation is not confirmed in the main calendar', async () => {
    await call('PATCH', '/invitations/config', { invite_address: 'elsewhere@example.org' }); // never lands in MAIN
    const cal = await maybeCalendar();
    g.put(cal, ev('m2', 'Unconfirmed', 23, 20));
    await nextCheck();
    await later(2 * 60_000);
    await later(6 * 60_000);
    expect(live(copies())).toHaveLength(1);
    expect(g.calendar(cal).events.get('m2')!.event.status).toBe('confirmed');
  });

  it('leaves events with other guests alone and asks; "convert anyway" invites but keeps their event', async () => {
    const cal = await maybeCalendar();
    g.put(cal, ev('m3', 'Dinner with Sam', 23, 19, { attendees: [{ email: 'sam@example.net' }, { email: MAIN, self: true }] }));
    await nextCheck();
    expect(copies()).toHaveLength(0);
    const item = core.needsYou.open().find((i) => i.kind === 'maybe_has_guests');
    expect(item).toBeTruthy();
    expect(JSON.stringify(item)).not.toContain('Dinner');
    expect(item!.params.event_start).toBe('2026-12-23T20:00:00+01:00'); // 19:00 UTC, Berlin offset

    // Moved while the question is open: the item follows.
    g.put(cal, ev('m3', 'Dinner with Sam', 23, 20, { attendees: [{ email: 'sam@example.net' }, { email: MAIN, self: true }] }));
    await nextCheck();
    expect(core.needsYou.get(item!.id)!.params.event_start).toBe('2026-12-23T21:00:00+01:00');

    expect((await call('POST', `/needs-you/${item!.id}/convert-anyway`)).status).toBe(200);
    await settle();
    await later(2 * 60_000);
    expect(live(copies())).toHaveLength(1);
    expect(g.calendar(cal).events.get('m3')!.event.status).toBe('confirmed');
    expect(core.needsYou.open().some((i) => i.kind === 'maybe_has_guests')).toBe(false);
  });

  it('a dismissed guest event is not raised again', async () => {
    const cal = await maybeCalendar();
    g.put(cal, ev('m4', 'Team lunch', 23, 12, { attendees: [{ email: 'boss@example.net' }] }));
    await nextCheck();
    const item = core.needsYou.open().find((i) => i.kind === 'maybe_has_guests')!;
    await call('POST', `/needs-you/${item.id}/dismiss`);
    await later(24 * HOUR);
    expect(core.needsYou.open().some((i) => i.kind === 'maybe_has_guests')).toBe(false);
  });
});

describe('iCal links and regular events', () => {
  const FEED = 'https://events.example.org/feed.ics';
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Kiez Kino', 'X-WR-TIMEZONE:Europe/Berlin',
    'BEGIN:VEVENT', 'UID:one@kiez', 'DTSTART;TZID=Europe/Berlin:20261228T190000', 'DURATION:PT2H',
    'SUMMARY:Queer film night\\, part 1', 'LOCATION:Kino', 'URL:https://kiez.example/1', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly@kiez', 'DTSTART:20261230T180000Z', 'DTEND:20261230T200000Z',
    'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Board games', 'DESCRIPTION:Details at https://kiez.example/games', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:gone@kiez', 'DTSTART:20261229T180000Z', 'DTEND:20261229T190000Z', 'STATUS:CANCELLED', 'SUMMARY:Gone', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  it('relays a feed, series passed through as RRULE', async () => {
    g.feeds.set(FEED, { body: ics });
    const res = await call('POST', '/sources', { kind: 'ical', url: 'webcal://events.example.org/feed.ics' });
    expect(res.status).toBe(201);
    await settle();
    const list = live(copies()).sort((a, b) => (a.summary! < b.summary! ? -1 : 1));
    expect(list.map((c) => c.summary)).toEqual(['Board games', 'Queer film night, part 1']);
    expect(list[0]!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=3']);
    expect(list[0]!.description).toBe('https://kiez.example/games');
    expect(list[1]!.start).toEqual({ dateTime: '2026-12-28T19:00:00', timeZone: 'Europe/Berlin' });
    expect(list[1]!.end).toEqual({ dateTime: '2026-12-28T21:00:00', timeZone: 'Europe/Berlin' });

    // Polled again two hours later; a removed event is withdrawn.
    g.feeds.set(FEED, { body: ics.replace(/BEGIN:VEVENT\r\nUID:one@kiez[\s\S]*?END:VEVENT\r\n/, '') });
    await later(2 * HOUR + 1000);
    expect(live(copies()).map((c) => c.summary)).toEqual(['Board games']);
  });

  it('refuses a feed over the size cap and shows it as the source\'s health', async () => {
    g.feeds.set(FEED, { body: 'BEGIN:VCALENDAR\r\n' + 'X'.repeat(2 * 1024 * 1024 + 10) });
    const src = await jsonOf(call('POST', '/sources', { kind: 'ical', url: FEED }));
    await settle();
    const after = await api(`/sources/${src.id}`);
    expect(after.health).toMatchObject({ status: 'error', code: 'ical_too_large' });
  });

  it('creates a regular event as a series in Optional, which then becomes invitations', async () => {
    const res = await call('POST', '/regular-events', {
      title: 'Bar night', place: 'Bar', first_date: '2027-01-08', start_time: '20:00', duration_minutes: 180,
      repeat: { kind: 'monthly_nth_weekday' }, end_date: '2027-06-30',
    });
    expect(res.status).toBe(202);
    expect((await jsonOf(res)).rrule).toBe('RRULE:FREQ=MONTHLY;BYDAY=2FR;UNTIL=20270630T235959Z');
    await settle();
    const made = live(events(OPTIONAL));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ summary: 'Bar night', start: { dateTime: '2027-01-08T20:00:00', timeZone: 'Europe/Berlin' } });
    expect(core.sql.one<{ sealed: string }>('SELECT sealed FROM inv_regular')!.sealed).toBe('');
    expect(live(copies()).map((c) => c.summary)).toEqual(['Bar night']);
  });

  it('validates the regular event form field by field', async () => {
    const bad = await call('POST', '/regular-events', { title: 'x', first_date: '2027-01-08', start_time: '25:00', duration_minutes: 60, repeat: { kind: 'weekly' } });
    expect(await jsonOf(bad)).toEqual({ error: { code: 'invalid', field: 'start_time' } });
  });
});

describe('privacy', () => {
  it('keeps titles, places, calendar names and URLs out of the database except inside sealed values', async () => {
    g.put(LUMA, ev('x1', 'Therapy group', 23, 18, { location: 'Secret Street 1', description: 'https://secret.example/e' }));
    g.feeds.set('https://private-feed.example/f.ics', { body: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20261224T180000Z\r\nSUMMARY:Hidden gathering\r\nEND:VEVENT\r\nEND:VCALENDAR' });
    await call('POST', '/sources', { kind: 'ical', url: 'https://private-feed.example/f.ics' });
    const luma = await sourceByKind('calendar', 'Luma');
    await call('PATCH', `/sources/${luma.id}`, { overrides: { mute_words: ['karaoke'] } });
    await nextCheck();
    await later(3 * 60_000);
    expect(live(copies()).length).toBeGreaterThanOrEqual(2);

    const tables = core.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
    const dump = JSON.stringify(tables.map((t) => core.sql.all(`SELECT * FROM ${t.name}`)));
    for (const secret of ['Therapy', 'Secret Street', 'secret.example', 'Hidden gathering', 'private-feed', 'Luma', LUMA, 'karaoke', MAIN, 'Maybe']) {
      expect(dump).not.toContain(secret);
    }
  });
});

describe('review fixes', () => {
  it('a week of a series that becomes filtered is cancelled in the copy, and stays so', async () => {
    const luma = await sourceByKind('calendar', 'Luma');
    g.put(LUMA, ev('s3', 'Choir', 22, 18, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] }));
    await nextCheck();
    g.put(LUMA, { ...ev('s3_20261229T180000Z', 'Choir webinar', 29, 18), recurringEventId: 's3', originalStartTime: { dateTime: at(29, 18) } });
    await call('PATCH', `/sources/${luma.id}`, { overrides: { mute_words: ['webinar'] } });
    await nextCheck();
    const copyId = copies()[0]!.id;
    const week = () => g.calendar(SENDER).events.get(`${copyId}_20261229T180000Z`)?.event;
    expect(week()?.status).toBe('cancelled');
    const patches = g.count((r) => r.method === 'PATCH' && r.url.includes(`${copyId}_20261229`));
    await nextCheck();
    await later(24 * HOUR);
    expect(week()?.status).toBe('cancelled');
    expect(g.count((r) => r.method === 'PATCH' && r.url.includes(`${copyId}_20261229`))).toBe(patches);
  });

  it('"convert anyway": deleting the original later doesn\'t cancel the invitation', async () => {
    const cal = (await api('/invitations/config')).maybe_calendar;
    g.put(cal, ev('m5', 'Dinner with Kim', 23, 19, { attendees: [{ email: 'kim@example.net' }, { email: MAIN, self: true }] }));
    await nextCheck();
    const item = core.needsYou.open().find((i) => i.kind === 'maybe_has_guests')!;
    await call('POST', `/needs-you/${item.id}/convert-anyway`);
    await settle();
    await later(2 * 60_000);
    expect(live(copies())).toHaveLength(1);
    g.put(cal, { ...ev('m5', 'Dinner with Kim', 23, 19), status: 'cancelled' });
    await nextCheck();
    await later(24 * HOUR);
    expect(live(copies())).toHaveLength(1);
  });

  it('a source that is also the relay calendar never copies its own copies', async () => {
    expect((await call('PATCH', '/invitations/config', { relay_calendar: LUMA })).status).toBe(200);
    g.put(LUMA, ev('p1', 'Party', 23, 19));
    for (let i = 0; i < 4; i++) await nextCheck();
    expect(live(events(LUMA)).map((e) => e.summary)).toEqual(['Party', 'Party']); // the event and one copy
  });

  it('replacing the sender account reads its list as a first read again', async () => {
    const other = { sub: '4004', email: 'third@example.com' };
    g.primaryOf.set(other.sub, 'third@example.com');
    g.calendarLists.set(other.sub, [
      { id: 'third@example.com', summary: 'third', accessRole: 'owner', primary: true },
      { id: 'own-stuff@group.calendar.google.com', summary: 'Own stuff', accessRole: 'owner' },
    ]);
    const before = (await api('/sources')).sources.length;
    const res = await link(core, g, session, 'sender', other, { replace: true });
    expect(res.headers.get('Location')).toBe('/settings?linked=sender');
    await settle();
    const after = (await api('/sources')).sources as Array<{ name: string }>;
    expect(after).toHaveLength(before); // its own calendars aren't auto-added
    expect((await api('/invitations/config')).optional_calendar).toBeNull();
  });
});
