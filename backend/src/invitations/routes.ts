import { apiError, json, readBody } from '../api/http';
import type { Router } from '../api/router';
import type { ApiContext, ApiServices } from '../api/routes';
import { randomToken } from '../crypto/random';
import { open, sealJson } from '../crypto/seal';
import { restore, softDelete, RESTORE_WINDOW_MS } from '../brain/trash';
import { normalizeIcalUrl } from './ical';
import { instanceLink } from './relay';
import { applyOverrides, plainRules, validateRules, type Rules } from './rules';
import { isRelayCalendar, type RegularEventRequest } from './scan';
import {
  createSource, createTemplate, defaultTemplateId, getConfig, getSource, getTemplateRow, liveSources, openCache,
  refHash, sctx, setConfig, setPending, sourceName, sourceOverrides, sourceRules, templateView, updateTemplate,
  type InvitationsConfig, type ItemRow, type SourceRow, type Store,
} from './store';
import { JOBS, SOURCE_STALE_MS as STALE_MS } from './sync';
import { DAY_MS, isValidTimeZone } from './time';
import { seal } from '../crypto/seal';

/**
 * Routes for sources, templates, sender calendars, source events and regular events
 * (UI-SPEC 6). They only read and write tables and enqueue jobs; the alarm talks to Google.
 */
const st = (s: ApiServices): Store => ({ sql: s.sql, keys: s.keys, now: s.now });

export function invitationRoutes(r: Router<ApiContext>): void {
  // Replaces the core route (feature routes win): `invitations_land` is the configured landing calendar.
  r.on('GET', '/api/v1/connections', async (_req, _p, { s }) => json({
    connections: await s.connections.views(),
    invitations_land: (await getConfig(st(s))).landing_calendar,
  }));

  // ---- Sources ----
  r.on('GET', '/api/v1/sources', async (_req, _p, { s }) => {
    const out = [];
    for (const row of liveSources(st(s))) out.push(await sourceView(s, row, false));
    return json({ sources: out });
  });

  r.on('POST', '/api/v1/sources', async (req, _p, { s }) => {
    const body = await readBody<Record<string, unknown>>(req);
    if (!body) return apiError('invalid', 400, { field: 'body' });
    const store = st(s);
    let templateId: string | undefined;
    if (body.template_id !== undefined) {
      if (typeof body.template_id !== 'string' || !getTemplateRow(store, body.template_id)) return apiError('invalid', 400, { field: 'template_id' });
      templateId = body.template_id;
    }
    if (body.kind === 'calendar') {
      if (typeof body.calendar_id !== 'string') return apiError('invalid', 400, { field: 'calendar_id' });
      const hash = await refHash(s.keys, 'calendar', body.calendar_id);
      const cal = s.sql.one<{ name_sealed: string | null; is_primary: number }>('SELECT * FROM inv_sender_calendars WHERE ref_hash = ?', hash);
      const cfg = await getConfig(store);
      if (!cal || isRelayCalendar(cfg, { id: body.calendar_id, primary: cal.is_primary === 1 })) {
        return apiError('invalid', 400, { field: 'calendar_id' });
      }
      const dup = liveSources(store).find((x) => x.ref_hash === hash);
      if (dup) return apiError('conflict', 409, { params: { source_id: dup.id } });
      const name = cal.name_sealed ? await open(s.keys, cal.name_sealed, `inv_sender_calendars/${hash}/name`) : null;
      const src = await createSource(store, { kind: 'calendar', ref: body.calendar_id, name, autoAdded: false, ...(templateId ? { templateId } : {}) });
      return added(s, src);
    }
    if (body.kind === 'ical') {
      const url = typeof body.url === 'string' ? normalizeIcalUrl(body.url) : null;
      if (!url) return apiError('invalid', 400, { field: 'url' });
      const name = body.name === undefined || body.name === null ? null : typeof body.name === 'string' && body.name.trim().length <= 100 ? body.name.trim() || null : undefined;
      if (name === undefined) return apiError('invalid', 400, { field: 'name' });
      const hash = await refHash(s.keys, 'ical', url);
      const dup = liveSources(store).find((x) => x.ref_hash === hash);
      if (dup) return apiError('conflict', 409, { params: { source_id: dup.id } });
      const src = await createSource(store, { kind: 'ical', ref: url, name, autoAdded: false, ...(templateId ? { templateId } : {}) });
      return added(s, src);
    }
    if (body.kind === 'maybe') {
      const existing = liveSources(store).find((x) => x.kind === 'maybe');
      if (existing) return apiError('conflict', 409, { params: { source_id: existing.id } });
      const cfg = await getConfig(store);
      if (cfg.maybe_calendar) s.sql.run('DELETE FROM inv_blocked WHERE ref_hash = ?', await refHash(s.keys, 'maybe', cfg.maybe_calendar));
      s.jobs.enqueue(JOBS.scan, {}, { key: 'inv:scan' });
      return json({ pending: { kind: 'create', since: s.now() } }, 202);
    }
    return apiError('invalid', 400, { field: 'kind' });
  });

  r.on('GET', '/api/v1/sources/:id', async (_req, { id }, { s }) => {
    const row = getSource(st(s), id!);
    return row ? json(await sourceView(s, row, true)) : apiError('not_found', 404);
  });

  r.on('PATCH', '/api/v1/sources/:id', async (req, { id }, { s }) => {
    const store = st(s);
    const row = getSource(store, id!);
    if (!row) return apiError('not_found', 404);
    const body = await readBody<Record<string, unknown>>(req);
    if (!body || typeof body !== 'object') return apiError('invalid', 400, { field: 'body' });
    let resync = false;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return apiError('invalid', 400, { field: 'enabled' });
      if ((row.enabled === 1) !== body.enabled) resync = true;
    }
    if (body.template_id !== undefined) {
      if (typeof body.template_id !== 'string' || !getTemplateRow(store, body.template_id)) return apiError('invalid', 400, { field: 'template_id' });
      resync = true;
    }
    let overrides: Partial<Rules> | null = null;
    if (body.overrides !== undefined) {
      const next = applyOverrides(await sourceOverrides(store, row), body.overrides);
      if ('field' in next && typeof next.field === 'string') return apiError('invalid', 400, { field: next.field });
      overrides = next as Partial<Rules>;
      resync = true;
    }
    if (body.seen !== undefined && body.seen !== true) return apiError('invalid', 400, { field: 'seen' });
    let name: string | null | undefined;
    if (body.name !== undefined) {
      if (body.name !== null && (typeof body.name !== 'string' || body.name.trim().length > 100)) return apiError('invalid', 400, { field: 'name' });
      name = body.name === null ? null : (body.name as string).trim() || null;
    }

    if (body.enabled !== undefined) s.sql.run('UPDATE inv_sources SET enabled = ? WHERE id = ?', body.enabled ? 1 : 0, row.id);
    if (body.template_id !== undefined) s.sql.run('UPDATE inv_sources SET template_id = ? WHERE id = ?', body.template_id as string, row.id);
    if (overrides) {
      s.sql.run('UPDATE inv_sources SET overrides_sealed = ? WHERE id = ?',
        Object.keys(overrides).length ? await sealJson(s.keys, overrides, sctx(row.id, 'overrides')) : null, row.id);
    }
    if (body.seen === true && row.seen_at === null) s.sql.run('UPDATE inv_sources SET seen_at = ? WHERE id = ?', s.now(), row.id);
    if (name !== undefined) s.sql.run('UPDATE inv_sources SET name_sealed = ? WHERE id = ?', name ? await seal(s.keys, name, sctx(row.id, 'name')) : null, row.id);
    if (resync) {
      setPending(store, row.id, 'apply_rules');
      s.jobs.enqueue(JOBS.sync, { source_id: row.id }, { key: `inv:sync:${row.id}` });
    }
    return json(await sourceView(s, getSource(store, row.id)!, true));
  });

  r.on('DELETE', '/api/v1/sources/:id', async (_req, { id }, { s }) => {
    const row = getSource(st(s), id!);
    if (!row) return apiError('not_found', 404);
    const now = s.now();
    softDelete(s.sql, s.jobs, now, 'inv_sources', row.id, { kind: JOBS.cancelSource, payload: { source_id: row.id } });
    s.sql.run('INSERT OR REPLACE INTO inv_blocked (ref_hash, at) VALUES (?, ?)', row.ref_hash, now);
    s.jobs.cancel(`inv:sync:${row.id}`);
    s.jobs.cancel(`inv:relay:${row.id}`);
    return json({ ok: true, restore_until: now + RESTORE_WINDOW_MS });
  });

  r.on('POST', '/api/v1/sources/:id/restore', async (_req, { id }, { s }) => {
    const store = st(s);
    const row = getSource(store, id!, true);
    if (!row || row.deleted_at === null) return apiError('not_found', 404);
    if (liveSources(store).some((x) => x.ref_hash === row.ref_hash)) return apiError('conflict', 409, { params: { reason: 'readded' } });
    if (!restore(s.sql, s.jobs, s.now(), 'inv_sources', row.id)) return apiError('not_found', 404);
    s.sql.run('DELETE FROM inv_blocked WHERE ref_hash = ?', row.ref_hash);
    s.jobs.enqueue(JOBS.sync, { source_id: row.id }, { key: `inv:sync:${row.id}` });
    return json(await sourceView(s, getSource(store, row.id)!, true));
  });

  r.on('GET', '/api/v1/sources/:id/events', async (req, { id }, { s }) => {
    const row = getSource(st(s), id!);
    if (!row) return apiError('not_found', 404);
    const filter = new URL(req.url).searchParams.get('state') ?? 'all';
    if (!EVENT_FILTERS.includes(filter)) return apiError('invalid', 400, { field: 'state' });
    const events = (await sourceEvents(s, row)).filter((e) => filter === 'all' || e.state === filter);
    const answersAt = s.sql.one<{ t: number | null }>('SELECT MAX(seen_at) AS t FROM inv_instances')?.t ?? null;
    return json({ as_of: row.last_synced_at, answers_as_of: answersAt, pending: pendingOf(row), events });
  });

  r.on('POST', '/api/v1/sources/:id/events/:eid/:action', async (_req, { id, eid, action }, { s }) => {
    const row = getSource(st(s), id!);
    if (!row) return apiError('not_found', 404);
    if (action === 'invite-anyway') {
      const item = s.sql.one<ItemRow>(`SELECT * FROM inv_items WHERE id = ? AND source_id = ? AND kind != 'instance'`, eid!, row.id);
      if (!item) return apiError('not_found', 404);
      if (item.want === 'send') return json({ ok: true, state: item.sent_hash ? 'invited' : 'waiting' });
      inviteAnyway(s, item);
      return json({ ok: true, pending: { kind: 'apply_rules', since: s.now() } }, 202);
    }
    if (action === 'undo-decline') {
      const inst = s.sql.one<{ id: string; answer: string | null }>(
        `SELECT i.id, i.answer FROM inv_instances i JOIN inv_items t ON t.id = i.item_id
         WHERE t.source_id = ? AND (i.id = ? OR (t.id = ? AND i.id = t.copy_id))`, row.id, eid!, eid!
      );
      if (!inst) return apiError('not_found', 404);
      if (inst.answer !== 'declined') return apiError('invalid', 400, { field: 'action', params: { reason: 'not_declined' } });
      s.jobs.enqueue(JOBS.answer, { event_id: inst.id }, { key: `inv:answer:${inst.id}` });
      return json({ ok: true, pending: { kind: 'answer', since: s.now() } }, 202);
    }
    return apiError('invalid', 400, { field: 'action' });
  });

  // A Maybe event with other guests: convert it anyway.
  r.on('POST', '/api/v1/needs-you/:id/convert-anyway', (_req, { id }, { s }) => {
    const item = s.needsYou.get(id!);
    if (!item || item.kind !== 'maybe_has_guests') return apiError('not_found', 404);
    const row = s.sql.one<ItemRow>('SELECT * FROM inv_items WHERE id = ?', String(item.params.event_id));
    s.needsYou.resolve(item.id);
    if (!row) return apiError('not_found', 404);
    inviteAnyway(s, row);
    return json({ ok: true });
  });

  // ---- Sender calendars ----
  r.on('GET', '/api/v1/sender/calendars', async (_req, _p, { s }) => {
    const store = st(s);
    const cfg = await getConfig(store);
    const rows = s.sql.all<{ ref_hash: string; id_sealed: string; name_sealed: string | null; access_role: string; is_primary: number; color: string | null }>(
      'SELECT * FROM inv_sender_calendars'
    );
    const sources = new Map(liveSources(store).map((x) => [x.ref_hash, x.id]));
    const calendars = [];
    for (const c of rows) {
      const calId = await open(s.keys, c.id_sealed, `inv_sender_calendars/${c.ref_hash}/id`);
      if (isRelayCalendar(cfg, { id: calId, primary: c.is_primary === 1 })) continue;
      calendars.push({
        calendar_id: calId,
        name: c.name_sealed ? await open(s.keys, c.name_sealed, `inv_sender_calendars/${c.ref_hash}/name`) : null,
        color: c.color, access_role: c.access_role,
        is_optional: calId === cfg.optional_calendar,
        source_id: sources.get(c.ref_hash) ?? null,
      });
    }
    let pending = null;
    if (!cfg.scanned_once && s.connections.isUsable('sender')) {
      s.jobs.enqueue(JOBS.scan, {}, { key: 'inv:scan' });
      pending = { kind: 'scan', since: s.now() };
    }
    return json({ calendars, pending });
  });

  // ---- Regular events ----
  r.on('POST', '/api/v1/regular-events', async (req, _p, { s }) => {
    const body = await readBody<Record<string, unknown>>(req);
    const cfg = await getConfig(st(s));
    const parsed = parseRegular(body, cfg);
    if ('field' in parsed) return apiError('invalid', 400, { field: parsed.field });
    if (!s.connections.get('sender')) return apiError('invalid', 400, { field: 'sender', params: { reason: 'not_connected' } });
    const id = randomToken(9);
    s.sql.run('INSERT INTO inv_regular (id, sealed, status, created_at) VALUES (?, ?, ?, ?)',
      id, await sealJson(s.keys, parsed, `inv_regular/${id}`), 'queued', s.now());
    s.jobs.enqueue(JOBS.regular, { id }, { key: `inv:regular:${id}` });
    return json({ id, rrule: parsed.rrule, pending: { kind: 'create', since: s.now() } }, 202);
  });

  // ---- Templates ----
  r.on('GET', '/api/v1/templates', async (_req, _p, { s }) => {
    const store = st(s);
    const def = await defaultTemplateId(store);
    const rows = s.sql.all<Parameters<typeof templateView>[1]>('SELECT * FROM inv_templates WHERE deleted_at IS NULL ORDER BY created_at');
    const out = [];
    for (const t of rows) out.push(await templateView(store, t));
    return json({ templates: out, default_id: def });
  });

  r.on('POST', '/api/v1/templates', async (req, _p, { s }) => {
    const body = await readBody<Record<string, unknown>>(req);
    const name = validName(body?.name);
    if (!name) return apiError('invalid', 400, { field: 'name' });
    const rules = validateRules(body?.rules ?? {});
    if ('field' in rules && typeof rules.field === 'string') return apiError('invalid', 400, { field: rules.field });
    if (body?.is_default !== undefined && typeof body.is_default !== 'boolean') return apiError('invalid', 400, { field: 'is_default' });
    const store = st(s);
    await defaultTemplateId(store); // the built-in Default exists before any other
    const id = await createTemplate(store, name, rules as Rules, body?.is_default === true);
    return json(await templateView(store, getTemplateRow(store, id)!), 201);
  });

  r.on('GET', '/api/v1/templates/:id', async (_req, { id }, { s }) => {
    const row = getTemplateRow(st(s), id!);
    return row ? json(await templateView(st(s), row)) : apiError('not_found', 404);
  });

  r.on('PATCH', '/api/v1/templates/:id', async (req, { id }, { s }) => {
    const store = st(s);
    const row = getTemplateRow(store, id!);
    if (!row) return apiError('not_found', 404);
    const body = await readBody<Record<string, unknown>>(req);
    if (!body) return apiError('invalid', 400, { field: 'body' });
    const patch: { name?: string; rules?: Rules; is_default?: boolean } = {};
    if (body.name !== undefined) {
      const name = validName(body.name);
      if (!name) return apiError('invalid', 400, { field: 'name' });
      patch.name = name;
    }
    if (body.rules !== undefined) {
      const current = (await templateView(store, row)).rules;
      const rules = validateRules(body.rules, current);
      if ('field' in rules && typeof rules.field === 'string') return apiError('invalid', 400, { field: rules.field });
      patch.rules = rules as Rules;
    }
    if (body.is_default !== undefined) {
      if (body.is_default !== true) return apiError('invalid', 400, { field: 'is_default' });
      patch.is_default = true;
    }
    await updateTemplate(store, row.id, patch);
    if (patch.rules) {
      for (const src of liveSources(store).filter((x) => x.template_id === row.id)) {
        setPending(store, src.id, 'apply_rules');
        s.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
      }
    }
    return json(await templateView(store, getTemplateRow(store, row.id)!));
  });

  r.on('DELETE', '/api/v1/templates/:id', async (_req, { id }, { s }) => {
    const store = st(s);
    const row = getTemplateRow(store, id!);
    if (!row) return apiError('not_found', 404);
    const count = s.sql.one<{ n: number }>('SELECT COUNT(*) AS n FROM inv_sources WHERE template_id = ? AND deleted_at IS NULL', row.id)!.n;
    if (count > 0) return apiError('conflict', 409, { params: { count } });
    if (row.is_default === 1) return apiError('conflict', 409, { params: { count: 0, reason: 'is_default' } });
    const now = s.now();
    softDelete(s.sql, s.jobs, now, 'inv_templates', row.id);
    return json({ ok: true, restore_until: now + RESTORE_WINDOW_MS });
  });

  r.on('POST', '/api/v1/templates/:id/restore', async (_req, { id }, { s }) => {
    if (!restore(s.sql, s.jobs, s.now(), 'inv_templates', id!)) return apiError('not_found', 404);
    return json(await templateView(st(s), getTemplateRow(st(s), id!)!));
  });

  // ---- Settings (advanced) ----
  r.on('GET', '/api/v1/invitations/config', async (_req, _p, { s }) => json(configView(await getConfig(st(s)))));

  r.on('PATCH', '/api/v1/invitations/config', async (req, _p, { s }) => {
    const body = await readBody<Record<string, unknown>>(req);
    if (!body) return apiError('invalid', 400, { field: 'body' });
    const patch: Partial<InvitationsConfig> = {};
    for (const k of ['relay_calendar', 'landing_calendar'] as const) {
      if (body[k] === undefined) continue;
      if (typeof body[k] !== 'string' || !(body[k] as string).trim() || (body[k] as string).length > 300) return apiError('invalid', 400, { field: k });
      patch[k] = (body[k] as string).trim();
    }
    if (body.invite_address !== undefined) {
      if (body.invite_address !== null && (typeof body.invite_address !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(body.invite_address))) {
        return apiError('invalid', 400, { field: 'invite_address' });
      }
      patch.invite_address = body.invite_address as string | null;
    }
    if (body.timezone !== undefined) {
      if (typeof body.timezone !== 'string' || !isValidTimeZone(body.timezone)) return apiError('invalid', 400, { field: 'timezone' });
      patch.timezone = body.timezone;
    }
    if (body.pace_per_hour !== undefined) {
      if (!Number.isInteger(body.pace_per_hour) || (body.pace_per_hour as number) < 1 || (body.pace_per_hour as number) > 200) {
        return apiError('invalid', 400, { field: 'pace_per_hour' });
      }
      patch.pace_per_hour = body.pace_per_hour as number;
    }
    const cfg = await setConfig(st(s), patch);
    for (const src of liveSources(st(s))) s.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
    // The landing calendar is watched for answers: the watches follow it.
    if (patch.landing_calendar !== undefined) s.jobs.enqueue('core.sync.reconcile', {}, { key: 'core:reconcile' });
    return json(configView(cfg));
  });
}

function configView(cfg: InvitationsConfig) {
  return {
    relay_calendar: cfg.relay_calendar, landing_calendar: cfg.landing_calendar, invite_address: cfg.invite_address,
    timezone: cfg.timezone, pace_per_hour: cfg.pace_per_hour,
    maybe_calendar: cfg.maybe_calendar, optional_calendar: cfg.optional_calendar,
  };
}

function validName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= 60 ? t : null;
}

function inviteAnyway(s: ApiServices, item: ItemRow): void {
  s.sql.run(`UPDATE inv_items SET override = 'invite_anyway', updated_at = ? WHERE id = ?`, s.now(), item.id);
  if (item.needs_you_id) s.needsYou.resolve(item.needs_you_id);
  setPending(st(s), item.source_id, 'apply_rules');
  s.jobs.enqueue(JOBS.sync, { source_id: item.source_id }, { key: `inv:sync:${item.source_id}` });
}

async function added(s: ApiServices, src: SourceRow): Promise<Response> {
  s.activity.add('source_added', { refs: [src.id], params: { auto: false, kind: src.kind, source_id: src.id } });
  s.jobs.enqueue(JOBS.sync, { source_id: src.id }, { key: `inv:sync:${src.id}` });
  return json(await sourceView(s, src, true), 201);
}

function pendingOf(row: SourceRow) {
  return row.pending_kind ? { kind: row.pending_kind, since: row.pending_since ?? 0 } : null;
}

function health(row: SourceRow, now: number) {
  if (row.last_error_code) {
    return { status: 'error', since: row.last_error_at, code: row.last_error_code, params: row.last_error_params ? JSON.parse(row.last_error_params) : {} };
  }
  const ref = row.last_synced_at ?? row.created_at;
  if (now - ref > STALE_MS) return { status: 'stale', since: row.last_synced_at, code: null, params: {} };
  return { status: 'ok', since: row.ok_since, code: null, params: {} };
}

async function sourceView(s: ApiServices, row: SourceRow, detail: boolean) {
  const store = st(s);
  const rules = await sourceRules(store, row);
  const now = s.now();
  const upcoming = s.sql.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM inv_items WHERE source_id = ? AND kind != 'instance' AND want = 'send' AND ends_at > ?`, row.id, now
  )!.n;
  return {
    id: row.id,
    kind: row.kind,
    name: await sourceName(store, row),
    enabled: row.enabled === 1,
    auto_added: row.auto_added === 1,
    seen_at: row.seen_at,
    template_id: row.template_id,
    summary: plainRules(rules),
    upcoming_count: upcoming,
    health: health(row, now),
    pending: pendingOf(row),
    created_at: row.created_at,
    ...(detail ? { rules, overrides: await sourceOverrides(store, row) } : {}),
  };
}

const EVENT_FILTERS = ['all', 'invited', 'going', 'maybe', 'declined', 'filtered', 'waiting', 'withdrawn_duplicate', 'deleting'];

function answerState(answer: string | null): string {
  return answer === 'accepted' ? 'going' : answer === 'tentative' ? 'maybe' : answer === 'declined' ? 'declined' : 'invited';
}

function iso(epoch: number): string {
  return new Date(epoch).toISOString();
}

/** One row per source event in the window, or per week for a series that was sent. */
async function sourceEvents(s: ApiServices, row: SourceRow) {
  const store = st(s);
  const now = s.now();
  const items = s.sql.all<ItemRow>(
    `SELECT * FROM inv_items WHERE source_id = ? AND kind != 'instance' AND ends_at > ? ORDER BY starts_at`, row.id, now
  );
  const out: Array<Record<string, unknown>> = [];
  for (const item of items) {
    const cache = await openCache(store, item);
    if (!cache) continue;
    const base = {
      title: cache.title, place: cache.place || null, series: item.kind === 'series',
      all_day: !!cache.start.date,
    };
    const times = (start: number, end: number) => cache.start.date && cache.end.date
      ? { start: cache.start.date, end: cache.end.date }
      : { start: iso(start), end: iso(end) };

    if (item.maybe_state === 'deleting') {
      // A Maybe-calendar original being removed after its invitation landed (UI: "Removing the original…").
      out.push({ id: item.id, ...base, ...times(item.starts_at, item.ends_at), link: cache.link, state: 'deleting', reason: null, actions: [] });
      continue;
    }
    if (item.want === 'none') {
      if (!item.reason_code || item.reason_code === 'source_cancelled' || item.in_source === 0) continue;
      out.push({
        id: item.id, ...base, ...times(item.starts_at, item.ends_at), link: cache.link,
        state: item.reason_code === 'duplicate_withdrawn' ? 'withdrawn_duplicate' : 'filtered',
        reason: { code: item.reason_code, params: cache.reason_params ?? {} }, actions: ['invite-anyway'],
      });
      continue;
    }
    if (!item.sent_hash) {
      out.push({ id: item.id, ...base, ...times(item.starts_at, item.ends_at), link: cache.link, state: 'waiting', reason: null, actions: [] });
      continue;
    }
    const instances = s.sql.all<{ id: string; starts_at: number; ends_at: number; answer: string | null; link_sealed: string | null }>(
      'SELECT * FROM inv_instances WHERE item_id = ? AND ends_at > ? ORDER BY starts_at', item.id, now
    );
    if (instances.length === 0) {
      out.push({ id: item.id, ...base, ...times(item.starts_at, item.ends_at), link: cache.link, state: 'invited', reason: null, actions: [] });
      continue;
    }
    for (const inst of instances) {
      const state = answerState(inst.answer);
      const allDay = !!cache.start.date;
      out.push({
        id: inst.id === item.copy_id ? item.id : inst.id, ...base,
        ...(allDay ? times(inst.starts_at, inst.ends_at) : { start: iso(inst.starts_at), end: iso(inst.ends_at) }),
        link: (await instanceLink(s, inst.id, inst.link_sealed)) ?? cache.link,
        state, reason: null, actions: state === 'declined' ? ['undo-decline'] : [],
      });
    }
  }
  return out;
}

// ---- Regular events form ----

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** YYYY-MM-DD that exists in the calendar (no 2026-02-31). */
function realDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function parseRegular(body: Record<string, unknown> | null, cfg: InvitationsConfig): RegularEventRequest | { field: string } {
  if (!body) return { field: 'body' };
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > 200) return { field: 'title' };
  let place: string | null = null;
  if (body.place !== undefined && body.place !== null) {
    if (typeof body.place !== 'string' || body.place.length > 300) return { field: 'place' };
    place = body.place.trim() || null;
  }
  if (!realDate(body.first_date)) return { field: 'first_date' };
  if (typeof body.start_time !== 'string' || !TIME.test(body.start_time)) return { field: 'start_time' };
  const minutes = body.duration_minutes;
  if (!Number.isInteger(minutes) || (minutes as number) < 5 || (minutes as number) > 24 * 60) return { field: 'duration_minutes' };
  const tz = body.timezone === undefined ? cfg.timezone : body.timezone;
  if (typeof tz !== 'string' || !isValidTimeZone(tz)) return { field: 'timezone' };
  const repeat = body.repeat as { kind?: unknown; n?: unknown } | undefined;
  if (!repeat || typeof repeat !== 'object') return { field: 'repeat' };

  const startUtc = new Date(`${body.first_date}T${body.start_time}:00Z`);
  let rule: string;
  if (repeat.kind === 'weekly') rule = 'FREQ=WEEKLY';
  else if (repeat.kind === 'every_n_weeks') {
    if (!Number.isInteger(repeat.n) || (repeat.n as number) < 2 || (repeat.n as number) > 12) return { field: 'repeat.n' };
    rule = `FREQ=WEEKLY;INTERVAL=${repeat.n}`;
  } else if (repeat.kind === 'monthly_nth_weekday') {
    const day = startUtc.getUTCDate();
    const nth = day > 28 ? -1 : Math.ceil(day / 7);
    rule = `FREQ=MONTHLY;BYDAY=${nth}${BYDAY[startUtc.getUTCDay()]}`;
  } else return { field: 'repeat.kind' };

  if (body.end_date !== undefined && body.end_date !== null) {
    if (!realDate(body.end_date) || body.end_date < body.first_date) return { field: 'end_date' };
    rule += `;UNTIL=${body.end_date.replace(/-/g, '')}T235959Z`;
  }
  const endUtc = new Date(startUtc.getTime() + (minutes as number) * 60_000);
  const local = (d: Date) => d.toISOString().slice(0, 19);
  return {
    title, place,
    start: { dateTime: local(startUtc), timeZone: tz },
    end: { dateTime: local(endUtc), timeZone: tz },
    rrule: `RRULE:${rule}`,
  };
}
