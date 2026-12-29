import type { Sql } from './sql';

/**
 * The brain's to-do list. Everything that touches Google is a job; HTTP requests and the
 * cron only add jobs. The alarm handler runs due jobs one at a time (see brain-core.ts).
 */
export interface Job {
  id: number;
  kind: string;
  dedupe_key: string | null;
  payload: string;
  due_at: number;
  attempts: number;
  max_attempts: number;
  /** Ticks in a row this job spent a whole fresh budget without finishing. */
  full_ticks: number;
  status: 'queued' | 'running' | 'dead';
  last_error_code: string | null;
  last_error_at: number | null;
  created_at: number;
}

export interface EnqueueOptions {
  /** Epoch ms; default now. */
  dueAt?: number;
  /** At most one queued job per key: a second enqueue keeps the earlier due time and the newest payload. */
  key?: string;
  maxAttempts?: number;
}

/** Waits after the 1st, 2nd, … failure. */
export const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000];
export const DEFAULT_MAX_ATTEMPTS = 5;

export class JobQueue {
  constructor(private readonly sql: Sql, private readonly now: () => number) {}

  enqueue(kind: string, payload: unknown = {}, opts: EnqueueOptions = {}): void {
    const dueAt = opts.dueAt ?? this.now();
    const body = JSON.stringify(payload);
    const max = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (opts.key) {
      const updated = this.sql.run(
        `UPDATE jobs SET payload = ?, due_at = MIN(due_at, ?), kind = ?
         WHERE dedupe_key = ? AND status = 'queued'`,
        body, dueAt, kind, opts.key
      );
      if (updated > 0) return;
    }
    this.sql.run(
      `INSERT INTO jobs (kind, dedupe_key, payload, due_at, attempts, max_attempts, status, created_at)
       VALUES (?, ?, ?, ?, 0, ?, 'queued', ?)`,
      kind, opts.key ?? null, body, dueAt, max, this.now()
    );
  }

  /** Drops a queued job, e.g. the delayed side effect of a delete that was undone. */
  cancel(key: string): boolean {
    return this.sql.run(`DELETE FROM jobs WHERE dedupe_key = ? AND status = 'queued'`, key) > 0;
  }

  /**
   * Takes the next due job and marks it running, so a job can schedule its own successor
   * under the same key while it runs.
   */
  claimNext(): Job | null {
    const job = this.sql.one<Job>(
      `SELECT * FROM jobs WHERE status = 'queued' AND due_at <= ? ORDER BY due_at, id LIMIT 1`,
      this.now()
    );
    if (!job) return null;
    this.sql.run(`UPDATE jobs SET status = 'running' WHERE id = ?`, job.id);
    return { ...job, status: 'running' };
  }

  /**
   * Jobs left running by a tick that died (only one tick runs at a time). The caller
   * records each as a failed attempt (fail()), so a job that crashes the isolate every
   * time backs off and finally dies instead of being picked first forever.
   */
  recoverRunning(): Job[] {
    return this.sql.all<Job>(`SELECT * FROM jobs WHERE status = 'running'`);
  }

  hasQueued(key: string): boolean {
    return this.sql.one(`SELECT 1 AS x FROM jobs WHERE dedupe_key = ? AND status = 'queued'`, key) !== null;
  }

  /** Waiting or being worked on right now. */
  isUnfinished(key: string): boolean {
    return this.sql.one(`SELECT 1 AS x FROM jobs WHERE dedupe_key = ? AND status IN ('queued', 'running')`, key) !== null;
  }

  earliestDueAt(): number | null {
    const row = this.sql.one<{ due: number | null }>(`SELECT MIN(due_at) AS due FROM jobs WHERE status = 'queued'`);
    return row?.due ?? null;
  }

  complete(id: number): void {
    this.sql.run('DELETE FROM jobs WHERE id = ?', id);
  }

  /**
   * Puts a job back for the next tick without counting an attempt (budget ran out).
   * `fullTick`: the job had the whole tick's budget to itself and still didn't finish.
   */
  postpone(job: Job, dueAt: number, fullTick = false): void {
    this.requeue(job, dueAt, job.attempts, job.last_error_code, job.last_error_at);
    this.sql.run('UPDATE jobs SET full_ticks = ? WHERE id = ?', fullTick ? (job.full_ticks ?? 0) + 1 : 0, job.id);
  }

  /**
   * Records a failure. Retryable failures come back after a growing wait until
   * max_attempts; then, or for a permanent failure, the job is marked dead.
   * Returns true when the job just died.
   */
  fail(job: Job, code: string, retryable: boolean): boolean {
    const attempts = job.attempts + 1;
    const now = this.now();
    if (retryable && attempts < job.max_attempts) {
      const wait = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]!;
      this.requeue(job, now + wait, attempts, code, now);
      return false;
    }
    this.sql.run(
      `UPDATE jobs SET attempts = ?, status = 'dead', last_error_code = ?, last_error_at = ? WHERE id = ?`,
      attempts, code, now, job.id
    );
    return true;
  }

  /**
   * Back to queued. If a newer job with the same key was queued meanwhile, the two merge:
   * the newer row keeps the earlier due time, this one is dropped.
   */
  private requeue(job: Job, dueAt: number, attempts: number, code: string | null, errorAt: number | null): void {
    if (job.dedupe_key) {
      const other = this.sql.one<{ id: number }>(
        `SELECT id FROM jobs WHERE dedupe_key = ? AND status = 'queued' AND id != ?`, job.dedupe_key, job.id
      );
      if (other) {
        this.sql.run('UPDATE jobs SET due_at = MIN(due_at, ?) WHERE id = ?', dueAt, other.id);
        this.sql.run('DELETE FROM jobs WHERE id = ?', job.id);
        return;
      }
    }
    this.sql.run(
      `UPDATE jobs SET status = 'queued', due_at = ?, attempts = ?, last_error_code = ?, last_error_at = ? WHERE id = ?`,
      dueAt, attempts, code, errorAt, job.id
    );
  }

  /**
   * Brings a dead job back with a fresh set of attempts. Dead jobs keep their key (the
   * one-per-key rule covers queued jobs only); if a job with that key was queued since,
   * that one runs now and the dead one goes.
   */
  retry(id: number): boolean {
    const job = this.get(id);
    if (!job || job.status !== 'dead') return false;
    const now = this.now();
    if (job.dedupe_key && this.hasQueued(job.dedupe_key)) {
      this.sql.run(`UPDATE jobs SET due_at = MIN(due_at, ?) WHERE dedupe_key = ? AND status = 'queued'`, now, job.dedupe_key);
      this.sql.run('DELETE FROM jobs WHERE id = ?', id);
      return true;
    }
    this.sql.run(`UPDATE jobs SET status = 'queued', attempts = 0, due_at = ? WHERE id = ?`, now, id);
    return true;
  }

  depth(): number {
    return this.sql.one<{ n: number }>(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued'`)?.n ?? 0;
  }

  list(limit = 100): Job[] {
    return this.sql.all<Job>('SELECT * FROM jobs ORDER BY status DESC, due_at LIMIT ?', limit);
  }

  get(id: number): Job | null {
    return this.sql.one<Job>('SELECT * FROM jobs WHERE id = ?', id);
  }
}
