import { describe, it, expect, beforeEach } from 'vitest';
import { BrainCore, SYNC_INTERVAL_MS } from '../src/brain/brain-core';
import { AppError } from '../src/brain/errors';
import type { Feature, WatchedCalendar } from '../src/brain/features';
import { restore, softDelete, SIDE_EFFECT_DELAY_MS } from '../src/brain/trash';
import { json } from '../src/api/http';
import { sanitize } from '../src/log';
import { b64urlEncode } from '../src/util/encoding';
import { FakeGoogle } from './fake-google';
import { Clock, FakeAlarm, makeCore, nodeSql, testEnv } from './helpers';
import { get, link, NEW_ACCOUNT, OLD_ACCOUNT, send, signIn, jsonOf } from './flows';

/** A trivial feature: watches the main primary calendar, counts changes, has a route and a soft-deletable table. */
function echoFeature(seen: WatchedCalendar[]): Feature {
  return {
    name: 'echo',
    migrations: [{ id: 'echo/0001', sql: 'CREATE TABLE echo_items (id TEXT PRIMARY KEY, deleted_at INTEGER)' }],
    softDeleteTables: ['echo_items'],
    watches: () => [{ role: 'main', calendarId: 'primary' }],
    async onCalendarChanged(ctx, cal) {
      seen.push(cal);
      ctx.activity.add('echo_changed', { counts: { changes: 1 }, params: { role: cal.role } });
      ctx.jobs.enqueue('echo.work', { n: seen.length });
    },
    jobs: {
      'echo.work': async (ctx) => {
        await ctx.google.listEvents('main', 'primary', { maxResults: '1' });
      },
      'echo.boom': async () => {
        throw new AppError('google_error', true, { http: 500 });
      },
      'echo.forget': async (ctx, payload) => {
        ctx.sql.run('DELETE FROM echo_items WHERE id = ?', String((payload as { id: string }).id));
      },
    },
    routes(r) {
      r.on('GET', '/api/v1/echo', () => json({ ok: true }));
    },
  };
}

let g: FakeGoogle;
let core: BrainCore;
let clock: Clock;
let alarm: FakeAlarm;
let seen: WatchedCalendar[];
let session: string;
const cookie = () => `__Host-ch_session=${session}`;

async function tick(times = 1) {
  for (let i = 0; i < times; i++) await core.alarm();
}

beforeEach(async () => {
  g = new FakeGoogle();
  seen = [];
  ({ core, clock, alarm } = await makeCore({ fetch: g.fetch, features: [echoFeature(seen)] }));
  session = await signIn(core, g);
});

describe('the brain', () => {
  it('watches calendars once linked, tells the feature about changes, and checks again 15 minutes later', async () => {
    g.put('primary', { id: 'a' });
    await link(core, g, session, 'main', NEW_ACCOUNT);
    expect(alarm.at).toBe(clock.t); // linking set the alarm

    await tick(3);
    expect(seen).toEqual([{ role: 'main', calendarId: 'primary' }]);
    expect(core.jobs.depth()).toBe(1); // the next check
    expect(alarm.at).toBe(clock.t + SYNC_INTERVAL_MS);

    clock.advance(SYNC_INTERVAL_MS);
    await tick();
    expect(seen).toHaveLength(1); // nothing changed

    g.put('primary', { id: 'b' });
    clock.advance(SYNC_INTERVAL_MS);
    await tick(2);
    expect(seen).toHaveLength(2);

    const activity = await jsonOf(get(core, '/api/v1/activity', cookie()));
    expect(await jsonOf(get(core, '/api/v1/log', cookie()))).toEqual(activity); // same page, blocker-proof path
    expect(activity.entries.map((e: { kind: string }) => e.kind)).toEqual(['echo_changed', 'echo_changed', 'connection_linked']);
  });

  it('only the alarm talks to Google: API requests never do', async () => {
    await link(core, g, session, 'main', NEW_ACCOUNT);
    const before = g.count((r) => r.url.includes('/calendar/v3/'));
    for (const path of ['/api/v1/status', '/api/v1/connections', '/api/v1/system', '/api/v1/activity', '/api/v1/echo']) {
      expect((await get(core, path, cookie())).status).toBe(200);
    }
    expect(g.count((r) => r.url.includes('/calendar/v3/'))).toBe(before);
  });

  it('stops a tick when its request budget is used up and continues on the next', async () => {
    const small = await makeCore({ fetch: g.fetch, features: [echoFeature(seen)], budgetPerTick: 2 });
    core = small.core;
    session = await signIn(core, g);
    await link(core, g, session, 'main', NEW_ACCOUNT);
    for (let i = 0; i < 5; i++) core.jobs.enqueue('echo.work', {});
    await core.alarm();
    const runs = core.sql.all<{ requests_used: number }>('SELECT requests_used FROM runs ORDER BY id DESC LIMIT 1');
    expect(runs[0]!.requests_used).toBe(2);
    expect(small.alarm.at).toBe(small.clock.t); // more is due now
  });

  it('retries a failing job with backoff, then raises a "needs you" item that can retry it', async () => {
    core.jobs.enqueue('echo.boom', {}, { maxAttempts: 2 });
    await tick();
    expect(core.needsYou.open()).toHaveLength(0);
    clock.advance(60_000);
    await tick();
    const items = core.needsYou.open();
    expect(items).toMatchObject([{ kind: 'job_failed', params: { job_kind: 'echo.boom', code: 'google_error' } }]);
    const status = await jsonOf(get(core, '/api/v1/status', cookie()));
    expect(status.errors).toBe(1);
    expect((await send(core, 'POST', `/api/v1/needs-you/${items[0]!.id}/retry`, cookie())).status).toBe(200);
    expect(core.jobs.depth()).toBe(1);
    expect(core.needsYou.open()).toHaveLength(0);
  });

  it('marks a revoked Google grant as needing a reconnect instead of retrying', async () => {
    await link(core, g, session, 'main', NEW_ACCOUNT);
    g.revokedRefreshTokens.add(`rt-${NEW_ACCOUNT.sub}`);
    core.connections.invalidate('main');
    core.jobs.enqueue('echo.work', {});
    await tick(3);
    const { connections } = await jsonOf(get(core, '/api/v1/connections', cookie()));
    expect(connections[0]).toMatchObject({ role: 'main', status: 'needs_reconnect', last_error_code: 'token_revoked' });
    expect(core.needsYou.open().map((i) => i.kind)).toContain('connection_broken');

    const reconnect = await jsonOf(send(core, 'POST', '/api/v1/connections/main/reconnect', cookie()));
    expect(new URL(reconnect.url).searchParams.get('login_hint')).toBe(NEW_ACCOUNT.email);
    g.revokedRefreshTokens.clear();
    await link(core, g, session, 'main', NEW_ACCOUNT);
    expect(core.needsYou.open().map((i) => i.kind)).not.toContain('connection_broken');
  });

  it('forgets a reconnect abandoned on Google\'s pages once its sign-in could no longer finish', async () => {
    await link(core, g, session, 'main', NEW_ACCOUNT);
    await send(core, 'POST', '/api/v1/connections/main/reconnect', cookie());
    const view = async () => (await jsonOf(get(core, '/api/v1/connections', cookie()))).connections[0];
    expect(await view()).toMatchObject({ status: 'ok', pending: { kind: 'reconnect' } });
    clock.advance(16 * 60_000);
    expect(await view()).toMatchObject({ status: 'ok', pending: null });
    expect(core.connections.get('main')!.pending_kind).toBeNull(); // cleared, not just hidden
  });

  it('the "reconnect" action of a broken connection starts the link from a POST', async () => {
    await link(core, g, session, 'main', NEW_ACCOUNT);
    core.needsYou.add('connection_broken', { role: 'main' });
    const [item] = core.needsYou.open();
    const res = await send(core, 'POST', `/api/v1/needs-you/${item!.id}/reconnect`, cookie());
    expect(res.headers.getSetCookie().join()).toContain('__Host-ch_oauth=');
    expect(new URL((await jsonOf(res)).url).searchParams.get('login_hint')).toBe(NEW_ACCOUNT.email);
  });

  it('tells features about a change again when telling them failed the first time', async () => {
    let calls = 0;
    const flaky: Feature = {
      name: 'flaky',
      watches: () => [{ role: 'main', calendarId: 'primary' }],
      async onCalendarChanged() {
        calls++;
        if (calls === 1) throw new AppError('google_error', true, { http: 500 });
      },
    };
    const c = await makeCore({ fetch: g.fetch, features: [flaky] });
    g.put('primary', { id: 'a' });
    await link(c.core, g, await signIn(c.core, g), 'main', NEW_ACCOUNT);
    await c.core.alarm();
    expect(calls).toBe(1);
    c.clock.advance(60_000); // the check's retry; Google has nothing new by now
    await c.core.alarm();
    expect(calls).toBe(2);
    c.clock.advance(SYNC_INTERVAL_MS);
    await c.core.alarm();
    expect(calls).toBe(2); // acknowledged: no change, no call
  });

  it('a job that keeps crashing the tick backs off and dies instead of blocking the queue', async () => {
    core.jobs.enqueue('echo.forget', { id: 'x' }, { maxAttempts: 2 });
    const crashed = core.jobs.claimNext()!; // the tick dies inside this job
    core.jobs.enqueue('echo.forget', { id: 'y' });
    await tick();
    expect(core.jobs.get(crashed.id)).toMatchObject({ status: 'queued', attempts: 1, last_error_code: 'internal_error' });
    expect(core.jobs.depth()).toBe(1); // the other job ran
    clock.advance(60_000);
    core.jobs.claimNext(); // crashes again
    await tick();
    expect(core.jobs.get(crashed.id)!.status).toBe('dead');
    expect(core.needsYou.open()).toMatchObject([{ kind: 'job_failed', params: { job_kind: 'echo.forget', code: 'internal_error' } }]);
  });

  it('stops checking a calendar that is gone, with one "needs you" item, until retried', async () => {
    await link(core, g, session, 'main', NEW_ACCOUNT);
    g.deletedCalendars.add('primary');
    await tick();
    const dead = () => core.sql.one<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'dead'`)!.n;
    expect(dead()).toBe(1);
    expect(core.needsYou.open()).toHaveLength(1);
    for (let h = 0; h < 3; h++) {
      clock.advance(3600_000);
      await core.nudge(); // the hourly cron
      await tick();
    }
    expect(dead()).toBe(1);
    expect(core.needsYou.open()).toHaveLength(1);
    expect(core.jobs.list().some((j) => j.kind === 'core.sync.check' && j.status === 'queued')).toBe(false);

    // Retry while it's still gone: dies again, still one item and one dead job.
    let [item] = core.needsYou.open();
    await send(core, 'POST', `/api/v1/needs-you/${item!.id}/retry`, cookie());
    await tick();
    expect(dead()).toBe(1);
    expect(core.needsYou.open()).toHaveLength(1);

    // Back again: a retry resumes the regular checks.
    g.deletedCalendars.clear();
    [item] = core.needsYou.open();
    await send(core, 'POST', `/api/v1/needs-you/${item!.id}/retry`, cookie());
    await tick();
    expect(dead()).toBe(0);
    expect(core.jobs.list().some((j) => j.kind === 'core.sync.check' && j.status === 'queued')).toBe(true);
  });

  it('one "needs you" item for a keyed job that dies again and again', async () => {
    for (let i = 0; i < 3; i++) {
      core.jobs.enqueue('echo.boom', {}, { key: 'boom', maxAttempts: 1 });
      await tick();
    }
    expect(core.needsYou.open()).toHaveLength(1);
    expect(core.sql.one<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'dead'`)!.n).toBe(1);
  });

  it('an older alarm update never overwrites an earlier alarm set meanwhile', async () => {
    const gates: Array<() => void> = [];
    class GatedAlarm extends FakeAlarm {
      override async get() {
        await new Promise<void>((r) => gates.push(r));
        return this.at;
      }
    }
    const gated = new GatedAlarm();
    const c = new BrainCore({ sql: nodeSql(), env: await testEnv(), alarm: gated, fetch: g.fetch, now: clock.now });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    c.jobs.enqueue('x', {}, { dueAt: clock.t + SYNC_INTERVAL_MS });
    const a = c.ensureAlarm(); // e.g. GET /status, waiting on getAlarm()
    await flush();
    c.jobs.enqueue('y', {}); // e.g. a retry: due now
    const b = c.ensureAlarm();
    await flush();
    while (gates.length) {
      gates.pop()!(); // newest first
      await flush();
    }
    await Promise.all([a, b]);
    expect(gated.at).toBe(clock.t);
  });

  it('undo: a restore within the window cancels the delayed side effect', async () => {
    core.sql.run(`INSERT INTO echo_items (id) VALUES ('x')`);
    const now = clock.t;
    expect(softDelete(core.sql, core.jobs, now, 'echo_items', 'x', { kind: 'echo.forget', payload: { id: 'x' } })).toBe(true);
    expect(core.jobs.list()[0]!.due_at).toBe(now + SIDE_EFFECT_DELAY_MS);
    expect(restore(core.sql, core.jobs, now + 30_000, 'echo_items', 'x')).toBe(true);
    expect(core.jobs.depth()).toBe(0);

    softDelete(core.sql, core.jobs, clock.t, 'echo_items', 'x');
    clock.advance(25 * 3600_000);
    core.jobs.enqueue('core.maintenance', {});
    await tick();
    expect(core.sql.all('SELECT * FROM echo_items')).toHaveLength(0);
  });

  it('keeps no titles, emails or tokens in plain text anywhere in its database', async () => {
    g.put('primary', { id: 'a', summary: 'Therapy appointment', location: 'Secret Street 1' });
    await link(core, g, session, 'main', NEW_ACCOUNT);
    await link(core, g, session, 'sender', OLD_ACCOUNT);
    await tick(4);
    const tables = core.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
    const dump = JSON.stringify(tables.map((t) => core.sql.all(`SELECT * FROM ${t.name}`)));
    for (const secret of ['Therapy', 'Secret Street', NEW_ACCOUNT.email, OLD_ACCOUNT.email, 'rt-', 'at-', 'st:primary', 'primary"']) {
      expect(dump).not.toContain(secret);
    }
  });
});

describe('push', () => {
  async function subscribe() {
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey('raw', ua.publicKey)) as ArrayBuffer);
    return send(core, 'POST', '/api/v1/push/subscriptions', cookie(), {
      endpoint: 'https://fcm.googleapis.com/fcm/send/device1',
      keys: { p256dh: b64urlEncode(raw), auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))) },
    });
  }

  it('stores a subscription sealed and sends an encrypted test push', async () => {
    expect((await subscribe()).status).toBe(201);
    expect((await subscribe()).status).toBe(200); // same endpoint again
    expect(JSON.stringify(core.sql.all('SELECT * FROM push_subscriptions'))).not.toContain('device1');
    const res = await jsonOf(send(core, 'POST', '/api/v1/push/test', cookie(), {}));
    expect(res).toEqual({ status: 'delivered', push_service_status: 201, detail_code: null });
  });

  it('refuses a p256dh key that is not a point on P-256', async () => {
    const bad = new Uint8Array(65);
    bad[0] = 4;
    const res = await send(core, 'POST', '/api/v1/push/subscriptions', cookie(), {
      endpoint: 'https://fcm.googleapis.com/fcm/send/device1',
      keys: { p256dh: b64urlEncode(bad), auth: b64urlEncode(new Uint8Array(16)) },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'invalid', field: 'keys.p256dh' } });
  });

  it('two tabs subscribing the same device at once leave a readable subscription', async () => {
    const results = await Promise.all([subscribe(), subscribe()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(core.sql.all('SELECT * FROM push_subscriptions')).toHaveLength(1);
    const res = await jsonOf(send(core, 'POST', '/api/v1/push/test', cookie(), {}));
    expect(res.status).toBe('delivered');
  });

  it('drops a subscription the push service says is gone', async () => {
    await subscribe();
    g.pushStatus = 410;
    const res = await jsonOf(send(core, 'POST', '/api/v1/push/test', cookie(), {}));
    expect(res).toMatchObject({ status: 'gone', detail_code: 'subscription_expired' });
    expect(core.sql.all('SELECT * FROM push_subscriptions')).toHaveLength(0);
  });
});

describe('logging', () => {
  it('redacts anything that is not a number, boolean or short code', () => {
    expect(sanitize({ kind: 'echo.work', n: 3, ok: true, title: 'Therapy at Secret Street 1', email: 'a@b.c' }))
      .toEqual({ kind: 'echo.work', n: 3, ok: true, title: '[redacted]', email: '[redacted]' });
  });
});
