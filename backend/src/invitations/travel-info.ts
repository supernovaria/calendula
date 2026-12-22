import type { FeatureContext } from '../brain/features';
import { lookupHash } from '../crypto/lookup';
import type { KeyRing } from '../crypto/keys';
import { httpStatusOf } from '../google/client';
import type { CalendarEvent } from '../google/types';
import { log } from '../log';
import { buildDescription } from './copy';
import { getConfig, getSource, openCache, sourcePlainRules, type ItemCache, type ItemRow } from './store';
import type { TickCtx } from './sync';
import { DAY_MS, epochOf } from './time';

/**
 * Travel time and clashes in an invitation's description (PLAN 6.1), for single events
 * of sources whose rule `add_travel_info` is on. The line lives only in the copy at
 * Google; the brain keeps a keyed hash of it (`inv_items.travel_hash`) to notice changes,
 * and when it was computed (`travel_at`).
 *
 * Computed when the relay writes a copy, and refreshed (description only, never start,
 * end or recurrence) when the main account's travel calendars change, when the rule is
 * switched, and at most daily otherwise. A copy is patched only when its line changed.
 */
export interface TravelInfoProvider {
  /** Main-account calendars whose changes can change the lines; empty when travel info is off. */
  calendars(ctx: FeatureContext): Promise<string[]>;
  /** One read covering [fromMs, toMs) shared by many lines; null when travel info is off. */
  window(ctx: TickCtx, fromMs: number, toMs: number): Promise<unknown[] | null>;
  /** The line; { ok: false } when the lookup failed (keep what the copy has). */
  line(ctx: TickCtx, event: CalendarEvent, around?: unknown[] | null): Promise<{ ok: true; line: string | null } | { ok: false }>;
}

export const TRAVEL_INFO_JOB = 'invitations.travel_info';
/** Routine refresh (after a sync, daily): lines older than a day, or whose rule was switched. */
export const TRAVEL_INFO_KEY = 'inv:travel';
/** After a change in the travel calendars: every line computed before `since`. */
export const TRAVEL_INFO_GOING_KEY = 'inv:travel:going';
export const GOING_DEBOUNCE_MS = 2 * 60_000;
/** Copies per job run, so a long refresh finishes in steps instead of looking stuck. */
const BATCH = 10;

/** Hash of what the copy's description carries: "off" (no line, rule off) or the line. */
export async function travelHash(keys: KeyRing, on: boolean, line: string | null): Promise<string> {
  return (await lookupHash(keys, 'inv-travel', on ? `on|${line ?? ''}` : 'off')).slice(0, 24);
}

/** The event as the travel summary needs it: absolute times, the copy's ID (no clash with itself). */
export function travelEvent(row: ItemRow, cache: ItemCache, zone: string): CalendarEvent {
  const iso = (t: ItemCache['start']) => {
    if (!t.dateTime) return t;
    const ms = epochOf(t, zone);
    return Number.isFinite(ms) ? { dateTime: new Date(ms).toISOString() } : t;
  };
  return { id: row.copy_id, summary: cache.title, location: cache.place, start: iso(cache.start), end: iso(cache.end) };
}

/** The description with the line (or without, when null). */
export function describedWith(cache: ItemCache, line: string | null): string {
  return buildDescription(cache.link, line);
}

/** Whether the source's copies should carry the line. */
export async function travelRuleOn(ctx: FeatureContext, sourceId: string, provider: TravelInfoProvider | undefined): Promise<boolean> {
  if (!provider) return false;
  const src = getSource({ sql: ctx.sql, keys: ctx.keys, now: ctx.now }, sourceId);
  if (!src || !src.enabled) return false;
  return (await sourcePlainRules({ sql: ctx.sql, keys: ctx.keys, now: ctx.now }, src)).add_travel_info;
}

export async function refreshTravelInfo(ctx: TickCtx, provider: TravelInfoProvider | undefined, since: number | null): Promise<void> {
  if (!provider || !ctx.connections.isUsable('sender')) return;
  const now = ctx.now();
  const cutoff = Math.max(since ?? 0, now - DAY_MS);
  const candidates = ctx.sql.all<ItemRow & { travel_hash: string | null; travel_at: number | null }>(
    `SELECT i.* FROM inv_items i JOIN inv_sources s ON s.id = i.source_id
     WHERE s.deleted_at IS NULL AND i.kind = 'single' AND i.want = 'send' AND i.sent_hash IS NOT NULL AND i.starts_at > ?
     ORDER BY i.starts_at`, now
  );
  if (candidates.length === 0) return;
  const off = await travelHash(ctx.keys, false, null);
  const ruleOn = new Map<string, boolean>();
  const due: Array<{ row: (typeof candidates)[number]; on: boolean }> = [];
  for (const row of candidates) {
    if (!ruleOn.has(row.source_id)) ruleOn.set(row.source_id, await travelRuleOn(ctx, row.source_id, provider));
    const on = ruleOn.get(row.source_id)!;
    const stale = row.travel_at === null || row.travel_at < cutoff;
    const switched = on ? row.travel_hash === null || row.travel_hash === off : row.travel_hash !== off;
    if ((on && stale) || switched) due.push({ row, on });
    if (due.length > BATCH) break;
  }
  if (due.length === 0) return;
  const batch = due.slice(0, BATCH);

  const cfg = await getConfig({ sql: ctx.sql, keys: ctx.keys, now: ctx.now });
  const onRows = batch.filter((d) => d.on).map((d) => d.row);
  const around = onRows.length
    ? await provider.window(ctx, Math.min(...onRows.map((r) => r.starts_at)), Math.max(...onRows.map((r) => r.ends_at)))
    : null;

  let patched = 0;
  for (const { row, on } of batch) {
    const cache = await openCache({ sql: ctx.sql, keys: ctx.keys, now: ctx.now }, row);
    if (!cache) {
      // Nothing to build the line from: don't pick it again until a day has passed.
      ctx.sql.run('UPDATE inv_items SET travel_hash = COALESCE(travel_hash, ?), travel_at = ? WHERE id = ?',
        await travelHash(ctx.keys, on, null), now, row.id);
      continue;
    }
    const t = on ? await provider.line(ctx, travelEvent(row, cache, cfg.timezone), around) : { ok: true as const, line: null };
    // A copy without a line (never computed, or "off") needs no write to stay without one.
    const hasNoLine = row.travel_hash === null || row.travel_hash === off;
    if (!t.ok) {
      // Keep what the copy has; try again with the next change or after a day.
      const keep = hasNoLine ? await travelHash(ctx.keys, true, null) : row.travel_hash;
      ctx.sql.run('UPDATE inv_items SET travel_hash = ?, travel_at = ? WHERE id = ?', keep, now, row.id);
      continue;
    }
    const hash = await travelHash(ctx.keys, on, t.line);
    if (hash !== row.travel_hash && !(hasNoLine && t.line === null)) {
      try {
        await ctx.google.patchEvent('sender', cfg.relay_calendar, row.copy_id, { description: describedWith(cache, t.line) }, 'externalOnly');
        patched++;
      } catch (err) {
        // Removed by hand (the relay makes it again when the source changes) or refused: leave it.
        if (httpStatusOf(err) !== 404 && httpStatusOf(err) !== 400) throw err;
      }
    }
    ctx.sql.run('UPDATE inv_items SET travel_hash = ?, travel_at = ? WHERE id = ?', hash, now, row.id);
  }
  if (patched) log.info('inv_travel_info', { patched });
  if (due.length > BATCH) {
    ctx.jobs.enqueue(TRAVEL_INFO_JOB, { since }, { key: since === null ? TRAVEL_INFO_KEY : TRAVEL_INFO_GOING_KEY });
  }
}
