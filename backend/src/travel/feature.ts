import { MAYBE_TRAVEL_MODES, type MaybeTravelMode } from '../api/reasons';
import { apiError, json, readBody } from '../api/http';
import type { ApiServices } from '../api/routes';
import type { Feature } from '../brain/features';
import { restore, softDelete } from '../brain/trash';
import { randomToken } from '../crypto/random';
import { seal } from '../crypto/seal';
import { isValidTimezone, setInstallationTimezone } from '../push/notify';
import { colourJob, HORIZON_DAYS, recheckJob, replanJob, REPLAN_KEY, TRAVEL_JOBS } from './run';
import { MAX_WALK_SLACK_MINUTES, MODE_EMOJI, TRAVEL_MODES } from './geo';
import { OVERRIDE_MODES, TRIP_CATEGORIES, TRIP_EMOJI, type OverrideMode } from './trip';
import { upcomingList } from './upcoming';
import { TRAVEL_MIGRATIONS } from './schema';
import { CALENDARS_JOB, calendarsView, forgetCalendars, refreshCalendars } from './calendars';
import {
  loadSettings, periodCtx, periodView, travelCalendarId, sealCalendars, sealHome, sealWork, sealWorkList, type PeriodRow, type TravelSettings,
} from './settings';
import { cleanKeywords, MAX_STAY_GAP_MINUTES, readCalendars } from './work';

/**
 * Travel blocks (PLAN 2.4, build step 5), plugged into the brain.
 *
 *  - watches the main account's chosen calendars; a change queues a replan
 *  - jobs: replan (next 14 days, every 6 h and on change), recheck (180 and 90 minutes
 *    before each event, the latter on fresh transit data), colour (calendar colour)
 *  - routes: GET/PATCH /travel, trips and pauses under /periods (soft delete + restore),
 *    GET /travel/upcoming and per-event overrides
 *
 * Routes only touch the brain's tables and queue jobs.
 */
const HEX = /^#[0-9a-fA-F]{6}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_ADDRESS = 300;
/** Each calendar costs a request per run: a run must fit one tick's budget with room to spare. */
export const MAX_TRAVEL_CALENDARS = 8;

export function queueReplan(s: Pick<ApiServices, 'jobs'>): void {
  s.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY });
}

export function bumpRev(s: Pick<ApiServices, 'sql' | 'now'>): void {
  s.sql.run('UPDATE travel_settings SET rev = rev + 1, updated_at = ? WHERE id = 1', s.now());
}

function pendingReplan(s: ApiServices): { kind: 'replan'; since: number } | null {
  const queued = s.sql.one<{ due_at: number }>(`SELECT due_at FROM jobs WHERE dedupe_key = ? AND status = 'queued'`, REPLAN_KEY);
  return queued && queued.due_at <= s.now() + 60_000 ? { kind: 'replan', since: queued.due_at } : null;
}

function travelView(s: ApiServices, t: TravelSettings) {
  const now = s.now();
  // Travel blocks switched off: nothing is missing, so nothing to report.
  const problems: string[] = [];
  if (t.enabled) {
    if (!t.home_address) problems.push('home_missing');
    if (!s.env.GOOGLE_MAPS_API_KEY) problems.push('maps_key_missing');
    if (!s.connections.isUsable('main')) problems.push('main_not_connected');
  }
  return {
    enabled: t.enabled,
    home_address: t.home_address,
    timezone: t.timezone,
    buffer_minutes: t.buffer_minutes,
    maybe_mode: t.maybe_mode,
    maybe_calendar: t.maybe_calendar,
    colour: { value: t.colour, status: t.colour_status },
    maybe_colour: { value: t.maybe_colour, status: t.maybe_colour_status },
    // Advanced
    return_home_window_minutes: t.return_home_window_minutes,
    min_home_minutes: t.min_home_minutes,
    home_worth_ratio: t.home_worth_ratio,
    same_place_radius_m: t.same_place_radius_m,
    min_trip_minutes: t.min_trip_minutes,
    trip_buffers: t.trip_buffers,
    trip_buffer_block: t.trip_buffer_block,
    trip_arrival_hours: t.trip_arrival_hours,
    trip_pair_days: t.trip_pair_days,
    trip_emoji: TRIP_EMOJI,
    travel_mode: t.travel_mode,
    walk_slack_minutes: t.walk_slack_minutes,
    mode_emoji: MODE_EMOJI,
    calendars: t.calendars,
    // Work
    work_address: t.work_address,
    work_calendars: t.work_calendars,
    work_keywords: t.work_keywords,
    stay_gap_minutes: t.stay_gap_minutes,
    problems,
    last_run_at: t.last_run_at,
    upcoming_blocks: s.sql.one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM travel_blocks WHERE start_ms > ? AND (out_fp IS NOT NULL OR ret_fp IS NOT NULL OR buf_fp IS NOT NULL)', now)!.n,
    pending: pendingReplan(s),
  };
}

type Body = Record<string, unknown>;
type Check = { field: string } | null;

function intIn(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/** Validates a PATCH /travel body into column updates. */
async function travelPatch(s: ApiServices, b: Body, cur: TravelSettings): Promise<{ sets: Array<[string, string | number | null]>; replan: boolean; colour: boolean; tz?: string } | Check> {
  const sets: Array<[string, string | number | null]> = [];
  let replan = false;
  let colour = false;
  let tz: string | undefined;
  const ints: Array<[string, string, number, number, number]> = [
    // body field, column, min, max, multiplier
    ['buffer_minutes', 'buffer_minutes', 0, 180, 1],
    ['return_home_window_minutes', 'return_home_window_s', 0, 720, 60],
    ['min_home_minutes', 'min_home_dwell_minutes', 0, 720, 1],
    ['same_place_radius_m', 'same_place_radius_m', 0, 5000, 1],
    ['min_trip_minutes', 'min_travel_minutes', 0, 180, 1],
    ['trip_arrival_hours', 'trip_arrival_hours', 0, 168, 1],
    ['trip_pair_days', 'trip_pair_days', 0, 60, 1],
    ['walk_slack_minutes', 'walk_slack_minutes', 0, MAX_WALK_SLACK_MINUTES, 1],
    ['stay_gap_minutes', 'stay_gap_minutes', 0, MAX_STAY_GAP_MINUTES, 1],
  ];
  for (const [field, column, min, max, mul] of ints) {
    if (b[field] === undefined) continue;
    if (!intIn(b[field], min, max)) return { field };
    sets.push([column, (b[field] as number) * mul]);
    replan = true;
  }
  if (b.home_worth_ratio !== undefined) {
    const v = b.home_worth_ratio;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 20) return { field: 'home_worth_ratio' };
    sets.push(['home_worth_ratio', v]);
    replan = true;
  }
  if (b.trip_buffers !== undefined) {
    const v = b.trip_buffers;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { field: 'trip_buffers' };
    for (const [k, minutes] of Object.entries(v as Body)) {
      if (!(TRIP_CATEGORIES as readonly string[]).includes(k) || !intIn(minutes, 0, 600)) return { field: 'trip_buffers' };
      sets.push([`trip_buffer_${k}`, minutes as number]);
    }
    replan = true;
  }
  if (b.trip_buffer_block !== undefined) {
    if (typeof b.trip_buffer_block !== 'boolean') return { field: 'trip_buffer_block' };
    sets.push(['trip_buffer_block', b.trip_buffer_block ? 1 : 0]);
    replan = true;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return { field: 'enabled' };
    sets.push(['enabled', b.enabled ? 1 : 0]);
    replan = true;
  }
  if (b.home_address !== undefined) {
    const v = b.home_address;
    if (v !== null && (typeof v !== 'string' || !v.trim() || v.length > MAX_ADDRESS)) return { field: 'home_address' };
    sets.push(['home_sealed', v === null ? null : await sealHome(s.keys, (v as string).trim())]);
    replan = true;
  }
  if (b.maybe_mode !== undefined) {
    if (!(MAYBE_TRAVEL_MODES as readonly string[]).includes(String(b.maybe_mode))) return { field: 'maybe_mode' };
    sets.push(['maybe_mode', b.maybe_mode as MaybeTravelMode]);
    replan = true;
  }
  if (b.travel_mode !== undefined) {
    if (typeof b.travel_mode !== 'string' || !(TRAVEL_MODES as readonly string[]).includes(b.travel_mode)) return { field: 'travel_mode' };
    sets.push(['travel_mode', b.travel_mode]);
    replan = true;
  }
  if (b.maybe_calendar !== undefined) {
    if (b.maybe_calendar !== 'same' && b.maybe_calendar !== 'separate') return { field: 'maybe_calendar' };
    sets.push(['maybe_separate', b.maybe_calendar === 'separate' ? 1 : 0]);
    replan = true;
  }
  const calendarList = (v: unknown, min: number): v is string[] => Array.isArray(v) && v.length >= min && v.length <= MAX_TRAVEL_CALENDARS
    && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256);
  let calendars = cur.calendars;
  let workCalendars = cur.work_calendars;
  if (b.calendars !== undefined) {
    if (!calendarList(b.calendars, 1)) return { field: 'calendars' };
    calendars = [...new Set(b.calendars)];
    sets.push(['calendars_sealed', await sealCalendars(s.keys, calendars)]);
    replan = true;
  }
  if (b.work_calendars !== undefined) {
    if (!calendarList(b.work_calendars, 0)) return { field: 'work_calendars' };
    workCalendars = [...new Set(b.work_calendars)];
    sets.push(['work_calendars_sealed', await sealWorkList(s.keys, 'calendars', workCalendars)]);
    replan = true;
  }
  // Work calendars are read too: together at most 8, each one costs a request per run.
  if (readCalendars({ calendars, work_calendars: workCalendars }).length > MAX_TRAVEL_CALENDARS) {
    return { field: b.work_calendars !== undefined ? 'work_calendars' : 'calendars' };
  }
  if (b.work_address !== undefined) {
    const v = b.work_address;
    if (v !== null && (typeof v !== 'string' || v.length > MAX_ADDRESS)) return { field: 'work_address' };
    // An empty field clears it, like null.
    const address = typeof v === 'string' && v.trim() ? v.trim() : null;
    sets.push(['work_sealed', address === null ? null : await sealWork(s.keys, address)]);
    replan = true;
  }
  if (b.work_keywords !== undefined) {
    const v = b.work_keywords;
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return { field: 'work_keywords' };
    const words = cleanKeywords(v as string[]);
    if (!words) return { field: 'work_keywords' };
    sets.push(['work_keywords_sealed', await sealWorkList(s.keys, 'keywords', words)]);
    replan = true;
  }
  for (const [field, column, statusColumn] of [['colour', 'colour', 'colour_status'], ['maybe_colour', 'maybe_colour', 'maybe_colour_status']] as const) {
    if (b[field] === undefined) continue;
    const v = b[field];
    if (v !== null && (typeof v !== 'string' || !HEX.test(v))) return { field };
    sets.push([column, v === null ? null : (v as string).toLowerCase()]);
    sets.push([statusColumn, v === null ? null : 'pending']);
    if (v !== null) colour = true;
  }
  if (b.timezone !== undefined) {
    if (typeof b.timezone !== 'string' || !isValidTimezone(b.timezone)) return { field: 'timezone' };
    tz = b.timezone;
    replan = true;
  }
  return { sets, replan, colour, ...(tz ? { tz } : {}) };
}

// ---- Periods ----------------------------------------------------------------------

function validDate(d: unknown): d is string {
  return typeof d === 'string' && DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
    && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
}

interface PeriodInput {
  kind: 'trip' | 'pause';
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  address: string | null;
  label: string | null;
}

function checkPeriod(b: Body, base: PeriodInput | null): PeriodInput | { field: string } {
  const pick = <K extends keyof PeriodInput>(k: K): unknown => (b[k] !== undefined ? b[k] : base?.[k]);
  const kind = pick('kind');
  if (kind !== 'trip' && kind !== 'pause') return { field: 'kind' };
  if (base && b.kind !== undefined && b.kind !== base.kind) return { field: 'kind' };
  const start = pick('start_date');
  const end = pick('end_date');
  if (!validDate(start)) return { field: 'start_date' };
  if (!validDate(end) || end < start) return { field: 'end_date' };
  const st = pick('start_time') ?? null;
  const et = pick('end_time') ?? null;
  if (st !== null && (typeof st !== 'string' || !HHMM.test(st))) return { field: 'start_time' };
  if (et !== null && (typeof et !== 'string' || !HHMM.test(et))) return { field: 'end_time' };
  const address = pick('address') ?? null;
  if (kind === 'trip' && (typeof address !== 'string' || !address.trim() || address.length > MAX_ADDRESS)) return { field: 'address' };
  if (kind === 'pause' && address !== null) return { field: 'address' };
  const label = pick('label') ?? null;
  if (label !== null && (typeof label !== 'string' || label.length > 100)) return { field: 'label' };
  return {
    kind, start_date: start, end_date: end, start_time: st as string | null, end_time: et as string | null,
    address: typeof address === 'string' ? address.trim() : null, label: typeof label === 'string' && label.trim() ? label.trim() : null,
  };
}

async function writePeriod(s: ApiServices, id: string, p: PeriodInput, insert: boolean): Promise<void> {
  const address = p.address ? await seal(s.keys, p.address, periodCtx(id, 'address'), 'd') : null;
  const label = p.label ? await seal(s.keys, p.label, periodCtx(id, 'label')) : null;
  if (insert) {
    s.sql.run(
      `INSERT INTO travel_periods (id, kind, start_date, end_date, start_time, end_time, address_sealed, label_sealed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, p.kind, p.start_date, p.end_date, p.start_time, p.end_time, address, label, s.now()
    );
  } else {
    s.sql.run(
      `UPDATE travel_periods SET start_date = ?, end_date = ?, start_time = ?, end_time = ?, address_sealed = ?, label_sealed = ? WHERE id = ?`,
      p.start_date, p.end_date, p.start_time, p.end_time, address, label, id
    );
  }
}

function livePeriod(s: ApiServices, id: string): PeriodRow | null {
  return s.sql.one<PeriodRow>('SELECT * FROM travel_periods WHERE id = ? AND deleted_at IS NULL', id);
}

function invalid(c: { field: string }): Response {
  return apiError('invalid', 400, { field: c.field });
}

export const travelFeature: Feature = {
  name: 'travel',
  migrations: TRAVEL_MIGRATIONS,
  softDeleteTables: ['travel_periods'],

  async watches(ctx) {
    const t = await loadSettings(ctx.sql, ctx.keys);
    if (!t.enabled || !t.home_address) return [];
    // The Travel calendars too: a Buffer event you change there is how early you want to be.
    const own = await Promise.all([travelCalendarId(ctx.sql, ctx.keys, 'main'), travelCalendarId(ctx.sql, ctx.keys, 'maybe')]);
    return [...readCalendars(t), ...own.filter((x): x is string => !!x)].map((calendarId) => ({ role: 'main' as const, calendarId }));
  },

  onAccountSwitched(ctx, role) {
    if (role !== 'main') return;
    // The blocks and the Travel calendars live in the old account: start over in the new one.
    ctx.sql.run(`UPDATE travel_settings SET travel_cal_sealed = NULL, maybe_cal_sealed = NULL,
      colour_status = CASE WHEN colour IS NULL THEN NULL ELSE 'pending' END,
      maybe_colour_status = CASE WHEN maybe_colour IS NULL THEN NULL ELSE 'pending' END WHERE id = 1`);
    ctx.sql.run('DELETE FROM travel_blocks');
    ctx.sql.run('DELETE FROM travel_going');
    ctx.sql.run('DELETE FROM travel_upcoming');
    ctx.sql.run('DELETE FROM travel_overrides');
    ctx.sql.run('DELETE FROM travel_trip_buffers');
    ctx.sql.run('DELETE FROM travel_quiet');
    forgetCalendars(ctx.sql);
    ctx.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY });
  },

  onCalendarChanged(ctx) {
    ctx.jobs.enqueue(TRAVEL_JOBS.replan, {}, { key: REPLAN_KEY });
    return Promise.resolve();
  },

  jobs: {
    [TRAVEL_JOBS.replan]: (ctx) => replanJob(ctx),
    [TRAVEL_JOBS.recheck]: (ctx, payload) => recheckJob(ctx, payload as Record<string, unknown>),
    [TRAVEL_JOBS.colour]: (ctx) => colourJob(ctx),
    [CALENDARS_JOB]: (ctx) => refreshCalendars(ctx),
  },

  routes(r) {
    r.on('GET', '/api/v1/connections/main/calendars', (_req, _p, { s }) => calendarsView(s));

    r.on('GET', '/api/v1/travel', async (_req, _p, { s }) => json(travelView(s, await loadSettings(s.sql, s.keys))));

    r.on('PATCH', '/api/v1/travel', async (req, _p, { s }) => {
      const body = await readBody<Body>(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError('invalid', 400, { field: 'body' });
      const patch = await travelPatch(s, body, await loadSettings(s.sql, s.keys));
      if (patch === null || 'field' in patch) return invalid(patch ?? { field: 'body' });
      s.sql.transaction(() => {
        for (const [column, value] of patch.sets) s.sql.run(`UPDATE travel_settings SET ${column} = ? WHERE id = 1`, value);
        if (patch.tz) setInstallationTimezone(s.sql, patch.tz);
        s.sql.run('UPDATE travel_settings SET updated_at = ? WHERE id = 1', s.now());
      });
      if (patch.replan) {
        bumpRev(s);
        queueReplan(s);
        // Watches may have changed (calendars, on/off): let the brain re-reconcile.
        s.jobs.enqueue('core.sync.reconcile', {}, { key: 'core:reconcile' });
      }
      if (patch.colour) s.jobs.enqueue(TRAVEL_JOBS.colour, {}, { key: 'travel:colour' });
      return json(travelView(s, await loadSettings(s.sql, s.keys)));
    });

    r.on('GET', '/api/v1/travel/upcoming', async (_req, _p, { s }) => {
      const t = await loadSettings(s.sql, s.keys);
      const events = await upcomingList(s.sql, s.keys, t.timezone, s.now(), HORIZON_DAYS * 86_400_000);
      return json({ events, last_run_at: t.last_run_at, pending: pendingReplan(s) });
    });

    r.on('PUT', '/api/v1/travel/upcoming/:key/override', async (req, { key }, { s }) => {
      const row = s.sql.one<{ start_ms: number; end_ms: number }>('SELECT start_ms, end_ms FROM travel_upcoming WHERE event_key = ?', key!);
      if (!row) return apiError('not_found', 404);
      const body = await readBody<Body>(req);
      if (!body || typeof body !== 'object' || !(OVERRIDE_MODES as readonly string[]).includes(String(body.mode))) {
        return apiError('invalid', 400, { field: 'mode' });
      }
      const mode = body.mode as OverrideMode;
      if (mode === 'auto') s.sql.run('DELETE FROM travel_overrides WHERE event_key = ?', key!);
      else {
        s.sql.run(
          `INSERT INTO travel_overrides (event_key, mode, start_ms, end_ms, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(event_key) DO UPDATE SET mode = excluded.mode, start_ms = excluded.start_ms, end_ms = excluded.end_ms, updated_at = excluded.updated_at`,
          key!, mode, row.start_ms, row.end_ms, s.now()
        );
      }
      bumpRev(s); // the blocks of this event and the next one move: no "leave time changed" push for that
      queueReplan(s);
      return json({ key, override: mode, pending: pendingReplan(s) });
    });

    r.on('GET', '/api/v1/periods', async (_req, _p, { s }) => {
      const rows = s.sql.all<PeriodRow>('SELECT * FROM travel_periods WHERE deleted_at IS NULL ORDER BY start_date, created_at');
      return json({ periods: await Promise.all(rows.map((row) => periodView(s.keys, row))) });
    });

    r.on('POST', '/api/v1/periods', async (req, _p, { s }) => {
      const body = await readBody<Body>(req);
      if (!body || typeof body !== 'object') return apiError('invalid', 400, { field: 'body' });
      const p = checkPeriod(body, null);
      if ('field' in p) return invalid(p);
      if (s.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM travel_periods WHERE deleted_at IS NULL')!.n >= 200) {
        return apiError('invalid', 400, { field: 'body', params: { reason: 'too_many' } });
      }
      const id = randomToken(12);
      await writePeriod(s, id, p, true);
      bumpRev(s);
      queueReplan(s);
      return json(await periodView(s.keys, livePeriod(s, id)!), 201);
    });

    r.on('PATCH', '/api/v1/periods/:id', async (req, { id }, { s }) => {
      const row = livePeriod(s, id!);
      if (!row) return apiError('not_found', 404);
      const body = await readBody<Body>(req);
      if (!body || typeof body !== 'object') return apiError('invalid', 400, { field: 'body' });
      const current = await periodView(s.keys, row);
      const p = checkPeriod(body, current);
      if ('field' in p) return invalid(p);
      await writePeriod(s, row.id, p, false);
      bumpRev(s);
      queueReplan(s);
      return json(await periodView(s.keys, livePeriod(s, row.id)!));
    });

    r.on('DELETE', '/api/v1/periods/:id', (_req, { id }, { s }) => {
      // Takes effect at once; the replan waits 60 s so Undo can cancel it.
      if (!softDelete(s.sql, s.jobs, s.now(), 'travel_periods', id!, { kind: TRAVEL_JOBS.replan, payload: {} })) return apiError('not_found', 404);
      bumpRev(s);
      return json({ ok: true, id });
    });

    r.on('POST', '/api/v1/periods/:id/restore', async (_req, { id }, { s }) => {
      if (!restore(s.sql, s.jobs, s.now(), 'travel_periods', id!)) return apiError('not_found', 404);
      bumpRev(s);
      queueReplan(s); // in case the delete's replan already ran
      return json(await periodView(s.keys, livePeriod(s, id!)!));
    });
  },
};
