/**
 * An in-memory fake of the backend's /api/v1, for development and screenshots. It keeps
 * state for the session (deletes, restores, dismissals, patches) and answers with the
 * same shapes, status codes and error bodies as backend/src. Pending objects clear after
 * a few seconds, so polling can be seen working.
 *
 * Scenarios (`?mock=<name>`): default, empty (fresh setup), problems (broken connection,
 * failed job, source error), error (every call fails with 500), slow (long latency),
 * noappearance (the appearance endpoint is missing: 404).
 *
 * To add or extend a route: keep shapes identical to the backend handler.
 */
import type * as T from '../types';
import { mockCalendar } from './calendar';
import { applyOverride, buildState, DEFAULT_RULES, type MockSource, type MockState, type MockTemplate } from './fixtures';

type Res = { status: number; body: unknown };
type Handler = (p: Record<string, string>, body: any, q: URLSearchParams) => Res | Promise<Res>;

const RESTORE_MS = 24 * 3600_000;
const PENDING_MS = 4000;

const ok = (body: unknown, status = 200): Res => ({ status, body });
const err = (status: number, code: T.ErrorCode, extra: { field?: string; params?: Record<string, string | number> } = {}): Res =>
  ({ status, body: { error: { code, ...extra } } });

export function createMockServer(scenario: string) {
  const s: MockState = buildState(scenario);
  const latency = scenario === 'slow' ? [1800, 2600] : [120, 320];
  if (scenario === 'noappearance') s.appearance = null;
  const routes: Array<{ method: string; parts: string[]; h: Handler }> = [];
  const on = (method: string, pattern: string, h: Handler) => routes.push({ method, parts: pattern.split('/').filter(Boolean), h });
  const now = () => s.now();
  /** Clears a pending marker after a few seconds, like a job finishing. */
  const settle = (obj: { pending: T.Pending | null }, after = PENDING_MS, then?: () => void) => {
    setTimeout(() => { obj.pending = null; then?.(); }, after);
  };
  // Pending markers already in the fixtures settle too.
  for (const src of s.sources) if (src.pending) settle(src, 9000);

  // ---- Status, activity, needs you ----
  on('GET', '/me', () => ok(s.me));
  on('GET', '/status', () => ok({
    connections: s.connections,
    errors: s.errors,
    needs_you: s.needsYou,
    queue_depth: s.queue.filter((j) => j.status === 'queued').length,
    next_run_at: s.queue.filter((j) => j.status === 'queued').map((j) => j.due_at).sort((a, b) => a - b)[0] ?? null,
    pending: check.pending,
  } satisfies T.Status));
  // Like the backend: 202 with the check's pending; a press within 30 s answers the current pending and queues nothing.
  const check: { pending: T.Pending | null; at: number } = { pending: null, at: -Infinity };
  on('POST', '/check', () => {
    if (now() - check.at < 30_000) return ok({ pending: check.pending }, 202);
    check.at = now();
    check.pending = { kind: 'check', since: now() };
    settle(check, PENDING_MS, () => { for (const c of s.connections) if (c.connected) c.last_checked_at = now(); });
    return ok({ pending: check.pending }, 202);
  });
  // The app calls /log (blockers drop URLs ending in /activity); the backend answers both.
  on('GET', '/log', (_p, _b, q) => {
    const raw = q.get('cursor');
    const cursor = raw === null ? null : Number(raw);
    if (cursor !== null && !Number.isInteger(cursor)) return err(400, 'invalid', { field: 'cursor' });
    const rows = s.activity.filter((e) => cursor === null || e.id < cursor);
    const entries = rows.slice(0, 50);
    return ok({ entries, next_cursor: rows.length > 50 ? entries[entries.length - 1]!.id : null } satisfies T.ActivityPage);
  });
  on('POST', '/needs-you/:id/:action', ({ id, action }) => {
    const item = s.needsYou.find((n) => n.id === id);
    if (!item) return err(404, 'not_found');
    const resolve = () => { s.needsYou = s.needsYou.filter((n) => n !== item); };
    switch (action) {
      case 'dismiss': resolve(); return ok({ ok: true });
      case 'retry':
        if (item.kind !== 'job_failed') return err(400, 'invalid', { field: 'action' });
        resolve();
        s.errors = Math.max(0, s.errors - 1);
        s.queue = s.queue.map((j) => (j.id === Number(item.params.job_id) ? { ...j, status: 'queued', attempts: 0, due_at: now() } : j));
        return ok({ ok: true });
      case 'reconnect':
        if (item.kind !== 'connection_broken') return err(400, 'invalid', { field: 'action' });
        return ok({ url: 'https://accounts.google.com/o/oauth2/v2/auth?mock=1' });
      case 'convert-anyway':
        if (item.kind !== 'maybe_has_guests') return err(404, 'not_found');
        resolve();
        s.activity.unshift({ id: (s.activity[0]?.id ?? 0) + 1, at: now(), kind: 'maybe_converted', counts: { events: 1 }, refs: [String(item.params.event_id)], params: { source_id: String(item.params.source_id), event_start: String(item.params.event_start) } });
        return ok({ ok: true });
      default: return err(400, 'invalid', { field: 'action' });
    }
  });

  // ---- Sources ----
  const live = () => s.sources.filter((x) => x.deleted_at === null);
  const tpl = (id: string | null) => s.templates.find((x) => x.id === id && x.deleted_at === null) ?? null;
  const effective = (src: MockSource): T.EffectiveRules => {
    const t = src.template_id ? s.templates.find((x) => x.id === src.template_id) ?? null : null;
    const out = {} as Record<T.RuleField, T.Effective<unknown>>;
    for (const f of Object.keys(DEFAULT_RULES) as T.RuleField[]) {
      if (src.overrides[f] !== undefined) out[f] = { value: src.overrides[f], from: 'source' };
      else if (t) out[f] = { value: t.rules[f], from: `template:${t.id}` };
      else out[f] = { value: DEFAULT_RULES[f], from: 'default' };
    }
    return out as T.EffectiveRules;
  };
  const view = (src: MockSource, detail: boolean): T.Source | T.SourceDetail => {
    const rules = effective(src);
    const summary = Object.fromEntries(Object.entries(rules).map(([k, v]) => [k, v.value])) as unknown as T.Rules;
    const base: T.Source = {
      id: src.id, kind: src.kind, name: src.name, enabled: src.enabled, auto_added: src.auto_added, seen_at: src.seen_at,
      template_id: src.template_id, summary, upcoming_count: src.upcoming_count, health: src.health, pending: src.pending, created_at: src.created_at,
    };
    return detail ? { ...base, rules, overrides: src.overrides } : base;
  };
  const resync = (src: MockSource) => { src.pending = { kind: 'apply_rules', since: now() }; settle(src); };

  on('GET', '/sources', () => ok({ sources: live().map((x) => view(x, false)) }));
  on('POST', '/sources', (_p, b) => {
    if (!b) return err(400, 'invalid', { field: 'body' });
    if (b.template_id !== undefined && !tpl(b.template_id)) return err(400, 'invalid', { field: 'template_id' });
    const make = (kind: T.SourceKind, ref: string, name: string | null): Res => {
      const dup = live().find((x) => x.ref === ref);
      if (dup) return err(409, 'conflict', { params: { source_id: dup.id } });
      const src: MockSource = {
        id: `src_${Math.random().toString(36).slice(2, 10)}`, kind, name, enabled: true, auto_added: false, seen_at: null,
        template_id: b.template_id ?? 'tpl_default', overrides: {}, upcoming_count: 0,
        health: { status: 'ok', since: now(), code: null, params: {} }, pending: { kind: 'backfill', since: now() },
        created_at: now(), deleted_at: null, ref,
      };
      s.sources.push(src);
      s.events[src.id] = [];
      settle(src, 6000, () => { src.upcoming_count = 4; });
      s.activity.unshift({ id: (s.activity[0]?.id ?? 0) + 1, at: now(), kind: 'source_added', counts: {}, refs: [src.id], params: { auto: false, kind, source_id: src.id } });
      return ok(view(src, true), 201);
    };
    if (b.kind === 'calendar') {
      const cal = s.senderCalendars.find((c) => c.calendar_id === b.calendar_id);
      // Sources: like the backend, any listed calendar but the relay one (Optional included).
      if (typeof b.calendar_id !== 'string' || !cal) return err(400, 'invalid', { field: 'calendar_id' });
      return make('calendar', cal.calendar_id, cal.name);
    }
    if (b.kind === 'ical') {
      if (typeof b.url !== 'string' || !/^(https?|webcal):\/\/\S+$/i.test(b.url.trim())) return err(400, 'invalid', { field: 'url' });
      if (b.name !== undefined && b.name !== null && (typeof b.name !== 'string' || b.name.trim().length > 100)) return err(400, 'invalid', { field: 'name' });
      return make('ical', b.url.trim().replace(/^webcal:/i, 'https:'), (b.name ?? '').trim() || null);
    }
    if (b.kind === 'maybe') {
      const existing = live().find((x) => x.kind === 'maybe');
      if (existing) return err(409, 'conflict', { params: { source_id: existing.id } });
      return ok({ pending: { kind: 'create', since: now() } }, 202);
    }
    return err(400, 'invalid', { field: 'kind' });
  });
  on('GET', '/sources/:id', ({ id }) => {
    const src = live().find((x) => x.id === id);
    return src ? ok(view(src, true)) : err(404, 'not_found');
  });
  on('PATCH', '/sources/:id', ({ id }, b) => {
    const src = live().find((x) => x.id === id);
    if (!src) return err(404, 'not_found');
    if (!b || typeof b !== 'object') return err(400, 'invalid', { field: 'body' });
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return err(400, 'invalid', { field: 'enabled' });
    if (b.template_id !== undefined && !tpl(b.template_id)) return err(400, 'invalid', { field: 'template_id' });
    if (b.seen !== undefined && b.seen !== true) return err(400, 'invalid', { field: 'seen' });
    if (b.overrides !== undefined) {
      if (!b.overrides || typeof b.overrides !== 'object') return err(400, 'invalid', { field: 'overrides' });
      for (const [k, v] of Object.entries(b.overrides)) {
        if (!(k in DEFAULT_RULES)) return err(400, 'invalid', { field: `overrides.${k}` });
        if (k === 'horizon_days' && v !== null && (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 90)) return err(400, 'invalid', { field: `overrides.${k}` });
      }
    }
    let changed = false;
    if (b.enabled !== undefined && b.enabled !== src.enabled) { src.enabled = b.enabled; changed = true; }
    if (b.template_id !== undefined) { src.template_id = b.template_id; changed = true; }
    if (b.overrides !== undefined) {
      for (const [k, v] of Object.entries(b.overrides)) {
        if (v === null) delete (src.overrides as Record<string, unknown>)[k];
        else (src.overrides as Record<string, unknown>)[k] = v;
      }
      changed = true;
    }
    if (b.seen === true && src.seen_at === null) src.seen_at = now();
    if (b.name !== undefined) src.name = b.name === null ? null : String(b.name).trim() || null;
    if (changed) resync(src);
    return ok(view(src, true));
  });
  on('DELETE', '/sources/:id', ({ id }) => {
    const src = live().find((x) => x.id === id);
    if (!src) return err(404, 'not_found');
    src.deleted_at = now();
    return ok({ ok: true, restore_until: now() + RESTORE_MS } satisfies T.Deleted);
  });
  on('POST', '/sources/:id/restore', ({ id }) => {
    const src = s.sources.find((x) => x.id === id);
    if (!src || src.deleted_at === null || src.deleted_at < now() - RESTORE_MS) return err(404, 'not_found');
    if (live().some((x) => x.ref === src.ref)) return err(409, 'conflict', { params: { reason: 'readded' } });
    src.deleted_at = null;
    return ok(view(src, true));
  });
  const FILTERS = ['all', 'invited', 'going', 'maybe', 'declined', 'filtered', 'waiting', 'withdrawn_duplicate'];
  on('GET', '/sources/:id/events', ({ id }, _b, q) => {
    const src = live().find((x) => x.id === id);
    if (!src) return err(404, 'not_found');
    const state = q.get('state') ?? 'all';
    if (!FILTERS.includes(state)) return err(400, 'invalid', { field: 'state' });
    const events = (s.events[src.id] ?? []).filter((e) => state === 'all' || e.state === state);
    return ok({ as_of: now() - 9 * 60_000, answers_as_of: now() - 4 * 60_000, pending: src.pending, events } satisfies T.SourceEvents);
  });
  on('POST', '/sources/:id/events/:eid/:action', ({ id, eid, action }) => {
    const src = live().find((x) => x.id === id);
    if (!src) return err(404, 'not_found');
    const e = (s.events[src.id] ?? []).find((x) => x.id === eid);
    if (!e) return err(404, 'not_found');
    if (action === 'invite-anyway') {
      if (e.state !== 'filtered' && e.state !== 'withdrawn_duplicate') return ok({ ok: true, state: e.state === 'waiting' ? 'waiting' : 'invited' });
      resync(src);
      setTimeout(() => { e.state = 'invited'; e.reason = null; e.actions = []; }, PENDING_MS);
      return ok({ ok: true, pending: { kind: 'apply_rules', since: now() } }, 202);
    }
    if (action === 'undo-decline') {
      if (e.state !== 'declined') return err(400, 'invalid', { field: 'action', params: { reason: 'not_declined' } });
      setTimeout(() => { e.state = 'invited'; e.actions = []; }, PENDING_MS);
      return ok({ ok: true, pending: { kind: 'answer', since: now() } }, 202);
    }
    return err(400, 'invalid', { field: 'action' });
  });
  on('GET', '/sender/calendars', () => ok({
    calendars: s.senderCalendars.map((c) => ({ ...c, source_id: live().find((x) => x.ref === c.calendar_id)?.id ?? null })),
    pending: null,
  } satisfies T.SenderCalendars));
  on('POST', '/regular-events', (_p, b) => {
    if (!b) return err(400, 'invalid', { field: 'body' });
    if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 200) return err(400, 'invalid', { field: 'title' });
    if (typeof b.first_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.first_date)) return err(400, 'invalid', { field: 'first_date' });
    if (typeof b.start_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.start_time)) return err(400, 'invalid', { field: 'start_time' });
    if (!Number.isInteger(b.duration_minutes) || b.duration_minutes < 5 || b.duration_minutes > 1440) return err(400, 'invalid', { field: 'duration_minutes' });
    const kind = b.repeat?.kind;
    if (!['weekly', 'every_n_weeks', 'monthly_nth_weekday'].includes(kind)) return err(400, 'invalid', { field: b.repeat ? 'repeat.kind' : 'repeat' });
    if (kind === 'every_n_weeks' && (!Number.isInteger(b.repeat.n) || b.repeat.n < 2 || b.repeat.n > 12)) return err(400, 'invalid', { field: 'repeat.n' });
    if (b.end_date != null && (typeof b.end_date !== 'string' || b.end_date < b.first_date)) return err(400, 'invalid', { field: 'end_date' });
    const rrule = kind === 'weekly' ? 'RRULE:FREQ=WEEKLY' : kind === 'every_n_weeks' ? `RRULE:FREQ=WEEKLY;INTERVAL=${b.repeat.n}` : 'RRULE:FREQ=MONTHLY;BYDAY=1MO';
    return ok({ id: `reg_${Math.random().toString(36).slice(2, 8)}`, rrule, pending: { kind: 'create', since: now() } } satisfies T.RegularEventCreated, 202);
  });

  // ---- Templates ----
  const tview = (t: MockTemplate): T.Template => ({
    id: t.id, name: t.name, rules: t.rules, is_default: t.is_default,
    used_by: live().filter((x) => x.template_id === t.id).length, deleted_at: t.deleted_at,
  });
  const validName = (v: unknown) => (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= 60 ? v.trim() : null);
  on('GET', '/templates', () => ok({
    templates: s.templates.filter((t) => t.deleted_at === null).sort((a, b) => a.created_at - b.created_at).map(tview),
    default_id: s.templates.find((t) => t.is_default)!.id,
  } satisfies T.Templates));
  on('POST', '/templates', (_p, b) => {
    const name = validName(b?.name);
    if (!name) return err(400, 'invalid', { field: 'name' });
    const t: MockTemplate = { id: `tpl_${Math.random().toString(36).slice(2, 8)}`, name, rules: { ...DEFAULT_RULES, ...(b.rules ?? {}) }, is_default: false, deleted_at: null, created_at: now() };
    if (b.is_default === true) { for (const x of s.templates) x.is_default = false; t.is_default = true; }
    s.templates.push(t);
    return ok(tview(t), 201);
  });
  on('GET', '/templates/:id', ({ id }) => { const t = tpl(id!); return t ? ok(tview(t)) : err(404, 'not_found'); });
  on('PATCH', '/templates/:id', ({ id }, b) => {
    const t = tpl(id!);
    if (!t) return err(404, 'not_found');
    if (!b) return err(400, 'invalid', { field: 'body' });
    if (b.name !== undefined) { const n = validName(b.name); if (!n) return err(400, 'invalid', { field: 'name' }); t.name = n; }
    if (b.rules !== undefined) {
      t.rules = { ...t.rules, ...b.rules };
      for (const src of live().filter((x) => x.template_id === t.id)) resync(src);
    }
    if (b.is_default !== undefined) {
      if (b.is_default !== true) return err(400, 'invalid', { field: 'is_default' });
      for (const x of s.templates) x.is_default = x === t;
    }
    return ok(tview(t));
  });
  on('DELETE', '/templates/:id', ({ id }) => {
    const t = tpl(id!);
    if (!t) return err(404, 'not_found');
    const count = live().filter((x) => x.template_id === t.id).length;
    if (count > 0) return err(409, 'conflict', { params: { count } });
    if (t.is_default) return err(409, 'conflict', { params: { count: 0, reason: 'is_default' } });
    t.deleted_at = now();
    return ok({ ok: true, restore_until: now() + RESTORE_MS } satisfies T.Deleted);
  });
  on('POST', '/templates/:id/restore', ({ id }) => {
    const t = s.templates.find((x) => x.id === id && x.deleted_at !== null && x.deleted_at > now() - RESTORE_MS);
    if (!t) return err(404, 'not_found');
    t.deleted_at = null;
    return ok(tview(t));
  });

  // ---- Travel ----
  on('GET', '/travel', () => ok(s.travel));
  on('PATCH', '/travel', (_p, b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return err(400, 'invalid', { field: 'body' });
    const ints: Array<[keyof T.TravelPatch, number, number]> = [
      ['buffer_minutes', 0, 180], ['return_home_window_minutes', 0, 720], ['min_home_minutes', 0, 720],
      ['same_place_radius_m', 0, 5000], ['min_trip_minutes', 0, 180],
    ];
    for (const [f, min, max] of ints) {
      if (b[f] !== undefined && (!Number.isInteger(b[f]) || b[f] < min || b[f] > max)) return err(400, 'invalid', { field: f });
    }
    if (b.home_worth_ratio !== undefined && (typeof b.home_worth_ratio !== 'number' || b.home_worth_ratio < 0 || b.home_worth_ratio > 20)) return err(400, 'invalid', { field: 'home_worth_ratio' });
    // Travel: trips (backend travel/feature.ts travelPatch)
    for (const [f, max] of [['trip_arrival_hours', 168], ['trip_pair_days', 60]] as const) {
      if (b[f] !== undefined && (!Number.isInteger(b[f]) || b[f] < 0 || b[f] > max)) return err(400, 'invalid', { field: f });
    }
    if (b.trip_buffers !== undefined) {
      const v = b.trip_buffers;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err(400, 'invalid', { field: 'trip_buffers' });
      for (const [k, m] of Object.entries(v)) {
        if (!(k in s.travel.trip_buffers) || !Number.isInteger(m) || (m as number) < 0 || (m as number) > 600) return err(400, 'invalid', { field: 'trip_buffers' });
      }
    }
    if (b.trip_buffer_block !== undefined && typeof b.trip_buffer_block !== 'boolean') return err(400, 'invalid', { field: 'trip_buffer_block' });
    // Travel modes (backend travel settings)
    if (b.travel_mode !== undefined && !['transit', 'drive', 'bicycle', 'walk', 'fastest'].includes(b.travel_mode)) return err(400, 'invalid', { field: 'travel_mode' });
    if (b.walk_slack_minutes !== undefined && (!Number.isInteger(b.walk_slack_minutes) || b.walk_slack_minutes < 0 || b.walk_slack_minutes > 60)) return err(400, 'invalid', { field: 'walk_slack_minutes' });
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') return err(400, 'invalid', { field: 'enabled' });
    if (b.home_address !== undefined && b.home_address !== null && (typeof b.home_address !== 'string' || !b.home_address.trim() || b.home_address.length > 300)) return err(400, 'invalid', { field: 'home_address' });
    if (b.maybe_mode !== undefined && !['off', 'same_as_yes', 'marked'].includes(b.maybe_mode)) return err(400, 'invalid', { field: 'maybe_mode' });
    if (b.maybe_calendar !== undefined && !['same', 'separate'].includes(b.maybe_calendar)) return err(400, 'invalid', { field: 'maybe_calendar' });
    if (b.calendars !== undefined && (!Array.isArray(b.calendars) || b.calendars.length < 1 || b.calendars.length > 8)) return err(400, 'invalid', { field: 'calendars' });
    // Travel: work (backend travel/work.ts, feature.ts travelPatch)
    if (b.work_calendars !== undefined && (!Array.isArray(b.work_calendars) || b.work_calendars.length > 8 || !b.work_calendars.every((x: unknown) => typeof x === 'string' && x))) return err(400, 'invalid', { field: 'work_calendars' });
    if (new Set<string>([...(b.calendars ?? s.travel.calendars), ...(b.work_calendars ?? s.travel.work_calendars)]).size > 8) {
      return err(400, 'invalid', { field: b.work_calendars !== undefined ? 'work_calendars' : 'calendars' });
    }
    if (b.work_address !== undefined && b.work_address !== null && (typeof b.work_address !== 'string' || b.work_address.length > 300)) return err(400, 'invalid', { field: 'work_address' });
    if (b.work_keywords !== undefined) {
      const v = b.work_keywords;
      if (!Array.isArray(v) || !v.every((x: unknown) => typeof x === 'string' && x.trim().length <= 40)) return err(400, 'invalid', { field: 'work_keywords' });
      // Trimmed, empty ones dropped, the first of duplicates in any case kept.
      const seen = new Set<string>();
      const clean = (v as string[]).map((w) => w.trim()).filter((w) => {
        const k = w.replace(/\u{FE0F}/gu, '').toLowerCase();
        if (!w || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      if (clean.length > 20) return err(400, 'invalid', { field: 'work_keywords' });
      b.work_keywords = clean;
    }
    if (b.stay_gap_minutes !== undefined && (!Number.isInteger(b.stay_gap_minutes) || b.stay_gap_minutes < 0 || b.stay_gap_minutes > 480)) return err(400, 'invalid', { field: 'stay_gap_minutes' });
    for (const f of ['colour', 'maybe_colour'] as const) {
      if (b[f] !== undefined && b[f] !== null && !/^#[0-9a-f]{6}$/i.test(b[f])) return err(400, 'invalid', { field: f });
    }
    const t = s.travel;
    for (const k of ['enabled', 'buffer_minutes', 'maybe_mode', 'maybe_calendar', 'return_home_window_minutes', 'min_home_minutes', 'home_worth_ratio', 'same_place_radius_m', 'min_trip_minutes', 'timezone', 'trip_buffer_block', 'trip_arrival_hours', 'trip_pair_days', 'travel_mode', 'walk_slack_minutes', 'work_keywords', 'stay_gap_minutes'] as const) {
      if (b[k] !== undefined) (t as unknown as Record<string, unknown>)[k] = b[k];
    }
    if (b.trip_buffers !== undefined) t.trip_buffers = { ...t.trip_buffers, ...b.trip_buffers };
    if (b.home_address !== undefined) t.home_address = b.home_address === null ? null : b.home_address.trim();
    if (b.calendars !== undefined) t.calendars = [...new Set<string>(b.calendars)];
    if (b.work_calendars !== undefined) t.work_calendars = [...new Set<string>(b.work_calendars)];
    if (b.work_address !== undefined) t.work_address = typeof b.work_address === 'string' && b.work_address.trim() ? b.work_address.trim() : null;
    for (const f of ['colour', 'maybe_colour'] as const) {
      if (b[f] === undefined) continue;
      t[f] = { value: b[f] === null ? null : b[f].toLowerCase(), status: b[f] === null ? null : 'pending' };
      if (b[f] !== null) setTimeout(() => { t[f] = { ...t[f], status: 'applied' }; }, PENDING_MS);
    }
    t.problems = t.home_address ? [] : ['home_missing'];
    t.pending = { kind: 'replan', since: now() };
    settle(t);
    return ok(t);
  });
  // Travel: the upcoming list and per-event overrides. The override is stored at once; the
  // blocks change when the replan (the travel object's pending) settles, as on the backend.
  on('GET', '/travel/upcoming', () => ok({
    events: s.upcoming.filter((e) => Date.parse(e.end) > now()).map(({ auto: _a, full: _f, ...e }) => {
      // One fixed mode times every leg; the fixtures' mix of modes is what Fastest picked.
      const fixed = s.travel.travel_mode === 'fastest' ? null : s.travel.travel_mode;
      if (!fixed) return e;
      const modes = { outbound: e.modes.outbound && fixed, return: e.modes.return && fixed };
      return { ...e, modes, mode: modes.outbound ?? modes.return };
    }),
    last_run_at: s.travel.last_run_at,
    pending: s.travel.pending,
  } satisfies T.Upcoming));
  on('PUT', '/travel/upcoming/:key/override', ({ key }, b) => {
    const i = s.upcoming.findIndex((e) => e.key === key);
    if (i < 0) return err(404, 'not_found');
    if (!b || typeof b !== 'object' || !['auto', 'one_way', 'skip'].includes(b.mode)) return err(400, 'invalid', { field: 'mode' });
    const mode = b.mode as T.OverrideMode;
    s.upcoming[i] = { ...s.upcoming[i]!, override: mode };
    s.travel.pending = { kind: 'replan', since: now() };
    settle(s.travel, PENDING_MS, () => {
      const j = s.upcoming.findIndex((e) => e.key === key);
      if (j >= 0) s.upcoming[j] = applyOverride(s.upcoming[j]!, s.upcoming[j]!.override);
      s.travel.last_run_at = now();
    });
    return ok({ key: key!, override: mode, pending: s.travel.pending } satisfies T.OverrideResult);
  });
  const livePeriods = () => s.periods.filter((p) => p.deleted_at === null);
  const checkPeriod = (b: any, base: T.Period | null): T.PeriodInput | Res => {
    const pick = (k: string) => (b[k] !== undefined ? b[k] : (base as any)?.[k]);
    const kind = pick('kind');
    if (kind !== 'trip' && kind !== 'pause') return err(400, 'invalid', { field: 'kind' });
    const start = pick('start_date'), end = pick('end_date');
    if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return err(400, 'invalid', { field: 'start_date' });
    if (typeof end !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return err(400, 'invalid', { field: 'end_date' });
    const address = pick('address') ?? null;
    if (kind === 'trip' && (typeof address !== 'string' || !address.trim())) return err(400, 'invalid', { field: 'address' });
    if (kind === 'pause' && address !== null) return err(400, 'invalid', { field: 'address' });
    return { kind, start_date: start, end_date: end, start_time: pick('start_time') ?? null, end_time: pick('end_time') ?? null, address: address?.trim() ?? null, label: pick('label')?.trim() || null };
  };
  const isRes = (v: unknown): v is Res => !!v && typeof v === 'object' && 'status' in v && 'body' in v;
  on('GET', '/periods', () => ok({ periods: livePeriods().sort((a, b) => a.start_date.localeCompare(b.start_date)) }));
  on('POST', '/periods', (_p, b) => {
    if (!b) return err(400, 'invalid', { field: 'body' });
    const p = checkPeriod(b, null);
    if (isRes(p)) return p;
    const row: T.Period = { id: `per_${Math.random().toString(36).slice(2, 10)}`, ...p, deleted_at: null };
    s.periods.push(row);
    return ok(row, 201);
  });
  on('PATCH', '/periods/:id', ({ id }, b) => {
    const row = livePeriods().find((p) => p.id === id);
    if (!row) return err(404, 'not_found');
    if (!b) return err(400, 'invalid', { field: 'body' });
    if (b.kind !== undefined && b.kind !== row.kind) return err(400, 'invalid', { field: 'kind' });
    const p = checkPeriod(b, row);
    if (isRes(p)) return p;
    Object.assign(row, p);
    return ok(row);
  });
  on('DELETE', '/periods/:id', ({ id }) => {
    const row = livePeriods().find((p) => p.id === id);
    if (!row) return err(404, 'not_found');
    row.deleted_at = now();
    return ok({ ok: true, id: row.id });
  });
  on('POST', '/periods/:id/restore', ({ id }) => {
    const row = s.periods.find((p) => p.id === id && p.deleted_at !== null && p.deleted_at > now() - RESTORE_MS);
    if (!row) return err(404, 'not_found');
    row.deleted_at = null;
    return ok(row);
  });
  let calendarsAsOf: number | null = null;
  on('GET', '/connections/main/calendars', () => {
    if (calendarsAsOf === null) {
      // First call: nothing cached yet; the list arrives a moment later.
      setTimeout(() => { calendarsAsOf = now(); }, 2500);
      calendarsAsOf = -1;
    }
    if (calendarsAsOf === -1) return ok({ calendars: [], as_of: null, pending: { kind: 'refresh', since: now() } } satisfies T.MainCalendars);
    return ok({ calendars: s.mainCalendars, as_of: calendarsAsOf, pending: null } satisfies T.MainCalendars);
  });

  // ---- Connections and settings ----
  on('GET', '/connections', () => ok({
    connections: s.connections.map(({ last_checked_at: _x, ...c }) => c),
    invitations_land: s.config.landing_calendar,
  } satisfies T.Connections));
  on('POST', '/connections/:role/reconnect', ({ role }) => {
    if (role !== 'main' && role !== 'sender') return err(400, 'invalid', { field: 'role' });
    const c = s.connections.find((x) => x.role === role)!;
    if (c.connected) c.pending = { kind: 'reconnect', since: now() };
    return ok({ url: `https://accounts.google.com/o/oauth2/v2/auth?mock=${role}` });
  });
  on('GET', '/invitations/config', () => ok(s.config));
  on('PATCH', '/invitations/config', (_p, b) => {
    if (!b) return err(400, 'invalid', { field: 'body' });
    for (const k of ['relay_calendar', 'landing_calendar'] as const) {
      if (b[k] !== undefined && (typeof b[k] !== 'string' || !b[k].trim())) return err(400, 'invalid', { field: k });
    }
    if (b.invite_address !== undefined && b.invite_address !== null && !/^[^\s@]+@[^\s@]+$/.test(String(b.invite_address))) return err(400, 'invalid', { field: 'invite_address' });
    if (b.pace_per_hour !== undefined && (!Number.isInteger(b.pace_per_hour) || b.pace_per_hour < 1 || b.pace_per_hour > 200)) return err(400, 'invalid', { field: 'pace_per_hour' });
    for (const k of ['relay_calendar', 'landing_calendar', 'invite_address', 'timezone', 'pace_per_hour'] as const) {
      if (b[k] !== undefined) (s.config as unknown as Record<string, unknown>)[k] = b[k];
    }
    return ok(s.config);
  });
  const nview = (): T.NotificationSettings => ({ ...s.notifications, timezone: s.travel.timezone, kinds_available: ['leave_time_changed', 'going_changed', 'needs_you', 'health'] });
  on('GET', '/notifications', () => ok(nview()));
  on('PATCH', '/notifications', (_p, b) => {
    if (!b) return err(400, 'invalid', { field: 'body' });
    if (b.kinds !== undefined) {
      for (const [k, v] of Object.entries(b.kinds)) {
        if (!(k in s.notifications.kinds) || typeof v !== 'boolean') return err(400, 'invalid', { field: `kinds.${k}` });
        (s.notifications.kinds as Record<string, boolean>)[k] = v;
      }
    }
    if (b.leave_threshold_minutes !== undefined) {
      if (!Number.isInteger(b.leave_threshold_minutes) || b.leave_threshold_minutes < 1 || b.leave_threshold_minutes > 240) return err(400, 'invalid', { field: 'leave_threshold_minutes' });
      s.notifications.leave_threshold_minutes = b.leave_threshold_minutes;
    }
    if (b.quiet_hours !== undefined) {
      const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (b.quiet_hours !== null && !hhmm.test(b.quiet_hours?.from)) return err(400, 'invalid', { field: 'quiet_hours.from' });
      if (b.quiet_hours !== null && !hhmm.test(b.quiet_hours?.to)) return err(400, 'invalid', { field: 'quiet_hours.to' });
      s.notifications.quiet_hours = b.quiet_hours;
    }
    return ok(nview());
  });
  on('GET', '/push/vapid-key', () => ok({ key: 'BMockVapidKeyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }));
  on('POST', '/push/subscriptions', (_p, b) => {
    if (!b || typeof b.endpoint !== 'string') return err(400, 'invalid', { field: 'endpoint' });
    const existed = s.pushSubs.includes(b.endpoint);
    if (!existed) s.pushSubs.push(b.endpoint);
    s.pushSubs = s.pushSubs.slice(-10);
    return ok({ id: `push_${s.pushSubs.indexOf(b.endpoint)}` }, existed ? 200 : 201);
  });
  on('DELETE', '/push/subscriptions', (_p, b) => {
    if (!b || typeof b.endpoint !== 'string') return err(400, 'invalid', { field: 'endpoint' });
    if (!s.pushSubs.includes(b.endpoint)) return err(404, 'not_found');
    s.pushSubs = s.pushSubs.filter((e) => e !== b.endpoint);
    return ok({ ok: true });
  });
  on('POST', '/push/test', (_p, b) => {
    if (s.pushSubs.length === 0) return err(404, 'not_found', { params: { reason: 'no_subscription' } });
    // Settings: a given endpoint must be registered; one containing "mock-gone" has expired (410, removed).
    if (typeof b?.endpoint === 'string') {
      if (!s.pushSubs.includes(b.endpoint)) return err(404, 'not_found', { params: { reason: 'no_subscription' } });
      if (b.endpoint.includes('mock-gone')) {
        s.pushSubs = s.pushSubs.filter((e) => e !== b.endpoint);
        return ok({ status: 'gone', push_service_status: 410, detail_code: 'subscription_expired' } satisfies T.PushTestResult);
      }
    }
    return ok({ status: 'delivered', push_service_status: 201, detail_code: null } satisfies T.PushTestResult);
  });
  on('GET', '/sessions', () => ok({ sessions: s.sessions, current_id: s.me.session_id } satisfies T.Sessions));
  on('DELETE', '/sessions/:id', ({ id }) => {
    const before = s.sessions.length;
    s.sessions = s.sessions.filter((x) => x.id !== id);
    return s.sessions.length < before ? ok({ ok: true }) : err(404, 'not_found');
  });
  on('POST', '/sessions/revoke-all', () => {
    const revoked = s.sessions.filter((x) => x.id !== s.me.session_id).length;
    s.sessions = s.sessions.filter((x) => x.id === s.me.session_id);
    return ok({ revoked });
  });
  on('GET', '/system', () => ok({
    queue: s.queue, runs: s.runs, api_usage: s.apiUsage,
    calendars: [
      { calendar_key: 'main:primary', role: 'main', mode: 'sync', last_checked_at: s.connections[0]!.last_checked_at, last_changed_at: now() - 3 * 3600_000, last_error_code: null },
      { calendar_key: 'sender:luma', role: 'sender', mode: 'sync', last_checked_at: s.connections[1]!.last_checked_at, last_changed_at: now() - 26 * 3600_000, last_error_code: null },
    ],
  } satisfies T.SystemInfo));
  mockCalendar(on as Parameters<typeof mockCalendar>[0], now);
  const THEMES = ['nova', 'geisha-girl', 'pink-surprise', 'sunset-buff', 'citrus-cocktail', 'greenheart-orange', 'snow-princess-slate'];
  on('GET', '/appearance', () => (s.appearance ? ok(s.appearance) : err(404, 'not_found')));
  on('PATCH', '/appearance', (_p, b) => {
    if (!s.appearance) return err(404, 'not_found');
    if (!b || typeof b !== 'object') return err(400, 'invalid', { field: 'body' });
    if (b.theme !== undefined && !THEMES.includes(b.theme)) return err(400, 'invalid', { field: 'theme' });
    if (b.mode !== undefined && !['auto', 'light', 'dark'].includes(b.mode)) return err(400, 'invalid', { field: 'mode' });
    s.appearance = { theme: b.theme ?? s.appearance.theme, mode: b.mode ?? s.appearance.mode };
    return ok(s.appearance);
  });

  return async (method: string, fullPath: string, body: unknown): Promise<Res> => {
    const [path, query = ''] = fullPath.split('?') as [string, string?];
    await new Promise((r) => setTimeout(r, latency[0]! + Math.random() * (latency[1]! - latency[0]!)));
    if (scenario === 'error') return err(500, 'internal_error');
    if (scenario === 'signedout') return err(401, 'unauthorized');
    const segs = path.split('/').filter(Boolean);
    let pathMatched = false;
    for (const r of routes) {
      if (r.parts.length !== segs.length) continue;
      const params: Record<string, string> = {};
      const hit = r.parts.every((p, i) => (p.startsWith(':') ? ((params[p.slice(1)] = decodeURIComponent(segs[i]!)), true) : p === segs[i]));
      if (!hit) continue;
      if (r.method !== method) { pathMatched = true; continue; }
      const res = await r.h(params, body === undefined ? undefined : structuredClone(body), new URLSearchParams(query));
      // Hand out copies, as a real response would be.
      return { status: res.status, body: res.body === undefined ? null : structuredClone(res.body) };
    }
    return pathMatched ? err(405, 'method_not_allowed') : err(404, 'not_found');
  };
}
