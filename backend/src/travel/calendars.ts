import { json } from '../api/http';
import type { ApiServices } from '../api/routes';
import type { FeatureContext } from '../brain/features';
import type { Sql } from '../brain/sql';
import { lookupHash } from '../crypto/lookup';
import { open, seal } from '../crypto/seal';
import type { GoogleClient } from '../google/client';
import type { CalendarListEntry } from '../google/types';
import { travelCalendarId } from './settings';

/**
 * The main account's calendar list, for the travel "calendars" picker
 * (GET /api/v1/connections/main/calendars). Requests never call Google, so a job keeps a
 * sealed copy; a request that finds none (or an old one) queues a refresh.
 */
export const CALENDARS_JOB = 'travel.calendars';
const CALENDARS_KEY = 'travel:calendars';
/** An older list is still shown, and refreshed in the background. */
export const CALENDARS_MAX_AGE_MS = 6 * 3600_000;

const ctxOf = (hash: string, field: 'id' | 'name') => `travel_main_calendars/${hash}/${field}`;

export async function refreshCalendars(ctx: FeatureContext & { google: GoogleClient }): Promise<void> {
  if (!ctx.connections.isUsable('main')) return;
  const entries: CalendarListEntry[] = [];
  let token: string | undefined;
  do {
    const page = await ctx.google.listCalendarsPage('main', token);
    entries.push(...(page.items ?? []));
    token = page.nextPageToken;
  } while (token);
  const now = ctx.now();
  const rows: Array<[string, string, string | null, number]> = [];
  for (const e of entries) {
    const hash = await lookupHash(ctx.keys, 'travel-calendar', e.id);
    rows.push([
      hash, await seal(ctx.keys, e.id, ctxOf(hash, 'id')),
      e.summary ? await seal(ctx.keys, e.summary, ctxOf(hash, 'name')) : null, e.primary ? 1 : 0,
    ]);
  }
  ctx.sql.transaction(() => {
    ctx.sql.run('DELETE FROM travel_main_calendars');
    for (const [hash, id, name, primary] of rows) {
      ctx.sql.run('INSERT INTO travel_main_calendars (ref_hash, id_sealed, name_sealed, is_primary, seen_at) VALUES (?, ?, ?, ?, ?)',
        hash, id, name, primary, now);
    }
    ctx.sql.run(`INSERT INTO meta (key, value) VALUES ('travel_calendars_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(now));
  });
}

/** The main account changed: its calendar list is someone else's now. */
export function forgetCalendars(sql: Sql): void {
  sql.run('DELETE FROM travel_main_calendars');
  sql.run(`DELETE FROM meta WHERE key = 'travel_calendars_at'`);
}

export async function calendarsView(s: ApiServices): Promise<Response> {
  const at = s.sql.one<{ value: string }>(`SELECT value FROM meta WHERE key = 'travel_calendars_at'`);
  const asOf = at ? Number(at.value) : null;
  const usable = s.connections.isUsable('main');
  let pending = null;
  if (usable && (asOf === null || s.now() - asOf > CALENDARS_MAX_AGE_MS)) {
    s.jobs.enqueue(CALENDARS_JOB, {}, { key: CALENDARS_KEY });
    // Only "pending" while there is nothing to show yet; an old list is shown as it is.
    if (asOf === null) pending = { kind: 'refresh', since: s.now() };
  }
  // The app's own Travel calendars are never a choice.
  const own = new Set(
    (await Promise.all([travelCalendarId(s.sql, s.keys, 'main'), travelCalendarId(s.sql, s.keys, 'maybe')])).filter((x): x is string => !!x)
  );
  const rows = s.sql.all<{ ref_hash: string; id_sealed: string; name_sealed: string | null; is_primary: number }>(
    'SELECT * FROM travel_main_calendars ORDER BY is_primary DESC, ref_hash'
  );
  const calendars = [];
  for (const r of rows) {
    const id = await open(s.keys, r.id_sealed, ctxOf(r.ref_hash, 'id'));
    if (own.has(id)) continue;
    calendars.push({
      id: r.is_primary ? 'primary' : id,
      name: r.name_sealed ? await open(s.keys, r.name_sealed, ctxOf(r.ref_hash, 'name')) : null,
      primary: r.is_primary === 1,
    });
  }
  calendars.sort((a, b) => Number(b.primary) - Number(a.primary) || (a.name ?? '').localeCompare(b.name ?? ''));
  return json({ calendars, as_of: asOf, pending });
}
