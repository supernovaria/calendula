import { AppError } from '../brain/errors';
import type { FeatureContext } from '../brain/features';
import type { GoogleClient } from '../google/client';
import { httpStatusOf } from '../google/client';
import { deriveEventId } from '../crypto/lookup';
import { log } from '../log';
import { installationIso, oneEventStart } from '../push/notify';
import { buildDescription, COPY_FEATURE, instanceFields, seriesFields } from './copy';
import { fetchIcal, parseIcal } from './ical';
import { ruleInput, seriesEnded, type SourceItem } from './items';
import { itemFromGoogle } from './items';
import { ruleVerdict, timeVerdict, type Rules } from './rules';
import {
  fieldHashes, getConfig, getSource, itemId, openCache, sealCache, setPending, setSourceError, sourcePlainRules,
  sourceRef, type InvitationsConfig, type ItemCache, type ItemRow, type SourceRow, type Store,
} from './store';
import { DAY_MS } from './time';
import { dupHash } from './dup';
import { TRAVEL_INFO_JOB, TRAVEL_INFO_KEY, type TravelInfoProvider } from './travel-info';

export type TickCtx = FeatureContext & { google: GoogleClient };

export interface InvitationOptions {
  /** Travel time and clashes in the description (PLAN 6.1); absent when travel isn't installed. */
  travelInfo?: TravelInfoProvider;
}

export const JOBS = {
  scan: 'invitations.scan',
  daily: 'invitations.daily',
  sync: 'invitations.sync_source',
  relay: 'invitations.relay',
  readback: 'invitations.readback',
  maybeConfirm: 'invitations.maybe_confirm',
  cancelSource: 'invitations.cancel_source',
  answer: 'invitations.answer',
  regular: 'invitations.regular_event',
} as const;

export const MAYBE_QUIET_MS = 5 * 60_000;
/** A source not read successfully for this long shows as stale (and raises `source_stale`). */
export const SOURCE_STALE_MS = 2 * DAY_MS;
export const ICAL_POLL_MS = 2 * 3600_000;
/** Read back answers this far ahead (the longest allowed horizon). */
export const READBACK_DAYS = 90;

export const store = (ctx: FeatureContext): Store => ({ sql: ctx.sql, keys: ctx.keys, now: ctx.now });

/**
 * Maybe events whose invitation stands on its own: converted (original deleted by us),
 * being deleted, or kept (converted anyway, the original has other guests). Deleting or
 * cancelling the original never cancels these (PLAN 2.3).
 */
export const SETTLED_MAYBE = ['converted', 'deleting', 'kept'] as const;
const settled = (state: string | null | undefined) => (SETTLED_MAYBE as readonly string[]).includes(state ?? '');
const SETTLED_SQL = `(maybe_state IS NULL OR maybe_state NOT IN ('converted', 'deleting', 'kept'))`;

export async function mainEmail(ctx: FeatureContext): Promise<string | null> {
  const main = (await ctx.connections.views()).find((v) => v.role === 'main');
  return main?.email ?? null;
}

export async function inviteAddress(ctx: FeatureContext, cfg: InvitationsConfig): Promise<string | null> {
  return cfg.invite_address ?? (await mainEmail(ctx));
}

/** Reads a source and decides, per event, whether a copy should exist. No writes to Google. */
export async function syncSource(ctx: TickCtx, sourceId: string, opts: InvitationOptions): Promise<void> {
  const s = store(ctx);
  const src = getSource(s, sourceId);
  if (!src) return;
  const cfg = await getConfig(s);
  const now = ctx.now();
  // New, re-enabled or restored calendars get their change checks set up (no Google requests).
  if (src.kind !== 'ical') ctx.jobs.enqueue('core.sync.reconcile', {}, { key: 'core:reconcile' });

  if (!src.enabled) {
    // Off: every copy is withdrawn (Maybe conversions already done stay).
    ctx.sql.run(
      `UPDATE inv_items SET want = 'none', reason_code = NULL, in_source = 0, updated_at = ?
       WHERE source_id = ? AND ${SETTLED_SQL}`, now, sourceId
    );
    ctx.jobs.enqueue(JOBS.relay, { source_id: sourceId }, { key: `inv:relay:${sourceId}` });
    return;
  }

  const rules = await sourcePlainRules(s, src);
  let items: SourceItem[];
  try {
    items = await readSource(ctx, src, cfg, rules);
  } catch (err) {
    if (err instanceof AppError && err.code === 'google_error' && (httpStatusOf(err) === 404 || httpStatusOf(err) === 403)) {
      if (err.retryable) throw err; // a rate limit (403) is retried, not a missing calendar
      sourceFailed(ctx, src, 'source_unavailable', { http: httpStatusOf(err)! }, true);
      return; // nothing cancelled: a calendar that vanished is flagged, not acted on
    }
    if (err instanceof AppError && err.code.startsWith('ical_')) {
      sourceFailed(ctx, src, err.code, err.params, !err.retryable);
      if (!err.retryable) {
        ctx.jobs.enqueue(JOBS.sync, { source_id: sourceId }, { key: `inv:sync:${sourceId}`, dueAt: now + ICAL_POLL_MS });
        return;
      }
    } else if (err instanceof AppError && err.code === 'google_error') {
      sourceFailed(ctx, src, 'google_error', { http: httpStatusOf(err) ?? 0 }, false);
    }
    throw err;
  }

  const address = (await inviteAddress(ctx, cfg)) ?? '';
  const existing = new Map(ctx.sql.all<ItemRow>('SELECT * FROM inv_items WHERE source_id = ?', sourceId).map((r) => [r.id, r]));
  const seen = new Set<string>();
  let nextQuietCheck: number | null = null;
  const withdrawn: string[] = [];
  const withdrawnStarts: number[] = [];

  // Series rows first, so their weeks can refer to them.
  const byKey = new Map<string, SourceItem>();
  for (const it of items) byKey.set(it.key, it);
  const ordered = [...byKey.values()].sort((a, b) => Number(!!a.masterKey) - Number(!!b.masterKey));

  for (const item of ordered) {
    const id = await itemId(ctx.keys, sourceId, item.key);
    const row = existing.get(id);
    if (row?.maybe_state === 'converted' || row?.maybe_state === 'deleting' || (row?.maybe_state === 'kept' && item.cancelled)) {
      seen.add(id);
      continue; // its original was (or is being) deleted; the copy stays as it is
    }
    const input = ruleInput(item, cfg.timezone, now);
    const isInstance = !!item.masterKey;
    if (!item.cancelled && !Number.isFinite(input.start)) continue;

    if (src.kind === 'maybe' && item.updated && !isInstance) {
      const quietAt = Date.parse(item.updated) + MAYBE_QUIET_MS;
      if (quietAt > now) {
        // Still being edited: don't touch it yet (PLAN 2.3).
        if (row) seen.add(id);
        nextQuietCheck = Math.min(nextQuietCheck ?? quietAt, quietAt);
        continue;
      }
    }

    if (item.cancelled && !isInstance && !row?.sent_hash) {
      if (row) forgetItem(ctx, row.id);
      continue; // cancelled before any copy existed: nothing to do or show
    }
    // Past or beyond the horizon: not listed, not relayed. A copy already sent of an
    // event moved beyond the horizon stays as it is (it isn't gone from the source).
    if (!item.cancelled) {
      const tv = timeVerdict(input, rules, now);
      if (tv) {
        if (tv.code === 'beyond_horizon' && row?.sent_hash) seen.add(id);
        continue;
      }
    }

    const dup = item.eventLink && !isInstance ? await dupHash(ctx.keys, item.eventLink, input.start, cfg.timezone) : null;
    let want: 'send' | 'none' = 'send';
    let reason: { code: string; params?: Record<string, string | number> } | null = null;
    let guestsFlag = row?.guests_flag ?? null;
    let needsYouId = row?.needs_you_id ?? null;

    if (item.cancelled && !isInstance) {
      want = 'none';
      reason = { code: 'source_cancelled' };
    } else if (!item.cancelled) {
      if (src.kind === 'maybe' && item.otherGuests && row?.override !== 'invite_anyway') {
        want = 'none';
        reason = { code: 'has_other_guests' };
        if (guestsFlag === 'raised' && needsYouId && !ctx.needsYou.get(needsYouId)) guestsFlag = 'dismissed';
        const guestParams = { source_id: sourceId, event_id: id, event_start: installationIso(ctx.sql, input.start) };
        if (guestsFlag === null) {
          needsYouId = ctx.needsYou.add('maybe_has_guests', guestParams);
          guestsFlag = 'raised';
        } else if (guestsFlag === 'raised' && needsYouId && ctx.needsYou.get(needsYouId)?.params.event_start !== guestParams.event_start) {
          ctx.needsYou.setParams(needsYouId, guestParams); // the event moved while the question is open
        }
      } else if (row?.override !== 'invite_anyway') {
        reason = ruleVerdict(input, rules);
        if (reason) want = 'none';
        else if (dup && isRealInvite(ctx, dup)) {
          // You have the organizer's own invitation for this event: our copy steps aside (PLAN 2.3).
          want = 'none';
          reason = { code: 'duplicate_withdrawn' };
          if (row?.reason_code !== 'duplicate_withdrawn' && row?.sent_hash) {
            withdrawn.push(id);
            withdrawnStarts.push(input.start);
          }
        }
      }
    }

    let cache: ItemCache = {
      title: item.title, place: item.place, link: item.link,
      // Without the travel line: the relay adds it when it writes the copy (travel-info.ts).
      description: buildDescription(item.link, null),
      start: item.start, end: item.end,
      ...(item.recurrence ? { recurrence: item.recurrence } : {}),
      ...(item.transparency ? { transparency: item.transparency } : {}),
      ...(reason?.params ? { reason_params: reason.params } : {}),
      ...(item.sourceEventId ? { source_event_id: item.sourceEventId } : {}),
      ...(item.updated ? { updated: item.updated } : {}),
      ...(item.cancelled ? { cancelled: true } : {}),
    };

    let kind: ItemRow['kind'] = item.recurrence ? 'series' : 'single';
    let copyId: string;
    let masterId: string | null = null;
    let fields;
    if (isInstance) {
      kind = 'instance';
      masterId = await itemId(ctx.keys, sourceId, item.masterKey!);
      const masterCopy = await deriveEventId(ctx.keys, COPY_FEATURE, `${sourceId}|${item.masterKey}`);
      copyId = `${masterCopy}_${item.instanceSuffix}`;
      // A filtered week of a series that is sent: cancel that week of the copy. The sealed
      // cache says so too, since the relay builds the week from it.
      if (want === 'none') cache = { ...cache, cancelled: true };
      fields = instanceFields(cache);
      want = 'send';
    } else {
      copyId = await deriveEventId(ctx.keys, COPY_FEATURE, `${sourceId}|${item.key}`);
      fields = seriesFields(cache, address, cfg.timezone);
    }

    const desired = JSON.stringify(await fieldHashes(ctx.keys, fields));
    const startsAt = Number.isFinite(input.start) ? input.start : now;
    const endsAt = item.recurrence ? (input.ended ? input.end : Number.MAX_SAFE_INTEGER) : (Number.isFinite(input.end) ? input.end : startsAt);
    ctx.sql.run(
      `INSERT INTO inv_items (id, source_id, master_id, kind, copy_id, want, reason_code, cache_sealed, desired_hash,
         starts_at, ends_at, in_source, guests_flag, needs_you_id, dup_hash, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET master_id = excluded.master_id, kind = excluded.kind, copy_id = excluded.copy_id,
         want = excluded.want, reason_code = excluded.reason_code, cache_sealed = excluded.cache_sealed,
         desired_hash = excluded.desired_hash, starts_at = excluded.starts_at, ends_at = excluded.ends_at, in_source = 1,
         guests_flag = excluded.guests_flag, needs_you_id = excluded.needs_you_id, dup_hash = excluded.dup_hash,
         updated_at = excluded.updated_at`,
      id, sourceId, masterId, kind, copyId, want, reason?.code ?? null, await sealCache(s, id, cache), desired,
      startsAt, endsAt, guestsFlag, needsYouId, dup, now
    );
    if (guestsFlag === 'raised' && want === 'send' && needsYouId) ctx.needsYou.resolve(needsYouId);
    seen.add(id);
  }

  // Events no longer in the source.
  const horizonEnd = now + rules.horizon_days * DAY_MS;
  for (const row of existing.values()) {
    if (seen.has(row.id)) continue;
    if (settled(row.maybe_state)) continue;
    const cache = await openCache(s, row);
    const gonePast = row.ends_at <= now || (cache?.recurrence ? seriesEnded(cache.recurrence, now, row.starts_at) : false);
    const outOfWindow = row.starts_at > horizonEnd;
    if (row.kind === 'instance' || gonePast || outOfWindow || !row.sent_hash) {
      // Passed, out of the window, or never sent: forget it (an existing copy stays as it is).
      forgetItem(ctx, row.id);
      continue;
    }
    // Deleted at the source while still ahead: withdraw the copy.
    ctx.sql.run(`UPDATE inv_items SET want = 'none', reason_code = 'source_cancelled', in_source = 0, updated_at = ? WHERE id = ?`, now, row.id);
  }

  if (withdrawn.length) {
    ctx.activity.add('duplicate_withdrawn', {
      counts: { events: withdrawn.length }, refs: withdrawn, params: { source_id: sourceId, ...oneEventStart(ctx.sql, withdrawnStarts) },
    });
  }
  setSourceError(s, sourceId, null);
  ctx.needsYou.resolveMatching('source_error', { source_id: sourceId });
  ctx.needsYou.resolveMatching('source_stale', { source_id: sourceId });
  if (src.pending_kind === null && hasWork(ctx, sourceId)) setPending(s, sourceId, 'apply_rules');
  ctx.jobs.enqueue(JOBS.relay, { source_id: sourceId }, { key: `inv:relay:${sourceId}` });
  // Picks up a switched travel rule (and lines older than a day) once the relay is done.
  if (opts.travelInfo) ctx.jobs.enqueue(TRAVEL_INFO_JOB, { since: null }, { key: TRAVEL_INFO_KEY, dueAt: now + 60_000 });
  if (nextQuietCheck !== null) {
    ctx.jobs.enqueue(JOBS.sync, { source_id: sourceId }, { key: `inv:sync:${sourceId}`, dueAt: nextQuietCheck + 1000 });
  } else if (src.kind === 'ical') {
    ctx.jobs.enqueue(JOBS.sync, { source_id: sourceId }, { key: `inv:sync:${sourceId}`, dueAt: now + ICAL_POLL_MS });
  }
  log.info('inv_source_synced', { source: sourceId, kind: src.kind, items: seen.size });
}

/**
 * Records a failed read. A lasting failure (not one the queue retries) that is new for
 * this source raises a `source_error` needs-you item, which also sends a health push.
 */
function sourceFailed(ctx: TickCtx, src: SourceRow, code: string, params: Record<string, string | number>, lasting: boolean): void {
  setSourceError(store(ctx), src.id, code, params);
  // `since`: when the failure began (retried failures before it count), not when it turned lasting.
  if (lasting && src.last_error_code !== code) {
    ctx.needsYou.add('source_error', { source_id: src.id, code, since: installationIso(ctx.sql, src.last_error_at ?? ctx.now()) });
  }
}

/** Raises `source_stale` once per stale spell (daily job; a successful read resolves it). */
export function flagStaleSources(ctx: FeatureContext, sources: SourceRow[]): void {
  const now = ctx.now();
  for (const src of sources) {
    if (!src.enabled || src.last_error_code) continue;
    const ref = src.last_synced_at ?? src.created_at;
    if (now - ref <= SOURCE_STALE_MS) continue;
    // `since`: the last good read (or when the source was added, if it never had one).
    const params = { source_id: src.id, since: installationIso(ctx.sql, ref) };
    if (!ctx.needsYou.raisedSince('source_stale', params, ref)) ctx.needsYou.add('source_stale', params);
  }
}

function isRealInvite(ctx: FeatureContext, hash: string): boolean {
  return ctx.sql.one('SELECT 1 AS x FROM inv_real_invites WHERE link_hash = ?', hash) !== null;
}

export function forgetItem(ctx: FeatureContext, id: string): void {
  ctx.sql.run('DELETE FROM inv_instances WHERE item_id = ?', id);
  ctx.sql.run('DELETE FROM inv_items WHERE id = ?', id);
}

/** Whether the relay has something to do for a source. */
export function hasWork(ctx: FeatureContext, sourceId: string): boolean {
  return ctx.sql.one(
    `SELECT 1 AS x FROM inv_items WHERE source_id = ? AND (
       (want = 'send' AND (sent_hash IS NULL OR sent_hash != desired_hash)) OR (want = 'none' AND sent_hash IS NOT NULL)
     ) LIMIT 1`, sourceId
  ) !== null;
}

async function readSource(ctx: TickCtx, src: SourceRow, cfg: InvitationsConfig, rules: Rules): Promise<SourceItem[]> {
  const ref = await sourceRef(store(ctx), src);
  const now = ctx.now();
  if (src.kind === 'ical') {
    if (!ctx.budget) throw new AppError('internal_error', false, { reason: 'no_budget' });
    const text = await fetchIcal(ctx.fetch, ref, ctx.budget, () => ctx.countApi('ical'));
    const parsed = parseIcal(text, cfg.timezone);
    return parsed.items;
  }
  const role = src.kind === 'maybe' ? 'main' : 'sender';
  const out: SourceItem[] = [];
  let pageToken: string | undefined;
  do {
    const query: Record<string, string> = {
      singleEvents: 'false',
      showDeleted: 'true',
      maxResults: '2500',
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + rules.horizon_days * DAY_MS).toISOString(),
    };
    if (pageToken) query.pageToken = pageToken;
    const page = await ctx.google.listEvents(role, ref, query);
    for (const e of page.items) {
      const it = itemFromGoogle(e, cfg.timezone);
      if (it) out.push(it);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}
