import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CalendarClient } from '../src/google';
import { backoffDelay, DEFAULT_RETRY, HttpError, isRetryable, Pacer, withRetry } from '../src/pacing';
import { fakeClock, FakeGoogle } from './fake-google';

test('pacer spaces calls 500 ms apart (2 per second)', async () => {
  const c = fakeClock(0);
  const p = new Pacer(c, 500);
  const at: number[] = [];
  for (let i = 0; i < 4; i++) {
    await p.wait();
    at.push(c.now());
  }
  assert.deepEqual(at, [0, 500, 1000, 1500]);
});

test('which errors are retried', () => {
  assert.ok(isRetryable(new HttpError(429, undefined, 'POST', '/x')));
  assert.ok(isRetryable(new HttpError(500, undefined, 'POST', '/x')));
  assert.ok(isRetryable(new HttpError(403, 'rateLimitExceeded', 'POST', '/x')));
  assert.ok(isRetryable(new HttpError(403, 'userRateLimitExceeded', 'POST', '/x')));
  assert.ok(isRetryable(new HttpError(403, 'quotaExceeded', 'POST', '/x')));
  assert.ok(!isRetryable(new HttpError(403, 'forbidden', 'POST', '/x')));
  assert.ok(!isRetryable(new HttpError(400, 'invalid', 'POST', '/x')));
  assert.ok(!isRetryable(new Error('bug')));
});

test('backoff doubles with jitter and is capped', () => {
  for (const r of [0, 0.5, 0.999]) {
    for (let a = 1; a <= 10; a++) {
      const step = Math.min(DEFAULT_RETRY.capMs, DEFAULT_RETRY.baseMs * 2 ** (a - 1));
      const d = backoffDelay(a, DEFAULT_RETRY, () => r);
      assert.ok(d >= step / 2 && d <= step, `attempt ${a}: ${d}`);
    }
  }
  assert.notEqual(backoffDelay(3, DEFAULT_RETRY, () => 0), backoffDelay(3, DEFAULT_RETRY, () => 0.9));
});

test('withRetry gives up after maxAttempts', async () => {
  const c = fakeClock(0);
  let n = 0;
  await assert.rejects(
    withRetry(async () => {
      n++;
      throw new HttpError(503, undefined, 'GET', '/x');
    }, c, { maxAttempts: 4, baseMs: 100, capMs: 1000 }),
    /503/
  );
  assert.equal(n, 4);
  assert.equal(c.sleeps.length, 3);
});

test('client backs off on 429 and holds later writes back', async () => {
  const g = new FakeGoogle();
  g.addAccount('t', 'a@example.com');
  const c = fakeClock(0);
  const client = new CalendarClient({ fetch: g.fetch, tokens: { get: async () => 't' }, clock: c, readOnly: false });
  g.failNext({ status: 429 });
  await client.insertEvent('primary', { summary: 'x', start: { date: '2026-01-01' }, end: { date: '2026-01-02' } });
  assert.equal(client.calls.retries, 1);
  assert.ok(c.now() >= 2000, 'waited at least the push-back');
});

test('a read-only client refuses every write without calling Google', async () => {
  const g = new FakeGoogle();
  g.addAccount('t', 'a@example.com');
  const client = new CalendarClient({ fetch: g.fetch, tokens: { get: async () => 't' }, clock: fakeClock(0), readOnly: true });
  await assert.rejects(client.insertEvent('primary', {}), /read-only/);
  await assert.rejects(client.insertCalendar('x', '', 'UTC'), /read-only/);
  assert.equal(g.writes.length, 0);
});
