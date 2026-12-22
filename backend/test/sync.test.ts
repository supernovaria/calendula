import { describe, it, expect, beforeEach } from 'vitest';
import { GoogleClient } from '../src/google/client';
import { acknowledgeChange, checkCalendar, watchCalendar } from '../src/google/sync';
import { upsertDerived, markOwned, isOwnedBy } from '../src/google/upsert';
import { Budget, BudgetExhausted, AppError } from '../src/brain/errors';
import { CORE_MIGRATIONS, migrate } from '../src/brain/schema';
import { KeyRing } from '../src/crypto/keys';
import type { Sql } from '../src/brain/sql';
import { FakeGoogle } from './fake-google';
import { Clock, nodeSql, randomKeyB64 } from './helpers';

let g: FakeGoogle;
let sql: Sql;
let keys: KeyRing;
let budget: Budget;
let clock: Clock;

function client() {
  return new GoogleClient({
    fetch: g.fetch, budget, accessToken: async () => 'at', invalidate: () => {}, count: () => {},
  });
}
const deps = () => ({ sql, keys, google: client(), now: clock.now });
/** A check whose change every feature was told about, as brain-core does. */
async function checkAndAck(key: string) {
  const r = await checkCalendar(deps(), key);
  if (r.changed) acknowledgeChange(sql, key);
  return r;
}

beforeEach(() => {
  g = new FakeGoogle();
  sql = nodeSql();
  migrate(sql, CORE_MIGRATIONS);
  keys = new KeyRing(JSON.stringify({ 1: randomKeyB64() }), randomKeyB64());
  budget = new Budget(100);
  clock = new Clock();
});

describe('change detection with sync tokens', () => {
  it('first check pages through IDs only, keeps the token, and reports a change', async () => {
    for (let i = 0; i < 5; i++) g.put('cal', { id: `e${i}`, summary: 'Private title' });
    g.pageSize = 2;
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    expect(await checkCalendar(deps(), key)).toEqual({ changed: true, reset: false });
    expect(g.count((r) => r.url.includes('/events'))).toBe(3);
    expect(g.requests.every((r) => r.url.includes('fields=') )).toBe(true);
    const row = sql.one<Record<string, unknown>>('SELECT * FROM calendar_sync');
    expect(row!.mode).toBe('incremental');
    expect(JSON.stringify(row)).not.toContain('st:cal'); // token is sealed
  });

  it('reports no change when nothing changed, and a change when something did', async () => {
    g.put('cal', { id: 'a' });
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    await checkAndAck(key);
    expect((await checkAndAck(key)).changed).toBe(false);
    g.put('cal', { id: 'b' });
    expect((await checkAndAck(key)).changed).toBe(true);
    expect((await checkAndAck(key)).changed).toBe(false);
  });

  it('keeps reporting a change until it is acknowledged (a failed dispatch is not lost)', async () => {
    g.put('cal', { id: 'a' });
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    await checkAndAck(key);
    g.put('cal', { id: 'b' });
    expect((await checkCalendar(deps(), key)).changed).toBe(true); // features not told yet
    expect((await checkCalendar(deps(), key)).changed).toBe(true); // token is past it, still reported
    acknowledgeChange(sql, key);
    expect((await checkCalendar(deps(), key)).changed).toBe(false);
  });

  it('treats a 410 without a token as an error instead of looping', async () => {
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    const gone: typeof fetch = async () => new Response(JSON.stringify({ error: { errors: [{ reason: 'deleted' }] } }), { status: 410 });
    const google = new GoogleClient({ fetch: gone, budget, accessToken: async () => 'at', invalidate: () => {}, count: () => {} });
    const err = await checkCalendar({ sql, keys, google, now: clock.now }, key).catch((e) => e);
    expect(err).toMatchObject({ code: 'google_error', retryable: false, params: { http: 410 } });
    expect(budget.used).toBe(1);
  });

  it('starts over at most once per check when every token is refused', async () => {
    g.put('cal', { id: 'a' });
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    await checkAndAck(key);
    budget = new Budget(100);
    const gone: typeof fetch = async () => new Response('{}', { status: 410 });
    const google = new GoogleClient({ fetch: gone, budget, accessToken: async () => 'at', invalidate: () => {}, count: () => {} });
    await expect(checkCalendar({ sql, keys, google, now: clock.now }, key)).rejects.toMatchObject({ params: { http: 410 } });
    expect(budget.used).toBe(2);
  });

  it('starts over when Google invalidates the token (410)', async () => {
    g.put('cal', { id: 'a' });
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    await checkAndAck(key);
    g.invalidTokens.add(g.lastSyncToken());
    expect(await checkAndAck(key)).toEqual({ changed: true, reset: true });
    expect((await checkAndAck(key)).changed).toBe(false);
  });

  it('resumes a multi-page check on the next tick when the budget runs out', async () => {
    for (let i = 0; i < 6; i++) g.put('cal', { id: `e${i}` });
    g.pageSize = 2;
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    budget = new Budget(2);
    await expect(checkCalendar(deps(), key)).rejects.toBeInstanceOf(BudgetExhausted);
    const before = g.count(() => true);
    budget = new Budget(10);
    expect((await checkCalendar(deps(), key)).changed).toBe(true);
    expect(g.count(() => true) - before).toBe(1); // only the last page, not from the start
  });

  it('treats an unreadable 200 body as a retryable Google error', async () => {
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    const html: typeof fetch = async () => new Response('<html>proxy</html>', { status: 200 });
    const google = new GoogleClient({ fetch: html, budget, accessToken: async () => 'at', invalidate: () => {}, count: () => {} });
    await expect(checkCalendar({ sql, keys, google, now: clock.now }, key)).rejects.toMatchObject({ code: 'google_error', retryable: true, params: { http: 200 } });
  });

  it('passes other errors on with the HTTP status and reason only', async () => {
    const { key } = await watchCalendar(deps(), 'main', 'cal');
    g.failNext = 503;
    const err = await checkCalendar(deps(), key).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: 'google_error', retryable: true, params: { http: 503, reason: 'backendError' } });
  });
});

describe('upsert with derived IDs', () => {
  const body = markOwned({ summary: 'Leave for X', start: { dateTime: '2026-12-22T09:00:00Z' }, end: { dateTime: '2026-12-22T10:00:00Z' } }, 'travel', 'ref1');

  it('creates, then updates the same event instead of duplicating it', async () => {
    const c = client();
    expect((await upsertDerived(c, 'main', 'cal', 'chabc12345', body)).action).toBe('created');
    expect((await upsertDerived(c, 'main', 'cal', 'chabc12345', { ...body, summary: 'Leave for Y' })).action).toBe('updated');
    expect(g.calendar('cal').events.size).toBe(1);
    const ev = g.calendar('cal').events.get('chabc12345')!.event;
    expect(ev.summary).toBe('Leave for Y');
    expect(isOwnedBy(ev, 'travel')).toBe(true);
    expect(g.requests.filter((r) => r.method === 'POST').every((r) => r.url.includes('sendUpdates=externalOnly'))).toBe(true);
  });

  it('restores an event deleted in Google (its ID stays reserved)', async () => {
    const c = client();
    await upsertDerived(c, 'main', 'cal', 'chabc12345', body);
    await c.deleteEvent('main', 'cal', 'chabc12345');
    expect(g.calendar('cal').events.get('chabc12345')!.event.status).toBe('cancelled');
    expect((await upsertDerived(c, 'main', 'cal', 'chabc12345', body)).action).toBe('restored');
    expect(g.calendar('cal').events.get('chabc12345')!.event.status).toBe('confirmed');
  });

  it('treats deleting an already deleted event as done', async () => {
    const c = client();
    await upsertDerived(c, 'main', 'cal', 'chabc12345', body);
    await c.deleteEvent('main', 'cal', 'chabc12345');
    await expect(c.deleteEvent('main', 'cal', 'chabc12345')).resolves.toBeUndefined();
    await expect(c.deleteEvent('main', 'cal', 'nope00000')).resolves.toBeUndefined();
  });
});
