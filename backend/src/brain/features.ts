import type { Env } from '../env';
import type { Budget } from './errors';
import type { KeyRing } from '../crypto/keys';
import type { GoogleClient } from '../google/client';
import type { ConnectionRole } from '../google/types';
import type { Activity, NeedsYou, NeedsYouItem } from './activity';
import type { Connections } from './connections';
import type { JobQueue } from './jobs';
import type { Migration } from './schema';
import type { Sql } from './sql';
import type { Router } from '../api/router';
import type { ApiContext } from '../api/routes';

/**
 * How a feature plugs into the brain (PLAN 2.6). The brain does syncing, retries,
 * encryption and scheduling; a feature says what it watches, what it does when that
 * changes, which jobs it runs, which tables it keeps and which API routes it serves.
 *
 * Rules a feature must follow:
 *  - Only job handlers and onCalendarChanged talk to Google (through ctx.google, which
 *    counts against the tick's budget). Route handlers read and write the brain's own
 *    tables and enqueue jobs. Exception: the calendar page (calendar/routes.ts), whose
 *    requests show and edit your own events live, each with its own small budget.
 *  - Job kinds start with "<feature name>.".
 *  - Nothing personal in job payloads, activity entries or logs; seal it or hash it.
 */
export interface WatchedCalendar {
  role: ConnectionRole;
  calendarId: string;
}

export interface FeatureContext {
  sql: Sql;
  keys: KeyRing;
  env: Env;
  jobs: JobQueue;
  activity: Activity;
  needsYou: NeedsYou;
  connections: Connections;
  /** Only present inside an alarm tick. */
  google: GoogleClient | null;
  now(): number;
  /**
   * Outbound fetch for non-Calendar APIs (Maps, push) and non-Google sources (iCal links).
   * Take from `budget` before each call. Tick only.
   */
  fetch: typeof fetch;
  /** The tick's request allowance; null outside a tick. */
  budget: Budget | null;
  /** Counts calls for Settings > Advanced (api_usage). */
  countApi(api: string): void;
}

export type JobHandler = (ctx: FeatureContext & { google: GoogleClient }, payload: unknown) => Promise<void>;

export interface Feature {
  name: string;
  migrations?: Migration[];
  /** Calendars this feature wants change checks for. Called inside a tick. */
  watches?(ctx: FeatureContext): Promise<WatchedCalendar[]> | WatchedCalendar[];
  /** A watched calendar changed. Keep it light: enqueue jobs for real work. */
  onCalendarChanged?(ctx: FeatureContext & { google: GoogleClient }, calendar: WatchedCalendar): Promise<void>;
  jobs?: Record<string, JobHandler>;
  routes?(router: Router<ApiContext>): void;
  /**
   * `role` was relinked to a different Google account: forget what belonged to the old
   * one (calendar IDs it made or adopted, its calendar list). Runs in the OAuth callback:
   * only the brain's tables, no Google.
   */
  onAccountSwitched?(ctx: FeatureContext, role: ConnectionRole): Promise<void> | void;
  /**
   * A new "needs you" item was raised (once per item). Runs wherever it was raised (a
   * tick or a request) and must stay synchronous and light: enqueue a job for real work.
   */
  onNeedsYouCreated?(ctx: FeatureContext, item: NeedsYouItem): void;
  /**
   * "Check now" (POST /api/v1/check): queue whatever this feature reads on its own timers
   * (not watched calendars: the brain checks those), due now. Runs in the request: only
   * the brain's tables and the queue, no Google.
   */
  onCheckNow?(ctx: FeatureContext): Promise<void> | void;
  /** Tables using soft delete (brain/trash.ts); rows past the restore window are purged daily. */
  softDeleteTables?: string[];
}

export function validateFeatures(features: Feature[]): void {
  const names = new Set<string>();
  for (const f of features) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(f.name) || f.name === 'core') throw new Error(`bad feature name: ${f.name}`);
    if (names.has(f.name)) throw new Error(`duplicate feature: ${f.name}`);
    names.add(f.name);
    for (const kind of Object.keys(f.jobs ?? {})) {
      if (!kind.startsWith(`${f.name}.`)) throw new Error(`job ${kind} must start with "${f.name}."`);
    }
    for (const m of f.migrations ?? []) {
      if (!m.id.startsWith(`${f.name}/`)) throw new Error(`migration ${m.id} must start with "${f.name}/"`);
    }
  }
}
