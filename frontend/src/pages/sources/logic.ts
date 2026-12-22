/**
 * Pure logic for the Sources pages: rule summaries, where a rule comes from, the
 * regular-event request and its sentence, iCal link checks, grouping and filters.
 * No Preact here, so it's all unit-tested (logic.test.ts).
 */
import type * as T from '../../api/types';
import { hhmm, monthDay, whenEvent } from '../../lib/time';

export const WEEKDAYS: T.Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_SHORT: Record<T.Weekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const RULE_FIELDS: T.RuleField[] = ['weekdays', 'time_window', 'skip_online', 'mute_words', 'horizon_days', 'add_travel_info'];

/** The backend's defaults (backend/src/invitations/rules.ts DEFAULT_RULES). */
export const DEFAULT_RULES: T.Rules = {
  weekdays: [...WEEKDAYS],
  time_window: { weekday: null, weekend: null },
  skip_online: false,
  mute_words: [],
  horizon_days: 60,
  add_travel_info: true,
};
export const MAX_HORIZON_DAYS = 90;

// ---- Rule summaries ------------------------------------------------------------------------

/** "Every day", "Weekdays", "Weekends", "Mon–Thu", "Mon, Wed, Fri", "No days". */
export function daysText(days: T.Weekday[]): string {
  const set = WEEKDAYS.filter((d) => days.includes(d));
  if (set.length === 7) return 'Every day';
  if (set.length === 0) return 'No days';
  const key = set.join(',');
  if (key === 'mon,tue,wed,thu,fri') return 'Weekdays';
  if (key === 'sat,sun') return 'Weekends';
  // Runs of three or more consecutive days read as a range.
  const idx = set.map((d) => WEEKDAYS.indexOf(d));
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j]! + 1) j++;
    if (j - i >= 2) parts.push(`${DAY_SHORT[WEEKDAYS[idx[i]!]!]}–${DAY_SHORT[WEEKDAYS[idx[j]!]!]}`);
    else for (let k = i; k <= j; k++) parts.push(DAY_SHORT[WEEKDAYS[idx[k]!]!]);
    i = j + 1;
  }
  return parts.join(', ');
}

export const rangeText = (r: T.TimeRange | null) => (r ? `${r.from}–${r.to}` : 'any time');

/** "" when there's no limit; "17:30–23:59"; "weekdays 17:30–23:59, weekends any time". */
export function hoursText(w: T.Rules['time_window']): string {
  if (!w.weekday && !w.weekend) return '';
  if (w.weekday && w.weekend && w.weekday.from === w.weekend.from && w.weekday.to === w.weekend.to) return rangeText(w.weekday);
  return `weekdays ${rangeText(w.weekday)}, weekends ${rangeText(w.weekend)}`;
}

export function muteText(words: string[]): string {
  if (words.length === 0) return '';
  if (words.length === 1) return `mutes “${words[0]}”`;
  if (words.length === 2) return `mutes “${words[0]}” and “${words[1]}”`;
  return `mutes ${words.length} words`;
}

/** One line for a source row: "Weekdays · 17:30–23:59 · no online events · mutes “webinar” · 60 days ahead". */
export function rulesSummary(r: T.Rules): string {
  const parts = [daysText(r.weekdays), hoursText(r.time_window)];
  if (r.skip_online) parts.push('no online events');
  parts.push(muteText(r.mute_words), `${r.horizon_days} ${r.horizon_days === 1 ? 'day' : 'days'} ahead`);
  return parts.filter(Boolean).join(' · ');
}

// ---- Where a rule comes from ------------------------------------------------------------------

export type Origin =
  | { kind: 'source' }
  | { kind: 'template'; id: string; name: string }
  | { kind: 'default' };

export function originOf(from: T.Effective<unknown>['from'], templates: Array<Pick<T.Template, 'id' | 'name'>>): Origin {
  if (from === 'source') return { kind: 'source' };
  if (from.startsWith('template:')) {
    const id = from.slice('template:'.length);
    return { kind: 'template', id, name: templates.find((t) => t.id === id)?.name ?? 'the template' };
  }
  return { kind: 'default' };
}

/** The dimmed note beside an inherited rule: "from Default", "from Evenings only", "built-in default". */
export function originText(o: Origin): string {
  if (o.kind === 'template') return `from ${o.name}`;
  if (o.kind === 'default') return 'built-in default';
  return 'set here';
}

/** What "reset" would bring back, for its tooltip. */
export function resetText(templateName: string | null): string {
  return templateName ? `Go back to the value from ${templateName}` : 'Go back to the built-in default';
}

export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---- Time inputs ----------------------------------------------------------------------------------

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isHHMM = (v: string) => HHMM.test(v);

/** Adds a word to a mute list the way the backend cleans it (trimmed, 1–60 chars, no case-insensitive dupes). */
export function addMuteWord(words: string[], raw: string): { words: string[]; error: string | null } {
  const w = raw.trim();
  if (!w) return { words, error: null };
  if (w.length > 60) return { words, error: 'At most 60 characters.' };
  if (words.some((x) => x.toLowerCase() === w.toLowerCase())) return { words, error: `“${w}” is already muted.` };
  if (words.length >= 100) return { words, error: 'At most 100 words.' };
  return { words: [...words, w], error: null };
}

// ---- iCal links -------------------------------------------------------------------------------------

/**
 * The same check as the backend's normalizeIcalUrl (backend/src/invitations/ical.ts), so
 * the field can say what's wrong before sending. Returns the cleaned link or a reason.
 */
export function checkIcalUrl(raw: string): { url: string } | { error: string } {
  let s = raw.trim();
  if (!s) return { error: 'Paste the calendar’s link.' };
  if (s.length > 2000) return { error: 'That link is too long.' };
  if (/^webcals?:\/\//i.test(s)) s = s.replace(/^webcals?:\/\//i, 'https://');
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return { error: 'That isn’t a link. It should start with https:// or webcal://.' };
  }
  if (url.protocol === 'http:') return { error: 'Only secure links work: https:// or webcal://.' };
  if (url.protocol !== 'https:') return { error: 'It should start with https:// or webcal://.' };
  if (url.username || url.password) return { error: 'Links with a user name or password aren’t accepted.' };
  if (url.port !== '' && url.port !== '443') return { error: 'Links with a port number aren’t accepted.' };
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host.includes('.') || /\.(localhost|local|internal)$/.test(host) || /^[\d.]+$/.test(host) || host.includes(':')) {
    return { error: 'That address isn’t on the public internet.' };
  }
  url.hash = '';
  return { url: url.href };
}

// ---- Grouping and naming -------------------------------------------------------------------------------

export const GROUPS: Array<{ kind: T.SourceKind; title: string }> = [
  { kind: 'calendar', title: 'Calendars in the sender account' },
  { kind: 'ical', title: 'iCal links' },
  { kind: 'maybe', title: 'Maybe calendar in your account' },
];

export const KIND_NAME: Record<T.SourceKind, string> = {
  calendar: 'Calendar in the sender account',
  ical: 'iCal link',
  maybe: 'Maybe calendar',
};

export function sourceTitle(s: Pick<T.Source, 'name' | 'kind'>): string {
  if (s.name && s.name.trim()) return s.name;
  return s.kind === 'ical' ? 'Unnamed link' : s.kind === 'maybe' ? 'Maybe' : 'Unnamed calendar';
}

export function groupSources(sources: T.Source[]): Record<T.SourceKind, T.Source[]> {
  const out: Record<T.SourceKind, T.Source[]> = { calendar: [], ical: [], maybe: [] };
  for (const s of sources) (out[s.kind] ?? out.calendar).push(s);
  for (const k of Object.keys(out) as T.SourceKind[]) out[k].sort((a, b) => sourceTitle(a).localeCompare(sourceTitle(b)));
  return out;
}

export const isNew = (s: Pick<T.Source, 'auto_added' | 'seen_at'>) => s.auto_added && s.seen_at === null;

// ---- Source events ----------------------------------------------------------------------------------------

export type EventFilter = 'all' | 'invited' | 'going' | 'declined' | 'filtered';
export const EVENT_FILTERS: Array<{ id: EventFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'invited', label: 'Invited' },
  { id: 'going', label: 'Going' },
  { id: 'declined', label: 'Declined' },
  { id: 'filtered', label: 'Filtered' },
];

/**
 * Which rows a filter shows. "Filtered" also takes withdrawn duplicates (both are "not
 * sent, and here's why"); "Invited" also takes Maybe answers and rows still waiting to go.
 */
export function matchesFilter(state: string, f: EventFilter): boolean {
  switch (f) {
    case 'all': return true;
    case 'invited': return state === 'invited' || state === 'maybe' || state === 'waiting';
    case 'going': return state === 'going';
    case 'declined': return state === 'declined';
    case 'filtered': return state === 'filtered' || state === 'withdrawn_duplicate';
  }
}

export function filterCounts(events: Array<{ state: string }>): Record<EventFilter, number> {
  const out = { all: 0, invited: 0, going: 0, declined: 0, filtered: 0 } as Record<EventFilter, number>;
  for (const e of events) for (const f of EVENT_FILTERS) if (matchesFilter(e.state, f.id)) out[f.id]++;
  return out;
}

/** "Sat 19:00", "tomorrow 08:00", "Dec 28 · all day". */
export function eventWhen(e: Pick<T.SourceEvent, 'start' | 'all_day'>, now = Date.now()): string {
  if (e.all_day) {
    const [y, m, d] = e.start.slice(0, 10).split('-').map(Number);
    return `${monthDay(new Date(y!, m! - 1, d!).getTime(), now)} · all day`;
  }
  const t = Date.parse(e.start);
  const w = whenEvent(t, now);
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** "19:00–21:00" for the meta line; "" for all-day events. */
export function eventSpan(e: Pick<T.SourceEvent, 'start' | 'end' | 'all_day'>): string {
  if (e.all_day) return '';
  return `${hhmm(Date.parse(e.start))}–${hhmm(Date.parse(e.end))}`;
}

/** Answered states live in your calendar, so their link opens Google Calendar; the others open the event's own page. */
export function linkLabel(state: string): string {
  return ['invited', 'going', 'maybe', 'declined'].includes(state) ? 'Open in Google Calendar' : 'Open the event’s page';
}

// ---- Regular events --------------------------------------------------------------------------------------

export type RepeatKind = 'weekly' | 'every_n_weeks' | 'monthly_nth_weekday';

export interface RegularDraft {
  title: string;
  place: string;
  firstDate: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  durationMinutes: number;
  repeat: RepeatKind;
  everyN: number;
  hasEnd: boolean;
  endDate: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function realDate(v: string): boolean {
  if (!DATE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

const ORD = ['', '1st', '2nd', '3rd', '4th'];

/** The weekday of a plain date and which one in its month, as the backend counts it (a day after the 28th is "last"). */
export function nthWeekday(date: string): { weekday: string; nth: string } | null {
  if (!realDate(date)) return null;
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  return { weekday: DAY_LONG[d.getUTCDay()]!, nth: day > 28 ? 'last' : ORD[Math.ceil(day / 7)]! };
}

/** Field → message, in the order the form shows them. */
export type RegularErrors = Partial<Record<'title' | 'place' | 'first_date' | 'start_time' | 'duration_minutes' | 'repeat' | 'end_date', string>>;

export function validateRegular(d: RegularDraft): RegularErrors {
  const e: RegularErrors = {};
  const title = d.title.trim();
  if (!title) e.title = 'Give it a title.';
  else if (title.length > 200) e.title = 'At most 200 characters.';
  if (d.place.length > 300) e.place = 'At most 300 characters.';
  if (!realDate(d.firstDate)) e.first_date = 'Pick the first date.';
  if (!isHHMM(d.startTime)) e.start_time = 'Pick a start time.';
  if (!Number.isInteger(d.durationMinutes) || d.durationMinutes < 5 || d.durationMinutes > 1440) e.duration_minutes = 'Between 5 minutes and 24 hours.';
  if (d.repeat === 'every_n_weeks' && (!Number.isInteger(d.everyN) || d.everyN < 2 || d.everyN > 12)) e.repeat = 'Every 2 to 12 weeks.';
  if (d.hasEnd) {
    if (!realDate(d.endDate)) e.end_date = 'Pick the last date, or switch the end off.';
    else if (realDate(d.firstDate) && d.endDate < d.firstDate) e.end_date = 'The end is before the first date.';
  }
  return e;
}

export function buildRegularRequest(d: RegularDraft): T.RegularEventRequest {
  const repeat: T.RegularEventRequest['repeat'] =
    d.repeat === 'every_n_weeks' ? { kind: 'every_n_weeks', n: d.everyN } : { kind: d.repeat };
  return {
    title: d.title.trim(),
    place: d.place.trim() || null,
    first_date: d.firstDate,
    start_time: d.startTime,
    duration_minutes: d.durationMinutes,
    repeat,
    end_date: d.hasEnd ? d.endDate : null,
  };
}

/** "2 h 30 min", "45 min", "3 h". */
export function durationText(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function addMinutes(hm: string, minutes: number): string {
  const [h, m] = hm.split(':').map(Number);
  const t = (h! * 60 + m! + minutes) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

function plainDateText(v: string, now: number): string {
  const [y, m, d] = v.split('-').map(Number);
  return monthDay(new Date(y!, m! - 1, d!).getTime(), now);
}

/** The repeat in one sentence: "Every Tuesday, 20:00–23:00, from Jan 6 until Mar 31." */
export function repeatSentence(d: RegularDraft, now = Date.now()): string {
  const nw = nthWeekday(d.firstDate);
  if (!nw || !isHHMM(d.startTime)) return '';
  const when =
    d.repeat === 'weekly' ? `Every ${nw.weekday}`
    : d.repeat === 'every_n_weeks' ? `Every ${d.everyN} weeks on ${nw.weekday}`
    : `The ${nw.nth} ${nw.weekday} of every month`;
  const span = `${d.startTime}–${addMinutes(d.startTime, d.durationMinutes)}`;
  const from = `from ${plainDateText(d.firstDate, now)}`;
  const until = d.hasEnd && realDate(d.endDate) ? ` until ${plainDateText(d.endDate, now)}` : '';
  return `${when}, ${span}, ${from}${until}.`;
}

// ---- Templates -----------------------------------------------------------------------------------------------

export function validTemplateName(v: string): string | null {
  const t = v.trim();
  if (!t) return 'Give it a name.';
  if (t.length > 60) return 'At most 60 characters.';
  return null;
}

/** Days in local time as YYYY-MM-DD. */
export function ymd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
