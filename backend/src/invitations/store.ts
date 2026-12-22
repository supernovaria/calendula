import type { Sql } from '../brain/sql';
import type { KeyRing } from '../crypto/keys';
import { lookupHash } from '../crypto/lookup';
import { randomToken } from '../crypto/random';
import { openJson, sealJson, open, seal } from '../crypto/seal';
import { DEFAULT_RULES, effectiveRules, plainRules, type EffectiveRules, type Rules } from './rules';

/** Shared reads and writes of the invitations tables. */
export interface Store {
  sql: Sql;
  keys: KeyRing;
  now(): number;
}

// ---- Config --------------------------------------------------------------------------

export interface InvitationsConfig {
  /** Sender calendar the copies live in. 'primary' unless the live test says otherwise. */
  relay_calendar: string;
  /** Main-account calendar the invitations land in (read back for answers). PLAN 2.2 / UI-SPEC 4.1. */
  landing_calendar: string;
  /** Who gets invited; null = the main account's own address. */
  invite_address: string | null;
  /** Zone for floating times and the rules' time windows. */
  timezone: string;
  /** New invitations per hour (first fill pacing, PLAN 2.3). */
  pace_per_hour: number;
  /** Calendar IDs the app made or adopted. */
  maybe_calendar: string | null;
  optional_calendar: string | null;
  /** The sender's calendar list was read once (auto-add starts from there). */
  scanned_once: boolean;
  /** Step 6 turned travel info on in the default template once (it did nothing before). */
  travel_default_on: boolean;
}

export const DEFAULT_CONFIG: InvitationsConfig = {
  relay_calendar: 'primary',
  landing_calendar: 'primary',
  invite_address: null,
  timezone: 'Europe/Berlin',
  pace_per_hour: 30,
  maybe_calendar: null,
  optional_calendar: null,
  scanned_once: false,
  travel_default_on: false,
};

const CONFIG_CTX = 'inv_config/1';

export async function getConfig(s: Store): Promise<InvitationsConfig> {
  const row = s.sql.one<{ sealed: string }>('SELECT sealed FROM inv_config WHERE id = 1');
  if (!row) return { ...DEFAULT_CONFIG };
  return { ...DEFAULT_CONFIG, ...(await openJson<Partial<InvitationsConfig>>(s.keys, row.sealed, CONFIG_CTX)) };
}

export async function setConfig(s: Store, patch: Partial<InvitationsConfig>): Promise<InvitationsConfig> {
  const next = { ...(await getConfig(s)), ...patch };
  s.sql.run(
    'INSERT INTO inv_config (id, sealed) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET sealed = excluded.sealed',
    await sealJson(s.keys, next, CONFIG_CTX)
  );
  return next;
}

/**
 * Main-account calendars the invitations feature keeps (its "Maybe" calendar). Its events
 * come back as invitations in the landing calendar, so other features (travel) must not
 * treat them as plans of their own. Empty when the invitations feature isn't installed.
 */
export async function invitationsOwnMainCalendars(s: Store): Promise<string[]> {
  if (!s.sql.one("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'inv_config'")) return [];
  const cfg = await getConfig(s);
  return cfg.maybe_calendar ? [cfg.maybe_calendar] : [];
}

// ---- Hashes ------------------------------------------------------------------------

export function refHash(keys: KeyRing, kind: string, ref: string): Promise<string> {
  return lookupHash(keys, 'inv-source', `${kind}|${ref}`);
}

export function itemId(keys: KeyRing, sourceId: string, key: string): Promise<string> {
  return lookupHash(keys, 'inv-item', `${sourceId}|${key}`);
}

/** Keyed hashes of each field, so changes can be found without keeping the values. */
export async function fieldHashes(keys: KeyRing, fields: Record<string, unknown>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    out[k] = (await lookupHash(keys, 'inv-field', `${k}|${JSON.stringify(v)}`)).slice(0, 24);
  }
  return out;
}

// ---- Templates ---------------------------------------------------------------------

export interface TemplateRow {
  id: string;
  name_sealed: string;
  rules_sealed: string;
  is_default: number;
  created_at: number;
  deleted_at: number | null;
}

const tctx = (id: string, f: string) => `inv_templates/${id}/${f}`;

export async function createTemplate(s: Store, name: string, rules: Rules, isDefault = false): Promise<string> {
  const id = randomToken(9);
  if (isDefault) s.sql.run('UPDATE inv_templates SET is_default = 0');
  s.sql.run(
    'INSERT INTO inv_templates (id, name_sealed, rules_sealed, is_default, created_at) VALUES (?, ?, ?, ?, ?)',
    id, await seal(s.keys, name, tctx(id, 'name')), await sealJson(s.keys, rules, tctx(id, 'rules')), isDefault ? 1 : 0, s.now()
  );
  return id;
}

/** The default template, created on first use as "Default" with the built-in rules. */
export async function defaultTemplateId(s: Store): Promise<string> {
  const row = s.sql.one<{ id: string }>('SELECT id FROM inv_templates WHERE is_default = 1 AND deleted_at IS NULL');
  if (row) return row.id;
  const any = s.sql.one<{ id: string }>('SELECT id FROM inv_templates WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1');
  if (any) {
    s.sql.run('UPDATE inv_templates SET is_default = 1 WHERE id = ?', any.id);
    return any.id;
  }
  return createTemplate(s, 'Default', DEFAULT_RULES, true);
}

/**
 * Once, for installations from before step 6: the default template stored
 * add_travel_info = false while the rule did nothing; it now defaults to on.
 */
export async function turnOnTravelInfoByDefault(s: Store): Promise<void> {
  if ((await getConfig(s)).travel_default_on) return;
  const row = s.sql.one<TemplateRow>('SELECT * FROM inv_templates WHERE is_default = 1 AND deleted_at IS NULL');
  if (row) await updateTemplate(s, row.id, { rules: { ...(await templateRules(s, row)), add_travel_info: true } });
  await setConfig(s, { travel_default_on: true });
}

export function getTemplateRow(s: Store, id: string, includeDeleted = false): TemplateRow | null {
  return s.sql.one<TemplateRow>(
    `SELECT * FROM inv_templates WHERE id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}`, id
  );
}

export async function templateRules(s: Store, row: TemplateRow): Promise<Rules> {
  return { ...DEFAULT_RULES, ...(await openJson<Partial<Rules>>(s.keys, row.rules_sealed, tctx(row.id, 'rules'))) };
}

export async function templateView(s: Store, row: TemplateRow) {
  const used = s.sql.one<{ n: number }>(
    'SELECT COUNT(*) AS n FROM inv_sources WHERE template_id = ? AND deleted_at IS NULL', row.id
  )!.n;
  return {
    id: row.id,
    name: await open(s.keys, row.name_sealed, tctx(row.id, 'name')),
    rules: await templateRules(s, row),
    is_default: row.is_default === 1,
    used_by: used,
    deleted_at: row.deleted_at,
  };
}

export async function updateTemplate(s: Store, id: string, patch: { name?: string; rules?: Rules; is_default?: boolean }): Promise<void> {
  if (patch.name !== undefined) s.sql.run('UPDATE inv_templates SET name_sealed = ? WHERE id = ?', await seal(s.keys, patch.name, tctx(id, 'name')), id);
  if (patch.rules !== undefined) s.sql.run('UPDATE inv_templates SET rules_sealed = ? WHERE id = ?', await sealJson(s.keys, patch.rules, tctx(id, 'rules')), id);
  if (patch.is_default) {
    s.sql.run('UPDATE inv_templates SET is_default = 0');
    s.sql.run('UPDATE inv_templates SET is_default = 1 WHERE id = ?', id);
  }
}

// ---- Sources -----------------------------------------------------------------------

export type SourceKind = 'calendar' | 'ical' | 'maybe';

export interface SourceRow {
  id: string;
  kind: SourceKind;
  ref_hash: string;
  ref_sealed: string;
  name_sealed: string | null;
  enabled: number;
  template_id: string | null;
  overrides_sealed: string | null;
  auto_added: number;
  seen_at: number | null;
  created_at: number;
  deleted_at: number | null;
  pending_kind: string | null;
  pending_since: number | null;
  last_synced_at: number | null;
  last_error_code: string | null;
  last_error_params: string | null;
  last_error_at: number | null;
  ok_since: number | null;
}

export const sctx = (id: string, f: string) => `inv_sources/${id}/${f}`;

export function getSource(s: Store, id: string, includeDeleted = false): SourceRow | null {
  return s.sql.one<SourceRow>(`SELECT * FROM inv_sources WHERE id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}`, id);
}

export function liveSources(s: Store): SourceRow[] {
  return s.sql.all<SourceRow>('SELECT * FROM inv_sources WHERE deleted_at IS NULL ORDER BY created_at');
}

export function sourceRef(s: Store, row: SourceRow): Promise<string> {
  return open(s.keys, row.ref_sealed, sctx(row.id, 'ref'));
}

export async function sourceName(s: Store, row: SourceRow): Promise<string | null> {
  return row.name_sealed ? open(s.keys, row.name_sealed, sctx(row.id, 'name')) : null;
}

export async function sourceOverrides(s: Store, row: SourceRow): Promise<Partial<Rules>> {
  return row.overrides_sealed ? openJson<Partial<Rules>>(s.keys, row.overrides_sealed, sctx(row.id, 'overrides')) : {};
}

export async function sourceRules(s: Store, row: SourceRow): Promise<EffectiveRules> {
  const tpl = row.template_id ? getTemplateRow(s, row.template_id, true) : null;
  return effectiveRules(tpl ? tpl.id : null, tpl ? await templateRules(s, tpl) : null, await sourceOverrides(s, row));
}

export async function sourcePlainRules(s: Store, row: SourceRow): Promise<Rules> {
  return plainRules(await sourceRules(s, row));
}

export async function createSource(
  s: Store,
  opts: { kind: SourceKind; ref: string; name: string | null; autoAdded: boolean; templateId?: string }
): Promise<SourceRow> {
  const id = randomToken(9);
  const hash = await refHash(s.keys, opts.kind, opts.ref);
  const templateId = opts.templateId ?? (await defaultTemplateId(s));
  const now = s.now();
  s.sql.run(
    `INSERT INTO inv_sources (id, kind, ref_hash, ref_sealed, name_sealed, enabled, template_id, auto_added, created_at, pending_kind, pending_since)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'backfill', ?)`,
    id, opts.kind, hash, await seal(s.keys, opts.ref, sctx(id, 'ref')),
    opts.name ? await seal(s.keys, opts.name, sctx(id, 'name')) : null,
    templateId, opts.autoAdded ? 1 : 0, now, now
  );
  s.sql.run('DELETE FROM inv_blocked WHERE ref_hash = ?', hash);
  return getSource(s, id)!;
}

export function setPending(s: Store, id: string, kind: string | null): void {
  s.sql.run(
    'UPDATE inv_sources SET pending_kind = ?, pending_since = CASE WHEN ? IS NULL THEN NULL ELSE COALESCE(pending_since, ?) END WHERE id = ?',
    kind, kind, s.now(), id
  );
}

export function setSourceError(s: Store, id: string, code: string | null, params: Record<string, string | number> = {}): void {
  if (code === null) {
    s.sql.run(
      `UPDATE inv_sources SET last_error_code = NULL, last_error_params = NULL, last_error_at = NULL,
         last_synced_at = ?, ok_since = COALESCE(ok_since, ?) WHERE id = ?`,
      s.now(), s.now(), id
    );
  } else {
    s.sql.run(
      `UPDATE inv_sources SET last_error_code = ?, last_error_params = ?, last_error_at = COALESCE(last_error_at, ?), ok_since = NULL WHERE id = ?`,
      code, JSON.stringify(params), s.now(), id
    );
  }
}

// ---- Items -------------------------------------------------------------------------

export interface ItemRow {
  id: string;
  source_id: string;
  master_id: string | null;
  kind: 'single' | 'series' | 'instance';
  copy_id: string;
  want: 'send' | 'none';
  reason_code: string | null;
  override: string | null;
  cache_sealed: string | null;
  desired_hash: string | null;
  sent_hash: string | null;
  starts_at: number;
  ends_at: number;
  in_source: number;
  maybe_state: string | null;
  guests_flag: string | null;
  needs_you_id: string | null;
  sent_at: number | null;
  updated_at: number;
  /** travel-info.ts: hash of the travel line in the copy's description; null = not computed. */
  travel_hash: string | null;
  travel_at: number | null;
  /** dup.ts: keyed hash of the event's Luma/Partiful link; null = none. */
  dup_hash: string | null;
}

/** What the UI cache and the relay need about an item; sealed as one value. */
export interface ItemCache {
  title: string;
  place: string;
  link: string | null;
  /** The copy's description (link + travel info), so the relay sends exactly what was hashed. */
  description?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  recurrence?: string[];
  transparency?: 'opaque' | 'transparent';
  reason_params?: Record<string, string | number>;
  source_event_id?: string;
  updated?: string;
  cancelled?: boolean;
}

export const ictx = (id: string) => `inv_items/${id}/cache`;

export function openCache(s: Store, row: ItemRow): Promise<ItemCache | null> {
  return row.cache_sealed ? openJson<ItemCache>(s.keys, row.cache_sealed, ictx(row.id)) : Promise.resolve(null);
}

export function sealCache(s: Store, id: string, cache: ItemCache): Promise<string> {
  return sealJson(s.keys, cache, ictx(id));
}
