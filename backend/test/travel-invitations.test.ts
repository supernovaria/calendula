import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import { SYNC_INTERVAL_MS } from '../src/brain/brain-core';
import type { CalendarEvent } from '../src/google/types';
import { invitationsFeature } from '../src/invitations';
import { notificationsFeature } from '../src/push/notify';
import { travelFeature } from '../src/travel/feature';
import { TRAVEL_JOBS } from '../src/travel/run';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn } from './flows';

/** Travel blocks and invitations running side by side, as in production. */
const MAIN = NEW_ACCOUNT.email;
const SENDER = OLD_ACCOUNT.email;
const LUMA = 'luma@import.calendar.google.com';
const HOME = 'Home Street 1, Berlin';
const OFFICE = 'Office Tower, Berlin';

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
const cookie = () => `__Host-ch_session=${session}`;
const api = (path: string) => jsonOf(get(core, `/api/v1${path}`, cookie()));
const call = (method: string, path: string, body?: unknown) => send(core, method, `/api/v1${path}`, cookie(), body);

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

async function replan(): Promise<void> {
  core.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: 'travel:replan' });
  await settle();
}

function blocks(): CalendarEvent[] {
  const id = [...g.createdCalendars].find(([, s]) => s === 'Travel (🤖)')?.[0];
  if (!id) return [];
  return [...g.calendar(id).events.values()].map((e) => e.event).filter((e) => e.status !== 'cancelled');
}

function at(day: number, hour: number): string {
  return new Date(Date.UTC(2026, 11, day, hour)).toISOString().replace('.000', '');
}

beforeEach(async () => {
  g = new FakeGoogle();
  clock = new Clock(); // 2026-12-21 12:00 UTC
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
    features: [notificationsFeature, travelFeature, invitationsFeature()],
  }));
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  await link(core, g, session, 'sender', OLD_ACCOUNT);
  await settle();
  expect((await call('PATCH', '/travel', { home_address: HOME, buffer_minutes: 5 })).status).toBe(200);
  await settle();
});

describe('travel with invitations', () => {
  it('an unanswered invitation gets no travel block; once accepted it does', async () => {
    g.put(LUMA, { id: 'e1', summary: 'Meetup', location: OFFICE, start: { dateTime: at(23, 18) }, end: { dateTime: at(23, 20) } });
    await later(SYNC_INTERVAL_MS);
    const copy = [...g.calendar(MAIN).events.values()].map((e) => e.event).find((e) => e.summary === 'Meetup');
    expect(copy?.attendees?.find((a) => a.self)?.responseStatus).toBe('needsAction');

    await replan();
    expect(blocks()).toHaveLength(0);

    g.respond(MAIN, copy!.id, 'accepted');
    await replan();
    expect(blocks().length).toBeGreaterThan(0);
  });

  it('never reads the invitations\' Maybe calendar, even when it is chosen for travel', async () => {
    const maybe = (await api('/invitations/config')).maybe_calendar as string;
    expect(maybe).toBeTruthy();
    expect((await call('PATCH', '/travel', { calendars: ['primary', maybe] })).status).toBe(200);
    g.put(maybe, { id: 'm1', summary: 'Maybe gig', location: OFFICE, start: { dateTime: at(23, 18) }, end: { dateTime: at(23, 20) } });
    await replan();
    expect(blocks()).toHaveLength(0);
    expect(g.count((r) => r.method === 'GET' && r.url.includes(`/calendars/${encodeURIComponent(maybe)}/events?`) && r.url.includes('orderBy=startTime'))).toBe(0);

    // After conversion the invitation lands in the main calendar unanswered: still nothing.
    await later(SYNC_INTERVAL_MS);
    await later(10 * 60_000);
    await replan();
    expect(blocks()).toHaveLength(0);
  });
});
