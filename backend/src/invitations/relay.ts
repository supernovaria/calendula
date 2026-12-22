import { AppError } from '../brain/errors';
import { httpStatusOf } from '../google/client';
import { markOwned, upsertDerived } from '../google/upsert';
import type { CalendarEvent } from '../google/types';
import { seal, open } from '../crypto/seal';
import { log } from '../log';
import { installationIso, oneEventStart } from '../push/notify';
import { changedKeys, COPY_FEATURE, instanceFields, seriesFields, type CopyFields } from './copy';
import { epochOf } from './time';
import {
  fieldHashes, getConfig, getSource, openCache, setPending, type ItemCache, type ItemRow,
} from './store';
import { forgetItem, inviteAddress, JOBS, READBACK_DAYS, store, type InvitationOptions, type TickCtx } from './sync';
import { dupHash, findEventLink } from './dup';
import { describedWith, travelEvent, travelHash, travelRuleOn } from './travel-info';
import { DAY_MS } from './time';

const HOUR_MS = 3600_000;

/**
 * Makes the sender's copies match what sync decided: create (paced), update only the
 * changed fields, cancel. Every write is saved right away, so a tick that runs out of
 * budget continues where it stopped.
 */
export async function relaySource(ctx: TickCtx, sourceId: string, opts: InvitationOptions = {}): Promise<void> {
  const s = store(ctx);
  const src = getSource(s, sourceId, true);
  const cfg = await getConfig(s);
  const now = ctx.now();
  if (!ctx.connections.isUsable('sender')) return; // reconnecting re-runs the sync
  const address = await inviteAddress(ctx, cfg);
  if (!address) return; // no main account yet: nothing to invite

  const rows = ctx.sql.all<ItemRow>(
    `SELECT * FROM inv_items WHERE source_id = ? AND (
       (want = 'send' AND (sent_hash IS NULL OR sent_hash != desired_hash)) OR (want = 'none' AND sent_hash IS NOT NULL)
       OR (want = 'none' AND sent_hash IS NULL AND in_source = 0)
     ) ORDER BY kind = 'instance', starts_at`, sourceId
  );
  const counts = { created: 0, updated: 0, cancelled: 0 };
  /** Start of each event written, for the activity entry's `event_start` when it's one event. */
  const starts: number[] = [];
  let paced = false;
  const paceExempt = src?.kind === 'maybe';
  const travelOn = await travelRuleOn(ctx, sourceId, opts.travelInfo);
  /**
   * The travel line for a single event's copy, computed only when the copy is written
   * anyway (PLAN 6.1). null: the lookup failed, leave the description as it is.
   */
  const travel = async (row: ItemRow, cache: ItemCache) => {
    if (row.kind !== 'single' || !opts.travelInfo) return null;
    const t = travelOn ? await opts.travelInfo.line(ctx, travelEvent(row, cache, cfg.timezone)) : { ok: true as const, line: null };
    return t.ok ? { line: t.line, hash: await travelHash(ctx.keys, travelOn, t.line) } : null;
  };
  let allowance = Math.max(0, cfg.pace_per_hour - (ctx.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM inv_sends WHERE at > ?', now - HOUR_MS)?.n ?? 0));

  for (const row of rows) {
    if (row.want === 'none') {
      if (row.sent_hash) {
        await ctx.google.deleteEvent('sender', cfg.relay_calendar, row.copy_id, 'externalOnly');
        counts.cancelled++;
        starts.push(row.starts_at);
        ctx.sql.run('UPDATE inv_items SET sent_hash = NULL, sent_at = NULL, updated_at = ? WHERE id = ?', now, row.id);
        ctx.sql.run('DELETE FROM inv_instances WHERE item_id = ?', row.id);
      }
      if (row.in_source === 0) forgetItem(ctx, row.id);
      continue;
    }

    const cache = await openCache(s, row);
    if (!cache) continue;

    if (row.kind === 'instance') {
      const master = row.master_id ? ctx.sql.one<ItemRow>('SELECT * FROM inv_items WHERE id = ?', row.master_id) : null;
      if (!master?.sent_hash) continue; // the series copy doesn't exist (yet)
      const fields = instanceFields(cache);
      const hashes = await fieldHashes(ctx.keys, fields);
      try {
        if (fields.status === 'cancelled') {
          await ctx.google.deleteEvent('sender', cfg.relay_calendar, row.copy_id, 'externalOnly');
        } else {
          const keys = changedKeys(hashes, row.sent_hash ? JSON.parse(row.sent_hash) : null);
          if (keys.length) await ctx.google.patchEvent('sender', cfg.relay_calendar, row.copy_id, pick(fields, keys), 'externalOnly');
        }
      } catch (err) {
        // A week that doesn't exist in the copy (e.g. moved off the pattern): nothing to change.
        if (!(httpStatusOf(err) === 404 || httpStatusOf(err) === 400)) throw err;
        log.warn('inv_instance_skipped', { source: sourceId, http: httpStatusOf(err) });
      }
      counts.updated++;
      starts.push(row.starts_at);
      ctx.sql.run('UPDATE inv_items SET sent_hash = ?, desired_hash = ?, sent_at = ?, updated_at = ? WHERE id = ?',
        JSON.stringify(hashes), JSON.stringify(hashes), now, now, row.id);
      continue;
    }

    const fields = seriesFields(cache, address, cfg.timezone);
    const hashes = await fieldHashes(ctx.keys, fields);
    const hashJson = JSON.stringify(hashes);
    if (!row.sent_hash) {
      if (!paceExempt && allowance <= 0) {
        paced = true;
        continue; // waiting: sent in a later hour
      }
      const t = await travel(row, cache);
      try {
        const body = t ? { ...fields, description: describedWith(cache, t.line) } : fields;
        await upsertDerived(ctx.google, 'sender', cfg.relay_calendar, row.copy_id, copyBody(body, row.id), 'externalOnly');
      } catch (err) {
        if (!refusedForGood(ctx, row, err)) throw err;
        continue;
      }
      if (row.kind === 'single') {
        ctx.sql.run('UPDATE inv_items SET travel_hash = ?, travel_at = ? WHERE id = ?', t?.hash ?? null, t ? now : null, row.id);
      }
      ctx.sql.run('INSERT INTO inv_sends (at) VALUES (?)', now);
      if (!paceExempt) allowance--;
      counts.created++;
      starts.push(row.starts_at);
      ctx.sql.run(
        `UPDATE inv_items SET sent_hash = ?, desired_hash = ?, sent_at = ?, updated_at = ?,
           maybe_state = CASE WHEN ? THEN 'confirm' ELSE maybe_state END WHERE id = ?`,
        hashJson, hashJson, now, now, src?.kind === 'maybe' ? 1 : 0, row.id
      );
      if (src?.kind === 'maybe') queueMaybeConfirm(ctx, sourceId, now);
      continue;
    }

    const keys = changedKeys(hashes, JSON.parse(row.sent_hash));
    if (keys.length) {
      // The source event changed: the travel line is recomputed too. Only the description
      // carries it, so start, end and recurrence are sent only when they changed themselves.
      const t = await travel(row, cache);
      const patch = pick(fields, keys);
      if (t && (t.hash !== row.travel_hash || keys.includes('description'))) patch.description = describedWith(cache, t.line);
      const full = t ? { ...fields, description: describedWith(cache, t.line) } : fields;
      let recreated = false;
      try {
        await ctx.google.patchEvent('sender', cfg.relay_calendar, row.copy_id, patch, 'externalOnly');
      } catch (err) {
        if (refusedForGood(ctx, row, err)) continue;
        if (httpStatusOf(err) !== 404) throw err;
        // The copy was removed by hand: make it again, exactly as on creation.
        await upsertDerived(ctx.google, 'sender', cfg.relay_calendar, row.copy_id, copyBody(full, row.id), 'externalOnly');
        recreated = true;
      }
      if (t) ctx.sql.run('UPDATE inv_items SET travel_hash = ?, travel_at = ? WHERE id = ?', t.hash, now, row.id);
      else if (recreated || keys.includes('description')) ctx.sql.run('UPDATE inv_items SET travel_hash = NULL WHERE id = ?', row.id);
      counts.updated++;
      starts.push(row.starts_at);
    }
    ctx.sql.run(
      `UPDATE inv_items SET sent_hash = ?, desired_hash = ?, updated_at = ?,
         maybe_state = CASE WHEN ? AND maybe_state IS NULL THEN 'confirm' ELSE maybe_state END WHERE id = ?`,
      hashJson, hashJson, now, src?.kind === 'maybe' ? 1 : 0, row.id
    );
    if (src?.kind === 'maybe') queueMaybeConfirm(ctx, sourceId, now);
  }

  if (counts.created + counts.updated + counts.cancelled > 0) {
    ctx.activity.add('invitations_sent', { counts, refs: [sourceId], params: { source_id: sourceId, ...oneEventStart(ctx.sql, starts) } });
    ctx.jobs.enqueue(JOBS.readback, {}, { key: 'inv:readback', dueAt: now + 2 * 60_000 });
  }
  if (paced) {
    const oldest = ctx.sql.one<{ at: number | null }>('SELECT MIN(at) AS at FROM inv_sends WHERE at > ?', now - HOUR_MS)?.at ?? now;
    ctx.jobs.enqueue(JOBS.relay, { source_id: sourceId }, { key: `inv:relay:${sourceId}`, dueAt: oldest + HOUR_MS + 1000 });
    if (src && !src.deleted_at) setPending(s, sourceId, 'backfill');
  } else if (src && !src.deleted_at) {
    setPending(s, sourceId, null);
  }
  ctx.sql.run('DELETE FROM inv_sends WHERE at < ?', now - DAY_MS);
}

/** The copy as created (and re-created after a manual delete): guests can't edit it, marked as ours. */
function copyBody(fields: CopyFields, itemId: string): Partial<CalendarEvent> {
  const body = markOwned({ ...(fields as Partial<CalendarEvent>), guestsCanModify: false, guestsCanInviteOthers: false } as Partial<CalendarEvent>, COPY_FEATURE, itemId);
  body.extendedProperties = { ...body.extendedProperties, shared: { ch_inv: '1' } };
  return body;
}

/** Queued right after each Maybe write, so a run that fails later still confirms it. */
function queueMaybeConfirm(ctx: TickCtx, sourceId: string, now: number): void {
  ctx.jobs.enqueue(JOBS.maybeConfirm, { source_id: sourceId }, { key: `inv:maybe:${sourceId}`, dueAt: now + 60_000 });
}

/**
 * Google refused one event for good (400: e.g. a rule or time it can't take). That event
 * is shown as not sent, with the reason, and the rest of the source carries on.
 */
function refusedForGood(ctx: TickCtx, row: ItemRow, err: unknown): boolean {
  if (httpStatusOf(err) !== 400) return false;
  ctx.sql.run(`UPDATE inv_items SET want = 'none', reason_code = 'google_error', updated_at = ? WHERE id = ?`, ctx.now(), row.id);
  log.warn('inv_copy_refused', { source: row.source_id, http: 400 });
  return true;
}

function pick(fields: CopyFields, keys: string[]): Partial<CalendarEvent> {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = (fields as Record<string, unknown>)[k];
  return out as Partial<CalendarEvent>;
}

/** Side effect of deleting a source (queued 60 s out, dropped by restore). */
export async function cancelSource(ctx: TickCtx, sourceId: string): Promise<void> {
  const src = getSource(store(ctx), sourceId, true);
  if (src && src.deleted_at === null) return; // restored meanwhile
  ctx.sql.run(`DELETE FROM inv_items WHERE source_id = ? AND maybe_state IN ('converted', 'deleting', 'kept')`, sourceId);
  ctx.sql.run(`UPDATE inv_items SET want = 'none', in_source = 0 WHERE source_id = ?`, sourceId);
  await relaySource(ctx, sourceId);
}

// ---- Answers from the main account ----------------------------------------------------

/**
 * Reads the main account's invitations (expanded, one row per week) and keeps each
 * one's answer. Answers given to single weeks of a series live on those weeks in Google,
 * so they are read here, never stored on the series.
 *
 * The same read feeds the duplicate guard (dup.ts): real invitations (organized by
 * someone other than you and the sender) with a Luma or Partiful link. When that set
 * changes, the sources with a copy of such an event are synced again, which withdraws
 * the copy or brings it back.
 */
export async function readBack(ctx: TickCtx): Promise<void> {
  const s = store(ctx);
  if (!ctx.connections.isUsable('main')) return;
  const cfg = await getConfig(s);
  const now = ctx.now();
  const copies = new Map(
    ctx.sql.all<{ id: string; copy_id: string }>(`SELECT id, copy_id FROM inv_items WHERE kind != 'instance' AND sent_hash IS NOT NULL`)
      .map((r) => [r.copy_id, r.id])
  );
  const senderEmail = (await ctx.connections.email('sender'))?.toLowerCase() ?? null;
  const real = new Set<string>();
  let pageToken: string | undefined;
  do {
    const query: Record<string, string> = {
      singleEvents: 'true',
      maxResults: '2500',
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + READBACK_DAYS * DAY_MS).toISOString(),
      fields: 'nextPageToken,items(id,status,recurringEventId,start,end,htmlLink,attendees(self,responseStatus),'
        + 'organizer(email,self),location,description,extendedProperties/shared)',
    };
    if (pageToken) query.pageToken = pageToken;
    const page = await ctx.google.listEvents('main', cfg.landing_calendar, query);
    for (const e of page.items) {
      if (e.status === 'cancelled') continue;
      const itemId = copies.get(e.id) ?? (e.recurringEventId ? copies.get(e.recurringEventId) : undefined);
      if (!itemId) {
        const organizer = e.organizer?.email?.toLowerCase();
        const ours = e.extendedProperties?.shared?.ch_inv === '1' || e.organizer?.self || !organizer || organizer === senderEmail;
        const linkKey = ours ? null : findEventLink(e.location, e.description);
        const hash = linkKey ? await dupHash(ctx.keys, linkKey, epochOf(e.start, cfg.timezone), cfg.timezone) : null;
        if (hash) real.add(hash);
        continue;
      }
      const answer = e.attendees?.find((a) => a.self)?.responseStatus ?? null;
      const starts = epochOf(e.start, cfg.timezone);
      const ends = epochOf(e.end, cfg.timezone);
      ctx.sql.run(
        `INSERT INTO inv_instances (id, item_id, starts_at, ends_at, answer, link_sealed, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
           answer = excluded.answer, link_sealed = excluded.link_sealed, seen_at = excluded.seen_at`,
        e.id, itemId, starts, Number.isFinite(ends) ? ends : starts, answer,
        e.htmlLink ? await seal(ctx.keys, e.htmlLink, `inv_instances/${e.id}/link`) : null, now
      );
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  ctx.sql.run('DELETE FROM inv_instances WHERE seen_at < ?', now);
  updateRealInvites(ctx, real);
}

/** Saves the set of real invitations' links; syncs the sources whose events came or went. */
function updateRealInvites(ctx: TickCtx, real: Set<string>): void {
  const before = new Set(ctx.sql.all<{ link_hash: string }>('SELECT link_hash FROM inv_real_invites').map((r) => r.link_hash));
  const changed = [...real].filter((h) => !before.has(h)).concat([...before].filter((h) => !real.has(h)));
  if (changed.length === 0) return;
  const now = ctx.now();
  ctx.sql.run('DELETE FROM inv_real_invites');
  for (const h of real) ctx.sql.run('INSERT INTO inv_real_invites (link_hash, seen_at) VALUES (?, ?)', h, now);
  const sources = new Set<string>();
  for (const h of changed) {
    for (const r of ctx.sql.all<{ source_id: string }>('SELECT DISTINCT source_id FROM inv_items WHERE dup_hash = ?', h)) sources.add(r.source_id);
  }
  for (const id of sources) ctx.jobs.enqueue(JOBS.sync, { source_id: id }, { key: `inv:sync:${id}` });
}

export async function instanceLink(ctx: { keys: TickCtx['keys'] }, id: string, sealed: string | null): Promise<string | null> {
  return sealed ? open(ctx.keys, sealed, `inv_instances/${id}/link`) : null;
}

/** "Undo decline": the main account sets its own answer back to "not answered". */
export async function resetAnswer(ctx: TickCtx, eventId: string): Promise<void> {
  const cfg = await getConfig(store(ctx));
  const event = await ctx.google.getEvent('main', cfg.landing_calendar, eventId);
  const attendees = (event.attendees ?? []).map((a) => (a.self ? { ...a, responseStatus: 'needsAction' as const } : a));
  if (!attendees.some((a) => a.self)) throw new AppError('not_found', false);
  await ctx.google.patchEvent('main', cfg.landing_calendar, eventId, { attendees }, 'externalOnly');
  ctx.sql.run(`UPDATE inv_instances SET answer = 'needsAction' WHERE id = ?`, eventId);
}

// ---- The Maybe calendar ------------------------------------------------------------------

/**
 * Finishes converting Maybe events (PLAN 2.3): the original is deleted only once the
 * invitation is confirmed in the main calendar, and only when it has no other guests
 * (deleting it would cancel their copy). Until confirmed, the job fails softly and the
 * queue retries it with backoff; after the last try it shows up as "needs you".
 */
export async function confirmMaybe(ctx: TickCtx, sourceId: string): Promise<void> {
  const s = store(ctx);
  const cfg = await getConfig(s);
  const src = getSource(s, sourceId);
  if (!src || !cfg.maybe_calendar) return;
  const rows = ctx.sql.all<ItemRow>(`SELECT * FROM inv_items WHERE source_id = ? AND maybe_state IN ('confirm', 'deleting')`, sourceId);
  let waiting = 0;
  for (const row of rows) {
    if (row.maybe_state === 'deleting') {
      // A deletion started earlier didn't finish (budget, a 5xx): finish it.
      await deleteMaybeOriginal(ctx, cfg.maybe_calendar, row, sourceId);
      continue;
    }
    if (row.want !== 'send' || !row.sent_hash) {
      ctx.sql.run('UPDATE inv_items SET maybe_state = NULL WHERE id = ?', row.id);
      continue;
    }
    let present = false;
    try {
      const copy = await ctx.google.getEvent('main', cfg.landing_calendar, row.copy_id);
      present = copy.status !== 'cancelled';
    } catch (err) {
      if (httpStatusOf(err) !== 404) throw err;
    }
    if (!present) {
      waiting++;
      continue;
    }
    const cache = await openCache(s, row);
    let original: CalendarEvent | null = null;
    if (cache?.source_event_id) {
      try {
        original = await ctx.google.getEvent('main', cfg.maybe_calendar, cache.source_event_id);
      } catch (err) {
        if (httpStatusOf(err) !== 404) throw err;
      }
    }
    const hasGuests = row.guests_flag !== null || (original?.attendees ?? []).some((a) => !a.self);
    if (hasGuests) {
      // Converted on request despite other guests: their event is left untouched.
      ctx.sql.run(`UPDATE inv_items SET maybe_state = 'kept' WHERE id = ?`, row.id);
      continue;
    }
    if (original && original.status !== 'cancelled' && original.updated !== cache?.updated) {
      // Edited since it was copied: let the sync catch up (and wait out the 5 minutes) first.
      ctx.jobs.enqueue(JOBS.sync, { source_id: sourceId }, { key: `inv:sync:${sourceId}` });
      waiting++;
      continue;
    }
    // Mark first: the deletion shows up as a change, and the sync must leave the copy alone.
    // "deleting" until Google confirms, so a deletion cut short is retried, not forgotten.
    ctx.sql.run(`UPDATE inv_items SET maybe_state = 'deleting' WHERE id = ?`, row.id);
    await deleteMaybeOriginal(ctx, cfg.maybe_calendar, row, sourceId, original && original.status !== 'cancelled' ? original.id : null);
  }
  if (waiting > 0) throw new AppError('maybe_not_confirmed', true, { count: waiting });
}

async function deleteMaybeOriginal(
  ctx: TickCtx, maybeCalendar: string, row: ItemRow, sourceId: string, originalId?: string | null
): Promise<void> {
  let id = originalId;
  if (id === undefined) id = (await openCache(store(ctx), row))?.source_event_id ?? null;
  if (id) await ctx.google.deleteEvent('main', maybeCalendar, id, 'externalOnly'); // already gone counts as done
  ctx.sql.run(`UPDATE inv_items SET maybe_state = 'converted' WHERE id = ?`, row.id);
  ctx.activity.add('maybe_converted', { counts: { events: 1 }, refs: [row.id], params: { source_id: sourceId, event_start: installationIso(ctx.sql, row.starts_at) } });
}
