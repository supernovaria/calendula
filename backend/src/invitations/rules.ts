import type { ReasonCode } from '../api/reasons';
import { epochOf, wallClock } from './time';

/**
 * Source rules (UI-SPEC 2.3, 2.5). A template holds every field; a source holds only the
 * fields it overrides. The API shows each effective field as { value, from }.
 */
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface TimeRange {
  /** "HH:MM", inclusive. */
  from: string;
  /** "HH:MM", inclusive; may be earlier than `from` for windows past midnight. */
  to: string;
}

export interface Rules {
  weekdays: Weekday[];
  /** null = any time. Checked on the event's start. */
  time_window: { weekday: TimeRange | null; weekend: TimeRange | null };
  skip_online: boolean;
  /** Case-insensitive, matched in the title or the place. */
  mute_words: string[];
  horizon_days: number;
  /** Put travel time and clashes in the invitation's description (PLAN 6.1, single events only). */
  add_travel_info: boolean;
}

export type RuleField = keyof Rules;
export const RULE_FIELDS: RuleField[] = ['weekdays', 'time_window', 'skip_online', 'mute_words', 'horizon_days', 'add_travel_info'];

export const DEFAULT_HORIZON_DAYS = 60;
export const MAX_HORIZON_DAYS = 90;

export const DEFAULT_RULES: Rules = {
  weekdays: [...WEEKDAYS],
  time_window: { weekday: null, weekend: null },
  skip_online: false,
  mute_words: [],
  horizon_days: DEFAULT_HORIZON_DAYS,
  add_travel_info: true,
};

export interface Effective<T> {
  value: T;
  from: 'source' | `template:${string}` | 'default';
}

export type EffectiveRules = { [K in RuleField]: Effective<Rules[K]> };

export function effectiveRules(templateId: string | null, template: Rules | null, overrides: Partial<Rules>): EffectiveRules {
  const out = {} as Record<RuleField, Effective<unknown>>;
  for (const f of RULE_FIELDS) {
    if (overrides[f] !== undefined) out[f] = { value: overrides[f], from: 'source' };
    else if (template && templateId) out[f] = { value: template[f], from: `template:${templateId}` };
    else out[f] = { value: DEFAULT_RULES[f], from: 'default' };
  }
  return out as EffectiveRules;
}

export function plainRules(e: EffectiveRules): Rules {
  const out = {} as Record<RuleField, unknown>;
  for (const f of RULE_FIELDS) out[f] = e[f].value;
  return out as unknown as Rules;
}

// ---- Validation --------------------------------------------------------------------

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Checks one field's value; returns the cleaned value or null when invalid. */
export function validateField(field: RuleField, v: unknown): Rules[RuleField] | null {
  switch (field) {
    case 'weekdays': {
      if (!Array.isArray(v) || v.some((d) => !WEEKDAYS.includes(d as Weekday))) return null;
      return WEEKDAYS.filter((d) => v.includes(d));
    }
    case 'time_window': {
      if (!v || typeof v !== 'object') return null;
      const w = v as Record<string, unknown>;
      const range = (r: unknown): TimeRange | null | undefined => {
        if (r === null || r === undefined) return null;
        if (typeof r !== 'object') return undefined;
        const { from, to } = r as Record<string, unknown>;
        if (typeof from !== 'string' || typeof to !== 'string' || !HHMM.test(from) || !HHMM.test(to)) return undefined;
        return { from, to };
      };
      const weekday = range(w.weekday);
      const weekend = range(w.weekend);
      if (weekday === undefined || weekend === undefined) return null;
      return { weekday, weekend };
    }
    case 'skip_online':
    case 'add_travel_info':
      return typeof v === 'boolean' ? v : null;
    case 'mute_words': {
      if (!Array.isArray(v) || v.length > 100) return null;
      const words: string[] = [];
      for (const w of v) {
        if (typeof w !== 'string') return null;
        const t = w.trim();
        if (t.length < 1 || t.length > 60) return null;
        if (!words.some((x) => x.toLowerCase() === t.toLowerCase())) words.push(t);
      }
      return words;
    }
    case 'horizon_days':
      return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_HORIZON_DAYS ? (v as number) : null;
  }
}

/** A full rule set (templates). Returns the bad field's name on failure. */
export function validateRules(v: unknown, base: Rules = DEFAULT_RULES): Rules | { field: string } {
  if (!v || typeof v !== 'object') return { field: 'rules' };
  const out: Record<string, unknown> = { ...base };
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!RULE_FIELDS.includes(k as RuleField)) return { field: `rules.${k}` };
    const clean = validateField(k as RuleField, val);
    if (clean === null) return { field: `rules.${k}` };
    out[k] = clean;
  }
  return out as unknown as Rules;
}

/** Override patch: a field set to null goes back to inheriting. */
export function applyOverrides(current: Partial<Rules>, patch: unknown): Partial<Rules> | { field: string } {
  if (!patch || typeof patch !== 'object') return { field: 'overrides' };
  const out: Record<string, unknown> = { ...current };
  for (const [k, val] of Object.entries(patch as Record<string, unknown>)) {
    if (!RULE_FIELDS.includes(k as RuleField)) return { field: `overrides.${k}` };
    if (val === null) {
      delete out[k];
      continue;
    }
    const clean = validateField(k as RuleField, val);
    if (clean === null) return { field: `overrides.${k}` };
    out[k] = clean;
  }
  return out as Partial<Rules>;
}

// ---- Evaluation --------------------------------------------------------------------

/** What the rules need to know about a source event (or a series' first instance). */
export interface RuleInput {
  title: string;
  place: string;
  /** Start as epoch ms, and whether it's an all-day event. */
  start: number;
  end: number;
  allDay: boolean;
  /** For series: true when no instance can still be ahead. */
  ended?: boolean;
  isSeries: boolean;
  timeZone: string;
}

export interface Verdict {
  code: ReasonCode;
  params?: Record<string, string | number>;
}

const URL_RE = /^(https?:\/\/|www\.)\S+$/i;
const ONLINE_RE = /^(online|virtual|remote|zoom|google meet|meet\.google\.com|microsoft teams|teams|webinar|livestream|discord)\b/i;
const ONLINE_HOSTS = /(zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|whereby\.com|discord\.gg|jit\.si|webex\.com|youtube\.com|twitch\.tv)/i;

/** A place that is a meeting link or says "online". Map links aren't online. */
export function isOnlinePlace(place: string): boolean {
  const p = place.trim();
  if (!p) return false;
  if (ONLINE_HOSTS.test(p)) return true;
  if (ONLINE_RE.test(p)) return true;
  if (URL_RE.test(p) && !/maps\.(google|apple)|goo\.gl\/maps|openstreetmap/i.test(p)) return true;
  return false;
}

function minutesOf(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function inRange(minute: number, r: TimeRange): boolean {
  const from = minutesOf(r.from);
  const to = minutesOf(r.to);
  return from <= to ? minute >= from && minute <= to : minute >= from || minute <= to;
}

/**
 * Why an event shouldn't be sent, or null when it should. Past and beyond-horizon
 * come first: they apply even to "invite anyway".
 */
export function timeVerdict(e: RuleInput, rules: Rules, now: number): Verdict | null {
  if (e.isSeries ? e.ended === true : e.end <= now) return { code: 'past' };
  if (e.start > now + rules.horizon_days * 86_400_000) return { code: 'beyond_horizon' };
  return null;
}

export function ruleVerdict(e: RuleInput, rules: Rules): Verdict | null {
  const lowerTitle = e.title.toLowerCase();
  const lowerPlace = e.place.toLowerCase();
  for (const word of rules.mute_words) {
    const w = word.toLowerCase();
    if (lowerTitle.includes(w) || lowerPlace.includes(w)) return { code: 'muted_word', params: { word } };
  }
  if (rules.skip_online && isOnlinePlace(e.place)) return { code: 'online' };
  // All-day starts are midnight in e.timeZone (epochOf), so read them there too.
  const wall = wallClock(e.start, e.timeZone);
  if (!rules.weekdays.includes(wall.weekday)) return { code: 'outside_days' };
  if (!e.allDay) {
    const weekend = wall.weekday === 'sat' || wall.weekday === 'sun';
    const range = weekend ? rules.time_window.weekend : rules.time_window.weekday;
    if (range && !inRange(wall.minute, range)) return { code: 'outside_hours' };
  }
  return null;
}

export { epochOf };
