import { AppError } from '../brain/errors';
import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { lookupHash } from '../crypto/lookup';
import { open, seal } from '../crypto/seal';
import { httpStatusOf, type GoogleClient } from './client';
import type { ConnectionRole } from './types';

/**
 * Change detection with sync tokens (PLAN 2.2). It only answers "did anything change in
 * this calendar since last time?": features then re-read the window they care about
 * normally (sync tokens can't be combined with a time window). No event data is kept.
 *
 *  - First run (mode "full"): pages through the calendar asking only for IDs, then keeps
 *    the sync token. Reported as a change.
 *  - Later runs: one request with the sync token; empty when nothing changed.
 *  - Google invalidates a token (410 Gone): start over in full mode, reported as a change.
 *    Only once per check, and only when a token was sent: any other 410 is an error.
 *  - Page tokens are saved after every page, so a multi-page check that runs out of
 *    budget resumes on the next tick instead of starting again.
 *  - A change stays pending (change_pending = 1) until the caller has told every feature
 *    and calls acknowledgeChange(). A dispatch that fails or runs out of budget is
 *    reported as a change again next time, even though the new token shows nothing.
 */
export interface SyncRow {
  calendar_key: string;
  role: ConnectionRole;
  calendar_sealed: string;
  sync_token_sealed: string | null;
  page_token_sealed: string | null;
  mode: 'full' | 'incremental';
  last_checked_at: number | null;
  last_changed_at: number | null;
  change_pending: number;
  last_error_code: string | null;
}

export interface SyncDeps {
  sql: Sql;
  keys: KeyRing;
  google: GoogleClient;
  now(): number;
}

const ctx = (key: string, field: string) => `calendar_sync/${key}/${field}`;

export async function calendarKey(keys: KeyRing, role: ConnectionRole, calendarId: string): Promise<string> {
  return lookupHash(keys, 'calendar', `${role}|${calendarId}`);
}

/** Starts watching a calendar; no-op when already watched. */
export async function watchCalendar(
  deps: Pick<SyncDeps, 'sql' | 'keys'>, role: ConnectionRole, calendarId: string
): Promise<{ key: string; created: boolean }> {
  const key = await calendarKey(deps.keys, role, calendarId);
  const exists = deps.sql.one('SELECT 1 AS x FROM calendar_sync WHERE calendar_key = ?', key);
  if (!exists) {
    deps.sql.run(
      `INSERT INTO calendar_sync (calendar_key, role, calendar_sealed, mode, change_pending) VALUES (?, ?, ?, 'full', 1)`,
      key, role, await seal(deps.keys, calendarId, ctx(key, 'calendar'))
    );
  }
  return { key, created: !exists };
}

export function unwatchCalendar(sql: Sql, key: string): void {
  sql.run('DELETE FROM calendar_sync WHERE calendar_key = ?', key);
}

export async function calendarIdOf(deps: Pick<SyncDeps, 'keys'>, row: SyncRow): Promise<string> {
  return open(deps.keys, row.calendar_sealed, ctx(row.calendar_key, 'calendar'));
}

/** Runs one check to completion. BudgetExhausted propagates with progress saved. */
export async function checkCalendar(deps: SyncDeps, key: string): Promise<{ changed: boolean; reset: boolean }> {
  const { sql, keys, google } = deps;
  let reset = false;
  for (;;) {
    const row = sql.one<SyncRow>('SELECT * FROM calendar_sync WHERE calendar_key = ?', key);
    if (!row) return { changed: false, reset };
    const calendarId = await calendarIdOf(deps, row);
    const query: Record<string, string> = {
      maxResults: '2500',
      showDeleted: 'true',
      fields: 'nextPageToken,nextSyncToken,items(id)',
    };
    if (row.page_token_sealed) query.pageToken = await open(keys, row.page_token_sealed, ctx(key, 'page'));
    if (row.mode === 'incremental' && row.sync_token_sealed) {
      query.syncToken = await open(keys, row.sync_token_sealed, ctx(key, 'sync'));
    }

    let page;
    try {
      page = await google.listEvents(row.role, calendarId, query);
    } catch (err) {
      if (httpStatusOf(err) === 410 && !reset && (query.syncToken || query.pageToken)) {
        sql.run(
          `UPDATE calendar_sync SET mode = 'full', sync_token_sealed = NULL, page_token_sealed = NULL, change_pending = 1 WHERE calendar_key = ?`,
          key
        );
        reset = true;
        continue;
      }
      if (err instanceof AppError) {
        sql.run('UPDATE calendar_sync SET last_error_code = ? WHERE calendar_key = ?', err.code, key);
      }
      throw err;
    }

    const sawChange = row.mode === 'full' || page.items.length > 0;
    if (page.nextPageToken) {
      sql.run(
        `UPDATE calendar_sync SET page_token_sealed = ?, change_pending = MAX(change_pending, ?) WHERE calendar_key = ?`,
        await seal(keys, page.nextPageToken, ctx(key, 'page')), sawChange ? 1 : 0, key
      );
      continue;
    }

    const changed = sawChange || row.change_pending === 1;
    const now = deps.now();
    sql.run(
      `UPDATE calendar_sync SET mode = 'incremental', sync_token_sealed = ?, page_token_sealed = NULL,
         change_pending = ?, last_checked_at = ?, last_changed_at = CASE WHEN ? THEN ? ELSE last_changed_at END,
         last_error_code = NULL
       WHERE calendar_key = ?`,
      page.nextSyncToken ? await seal(keys, page.nextSyncToken, ctx(key, 'sync')) : null,
      changed ? 1 : 0, now, changed ? 1 : 0, now, key
    );
    return { changed, reset };
  }
}

/** Every feature has been told about the change checkCalendar reported. */
export function acknowledgeChange(sql: Sql, key: string): void {
  sql.run('UPDATE calendar_sync SET change_pending = 0 WHERE calendar_key = ?', key);
}
