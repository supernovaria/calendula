/**
 * Response shapes of the backend's /api/v1 (read from backend/src, 2026-12-21).
 * Times: epoch milliseconds unless the field says ISO. Keep in step with the handlers:
 * api/routes.ts, invitations/routes.ts, travel/feature.ts, push/notify.ts, brain/*.
 */

export type Epoch = number;
export type IsoTime = string;
/** YYYY-MM-DD */
export type PlainDate = string;
/** HH:MM */
export type HHMM = string;

/** A long-running effect (UI-SPEC 3). Poll the object while set. */
export interface Pending {
  kind: string; // backfill | reconnect | apply_rules | refresh | scan | create | answer | replan | check | …
  since: Epoch;
}

export interface ApiErrorBody {
  error: { code: ErrorCode; field?: string; params?: Record<string, string | number> };
}

export type ErrorCode =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'method_not_allowed' | 'invalid' | 'conflict'
  | 'rate_limited' | 'not_implemented' | 'oauth_failed' | 'internal_error'
  // The calendar page talks to Google while you wait
  | 'google_error' | 'not_connected';

/** backend/src/api/reasons.ts REASON_CODES */
export type ReasonCode =
  | 'online' | 'muted_word' | 'outside_days' | 'outside_hours' | 'beyond_horizon' | 'past'
  | 'duplicate_withdrawn' | 'has_other_guests' | 'no_route' | 'geocode_failed' | 'same_place' | 'too_short'
  | 'no_location' | 'not_going' | 'not_busy' | 'all_day' | 'paused' | 'travel_off'
  | 'source_cancelled' | 'ical_fetch_failed' | 'ical_too_large' | 'ical_invalid' | 'source_unavailable'
  | 'maybe_not_confirmed' | 'google_error' | 'token_revoked' | 'missing_scopes' | 'budget_exhausted'
  | 'internal_error' | 'maps_key_missing' | 'home_missing' | 'missing_scope'
  // Travel: why one leg of an event got no block (GET /travel/upcoming)
  | 'chained' | 'stay' | 'trip' | 'one_way' | 'return_off' | 'skipped_by_you' | 'no_travel_keyword' | 'round_trip';

export type Params = Record<string, string | number>;

// ---- Me, status, activity ---------------------------------------------------------

export interface Me {
  account: { email: string | null };
  session_id: string;
}

export type ConnectionRole = 'main' | 'sender';

export interface Connection {
  role: ConnectionRole;
  connected: boolean;
  email: string | null;
  status: 'ok' | 'needs_reconnect' | 'not_connected';
  last_error_code: string | null;
  connected_at: Epoch | null;
  pending: Pending | null;
}

export interface StatusConnection extends Connection {
  last_checked_at: Epoch | null;
}

/** Needs-you kinds the backend raises (README + activity.ts producers). */
export type NeedsYouKind =
  | 'connection_broken'          // { role }
  | 'maybe_has_guests'           // { source_id, event_id, event_start (ISO, installation offset) }
  | 'job_failed'                 // { job_id, job_kind, code }
  | 'source_error'               // { source_id, code, since (ISO: when the failure began) }
  | 'source_stale'               // { source_id, since (ISO: last good read, else when added) }
  | 'travel_time_not_found'      // { reason: no_route|geocode_failed, which?, event_start?, event_ref? }
  | 'travel_failed'              // { reason, http?, api?, detail? }
  | 'travel_calendar_unreadable'; // { http }

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind | (string & {});
  params: Params;
  created_at: Epoch;
}

export interface Status {
  connections: StatusConnection[];
  /** Dead jobs. */
  errors: number;
  needs_you: NeedsYouItem[];
  queue_depth: number;
  next_run_at: Epoch | null;
  /** `{kind: "check", since}` while a requested "Check now" still has jobs due now. */
  pending: Pending | null;
}

export type ActivityKind =
  | 'invitations_sent'        // counts {created, updated, cancelled}, params {source_id, event_start? (exactly one event)}
  | 'maybe_converted'         // counts {events}, params {source_id, event_start}
  | 'duplicate_withdrawn'     // counts {events}, params {source_id, event_start? (exactly one event)}
  | 'source_added'            // params {auto, kind, source_id}
  | 'regular_event_created'   // params {regular_id}
  | 'travel_blocks'           // counts {created, updated, removed, errors, skipped_*, pushed}, params {recheck?, event_start? (exactly one event)}
  | 'travel_calendar_created' // params {slot: main|maybe}
  | 'connection_linked';      // params {role}

export interface ActivityEntry {
  id: number;
  at: Epoch;
  kind: ActivityKind | (string & {});
  counts: Record<string, number>;
  refs: string[];
  params: Record<string, string | number | boolean>;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  next_cursor: number | null;
}

export type NeedsYouAction = 'dismiss' | 'retry' | 'reconnect' | 'convert-anyway';

// ---- Sources, templates ------------------------------------------------------------

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export interface TimeRange { from: HHMM; to: HHMM }

export interface Rules {
  weekdays: Weekday[];
  time_window: { weekday: TimeRange | null; weekend: TimeRange | null };
  skip_online: boolean;
  mute_words: string[];
  horizon_days: number; // 1..90, default 60
  add_travel_info: boolean;
}

export type RuleField = keyof Rules;
export interface Effective<T> { value: T; from: 'source' | `template:${string}` | 'default' }
export type EffectiveRules = { [K in RuleField]: Effective<Rules[K]> };

export type SourceKind = 'calendar' | 'ical' | 'maybe';

export interface SourceHealth {
  status: 'ok' | 'stale' | 'error';
  since: Epoch | null;
  code: string | null; // source_unavailable | ical_fetch_failed | ical_too_large | ical_invalid | google_error
  params: Params;
}

export interface Source {
  id: string;
  kind: SourceKind;
  name: string | null;
  enabled: boolean;
  auto_added: boolean;
  seen_at: Epoch | null;
  template_id: string | null;
  /** The effective rules as plain values. */
  summary: Rules;
  upcoming_count: number;
  health: SourceHealth;
  pending: Pending | null;
  created_at: Epoch;
}

export interface SourceDetail extends Source {
  rules: EffectiveRules;
  overrides: Partial<Rules>;
}

export interface SourcePatch {
  enabled?: boolean;
  template_id?: string;
  /** A field set to null goes back to inheriting. */
  overrides?: { [K in RuleField]?: Rules[K] | null };
  seen?: true;
  name?: string | null;
}

export type NewSource =
  | { kind: 'calendar'; calendar_id: string; template_id?: string }
  | { kind: 'ical'; url: string; name?: string | null; template_id?: string }
  | { kind: 'maybe' };

export interface Deleted { ok: true; restore_until: Epoch }

/** `deleting`: a converted Maybe original being removed from the Maybe calendar (not a filter). */
export type SourceEventState = 'invited' | 'going' | 'maybe' | 'declined' | 'filtered' | 'waiting' | 'withdrawn_duplicate' | 'deleting';
export type SourceEventFilter = 'all' | Exclude<SourceEventState, 'deleting'>;
export type SourceEventAction = 'invite-anyway' | 'undo-decline';

export interface SourceEvent {
  id: string;
  title: string;
  place: string | null;
  series: boolean;
  all_day: boolean;
  /** ISO time, or a plain date for all-day events. */
  start: string;
  end: string;
  link: string | null;
  state: SourceEventState;
  reason: { code: ReasonCode | (string & {}); params: Params } | null;
  actions: SourceEventAction[];
}

export interface SourceEvents {
  as_of: Epoch | null;
  answers_as_of: Epoch | null;
  pending: Pending | null;
  events: SourceEvent[];
}

export interface SenderCalendar {
  calendar_id: string;
  name: string | null;
  color: string | null;
  access_role: string;
  is_optional: boolean;
  source_id: string | null;
}

export interface SenderCalendars { calendars: SenderCalendar[]; pending: Pending | null }

export interface RegularEventRequest {
  title: string;
  place?: string | null;
  first_date: PlainDate;
  start_time: HHMM;
  duration_minutes: number;
  timezone?: string;
  repeat: { kind: 'weekly' } | { kind: 'every_n_weeks'; n: number } | { kind: 'monthly_nth_weekday' };
  end_date?: PlainDate | null;
}

export interface RegularEventCreated { id: string; rrule: string; pending: Pending }

export interface Template {
  id: string;
  name: string;
  rules: Rules;
  is_default: boolean;
  used_by: number;
  deleted_at: Epoch | null;
}

export interface Templates { templates: Template[]; default_id: string }

// ---- Travel ------------------------------------------------------------------------

export type MaybeMode = 'off' | 'same_as_yes' | 'marked';
export type ColourStatus = 'pending' | 'applied' | 'missing_scope' | 'error' | null;

export interface Travel {
  enabled: boolean;
  home_address: string | null;
  timezone: string;
  buffer_minutes: number;
  maybe_mode: MaybeMode;
  maybe_calendar: 'same' | 'separate';
  colour: { value: string | null; status: ColourStatus };
  maybe_colour: { value: string | null; status: ColourStatus };
  return_home_window_minutes: number;
  min_home_minutes: number;
  home_worth_ratio: number;
  same_place_radius_m: number;
  min_trip_minutes: number;
  // Travel: trips (events that are a journey), backend travel/trip.ts
  trip_buffers: TripBuffers;
  trip_buffer_block: boolean;
  trip_arrival_hours: number;
  trip_pair_days: number;
  /** Read-only: the emoji per category, for the help page. */
  trip_emoji: Record<TripCategory, string[]>;
  // Travel: how you get there (backend travel modes)
  travel_mode: TravelMode;
  /** With "fastest": walk if walking is at most this many minutes slower than the quickest (0–60). */
  walk_slack_minutes: number;
  /** Read-only: the emoji that starts a block's title, per mode. */
  mode_emoji: Record<RouteMode, string>;
  calendars: string[];
  // Travel: work (backend travel/work.ts)
  /** Where work events without a place are; null = not set. */
  work_address: string | null;
  /** Calendars whose events are work; read for travel blocks too (with `calendars` at most 8). */
  work_calendars: string[];
  /** An event whose title starts with one of these is work (at most 20, 1–40 characters). */
  work_keywords: string[];
  /** Two events at the same place on the same day at most this many minutes apart: you stay there (0–480). */
  stay_gap_minutes: number;
  problems: Array<'home_missing' | 'maps_key_missing' | 'main_not_connected'>;
  last_run_at: Epoch | null;
  upcoming_blocks: number;
  pending: Pending | null;
}

export interface TravelPatch {
  enabled?: boolean;
  home_address?: string | null;
  timezone?: string;
  buffer_minutes?: number;
  maybe_mode?: MaybeMode;
  maybe_calendar?: 'same' | 'separate';
  calendars?: string[];
  colour?: string | null;
  maybe_colour?: string | null;
  return_home_window_minutes?: number;
  min_home_minutes?: number;
  home_worth_ratio?: number;
  same_place_radius_m?: number;
  min_trip_minutes?: number;
  // Travel: trips. trip_buffers takes any subset of the categories.
  trip_buffers?: Partial<TripBuffers>;
  trip_buffer_block?: boolean;
  trip_arrival_hours?: number;
  trip_pair_days?: number;
  travel_mode?: TravelMode;
  walk_slack_minutes?: number;
  work_address?: string | null;
  work_calendars?: string[];
  work_keywords?: string[];
  stay_gap_minutes?: number;
}

// Travel: trips and the upcoming list (backend travel/trip.ts, travel/upcoming.ts)
export type TripCategory = 'train' | 'plane' | 'bus' | 'ferry' | 'other';
/** How a journey is timed. "fastest" picks one of the others per journey. */
export type RouteMode = 'transit' | 'drive' | 'bicycle' | 'walk';
export type TravelMode = RouteMode | 'fastest';
export type TripBuffers = Record<TripCategory, number>;
export type OverrideMode = 'auto' | 'one_way' | 'skip';

export interface BlockSpan { start: string; end: string } // ISO 8601 with the installation's offset

export interface UpcomingEvent {
  key: string;
  start: string;
  end: string;
  title: string;
  category: TripCategory | null;
  /** Where a trip arrives (the text after the arrow), or a one-way event's place. */
  arrival: string | null;
  maybe: boolean;
  override: OverrideMode;
  decided_by: 'override' | 'keyword' | 'detected' | null;
  blocks: { outbound: BlockSpan | null; buffer: BlockSpan | null; return: BlockSpan | null };
  /** Why a leg has no block; null where a block was made (or, for the return, none was due). */
  reasons: { outbound: ReasonCode | null; return: ReasonCode | null };
  /** How each leg is timed (a fallback block reports "drive"); `mode` is the outbound's, else the return's. */
  mode: RouteMode | null;
  modes: { outbound: RouteMode | null; return: RouteMode | null };
  /** A work event (a work calendar or keyword). */
  work: boolean;
  /** Its place is the work address (it had none, or one no map finds). */
  at_work_address: boolean;
}

export interface Upcoming { events: UpcomingEvent[]; last_run_at: Epoch | null; pending: Pending | null }

export interface OverrideResult { key: string; override: OverrideMode; pending: Pending | null }

export interface Period {
  id: string;
  kind: 'trip' | 'pause';
  start_date: PlainDate;
  end_date: PlainDate; // inclusive
  start_time: HHMM | null;
  end_time: HHMM | null;
  address: string | null;
  label: string | null;
  deleted_at: Epoch | null;
}

export type PeriodInput = Omit<Period, 'id' | 'deleted_at'>;

export interface MainCalendars {
  calendars: Array<{ id: string; name: string | null; primary: boolean }>;
  as_of: Epoch | null;
  pending: Pending | null;
}

// ---- Connections, settings ---------------------------------------------------------

export interface Connections {
  connections: Connection[];
  /** The landing calendar setting (`"primary"` by default); null only without the invitations feature. */
  invitations_land: string | null;
}

export interface InvitationsConfig {
  relay_calendar: string;
  landing_calendar: string;
  invite_address: string | null;
  timezone: string;
  pace_per_hour: number;
  maybe_calendar: string | null;
  optional_calendar: string | null;
}

export type NotificationKind = 'leave_time_changed' | 'going_changed' | 'needs_you' | 'health';

export interface NotificationSettings {
  kinds: Record<NotificationKind, boolean>;
  leave_threshold_minutes: number;
  quiet_hours: { from: HHMM; to: HHMM } | null;
  timezone: string;
  kinds_available: NotificationKind[];
}

export interface PushTestResult {
  status: 'delivered' | 'gone' | 'rejected' | 'network_error';
  push_service_status: number;
  detail_code: null | 'subscription_expired' | 'rejected' | 'network_error';
}

export interface Sessions {
  sessions: Array<{ id: string; device: string | null; created_at: Epoch; last_seen_at: Epoch }>;
  current_id: string;
}

export interface SystemInfo {
  queue: Array<{
    id: number; kind: string; status: 'queued' | 'running' | 'dead'; due_at: Epoch; attempts: number;
    max_attempts: number; last_error_code: string | null; last_error_at: Epoch | null;
  }>;
  runs: Array<{ id: number; started_at: Epoch; finished_at: Epoch | null; jobs_done: number; jobs_failed: number; requests_used: number }>;
  api_usage: Array<{ api: string; count: number }>;
  calendars: Array<{ calendar_key: string; role: string; mode: string; last_checked_at: Epoch | null; last_changed_at: Epoch | null; last_error_code: string | null }>;
}

/** GET/PATCH /api/v1/appearance. Theme slugs as in src/theme/themes.ts. */
export interface Appearance { theme: string; mode: 'auto' | 'light' | 'dark' }

/** Push payloads (backend README "Push payloads"); public/sw.js words them (its own tested copy of pushWords). */
export type PushPayload =
  | { kind: 'leave_time_changed'; event_start: IsoTime; old_leave: IsoTime; new_leave: IsoTime }
  | { kind: 'going_changed'; change: 'moved' | 'place_changed' | 'cancelled'; event_start: IsoTime; old_start?: IsoTime; place_changed?: boolean }
  | { kind: 'health'; problem: 'connection_broken' | 'source_stale' | 'source_error' | 'job_failed'; needs_you_id: string; role?: ConnectionRole; source_id?: string; code?: string; job_kind?: string; http?: number }
  | { kind: 'test' };

// ---- The calendar page (backend calendar/routes.ts) ----------------------------------

export type CalAnswer = 'yes' | 'maybe' | 'no' | 'none';
export interface CalReminder { method: string; minutes: number }

export interface CalEvent {
  cal: string;
  id: string;
  etag: string | null;
  title: string;
  place: string;
  note: string;
  start_ms: Epoch | null;
  end_ms: Epoch | null;
  start_date: PlainDate | null;
  end_date: PlainDate | null; // exclusive
  series: string | null;
  color: string | null;
  reminders: CalReminder[] | null;
  busy: boolean;
  answer: CalAnswer | null;
  guests: number;
  locked: boolean;
  read_only: boolean;
  link: string | null;
  /** A travel block: the `key` of its event, and which leg ('out' | 'buf' | 'ret'). */
  block: { of: string; leg: string } | null;
  key?: string;
  travel?: { mode: OverrideMode; buffer: number | null; quiet: boolean };
}
export interface CalCalendar {
  id: string; name: string; primary: boolean; color: string | null; writable: boolean; shown: boolean; own: boolean; reminders: CalReminder[];
}
export interface CalRange {
  events: CalEvent[];
  errors: Array<{ cal: string; http: number }>;
  /** Whether the sender account can send invites. */
  sender: boolean;
  calendars: CalCalendar[];
}
export interface CalFields {
  title?: string;
  place?: string;
  note?: string;
  time?: { start_ms: Epoch; end_ms: Epoch } | { start_date: PlainDate; end_date: PlainDate };
  color?: string | null;
  reminders?: CalReminder[] | null;
  busy?: boolean;
  answer?: CalAnswer;
}
export type CalOp =
  | { op: 'patch'; cal: string; id: string; at: Epoch; etag?: string; set: CalFields; before: CalFields }
  | { op: 'series'; cal: string; id: string; at: Epoch; set: CalFields; shift?: { days: number; minutes: number; length_minutes: number } }
  | { op: 'move'; cal: string; id: string; at: Epoch; to: string }
  | { op: 'delete'; cal: string; id: string; at: Epoch; etag?: string }
  | { op: 'create'; cal: string; key: string; at: Epoch; set: CalFields; invite?: boolean; draft?: string };
export interface CalEntry {
  id: string; session: string; at: Epoch; label: string; undone: boolean; count: number; skipped: number;
  events: Array<{ cal: string; id: string; at: Epoch }>;
}
export type CalEditError = 'changed' | 'gone' | 'series_days' | 'unsupported' | 'refused' | 'try_again';
export interface CalEditResult {
  results: Array<{ ok: true; id: string; event: CalEvent | null } | { ok: false; code: CalEditError }>;
  entry: CalEntry | null;
}
export type CalLook = 'full' | 'faded' | 'struck' | 'striped' | 'strip_l' | 'strip_r' | 'hidden';
export interface CalPrefs {
  declined?: CalLook;
  maybe?: CalLook;
  travel_blocks?: boolean;
  /** Dragging over empty space creates, right-drag selects. */
  swap_drag?: boolean;
  /** The small calendar beside the week is folded away. */
  small_closed?: boolean;
  no_warning?: string[];
  hidden_calendars?: string[];
  shown_calendars?: string[];
}
