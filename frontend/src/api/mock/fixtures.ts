/**
 * Realistic, made-up fixtures for the mock API (no real people, addresses or accounts).
 * Shapes match backend/src exactly (see ../types.ts). Times are relative to "now" so the
 * Overview reads naturally whenever it's opened.
 */
import type * as T from '../types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const DEFAULT_RULES: T.Rules = {
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
  time_window: { weekday: null, weekend: null },
  skip_online: false,
  mute_words: [],
  horizon_days: 60,
  add_travel_info: true,
};

export interface MockSource {
  id: string;
  kind: T.SourceKind;
  name: string | null;
  enabled: boolean;
  auto_added: boolean;
  seen_at: number | null;
  template_id: string | null;
  overrides: Partial<T.Rules>;
  upcoming_count: number;
  health: T.SourceHealth;
  pending: T.Pending | null;
  created_at: number;
  deleted_at: number | null;
  ref: string; // calendar id or iCal URL
}

export interface MockTemplate {
  id: string;
  name: string;
  rules: T.Rules;
  is_default: boolean;
  deleted_at: number | null;
  created_at: number;
}

export interface MockState {
  now: () => number;
  me: T.Me;
  connections: Array<T.Connection & { last_checked_at: number | null }>;
  errors: number;
  needsYou: T.NeedsYouItem[];
  queue: T.SystemInfo['queue'];
  activity: T.ActivityEntry[];
  sources: MockSource[];
  templates: MockTemplate[];
  events: Record<string, T.SourceEvent[]>;
  senderCalendars: Array<Omit<T.SenderCalendar, 'source_id'>>;
  mainCalendars: T.MainCalendars['calendars'];
  travel: T.Travel;
  periods: T.Period[];
  // Travel: the upcoming list (GET /travel/upcoming)
  upcoming: MockUpcoming[];
  config: T.InvitationsConfig;
  notifications: Omit<T.NotificationSettings, 'timezone' | 'kinds_available'>;
  pushSubs: string[];
  sessions: T.Sessions['sessions'];
  appearance: T.Appearance | null; // null: the backend doesn't have the endpoint (404)
  runs: T.SystemInfo['runs'];
  apiUsage: T.SystemInfo['api_usage'];
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Today at hh:mm local time, shifted by `days`. */
function at(now: number, days: number, hh: number, mm = 0): number {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}

export function buildState(scenario: string, now: () => number = Date.now): MockState {
  const t = now();
  const empty = scenario === 'empty';
  const problems = scenario === 'problems';

  const lastCheck = at(t, 0, 14, 5) <= t ? at(t, 0, 14, 5) : t - 3 * MIN;
  const connections: MockState['connections'] = [
    {
      role: 'main', connected: true, email: 'your.name@gmail.com',
      status: problems ? 'needs_reconnect' : 'ok', last_error_code: problems ? 'token_revoked' : null,
      connected_at: t - 40 * DAY, pending: null, last_checked_at: lastCheck,
    },
    {
      role: 'sender', connected: !empty, email: empty ? null : 'your.events@gmail.com',
      status: empty ? 'not_connected' : 'ok', last_error_code: null,
      connected_at: empty ? null : t - 40 * DAY, pending: null, last_checked_at: empty ? null : lastCheck - 2 * MIN,
    },
  ];

  const templates: MockTemplate[] = [
    { id: 'tpl_default', name: 'Default', rules: { ...DEFAULT_RULES }, is_default: true, deleted_at: null, created_at: t - 40 * DAY },
    {
      id: 'tpl_evenings', name: 'Evenings only', is_default: false, deleted_at: null, created_at: t - 30 * DAY,
      rules: { ...DEFAULT_RULES, time_window: { weekday: { from: '17:30', to: '23:59' }, weekend: null }, skip_online: true },
    },
  ];

  const healthOk = (since: number): T.SourceHealth => ({ status: 'ok', since, code: null, params: {} });
  const sources: MockSource[] = empty ? [] : [
    {
      id: 'src_luma', kind: 'calendar', name: 'Luma', enabled: true, auto_added: false, seen_at: t - 30 * DAY,
      template_id: 'tpl_default', overrides: { mute_words: ['webinar'] }, upcoming_count: 14,
      health: healthOk(t - 12 * DAY), pending: null, created_at: t - 38 * DAY, deleted_at: null, ref: 'luma-cal@group.calendar.google.com',
    },
    {
      id: 'src_kiez', kind: 'ical', name: 'Kiez Kino', enabled: true, auto_added: false, seen_at: t - 20 * DAY,
      template_id: 'tpl_evenings', overrides: {}, upcoming_count: 6,
      health: problems
        ? { status: 'error', since: at(t, -3, 9, 12), code: 'ical_fetch_failed', params: { http: 503 } }
        : { status: 'stale', since: at(t, -3, 9, 12), code: null, params: {} },
      pending: null, created_at: t - 25 * DAY, deleted_at: null, ref: 'https://calendar.example.org/kiez-kino.ics',
    },
    {
      id: 'src_ra', kind: 'calendar', name: 'Resident Advisor picks', enabled: true, auto_added: true, seen_at: null,
      template_id: 'tpl_default', overrides: {}, upcoming_count: 3, health: healthOk(t - 2 * DAY),
      pending: { kind: 'backfill', since: t - 20 * MIN }, created_at: t - 2 * DAY, deleted_at: null, ref: 'ra-picks@group.calendar.google.com',
    },
    {
      id: 'src_maybe', kind: 'maybe', name: 'Maybe', enabled: true, auto_added: true, seen_at: t - 35 * DAY,
      template_id: 'tpl_default', overrides: {}, upcoming_count: 2, health: healthOk(t - 35 * DAY),
      pending: null, created_at: t - 35 * DAY, deleted_at: null, ref: 'maybe-cal@group.calendar.google.com',
    },
  ];

  const needsYou: T.NeedsYouItem[] = empty ? [] : [
    { id: 'ny_stale', kind: 'source_stale', params: { source_id: 'src_kiez', since: iso(at(t, -3, 9, 12)) }, created_at: at(t, -1, 9, 12) },
    { id: 'ny_guests', kind: 'maybe_has_guests', params: { source_id: 'src_maybe', event_id: 'ev_maybe_1', event_start: iso(at(t, 6, 14)) }, created_at: t - 5 * HOUR },
  ];
  if (problems) {
    needsYou.unshift(
      { id: 'ny_conn', kind: 'connection_broken', params: { role: 'main' }, created_at: t - 40 * MIN },
      { id: 'ny_job', kind: 'job_failed', params: { job_id: 812, job_kind: 'invitations.relay', code: 'google_error' }, created_at: t - 2 * HOUR },
      { id: 'ny_route', kind: 'travel_time_not_found', params: { reason: 'no_route', event_start: iso(at(t, 2, 19, 30)), event_ref: 'a1b2c3d4e5f6a7b8' }, created_at: t - 3 * HOUR },
      { id: 'ny_srcerr', kind: 'source_error', params: { source_id: 'src_kiez', code: 'ical_fetch_failed', since: iso(at(t, -3, 9, 12)) }, created_at: t - 26 * HOUR },
    );
    needsYou.splice(needsYou.findIndex((n) => n.id === 'ny_stale'), 1);
  }

  const queue: T.SystemInfo['queue'] = empty ? [] : [
    { id: 901, kind: 'invitations.relay', status: 'queued', due_at: lastCheck + 4 * MIN, attempts: 0, max_attempts: 5, last_error_code: null, last_error_at: null },
    { id: 902, kind: 'travel.replan', status: 'queued', due_at: t + 2 * HOUR, attempts: 0, max_attempts: 5, last_error_code: null, last_error_at: null },
  ];
  if (problems) queue.push({ id: 812, kind: 'invitations.relay', status: 'dead', due_at: t - 2 * HOUR, attempts: 5, max_attempts: 5, last_error_code: 'google_error', last_error_at: t - 2 * HOUR });

  return {
    now,
    me: { account: { email: 'your.name@gmail.com' }, session_id: 'ses_current' },
    connections,
    errors: problems ? 1 : 0,
    needsYou,
    queue,
    activity: empty ? [] : buildActivity(t),
    sources,
    templates,
    events: empty ? {} : buildEvents(t),
    senderCalendars: empty ? [] : [
      { calendar_id: 'luma-cal@group.calendar.google.com', name: 'Luma', color: '#9fc6e7', access_role: 'reader', is_optional: false },
      { calendar_id: 'ra-picks@group.calendar.google.com', name: 'Resident Advisor picks', color: '#f691b2', access_role: 'reader', is_optional: false },
      { calendar_id: 'meetup-tech@group.calendar.google.com', name: 'Meetup: tech talks', color: '#b3dc6c', access_role: 'reader', is_optional: false },
      { calendar_id: 'optional@group.calendar.google.com', name: 'Optional', color: '#cca6ac', access_role: 'owner', is_optional: true },
    ],
    mainCalendars: [
      { id: 'primary', name: 'your.name@gmail.com', primary: true },
      { id: 'work@group.calendar.google.com', name: 'Work', primary: false },
      { id: 'sport@group.calendar.google.com', name: 'Sport', primary: false },
    ],
    travel: {
      enabled: !empty, home_address: empty ? null : 'Musterstraße 12, 10115 Berlin', timezone: 'Europe/Berlin',
      buffer_minutes: 5, maybe_mode: 'marked', maybe_calendar: 'same',
      colour: { value: '#7986cb', status: 'applied' }, maybe_colour: { value: null, status: null },
      return_home_window_minutes: 120, min_home_minutes: 30, home_worth_ratio: 1.5, same_place_radius_m: 150, min_trip_minutes: 5,
      trip_buffers: { ...DEFAULT_TRIP_BUFFERS }, trip_buffer_block: true, trip_arrival_hours: 12, trip_pair_days: 21, trip_emoji: TRIP_EMOJI,
      travel_mode: 'transit', walk_slack_minutes: 10, mode_emoji: MODE_EMOJI,
      calendars: ['primary'],
      work_address: empty ? null : 'Beispielweg 7, 10117 Berlin', work_calendars: empty ? [] : ['work@group.calendar.google.com'],
      work_keywords: empty ? [] : ['Work', '💼'], stay_gap_minutes: 120,
      problems: empty ? ['home_missing'] : [], last_run_at: t - 50 * MIN, upcoming_blocks: empty ? 0 : 9, pending: null,
    },
    upcoming: empty ? [] : buildUpcoming(t),
    periods: empty ? [] : [
      { id: 'per_trip', kind: 'trip', start_date: ymd(at(t, 9, 0)), end_date: ymd(at(t, 13, 0)), start_time: null, end_time: null, address: 'Hauptbahnhof, Hamburg', label: 'Hamburg', deleted_at: null },
      { id: 'per_pause', kind: 'pause', start_date: ymd(at(t, 20, 0)), end_date: ymd(at(t, 27, 0)), start_time: null, end_time: null, address: null, label: 'Holiday', deleted_at: null },
    ],
    config: {
      relay_calendar: 'primary', landing_calendar: 'primary', invite_address: null, timezone: 'Europe/Berlin', pace_per_hour: 30,
      maybe_calendar: 'maybe-cal@group.calendar.google.com', optional_calendar: 'optional@group.calendar.google.com',
    },
    notifications: {
      kinds: { leave_time_changed: true, going_changed: true, needs_you: true, health: true },
      leave_threshold_minutes: 10,
      quiet_hours: { from: '22:00', to: '07:30' },
    },
    pushSubs: [],
    sessions: [
      { id: 'ses_current', device: 'Chrome on Windows', created_at: t - 6 * DAY, last_seen_at: t - MIN },
      { id: 'ses_phone', device: 'Chrome on Android', created_at: t - 20 * DAY, last_seen_at: t - 3 * HOUR },
      { id: 'ses_old', device: 'Safari on iOS', created_at: t - 28 * DAY, last_seen_at: t - 9 * DAY },
    ],
    appearance: { theme: 'geisha-girl', mode: 'auto' },
    runs: [
      { id: 3302, started_at: lastCheck, finished_at: lastCheck + 2100, jobs_done: 4, jobs_failed: 0, requests_used: 11 },
      { id: 3301, started_at: lastCheck - HOUR, finished_at: lastCheck - HOUR + 1400, jobs_done: 2, jobs_failed: 0, requests_used: 5 },
    ],
    apiUsage: [
      { api: 'calendar', count: 4120 }, { api: 'oauth', count: 312 }, { api: 'routes', count: 188 },
      { api: 'geocoding', count: 41 }, { api: 'push', count: 23 },
    ],
  };
}

function ymd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildActivity(t: number): T.ActivityEntry[] {
  const out: Array<Omit<T.ActivityEntry, 'id'>> = [
    { at: at(t, 0, 10, 12), kind: 'invitations_sent', counts: { created: 3, updated: 0, cancelled: 0 }, refs: ['src_luma'], params: { source_id: 'src_luma' } },
    { at: at(t, 0, 9, 40), kind: 'travel_blocks', counts: { updated: 1 }, refs: [], params: { recheck: 'normal', event_start: iso(at(t, 1, 19)) } },
    { at: at(t, -1, 18, 2), kind: 'maybe_converted', counts: { events: 1 }, refs: ['ev_maybe_0'], params: { source_id: 'src_maybe', event_start: iso(at(t, 3, 20)) } },
    { at: at(t, -1, 11, 30), kind: 'duplicate_withdrawn', counts: { events: 1 }, refs: ['ev_dup'], params: { source_id: 'src_luma', event_start: iso(at(t, 6, 19)) } },
    { at: at(t, -2, 20, 15), kind: 'travel_blocks', counts: { skipped_online: 1 }, refs: [], params: {} },
    { at: at(t, -2, 8, 0), kind: 'source_added', counts: {}, refs: ['src_ra'], params: { auto: true, kind: 'calendar', source_id: 'src_ra' } },
    { at: at(t, -3, 16, 45), kind: 'travel_blocks', counts: { created: 4, removed: 1 }, refs: [], params: {} },
    { at: at(t, -4, 12, 10), kind: 'invitations_sent', counts: { created: 0, updated: 2, cancelled: 1 }, refs: ['src_kiez'], params: { source_id: 'src_kiez' } },
    { at: at(t, -4, 9, 30), kind: 'invitations_sent', counts: { created: 1, updated: 0, cancelled: 0 }, refs: ['src_luma'], params: { source_id: 'src_luma', event_start: iso(at(t, 1, 19)) } },
    { at: at(t, -5, 9, 5), kind: 'regular_event_created', counts: {}, refs: ['reg_1'], params: { regular_id: 'reg_1' } },
    { at: at(t, -6, 14, 0), kind: 'connection_linked', counts: {}, refs: [], params: { role: 'sender' } },
  ];
  // Older, routine entries so "Show all" has more than one page.
  for (let i = 0; i < 56; i++) {
    const day = -7 - Math.floor(i / 2);
    out.push(i % 3 === 0
      ? { at: at(t, day, 19, 10), kind: 'travel_blocks', counts: { created: 1 + (i % 2), updated: i % 4 === 0 ? 1 : 0 }, refs: [], params: {} }
      : { at: at(t, day, 10 + (i % 5), 20), kind: 'invitations_sent', counts: { created: 1 + (i % 4), updated: 0, cancelled: 0 }, refs: [i % 2 ? 'src_luma' : 'src_kiez'], params: { source_id: i % 2 ? 'src_luma' : 'src_kiez' } });
  }
  out.push({ at: at(t, -40, 12, 0), kind: 'travel_calendar_created', counts: {}, refs: [], params: { slot: 'main' } });
  return out.map((e, i) => ({ ...e, id: 5000 - i }));
}

function buildEvents(t: number): Record<string, T.SourceEvent[]> {
  const ev = (id: string, title: string, days: number, hh: number, mins: number, state: T.SourceEventState, extra: Partial<T.SourceEvent> = {}): T.SourceEvent => ({
    id, title, place: 'Kreuzberg, Berlin', series: false, all_day: false,
    start: iso(at(t, days, hh)), end: iso(at(t, days, hh) + mins * MIN), link: `https://lu.ma/${id}`,
    state, reason: null, actions: state === 'declined' ? ['undo-decline'] : [], ...extra,
  });
  return {
    src_luma: [
      ev('ev_l1', 'Product design meetup', 1, 19, 120, 'going'),
      ev('ev_l2', 'Climate tech breakfast', 2, 8, 90, 'invited'),
      ev('ev_l3', 'Intro to Rust webinar', 3, 18, 60, 'filtered', { place: null, reason: { code: 'muted_word', params: { word: 'webinar' } }, actions: ['invite-anyway'] }),
      ev('ev_l4', 'Founders dinner', 4, 20, 150, 'declined'),
      ev('ev_l5', 'Open studio night', 6, 19, 180, 'withdrawn_duplicate', { reason: { code: 'duplicate_withdrawn', params: {} }, actions: ['invite-anyway'] }),
      ev('ev_l6', 'Board game social', 8, 18, 180, 'maybe'),
      ev('ev_l7', 'Online AMA', 9, 17, 60, 'filtered', { place: 'https://zoom.us/j/000', reason: { code: 'online', params: {} }, actions: ['invite-anyway'] }),
    ],
    src_kiez: [
      ev('ev_t1', 'Quiz night', 2, 20, 120, 'invited', { link: null }),
      ev('ev_t2', 'Afternoon talk', 5, 14, 60, 'filtered', { reason: { code: 'outside_hours', params: {} }, actions: ['invite-anyway'], link: null }),
    ],
    src_ra: [
      ev('ev_r1', 'Club night', 5, 23, 300, 'waiting', { link: null }),
      ev('ev_r2', 'Open air', 12, 14, 480, 'waiting', { link: null }),
    ],
    src_maybe: [
      ev('ev_maybe_0', 'Gallery opening', 3, 20, 120, 'deleting'),
      ev('ev_maybe_1', 'Sat brunch with friends', 6, 14, 90, 'filtered', { reason: { code: 'has_other_guests', params: {} }, actions: ['invite-anyway'] }),
    ],
  };
}

// ---- Travel: trips and the upcoming list ------------------------------------------------

/** Backend travel/trip.ts DEFAULT_TRIP_BUFFERS and TRIP_EMOJI. */
export const DEFAULT_TRIP_BUFFERS: T.TripBuffers = { train: 25, plane: 100, bus: 25, ferry: 25, other: 25 };
export const TRIP_EMOJI: T.Travel['trip_emoji'] = {
  train: ['🚆', '🚄', '🚅', '🚂', '🚈', '🚇', '🚊', '🚝', '🚞', '🚃', '🚋'],
  plane: ['✈️', '🛫', '🛬', '🛩️'],
  bus: ['🚌', '🚍', '🚎', '🚐'],
  ferry: ['⛴️', '🛳️', '🚢', '⛵'],
  other: [],
};

type View = Pick<T.UpcomingEvent, 'blocks' | 'reasons' | 'decided_by' | 'arrival' | 'mode' | 'modes'>;

/** Backend travel modes: the emoji that starts a block's title. */
export const MODE_EMOJI: T.Travel['mode_emoji'] = { transit: '🚋', drive: '🚕', bicycle: '🚲', walk: '🚶' };

/** A view's modes: each leg that has a block keeps its mode. */
function withModes(v: Omit<View, 'mode' | 'modes'>, out: T.RouteMode, back: T.RouteMode): View {
  const modes = { outbound: v.blocks.outbound ? out : null, return: v.blocks.return ? back : null };
  return { ...v, modes, mode: modes.outbound ?? modes.return };
}

/** An upcoming event, plus what the mock needs to replan it when an override changes. */
export interface MockUpcoming extends T.UpcomingEvent {
  /** Its view with no override (keywords and detection apply). */
  auto: View;
  /** Its blocks with nothing skipped or cut short (an override wins over keywords). */
  full: View;
}

/** ISO 8601 with the local offset, like the backend's isoWithOffset. */
export function isoLocal(ms: number): string {
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const p = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00${off >= 0 ? '+' : '-'}${p(off / 60)}:${p(off % 60)}`;
}

function buildUpcoming(t: number): MockUpcoming[] {
  const span = (a: number, b: number): T.BlockSpan => ({ start: isoLocal(a), end: isoLocal(b) });
  const ev = (key: string, day: number, hh: number, mm: number, minutes: number, title: string, o: {
    travel?: number; back?: number; buffer?: number; category?: T.TripCategory; arrival?: string; maybe?: boolean;
    keyword?: 'one_way' | 'skip'; override?: T.OverrideMode; outReason?: T.ReasonCode; retReason?: T.ReasonCode;
    /** How each leg goes (Fastest picks per leg); public transport unless given. */
    out?: T.RouteMode; ret?: T.RouteMode;
    /** A work event; `atWork`: at the work address. */
    work?: boolean; atWork?: boolean;
  } = {}): MockUpcoming => {
    const start = at(t, day, hh, mm);
    const end = start + minutes * MIN;
    const trip = !!o.category;
    const early = o.buffer ?? 5;
    const outbound = o.travel && !o.outReason ? span(start - early * MIN - o.travel * MIN, start - early * MIN) : null;
    const buffer = trip && o.buffer ? span(start - o.buffer * MIN, start) : null;
    const back = o.back && !o.retReason && !trip ? span(end, end + o.back * MIN) : null;
    const out = o.out ?? 'transit', ret = o.ret ?? out;
    const full: View = withModes({
      blocks: { outbound, buffer, return: back },
      reasons: { outbound: outbound ? null : o.outReason ?? null, return: back ? null : trip ? 'trip' : o.retReason ?? null },
      decided_by: trip ? 'detected' : null,
      arrival: o.arrival ?? null,
    }, out, ret);
    const auto: View = o.keyword === 'skip'
      ? withModes({ ...full, blocks: { outbound: null, buffer: null, return: null }, reasons: { outbound: 'no_travel_keyword', return: 'no_travel_keyword' }, decided_by: 'keyword' }, out, ret)
      : o.keyword === 'one_way'
        ? withModes({ ...full, blocks: { ...full.blocks, return: null }, reasons: { ...full.reasons, return: trip ? 'trip' : 'one_way' }, decided_by: 'keyword' }, out, ret)
        : full;
    const base: MockUpcoming = {
      key, start: isoLocal(start), end: isoLocal(end), title, category: o.category ?? null, maybe: !!o.maybe, override: 'auto',
      work: !!o.work, at_work_address: !!o.atWork,
      ...auto, auto, full,
    };
    return o.override ? applyOverride(base, o.override) : base;
  };
  return [
    ev('9f1c2a7b40e1d3c8', 1, 9, 30, 45, 'Dentist, Dr. Weber', { travel: 22, retReason: 'chained' }),
    ev('3b8e5d0a6c4f2917', 1, 11, 0, 90, 'Lunch with Jonas', { travel: 15, back: 20, out: 'walk' }),
    ev('c27d9e41f8a05b63', 2, 19, 30, 210, 'Club night at Sisyphos', { travel: 28, back: 30, maybe: true, ret: 'drive' }),
    ev('5e0a3f9c1d7b8264', 3, 8, 12, 106, '🚆 ICE Berlin Hbf → Hamburg Hbf (ICE 1007)', { travel: 18, buffer: 25, category: 'train', arrival: 'Hamburg Hbf' }),
    ev('a6d4b2e8f0c19375', 3, 14, 0, 90, 'Workshop at Kampnagel', { travel: 24, back: 24, ret: 'bicycle' }),
    // A work day: no place in the events, so the work address; the lunch break is a stay.
    ev('4d2b8f6a0e9c1735', 4, 9, 0, 180, '💼 Planning', { travel: 26, retReason: 'stay', work: true, atWork: true }),
    ev('8a0c6e2f4b1d9573', 4, 13, 0, 270, 'Work: reviews', { back: 26, outReason: 'same_place', work: true, atWork: true }),
    ev('71f3c9a5e2d08b46', 5, 17, 4, 106, '🚆 Hamburg Hbf → Berlin Hbf', { buffer: 25, category: 'train', arrival: 'Berlin Hbf', outReason: 'round_trip' }),
    ev('d8b0e6a3c5f17942', 6, 18, 0, 120, 'Climbing at Ostbloc', { travel: 16, back: 16, override: 'skip' }),
    ev('2c9a7f1e4b6d0853', 7, 10, 0, 420, 'Board meeting, Leipzig', { travel: 35, back: 35, keyword: 'one_way', arrival: 'Augustusplatz 9, Leipzig' }),
    ev('e4f8a2c6b0d39175', 8, 20, 0, 120, 'Choir rehearsal', { travel: 19, back: 19, keyword: 'skip' }),
    ev('b5c1d7e3a9f04628', 10, 6, 40, 175, '✈️ BER → LIS (TP 543)', { travel: 40, buffer: 100, category: 'plane', arrival: 'LIS' }),
    ev('0a6e2b8d4c1f9735', 12, 12, 0, 60, 'Coffee with Sam', { outReason: 'too_short', retReason: 'too_short' }),
  ];
}

/** What a replan makes of an event once its override is set (backend trip.ts classifyEvent, order: override, keyword, detection). */
export function applyOverride(e: MockUpcoming, mode: T.OverrideMode): MockUpcoming {
  const trip = !!e.category;
  const keep = (v: Omit<View, 'mode' | 'modes'>): View => {
    const modes = { outbound: v.blocks.outbound ? e.full.modes.outbound : null, return: v.blocks.return ? e.full.modes.return : null };
    return { ...v, modes, mode: modes.outbound ?? modes.return };
  };
  const view: View = mode === 'auto' ? e.auto
    : mode === 'skip'
      ? keep({ ...e.full, blocks: { outbound: null, buffer: null, return: null }, reasons: { outbound: 'skipped_by_you', return: 'skipped_by_you' }, decided_by: 'override' })
      : keep({ ...e.full, blocks: { ...e.full.blocks, return: null }, reasons: { ...e.full.reasons, return: trip ? 'trip' : 'one_way' }, decided_by: 'override' });
  return { ...e, ...view, override: mode };
}
