import type { Feature, FeatureContext } from '../brain/features';
import type { Sql } from '../brain/sql';
import { AppError } from '../brain/errors';
import { openJson, sealJson } from '../crypto/seal';
import { apiError, json, readBody } from '../api/http';
import { isoWithOffset, localMinutesSinceMidnight, parseTimeStr } from '../travel/timezone';
import { pushSubContext, sendPush, type PushSubscriptionKeys } from './webpush';
import { log } from '../log';

/**
 * Push notifications from features (UI-SPEC 5): which kinds are on, the "leave time
 * changed by more than X min" threshold, and quiet hours. Features call notify(), which
 * only writes a sealed entry to an outbox and queues the flush job; the flush job sends
 * (inside a tick, through its budget). During quiet hours entries wait until they end.
 * An entry can expire (a changed leave time is pointless once you've left).
 *
 * The installation's timezone lives in meta('timezone'); the travel settings edit it.
 */
export const NOTIFICATION_KINDS = ['leave_time_changed', 'going_changed', 'needs_you', 'health'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const DEFAULT_TIMEZONE = 'Europe/Berlin';
export const FLUSH_JOB = 'notifications.flush';
export const HEALTH_JOB = 'notifications.health';
const FLUSH_KEY = 'notifications:flush';

/**
 * Needs-you kinds that mean the helper itself is unwell (PLAN 6.8): each new item of
 * these sends one `health` push.
 */
export const HEALTH_NEEDS_YOU = ['connection_broken', 'source_stale', 'source_error', 'job_failed'] as const;
/** Params copied into a health push: codes and opaque IDs only (no titles, emails or addresses). */
const HEALTH_PARAMS = ['role', 'code', 'job_kind', 'source_id', 'http'] as const;

export interface NotificationSettings {
  kinds: Record<NotificationKind, boolean>;
  leave_threshold_minutes: number;
  quiet_hours: { from: string; to: string } | null;
}

export const NOTIFICATIONS_MIGRATIONS = [
  {
    id: 'notifications/0001',
    sql: `
      CREATE TABLE notification_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        kinds TEXT NOT NULL,                  -- JSON { kind: bool }
        leave_threshold_minutes INTEGER NOT NULL DEFAULT 10,
        quiet_from TEXT,                      -- HH:MM, local time
        quiet_to TEXT
      );
      INSERT INTO notification_settings (id, kinds) VALUES (1, '{}');

      -- Waiting pushes. The payload is sealed: it holds times, never titles or addresses.
      CREATE TABLE push_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        payload_sealed TEXT NOT NULL,
        expires_at INTEGER,
        created_at INTEGER NOT NULL
      );
    `,
  },
];

export function installationTimezone(sql: Sql): string {
  return sql.one<{ value: string }>(`SELECT value FROM meta WHERE key = 'timezone'`)?.value ?? DEFAULT_TIMEZONE;
}

/** An epoch as ISO 8601 with the installation's offset, e.g. "2026-12-22T19:00:00+01:00" (needs-you and activity params). */
export function installationIso(sql: Sql, epoch: number): string {
  return isoWithOffset(epoch, installationTimezone(sql));
}

/** Activity params for an entry about one event: `{event_start}` when `starts` holds exactly one, else nothing. */
export function oneEventStart(sql: Sql, starts: Iterable<number>): { event_start?: string } {
  const all = [...starts];
  return all.length === 1 ? { event_start: installationIso(sql, all[0]!) } : {};
}

export function setInstallationTimezone(sql: Sql, tz: string): void {
  sql.run(`INSERT INTO meta (key, value) VALUES ('timezone', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, tz);
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz.length <= 64;
  } catch {
    return false;
  }
}

export function notificationSettings(sql: Sql): NotificationSettings {
  const row = sql.one<{ kinds: string; leave_threshold_minutes: number; quiet_from: string | null; quiet_to: string | null }>(
    'SELECT * FROM notification_settings WHERE id = 1'
  );
  const stored = JSON.parse(row?.kinds ?? '{}') as Partial<Record<NotificationKind, boolean>>;
  const kinds = Object.fromEntries(NOTIFICATION_KINDS.map((k) => [k, stored[k] ?? true])) as Record<NotificationKind, boolean>;
  return {
    kinds,
    leave_threshold_minutes: row?.leave_threshold_minutes ?? 10,
    quiet_hours: row?.quiet_from && row.quiet_to ? { from: row.quiet_from, to: row.quiet_to } : null,
  };
}

/** Milliseconds until quiet hours end, or 0 when it isn't quiet now. Handles windows across midnight. */
export function quietRemainingMs(settings: NotificationSettings, now: number, tz: string): number {
  const q = settings.quiet_hours;
  if (!q) return 0;
  const from = parseTimeStr(q.from);
  const to = parseTimeStr(q.to);
  if (from === null || to === null || from === to) return 0;
  const cur = localMinutesSinceMidnight(new Date(now), tz);
  const inside = from < to ? cur >= from && cur < to : cur >= from || cur < to;
  if (!inside) return 0;
  const minutes = (to - cur + 1440) % 1440;
  const secondsIntoMinute = Math.floor((now % 60_000) / 1000);
  return minutes * 60_000 - secondsIntoMinute * 1000;
}

type NotifyCtx = Pick<FeatureContext, 'sql' | 'keys' | 'jobs' | 'now'>;

/** Queues a push of `kind` (dropped when that kind is switched off). Never sends inline. */
export async function notify(
  ctx: NotifyCtx, kind: NotificationKind, payload: Record<string, string | number | boolean>, opts: { expiresAt?: number } = {}
): Promise<boolean> {
  const settings = notificationSettings(ctx.sql);
  if (!settings.kinds[kind]) return false;
  const now = ctx.now();
  ctx.sql.run('INSERT INTO push_outbox (kind, payload_sealed, expires_at, created_at) VALUES (?, ?, ?, ?)',
    kind, 'pending', opts.expiresAt ?? null, now);
  const id = ctx.sql.one<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
  try {
    ctx.sql.run('UPDATE push_outbox SET payload_sealed = ? WHERE id = ?',
      await sealJson(ctx.keys, { kind, ...payload }, `push_outbox/${id}`), id);
  } catch (err) {
    ctx.sql.run('DELETE FROM push_outbox WHERE id = ?', id);
    throw err;
  }
  const wait = quietRemainingMs(settings, now, installationTimezone(ctx.sql));
  ctx.jobs.enqueue(FLUSH_JOB, {}, { key: FLUSH_KEY, dueAt: now + wait });
  return true;
}

/** Sends what's waiting to every subscribed device. Runs as a job, inside a tick. */
export async function flushOutbox(ctx: FeatureContext): Promise<void> {
  const now = ctx.now();
  const wait = quietRemainingMs(notificationSettings(ctx.sql), now, installationTimezone(ctx.sql));
  if (wait > 0) {
    ctx.jobs.enqueue(FLUSH_JOB, {}, { key: FLUSH_KEY, dueAt: now + wait });
    return;
  }
  if (!ctx.budget) throw new AppError('internal_error', false, { reason: 'no_budget' });
  ctx.sql.run('DELETE FROM push_outbox WHERE expires_at IS NOT NULL AND expires_at <= ?', now);
  const entries = ctx.sql.all<{ id: number; payload_sealed: string }>('SELECT id, payload_sealed FROM push_outbox ORDER BY id');
  const subs = ctx.sql.all<{ id: string; endpoint_hash: string; subscription_sealed: string }>('SELECT id, endpoint_hash, subscription_sealed FROM push_subscriptions');
  if (subs.length === 0) {
    ctx.sql.run('DELETE FROM push_outbox');
    return;
  }
  const vapid = {
    publicKey: ctx.env.VAPID_PUBLIC_KEY, privateKey: ctx.env.VAPID_PRIVATE_KEY,
    subject: ctx.env.VAPID_SUBJECT ?? 'mailto:noreply@example.invalid',
  };
  for (const entry of entries) {
    let payload: Record<string, unknown>;
    try {
      payload = await openJson<Record<string, unknown>>(ctx.keys, entry.payload_sealed, `push_outbox/${entry.id}`);
    } catch {
      // Unreadable (e.g. left half-written by an interrupted notify): drop it, don't block the rest.
      ctx.sql.run('DELETE FROM push_outbox WHERE id = ?', entry.id);
      log.warn('push_entry_dropped', { entry: entry.id });
      continue;
    }
    // Take the whole entry's budget up front, so an entry is never sent to only some devices.
    ctx.budget.take(subs.length);
    for (const sub of subs) {
      // One broken device must not hold back the others (or resend to them on retry).
      try {
        const keys = await openJson<PushSubscriptionKeys>(ctx.keys, sub.subscription_sealed, pushSubContext(sub.endpoint_hash));
        ctx.countApi('push');
        const result = await sendPush(ctx.fetch, keys, payload, vapid, now, { ttlSeconds: 6 * 3600, urgency: 'high' });
        if (result.status === 'gone') ctx.sql.run('DELETE FROM push_subscriptions WHERE id = ?', sub.id);
        log.info('push_sent', { kind: String(payload.kind), status: result.status, http: result.push_service_status });
      } catch (err) {
        log.error('push_failed', { kind: String(payload.kind), subscription: sub.id, name: err instanceof Error ? err.name : 'unknown' });
      }
    }
    ctx.sql.run('DELETE FROM push_outbox WHERE id = ?', entry.id);
  }
}

/** One push for a new health item; skipped when it was resolved or dismissed meanwhile. */
export async function sendHealth(ctx: FeatureContext, needsYouId: string): Promise<void> {
  const item = ctx.needsYou.get(needsYouId);
  if (!item || !(HEALTH_NEEDS_YOU as readonly string[]).includes(item.kind)) return;
  const payload: Record<string, string | number> = { problem: item.kind, needs_you_id: item.id };
  for (const k of HEALTH_PARAMS) if (item.params[k] !== undefined) payload[k] = item.params[k]!;
  await notify(ctx, 'health', payload);
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** GET/PATCH /api/v1/notifications, the flush job and the outbox tables. */
export const notificationsFeature: Feature = {
  name: 'notifications',
  migrations: NOTIFICATIONS_MIGRATIONS,
  jobs: {
    [FLUSH_JOB]: (ctx) => flushOutbox(ctx),
    [HEALTH_JOB]: (ctx, p) => sendHealth(ctx, String((p as { id?: unknown }).id ?? '')),
  },
  onNeedsYouCreated(ctx, item) {
    if (!(HEALTH_NEEDS_YOU as readonly string[]).includes(item.kind)) return;
    // A push job that failed can't report itself by push (and mustn't start a loop).
    if (item.kind === 'job_failed' && String(item.params.job_kind ?? '').startsWith('notifications.')) return;
    ctx.jobs.enqueue(HEALTH_JOB, { id: item.id }, { key: `notifications:health:${item.id}` });
  },
  routes(r) {
    const view = (sql: Sql) => ({ ...notificationSettings(sql), timezone: installationTimezone(sql), kinds_available: NOTIFICATION_KINDS });
    r.on('GET', '/api/v1/notifications', (_req, _p, { s }) => json(view(s.sql)));
    r.on('PATCH', '/api/v1/notifications', async (req, _p, { s }) => {
      const body = await readBody<Record<string, unknown>>(req);
      if (!body || typeof body !== 'object') return apiError('invalid', 400, { field: 'body' });
      const current = notificationSettings(s.sql);
      const kinds = { ...current.kinds };
      if (body.kinds !== undefined) {
        if (!body.kinds || typeof body.kinds !== 'object') return apiError('invalid', 400, { field: 'kinds' });
        for (const [k, v] of Object.entries(body.kinds as Record<string, unknown>)) {
          if (!(NOTIFICATION_KINDS as readonly string[]).includes(k) || typeof v !== 'boolean') return apiError('invalid', 400, { field: `kinds.${k}` });
          kinds[k as NotificationKind] = v;
        }
      }
      let threshold = current.leave_threshold_minutes;
      if (body.leave_threshold_minutes !== undefined) {
        const v = body.leave_threshold_minutes;
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 240) return apiError('invalid', 400, { field: 'leave_threshold_minutes' });
        threshold = v;
      }
      let quiet = current.quiet_hours;
      if (body.quiet_hours !== undefined) {
        const q = body.quiet_hours as { from?: unknown; to?: unknown } | null;
        if (q === null) quiet = null;
        else if (typeof q !== 'object' || typeof q.from !== 'string' || !HHMM.test(q.from)) return apiError('invalid', 400, { field: 'quiet_hours.from' });
        else if (typeof q.to !== 'string' || !HHMM.test(q.to)) return apiError('invalid', 400, { field: 'quiet_hours.to' });
        else quiet = { from: q.from, to: q.to };
      }
      s.sql.run('UPDATE notification_settings SET kinds = ?, leave_threshold_minutes = ?, quiet_from = ?, quiet_to = ? WHERE id = 1',
        JSON.stringify(kinds), threshold, quiet?.from ?? null, quiet?.to ?? null);
      return json(view(s.sql));
    });
  },
};
