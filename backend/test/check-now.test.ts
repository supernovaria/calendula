import { describe, it, expect, beforeEach } from 'vitest';
import type { BrainCore } from '../src/brain/brain-core';
import { CHECK_NOW_INTERVAL_MS } from '../src/brain/brain-core';
import { invitationsFeature } from '../src/invitations';
import { FakeGoogle } from './fake-google';
import { Clock, makeCore } from './helpers';
import { get, jsonOf, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn } from './flows';

const MAIN = NEW_ACCOUNT.email;
const SENDER = OLD_ACCOUNT.email;
const LUMA = 'luma@import.calendar.google.com';

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let session: string;
const cookie = () => `__Host-ch_session=${session}`;
const api = (path: string) => jsonOf(get(core, `/api/v1${path}`, cookie()));
const call = (method: string, path: string, body?: unknown, origin?: string | null) =>
  origin === undefined ? send(core, method, `/api/v1${path}`, cookie(), body) : send(core, method, `/api/v1${path}`, cookie(), body, origin);

async function settle(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const due = core.jobs.earliestDueAt();
    if (due === null || due > clock.t) return;
    await core.alarm();
  }
  throw new Error('queue did not settle');
}

const dueNow = () => core.sql.all<{ dedupe_key: string | null }>(
  `SELECT dedupe_key FROM jobs WHERE status = 'queued' AND due_at <= ?`, clock.t).map((j) => j.dedupe_key ?? '');

beforeEach(async () => {
  g = new FakeGoogle();
  clock = new Clock();
  g.now = clock.now;
  g.primaryOf.set(NEW_ACCOUNT.sub, MAIN);
  g.primaryOf.set(OLD_ACCOUNT.sub, SENDER);
  g.calendarLists.set(OLD_ACCOUNT.sub, [
    { id: SENDER, summary: SENDER, accessRole: 'owner', primary: true },
    { id: LUMA, summary: 'Luma', accessRole: 'reader' },
  ]);
  g.calendarLists.set(NEW_ACCOUNT.sub, [{ id: MAIN, summary: MAIN, accessRole: 'owner', primary: true }]);
  ({ core } = await makeCore({ fetch: g.fetch, clock, features: [invitationsFeature()] }));
  session = await signIn(core, g);
  await link(core, g, session, 'main', NEW_ACCOUNT);
  await link(core, g, session, 'sender', OLD_ACCOUNT);
  await settle();
  clock.advance(60_000);
});

describe('POST /api/v1/check ("Check now")', () => {
  it('needs the app origin and a session', async () => {
    expect((await call('POST', '/check', undefined, null)).status).toBe(403);
    expect((await send(core, 'POST', '/api/v1/check', undefined)).status).toBe(401);
  });

  it('queues every watched calendar and source now, shows pending in /status until done', async () => {
    expect(dueNow()).toEqual([]);
    expect((await api('/status')).pending).toBeNull();

    const res = await call('POST', '/check');
    expect(res.status).toBe(202);
    expect(await jsonOf(res)).toEqual({ pending: { kind: 'check', since: clock.t } });

    const keys = dueNow();
    const watched = core.sql.all<{ calendar_key: string }>('SELECT calendar_key FROM calendar_sync').map((r) => `sync:${r.calendar_key}`);
    expect(watched.length).toBeGreaterThan(0);
    for (const k of watched) expect(keys).toContain(k);
    const { sources } = await api('/sources');
    for (const src of sources) expect(keys).toContain(`inv:sync:${src.id}`);
    expect(keys).toContain('inv:readback');
    expect(keys).toContain('core:reconcile');

    expect((await api('/status')).pending).toEqual({ kind: 'check', since: clock.t });
    await settle();
    expect((await api('/status')).pending).toBeNull();
  });

  it('runs at most once per 30 s; a second press gets the check under way (or null once it finished)', async () => {
    const since = clock.t;
    await call('POST', '/check');
    clock.advance(5_000);
    const queued = core.jobs.depth();
    expect(await jsonOf(call('POST', '/check'))).toEqual({ pending: { kind: 'check', since } });
    expect(core.jobs.depth()).toBe(queued);

    await settle();
    expect(await jsonOf(call('POST', '/check'))).toEqual({ pending: null });
    expect(dueNow()).toEqual([]);

    clock.advance(CHECK_NOW_INTERVAL_MS);
    expect(await jsonOf(call('POST', '/check'))).toEqual({ pending: { kind: 'check', since: clock.t } });
    expect(dueNow().length).toBeGreaterThan(0);
  });

  it('never calls Google in the request', async () => {
    const before = g.requests.length;
    await call('POST', '/check');
    expect(g.requests.length).toBe(before);
  });
});
