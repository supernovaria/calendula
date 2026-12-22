import { describe, it, expect, beforeEach } from 'vitest';
import { JobQueue, BACKOFF_MS } from '../src/brain/jobs';
import { CORE_MIGRATIONS, migrate } from '../src/brain/schema';
import { Clock, nodeSql } from './helpers';

let clock: Clock;
let q: JobQueue;

beforeEach(() => {
  const sql = nodeSql();
  migrate(sql, CORE_MIGRATIONS);
  clock = new Clock();
  q = new JobQueue(sql, clock.now);
});

describe('job queue', () => {
  it('keeps one queued job per key, with the earliest due time and newest payload', () => {
    q.enqueue('a', { n: 1 }, { key: 'k', dueAt: clock.t + 1000 });
    q.enqueue('a', { n: 2 }, { key: 'k', dueAt: clock.t + 5000 });
    expect(q.depth()).toBe(1);
    const [job] = q.list();
    expect(job!.due_at).toBe(clock.t + 1000);
    expect(JSON.parse(job!.payload)).toEqual({ n: 2 });
  });

  it('only hands out due jobs, oldest first', () => {
    q.enqueue('later', {}, { dueAt: clock.t + 60_000 });
    q.enqueue('now');
    expect(q.claimNext()!.kind).toBe('now');
    expect(q.claimNext()).toBeNull();
  });

  it('lets a running job schedule its own successor under the same key', () => {
    q.enqueue('sync', {}, { key: 'sync:x' });
    const job = q.claimNext()!;
    q.enqueue('sync', {}, { key: 'sync:x', dueAt: clock.t + 900_000 });
    q.complete(job.id);
    expect(q.depth()).toBe(1);
    expect(q.list()[0]!.due_at).toBe(clock.t + 900_000);
  });

  it('postponing merges with a newer job of the same key', () => {
    q.enqueue('sync', {}, { key: 'sync:x' });
    const job = q.claimNext()!;
    q.enqueue('sync', {}, { key: 'sync:x', dueAt: clock.t + 900_000 });
    q.postpone(job, clock.t);
    expect(q.depth()).toBe(1);
    expect(q.list()[0]!.due_at).toBe(clock.t);
  });

  it('backs off on retryable failures, then marks the job dead', () => {
    q.enqueue('flaky', {}, { maxAttempts: 3 });
    let job = q.claimNext()!;
    expect(q.fail(job, 'google_error', true)).toBe(false);
    expect(q.get(job.id)!.due_at).toBe(clock.t + BACKOFF_MS[0]!);
    expect(q.claimNext()).toBeNull();
    clock.advance(BACKOFF_MS[0]!);
    job = q.claimNext()!;
    expect(q.fail(job, 'google_error', true)).toBe(false);
    clock.advance(BACKOFF_MS[1]!);
    job = q.claimNext()!;
    expect(q.fail(job, 'google_error', true)).toBe(true);
    expect(q.get(job.id)!.status).toBe('dead');
    expect(q.retry(job.id)).toBe(true);
    expect(q.claimNext()!.attempts).toBe(0);
  });

  it('marks permanent failures dead at once', () => {
    q.enqueue('bad');
    const job = q.claimNext()!;
    expect(q.fail(job, 'token_revoked', false)).toBe(true);
  });

  it('finds jobs left running by a crash; failing them counts an attempt and backs off', () => {
    q.enqueue('x', {}, { key: 'undo:sources:1' });
    q.claimNext();
    const stuck = q.recoverRunning();
    expect(stuck.map((j) => j.kind)).toEqual(['x']);
    expect(q.fail(stuck[0]!, 'internal_error', true)).toBe(false);
    expect(q.get(stuck[0]!.id)).toMatchObject({ status: 'queued', attempts: 1, due_at: clock.t + BACKOFF_MS[0]! });
    expect(q.cancel('undo:sources:1')).toBe(true);
    expect(q.depth()).toBe(0);
  });

  it('retrying a dead job merges with a job of the same key queued since', () => {
    q.enqueue('sync', {}, { key: 'sync:x', maxAttempts: 1 });
    const job = q.claimNext()!;
    q.fail(job, 'google_error', false);
    q.enqueue('sync', {}, { key: 'sync:x', dueAt: clock.t + 900_000 });
    expect(q.retry(job.id)).toBe(true);
    expect(q.list().map((j) => [j.status, j.due_at])).toEqual([['queued', clock.t]]);
  });
});
