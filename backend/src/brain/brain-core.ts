import type { Env } from '../env';
import { KeyRing } from '../crypto/keys';
import { GoogleClient } from '../google/client';
import { acknowledgeChange, calendarIdOf, checkCalendar, unwatchCalendar, watchCalendar, type SyncRow } from '../google/sync';
import type { ConnectionRole } from '../google/types';
import { Sessions } from '../auth/sessions';
import { buildRouter, handleApi, type ApiServices } from '../api/routes';
import { log } from '../log';
import { Activity, NeedsYou } from './activity';
import { Connections } from './connections';
import { AppError, Budget, BudgetExhausted } from './errors';
import { validateFeatures, type Feature, type FeatureContext, type WatchedCalendar } from './features';
import { JobQueue, type Job } from './jobs';
import { CORE_MIGRATIONS, migrate } from './schema';
import type { Sql } from './sql';
import { purgeDeleted } from './trash';

/**
 * The brain (PLAN 2.1), independent of the Durable Object runtime so it can be tested in
 * Node. brain.ts wraps it in the actual Durable Object.
 *
 * Single writer: HTTP requests and the cron only add jobs and nudge the alarm. Only
 * alarm() talks to Google, one tick at a time, each tick with a fresh request budget.
 * The one exception is the calendar page (calendar/routes.ts): it reads and edits your own
 * events while you wait, never the blocks and copies the jobs write.
 */
export interface AlarmApi {
  get(): Promise<number | null>;
  set(at: number): Promise<void>;
}

export interface BrainOptions {
  sql: Sql;
  env: Env;
  alarm: AlarmApi;
  fetch: typeof fetch;
  now?: () => number;
  features?: Feature[];
  /** Outbound requests per tick. The free plan allows 50 per invocation; 15 leaves headroom. */
  budgetPerTick?: number;
}

export const SYNC_INTERVAL_MS = 15 * 60_000;
export const MAINTENANCE_INTERVAL_MS = 24 * 3600_000;
const MAX_JOBS_PER_TICK = 50;
/**
 * A job may need several ticks (it saves progress and continues), but one that spends a
 * whole fresh budget this many ticks in a row is stuck (e.g. it needs more requests than
 * a tick allows before it saves anything): it fails for good instead of looping.
 */
export const MAX_FULL_TICKS = 30;

/** "Check now" runs at most this often; a second press meanwhile gets the check already under way. */
export const CHECK_NOW_INTERVAL_MS = 30_000;

export interface Pending {
  kind: string;
  since: number;
}

export const CORE_JOBS = {
  reconcile: 'core.sync.reconcile',
  check: 'core.sync.check',
  maintenance: 'core.maintenance',
  linked: 'core.connection.linked',
} as const;

export class BrainCore {
  readonly sql: Sql;
  readonly env: Env;
  readonly keys: KeyRing;
  readonly jobs: JobQueue;
  readonly activity: Activity;
  readonly needsYou: NeedsYou;
  readonly sessions: Sessions;
  readonly connections: Connections;
  readonly features: Feature[];
  readonly now: () => number;
  private readonly alarmApi: AlarmApi;
  private readonly fetcher: typeof fetch;
  private readonly budgetPerTick: number;
  private readonly router;
  private running = false;
  private alarmChain: Promise<void> = Promise.resolve();
  /** In-memory rate limiter: key → [window start, count]. */
  private readonly hits = new Map<string, [number, number]>();

  constructor(opts: BrainOptions) {
    this.sql = opts.sql;
    this.env = opts.env;
    this.now = opts.now ?? (() => Date.now());
    this.alarmApi = opts.alarm;
    this.fetcher = opts.fetch;
    this.budgetPerTick = opts.budgetPerTick ?? 15;
    this.features = opts.features ?? [];
    validateFeatures(this.features);

    migrate(this.sql, [...CORE_MIGRATIONS, ...this.features.flatMap((f) => f.migrations ?? [])]);

    this.keys = new KeyRing(this.env.MASTER_KEYS, this.env.LOOKUP_KEY);
    this.jobs = new JobQueue(this.sql, this.now);
    this.activity = new Activity(this.sql, this.now);
    this.needsYou = new NeedsYou(this.sql, this.now, (item) => {
      const ctx = this.featureContext(null);
      for (const f of this.features) f.onNeedsYouCreated?.(ctx, item);
    });
    this.sessions = new Sessions(this.sql, this.keys, this.now, this.env.ALLOWED_ACCOUNTS);
    this.connections = new Connections({
      sql: this.sql, keys: this.keys, env: this.env, fetch: this.fetcher, now: this.now,
      needsYou: this.needsYou, count: (api) => this.countApi(api),
    });
    this.router = buildRouter(this.features);
  }

  // ---- HTTP ----------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    const response = await handleApi(request, this.services(), this.router);
    await this.ensureAlarm();
    return response;
  }

  private services(): ApiServices {
    return {
      core: this,
      sql: this.sql, env: this.env, keys: this.keys, jobs: this.jobs, activity: this.activity,
      needsYou: this.needsYou, sessions: this.sessions, connections: this.connections,
      fetch: this.fetcher, now: this.now,
      rateLimit: (key, limit, windowMs) => this.rateLimit(key, limit, windowMs),
      countApi: (api) => this.countApi(api),
      google: (budget) => this.google(budget),
    };
  }

  private rateLimit(key: string, limit: number, windowMs: number): boolean {
    const now = this.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry[0] >= windowMs) {
      this.hits.set(key, [now, 1]);
      if (this.hits.size > 10_000) this.hits.clear();
      return true;
    }
    entry[1]++;
    return entry[1] <= limit;
  }

  // ---- Scheduling ----------------------------------------------------------------

  /** Called by the hourly cron: reconcile watched calendars, keep maintenance scheduled. */
  async nudge(): Promise<void> {
    this.jobs.enqueue(CORE_JOBS.reconcile, {}, { key: 'core:reconcile' });
    if (!this.jobs.hasQueued('core:maintenance')) {
      this.jobs.enqueue(CORE_JOBS.maintenance, {}, { key: 'core:maintenance' });
    }
    await this.ensureAlarm();
  }

  /**
   * Sets the alarm to the earliest due job if that's earlier than the alarm already set.
   * After a tick (`afterTick`) it is set unconditionally: the alarm that just fired is spent.
   */
  ensureAlarm(afterTick = false): Promise<void> {
    // Serialised: requests interleave at every await, and an older caller must never
    // overwrite an earlier alarm a newer one has just set.
    const next = this.alarmChain.then(() => this.setAlarm(afterTick));
    this.alarmChain = next.catch(() => {});
    return next;
  }

  private async setAlarm(afterTick: boolean): Promise<void> {
    const current = afterTick ? null : await this.alarmApi.get();
    // Read the queue after the await, so jobs added meanwhile count.
    const due = this.jobs.earliestDueAt();
    if (due === null) return;
    const at = Math.max(due, this.now());
    if (current === null || at < current) await this.alarmApi.set(at);
  }

  nextRunAt(): number | null {
    return this.jobs.earliestDueAt();
  }

  // ---- Check now -----------------------------------------------------------------

  /**
   * "Check now" on the Overview: every watched calendar's change check (and each feature's
   * own reads, e.g. iCal links) is queued due now. Rate-limited: within
   * CHECK_NOW_INTERVAL_MS of the last request nothing new is queued and the current
   * pending (null if that check already finished) is returned.
   */
  async checkNow(): Promise<Pending | null> {
    const now = this.now();
    const last = Number(this.meta('check_requested_at') ?? Number.NEGATIVE_INFINITY);
    const current = this.checkPending();
    if (now - last < CHECK_NOW_INTERVAL_MS) return current;
    const since = current?.since ?? now;
    this.setMeta('check_requested_at', String(now));
    this.setMeta('check_since', String(since));
    // Reconcile sets up checks for calendars watched since the last run; existing ones are moved up to now.
    this.jobs.enqueue(CORE_JOBS.reconcile, {}, { key: 'core:reconcile' });
    for (const row of this.sql.all<{ calendar_key: string }>('SELECT calendar_key FROM calendar_sync WHERE halted = 0')) {
      this.jobs.enqueue(CORE_JOBS.check, { key: row.calendar_key }, { key: `sync:${row.calendar_key}` });
    }
    const ctx = this.featureContext(null);
    for (const f of this.features) await f.onCheckNow?.(ctx);
    return { kind: 'check', since };
  }

  /**
   * `{kind: "check", since}` while a requested check still has work due (queued or running
   * jobs due now; paced or backed-off jobs later on don't count), else null.
   */
  checkPending(): Pending | null {
    const raw = this.meta('check_since');
    if (raw === null) return null;
    const busy = this.sql.one(
      `SELECT 1 AS x FROM jobs WHERE (status = 'queued' AND due_at <= ?) OR status = 'running' LIMIT 1`, this.now()
    ) !== null;
    if (busy) return { kind: 'check', since: Number(raw) };
    this.sql.run(`DELETE FROM meta WHERE key = 'check_since'`);
    return null;
  }

  private meta(key: string): string | null {
    return this.sql.one<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  // ---- The tick ------------------------------------------------------------------

  async alarm(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const budget = new Budget(this.budgetPerTick);
    const started = this.now();
    this.sql.run('INSERT INTO runs (started_at) VALUES (?)', started);
    const runId = this.sql.one<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    let done = 0;
    let failed = 0;
    try {
      // A job left running means a tick died inside it (CPU limit, eviction): count that
      // as a failed attempt, so a job that always crashes the isolate ends up dead
      // instead of blocking the queue forever.
      for (const job of this.jobs.recoverRunning()) {
        failed++;
        log.warn('job_interrupted', { job_id: job.id, kind: job.kind, attempt: job.attempts + 1 });
        if (this.jobs.fail(job, 'internal_error', true)) this.jobDied(job, 'internal_error', true);
      }
      for (let i = 0; i < MAX_JOBS_PER_TICK && budget.remaining > 0; i++) {
        const job = this.jobs.claimNext();
        if (!job) break;
        const fresh = budget.used === 0;
        try {
          await this.runJob(job, budget);
          this.jobs.complete(job.id);
          done++;
        } catch (err) {
          const stuck = err instanceof BudgetExhausted && fresh && (job.full_ticks ?? 0) + 1 >= MAX_FULL_TICKS;
          if (err instanceof BudgetExhausted && !stuck) {
            this.jobs.postpone(job, this.now(), fresh);
            break;
          }
          failed++;
          const code = stuck ? 'budget_exhausted' : err instanceof AppError ? err.code : 'internal_error';
          const retryable = stuck ? false : err instanceof AppError ? err.retryable : true;
          const died = this.jobs.fail(job, code, retryable);
          log.warn('job_failed', {
            job_id: job.id, kind: job.kind, code, attempt: job.attempts + 1, died,
            http: err instanceof AppError ? (err.params.http as number | undefined) : undefined,
          });
          if (!(err instanceof AppError) && !stuck) log.error('job_crashed', { kind: job.kind, name: err instanceof Error ? err.name : 'unknown' });
          if (died) this.jobDied(job, code, retryable);
        }
      }
    } finally {
      this.running = false;
      try {
        this.sql.run('UPDATE runs SET finished_at = ?, jobs_done = ?, jobs_failed = ?, requests_used = ? WHERE id = ?',
          this.now(), done, failed, budget.used, runId);
        log.info('tick', { jobs_done: done, jobs_failed: failed, requests: budget.used, queue: this.jobs.depth() });
      } finally {
        await this.ensureAlarm(true);
      }
    }
  }

  /**
   * A job just died. Raises one "needs you" item per job key and reason: a job that is
   * queued again and dies again (e.g. every hour by reconcile) updates the open item
   * and replaces the older dead job instead of piling up new ones.
   */
  private jobDied(job: Job, code: string, retryable: boolean): void {
    const params = { job_id: job.id, job_kind: job.kind, code };
    if (job.kind === CORE_JOBS.check && !retryable) {
      // Failed for good (calendar deleted or unshared): stop re-queuing it every hour.
      const key = (JSON.parse(job.payload) as { key?: unknown }).key;
      if (typeof key === 'string') this.sql.run('UPDATE calendar_sync SET halted = 1 WHERE calendar_key = ?', key);
    }
    if (job.dedupe_key) {
      for (const item of this.needsYou.open()) {
        if (item.kind !== 'job_failed' || item.params.job_kind !== job.kind || item.params.code !== code) continue;
        const previous = this.jobs.get(Number(item.params.job_id));
        if (previous && previous.id !== job.id && previous.status === 'dead' && previous.dedupe_key === job.dedupe_key) {
          this.jobs.complete(previous.id);
          this.needsYou.setParams(item.id, params);
          return;
        }
      }
    }
    this.needsYou.add('job_failed', params);
  }

  /** "Retry" on a dead job: back in the queue; a halted calendar check is resumed. */
  retryJob(id: number): boolean {
    const job = this.jobs.get(id);
    if (!job || !this.jobs.retry(id)) return false;
    if (job.kind === CORE_JOBS.check) {
      const key = (JSON.parse(job.payload) as { key?: unknown }).key;
      if (typeof key === 'string') this.sql.run('UPDATE calendar_sync SET halted = 0 WHERE calendar_key = ?', key);
    }
    return true;
  }

  /**
   * A Google account was (re)linked for `role`. A different account than before: the
   * old account's change-detection state is dropped (reconcile starts the new one over).
   * The same account: halted checks get another chance.
   */
  async accountLinked(role: ConnectionRole, switched: boolean): Promise<void> {
    if (switched) {
      for (const row of this.sql.all<{ calendar_key: string }>('SELECT calendar_key FROM calendar_sync WHERE role = ?', role)) {
        unwatchCalendar(this.sql, row.calendar_key);
        this.jobs.cancel(`sync:${row.calendar_key}`);
      }
      const ctx = this.featureContext(null);
      for (const f of this.features) await f.onAccountSwitched?.(ctx, role);
    } else {
      this.sql.run('UPDATE calendar_sync SET halted = 0 WHERE role = ?', role);
    }
  }

  private featureContext(google: GoogleClient | null, budget: Budget | null = null): FeatureContext {
    return {
      sql: this.sql, keys: this.keys, env: this.env, jobs: this.jobs, activity: this.activity,
      needsYou: this.needsYou, connections: this.connections, google, now: this.now,
      fetch: this.fetcher, budget, countApi: (api) => this.countApi(api),
    };
  }

  private google(budget: Budget): GoogleClient {
    return new GoogleClient({
      fetch: this.fetcher,
      budget,
      accessToken: (role) => this.connections.accessToken(role, budget),
      invalidate: (role) => this.connections.invalidate(role),
      count: (api) => this.countApi(api),
    });
  }

  private async runJob(job: Job, budget: Budget): Promise<void> {
    const payload = JSON.parse(job.payload) as Record<string, unknown>;
    const google = this.google(budget);
    switch (job.kind) {
      case CORE_JOBS.reconcile:
        return this.reconcileWatches(google);
      case CORE_JOBS.check:
        return this.checkOne(google, String(payload.key), budget);
      case CORE_JOBS.maintenance:
        return this.maintenance();
      case CORE_JOBS.linked:
        this.activity.add('connection_linked', { params: { role: String(payload.role) } });
        this.jobs.enqueue(CORE_JOBS.reconcile, {}, { key: 'core:reconcile' });
        return;
    }
    for (const f of this.features) {
      const handler = f.jobs?.[job.kind];
      if (handler) return handler({ ...this.featureContext(google, budget), google }, payload);
    }
    throw new AppError('internal_error', false, { reason: 'unknown_job' });
  }

  /** Every feature's watched calendars, for connections that work. */
  private async watched(google: GoogleClient): Promise<Array<WatchedCalendar & { feature: Feature }>> {
    const ctx = this.featureContext(google);
    const out: Array<WatchedCalendar & { feature: Feature }> = [];
    for (const f of this.features) {
      if (!f.watches) continue;
      for (const w of await f.watches(ctx)) {
        if (this.connections.isUsable(w.role)) out.push({ ...w, feature: f });
      }
    }
    return out;
  }

  private async reconcileWatches(google: GoogleClient): Promise<void> {
    const wanted = new Set<string>();
    for (const w of await this.watched(google)) {
      const { key, created } = await watchCalendar(this, w.role, w.calendarId);
      wanted.add(key);
      const halted = this.sql.one<{ halted: number }>('SELECT halted FROM calendar_sync WHERE calendar_key = ?', key)?.halted === 1;
      if (created || (!halted && !this.jobs.hasQueued(`sync:${key}`))) {
        this.jobs.enqueue(CORE_JOBS.check, { key }, { key: `sync:${key}` });
      }
    }
    for (const row of this.sql.all<{ calendar_key: string }>('SELECT calendar_key FROM calendar_sync')) {
      if (!wanted.has(row.calendar_key)) {
        unwatchCalendar(this.sql, row.calendar_key);
        this.jobs.cancel(`sync:${row.calendar_key}`);
      }
    }
  }

  private async checkOne(google: GoogleClient, key: string, budget: Budget): Promise<void> {
    const row = this.sql.one<SyncRow>('SELECT * FROM calendar_sync WHERE calendar_key = ?', key);
    if (!row) return; // no longer watched
    if (!this.connections.isUsable(row.role)) return; // reconnect re-runs reconcile
    const { changed } = await checkCalendar({ sql: this.sql, keys: this.keys, google, now: this.now }, key);
    if (changed) {
      const calendarId = await calendarIdOf(this, row);
      const ctx = { ...this.featureContext(google, budget), google };
      for (const w of await this.watched(google)) {
        if (w.role === row.role && w.calendarId === calendarId && w.feature.onCalendarChanged) {
          await w.feature.onCalendarChanged(ctx, { role: w.role, calendarId });
        }
      }
      // Only now: if a feature failed above, the next check reports the change again.
      acknowledgeChange(this.sql, key);
    }
    this.jobs.enqueue(CORE_JOBS.check, { key }, { key: `sync:${key}`, dueAt: this.now() + SYNC_INTERVAL_MS });
  }

  private maintenance(): void {
    const now = this.now();
    this.activity.purge();
    this.needsYou.purge();
    this.sessions.purgeExpired();
    this.sql.run('DELETE FROM oauth_states WHERE expires_at < ?', now);
    this.sql.run(`DELETE FROM jobs WHERE status = 'dead' AND last_error_at < ?`, now - 30 * 24 * 3600_000);
    this.sql.run('DELETE FROM runs WHERE started_at < ?', now - 30 * 24 * 3600_000);
    purgeDeleted(this.sql, now, this.features.flatMap((f) => f.softDeleteTables ?? []));
    this.jobs.enqueue(CORE_JOBS.maintenance, {}, { key: 'core:maintenance', dueAt: now + MAINTENANCE_INTERVAL_MS });
  }

  countApi(api: string): void {
    const month = new Date(this.now()).toISOString().slice(0, 7);
    this.sql.run(
      `INSERT INTO api_usage (month, api, count) VALUES (?, ?, 1)
       ON CONFLICT(month, api) DO UPDATE SET count = count + 1`,
      month, api
    );
  }

  /** For the status tiles. */
  lastCheckedAt(role: ConnectionRole): number | null {
    return this.sql.one<{ t: number | null }>('SELECT MAX(last_checked_at) AS t FROM calendar_sync WHERE role = ?', role)?.t ?? null;
  }
}
