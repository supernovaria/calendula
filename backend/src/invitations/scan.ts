import type { CalendarEvent, CalendarListEntry, ConnectionRole } from '../google/types';
import { deriveEventId } from '../crypto/lookup';
import { openJson, seal } from '../crypto/seal';
import { upsertDerived, markOwned } from '../google/upsert';
import { log } from '../log';
import { COPY_FEATURE } from './copy';
import {
  createSource, getConfig, liveSources, refHash, setConfig, turnOnTravelInfoByDefault, type InvitationsConfig, type SourceRow, type Store,
} from './store';
import { TRAVEL_INFO_JOB, TRAVEL_INFO_KEY } from './travel-info';
import { flagStaleSources, forgetItem, JOBS, store, type TickCtx } from './sync';

export const SCAN_INTERVAL_MS = 6 * 3600_000;
export const DAILY_MS = 24 * 3600_000;
export const OPTIONAL_NAME = 'Optional';
export const MAYBE_NAME = 'Maybe';

/** Google's own generated calendars, never sources. */
function isSystemCalendar(id: string): boolean {
  return /#(holiday|contacts|weather|weeknum)@group\.v\.calendar\.google\.com$/.test(id);
}

async function listAll(ctx: TickCtx, role: ConnectionRole): Promise<CalendarListEntry[]> {
  const out: CalendarListEntry[] = [];
  let token: string | undefined;
  do {
    const page = await ctx.google.listCalendarsPage(role, token);
    out.push(...(page.items ?? []));
    token = page.nextPageToken;
  } while (token);
  return out;
}

export function isRelayCalendar(cfg: InvitationsConfig, entry: { id: string; primary?: boolean }): boolean {
  return cfg.relay_calendar === 'primary' ? entry.primary === true : entry.id === cfg.relay_calendar;
}

/**
 * Reads the sender's calendar list: remembers it for "add source", adds newly appearing
 * calendars as sources (on, marked auto-added), adopts the "Optional" calendar. Also
 * makes sure the main account has its "Maybe" calendar. Runs every 6 hours.
 *
 * The first read only adds subscribed calendars (not ones the account owns), so the old
 * account's own calendars (Daily Agenda, Events, …) aren't turned into invitations; they
 * can still be added by hand.
 */
export async function scan(ctx: TickCtx): Promise<void> {
  const s = store(ctx);
  await turnOnTravelInfoByDefault(s);
  let cfg = await getConfig(s);
  const now = ctx.now();

  if (ctx.connections.isUsable('sender')) {
    const entries = await listAll(ctx, 'sender');
    const firstRun = !cfg.scanned_once;
    if (!cfg.optional_calendar) {
      const opt = entries.find((e) => e.summary === OPTIONAL_NAME && e.accessRole === 'owner' && !e.primary);
      if (opt) cfg = await setConfig(s, { optional_calendar: opt.id });
    }
    const live = new Set(liveSources(s).map((r) => r.ref_hash));
    for (const e of entries) {
      const hash = await refHash(ctx.keys, 'calendar', e.id);
      const known = ctx.sql.one('SELECT 1 AS x FROM inv_sender_calendars WHERE ref_hash = ?', hash) !== null;
      ctx.sql.run(
        `INSERT INTO inv_sender_calendars (ref_hash, id_sealed, name_sealed, access_role, is_primary, color, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(ref_hash) DO UPDATE SET name_sealed = excluded.name_sealed, access_role = excluded.access_role,
           is_primary = excluded.is_primary, color = excluded.color, last_seen_at = excluded.last_seen_at`,
        hash, await seal(ctx.keys, e.id, `inv_sender_calendars/${hash}/id`),
        e.summary ? await seal(ctx.keys, e.summary, `inv_sender_calendars/${hash}/name`) : null,
        e.accessRole, e.primary ? 1 : 0, e.backgroundColor ?? null, now, now
      );
      if (isRelayCalendar(cfg, e) || isSystemCalendar(e.id) || live.has(hash)) continue;
      const isOptional = e.id === cfg.optional_calendar;
      if (known && !isOptional) continue;
      if (ctx.sql.one('SELECT 1 AS x FROM inv_blocked WHERE ref_hash = ?', hash)) continue;
      if (firstRun && e.accessRole === 'owner' && !isOptional) continue;
      const src = await createSource(s, { kind: 'calendar', ref: e.id, name: e.summary ?? null, autoAdded: true });
      live.add(hash);
      ctx.activity.add('source_added', { refs: [src.id], params: { auto: true, kind: 'calendar', source_id: src.id } });
      ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
    }
    // Calendars gone from the list drop out of "add source".
    ctx.sql.run('DELETE FROM inv_sender_calendars WHERE last_seen_at < ?', now);
    if (firstRun) cfg = await setConfig(s, { scanned_once: true });
  }

  if (ctx.connections.isUsable('main')) await ensureMaybe(ctx, cfg);

  ctx.jobs.enqueue(JOBS.scan, {}, { key: 'inv:scan', dueAt: now + SCAN_INTERVAL_MS });
}

/** The main account's "Maybe" calendar: adopted if one exists, else created, then a source. */
async function ensureMaybe(ctx: TickCtx, cfg: InvitationsConfig): Promise<void> {
  const s = store(ctx);
  let id = cfg.maybe_calendar;
  if (!id) {
    const entries = await listAll(ctx, 'main');
    id = entries.find((e) => e.summary === MAYBE_NAME && e.accessRole === 'owner' && !e.primary)?.id ?? null;
    if (!id) id = (await ctx.google.insertCalendar('main', { summary: MAYBE_NAME, timeZone: cfg.timezone })).id;
    await setConfig(s, { maybe_calendar: id });
  }
  const hash = await refHash(ctx.keys, 'maybe', id);
  if (liveSources(s).some((r) => r.ref_hash === hash)) return;
  if (ctx.sql.one('SELECT 1 AS x FROM inv_blocked WHERE ref_hash = ?', hash)) return;
  const src = await createSource(s, { kind: 'maybe', ref: id, name: MAYBE_NAME, autoAdded: true });
  ctx.activity.add('source_added', { refs: [src.id], params: { auto: true, kind: 'maybe', source_id: src.id } });
  ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
}

/**
 * Once a day: the 60-day window slides, so every source is re-read; the cache of passed
 * events is purged; answers are read back.
 */
export async function daily(ctx: TickCtx): Promise<void> {
  const now = ctx.now();
  purgePassed(store(ctx), ctx);
  flagStaleSources(ctx, liveSources(store(ctx)));
  for (const src of liveSources(store(ctx))) {
    ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
  }
  ctx.jobs.enqueue(JOBS.readback, {}, { key: 'inv:readback' });
  ctx.jobs.enqueue(TRAVEL_INFO_JOB, { since: null }, { key: TRAVEL_INFO_KEY, dueAt: now + 10 * 60_000 });
  ctx.jobs.enqueue(JOBS.daily, {}, { key: 'inv:daily', dueAt: now + DAILY_MS });
}

/** Drops cache rows of events that have passed, and rows of sources that no longer exist. */
export function purgePassed(s: Store, ctx: TickCtx): void {
  const now = s.now();
  for (const r of s.sql.all<{ id: string }>(
    `SELECT id FROM inv_items WHERE ends_at <= ? OR source_id NOT IN (SELECT id FROM inv_sources)`, now
  )) forgetItem(ctx, r.id);
  s.sql.run('DELETE FROM inv_instances WHERE ends_at <= ?', now);
}

// ---- Regular events (UI-SPEC 2.4) --------------------------------------------------------

export interface RegularEventRequest {
  title: string;
  place: string | null;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  rrule: string;
}

/** Creates a recurring event in the sender's Optional calendar (made if missing). */
export async function createRegular(ctx: TickCtx, id: string): Promise<void> {
  const s = store(ctx);
  const row = ctx.sql.one<{ sealed: string; status: string }>('SELECT sealed, status FROM inv_regular WHERE id = ?', id);
  if (!row || row.status !== 'queued') return;
  const req = await openJson<RegularEventRequest>(ctx.keys, row.sealed, `inv_regular/${id}`);
  await putInOptional(ctx, await deriveEventId(ctx.keys, COPY_FEATURE, `regular|${id}`), {
    summary: req.title,
    ...(req.place ? { location: req.place } : {}),
    start: req.start,
    end: req.end,
    recurrence: [req.rrule],
  }, `regular:${id}`);
  // The form's content isn't needed any more.
  ctx.sql.run(`UPDATE inv_regular SET status = 'created', sealed = '' WHERE id = ?`, id);
  ctx.activity.add('regular_event_created', { refs: [id], params: { regular_id: id } });
  log.info('inv_regular_created', { regular: id });
}

/**
 * Writes an event into the sender's Optional calendar (made if missing, and a source from then
 * on), so it reaches you as an invitation. Returns that calendar's ID.
 */
export async function putInOptional(ctx: TickCtx, eventId: string, event: Partial<CalendarEvent>, ref: string): Promise<string> {
  const s = store(ctx);
  let cfg = await getConfig(s);
  if (!cfg.optional_calendar) {
    const entries = await listAll(ctx, 'sender');
    const found = entries.find((e) => e.summary === OPTIONAL_NAME && e.accessRole === 'owner' && !e.primary)?.id;
    const created = found ?? (await ctx.google.insertCalendar('sender', { summary: OPTIONAL_NAME, timeZone: event.start?.timeZone ?? cfg.timezone })).id;
    cfg = await setConfig(s, { optional_calendar: created });
  }
  const optional = cfg.optional_calendar!;
  await upsertDerived(ctx.google, 'sender', optional, eventId, markOwned(event, COPY_FEATURE, ref), 'none');

  let src: SourceRow | undefined = undefined;
  const hash = await refHash(ctx.keys, 'calendar', optional);
  src = liveSources(s).find((r) => r.ref_hash === hash);
  if (!src) {
    src = await createSource(s, { kind: 'calendar', ref: optional, name: OPTIONAL_NAME, autoAdded: true });
    ctx.activity.add('source_added', { refs: [src.id], params: { auto: true, kind: 'calendar', source_id: src.id } });
  }
  ctx.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
  return optional;
}
