import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import { SYNC_INTERVAL_MS } from '../src/brain/brain-core';
import { openJson } from '../src/crypto/seal';
import type { CalendarEvent } from '../src/google/types';
import { FEATURES } from '../src/features';
import { installationIso } from '../src/push/notify';
import { eventLinkKey, findEventLink } from '../src/invitations/dup';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn } from './flows';

/** Build step 6: health pushes (PLAN 6.8), travel info in invitations (6.1), the duplicate guard (2.3). */
const MAIN = NEW_ACCOUNT.email;
const SENDER = OLD_ACCOUNT.email;
const LUMA = 'luma@import.calendar.google.com';
const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office Tower, Berlin';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
const cookie = () => `__Host-ch_session=${session}`;
const api = (path: string) => jsonOf(get(core, `/api/v1${path}`, cookie()));
const call = (method: string, path: string, body?: unknown) => send(core, method, `/api/v1${path}`, cookie(), body);

async function settle(): Promise<void> {
  for (let i = 0; i < 300; i++) {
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
const nextCheck = () => later(SYNC_INTERVAL_MS);

function at(day: number, hour: number): string {
  return new Date(Date.UTC(2026, 11, day, hour)).toISOString().replace('.000', '');
}
function ev(id: string, summary: string, day: number, hour: number, extra: Partial<CalendarEvent> = {}): Partial<CalendarEvent> & { id: string } {
  return { id, summary, start: { dateTime: at(day, hour) }, end: { dateTime: at(day, hour + 2) }, updated: new Date(clock.t - HOUR).toISOString(), ...extra };
}
const events = (calendarId: string) => [...g.calendar(calendarId).events.values()].map((e) => e.event);
const copies = () => events(SENDER).filter((e) => e.id.startsWith('ch') && !e.recurringEventId);
const liveCopies = () => copies().filter((e) => e.status !== 'cancelled');
const copyOf = (summary: string) => copies().find((e) => e.summary === summary);

/** Holds pushes in the outbox (quiet all day) so their payloads can be read. */
async function holdPushes(): Promise<void> {
  expect((await call('PATCH', '/notifications', { quiet_hours: { from: '00:00', to: '23:59' } })).status).toBe(200);
}
async function outbox(): Promise<Array<Record<string, unknown>>> {
  const rows = core.sql.all<{ id: number; payload_sealed: string }>('SELECT id, payload_sealed FROM push_outbox ORDER BY id');
  return Promise.all(rows.map((r) => openJson<Record<string, unknown>>(core.keys, r.payload_sealed, `push_outbox/${r.id}`)));
}

async function setup(opts: { travel?: boolean } = {}): Promise<void> {
  g = new FakeGoogle();
  clock = new Clock(); // 2026-12-21 12:00 UTC, a Monday
  g.now = clock.now;
  g.maps.place(HOME, 52.52, 13.405);
  g.maps.place(OFFICE, 52.5, 13.3);
  g.primaryOf.set(NEW_ACCOUNT.sub, MAIN);
  g.primaryOf.set(OLD_ACCOUNT.sub, SENDER);
  g.calendarLists.set(OLD_ACCOUNT.sub, [
    { id: SENDER, summary: SENDER, accessRole: 'owner', primary: true },
    { id: LUMA, summary: 'Luma', accessRole: 'reader' },
  ]);
  g.calendarLists.set(NEW_ACCOUNT.sub, [{ id: MAIN, summary: MAIN, accessRole: 'owner', primary: true }]);
  ({ core } = await makeCore({
    fetch: g.fetch, clock, env: { GOOGLE_MAPS_API_KEY: 'maps-key' },
    features: FEATURES, // as deployed: invitations get travel info from the travel feature
  }));
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  await link(core, g, session, 'sender', OLD_ACCOUNT);
  await settle();
  if (opts.travel !== false) {
    expect((await call('PATCH', '/travel', { home_address: HOME })).status).toBe(200);
    await settle();
  }
}

describe('health push (PLAN 6.8)', () => {
  beforeEach(() => setup());

  it('one push per new health item, without titles or emails; none for other kinds or repeats', async () => {
    await holdPushes();
    core.needsYou.add('connection_broken', { role: 'sender' });
    core.needsYou.add('connection_broken', { role: 'sender' }); // the same open item
    core.needsYou.add('maybe_has_guests', { source_id: 's', event_id: 'e' }); // not a health kind
    await settle();
    const sent = await outbox();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'health', problem: 'connection_broken', role: 'sender' });
    expect(JSON.stringify(sent[0])).not.toMatch(/@/);
  });

  it('a job that dies again under the same key updates its item and does not push again', async () => {
    await holdPushes();
    // As the brain does when a job dies again under the same key (brain-core jobDied).
    const id1 = core.needsYou.add('job_failed', { job_id: 1, job_kind: 'invitations.sync_source', code: 'google_error' });
    core.needsYou.setParams(id1, { job_id: 2, job_kind: 'invitations.sync_source', code: 'google_error' });
    await settle();
    expect((await outbox()).filter((p) => p.problem === 'job_failed')).toHaveLength(1);
  });

  it('respects the health switch, and skips an item resolved before the push went out', async () => {
    await holdPushes();
    expect((await call('PATCH', '/notifications', { kinds: { health: false } })).status).toBe(200);
    core.needsYou.add('connection_broken', { role: 'main' });
    await settle();
    expect(await outbox()).toHaveLength(0);

    expect((await call('PATCH', '/notifications', { kinds: { health: true } })).status).toBe(200);
    const id = core.needsYou.add('source_stale', { source_id: 'abc' });
    core.needsYou.resolve(id);
    await settle();
    expect(await outbox()).toHaveLength(0);
  });

  it('a feed that turns invalid raises source_error once; a good read resolves it', async () => {
    await holdPushes();
    const FEED = 'https://events.example.org/feed.ics';
    g.feeds.set(FEED, { body: 'not a calendar' });
    const src = await jsonOf(call('POST', '/sources', { kind: 'ical', url: FEED }));
    const firstFailure = clock.t;
    await settle();
    await later(2 * HOUR + 1000); // polled again, still broken
    const items = core.needsYou.open().filter((i) => i.kind === 'source_error');
    // `since`: when the failure began, with the installation's offset (Berlin, winter: +01:00).
    expect(items).toMatchObject([{ params: { source_id: src.id, code: 'ical_invalid', since: installationIso(core.sql, firstFailure) } }]);
    expect(String(items[0]!.params.since)).toMatch(/\+01:00$/);
    expect((await outbox()).filter((p) => p.problem === 'source_error')).toHaveLength(1);

    g.feeds.set(FEED, { body: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR' });
    await later(2 * HOUR + 1000);
    expect(core.needsYou.open().filter((i) => i.kind === 'source_error')).toHaveLength(0);
  });

  it('a source not read for two days raises source_stale once per stale spell', async () => {
    await holdPushes();
    const luma = (await api('/sources')).sources.find((s: { name: string }) => s.name === 'Luma');
    const lastRead = clock.t - 3 * DAY;
    const daily = async () => {
      core.sql.run('UPDATE inv_sources SET last_synced_at = ? WHERE id = ?', lastRead, luma.id);
      core.jobs.enqueue('invitations.daily', {}, { key: 'inv:daily' });
      await settle();
    };
    await daily();
    expect((await outbox()).filter((p) => p.problem === 'source_stale')).toMatchObject([{ source_id: luma.id }]);
    // The item says since when: the last good read.
    const raised = core.sql.all<{ params: string }>(`SELECT params FROM needs_you WHERE kind = 'source_stale'`).map((r) => JSON.parse(r.params));
    expect(raised).toEqual([{ source_id: luma.id, since: installationIso(core.sql, lastRead) }]);
    // The daily job's own re-read succeeded, which resolves it.
    expect(core.needsYou.open().filter((i) => i.kind === 'source_stale')).toHaveLength(0);

    // Same spell (same last good read): not raised again.
    await daily();
    expect((await outbox()).filter((p) => p.problem === 'source_stale')).toHaveLength(1);
  });
});

describe('travel info in invitations (PLAN 6.1)', () => {
  const LINK = 'https://lu.ma/meetup1';
  const sentPatches = () => g.count((r) => r.method === 'PATCH' && r.url.includes("/calendars/primary/events/"));
  const lumaSource = async () => (await api('/sources')).sources.find((s: { name: string }) => s.name === 'Luma');

  beforeEach(async () => {
    await setup();
    g.maps.transitMinutes.set(`${HOME}→${OFFICE}`, 32);
  });

  it('adds travel time and clashes; recomputes when going events change, writing only the description', async () => {
    g.put(MAIN, { id: 'w1', summary: 'Work', location: OFFICE, start: { dateTime: at(23, 17) }, end: { dateTime: at(23, 19) } });
    g.put(LUMA, ev('e1', 'Meetup', 23, 18, { location: OFFICE, description: `Join at ${LINK}` }));
    await nextCheck();
    expect(copyOf('Meetup')!.description).toBe(`${LINK}\n\n≈ 32 min by transit from home · clashes with: Work`);

    // Nothing changed: no writes, however often it checks.
    const before = sentPatches();
    await nextCheck();
    await later(5 * 60_000);
    expect(sentPatches()).toBe(before);

    // An unrelated change in the main calendar: recomputed, same line, no write.
    g.put(MAIN, { id: 'w2', summary: 'Dentist', location: OFFICE, start: { dateTime: at(28, 9) }, end: { dateTime: at(28, 10) } });
    await nextCheck();
    await later(5 * 60_000);
    expect(sentPatches()).toBe(before);

    // Work moves away: the clash goes, only the description is written.
    const start = copyOf('Meetup')!.start;
    g.put(MAIN, { id: 'w1', summary: 'Work', location: OFFICE, start: { dateTime: at(24, 17) }, end: { dateTime: at(24, 19) } });
    await nextCheck();
    await later(5 * 60_000);
    expect(copyOf('Meetup')!.description).toBe(`${LINK}\n\n≈ 32 min by transit from home`);
    expect(copyOf('Meetup')!.start).toEqual(start);
    expect(sentPatches()).toBe(before + 1);

    // A day later, unchanged: still no write.
    await later(DAY);
    expect(sentPatches()).toBe(before + 1);

    // Switched off for the source: the line goes.
    const luma = await lumaSource();
    expect((await call('PATCH', `/sources/${luma.id}`, { overrides: { add_travel_info: false } })).status).toBe(200);
    await settle();
    await later(2 * 60_000);
    expect(copyOf('Meetup')!.description).toBe(LINK);
  });

  it('the default template has it on; series and online events get no travel time', async () => {
    const { templates } = await api('/templates');
    expect(templates.find((t: { is_default: boolean }) => t.is_default).rules.add_travel_info).toBe(true);
    g.put(LUMA, ev('s1', 'Weekly', 23, 18, { location: OFFICE, description: LINK, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] }));
    g.put(LUMA, ev('o1', 'Webinar', 24, 18, { location: 'https://zoom.us/j/1', description: 'https://lu.ma/web1' }));
    await nextCheck();
    await later(2 * 60_000);
    expect(copyOf('Weekly')!.description).toBe(LINK);
    expect(copyOf('Webinar')!.description).toBe('https://lu.ma/web1');
  });
});

describe('travel info without travel set up', () => {
  beforeEach(() => setup({ travel: false }));

  it('no home address: no line, no lookups', async () => {
    g.put(LUMA, ev('e1', 'Meetup', 23, 18, { location: OFFICE, description: 'https://lu.ma/meetup1' }));
    await nextCheck();
    await later(2 * 60_000);
    expect(copyOf('Meetup')!.description).toBe('https://lu.ma/meetup1');
    expect(g.maps.count('routes')).toBe(0);
  });
});

describe('duplicate guard (PLAN 2.3)', () => {
  beforeEach(() => setup({ travel: false }));

  it('normalizes Luma and Partiful event links only', () => {
    expect(eventLinkKey('https://lu.ma/Party42')).toBe('luma:party42');
    expect(eventLinkKey('https://www.luma.com/party42?tk=abc#x')).toBe('luma:party42');
    expect(eventLinkKey('https://luma.com/event/manage/evt-AbC123')).toBe('luma:evt-abc123');
    expect(eventLinkKey('https://lu.ma/calendar/cal-1')).toBeNull();
    expect(eventLinkKey('https://lu.ma/discover')).toBeNull();
    expect(eventLinkKey('https://partiful.com/e/XyZ9?c=1')).toBe('partiful:e/xyz9');
    expect(eventLinkKey('https://partiful.com/u/someone')).toBeNull();
    expect(eventLinkKey('https://example.com/party42')).toBeNull();
    expect(findEventLink('Venue', 'See https://example.com and https://lu.ma/party42.')).toBe('luma:party42');
    expect(findEventLink('https://lu.ma/ai-berlin', 'https://luma.com/event/evt-x1')).toBe('luma:evt-x1');
  });

  it('withdraws the copy while a real invitation for the same event exists, and brings it back after', async () => {
    g.put(LUMA, ev('p1', 'Party', 23, 19, { location: 'Club', description: 'Details: https://lu.ma/party42' }));
    g.put(LUMA, ev('p2', 'Other party', 24, 19, { location: 'Club', description: 'https://lu.ma/other1' }));
    g.put(LUMA, ev('p3', 'Same link, other day', 30, 19, { location: 'Club', description: 'https://lu.ma/party42' }));
    await nextCheck();
    expect(copyOf('Party')?.status).not.toBe('cancelled');

    // Luma's own invitation arrives in the main calendar (organizer: not you, not the sender).
    const real = {
      id: 'luma-real-1', summary: 'Party', location: 'Club', description: 'Get up-to-date information at: https://luma.com/party42?tk=x',
      organizer: { email: 'calendar-invite@lu.ma' }, attendees: [{ email: MAIN, self: true, responseStatus: 'accepted' as const }],
      start: { dateTime: at(23, 19) }, end: { dateTime: at(23, 21) },
    };
    g.put(MAIN, real);
    await nextCheck();
    await later(5 * 60_000);
    expect(copyOf('Party')!.status).toBe('cancelled');
    expect(copyOf('Other party')!.status).not.toBe('cancelled');
    expect(copyOf('Same link, other day')!.status).not.toBe('cancelled'); // e.g. a group page
    const luma = (await api('/sources')).sources.find((s: { name: string }) => s.name === 'Luma');
    const { events: rows } = await api(`/sources/${luma.id}/events?state=withdrawn_duplicate`);
    expect(rows).toMatchObject([{ title: 'Party', state: 'withdrawn_duplicate', reason: { code: 'duplicate_withdrawn' } }]);
    const entries: Array<{ kind: string; counts: Record<string, number>; params: Record<string, unknown> }> = (await api('/activity')).entries;
    expect(entries.find((e) => e.kind === 'duplicate_withdrawn')).toMatchObject({ counts: { events: 1 }, params: { event_start: '2026-12-23T20:00:00+01:00' } });
    // The withdrawal of that one copy names it too; the first send (three events) doesn't.
    const sent = entries.filter((e) => e.kind === 'invitations_sent');
    expect(sent[0]).toMatchObject({ counts: { cancelled: 1 }, params: { event_start: '2026-12-23T20:00:00+01:00' } });
    expect(sent[sent.length - 1]!.counts.created).toBe(3);
    expect(sent[sent.length - 1]!.params.event_start).toBeUndefined();

    // The real invitation goes away: the copy comes back.
    g.put(MAIN, { ...real, status: 'cancelled' });
    await nextCheck();
    await later(5 * 60_000);
    expect(copyOf('Party')!.status).not.toBe('cancelled');
  });

  it('ignores events you organized yourself and the copies themselves', async () => {
    g.put(LUMA, ev('p1', 'Party', 23, 19, { description: 'https://lu.ma/party42' }));
    g.put(MAIN, {
      id: 'mine', summary: 'Party (my note)', description: 'https://lu.ma/party42', organizer: { email: MAIN, self: true },
      start: { dateTime: at(23, 19) }, end: { dateTime: at(23, 21) },
    });
    await nextCheck();
    await later(5 * 60_000);
    expect(copyOf('Party')!.status).not.toBe('cancelled');
  });
});
