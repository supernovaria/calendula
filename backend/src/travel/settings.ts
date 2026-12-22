import type { MaybeTravelMode } from '../api/reasons';
import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { open, openJson, seal, sealJson } from '../crypto/seal';
import { installationTimezone } from '../push/notify';
import {
  DEFAULT_TRAVEL_MODE, DEFAULT_WALK_SLACK_MINUTES, MAX_WALK_SLACK_MINUTES, TRAVEL_MODES, type RoutingPrefs, type TravelMode,
} from './geo';
import type { TripCategory } from './trip';
import { DEFAULT_STAY_GAP_MINUTES, MAX_STAY_GAP_MINUTES } from './work';
import type { PausePeriod, TravelPeriod, TravelUser } from './types';

/** Travel settings as the engine and the API see them (addresses opened). */
export interface TravelSettings {
  enabled: boolean;
  home_address: string | null;
  timezone: string;
  buffer_minutes: number;
  return_home_window_minutes: number;
  min_home_minutes: number;
  home_worth_ratio: number;
  same_place_radius_m: number;
  min_trip_minutes: number;
  maybe_mode: MaybeTravelMode;
  maybe_calendar: 'same' | 'separate';
  calendars: string[];
  colour: string | null;
  colour_status: string | null;
  maybe_colour: string | null;
  maybe_colour_status: string | null;
  /** Minutes to arrive before a trip starts, per kind of trip. */
  trip_buffers: Record<TripCategory, number>;
  /** Write that time as its own "Buffer · " event. */
  trip_buffer_block: boolean;
  /** After a trip, the next event starts from its arrival place only within this many hours; 0 = never. */
  trip_arrival_hours: number;
  /** Two trips this many days apart at most can make a round trip (away in between); 0 = never. */
  trip_pair_days: number;
  /** How travel times are looked up: one mode, or the fastest of the four per journey. */
  travel_mode: TravelMode;
  /** With 'fastest': walking still wins when it's at most this many minutes slower. */
  walk_slack_minutes: number;
  /** Where work events without a place are; null = not set. */
  work_address: string | null;
  /** Calendars whose events are work (also read for travel blocks). */
  work_calendars: string[];
  /** An event whose title starts with one of these is work. */
  work_keywords: string[];
  /** Two events at the same place on the same day, at most this many minutes apart: you stay there. */
  stay_gap_minutes: number;
  rev: number;
  last_run_at: number | null;
}

export interface SettingsRow {
  enabled: number;
  home_sealed: string | null;
  buffer_minutes: number;
  return_home_window_s: number;
  min_home_dwell_minutes: number;
  home_worth_ratio: number;
  same_place_radius_m: number;
  min_travel_minutes: number;
  maybe_mode: MaybeTravelMode;
  maybe_separate: number;
  calendars_sealed: string | null;
  travel_cal_sealed: string | null;
  maybe_cal_sealed: string | null;
  colour: string | null;
  colour_status: string | null;
  maybe_colour: string | null;
  maybe_colour_status: string | null;
  trip_buffer_train: number;
  trip_buffer_plane: number;
  trip_buffer_bus: number;
  trip_buffer_ferry: number;
  trip_buffer_other: number;
  trip_buffer_block: number;
  trip_arrival_hours: number;
  trip_pair_days: number;
  travel_mode: string;
  walk_slack_minutes: number;
  work_sealed: string | null;
  work_calendars_sealed: string | null;
  work_keywords_sealed: string | null;
  stay_gap_minutes: number;
  rev: number;
  last_run_at: number | null;
}

export const HOME_CTX = 'travel_settings/home';
export const CALENDARS_CTX = 'travel_settings/calendars';
export const WORK_CTX = 'travel_settings/work';
export const WORK_CALENDARS_CTX = 'travel_settings/work_calendars';
export const WORK_KEYWORDS_CTX = 'travel_settings/work_keywords';
export const calCtx = (slot: 'main' | 'maybe') => `travel_settings/calendar/${slot}`;

export function settingsRow(sql: Sql): SettingsRow {
  return sql.one<SettingsRow>('SELECT * FROM travel_settings WHERE id = 1')!;
}

export async function loadSettings(sql: Sql, keys: KeyRing): Promise<TravelSettings> {
  const r = settingsRow(sql);
  return {
    enabled: r.enabled === 1,
    home_address: r.home_sealed ? await open(keys, r.home_sealed, HOME_CTX, 'd') : null,
    timezone: installationTimezone(sql),
    buffer_minutes: r.buffer_minutes,
    return_home_window_minutes: Math.round(r.return_home_window_s / 60),
    min_home_minutes: r.min_home_dwell_minutes,
    home_worth_ratio: r.home_worth_ratio,
    same_place_radius_m: r.same_place_radius_m,
    min_trip_minutes: r.min_travel_minutes,
    maybe_mode: r.maybe_mode,
    maybe_calendar: r.maybe_separate ? 'separate' : 'same',
    calendars: r.calendars_sealed ? await openJson<string[]>(keys, r.calendars_sealed, CALENDARS_CTX) : ['primary'],
    colour: r.colour,
    colour_status: r.colour_status,
    maybe_colour: r.maybe_colour,
    maybe_colour_status: r.maybe_colour_status,
    trip_buffers: {
      train: r.trip_buffer_train, plane: r.trip_buffer_plane, bus: r.trip_buffer_bus,
      ferry: r.trip_buffer_ferry, other: r.trip_buffer_other,
    },
    trip_buffer_block: r.trip_buffer_block === 1,
    trip_arrival_hours: r.trip_arrival_hours,
    trip_pair_days: r.trip_pair_days,
    // Whatever the column holds, the engine gets a mode it knows and a slack in range.
    travel_mode: (TRAVEL_MODES as readonly string[]).includes(r.travel_mode) ? r.travel_mode as TravelMode : DEFAULT_TRAVEL_MODE,
    walk_slack_minutes: Number.isFinite(r.walk_slack_minutes)
      ? Math.min(MAX_WALK_SLACK_MINUTES, Math.max(0, r.walk_slack_minutes)) : DEFAULT_WALK_SLACK_MINUTES,
    work_address: r.work_sealed ? await open(keys, r.work_sealed, WORK_CTX, 'd') : null,
    work_calendars: r.work_calendars_sealed ? await openJson<string[]>(keys, r.work_calendars_sealed, WORK_CALENDARS_CTX) : [],
    work_keywords: r.work_keywords_sealed ? await openJson<string[]>(keys, r.work_keywords_sealed, WORK_KEYWORDS_CTX) : [],
    stay_gap_minutes: Number.isFinite(r.stay_gap_minutes)
      ? Math.min(MAX_STAY_GAP_MINUTES, Math.max(0, r.stay_gap_minutes)) : DEFAULT_STAY_GAP_MINUTES,
    rev: r.rev,
    last_run_at: r.last_run_at,
  };
}

export async function sealHome(keys: KeyRing, address: string): Promise<string> {
  return seal(keys, address, HOME_CTX, 'd');
}

/** The work address, double-sealed like home. */
export async function sealWork(keys: KeyRing, address: string): Promise<string> {
  return seal(keys, address, WORK_CTX, 'd');
}

export async function sealWorkList(keys: KeyRing, which: 'calendars' | 'keywords', list: string[]): Promise<string | null> {
  return list.length ? sealJson(keys, list, which === 'calendars' ? WORK_CALENDARS_CTX : WORK_KEYWORDS_CTX) : null;
}

export async function sealCalendars(keys: KeyRing, ids: string[]): Promise<string> {
  return sealJson(keys, ids, CALENDARS_CTX);
}

/** The leg rules' view of the settings. */
export function plannerUser(s: TravelSettings): TravelUser {
  return {
    home_address: s.home_address ?? '',
    buffer_time: s.buffer_minutes * 60,
    return_home_window: s.return_home_window_minutes * 60,
    same_place_radius_m: s.same_place_radius_m,
    min_travel_minutes: s.min_trip_minutes,
    min_home_dwell_minutes: s.min_home_minutes,
    home_worth_ratio: s.home_worth_ratio,
    trip_arrival_hours: s.trip_arrival_hours,
    stay_gap_minutes: s.stay_gap_minutes,
  };
}

/** How the maps lookups pick a mode. */
export function routingPrefs(s: Pick<TravelSettings, 'travel_mode' | 'walk_slack_minutes'>): RoutingPrefs {
  return { mode: s.travel_mode, walkSlackMinutes: s.walk_slack_minutes };
}

/** The app-made calendar for a slot, or null when it doesn't exist yet. */
export async function travelCalendarId(sql: Sql, keys: KeyRing, slot: 'main' | 'maybe'): Promise<string | null> {
  const r = settingsRow(sql);
  const sealed = slot === 'main' ? r.travel_cal_sealed : r.maybe_cal_sealed;
  return sealed ? open(keys, sealed, calCtx(slot)) : null;
}

// ---- Trips and pauses -------------------------------------------------------------

export interface PeriodRow {
  id: string;
  kind: 'trip' | 'pause';
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  address_sealed: string | null;
  label_sealed: string | null;
  created_at: number;
  deleted_at: number | null;
}

export interface PeriodView {
  id: string;
  kind: 'trip' | 'pause';
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  address: string | null;
  label: string | null;
  deleted_at: number | null;
}

export const periodCtx = (id: string, field: string) => `travel_periods/${id}/${field}`;

export async function periodView(keys: KeyRing, r: PeriodRow): Promise<PeriodView> {
  return {
    id: r.id, kind: r.kind, start_date: r.start_date, end_date: r.end_date,
    start_time: r.start_time, end_time: r.end_time,
    address: r.address_sealed ? await open(keys, r.address_sealed, periodCtx(r.id, 'address'), 'd') : null,
    label: r.label_sealed ? await open(keys, r.label_sealed, periodCtx(r.id, 'label')) : null,
    deleted_at: r.deleted_at,
  };
}

/** Live trips and pauses, in the shapes the ported rules expect. */
export async function activePeriods(sql: Sql, keys: KeyRing): Promise<{ trips: TravelPeriod[]; pauses: PausePeriod[] }> {
  const rows = sql.all<PeriodRow>('SELECT * FROM travel_periods WHERE deleted_at IS NULL ORDER BY start_date');
  const trips: TravelPeriod[] = [];
  const pauses: PausePeriod[] = [];
  let n = 0;
  for (const r of rows) {
    const v = await periodView(keys, r);
    const base = { id: ++n, start_date: v.start_date, end_date: v.end_date, label: null, custom_start: v.start_time, custom_end: v.end_time };
    if (r.kind === 'trip' && v.address) trips.push({ ...base, address: v.address });
    else if (r.kind === 'pause') pauses.push(base);
  }
  return { trips, pauses };
}
